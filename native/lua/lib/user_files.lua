-- Stores for the per-user data files in the config dir, as plain text tables (see table_text.lua):
--   blacklist.tsv     <iso time>  <image|directory>  <path>
--   sort_memory.tsv   <directory>  <sorting method>
-- An older .json file is converted once and kept as .json.bak.
local tables = require('lib.table_text')

local M = {}

local function read_file(filename)
    local file = io.open(filename, 'rb')
    if file == nil then return nil end
    local text = file:read('a')
    file:close()
    return text
end

local function write_file(filename, text)
    local file = io.open(filename, 'wb')
    if file == nil then return false end
    file:write(text)
    file:close()
    return true
end

--- Convert `<name>.json` next to `filename` once: write the text file and keep the json as .bak.
function M.migrate_json(filename, json_decode, convert)
    local legacy = filename:gsub('%.[^./\\]+$', '.json')
    if legacy == filename or read_file(filename) ~= nil then return end
    local text = read_file(legacy)
    if text == nil then return end
    local ok, value = pcall(json_decode, text)
    if not ok or type(value) ~= 'table' then return end
    if write_file(filename, convert(value)) then os.rename(legacy, legacy .. '.bak') end
end

--- "2026-12-09T10:20:30Z" for an epoch time or an already formatted string
function M.iso(value)
    if type(value) == 'string' and value ~= '' then return value end
    local seconds = tonumber(value)
    if seconds == nil or seconds <= 0 then return '' end
    if seconds > 1e11 then seconds = seconds / 1000 end -- milliseconds
    return os.date('!%Y-%m-%dT%H:%M:%SZ', math.floor(seconds))
end

function M.iso_now() return os.date('!%Y-%m-%dT%H:%M:%SZ') end

local BLACKLIST_HEADER = {
    'blacklisted images and directories (hidden everywhere; remove a line to undo it)',
    'time (UTC)<TAB>kind (image or directory)<TAB>path',
}

local function blacklist_to_text(entries)
    local rows = {}
    for i, e in ipairs(entries) do
        local when = M.iso(e.added)
        rows[i] = { when ~= '' and when or '-', e.kind, e.path } -- '-': unknown time (keeps the columns aligned)
    end
    return tables.format_table(rows, BLACKLIST_HEADER)
end

function M.blacklist_store(filename, host)
    return {
        load = function()
            M.migrate_json(filename, host.json_decode, blacklist_to_text)
            local text = read_file(filename)
            if text == nil then return {} end
            local entries = {}
            for _, row in ipairs(tables.parse_table(text, 3)) do
                entries[#entries + 1] = { added = row[1] ~= '-' and row[1] or '', kind = row[2], path = row[3] }
            end
            return entries
        end,
        save = function(entries) write_file(filename, blacklist_to_text(entries)) end,
    }
end

local SORT_HEADER = {
    'sorting method remembered per directory (applies to everything below it too)',
    'directory<TAB>sorting method',
}

local function sort_memory_to_text(map)
    local dirs = {}
    for dir in pairs(map) do dirs[#dirs + 1] = dir end
    table.sort(dirs)
    local rows = {}
    for i, dir in ipairs(dirs) do rows[i] = { dir, map[dir] } end
    return tables.format_table(rows, SORT_HEADER)
end

function M.sort_memory_store(filename, host)
    return {
        load = function()
            M.migrate_json(filename, host.json_decode, sort_memory_to_text)
            local text = read_file(filename)
            if text == nil then return {} end
            local map = {}
            for _, row in ipairs(tables.parse_table(text, 2)) do
                if row[2] then map[row[1]] = row[2] end
            end
            return map
        end,
        save = function(map) write_file(filename, sort_memory_to_text(map)) end,
    }
end

M.read_file, M.write_file = read_file, write_file
return M
