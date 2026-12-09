-- Index arithmetic for moving through a list of images.
local M = {}

--- Target index for moving `steps` images from `current` (1-based; nil/0 = not in the list).
--- wrap=true wraps around at the ends, wrap=false stops at the first/last image.
--- Returns nil for an empty list.
function M.target_index(p)
    local length = p.length
    if length <= 0 then return nil end

    local current = p.current
    if current == nil or current < 1 or current > length then
        return 1
    end

    local steps = p.steps or 1
    local target = current + (p.backward and -steps or steps)
    if p.wrap == false then
        return math.max(1, math.min(target, length))
    end
    return (target - 1) % length + 1 -- Lua's % is a true modulo
end

--- Parse a user typed skip count: positive integers only.
function M.parse_skip_count(value)
    local text = tostring(value == nil and '' or value):match('^%s*(.-)%s*$')
    if not text:match('^%d+$') then return nil end
    local count = tonumber(text)
    return count > 0 and count or nil
end

return M
