-- VSCode-style keybindings.
--   key<TAB>command<TAB>when<TAB>args   (config dir: keybindings.txt)
--   as tables: { key = 'ctrl+n', command = 'window.new', when = '!double_page', args = {} }
-- User entries are appended after the defaults and the LAST matching entry wins.
-- A command starting with "-" removes earlier entries with the same key and command.
local M = {}

M.DEFAULT_KEYBINDINGS = {
    { key = 'ctrl+n', command = 'window.new' },
    { key = 'n', command = 'popup.toggle' },
    { key = 'right', command = 'nav.next' },
    { key = 'left', command = 'nav.previous' },
    { key = 'shift+right', command = 'nav.next_force' },
    { key = 'shift+left', command = 'nav.previous_force' },
    { key = 'shift+down', command = 'nav.next_directory' },
    { key = 'shift+up', command = 'nav.previous_directory' },
    { key = 'shift+home', command = 'nav.first' },
    { key = 'shift+end', command = 'nav.last' },
    { key = 'shift+delete', command = 'image.blacklist' },
    { key = 'shift+enter delete', command = 'directory.blacklist' },
    { key = 'ctrl+shift+z', command = 'blacklist.undo' },
    { key = 'b', command = 'blacklist.manager.toggle' },
    { key = 'e', command = 'nav.end_action.toggle' },
    { key = 'shift+c', command = 'path.copy_image' },
    { key = 'shift+enter c', command = 'path.copy_parent' },
    { key = 'shift+o', command = 'sort.remember', args = { 'directory' } },
    { key = 'shift+enter o', command = 'sort.remember', args = { 'gallery' } },
    -- a sequence: press shift+enter, release, then the arrow (like vscode chords)
    { key = 'shift+enter left', command = 'nav.history_back' },
    { key = 'shift+enter right', command = 'nav.history_forward' },
    { key = 'pagedown', command = 'nav.skip_next' },
    { key = 'pageup', command = 'nav.skip_previous' },
    { key = 's', command = 'nav.skip_count.set' },
    { key = 'a', command = 'location.add' },
    { key = 'o', command = 'sort.cycle' },
    { key = 'f', command = 'view.fullscreen.toggle' },
    { key = 'p', command = 'view.progress.toggle' },
    { key = 'i', command = 'view.invert.toggle' },
    { key = 'd', command = 'view.double_page.toggle' },
    { key = 'm', command = 'view.double_page.manga_mode.toggle' },
    { key = 'f5', command = 'app.reload' },
    { key = 'q', command = 'app.quit' },
}

local MODIFIER_ORDER = { 'ctrl', 'shift', 'alt', 'meta' }
local MODIFIER_ALIASES = { control = 'ctrl', cmd = 'meta', command = 'meta', win = 'meta', super = 'meta', option = 'alt' }
local KEY_ALIASES = {
    arrowright = 'right', arrowleft = 'left', arrowup = 'up', arrowdown = 'down',
    [' '] = 'space', esc = 'escape', plus = '+', ['return'] = 'enter',
}

local function normalize_key_name(name)
    local lower = name:lower()
    return KEY_ALIASES[lower] or lower
end

--- "Ctrl+Shift+ArrowRight" -> "ctrl+shift+right". Returns nil for an invalid chord.
function M.normalize_chord(chord)
    if type(chord) ~= 'string' or chord:match('^%s*$') then return nil end

    -- a sequence of chords separated by spaces ("shift+enter left") is normalised per chord
    local steps = {}
    for step in chord:gmatch('%S+') do steps[#steps + 1] = step end
    if #steps > 1 then
        for i, step in ipairs(steps) do
            steps[i] = M.normalize_chord(step)
            if steps[i] == nil then return nil end
        end
        return table.concat(steps, ' ')
    end

    -- the key itself may be "+", e.g. "ctrl++"
    local text = chord:match('^%s*(.-)%s*$'):gsub('%+%+$', '+plus')
    local parts = {}
    for part in (text .. '+'):gmatch('(.-)%+') do parts[#parts + 1] = part end

    local key = normalize_key_name(table.remove(parts):match('^%s*(.-)%s*$'))
    local present = {}
    for _, part in ipairs(parts) do
        local lower = part:match('^%s*(.-)%s*$'):lower()
        local modifier = MODIFIER_ALIASES[lower] or lower
        local known = false
        for _, m in ipairs(MODIFIER_ORDER) do known = known or m == modifier end
        if not known then return nil end
        present[modifier] = true
    end
    if key == '' then return nil end

    local out = {}
    for _, m in ipairs(MODIFIER_ORDER) do
        if present[m] then out[#out + 1] = m end
    end
    out[#out + 1] = key
    return table.concat(out, '+')
end

--- Key event { key, ctrl, shift, alt, meta } -> normalized chord (nil for modifier-only presses).
function M.event_to_chord(ev)
    local key = normalize_key_name(ev.key or '')
    if key == '' or key == 'control' or key == 'shift' or key == 'alt' or key == 'meta' then
        return nil
    end

    local out = {}
    if ev.ctrl then out[#out + 1] = 'ctrl' end
    if ev.shift then out[#out + 1] = 'shift' end
    if ev.alt then out[#out + 1] = 'alt' end
    if ev.meta then out[#out + 1] = 'meta' end
    out[#out + 1] = key
    return table.concat(out, '+')
end

--- `flag`, `!flag`, joined by `&&` / `||` (`&&` binds tighter). Empty/missing is true.
function M.evaluate_when(expression, state)
    if expression == nil or tostring(expression):match('^%s*$') then return true end

    for conjunction in (tostring(expression) .. '||'):gmatch('(.-)||') do
        local all = true
        for term in (conjunction .. '&&'):gmatch('(.-)&&') do
            local t = term:match('^%s*(.-)%s*$')
            local negated = t:sub(1, 1) == '!'
            if negated then t = t:sub(2):match('^%s*(.-)%s*$') end
            local value = state[t] and true or false
            if value == negated then all = false end
        end
        if all then return true end
    end
    return false
end

--- @return table keymap  list of { chord, command, args, when }
--- @return table errors
function M.build_keymap(defaults, user)
    local errors, keymap = {}, {}

    local function add(binding, source)
        local chord = type(binding) == 'table' and M.normalize_chord(binding.key) or nil
        if chord == nil or type(binding.command) ~= 'string' or binding.command == '' then
            errors[#errors + 1] = source .. ': invalid keybinding ' .. tostring(type(binding) == 'table' and binding.key or binding)
            return
        end

        if binding.command:sub(1, 1) == '-' then
            local removed = binding.command:sub(2)
            local kept = {}
            for _, entry in ipairs(keymap) do
                if not (entry.chord == chord and entry.command == removed) then kept[#kept + 1] = entry end
            end
            keymap = kept
            return
        end

        keymap[#keymap + 1] = {
            chord = chord,
            command = binding.command,
            args = type(binding.args) == 'table' and binding.args or {},
            when = binding.when,
        }
    end

    for _, b in ipairs(defaults) do add(b, 'default') end
    for _, b in ipairs(user or {}) do add(b, 'user') end
    return keymap, errors
end

--- The last entry bound to `chord` whose `when` holds, or nil.
function M.resolve_binding(keymap, chord, state)
    for i = #keymap, 1, -1 do
        if keymap[i].chord == chord and M.evaluate_when(keymap[i].when, state) then
            return keymap[i]
        end
    end
    return nil
end

--- Feeds key chords one at a time and resolves multi-step sequences ("shift+enter left").
--- feed(chord) -> binding | nil, pending. `pending` is true while a longer sequence is still possible;
--- a chord that breaks a pending sequence is retried on its own.
function M.new_sequence_matcher(get_keymap, state)
    local pending = {}
    local matcher = {}

    local function has_longer(prefix)
        for _, entry in ipairs(get_keymap()) do
            if entry.chord:sub(1, #prefix + 1) == prefix .. ' ' and M.evaluate_when(entry.when, state) then return true end
        end
        return false
    end

    function matcher.feed(chord)
        local sequence = table.concat(pending, ' ')
        sequence = sequence == '' and chord or (sequence .. ' ' .. chord)

        local binding = M.resolve_binding(get_keymap(), sequence, state)
        if binding then pending = {} return binding, false end
        if has_longer(sequence) then pending[#pending + 1] = chord return nil, true end
        if #pending > 0 then pending = {} return matcher.feed(chord) end
        return nil, false
    end

    function matcher.is_pending() return #pending > 0 end
    function matcher.reset() pending = {} end
    return matcher
end

--- Remove // and /* */ comments and trailing commas (outside strings) so plain JSON decoders accept the text.
function M.strip_jsonc(text)
    local out, i, n = {}, 1, #text
    while i <= n do
        local c = text:sub(i, i)
        if c == '"' then
            local j = i + 1
            while j <= n and text:sub(j, j) ~= '"' do
                j = j + (text:sub(j, j) == '\\' and 2 or 1)
            end
            out[#out + 1] = text:sub(i, j)
            i = j + 1
        elseif c == '/' and text:sub(i + 1, i + 1) == '/' then
            local e = text:find('\n', i, true)
            i = e or n + 1
        elseif c == '/' and text:sub(i + 1, i + 1) == '*' then
            local _, e = text:find('*/', i + 2, true)
            i = (e or n) + 1
        else
            out[#out + 1] = c
            i = i + 1
        end
    end
    local stripped = table.concat(out)
    -- trailing commas: ", ]" / ", }" (strings were kept intact above, and a string containing ",]" is rare enough)
    return (stripped:gsub(',(%s*[%]}])', '%1'))
end

local tables = require('lib.table_text')

local KEYBINDINGS_HEADER = {
    'keybindings: one binding per line, columns separated by a tab or two or more spaces',
    'key                 command                       when (optional, - for none)    args (optional, separated by spaces)',
    'a key may be a sequence with single spaces, e.g.  shift+enter left',
    'user entries come after the defaults and the last match wins;',
    'a command starting with "-" removes the default binding of that key and command, e.g.  d   -view.double_page.toggle',
}

local function parse_arg(token)
    if token:match('^%-?%d+%.?%d*$') then return tonumber(token) end
    if token == 'true' then return true end
    if token == 'false' then return false end
    return token
end

--- keybindings text -> binding tables { key, command, when, args }
function M.parse_keybindings_text(text)
    local bindings = {}
    for _, row in ipairs(tables.parse_table(text, 4)) do
        local args = {}
        for token in (row[4] or ''):gmatch('%S+') do args[#args + 1] = parse_arg(token) end
        bindings[#bindings + 1] = {
            key = row[1], command = row[2],
            when = (row[3] ~= nil and row[3] ~= '-') and row[3] or nil,
            args = args,
        }
    end
    return bindings
end

function M.format_keybindings_text(bindings)
    local rows = {}
    for _, b in ipairs(bindings) do
        local row = { tostring(b.key), tostring(b.command) }
        local args = type(b.args) == 'table' and b.args or {}
        if b.when or #args > 0 then row[3] = b.when or '-' end
        if #args > 0 then
            local parts = {}
            for i, a in ipairs(args) do parts[i] = tostring(a) end
            row[4] = table.concat(parts, ' ')
        end
        rows[#rows + 1] = row
    end
    return tables.format_table(rows, KEYBINDINGS_HEADER)
end

local function read_file(filename)
    local file = io.open(filename, 'rb')
    if file == nil then return nil end
    local text = file:read('a')
    file:close()
    return text
end

--- Load user bindings from `<dir>/keybindings.txt`, or `<dir>/keybindings.lua` (returns a table).
--- An old `keybindings.json` (VSCode style) is converted once: the text file is written and the json kept as `.bak`.
--- @return table bindings
--- @return table errors a missing file is not an error
function M.load_user_keybindings(dir, json_decode)
    local errors = {}
    local txt_path, json_path = dir .. '/keybindings.txt', dir .. '/keybindings.json'

    local legacy = read_file(json_path)
    if legacy and read_file(txt_path) == nil then
        local ok, parsed = pcall(json_decode, M.strip_jsonc(legacy))
        if not ok or type(parsed) ~= 'table' then
            errors[#errors + 1] = json_path .. ': ' .. (ok and 'expected a JSON array' or tostring(parsed))
            return {}, errors
        end
        local out = io.open(txt_path, 'wb')
        if out then
            out:write(M.format_keybindings_text(parsed))
            out:close()
            os.rename(json_path, json_path .. '.bak')
        end
    end

    local text = read_file(txt_path)
    if text then return M.parse_keybindings_text(text), errors end

    local lua_path = dir .. '/keybindings.lua'
    if io.open(lua_path, 'rb') then
        local chunk, err = loadfile(lua_path)
        if chunk == nil then
            errors[#errors + 1] = lua_path .. ': ' .. tostring(err)
            return {}, errors
        end
        local ok, result = pcall(chunk)
        if ok and type(result) == 'table' then
            return result, errors
        end
        errors[#errors + 1] = lua_path .. ': ' .. (ok and 'expected the file to return a table' or tostring(result))
    end

    return {}, errors
end

return M
