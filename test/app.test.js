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
const clipboard = { text: null };
const window_handlers = {};
const popups = [];
const fake_electron = {
    clipboard: { writeText: (text) => { clipboard.text = text; } },
    remote: {
        Menu: class { constructor() { this.items = []; } append(i) { this.items.push(i); } popup() { popups.push(this); } },
        MenuItem: class { constructor(o) { Object.assign(this, o); } },
        BrowserWindow: class { constructor() { opened_windows.push(this); this.webContents = { once() { }, send() { } }; } on() { } once() { } loadFile() { } },
        getCurrentWindow: () => ({ setFullScreen() { }, isFullScreen: () => false, on: (name, fn) => { window_handlers[name] = fn; } }),
    },
};
const original_load = Module._load;
Module._load = function (request, ...rest) {
    return request === 'electron' ? fake_electron : original_load.call(this, request, ...rest);
};

// run with cwd = tmp so user_data/keybindings.txt is looked up there
const original_cwd = process.cwd();
process.chdir(tmp);
fs.mkdirSync(path.join(tmp, 'user_data'));
fs.writeFileSync(path.join(tmp, 'user_data', 'keybindings.txt'), `# swap: space goes next, and plain "d" is removed
space      nav.next
d          -view.double_page.toggle
shift+d    view.double_page.toggle
`);

const file = path.join(root, 'index.js');
const mod = new Module(file);
mod.filename = file;
mod.paths = Module._nodeModulePaths(root);
mod._compile(fs.readFileSync(file, 'utf8') + '\n;module.exports = { state, commands, show_single_image, get keymap() { return keymap; }, GLOBAL_SORTING_METHOD_ARRAY, end_indicator, blacklist, blacklist_view, sort_memory, complete_end_hold };', file);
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

    app.show_single_image({ filepath: path.join(other, 'y.png').replace(/\\/g, '/'), parent: other, gallery_root: other });
    keydown('ArrowRight');
    assert.strictEqual(shown()[0], 'z.png', 'does not reuse the gallery listing for another directory');
    app.state.cache_file_listing = false;
});

// ---- end of directory, edges, blacklist, remembered sorting ----

const overlay = () => document.body.children.find((c) => c.classList.contains('end_indicator'));
const show = (dir, name) => app.show_single_image({ filepath: path.join(dir, name).replace(/\\/g, '/'), parent: dir, gallery_root: dir });

test('shift+home / shift+end jump to the first / last image', () => {
    open_first();
    assert.strictEqual(keydown('End', { shiftKey: true }).prevented, true);
    assert.deepStrictEqual(shown(), ['5.png']);
    keydown('Home', { shiftKey: true });
    assert.deepStrictEqual(shown(), ['1.png']);
    assert.strictEqual(keydown('Home', { shiftKey: true }).prevented, undefined, 'already there');
});

test('next at the end shows feedback instead of wrapping; holding completes the action', () => {
    show(gallery, '5.png');
    assert.strictEqual(keydown('ArrowRight').prevented, true);
    assert.deepStrictEqual(shown(), ['5.png'], 'did not wrap');
    assert.ok(byId.preview_view.classList.contains('end_bump'));
    assert.ok(overlay().classList.contains('filling'));
    assert.ok(app.end_indicator.is_holding());

    keydown('ArrowRight', { repeat: true }); // key repeat while holding changes nothing
    assert.ok(app.end_indicator.is_holding());
    assert.deepStrictEqual(shown(), ['5.png']);

    // the hold finished (config: wrap)
    app.state.end_action = 'wrap';
    app.complete_end_hold(false);
    assert.deepStrictEqual(shown(), ['1.png'], 'wrapped back to the beginning');

    // releasing early cancels
    show(gallery, '5.png');
    keydown('ArrowRight');
    document.body.fire('keyup', {});
    assert.strictEqual(app.end_indicator.is_holding(), false);

    // at the beginning going back
    show(gallery, '1.png');
    keydown('ArrowLeft');
    app.complete_end_hold(true);
    assert.deepStrictEqual(shown(), ['5.png'], 'backward wraps to the last image');
    app.end_indicator.clear();
});

test('end action "next directory" continues in the next directory', () => {
    const second = path.join(tmp, 'gallery2');
    fs.mkdirSync(second);
    fs.writeFileSync(path.join(second, 'a.png'), 'x');
    app.state.end_action = 'next_directory';
    app.state.showing_image_gallery_root = tmp;
    app.show_single_image({ filepath: path.join(gallery, '5.png').replace(/\\/g, '/'), parent: gallery, gallery_root: tmp });
    keydown('ArrowRight');
    app.complete_end_hold(false);
    assert.deepStrictEqual(shown(), ['a.png'], 'went to the next directory');
    app.state.end_action = 'wrap';
    app.end_indicator.clear();
});

test('blacklisting an image hides it from navigation and shows the next one', () => {
    show(gallery, '2.png');
    assert.strictEqual(keydown('Delete', { shiftKey: true }).prevented, true);
    assert.deepStrictEqual(shown(), ['3.png'], 'moved on to the next image');
    assert.ok(app.blacklist.has(path.join(gallery, '2.png')));

    show(gallery, '1.png');
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['3.png'], 'the blacklisted image is skipped');

    // persisted
    const saved = fs.readFileSync(path.join(tmp, 'user_data', 'blacklist.tsv'), 'utf8');
    assert.match(saved, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\timage\t.*2\.png$/m, 'time, kind and path on one tab separated line');

    // the last image: falls back to the previous one
    show(gallery, '5.png');
    keydown('Delete', { shiftKey: true });
    assert.deepStrictEqual(shown(), ['4.png']);
});

test('blacklist manager lists entries and undoes them', () => {
    assert.strictEqual(app.state.blacklist_manager_open, false);
    assert.strictEqual(keydown('b').prevented, true);
    assert.strictEqual(app.state.blacklist_manager_open, true);
    const view = document.body.children.find((c) => c.classList.contains('blacklist_view'));
    assert.ok(!view.classList.contains('hidden'));
    const rows = view.querySelectorAll ? null : null;
    const list = view.children[0].children[1];
    assert.strictEqual(list.children.length, 2);

    list.children[0].children[3].fire('click'); // undo the first row
    assert.strictEqual(app.blacklist.list().length, 1);

    assert.strictEqual(keydown('Escape').prevented, true, 'escape closes it while it is open');
    assert.strictEqual(app.state.blacklist_manager_open, false);
    assert.strictEqual(keydown('Escape').prevented, undefined, 'and does nothing otherwise');

    show(gallery, '1.png');
    keydown('ArrowRight');
    assert.ok(shown()[0] === '2.png' || shown()[0] === '3.png', 'an undone image is visible again');
    app.blacklist.list().forEach((e) => app.blacklist.remove(e.path));
});

test('blacklisting a directory skips it for directory navigation', () => {
    const third = path.join(tmp, 'gallery3');
    fs.mkdirSync(third);
    fs.writeFileSync(path.join(third, 'c.png'), 'x');
    app.state.showing_image_gallery_root = tmp;
    app.show_single_image({ filepath: path.join(gallery, '1.png').replace(/\\/g, '/'), parent: gallery, gallery_root: tmp });

    keydown('Enter', { shiftKey: true });
    keydown('Delete');
    assert.ok(app.blacklist.has(gallery), 'the current directory is blacklisted');
    assert.ok(app.blacklist.has(path.join(gallery, '1.png')), 'and everything below it');
    assert.notDeepStrictEqual(shown(), ['1.png'], 'moved out of the blacklisted directory');
    app.blacklist.remove(gallery);
});

test('"always use this sorting method" is remembered per directory and persisted', () => {
    const other = path.join(tmp, 'sorted');
    fs.mkdirSync(other);
    for (const n of ['2.png', '10.png', '1.png']) { fs.writeFileSync(path.join(other, n), 'x'); }

    const by_number = 'SORTING_METHOD_BY_INT_GROUPS';
    const by_name = 'SORTING_METHOD_IGNORE_EXTENSION_AND_SORT_BY_BASENAME';
    app.state.sorting_method = by_number;
    show(other, '1.png');
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['2.png'], 'numeric order');

    keydown('O', { shiftKey: true }); // remember "by number" for this directory
    assert.strictEqual(app.sort_memory.lookup(other), by_number);

    app.state.sorting_method = by_name; // the global choice changes ...
    show(other, '1.png');
    keydown('ArrowRight');
    assert.deepStrictEqual(shown(), ['2.png'], '... but this directory keeps its own');

    show(gallery, '3.png'); // other directories follow the global choice
    assert.strictEqual(app.sort_memory.lookup(gallery), null);

    const saved = fs.readFileSync(path.join(tmp, 'user_data', 'sort_memory.tsv'), 'utf8');
    assert.ok(saved.includes(other + '\t' + by_number));

    app.state.sorting_method = by_number;
    show(other, '1.png');
    keydown('O', { shiftKey: true }); // toggles off again (same method)
    assert.strictEqual(app.sort_memory.lookup(other), null);
    app.state.sorting_method = by_number;
    app.end_indicator.clear();
});

test('copy the image path / directory path, also from the title bar menu', () => {
    show(gallery, '3.png');
    assert.strictEqual(keydown('C', { shiftKey: true }).prevented, true);
    assert.strictEqual(clipboard.text, path.join(gallery, '3.png'));
    keydown('Enter', { shiftKey: true });
    keydown('c');
    assert.strictEqual(clipboard.text, gallery);

    // right click on the title bar (Windows reports it as 'system-context-menu')
    let prevented = false;
    window_handlers['system-context-menu']({ preventDefault() { prevented = true; } });
    assert.ok(prevented, 'the system menu is replaced');
    assert.deepStrictEqual(popups[0].items.map((i) => i.label), ['Copy image path', 'Copy directory path']);
    popups[0].items[0].click();
    assert.strictEqual(clipboard.text, path.join(gallery, '3.png'));
    app.end_indicator.clear();
});

test('a held mouse click at the end works like a held key: mouse up cancels, wheel only gives feedback', () => {
    show(gallery, '4.png');
    app.commands.execute('nav.last');
    const img = byId.preview_view.children[0];
    img.fire('mousedown', { button: 0, preventDefault() { } });
    assert.ok(app.end_indicator.is_holding(), 'a click at the end starts the hold');
    document.body.fire('mouseup', {});
    assert.strictEqual(app.end_indicator.is_holding(), false, 'mouse up cancels it');

    byId.preview_view.fire('wheel', { deltaY: 100, preventDefault() { } });
    assert.strictEqual(app.end_indicator.is_holding(), false, 'a wheel tick cannot be held');
    app.end_indicator.clear();
});
