const fs = require('fs');
const path = require('path');
const electron = require('electron');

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

function createWindow() {
    let browser_window = new electron.BrowserWindow({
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

electron.app.whenReady().then(function () {
    createWindow();
});

// quitting the app when no windows are open on non-macOS platforms
electron.app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') { electron.app.quit(); }
});
