-- The side panel: settings toggles, sorting method, and the expandable location tree.
-- Drawn with the host's immediate-mode API (g.rect / g.text), driven by mouse events.
local path = require('lib.path')
local sorting = require('lib.sorting')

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
    text = 0xFFFFFFFF,
    accent = 0x00FF00FF,
}

--- @param app table { state, host, commands, sort_methods }
function M.new(app)
    local panel = { visible = false, scroll = 0, expanded = {}, mouse_x = -1, mouse_y = -1 }
    local state, host = app.state, app.host

    local function bounds(width, height)
        return 0, 0, math.floor(width * 0.5), math.floor(height * 0.6)
    end

    local function children_of(dir)
        local infos = {}
        for _, e in ipairs(host.list_dir(dir) or {}) do
            infos[#infos + 1] = { filename = e.name, filepath = path.join(dir, e.name), is_dir = e.is_dir, mtime = e.mtime, ctime = e.ctime }
        end
        return sorting.sort(infos, state.sorting_method)
    end

    local function add_tree(rows, location, dir, depth)
        for _, info in ipairs(children_of(dir)) do
            rows[#rows + 1] = {
                kind = 'node', path = info.filepath, text = string.rep('  ', depth) .. info.filename,
                is_dir = info.is_dir, root = location, expanded = panel.expanded[info.filepath],
            }
            if info.is_dir and panel.expanded[info.filepath] then
                add_tree(rows, location, info.filepath, depth + 1)
            end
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

        rows[#rows + 1] = { kind = 'heading', text = '-- sorting (o: next) --' }
        for _, method in ipairs(app.sort_methods) do
            local on = method == state.sorting_method
            rows[#rows + 1] = { kind = 'sort', method = method, text = (on and '(*) ' or '( ) ') .. method:gsub('^SORTING_METHOD_', ''), on = on }
        end
        return rows
    end

    local function clamp_scroll(row_count, height)
        local _, _, _, ph = bounds(0, height)
        local max_scroll = math.max(0, row_count * ROW_HEIGHT + PADDING * 2 - ph)
        panel.scroll = math.max(0, math.min(panel.scroll, max_scroll))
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
    end

    function panel.on_wheel(dy, width, height)
        panel.scroll = panel.scroll + (dy > 0 and 1 or -1) * ROW_HEIGHT * 3
        clamp_scroll(#panel.rows(), height)
    end

    local function row_at(rows, y)
        local idx = math.floor((y - PADDING + panel.scroll) / ROW_HEIGHT) + 1
        return rows[idx]
    end

    --- @param ev table { x, y, ctrl }
    function panel.on_click(ev)
        local row = row_at(panel.rows(), ev.y)
        if row == nil then return end

        if row.kind == 'toggle' then
            app.commands.execute('state.toggle', row.key)
        elseif row.kind == 'sort' then
            app.commands.execute('sort.set', row.method)
        elseif row.kind == 'node' then
            if row.is_dir then
                if ev.ctrl then
                    app.open_first_image_in(row.path, row.root)
                else
                    panel.expanded[row.path] = not panel.expanded[row.path] or nil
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

        g.rect(bx, by, bw, bh, COLOR.background)
        g.clip(bx, by, bw, bh)

        local max_chars = math.floor((bw - PADDING * 2) / (8 * TEXT_SCALE))
        for i, row in ipairs(rows) do
            local y = by + PADDING + (i - 1) * ROW_HEIGHT - panel.scroll
            if y + ROW_HEIGHT > by and y < by + bh then
                local hovered = panel.mouse_x >= bx and panel.mouse_x < bx + bw
                    and panel.mouse_y >= y and panel.mouse_y < y + ROW_HEIGHT
                if hovered and row.kind ~= 'heading' then
                    g.rect(bx, y, bw, ROW_HEIGHT, COLOR.hover)
                end

                local color = COLOR.text
                if row.kind == 'heading' then color = COLOR.heading
                elseif row.on or (row.kind == 'node' and row.is_dir) then color = COLOR.accent end

                local prefix = ''
                if row.kind == 'node' and row.is_dir then prefix = row.expanded and 'v ' or '> ' end
                g.text(bx + PADDING, y + 2, truncate(prefix .. row.text, max_chars), color, TEXT_SCALE)
            end
        end
        g.clip()
    end

    return panel
end

return M
