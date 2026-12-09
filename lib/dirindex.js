// One place that reads directories. The side panel and image navigation share its results, so a
// directory is read once (continuously, in chunks) and reused until its modification time changes.

const { stream_directory } = require('./dirstream');

const QUICK_LIMIT = 2000;

/**
 * @param {object} io
 * @param {function(string): Promise} io.opendir      e.g. fs.promises.opendir
 * @param {function(string): {readSync, closeSync}} io.opendir_sync  e.g. fs.opendirSync
 * @param {function(string): string[]} io.readdir_sync
 * @param {function(string): number} io.mtime_of      modification time of a directory
 */
const IDLE_TIMEOUT_MS = 30000;

function create_dirindex(io, { quick_limit = QUICK_LIMIT, chunk_size, idle_timeout = IDLE_TIMEOUT_MS, timers } = {}) {
    const { setTimeout: set_timer, clearTimeout: clear_timer } = timers || { setTimeout, clearTimeout };
    const complete = new Map(); // dir -> { names, mtime }
    const reading = new Map(); // dir -> { names, listeners: Set, mtime }

    function fresh(dir) {
        const hit = complete.get(dir);
        if (hit == null) { return null; }
        let mtime;
        try { mtime = io.mtime_of(dir); } catch (error) { mtime = null; }
        if (mtime !== hit.mtime) {
            complete.delete(dir);
            return null;
        }
        return hit.names;
    }

    // complete listings are kept in name order: like readdir (which libuv sorts), and it makes methods
    // with ties deterministic. Only the chunks of a read in progress are in arrival order.
    function remember(dir, names, mtime) {
        const sorted = names.slice().sort();
        complete.set(dir, { names: sorted, mtime });
        return sorted;
    }

    /** The complete listing if it is already known (cached or small enough to read at once), else null. */
    function quick(dir) {
        const cached = fresh(dir);
        if (cached) { return cached; }

        let handle;
        try {
            const mtime = io.mtime_of(dir);
            handle = io.opendir_sync(dir);
            const names = [];
            for (;;) {
                const entry = handle.readSync();
                if (entry == null) {
                    return remember(dir, names, mtime);
                }
                names.push(entry.name);
                if (names.length >= quick_limit) { return null; }
            }
        } catch (error) {
            return null;
        } finally {
            if (handle) { try { handle.closeSync(); } catch (error) { /* already closed */ } }
        }
    }

    /** Complete listing, blocking if it has to be read now (callers that cannot wait). */
    function read_sync(dir) {
        const cached = fresh(dir);
        if (cached) { return cached; }
        const mtime = io.mtime_of(dir);
        return remember(dir, io.readdir_sync(dir), mtime);
    }

    function set_paused(job, paused) {
        if (job.paused === paused || job.control == null) { return; }
        job.paused = paused;
        if (job.idle_timer != null) { clear_timer(job.idle_timer); job.idle_timer = null; }
        if (paused) {
            job.control.pause();
            // nobody came back: give the read up (partial results are dropped)
            job.idle_timer = set_timer(() => {
                job.idle_timer = null;
                job.control();
                reading.delete(job.dir);
                job.listeners.forEach((l) => l.on_error && l.on_error(new Error('listing given up: nobody was looking at it')));
            }, idle_timeout);
        } else {
            job.control.resume();
        }
    }

    /**
     * The directories somebody is looking at. Reads of other directories pause and are given up
     * when nobody comes back to them within `idle_timeout`.
     */
    function set_wanted(dirs) {
        const wanted = new Set(dirs);
        for (const [dir, job] of reading) {
            set_paused(job, !wanted.has(dir));
        }
    }

    /**
     * Read `dir` continuously. Handlers: on_chunk(names) as entries arrive (arrival order),
     * on_done(all) when complete, on_error(error). Returns a cancel function.
     */
    function request(dir, handlers) {
        const cached = fresh(dir);
        if (cached) {
            handlers.on_chunk(cached);
            handlers.on_done(cached);
            return () => { };
        }

        let job = reading.get(dir);
        if (job != null) {
            set_paused(job, false); // somebody wants it again
        }
        if (job == null) {
            job = { dir, names: [], listeners: new Set(), mtime: null, paused: false, idle_timer: null, control: null };
            try { job.mtime = io.mtime_of(dir); } catch (error) { job.mtime = null; }
            reading.set(dir, job);
            job.control = stream_directory(io.opendir, dir, {
                on_chunk: (chunk) => {
                    job.names.push(...chunk);
                    job.listeners.forEach((l) => l.on_chunk(chunk));
                },
                on_done: (all) => {
                    if (job.idle_timer != null) { clear_timer(job.idle_timer); }
                    reading.delete(dir);
                    const sorted = remember(dir, all, job.mtime);
                    job.listeners.forEach((l) => l.on_done(sorted));
                },
                on_error: (error) => {
                    reading.delete(dir);
                    job.listeners.forEach((l) => l.on_error && l.on_error(error));
                },
            }, { chunk_size });
        }

        const listener = {
            on_chunk: handlers.on_chunk,
            on_done: handlers.on_done,
            on_error: handlers.on_error,
        };
        if (job.names.length > 0) {
            listener.on_chunk(job.names.slice()); // catch up with what has been read so far
        }
        job.listeners.add(listener);
        return () => { job.listeners.delete(listener); };
    }

    function invalidate(dir) {
        if (dir == null) { complete.clear(); } else { complete.delete(dir); }
    }

    return { quick, read_sync, request, set_wanted, invalidate, is_reading: (dir) => reading.has(dir),
        /** The names that have arrived so far of a read in progress (arrival order), else null. */
        partial: (dir) => (reading.has(dir) ? reading.get(dir).names : null), is_paused: (dir) => !!(reading.get(dir) && reading.get(dir).paused), is_complete: (dir) => fresh(dir) != null };
}

module.exports = { create_dirindex, QUICK_LIMIT };
