// What a new window copies from the window it was opened from.

const FLAG_KEYS = [
    'double_page',
    'double_page_manga_mode',
    'double_page_event_step_single',
    'use_next_image2_fallback',
    'loop_images_in_current_directory',
    'read_next_image_to_cache_in_ram',
    'cache_file_listing',
    'invert_image_color',
];

const VERSION = 1;

/**
 * @param {object} p
 * @param {object} p.state
 * @param {string[]} p.locations
 * @param {string[]} p.expanded     expanded directories in the listing
 * @param {string} p.skip_count     text of the skip count input
 * @param {boolean} p.popup_visible
 * @param {number} p.popup_opacity
 */
function build_snapshot({ state, locations, expanded, skip_count, popup_visible, popup_opacity }) {
    const flags = {};
    for (const key of FLAG_KEYS) {
        flags[key] = !!state[key];
    }

    return {
        version: VERSION,
        flags,
        sorting_method: state.sorting_method,
        showing: {
            path: state.showing_image_absolute_path,
            parent: state.showing_image_parent_path,
            gallery_root: state.showing_image_gallery_root,
        },
        locations: [...locations],
        expanded: [...expanded],
        skip_count: String(skip_count == null ? '' : skip_count),
        popup_visible: !!popup_visible,
        popup_opacity,
    };
}

const is_string_array = (v) => Array.isArray(v) && v.every((s) => typeof (s) === 'string');

/**
 * Parse and sanitise a snapshot (it arrives through a URL, so never trust it).
 * @returns {object|null} null when it is not a usable snapshot
 */
function parse_snapshot(text, valid_sorting_methods) {
    let raw;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        return null;
    }

    if (raw == null || typeof (raw) !== 'object' || raw.version !== VERSION) {
        return null;
    }

    const flags = {};
    for (const key of FLAG_KEYS) {
        if (raw.flags && typeof (raw.flags[key]) === 'boolean') {
            flags[key] = raw.flags[key];
        }
    }

    const showing = raw.showing || {};
    const str_or_null = (v) => (typeof (v) === 'string' ? v : null);

    return {
        flags,
        sorting_method: valid_sorting_methods.includes(raw.sorting_method) ? raw.sorting_method : null,
        showing: {
            path: str_or_null(showing.path),
            parent: str_or_null(showing.parent),
            gallery_root: str_or_null(showing.gallery_root),
        },
        locations: is_string_array(raw.locations) ? raw.locations : [],
        expanded: is_string_array(raw.expanded) ? raw.expanded : [],
        skip_count: typeof (raw.skip_count) === 'string' ? raw.skip_count : '',
        popup_visible: raw.popup_visible !== false,
        popup_opacity: Number.isFinite(raw.popup_opacity) ? raw.popup_opacity : null,
    };
}

/** Copy the snapshot's settings into `state` (the caller then shows the image). */
function apply_snapshot(state, snapshot) {
    Object.assign(state, snapshot.flags);
    if (snapshot.sorting_method) {
        state.sorting_method = snapshot.sorting_method;
    }
}

module.exports = { FLAG_KEYS, build_snapshot, parse_snapshot, apply_snapshot };
