-- The side panel: the location tree, settings toggles and the sorting method.
-- Drawn with the host's immediate-mode API (g.rect / g.text), driven by mouse events.
--
-- Large directories: a directory only ever contributes `page_size` rows. When the reader scrolls to
-- the "more above/below" row at the edge of its window, the window slides by `step` entries.
-- Listings are read once per expansion and dropped when the directory is collapsed.
local path = require('lib.path')
local windowed = require('lib.windowed')

local M = {}

local ROW_HEIGHT = 20
local TEXT_SCALE = 2
local PADDING = 8

local TOGGLES = {
    'double_page',
    'double_page_manga_mode',
    'double_page_event_step_single',
    'use_next_image2_fallback',
    'cache_file_listing',
    'show_progress',
    'floating_buttons',
}

--- Cut `s` to at most `max_chars` UTF-8 characters, marking the cut with "~".
local function truncate(s, max_chars)
    if utf8.len(s) == nil or utf8.len(s) <= max_chars then return s end
    return s:sub(1, utf8.offset(s, max_chars) - 1) .. '~'
end

local COLOR = {
    background = 0x000000DD,
    hover = 0x00FF0033,
    heading = 0x888888FF,
    more = 0x888888FF,
    text = 0xFFFFFFFF,
    accent = 0x00FF00FF,
}

--- @param app table { state, host, commands, sort_methods }
--- @param options table|nil { page_size, step }
function M.new(app, options)
    options = options or {}
    local page_size = options.page_size or windowed.PAGE_SIZE
    local step = options.step or windowed.STEP

    local panel = { visible = false, scroll = 0, expanded = {}, dirs = {}, mouse_x = -1, mouse_y = -1, resizing = false }
    local state, host = app.state, app.host
    if (state.panel_width or 0) > 0 then panel.width = state.panel_width end -- nil: half the window

    --- The panel starts below the custom title bar, when there is one.
    local function top() return app.chrome and app.chrome.inset() or 0 end

    local MIN_WIDTH = 160
    local GRAB = 5 -- pixels around the right edge that start a resize

    local function panel_width(width)
        local w = panel.width or math.floor(width * 0.5)
        return math.max(MIN_WIDTH, math.min(w, width - 40))
    end

    local function bounds(width, height)
        return 0, top(), panel_width(width), math.floor(height * 0.6)
    end

    local function info_of(e)
        return { filename = e.name, is_dir = e.is_dir, mtime = e.mtime, ctime = e.ctime, size = e.size }
    end

    --- Row context remembered from the last rows() call, to find where the reader is looking.
    local last_rows = {}

    --- The entry the reader is looking at (first node of this directory in view), for keeping the
    --- view steady when the listing is re-ordered. nil at the top of the directory.
    local function view_anchor(dir, d)
        local first = math.max(1, math.floor((0 - PADDING + panel.scroll) / ROW_HEIGHT) + 1)
        for i = first, #last_rows do
            local row = last_rows[i]
            if row.kind == 'node' and row.parent == dir then
                local at = nil
                for k, child in ipairs(d.children) do
                    if child.filename == path.filename(row.path) then at = k break end
                end
                if at == nil then return nil end
                if at - 1 == d.offset and d.offset == 0 then return nil end
                return { filename = path.filename(row.path), path = row.path, row_in_window = at - 1 - d.offset,
                         screen_y = PADDING + (i - 1) * ROW_HEIGHT - panel.scroll }
            end
        end
        return nil
    end

    --- Pull what the background read has produced so far. Entries show in arrival order while the
    --- directory is still being read; once complete they are sorted, and the window moves to where
    --- the reader was looking.
    local function poll(dir, d)
        if d.job == nil then return end
        app.dirindex.poll(d.job)
        if d.job.cancelled then return true end -- the read was given up while nobody looked: start over

        local entries = d.job.entries
        for i = d.consumed + 1, #entries do
            local e = entries[i]
            if not app.blacklist.has(path.join(dir, e.name)) then d.children[#d.children + 1] = info_of(e) end
        end
        d.consumed = #entries

        if d.job.done then
            d.loading = false
            d.job = nil
            local anchor = view_anchor(dir, d)
            -- by name first (what readdir gives), so methods with ties stay deterministic
            table.sort(d.children, function(x, y) return x.filename < y.filename end)
            d.children = app.library.sort(dir, d.children)
            d.offset = 0
            if anchor then
                for k, child in ipairs(d.children) do
                    if child.filename == anchor.filename then
                        d.offset = math.max(0, k - 1 - anchor.row_in_window)
                        panel.pending_anchor = anchor
                        break
                    end
                end
            end
        end
    end

    --- Children of an expanded directory: read once by the shared directory index (background
    --- thread), so the first entries show at once; the rest keeps loading and is sorted when complete.
    local dir_state
    function dir_state(dir)
        local d = panel.dirs[dir]
        if d == nil then
            d = { children = {}, consumed = 0, offset = 0, loading = true }
            d.job = app.dirindex.request(dir)
            panel.dirs[dir] = d
        end
        if poll(dir, d) then
            panel.dirs[dir] = nil
            return dir_state(dir)
        end
        return d
    end

    --- Collapsing / invalidating just drops our view of a read; the shared read finishes and is cached.
    local function cancel_loading() end

    --- True while any expanded directory is still being read.
    function panel.is_loading()
        for _, d in pairs(panel.dirs) do
            if d.loading then return true end
        end
        return false
    end

    local function add_tree(rows, location, dir, depth)
        local d = dir_state(dir)
        local win = windowed.window_for(#d.children, d.offset, page_size)
        d.offset = win.offset
        local indent = string.rep('  ', depth)

        if d.loading then
            rows[#rows + 1] = { kind = 'status', text = string.format('%sloading... %d entries (sorted when complete)', indent, #d.children) }
        end
        if win.before > 0 then
            rows[#rows + 1] = { kind = 'more', dir = dir, direction = 'up', text = string.format('%s^ %d more above', indent, win.before) }
        end

        for i = win.first, win.last do
            local info = d.children[i]
            local child = path.join(dir, info.filename)
            rows[#rows + 1] = {
                kind = 'node', path = child, text = indent .. info.filename, parent = dir,
                is_dir = info.is_dir, root = location, expanded = panel.expanded[child],
            }
            if info.is_dir and panel.expanded[child] then
                add_tree(rows, location, child, depth + 1)
            end
        end

        if win.after > 0 then
            rows[#rows + 1] = { kind = 'more', dir = dir, direction = 'down', text = string.format('%sv %d more below', indent, win.after) }
        end
    end

    function panel.rows()
        local rows = { { kind = 'heading', text = '-- locations (a: open path) --' } }
        for _, location in ipairs(state.locations) do
            rows[#rows + 1] = { kind = 'node', path = location, text = location, is_dir = true, root = location, expanded = panel.expanded[location] }
            if panel.expanded[location] then
                add_tree(rows, location, location, 1)
            end
        end

        rows[#rows + 1] = { kind = 'heading', text = '-- settings --' }
        for _, key in ipairs(TOGGLES) do
            rows[#rows + 1] = { kind = 'toggle', key = key, text = (state[key] and '[x] ' or '[ ] ') .. key, on = state[key] }
        end

        rows[#rows + 1] = { kind = 'heading', text = '-- jumping --' }
        local count = state.skip_count
        rows[#rows + 1] = { kind = 'command', command = 'nav.skip_count.set', text = 'skip count: ' .. (count or 'not set') .. ' (click to type, s)' }
        rows[#rows + 1] = { kind = 'command', command = 'nav.skip_previous', text = '<< skip back ' .. (count or '?') .. ' (pageup)' }
        rows[#rows + 1] = { kind = 'command', command = 'nav.skip_next', text = '>> skip forward ' .. (count or '?') .. ' (pagedown)' }

        rows[#rows + 1] = { kind = 'heading', text = '-- sorting (o: next) --' }
        for _, method in ipairs(app.sort_methods) do
            local on = method == state.sorting_method
            rows[#rows + 1] = { kind = 'sort', method = method, text = (on and '(*) ' or '( ) ') .. method:gsub('^SORTING_METHOD_', ''), on = on }
        end
        last_rows = rows
        if panel.pending_anchor then
            local anchor = panel.pending_anchor
            panel.pending_anchor = nil
            for i, r in ipairs(rows) do
                if r.path == anchor.path then
                    panel.scroll = math.max(0, PADDING + (i - 1) * ROW_HEIGHT - anchor.screen_y)
                    break
                end
            end
        end
        return rows
    end

    local function clamp_scroll(row_count, height)
        local _, _, _, ph = bounds(0, height)
        local max_scroll = math.max(0, row_count * ROW_HEIGHT + PADDING * 2 - ph)
        panel.scroll = math.max(0, math.min(panel.scroll, max_scroll))
    end

    local function row_index_at(y)
        return math.floor((y - PADDING + panel.scroll) / ROW_HEIGHT) + 1
    end

    --- Slide a directory's window; keep the row the reader is looking at where it was on screen.
    local function shift_window(rows, idx)
        local row = rows[idx]
        local d = panel.dirs[row.dir]
        if d == nil then return false end

        local total = #d.children
        local next_offset = row.direction == 'down'
            and windowed.advance(total, d.offset, step, page_size)
            or windowed.retreat(total, d.offset, step, page_size)
        if next_offset == d.offset then return false end

        -- the neighbouring entry (next to the edge that was reached) is the anchor
        local anchor_idx = row.direction == 'down' and idx - 1 or idx + 1
        local anchor_path = rows[anchor_idx] and rows[anchor_idx].path
        local screen_y = PADDING + (anchor_idx - 1) * ROW_HEIGHT - panel.scroll

        d.offset = next_offset
        if anchor_path then
            for i, r in ipairs(panel.rows()) do
                if r.path == anchor_path then
                    panel.scroll = PADDING + (i - 1) * ROW_HEIGHT - screen_y
                    break
                end
            end
        end
        return true
    end

    --- If a "more" row is on screen, load the next window (once per call).
    function panel.load_more_if_visible(height)
        local rows = panel.rows()
        clamp_scroll(#rows, height)
        local _, _, _, ph = bounds(0, height)
        local first = row_index_at(0)
        local last = row_index_at(ph - 1)
        for idx = math.max(1, first), math.min(#rows, last) do
            if rows[idx].kind == 'more' and shift_window(rows, idx) then
                clamp_scroll(#panel.rows(), height)
                return true
            end
        end
        return false
    end

    function panel.contains(x, y, width, height)
        if not panel.visible then return false end
        local bx, by, bw, bh = bounds(width, height)
        return x >= bx and x < bx + bw and y >= by and y < by + bh
    end

    function panel.toggle()
        panel.visible = not panel.visible
    end

    function panel.on_move(x, y)
        panel.mouse_x, panel.mouse_y = x, y
        if panel.resizing then
            local width = host.window_size()
            panel.width = math.max(MIN_WIDTH, math.min(x, width - 40))
        end
    end

    --- A press on the right edge of the panel starts a resize (follow with on_move, finish with end_resize).
    function panel.begin_resize(x, y, width, height)
        if not panel.visible then return false end
        local bx, by, bw, bh = bounds(width, height)
        if y < by or y >= by + bh or math.abs(x - (bx + bw)) > GRAB then return false end
        panel.resizing = true
        return true
    end

    function panel.end_resize() panel.resizing = false end

    --- Right click: a menu with what can be done with the entry under the mouse.
    function panel.on_context(ev)
        local row = last_rows[row_index_at(ev.y - top())]
        if row == nil or row.kind ~= 'node' then return end

        local name = path.filename(row.path) or row.path
        local items = {
            { label = 'Copy name', run = function() app.copy_text(name) end },
            { label = 'Copy path', run = function() app.copy_text(row.path) end },
        }
        local parent = path.parent(row.path)
        if parent then
            items[#items + 1] = { label = 'Copy parent path', run = function() app.copy_text(parent) end }
        end
        if row.is_dir then
            items[#items + 1] = { label = 'Open first image', run = function() app.open_first_image_in(row.path, row.root) end }
        end
        items[#items + 1] = {
            label = row.is_dir and 'Blacklist directory' or 'Blacklist image',
            run = function() app.blacklist_path(row.path, row.is_dir and 'directory' or 'image') end,
        }
        if app.blacklist.latest() then
            items[#items + 1] = { label = 'Restore last blacklisted', run = function() app.commands.execute('blacklist.undo') end }
        end
        items[#items + 1] = { label = 'Show blacklist manager', run = function() app.commands.execute('blacklist.manager.toggle') end }
        app.chrome.open_menu(ev.x, ev.y, items)
    end

    function panel.on_wheel(dy, width, height)
        panel.scroll = panel.scroll + (dy > 0 and 1 or -1) * ROW_HEIGHT * 3
        panel.load_more_if_visible(height)
    end

    --- Forget cached listings (the sorting method changed).
    function panel.invalidate()
        panel.dirs = {}
    end

    --- The blacklist (or the files) changed: read the expanded directories again.
    function panel.refresh()
        app.dirindex.invalidate()
        panel.dirs = {}
    end

    --- Expanded directories, for a session snapshot.
    function panel.expanded_list()
        local out = {}
        for p in pairs(panel.expanded) do out[#out + 1] = p end
        table.sort(out)
        return out
    end

    function panel.restore(expanded, scroll)
        panel.invalidate()
        panel.expanded = {}
        for _, p in ipairs(expanded or {}) do panel.expanded[p] = true end
        panel.scroll = scroll or 0
    end

    --- @param ev table { x, y, shift }
    function panel.on_click(ev)
        local rows = panel.rows()
        local idx = row_index_at(ev.y - top())
        local row = rows[idx]
        if row == nil then return end

        if row.kind == 'toggle' then
            app.commands.execute('state.toggle', row.key)
        elseif row.kind == 'command' then
            app.commands.execute(row.command)
        elseif row.kind == 'sort' then
            app.commands.execute('sort.set', row.method)
        elseif row.kind == 'more' then
            shift_window(rows, idx)
        elseif row.kind == 'node' then
            if row.is_dir then
                if ev.shift then
                    app.open_first_image_in(row.path, row.root)
                elseif panel.expanded[row.path] then
                    panel.expanded[row.path] = nil
                    panel.dirs[row.path] = nil -- free the listing; it is read again on expand
                else
                    app.forget_declined(row.path)
                    panel.expanded[row.path] = true
                end
            elseif path.is_image(row.text) then
                app.open_image(row.path, row.root)
            end
        end
    end

    function panel.draw(g)
        if not panel.visible then return end

        local bx, by, bw, bh = bounds(g.width, g.height)
        local rows = panel.rows()
        clamp_scroll(#rows, g.height)
        if panel.is_loading() then host.request_redraw_after(0.05) end -- keep polling the background reads

        g.rect(bx, by, bw, bh, COLOR.background)
        local near_edge = panel.resizing or (math.abs(panel.mouse_x - (bx + bw)) <= GRAB and panel.mouse_y >= by and panel.mouse_y < by + bh)
        if near_edge then g.rect(bx + bw - 2, by, 2, bh, COLOR.accent) end -- the grip
        g.clip(bx, by, bw, bh)

        local max_chars = math.floor((bw - PADDING * 2) / (8 * TEXT_SCALE))
        local first = math.max(1, row_index_at(0))
        local last = math.min(#rows, row_index_at(bh))
        for i = first, last do
            local row = rows[i]
            local y = by + PADDING + (i - 1) * ROW_HEIGHT - panel.scroll
            local hovered = panel.mouse_x >= bx and panel.mouse_x < bx + bw
                and panel.mouse_y >= y and panel.mouse_y < y + ROW_HEIGHT
            if hovered and row.kind ~= 'heading' and row.kind ~= 'status' then
                g.rect(bx, y, bw, ROW_HEIGHT, COLOR.hover)
            end

            local color = COLOR.text
            if row.kind == 'heading' then color = COLOR.heading
            elseif row.kind == 'more' or row.kind == 'status' then color = COLOR.more
            elseif row.on or (row.kind == 'node' and row.is_dir) then color = COLOR.accent end

            local prefix = ''
            if row.kind == 'node' and row.is_dir then prefix = row.expanded and 'v ' or '> ' end
            g.text(bx + PADDING, y + 2, truncate(prefix .. row.text, max_chars), color, TEXT_SCALE)
        end
        g.clip()
    end

    return panel
end

return M
