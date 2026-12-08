const fs = require('fs');
const path = require('path');
const { to_internal_path } = require('./path_utils');

const SORTING_METHODS = [
    'SORTING_METHOD_NONE',
    'SORTING_METHOD_FILENAME',
    'SORTING_METHOD_FILESIZE',
    'SORTING_METHOD_GROUP_BY_EXTENSION_AND_SORT_BY_FILENAME',
    'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_NUMBER',
    'SORTING_METHOD_GROUP_BY_FILE_TYPE_AND_SORT_BY_FILENAME',
    'SORTING_METHOD_MODIFICATION_TIME',
    'SORTING_METHOD_CREATION_TIME',
    'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME',
    'SORTING_METHOD_FIRST_FOUND_INT',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_GROUP_ID',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME',
    'SORTING_METHOD_BY_INT_GROUPS',
];

function compare(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
}

/** Stable decorate-sort-undecorate by a numeric/string key. */
function sort_by_key(file_info_array, key_fn) {
    return file_info_array
        .map((file_info) => ({ key: key_fn(file_info), file_info }))
        .sort((a, b) => compare(a.key, b.key))
        .map((entry) => entry.file_info);
}

function get_time_ms(file_info, field) {
    const filepath = file_info['filepath'];
    if (typeof (filepath) === 'string' && fs.existsSync(filepath)) {
        return fs.statSync(filepath)[field];
    }
    return 0;
}

function is_numeric(input_str) {
    return typeof (input_str) === 'string' && /^\d+$/.test(input_str);
}

function find_first_integer_in_string(input_str) {
    if (typeof (input_str) !== 'string') {
        return null;
    }
    const match = input_str.match(/\d+/);
    return match ? parseInt(match[0], 10) : null;
}

function sort_by_basename(file_info_array) {
    return sort_by_key(file_info_array, (fi) => path.basename(fi['filename']));
}

/** Sort by first integer found in the extension-less filename; files without one go last. */
function sort_by_first_found_integer(file_info_array) {
    const valid = [];
    const invalid = [];
    for (const file_info of file_info_array) {
        const filename = file_info['filename'];
        if (typeof (filename) !== 'string') {
            return file_info_array;
        }

        const dot_idx = filename.lastIndexOf('.');
        // dotfile (".foo") is invalid; no dot means no extension to strip
        const basename = dot_idx === -1 ? filename : filename.substring(0, dot_idx);
        const int_value = (dot_idx === 0 || basename.length === 0) ? null : find_first_integer_in_string(basename);

        if (int_value == null) {
            invalid.push(file_info);
        } else {
            valid.push({ key: int_value, file_info });
        }
    }

    valid.sort((a, b) => compare(a.key, b.key));
    return valid.map((entry) => entry.file_info).concat(invalid);
}

function sort_by_mtime(file_info_array) {
    return sort_by_key(file_info_array, (fi) => get_time_ms(fi, 'mtimeMs'));
}

function sort_by_ctime(file_info_array) {
    return sort_by_key(file_info_array, (fi) => get_time_ms(fi, 'ctimeMs'));
}

/**
 * Parse pixiv style names `<gallery_id>_p<page>.<ext>`.
 * @returns {{gallery_id: string, page_number: number}|null}
 */
function parse_pixiv_filename(filename) {
    const match = /^(\d+)_p(\d+)\.[^.]*$/.exec(filename);
    if (match == null) {
        return null;
    }
    return { gallery_id: match[1], page_number: parseInt(match[2], 10) };
}

/** Group pixiv pages by gallery, galleries ordered by their newest file; non-pixiv files go last. */
function sort_by_pixiv_group_time(file_info_array, time_field) {
    const groups = new Map();
    const non_pixiv = [];

    for (const file_info of file_info_array) {
        const parsed = parse_pixiv_filename(file_info['filename']);
        if (parsed == null) {
            non_pixiv.push(file_info);
            continue;
        }

        if (!groups.has(parsed.gallery_id)) {
            groups.set(parsed.gallery_id, []);
        }
        groups.get(parsed.gallery_id).push({
            file_info,
            page_number: parsed.page_number,
            time: get_time_ms(file_info, time_field),
        });
    }

    const group_arr = [...groups.values()].map((entries) => ({
        time: Math.max(...entries.map((e) => e.time)),
        entries,
    }));
    group_arr.sort((a, b) => a.time - b.time);

    const sorted = [];
    for (const group of group_arr) {
        group.entries.sort((a, b) => a.page_number - b.page_number);
        for (const entry of group.entries) {
            sorted.push(entry.file_info);
        }
    }

    return sorted.concat(non_pixiv);
}

/** Compare the lists of integers found in each basename, element by element. */
function sort_by_int_groups(file_info_array) {
    return file_info_array
        .map((file_info) => ({
            key: (path.basename(file_info['filename']).match(/\d+/g) || []).map(Number),
            file_info,
        }))
        .sort((a, b) => {
            const min_count = Math.min(a.key.length, b.key.length);
            for (let i = 0; i < min_count; i++) {
                const c = compare(a.key[i], b.key[i]);
                if (c !== 0) {
                    return c;
                }
            }
            return compare(a.key.length, b.key.length);
        })
        .map((entry) => entry.file_info);
}

const SORTERS = {
    'SORTING_METHOD_CREATION_TIME': sort_by_ctime,
    'SORTING_METHOD_MODIFICATION_TIME': sort_by_mtime,
    'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME': sort_by_basename,
    'SORTING_METHOD_FIRST_FOUND_INT': sort_by_first_found_integer,
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME': (arr) => sort_by_pixiv_group_time(arr, 'mtimeMs'),
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME': (arr) => sort_by_pixiv_group_time(arr, 'ctimeMs'),
    'SORTING_METHOD_BY_INT_GROUPS': sort_by_int_groups,
};

/**
 * Sort `file_info_array` ({filename, filepath}[]) with the given method.
 * Methods that are not implemented yet leave the order unchanged.
 */
function sort_file_info_array(file_info_array, sorting_method) {
    if (!Array.isArray(file_info_array) || file_info_array.length < 2) {
        return file_info_array;
    }

    const sorter = SORTERS[sorting_method];
    return sorter ? sorter(file_info_array) : file_info_array;
}

/**
 * Look up a per-directory sorting method, falling back to `default_sorting_method`.
 */
function get_saved_sorting_method(input_dict) {
    const { input_path, default_sorting_method, saved_sorting_method_array } = input_dict || {};

    if (typeof (input_path) !== 'string' || !Array.isArray(saved_sorting_method_array)) {
        return default_sorting_method;
    }

    const target = to_internal_path(input_path);
    for (const info of saved_sorting_method_array) {
        if (typeof (info.location) === 'string' && to_internal_path(info.location) === target) {
            // TODO validate sorting_method
            return info.method;
        }
    }

    return default_sorting_method;
}

module.exports = {
    SORTING_METHODS,
    sort_file_info_array,
    get_saved_sorting_method,
    is_numeric,
};
