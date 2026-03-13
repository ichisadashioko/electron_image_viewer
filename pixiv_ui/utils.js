const fs = require('fs');
const path = require('path');

var IMAGE_EXTENSIONS = [
    'jpg',
    'jpeg',
    'png',
    'gif',
    'bmp',
    'webp',
    'tiff',
];

export function to_platform_path(inpath) {
    let platform_path_separator = '/';
    if (process.platform === 'win32') {
        platform_path_separator = '\\';
    }

    let tmp_array = inpath.split('/');
    let tmp_array2 = [];
    for (let i = 0; i < tmp_array.length; i++) {
        let tmp_str = tmp_array[i];
        if (tmp_str.length > 0) {
            let tmp_array3 = tmp_str.split('\\');
            for (let j = 0; j < tmp_array3.length; j++) {
                let tmp_str2 = tmp_array3[j];
                if (tmp_str2.length > 0) {
                    tmp_array2.push(tmp_str2);
                }
            }
        }
    }

    let retval = tmp_array2.join(platform_path_separator);
    if (process.platform === 'win32') { } else {
        if (inpath[0] === '/') {
            retval = '/' + retval;
        }
    }

    // let retval = inpath.replace(/\//g, platform_path_separator);
    return retval;
}

export function to_web_friendly_path(inpath) {
    let tmp_array = inpath.split('/');
    let tmp_array2 = [];
    for (let i = 0; i < tmp_array.length; i++) {
        let tmp_str = tmp_array[i];
        if (tmp_str.length > 0) {
            let tmp_array3 = tmp_str.split('\\');
            for (let j = 0; j < tmp_array3.length; j++) {
                let tmp_str2 = tmp_array3[j];
                if (tmp_str2.length > 0) {
                    tmp_array2.push(tmp_str2);
                }
            }
        }
    }

    let uri_encoded_path_components = [];
    let tmp_str = tmp_array2[0];

    if ((process.platform === 'win32') && (tmp_str.length === 2) && (tmp_str[1] === ':')) {
        uri_encoded_path_components.push(tmp_array2[0]);

        for (let i = 1; i < tmp_array2.length; i++) {
            let tmp_str = tmp_array2[i];
            let uri_encoded_str = encodeURIComponent(tmp_str);
            uri_encoded_path_components.push(uri_encoded_str);
        }
    } else {
        for (let i = 0; i < tmp_array2.length; i++) {
            let tmp_str = tmp_array2[i];
            let uri_encoded_str = encodeURIComponent(tmp_str);
            uri_encoded_path_components.push(uri_encoded_str);
        }
    }

    let retval = uri_encoded_path_components.join('/');

    if (process.platform === 'win32') {

    } else {
        if (inpath[0] === '/') {
            retval = '/' + retval;
        }
    }

    retval = 'file://' + retval;
    return retval;
}

export function to_internal_path(inpath) {
    let platform_path_separator = '/';
    let tmp_array = inpath.split('/');
    let tmp_array2 = [];
    for (let i = 0; i < tmp_array.length; i++) {
        let tmp_str = tmp_array[i];
        if (tmp_str.length > 0) {
            let tmp_array3 = tmp_str.split('\\');
            for (let j = 0; j < tmp_array3.length; j++) {
                let tmp_str2 = tmp_array3[j];
                if (tmp_str2.length > 0) {
                    tmp_array2.push(tmp_str2);
                }
            }
        }
    }

    let retval = tmp_array2.join(platform_path_separator);
    if (process.platform === 'win32') { } else {
        if (inpath[0] === '/') {
            retval = '/' + retval;
        }
    }

    return retval;
}


/**
 * @param {string} inpath
 */
export function get_filename(inpath) {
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

export function is_supported_image_file(filename) {
    let extension = filename.split('.').pop();
    extension = extension.toLowerCase();
    if (IMAGE_EXTENSIONS.includes(extension)) {
        return true;
    }
}

export function join_path(path_array) {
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

export function get_parent_path(filepath) {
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

export function os_path_split(filepath) {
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
 * @param {string} inpath
 */
function get_path_info(inpath) {
    let retval = {
        'type': 'unknown',
        'size': null,
        'last_modified': null,
        'last_accessed': null,
        'created': null,
        'error': null,
    };

    // TODO handle ftp url
    try {
        let file_stat = fs.statSync(to_platform_path(inpath));
        if (file_stat.isFile()) {
            retval['type'] = 'regular_file';
        } else if (file_stat.isSymbolicLink()) {
            retval['type'] = 'symbolic_link';
            // TODO add support for symbolic links
        } else if (file_stat.isDirectory()) {
            retval['type'] = 'directory';
            retval['is_directory'] = true;
        }

        retval['size'] = file_stat.size;
        retval['last_modified'] = file_stat.mtime;
        retval['last_accessed'] = file_stat.atime;
        retval['created'] = file_stat.ctime;

        return retval;
    } catch (error) {
        console.log(error);
        retval['error'] = error;
    }

    return retval;
}

function is_regular_file(filepath) {
    let path_info = get_path_info(filepath);
    if (path_info['type'] == 'regular_file') {
        return true;
    }
}



function is_digit(c) {
    if (c == null) {
        return false;
    }

    if (typeof (c) !== 'string') {
        return false;
    }

    if (c.length !== 1) {
        return false;
    }

    return /\d/.test(c);
}


function find_first_integer_in_string(input_str) {
    if (input_str == null) {
        return null;
    }

    if (typeof (input_str) !== 'string') {
        return null;
    }

    let first_digit = false;
    let reading_integer = false;
    let retval_integer_str = '';
    for (let i = 0; i < input_str.length; i++) {
        let c = input_str[i];
        if (!first_digit) {
            if (is_digit(c)) {
                first_digit = true;
                reading_integer = true;
                retval_integer_str = retval_integer_str.concat(c);
            }
        }

        if (reading_integer) {
            if (is_digit(c)) {
                retval_integer_str = retval_integer_str.concat(c);
            } else {
                break;
            }
        }
    }

    if (retval_integer_str.length < 1) {
        return null;
    }

    return parseInt(retval_integer_str);
}

function is_numeric(input_str) {
    if (typeof (input_str) !== 'string') {
        return false;
    }

    if (input_str.length == 0) {
        return false;
    }

    for (let i = 0; i < input_str.length; i++) {
        let _c = input_str.charCodeAt(i);
        if (_c < 48) {
            return false;
        }

        if (_c > 57) {
            return false;
        }
    }

    return true;
}