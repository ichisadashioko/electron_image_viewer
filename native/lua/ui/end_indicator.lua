-- Feedback for reaching the end of a directory: an edge flashes, a label appears and a bar fills for
-- `duration` seconds. Keeping the key down for that long calls on_complete(backward); releasing cancels.
local M = {}

local BUMP_SECONDS = 0.35
local LINGER_SECONDS = 1.5
local FRAME = 0.03

--- @param p table { host, duration?, describe(backward) -> string, on_complete(backward) }
function M.new(p)
    local host = p.host
    local duration = p.duration or 2
    local ind = {}
    local shown = nil -- { backward, started, holding, until_time, text }

    local function redraw_soon() host.request_redraw_after(FRAME) end

    --- A navigation step could not move. Key repeats call this again and change nothing.
    --- holdable: false for mouse input (there is no key to hold).
    function ind.reached(backward, holdable)
        if shown and shown.holding and shown.backward == backward then return end
        local now = host.now()
        local label = (backward and 'Start' or 'End') .. ' reached'
        if holdable then label = label .. ' - keep holding to ' .. p.describe(backward) end
        shown = { backward = backward, started = now, holding = holdable and true or false, text = label, expires = now + LINGER_SECONDS }
        redraw_soon()
    end

    --- The key was released: cancel a hold in progress, leave the hint for a moment.
    function ind.release()
        if shown and shown.holding then
            shown.holding = false
            shown.expires = host.now() + LINGER_SECONDS / 2
        end
    end

    function ind.clear() shown = nil end

    function ind.message(text, seconds)
        local now = host.now()
        shown = { text = text, holding = false, started = now - BUMP_SECONDS, expires = now + (seconds or LINGER_SECONDS), plain = true }
        redraw_soon()
    end

    function ind.is_holding() return shown ~= nil and shown.holding end
    function ind.active() return shown ~= nil end

    --- Called from the timer: finish a hold, expire the hint.
    function ind.tick(now)
        if shown == nil then return end
        if shown.holding and now - shown.started >= duration then
            local backward = shown.backward
            shown = nil
            p.on_complete(backward)
            return
        end
        if not shown.holding and now >= shown.expires then
            shown = nil
            return
        end
        redraw_soon()
    end

    function ind.draw(g)
        if shown == nil then return end
        local now = host.now()
        local age = now - shown.started

        if not shown.plain and age < BUMP_SECONDS then
            -- the edge that was hit flashes and fades
            local alpha = math.floor(200 * (1 - age / BUMP_SECONDS))
            local w = math.floor(g.width * 0.04)
            local x = shown.backward and 0 or g.width - w
            g.rect(x, 0, w, g.height, 0xFF3030 * 256 + alpha)
        end

        local scale = 2
        local text_w = #shown.text * 8 * scale
        local box_w = math.max(text_w + 32, 320)
        local box_h = shown.holding and 8 * scale + 40 or 8 * scale + 24
        local x, y = math.floor((g.width - box_w) / 2), g.height - box_h - 40
        g.rect(x, y, box_w, box_h, 0x000000CC)
        g.text(x + math.floor((box_w - text_w) / 2), y + 12, shown.text, 0xFFFFFFFF, scale)
        if shown.holding then
            local fraction = math.min(1, age / duration)
            g.rect(x + 16, y + 8 * scale + 24, box_w - 32, 6, 0x333333FF)
            g.rect(x + 16, y + 8 * scale + 24, math.floor((box_w - 32) * fraction), 6, 0x00FF00FF)
        end
    end

    return ind
end

return M
