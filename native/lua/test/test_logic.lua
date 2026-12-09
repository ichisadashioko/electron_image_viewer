local T = require('test.lib')
local path = require('lib.path')
local sorting = require('lib.sorting')
local navigation = require('lib.navigation')
local kb = require('lib.keybindings')
local commands_lib = require('lib.commands')
local profiles = require('lib.profiles')
local gallery_lib = require('lib.gallery')

local function infos(names, extra)
    local out = {}
    for i, name in ipairs(names) do
        out[i] = { filename = name, filepath = '/x/' .. name }
        for k, v in pairs((extra or {})[name] or {}) do out[i][k] = v end
    end
    return out
end

local function names(list)
    local out = {}
    for i, v in ipairs(list) do out[i] = v.filename end
    return out
end

-- ---- path ----

T.test('path helpers', function()
    T.eq(path.normalize('/a\\b//c/'), '/a/b/c')
    T.eq(path.normalize('a\\b/c'), 'a/b/c')
    T.eq(path.join('/a/', '/b', 'c.png'), '/a/b/c.png')
    T.eq(path.parent('/a/b/c.png'), '/a/b')
    T.eq(path.parent('/a'), '/')
    T.eq(path.parent('/'), nil)
    T.eq(path.parent('a'), nil)
    T.eq(path.parent('a/b'), 'a')
    T.eq(path.filename('/a/b/c.png'), 'c.png')
    T.eq(path.extension('X.PNG'), 'png')
    T.eq(path.extension('noext'), '')
    T.truthy(path.is_image('a.JPEG'))
    T.falsy(path.is_image('a.txt'))
end)

-- ---- sorting ----

T.test('int groups', function()
    T.eq(names(sorting.sort(infos({ '10.png', '2.png', 'a.png', '1_10.png', '1_2.png' }), 'SORTING_METHOD_BY_INT_GROUPS')),
        { 'a.png', '1_2.png', '1_10.png', '2.png', '10.png' })
end)

T.test('first found int puts invalid names last', function()
    T.eq(names(sorting.sort(infos({ '10.png', '2.png', 'a.png', 'x3.png', '.5' }), 'SORTING_METHOD_FIRST_FOUND_INT')),
        { '2.png', 'x3.png', '10.png', 'a.png', '.5' })
end)

T.test('basename sort and stability', function()
    T.eq(names(sorting.sort(infos({ 'b.png', 'a.png' }), 'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME')), { 'a.png', 'b.png' })
    local same = infos({ 'c1', 'a2', 'b3' }, { c1 = { mtime = 5 }, a2 = { mtime = 5 }, b3 = { mtime = 5 } })
    T.eq(names(sorting.sort(same, 'SORTING_METHOD_MODIFICATION_TIME')), { 'c1', 'a2', 'b3' }, 'equal keys keep their order')
end)

T.test('unknown, none and short lists are unchanged', function()
    local list = infos({ 'b', 'a' })
    T.truthy(sorting.sort(list, 'SORTING_METHOD_NONE') == list)
    T.truthy(sorting.sort(list, 'bogus') == list)
    local one = infos({ 'a' })
    T.truthy(sorting.sort(one, 'SORTING_METHOD_BY_INT_GROUPS') == one)
end)

T.test('time sorts and pixiv groups', function()
    local list = infos({ '100_p1.png', '100_p0.png', '200_p0.png', 'misc.png' }, {
        ['100_p1.png'] = { mtime = 500, ctime = 1 }, ['100_p0.png'] = { mtime = 1000, ctime = 2 },
        ['200_p0.png'] = { mtime = 100, ctime = 3 }, ['misc.png'] = { mtime = 5, ctime = 4 },
    })
    T.eq(names(sorting.sort(list, 'SORTING_METHOD_MODIFICATION_TIME')), { 'misc.png', '200_p0.png', '100_p1.png', '100_p0.png' })
    T.eq(names(sorting.sort(list, 'SORTING_METHOD_CREATION_TIME')), { '100_p1.png', '100_p0.png', '200_p0.png', 'misc.png' })
    T.eq(names(sorting.sort(list, 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME')), { '200_p0.png', '100_p0.png', '100_p1.png', 'misc.png' })
    T.eq(names(sorting.sort(list, 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME')), { '100_p0.png', '100_p1.png', '200_p0.png', 'misc.png' })
end)

-- ---- navigation ----

T.test('target_index wraps by default', function()
    local t = navigation.target_index
    T.eq(t({ current = 1, length = 5 }), 2)
    T.eq(t({ current = 5, length = 5 }), 1)
    T.eq(t({ current = 1, length = 5, backward = true }), 5)
    T.eq(t({ current = 2, length = 5, steps = 2 }), 4)
    T.eq(t({ current = 2, length = 5, steps = 7 }), 4)
    T.eq(t({ current = 2, length = 5, steps = 7, backward = true }), 5)
end)

T.test('target_index without wrap clamps', function()
    local t = navigation.target_index
    T.eq(t({ current = 2, length = 5, steps = 3, wrap = false }), 5)
    T.eq(t({ current = 4, length = 5, steps = 10, wrap = false }), 5)
    T.eq(t({ current = 4, length = 5, steps = 10, backward = true, wrap = false }), 1)
    T.eq(t({ current = 1, length = 5, backward = true, wrap = false }), 1)
end)

T.test('target_index edge cases', function()
    local t = navigation.target_index
    T.eq(t({ current = 1, length = 0 }), nil)
    T.eq(t({ current = nil, length = 3 }), 1)
    T.eq(t({ current = 9, length = 3 }), 1)
    T.eq(t({ current = 1, length = 1 }), 1)
end)

T.test('parse_skip_count', function()
    T.eq(navigation.parse_skip_count('5'), 5)
    T.eq(navigation.parse_skip_count(' 12 '), 12)
    T.eq(navigation.parse_skip_count(7), 7)
    for _, bad in ipairs({ '', '0', '-3', '1.5', 'abc' }) do T.eq(navigation.parse_skip_count(bad), nil, bad) end
    T.eq(navigation.parse_skip_count(nil), nil)
end)

-- ---- keybindings ----

T.test('chord normalisation', function()
    T.eq(kb.normalize_chord('Ctrl+Shift+ArrowRight'), 'ctrl+shift+right')
    T.eq(kb.normalize_chord('shift+ctrl+X'), 'ctrl+shift+x')
    T.eq(kb.normalize_chord('cmd+n'), 'meta+n')
    T.eq(kb.normalize_chord('ctrl++'), 'ctrl++')
    T.eq(kb.normalize_chord('bogus+n'), nil)
    T.eq(kb.normalize_chord(''), nil)
    T.eq(kb.normalize_chord(5), nil)
    T.eq(kb.event_to_chord({ key = 'ArrowLeft', ctrl = true }), 'ctrl+left')
    T.eq(kb.event_to_chord({ key = ' ' }), 'space')
    T.eq(kb.event_to_chord({ key = 'shift', shift = true }), nil)
end)

T.test('when expressions', function()
    local s = { a = true, b = false }
    T.truthy(kb.evaluate_when(nil, s))
    T.truthy(kb.evaluate_when('a', s))
    T.falsy(kb.evaluate_when('b', s))
    T.truthy(kb.evaluate_when('!b', s))
    T.truthy(kb.evaluate_when('a && !b', s))
    T.falsy(kb.evaluate_when('a && b', s))
    T.truthy(kb.evaluate_when('b || a', s))
end)

T.test('keymap: defaults, override, removal, when, errors', function()
    local defaults = { { key = 'n', command = 'popup.toggle' }, { key = 'right', command = 'nav.next' } }
    local user = {
        { key = 'n', command = 'my.cmd' },
        { key = 'right', command = '-nav.next' },
        { key = 'space', command = 'nav.next', when = '!double_page' },
        { key = 'space', command = 'nav.next_force', args = { 1 }, when = 'double_page' },
        { key = 'nope+x', command = 'a' },
        { command = 'a' },
    }
    local keymap, errors = kb.build_keymap(defaults, user)
    T.eq(#errors, 2)
    T.eq(kb.resolve_binding(keymap, 'n', {}).command, 'my.cmd')
    T.eq(kb.resolve_binding(keymap, 'right', {}), nil)
    T.eq(kb.resolve_binding(keymap, 'space', { double_page = false }).command, 'nav.next')
    local b = kb.resolve_binding(keymap, 'space', { double_page = true })
    T.eq(b.command, 'nav.next_force')
    T.eq(b.args, { 1 })
    T.eq(kb.resolve_binding(keymap, 'x', {}), nil)
end)

T.test('default keybindings are valid and unique', function()
    local keymap, errors = kb.build_keymap(kb.DEFAULT_KEYBINDINGS, {})
    T.eq(errors, {})
    local seen = {}
    for _, entry in ipairs(keymap) do
        T.falsy(seen[entry.chord], 'duplicate ' .. entry.chord)
        seen[entry.chord] = true
    end
end)

T.test('keybindings text file: parsing, writing, loading, and one-time conversion of the old json', function()
    local text = '# my bindings\nspace           nav.next\nd               -view.double_page.toggle\nshift+enter o   sort.remember    !double_page    directory 3 true\n'
    local parsed = kb.parse_keybindings_text(text)
    T.eq({ parsed[1].command, parsed[2].command, parsed[3].command }, { 'nav.next', '-view.double_page.toggle', 'sort.remember' })
    T.eq(parsed[3].key, 'shift+enter o', 'single spaces stay inside the key (a sequence)')
    T.eq(parsed[3].when, '!double_page')
    T.eq(parsed[3].args, { 'directory', 3, true })
    T.eq(parsed[1].when, nil)
    T.eq(kb.parse_keybindings_text(kb.format_keybindings_text(parsed)), parsed, 'round trip')

    local dir = host.tmp_dir('kb')
    T.eq(select(2, kb.load_user_keybindings(dir, host.json_decode)), {})
    host.write_text(dir .. '/keybindings.txt', text)
    T.eq(#kb.load_user_keybindings(dir, host.json_decode), 3)

    -- an old VSCode style json is converted once
    host.remove_all(dir)
    dir = host.tmp_dir('kb1')
    host.write_text(dir .. '/keybindings.json', '// old\n[ { "key": "x", "command": "a", "when": "!double_page", "args": [1] }, { "key": "y", "command": "b//c" }, ]')
    local loaded = kb.load_user_keybindings(dir, host.json_decode)
    T.eq({ loaded[1].key, loaded[1].command, loaded[1].when, loaded[1].args[1], loaded[2].command }, { 'x', 'a', '!double_page', 1, 'b//c' })
    T.truthy(io.open(dir .. '/keybindings.txt'), 'the text file was written')
    T.truthy(io.open(dir .. '/keybindings.json.bak'), 'and the json kept as a backup')
    T.eq(io.open(dir .. '/keybindings.json'), nil)

    host.remove_all(dir)
    dir = host.tmp_dir('kb2')
    host.write_text(dir .. '/keybindings.json', '[oops')
    T.eq(#select(2, kb.load_user_keybindings(dir, host.json_decode)), 1)

    host.remove_all(dir)
    dir = host.tmp_dir('kb3')
    host.write_text(dir .. '/keybindings.lua', "return { { key = 'x', command = 'a' } }")
    T.eq(kb.load_user_keybindings(dir, host.json_decode)[1].command, 'a')
    host.remove_all(dir)
end)


-- ---- commands ----

T.test('run_locked blocks re-entrancy and always unlocks', function()
    local state = {}
    T.eq(commands_lib.run_locked(state, function() return commands_lib.run_locked(state, function() return true end) end), false)
    T.eq(state.change_image_lock, false)
    T.eq(commands_lib.run_locked(state, function() error('boom') end), false)
    T.eq(state.change_image_lock, false)
    T.eq(commands_lib.run_locked(state, function() return true end), true)
end)

T.test('command registry', function()
    local state = {}
    local reg = commands_lib.new_registry(state)
    local seen
    reg.register('a', { run = function(...) seen = table.pack(...) return true end })
    reg.register('inner', { locked = true, run = function() return true end })
    reg.register('nested', { locked = true, run = function() return reg.execute('inner') end })
    reg.register('throws', { run = function() error('x') end })
    reg.register('nothing', { run = function() end })

    T.falsy(pcall(reg.register, 'a', { run = function() end }), 'duplicate id')
    T.eq(reg.execute('a', 1, nil, 3), true)
    T.eq(seen.n, 3)
    T.eq(reg.execute('missing'), false)
    T.eq(reg.execute('throws'), false)
    T.eq(reg.execute('nothing'), false)
    T.eq(reg.execute('nested'), false, 'a locked command cannot start another locked command')
    T.eq(state.change_image_lock, false)
    T.truthy(reg.has('a'))
end)

T.test('profiles', function()
    T.eq(profiles.get('pixiv').name, 'pixiv')
    T.eq(#profiles.get('pixiv').sorting_methods, 2)
    T.eq(profiles.get('bogus').name, 'default')
    T.eq(profiles.get(nil).sorting_methods, nil)
end)

-- ---- gallery (lazy tree walking over a fake file system) ----

local function fake_tree(tree)
    -- tree: { ['/r'] = { 'a/', 'x.png' }, ['/r/a'] = { '1.png', '2.png' }, ... } ("name/" is a directory)
    local listed = {}
    local function list(dir)
        listed[#listed + 1] = dir
        local out = {}
        for _, item in ipairs(tree[dir] or {}) do
            local is_dir = item:sub(-1) == '/'
            local name = is_dir and item:sub(1, -2) or item
            out[#out + 1] = { name = name, path = dir .. '/' .. name, is_dir = is_dir }
        end
        return out
    end
    return gallery_lib.new(list), listed
end

T.test('gallery walks into and out of directories and wraps', function()
    local g = fake_tree({
        ['/r'] = { 'a/', 'b/', 'z.png' },
        ['/r/a'] = { '1.png', '2.png' },
        ['/r/b'] = { 'empty/', '1.png' },
        ['/r/b/empty'] = {},
    })
    T.eq(g.first_image_in('/r', false), '/r/a/1.png')
    T.eq(g.first_image_in('/r', true), '/r/z.png')
    T.eq(g.next_image('/r', '/r/a/1.png', false), '/r/a/2.png')
    T.eq(g.next_image('/r', '/r/a/2.png', false), '/r/b/1.png', 'crosses into the next directory, skipping empty ones')
    T.eq(g.next_image('/r', '/r/b/1.png', false), '/r/z.png')
    T.eq(g.next_image('/r', '/r/z.png', false), '/r/a/1.png', 'wraps around')
    T.eq(g.next_image('/r', '/r/a/1.png', true), '/r/z.png', 'wraps backwards')
    T.eq(g.next_image('/r', '/r/b/1.png', true), '/r/a/2.png')
    T.eq(g.next_directory_image('/r', '/r/a/1.png', false), '/r/b/1.png')
    T.eq(g.next_directory_image('/r', '/r/b/1.png', false), '/r/a/1.png', 'goes around')
    T.eq(g.next_directory_image('/r', '/r/z.png', false), nil, 'files in the root have no sibling directories')
end)

T.test('gallery only lists what it needs', function()
    local g, listed = fake_tree({
        ['/r'] = { 'a/', 'b/', 'c/' },
        ['/r/a'] = { '1.png' }, ['/r/b'] = { '1.png' }, ['/r/c'] = { '1.png' },
    })
    T.eq(g.first_image_in('/r', false), '/r/a/1.png')
    T.eq(listed, { '/r', '/r/a' }, 'b and c were never read')
end)

return T
