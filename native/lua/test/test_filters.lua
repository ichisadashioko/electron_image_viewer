-- Reads that leave entries out up front (pixiv names, blacklist), the sorting method list, the
-- resizable side panel and its context menu.
local T = require('test.lib')
local App = require('app')
local sorting = require('lib.sorting')

local root = host.tmp_dir('filters')
local function make_dir(name, files)
    local dir = root .. '/' .. name
    host.mkdir(dir)
    for _, n in ipairs(files) do host.write_text(dir .. '/' .. n, 'x') end
    return dir
end

local function read_all(dir, options)
    local handle = host.list_dir_start(dir, options)
    local names, deadline = {}, os.clock() + 5
    repeat
        local r = host.list_dir_poll(handle)
        for _, e in ipairs(r.entries) do names[#names + 1] = e.name end
        if r.done then break end
    until os.clock() > deadline
    table.sort(names)
    return names
end

T.test('a read can leave out non pixiv names and excluded names before it reports anything', function()
    local dir = make_dir('pixiv_read', { '123_p0.png', '123_p1.jpg', 'cover.png', 'notes.txt', '456_p0.png' })
    host.mkdir(dir .. '/sub')
    T.eq(read_all(dir), { '123_p0.png', '123_p1.jpg', '456_p0.png', 'cover.png', 'notes.txt', 'sub' })
    T.eq(read_all(dir, { pixiv = true }), { '123_p0.png', '123_p1.jpg', '456_p0.png', 'sub' }, 'only pixiv files, directories stay')
    T.eq(read_all(dir, { exclude = { 'notes.txt', '456_p0.png' } }), { '123_p0.png', '123_p1.jpg', 'cover.png', 'sub' })
    T.eq(read_all(dir, { pixiv = true, exclude = { '123_p1.jpg' } }), { '123_p0.png', '456_p0.png', 'sub' })
end)

T.test('the pixiv profile filters before the read, in navigation and in the panel', function()
    local dir = make_dir('pixiv_app', { '10_p0.png', '10_p1.png', 'cover.png', '11_p0.png' })
    local seen_options = {}
    local spy = setmetatable({ list_dir_start = function(d, options)
        seen_options[d] = options
        return host.list_dir_start(d, options)
    end }, { __index = host })
    local app = App.create(spy, { profile = 'pixiv', config_dir = root .. '/cfg_pixiv' })
    app.start({})
    app.state.locations = { dir }
    app.open_path(dir)

    T.eq(seen_options[dir].pixiv, true, 'the read was told to keep pixiv names only')
    local names = {}
    for _, e in ipairs(app.library.entries(dir)) do names[#names + 1] = e.name end
    T.eq(names, { '10_p0.png', '10_p1.png', '11_p0.png' }, 'cover.png never arrives')

    app.panel.visible = true
    app.panel.expanded[dir] = true
    T.settle(app.panel)
    for _, row in ipairs(app.panel.rows()) do
        T.falsy(row.text:find('cover', 1, true), 'not in the side panel either')
    end

    -- the default profile reads everything
    local plain = App.create(spy, { config_dir = root .. '/cfg_plain' })
    plain.start({})
    plain.library.entries(dir)
    T.eq(seen_options[dir].pixiv, false)
end)

T.test('blacklisted names of a directory are passed to its read', function()
    local dir = make_dir('bl_read', { '1.png', '2.png', '3.png' })
    local seen
    local spy = setmetatable({ list_dir_start = function(d, options)
        if d == dir then seen = options end
        return host.list_dir_start(d, options)
    end }, { __index = host })
    local app = App.create(spy, { config_dir = root .. '/cfg_blread' })
    app.start({})
    app.blacklist.add(dir .. '/2.png', 'image')
    app.blacklist.add(root .. '/elsewhere/9.png', 'image')
    app.dirindex.invalidate()
    app.open_path(dir .. '/1.png')
    T.eq(seen.exclude, { '2.png' }, 'only this directory\'s entries, by name')
    local names = {}
    for _, e in ipairs(app.library.entries(dir)) do names[#names + 1] = e.name end
    T.eq(names, { '1.png', '3.png' })
end)

T.test('every sorting method is implemented', function()
    T.eq(#sorting.METHODS, 14)
    local function names(infos) local out = {} for i, f in ipairs(infos) do out[i] = f.filename end return out end
    local function file(name, size) return { filename = name, size = size or 0, mtime = 0, ctime = 0 } end
    local function sorted(method, infos) return names(sorting.sort(infos, method)) end

    T.eq(sorted('SORTING_METHOD_FILESIZE', { file('a.png', 30), file('b.png', 10), { filename = 'dir', is_dir = true, size = 4096 }, file('c.png', 20) }),
        { 'dir', 'b.png', 'c.png', 'a.png' }, 'smallest first, directories in front')
    T.eq(sorted('SORTING_METHOD_GROUP_BY_EXTENSION_AND_SORT_BY_FILENAME', { file('b.png'), file('a.jpg'), file('a.PNG'), file('c.gif'), file('dir') }),
        { 'dir', 'c.gif', 'a.jpg', 'a.PNG', 'b.png' }, 'extension groups, then names')
    T.eq(sorted('SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_NUMBER', { file('10.png'), file('b.png'), file('2.jpg'), file('a.png'), file('002.png') }),
        { '2.jpg', '002.png', '10.png', 'a.png', 'b.png' }, 'numbers by value, the rest after them by name')
    T.eq(sorted('SORTING_METHOD_GROUP_BY_FILE_TYPE_AND_SORT_BY_FILENAME', { file('b.jpeg'), file('a.png'), { filename = 'zdir', is_dir = true }, file('c.jpg'), file('a.tif'), file('d.tiff') }),
        { 'zdir', 'b.jpeg', 'c.jpg', 'a.png', 'a.tif', 'd.tiff' }, 'directories, then jpg, png and tiff groups with aliases merged')
    T.eq(sorted('SORTING_METHOD_PIXIV_GROUP_SORT_BY_GROUP_ID', { file('20_p1.png'), file('cover.png'), file('9_p1.png'), file('20_p0.png'), file('9_p0.png') }),
        { '9_p0.png', '9_p1.png', '20_p0.png', '20_p1.png', 'cover.png' }, 'galleries by id value, pages in order, others last')

    -- every method except NONE changes something on suitable input
    local sample = {
        { filename = '10_p0.png', mtime = 1, ctime = 3, size = 5 }, { filename = '9_p1.png', mtime = 3, ctime = 2, size = 3 },
        { filename = '2_p0.JPG', mtime = 2, ctime = 1, size = 4 }, { filename = 'a10.png', mtime = 0, ctime = 0, size = 1 },
    }
    for _, method in ipairs(sorting.METHODS) do
        if method ~= 'SORTING_METHOD_NONE' then
            local result = sorting.sort(sample, method)
            local same = true
            for i = 1, #sample do same = same and result[i] == sample[i] end
            T.falsy(same, method .. ' is implemented (it reorders this sample)')
        end
    end

    -- sizes reach the sorter through the library
    local dir = make_dir('sizes', {})
    host.write_text(dir .. '/big.png', string.rep('x', 50))
    host.write_text(dir .. '/small.png', 'x')
    local app = App.create(host, { config_dir = root .. '/cfg_sizes' })
    app.start({})
    app.state.sorting_method = 'SORTING_METHOD_FILESIZE'
    app.open_path(dir .. '/big.png')
    local list = {}
    for _, img in ipairs(app.library.images(dir)) do list[#list + 1] = img.name or img.filename end
    T.eq(list, { 'small.png', 'big.png' })

    -- an unknown method (an old session, a hand edited memory file) keeps the order
    T.eq(sorted('SORTING_METHOD_NOPE', { file('b'), file('a') }), { 'b', 'a' })
end)

T.test('the side panel resizes by dragging its right edge', function()
    local dir = make_dir('resize', { '1.png' })
    local app = App.create(host, { config_dir = root .. '/cfg_resize' })
    app.start({})
    app.open_path(dir .. '/1.png')
    app.panel.visible = true
    local width = host.window_size()
    local edge = math.floor(width * 0.5)

    app.on_mouse({ button = 'left', x = edge + 2, y = 100 }) -- just outside the panel, on the grip
    T.truthy(app.panel.resizing)
    app.on_mouse_move(300, 100)
    T.eq(app.panel.width, 300)
    app.on_mouse_move(5, 100)
    T.eq(app.panel.width, 160, 'not narrower than the minimum')
    app.on_mouse_move(width + 500, 100)
    T.eq(app.panel.width, width - 40, 'always leaves some image')
    app.on_mouse_move(400, 100)
    app.on_mouse_up()
    T.eq(app.panel.resizing, false)
    app.on_mouse_move(900, 100)
    T.eq(app.panel.width, 400, 'moving after the release does nothing')
    T.eq(app.panel.contains(399, 50, width, 720), true)
    T.eq(app.panel.contains(401, 50, width, 720), false)

    local shown = host.current_view()[1]
    app.on_mouse({ button = 'left', x = 400, y = 300 }) -- the edge again: resize, not navigation
    app.on_mouse_up()
    T.eq(host.current_view()[1], shown)

    -- it survives a reload
    local snapshot = app.snapshot()
    local restoring = setmetatable({ stash_get = function() return snapshot end }, { __index = host })
    local again = App.create(restoring, { config_dir = root .. '/cfg_resize2' })
    again.start({})
    T.eq(again.panel.width, 400)
end)

T.test('right click on a panel entry offers copy name, path and parent', function()
    local library = make_dir('ctxmenu', {})
    host.mkdir(library .. '/album')
    host.write_text(library .. '/album/1.png', 'x')
    host.write_text(library .. '/solo.png', 'x')

    local copied = {}
    local spy = setmetatable({ copy_text = function(t) copied[#copied + 1] = t return true end }, { __index = host })
    local app = App.create(spy, { config_dir = root .. '/cfg_ctx' })
    app.start({})
    app.state.locations = { library }
    app.panel.visible = true
    app.panel.expanded[library] = true
    T.settle(app.panel)

    local function row_y(path)
        for i, r in ipairs(app.panel.rows()) do
            if r.path == path then return 8 + (i - 1) * 20 + 5 end
        end
    end
    local function labels()
        local g = { width = 1280, height = 720, texts = {}, rect = function() end, clip = function() end,
            text = function(_, _, t) end }
        g.text = function(_, _, t) g.texts[#g.texts + 1] = t end
        app.on_draw(g)
        return g.texts
    end
    local function click_item(index, x, y) app.on_mouse({ button = 'left', x = x + 5, y = y + (index - 1) * 26 + 5 }) end

    local y = row_y(library .. '/solo.png')
    app.on_mouse({ button = 'right', x = 40, y = y })
    local texts = table.concat(labels(), '|')
    T.truthy(texts:find('Copy name', 1, true) and texts:find('Copy path', 1, true) and texts:find('Copy parent path', 1, true))
    T.falsy(texts:find('Open first image', 1, true), 'files have no first image')
    click_item(1, 40, y)
    T.eq(copied[#copied], 'solo.png')

    app.on_mouse({ button = 'right', x = 40, y = y })
    click_item(2, 40, y)
    T.eq(copied[#copied], library .. '/solo.png')
    app.on_mouse({ button = 'right', x = 40, y = y })
    click_item(3, 40, y)
    T.eq(copied[#copied], library)

    -- a directory also offers its first image
    y = row_y(library .. '/album')
    app.on_mouse({ button = 'right', x = 40, y = y })
    T.truthy(table.concat(labels(), '|'):find('Open first image', 1, true))
    click_item(4, 40, y)
    T.eq(host.current_view()[1], library .. '/album/1.png')

    -- a right click on a heading does nothing
    app.on_mouse({ button = 'right', x = 40, y = 8 + 5 })
    T.falsy(table.concat(labels(), '|'):find('Copy name', 1, true))
end)


T.test('the panel menu blacklists entries and ctrl+shift+z brings the last one back', function()
    local library = make_dir('bl_menu', { '1.png', '2.png', '3.png' })
    host.mkdir(library .. '/album')
    host.write_text(library .. '/album/a.png', 'x')

    local app = App.create(host, { config_dir = root .. '/cfg_blmenu' })
    app.start({})
    app.state.locations = { library }
    app.open_path(library .. '/2.png')
    app.panel.visible = true
    app.panel.expanded[library] = true
    T.settle(app.panel)

    local function names()
        local out = {}
        for _, e in ipairs(app.library.entries(library)) do out[#out + 1] = e.name end
        return out
    end
    local function labels()
        local g = { width = 1280, height = 720, texts = {}, rect = function() end, clip = function() end }
        g.text = function(_, _, t) g.texts[#g.texts + 1] = t end
        app.on_draw(g)
        return table.concat(g.texts, '|')
    end
    local function row_y(path)
        for i, r in ipairs(app.panel.rows()) do
            if r.path == path then return 8 + (i - 1) * 20 + 5 end
        end
    end
    local function menu_click(label_index, x, y) app.on_mouse({ button = 'left', x = x + 5, y = y + (label_index - 1) * 26 + 5 }) end

    -- an image that is not showing: blacklisted, the view stays
    local y = row_y(library .. '/3.png')
    app.on_mouse({ button = 'right', x = 40, y = y })
    local text = labels()
    T.truthy(text:find('Blacklist image', 1, true))
    T.falsy(text:find('Restore last blacklisted', 1, true), 'nothing to restore yet')
    menu_click(4, 40, y)
    T.truthy(app.blacklist.has(library .. '/3.png'))
    T.eq(names(), { '1.png', '2.png', 'album' })
    T.eq(app.state.showing_path, library .. '/2.png')

    -- the image that is showing: moves on like shift+delete
    T.settle(app.panel)
    y = row_y(library .. '/2.png')
    app.on_mouse({ button = 'right', x = 40, y = y })
    menu_click(4, 40, y)
    T.truthy(app.blacklist.has(library .. '/2.png'))
    T.eq(app.state.showing_path, library .. '/1.png')

    -- a directory
    T.settle(app.panel)
    y = row_y(library .. '/album')
    app.on_mouse({ button = 'right', x = 40, y = y })
    T.truthy(labels():find('Blacklist directory', 1, true))
    menu_click(5, 40, y)
    T.truthy(app.blacklist.has(library .. '/album'))
    T.eq(names(), { '1.png' })

    -- newest first: ctrl+shift+z restores the directory, then the image, then the first image
    app.on_key({ key = 'z', ctrl = true, shift = true })
    T.falsy(app.blacklist.has(library .. '/album'))
    T.eq(app.state.showing_path, library .. '/album/a.png', 'a restored directory opens')
    app.on_key({ key = 'z', ctrl = true, shift = true })
    T.falsy(app.blacklist.has(library .. '/2.png'))
    T.eq(app.state.showing_path, library .. '/2.png', 'a restored image shows')
    app.on_key({ key = 'z', ctrl = true, shift = true })
    T.falsy(app.blacklist.has(library .. '/3.png'))
    T.eq(#app.blacklist.list(), 0)
    T.falsy(app.commands.execute('blacklist.undo'), 'nothing left to restore')
end)


-- ---- archives ----

local function copy_fixture(name, to)
    -- the test harness made these archives (tests/common/mod.rs)
    local f = assert(io.open(os.getenv('VIEWER_TEST_ARCHIVES') .. '/' .. name, 'rb'))
    local bytes = f:read('a')
    f:close()
    local out = assert(io.open(to, 'wb'))
    out:write(bytes)
    out:close()
end

for _, ext in ipairs({ 'zip', 'rar' }) do
    T.test('a ' .. ext .. ' archive is browsed like a directory', function()
        local library = make_dir('arch_' .. ext, { 'loose.png' })
        local archive = library .. '/comic.' .. ext
        copy_fixture('sample.' .. ext, archive)

        local app = App.create(host, { config_dir = root .. '/cfg_arch_' .. ext })
        app.start({})

        -- the archive is a directory to stat and to the library, its images and folders are inside
        T.truthy(host.stat(archive).is_dir)
        local names = {}
        for _, e in ipairs(app.library.entries(archive)) do names[#names + 1] = e.name end
        T.eq(names, { 'album', 'cover.png' })
        local album = {}
        for _, e in ipairs(app.library.entries(archive .. '/album')) do album[#album + 1] = e.name end
        T.eq(album, { '1.png', '2.png' })

        -- opening it shows an image from inside, decoded without extracting anything
        app.state.locations = { library }
        T.truthy(app.open_path(archive))
        T.settle(app.panel)
        T.truthy(app.state.showing_path:find(archive, 1, true), 'showing ' .. tostring(app.state.showing_path))
        T.eq(app.state.showing_parent:sub(1, #archive), archive)

        -- going through the images moves inside the archive
        app.open_path(archive .. '/cover.png')
        T.settle(app.panel)
        T.eq(app.state.showing_path, archive .. '/cover.png')
        local view = host.current_view()
        T.truthy(view and view[1] == archive .. '/cover.png')

        -- the side panel expands it like any directory
        app.panel.visible = true
        app.panel.expanded[library] = true
        app.panel.expanded[archive] = true
        T.settle(app.panel)
        local texts = {}
        for _, row in ipairs(app.panel.rows()) do texts[#texts + 1] = row.text end
        local joined = table.concat(texts, '|')
        T.truthy(joined:find('comic.' .. ext, 1, true) and joined:find('cover.png', 1, true) and joined:find('album', 1, true))

        -- the pixiv profile keeps archives (they are directories), and still drops other files
        local pixiv = App.create(host, { profile = 'pixiv', config_dir = root .. '/cfg_arch_pixiv_' .. ext })
        pixiv.start({})
        local kept = {}
        for _, e in ipairs(pixiv.library.entries(library)) do kept[#kept + 1] = e.name end
        T.eq(kept, { 'comic.' .. ext })
    end)
end


for _, ext in ipairs({ 'zip', 'rar', '7z' }) do
    T.test('a password protected ' .. ext .. ' asks for its password', function()
        local library = make_dir('arch_pw_' .. ext, {})
        local archive = library .. '/secret.' .. ext
        copy_fixture('secret.' .. ext, archive)

        local app = App.create(host, { config_dir = root .. '/cfg_arch_pw_' .. ext })
        app.start({})
        app.state.locations = { library }

        local function screen()
            local g = { width = 1280, height = 720, texts = {}, rect = function() end, clip = function() end }
            g.text = function(_, _, t) g.texts[#g.texts + 1] = t end
            app.on_draw(g)
            return table.concat(g.texts, '|')
        end
        local function type_text(text)
            app.on_text(text)
            app.on_key({ key = 'enter' })
        end

        -- opening it asks, and what is typed is not shown
        app.open_path(archive)
        T.truthy(screen():find('password for secret.' .. ext, 1, true), 'asks')
        app.on_text('abc')
        local shown = screen()
        T.truthy(shown:find('***', 1, true))
        T.falsy(shown:find('abc', 1, true), 'a password is shown as stars')

        -- a wrong password asks again
        app.on_key({ key = 'enter' })
        T.truthy(screen():find('wrong password', 1, true))
        T.falsy(app.state.showing_path)

        -- the right one opens the archive and shows an image from it
        type_text('lua-secret-' .. ext)
        T.falsy(screen():find('password for', 1, true), 'no more questions')
        T.truthy(app.state.showing_path and app.state.showing_path:find(archive, 1, true), 'shows ' .. tostring(app.state.showing_path))
    end)
end

T.test('declining the password prompt leaves the archive alone', function()
    local library = make_dir('arch_pw_decline', {})
    local archive = library .. '/declined.zip'
    copy_fixture('declined.zip', archive)
    local app = App.create(host, { config_dir = root .. '/cfg_arch_pw_decline' })
    app.start({})
    app.state.locations = { library }
    local function screen()
        local g = { width = 1280, height = 720, texts = {}, rect = function() end, clip = function() end }
        g.text = function(_, _, t) g.texts[#g.texts + 1] = t end
        app.on_draw(g)
        return table.concat(g.texts, '|')
    end

    app.open_path(archive)
    T.truthy(screen():find('password for', 1, true))
    app.on_key({ key = 'escape' })
    T.falsy(screen():find('password for', 1, true))

    -- looking at the archive again in the panel does not ask by itself...
    app.panel.visible = true
    app.panel.expanded[library] = true
    T.settle(app.panel)
    app.panel.rows()
    T.falsy(screen():find('password for', 1, true))

    -- ...opening it does
    app.open_path(archive)
    T.truthy(screen():find('password for', 1, true))
end)


-- ---- saved and listed archive passwords ----

local passwords = require('lib.passwords')

T.test('the password file: comments, escapes, no duplicates', function()
    T.eq(passwords.parse('# header\nsecret\n\nwith space  \n\\#hash\r\nsecret\n\\\\back\n'), { 'secret', 'with space  ', '#hash', '\\back' })

    local file = root .. '/pw_file.txt'
    local list = {}
    T.truthy(passwords.add(file, list, '#starts with hash'))
    T.truthy(passwords.add(file, list, 'plain'))
    T.falsy(passwords.add(file, list, 'plain'), 'already there')
    T.falsy(passwords.add(file, list, 'two\nlines'), 'a line break cannot be stored')
    T.falsy(passwords.add(file, list, ''))
    T.eq(passwords.load(file), { '#starts with hash', 'plain' })
    T.truthy(require('lib.user_files').read_file(file):find('^# archive passwords'), 'a header explains the file')
end)

T.test('passwords from the user list are tried without asking', function()
    local library = make_dir('arch_pw_listed', {})
    local archive = library .. '/listed.zip'
    copy_fixture('listed.zip', archive)
    local config = root .. '/cfg_arch_pw_listed'
    host.mkdir(config)
    host.write_text(config .. '/passwords.txt', '# mine\nnot this one\nlua-secret-listed\n')

    local app = App.create(host, { config_dir = config })
    app.start({})
    app.state.locations = { library }
    app.open_path(archive)
    T.truthy(app.state.showing_path and app.state.showing_path:find(archive, 1, true), 'opened without a question')
end)

local function password_app(name, save)
    local config = root .. '/cfg_' .. name
    host.mkdir(config)
    if save then host.write_text(config .. '/settings.txt', 'save_passwords  true\n') end
    local app = App.create(host, { config_dir = config })
    app.start({})
    return app, config
end

T.test('typed passwords are saved when the setting is on', function()
    local library = make_dir('arch_pw_saved', {})
    local archive = library .. '/saved.zip'
    copy_fixture('saved.zip', archive)
    local app, config = password_app('arch_pw_save_on', true)
    app.state.locations = { library }
    app.open_path(archive)
    app.on_text('lua-secret-saved')
    app.on_key({ key = 'enter' })
    T.truthy(app.state.showing_path and app.state.showing_path:find(archive, 1, true))
    T.eq(passwords.load(config .. '/passwords.txt'), { 'lua-secret-saved' })

    -- a wrong password is never saved
    local other = library .. '/unsaved.zip'
    copy_fixture('unsaved.zip', other)
    app.open_path(other)
    app.on_text('wrong')
    app.on_key({ key = 'enter' })
    T.eq(passwords.load(config .. '/passwords.txt'), { 'lua-secret-saved' })
end)

T.test('typed passwords are not written to disk by default', function()
    local library = make_dir('arch_pw_unsaved', {})
    local archive = library .. '/unsaved.zip'
    copy_fixture('unsaved.zip', archive)
    local app, config = password_app('arch_pw_save_off', false)
    app.state.locations = { library }
    app.open_path(archive)
    app.on_text('lua-secret-unsaved')
    app.on_key({ key = 'enter' })
    T.truthy(app.state.showing_path and app.state.showing_path:find(archive, 1, true))
    T.eq(require('lib.user_files').read_file(config .. '/passwords.txt'), nil)
end)
