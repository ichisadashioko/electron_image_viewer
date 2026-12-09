-- User settings in `settings.txt` of the config dir, a plain text table (see table_text.lua):
--
--   # name<TAB or 2+ spaces>value
--   show_progress      true
--   progress_edge      bottom
--   progress_color     #0f0
--
-- Unknown names and bad values are reported and ignored, the defaults stay.
local tables = require('lib.table_text')

local M = {}

local EDGES = { top = true, bottom = true, left = true, right = true }

--- "#0f0", "#00ff00" or "#00ff0080" -> 0xRRGGBBAA, or nil.
function M.parse_color(text)
    local hex = type(text) == 'string' and text:match('^#(%x+)$')
    if not hex then return nil end
    if #hex == 3 or #hex == 4 then
        hex = hex:gsub('.', function(c) return c .. c end)
    end
    if #hex == 6 then hex = hex .. 'ff' end
    if #hex ~= 8 then return nil end
    return tonumber(hex, 16)
end

local function parse_bool(text)
    if text == 'true' or text == 'yes' or text == 'on' or text == '1' then return true end
    if text == 'false' or text == 'no' or text == 'off' or text == '0' then return false end
    return nil
end

--- name -> { default, parse(text) -> value|nil, comment }
M.SPEC = {
    show_progress = { default = false, parse = parse_bool, comment = 'a thin line that shows how far through the directory you are (toggle: p)' },
    progress_edge = { default = 'bottom', parse = function(t) return EDGES[t] and t or nil end, comment = 'top, bottom, left or right (left/right fill downwards)' },
    progress_color = { default = 0x00FF00FF, parse = M.parse_color, comment = 'colour of the progress line, #rgb or #rrggbb' },
    progress_thickness = { default = 2, parse = function(t) local n = tonumber(t) return n and n >= 1 and n <= 20 and math.floor(n) or nil end, comment = 'thickness in pixels' },
    panel_width = { default = 0, parse = function(t) local n = tonumber(t) return n and n >= 0 and math.floor(n) or nil end, comment = 'width of the side panel in pixels, 0 for half the window (drag its right edge to resize)' },
    save_passwords = { default = false, parse = parse_bool, comment = 'keep the passwords typed for archives in passwords.txt (plain text!) so they are tried on every archive' },
    floating_buttons = { default = true, parse = parse_bool, comment = 'previous/next directory, skip and panel buttons that appear when the mouse is near' },
}

local ORDER = { 'show_progress', 'progress_edge', 'progress_color', 'progress_thickness', 'floating_buttons', 'panel_width', 'save_passwords' }
local DEFAULT_TEXT = { show_progress = 'false', progress_edge = 'bottom', progress_color = '#0f0', progress_thickness = '2', floating_buttons = 'true', panel_width = '0', save_passwords = 'false' }

function M.defaults()
    local out = {}
    for name, spec in pairs(M.SPEC) do out[name] = spec.default end
    return out
end

--- @return table values, table errors
function M.parse(text)
    local values, errors = M.defaults(), {}
    for _, row in ipairs(tables.parse_table(text or '', 2)) do
        local name, value = row[1], row[2]
        local spec = M.SPEC[name]
        if spec == nil then
            errors[#errors + 1] = 'settings: unknown setting "' .. tostring(name) .. '"'
        else
            local parsed
            if value ~= nil then parsed = spec.parse(value) end
            if parsed == nil then
                errors[#errors + 1] = string.format('settings: bad value "%s" for %s', tostring(value), name)
            else
                values[name] = parsed
            end
        end
    end
    return values, errors
end

--- The commented template written when there is no settings file yet.
function M.template()
    local lines = { '# viewer settings: name, then the value (separate with a tab or two spaces).' }
    for _, name in ipairs(ORDER) do
        lines[#lines + 1] = ''
        lines[#lines + 1] = '# ' .. M.SPEC[name].comment
        lines[#lines + 1] = name .. '\t' .. DEFAULT_TEXT[name]
    end
    return table.concat(lines, '\n') .. '\n'
end

--- Read `<config_dir>/settings.txt` (creating the template when it is missing).
function M.load(config_dir)
    local filename = config_dir .. '/settings.txt'
    local file = io.open(filename, 'rb')
    if file == nil then
        local out = io.open(filename, 'wb')
        if out then out:write(M.template()) out:close() end
        return M.defaults(), {}
    end
    local text = file:read('a')
    file:close()
    return M.parse(text)
end

return M
