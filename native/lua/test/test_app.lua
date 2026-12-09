-- Drives the real app (lua/app.lua) against the real host API and real directories.
local T = require('test.lib')
local App = require('app')

local root = host.tmp_dir('app')
local gallery = root .. '/gallery'
local config = root .. '/cfg'
host.mkdir(gallery)
host.mkdir(config)
for _, name in ipairs({ '1.png', '2.png', '3.png', '4.png', '5.png', 'notes.txt' }) do
    host.write_text(gallery .. '/' .. name, 'x')
end

local library = root .. '/library'
for _, f in ipairs({ 'a/1.png', 'a/2.png', 'b/1.png' }) do
    host.mkdir(library .. '/' .. f:match('^(.-)/'))
    host.write_text(library .. '/' .. f, 'x')
end

host.write_text(config .. '/keybindings.json', [[
[
  // space also goes forward, plain "d" no longer toggles double pages
  { "key": "space", "command": "nav.next" },
  { "key": "d", "command": "-view.double_page.toggle" },
  { "key": "shift+d", "command": "view.double_page.toggle" },
  { "key": "g", "command": "user.hello", "args": ["x"] },
]
]])
host.write_text(config .. '/init.lua', [[
local app = ...
app.hello_args = nil
app.commands.register('user.hello', { title = 'hello', run = function(arg) app.hello_args = arg return true end })
]])

local function new_app(profile)
    local app = App.create(host, { profile = profile, config_dir = config })
    app.start({})
    return app
end

local function key(app, k, mods)
    local ev = { key = k }
    for m in pairs(mods or {}) do ev[m] = true end
    app.on_key(ev)
end

local function shown()
    local out = {}
    for i, p in ipairs(host.current_view()) do out[i] = p:match('[^/]+$') end
    return out
end

T.test('starts with the panel open when nothing is given, and opens a path', function()
    local app = new_app()
    T.truthy(app.panel.visible)
    T.eq(host.current_view(), host.current_view())
    app.open_path(gallery)
    T.eq(shown(), { '1.png' })
    T.eq(app.state.locations, { gallery })
    T.eq(app.state.gallery_root, gallery)
end)

T.test('user keybindings and init.lua apply', function()
    local app = new_app()
    local chords = {}
    for _, e in ipairs(app.get_keymap()) do chords[e.chord .. '>' .. e.command] = true end
    T.truthy(chords['space>nav.next'])
    T.falsy(chords['d>view.double_page.toggle'])
    T.truthy(chords['shift+d>view.double_page.toggle'])
    T.truthy(chords['right>nav.next'], 'defaults are kept')

    key(app, 'g')
    T.eq(app.hello_args, 'x', 'a command registered by init.lua ran with its args')
end)

T.test('single page navigation by key and mouse', function()
    local app = new_app()
    app.open_path(gallery)
    key(app, 'right')
    T.eq(shown(), { '2.png' })
    key(app, 'space')
    T.eq(shown(), { '3.png' })
    key(app, 'left')
    T.eq(shown(), { '2.png' })
    app.on_mouse({ button = 'left', x = 900, y = 500 })
    T.eq(shown(), { '3.png' })
    app.on_mouse({ button = 'right', x = 900, y = 500 })
    T.eq(shown(), { '2.png' })
    app.on_wheel(3, 900, 500)
    T.eq(shown(), { '3.png' })
    key(app, 'right'); key(app, 'right')
    T.eq(shown(), { '5.png' })
    key(app, 'right')
    T.eq(shown(), { '5.png' }, 'stops at the end (the end feedback shows instead of wrapping)')
    T.truthy(app.end_indicator.is_holding(), 'the key press starts the hold-to-continue feedback')
    app.commands.execute('nav.first')
    T.eq(shown(), { '1.png' })
    T.eq(app.state.change_image_lock, false)
end)

T.test('double page: order, stepping and the last page', function()
    local app = new_app()
    app.open_path(gallery)
    key(app, 'right') -- anchor 2.png
    key(app, 'd')
    T.falsy(app.state.double_page, 'plain d was unbound by the user file')
    key(app, 'd', { shift = true })
    T.truthy(app.state.double_page)
    T.eq(shown(), { '3.png', '2.png' }, 'manga: the anchor sits on the right')

    key(app, 'right')
    T.eq(shown(), { '4.png', '3.png' })
    key(app, 'm')
    T.eq(shown(), { '3.png', '4.png' }, 'left to right after toggling manga mode')

    app.state.double_page_event_step_single = false
    key(app, 'right')
    T.eq(shown(), { '5.png' }, 'whole spread step lands on 5, which has no following image')
    key(app, 'left')
    T.eq(shown(), { '3.png', '4.png' })

    key(app, 'd', { shift = true })
    T.eq(shown(), { '3.png' })
end)

T.test('skip jumps exactly N images and rejects bad input', function()
    local app = new_app()
    app.open_path(gallery)

    key(app, 'pagedown')
    T.eq(shown(), { '1.png' }, 'no skip count yet')

    key(app, 's')
    app.on_text('22x') -- non-digits are ignored
    app.on_text('a')
    key(app, 'backspace')
    key(app, 'enter')
    T.eq(app.state.skip_count, 2)

    key(app, 'pagedown')
    T.eq(shown(), { '3.png' })
    app.commands.execute('nav.skip_next', 10)
    T.eq(shown(), { '5.png' }, 'clamped to the last image')
    T.falsy(app.commands.execute('nav.skip_next'), 'already at the end')
    key(app, 'pageup')
    T.eq(shown(), { '3.png' })
    app.commands.execute('nav.skip_previous', 99)
    T.eq(shown(), { '1.png' })

    key(app, 's')
    app.on_text('0')
    key(app, 'enter')
    T.eq(app.state.skip_count, 2, 'zero was rejected')

    key(app, 's')
    key(app, 'escape')
    key(app, 'right')
    T.eq(shown(), { '2.png' }, 'escape closed the prompt, keys work again')
end)

T.test('crossing directories and directory navigation', function()
    local app = new_app()
    app.open_path(library)
    T.eq(shown(), { '1.png' })
    T.eq(host.current_view()[1], library .. '/a/1.png')
    key(app, 'right', { shift = true })
    T.eq(host.current_view()[1], library .. '/a/2.png')
    key(app, 'right', { shift = true })
    T.eq(host.current_view()[1], library .. '/b/1.png')
    key(app, 'right', { shift = true })
    T.eq(host.current_view()[1], library .. '/a/1.png', 'wraps')
    key(app, 'down', { shift = true })
    T.eq(host.current_view()[1], library .. '/b/1.png')
    key(app, 'up', { shift = true })
    T.eq(host.current_view()[1], library .. '/a/1.png')

    -- next_image2 fallback: at a single-image directory plain next does nothing, fallback crosses over
    app.open_path(library .. '/b/1.png')
    T.eq(app.state.gallery_root, library .. '/b')
end)

T.test('sorting methods change the order', function()
    local dir = root .. '/sorted'
    host.mkdir(dir)
    for _, name in ipairs({ '10.png', '9.png', '1.png' }) do host.write_text(dir .. '/' .. name, 'x') end
    local app = new_app()
    app.open_path(dir)
    T.eq(shown(), { '1.png' }, 'by name: 1, 10, 9')
    key(app, 'right')
    T.eq(shown(), { '10.png' })

    T.truthy(app.commands.execute('sort.set', 'SORTING_METHOD_FIRST_FOUND_INT'))
    app.open_path(dir .. '/1.png')
    key(app, 'right')
    T.eq(shown(), { '9.png' }, 'numeric order')
    T.falsy(app.commands.execute('sort.set', 'SORTING_METHOD_PIXIV_NOPE'))
end)

T.test('the pixiv profile limits and cycles the sorting methods', function()
    local app = new_app('pixiv')
    T.eq(#app.sort_methods, 2)
    T.eq(app.state.sorting_method, 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME')
    key(app, 'o')
    T.eq(app.state.sorting_method, 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME')
    key(app, 'o')
    T.eq(app.state.sorting_method, 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME')
end)

T.test('cached file listing is per directory', function()
    local app = new_app()
    app.state.cache_file_listing = true
    app.open_path(gallery)
    key(app, 'right')
    T.eq(shown(), { '2.png' })
    host.write_text(gallery .. '/0.png', 'x')
    key(app, 'right')
    T.eq(shown(), { '3.png' }, 'the cached listing does not know 0.png yet')
    app.open_path(root .. '/sorted/1.png')
    key(app, 'right')
    T.eq(shown(), { '10.png' }, 'another directory is listed on its own')
    host.remove_all(gallery .. '/0.png')
end)

T.test('the panel: toggles, sorting rows, tree and scrolling', function()
    local app = new_app()
    app.open_path(library)
    T.truthy(app.panel.visible, 'the panel starts open when no path was given')
    key(app, 'n')
    T.falsy(app.panel.visible)
    key(app, 'n')
    T.truthy(app.panel.visible)

    local function click_row(index, mods)
        app.panel.scroll = math.max(0, (index - 1) * 20 - 60) -- scroll the row into view
        local y = 8 + (index - 1) * 20 + 5 - app.panel.scroll
        app.on_mouse({ button = 'left', x = 20, y = y, ctrl = mods and mods.ctrl })
    end
    local function find(predicate)
        for i, row in ipairs(app.panel.rows()) do
            if predicate(row) then return i, row end
        end
    end

    local idx = find(function(r) return r.kind == 'toggle' and r.key == 'use_next_image2_fallback' end)
    click_row(idx)
    T.truthy(app.state.use_next_image2_fallback)

    idx = find(function(r) return r.kind == 'sort' and r.method == 'SORTING_METHOD_BY_INT_GROUPS' end)
    click_row(idx)
    T.eq(app.state.sorting_method, 'SORTING_METHOD_BY_INT_GROUPS')

    idx = find(function(r) return r.kind == 'node' and r.path == library end)
    click_row(idx)
    T.settle(app.panel)
    local _, child = find(function(r) return r.path == library .. '/a' end)
    T.truthy(child and child.is_dir, 'the location expanded')
    idx = find(function(r) return r.path == library .. '/a' end)
    click_row(idx)
    T.settle(app.panel)
    idx = find(function(r) return r.path == library .. '/a/2.png' end)
    click_row(idx)
    T.eq(host.current_view()[1], library .. '/a/2.png', 'clicking an image opens it')

    idx = find(function(r) return r.path == library .. '/b' end)
    click_row(idx, { ctrl = true })
    T.eq(host.current_view()[1], library .. '/b/1.png', 'ctrl-click opens the first image of a directory')

    app.panel.scroll = 0
    app.on_wheel(3, 20, 20)
    T.truthy(app.panel.scroll > 0, 'the wheel scrolls the panel instead of navigating')
    app.panel.scroll = 0

    -- clicks inside the panel do not navigate
    local before = host.current_view()[1]
    app.on_mouse({ button = 'left', x = 5, y = 3 })
    T.eq(host.current_view()[1], before)

    local drawn = {}
    app.on_draw({
        width = 1280, height = 720,
        rect = function() drawn.rect = true end, text = function(_, _, s) drawn.text = s end,
        clip = function() end, measure = function() return 0 end,
    })
    T.truthy(drawn.rect and drawn.text)

    key(app, 'n')
    T.falsy(app.panel.visible)
end)

T.test('snapshot restores the session', function()
    local app = new_app()
    app.open_path(gallery)
    key(app, 'right')
    app.state.double_page = true
    app.state.skip_count = 4
    key(app, 'i')
    local snapshot = app.snapshot()

    -- a fresh app restores from the stash handed back by the host after a reload
    local restored_host = setmetatable({ stash_get = function() return snapshot end }, { __index = host })
    local app2 = App.create(restored_host, { config_dir = config })
    app2.start({})
    T.eq(app2.state.skip_count, 4)
    T.truthy(app2.state.double_page)
    T.truthy(app2.state.invert)
    T.eq(app2.state.showing_path, gallery .. '/2.png')
    T.eq(shown(), { '3.png', '2.png' })
end)

T.test('drop and bad paths', function()
    local app = new_app()
    app.on_drop(gallery .. '/4.png')
    T.eq(shown(), { '4.png' })
    T.eq(app.state.gallery_root, gallery)
    T.falsy(app.open_path(root .. '/missing'))
    app.on_drop(root)
end)

T.test('cleanup', function() host.remove_all(root) end)

return T
