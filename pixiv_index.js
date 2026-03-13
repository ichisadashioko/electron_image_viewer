const fs = require('fs');
const path = require('path');
// const { electron } = require('process');
const ELETCTRON_PROCESS = require('process');
const electron = require('electron');

const utils = require('./pixiv_ui/utils')

var browser_window_arr = [];

function create_new_window() {
    let browser_window = new electron.remote.BrowserWindow({
        width: 1600,
        height: 900,
        show: false,
        webPreferences: {
            plugins: true,
            contextIsolation: false,
            nodeIntegration: true,
            nodeIntegrationInWorker: true,
            enableRemoteModule: true,
            backgroundThrottling: false,
            nativeWindowOpen: true,
            devTools: true,
            autoHideMenuBar: true,
        },
    });

    browser_window_arr.push(browser_window);

    // Hide the menu bar when in full screen mode
    browser_window.on('enter-full-screen', function () {
        browser_window.setMenuBarVisibility(false);
    })

    // Show the menu bar when exiting full screen mode
    browser_window.on('leave-full-screen', function () {
        browser_window.setMenuBarVisibility(true);
    })

    browser_window.loadFile('index.html');

    browser_window.once('ready-to-show', function () {
        browser_window.show();
    });
}

var GLOBAL_SORTING_METHOD_ARRAY = [
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME',
    'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME',
];

var state = {
    showing_image_absolute_path: null,
    showing_image_gallery_root: null,
    use_next_image2_fallback: false, // TOOD load user setting
    loop_images_in_current_directory: false, // TOOD load user setting
    read_next_image_to_cache_in_ram: false, // TOOD load user setting
    invert_image_color: false,

    double_page: true,
    double_page_event_step_single: true,
    double_page_manga_mode: true,
    double_page_file_info1: null,
    double_page_file_info2: null,

    sorting_method: 'SORTING_METHOD_NONE',

    cache_file_listing: false,
    current_file_listing_cache: null,
};

var GLOBAL_LISTING_LOCATION_ARRAY = [];


_1KB = 1024;
_1MB = 1024 * _1KB;
_1GB = 1024 * _1MB;

_20MB = 20 * _1MB;
_5GB = 5 * _1GB;

function read_file_content_to_cache(input_filepath, recursive) {
    if (input_filepath == null) {
        console.error('input_filepath is null');
        return;
    }

    if (recursive == null) {
        recursive = false;
    } else if (recursive == true) {
        // recursive = true;
    } else {
        recursive = false;
    }
    if (!fs.existsSync(input_filepath)) {
        return;
    }

    let file_stat = fs.statSync(input_filepath);
    if (file_stat.isSymbolicLink()) {
        console.log('symbolic link: ' + input_filepath);
        console.log('skip symbolic link');
        return;
    } else if (file_stat.isFile()) {
        console.log('open and read file: ' + input_filepath);
        // fs.openSync()
        // fs.open(input_filepath, 'rb', function (err, fd) {
        let file_descriptor = fs.openSync(input_filepath, 'r');
        if (file_descriptor == null) {
            console.log('failed to open file');
            // console.log(input_filepath);
            // console.log(err);
        } else {
            // console.log('opened file');
            // console.log(input_filepath);
            // console.log(fd);

            {
                console.log('reading file')
                var buffer = Buffer.alloc(_20MB);
                let loop_count = 0;
                let total_bytes_read = 0;
                while (true) {
                    loop_count += 1;
                    console.log('loop count: ' + loop_count);
                    console.log('total bytes read: ' + total_bytes_read);
                    let bytes_read = fs.readSync(file_descriptor, buffer, 0, _20MB, null);
                    if (bytes_read == 0) {
                        break;
                    }

                    total_bytes_read += bytes_read;
                    // console.log(buffer);
                }

                console.log('loop count: ' + loop_count);
                console.log('total bytes read: ' + total_bytes_read);
            }

            fs.closeSync(file_descriptor);
        }

        return;
    } else if (file_stat.isDirectory()) {
        if (recursive) {
            let child_filename_list = fs.readdirSync(input_filepath);
            for (let child_filename of child_filename_list) {
                let child_filepath = path.join(input_filepath, child_filename);
                read_file_content_to_cache(child_filepath, true);
            }
        }
    }
}

function sort_file_info_array_by_pixiv_group_mtime(file_info_array) {
    if (file_info_array == null) {
        return;
    }

    if (typeof (file_info_array) !== 'object') {
        return file_info_array;
    }

    if (typeof (file_info_array.length) !== 'number') {
        return file_info_array;
    }

    if (file_info_array.length < 2) {
        return file_info_array;
    }

    let _tmp_pixiv_group_map = {};
    let _tmp_non_pixiv_file_info_arr = [];

    for (let i = 0; i < file_info_array.length; i++) {
        let file_info = file_info_array[i];
        let filename = file_info['filename'];
        let filepath = file_info['filepath'];

        let _parts = filename.split('.');
        if (_parts.length !== 2) {
            _tmp_non_pixiv_file_info_arr.push(file_info);
            continue;
        }

        let basename = _parts[0];
        _parts = basename.split('_');
        if (_parts.length !== 2) {
            _tmp_non_pixiv_file_info_arr.push(file_info);
            continue;
        }

        if (_parts[1].length < 2) {
            _tmp_non_pixiv_file_info_arr.push(file_info);
            continue;
        }

        if (!_parts[1].startsWith('p')) {
            _tmp_non_pixiv_file_info_arr.push(file_info);
            continue;
        }

        let gallery_id = _parts[0];
        let page_number = _parts[1].substring(1);

        if (!is_numeric(gallery_id)) {
            _tmp_non_pixiv_file_info_arr.push(file_info);
            continue;
        }

        if (!is_numeric(page_number)) {
            _tmp_non_pixiv_file_info_arr.push(file_info);
            continue;
        }

        page_number = parseInt(page_number);
        if (_tmp_pixiv_group_map[gallery_id] == null) {
            _tmp_pixiv_group_map[gallery_id] = [];
        }

        let mtime = 0;
        if (typeof (filepath) === 'string') {
            if (fs.existsSync(filepath)) {
                let file_stat = fs.statSync(filepath);
                mtime = file_stat.ctimeMs;
            }
        }

        _tmp_pixiv_group_map[gallery_id].push({
            'file_info': file_info,
            'page_number': page_number,
            'mtime': mtime,
        });
    }

    let _tmp_pixiv_group_arr = [];
    for (let gallery_id in _tmp_pixiv_group_map) {
        let _tmp_file_info_arr = _tmp_pixiv_group_map[gallery_id];
        let _group_mtime = _tmp_file_info_arr[0].mtime;
        for (let i = 0; i < _tmp_file_info_arr.length; i++) {
            _group_mtime = Math.max(_group_mtime, _tmp_file_info_arr[i].mtime);
        }

        _tmp_pixiv_group_arr.push({
            'gallery_id': gallery_id,
            'mtime': _group_mtime,
            'tmp_file_info_arr': _tmp_file_info_arr,
        })
    }

    _tmp_pixiv_group_arr.sort(function (a, b) {
        return (a.mtime - b.mtime);
    });

    let _tmp_pixiv_file_info_arr = [];
    for (let i = 0; i < _tmp_pixiv_group_arr.length; i++) {
        let _group_tmp_file_info_arr = _tmp_pixiv_group_arr[i].tmp_file_info_arr;
        _group_tmp_file_info_arr.sort(function (a, b) {
            return (a.page_number - b.page_number);
        })

        for (let file_idx = 0; file_idx < _group_tmp_file_info_arr.length; file_idx++) {
            _tmp_pixiv_file_info_arr.push(_group_tmp_file_info_arr[file_idx].file_info)
        }
    }

    return _tmp_pixiv_file_info_arr.concat(_tmp_non_pixiv_file_info_arr);
}

function global_sort_file_info_array(file_info_array) {
    if (state.sorting_method === 'SORTING_METHOD_NONE') {
        return file_info_array;
    } else if (state.sorting_method === 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_CTIME') {
        return file_info_array;
    } else if (state.sorting_method === 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME') {
        return sort_file_info_array_by_pixiv_group_mtime(file_info_array);
    } else {
        return file_info_array;
    }
}


/**
 * @param {HTMLImageElement} img_el 
 */
function toggle_invert_image(img_el) {
    let old_filter_value = img_el.style.filter;
    if (old_filter_value == null) {
        img_el.style.filter = 'invert(1)';
    } else {
        img_el.style.filter = null;
    }
}

function global_toggle_image_color_inversion(is_inversion_on) {
    let el_arr = document.getElementsByClassName('current_image');
    for (let i = 0; i < el_arr.length; i++) {
        let el = el_arr[i];

        if (is_inversion_on) {
            el.classList.add('image_invert');
        } else {
            el.classList.remove('image_invert');
        }
    }
}

function show_single_image(file_info) {
    let preview_panel = document.getElementById('preview_view');
    if (preview_panel == null) {
        console.error('preview panel not found');
        return;
    }

    // TODO should we error check here?
    let filepath = utils.to_platform_path(file_info['filepath']);
    let parent_path = file_info['parent'];
    let gallery_root = file_info['gallery_root'];

    state.showing_image_absolute_path = filepath;
    state.showing_image_parent_path = parent_path;
    state.showing_image_gallery_root = gallery_root;

    // TODO add support for multiple images
    // TODO load image asynchronously to reduce disk usage
    let img = document.createElement('img');
    img.classList.add('single_image_auto_fit');
    img.classList.add('current_image');
    if (state.invert_image_color) {
        img.classList.add('image_invert');
    }
    // TODO handle URI encode for browser compatibility
    img.src = to_web_friendly_path(filepath);
    while (preview_panel.firstChild) { preview_panel.removeChild(preview_panel.firstChild); }
    preview_panel.appendChild(img);

    document.title = filepath;

    img.addEventListener('mousedown', function (event) {
        if (event.button === 0) {
            // left click
            // TODO allow user to configure this behavior
            if (state.change_image_lock) {
                console.log('next image lock is on');
                return;
            }

            state.change_image_lock = true;
            try {
                (function () {
                    if (next_image()) {
                        event.preventDefault();
                        if (state.read_next_image_to_cache_in_ram) {

                        }
                    }
                })();
            } catch (error) {
                console.log(error);
            }

            state.change_image_lock = false;
        } else if (event.button === 2) {
            // right click
            // TODO allow user to configure this behavior
            if (state.change_image_lock) {
                console.log('next image lock is on');
                return;
            }

            state.change_image_lock = true;
            try {
                (function () {
                    if (next_image(true)) {
                        event.preventDefault();
                    }
                })();
            } catch (error) {
                console.log(error);
            }

            state.change_image_lock = false;
        }
    });
    return true;
}

function listing_valid_image_files(inpath) {
    let child_filename_array = fs.readdirSync(utils.to_platform_path(inpath));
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

function next_image(
    backward,
    return_next_image_flag,
) {
    if (return_next_image_flag == null) {
        return_next_image_flag = false;
    } else if (return_next_image_flag === true) { } else {
        return_next_image_flag = false;
    }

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

    let valid_image_filepath_info_array = null;
    if (state.cache_file_listing) {
        // if (state.current_file_listing_cache != null) {
        valid_image_filepath_info_array = state.current_file_listing_cache;
        // }
    }

    if (valid_image_filepath_info_array == null) {
        valid_image_filepath_info_array = listing_valid_image_files(current_showing_image_directory);

        if (valid_image_filepath_info_array.length == 0) {
            console.log('no valid image found');
            return;
        }

        // valid_image_filepath_info_array = sort_filename_array_method0(valid_image_filepath_info_array);
        valid_image_filepath_info_array = global_sort_file_info_array(valid_image_filepath_info_array);
        state.current_file_listing_cache = valid_image_filepath_info_array;

        if (state.cache_file_listing) {
            state.current_file_listing_cache = valid_image_filepath_info_array;
        }
    }


    if (valid_image_filepath_info_array.length == 0) {
        console.log('no valid image found');
        return;
    }

    // valid_image_filepath_info_array = sort_filename_array_method0(valid_image_filepath_info_array);
    // valid_image_filepath_info_array = global_sort_file_info_array(valid_image_filepath_info_array);
    let current_showing_image_index = -1;
    for (let i = 0; i < valid_image_filepath_info_array.length; i++) {
        let image_filepath_info = valid_image_filepath_info_array[i];
        if (image_filepath_info.filename == current_showing_image_filename) {
            current_showing_image_index = i;
            break;
        }
    }

    let next_image_idx1 = -1;
    let next_image_idx2 = -1;

    if (current_showing_image_index == -1) {
        console.log('current showing image not found');
        next_image_idx1 = 0;

        if (return_next_image_flag) {
            if (valid_image_filepath_info_array.length > 1) {
                if (backward) {
                    next_image_idx2 = valid_image_filepath_info_array.length - 1;
                } else {
                    next_image_idx2 = 1;
                }
            }
        }
    } else {
        let next_image_step1 = 1;
        let next_image_step2 = 2;
        if (backward) {
            next_image_step1 = -1;
            next_image_step2 = -2;
        }

        // note % is remainder, not modulo
        next_image_idx1 = current_showing_image_index + next_image_step1;
        next_image_idx1 = (next_image_idx1 + valid_image_filepath_info_array.length) % valid_image_filepath_info_array.length;

        if (return_next_image_flag) {
            next_image_idx2 = current_showing_image_index + next_image_step2;
            next_image_idx2 = (next_image_idx2 + valid_image_filepath_info_array.length) % valid_image_filepath_info_array.length;
        }
    }

    let next_image_filepath_info1 = valid_image_filepath_info_array[next_image_idx1];
    let next_image_filepath_info2 = null;

    if (next_image_filepath_info1 == null) {
        console.error('next_image_filepath_info1 == null');
        return;
    }

    if (return_next_image_flag) {
        if (next_image_idx2 === next_image_idx1) {
            next_image_idx2 = -1;
        } else {
            next_image_filepath_info2 = valid_image_filepath_info_array[next_image_idx2];
            if (next_image_filepath_info2 == null) {
                console.error('next_image_filepath_info2 == null');
            }
        }

    }

    let next_image_filepath1 = null;
    let next_image_filepath2 = null;

    next_image_filepath1 = next_image_filepath_info1.filepath;
    if (next_image_filepath1 == null) {
        console.error('next image filepath not found');
        return;
    }

    if (return_next_image_flag) {
        if (next_image_filepath_info2 != null) {
            next_image_filepath2 = next_image_filepath_info2.filepath;
        }
    }

    if (to_web_friendly_path(current_showing_image_absolute_path) === to_web_friendly_path(next_image_filepath1)) {
        // TODO handle loop back to first image feedback
        console.error('this directory only have a single image');
        return;
    }

    let render_retval = show_single_image({
        'filepath': next_image_filepath1,
        'parent': current_showing_image_directory,
        'gallery_root': state.showing_image_gallery_root,
    });

    // if (return_next_image_flag) {
    //     if (next_image_filepath2 != null) {
    //         if (state.read_next_image_to_cache_in_ram) {
    //             setTimeout(function () {
    //                 // read_file_content_to_cache(next_image_filepath2);
    //                 let img = document.createElement('img');
    //                 img.src = to_web_friendly_path(next_image_filepath2);
    //             }, 100);
    //         }
    //     }
    // }

    return render_retval;
    // return {
    //     'render_retval': render_retval,
    //     'filepath': next_image_filepath1,
    //     'next_filepath': next_image_filepath2,
    //     'parent': current_showing_image_directory,
    //     'gallery_root': state.showing_image_gallery_root,
    // };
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

/**
 * @param {[{display_name: string, filepath: string}]} path_data_array
 */
function generate_listing_dom(path_data_array) {
    let retval = [];
    for (let i = 0; i < path_data_array.length; i++) {
        let display_name = path_data_array[i]['display_name'];
        let local_path = path_data_array[i]['filepath'];
        let parent_path = path_data_array[i]['parent'];
        let gallery_root = path_data_array[i]['gallery_root'];

        let li = document.createElement('div');
        li.classList.add('listing_entry');

        if ((i % 2) == 0) {
            li.classList.add('even');
        } else {
            li.classList.add('odd');
        }

        let name_div = document.createElement('div');
        name_div.classList.add('display_name');
        name_div.classList.add('ui_text');
        name_div.textContent = display_name;
        li.appendChild(name_div);
        // li.textContent = display_name;

        name_div.addEventListener('click', function (event) {
            // TODO check to see if user is trying to select the text or not
            // if user is trying to select the text, do not trigger the event
            // TODO sync with the application state
            // TODO option to go back if this event is triggered by mistake
            // TODO option to open in new window
            // TODO option to open in new tab
            // TODO option to preview all images in directory

            console.log(local_path);

            if (event.ctrlKey) {
                console.log('ctrl key pressed');
                let first_image_filepath = next_image_in_top_level_location({
                    'current_location': null,
                    'top_level_location': local_path,
                    'check_current_location': false,
                    'backward': false,
                })

                console.log(first_image_filepath);
                if (first_image_filepath == null) { return; }
                show_single_image({
                    'filepath': first_image_filepath,
                    'parent': os_path_split(local_path).parent,
                    'gallery_root': gallery_root,
                })

                return;
            }

            // check for expanded class
            for (let _class_idx = 0; _class_idx < name_div.classList.length; _class_idx++) {
                let _class_name = name_div.classList[_class_idx];
                if (_class_name == 'expanded') {
                    name_div.classList.remove('expanded');
                    // remove children
                    let child_container = li.querySelector('.child_container');
                    if (child_container == null) {

                    } else {
                        // clear child container
                        while (child_container.firstChild) {
                            child_container.removeChild(child_container.firstChild);
                        }
                    }

                    return;
                }
            }

            let path_info = get_path_info(local_path);
            if (path_info['type'] == 'directory') {
                console.log('directory');
                let child_filename_array = fs.readdirSync(utils.to_platform_path(local_path));
                console.log(child_filename_array);

                let _tmp_file_info_array = [];
                for (let i = 0; i < child_filename_array.length; i++) {
                    let _tmp_file_info = {
                        'filename': child_filename_array[i],
                    };

                    _tmp_file_info_array.push(_tmp_file_info);
                }

                _tmp_file_info_array = global_sort_file_info_array(_tmp_file_info_array);
                let _tmp_child_filename_array = [];
                for (let i = 0; i < _tmp_file_info_array.length; i++) {
                    let _tmp_file_info = _tmp_file_info_array[i];
                    let _tmp_child_filename = _tmp_file_info['filename'];
                    _tmp_child_filename_array.push(_tmp_child_filename);
                }

                child_filename_array = _tmp_child_filename_array;

                let child_file_data_array = [];
                for (let j = 0; j < child_filename_array.length; j++) {
                    let child_filename = child_filename_array[j];
                    let child_filepath = join_path([local_path, child_filename]);
                    child_file_data_array.push({
                        'display_name': child_filename,
                        'filepath': child_filepath,
                        'parent': local_path,
                        'gallery_root': gallery_root,
                    });
                }

                let child_listing_dom = generate_listing_dom(child_file_data_array);
                if (child_listing_dom.length == 0) {
                    // TODO handle empty directory
                    console.log('empty directory');
                } else {
                    let child_container = li.querySelector('.child_container');
                    if (child_container == null) {
                        child_container = document.createElement('div');
                        child_container.classList.add('child_container');
                        li.appendChild(child_container);
                    } else {
                        // clear child container
                        while (child_container.firstChild) {
                            child_container.removeChild(child_container.firstChild);
                        }
                    }

                    for (let j = 0; j < child_listing_dom.length; j++) {
                        child_container.appendChild(child_listing_dom[j]);
                    }

                    name_div.classList.add('expanded');
                }
            } else if (path_info['type'] == 'regular_file') {
                console.log('regular file');

                let filename = get_filename(local_path);
                let absolute_path = path.resolve(utils.to_platform_path(local_path));
                if (is_supported_image_file(filename)) {
                    show_single_image({
                        'filepath': absolute_path,
                        'parent': parent_path,
                        'gallery_root': gallery_root,
                    });
                }
            } else {
                // TODO handle error
                console.log('error');
                console.log(path_info);
            }
        });

        retval.push(li);
    }
    return retval;
}

function render_global_listing_location_array() {
    let _location_info_array = [];
    for (let i = 0; i < GLOBAL_LISTING_LOCATION_ARRAY.length; i++) {
        let _location = GLOBAL_LISTING_LOCATION_ARRAY[i];
        _location_info_array.push({
            'display_name': _location,
            'filepath': _location,
            'gallery_root': _location,
        });
    }

    let root_container = document.getElementById('listing_view');
    if (root_container == null) {
        console.log('root container not found');
        return;
    }

    let listing_dom = generate_listing_dom(_location_info_array);
    root_container.innerHTML = '';
    for (let i = 0; i < listing_dom.length; i++) {
        let li = listing_dom[i];
        root_container.appendChild(li);
    }
}

// TODO customize user_data location
var user_data_root_filepath = 'user_data';
var saved_paths_filepath = user_data_root_filepath + '/saved_paths.tsv';
var saved_path_list = [];

// load saved paths
fs.access(utils.to_platform_path(saved_paths_filepath), fs.constants.F_OK, function (err) {
    if (err) {
        console.log(`${saved_paths_filepath} does not exist`);
        return;
    }

    console.log(`${saved_paths_filepath} exists`);
    fs.readFile(utils.to_platform_path(saved_paths_filepath), 'utf8', function (err, data) {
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
            GLOBAL_LISTING_LOCATION_ARRAY.push(saved_path);
        }

        render_global_listing_location_array();
    });
});

function toggle_popup_container_visibility() {
    let navigation_panel = document.getElementById('popup_container');
    if (navigation_panel == null) {
        console.log('navigation panel not found');
        return;
    }

    // adding and removing hidden class
    let was_hidden = navigation_panel.classList.toggle('hidden');
    let show_popup_container = document.getElementById('show_popup_container');
    if (show_popup_container == null) {
        console.log('show_popup_container not found');
        return;
    }

    if (!was_hidden) {
        show_popup_container.classList.add('hidden');
    } else {
        show_popup_container.classList.remove('hidden');
    }
}

// manga view
// right to left
// load image on demand
// load next image on demand
// double pages

// image rendering options
// fit height
// fit width

// download image from ftp url

let preview_panel = document.getElementById('preview_view');
if (preview_panel == null) {
    console.log('preview panel not found');
} else {
    preview_panel.addEventListener('wheel', function (event) {
        console.debug(arguments);
        event.preventDefault();
        if (event.deltaY > 0) {
            next_image(false);
        } else {
            next_image(true);
        }
    });
}

document.body.addEventListener('keydown', function (event) {
    // Check if the event was triggered by a text input element
    const isTextInput = ['INPUT', 'TEXTAREA', 'CONTENTEDITABLE'].includes(event.target.tagName);

    // Execute your shortcut code only if the event was not triggered by a text input element
    if (isTextInput) {
        // TODO test if this works
        return;
    }

    // if (event.key === 's' && event.ctrlKey) {
    //     // Ctrl+S was pressed, execute your save code
    // } else if (event.key === 'z' && event.ctrlKey) {
    //     // Ctrl+Z was pressed, execute your undo code
    // }

    if (event.ctrlKey && (event.key === 'n')) {
        create_new_window();
        event.preventDefault();
        return;
    }

    // toggle navigation panel visibility
    if (event.key === 'n') {
        toggle_popup_container_visibility();
        // let navigation_panel = document.getElementById('popup_container');
        // if (navigation_panel == null) {
        //     console.log('navigation panel not found');
        //     return;
        // }
        // // adding and removing hidden class
        // navigation_panel.classList.toggle('hidden');
        event.preventDefault();
    }
    // next page (arrow right)
    else if (event.key === 'ArrowRight') {
        if (state.change_image_lock) {
            console.log('next image lock is on');
            return;
        }

        state.change_image_lock = true;
        try {
            if (event.ctrlKey) {
                (function () {
                    if (next_image2(false)) {
                        event.preventDefault();
                    }
                })();

            } else {
                (function () {
                    if (next_image(false)) {
                        event.preventDefault();
                    } else if (state.use_next_image2_fallback) {
                        if (next_image2(false)) {
                            event.preventDefault();
                        }
                    }
                })();
            }
        } catch (error) {
            console.log(error);
        }

        state.change_image_lock = false;
    }
    // previous page (arrow left)
    else if (event.key === 'ArrowLeft') {
        if (state.change_image_lock) {
            console.log('next image lock is on');
            return;
        }

        state.change_image_lock = true;
        try {
            if (event.ctrlKey) {
                (function () {
                    if (next_image2(true)) {
                        event.preventDefault();
                    }
                })();
            } else {
                (function () {
                    if (next_image(true)) {
                        event.preventDefault();
                    } else if (state.use_next_image2_fallback) {
                        if (next_image2(true)) {
                            event.preventDefault();
                        }
                    }
                })();
            }
        } catch (error) {
            console.log(error);
        }

        state.change_image_lock = false;
    }
    // next directory (arrow down)
    else if (event.key === 'ArrowDown') {
        if (state.change_image_lock) {
            console.log('next image lock is on');
            return;
        }

        state.change_image_lock = true;
        try {
            (function () {
                if (show_next_directory()) {
                    event.preventDefault();
                }
            })();
        } catch (error) {
            console.log(error);
        }

        state.change_image_lock = false;
    }
    // previous directory (arrow up)
    else if (event.key === 'ArrowUp') {
        if (state.change_image_lock) {
            console.log('next image lock is on');
            return;
        }

        state.change_image_lock = true;
        try {
            (function () {
                if (show_next_directory(true)) {
                    event.preventDefault();
                }
            })();
        } catch (error) {
            console.log(error);
        }

        state.change_image_lock = false;
    }
    else if (event.key === 'f') {
        let window = electron.remote.getCurrentWindow();
        window.setFullScreen(!window.isFullScreen());
        event.preventDefault();
    } else if (event.key === 'i') {
        state.invert_image_color = !state.invert_image_color;
        global_toggle_image_color_inversion(state.invert_image_color);
        event.preventDefault();
    }
});

let add_location_button = document.getElementById('add_location_button');
if (add_location_button != null) {
    add_location_button.addEventListener('click', function (event) {
        let location_input = document.getElementById('add_location_input');
        if (location_input == null) {
            console.log('location input not found');
            return;
        }

        let location_str = location_input.value;
        if (location_str.length == 0) {
            console.log('location input is empty');
            return;
        }

        if (!GLOBAL_LISTING_LOCATION_ARRAY.includes(location_str)) {
            GLOBAL_LISTING_LOCATION_ARRAY.push(location_str);
        }

        render_global_listing_location_array();
        // ELECTRON_REMOTE.dialog.showOpenDialog({
        //     properties: ['openDirectory'],
        // }, function (filepath_array) {
        //     if (filepath_array == null) {
        //         return;
        //     }

        //     for (let i = 0; i < filepath_array.length; i++) {
        //         GLOBAL_LISTING_LOCATION_ARRAY.push(filepath_array[i]);
        //         render_global_listing_location_array();
        //     }
        // });
    });
}

let hide_popup_button = document.getElementById('hide_popup_button');
if (hide_popup_button == null) {
    console.error('hide_popup_button not found');
} else {
    hide_popup_button.addEventListener('click', function (event) {
        toggle_popup_container_visibility();
    });
}

let show_popup_container = document.getElementById('show_popup_container');
if (show_popup_container == null) {
    console.error('show_popup_container not found');
} else {
    show_popup_container.addEventListener('click', function () {
        toggle_popup_container_visibility();
    });
}

let loop_images_in_current_directory_checkbox = document.getElementById('loop_images_in_current_directory');
if (loop_images_in_current_directory_checkbox == null) {
    console.error('loop_images_in_current_directory_checkbox not found');
} else {
    loop_images_in_current_directory_checkbox.addEventListener('change', function (event) {
        state.loop_images_in_current_directory = loop_images_in_current_directory_checkbox.checked;
    });
}

let sorting_method_container = document.getElementById('sorting_method_container');
if (sorting_method_container == null) {
    console.error('sorting_method_container is null');
} else {
    let sorting_method_info_arr = GLOBAL_SORTING_METHOD_ARRAY;

    for (let i = 0; i < sorting_method_info_arr.length; i++) {
        let sorting_method_text = sorting_method_info_arr[i];
        let btn = document.createElement('input');
        btn.type = 'radio';
        btn.name = 'sorting_method_radio';
        btn.id = sorting_method_text;

        btn.addEventListener('click', function () {
            console.debug(arguments);
            state.sorting_method = sorting_method_text;
        });

        let label = document.createElement('label');
        label.setAttribute('for', sorting_method_text);
        label.textContent = sorting_method_text;

        let sub_div = document.createElement('div');
        sub_div.appendChild(btn);
        sub_div.appendChild(label);

        sorting_method_container.appendChild(sub_div);
    }
}

let popup_opacity_slider = document.getElementById('popup_opacity_slider');
if (popup_opacity_slider == null) {
    console.error('popup_opacity_slider is null');
} else {
    popup_opacity_slider.addEventListener('input', function () {
        console.debug(arguments);
        let value_range = popup_opacity_slider.max - popup_opacity_slider.min;
        let current_value = popup_opacity_slider.value;
        let opacity_value = (current_value - popup_opacity_slider.min) / value_range;
        console.debug(opacity_value);
        let show_popup_container = document.getElementById('popup_container');
        if (show_popup_container == null) {
            console.log('show_popup_container not found');
            return;
        }

        show_popup_container.style.background = `rgba(0,0,0,${opacity_value})`;
    });
}

let button_next_go_around = document.getElementById('button_next_go_around');
if (button_next_go_around == null) {
    console.error('button_next_go_around is null');
} else {
    button_next_go_around.addEventListener('click', function () {
        console.debug(arguments);
        show_next_directory(false);
    });
}

let button_previous_go_around = document.getElementById('button_previous_go_around');
if (button_previous_go_around == null) {
    console.error('button_previous_go_around is null');
} else {
    button_previous_go_around.addEventListener('click', function () {
        console.debug(arguments);
        show_next_directory(true);
    });
}

let button_next_force = document.getElementById('button_next_force');
if (button_next_force == null) {
    console.error('button_next_force is null');
} else {
    button_next_force.addEventListener('click', function () {
        console.debug(arguments);
        next_image2(false);
    });
}

let button_previous_force = document.getElementById('button_previous_force');
if (button_previous_force == null) {
    console.error('button_previous_force is null');
} else {
    button_previous_force.addEventListener('click', function () {
        console.debug(arguments);
        next_image2(true);
    });
}

let toggle_full_screen_button = document.getElementById('toggle_full_screen');
if (toggle_full_screen_button == null) {
    console.error('toggle_full_screen is null');
} else {
    toggle_full_screen_button.addEventListener('click', function () {
        console.debug(arguments);
        let window = electron.remote.getCurrentWindow();
        window.setFullScreen(!window.isFullScreen());
    });
}

let cache_file_listing_input = document.getElementById('cache_file_listing');
if (cache_file_listing_input == null) {
    console.error('cache_file_listing_input is null');
} else {
    cache_file_listing_input.addEventListener('change', function () {
        console.debug(arguments);
        state.cache_file_listing = cache_file_listing_input.checked;
    });
}

let button_skip_next = document.getElementById('button_skip_next');
if (button_skip_next == null) {
    console.error('button_skip_next is null');
} else {
    // TODO
}

let button_skip_previous = document.getElementById('button_skip_previous');
if (button_skip_previous == null) {
    console.error('button_skip_previous is null');
} else {
    // TODO
}