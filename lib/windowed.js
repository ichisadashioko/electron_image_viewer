// Windowing for very large directories: only PAGE_SIZE entries are ever rendered, and the
// window slides by STEP entries when the reader scrolls to its top or bottom edge.

const PAGE_SIZE = 200;
const STEP = 100;

function clamp_offset(total, offset, page = PAGE_SIZE) {
    return Math.max(0, Math.min(offset, Math.max(0, total - page)));
}

/**
 * @returns {{offset: number, start: number, end: number, before: number, after: number}}
 *   entries [start, end) are shown; `before` / `after` count the hidden ones on each side
 */
function window_for(total, offset, page = PAGE_SIZE) {
    const start = clamp_offset(total, offset, page);
    const end = Math.min(total, start + page);
    return { offset: start, start, end, before: start, after: total - end };
}

function advance(total, offset, step = STEP, page = PAGE_SIZE) {
    return clamp_offset(total, offset + step, page);
}

function retreat(total, offset, step = STEP, page = PAGE_SIZE) {
    return clamp_offset(total, offset - step, page);
}

module.exports = { PAGE_SIZE, STEP, window_for, advance, retreat };
