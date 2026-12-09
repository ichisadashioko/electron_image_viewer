const fs = require('fs');
const path = require('path');
const electron = require('electron');

const { by_id, clear } = require('./ui/dom');
const { create_viewer } = require('./ui/viewer');
const { create_listing } = require('./ui/listing');
const { create_key_handler } = require('./ui/keyboard');
const { bind_controls } = require('./ui/controls');
const { create_command_registry } = require('./lib/commands');
const { target_index, parse_skip_count } = require('./lib/navigation');
const { open_viewer_window, SESSION_CHANNEL } = require('./lib/window');
const { build_snapshot, parse_snapshot, apply_snapshot } = require('./lib/session');
const { create_cursor_autohider } = require('./ui/cursor');
const { create_history } = require('./lib/history');
const { create_dirindex } = require('./lib/dirindex');
const { blacklist_store, sort_memory_store } = require('./lib/user_files');
const { create_blacklist } = require('./lib/blacklist');
const { create_sort_memory } = require('./lib/sort_memory');
const { create_end_indicator } = require('./ui/end_indicator');
const { create_first_image_finder } = require('./lib/first_image');
const { create_blacklist_view } = require('./ui/blacklist_view');

const view_history = create_history();
const { get_profile } = require('./lib/profiles');
const {
    DEFAULT_KEYBINDINGS,
    build_keymap,
    load_user_keybindings,
} = require('./lib/keybindings');
const {
    to_platform_path,
    to_internal_path,
    to_web_friendly_path,
    get_path_info,
    is_regular_file,
} = require('./lib/path_utils');
const {
    SORTING_METHODS,
    sort_file_info_array,
    get_saved_sorting_method,
} = require('./lib/sorting');


// profile selected by main.js (--profile=name), passed through the page URL
const profile = get_profile(new URLSearchParams(window.location.search).get('profile'));
const GLOBAL_SORTING_METHOD_ARRAY = profile.sorting_methods || SORTING_METHODS;

var browser_window_arr = [];

/** Open a new window showing what this one shows, with the same settings. */
function create_new_window() {
    const snapshot = JSON.stringify(snapshot_state());
    browser_window_arr.push(open_viewer_window(electron.remote.BrowserWindow, profile, snapshot));
}

var state = {
    showing_image_absolute_path: null,
    showing_image_gallery_root: null,
    use_next_image2_fallback: false, // TOOD load user setting
    loop_images_in_current_directory: false, // TOOD load user setting
    read_next_image_to_cache_in_ram: false, // TOOD load user setting
    invert_image_color: false,

    double_page: false, // toggle with the `view.double_page.toggle` command
    double_page_event_step_single: true, // true: step one page at a time, false: a whole spread
    double_page_manga_mode: true, // right to left: first page on the right
    double_page_file_info1: null,
    double_page_file_info2: null,

    end_action: 'wrap', // holding next at the end: 'wrap' to the first image, or 'next_directory'
    blacklist_manager_open: false,
    nav_hit_end: false,
    nav_source: null,
    cursor_hide_delay_ms: 2000, // hide the mouse cursor after it rested this long on the image (0: never)

    sorting_method: profile.default_sorting_method,

    cache_file_listing: false,
    current_file_listing_cache: null,
};

/** Only the directory that is showing and the ones expanded in a visible side panel keep reading. */
function update_wanted_directories(showing_directory) {
    const popup = document.getElementById('popup_container');
    const panel_visible = popup != null && !popup.classList.contains('hidden');
    const wanted = showing_directory != null ? [showing_directory] : [];
    if (panel_visible && typeof (listing) !== 'undefined') {
        wanted.push(...listing.expanded_paths());
    }
    dirindex.set_wanted(wanted);
}

// ---- persistent per-user data (user_data/) ----

// files are plain text tables, see lib/user_files.js
const blacklist = create_blacklist(blacklist_store(to_platform_path('user_data/blacklist.tsv')));
const sort_memory = create_sort_memory(sort_memory_store(to_platform_path('user_data/sort_memory.tsv')));

// every directory is read through here: the side panel and image navigation share the results
const dirindex = create_dirindex({
    opendir: (dir) => fs.promises.opendir(to_platform_path(dir)),
    opendir_sync: (dir) => fs.opendirSync(to_platform_path(dir)),
    readdir_sync: (dir) => fs.readdirSync(to_platform_path(dir)),
    mtime_of: (dir) => fs.statSync(to_platform_path(dir)).mtimeMs,
});

/** Children of a directory (complete, blacklisted ones left out). Blocks only when not read yet. */
function list_names(dir) {
    return dirindex.read_sync(dir).filter((name) => !blacklist.has(dir + '/' + name));
}

/** The sorting method used inside `directory`: a remembered one, else the global choice. */
function effective_sorting_method(directory) {
    return (directory != null && sort_memory.lookup(directory)) || state.sorting_method;
}

function sort_file_info_array_with_state(file_info_array, directory) {
    return sort_file_info_array(file_info_array, effective_sorting_method(directory));
}

var GLOBAL_LISTING_LOCATION_ARRAY = [];

function add_location(location) {
    if (!GLOBAL_LISTING_LOCATION_ARRAY.includes(location)) {
        GLOBAL_LISTING_LOCATION_ARRAY.push(location);
    }
}
var IMAGE_EXTENSIONS = [
    'jpg',
    'jpeg',
    'png',
    'gif',
    'bmp',
    'webp',
    'tiff',
];

/**
 * @param {string} inpath
 */
function get_filename(inpath) {
    // remove trailing slash using regex
    let path_without_trailing_slash = inpath.replace(/\/+$/, '');
    // split path into array (support both windows and unix style paths)
    let path_array = path_without_trailing_slash.split(/\/|\\/);
    if (path_array.length == 0) {
        // throw error
        throw new Error('invalid path');
    }

    // get last element of array
    let filename = path_array[path_array.length - 1];
    if (filename.length == 0) {
        // throw error
        throw new Error('invalid path');
    }

    if ((filename !== '.') && (filename !== '..')) {
        return filename;
    }

    // TODO handle . and .. cases
    throw new Error('invalid path');
}

function is_supported_image_file(filename) {
    let extension = filename.split('.').pop();
    extension = extension.toLowerCase();
    if (IMAGE_EXTENSIONS.includes(extension)) {
        return true;
    }
}

function join_path(path_array) {
    let retval = '';
    for (let i = 0; i < path_array.length; i++) {
        let path_element = path_array[i];
        if (i == 0) {
            retval += path_element;
        } else {
            retval += '/' + path_element;
        }
    }

    // use regex to remove duplicate slashes
    retval = retval.replace(/\/+/g, '/');
    return retval;
}

function get_parent_path(filepath) {
    // remove trailing slash using regex
    let path_without_trailing_slash = filepath.replace(/\/+$/, '');
    let i = path_without_trailing_slash.lastIndexOf('/');
    if (i == -1) {
        // TODO handle windows style paths
        throw new Error('invalid path');
    }

    let parent_path = path_without_trailing_slash.substring(0, i);
    return parent_path;
}

function os_path_split(filepath) {
    let tmp_array = filepath.split('/');
    let path_component_array = [];
    for (let i = 0; i < tmp_array.length; i++) {
        let tmp_str = tmp_array[i];
        if (tmp_str.length > 0) {
            let tmp_array3 = tmp_str.split('\\');
            for (let j = 0; j < tmp_array3.length; j++) {
                let tmp_str2 = tmp_array3[j];
                if (tmp_str2.length > 0) {
                    path_component_array.push(tmp_str2);
                }
            }
        }
    }

    let parent_path = null;
    let filename = null;

    if (path_component_array.length == 0) {
        if (process.platform == 'win32') { } else {
            if (filepath[0] == '/') {
                filename = '/';
            }
        }
    } else {
        if (path_component_array.length == 1) {
            filename = path_component_array[0];
        } else {
            filename = path_component_array[path_component_array.length - 1];
            parent_path = '';
            for (let i = 0; i < path_component_array.length - 1; i++) {
                let tmp_str = path_component_array[i];
                if (i == 0) {
                    parent_path += tmp_str;
                } else {
                    parent_path += '/' + tmp_str;
                }
            }

            if (process.platform == 'win32') { } else {
                if (filepath[0] == '/') {
                    parent_path = '/' + parent_path;
                }
            }
        }
    }

    return {
        'parent': parent_path,
        'filename': filename,
    };
}

/**
 * Show the image the reader is on. In double page mode the following image of the
 * same directory is shown next to it.
 */
function show_single_image(file_info, { record = true } = {}) {
    first_image_finder.cancel(); // showing something else ends the wait for a directory's first image
    if (record) {
        view_history.record(file_info);
    }

    const directory = os_path_split(to_internal_path(file_info['filepath'])).parent;
    const ready = directory != null && dirindex.quick(directory) != null;
    update_wanted_directories(directory);
    if (!ready && directory != null) {
        // a big directory: show the image now, read the directory in the background
        dirindex.request(directory, {
            on_chunk() { },
            on_done() {
                if (state.double_page && state.showing_image_absolute_path === to_internal_path(file_info['filepath'])) {
                    rerender_current_page();
                }
            },
        });
    }

    if (!state.double_page || !ready) {
        return viewer.show_image(file_info);
    }

    return viewer.show_double_image(file_info, find_following_image(file_info));
}

/** The image after `file_info` in its directory (sorted), or null when it is the last one. */
function find_following_image(file_info) {
    const { parent, filename } = os_path_split(to_internal_path(file_info['filepath']));
    if (parent == null) {
        return null;
    }

    const image_array = get_sorted_images(parent);
    const idx = image_array.findIndex((info) => info.filename === filename);
    if (idx === -1 || idx + 1 >= image_array.length) {
        return null;
    }

    return {
        'filepath': image_array[idx + 1].filepath,
        'parent': parent,
        'gallery_root': file_info['gallery_root'],
    };
}

/** Number of images navigation moves over: a spread moves two pages when single stepping is off. */
function get_page_step() {
    return (state.double_page && !state.double_page_event_step_single) ? 2 : 1;
}

/** Redraw the current page, e.g. after a double page setting changed. */
function rerender_current_page() {
    if (state.showing_image_absolute_path == null) {
        return;
    }

    show_single_image({
        'filepath': state.showing_image_absolute_path,
        'parent': state.showing_image_parent_path,
        'gallery_root': state.showing_image_gallery_root,
    }, { record: false });
}

/**
 * Sorted image files of a directory. With `cache_file_listing` on, the listing is reused
 * while the directory and sorting method stay the same.
 */
function get_sorted_images(directory) {
    const cache = state.current_file_listing_cache;
    if (state.cache_file_listing && cache != null
        && cache.directory === directory && cache.sorting_method === effective_sorting_method(directory)) {
        return cache.images;
    }

    const images = sort_file_info_array_with_state(listing_valid_image_files(directory), directory);
    state.current_file_listing_cache = state.cache_file_listing
        ? { directory, sorting_method: effective_sorting_method(directory), images }
        : null;
    return images;
}

function listing_valid_image_files(inpath) {
    let child_filename_array = list_names(inpath);
    let valid_image_filepath_info_array = [];
    for (let i = 0; i < child_filename_array.length; i++) {
        let child_filename = child_filename_array[i];
        let child_filepath = inpath + '/' + child_filename;
        if (!is_regular_file(child_filepath)) {
            continue;
        }
        if (!is_supported_image_file(child_filename)) {
            continue;
        }
        valid_image_filepath_info_array.push({
            'filename': child_filename,
            'filepath': child_filepath,
        });
    }

    return valid_image_filepath_info_array;
}

function show_directory_first_image(file_info) {
    let preview_panel = document.getElementById('preview_view');
    if (preview_panel == null) {
        console.error('preview panel not found');
        return;
    }

    // TODO should we error check here?
    let filepath = file_info['filepath'];
    let gallery_root = file_info['gallery_root'];

    let valid_image_filepath_info_array = listing_valid_image_files(filepath);

    if (valid_image_filepath_info_array.length == 0) {
        // TODO tell the caller that no valid image is found in this directory
        console.log('no valid image found');
        return;
    }

    // valid_image_filepath_info_array = sort_filename_array_method0(valid_image_filepath_info_array);
    valid_image_filepath_info_array = sort_file_info_array_with_state(valid_image_filepath_info_array, filepath);
    let first_image_filepath_info = valid_image_filepath_info_array[0];
    return show_single_image({
        'filepath': first_image_filepath_info['filepath'],
        'parent': filepath,
        'gallery_root': gallery_root,
    });
}

function is_in_top_level_location(input_dict) {
    if (input_dict == null) {
        console.error('input_dict is null');
        return;
    }

    let current_location = input_dict['current_location'];
    let top_level_location = input_dict['top_level_location'];
    let ignore_case = input_dict['ignore_case'];

    if (current_location == null) {
        console.error('current_location is null');
        return;
    }

    if (typeof (current_location) !== 'string') {
        console.error('current_location is not a string');
        return;
    }

    if (top_level_location == null) {
        console.error('top_level_location is null');
        return;
    }

    if (typeof (top_level_location) !== 'string') {
        console.error('top_level_location is not a string');
        return;
    }

    if (ignore_case == null) {
        ignore_case = false;
    }

    if (typeof (ignore_case) !== 'boolean') {
        console.error('ignore_case is not a boolean');
        return;
    }

    let current_location_parts = [];
    current_location = current_location.replace(/[\/\\\\]+/g, '/')
    let _parts = current_location.split('/');
    for (let i = 0; i < _parts.length; i++) {
        let _part = _parts[i];
        if (_part.length == 0) {
            continue;
        }

        if (ignore_case) {
            // TODO handle ASCII and unicode - only ASCII is handled here
            _part = _part.toUpperCase();
        }

        current_location_parts.push(_part);
    }

    let top_level_location_parts = [];
    top_level_location = top_level_location.replace(/[\/\\\\]+/g, '/')
    _parts = top_level_location.split('/');
    for (let i = 0; i < _parts.length; i++) {
        let _part = _parts[i];
        if (_part.length == 0) {
            continue;
        }

        if (ignore_case) {
            // TODO handle ASCII and unicode - only ASCII is handled here
            _part = _part.toUpperCase();
        }

        top_level_location_parts.push(_part);
    }

    if (current_location_parts.length < top_level_location_parts.length) {
        return false;
    }

    for (let i = 0; i < top_level_location_parts.length; i++) {
        let _part = top_level_location_parts[i];
        if (current_location_parts[i] !== _part) {
            return false;
        }
    }

    return true;
}

function next_image_in_top_level_location(input_dict) {
    // console.log(input_dict);
    if (input_dict == null) {
        console.error('input_dict is null');
        return;
    }

    let check_current_location = input_dict['check_current_location'];
    if (check_current_location == null) {
        check_current_location = true;
    }

    let current_location = input_dict['current_location'];
    let top_level_location = input_dict['top_level_location'];
    let backward = input_dict['backward'];
    let default_sorting_method = input_dict['default_sorting_method'];
    let saved_sorting_method_array = input_dict['saved_sorting_method_array'];

    console.log(current_location);
    console.log('- ' + top_level_location);

    if (check_current_location) {
        if (current_location == null) {
            console.error('current_location is null');
            return;
        }

        if (typeof (current_location) !== 'string') {
            current_location = null;
            console.error('current_location is not a string');
            return;
        }

        // TODO handle FTP and network path and archive file
        if (!fs.existsSync(current_location)) {
            console.error('current_location does not exist');
            return;
        }
    }

    if (top_level_location == null) {
        console.error('top_level_location is null');
        return;
    }

    if (typeof (top_level_location) !== 'string') {
        console.error('top_level_location is not a string');
        return;
    }

    // TODO handle FTP and network path and archive file
    if (!fs.existsSync(top_level_location)) {
        console.error('top_level_location does not exist');
        return;
    }

    if (backward == null) {
        backward = false;
    }

    if (default_sorting_method == null) {
        // default_sorting_method = SORTING_METHOD_NONE;
        default_sorting_method = 'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_NUMBER';
    }

    if (!check_current_location) {
        let _parent = top_level_location;
        let child_filename_array = list_names(to_internal_path(_parent));

        if (child_filename_array.length === 0) {
            console.log('no child file found');
            // TODO handle deleted file and directory
            return;
        }

        let sorting_method = get_saved_sorting_method({
            'input_path': _parent,
            'default_sorting_method': default_sorting_method,
            'saved_sorting_method_array': saved_sorting_method_array,
        });

        let _tmp_file_info_array = [];
        for (let i = 0; i < child_filename_array.length; i++) {
            let _child_filename = child_filename_array[i];
            let _tmp_file_info = {
                'filename': _child_filename,
                'filepath': join_path([_parent, _child_filename]),
            };

            _tmp_file_info_array.push(_tmp_file_info);
        }

        _tmp_file_info_array = sort_file_info_array(_tmp_file_info_array, sorting_method);
        let _tmp_child_filename_array = [];
        for (let i = 0; i < _tmp_file_info_array.length; i++) {
            let _tmp_file_info = _tmp_file_info_array[i];
            let _tmp_child_filename = _tmp_file_info['filename'];
            _tmp_child_filename_array.push(_tmp_child_filename);
        }

        child_filename_array = _tmp_child_filename_array;

        let found_location = null;

        for (let i = 0; i < child_filename_array.length; i++) {
            let child_filename = child_filename_array[i];
            let child_filepath = _parent + '/' + child_filename;

            let child_file_info = get_path_info(child_filepath);

            if (child_file_info == null) {
                console.error('child_file_info is null');
                return;
            }

            if (child_file_info['type'] === 'symbolic_link') {
                console.warn('TODO handle symbolic link');
                continue;
            } else if (child_file_info['type'] === 'directory') {
                found_location = next_image_in_top_level_location({
                    'current_location': child_filepath,
                    'top_level_location': child_filepath,
                    'backward': backward,
                    'default_sorting_method': default_sorting_method,
                    'saved_sorting_method_array': saved_sorting_method_array,
                    'check_current_location': false,
                });

                if (found_location != null) {
                    return found_location;
                }
            } else if (child_file_info['type'] === 'regular_file') {
                if (is_supported_image_file(child_filename)) {
                    return child_filepath;
                }
            } else {
                console.error('unknown file type');
                continue;
            }
        }

        return found_location;
    } {
        let current_location_info = get_path_info(current_location);
        if (current_location_info == null) {
            console.error('current_location_info is null');
            return;
        }

        let _parent = null;
        let _filename = null;
        let _retval = os_path_split(current_location);
        _parent = _retval['parent'];
        _filename = _retval['filename'];

        if (_parent == null) {
            console.log('invalid path');
            return;
        }

        if (!is_in_top_level_location({
            'current_location': _parent,
            'top_level_location': top_level_location,
            'ignore_case': true,
        })) {
            console.log('not in top level location');
            // TODO handle loopback
            return;
        }


        let child_filename_array = list_names(to_internal_path(_parent));
        let sorting_method = default_sorting_method;
        if (saved_sorting_method_array != null) {
            if (saved_sorting_method_array.length > 0) {
                for (let i = 0; i < saved_sorting_method_array; i++) {
                    let saved_sorting_method_info = saved_sorting_method_array[i];
                    if (saved_sorting_method_info.location == null) {
                        continue;
                    }

                    if (typeof (saved_sorting_method_info.location) !== 'string') {
                        continue;
                    }

                    if (to_platform_path(saved_sorting_method_info.location) === to_platform_path(_parent)) {
                        sorting_method = saved_sorting_method_info.method;
                        // TODO validate sorting_method
                        break;
                    }
                }
            }
        }

        if (sorting_method === 'SORTING_METHOD_NONE') {
            // TODO
        } else {
            // TODO
            console.warn('TODO handle sorting_method');
        }

        if (child_filename_array.length === 0) {
            console.log('no child file found');
            // TODO handle deleted file and directory
            return;
        }

        let current_idx = child_filename_array.indexOf(_filename);

        if (current_idx < 0) {
            console.error('current location not found in parent');
            // TODO pass known index and show the next entry in case we deleted the current file
            return;
        }

        let found_location = null;

        if (backward) {
            current_idx--;
            for (let i = current_idx; i >= 0; i--) {
                let child_filename = child_filename_array[i];
                let child_filepath = _parent + '/' + child_filename;

                let child_file_info = get_path_info(child_filepath);

                if (child_file_info == null) {
                    console.error('child_file_info is null');
                    return;
                }

                if (child_file_info['type'] === 'symbolic_link') {
                    console.warn('TODO handle symbolic link');
                    continue;
                } else if (child_file_info['type'] === 'directory') {
                    found_location = next_image_in_top_level_location({
                        'current_location': child_filepath,
                        'top_level_location': child_filepath,
                        'backward': backward,
                        'default_sorting_method': default_sorting_method,
                        'saved_sorting_method_array': saved_sorting_method_array,
                        'r': true,
                    });

                    if (found_location != null) {
                        break;
                    }
                } else if (child_file_info['type'] === 'regular_file') {
                    if (is_supported_image_file(child_filename)) {
                        found_location = child_filepath;
                        break;
                    }
                } else {
                    console.error('unknown file type');
                    continue;
                }
            }
        } else {
            current_idx++;
            for (let i = current_idx; i < child_filename_array.length; i++) {
                let child_filename = child_filename_array[i];
                let child_filepath = _parent + '/' + child_filename;

                let child_file_info = get_path_info(child_filepath);

                if (child_file_info == null) {
                    console.error('child_file_info is null');
                    return;
                }

                if (child_file_info['type'] === 'symbolic_link') {
                    console.warn('TODO handle symbolic link');
                    continue;
                } else if (child_file_info['type'] === 'directory') {
                    found_location = next_image_in_top_level_location({
                        'current_location': child_filepath,
                        'top_level_location': child_filepath,
                        'backward': backward,
                        'default_sorting_method': default_sorting_method,
                        'saved_sorting_method_array': saved_sorting_method_array,
                        'check_current_location': false,
                    });

                    if (found_location != null) {
                        break;
                    }
                } else if (child_file_info['type'] === 'regular_file') {
                    if (is_supported_image_file(child_filename)) {
                        found_location = child_filepath;
                        break;
                    }
                } else {
                    console.error('unknown file type');
                    continue;
                }
            }
        }

        let _exclude_filepath = _parent;
        let split_retval = os_path_split(_exclude_filepath);
        let _exclude_filename = split_retval.filename;
        let _indexing_location = split_retval.parent;

        while (is_in_top_level_location({
            'current_location': _indexing_location,
            'top_level_location': top_level_location,
            'ignore_case': true,
        })) {
            let child_filename_array = list_names(to_internal_path(_indexing_location));
            // TOOD handle sorting
            let current_idx = child_filename_array.indexOf(_exclude_filename);

            if (current_idx < 0) {
                console.error('current location not found in parent');
                return;
            }

            let increment = 1;
            if (backward) {
                increment = -1;
            }

            while (true) {
                current_idx += increment;
                if (current_idx < 0) {
                    break;
                }

                if (current_idx >= child_filename_array.length) {
                    break;
                }

                let child_filename = child_filename_array[current_idx];
                let child_filepath = _indexing_location + '/' + child_filename;


                let child_file_info = get_path_info(child_filepath);

                if (child_file_info == null) {
                    console.error('child_file_info is null');
                    return;
                }

                if (child_file_info['type'] === 'symbolic_link') {
                    console.warn('TODO handle symbolic link');
                    continue;
                } else if (child_file_info['type'] === 'directory') {
                    found_location = next_image_in_top_level_location({
                        'current_location': child_filepath,
                        'top_level_location': child_filepath,
                        'backward': backward,
                        'default_sorting_method': default_sorting_method,
                        'saved_sorting_method_array': saved_sorting_method_array,
                        'check_current_location': false,
                    });

                    if (found_location != null) {
                        return found_location;
                    }
                } else if (child_file_info['type'] === 'regular_file') {
                    if (is_supported_image_file(child_filename)) {
                        return child_filepath;
                    }
                } else {
                    console.error('unknown file type');
                    continue;
                }
            }

            let _retval = next_image_in_top_level_location({
                'current_location': _exclude_filepath,
                'top_level_location': _indexing_location,
                'backward': backward,
                'default_sorting_method': default_sorting_method,
                'saved_sorting_method_array': saved_sorting_method_array,
            })

            if (_retval != null) {
                return _retval;
            }

            let _retval2 = os_path_split(_indexing_location);
            _exclude_filepath = _indexing_location;
            _exclude_filename = _retval2.filename;
            _indexing_location = _retval2['parent'];
        }
    }

    return null;
}

/**
 * Show the next/previous image of the directory that is currently showing.
 *
 * @param {boolean} backward
 * @param {{steps?: number, wrap?: boolean}} [options]
 *   steps: how many images to move (default: one page, see get_page_step)
 *   wrap:  wrap around at the ends (default true); skipping uses false so a long jump stops at the end
 * @returns {boolean|undefined} truthy when a new image was shown
 */
function next_image(backward, options) {
    const { steps = get_page_step(), wrap = state.loop_images_in_current_directory } = options || {};
    state.nav_hit_end = false;

    const current_path = state.showing_image_absolute_path;
    if (current_path == null) {
        console.log('no image is showing');
        return;
    }

    const { parent: directory, filename } = os_path_split(current_path);
    if (directory == null || filename == null) {
        console.log('invalid path');
        return;
    }

    const images = get_sorted_images(directory);
    if (images.length === 0) {
        console.log('no valid image found');
        return;
    }

    const current = images.findIndex((info) => info.filename === filename);
    if (current === -1) {
        console.log('current showing image not found');
    }

    const next = images[target_index({ current, length: images.length, steps, backward, wrap })];
    if (to_web_friendly_path(current_path) === to_web_friendly_path(next.filepath)) {
        state.nav_hit_end = true; // the caller shows the end-of-directory feedback
        return;
    }

    return show_single_image({
        'filepath': next.filepath,
        'parent': directory,
        'gallery_root': state.showing_image_gallery_root,
    });
}

function next_image2(backward) {
    let preview_panel = document.getElementById('preview_view');
    if (preview_panel == null) {
        console.log('preview panel not found');
        return;
    }

    console.log('====================================================');

    let next_image_filepath = next_image_in_top_level_location({
        'current_location': state.showing_image_absolute_path,
        'top_level_location': state.showing_image_gallery_root,
        'backward': backward,
    });

    console.log('====================================================');

    if (next_image_filepath == null) {
        console.log('next image filepath not found');
        return;
    }

    return show_single_image({
        'filepath': next_image_filepath,
        'parent': os_path_split(next_image_filepath).parent,
        'gallery_root': state.showing_image_gallery_root,
    });
}

function show_next_directory(backward) {
    let preview_panel = document.getElementById('preview_view');
    if (preview_panel == null) {
        console.log('preview panel not found');
        return;
    }

    /** @type {string} */
    let current_showing_image_absolute_path = state.showing_image_absolute_path;
    if (current_showing_image_absolute_path == null) {
        console.log('no image is showing');
        return;
    }

    let current_showing_image_directory = state.showing_image_parent_path;
    if (current_showing_image_directory == null) {
        current_showing_image_directory = get_parent_path(current_showing_image_absolute_path);
    }

    if (current_showing_image_directory == null) {
        console.log('current_showing_image_directory == null');
        return;
    }

    let _retval = os_path_split(current_showing_image_directory);
    let parent_path = _retval['parent'];
    let current_dir_filename = _retval['filename'];
    if (parent_path == null) {
        console.log('parent_path == null');
        return;
    }

    // check if we jump out of 'gallery_root'
    let gallery_root = to_internal_path(state.showing_image_gallery_root);
    if (gallery_root == null) {
        console.log('gallery_root == null');
        // free to roam
    } else {
        let i = parent_path.indexOf(gallery_root);
        if (i != 0) {
            console.log('parent_path.indexOf(gallery_root) != 0');
            return;
        }
    }

    let child_filename_array = list_names(to_internal_path(parent_path));
    if (child_filename_array.length == 0) {
        console.log('no child found');
        return;
    }

    if (child_filename_array.length == 1) {
        console.log('only one child found');
        if (child_filename_array[0] == current_dir_filename) {
            console.log('only one child found, and it is the current directory');
            return;
        } else {
            console.log('only one child found, but it is not the current directory');
            // TODO handle this case
            return;
        }
    }

    // TODO load saved sorting method

    let _tmp_file_info_array = [];
    for (let i = 0; i < child_filename_array.length; i++) {
        let _tmp_file_info = {
            'filename': child_filename_array[i],
        };

        _tmp_file_info_array.push(_tmp_file_info);
    }

    _tmp_file_info_array = sort_file_info_array_with_state(_tmp_file_info_array, parent_path);
    let _tmp_child_filename_array = [];
    for (let i = 0; i < _tmp_file_info_array.length; i++) {
        let _tmp_file_info = _tmp_file_info_array[i];
        let _tmp_child_filename = _tmp_file_info['filename'];
        _tmp_child_filename_array.push(_tmp_child_filename);
    }

    child_filename_array = _tmp_child_filename_array;

    let directory_info_array = [];
    for (let i = 0; i < child_filename_array.length; i++) {
        let child_filename = child_filename_array[i];
        let child_filepath = parent_path + '/' + child_filename;
        let child_info = get_path_info(child_filepath);
        if (child_info['is_directory']) {
            directory_info_array.push({
                'filename': child_filename,
                'filepath': child_filepath,
            });
        }
    }

    if (directory_info_array.length == 0) {
        // TODO handle this case (move up to parent directory)
        console.log('no directory found');
        return;
    }

    if (directory_info_array.length == 1) {
        console.log('only one directory found');
        if (directory_info_array[0]['filename'] == current_dir_filename) {
            // TODO handle this case (move up to parent directory)
            console.log('only one directory found, and it is the current directory');
            return;
        } else {
            // TODO handle this case - show the only directory?
            console.log('only one directory found, but it is not the current directory');
            return;
        }
    }

    let idx = -1;
    for (let i = 0; i < directory_info_array.length; i++) {
        let child_filename = directory_info_array[i]['filename'];
        if (child_filename === current_dir_filename) {
            idx = i;
            break;
        }
    }

    if (idx === -1) {
        console.error('current directory not found');
        return;
    }

    let next_directory_index = -1;
    if (backward) {
        if (idx == 0) {
            next_directory_index = directory_info_array.length - 1;
        } else {
            next_directory_index = idx - 1;
        }
    } else {
        if (idx == directory_info_array.length - 1) {
            next_directory_index = 0;
        } else {
            next_directory_index = idx + 1;
        }
    }

    let next_directory_filepath = directory_info_array[next_directory_index]['filepath'];
    return show_directory_first_image({
        'filepath': next_directory_filepath,
        'gallery_root': state.showing_image_gallery_root,
    });
}

function render_global_listing_location_array() {
    const root_container = by_id('listing_view');
    if (root_container == null) {
        return;
    }

    const entries = GLOBAL_LISTING_LOCATION_ARRAY.map((location) => ({
        'display_name': location,
        'filepath': location,
        'gallery_root': location,
    }));

    clear(root_container);
    for (const el of listing.render_entries(entries)) {
        root_container.appendChild(el);
    }
}

// TODO customize user_data location
var user_data_root_filepath = 'user_data';
var saved_paths_filepath = user_data_root_filepath + '/saved_paths.tsv';
var saved_path_list = [];

// load saved paths
fs.access(to_platform_path(saved_paths_filepath), fs.constants.F_OK, function (err) {
    if (err) {
        console.log(`${saved_paths_filepath} does not exist`);
        return;
    }

    console.log(`${saved_paths_filepath} exists`);
    fs.readFile(to_platform_path(saved_paths_filepath), 'utf8', function (err, data) {
        if (err) {
            console.log(err);
            return;
        }

        console.log(data);
        let line_array = data.split('\n');
        for (let i = 0; i < line_array.length; i++) {
            let line = line_array[i];
            if (line.length == 0) { continue; }
            // if line starts with #, skip
            if (line[0] == '#') { continue; }
            saved_path_list.push(line);
        }

        console.log(saved_path_list);
        if (saved_path_list.length == 0) {
            console.log('no saved paths');
            return;
        }

        let root_container = document.getElementById('listing_view');
        if (root_container == null) {
            console.log('root container not found');
            return;
        }

        for (let i = 0; i < saved_path_list.length; i++) {
            let saved_path = saved_path_list[i];
            add_location(saved_path);
        }

        render_global_listing_location_array();
    });
});

// TODO function start with _ are non functional - they use global variables
// auto handle missing input parameters
// do not raise error

function find_next_image_in_location(input_dict) {
    let _loop = input_dict['loop'];
    let _current_location = input_dict['current'];
    let _parent_location = input_dict['parent'];
    let _backward = input_dict['backward'];

    // TODO migrate to using int-function dict
    let default_sorting_method = input_dict['default_sorting_method'];
    let saved_sorting_method_array = input_dict['saved_sorting_method_array'];

    if (_current_location == null) {
        console.error('current location is null');
        return;
    }

    // TODO handle network location
    let _current_location_absolute_path = path.resolve(to_platform_path(_current_location));
    let _retval = os_path_split(_current_location_absolute_path);
    let _current_location_filename = _retval['filename'];

    if (_current_location_filename == null) {
        console.error('failed to get filename from current location');
        return;
    }

    if (_parent_location == null) {
        _parent_location = _retval['parent'];
        if (_parent_location == null) {
            console.error('parent location is null and cannot be inferred from current location');
            return;
        }
    }

    let _parent_location_absolute_path = path.resolve(to_platform_path(_parent_location));
    // TODO handle deleted location
    let child_filename_array = list_names(to_internal_path(_parent_location_absolute_path));
    if (child_filename_array == null) {
        console.error(_parent_location_absolute_path);
        console.error('cannot list files in parent location');
        return;
    }

    if (child_filename_array.length == 0) {
        console.error('no files in parent location');
        return;
    }

    let _current_location_index = child_filename_array.indexOf(_current_location_filename);
    if (_current_location_index == -1) {
        console.error('current location not found in parent location');
        return;
    }

    let _next_location_index = _current_location_index;
    if (_backward) {
        _next_location_index--;
    } else {
        _next_location_index++;
    }

    if (_next_location_index < 0) {
        if (_loop) {
            _next_location_index = child_filename_array.length - 1;
        } else {
            console.error('cannot go backward');
            return;
        }
    }

    if (_next_location_index >= child_filename_array.length) {
        if (_loop) {
            _next_location_index = 0;
        } else {
            console.error('cannot go forward');
            return;
        }
    }

    let _next_location_filename = child_filename_array[_next_location_index];
    let _next_location_absolute_path = path.join(_parent_location_absolute_path, _next_location_filename);

    return {
        'parent': _parent_location,
        'filepath': _next_location_absolute_path,
        'filename': _next_location_filename
    };
}

function _next_image3() {
    let preview_panel = document.getElementById('preview_view');
    if (preview_panel == null) {
        console.log('preview panel not found');
        return;
    }

    /** @type {string} */
    let current_showing_image_absolute_path = state.showing_image_absolute_path;
    if (current_showing_image_absolute_path == null) {
        console.log('no image is showing');
        return;
    }

    let _retval = os_path_split(current_showing_image_absolute_path);
    let current_showing_image_directory = _retval['parent'];
    let current_showing_image_filename = _retval['filename'];

    if (current_showing_image_directory == null) {
        console.log('invalid path');
        return;
    }

    if (current_showing_image_filename == null) {
        console.log('invalid path');
        return;
    }

    let valid_image_filepath_info_array = listing_valid_image_files(current_showing_image_directory);

    if (valid_image_filepath_info_array.length == 0) {
        console.log('no valid image found');
        return;
    }

    // valid_image_filepath_info_array = sort_filename_array_method0(valid_image_filepath_info_array);
    valid_image_filepath_info_array = sort_file_info_array_with_state(valid_image_filepath_info_array, current_showing_image_directory);

    let current_showing_image_index = -1;
    for (let i = 0; i < valid_image_filepath_info_array.length; i++) {
        let image_filepath_info = valid_image_filepath_info_array[i];
        if (image_filepath_info.filename == current_showing_image_filename) {
            current_showing_image_index = i;
            break;
        }
    }

    let next_image_filepath_info = null;
    if (current_showing_image_index == -1) {
        console.log('current showing image not found');
        next_image_filepath_info = valid_image_filepath_info_array[0];
    } else {
        if (backward) {
            if (current_showing_image_index == 0) {
                console.log('current showing image is the first one');
                next_image_filepath_info = valid_image_filepath_info_array[valid_image_filepath_info_array.length - 1];
            } else {
                next_image_filepath_info = valid_image_filepath_info_array[current_showing_image_index - 1];
            }
        } else {
            if (current_showing_image_index == valid_image_filepath_info_array.length - 1) {
                console.log('current showing image is the last one');
                next_image_filepath_info = valid_image_filepath_info_array[0];
            } else {
                next_image_filepath_info = valid_image_filepath_info_array[current_showing_image_index + 1];
            }
        }
    }

    if (next_image_filepath_info == null) {
        console.log('next image not found');
        return;
    }

    let next_image_filepath = next_image_filepath_info.filepath;
    if (next_image_filepath == null) {
        console.log('next image filepath not found');
        return;
    }

    return show_single_image({
        'filepath': next_image_filepath,
        'parent': current_showing_image_directory,
        'gallery_root': state.showing_image_gallery_root,
    });
}

function toggle_popup_container_visibility() {
    const popup = by_id('popup_container');
    const show_button = by_id('show_popup_container');
    if (popup == null || show_button == null) {
        return;
    }

    const is_hidden = popup.classList.toggle('hidden');
    show_button.classList.toggle('hidden', !is_hidden);
}

/** Jump by the count typed in the side panel; exactly that many images, stopping at the first/last one. */
function skip_next_image(backward) {
    const input = by_id('skip_count_input');
    if (input == null) {
        return false;
    }

    const steps = parse_skip_count(input.value);
    if (steps == null) {
        console.error('skip count must be a positive integer');
        return false;
    }

    return next_image(backward, { steps, wrap: false });
}

function toggle_full_screen() {
    const window = electron.remote.getCurrentWindow();
    window.setFullScreen(!window.isFullScreen());
}

function add_location_from_input() {
    const input = by_id('add_location_input');
    if (input == null || input.value.length === 0) {
        return;
    }

    add_location(input.value);
    render_global_listing_location_array();
}

function toggle_state_flag(key) {
    state[key] = !state[key];
    const checkbox = document.querySelector(`[data-state="${key}"]`);
    if (checkbox) {
        checkbox.checked = state[key];
    }
}

// ---- commands: the one place every user action is defined ----
// Triggered by keybindings (lib/keybindings.js), buttons (data-command in index.html) and the mouse (ui/viewer.js).

const commands = create_command_registry(state);

function show_from_history(entry) {
    if (entry == null) {
        return false;
    }
    show_single_image(entry, { record: false });
    return true;
}

/** next_image, optionally falling back to the "force" variant */
function navigate_with_fallback(backward) {
    const moved = next_image(backward) || (state.use_next_image2_fallback && next_image2(backward));
    if (moved) {
        end_indicator.clear();
        return moved;
    }

    if (state.nav_hit_end) {
        end_indicator.reached(backward, state.nav_source !== 'wheel');
        return true; // handled: the feedback is the answer
    }
    return moved;
}

/** Jump to the first / last image of the directory that is showing. */
function show_directory_edge(last) {
    const current_path = state.showing_image_absolute_path;
    if (current_path == null) { return false; }

    const directory = os_path_split(current_path).parent;
    const images = get_sorted_images(directory);
    if (images.length === 0) { return false; }

    const target = images[last ? images.length - 1 : 0];
    if (target.filepath === current_path) { return false; }
    end_indicator.clear();
    return show_single_image({
        'filepath': target.filepath,
        'parent': directory,
        'gallery_root': state.showing_image_gallery_root,
    });
}

/** What holding the key at the end does (see state.end_action). */
function complete_end_hold(backward) {
    if (state.end_action === 'next_directory') {
        commands.execute(backward ? 'nav.previous_directory' : 'nav.next_directory');
    } else {
        // wrap: forward goes to the first image, backward to the last
        commands.execute(backward ? 'nav.last' : 'nav.first');
    }
}

// ---- blacklist ----

function show_image_or_clear(file_info) {
    if (file_info) {
        return show_single_image(file_info);
    }
    clear(by_id('preview_view'));
    state.showing_image_absolute_path = null;
    return true;
}

function blacklist_current_image() {
    const current_path = state.showing_image_absolute_path;
    if (current_path == null) { return false; }

    const { parent: directory, filename } = os_path_split(current_path);
    const before = get_sorted_images(directory);
    const idx = before.findIndex((info) => info.filename === filename);

    blacklist.add(current_path, 'image');
    refresh_after_blacklist();

    const after = get_sorted_images(directory);
    const neighbour = after[Math.min(Math.max(idx, 0), after.length - 1)];
    if (neighbour) {
        return show_image_or_clear({ filepath: neighbour.filepath, parent: directory, gallery_root: state.showing_image_gallery_root });
    }
    return show_next_directory(false) || show_image_or_clear(null);
}

function blacklist_current_directory() {
    const current_path = state.showing_image_absolute_path;
    if (current_path == null) { return false; }

    // move out first: the neighbour search needs the current directory to still be listed
    const directory = os_path_split(current_path).parent;
    const moved = show_next_directory(false);
    blacklist.add(directory, 'directory');
    refresh_after_blacklist();
    return moved || show_image_or_clear(null);
}

function refresh_after_blacklist() {
    state.current_file_listing_cache = null;
    render_global_listing_location_array();
    if (blacklist_view) { blacklist_view.refresh(); }
}

// ---- copying paths ----

/** Copy the path of the image that is showing (or of its directory) to the clipboard. */
function copy_path(parent) {
    const current_path = state.showing_image_absolute_path;
    if (current_path == null) { return false; }

    const text = to_platform_path(parent ? os_path_split(current_path).parent : current_path);
    electron.clipboard.writeText(text);
    end_indicator.message(`Copied ${text}`);
    return true;
}

/** Right click on the window title bar (Windows only: other systems do not report it). */
function show_title_bar_menu() {
    const { Menu, MenuItem } = electron.remote;
    const menu = new Menu();
    const enabled = state.showing_image_absolute_path != null;
    menu.append(new MenuItem({ label: 'Copy image path', enabled, click: () => commands.execute('path.copy_image') }));
    menu.append(new MenuItem({ label: 'Copy directory path', enabled, click: () => commands.execute('path.copy_parent') }));
    menu.popup();
}

if (electron.remote.getCurrentWindow().on) {
    electron.remote.getCurrentWindow().on('system-context-menu', (event) => {
        event.preventDefault();
        show_title_bar_menu();
    });
}

// ---- sorting memory ----

/** Remember (or forget, when already remembered) the current sorting method for a directory or the gallery. */
function toggle_sort_memory(scope) {
    const current_path = state.showing_image_absolute_path;
    if (current_path == null) { return false; }

    const directory = scope === 'gallery'
        ? (state.showing_image_gallery_root || os_path_split(current_path).parent)
        : os_path_split(current_path).parent;

    const method = state.sorting_method;
    if (sort_memory.owner(directory) === directory && sort_memory.lookup(directory) === method) {
        sort_memory.forget(directory);
        end_indicator.message(`Sorting no longer remembered for ${directory}`);
    } else {
        sort_memory.set(directory, method);
        end_indicator.message(`Always using ${method} for ${directory}`);
    }
    state.current_file_listing_cache = null;
    rerender_current_page();
    return true;
}

for (const [id, definition] of Object.entries({
    'window.new': { title: 'Open a new window', run: () => { create_new_window(); return true; } },
    'popup.toggle': { title: 'Show/hide the side panel', run: () => { toggle_popup_container_visibility(); return true; } },

    'nav.next': { title: 'Next image', locked: true, run: () => navigate_with_fallback(false) },
    'nav.previous': { title: 'Previous image', locked: true, run: () => navigate_with_fallback(true) },
    'nav.next_force': { title: 'Next image, crossing directories', locked: true, run: () => next_image2(false) },
    'nav.previous_force': { title: 'Previous image, crossing directories', locked: true, run: () => next_image2(true) },
    'nav.next_directory': { title: 'First image of next directory', locked: true, run: () => show_next_directory(false) },
    'nav.previous_directory': { title: 'First image of previous directory', locked: true, run: () => show_next_directory(true) },
    'nav.history_back': { title: 'Back to the previously viewed image', locked: true, run: () => show_from_history(view_history.back()) },
    'nav.history_forward': { title: 'Forward to the next viewed image', locked: true, run: () => show_from_history(view_history.forward()) },
    'nav.first': { title: 'First image of the directory', locked: true, run: () => show_directory_edge(false) },
    'nav.last': { title: 'Last image of the directory', locked: true, run: () => show_directory_edge(true) },
    'nav.end_action.toggle': {
        title: 'At the end: hold to wrap to the beginning / go to the next directory',
        run() { state.end_action = state.end_action === 'wrap' ? 'next_directory' : 'wrap'; end_indicator.message(`At the end: ${describe_end_action(false)}`); return true; },
    },
    'image.blacklist': { title: 'Blacklist the current image', locked: true, run: () => blacklist_current_image() },
    'directory.blacklist': { title: 'Blacklist the current directory', locked: true, run: () => blacklist_current_directory() },
    'blacklist.manager.toggle': { title: 'Show/hide the blacklist manager', run: () => { blacklist_view.toggle(); return true; } },
    'blacklist.manager.close': { title: 'Close the blacklist manager', run: () => { blacklist_view.close(); return true; } },
    'path.copy_image': { title: 'Copy the path of the current image', run: () => copy_path(false) },
    'path.copy_parent': { title: 'Copy the path of the current image\'s directory', run: () => copy_path(true) },
    'sort.remember': { title: 'Always use the current sorting method for this directory/gallery (toggle)', run: (scope) => toggle_sort_memory(scope) },
    'nav.skip_next': { title: 'Skip forward by the skip count', locked: true, run: () => skip_next_image(false) },
    'nav.skip_previous': { title: 'Skip backward by the skip count', locked: true, run: () => skip_next_image(true) },

    'view.fullscreen.toggle': { title: 'Toggle full screen', run: () => { toggle_full_screen(); return true; } },
    'view.invert.toggle': {
        title: 'Invert image colours',
        run() {
            toggle_state_flag('invert_image_color');
            viewer.set_inversion(state.invert_image_color);
            return true;
        },
    },
    'view.double_page.toggle': {
        title: 'Toggle double page mode',
        run() {
            toggle_state_flag('double_page');
            rerender_current_page();
            return true;
        },
    },
    'view.double_page.manga_mode.toggle': {
        title: 'Toggle right-to-left double pages',
        run() {
            toggle_state_flag('double_page_manga_mode');
            rerender_current_page();
            return true;
        },
    },

    'location.add': { title: 'Add the typed location to the listing', run: () => { add_location_from_input(); return true; } },
    'keybindings.reload': { title: 'Reload user_data/keybindings.txt', run: () => { reload_keymap(); return true; } },
})) {
    commands.register(id, definition);
}

// ---- keybindings: defaults + optional user_data/keybindings.txt (VSCode style) ----

const user_keybindings_filepath = to_platform_path(user_data_root_filepath + '/keybindings.txt');
let keymap = [];

function reload_keymap() {
    const user = load_user_keybindings(user_keybindings_filepath);
    const built = build_keymap(DEFAULT_KEYBINDINGS, user.bindings);

    const problems = user.errors.concat(built.errors);
    for (const entry of built.keymap) {
        if (!commands.has(entry.command)) {
            problems.push(`keybinding "${entry.chord}": unknown command "${entry.command}"`);
        }
    }
    problems.forEach((problem) => console.error(problem));

    keymap = built.keymap;
}

reload_keymap();

// ---- UI ----

const viewer = create_viewer(state, commands);

const expanded_directories = new Set();

const listing = create_listing({
    expanded: expanded_directories,
    scroll_root: document.getElementById('popup_container'),
    // read the directory continuously: the first entries show at once, sorting happens when complete
    stream_children(local_path, handlers) {
        return dirindex.request(local_path, handlers);
    },
    is_hidden: (full_path) => blacklist.has(full_path),
    sort_names(local_path, names) {
        return sort_file_info_array_with_state(names.map((filename) => ({
            filename,
            filepath: join_path([local_path, filename]),
        })), local_path).map((info) => info.filename);
    },
    get_path_info,
    join_path,
    get_filename,
    is_supported_image_file,
    parent_of: (local_path) => os_path_split(local_path).parent,
    resolve: (local_path) => path.resolve(to_platform_path(local_path)),
    open_image: show_single_image,
    list_children(local_path) {
        const file_infos = dirindex.read_sync(local_path).map((filename) => ({
            filename,
            filepath: join_path([local_path, filename]), // time based sorting needs the path
        }));
        return sort_file_info_array_with_state(file_infos, local_path).map((file_info) => file_info['filename']);
    },
    open_first_image: (local_path, gallery_root) => first_image_finder.open_first_image_in(local_path, gallery_root),
});

const first_image_finder = create_first_image_finder({
    dirindex,
    is_blacklisted: (filepath) => blacklist.has(filepath),
    sort: sort_file_info_array_with_state,
    get_path_info: (filepath) => get_path_info(filepath),
    join_path,
    is_supported_image_file,
    open: (filepath, gallery_root) => show_single_image({
        filepath,
        parent: os_path_split(to_internal_path(filepath)).parent,
        gallery_root,
    }),
});

// ---- end of directory feedback + blacklist manager ----

function describe_end_action(backward) {
    if (state.end_action === 'next_directory') {
        return backward ? 'go to the previous directory' : 'go to the next directory';
    }
    return backward ? 'go to the last image' : 'go back to the first image';
}

const end_indicator = create_end_indicator({
    parent: document.body,
    preview: document.getElementById('preview_view') || document.body,
    on_complete: complete_end_hold,
    describe_action: describe_end_action,
});

const blacklist_view = create_blacklist_view({
    parent: document.body,
    blacklist,
    on_restore: () => refresh_after_blacklist(),
    on_close: () => { state.blacklist_manager_open = false; },
});
const toggle_manager_flag = () => { state.blacklist_manager_open = blacklist_view.is_open(); };
const manager = blacklist_view;
for (const name of ['show', 'toggle']) {
    const original = manager[name];
    manager[name] = (...args) => { original(...args); toggle_manager_flag(); };
}

// releasing the key cancels a hold at the end of the directory
document.body.addEventListener('keyup', () => end_indicator.release());
document.body.addEventListener('mouseup', () => end_indicator.release()); // a held click cancels the same way

// ---- mouse cursor: hide it while it rests on the image ----

const preview_element = document.getElementById('preview_view');
if (preview_element) {
    create_cursor_autohider({ element: preview_element, get_delay: () => state.cursor_hide_delay_ms });
}

// ---- session: what a new window copies from this one ----

function snapshot_state() {
    const popup = document.getElementById('popup_container');
    const slider = document.getElementById('popup_opacity_slider');
    const skip_input = document.getElementById('skip_count_input');
    return build_snapshot({
        state,
        locations: GLOBAL_LISTING_LOCATION_ARRAY,
        expanded: listing.expanded_paths(),
        skip_count: skip_input ? skip_input.value : '',
        popup_visible: popup ? !popup.classList.contains('hidden') : true,
        popup_opacity: slider ? Number(slider.value) : null,
    });
}

/** @returns {boolean} true when a snapshot was found and applied */
function restore_session(snapshot_text) {
    const snapshot = snapshot_text ? parse_snapshot(snapshot_text, GLOBAL_SORTING_METHOD_ARRAY) : null;
    if (snapshot == null) {
        return false;
    }

    apply_snapshot(state, snapshot);
    snapshot.locations.forEach(add_location);
    snapshot.expanded.forEach((p) => expanded_directories.add(p));

    const skip_input = document.getElementById('skip_count_input');
    if (skip_input) { skip_input.value = snapshot.skip_count; }
    const slider = document.getElementById('popup_opacity_slider');
    if (slider && snapshot.popup_opacity != null) { slider.value = snapshot.popup_opacity; }

    const popup = document.getElementById('popup_container');
    if (popup && !snapshot.popup_visible && !popup.classList.contains('hidden')) {
        toggle_popup_container_visibility();
    }

    render_global_listing_location_array();
    if (snapshot.showing.path != null) {
        show_single_image({
            'filepath': snapshot.showing.path,
            'parent': snapshot.showing.parent,
            'gallery_root': snapshot.showing.gallery_root,
        });
    }
    return true;
}

// the window that opened this one sends its session over IPC once the page has loaded
if (electron.ipcRenderer) {
    electron.ipcRenderer.on(SESSION_CHANNEL, (event, snapshot_text) => restore_session(snapshot_text));
}

document.body.addEventListener('keydown', create_key_handler(state, commands, () => keymap));
bind_controls(state, commands, GLOBAL_SORTING_METHOD_ARRAY, (key) => {
    if (key.startsWith('double_page')) {
        rerender_current_page();
    }
});
