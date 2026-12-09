# viewer (native)

Rust host + Lua scripts. Rust does what must be fast (windowing, image decoding on worker threads,
a byte-bounded read-ahead cache, software compositing); **all behaviour and UI lives in `lua/`** and
can be edited and reloaded (`F5`) without recompiling.

```
cargo run --release -- [path] [--profile=pixiv] [--config-dir=user_data]
cargo test                    # Rust unit tests + every lua/test/test_*.lua, headless
```

`path` is an image (its directory becomes the gallery) or a directory (added as a location). Dropping a
file or folder on the window does the same.

## Layout

| | |
|---|---|
| `src/loader.rs` | decode threads, urgent/background queues, LRU cache, never blocks the UI |
| `src/render.rs` | fit-to-slot scaling, 1- or 2-page layout, invert, draw-list overlay (8x8 bitmap font) |
| `src/host.rs` | the `host` table exposed to Lua (file system, JSON, `show`/`prefetch`, window requests) |
| `src/main.rs` | winit event loop: turns events into `viewer.on_*` calls |
| `lua/lib/*` | pure logic: paths, sorting, navigation maths, keybindings, command registry, lazy tree walking |
| `lua/app.lua` | state, commands, navigation, events |
| `lua/ui/*` | side panel and prompt, drawn with `g.rect` / `g.text` |

## Scripting

* `user_data/keybindings.txt` (plain text, see below; an old `keybindings.json` is converted once) or `user_data/keybindings.lua`
  (returns the same table). Same file as the Electron app. `"-command"` removes a default, the last
  matching entry wins, `when` is `flag`, `!flag`, `&&`, `||` over the app state, `args` are passed on.
* `user_data/init.lua` runs at start with the `app` object: register commands, change state.

```lua
-- user_data/init.lua
local app = ...
app.commands.register('user.first', { title = 'First image', run = function()
    return app.open_first_image_in(app.state.gallery_root)
end })
```
```jsonc
# user_data/keybindings.txt
[ { "key": "home", "command": "user.first" }, { "key": "shift+d", "command": "view.double_page.toggle" } ]
```

Default keys: arrows (page / directory), `ctrl+arrows` (cross directories), `PageUp/PageDown` (skip by the
count set with `s`), `d` double page, `m` manga mode, `i` invert, `f` fullscreen, `n` panel, `a` open a
path, `o` next sort method, `F5` reload scripts, `q` quit. Mouse: left/right click and wheel navigate.

## Behaviour notes

* **Cursor**: hidden after `state.cursor_hide_delay` seconds (default 2, `0` disables; set it from
  `init.lua`) of resting on the image; any mouse move/click shows it again. It never hides over the panel.
* **`ctrl+n`** opens a new window process and sends it the session over its stdin pipe
  (`--state-from-stdin`, no argv size limit): same image or spread, settings, locations, expanded
  directories and panel state. (`app.snapshot()` is the same snapshot `F5` uses.)
* **Gallery keys** use shift: `shift+left/right` cross directories, `shift+up/down` jump to the
  previous/next directory. `shift+click` on a directory opens its first image (in the sorting method that applies there); in a directory too big to read at once it shows the first image that has arrived instead of waiting.
* **History**: `shift+enter` then `left` / `right` goes back / forward through the images you viewed
  (a key sequence, like a vscode chord: write `shift+enter left   nav.history_back` in `keybindings.txt`).
* **Big directories**: an expanded directory contributes at most 200 rows. Scrolling to the "more above/below"
  row slides the window by 100 entries and keeps the row you were looking at in place. The listing is read
  once per expansion and dropped on collapse.
* **Continuous listing**: a directory is read on a background thread (`host.list_dir_start/poll/cancel`).
  The first entries show immediately in arrival order with a "loading..." row; sorting happens only once
  the whole directory has been read.

## End of directory, edges, blacklist, sorting memory

Same behaviour as the Electron app: `shift+home/end`, hold-to-continue feedback at the end (`e` toggles wrap /
next directory, `state.end_action`; needs the host's key-release event `on_key_up`), `shift+delete` /
`shift+enter delete` blacklist (`<config>/blacklist.json`, manager screen on `b`), `shift+o` / `shift+enter o`
remember the sorting method (`<config>/sort_memory.json`). Every directory read goes through
`lua/lib/dirindex.lua` (background thread, shared, cached by mtime).

## Config files and copying

`keybindings.txt`, `blacklist.tsv` (`time  kind  path`), `sort_memory.tsv` and `saved_paths.tsv` are plain text
tables: columns separated by a tab or two or more spaces, `#` comments. Old `.json` files are converted once.
The end-of-directory hold also works with a held mouse click (`on_mouse_up`). `shift+c` / `shift+enter c`
copy the image / directory path through `host.copy_text` (the system clipboard API via the `arboard` crate). There is no title bar menu: winit does not report right clicks on the window frame.

## Mouse, progress line, title bar, settings

- **Floating buttons** (like the Electron app's): hover near the bottom-left / bottom-right corner for `P1`/`P2`/`S-`
  and `N1`/`N2`/`S+` (previous/next directory, previous/next image crossing directories, skip by the skip count),
  and near the top-left for `panel` while the side panel is hidden. Toggle: `view.floating_buttons.toggle`.
- **Skip / jump**: `PageUp`/`PageDown` skip by the skip count, `s` sets it; the side panel has a "jumping" section
  with the same commands.
- **Progress line**: `p` (`view.progress.toggle`) shows a thin line for how far through the directory you are.
  Edge, colour and thickness come from `settings.txt` (below); with right-to-left double pages it grows from the right.
- **Full screen**: move the mouse to the top edge to reveal the current path (and `index/total`).
- **Windows**: the window has no system title bar; the app draws its own (title, minimize/maximize/close, drag,
  double click to maximize, resize at the borders). Right-click the bar (or the full screen path bar) for
  "Copy image path" / "Copy directory path". Elsewhere set `VIEWER_CUSTOM_TITLEBAR=1` to try it.
  (Written without a Windows machine to run it on: please report problems.)
- **`user_data/settings.txt`** (created on first start, plain text, `name<TAB>value`):
  `show_progress`, `progress_edge` (top/bottom/left/right), `progress_color` (`#0f0`), `progress_thickness`,
  `floating_buttons`. Toggles made while running are not written back.

## Code layout

`lib/library.lua` is the single place that lists, filters (images, sub directories, minus the blacklist), sorts and
walks directories; the app, the side panel and the first-image lookup all use it (on top of the shared `dirindex`).
`lib/navigator.lua` holds every way of moving (next/previous, skip, directory jumps, first/last, history, first
image of a directory); `ui/chrome.lua` draws everything around the image.

## Filtering before the read, panel resize and menu

- **Reads leave entries out up front.** `host.list_dir_start(dir, { pixiv = true, exclude = { names } })`: the
  reading thread skips what is not wanted before it even asks the file system about the entry, so the Lua side only
  ever receives what matters. The `pixiv` profile keeps only `<id>_p<page>.<ext>` files (directories stay, they are
  navigated into); the blacklisted entries of that directory are always excluded by name. Changing the blacklist
  invalidates the cached listings.
- **Sorting methods**: all fourteen are implemented. Besides the ones from the Electron app: `filesize` (smallest
  first, directories in front), `group by extension` (extension groups in alphabetical order, no extension first, by
  name inside), `by number` (names that are only digits, by value; the rest after them), `group by file type`
  (directories, then one group per format with jpg/jpeg and tif/tiff merged) and `pixiv group by id` (galleries by
  numeric id, pages in order, other files last). An unknown method in an old session or sort memory falls back to
  the current choice.
- **Side panel**: drag its right edge to resize (kept across `app.reload` and new windows; `panel_width` in
  `settings.txt` sets the starting width). Right click an entry for copy name / path / parent path, blacklist
  image or directory, restore the last blacklisted entry, show the blacklist manager (directories also: open first
  image).
- **Undo a blacklist**: `ctrl+shift+z` (`blacklist.undo`) restores the entry blacklisted last and shows it (a
  directory opens at its first image); repeat to go further back.

## Archives (zip, rar, 7z)

`.zip`/`.cbz`, `.rar`/`.cbr` and `.7z`/`.cb7` files behave like directories: they are listed next to the other
sub directories, `shift+down` and friends walk into them, they expand in the side panel and `open_path` on one shows
its first image. Nothing is extracted: `/a/b/c.zip/sub/1.png` is the entry `sub/1.png` of `/a/b/c.zip` (`src/vfs.rs`
resolves such paths for `host.stat`, `host.list_dir*` and the image loader, `src/archive.rs` reads the formats).
An archive's entry list is read once and kept until the file changes (8 archives are remembered); a zip stays open for
random access, an image of a rar or 7z is decompressed on demand, so very large *solid* archives are slower to
page through. Directories inside an archive are the ones implied by the entry paths. Archives inside archives are not supported. The pixiv profile keeps archives, as directories.
**Passwords.** Password protected archives of all three formats work (zip: ZipCrypto and AES, rar, 7z AES; the tests cover AES zip, rar5
data encryption and 7z, archives with encrypted file names are handled but untested). Opening one, or letting navigation reach it, shows a password prompt at the bottom (typed
characters appear as stars); a wrong password asks again, Esc or an empty answer leaves it alone, and it is not asked
again until you open or expand that archive yourself. A password that worked is kept in memory (never written to
disk by default) and tried on every other archive, so a collection that shares one password asks once.

**Saved and listed passwords.** `passwords.txt` in the config dir is your own list, one password per line, tried
automatically on every locked archive before anything is asked (`#` starts a comment line; a password that starts with
`#` or `\` is written with a `\` in front). With `save_passwords  true` in `settings.txt` every password that you type
and that works is appended to that file. It is plain text, so keep the file private. Trying a long list costs time on
the reading thread (never on the window): 7z derives its key slowly, roughly half a second per wrong password. The reading thread
reports `locked` from `host.list_dir_poll`; `host.archive_unlock(path, password)` tries a password and
`host.archive_of(path)` names the archive a path is in.

Tests: `tests/archives.rs`; the archives are made by code in `tests/common/mod.rs` (zip and 7z with the crates, rar5
written by hand, encryption included, since only the proprietary tool can create rar), so no binary files live in the repository.

## Smooth image switching

Decoding and scaling both happen off the UI thread. Workers decode the images around the one on screen
(`prefetch_count` ahead, two behind), and right after decoding they scale each one to the slot size the window
currently shows (`Loader::set_targets`), so showing a prefetched image is a copy and not a resize. A window resize
queues the cached images for scaling to the new size.

## Building without hogging the CPU

`native/.cargo/config.toml` limits cargo to 2 parallel jobs (half of a 4 core machine). For a one-off, `cargo build -j 1`
or `nice -n 19 cargo build` lowers it further.

## Reads nobody looks at

`dirindex.set_wanted` (called when an image is shown or the panel toggles) pauses background reads of directories
that are neither showing nor expanded in a visible panel (`host.list_dir_pause`, the thread sleeps). Asking for the
directory again resumes it; after 30 seconds paused the read is cancelled (`host.list_dir_cancel`) and starts over
if it is needed later.

## Known limits

* Text uses a built-in 8x8 ASCII font; other characters show as `?`.
* Scaling runs on the UI thread (cached per image and window size); HiDPI scale factors are not applied.
* No EXIF orientation, animated GIF playback, FTP or archives inside archives yet.
