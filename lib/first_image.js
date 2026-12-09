'use strict';

/**
 * Open the first image below a directory without ever waiting for a big directory to be read.
 *
 * A directory that reads quickly is sorted with the sorting method that applies there. A big one is
 * read in the background (see dirindex): the first image among the entries that have arrived is used
 * at once, and while nothing usable has arrived yet the lookup retries every `retry_ms` until
 * something has, or until `cancel()` (any other navigation) is called.
 *
 * deps: dirindex {quick, partial, request, is_reading}, is_blacklisted(path), sort(infos, dir),
 *       get_path_info(path), join_path(array), is_supported_image_file(name), open(path, gallery_root),
 *       set_timer / clear_timer (injectable for tests)
 */
function create_first_image_finder(deps, { retry_ms = 50 } = {}) {
    const { dirindex, is_blacklisted, sort, get_path_info, join_path, is_supported_image_file, open } = deps;
    const set_timer = deps.set_timer || setTimeout;
    const clear_timer = deps.clear_timer || clearTimeout;

    let timer = null;
    let unreadable = new Set();

    function names_to_try(dir, report) {
        const names = dirindex.quick(dir);
        if (names != null) {
            const infos = names
                .filter((name) => !is_blacklisted(join_path([dir, name])))
                .map((filename) => ({ filename, filepath: join_path([dir, filename]) }));
            return sort(infos, dir).map((info) => info.filename);
        }

        if (unreadable.has(dir)) {
            return [];
        }
        if (dirindex.partial(dir) == null && !dirindex.is_reading(dir)) {
            dirindex.request(dir, {
                on_chunk() { },
                on_done() { },
                on_error() { unreadable.add(dir); },
            });
        }
        report.waiting = dir; // not complete: more may arrive
        return (dirindex.partial(dir) || []).filter((name) => !is_blacklisted(join_path([dir, name])));
    }

    function find(dir, report) {
        const own = { waiting: null };
        const names = names_to_try(dir, own);

        let found = null;
        for (const name of names) {
            const full = join_path([dir, name]);
            const info = get_path_info(full);
            if (info == null) {
                continue;
            }
            if (info.type === 'regular_file') {
                if (is_supported_image_file(name)) {
                    found = full;
                    break;
                }
            } else if (info.type === 'directory') {
                found = find(full, report);
                if (found != null) {
                    break;
                }
            }
        }

        if (found == null && own.waiting != null) {
            report.waiting = own.waiting;
        }
        return found;
    }

    function cancel() {
        if (timer != null) {
            clear_timer(timer);
            timer = null;
        }
    }

    /** @returns {boolean} true when an image was opened right away */
    function run(dir, gallery_root, retrying) {
        cancel();
        if (!retrying) {
            unreadable = new Set();
        }

        const report = { waiting: null };
        const found = find(dir, report);
        if (found != null) {
            open(found, gallery_root);
            return true;
        }
        if (report.waiting != null) {
            timer = set_timer(() => { timer = null; run(dir, gallery_root, true); }, retry_ms);
        }
        return false;
    }

    return { open_first_image_in: (dir, gallery_root) => run(dir, gallery_root, false), cancel, is_waiting: () => timer != null };
}

module.exports = { create_first_image_finder };
