// Back/forward through the images the reader has viewed (like editor "navigate back/forward").

/**
 * @param {number} [limit] oldest entries are dropped beyond this
 */
function create_history(limit = 500) {
    let entries = [];
    let index = -1;

    const same = (a, b) => a != null && b != null && a.filepath === b.filepath;
    const clone = (e) => ({ filepath: e.filepath, parent: e.parent, gallery_root: e.gallery_root });

    return {
        /** Record a newly shown image. Showing the current one again changes nothing. */
        record(entry) {
            if (same(entries[index], entry)) {
                return;
            }
            entries = entries.slice(0, index + 1); // a new jump discards the forward part
            entries.push(clone(entry));
            if (entries.length > limit) {
                entries.shift();
            }
            index = entries.length - 1;
        },
        /** @returns {object|null} the entry to show, null at the start */
        back() {
            if (index <= 0) { return null; }
            index--;
            return clone(entries[index]);
        },
        forward() {
            if (index >= entries.length - 1) { return null; }
            index++;
            return clone(entries[index]);
        },
        size: () => entries.length,
        position: () => index,
    };
}

module.exports = { create_history };
