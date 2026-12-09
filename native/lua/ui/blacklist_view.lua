-- Manager screen: every blacklisted image and directory with an "undo" button.
local M = {}

local ROW_HEIGHT = 24
local TEXT_SCALE = 2
local PADDING = 12

--- @param p table { blacklist, on_restore(path) }
function M.new(p)
    local view = { open = false, scroll = 0 }

    local function bounds(width, height)
        local w, h = math.floor(width * 0.8), math.floor(height * 0.8)
        return math.floor((width - w) / 2), math.floor((height - h) / 2), w, h
    end

    function view.show() view.open, view.scroll = true, 0 end
    function view.close() view.open = false end
    function view.toggle() if view.open then view.close() else view.show() end end

    function view.rows() return p.blacklist.list() end

    local function clamp(rows, height)
        local _, _, _, h = bounds(0, height)
        local max_scroll = math.max(0, (#rows + 2) * ROW_HEIGHT + PADDING * 2 - h)
        view.scroll = math.max(0, math.min(view.scroll, max_scroll))
    end

    function view.on_wheel(dy, height)
        view.scroll = view.scroll + (dy > 0 and 1 or -1) * ROW_HEIGHT * 3
        clamp(view.rows(), height)
    end

    --- @return string|nil the restored path
    function view.on_click(x, y, width, height)
        local bx, by, bw, bh = bounds(width, height)
        if x < bx or x >= bx + bw or y < by or y >= by + bh then
            view.close() -- a click outside closes the screen
            return nil
        end

        local rows = view.rows()
        local idx = math.floor((y - by - PADDING - ROW_HEIGHT + view.scroll) / ROW_HEIGHT) + 1
        if idx >= 1 and idx <= #rows and x >= bx + bw - PADDING - 5 * 8 * TEXT_SCALE then
            local restored = rows[idx].path
            p.blacklist.remove(restored)
            if p.on_restore then p.on_restore(restored) end
            return restored
        end
        return nil
    end

    function view.draw(g)
        if not view.open then return end
        g.rect(0, 0, g.width, g.height, 0x000000DD)
        local bx, by, bw, bh = bounds(g.width, g.height)
        g.rect(bx, by, bw, bh, 0x111111FF)
        g.clip(bx, by, bw, bh)

        local rows = view.rows()
        clamp(rows, g.height)
        g.text(bx + PADDING, by + PADDING - view.scroll, string.format('Blacklisted (%d)   - click "undo" to restore, Esc/b to close', #rows), 0xFFFFFFFF, TEXT_SCALE)

        if #rows == 0 then
            g.text(bx + PADDING, by + PADDING + ROW_HEIGHT - view.scroll, 'Nothing is blacklisted.', 0x888888FF, TEXT_SCALE)
        end

        local max_chars = math.floor((bw - PADDING * 2 - 8 * 8 * TEXT_SCALE) / (8 * TEXT_SCALE))
        for i, entry in ipairs(rows) do
            local y = by + PADDING + i * ROW_HEIGHT - view.scroll
            if y > by - ROW_HEIGHT and y < by + bh then
                local text = (entry.kind == 'directory' and 'dir ' or 'img ') .. (entry.added or ''):gsub('T', ' '):gsub('Z$', '') .. '  ' .. entry.path
                if #text > max_chars then text = '...' .. text:sub(#text - max_chars + 4) end
                g.text(bx + PADDING, y, text, 0xFFFFFFFF, TEXT_SCALE)
                g.text(bx + bw - PADDING - 4 * 8 * TEXT_SCALE, y, 'undo', 0x00FF00FF, TEXT_SCALE)
            end
        end
        g.clip()
    end

    return view
end

return M
