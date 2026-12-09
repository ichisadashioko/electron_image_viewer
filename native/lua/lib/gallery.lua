-- Walks a directory tree lazily in sorted order: only the directories that are actually
-- needed are listed (the point of this app is not reading a whole HDD before showing an image).
local path = require('lib.path')

local M = {}

--- @param list_entries function(dir) -> array of { name, path, is_dir } sorted, dirs and images only
function M.new(list_entries)
    local gallery = {}

    --- First image below `dir` in forward (or backward) order, descending into sub directories.
    --- `list` (default: the sorted lister) can be a faster one that returns what is known right now.
    function gallery.first_image_in(dir, backward, list)
        list = list or list_entries
        local entries = list(dir)
        local first, last, step = 1, #entries, 1
        if backward then first, last, step = #entries, 1, -1 end

        for i = first, last, step do
            local entry = entries[i]
            if not entry.is_dir then
                return entry.path
            end
            local found = gallery.first_image_in(entry.path, backward, list)
            if found then return found end
        end
        return nil
    end

    --- The image after (or before) `from` within `root`, walking up into parent directories,
    --- wrapping around at the ends. Returns nil when `root` holds no image.
    function gallery.next_image(root, from, backward)
        root = path.normalize(root)
        local dir, name = path.parent(from), path.filename(from)

        while dir ~= nil do
            local entries = list_entries(dir)
            local idx
            for i, entry in ipairs(entries) do
                if entry.name == name then idx = i break end
            end

            if idx then
                local first, last, step = idx + 1, #entries, 1
                if backward then first, last, step = idx - 1, 1, -1 end
                for i = first, last, step do
                    local entry = entries[i]
                    if not entry.is_dir then return entry.path end
                    local found = gallery.first_image_in(entry.path, backward)
                    if found then return found end
                end
            end

            if path.normalize(dir) == root then break end
            name, dir = path.filename(dir), path.parent(dir)
        end

        return gallery.first_image_in(root, backward)
    end

    --- First image of the next (or previous) sibling directory that holds images (its first image either way), going up a
    --- level when the siblings are exhausted. Returns nil when there is none.
    function gallery.next_directory_image(root, from, backward)
        root = path.normalize(root)
        local dir = path.parent(from)

        while dir ~= nil and path.normalize(dir) ~= root do
            local parent = path.parent(dir)
            if parent == nil then break end

            local siblings, idx = {}, nil
            for _, entry in ipairs(list_entries(parent)) do
                if entry.is_dir then
                    siblings[#siblings + 1] = entry
                    if entry.path == dir then idx = #siblings end
                end
            end

            if idx then
                -- go around: visit every other sibling once, starting next to us
                for offset = 1, #siblings - 1 do
                    local j = backward and (idx - offset - 1) % #siblings + 1 or (idx + offset - 1) % #siblings + 1
                    local found = gallery.first_image_in(siblings[j].path, false) -- always the directory's first image
                    if found then return found end
                end
            end

            dir = parent
        end

        return nil
    end

    return gallery
end

return M
