//! The `host` table exposed to Lua: file system, image requests, window requests, JSON.
//! Everything here is mechanism; all behaviour lives in the Lua scripts.

use crate::archive;
use crate::loader::Loader;
use crate::vfs::{self, Entry};
use crate::render::{Clip, DrawOp};
use mlua::{Lua, LuaSerdeExt, Result as LuaResult, Table, Value};
use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::mpsc;
use std::time::{Instant, UNIX_EPOCH};

/// Command line options, handed to Lua as `host.args`.
#[derive(Clone, Default, Debug)]
pub struct Args {
    pub profile: Option<String>,
    pub path: Option<String>,
    /// A session snapshot (JSON) from the window this one was opened from.
    pub state: Option<String>,
    pub config_dir: Option<String>,
}

/// Requests from Lua that the window event loop acts on after each callback.
pub struct HostState {
    pub loader: Loader,
    pub started: Instant,
    pub view: Vec<PathBuf>,
    pub view_changed: bool,
    pub invert: bool,
    pub title: Option<String>,
    pub toggle_fullscreen: bool,
    /// Whether the window is full screen (kept up to date by the window loop).
    pub fullscreen: bool,
    /// Height in pixels of the strip at the top that the scripts draw themselves (custom title bar).
    pub top_inset: u32,
    /// A window operation Lua asked for: minimize, toggle_maximize, drag, resize_<edge>.
    pub window_command: Option<String>,
    pub quit: bool,
    /// Some(snapshot) when Lua asked for a new window; the snapshot is passed on ("" for none).
    pub spawn_window: Option<String>,
    /// Some(visible) when Lua asked to show/hide the mouse cursor.
    pub cursor_visible: Option<bool>,
    /// Some(snapshot) when Lua asked for its scripts to be reloaded.
    pub reload: Option<String>,
    /// The snapshot handed back to the scripts after a reload.
    pub stash: Option<String>,
    /// The system clipboard (kept alive: on X11 the owner must stay around to serve pastes).
    pub clipboard: Option<arboard::Clipboard>,
    /// Directory listings being read on background threads, by handle.
    pub listings: HashMap<u32, Listing>,
    pub next_listing: u32,
    pub redraw_at: Option<f64>,
    pub window_size: (u32, u32),
}

impl HostState {
    pub fn new(loader: Loader) -> HostState {
        HostState {
            loader,
            started: Instant::now(),
            view: Vec::new(),
            view_changed: false,
            invert: false,
            title: None,
            toggle_fullscreen: false,
            fullscreen: false,
            top_inset: 0,
            window_command: None,
            quit: false,
            spawn_window: None,
            cursor_visible: None,
            reload: None,
            stash: None,
            clipboard: None,
            listings: HashMap::new(),
            next_listing: 1,
            redraw_at: None,
            window_size: (1280, 720),
        }
    }
}

pub type Shared = Rc<RefCell<HostState>>;

fn metadata_table(lua: &Lua, entry: &Entry) -> LuaResult<Table> {
    let t = lua.create_table()?;
    t.set("name", entry.name.as_str())?;
    t.set("is_dir", entry.is_dir)?;
    t.set("is_file", entry.is_file)?;
    t.set("size", entry.size as f64)?;
    t.set("mtime", entry.mtime)?;
    t.set("ctime", entry.ctime)?;
    Ok(t)
}

/// What a background directory read sends back.
/// Shared flags between Lua and a directory reading thread.
#[derive(Default)]
pub struct ListControl {
    pub paused: std::sync::atomic::AtomicBool,
    pub cancelled: std::sync::atomic::AtomicBool,
}

pub struct Listing {
    pub rx: mpsc::Receiver<ListMsg>,
    pub control: std::sync::Arc<ListControl>,
}

pub enum ListMsg {
    Chunk(Vec<Entry>),
    Done,
    Failed,
    /// An archive that needs a password.
    Locked,
}

const LIST_CHUNK: usize = 500;

/// Read a directory on a thread, in arrival order, `LIST_CHUNK` entries at a time.
/// What a directory read leaves out before it even looks at the entries' metadata, so the
/// results (and the work) stay as small as possible.
#[derive(Default, Clone)]
pub struct ListFilter {
    /// Keep only files named `<id>_p<page>.<ext>` (directories are kept: they are navigated into).
    pub pixiv: bool,
    /// Names in this directory that are never wanted (the blacklist).
    pub exclude: std::collections::HashSet<String>,
}

/// `<digits>_p<digits>.<extension>`
pub fn is_pixiv_name(name: &str) -> bool {
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    if ext.is_empty() || ext.contains('.') {
        return false;
    }
    let Some((id, page)) = stem.split_once("_p") else { return false };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    digits(id) && digits(page)
}

/// Wait while the read is paused; false when it was cancelled.
fn keep_going(control: &ListControl) -> bool {
    use std::sync::atomic::Ordering;
    // paused: wait (a paused read costs nothing) until resumed or cancelled
    while control.paused.load(Ordering::Relaxed) && !control.cancelled.load(Ordering::Relaxed) {
        std::thread::sleep(std::time::Duration::from_millis(25));
    }
    !control.cancelled.load(Ordering::Relaxed)
}

fn start_listing(dir: String, filter: ListFilter) -> Listing {
    let (tx, rx) = mpsc::channel();
    let control = std::sync::Arc::new(ListControl::default());
    let thread_control = control.clone();
    std::thread::spawn(move || {
        let mut chunk = Vec::with_capacity(LIST_CHUNK);

        if let Some((archive_path, inner)) = archive::split(&dir) {
            // inside an archive: the entry list comes from the archive's index
            let entries = match vfs::archive_children(&archive_path, &inner) {
                Ok(entries) => entries,
                Err(error) => {
                    let _ = tx.send(if error == vfs::ListError::Locked { ListMsg::Locked } else { ListMsg::Failed });
                    return;
                }
            };
            for entry in entries {
                if !keep_going(&thread_control) {
                    return;
                }
                if filter.exclude.contains(&entry.name) || (filter.pixiv && entry.is_file && !is_pixiv_name(&entry.name)) {
                    continue;
                }
                chunk.push(entry);
                if chunk.len() >= LIST_CHUNK && tx.send(ListMsg::Chunk(std::mem::take(&mut chunk))).is_err() {
                    return;
                }
            }
        } else {
            let Ok(read) = fs::read_dir(&dir) else {
                let _ = tx.send(ListMsg::Failed);
                return;
            };
            for entry in read.filter_map(|e| e.ok()) {
                if !keep_going(&thread_control) {
                    return;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                if filter.exclude.contains(&name) {
                    continue;
                }
                // a plain file that is not named like a pixiv page (and is no archive, which is a
                // directory here) is left out without even a stat
                let leave_out = |name: &str| filter.pixiv && !is_pixiv_name(name) && archive::kind_of(name).is_none();
                if entry.file_type().is_ok_and(|t| t.is_file()) && leave_out(&name) {
                    continue;
                }
                let Ok(meta) = fs::metadata(entry.path()) else { continue }; // follows symlinks
                if meta.is_file() && leave_out(&name) {
                    continue; // a link to a file
                }
                chunk.push(Entry::from_meta(&name, &meta));
                if chunk.len() >= LIST_CHUNK && tx.send(ListMsg::Chunk(std::mem::take(&mut chunk))).is_err() {
                    return; // cancelled: the receiver is gone
                }
            }
        }
        if !chunk.is_empty() && tx.send(ListMsg::Chunk(chunk)).is_err() {
            return;
        }
        let _ = tx.send(ListMsg::Done);
    });
    Listing { rx, control }
}

/// Entries of a directory sorted by name (byte order); unreadable entries are skipped.
fn list_dir(lua: &Lua, dir: &str) -> LuaResult<Option<Table>> {
    let mut entries: Vec<Entry> = if let Some((archive_path, inner)) = archive::split(dir) {
        let Ok(entries) = vfs::archive_children(&archive_path, &inner) else { return Ok(None) };
        entries
    } else {
        let Ok(read) = fs::read_dir(dir) else { return Ok(None) };
        read.filter_map(|e| e.ok())
            .filter_map(|e| {
                let meta = fs::metadata(e.path()).ok()?; // follows symlinks
                Some(Entry::from_meta(&e.file_name().to_string_lossy(), &meta))
            })
            .collect()
    };
    entries.sort_by(|a, b| a.name.cmp(&b.name));

    let out = lua.create_table()?;
    for (i, entry) in entries.iter().enumerate() {
        out.set(i + 1, metadata_table(lua, entry)?)?;
    }
    Ok(Some(out))
}

fn paths_from(table: Table) -> LuaResult<Vec<PathBuf>> {
    table.sequence_values::<String>().map(|p| p.map(PathBuf::from)).collect()
}

/// Build the draw-list API handed to `viewer.on_draw(g)`. Returns the table and the shared op list.
pub fn make_draw_context(lua: &Lua, width: u32, height: u32) -> LuaResult<(Table, Rc<RefCell<Vec<DrawOp>>>)> {
    let ops: Rc<RefCell<Vec<DrawOp>>> = Rc::new(RefCell::new(Vec::new()));
    let g = lua.create_table()?;
    g.set("width", width)?;
    g.set("height", height)?;

    let list = ops.clone();
    g.set(
        "rect",
        lua.create_function(move |_, (x, y, w, h, rgba): (f64, f64, f64, f64, u32)| {
            list.borrow_mut().push(DrawOp::Rect { x: x as i32, y: y as i32, w: w as i32, h: h as i32, rgba });
            Ok(())
        })?,
    )?;

    let list = ops.clone();
    g.set(
        "text",
        lua.create_function(move |_, (x, y, text, rgba, scale): (f64, f64, String, u32, Option<f64>)| {
            list.borrow_mut().push(DrawOp::Text {
                x: x as i32,
                y: y as i32,
                text,
                rgba,
                scale: scale.unwrap_or(1.0) as i32,
            });
            Ok(())
        })?,
    )?;

    let list = ops.clone();
    g.set(
        "clip",
        lua.create_function(move |_, (x, y, w, h): (Option<f64>, Option<f64>, Option<f64>, Option<f64>)| {
            let clip = match (x, y, w, h) {
                (Some(x), Some(y), Some(w), Some(h)) => Some(Clip { x: x as i32, y: y as i32, w: w as i32, h: h as i32 }),
                _ => None,
            };
            list.borrow_mut().push(DrawOp::Clip(clip));
            Ok(())
        })?,
    )?;

    g.set(
        "measure",
        lua.create_function(|_, (text, scale): (String, Option<f64>)| {
            Ok(crate::render::text_width(&text, scale.unwrap_or(1.0) as i32))
        })?,
    )?;

    Ok((g, ops))
}

/// Create the `host` global.
pub fn install(lua: &Lua, state: Shared, args: &Args) -> LuaResult<()> {
    let host = lua.create_table()?;

    // ---- file system ----
    host.set("list_dir", lua.create_function(|lua, dir: String| list_dir(lua, &dir))?)?;
    // continuous reading: list_dir_start -> handle, list_dir_poll(handle) -> {entries, done, failed}
    let s = state.clone();
    host.set(
        "list_dir_start",
        lua.create_function(move |_, (dir, options): (String, Option<Table>)| {
            let mut filter = ListFilter::default();
            if let Some(options) = options {
                filter.pixiv = options.get::<Option<bool>>("pixiv")?.unwrap_or(false);
                if let Some(names) = options.get::<Option<Table>>("exclude")? {
                    for name in names.sequence_values::<String>() {
                        filter.exclude.insert(name?);
                    }
                }
            }
            let mut st = s.borrow_mut();
            let id = st.next_listing;
            st.next_listing += 1;
            st.listings.insert(id, start_listing(dir, filter));
            Ok(id)
        })?,
    )?;
    let s = state.clone();
    host.set(
        "list_dir_poll",
        lua.create_function(move |lua, id: u32| {
            let out = lua.create_table()?;
            let entries = lua.create_table()?;
            let (mut done, mut failed, mut locked) = (false, false, false);
            let mut st = s.borrow_mut();
            match st.listings.get(&id) {
                None => failed = true,
                Some(Listing { rx, .. }) => {
                    let mut n = 0;
                    loop {
                        match rx.try_recv() {
                            Ok(ListMsg::Chunk(chunk)) => {
                                for entry in chunk {
                                    n += 1;
                                    entries.set(n, metadata_table(lua, &entry)?)?;
                                }
                            }
                            Ok(ListMsg::Done) => { done = true; break; }
                            Ok(ListMsg::Failed) => { failed = true; break; }
                            Ok(ListMsg::Locked) => { failed = true; locked = true; break; }
                            Err(mpsc::TryRecvError::Empty) => break,
                            Err(mpsc::TryRecvError::Disconnected) => { failed = true; break; }
                        }
                    }
                }
            }
            if done || failed {
                st.listings.remove(&id);
            }
            out.set("entries", entries)?;
            out.set("done", done)?;
            out.set("failed", failed)?;
            out.set("locked", locked)?; // an archive that needs a password
            Ok(out)
        })?,
    )?;
    let s = state.clone();
    host.set(
        "list_dir_cancel",
        lua.create_function(move |_, id: u32| {
            if let Some(listing) = s.borrow_mut().listings.remove(&id) {
                listing.control.cancelled.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            Ok(())
        })?,
    )?;
    let s = state.clone();
    host.set(
        "list_dir_pause",
        lua.create_function(move |_, (id, paused): (u32, bool)| {
            if let Some(listing) = s.borrow().listings.get(&id) {
                listing.control.paused.store(paused, std::sync::atomic::Ordering::Relaxed);
            }
            Ok(())
        })?,
    )?;
    // the archive a path is in (or is), and trying a password for it
    host.set("archive_of", lua.create_function(|_, p: String| Ok(archive::split(&p).map(|(archive, _)| archive)))?)?;
    host.set(
        "archive_set_passwords",
        lua.create_function(|_, list: Table| {
            let mut passwords = Vec::new();
            for pw in list.sequence_values::<String>() {
                passwords.push(pw?);
            }
            archive::set_listed_passwords(passwords);
            Ok(())
        })?,
    )?;
    host.set("archive_unlock", lua.create_function(|_, (p, password): (String, String)| Ok(archive::unlock(&p, &password)))?)?;
    host.set(
        "stat",
        lua.create_function(|lua, p: String| match vfs::stat(&p) {
            Some(entry) => Ok(Some(metadata_table(lua, &entry)?)),
            None => Ok(None),
        })?,
    )?;
    host.set("write_text", lua.create_function(|_, (p, text): (String, String)| Ok(fs::write(p, text).is_ok()))?)?;
    host.set("mkdir", lua.create_function(|_, p: String| Ok(fs::create_dir_all(p).is_ok()))?)?;
    host.set(
        "remove_all",
        lua.create_function(|_, p: String| {
            let path = Path::new(&p);
            Ok(if path.is_dir() { fs::remove_dir_all(path).is_ok() } else { fs::remove_file(path).is_ok() })
        })?,
    )?;
    host.set(
        "tmp_dir",
        lua.create_function(|_, name: String| {
            let dir = std::env::temp_dir().join(format!("viewer-{}-{}", name, std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).map_err(mlua::Error::external)?;
            Ok(dir.to_string_lossy().replace('\\', "/"))
        })?,
    )?;
    host.set(
        "set_mtime",
        lua.create_function(|_, (p, seconds): (String, f64)| {
            let time = UNIX_EPOCH + std::time::Duration::from_secs_f64(seconds.max(0.0));
            let file = fs::OpenOptions::new().write(true).open(&p).map_err(mlua::Error::external)?;
            file.set_modified(time).map_err(mlua::Error::external)?;
            Ok(())
        })?,
    )?;

    // ---- JSON ----
    host.set(
        "json_decode",
        lua.create_function(|lua, text: String| {
            let value: serde_json::Value = serde_json::from_str(&text).map_err(mlua::Error::external)?;
            lua.to_value(&value)
        })?,
    )?;
    host.set(
        "json_encode",
        lua.create_function(|lua, value: Value| {
            let json: serde_json::Value = lua.from_value(value)?;
            serde_json::to_string(&json).map_err(mlua::Error::external)
        })?,
    )?;

    // ---- images ----
    let s = state.clone();
    host.set(
        "show",
        lua.create_function(move |_, paths: Table| {
            let paths = paths_from(paths)?;
            let mut st = s.borrow_mut();
            st.loader.request(&paths);
            st.view = paths;
            st.view_changed = true;
            Ok(())
        })?,
    )?;
    let s = state.clone();
    host.set(
        "prefetch",
        lua.create_function(move |_, paths: Table| {
            s.borrow().loader.prefetch(&paths_from(paths)?);
            Ok(())
        })?,
    )?;
    let s = state.clone();
    host.set(
        "current_view",
        lua.create_function(move |lua, ()| {
            let t = lua.create_table()?;
            for (i, p) in s.borrow().view.iter().enumerate() {
                t.set(i + 1, p.to_string_lossy().replace('\\', "/"))?;
            }
            Ok(t)
        })?,
    )?;
    let s = state.clone();
    host.set("set_invert", lua.create_function(move |_, on: bool| { s.borrow_mut().invert = on; Ok(()) })?)?;

    // ---- window ----
    let s = state.clone();
    host.set("set_title", lua.create_function(move |_, title: String| { s.borrow_mut().title = Some(title); Ok(()) })?)?;
    let s = state.clone();
    host.set("toggle_fullscreen", lua.create_function(move |_, ()| { s.borrow_mut().toggle_fullscreen = true; Ok(()) })?)?;
    let s = state.clone();
    host.set("is_fullscreen", lua.create_function(move |_, ()| Ok(s.borrow().fullscreen))?)?;
    let s = state.clone();
    host.set("set_top_inset", lua.create_function(move |_, pixels: u32| { s.borrow_mut().top_inset = pixels; Ok(()) })?)?;
    let s = state.clone();
    host.set("window_command", lua.create_function(move |_, name: String| { s.borrow_mut().window_command = Some(name); Ok(()) })?)?;
    host.set("custom_titlebar", use_custom_titlebar())?;
    let s = state.clone();
    host.set("quit", lua.create_function(move |_, ()| { s.borrow_mut().quit = true; Ok(()) })?)?;
    let s = state.clone();
    host.set(
        "spawn_window",
        lua.create_function(move |_, snapshot: Option<String>| {
            s.borrow_mut().spawn_window = Some(snapshot.unwrap_or_default());
            Ok(())
        })?,
    )?;
    let s = state.clone();
    host.set(
        "copy_text",
        lua.create_function(move |_, text: String| {
            let mut st = s.borrow_mut();
            if st.clipboard.is_none() {
                st.clipboard = arboard::Clipboard::new().ok();
            }
            Ok(match st.clipboard.as_mut() {
                Some(clipboard) => clipboard.set_text(text).is_ok(),
                None => false,
            })
        })?,
    )?;
    let s = state.clone();
    host.set("set_cursor_visible", lua.create_function(move |_, visible: bool| { s.borrow_mut().cursor_visible = Some(visible); Ok(()) })?)?;
    let s = state.clone();
    host.set("request_reload", lua.create_function(move |_, snapshot: String| { s.borrow_mut().reload = Some(snapshot); Ok(()) })?)?;
    let s = state.clone();
    host.set("stash_get", lua.create_function(move |_, ()| Ok(s.borrow().stash.clone()))?)?;
    let s = state.clone();
    host.set("window_size", lua.create_function(move |_, ()| Ok(s.borrow().window_size))?)?;
    let s = state.clone();
    host.set("now", lua.create_function(move |_, ()| Ok(s.borrow().started.elapsed().as_secs_f64()))?)?;
    let s = state.clone();
    host.set(
        "request_redraw_after",
        lua.create_function(move |_, seconds: f64| {
            let mut st = s.borrow_mut();
            let at = st.started.elapsed().as_secs_f64() + seconds;
            st.redraw_at = Some(st.redraw_at.map_or(at, |old| old.min(at)));
            Ok(())
        })?,
    )?;

    let t = lua.create_table()?;
    if let Some(v) = &args.profile { t.set("profile", v.as_str())?; }
    if let Some(v) = &args.path { t.set("path", v.as_str())?; }
    if let Some(v) = &args.config_dir { t.set("config_dir", v.as_str())?; }
    host.set("args", t)?;

    lua.globals().set("host", host)?;
    Ok(())
}

/// Find the directory holding main.lua: $VIEWER_LUA_DIR, ./lua, next to the executable, or the source tree.
pub fn find_lua_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = std::env::var("VIEWER_LUA_DIR") {
        candidates.push(dir.into());
    }
    candidates.push(PathBuf::from("lua"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("lua"));
        }
    }
    candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("lua"));

    candidates.into_iter().find(|d| d.join("main.lua").is_file())
}

/// A fresh Lua state with `host` installed and `LUA_DIR` / `package.path` set up.
pub fn new_lua(state: Shared, args: &Args, lua_dir: &Path) -> LuaResult<Lua> {
    let lua = Lua::new();
    let dir = lua_dir.to_string_lossy().replace('\\', "/");
    lua.globals().set("LUA_DIR", dir.as_str())?;
    install(&lua, state, args)?;
    Ok(lua)
}

/// Run main.lua.
pub fn run_main(lua: &Lua, lua_dir: &Path) -> LuaResult<()> {
    let file = lua_dir.join("main.lua");
    let source = fs::read_to_string(&file).map_err(mlua::Error::external)?;
    lua.load(source).set_name(format!("@{}", file.display())).exec()
}

/// Windows draws its own title bar (so it can offer a context menu to copy the path); elsewhere
/// the system's is kept unless VIEWER_CUSTOM_TITLEBAR is set (handy for trying it out).
pub fn use_custom_titlebar() -> bool {
    cfg!(windows) || std::env::var_os("VIEWER_CUSTOM_TITLEBAR").is_some()
}

#[cfg(test)]
mod tests {
    use super::is_pixiv_name;

    #[test]
    fn pixiv_names() {
        assert!(is_pixiv_name("12345_p0.png"));
        assert!(is_pixiv_name("1_p12.jpg"));
        for bad in ["12345.png", "abc_p0.png", "12345_p.png", "12345_p0", "12345_p0.", "12345_p0.tar.gz", "_p0.png", "12345_px.png", "12345_p0_p1.png"] {
            assert!(!is_pixiv_name(bad), "{bad}");
        }
    }
}
