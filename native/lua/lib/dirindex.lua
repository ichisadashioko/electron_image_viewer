-- One place that reads directories. The side panel and image navigation share its results, so a
-- directory is read once (on a background thread, in chunks) and reused until its mtime changes.
local M = {}

local QUICK_SECONDS = 0.003
local IDLE_TIMEOUT = 30 -- seconds a paused read is kept before it is given up

local function by_name(a, b) return a.name < b.name end

--- @param host table  list_dir_start / list_dir_poll / stat
function M.new(host, opts)
    opts = opts or {}
    local now = opts.now or host.now
    local idle_timeout = opts.idle_timeout or IDLE_TIMEOUT
    local index = { cache = {}, jobs = {} }

    local function mtime_of(dir)
        local info = host.stat(dir)
        return info and info.mtime or nil
    end

    local function fresh(dir)
        local hit = index.cache[dir]
        if hit == nil then return nil end
        if mtime_of(dir) ~= hit.mtime then
            index.cache[dir] = nil
            return nil
        end
        return hit.entries
    end

    local function finish(job)
        table.sort(job.entries, by_name) -- name order: like readdir, and ties in sorting stay deterministic
        job.done = true
        index.jobs[job.dir] = nil
        if not job.failed then index.cache[job.dir] = { entries = job.entries, mtime = job.mtime } end
        for _, fn in ipairs(job.on_done) do fn(job) end
        -- an archive that needs a password: whoever owns the user interface can ask for it
        if job.locked and opts.on_locked then opts.on_locked(host.archive_of and host.archive_of(job.dir) or job.dir, job) end
    end

    --- Pull what the background read has produced so far.
    function index.poll(job)
        if job.done then return job end
        local result = host.list_dir_poll(job.handle)
        for _, e in ipairs(result.entries) do job.entries[#job.entries + 1] = e end
        if result.failed then job.failed = true end
        if result.locked then job.locked = true end
        if result.done or result.failed then finish(job) end
        return job
    end

    local function set_paused(job, paused)
        if job.paused == paused then return end
        job.paused = paused
        job.paused_at = paused and now() or nil
        if host.list_dir_pause then host.list_dir_pause(job.handle, paused) end
    end

    local function start(dir)
        local job = index.jobs[dir]
        if job then
            set_paused(job, false) -- somebody wants it again
            return job
        end
        job = { dir = dir, entries = {}, done = false, failed = false, mtime = mtime_of(dir), on_done = {}, paused = false }
        job.handle = host.list_dir_start(dir, opts.list_options and opts.list_options(dir) or nil)
        index.jobs[dir] = job
        return job
    end

    --- A read job for `dir`: already finished when the listing is cached, else running (shared).
    --- Poll it with index.poll(job); `job.entries` are in arrival order until `job.done`.
    function index.request(dir, on_done)
        local cached = fresh(dir)
        if cached then
            return { dir = dir, entries = cached, done = true, failed = false, on_done = {} }
        end
        local job = start(dir)
        if on_done then job.on_done[#job.on_done + 1] = on_done end
        return job
    end

    --- The complete entries when they are known or small enough to read at once, else nil.
    --- `seconds` is how long to wait for it (default: a few milliseconds).
    function index.quick(dir, seconds)
        local cached = fresh(dir)
        if cached then return cached end
        local job = start(dir)
        local deadline = os.clock() + (seconds or QUICK_SECONDS)
        repeat
            index.poll(job)
        until job.done or os.clock() >= deadline
        if job.done and not job.failed then return job.entries end
        return nil
    end

    --- Complete entries, waiting for the read when it has to be (callers that cannot continue later).
    --- A directory that cannot be read gives an empty list.
    function index.read_sync(dir)
        local cached = fresh(dir)
        if cached then return cached end
        local job = start(dir)
        while not job.done do index.poll(job) end
        return job.entries
    end

    --- What has arrived so far of a read that is still running (arrival order), else nil.
    function index.partial(dir)
        local job = index.jobs[dir]
        if job and not job.done then
            index.poll(job)
            return job.entries
        end
        return nil
    end

    function index.is_complete(dir) return fresh(dir) ~= nil end

    --- True while any read is in progress.
    function index.busy()
        for _, job in pairs(index.jobs) do
            if not job.paused then return true end
        end
        return false
    end

    --- Advance every running read (call regularly while busy).
    function index.poll_all()
        local running = {}
        for _, job in pairs(index.jobs) do running[#running + 1] = job end
        for _, job in ipairs(running) do
            if not job.paused then index.poll(job) end
        end
        index.expire()
    end

    --- The directories somebody is looking at. Reads of other directories are paused (they cost
    --- nothing while paused) and given up when nobody comes back to them within the idle timeout.
    function index.set_wanted(dirs)
        local wanted = {}
        for _, dir in ipairs(dirs) do wanted[dir] = true end
        for dir, job in pairs(index.jobs) do set_paused(job, not wanted[dir]) end
    end

    --- Give up reads that stayed paused too long (partial results are dropped).
    function index.expire()
        local t = now()
        for dir, job in pairs(index.jobs) do
            if job.paused and t - job.paused_at >= idle_timeout then
                if host.list_dir_cancel then host.list_dir_cancel(job.handle) end
                job.cancelled, job.done, job.failed = true, true, true
                index.jobs[dir] = nil
            end
        end
    end

    --- True while a read is paused (call expire() now and then).
    function index.has_paused()
        for _, job in pairs(index.jobs) do
            if job.paused then return true end
        end
        return false
    end

    function index.invalidate(dir)
        if dir then index.cache[dir] = nil else index.cache = {} end
    end

    return index
end

return M
