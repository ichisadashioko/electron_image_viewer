-- A profile customises the one app for a use case. Select with `viewer --profile=pixiv`
-- or the VIEWER_PROFILE environment variable.
local M = {}

M.PROFILES = {
    default = {
        sorting_methods = nil, -- nil = all
        default_sorting_method = 'SORTING_METHOD_NONE',
    },
    pixiv = {
        sorting_methods = {
            'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
            'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME',
        },
        default_sorting_method = 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
        name_filter = 'pixiv', -- only <id>_p<page>.<ext> files are read at all (directories stay)
    },
}

function M.get(name)
    local profile = M.PROFILES[name] and name or 'default'
    local out = { name = profile }
    for k, v in pairs(M.PROFILES[profile]) do out[k] = v end
    return out
end

return M
