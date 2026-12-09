/**
 * Create the viewer window. Shared by the main process (first window) and the
 * renderer (ctrl+n), which passes `electron.remote.BrowserWindow`.
 *
 * @param {string} [state_json] session snapshot (lib/session.js) the new window restores. It is
 *   sent over IPC once the page has loaded (SESSION_CHANNEL), never put in the URL, so its size is unbounded.
 */
const SESSION_CHANNEL = 'viewer:session';

function open_viewer_window(BrowserWindow, profile, state_json) {
    const browser_window = new BrowserWindow({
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
            webSecurity: profile.web_security,
        },
    });

    browser_window.on('enter-full-screen', () => browser_window.setMenuBarVisibility(false));
    browser_window.on('leave-full-screen', () => browser_window.setMenuBarVisibility(true));
    browser_window.once('ready-to-show', () => browser_window.show());

    if (state_json) {
        // the page registers its listener while loading, so it is ready by 'did-finish-load'
        browser_window.webContents.once('did-finish-load', () => {
            browser_window.webContents.send(SESSION_CHANNEL, state_json);
        });
    }
    browser_window.loadFile('index.html', { query: { profile: profile.name } });
    return browser_window;
}

module.exports = { open_viewer_window, SESSION_CHANNEL };
