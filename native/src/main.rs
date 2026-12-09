use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

use mlua::{IntoLuaMulti, Lua, Table};
use softbuffer::{Context, Surface};
use winit::application::ApplicationHandler;
use winit::dpi::LogicalSize;
use winit::event::{ElementState, MouseButton, MouseScrollDelta, WindowEvent};
use winit::event_loop::{ActiveEventLoop, ControlFlow, EventLoop, EventLoopProxy};
use winit::keyboard::{Key, ModifiersState, NamedKey};
use winit::window::{Fullscreen, Window, WindowId};

use viewer::host::{self, Args, HostState, Shared};
use viewer::loader::Loader;
use viewer::render::{run_draw_ops, text_width, DrawOp, Renderer};

const CACHE_BUDGET_BYTES: usize = 768 * 1024 * 1024;

#[derive(Debug)]
enum UserEvent {
    /// A worker thread finished an image.
    ImageReady,
}

struct App {
    args: Args,
    raw_args: Vec<String>,
    lua_dir: PathBuf,
    state: Shared,
    lua: Option<Lua>,
    renderer: Renderer,
    window: Option<Arc<Window>>,
    surface: Option<Surface<Arc<Window>, Arc<Window>>>,
    modifiers: ModifiersState,
    cursor: (f64, f64),
}

/// Internal flag: the session snapshot (JSON) arrives on stdin, written by the parent window.
const STATE_FROM_STDIN: &str = "--state-from-stdin";

fn parse_args() -> (Args, Vec<String>) {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    let mut args = Args { profile: std::env::var("VIEWER_PROFILE").ok(), ..Args::default() };
    for arg in &raw {
        if let Some(v) = arg.strip_prefix("--profile=") {
            args.profile = Some(v.to_string());
        } else if let Some(v) = arg.strip_prefix("--config-dir=") {
            args.config_dir = Some(v.to_string());
        } else if arg == STATE_FROM_STDIN {
            // the window that opened this one sends its session over the pipe (no argv size limit)
            let mut text = String::new();
            if std::io::Read::read_to_string(&mut std::io::stdin(), &mut text).is_ok() && !text.is_empty() {
                args.state = Some(text);
            }
        } else if !arg.starts_with("--") {
            args.path = Some(arg.clone());
        }
    }
    (args, raw)
}

fn key_name(key: &Key) -> Option<String> {
    Some(match key {
        Key::Named(named) => match named {
            NamedKey::ArrowLeft => "left".into(),
            NamedKey::ArrowRight => "right".into(),
            NamedKey::ArrowUp => "up".into(),
            NamedKey::ArrowDown => "down".into(),
            NamedKey::Space => "space".into(),
            NamedKey::Enter => "enter".into(),
            NamedKey::Escape => "escape".into(),
            NamedKey::Backspace => "backspace".into(),
            NamedKey::Tab => "tab".into(),
            NamedKey::Delete => "delete".into(),
            NamedKey::Home => "home".into(),
            NamedKey::End => "end".into(),
            NamedKey::PageUp => "pageup".into(),
            NamedKey::PageDown => "pagedown".into(),
            NamedKey::F1 => "f1".into(),
            NamedKey::F2 => "f2".into(),
            NamedKey::F3 => "f3".into(),
            NamedKey::F4 => "f4".into(),
            NamedKey::F5 => "f5".into(),
            NamedKey::F6 => "f6".into(),
            NamedKey::F7 => "f7".into(),
            NamedKey::F8 => "f8".into(),
            NamedKey::F9 => "f9".into(),
            NamedKey::F10 => "f10".into(),
            NamedKey::F11 => "f11".into(),
            NamedKey::F12 => "f12".into(),
            _ => return None, // modifiers and the rest
        },
        Key::Character(c) => c.to_lowercase(),
        _ => return None,
    })
}

impl App {
    /// Call `viewer.<name>(args)`; script errors are printed, never fatal.
    fn call<A: IntoLuaMulti>(&self, name: &str, args: A) {
        let Some(lua) = &self.lua else { return };
        let result = (|| -> mlua::Result<()> {
            let viewer: Table = lua.globals().get("viewer")?;
            // callbacks are optional: a script may leave out the ones it does not need
            match viewer.get::<Option<mlua::Function>>(name)? {
                Some(function) => function.call::<()>(args),
                None => Ok(()),
            }
        })();
        if let Err(error) = result {
            eprintln!("lua error in viewer.{name}: {error}");
        }
    }

    fn start_lua(&mut self) {
        let result = host::new_lua(self.state.clone(), &self.args, &self.lua_dir)
            .and_then(|lua| host::run_main(&lua, &self.lua_dir).map(|_| lua));
        match result {
            Ok(lua) => self.lua = Some(lua),
            Err(error) => {
                eprintln!("failed to start the Lua scripts: {error}");
                self.lua = None;
            }
        }
    }

    /// Act on the requests the scripts made during the last callback.
    fn apply_requests(&mut self, event_loop: &ActiveEventLoop) {
        let (title, fullscreen, quit, spawn, reload, cursor_visible, window_command) = {
            let mut st = self.state.borrow_mut();
            (
                st.title.take(),
                std::mem::take(&mut st.toggle_fullscreen),
                st.quit,
                st.spawn_window.take(),
                st.reload.take(),
                st.cursor_visible.take(),
                st.window_command.take(),
            )
        };

        if let Some(window) = &self.window {
            if let Some(title) = title {
                window.set_title(&title);
            }
            if let Some(visible) = cursor_visible {
                window.set_cursor_visible(visible);
            }
            if fullscreen {
                let next = if window.fullscreen().is_some() { None } else { Some(Fullscreen::Borderless(None)) };
                window.set_fullscreen(next);
            }
            self.state.borrow_mut().fullscreen = window.fullscreen().is_some();
            if let Some(command) = window_command {
                run_window_command(window, &command);
            }
        }

        if let Some(snapshot) = spawn {
            let mut command = std::process::Command::new(std::env::current_exe().expect("current exe"));
            // same options as this window, but the new one restores the snapshot instead of opening a path
            command.args(self.raw_args.iter().filter(|a| a.starts_with("--") && a.as_str() != STATE_FROM_STDIN));
            if !snapshot.is_empty() {
                command.arg(STATE_FROM_STDIN).stdin(std::process::Stdio::piped());
            }
            match command.spawn() {
                Ok(mut child) => {
                    // initial RPC: hand the session over the pipe, then close it
                    if let Some(mut stdin) = child.stdin.take() {
                        std::thread::spawn(move || {
                            let _ = std::io::Write::write_all(&mut stdin, snapshot.as_bytes());
                        });
                    }
                }
                Err(error) => eprintln!("could not open a new window: {error}"),
            }
        }

        if let Some(snapshot) = reload {
            self.state.borrow_mut().stash = Some(snapshot);
            self.lua = None; // drop the old scripts first
            self.start_lua();
            self.state.borrow_mut().stash = None;
        }

        if quit {
            event_loop.exit();
        }
        if let Some(window) = &self.window {
            window.request_redraw();
        }
    }

    fn redraw(&mut self) {
        let (Some(window), Some(surface)) = (&self.window, &mut self.surface) else { return };
        let size = window.inner_size();
        let (Some(w), Some(h)) = (std::num::NonZeroU32::new(size.width), std::num::NonZeroU32::new(size.height)) else { return };
        if surface.resize(w, h).is_err() {
            return;
        }
        let Ok(mut buffer) = surface.buffer_mut() else { return };
        let (width, height) = (size.width as usize, size.height as usize);

        let (view, invert, loader) = {
            let st = self.state.borrow();
            (st.view.clone(), st.invert, st.loader.clone())
        };
        // the strip at the top (custom title bar) is drawn by the scripts; the image gets the rest
        let top = (self.state.borrow().top_inset as usize).min(height.saturating_sub(1));
        buffer[..top * width].fill(0);
        let report = self.renderer.compose(&loader, &view, invert, &mut buffer[top * width..], width, height - top);

        let mut notes: Vec<DrawOp> = Vec::new();
        if report.loading {
            notes.push(DrawOp::Text { x: width as i32 - text_width("loading...", 2) - 8, y: 6, text: "loading...".into(), rgba: 0xFFFFFF99, scale: 2 });
        }
        for (i, (path, error)) in report.failures.iter().enumerate() {
            let name = path.file_name().map_or(String::new(), |n| n.to_string_lossy().into_owned());
            notes.push(DrawOp::Text { x: 16, y: 16 + i as i32 * 24 + (height as i32 / 2), text: format!("cannot show {name}: {error}"), rgba: 0xFF6060FF, scale: 2 });
        }
        run_draw_ops(&mut buffer, width, height, &notes);

        if let Some(lua) = &self.lua {
            match host::make_draw_context(lua, size.width, size.height) {
                Ok((g, ops)) => {
                    let result = lua
                        .globals()
                        .get::<Table>("viewer")
                        .and_then(|v| v.get::<mlua::Function>("on_draw"))
                        .and_then(|f| f.call::<()>(g));
                    if let Err(error) = result {
                        eprintln!("lua error in viewer.on_draw: {error}");
                    }
                    run_draw_ops(&mut buffer, width, height, &ops.borrow());
                }
                Err(error) => eprintln!("draw context: {error}"),
            }
        }

        let _ = buffer.present();
    }
}

impl ApplicationHandler<UserEvent> for App {
    fn resumed(&mut self, event_loop: &ActiveEventLoop) {
        if self.window.is_some() {
            return;
        }

        let attributes = Window::default_attributes()
            .with_title("viewer")
            .with_decorations(!viewer::host::use_custom_titlebar())
            .with_inner_size(LogicalSize::new(1280.0, 800.0));
        let window = Arc::new(event_loop.create_window(attributes).expect("create window"));
        let context = Context::new(window.clone()).expect("softbuffer context");
        self.surface = Some(Surface::new(&context, window.clone()).expect("softbuffer surface"));

        let size = window.inner_size();
        self.state.borrow_mut().window_size = (size.width, size.height);
        self.window = Some(window);

        self.state.borrow_mut().stash = self.args.state.clone();
        self.start_lua();
        self.state.borrow_mut().stash = None; // only the first start restores --state
        self.apply_requests(event_loop);
    }

    fn user_event(&mut self, _: &ActiveEventLoop, _: UserEvent) {
        if let Some(window) = &self.window {
            window.request_redraw();
        }
    }

    fn window_event(&mut self, event_loop: &ActiveEventLoop, _: WindowId, event: WindowEvent) {
        match event {
            WindowEvent::CloseRequested => event_loop.exit(),
            WindowEvent::Resized(size) => {
                self.state.borrow_mut().window_size = (size.width, size.height);
                if let Some(window) = &self.window {
                    window.request_redraw();
                }
            }
            WindowEvent::ModifiersChanged(mods) => self.modifiers = mods.state(),
            WindowEvent::KeyboardInput { event, .. } if event.state == ElementState::Released => {
                self.call("on_key_up", ());
                self.apply_requests(event_loop);
            }
            WindowEvent::KeyboardInput { event, .. } if event.state == ElementState::Pressed => {
                let mods = self.modifiers;
                if let (Some(lua), Some(key)) = (&self.lua, key_name(&event.logical_key)) {
                    if let Ok(ev) = lua.create_table() {
                        let _ = ev.set("key", key);
                        let _ = ev.set("ctrl", mods.control_key());
                        let _ = ev.set("shift", mods.shift_key());
                        let _ = ev.set("alt", mods.alt_key());
                        let _ = ev.set("meta", mods.super_key());
                        let _ = ev.set("repeat", event.repeat);
                        self.call("on_key", ev);
                    }
                }
                if let Some(text) = &event.text {
                    if !(mods.control_key() || mods.alt_key() || mods.super_key()) {
                        let printable: String = text.chars().filter(|c| !c.is_control()).collect();
                        if !printable.is_empty() {
                            self.call("on_text", printable);
                        }
                    }
                }
                self.apply_requests(event_loop);
            }
            WindowEvent::CursorMoved { position, .. } => {
                self.cursor = (position.x, position.y);
                self.call("on_mouse_move", (position.x, position.y));
                self.apply_requests(event_loop);
            }
            WindowEvent::CursorLeft { .. } => {
                self.call("on_mouse_leave", ());
                self.apply_requests(event_loop);
            }
            WindowEvent::MouseInput { state: ElementState::Released, .. } => {
                self.call("on_mouse_up", ());
                self.apply_requests(event_loop);
            }
            WindowEvent::MouseInput { state: ElementState::Pressed, button, .. } => {
                let name = match button {
                    MouseButton::Left => "left",
                    MouseButton::Right => "right",
                    MouseButton::Middle => "middle",
                    _ => return,
                };
                if let Some(lua) = &self.lua {
                    if let Ok(ev) = lua.create_table() {
                        let _ = ev.set("button", name);
                        let _ = ev.set("x", self.cursor.0);
                        let _ = ev.set("y", self.cursor.1);
                        let _ = ev.set("ctrl", self.modifiers.control_key());
                        let _ = ev.set("shift", self.modifiers.shift_key());
                        self.call("on_mouse", ev);
                    }
                }
                self.apply_requests(event_loop);
            }
            WindowEvent::MouseWheel { delta, .. } => {
                let up = match delta {
                    MouseScrollDelta::LineDelta(_, y) => y as f64,
                    MouseScrollDelta::PixelDelta(p) => p.y,
                };
                if up != 0.0 {
                    // Lua gets "positive when scrolling down"
                    self.call("on_wheel", (-up, self.cursor.0, self.cursor.1));
                    self.apply_requests(event_loop);
                }
            }
            WindowEvent::DroppedFile(path) => {
                self.call("on_drop", path.to_string_lossy().replace('\\', "/"));
                self.apply_requests(event_loop);
            }
            WindowEvent::RedrawRequested => self.redraw(),
            _ => {}
        }
    }

    fn about_to_wait(&mut self, event_loop: &ActiveEventLoop) {
        // wake up for timed redraws (toast messages)
        let due = self.state.borrow().redraw_at;
        match due {
            Some(at) => {
                let now = self.state.borrow().started.elapsed().as_secs_f64();
                if now >= at {
                    self.state.borrow_mut().redraw_at = None;
                    self.call("on_tick", now);
                    self.apply_requests(event_loop); // also redraws
                    event_loop.set_control_flow(ControlFlow::Wait);
                } else {
                    event_loop.set_control_flow(ControlFlow::WaitUntil(Instant::now() + Duration::from_secs_f64(at - now)));
                }
            }
            None => event_loop.set_control_flow(ControlFlow::Wait),
        }
    }
}

fn main() {
    let (args, raw_args) = parse_args();

    let Some(lua_dir) = host::find_lua_dir() else {
        eprintln!("cannot find the lua/ directory (main.lua). Set VIEWER_LUA_DIR.");
        std::process::exit(1);
    };

    let event_loop = EventLoop::<UserEvent>::with_user_event().build().expect("event loop");
    let proxy: EventLoopProxy<UserEvent> = event_loop.create_proxy();

    let workers = std::thread::available_parallelism().map_or(2, |n| n.get().clamp(2, 4));
    let loader = Loader::new(workers, CACHE_BUDGET_BYTES, move || {
        let _ = proxy.send_event(UserEvent::ImageReady);
    });

    let mut app = App {
        args,
        raw_args,
        lua_dir,
        state: Rc::new(RefCell::new(HostState::new(loader))),
        lua: None,
        renderer: Renderer::default(),
        window: None,
        surface: None,
        modifiers: ModifiersState::default(),
        cursor: (0.0, 0.0),
    };

    event_loop.run_app(&mut app).expect("event loop");
}

/// Window operations the scripts ask for (custom title bar): minimize, maximize, drag, resize.
fn run_window_command(window: &Window, command: &str) {
    use winit::window::ResizeDirection as D;
    match command {
        "minimize" => window.set_minimized(true),
        "toggle_maximize" => window.set_maximized(!window.is_maximized()),
        "drag" => {
            let _ = window.drag_window();
        }
        other => {
            let direction = match other.strip_prefix("resize_") {
                Some("n") => D::North,
                Some("s") => D::South,
                Some("e") => D::East,
                Some("w") => D::West,
                Some("ne") => D::NorthEast,
                Some("nw") => D::NorthWest,
                Some("se") => D::SouthEast,
                Some("sw") => D::SouthWest,
                _ => return,
            };
            let _ = window.drag_resize_window(direction);
        }
    }
}
