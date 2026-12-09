-- Back/forward through the images the reader has viewed (like editor "navigate back/forward").
local M = {}

function M.new(limit)
    limit = limit or 500
    local entries, index = {}, 0

    local h = {}

    --- Record a newly shown image. Showing the current one again changes nothing.
    function h.record(entry)
        local current = entries[index]
        if current and current.path == entry.path then return end
        for i = #entries, index + 1, -1 do entries[i] = nil end -- a new jump discards the forward part
        entries[#entries + 1] = { path = entry.path, root = entry.root }
        if #entries > limit then table.remove(entries, 1) end
        index = #entries
    end

    --- @return table|nil the entry to show, nil at the start
    function h.back()
        if index <= 1 then return nil end
        index = index - 1
        return { path = entries[index].path, root = entries[index].root }
    end

    function h.forward()
        if index >= #entries then return nil end
        index = index + 1
        return { path = entries[index].path, root = entries[index].root }
    end

    function h.size() return #entries end
    return h
end

return M
