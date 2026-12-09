-- Floating buttons, the progress line, the fullscreen path bar, the custom title bar and settings.
local T = require('test.lib')
local App = require('app')
local settings = require('lib.settings')

local root = host.tmp_dir('chrome')
local function make_gallery(name, files)
    local dir = root .. '/' .. name
    host.mkdir(dir)
    for _, n in ipairs(files) do host.write_text(dir .. '/' .. n, 'x') end
    return dir
end

local function fake_host(extra)
    local calls = { commands = {}, insets = {}, copied = {}, quit = false }
    local overrides = {
        custom_titlebar = false,
        is_fullscreen = function() return false end,
        window_command = function(name) calls.commands[#calls.commands + 1] = name end,
        set_top_inset = function(n) calls.insets[#calls.insets + 1] = n end,
        copy_text = function(text) calls.copied[#calls.copied + 1] = text return true end,
        quit = function() calls.quit = true end,
    }
    for k, v in pairs(extra or {}) do overrides[k] = v end
    return setmetatable(overrides, { __index = host }), calls
end

local function new_app(h, name)
    local app = App.create(h, { config_dir = root .. '/cfg_' .. name })
    app.start({})
    return app
end

local function recorder(width, height)
    local g = { width = width or 1280, height = height or 720, rects = {}, texts = {} }
    g.rect = function(x, y, w, h, rgba) g.rects[#g.rects + 1] = { x = x, y = y, w = w, h = h, rgba = rgba } end
    g.text = function(x, y, text) g.texts[#g.texts + 1] = text end
    g.clip = function() end
    g.measure = function() return 0 end
    return g
end

local function has_text(g, needle)
    for _, t in ipairs(g.texts) do if t:find(needle, 1, true) then return true end end
    return false
end

local function shown_name() return host.current_view()[1]:match('[^/]+$') end

-- ---- settings ----

T.test('settings: colours, defaults and errors', function()
    T.eq(settings.parse_color('#0f0'), 0x00FF00FF)
    T.eq(settings.parse_color('#ff8000'), 0xFF8000FF)
    T.eq(settings.parse_color('#ff800080'), 0xFF800080)
    T.eq(settings.parse_color('green'), nil)

    local values, errors = settings.parse('# comment\nshow_progress  true\nprogress_color\t#f00\nprogress_edge  middle\nbogus  1\n')
    T.eq(values.show_progress, true)
    T.eq(values.progress_color, 0xFF0000FF)
    T.eq(values.progress_edge, 'bottom', 'a bad value keeps the default')
    T.eq(#errors, 2)

    local template_values, template_errors = settings.parse(settings.template())
    T.eq(#template_errors, 0)
    T.eq(template_values, settings.defaults(), 'the template spells out the defaults')
end)

T.test('settings.txt is created on first start and read afterwards', function()
    local dir = root .. '/cfg_settings'
    host.mkdir(dir)
    local app = App.create(host, { config_dir = dir })
    T.eq(app.state.show_progress, false)
    T.truthy(io.open(dir .. '/settings.txt', 'r'), 'the template was written')

    local f = io.open(dir .. '/settings.txt', 'w')
    f:write('show_progress  true\nprogress_color  #00f\nprogress_edge  top\n')
    f:close()
    local again = App.create(host, { config_dir = dir })
    T.eq(again.state.show_progress, true)
    T.eq(again.state.progress_color, 0x0000FFFF)
    T.eq(again.state.progress_edge, 'top')
end)

-- ---- progress line ----

T.test('progress line grows with the position, on the configured edge, in the configured colour', function()
    local dir = make_gallery('progress', { '1.png', '2.png', '3.png', '4.png' })
    local app = new_app(fake_host(), 'progress')
    app.open_path(dir .. '/2.png')
    app.panel.visible = false
    T.eq(app.state.progress, { index = 2, total = 4 })

    local g = recorder()
    app.on_draw(g)
    T.eq(#g.rects, 0, 'off by default')

    app.commands.execute('view.progress.toggle')
    g = recorder()
    app.on_draw(g)
    T.eq(g.rects[1], { x = 0, y = 718, w = 640, h = 2, rgba = 0x00FF00FF })

    app.state.progress_edge, app.state.progress_color = 'top', 0xFF0000FF
    g = recorder()
    app.on_draw(g)
    T.eq(g.rects[1], { x = 0, y = 0, w = 640, h = 2, rgba = 0xFF0000FF })

    app.state.progress_edge = 'right'
    g = recorder()
    app.on_draw(g)
    T.eq(g.rects[1], { x = 1278, y = 0, w = 2, h = 360, rgba = 0xFF0000FF })

    -- reading right to left grows from the right
    app.state.progress_edge, app.state.double_page, app.state.double_page_manga_mode = 'bottom', true, true
    app.open_path(dir .. '/1.png')
    g = recorder()
    app.on_draw(g)
    T.eq(g.rects[1].x + g.rects[1].w, 1280, 'anchored at the right edge')
    T.eq(g.rects[1].w, 640, 'two pages of four')
end)

-- ---- floating buttons ----

T.test('floating buttons navigate with the mouse and only draw near the mouse', function()
    local library = make_gallery('floating', {})
    for _, d in ipairs({ 'a', 'b' }) do
        host.mkdir(library .. '/' .. d)
        for _, n in ipairs({ '1.png', '2.png', '3.png' }) do host.write_text(library .. '/' .. d .. '/' .. n, 'x') end
    end
    local app = new_app(fake_host(), 'floating')
    app.open_path(library)
    app.panel.visible = false
    T.eq(host.current_view()[1], library .. '/a/1.png')

    -- bottom right stack, from the bottom up: N1, N2, S+
    local function right(i) return { button = 'left', x = 1280 - 10, y = 720 - 10 - i * 28 + 5 } end
    app.on_mouse(right(1))
    T.eq(host.current_view()[1], library .. '/b/1.png', 'N1: next directory')
    app.on_mouse(right(2))
    T.eq(host.current_view()[1], library .. '/b/2.png', 'N2: next image, crossing directories')

    app.state.skip_count = 2
    app.on_mouse(right(3))
    T.eq(shown_name(), '3.png', 'S+: skip by the count (stops at the end)')

    local left = function(i) return { button = 'left', x = 10, y = 720 - 10 - i * 28 + 5 } end
    app.on_mouse(left(1))
    T.eq(host.current_view()[1], library .. '/a/1.png', 'P1: previous directory')

    -- drawn only while the mouse is near
    local g = recorder()
    app.on_draw(g)
    T.falsy(has_text(g, 'N1'))
    app.on_mouse_move(1270, 700)
    g = recorder()
    app.on_draw(g)
    T.truthy(has_text(g, 'N1') and has_text(g, 'N2') and has_text(g, 'S+'))
    T.falsy(has_text(g, 'P1'), 'the other side stays hidden')

    -- the setting turns them off
    app.commands.execute('view.floating_buttons.toggle')
    app.on_mouse(right(1))
    T.eq(host.current_view()[1], library .. '/a/2.png', 'no longer a button: the click just goes to the next image')
end)

T.test('the panel button shows the hidden panel', function()
    local dir = make_gallery('panelbutton', { '1.png' })
    local app = new_app(fake_host(), 'panelbutton')
    app.open_path(dir .. '/1.png')
    app.panel.visible = false
    app.on_mouse({ button = 'left', x = 5, y = 5 })
    T.eq(app.panel.visible, true)
    app.on_mouse({ button = 'left', x = 5, y = 5 })
    T.eq(app.panel.visible, true, 'the button is gone while the panel shows (the click went to the panel)')
end)

T.test('the panel has skip rows', function()
    local dir = make_gallery('skiprows', { '1.png', '2.png', '3.png', '4.png', '5.png' })
    local app = new_app(fake_host(), 'skiprows')
    app.open_path(dir .. '/1.png')
    app.state.skip_count = 3
    local rows = app.panel.rows()
    local skip_next
    for _, r in ipairs(rows) do if r.command == 'nav.skip_next' then skip_next = r end end
    T.truthy(skip_next, 'a skip forward row')
    T.truthy(skip_next.text:find('3', 1, true), 'it shows the count')

    app.commands.execute('nav.skip_next') -- what a click on the row runs
    T.eq(shown_name(), '4.png')
end)

-- ---- full screen ----

T.test('in full screen the path appears when the mouse reaches the top edge', function()
    local dir = make_gallery('fullscreen', { '1.png', '2.png' })
    local fullscreen = true
    local app = new_app(fake_host({ is_fullscreen = function() return fullscreen end }), 'fullscreen')
    app.open_path(dir .. '/2.png')
    app.panel.visible = false

    local g = recorder()
    app.on_draw(g)
    T.falsy(has_text(g, dir), 'hidden at first')

    app.on_mouse_move(300, 0)
    g = recorder()
    app.on_draw(g)
    T.truthy(has_text(g, dir .. '/2.png'), 'the current path is shown')
    T.truthy(has_text(g, '2/2'), 'with the position')

    app.on_mouse_move(300, 200)
    g = recorder()
    app.on_draw(g)
    T.falsy(has_text(g, dir), 'and hides again')

    fullscreen = false
    app.on_mouse_move(300, 0)
    g = recorder()
    app.on_draw(g)
    T.falsy(has_text(g, dir), 'not outside full screen')
end)

-- ---- custom title bar ----

T.test('custom title bar: inset, title, window buttons, drag and resize', function()
    local dir = make_gallery('titlebar', { '1.png' })
    local h, calls = fake_host({ custom_titlebar = true })
    local app = new_app(h, 'titlebar')
    app.open_path(dir .. '/1.png')
    local g = recorder()
    app.on_draw(g)
    T.eq(calls.insets[#calls.insets], 28, 'the image area starts below the bar')
    T.truthy(has_text(g, dir .. '/1.png'))

    local now = 100
    h.now = function() return now end
    app.on_mouse({ button = 'left', x = 400, y = 10 })
    T.eq(calls.commands[#calls.commands], 'drag')
    now = 100.1
    app.on_mouse({ button = 'left', x = 400, y = 10 })
    T.eq(calls.commands[#calls.commands], 'toggle_maximize', 'double click')

    app.on_mouse({ button = 'left', x = 1280 - 100, y = 10 })
    T.eq(calls.commands[#calls.commands], 'minimize')
    app.on_mouse({ button = 'left', x = 1280 - 20, y = 10 })
    T.eq(calls.quit, true)

    app.on_mouse({ button = 'left', x = 2, y = 300 })
    T.eq(calls.commands[#calls.commands], 'resize_w')
    app.on_mouse({ button = 'left', x = 1279, y = 719 })
    T.eq(calls.commands[#calls.commands], 'resize_se')

    local before = shown_name()
    app.on_mouse({ button = 'left', x = 400, y = 10 })
    T.eq(shown_name(), before, 'clicking the bar does not navigate')

    -- full screen has no title bar
    h.is_fullscreen = function() return true end
    g = recorder()
    app.on_draw(g)
    T.eq(calls.insets[#calls.insets], 0)
end)

T.test('right click on the bar offers to copy the paths', function()
    local dir = make_gallery('menu', { '1.png' })
    local h, calls = fake_host({ custom_titlebar = true })
    local app = new_app(h, 'menu')
    app.open_path(dir .. '/1.png')

    app.on_mouse({ button = 'right', x = 100, y = 10 })
    local g = recorder()
    app.on_draw(g)
    T.truthy(has_text(g, 'Copy image path') and has_text(g, 'Copy directory path'))

    app.on_mouse({ button = 'left', x = 120, y = 10 + 5 }) -- first item
    T.eq(calls.copied, { dir .. '/1.png' })

    app.on_mouse({ button = 'right', x = 100, y = 10 })
    app.on_mouse({ button = 'left', x = 120, y = 10 + 26 + 5 }) -- second item
    T.eq(calls.copied[2], dir)

    app.on_mouse({ button = 'right', x = 100, y = 10 })
    local before = shown_name()
    app.on_mouse({ button = 'left', x = 600, y = 400 }) -- elsewhere: just closes
    g = recorder()
    app.on_draw(g)
    T.falsy(has_text(g, 'Copy image path'))
    T.eq(shown_name(), before)
end)
