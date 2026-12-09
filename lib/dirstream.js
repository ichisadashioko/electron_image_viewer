// Continuous directory reading: hand entries over in chunks while the directory is still being
// read, so a huge directory shows something at once and is sorted only after it is complete.

const CHUNK_SIZE = 500;

/**
 * @param {function(string): Promise<{read: function(): Promise<{name}|null>, close: function(): Promise}>} opendir
 *   e.g. fs.promises.opendir
 * @param {string} dir
 * @param {object} handlers
 * @param {function(string[]): void} handlers.on_chunk   names read so far in this chunk (arrival order)
 * @param {function(string[]): void} handlers.on_done    all names (arrival order), once complete
 * @param {function(Error): void} [handlers.on_error]
 * @param {function(): Promise} [handlers.yield_to_ui]   lets the UI run between chunks
 * @returns {function(): void} cancel (no handler is called after it); it also has `.pause()` and `.resume()`:
 *   a paused read stops asking for entries and costs nothing
 */
function stream_directory(opendir, dir, handlers, { chunk_size = CHUNK_SIZE } = {}) {
    const yield_to_ui = handlers.yield_to_ui || (() => new Promise((resolve) => setImmediate(resolve)));
    let cancelled = false;
    let paused = false;
    let resume_waiters = [];

    const wait_while_paused = () => (paused ? new Promise((resolve) => resume_waiters.push(resolve)) : null);

    (async () => {
        let handle;
        try {
            handle = await opendir(dir);
            const all = [];
            let chunk = [];
            for (;;) {
                await wait_while_paused();
                if (cancelled) { return; }
                const entry = await handle.read();
                if (cancelled) { return; }
                if (entry == null) { break; }

                all.push(entry.name);
                chunk.push(entry.name);
                if (chunk.length >= chunk_size) {
                    handlers.on_chunk(chunk);
                    chunk = [];
                    await yield_to_ui();
                    if (cancelled) { return; }
                }
            }

            if (chunk.length > 0) {
                handlers.on_chunk(chunk);
            }
            handlers.on_done(all);
        } catch (error) {
            if (!cancelled && handlers.on_error) { handlers.on_error(error); }
        } finally {
            if (handle) { handle.close().catch(() => { }); }
        }
    })();

    const cancel = () => {
        cancelled = true;
        resume_waiters.forEach((resolve) => resolve()); // let a paused read end
        resume_waiters = [];
    };
    cancel.pause = () => { paused = true; };
    cancel.resume = () => {
        paused = false;
        resume_waiters.forEach((resolve) => resolve());
        resume_waiters = [];
    };
    return cancel;
}

module.exports = { stream_directory, CHUNK_SIZE };
