const fs = require('fs');

// Internal paths always use `/`; see readme.md ("design decisions").

/**
 * Split on both `/` and `\` and drop empty components.
 * @param {string} inpath
 * @returns {string[]}
 */
function split_path_components(inpath) {
    return inpath.split(/[\/\\]/).filter((component) => component.length > 0);
}

function has_leading_slash(inpath) {
    return process.platform !== 'win32' && inpath[0] === '/';
}

function to_platform_path(inpath) {
    const separator = process.platform === 'win32' ? '\\' : '/';
    const retval = split_path_components(inpath).join(separator);
    return has_leading_slash(inpath) ? '/' + retval : retval;
}

function to_internal_path(inpath) {
    const retval = split_path_components(inpath).join('/');
    return has_leading_slash(inpath) ? '/' + retval : retval;
}

function to_web_friendly_path(inpath) {
    const components = split_path_components(inpath);
    const is_windows_drive = process.platform === 'win32'
        && components.length > 0
        && components[0].length === 2
        && components[0][1] === ':';

    const encoded = components.map((component, idx) => {
        return (is_windows_drive && idx === 0) ? component : encodeURIComponent(component);
    });

    const retval = encoded.join('/');
    return 'file://' + (has_leading_slash(inpath) ? '/' + retval : retval);
}

/**
 * @param {string} inpath
 */
function get_path_info(inpath) {
    const retval = {
        'type': 'unknown',
        'size': null,
        'last_modified': null,
        'last_accessed': null,
        'created': null,
        'error': null,
    };

    // TODO handle ftp url
    try {
        const file_stat = fs.statSync(to_platform_path(inpath));
        if (file_stat.isFile()) {
            retval['type'] = 'regular_file';
        } else if (file_stat.isDirectory()) {
            retval['type'] = 'directory';
            retval['is_directory'] = true;
        }

        retval['size'] = file_stat.size;
        retval['last_modified'] = file_stat.mtime;
        retval['last_accessed'] = file_stat.atime;
        retval['created'] = file_stat.ctime;
    } catch (error) {
        console.log(error);
        retval['error'] = error;
    }

    return retval;
}

function is_regular_file(filepath) {
    return get_path_info(filepath)['type'] === 'regular_file';
}

module.exports = {
    to_platform_path,
    to_internal_path,
    to_web_friendly_path,
    get_path_info,
    is_regular_file,
};
