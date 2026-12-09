// Loads the real index.js against a fake DOM + fake electron and drives it through commands and keys.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { FakeEl } = require('./fake_dom');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'app-'));
const gallery = path.join(tmp, 'gallery');
fs.mkdirSync(gallery);
for (const n of ['1.png', '2.png', '3.png', '4.png', '5.png']) {
    fs.writeFileSync(path.join(gallery, n), 'x');
}

const byId = {};
const data_els = [];
for (const id of ['preview_view', 'popup_container', 'show_popup_container', 'listing_view', 'sorting_method_container', 'skip_count_input']) {
    byId[id] = new FakeEl('div');
}
byId.skip_count_input.value = '2';
global.window = { location: { search: '?profile=pixiv' } };
global.document = {
    title: '',
    body: new FakeEl('body'),
    createElement: (t) => new FakeEl(t),
    getElementById: (id) => byId[id] || null,
    getElementsByClassName: () => [],
    querySelectorAll: () => data_els,
    querySelector: () => null,
};

const opened_windows = [];
const fake_electron = {
    remote: {
        BrowserWindow: class { constructor() { opened_windows.push(this); this.webContents = { once() { }, send() { } }; } on() { } once() { } loadFile() { } },
        getCurrentWindow: () => ({ setFullScreen() { }, isFullScreen: () => false }),
    },
};
const original_load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? fake_electron : original_load.call(this, request, ...rest);
};

// run with cwd = tmp so user_data/keybindings.json is looked up there
const original_cwd = process.cwd();
process.chdir(tmp);
fs.mkdirSync(path.join(tmp, 'user_data'));
fs.writeFileSync(path.join(tmp, 'user_data', 'keybindings.json'), `[
  // swap: space goes next, and plain "d" is removed
  { "key": "space", "command": "nav.next" },
  { "key": "d", "command": "-view.double_page.toggle" },
  { "key": "shift+d", "command": "view.double_page.toggle" },
]`);

const file = path.join(root, 'index.js');
const mod = new Module(file);
mod.filename = file;
mod.paths = Module._nodeModulePaths(root);
mod._compile(fs.readFileSync(file, 'utf8') + '\n;module.exports = { state, commands, show_single_image, get keymap() { return keymap; }, GLOBAL_SORTING_METHOD_ARRAY };', file);
const app = mod.exports;

test.after(() => {
    process.chdir(original_cwd);
    Module._load = original_load;
    fs.rmSync(tmp, { recursive: true });
});

const shown = () => {
    const el = byId.preview_view.children[0];
    const name = (img) => img.src.split('/').pop();
    return el.classList.contains('double_page') ? el.children.map(name) : [name(el)];
};
const keydown = (key, extra = {}) => {
    const ev = { key, target: { tagName: 'BODY' }, preventDefault() { ev.prevented = true; }, ...extra };
    document.body.fire('keydown', ev);
    return ev;
};
const open_first = () => app.show_single_image({ filepath: path.join(gallery, '1.png').replace(/\\/g, '/'), parent: gallery, gallery_root: gallery });

test('profile from URL restricts sorting methods and sets default', () => {
    assert.deepStrictEqual(app.GLOBAL_SORTING_METHOD_ARRAY.length, 2);
    assert.strictEqual(app.state.sorting_method, 'SORTING_METHOD_PIXIV_GROUP_SORT_BY_MTIME');
    app.state.sorting_method = 'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME';
    assert.strictEqual(byId.sorting_method_container.children.length, 2);
});

test('user keybindings override defaults', () => {
    const chords = app.keymap.map((e) => e.chord + '>' + e.command);
    assert.ok(chords.includes('space>nav.next'));
    assert.ok(!chords.includes('d>view.double_page.toggle'));
    assert.ok(chords.includes('shift+d>view.double_page.toggle'));
    assert.ok(chords.includes('right>nav.next'), 'defaults kept');
});

test('single page navigation via keys', () => {
    open_first();
    assert.deepStrictEqual(shown(), ['1.png']);
    assert.strictEqual(keydown('ArrowRight').prevented, true);
    assert.deepStrictEqual(shown(), ['2.png']);
    keydown(' ');
    assert.deepStrictEqual(shown(), ['3.png']);
    keydown('ArrowLeft');
    assert.deepStrictEqual(shown(), ['2.png']);
    assert.strictEqual(app.state.change_image_lock, false);
});

test('double page: toggle via user-bound key, manga order, step one', () => {
    keydown('d'); // removed binding: nothing happens
    assert.strictEqual(app.state.double_page, false);
    assert.strictEqual(keydown('D', { shiftKey: true }).prevented, true);
    assert.strictEqual(app.state.double_page, true);
    assert.deepStrictEqual(shown(), ['3.png', '2.png'], 'manga: anchor 2.png on the right');

    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['4.png', '3.png']);
    keydown('ArrowLeft'); keydown('ArrowLeft');
    assert.deepStrictEqual(shown(), ['2.png', '1.png']);

    keydown('m');
    assert.strictEqual(app.state.double_page_manga_mode, false);
    assert.deepStrictEqual(shown(), ['1.png', '2.png']);
});

test('double page: whole-spread stepping and last page alone', () => {
    app.state.double_page_event_step_single = false;
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['3.png', '4.png']);
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['5.png'], 'no following image: single page');
    keydown('ArrowLeft');
    assert.deepStrictEqual(shown(), ['3.png', '4.png']);

    app.commands.execute('view.double_page.toggle');
    assert.deepStrictEqual(shown(), ['3.png']);
});

test('misc commands', () => {
    assert.strictEqual(app.commands.execute('window.new'), true);
    assert.strictEqual(opened_windows.length, 1);
    assert.strictEqual(app.commands.execute('view.fullscreen.toggle'), true);
    assert.strictEqual(app.commands.execute('popup.toggle'), true);
    assert.strictEqual(app.commands.execute('keybindings.reload'), true);
    assert.strictEqual(app.commands.execute('keybindings.reload'), true);
});

test('skip jumps exactly N images, stops at the ends, rejects bad input', () => {
    app.state.double_page = false;
    open_first();

    byId.skip_count_input.value = '2';
    assert.strictEqual(app.commands.execute('nav.skip_next'), true);
    assert.deepStrictEqual(shown(), ['3.png']);

    byId.skip_count_input.value = '10';
    app.commands.execute('nav.skip_next');
    assert.deepStrictEqual(shown(), ['5.png'], 'clamped to the last image instead of wrapping');
    assert.strictEqual(app.commands.execute('nav.skip_next'), false, 'already at the end');
    assert.deepStrictEqual(shown(), ['5.png']);

    app.commands.execute('nav.skip_previous');
    assert.deepStrictEqual(shown(), ['1.png']);

    for (const bad of ['', '0', '-1', 'x']) {
        byId.skip_count_input.value = bad;
        assert.strictEqual(app.commands.execute('nav.skip_next'), false);
        assert.deepStrictEqual(shown(), ['1.png']);
    }

    // a normal step afterwards is not affected by earlier skips
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['2.png']);
    assert.strictEqual(app.state.change_image_lock, false);
});

test('cached file listing is per directory and sorting method', () => {
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'z.png'), 'x');
    fs.writeFileSync(path.join(other, 'y.png'), 'x');

    app.state.cache_file_listing = true;
    open_first();
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['2.png']);

    app.show_single_image({ filepath: path.join(other, 'z.png').replace(/\\/g, '/'), parent: other, gallery_root: other });
    keydown('ArrowRight');
    assert.strictEqual(shown()[0], 'y.png', 'does not reuse the gallery listing for another directory');
    app.state.cache_file_listing = false;
});
