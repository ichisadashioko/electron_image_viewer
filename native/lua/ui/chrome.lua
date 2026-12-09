-- Things drawn around the image: floating mouse buttons, the progress line, the path bar (the
-- custom title bar on Windows, or revealed at the top edge in full screen) and its context menu.
local M = {}

local BAR_H = 28
local TEXT = 2
local BUTTON_W, BUTTON_H, MARGIN = 48, 28, 10
local MENU_ROW = 26
local BORDER = 4 -- resize zone of a custom title bar window
local DOUBLE_CLICK = 0.4

local COLOR = {
    bar = 0x101010F0, text = 0xFFFFFFFF, dim = 0x999999FF, hover = 0x00FF0044, close = 0xE04040CC,
    button = 0x00000080, accent = 0x00FF00FF, menu = 0x202020F8,
}

--- @param app table the app (state, host, panel, commands)
function M.new(app)
    local chrome = { reveal = false, menu = nil, mouse_x = -1, mouse_y = -1, last_bar_click = -10 }
    local state, host = app.state, app.host

    local function custom_titlebar() return host.custom_titlebar and not host.is_fullscreen() end

    --- Pixels at the top that belong to the custom title bar (the image and panel start below).
    function chrome.inset() return custom_titlebar() and BAR_H or 0 end
    --- Tell the host how tall the title bar is; true when that changed (the frame needs redrawing).
    function chrome.sync_inset()
        local inset = chrome.inset()
        host.set_top_inset(inset)
        local changed = chrome.synced_inset ~= inset
        chrome.synced_inset = inset
        return changed
    end

    local function bar_visible()
        return custom_titlebar() or (host.is_fullscreen() and (chrome.reveal or (chrome.menu ~= nil and chrome.menu.from_bar)))
    end

    local function bar_text()
        if state.showing_path == nil then return 'viewer' end
        local p = state.progress
        return (p and string.format('%d/%d  ', p.index, p.total) or '') .. state.showing_path
    end

    local function inside(x, y, r) return x >= r.x and x < r.x + r.w and y >= r.y and y < r.y + r.h end

    -- ---- window buttons (custom title bar) ----

    local function window_buttons(width)
        return {
            { label = '_', command = 'minimize', x = width - 3 * 40, y = 0, w = 40, h = BAR_H },
            { label = '[]', command = 'toggle_maximize', x = width - 2 * 40, y = 0, w = 40, h = BAR_H },
            { label = 'X', command = 'close', x = width - 40, y = 0, w = 40, h = BAR_H, close = true },
        }
    end

    -- ---- floating buttons ----

    --- Button groups; each shows only while the mouse is near it (like the Electron app's).
    local function groups(width, height)
        local function stack(side, specs)
            local buttons = {}
            for i, spec in ipairs(specs) do
                buttons[i] = {
                    label = spec.label, command = spec.command,
                    x = side == 'left' and 0 or width - BUTTON_W,
                    y = height - MARGIN - i * BUTTON_H, w = BUTTON_W, h = BUTTON_H,
                }
            end
            local top = buttons[#buttons].y
            return { buttons = buttons, zone = { x = buttons[1].x - (side == 'right' and 12 or 0), y = top - 12, w = BUTTON_W + 12, h = height - top } }
        end
        local out = {
            stack('left', {
                { label = 'P1', command = 'nav.previous_directory' },
                { label = 'P2', command = 'nav.previous_force' },
                { label = 'S-', command = 'nav.skip_previous' },
            }),
            stack('right', {
                { label = 'N1', command = 'nav.next_directory' },
                { label = 'N2', command = 'nav.next_force' },
                { label = 'S+', command = 'nav.skip_next' },
            }),
        }
        if not app.panel.visible then
            local panel_button = { label = 'panel', command = 'popup.toggle', x = 0, y = chrome.inset(), w = 8 * TEXT * 5 + 16, h = BUTTON_H }
            out[#out + 1] = { buttons = { panel_button }, zone = { x = 0, y = panel_button.y, w = panel_button.w + 12, h = BUTTON_H + 12 } }
        end
        return out
    end

    -- ---- the context menu ----

    --- The menu of the path bar.
    local BAR_ITEMS = {
        { label = 'Copy image path', run = function() app.commands.execute('path.copy_image') end },
        { label = 'Copy directory path', run = function() app.commands.execute('path.copy_parent') end },
    }

    --- Show a context menu at (x, y). items: array of { label, run = function }.
    function chrome.open_menu(x, y, items, from_bar)
        chrome.menu = { x = x, y = y, items = items, from_bar = from_bar }
    end

    local function menu_rect(width, height)
        local longest = 0
        for _, item in ipairs(chrome.menu.items) do longest = math.max(longest, #item.label) end
        local w = 8 * TEXT * longest + 16
        local h = #chrome.menu.items * MENU_ROW
        local x = math.max(0, math.min(chrome.menu.x, width - w))
        local y = math.max(0, math.min(chrome.menu.y, height - h))
        return { x = x, y = y, w = w, h = h }
    end

    -- ---- events ----

    local function resize_edge(x, y, width, height)
        local vertical = (y < BORDER and 'n') or (y >= height - BORDER and 's') or ''
        local horizontal = (x < BORDER and 'w') or (x >= width - BORDER and 'e') or ''
        local edge = vertical .. horizontal
        return edge ~= '' and edge or nil
    end

    --- @return boolean true when the click belonged to the chrome
    function chrome.on_mouse(ev, width, height)
        if chrome.menu then
            local rect = menu_rect(width, height)
            if ev.button == 'left' and inside(ev.x, ev.y, rect) then
                local item = chrome.menu.items[math.floor((ev.y - rect.y) / MENU_ROW) + 1]
                chrome.menu = nil
                if item then item.run() end
            else
                chrome.menu = nil
            end
            return true
        end

        if ev.button == 'left' and custom_titlebar() then
            local edge = resize_edge(ev.x, ev.y, width, height)
            if edge then
                host.window_command('resize_' .. edge)
                return true
            end
        end

        if bar_visible() and ev.y < BAR_H then
            if ev.button == 'right' then
                chrome.open_menu(ev.x, ev.y, BAR_ITEMS, true)
                return true
            end
            if ev.button ~= 'left' then return true end
            if custom_titlebar() then
                for _, b in ipairs(window_buttons(width)) do
                    if inside(ev.x, ev.y, b) then
                        if b.command == 'close' then host.quit() else host.window_command(b.command) end
                        return true
                    end
                end
                local now = host.now()
                if now - chrome.last_bar_click < DOUBLE_CLICK then
                    chrome.last_bar_click = -10
                    host.window_command('toggle_maximize')
                else
                    chrome.last_bar_click = now
                    host.window_command('drag')
                end
            end
            return true
        end

        if ev.button == 'left' and state.floating_buttons and not app.panel.contains(ev.x, ev.y, width, height) then
            for _, group in ipairs(groups(width, height)) do
                for _, b in ipairs(group.buttons) do
                    if inside(ev.x, ev.y, b) then
                        app.commands.execute(b.command)
                        return true
                    end
                end
            end
        end
        return false
    end

    function chrome.on_move(x, y)
        chrome.mouse_x, chrome.mouse_y = x, y
        if host.is_fullscreen() then
            if y <= 2 then chrome.reveal = true
            elseif y > BAR_H + 6 and chrome.menu == nil then chrome.reveal = false end
        end
    end

    function chrome.on_leave()
        chrome.mouse_x, chrome.mouse_y = -1, -1
        if chrome.menu == nil then chrome.reveal = false end
    end

    --- True while the mouse is on something of the chrome (the cursor must not hide then).
    function chrome.contains(x, y, width, height)
        if chrome.menu then return true end
        if bar_visible() and y < BAR_H then return true end
        if state.floating_buttons then
            for _, group in ipairs(groups(width, height)) do
                if inside(x, y, group.zone) then return true end
            end
        end
        return false
    end

    -- ---- drawing ----

    local function draw_progress(g)
        local p = state.progress
        if not state.show_progress or p == nil or p.total == 0 then return end
        local fraction = math.max(0, math.min(1, p.index / p.total))
        local t = state.progress_thickness
        local top = chrome.inset()
        local reversed = state.double_page and state.double_page_manga_mode -- right to left reading
        local edge = state.progress_edge

        if edge == 'top' or edge == 'bottom' then
            local length = math.floor(g.width * fraction + 0.5)
            local y = edge == 'top' and top or g.height - t
            g.rect(reversed and g.width - length or 0, y, length, t, state.progress_color)
        else
            local length = math.floor((g.height - top) * fraction + 0.5)
            g.rect(edge == 'left' and 0 or g.width - t, top, t, length, state.progress_color)
        end
    end

    local function draw_button(g, b, hovered, alpha_hover)
        g.rect(b.x, b.y, b.w, b.h, hovered and COLOR.hover or COLOR.button)
        local text_w = 8 * TEXT * #b.label
        g.text(b.x + math.floor((b.w - text_w) / 2), b.y + math.floor((b.h - 8 * TEXT) / 2), b.label, COLOR.accent, TEXT)
    end

    local function draw_floating(g)
        if not state.floating_buttons then return end
        for _, group in ipairs(groups(g.width, g.height)) do
            if inside(chrome.mouse_x, chrome.mouse_y, group.zone) then
                for _, b in ipairs(group.buttons) do draw_button(g, b, inside(chrome.mouse_x, chrome.mouse_y, b)) end
            end
        end
    end

    local function draw_bar(g)
        if not bar_visible() then return end
        g.rect(0, 0, g.width, BAR_H, COLOR.bar)
        local buttons = custom_titlebar() and window_buttons(g.width) or {}
        local text_right = #buttons > 0 and buttons[1].x or g.width
        local max_chars = math.max(0, math.floor((text_right - 16) / (8 * TEXT)))
        local text = bar_text()
        if utf8.len(text) and utf8.len(text) > max_chars and max_chars > 1 then
            text = '~' .. text:sub(utf8.offset(text, utf8.len(text) - max_chars + 2))
        end
        g.text(8, math.floor((BAR_H - 8 * TEXT) / 2), text, COLOR.text, TEXT)
        for _, b in ipairs(buttons) do
            if inside(chrome.mouse_x, chrome.mouse_y, b) then
                g.rect(b.x, b.y, b.w, b.h, b.close and COLOR.close or COLOR.hover)
            end
            g.text(b.x + math.floor((b.w - 8 * TEXT * #b.label) / 2), math.floor((BAR_H - 8 * TEXT) / 2), b.label, COLOR.text, TEXT)
        end
    end

    local function draw_menu(g)
        if not chrome.menu then return end
        local rect = menu_rect(g.width, g.height)
        g.rect(rect.x, rect.y, rect.w, rect.h, COLOR.menu)
        for i, item in ipairs(chrome.menu.items) do
            local y = rect.y + (i - 1) * MENU_ROW
            if inside(chrome.mouse_x, chrome.mouse_y, { x = rect.x, y = y, w = rect.w, h = MENU_ROW }) then
                g.rect(rect.x, y, rect.w, MENU_ROW, COLOR.hover)
            end
            g.text(rect.x + 8, y + math.floor((MENU_ROW - 8 * TEXT) / 2), item.label, COLOR.text, TEXT)
        end
    end

    function chrome.draw(g)
        if chrome.sync_inset() then host.request_redraw_after(0.01) end
        draw_progress(g)
        draw_floating(g)
        draw_bar(g)
        draw_menu(g)
    end

    return chrome
end

return M
