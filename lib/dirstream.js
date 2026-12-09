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
 * @returns {function(): void} cancel; no handler is called after it
 */
function stream_directory(opendir, dir, handlers, { chunk_size = CHUNK_SIZE } = {}) {
    const yield_to_ui = handlers.yield_to_ui || (() => new Promise((resolve) => setImmediate(resolve)));
    let cancelled = false;

    (async () => {
        let handle;
        try {
            handle = await opendir(dir);
            const all = [];
            let chunk = [];
            for (;;) {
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

    return () => { cancelled = true; };
}

module.exports = { stream_directory, CHUNK_SIZE };
