-- Moving between images: next/previous, skipping, directory jumps, first/last, history and
-- opening the first image of a directory. All listing goes through the library (lib/library.lua).
local path = require('lib.path')
local navigation = require('lib.navigation')

local M = {}

--- Registers the nav.* commands on app.commands and returns the functions other code needs.
--- deps: { app, show, library, end_indicator, view_history, open_prompt, notify, is_holdable }
function M.install(deps)
    local app, show, library, end_indicator = deps.app, deps.show, deps.library, deps.end_indicator
    local view_history, open_prompt, notify, is_holdable = deps.view_history, deps.open_prompt, deps.notify, deps.is_holdable
    local state, host = app.state, app.host
    local function register(id, definition) app.commands.register(id, definition) end

    --- How many images one navigation step moves: a whole spread when single stepping is off.
    local function page_step()
        return (state.double_page and not state.double_page_event_step_single) and 2 or 1
    end

    --- Show the next/previous image of the directory that is showing.
    --- opts: steps (default: one page), wrap (default true; skipping stops at the ends).
    local function next_image(backward, options)
        options = options or {}
        if state.showing_path == nil then return false end

        local images = library.images(state.showing_parent)
        if #images == 0 then return false end

        state.nav_hit_end = false
        local wrap = options.wrap
        if wrap == nil then wrap = state.loop_images_in_current_directory end
        local current = library.index_of(images, path.filename(state.showing_path))
        local target = navigation.target_index({
            current = current, length = #images, backward = backward,
            steps = options.steps or page_step(), wrap = wrap,
        })

        local next = images[target]
        if next == nil or next.path == state.showing_path then
            state.nav_hit_end = true -- the caller shows the end-of-directory feedback
            return false
        end

        state.last_backward = backward
        return show(next.path)
    end

    --- Next/previous image crossing directory boundaries inside the gallery root.
    local function next_image_crossing(backward)
        if state.showing_path == nil then return false end
        local found = library.gallery.next_image(state.gallery_root, state.showing_path, backward)
        if found == nil or found == state.showing_path then return false end
        state.last_backward = backward
        return show(found)
    end

    local function next_directory(backward)
        if state.showing_path == nil then return false end
        local found = library.gallery.next_directory_image(state.gallery_root, state.showing_path, backward)
        if found == nil then return false end
        state.last_backward = backward
        return show(found)
    end

    --- Open the first image below `dir` (in the sorting method that applies there). A directory that
    --- is too big to read at once does not freeze the window: the first image that has arrived is
    --- shown right away, and the order settles when the read has finished.
    function app.open_first_image_in(dir, root, retrying)
        dir = path.normalize(dir)
        local found, incomplete = library.first_image_fast(dir)
        if found == nil and incomplete then
            -- nothing has arrived yet: try again on every tick until something has (any other
            -- navigation cancels the wait)
            if not retrying then notify('reading ' .. incomplete .. ' ...') end
            state.pending_first = { dir = dir, root = root }
            host.request_redraw_after(0.05)
            return false
        end
        state.pending_first = nil
        if found == nil then
            notify('no image found in ' .. dir)
            return false
        end
        return show(found, root or dir)
    end

    local function skip(backward, count)
        local steps = count or state.skip_count
        if steps == nil then
            notify('set the skip count first (s)')
            return false
        end
        return next_image(backward, { steps = steps, wrap = false })
    end

    --- next/previous image; at the end of the directory this shows the hold-to-continue feedback
    local function step(backward)
        local moved = next_image(backward) or (state.use_next_image2_fallback and next_image_crossing(backward))
        if moved then
            end_indicator.clear()
            return moved
        end
        if state.nav_hit_end then
            end_indicator.reached(backward, is_holdable())
            return true
        end
        return moved
    end
    register('nav.next', { title = 'Next image', locked = true, run = function() return step(false) end })
    register('nav.previous', { title = 'Previous image', locked = true, run = function() return step(true) end })

    --- First / last image of the directory that is showing.
    local function show_edge(last)
        if state.showing_path == nil then return false end
        local images = library.images(state.showing_parent)
        local target = images[last and #images or 1]
        if target == nil or target.path == state.showing_path then return false end
        end_indicator.clear()
        return show(target.path)
    end
    register('nav.first', { title = 'First image of the directory', locked = true, run = function() return show_edge(false) end })
    register('nav.last', { title = 'Last image of the directory', locked = true, run = function() return show_edge(true) end })

    register('nav.next_force', { title = 'Next image, crossing directories', locked = true, run = function() return next_image_crossing(false) end })
    register('nav.previous_force', { title = 'Previous image, crossing directories', locked = true, run = function() return next_image_crossing(true) end })
    register('nav.next_directory', { title = 'First image of the next directory', locked = true, run = function() return next_directory(false) end })
    register('nav.previous_directory', { title = 'First image of the previous directory', locked = true, run = function() return next_directory(true) end })
    local function show_from_history(entry)
        if entry == nil then return false end
        return show(entry.path, entry.root, { record = false })
    end
    register('nav.history_back', { title = 'Back to the previously viewed image', locked = true, run = function() return show_from_history(view_history.back()) end })
    register('nav.history_forward', { title = 'Forward to the next viewed image', locked = true, run = function() return show_from_history(view_history.forward()) end })
    register('nav.skip_next', { title = 'Skip forward by the skip count (or the argument)', locked = true, run = function(count) return skip(false, count) end })
    register('nav.skip_previous', { title = 'Skip backward by the skip count (or the argument)', locked = true, run = function(count) return skip(true, count) end })
    register('nav.skip_count.set', { title = 'Type the skip count', run = function()
        return open_prompt({ label = 'skip count: ', numeric = true, on_submit = function(text)
            local count = navigation.parse_skip_count(text)
            if count == nil then notify('skip count must be a positive integer') return end
            state.skip_count = count
            notify('skip count: ' .. count)
        end })
    end })

    return {
        next_image = next_image,
        next_image_crossing = next_image_crossing,
        next_directory = next_directory,
        step = step,
        skip = skip,
    }
end

return M
