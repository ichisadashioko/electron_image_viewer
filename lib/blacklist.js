// Images and directories the reader never wants to see again. Hidden from the side panel and from
// navigation; restorable from the manager screen. Persisted as JSON.

const normalize = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');

/** "2026-12-09T10:20:30Z" (sorts as text, readable in the file) */
const iso_now = () => new Date().toISOString().slice(0, 19) + 'Z';

function to_iso(value) {
    if (typeof (value) === 'string' && value.length > 0) { return value; }
    const ms = Number(value);
    return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 19) + 'Z' : '';
}

/**
 * @param {{load: function(): object[], save: function(object[]): void}} store
 */
function create_blacklist(store) {
    let entries = [];
    try {
        const loaded = store.load();
        if (Array.isArray(loaded)) {
            entries = loaded
                .filter((e) => e && typeof (e.path) === 'string' && (e.kind === 'image' || e.kind === 'directory'))
                .map((e) => ({ path: normalize(e.path), kind: e.kind, added: to_iso(e.added) }));
        }
    } catch (error) {
        console.log('cannot load blacklist', error);
    }

    const index = new Set(entries.map((e) => e.path));
    const listeners = [];

    function persist() {
        try { store.save(entries); } catch (error) { console.log('cannot save blacklist', error); }
        listeners.forEach((fn) => fn());
    }

    return {
        /** True when the path itself, or a blacklisted directory above it, is listed. */
        has(path) {
            if (index.size === 0) { return false; }
            let p = normalize(path);
            while (p.length > 0) {
                if (index.has(p)) { return true; }
                const cut = p.lastIndexOf('/');
                if (cut <= 0) { return false; }
                p = p.slice(0, cut);
            }
            return false;
        },
        add(path, kind) {
            const p = normalize(path);
            if (index.has(p)) { return false; }
            entries.push({ path: p, kind, added: iso_now() });
            index.add(p);
            persist();
            return true;
        },
        remove(path) {
            const p = normalize(path);
            if (!index.has(p)) { return false; }
            entries = entries.filter((e) => e.path !== p);
            index.delete(p);
            persist();
            return true;
        },
        list: () => entries.map((e) => ({ ...e })),
        on_change: (fn) => { listeners.push(fn); },
    };
}

module.exports = { create_blacklist, normalize, iso_now };
