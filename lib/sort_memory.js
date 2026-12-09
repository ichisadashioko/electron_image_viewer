// "Always use this sorting method here": remembered per directory (a gallery or an archive is just
// the directory it lives in). A directory without its own entry uses the nearest remembered ancestor.

const normalize = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');

/**
 * @param {{load: function(): object, save: function(object): void}} store  { [directory]: method }
 */
function create_sort_memory(store) {
    let map = {};
    try {
        const loaded = store.load();
        if (loaded && typeof (loaded) === 'object' && !Array.isArray(loaded)) {
            for (const [dir, method] of Object.entries(loaded)) {
                if (typeof (method) === 'string') { map[normalize(dir)] = method; }
            }
        }
    } catch (error) {
        console.log('cannot load sort memory', error);
    }

    const persist = () => {
        try { store.save(map); } catch (error) { console.log('cannot save sort memory', error); }
    };

    return {
        /** The remembered method for `dir` (or its nearest remembered ancestor), else null. */
        lookup(dir) {
            let p = normalize(dir);
            while (p.length > 0) {
                if (Object.prototype.hasOwnProperty.call(map, p)) { return map[p]; }
                const cut = p.lastIndexOf('/');
                if (cut <= 0) { return null; }
                p = p.slice(0, cut);
            }
            return null;
        },
        /** The directory the method found by `lookup` is remembered for, else null. */
        owner(dir) {
            let p = normalize(dir);
            while (p.length > 0) {
                if (Object.prototype.hasOwnProperty.call(map, p)) { return p; }
                const cut = p.lastIndexOf('/');
                if (cut <= 0) { return null; }
                p = p.slice(0, cut);
            }
            return null;
        },
        set(dir, method) { map[normalize(dir)] = method; persist(); },
        forget(dir) {
            const p = normalize(dir);
            if (!Object.prototype.hasOwnProperty.call(map, p)) { return false; }
            delete map[p];
            persist();
            return true;
        },
        all: () => ({ ...map }),
    };
}

module.exports = { create_sort_memory };
