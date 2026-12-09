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

local function extension_of(name)
    local dot = name:match('^.*()%.')
    if dot == nil or dot == 1 then return '' end
    return name:sub(dot + 1):lower()
end

local function base_of(name)
    local dot = name:match('^.*()%.')
    if dot == nil or dot == 1 then return name end
    return name:sub(1, dot - 1)
end

--- Smallest file first; directories (no size) keep their place in front.
local function by_filesize(infos)
    return sort_by_key(infos, function(fi) return fi.is_dir and -1 or (fi.size or 0) end)
end

--- Files with the same extension (case ignored) sit together, extensions in alphabetical order
--- (no extension first), by name inside a group.
local function by_extension_group(infos)
    return sort_by_key(infos, function(fi) return { extension_of(fi.filename), fi.filename } end, function(a, b)
        local c = compare(a[1], b[1])
        if c ~= 0 then return c end
        return compare(a[2], b[2])
    end)
end

--- Names made of digits only (extension ignored) by value; every other name after them, by name.
local function by_number(infos)
    return sort_by_key(infos, function(fi)
        local base = base_of(fi.filename)
        if base:match('^%d+$') then return { 0, tonumber(base), '' } end
        return { 1, 0, fi.filename }
    end, function(a, b)
        local c = compare(a[1], b[1])
        if c ~= 0 then return c end
        c = compare(a[2], b[2])
        if c ~= 0 then return c end
        return compare(a[3], b[3])
    end)
end

local TYPE_ALIASES = { jpeg = 'jpg', tif = 'tiff' }

--- Directories first, then one group per image format (jpg/jpeg and tif/tiff count as one),
--- by name inside a group.
local function by_file_type_group(infos)
    return sort_by_key(infos, function(fi)
        if fi.is_dir then return { '', fi.filename } end
        local ext = extension_of(fi.filename)
        return { TYPE_ALIASES[ext] or ext, fi.filename }
    end, function(a, b)
        local c = compare(a[1], b[1])
        if c ~= 0 then return c end
        return compare(a[2], b[2])
    end)
end

--- Pixiv pages grouped by gallery id (a number), pages in order; other files last.
local function by_pixiv_group_id(infos)
    local pixiv, others = {}, {}
    for _, info in ipairs(infos) do
        local id, page = parse_pixiv(info.filename)
        if id then
            pixiv[#pixiv + 1] = { id = tonumber(id), page = page, info = info }
        else
            others[#others + 1] = info
        end
    end
    pixiv = stable_sort(pixiv, function(a, b)
        local c = compare(a.id, b.id)
        if c ~= 0 then return c end
        return compare(a.page, b.page)
    end)
    local out = {}
    for _, e in ipairs(pixiv) do out[#out + 1] = e.info end
    for _, info in ipairs(others) do out[#out + 1] = info end
    return out
end

local SORTERS = {
    SORTING_METHOD_FILENAME = by_basename,
    SORTING_METHOD_FILESIZE = by_filesize,
    SORTING_METHOD_GROUP_BY_EXTENSION_AND_SORT_BY_FILENAME = by_extension_group,
    SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_NUMBER = by_number,
    SORTING_METHOD_GROUP_BY_FILE_TYPE_AND_SORT_BY_FILENAME = by_file_type_group,
    SORTING_METHOD_PIXIV_GROUP_SORT_BY_GROUP_ID = by_pixiv_group_id,
    SORTING_METHOD_CREATION_TIME = by_time('ctime'),
    SORTING_METHOD_MODIFICATION_TIME = by_time('mtime'),
    SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME = by_basename,
    SORTING_METHOD_FIRST_FOUND_INT = by_first_found_int,
    SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME = by_pixiv_group('mtime'),
    SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME = by_pixiv_group('ctime'),
    SORTING_METHOD_BY_INT_GROUPS = by_int_groups,
}

--- Sorted copy of `infos`. NONE (and a method this build does not know, e.g. from an old session or
--- sort memory file) keeps the input order.
function M.sort(infos, method)
    local sorter = SORTERS[method]
    if #infos < 2 or sorter == nil then
        return infos
    end
    return sorter(infos)
end

return M
