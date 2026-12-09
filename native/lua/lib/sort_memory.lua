-- "Always use this sorting method here": remembered per directory (a gallery or an archive is just
-- the directory it lives in). A directory without its own entry uses the nearest remembered ancestor.
local M = {}

local function normalize(p)
    return (tostring(p):gsub('\\', '/'):gsub('/+$', ''))
end

--- @param store table { load = function() -> table|nil, save = function(map) }
function M.new(store)
    local memory = {}
    local map = {}

    local ok, loaded = pcall(store.load)
    if ok and type(loaded) == 'table' then
        for dir, method in pairs(loaded) do
            if type(dir) == 'string' and type(method) == 'string' then map[normalize(dir)] = method end
        end
    end

    local function persist() pcall(store.save, map) end

    --- The directory whose remembered method applies to `dir`, or nil.
    function memory.owner(dir)
        local p = normalize(dir)
        while #p > 0 do
            if map[p] then return p end
            local cut = p:match('^.*()/')
            if cut == nil or cut <= 1 then return nil end
            p = p:sub(1, cut - 1)
        end
        return nil
    end

    function memory.lookup(dir)
        local owner = memory.owner(dir)
        return owner and map[owner] or nil
    end

    function memory.set(dir, method) map[normalize(dir)] = method persist() end

    function memory.forget(dir)
        local p = normalize(dir)
        if map[p] == nil then return false end
        map[p] = nil
        persist()
        return true
    end

    function memory.all()
        local out = {}
        for k, v in pairs(map) do out[k] = v end
        return out
    end

    return memory
end

return M
