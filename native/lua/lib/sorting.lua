-- Sort methods for lists of file infos: { filename, filepath, mtime, ctime } (times in ms).
local path = require('lib.path')

local M = {}

M.METHODS = {
    'SORTING_METHOD_NONE',
    'SORTING_METHOD_FILENAME',
    'SORTING_METHOD_FILESIZE',
    'SORTING_METHOD_GROUP_BY_EXTENSION_AND_SORT_BY_FILENAME',
    'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_NUMBER',
    'SORTING_METHOD_GROUP_BY_FILE_TYPE_AND_SORT_BY_FILENAME',
    'SORTING_METHOD_MODIFICATION_TIME',
    'SORTING_METHOD_CREATION_TIME',
    'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME',
    'SORTING_METHOD_FIRST_FOUND_INT',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_GROUP_ID',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME',
    'SORTING_METHOD_BY_INT_GROUPS',
}

local function compare(a, b)
    if a < b then return -1 elseif a > b then return 1 end
    return 0
end

--- table.sort is not stable; decorate with the original index to make it so.
local function stable_sort(items, cmp)
    local decorated = {}
    for i, item in ipairs(items) do
        decorated[i] = { item = item, idx = i }
    end
    table.sort(decorated, function(a, b)
        local c = cmp(a.item, b.item)
        if c ~= 0 then return c < 0 end
        return a.idx < b.idx
    end)
    local out = {}
    for i, d in ipairs(decorated) do out[i] = d.item end
    return out
end

local function sort_by_key(infos, key_fn, cmp)
    cmp = cmp or compare
    local keyed = {}
    for i, info in ipairs(infos) do
        keyed[i] = { key = key_fn(info), info = info }
    end
    local sorted = stable_sort(keyed, function(a, b) return cmp(a.key, b.key) end)
    local out = {}
    for i, entry in ipairs(sorted) do out[i] = entry.info end
    return out
end

local function find_first_integer(s)
    local digits = s:match('%d+')
    return digits and tonumber(digits) or nil
end

--- Lists of every integer in the name, compared element by element, shorter list first on a tie.
local function compare_int_lists(a, b)
    for i = 1, math.min(#a, #b) do
        local c = compare(a[i], b[i])
        if c ~= 0 then return c end
    end
    return compare(#a, #b)
end

local function int_list(name)
    local list = {}
    for digits in name:gmatch('%d+') do list[#list + 1] = tonumber(digits) end
    return list
end

local function by_basename(infos)
    return sort_by_key(infos, function(fi) return path.filename(fi.filename) or fi.filename end)
end

local function by_int_groups(infos)
    return sort_by_key(infos, function(fi) return int_list(fi.filename) end, compare_int_lists)
end

--- First integer of the extension-less name; names without one go last.
local function by_first_found_int(infos)
    local valid, invalid = {}, {}
    for _, info in ipairs(infos) do
        local name = info.filename
        local dot = name:match('^.*()%.')
        local base = dot and name:sub(1, dot - 1) or name
        local value = (dot ~= 1 and #base > 0) and find_first_integer(base) or nil
        if value == nil then
            invalid[#invalid + 1] = info
        else
            valid[#valid + 1] = { key = value, info = info }
        end
    end
    valid = stable_sort(valid, function(a, b) return compare(a.key, b.key) end)
    local out = {}
    for _, entry in ipairs(valid) do out[#out + 1] = entry.info end
    for _, info in ipairs(invalid) do out[#out + 1] = info end
    return out
end

local function by_time(field)
    return function(infos)
        return sort_by_key(infos, function(fi) return fi[field] or 0 end)
    end
end

--- pixiv names: <gallery_id>_p<page>.<ext>
local function parse_pixiv(filename)
    local id, page = filename:match('^(%d+)_p(%d+)%.[^%.]*$')
    if id then return id, tonumber(page) end
end

--- Group pages of one gallery together, galleries ordered by their newest file; other files last.
local function by_pixiv_group(field)
    return function(infos)
        local groups, order, others = {}, {}, {}
        for _, info in ipairs(infos) do
            local id, page = parse_pixiv(info.filename)
            if id then
                if not groups[id] then
                    groups[id] = { time = -math.huge, entries = {} }
                    order[#order + 1] = groups[id]
                end
                local group = groups[id]
                local time = info[field] or 0
                group.time = math.max(group.time, time)
                group.entries[#group.entries + 1] = { info = info, page = page }
            else
                others[#others + 1] = info
            end
        end

        order = stable_sort(order, function(a, b) return compare(a.time, b.time) end)
        local out = {}
        for _, group in ipairs(order) do
            local entries = stable_sort(group.entries, function(a, b) return compare(a.page, b.page) end)
            for _, entry in ipairs(entries) do out[#out + 1] = entry.info end
        end
        for _, info in ipairs(others) do out[#out + 1] = info end
        return out
    end
end

local SORTERS = {
    SORTING_METHOD_FILENAME = by_basename,
    SORTING_METHOD_CREATION_TIME = by_time('ctime'),
    SORTING_METHOD_MODIFICATION_TIME = by_time('mtime'),
    SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME = by_basename,
    SORTING_METHOD_FIRST_FOUND_INT = by_first_found_int,
    SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME = by_pixiv_group('mtime'),
    SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME = by_pixiv_group('ctime'),
    SORTING_METHOD_BY_INT_GROUPS = by_int_groups,
}

--- Sorted copy of `infos`. NONE and not-yet-implemented methods keep the input order
--- (the host lists directories by name, so that is name order).
function M.sort(infos, method)
    local sorter = SORTERS[method]
    if #infos < 2 or sorter == nil then
        return infos
    end
    return sorter(infos)
end

return M
