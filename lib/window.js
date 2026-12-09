/**
 * Create the viewer window. Shared by the main process (first window) and the
 * renderer (ctrl+n), which passes `electron.remote.BrowserWindow`.
 *
 * @param {string} [state_json] session snapshot (lib/session.js) the new window restores
 */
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

    const query = { profile: profile.name };
    if (state_json) {
        query.state = state_json;
    }
    browser_window.loadFile('index.html', { query });
    return browser_window;
}

module.exports = { open_viewer_window };
