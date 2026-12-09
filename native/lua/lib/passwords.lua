-- The user's list of archive passwords, `passwords.txt` in the config dir: one password per line,
-- tried automatically on every password protected archive. Plain text, so keep the file private.
--   # a line starting with # is a comment, empty lines are skipped
--   \# a password that starts with # (or \) is written with a backslash in front
local files = require('lib.user_files')

local M = {}

local HEADER = '# archive passwords, one per line, tried on every password protected archive (plain text!)\n'

--- The passwords in the text of a file.
function M.parse(text)
    local list, seen = {}, {}
    for line in (text or ''):gmatch('[^\n]+') do
        line = line:gsub('\r$', '')
        if line ~= '' and line:sub(1, 1) ~= '#' then
            if line:sub(1, 1) == '\\' then line = line:sub(2) end
            if line ~= '' and not seen[line] then
                seen[line] = true
                list[#list + 1] = line
            end
        end
    end
    return list
end

local function escape(password)
    local first = password:sub(1, 1)
    if first == '#' or first == '\\' then return '\\' .. password end
    return password
end

function M.load(filename)
    return M.parse(files.read_file(filename))
end

--- Append a password to the file (and to `list`) unless it is there. Returns true when it was added.
--- Passwords with a line break cannot be stored.
function M.add(filename, list, password)
    if password == '' or password:find('[\r\n]') then return false end
    for _, known in ipairs(list) do
        if known == password then return false end
    end
    local text = files.read_file(filename)
    if text == nil then
        text = HEADER
    elseif text ~= '' and text:sub(-1) ~= '\n' then
        text = text .. '\n'
    end
    if not files.write_file(filename, text .. escape(password) .. '\n') then return false end
    list[#list + 1] = password
    return true
end

return M
