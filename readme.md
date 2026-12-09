# todo/features

- [ ] toggleable scrollbar to show images position in the gallery and to quickly jump to a specific image
- [ ] mutiple images sorting methods (date, name, size, integer in name, etc.)
- [ ] archive support (zip, rar, 7z, tar, etc.)
- [ ] do not extract archives to disk, but read them directly from the archive (enforce by default/design)
- [ ] ftp support
- [ ] do not download images to disk, but read them directly from the ftp server (enforce by default/design)
- [ ] store configed sorting method for specific directory
- [ ] jump to next/previous directory
- [ ] double pages mode
- [ ] toggleable padding in double pages mode
- [ ] detect partially corrupted images and show them as broken
- [ ] delete unwanted images with keyboard shortcut/button (with confirmation by default)
- [ ] recover accidentally deleted images
- [ ] add support for mixed image/sub-directory

# why

- I use OpenComic for a long time. It is a great app. However, it aggressively reads all images of a directory/archive before showing any image. This is a problem for me, because I have a lot of images in my collection and it takes a long time to load them all. I want to see the first image as soon as possible and then load the rest of the images in the background. I store my images in HDD, so it slows down my computer a lot.
- OpenComic does not support ftp. I want to be able to read my images from my ftp server (other computers in my LAN).
- OpenComic aggressively creates thumbnails for all images in a directory/archive. High disk usage and slow loading times.
- OpenComic does not support deleting images. I want to be able to quickly delete unwanted images with a keyboard shortcut.
- No configrable sorting method/keyboard shortcuts for next/previous image.
- I tried to modify OpenComic to my needs, but I was lost in the code.

# design decisions

- I would love to build native app in C, however it would take a lot of time. I want to build it quickly to replace OpenComic so I decided to use Electron.
- Use `/` internally as path separator. Convert to platform specific path separator when calling `fs` related functions.

# usage

- `npm start` – run the viewer. `npm run start:pixiv` – run with the pixiv profile (`lib/profiles.js`).
- `npm test` – unit tests (plain `node --test`, no dependencies).

# keybindings

Defaults live in `lib/keybindings.js`. Override them in `user_data/keybindings.txt` (plain text: `key`, `command`, optional `when` and `args`, separated by a tab or two or more spaces; `#` starts a comment; an old `keybindings.json` is converted on first start):

```jsonc
[
    { "key": "space", "command": "nav.next" },                      // add a binding
    { "key": "right", "command": "-nav.next" },                     // remove a default binding
    { "key": "j", "command": "nav.next_force", "when": "double_page" }, // only while a state flag is set
    { "key": "ctrl+shift+n", "command": "window.new" }
]
```

The last matching binding wins. Run `keybindings.reload` (bind it to a key) to re-read the file. Every command is registered in one place (the `commands` block in `index.js`); buttons use `data-command="..."` in `index.html`.

# new window, cursor, big directories

* `ctrl+n` opens a window that restores the current image/spread, settings, locations and expanded directories
  (`lib/session.js`). The state is sent over IPC after the new page has loaded, not through the URL.
* Gallery navigation uses shift: `shift+left/right` cross directories, `shift+up/down` previous/next directory.
* `shift+enter` then `left`/`right` walks back/forward through viewed images (`lib/history.js`). Key sequences
  are supported in `keybindings.txt`, e.g. `shift+enter left   nav.history_back`.
* Directories are read continuously (`lib/dirstream.js`): the first entries show at once and sorting happens
  after the whole directory has been read.
* The mouse cursor hides after `state.cursor_hide_delay_ms` (2000) of resting on the image and returns on movement.
* Directory listings render at most 200 entries per directory; scrolling to the "more above/below" row slides
  the window (`lib/windowed.js`, `ui/listing.js`).

# end of directory, edges, blacklist, remembered sorting

* `shift+home` / `shift+end`: first / last image of the directory.
* Reaching the end shows feedback (the image bumps, a label and a 2 second bar). Keep the key held until the bar
  is full to continue; `e` toggles what that does: wrap to the first image, or go to the next directory
  (`state.end_action`). Releasing the key cancels. `state.loop_images_in_current_directory` wraps at once instead.
* `shift+delete` blacklists the current image, `shift+enter` then `delete` the current directory. Blacklisted entries
  are hidden from the side panel and navigation (`user_data/blacklist.json`). `b` opens the manager screen where
  each entry has an Undo button.
* `shift+o` remembers the current sorting method for the current directory, `shift+enter` then `o` for the whole
  gallery; pressing it again with the same method forgets it (`user_data/sort_memory.json`). A directory uses its own
  remembered method, else its nearest remembered ancestor, else the global choice.
* All directory reads go through `lib/dirindex.js`: read in chunks, shared by the side panel and navigation, cached
  until the directory's mtime changes. Opening an image in a big directory shows it first; the spread / navigation
  catch up when the read completes. Sorting the side panel keeps you at the entry you were looking at.

# files, mouse hold, copying paths

* `user_data/` holds plain text tables (see `lib/table_text.js`): `keybindings.txt`, `blacklist.tsv`
  (`time  kind  path`, the time of blacklisting is stored), `sort_memory.tsv` (`directory  method`), `saved_paths.tsv`.
  Old `.json` files are converted once and kept as `.json.bak`.
* The end-of-directory hold also works with a held mouse click (left or right); releasing the button cancels it.
  A mouse wheel tick only gives the feedback.
* `shift+c` copies the image path, `shift+enter c` the directory path (commands `path.copy_image` and
  `path.copy_parent`, rebindable). On Windows, right clicking the window title bar offers the same two actions.

# reads nobody looks at

Only the directory that is showing (and directories expanded in a visible side panel) keep being read. When you move
on to another directory, an unfinished read of a big directory pauses (`lib/dirstream.js` `pause/resume`); asking for
it again resumes it, and after 30 seconds without anybody coming back it is given up (`lib/dirindex.js`).

# first image of a directory (shift+click)

`shift+click` on a directory in the side panel opens its first image without expanding it (ctrl+click does nothing
special any more). It uses the sorting method that applies to that directory (remembered or selected). A directory
that cannot be read at once does not freeze the window: the first image among the entries that have arrived is shown,
and the order settles once the read finishes (`lib/first_image.js`).
