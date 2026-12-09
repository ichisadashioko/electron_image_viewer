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
function create_dirindex(io, { quick_limit = QUICK_LIMIT, chunk_size } = {}) {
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
        if (job == null) {
            job = { names: [], listeners: new Set(), mtime: null };
            try { job.mtime = io.mtime_of(dir); } catch (error) { job.mtime = null; }
            reading.set(dir, job);
            stream_directory(io.opendir, dir, {
                on_chunk: (chunk) => {
                    job.names.push(...chunk);
                    job.listeners.forEach((l) => l.on_chunk(chunk));
                },
                on_done: (all) => {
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

    return { quick, read_sync, request, invalidate, is_complete: (dir) => fresh(dir) != null };
}

module.exports = { create_dirindex, QUICK_LIMIT };
