-- The application: state, commands, navigation and event handling.
-- Everything here is plain Lua over the small `host` API (see ../src/host.rs), so it can be
-- tested headless and edited without recompiling.
local path = require('lib.path')
local sorting = require('lib.sorting')
local navigation = require('lib.navigation')
local keybindings = require('lib.keybindings')
local profiles = require('lib.profiles')
local commands_lib = require('lib.commands')
local gallery_lib = require('lib.gallery')
local Panel = require('ui.panel')
local Prompt = require('ui.prompt')
local dirindex_lib = require('lib.dirindex')
local blacklist_lib = require('lib.blacklist')
local sort_memory_lib = require('lib.sort_memory')
local user_files = require('lib.user_files')
local EndIndicator = require('ui.end_indicator')
local BlacklistView = require('ui.blacklist_view')

local M = {}

local TOAST_SECONDS = 3

--- @param host table  the host API
--- @param opts table  { profile = string, config_dir = string }
function M.create(host, opts)
    opts = opts or {}
    local profile = profiles.get(opts.profile)
    local config_dir = opts.config_dir or 'user_data'

    local state = {
        showing_path = nil,       -- the page the reader is on (first image of a spread)
        showing_parent = nil,
        gallery_root = nil,
        locations = {},

        double_page = false,
        double_page_manga_mode = true,        -- right to left: first page on the right
        double_page_event_step_single = true, -- true: one page per step, false: a whole spread
        use_next_image2_fallback = false,
        cache_file_listing = false,
        invert = false,

        sorting_method = profile.default_sorting_method,
        skip_count = nil,
        prefetch_count = 3,
        loop_images_in_current_directory = false, -- wrap around at the end at once (else: hold to wrap)
        end_action = 'wrap', -- holding next at the end: 'wrap' to the first image, or 'next_directory'
        blacklist_manager_open = false,
        cursor_hide_delay = 2, -- seconds the mouse may rest on the image before its cursor hides (0: never)
        last_backward = false,
        listing_cache = nil,
        change_image_lock = false,
    }

    local app = { state = state, host = host, profile = profile, config_dir = config_dir }
    app.sort_methods = profile.sorting_methods or sorting.METHODS
    app.commands = commands_lib.new_registry(state)

    local keymap = {}
    local toast, prompt
    local panel -- created below, once the commands it needs exist
    local sequences = keybindings.new_sequence_matcher(function() return keymap end, state)
    local view_history = require('lib.history').new()
    local cursor = { hidden = false, last_move = nil, x = -1, y = -1 }

    -- ---- feedback ----

    local function notify(message)
        toast = { text = message, expires = host.now() + TOAST_SECONDS }
        host.request_redraw_after(TOAST_SECONDS + 0.05)
    end
    app.notify = notify

    -- ---- mouse cursor: hidden while it rests on the image ----

    local function show_cursor()
        if cursor.hidden then
            cursor.hidden = false
            host.set_cursor_visible(true)
        end
    end

    --- The mouse did something: show the cursor and start the countdown to hide it again.
    local function touch_cursor()
        show_cursor()
        cursor.last_move = host.now()
        if state.cursor_hide_delay > 0 then
            host.request_redraw_after(state.cursor_hide_delay)
        end
    end

    -- ---- persistent data ----

    local dirindex = dirindex_lib.new(host)
    host.mkdir(config_dir)
    local blacklist = blacklist_lib.new(user_files.blacklist_store(config_dir .. '/blacklist.tsv', host))
    local sort_memory = sort_memory_lib.new(user_files.sort_memory_store(config_dir .. '/sort_memory.tsv', host))
    app.dirindex, app.blacklist, app.sort_memory = dirindex, blacklist, sort_memory

    --- The sorting method used inside `dir`: a remembered one, else the global choice.
    local function effective_method(dir)
        return (dir and sort_memory.lookup(dir)) or state.sorting_method
    end
    app.effective_method = effective_method

    -- ---- directory listings ----

    --- Entries of a directory that matter for navigation: sub directories and images, sorted.
    local function relevant_infos(dir, raw)
        local infos = {}
        for _, e in ipairs(raw) do
            if e.is_dir or path.is_image(e.name) then
                local full = path.join(dir, e.name)
                if not blacklist.has(full) then
                    infos[#infos + 1] = { filename = e.name, filepath = full, is_dir = e.is_dir, mtime = e.mtime, ctime = e.ctime }
                end
            end
        end
        return infos
    end

    local function to_entries(infos)
        local out = {}
        for i, info in ipairs(infos) do
            out[i] = { name = info.filename, path = info.filepath, is_dir = info.is_dir }
        end
        return out
    end

    local function list_entries(dir)
        return to_entries(sorting.sort(relevant_infos(dir, dirindex.read_sync(dir)), effective_method(dir)))
    end

    --- Like list_entries but never waits for a big directory: when it cannot be read right away
    --- the entries that have arrived so far are used in arrival order (the second result is false).
    local function list_entries_fast(dir)
        local raw = dirindex.quick(dir)
        if raw then
            return to_entries(sorting.sort(relevant_infos(dir, raw), effective_method(dir))), true
        end
        local partial = dirindex.partial(dir)
        if partial == nil then return {}, true end -- the read failed: nothing to wait for
        return to_entries(relevant_infos(dir, partial)), false
    end

    local gallery = gallery_lib.new(list_entries)

    --- Sorted image files of a directory. With `cache_file_listing` on, the listing is reused
    --- while the directory and sorting method stay the same.
    local function get_sorted_images(dir)
        local cache = state.listing_cache
        if state.cache_file_listing and cache and cache.dir == dir and cache.method == effective_method(dir) then
            return cache.images
        end

        local images = {}
        for _, entry in ipairs(list_entries(dir)) do
            if not entry.is_dir then images[#images + 1] = entry end
        end
        state.listing_cache = state.cache_file_listing and { dir = dir, method = effective_method(dir), images = images } or nil
        return images
    end

    local function index_of(images, name)
        for i, entry in ipairs(images) do
            if entry.name == name then return i end
        end
        return nil
    end

    -- ---- showing images ----

    --- How many images one navigation step moves: a whole spread when single stepping is off.
    local function page_step()
        return (state.double_page and not state.double_page_event_step_single) and 2 or 1
    end

    local function prefetch(images, idx)
        if idx == nil then return end
        local ahead = state.prefetch_count * (state.double_page and 2 or 1)
        local direction = state.last_backward and -1 or 1
        local wanted = {}
        for n = 1, ahead + 1 do -- +1: the second page of a spread
            local entry = images[idx + direction * n]
            if entry then wanted[#wanted + 1] = entry.path end
        end
        for n = 1, 2 do -- going back and forth stays instant
            local behind = images[idx - direction * n]
            if behind then wanted[#wanted + 1] = behind.path end
        end
        host.prefetch(wanted)
    end

    --- Show the page the reader is on. In double page mode the following image of the same
    --- directory is shown next to it.
    --- Only the directories somebody looks at keep reading: the one that is showing and the expanded
    --- ones in the side panel. Other reads pause and are given up after a while (see dirindex).
    local function update_wanted()
        local wanted = { state.showing_parent }
        if panel.visible then
            for _, dir in ipairs(panel.expanded_list()) do wanted[#wanted + 1] = dir end
        end
        dirindex.set_wanted(wanted)
    end
    app.update_wanted = update_wanted

    local show
    function show(file_path, root, options)
        state.pending_first = nil
        file_path = path.normalize(file_path)
        local dir = path.parent(file_path)
        if dir == nil then return false end

        state.showing_path = file_path
        state.showing_parent = dir
        state.gallery_root = root or state.gallery_root or dir

        -- a big directory: show the image now and read the directory in the background
        local images = {}
        if dirindex.quick(dir) then
            images = get_sorted_images(dir)
        else
            dirindex.request(dir, function()
                if state.showing_path == file_path then show(file_path, nil, { record = false }) end
            end)
            host.request_redraw_after(0.05)
        end
        local idx = index_of(images, path.filename(file_path))

        local pages = { file_path }
        if state.double_page and idx and images[idx + 1] then
            pages[2] = images[idx + 1].path
            if state.double_page_manga_mode then pages[1], pages[2] = pages[2], pages[1] end
        end

        if not (options and options.record == false) then
            view_history.record({ path = file_path, root = state.gallery_root })
        end

        update_wanted()
        host.show(pages)
        host.set_title(string.format('%s%s', idx and (idx .. '/' .. #images .. '  ') or '', file_path))
        prefetch(images, idx)
        return true
    end
    app.open_image = function(file_path, root) return show(file_path, root) end

    local function rerender()
        if state.showing_path then show(state.showing_path, nil, { record = false }) end
    end

    --- Show the next/previous image of the directory that is showing.
    --- opts: steps (default: one page), wrap (default true; skipping stops at the ends).
    local function next_image(backward, options)
        options = options or {}
        if state.showing_path == nil then return false end

        local images = get_sorted_images(state.showing_parent)
        if #images == 0 then return false end

        state.nav_hit_end = false
        local wrap = options.wrap
        if wrap == nil then wrap = state.loop_images_in_current_directory end
        local current = index_of(images, path.filename(state.showing_path))
        local target = navigation.target_index({
            current = current, length = #images, backward = backward,
            steps = options.steps or page_step(), wrap = wrap,
        })

        local next = images[target]
        if next == nil or next.path == state.showing_path then
            state.nav_hit_end = true -- the caller shows the end-of-directory feedback
            return false
        end

        state.last_backward = backward
        return show(next.path)
    end

    --- Next/previous image crossing directory boundaries inside the gallery root.
    local function next_image_crossing(backward)
        if state.showing_path == nil then return false end
        local found = gallery.next_image(state.gallery_root, state.showing_path, backward)
        if found == nil or found == state.showing_path then return false end
        state.last_backward = backward
        return show(found)
    end

    local function next_directory(backward)
        if state.showing_path == nil then return false end
        local found = gallery.next_directory_image(state.gallery_root, state.showing_path, backward)
        if found == nil then return false end
        state.last_backward = backward
        return show(found)
    end

    --- Open the first image below `dir` (in the sorting method that applies there). A directory that
    --- is too big to read at once does not freeze the window: the first image that has arrived is
    --- shown right away, and the order settles when the read has finished.
    function app.open_first_image_in(dir, root, retrying)
        dir = path.normalize(dir)
        local incomplete
        local found = gallery.first_image_in(dir, false, function(d)
            local entries, complete = list_entries_fast(d)
            if not complete and #entries == 0 then incomplete = d end
            return entries
        end)

        if found == nil and incomplete then
            -- nothing has arrived yet: try again on every tick until something has (any other
            -- navigation cancels the wait)
            if not retrying then notify('reading ' .. incomplete .. ' ...') end
            state.pending_first = { dir = dir, root = root }
            host.request_redraw_after(0.05)
            return false
        end
        state.pending_first = nil
        if found == nil then
            notify('no image found in ' .. dir)
            return false
        end
        return show(found, root or dir)
    end

    --- Open a file (its directory becomes the gallery) or a directory (it becomes a location).
    function app.open_path(target)
        target = path.normalize(target)
        local info = host.stat(target)
        if info == nil then
            notify('not found: ' .. target)
            return false
        end

        if info.is_dir then
            local known = false
            for _, location in ipairs(state.locations) do known = known or location == target end
            if not known then state.locations[#state.locations + 1] = target end
            return app.open_first_image_in(target, target)
        end
        return show(target, path.parent(target))
    end

    -- ---- keybindings ----

    function app.reload_keymap()
        local user, load_errors = keybindings.load_user_keybindings(config_dir, host.json_decode)
        local built, build_errors = keybindings.build_keymap(keybindings.DEFAULT_KEYBINDINGS, user)

        local problems = {}
        for _, list in ipairs({ load_errors, build_errors }) do
            for _, p in ipairs(list) do problems[#problems + 1] = p end
        end
        for _, entry in ipairs(built) do
            if not app.commands.has(entry.command) then
                problems[#problems + 1] = string.format('keybinding "%s": unknown command "%s"', entry.chord, entry.command)
            end
        end

        for _, p in ipairs(problems) do io.stderr:write(p, '\n') end
        if #problems > 0 then notify(problems[1]) end
        keymap = built
        return keymap
    end

    function app.get_keymap() return keymap end

    -- ---- end of directory feedback + blacklist manager ----

    local holdable = false -- the current input is a key (it can be held), not the mouse
    local function describe_end_action(backward)
        if state.end_action == 'next_directory' then
            return backward and 'go to the previous directory' or 'go to the next directory'
        end
        return backward and 'go to the last image' or 'go back to the first image'
    end

    local end_indicator
    end_indicator = EndIndicator.new({
        host = host,
        describe = describe_end_action,
        on_complete = function(backward)
            if state.end_action == 'next_directory' then
                app.commands.execute(backward and 'nav.previous_directory' or 'nav.next_directory')
            else
                app.commands.execute(backward and 'nav.last' or 'nav.first') -- wrap around
            end
        end,
    })
    app.end_indicator = end_indicator

    local blacklist_view
    -- ---- commands ----

    panel = Panel.new(app)
    app.panel = panel

    local function open_prompt(options)
        prompt = Prompt.new({
            label = options.label,
            numeric = options.numeric,
            on_submit = function(text)
                prompt = nil
                options.on_submit(text)
            end,
        })
        return true
    end

    local TOGGLEABLE = {
        double_page = rerender,
        double_page_manga_mode = rerender,
        double_page_event_step_single = function() end,
        use_next_image2_fallback = function() end,
        cache_file_listing = function() state.listing_cache = nil end,
    }

    local function toggle_flag(key)
        local after = TOGGLEABLE[key]
        if after == nil then return false end
        state[key] = not state[key]
        after()
        return true
    end

    local function set_sorting_method(method)
        for _, known in ipairs(app.sort_methods) do
            if known == method then
                state.sorting_method = method
                state.listing_cache = nil
                panel.invalidate()
                rerender()
                return true
            end
        end
        return false
    end

    local function skip(backward, count)
        local steps = count or state.skip_count
        if steps == nil then
            notify('set the skip count first (s)')
            return false
        end
        return next_image(backward, { steps = steps, wrap = false })
    end

    local function register(id, definition) app.commands.register(id, definition) end

    register('window.new', { title = 'Open a new window showing the same image with the same settings', run = function() host.spawn_window(app.snapshot()) return true end })
    register('app.quit', { title = 'Quit', run = function() host.quit() return true end })
    register('app.reload', { title = 'Reload the Lua scripts', run = function() host.request_reload(app.snapshot()) return true end })
    register('popup.toggle', { title = 'Show/hide the side panel', run = function() panel.toggle() update_wanted() return true end })

    --- next/previous image; at the end of the directory this shows the hold-to-continue feedback
    local function step(backward)
        local moved = next_image(backward) or (state.use_next_image2_fallback and next_image_crossing(backward))
        if moved then
            end_indicator.clear()
            return moved
        end
        if state.nav_hit_end then
            end_indicator.reached(backward, holdable)
            return true
        end
        return moved
    end
    register('nav.next', { title = 'Next image', locked = true, run = function() return step(false) end })
    register('nav.previous', { title = 'Previous image', locked = true, run = function() return step(true) end })

    --- First / last image of the directory that is showing.
    local function show_edge(last)
        if state.showing_path == nil then return false end
        local images = get_sorted_images(state.showing_parent)
        local target = images[last and #images or 1]
        if target == nil or target.path == state.showing_path then return false end
        end_indicator.clear()
        return show(target.path)
    end
    register('nav.first', { title = 'First image of the directory', locked = true, run = function() return show_edge(false) end })
    register('nav.last', { title = 'Last image of the directory', locked = true, run = function() return show_edge(true) end })
    register('nav.end_action.toggle', { title = 'At the end: hold to wrap to the beginning / go to the next directory', run = function()
        state.end_action = state.end_action == 'wrap' and 'next_directory' or 'wrap'
        end_indicator.message('At the end: ' .. describe_end_action(false))
        return true
    end })

    -- ---- blacklist ----

    local function after_blacklist()
        state.listing_cache = nil
        panel.refresh()
    end

    local function show_or_clear(target)
        if target then return show(target, nil) end
        state.showing_path, state.showing_parent = nil, nil
        host.show({})
        host.set_title('')
        return true
    end

    register('image.blacklist', { title = 'Blacklist the current image', locked = true, run = function()
        if state.showing_path == nil then return false end
        local dir, current = state.showing_parent, state.showing_path
        local before = get_sorted_images(dir)
        local idx = index_of(before, path.filename(current)) or 1

        blacklist.add(current, 'image')
        after_blacklist()

        local images = get_sorted_images(dir)
        local neighbour = images[math.min(idx, #images)]
        if neighbour then return show_or_clear(neighbour.path) end
        return next_directory(false) or show_or_clear(nil)
    end })

    register('directory.blacklist', { title = 'Blacklist the current directory', locked = true, run = function()
        if state.showing_path == nil then return false end
        -- move out first: the neighbour search needs the current directory to still be listed
        local dir = state.showing_parent
        local moved = next_directory(false)
        blacklist.add(dir, 'directory')
        after_blacklist()
        return moved or show_or_clear(nil)
    end })

    blacklist_view = BlacklistView.new({ blacklist = blacklist, on_restore = after_blacklist })
    local function sync_manager_flag() state.blacklist_manager_open = blacklist_view.open end
    register('blacklist.manager.toggle', { title = 'Show/hide the blacklist manager', run = function() blacklist_view.toggle() sync_manager_flag() return true end })
    register('blacklist.manager.close', { title = 'Close the blacklist manager', run = function() blacklist_view.close() sync_manager_flag() return true end })

    -- ---- copying paths ----

    --- Copy the path of the image that is showing (or of its directory) to the clipboard.
    local function copy_path(parent)
        if state.showing_path == nil then return false end
        local text = parent and state.showing_parent or state.showing_path
        if not host.copy_text(text) then
            notify('could not access the clipboard')
            return false
        end
        end_indicator.message('Copied ' .. text)
        return true
    end
    register('path.copy_image', { title = 'Copy the path of the current image', run = function() return copy_path(false) end })
    register('path.copy_parent', { title = "Copy the path of the current image's directory", run = function() return copy_path(true) end })

    -- ---- remembered sorting ----

    --- Remember (or forget, when already remembered) the current sorting method for a directory or the gallery.
    register('sort.remember', { title = 'Always use the current sorting method for this directory/gallery (toggle)', run = function(scope)
        if state.showing_path == nil then return false end
        local dir = scope == 'gallery' and (state.gallery_root or state.showing_parent) or state.showing_parent
        local method = state.sorting_method
        if sort_memory.owner(dir) == dir and sort_memory.lookup(dir) == method then
            sort_memory.forget(dir)
            end_indicator.message('Sorting no longer remembered for ' .. dir)
        else
            sort_memory.set(dir, method)
            end_indicator.message('Always using ' .. method:gsub('^SORTING_METHOD_', '') .. ' for ' .. dir)
        end
        state.listing_cache = nil
        panel.invalidate()
        rerender()
        return true
    end })
    register('nav.next_force', { title = 'Next image, crossing directories', locked = true, run = function() return next_image_crossing(false) end })
    register('nav.previous_force', { title = 'Previous image, crossing directories', locked = true, run = function() return next_image_crossing(true) end })
    register('nav.next_directory', { title = 'First image of the next directory', locked = true, run = function() return next_directory(false) end })
    register('nav.previous_directory', { title = 'First image of the previous directory', locked = true, run = function() return next_directory(true) end })
    local function show_from_history(entry)
        if entry == nil then return false end
        return show(entry.path, entry.root, { record = false })
    end
    register('nav.history_back', { title = 'Back to the previously viewed image', locked = true, run = function() return show_from_history(view_history.back()) end })
    register('nav.history_forward', { title = 'Forward to the next viewed image', locked = true, run = function() return show_from_history(view_history.forward()) end })
    register('nav.skip_next', { title = 'Skip forward by the skip count (or the argument)', locked = true, run = function(count) return skip(false, count) end })
    register('nav.skip_previous', { title = 'Skip backward by the skip count (or the argument)', locked = true, run = function(count) return skip(true, count) end })
    register('nav.skip_count.set', { title = 'Type the skip count', run = function()
        return open_prompt({ label = 'skip count: ', numeric = true, on_submit = function(text)
            local count = navigation.parse_skip_count(text)
            if count == nil then notify('skip count must be a positive integer') return end
            state.skip_count = count
            notify('skip count: ' .. count)
        end })
    end })

    register('view.fullscreen.toggle', { title = 'Toggle full screen', run = function() host.toggle_fullscreen() return true end })
    register('view.invert.toggle', { title = 'Invert image colours', run = function()
        state.invert = not state.invert
        host.set_invert(state.invert)
        return true
    end })
    register('view.double_page.toggle', { title = 'Toggle double page mode', run = function() return toggle_flag('double_page') end })
    register('view.double_page.manga_mode.toggle', { title = 'Toggle right-to-left double pages', run = function() return toggle_flag('double_page_manga_mode') end })
    register('state.toggle', { title = 'Toggle a setting (argument: its name)', run = toggle_flag })

    register('sort.set', { title = 'Set the sorting method (argument: its name)', run = set_sorting_method })
    register('sort.cycle', { title = 'Next sorting method', run = function()
        local methods = app.sort_methods
        for i, method in ipairs(methods) do
            if method == state.sorting_method then
                local next_method = methods[i % #methods + 1]
                notify('sorting: ' .. next_method:gsub('^SORTING_METHOD_', ''))
                return set_sorting_method(next_method)
            end
        end
        return set_sorting_method(methods[1])
    end })

    register('location.add', { title = 'Open a file or directory by typing its path', run = function()
        return open_prompt({ label = 'open: ', on_submit = function(text)
            if text ~= '' then app.open_path(text) end
        end })
    end })
    register('keybindings.reload', { title = 'Reload user_data/keybindings.txt', run = function() app.reload_keymap() return true end })

    -- ---- events from the host ----

    --- @param ev table { key, text?, ctrl, shift, alt, meta }
    function app.on_key(ev)
        if prompt then
            local result = prompt.on_key(ev)
            if result == 'cancel' then prompt = nil end
            return
        end

        local chord = keybindings.event_to_chord(ev)
        if chord == nil then return end -- a lone modifier does not break a pending sequence

        if blacklist_view.open and (chord == 'escape' or chord == 'b') then
            app.commands.execute('blacklist.manager.close')
            return
        end

        local binding = sequences.feed(chord)
        if binding then
            holdable = true
            app.commands.execute(binding.command, table.unpack(binding.args))
            holdable = false
        end
    end

    --- A key or mouse button was released: a hold at the end of the directory is cancelled.
    function app.on_key_up() end_indicator.release() end
    function app.on_mouse_up() end_indicator.release() end

    function app.on_text(text)
        if prompt then prompt.on_text(text) end
    end

    --- @param ev table { button = 'left'|'right'|'middle', x, y, ctrl }
    function app.on_mouse(ev)
        touch_cursor()
        local width, height = host.window_size()
        if blacklist_view.open then
            if ev.button == 'left' then
                blacklist_view.on_click(ev.x, ev.y, width, height)
                sync_manager_flag()
            end
            return
        end
        if panel.contains(ev.x, ev.y, width, height) then
            if ev.button == 'left' then panel.on_click(ev) end
            return
        end

        holdable = true -- a held click at the end of the directory works like a held key
        if ev.button == 'left' then app.commands.execute('nav.next')
        elseif ev.button == 'right' then app.commands.execute('nav.previous') end
        holdable = false
    end

    function app.on_mouse_move(x, y)
        panel.on_move(x, y)
        cursor.x, cursor.y = x, y
        touch_cursor()
    end

    --- The mouse left the window: show the cursor again and stop the countdown.
    function app.on_mouse_leave()
        cursor.last_move = nil
        show_cursor()
        panel.on_move(-1, -1)
    end

    --- Called when a timer set with host.request_redraw_after fires.
    function app.on_tick(now)
        dirindex.poll_all()
        local waiting = state.pending_first
        if waiting then app.open_first_image_in(waiting.dir, waiting.root, true) end
        if dirindex.busy() then host.request_redraw_after(0.05)
        elseif dirindex.has_paused() then host.request_redraw_after(2) end -- to notice when a pause has lasted too long
        end_indicator.tick(now)

        local delay = state.cursor_hide_delay
        if delay <= 0 or cursor.hidden or cursor.last_move == nil then return end

        local remaining = cursor.last_move + delay - now
        if remaining > 0.001 then
            host.request_redraw_after(remaining) -- an older timer fired early
            return
        end

        local width, height = host.window_size()
        if panel.contains(cursor.x, cursor.y, width, height) then return end -- resting on the panel
        cursor.hidden = true
        host.set_cursor_visible(false)
    end

    --- @param dy number positive when scrolling down
    function app.on_wheel(dy, x, y)
        touch_cursor()
        local width, height = host.window_size()
        if blacklist_view.open then
            blacklist_view.on_wheel(dy, height)
        elseif panel.contains(x, y, width, height) then
            panel.on_wheel(dy, width, height)
        else
            app.commands.execute(dy > 0 and 'nav.next' or 'nav.previous')
        end
    end

    function app.on_drop(dropped)
        app.open_path(dropped)
    end

    function app.on_draw(g)
        dirindex.poll_all()
        if dirindex.busy() then host.request_redraw_after(0.05) end
        panel.draw(g)
        end_indicator.draw(g)
        blacklist_view.draw(g)

        if prompt then
            prompt.draw(g)
        elseif toast and host.now() < toast.expires then
            local scale = 2
            g.rect(0, g.height - (8 * scale + 12), g.width, 8 * scale + 12, 0x000000AA)
            g.text(8, g.height - (8 * scale + 6), toast.text, 0xFFFF00FF, scale)
        end
    end

    -- ---- session ----

    --- A JSON string that survives a script reload (see app.reload / host.request_reload).
    function app.snapshot()
        return host.json_encode({
            showing_path = state.showing_path, gallery_root = state.gallery_root, locations = state.locations,
            double_page = state.double_page, double_page_manga_mode = state.double_page_manga_mode,
            double_page_event_step_single = state.double_page_event_step_single,
            use_next_image2_fallback = state.use_next_image2_fallback, cache_file_listing = state.cache_file_listing,
            invert = state.invert, sorting_method = state.sorting_method, skip_count = state.skip_count,
            panel_visible = panel.visible, panel_expanded = panel.expanded_list(), panel_scroll = panel.scroll,
        })
    end

    local function restore(snapshot)
        local ok, saved = pcall(host.json_decode, snapshot)
        if not ok or type(saved) ~= 'table' then return false end
        for _, key in ipairs({ 'double_page', 'double_page_manga_mode', 'double_page_event_step_single',
            'use_next_image2_fallback', 'cache_file_listing', 'invert', 'sorting_method', 'skip_count', 'locations' }) do
            if saved[key] ~= nil then state[key] = saved[key] end
        end
        host.set_invert(state.invert)
        panel.visible = saved.panel_visible and true or false
        panel.restore(saved.panel_expanded, saved.panel_scroll)
        if saved.showing_path then show(saved.showing_path, saved.gallery_root) end
        return true
    end

    local function load_saved_locations()
        local file = io.open(config_dir .. '/saved_paths.tsv', 'r')
        if file == nil then return end
        for line in file:lines() do
            if line ~= '' and line:sub(1, 1) ~= '#' then state.locations[#state.locations + 1] = path.normalize(line) end
        end
        file:close()
    end

    --- Run user_data/init.lua, if present, with `app` as its argument: register commands, tweak state.
    local function run_user_script()
        local chunk = loadfile(config_dir .. '/init.lua')
        if chunk == nil then return end
        local ok, err = pcall(chunk, app)
        if not ok then
            io.stderr:write('init.lua: ', tostring(err), '\n')
            notify('init.lua: ' .. tostring(err))
        end
    end

    --- @param args table { path = string|nil }
    function app.start(args)
        load_saved_locations()
        run_user_script()
        app.reload_keymap()

        local snapshot = host.stash_get()
        if snapshot and restore(snapshot) then return end

        if args and args.path then
            if not app.open_path(args.path) then panel.visible = true end
        else
            panel.visible = true
        end
    end

    return app
end

return M
