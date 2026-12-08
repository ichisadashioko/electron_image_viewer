const fs = require('fs');
const path = require('path');
const electron = require('electron');

const { open_viewer_window } = require('./lib/window');
const { get_profile, get_profile_name } = require('./lib/profiles');

const default_chromium_user_data_path = path.join(__dirname, 'chromium_user_data');
// Read every file in the user data folder once so the OS caches them in RAM.
const READ_CHUNK_SIZE = 20 * 1024 * 1024;

function read_files(input_filepath) {
    if (!fs.existsSync(input_filepath)) {
        return;
    }

    const file_stat = fs.lstatSync(input_filepath);
    if (file_stat.isSymbolicLink()) {
        console.log('skip symbolic link: ' + input_filepath);
    } else if (file_stat.isFile()) {
        const buffer = Buffer.alloc(READ_CHUNK_SIZE);
        const file_descriptor = fs.openSync(input_filepath, 'r');
        try {
            let total_bytes_read = 0;
            let bytes_read;
            while ((bytes_read = fs.readSync(file_descriptor, buffer, 0, READ_CHUNK_SIZE, null)) > 0) {
                total_bytes_read += bytes_read;
            }
            console.log('read ' + total_bytes_read + ' bytes: ' + input_filepath);
        } finally {
            fs.closeSync(file_descriptor);
        }
    } else if (file_stat.isDirectory()) {
        for (const child_filename of fs.readdirSync(input_filepath)) {
            read_files(path.join(input_filepath, child_filename));
        }
    }
}

console.log('caching user data files in RAM');
read_files(default_chromium_user_data_path);
console.log('done caching user data files');

electron.app.setPath('userData', default_chromium_user_data_path);

const profile = get_profile(get_profile_name(process.argv, process.env));

// keep a reference so the window is not garbage collected
const browser_window_arr = [];

electron.app.whenReady().then(function () {
    browser_window_arr.push(open_viewer_window(electron.BrowserWindow, profile));
});

// quitting the app when no windows are open on non-macOS platforms
electron.app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') { electron.app.quit(); }
});
