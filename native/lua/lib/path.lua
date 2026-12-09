-- Path helpers. Internal paths always use `/` (see ../../readme.md); the host accepts them on every platform.
local M = {}

local IMAGE_EXTENSIONS = { jpg = true, jpeg = true, png = true, gif = true, bmp = true, webp = true, tiff = true, tif = true }

--- Split on `/` and `\`, dropping empty components.
function M.components(p)
    local out = {}
    for part in p:gsub('\\', '/'):gmatch('[^/]+') do
        out[#out + 1] = part
    end
    return out
end

--- Collapse separators, drop trailing slashes, keep a leading `/`.
function M.normalize(p)
    local joined = table.concat(M.components(p), '/')
    if p:sub(1, 1) == '/' or p:sub(1, 1) == '\\' then
        return '/' .. joined
    end
    return joined
end

function M.join(...)
    return M.normalize(table.concat({ ... }, '/'))
end

function M.filename(p)
    local comps = M.components(p)
    return comps[#comps]
end

--- Parent directory, or nil when there is none ("/" and single relative components).
function M.parent(p)
    local comps = M.components(p)
    if #comps <= 1 then
        if #comps == 1 and M.normalize(p):sub(1, 1) == '/' then return '/' end
        return nil
    end
    table.remove(comps)
    local parent = table.concat(comps, '/')
    return M.normalize(p):sub(1, 1) == '/' and ('/' .. parent) or parent
end

--- Lower-case extension without the dot, "" when there is none.
function M.extension(name)
    local ext = name:match('%.([^%.]+)$')
    return ext and ext:lower() or ''
end

function M.is_image(name)
    return IMAGE_EXTENSIONS[M.extension(name)] == true
end

return M
