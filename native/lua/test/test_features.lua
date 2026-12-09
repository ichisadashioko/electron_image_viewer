-- Windowed directory listing, cursor auto-hide, and copying the session into a new window.
local T = require('test.lib')
local App = require('app')
local windowed = require('lib.windowed')

local function wrap(overrides)
    return setmetatable(overrides, { __index = host })
end

-- ---- windowing maths ----

T.test('window_for clamps and reports hidden entries', function()
    local w = windowed.window_for
    T.eq(w(50, 0), { offset = 0, first = 1, last = 50, before = 0, after = 0 })
    T.eq(w(1000, 0), { offset = 0, first = 1, last = 200, before = 0, after = 800 })
    T.eq(w(1000, 500), { offset = 500, first = 501, last = 700, before = 500, after = 300 })
    T.eq(w(1000, 5000), { offset = 800, first = 801, last = 1000, before = 800, after = 0 })
    T.eq(w(0, 0), { offset = 0, first = 1, last = 0, before = 0, after = 0 })
end)

T.test('advance and retreat stop at the ends', function()
    T.eq(windowed.advance(1000, 0), 100)
    T.eq(windowed.advance(1000, 750), 800)
    T.eq(windowed.advance(1000, 800), 800)
    T.eq(windowed.advance(150, 0), 0)
    T.eq(windowed.retreat(1000, 150), 50)
    T.eq(windowed.retreat(1000, 50), 0)
    T.truthy(windowed.PAGE_SIZE > windowed.STEP, 'windows overlap so the reader keeps context')
end)

-- ---- the panel with a huge directory ----

local root = host.tmp_dir('features')
local big = root .. '/big'
host.mkdir(big)
for i = 0, 999 do host.write_text(string.format('%s/f%04d.png', big, i), 'x') end
host.write_text(big .. '/readme.txt', 'x')
host.mkdir(big .. '/sub')

local function count(rows, kind)
    local n = 0
    for _, r in ipairs(rows) do if r.kind == kind then n = n + 1 end end
    return n
end

local function nodes(rows)
    local out = {}
    for _, r in ipairs(rows) do if r.kind == 'node' and r.path ~= big then out[#out + 1] = r end end
    return out
end

local function find_more(rows, direction)
    for i, r in ipairs(rows) do
        if r.kind == 'more' and r.direction == direction then return i, r end
    end
end

local function new_app(h)
    local app = App.create(h or host, { config_dir = root .. '/cfg' })
    app.start({})
    return app
end

T.test('a huge directory contributes one window of rows, not every entry', function()
    local app = new_app()
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true

    local rows = app.panel.rows()
    T.eq(#nodes(rows), windowed.PAGE_SIZE)
    T.eq(nodes(rows)[1].text:match('%S+'), 'f0000.png')
    local _, more = find_more(rows, 'down')
    T.eq(more.text, '  v ' .. (1002 - windowed.PAGE_SIZE) .. ' more below')
    T.eq(find_more(rows, 'up'), nil)
end)

T.test('scrolling slides the window down and back up, keeping the view steady', function()
    local app = new_app()
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true

    local function first_visible_node(panel)
        local rows = panel.rows()
        local idx = math.floor((0 - 8 + panel.scroll) / 20) + 1 + 2 -- a row a bit below the panel's top edge
        idx = math.max(idx, 1)
        for i = idx, #rows do
            if rows[i].kind == 'node' then return i, rows[i] end
        end
    end

    local shifted
    for _ = 1, 200 do
        local before_idx, before_row = first_visible_node(app.panel)
        local before_y = 8 + (before_idx - 1) * 20 - app.panel.scroll
        app.on_wheel(1, 20, 20)
        if find_more(app.panel.rows(), 'up') then
            shifted = { row = before_row, y = before_y }
            break
        end
    end
    T.truthy(shifted, 'the window slid after scrolling to the bottom edge')

    local rows = app.panel.rows()
    T.eq(#nodes(rows), windowed.PAGE_SIZE, 'still one window of rows')
    local _, above = find_more(rows, 'up')
    T.eq(above.text, '  ^ 100 more above')
    -- the row the reader was looking at is still where it was on screen
    for i, r in ipairs(rows) do
        if r.path == shifted.row.path then
            local y = 8 + (i - 1) * 20 - app.panel.scroll
            -- the wheel step itself moved the view up by 3 rows (60px); the window slide added nothing on top of that
            T.truthy(math.abs(y - (shifted.y - 60)) < 20, 'the same entry stays in place (' .. y .. ' vs ' .. (shifted.y - 60) .. ')')
        end
    end

    -- now back up to the top of the window
    for _ = 1, 400 do
        app.on_wheel(-1, 20, 20)
        if not find_more(app.panel.rows(), 'up') then break end
    end
    T.eq(find_more(app.panel.rows(), 'up'), nil, 'scrolled back to the first window')
    T.eq(nodes(app.panel.rows())[1].text:match('%S+'), 'f0000.png')
end)

T.test('the end of the directory is reachable and has no "more below" row', function()
    local app = new_app()
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true
    for _ = 1, 2000 do app.on_wheel(1, 20, 20) end
    local rows = app.panel.rows()
    T.eq(find_more(rows, 'down'), nil)
    T.eq(#nodes(rows), windowed.PAGE_SIZE)
    T.eq(nodes(rows)[#nodes(rows)].text:match('%S+'), 'sub')
end)

T.test('the listing is read once per expansion, not per frame', function()
    local calls = 0
    local counting = wrap({ list_dir = function(dir)
        if dir == big then calls = calls + 1 end
        return host.list_dir(dir)
    end })
    local app = new_app(counting)
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true

    local g = { width = 1280, height = 720, rect = function() end, text = function() end, clip = function() end, measure = function() return 0 end }
    for _ = 1, 20 do app.on_draw(g) end
    for _ = 1, 5 do app.on_wheel(1, 20, 20) end
    T.eq(calls, 1)

    -- collapsing drops the listing; expanding reads it again
    app.panel.scroll = 0
    app.on_mouse({ button = 'left', x = 20, y = 8 + 1 * 20 + 5 }) -- row 2: the location
    T.eq(app.panel.dirs[big], nil)
    app.on_mouse({ button = 'left', x = 20, y = 8 + 1 * 20 + 5 })
    app.on_draw(g)
    T.eq(calls, 2)

    -- a sorting change invalidates cached listings
    app.commands.execute('sort.set', 'SORTING_METHOD_BY_INT_GROUPS')
    T.eq(app.panel.dirs[big], nil)
end)

T.test('clicking a "more" row slides the window too', function()
    local app = new_app()
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true
    local idx = find_more(app.panel.rows(), 'down')
    app.panel.scroll = math.max(0, (idx - 8) * 20) -- bring it into the panel
    local rows = app.panel.rows()
    idx = find_more(rows, 'down')
    app.on_mouse({ button = 'left', x = 20, y = 8 + (idx - 1) * 20 + 5 - app.panel.scroll })
    T.truthy(find_more(app.panel.rows(), 'up'))
end)

-- ---- cursor ----

T.test('the cursor hides after resting on the image and returns on movement', function()
    local now, visible, timers = 0, nil, {}
    local fake = wrap({
        now = function() return now end,
        set_cursor_visible = function(v) visible = v end,
        request_redraw_after = function(s) timers[#timers + 1] = s end,
        window_size = function() return 1280, 720 end,
    })
    local app = new_app(fake)
    T.eq(app.state.cursor_hide_delay, 2)
    app.panel.visible = false

    app.on_mouse_move(900, 500)
    T.eq(timers[#timers], 2, 'a timer was set for the rest delay')
    T.eq(visible, nil)

    now = 1
    app.on_tick(now)
    T.eq(visible, nil, 'not rested long enough')
    T.eq(math.abs(timers[#timers] - 1) < 1e-6, true, 'rescheduled for the remaining time')

    now = 2.05
    app.on_tick(now)
    T.eq(visible, false, 'hidden after resting')

    app.on_mouse_move(901, 500)
    T.eq(visible, true, 'shown right back on movement')

    now = 5
    app.on_tick(now)
    T.eq(visible, false)
    app.on_mouse({ button = 'left', x = 900, y = 500 })
    T.eq(visible, true, 'a click shows it too')

    -- leaving the window shows it and stops the countdown
    now = 8
    app.on_tick(now)
    T.eq(visible, false)
    app.on_mouse_leave()
    T.eq(visible, true)
    app.on_tick(now + 10)
    T.eq(visible, true, 'no countdown while the mouse is outside')

    -- resting on the side panel never hides it
    app.panel.visible = true
    now = 20
    app.on_mouse_move(50, 50)
    now = 30
    app.on_tick(now)
    T.eq(visible, true)

    -- disabled by setting the delay to 0
    app.state.cursor_hide_delay = 0
    app.panel.visible = false
    app.on_mouse_move(900, 500)
    now = 100
    app.on_tick(now)
    T.eq(visible, true)
end)

-- ---- new window copies the session ----

T.test('window.new hands the session to the new window', function()
    local gallery = root .. '/gallery'
    host.mkdir(gallery)
    for _, n in ipairs({ '1.png', '2.png', '3.png', '4.png' }) do host.write_text(gallery .. '/' .. n, 'x') end

    local spawned
    local app = new_app(wrap({ spawn_window = function(snapshot) spawned = snapshot end }))
    app.open_path(gallery)
    app.on_key({ key = 'right' })
    app.on_key({ key = 'd' })
    app.on_key({ key = 'i' })
    app.state.skip_count = 3
    app.state.locations[#app.state.locations + 1] = big
    app.panel.expanded[big] = true
    app.panel.scroll = 40

    T.eq(app.commands.execute('window.new'), true)
    T.truthy(spawned and #spawned > 0, 'a snapshot was passed to the host')

    -- the new window gets it back as its stash
    local second = App.create(wrap({ stash_get = function() return spawned end }), { config_dir = root .. '/cfg' })
    second.start({})
    local view = {}
    for i, p in ipairs(host.current_view()) do view[i] = p:match('[^/]+$') end
    T.eq(view, { '3.png', '2.png' }, 'shows the same spread')
    T.eq(second.state.showing_path, gallery .. '/2.png')
    T.truthy(second.state.double_page)
    T.truthy(second.state.invert)
    T.eq(second.state.skip_count, 3)
    T.eq(second.state.gallery_root, gallery)
    T.truthy(second.panel.expanded[big], 'expanded directories are restored')
    T.eq(second.panel.scroll, 40)
    T.falsy(second.panel.visible == nil)
end)

T.test('cleanup', function() host.remove_all(root) end)

return T
