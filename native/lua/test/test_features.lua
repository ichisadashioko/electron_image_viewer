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
    T.settle(app.panel)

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
    T.settle(app.panel)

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
    T.settle(app.panel)
    for _ = 1, 2000 do app.on_wheel(1, 20, 20) end
    local rows = app.panel.rows()
    T.eq(find_more(rows, 'down'), nil)
    T.eq(#nodes(rows), windowed.PAGE_SIZE)
    T.eq(nodes(rows)[#nodes(rows)].text:match('%S+'), 'sub')
end)

T.test('the listing is read once per expansion, not per frame', function()
    local calls = 0
    local counting = wrap({ list_dir_start = function(dir)
        if dir == big then calls = calls + 1 end
        return host.list_dir_start(dir)
    end })
    local app = new_app(counting)
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true
    T.settle(app.panel)

    local g = { width = 1280, height = 720, rect = function() end, text = function() end, clip = function() end, measure = function() return 0 end }
    for _ = 1, 20 do app.on_draw(g) end
    for _ = 1, 5 do app.on_wheel(1, 20, 20) end
    T.eq(calls, 1)

    -- collapsing drops our view of it; expanding again is answered from the shared directory index
    app.panel.scroll = 0
    app.on_mouse({ button = 'left', x = 20, y = 8 + 1 * 20 + 5 }) -- row 2: the location
    T.eq(app.panel.dirs[big], nil)
    app.on_mouse({ button = 'left', x = 20, y = 8 + 1 * 20 + 5 })
    T.settle(app.panel)
    app.on_draw(g)
    T.eq(calls, 1, 'the directory was not read again')

    -- a sorting change invalidates cached listings
    app.commands.execute('sort.set', 'SORTING_METHOD_BY_INT_GROUPS')
    T.eq(app.panel.dirs[big], nil)
end)

T.test('clicking a "more" row slides the window too', function()
    local app = new_app()
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true
    T.settle(app.panel)
    local idx = find_more(app.panel.rows(), 'down')
    app.panel.scroll = math.max(0, (idx - 8) * 20) -- bring it into the panel
    local rows = app.panel.rows()
    idx = find_more(rows, 'down')
    app.on_mouse({ button = 'left', x = 20, y = 8 + (idx - 1) * 20 + 5 - app.panel.scroll })
    T.truthy(find_more(app.panel.rows(), 'up'))
end)

T.test('entries show while the directory is still being read, sorted only when complete', function()
    local script = {
        { entries = { 'c.png', 'a.png', 'b.png' }, done = false },
        { entries = { 'e.png', 'd.png' }, done = false },
        { entries = {}, done = true },
    }
    local step = 0
    local fake = wrap({
        list_dir_start = function() return 7 end,
        list_dir_poll = function(handle)
            step = step + 1
            local s = script[math.min(step, #script)]
            local entries = {}
            for i, n in ipairs(s.entries) do entries[i] = { name = n, is_dir = false } end
            return { entries = entries, done = s.done, failed = false }
        end,
    })
    local app = new_app(fake)
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true

    local function names()
        local out = {}
        for _, r in ipairs(app.panel.rows()) do
            if r.kind == 'node' and r.path ~= big then out[#out + 1] = r.text:match('%S+') end
        end
        return out
    end
    local function status()
        for _, r in ipairs(app.panel.rows()) do if r.kind == 'status' then return r.text end end
    end

    -- every rows() call polls the read once
    T.eq(names(), { 'c.png', 'a.png', 'b.png' }, 'first entries shown in arrival order')
    T.truthy(status():find('5 entries'), 'status row while loading')
    T.eq(names(), { 'a.png', 'b.png', 'c.png', 'd.png', 'e.png' }, 'sorted once complete')
    T.eq(status(), nil, 'status row is gone')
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
    T.settle(app.panel)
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

-- ---- history and key sequences ----

T.test('history goes back and forward, and a new jump drops the forward part', function()
    local h = require('lib.history').new(3)
    local e = function(n) return { path = '/g/' .. n .. '.png', root = '/g' } end
    T.eq(h.back(), nil)
    h.record(e(1)) h.record(e(2)) h.record(e(2)) h.record(e(3))
    T.eq(h.size(), 3)
    T.eq(h.back().path, '/g/2.png')
    T.eq(h.back().path, '/g/1.png')
    T.eq(h.back(), nil)
    T.eq(h.forward().path, '/g/2.png')
    h.record(e(9))
    T.eq(h.forward(), nil)
    T.eq(h.back().path, '/g/2.png')
end)

T.test('default keys: shift+arrows change gallery, "shift+enter" then arrow walks the history', function()
    local kb = require('lib.keybindings')
    local keymap = kb.build_keymap(kb.DEFAULT_KEYBINDINGS, {})
    local m = kb.new_sequence_matcher(function() return keymap end, {})
    T.eq(m.feed('shift+right').command, 'nav.next_force')
    T.eq(m.feed('shift+down').command, 'nav.next_directory')
    T.eq(m.feed('ctrl+right'), nil)
    T.eq(m.feed('down'), nil)

    local b, pending = m.feed('shift+enter')
    T.eq(b, nil) T.eq(pending, true)
    T.eq(m.feed('left').command, 'nav.history_back')
    T.eq(m.is_pending(), false)
    m.feed('shift+enter')
    T.eq(m.feed('right').command, 'nav.history_forward')
    m.feed('shift+enter')
    T.eq(m.feed('f').command, 'view.fullscreen.toggle', 'a chord that breaks a sequence is handled on its own')
    T.eq(kb.normalize_chord('Shift+Enter ArrowLeft'), 'shift+enter left')
    T.eq(kb.normalize_chord('shift+bogus+enter left'), nil)
end)

T.test('the app walks back and forward through viewed images', function()
    local gallery = root .. '/history_gallery'
    host.mkdir(gallery)
    for _, n in ipairs({ '1.png', '2.png', '3.png' }) do host.write_text(gallery .. '/' .. n, 'x') end
    local app = new_app()
    app.open_path(gallery)
    local function name() return host.current_view()[1]:match('[^/]+$') end
    local function chord(first, second)
        app.on_key({ key = 'enter', shift = true })
        app.on_key({ key = second })
    end
    T.eq(name(), '1.png')
    app.on_key({ key = 'right' }) app.on_key({ key = 'right' })
    T.eq(name(), '3.png')
    chord('shift+enter', 'left')
    T.eq(name(), '2.png')
    chord('shift+enter', 'left')
    T.eq(name(), '1.png')
    chord('shift+enter', 'left')
    T.eq(name(), '1.png', 'nothing before the first image')
    chord('shift+enter', 'right')
    chord('shift+enter', 'right')
    T.eq(name(), '3.png')
    -- going back does not itself become history: left still moves one image
    chord('shift+enter', 'left')
    app.on_key({ key = 'right' })
    T.eq(name(), '3.png')
end)

-- ---- directory index, blacklist, sort memory ----

T.test('dirindex: quick for small directories, cached until the mtime changes, name order', function()
    local index = require('lib.dirindex').new(host)
    local dir = root .. '/di'
    host.mkdir(dir)
    for _, n in ipairs({ 'b.png', 'c.png', 'a.png' }) do host.write_text(dir .. '/' .. n, 'x') end
    local entries = index.read_sync(dir)
    local names = {}
    for i, e in ipairs(entries) do names[i] = e.name end
    T.eq(names, { 'a.png', 'b.png', 'c.png' })
    T.truthy(index.is_complete(dir))
    T.eq(index.quick(dir), entries, 'answered from the cache')

    local until_time = os.clock() + 0.02
    while os.clock() < until_time do end -- let the directory's mtime move on
    host.write_text(dir .. '/d.png', 'x')
    T.eq(index.is_complete(dir), false, 'a changed directory is read again')
    T.eq(#index.read_sync(dir), 4)
    T.eq(index.read_sync(root .. '/missing'), {}, 'unreadable directory: empty')
end)

T.test('blacklist: entries hide their descendants, persist, and can be undone', function()
    local bl = require('lib.blacklist')
    local saved
    local store = { load = function() return saved end, save = function(v) saved = v end }
    local b = bl.new(store, function() return '2026-01-02T03:04:05Z' end)
    T.eq(b.has('/a/b.png'), false)
    b.add('/a/b.png', 'image')
    b.add('/x/dir/', 'directory')
    T.truthy(b.has('/a/b.png'))
    T.eq(b.has('/a/c.png'), false)
    T.truthy(b.has('/x/dir/deep/er/1.png'))
    T.eq(b.has('/x/dir2/1.png'), false, 'prefix of a name is not an ancestor')
    T.eq(b.add('/a/b.png', 'image'), false)

    T.eq(b.list()[1].added, '2026-01-02T03:04:05Z', 'the time of blacklisting is stored')
    local again = bl.new(store)
    T.eq(#again.list(), 2)
    T.truthy(again.remove('/x/dir'))
    T.eq(again.has('/x/dir/1.png'), false)
    T.eq(#bl.new({ load = function() error('corrupt') end, save = function() end }).list(), 0)
end)

T.test('sort memory: nearest remembered ancestor wins', function()
    local saved = {}
    local m = require('lib.sort_memory').new({ load = function() return saved end, save = function(v) saved = v end })
    T.eq(m.lookup('/g/a'), nil)
    m.set('/g', 'M1')
    m.set('/g/special', 'M2')
    T.eq(m.lookup('/g/a/b'), 'M1')
    T.eq(m.lookup('/g/special/x'), 'M2')
    T.eq(m.owner('/g/a/b'), '/g')
    T.truthy(m.forget('/g/special'))
    T.eq(m.lookup('/g/special/x'), 'M1')
    T.eq(m.lookup('/other'), nil)
end)

-- ---- end of directory, edges, blacklist, remembered sorting in the app ----

local function make_gallery(name, files)
    local dir = root .. '/' .. name
    host.mkdir(dir)
    for _, n in ipairs(files) do host.write_text(dir .. '/' .. n, 'x') end
    return dir
end
local function shown_name() return host.current_view()[1]:match('[^/]+$') end

T.test('shift+home / shift+end jump to the first / last image', function()
    local dir = make_gallery('edges', { '1.png', '2.png', '3.png', '4.png' })
    local app = new_app()
    app.open_path(dir)
    app.on_key({ key = 'end', shift = true })
    T.eq(shown_name(), '4.png')
    app.on_key({ key = 'home', shift = true })
    T.eq(shown_name(), '1.png')
end)

T.test('next at the end shows feedback; holding for 2 seconds continues, releasing cancels', function()
    local now = 0
    local app = new_app(wrap({ now = function() return now end }))
    local dir = make_gallery('endhold', { '1.png', '2.png', '3.png' })
    app.open_path(dir)
    app.commands.execute('nav.last')

    app.on_key({ key = 'right' })
    T.eq(shown_name(), '3.png', 'did not wrap')
    T.truthy(app.end_indicator.is_holding())
    app.on_key({ key = 'right', repeat_ = true }) -- key repeat changes nothing
    now = 1.9
    app.on_tick(now)
    T.eq(shown_name(), '3.png', 'not held long enough')
    now = 2.05
    app.on_tick(now)
    T.eq(shown_name(), '1.png', 'wrapped back to the beginning')
    T.eq(app.end_indicator.is_holding(), false)

    -- released early: nothing happens
    app.commands.execute('nav.last')
    now = 10
    app.on_key({ key = 'right' })
    app.on_key_up()
    now = 13
    app.on_tick(now)
    T.eq(shown_name(), '3.png')

    -- the wheel only gets the feedback (a wheel tick cannot be held)
    app.on_wheel(3, 900, 500)
    T.eq(app.end_indicator.is_holding(), false)
    now = 20
    app.on_tick(now)
    T.eq(shown_name(), '3.png')

    -- going back from the first image wraps to the last
    app.commands.execute('nav.first')
    now = 30
    app.on_key({ key = 'left' })
    now = 32.1
    app.on_tick(now)
    T.eq(shown_name(), '3.png', 'backward wraps to the last image')

    -- configured to continue in the next directory instead
    make_gallery('endhold_next', { 'z.png' })
    app.state.end_action = 'next_directory'
    app.state.gallery_root = root
    app.commands.execute('nav.last')
    now = 40
    app.on_key({ key = 'right' })
    now = 42.1
    app.on_tick(now)
    T.truthy(host.current_view()[1]:find('endhold_next', 1, true), 'went to another directory')
end)

T.test('blacklisting an image, a directory, and undoing from the manager', function()
    local dir = make_gallery('bl', { '1.png', '2.png', '3.png', '4.png', '5.png' })
    local other = make_gallery('bl_other', { 'a.png' })
    local config = root .. '/bl_cfg'
    host.mkdir(config)
    local app = App.create(host, { config_dir = config })
    app.start({})
    app.open_path(dir)
    app.state.gallery_root = root

    app.on_key({ key = 'right' })
    T.eq(shown_name(), '2.png')
    app.on_key({ key = 'delete', shift = true })
    T.eq(shown_name(), '3.png', 'moved on to the next image')
    T.truthy(app.blacklist.has(dir .. '/2.png'))
    app.commands.execute('nav.first')
    app.on_key({ key = 'right' })
    T.eq(shown_name(), '3.png', 'the blacklisted image is skipped')

    -- persisted as a plain text table: time, kind, path
    local file = io.open(config .. '/blacklist.tsv'):read('a')
    T.truthy(file:find('%d%d%d%d%-%d%d%-%d%dT%d%d:%d%d:%d%dZ\timage\t' .. dir:gsub('%p', '%%%0') .. '/2%.png'), 'time, kind and path on one line')
    local again = App.create(host, { config_dir = config })
    again.start({})
    T.truthy(again.blacklist.has(dir .. '/2.png'))

    -- the last image falls back to the previous one
    app.commands.execute('nav.last')
    app.on_key({ key = 'delete', shift = true })
    T.eq(shown_name(), '4.png')

    -- the manager screen
    T.eq(#app.blacklist.list(), 2)
    app.on_key({ key = 'b' })
    T.truthy(app.state.blacklist_manager_open)
    local g_ops = {}
    local g = { width = 1280, height = 720, rect = function() end, clip = function() end, measure = function() return 0 end,
        text = function(x, y, text) g_ops[#g_ops + 1] = text end }
    app.on_draw(g)
    local listed = 0
    for _, t in ipairs(g_ops) do if t:find('bl/', 1, true) then listed = listed + 1 end end
    T.eq(listed, 2, 'both entries are drawn')

    -- click "undo" on the first row (the newest)
    local bx, by, bw = 128, 72, 1024
    app.on_mouse({ button = 'left', x = bx + bw - 12 - 20, y = by + 12 + 24 + 24 + 5 })
    T.eq(#app.blacklist.list(), 1, 'one entry restored')
    app.on_key({ key = 'escape' })
    T.eq(app.state.blacklist_manager_open, false)
    for _, e in ipairs(app.blacklist.list()) do app.blacklist.remove(e.path) end

    -- directories: move out first, then hide
    app.open_path(dir)
    app.state.gallery_root = root
    app.on_key({ key = 'enter', shift = true })
    app.on_key({ key = 'delete' })
    T.truthy(app.blacklist.has(dir), 'the directory is blacklisted')
    T.truthy(app.blacklist.has(dir .. '/1.png'), 'and everything below it')
    T.eq(host.current_view()[1]:find(dir .. '/', 1, true), nil, 'moved out of the blacklisted directory')
end)

T.test('"always use this sorting method" is remembered per directory and persisted', function()
    local dir = make_gallery('sorted', { '2.png', '10.png', '1.png' })
    local config = root .. '/sm_cfg'
    host.mkdir(config)
    local app = App.create(host, { config_dir = config })
    app.start({})

    local by_number, by_name = 'SORTING_METHOD_BY_INT_GROUPS', 'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME'
    app.state.sorting_method = by_number
    app.open_path(dir)
    app.commands.execute('nav.first')
    app.on_key({ key = 'right' })
    T.eq(shown_name(), '2.png', 'numeric order')

    app.on_key({ key = 'o', shift = true }) -- remember it for this directory
    T.eq(app.sort_memory.lookup(dir), by_number)
    app.state.sorting_method = by_name
    app.commands.execute('nav.first')
    app.on_key({ key = 'right' })
    T.eq(shown_name(), '2.png', 'the directory keeps its own method')

    local again = App.create(host, { config_dir = config })
    again.start({})
    T.eq(again.sort_memory.lookup(dir), by_number, 'persisted')

    app.state.sorting_method = by_number
    app.on_key({ key = 'o', shift = true }) -- toggles off again
    T.eq(app.sort_memory.lookup(dir), nil)

    -- remembering for the gallery covers its sub directories
    app.on_key({ key = 'enter', shift = true })
    app.on_key({ key = 'o' })
    T.eq(app.sort_memory.lookup(dir), by_number)
end)

T.test('after sorting the panel continues from where the reader was', function()
    local script = {}
    local arrival = {}
    for i = 0, 599 do arrival[#arrival + 1] = string.format('f%03d.png', (i * 7) % 600) end
    local polls = 0
    local fake = wrap({
        list_dir_start = function() return 9 end,
        list_dir_poll = function()
            polls = polls + 1
            local entries = {}
            if polls == 1 then
                for i = 1, 600 do entries[i] = { name = arrival[i], is_dir = false } end
            end
            return { entries = entries, done = polls >= 3, failed = false }
        end,
    })
    local app = new_app(fake)
    app.state.locations = { big }
    app.panel.visible = true
    app.panel.expanded[big] = true
    app.panel.rows() -- poll 1: everything arrived, still loading

    -- the reader scrolls down one step while loading (arrival order)
    local idx = require('lib.windowed')
    local function first_node_index()
        for i, r in ipairs(app.panel.rows()) do if r.kind == 'node' and r.path ~= big then return i, r end end
    end
    local d = app.panel.dirs[big]
    d.offset = 100
    app.panel.scroll = 20 * 3
    local _, reading = first_node_index() -- poll 2 happens here
    app.panel.rows() -- poll 3: done and sorted
    local rows = app.panel.rows()
    local first
    for _, r in ipairs(rows) do if r.kind == 'node' and r.path ~= big then first = r break end end
    T.truthy(first, 'rows exist after sorting')
    local name_at_view = first.text:match('%S+')
    T.truthy(name_at_view ~= 'f000.png', 'did not jump back to the top of the sorted listing')
    local sorted = {}
    for i, n in ipairs(arrival) do sorted[i] = n end
    table.sort(sorted)
    local pos
    for i, n in ipairs(sorted) do if n == name_at_view then pos = i end end
    T.truthy(pos and pos > 50, 'window continues around the entry the reader was at (' .. tostring(pos) .. ')')
end)

T.test('the files in the config dir are plain text tables (old json is converted)', function()
    local files = require('lib.user_files')
    local dir = host.tmp_dir('uf')
    host.write_text(dir .. '/blacklist.json', '[{"path":"/a/b.png","kind":"image","added":1700000000000},{"path":"/c","kind":"directory"}]')
    host.write_text(dir .. '/sort_memory.json', '{"/g":"SORTING_METHOD_BY_INT_GROUPS"}')
    local bl = require('lib.blacklist').new(files.blacklist_store(dir .. '/blacklist.tsv', host))
    T.truthy(bl.has('/a/b.png') and bl.has('/c/x.png'))
    T.eq(bl.list()[1].added, '2023-11-14T22:13:20Z', 'a numeric time becomes readable')
    local sm = require('lib.sort_memory').new(files.sort_memory_store(dir .. '/sort_memory.tsv', host))
    T.eq(sm.lookup('/g/sub'), 'SORTING_METHOD_BY_INT_GROUPS')
    T.truthy(io.open(dir .. '/blacklist.json.bak') and io.open(dir .. '/sort_memory.json.bak'))
    T.eq(io.open(dir .. '/blacklist.json'), nil)
    host.remove_all(dir)
end)

T.test('a held mouse click works like a held key; copying paths', function()
    local now, copied = 0, nil
    local app = new_app(wrap({ now = function() return now end, copy_text = function(t) copied = t return true end }))
    local dir = make_gallery('mouse_hold', { '1.png', '2.png' })
    app.open_path(dir)
    app.commands.execute('nav.last')

    app.on_mouse({ button = 'left', x = 900, y = 500 })
    T.truthy(app.end_indicator.is_holding(), 'a click at the end starts the hold')
    app.on_mouse_up()
    T.eq(app.end_indicator.is_holding(), false, 'mouse up cancels it')
    now = 5
    app.on_tick(now)
    T.eq(shown_name(), '2.png')

    app.on_mouse({ button = 'right', x = 900, y = 500 }) -- right click goes back; not at the start, so it moves
    T.eq(shown_name(), '1.png')
    app.on_mouse({ button = 'right', x = 900, y = 500 })
    T.truthy(app.end_indicator.is_holding(), 'right click at the start holds too')
    now = 7.5
    app.on_tick(now)
    T.eq(shown_name(), '2.png', 'held through the bar: wrapped to the last image')

    app.on_key({ key = 'c', shift = true })
    T.eq(copied, dir .. '/2.png')
    app.on_key({ key = 'enter', shift = true })
    app.on_key({ key = 'c' })
    T.eq(copied, dir)
end)

-- ---- pausing reads nobody looks at ----

T.test('dirindex: reads of unwanted directories pause, resume on demand and are given up after the timeout', function()
    local now, calls = 0, {}
    local fake = wrap({
        now = function() return now end,
        list_dir_start = function(dir) calls[#calls + 1] = 'start ' .. dir return #calls end,
        list_dir_poll = function() return { entries = {}, done = false, failed = false } end,
        list_dir_pause = function(h, paused) calls[#calls + 1] = (paused and 'pause ' or 'resume ') .. h end,
        list_dir_cancel = function(h) calls[#calls + 1] = 'cancel ' .. h end,
        stat = function() return { mtime = 1 } end,
    })
    local index = require('lib.dirindex').new(fake, { idle_timeout = 30 })
    local a = index.request('/a')
    local b = index.request('/b')
    index.set_wanted({ '/b' })
    T.eq(calls, { 'start /a', 'start /b', 'pause 1' }, 'only the unwanted read pauses')
    T.eq(index.busy(), true)
    T.eq(index.has_paused(), true)

    now = 10
    index.poll_all()
    T.eq(a.cancelled, nil, 'not yet')

    index.request('/a') -- the reader came back
    T.eq(calls[#calls], 'resume 1')
    index.set_wanted({ '/a', '/b' })
    T.eq(index.has_paused(), false)

    index.set_wanted({ '/b' })
    now = 15
    index.poll_all()
    now = 39.9 -- paused again at 10: 29.9 seconds
    index.poll_all()
    T.eq(a.cancelled, nil)
    now = 40.1
    index.poll_all()
    T.truthy(a.cancelled, 'given up after the idle timeout')
    T.eq(calls[#calls], 'cancel 1')
    T.eq(index.has_paused(), false)
    T.eq(b.cancelled, nil, 'the wanted read keeps going')

    -- asking again starts over
    index.request('/a')
    T.eq(calls[#calls], 'start /a')
end)

T.test('a real paused read stops, and finishes after resume', function()
    local dir = root .. '/pausable'
    host.mkdir(dir)
    for i = 1, 1500 do host.write_text(string.format('%s/p%04d.png', dir, i), 'x') end

    local handle = host.list_dir_start(dir)
    host.list_dir_pause(handle, true)
    local deadline = os.clock() + 0.3
    while os.clock() < deadline do end
    local first = host.list_dir_poll(handle)
    local deadline2 = os.clock() + 0.2
    while os.clock() < deadline2 do end
    local second = host.list_dir_poll(handle)
    T.truthy(#first.entries < 1500, 'a paused read does not finish')
    T.eq(#second.entries, 0, 'and produces nothing more while paused')
    T.eq(second.done, false)

    host.list_dir_pause(handle, false)
    local total, done = #first.entries, false
    local limit = os.clock() + 5
    while not done and os.clock() < limit do
        local r = host.list_dir_poll(handle)
        total = total + #r.entries
        done = r.done
    end
    T.truthy(done)
    T.eq(total, 1500)

    -- a cancelled paused read ends its thread
    local again = host.list_dir_start(dir)
    host.list_dir_pause(again, true)
    host.list_dir_cancel(again)
    T.eq(host.list_dir_poll(again).failed, true, 'the handle is gone')
end)

T.test('the app pauses the read of a big directory when another one is shown', function()
    local now, paused = 0, {}
    local app = new_app(wrap({ now = function() return now end, list_dir_pause = function(h, p) paused[h] = p return host.list_dir_pause(h, p) end }))
    app.state.locations = { big }
    app.panel.visible = false
    local other = make_gallery('pause_other', { '1.png', '2.png' })

    local job = app.dirindex.request(big) -- a read in progress (nobody waits for it)
    app.open_path(other)
    local deadline = os.clock() + 5
    while app.state.pending_first and os.clock() < deadline do app.on_tick(0) end -- a loaded machine may need a moment
    T.truthy(job.paused or job.done, 'the read of the big directory paused (or had already finished)')
    now = 100
    app.on_tick(now)
    T.truthy(job.cancelled or job.done, 'and was given up after the timeout')
end)

-- ---- first image of a directory (panel shift-click) ----

T.test('first image follows the selected sorting method', function()
    local dir = make_gallery('firstsort', { '2.png', '10.png' })
    local app = new_app()
    app.state.sorting_method = 'SORTING_METHOD_FIRST_FOUND_INT'
    app.open_first_image_in(dir)
    T.eq(shown_name(), '2.png', 'numeric order')
    app.state.sorting_method = 'SORTING_METHOD_FILENAME'
    app.open_first_image_in(dir)
    T.eq(shown_name(), '10.png', 'plain name order')
end)

T.test('first image of a huge directory does not wait for the whole read', function()
    local dir = make_gallery('firstbig', { 'seed.png' })
    local arrived = {}
    local fake = wrap({
        list_dir_start = function(d) if d == dir then return 7001 end return host.list_dir_start(d) end,
        list_dir_poll = function(h)
            if h ~= 7001 then return host.list_dir_poll(h) end
            local out = { entries = arrived, done = false, failed = false }
            arrived = {}
            return out
        end,
    })
    local app = new_app(fake)

    T.eq(app.open_first_image_in(dir), false, 'nothing has arrived yet')
    T.truthy(app.state.pending_first, 'it keeps waiting without blocking')

    arrived = { { name = 'm1.png', is_dir = false }, { name = 'm0.png', is_dir = false } }
    app.on_tick(0)
    T.eq(shown_name(), 'm1.png', 'the first image that arrived is shown at once')
    T.eq(app.state.pending_first, nil)
end)

T.test('another navigation cancels the wait for the first image', function()
    local dir = make_gallery('firstcancel', { 'x.png' })
    local other = make_gallery('firstother', { 'o.png' })
    local fake = wrap({
        list_dir_start = function(d) if d == dir then return 7002 end return host.list_dir_start(d) end,
        list_dir_poll = function(h)
            if h == 7002 then return { entries = {}, done = false, failed = false } end
            return host.list_dir_poll(h)
        end,
    })
    local app = new_app(fake)
    app.open_first_image_in(dir)
    app.open_path(other .. '/o.png')
    T.eq(app.state.pending_first, nil)
    T.eq(shown_name(), 'o.png')
end)

T.test('cleanup', function() host.remove_all(root) end)

return T
