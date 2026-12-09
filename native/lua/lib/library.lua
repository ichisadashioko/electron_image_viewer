-- The one place that knows how to list, filter, sort and walk directories of images.
-- The app (showing, navigating), the side panel and the first-image lookup all go through it, so a
-- directory is read once (dirindex), filtered the same way (images and sub directories, minus the
-- blacklist) and ordered the same way (the sorting method that applies there).
local path = require('lib.path')
local sorting = require('lib.sorting')
local gallery_lib = require('lib.gallery')

local M = {}

local FIRST_IMAGE_WAIT = 0.05 -- seconds a click may wait for a directory before it is treated as big

--- @param deps table { state, dirindex, blacklist, effective_method = function(dir) }
function M.new(deps)
    local state, dirindex, blacklist, effective_method = deps.state, deps.dirindex, deps.blacklist, deps.effective_method
    local library = {}

    --- Sub directories and images of `raw` (dirindex entries) that are not blacklisted, as sortable infos.
    function library.relevant_infos(dir, raw)
        local infos = {}
        for _, e in ipairs(raw) do
            if e.is_dir or path.is_image(e.name) then
                local full = path.join(dir, e.name)
                if not blacklist.has(full) then
                    infos[#infos + 1] = { filename = e.name, filepath = full, is_dir = e.is_dir, mtime = e.mtime, ctime = e.ctime, size = e.size }
                end
            end
        end
        return infos
    end

    --- `infos` in the sorting method that applies inside `dir`.
    function library.sort(dir, infos)
        return sorting.sort(infos, effective_method(dir))
    end

    local function to_entries(infos)
        local out = {}
        for i, info in ipairs(infos) do
            out[i] = { name = info.filename, path = info.filepath, is_dir = info.is_dir }
        end
        return out
    end

    --- Sorted entries ({ name, path, is_dir }) of a directory; waits for a big directory to be read.
    function library.entries(dir)
        return to_entries(library.sort(dir, library.relevant_infos(dir, dirindex.read_sync(dir))))
    end

    --- Like entries() but never waits for a big directory: when it cannot be read right away the
    --- entries that have arrived so far are used in arrival order (the second result is false).
    function library.entries_fast(dir, seconds)
        local raw = dirindex.quick(dir, seconds)
        if raw then return to_entries(library.sort(dir, library.relevant_infos(dir, raw))), true end
        local partial = dirindex.partial(dir)
        if partial == nil then return {}, true end -- the read failed: nothing to wait for
        return to_entries(library.relevant_infos(dir, partial)), false
    end

    --- Sorted image files of a directory. With `cache_file_listing` on, the listing is reused
    --- while the directory and sorting method stay the same.
    function library.images(dir)
        local cache = state.listing_cache
        if state.cache_file_listing and cache and cache.dir == dir and cache.method == effective_method(dir) then
            return cache.images
        end

        local images = {}
        for _, entry in ipairs(library.entries(dir)) do
            if not entry.is_dir then images[#images + 1] = entry end
        end
        state.listing_cache = state.cache_file_listing and { dir = dir, method = effective_method(dir), images = images } or nil
        return images
    end

    function library.forget_cache() state.listing_cache = nil end

    function library.index_of(images, name)
        for i, entry in ipairs(images) do
            if entry.name == name then return i end
        end
        return nil
    end

    local walker = gallery_lib.new(library.entries)
    library.gallery = walker

    --- First image below `dir` that can be known right now. Returns the path, or nil and the
    --- directory that has to be read further (nothing usable has arrived yet).
    function library.first_image_fast(dir)
        local incomplete
        local found = walker.first_image_in(dir, false, function(d)
            local entries, complete = library.entries_fast(d, FIRST_IMAGE_WAIT)
            if not complete and #entries == 0 then incomplete = d end
            return entries
        end)
        if found then return found end
        return nil, incomplete
    end

    return library
end

return M
