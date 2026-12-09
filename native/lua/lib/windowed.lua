-- Windowing for very large directories: only PAGE_SIZE entries are ever turned into rows, and the
-- window slides by STEP entries when the reader scrolls to its top or bottom edge.
local M = {}

M.PAGE_SIZE = 200
M.STEP = 100

local function clamp_offset(total, offset, page)
    return math.max(0, math.min(offset, math.max(0, total - page)))
end

--- Entries first+1 .. last (1-based, inclusive) are shown; `before` / `after` count the hidden ones.
function M.window_for(total, offset, page)
    page = page or M.PAGE_SIZE
    local start = clamp_offset(total, offset, page)
    local last = math.min(total, start + page)
    return { offset = start, first = start + 1, last = last, before = start, after = total - last }
end

function M.advance(total, offset, step, page)
    return clamp_offset(total, offset + (step or M.STEP), page or M.PAGE_SIZE)
end

function M.retreat(total, offset, step, page)
    return clamp_offset(total, offset - (step or M.STEP), page or M.PAGE_SIZE)
end

return M
