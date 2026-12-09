-- Images and directories the reader never wants to see again. Hidden from the side panel and from
-- navigation; restorable from the manager screen. Persisted as JSON.
local M = {}

local function normalize(p)
    return (tostring(p):gsub('\\', '/'):gsub('/+$', ''))
end

--- @param store table { load = function() -> table|nil, save = function(entries) }
local user_files = require('lib.user_files')

function M.new(store, now)
    local bl = {}
    local entries, index = {}, {}
    now = now or user_files.iso_now

    local ok, loaded = pcall(store.load)
    if ok and type(loaded) == 'table' then
        for _, e in ipairs(loaded) do
            if type(e) == 'table' and type(e.path) == 'string' and (e.kind == 'image' or e.kind == 'directory') then
                local p = normalize(e.path)
                if not index[p] then
                    entries[#entries + 1] = { path = p, kind = e.kind, added = user_files.iso(e.added) }
                    index[p] = true
                end
            end
        end
    end

    local function persist() pcall(store.save, entries) end

    --- True when the path itself, or a blacklisted directory above it, is listed.
    function bl.has(p)
        if next(index) == nil then return false end
        p = normalize(p)
        while #p > 0 do
            if index[p] then return true end
            local cut = p:match('^.*()/')
            if cut == nil or cut <= 1 then return false end
            p = p:sub(1, cut - 1)
        end
        return false
    end

    function bl.add(p, kind)
        p = normalize(p)
        if index[p] then return false end
        entries[#entries + 1] = { path = p, kind = kind, added = user_files.iso(now()) }
        index[p] = true
        persist()
        return true
    end

    function bl.remove(p)
        p = normalize(p)
        if not index[p] then return false end
        index[p] = nil
        local kept = {}
        for _, e in ipairs(entries) do if e.path ~= p then kept[#kept + 1] = e end end
        entries = kept
        persist()
        return true
    end

    --- Names of the blacklisted entries that sit directly inside `dir` (to leave them out of a read).
    function bl.names_in(dir)
        dir = normalize(dir)
        local out = {}
        for _, e in ipairs(entries) do
            local parent, name = e.path:match('^(.*)/([^/]+)$')
            if parent == dir or (parent == '' and dir == '/') then out[#out + 1] = name end
        end
        return out
    end

    --- The entry added last (the newest time; of equal times, the one stored last), or nil.
    function bl.latest()
        local best
        for _, e in ipairs(entries) do
            if best == nil or e.added >= best.added then best = e end
        end
        return best and { path = best.path, kind = best.kind, added = best.added } or nil
    end

    --- Newest first.
    function bl.list()
        local out = {}
        for i, e in ipairs(entries) do out[i] = { path = e.path, kind = e.kind, added = e.added } end
        table.sort(out, function(a, b) return a.added > b.added end) -- ISO times sort as text
        return out
    end

    return bl
end

M.normalize = normalize
return M
