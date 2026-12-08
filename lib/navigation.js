/**
 * Index arithmetic for moving through an image list.
 *
 * @param {object} p
 * @param {number} p.current   index of the image being shown, -1 when it is not in the list
 * @param {number} p.length    number of images
 * @param {number} [p.steps=1] how many images to move
 * @param {boolean} [p.backward=false]
 * @param {boolean} [p.wrap=true] true: wrap around at the ends; false: stop at the first/last image
 * @returns {number} the target index, or -1 for an empty list
 */
function target_index({ current, length, steps = 1, backward = false, wrap = true }) {
    if (length <= 0) {
        return -1;
    }

    if (current < 0 || current >= length) {
        return 0;
    }

    const target = current + (backward ? -steps : steps);
    if (wrap) {
        return ((target % length) + length) % length;
    }
    return Math.max(0, Math.min(target, length - 1));
}

/**
 * Parse the user typed skip count.
 * @returns {number|null} a positive integer, or null when invalid
 */
function parse_skip_count(value) {
    const text = String(value == null ? '' : value).trim();
    if (!/^\d+$/.test(text)) {
        return null;
    }

    const count = parseInt(text, 10);
    return count > 0 ? count : null;
}

module.exports = { target_index, parse_skip_count };
