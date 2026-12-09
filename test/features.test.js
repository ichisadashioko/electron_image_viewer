// Windowed listing, cursor auto-hide, and copying the session into a new window.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { FakeEl } = require('./fake_dom');

global.document = { createElement: (t) => new FakeEl(t) }; // enough for h() before load_app swaps it

const { PAGE_SIZE, STEP, window_for, advance, retreat } = require('../lib/windowed');
const { build_snapshot, parse_snapshot, apply_snapshot, FLAG_KEYS } = require('../lib/session');
const { create_cursor_autohider } = require('../ui/cursor');
const { create_listing } = require('../ui/listing');

// ---- windowing maths ----

test('window_for clamps and reports hidden entries', () => {
    assert.deepStrictEqual(window_for(50, 0), { offset: 0, start: 0, end: 50, before: 0, after: 0 });
    assert.deepStrictEqual(window_for(1000, 0), { offset: 0, start: 0, end: 200, before: 0, after: 800 });
    assert.deepStrictEqual(window_for(1000, 500), { offset: 500, start: 500, end: 700, before: 500, after: 300 });
    assert.deepStrictEqual(window_for(1000, 5000), { offset: 800, start: 800, end: 1000, before: 800, after: 0 });
    assert.deepStrictEqual(window_for(0, 0), { offset: 0, start: 0, end: 0, before: 0, after: 0 });
});

test('advance and retreat stop at the ends', () => {
    assert.strictEqual(advance(1000, 0), STEP);
    assert.strictEqual(advance(1000, 750), 800, 'never past the last full page');
    assert.strictEqual(advance(1000, 800), 800);
    assert.strictEqual(advance(150, 0), 0, 'small lists never scroll');
    assert.strictEqual(retreat(1000, 150), 50);
    assert.strictEqual(retreat(1000, 50), 0);
    assert.strictEqual(PAGE_SIZE > STEP, true, 'windows overlap so the reader keeps context');
});

// ---- listing ----

function make_listing(count, overrides = {}) {
    const names = Array.from({ length: count }, (_, i) => `f${String(i).padStart(5, '0')}.png`);
    const observers = [];
    const opened = [];
    const expanded = new Set();
    const listing = create_listing({
        expanded,
        observe: (el, cb) => observers.push({ el, cb }),
        get_path_info: (p) => ({ type: p.endsWith('.png') ? 'regular_file' : 'directory' }),
        list_children: () => names,
        join_path: (a) => a.join('/'),
        get_filename: (p) => p.split('/').pop(),
        is_supported_image_file: (n) => n.endsWith('.png'),
        resolve: (p) => p,
        parent_of: () => '/',
        open_first_image: () => null,
        open_image: (i) => opened.push(i),
        ...overrides,
    });
    const [li] = listing.render_entries([{ display_name: '/big', filepath: '/big', gallery_root: '/big' }]);
    return { listing, li, observers, opened, expanded, names };
}

const entry_names = (container) => container.children.filter((c) => c.entry_path).map((c) => c.children[0].textContent);
const more_rows = (container) => container.children.filter((c) => !c.entry_path).map((c) => c.textContent);

test('a huge directory renders one window, not every entry', () => {
    const { li } = make_listing(100000);
    li.children[0].fire('click');
    const container = li.querySelector('.child_container');
    assert.strictEqual(entry_names(container).length, PAGE_SIZE);
    assert.strictEqual(entry_names(container)[0], 'f00000.png');
    assert.deepStrictEqual(more_rows(container), [`↓ ${100000 - PAGE_SIZE} more below`]);
});

test('scrolling to the bottom edge slides the window down, then back up', () => {
    const { li, observers } = make_listing(1000);
    li.children[0].fire('click');
    const container = li.querySelector('.child_container');
    assert.strictEqual(observers.length, 1, 'only the "more below" row is watched at the top');

    observers[0].cb(); // bottom row scrolled into view
    assert.strictEqual(entry_names(container)[0], 'f00100.png');
    assert.strictEqual(entry_names(container).length, PAGE_SIZE);
    assert.deepStrictEqual(more_rows(container), ['↑ 100 more above', `↓ ${1000 - 100 - PAGE_SIZE} more below`]);

    // keep going to the end: the last window is full and has no "below" row
    for (let i = 0; i < 10; i++) {
        const down = observers.filter((o) => o.el.textContent.startsWith('↓')).pop();
        if (!down || !container.children.includes(down.el)) { break; }
        down.cb();
    }
    assert.strictEqual(entry_names(container).pop(), 'f00999.png');
    assert.strictEqual(entry_names(container).length, PAGE_SIZE);
    assert.deepStrictEqual(more_rows(container).map((t) => t[0]), ['↑']);

    // and back up
    const up = observers.filter((o) => container.children.includes(o.el) && o.el.textContent.startsWith('↑')).pop();
    up.cb();
    assert.strictEqual(entry_names(container)[0], 'f00700.png');
});

test('small directories show everything and watch nothing', () => {
    const { li, observers } = make_listing(50);
    li.children[0].fire('click');
    assert.strictEqual(entry_names(li.querySelector('.child_container')).length, 50);
    assert.strictEqual(observers.length, 0);
});

test('entries in a later window open the right file and alternate rows', () => {
    const { li, observers, opened } = make_listing(1000);
    li.children[0].fire('click');
    observers[0].cb();
    const container = li.querySelector('.child_container');
    const first = container.children.find((c) => c.entry_path);
    assert.ok(first.classList.contains('even'), 'row parity follows the absolute index (100 is even)');
    first.children[0].fire('click');
    assert.deepStrictEqual(opened, [{ filepath: '/big/f00100.png', parent: '/big', gallery_root: '/big' }]);
});

test('expanded directories are remembered, collapsed ones forgotten, and re-expanded on render', () => {
    const { listing, li, expanded } = make_listing(10);
    li.children[0].fire('click');
    assert.deepStrictEqual(listing.expanded_paths(), ['/big']);
    li.children[0].fire('click');
    assert.deepStrictEqual(listing.expanded_paths(), []);

    expanded.add('/big');
    const [again] = listing.render_entries([{ display_name: '/big', filepath: '/big', gallery_root: '/big' }]);
    assert.ok(again.children[0].classList.contains('expanded'), 'rendered already expanded');
    assert.strictEqual(entry_names(again.querySelector('.child_container')).length, 10);
});

test('listing errors do not break the panel', () => {
    const { li } = make_listing(3, { list_children: () => { throw new Error('EACCES'); } });
    li.children[0].fire('click');
    assert.strictEqual(li.querySelector('.child_container'), null);
});

// ---- cursor ----

test('the cursor hides after resting and shows again on movement', () => {
    const el = new FakeEl('div');
    const timers = [];
    let next_id = 1;
    const fake = {
        setTimeout: (fn, ms) => { timers.push({ id: next_id, fn, ms }); return next_id++; },
        clearTimeout: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) { timers.splice(i, 1); } },
    };
    let delay = 2000;
    const hider = create_cursor_autohider({ element: el, get_delay: () => delay, timers: fake });

    el.fire('mousemove');
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(timers[0].ms, 2000);
    el.fire('mousemove'); // moving again restarts the countdown
    assert.strictEqual(timers.length, 1);
    assert.strictEqual(hider.is_hidden(), false);

    timers.shift().fn(); // rested long enough (a fired timer is gone)
    assert.strictEqual(hider.is_hidden(), true);
    assert.ok(el.classList.contains('cursor_hidden'));

    el.fire('mousemove');
    assert.strictEqual(hider.is_hidden(), false, 'shown right back on movement');
    assert.ok(!el.classList.contains('cursor_hidden'));
    assert.strictEqual(timers.length, 1, 'and the countdown starts again');

    timers.shift().fn();
    el.fire('mouseleave'); // leaving the image (e.g. onto the panel) shows it and stops the timer
    assert.strictEqual(hider.is_hidden(), false);
    assert.strictEqual(timers.length, 0);

    delay = 0; // disabled
    el.fire('mousemove');
    assert.strictEqual(timers.length, 0);
});

// ---- session snapshot ----

test('snapshot round trip and sanitising', () => {
    const state = { sorting_method: 'M2', showing_image_absolute_path: '/g/2.png', showing_image_parent_path: '/g', showing_image_gallery_root: '/g' };
    for (const key of FLAG_KEYS) { state[key] = key.startsWith('double'); }
    const snapshot = build_snapshot({ state, locations: ['/g'], expanded: new Set(['/g/a']), skip_count: 5, popup_visible: false, popup_opacity: 30 });

    const parsed = parse_snapshot(JSON.stringify(snapshot), ['M1', 'M2']);
    assert.strictEqual(parsed.flags.double_page, true);
    assert.strictEqual(parsed.flags.invert_image_color, false);
    assert.strictEqual(parsed.sorting_method, 'M2');
    assert.deepStrictEqual(parsed.showing, { path: '/g/2.png', parent: '/g', gallery_root: '/g' });
    assert.deepStrictEqual(parsed.locations, ['/g']);
    assert.deepStrictEqual(parsed.expanded, ['/g/a']);
    assert.strictEqual(parsed.skip_count, '5');
    assert.strictEqual(parsed.popup_visible, false);
    assert.strictEqual(parsed.popup_opacity, 30);

    const target = { double_page: false, sorting_method: 'M1' };
    apply_snapshot(target, parsed);
    assert.strictEqual(target.double_page, true);
    assert.strictEqual(target.sorting_method, 'M2');

    assert.strictEqual(parse_snapshot('{not json', ['M1']), null);
    assert.strictEqual(parse_snapshot('{"version": 99}', ['M1']), null);
    assert.strictEqual(parse_snapshot('null', ['M1']), null);

    const hostile = parse_snapshot(JSON.stringify({ version: 1, flags: { double_page: 'yes', __proto__: { x: 1 } }, sorting_method: 'rm -rf', locations: [1, 2], showing: { path: 5 } }), ['M1']);
    assert.deepStrictEqual(hostile.flags, {});
    assert.strictEqual(hostile.sorting_method, null);
    assert.deepStrictEqual(hostile.locations, []);
    assert.strictEqual(hostile.showing.path, null);
});

// ---- new window copies the state (drives the real index.js) ----

let fake_ipc;

function load_app(search) {
    const byId = {};
    for (const id of ['preview_view', 'popup_container', 'show_popup_container', 'listing_view', 'sorting_method_container', 'skip_count_input', 'popup_opacity_slider']) {
        byId[id] = new FakeEl('div');
    }
    byId.skip_count_input.value = '';
    byId.popup_opacity_slider.value = 10;
    byId.popup_opacity_slider.min = 0;
    byId.popup_opacity_slider.max = 100;

    global.window = { location: { search } };
    const ipc_listeners = {};
    fake_ipc = { on: (channel, fn) => { ipc_listeners[channel] = fn; }, deliver: (channel, ...args) => ipc_listeners[channel]({}, ...args) };
    global.document = {
        title: '', body: new FakeEl('body'),
        createElement: (t) => new FakeEl(t),
        getElementById: (id) => byId[id] || null,
        getElementsByClassName: () => [],
        querySelectorAll: () => [],
        querySelector: () => null,
    };

    const opened = [];
    const fake_electron = {
        ipcRenderer: { on: (...a) => fake_ipc.on(...a) },
        remote: {
            BrowserWindow: class {
                constructor() {
                    opened.push(this);
                    this.sent = [];
                    this.load_listeners = [];
                    this.webContents = {
                        once: (name, fn) => { if (name === 'did-finish-load') { this.load_listeners.push(fn); } },
                        send: (channel, payload) => this.sent.push({ channel, payload }),
                    };
                }
                on() { } once() { }
                loadFile(file, options) { this.file = file; this.query = options && options.query; }
                finish_load() { this.load_listeners.forEach((fn) => fn()); }
            },
            getCurrentWindow: () => ({ setFullScreen() { }, isFullScreen: () => false }),
        },
    };
    const original_load = Module._load;
    Module._load = function (request, ...rest) {
        return request === 'electron' ? fake_electron : original_load.call(this, request, ...rest);
    };
    const root = path.join(__dirname, '..');
    const file = path.join(root, 'index.js');
    const mod = new Module(file);
    mod.filename = file;
    mod.paths = Module._nodeModulePaths(root);
    try {
        mod._compile(fs.readFileSync(file, 'utf8') + '\n;module.exports = { state, commands, show_single_image, GLOBAL_LISTING_LOCATION_ARRAY };', file);
    } finally {
        Module._load = original_load;
    }
    return { app: mod.exports, byId, opened, document: global.document, ipc: fake_ipc };
}

test('ctrl+n opens a window that restores what the first one shows', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'session-'));
    const cwd = process.cwd();
    process.chdir(tmp);
    try {
        const gallery = path.join(tmp, 'gallery');
        fs.mkdirSync(gallery);
        for (const n of ['1.png', '2.png', '3.png', '4.png']) { fs.writeFileSync(path.join(gallery, n), 'x'); }

        const first = load_app('');
        const shown = (rig) => {
            const el = rig.byId.preview_view.children[0];
            const name = (img) => img.src.split('/').pop();
            return el.classList.contains('double_page') ? el.children.map(name) : [name(el)];
        };

        first.app.GLOBAL_LISTING_LOCATION_ARRAY.push(gallery);
        first.app.show_single_image({ filepath: gallery.replace(/\\/g, '/') + '/2.png', parent: gallery, gallery_root: gallery });
        first.app.commands.execute('view.double_page.toggle');
        first.app.state.invert_image_color = true;
        first.byId.skip_count_input.value = '3';
        first.app.state.sorting_method = 'SORTING_METHOD_BY_INT_GROUPS';
        assert.deepStrictEqual(shown(first), ['3.png', '2.png']);

        assert.strictEqual(first.app.commands.execute('window.new'), true);
        assert.strictEqual(first.opened.length, 1);
        const win = first.opened[0];
        assert.strictEqual(win.query.profile, 'default');
        assert.strictEqual(win.query.state, undefined, 'the state does not travel in the URL');
        assert.strictEqual(win.sent.length, 0, 'nothing is sent before the page has loaded');
        win.finish_load();
        assert.strictEqual(win.sent.length, 1);
        assert.strictEqual(win.sent[0].channel, 'viewer:session');

        // the new window receives it over IPC after loading
        const second = load_app('');
        second.ipc.deliver('viewer:session', win.sent[0].payload);
        assert.strictEqual(second.app.state.double_page, true);
        assert.strictEqual(second.app.state.invert_image_color, true);
        assert.strictEqual(second.app.state.sorting_method, 'SORTING_METHOD_BY_INT_GROUPS');
        assert.strictEqual(second.byId.skip_count_input.value, '3');
        assert.deepStrictEqual(second.app.GLOBAL_LISTING_LOCATION_ARRAY, [gallery]);
        assert.strictEqual(second.app.state.showing_image_absolute_path, gallery + '/2.png');
        assert.deepStrictEqual(shown(second), ['3.png', '2.png'], 'shows the same spread');

        // a garbage state is ignored, the window just starts empty
        const broken = load_app('');
        broken.ipc.deliver('viewer:session', '{oops');
        assert.strictEqual(broken.app.state.showing_image_absolute_path, null);
        assert.strictEqual(broken.byId.preview_view.children.length, 0);
    } finally {
        process.chdir(cwd);
        fs.rmSync(tmp, { recursive: true });
    }
});

// ---- continuous directory listing ----

const { stream_directory } = require('../lib/dirstream');
const { create_history } = require('../lib/history');
const kb = require('../lib/keybindings');

function fake_opendir(names, log = []) {
    return async () => {
        let i = 0;
        return {
            read: async () => (i < names.length ? (log.push(i), { name: names[i++] }) : null),
            close: async () => { log.push('closed'); },
        };
    };
}
const tick = () => new Promise((r) => setImmediate(r));

test('stream_directory hands over chunks while reading and everything at the end', async () => {
    const names = Array.from({ length: 1250 }, (_, i) => `n${i}`);
    const chunks = [];
    let done = null;
    stream_directory(fake_opendir(names), '/d', { on_chunk: (c) => chunks.push(c.length), on_done: (all) => { done = all; } }, { chunk_size: 500 });
    while (done == null) { await tick(); }
    assert.deepStrictEqual(chunks, [500, 500, 250]);
    assert.strictEqual(done.length, 1250);
});

test('stream_directory: cancel stops handlers, errors are reported', async () => {
    const names = Array.from({ length: 5000 }, (_, i) => `n${i}`);
    const log = [];
    let chunks = 0;
    let completed = false;
    const cancel = stream_directory(fake_opendir(names, log), '/d', { on_chunk: () => { chunks++; }, on_done: () => { completed = true; } }, { chunk_size: 100 });
    await tick(); await tick();
    cancel();
    const seen = chunks;
    for (let i = 0; i < 20; i++) { await tick(); }
    assert.strictEqual(chunks, seen);
    assert.strictEqual(completed, false);
    assert.ok(log.includes('closed'), 'directory handle is closed');

    let error = null;
    stream_directory(async () => { throw new Error('EACCES'); }, '/d', { on_chunk() { }, on_done() { }, on_error: (e) => { error = e; } });
    await tick();
    assert.strictEqual(error.message, 'EACCES');
});

test('listing shows the first entries at once, keeps loading, and sorts when complete', () => {
    let handlers;
    let cancelled = false;
    const { li } = make_listing(0, {
        stream_children: (p, h) => { handlers = h; return () => { cancelled = true; }; },
        sort_names: (p, names) => [...names].sort(),
        list_children: undefined,
    });
    li.children[0].fire('click');
    const container = li.querySelector('.child_container');
    assert.ok(container.children[0].textContent.startsWith('Loading'), 'status row while loading');

    handlers.on_chunk(['b', 'c', 'a']); // arrival order, unsorted
    assert.deepStrictEqual(entry_names(container), ['b', 'c', 'a'], 'shown before sorting');

    const many = Array.from({ length: 400 }, (_, i) => `z${String(i).padStart(3, '0')}`);
    handlers.on_chunk(many);
    assert.strictEqual(entry_names(container).length, PAGE_SIZE, 'still one window');
    handlers.on_chunk(['q']); // window already full: only the status moves
    assert.ok(container.children[0].textContent.includes('404'));

    handlers.on_done(['b', 'c', 'a', ...many, 'q']);
    assert.deepStrictEqual(entry_names(container).slice(0, 3), ['a', 'b', 'c'], 'sorted once complete');
    assert.ok(!container.children.some((c) => c.classList.contains('listing_status')), 'status row gone');

    // collapsing while loading cancels the read
    const second = make_listing(0, { stream_children: (p, h) => { handlers = h; return () => { cancelled = true; }; }, sort_names: (p, n) => n, list_children: undefined });
    second.li.children[0].fire('click');
    second.li.children[0].fire('click');
    assert.strictEqual(cancelled, true);
});

// ---- history and key sequences ----

test('history goes back and forward, and a new jump drops the forward part', () => {
    const h = create_history(3);
    const e = (n) => ({ filepath: `/g/${n}.png`, parent: '/g', gallery_root: '/g' });
    assert.strictEqual(h.back(), null);
    h.record(e(1)); h.record(e(2)); h.record(e(2)); h.record(e(3));
    assert.strictEqual(h.size(), 3, 'showing the same image again is not a new entry');
    assert.strictEqual(h.back().filepath, '/g/2.png');
    assert.strictEqual(h.back().filepath, '/g/1.png');
    assert.strictEqual(h.back(), null);
    assert.strictEqual(h.forward().filepath, '/g/2.png');
    h.record(e(9));
    assert.strictEqual(h.forward(), null);
    assert.strictEqual(h.back().filepath, '/g/2.png');
    h.record(e(4)); h.record(e(5)); h.record(e(6));
    assert.ok(h.size() <= 3, 'limit respected');
});

test('default keys: shift+arrows change gallery, "shift+enter left/right" walk the history', () => {
    const { keymap } = kb.build_keymap(kb.DEFAULT_KEYBINDINGS, []);
    const state = {};
    const m = kb.create_sequence_matcher(() => keymap, state);
    assert.strictEqual(m.feed('shift+right').binding.command, 'nav.next_force');
    assert.strictEqual(m.feed('shift+down').binding.command, 'nav.next_directory');
    assert.strictEqual(m.feed('ctrl+right').binding, undefined, 'ctrl is no longer needed');
    assert.strictEqual(m.feed('down').binding, undefined);

    assert.strictEqual(m.feed('shift+enter').pending, true);
    assert.strictEqual(m.feed('left').binding.command, 'nav.history_back');
    assert.strictEqual(m.is_pending(), false);
    m.feed('shift+enter');
    assert.strictEqual(m.feed('right').binding.command, 'nav.history_forward');

    // a chord that breaks a sequence is handled on its own
    m.feed('shift+enter');
    assert.strictEqual(m.feed('right').binding.command, 'nav.history_forward');
    m.feed('shift+enter');
    assert.strictEqual(m.feed('f').binding.command, 'view.fullscreen.toggle');
    assert.strictEqual(kb.normalize_chord('Shift+Enter ArrowLeft'), 'shift+enter left');
    assert.strictEqual(kb.normalize_chord('shift+bogus+enter left'), null);
});

// ---- dirindex, blacklist, sort memory, anchor after sorting ----

const { create_dirindex } = require('../lib/dirindex');
const { create_blacklist } = require('../lib/blacklist');
const { create_sort_memory } = require('../lib/sort_memory');
const { create_end_indicator } = require('../ui/end_indicator');

test('dirindex: quick for small directories, shared stream for big ones, cache until mtime changes', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `n${29 - i}`);
    let mtime = 1;
    let opens = 0;
    const io = {
        opendir: async (dir) => { opens++; return fake_opendir(names)(); },
        opendir_sync: () => { let i = 0; return { readSync: () => (i < names.length ? { name: names[i++] } : null), closeSync() { } }; },
        readdir_sync: () => names.slice(),
        mtime_of: () => mtime,
    };

    const small = create_dirindex(io, { quick_limit: 100 });
    assert.strictEqual(small.quick('/d').length, 30, 'small directory read at once');
    assert.strictEqual(small.quick('/d')[0], 'n0', 'kept in name order');
    mtime = 2;
    assert.strictEqual(small.is_complete('/d'), false, 'changed directory is read again');

    const big = create_dirindex(io, { quick_limit: 10, chunk_size: 10 });
    assert.strictEqual(big.quick('/d'), null, 'too big to read at once');
    const seen = [];
    let done_a = null;
    let done_b = null;
    big.request('/d', { on_chunk: (c) => seen.push(c.length), on_done: (all) => { done_a = all; } });
    big.request('/d', { on_chunk() { }, on_done: (all) => { done_b = all; } }); // a second reader joins the same read
    while (done_a == null || done_b == null) { await tick(); }
    assert.strictEqual(opens, 1, 'one read serves both');
    assert.deepStrictEqual(seen, [10, 10, 10]);
    assert.strictEqual(done_a[0], 'n0');
    assert.ok(big.is_complete('/d'));

    let late = null;
    big.request('/d', { on_chunk() { }, on_done: (all) => { late = all; } });
    assert.strictEqual(late.length, 30, 'cached: answered at once');
    assert.strictEqual(opens, 1);
});

test('blacklist: entries hide their descendants, persist, and can be undone', () => {
    let saved = null;
    const store = { load: () => saved || [], save: (v) => { saved = JSON.parse(JSON.stringify(v)); } };
    const b = create_blacklist(store);
    assert.strictEqual(b.has('/a/b.png'), false);
    b.add('/a/b.png', 'image');
    b.add('/x/dir/', 'directory');
    assert.strictEqual(b.has('/a/b.png'), true);
    assert.strictEqual(b.has('/a/c.png'), false);
    assert.strictEqual(b.has('/x/dir/deep/er/1.png'), true);
    assert.strictEqual(b.has('/x/dir2/1.png'), false, 'prefix of a name is not an ancestor');
    assert.strictEqual(b.add('/a/b.png', 'image'), false);

    const again = create_blacklist(store); // a new session sees the same entries
    assert.strictEqual(again.list().length, 2);
    assert.strictEqual(again.remove('/x/dir'), true);
    assert.strictEqual(again.has('/x/dir/1.png'), false);
    assert.strictEqual(create_blacklist({ load: () => { throw new Error('corrupt'); }, save() { } }).list().length, 0);
});

test('sort memory: nearest remembered ancestor wins', () => {
    let saved = {};
    const m = create_sort_memory({ load: () => saved, save: (v) => { saved = { ...v }; } });
    assert.strictEqual(m.lookup('/g/a'), null);
    m.set('/g', 'M1');
    m.set('/g/special', 'M2');
    assert.strictEqual(m.lookup('/g/a/b'), 'M1');
    assert.strictEqual(m.lookup('/g/special/x'), 'M2');
    assert.strictEqual(m.owner('/g/a/b'), '/g');
    assert.strictEqual(m.forget('/g/special'), true);
    assert.strictEqual(m.lookup('/g/special/x'), 'M1');
    assert.strictEqual(m.lookup('/other'), null);
});

test('end indicator: a hold completes after the duration, a release cancels it', () => {
    const timers = [];
    let id = 0;
    const fake = {
        setTimeout: (fn, ms) => { timers.push({ id: ++id, fn, ms }); return id; },
        clearTimeout: (i) => { const k = timers.findIndex((t) => t.id === i); if (k >= 0) { timers.splice(k, 1); } },
    };
    const parent = new FakeEl('div');
    const preview = new FakeEl('div');
    const completed = [];
    const ind = create_end_indicator({ parent, preview, on_complete: (b) => completed.push(b), describe_action: () => 'wrap', timers: fake });

    ind.reached(false);
    assert.ok(preview.classList.contains('end_bump'));
    assert.ok(ind.is_holding());
    ind.reached(false); // key repeat: nothing restarts
    const hold = timers.find((t) => t.ms === 2000);
    assert.ok(hold, 'a 2 second hold timer');
    timers.splice(timers.indexOf(hold), 1);
    hold.fn();
    assert.deepStrictEqual(completed, [false]);
    assert.strictEqual(ind.is_holding(), false);

    ind.reached(true);
    ind.release();
    assert.strictEqual(timers.some((t) => t.ms === 2000), false, 'released: the hold timer is gone');
    assert.deepStrictEqual(completed, [false]);
});

test('after sorting the listing continues from where the reader was', () => {
    let handlers;
    const observers = [];
    const { li } = make_listing(0, {
        stream_children: (p, h) => { handlers = h; return () => { }; },
        sort_names: (p, names) => [...names].sort(),
        observe: (el, cb) => observers.push({ el, cb }),
        list_children: undefined,
    });
    li.children[0].fire('click');
    const container = li.querySelector('.child_container');

    const arrival = Array.from({ length: 600 }, (_, i) => `f${String((i * 7) % 600).padStart(3, '0')}`);
    handlers.on_chunk(arrival);
    // the reader scrolls down one step while the directory is still loading (arrival order)
    observers.filter((o) => container.children.includes(o.el)).pop().cb();
    const reading = entry_names(container)[0];
    assert.strictEqual(reading, arrival[100]);

    handlers.on_done(arrival);
    const sorted = [...arrival].sort();
    const names = entry_names(container);
    assert.strictEqual(names[0], reading, 'the entry the reader was at is still first in view');
    assert.deepStrictEqual(names, sorted.slice(sorted.indexOf(reading), sorted.indexOf(reading) + PAGE_SIZE).slice(0, names.length), 'and the rest follows in sorted order');

    // not scrolled yet: simply start at the top of the sorted listing
    const fresh = make_listing(0, { stream_children: (p, h) => { handlers = h; return () => { }; }, sort_names: (p, n) => [...n].sort(), list_children: undefined });
    fresh.li.children[0].fire('click');
    handlers.on_chunk(arrival);
    handlers.on_done(arrival);
    assert.strictEqual(entry_names(fresh.li.querySelector('.child_container'))[0], sorted[0]);
});

// ---- pausing reads nobody looks at ----

test('stream_directory can be paused and resumed', async () => {
    const names = Array.from({ length: 300 }, (_, i) => `n${i}`);
    const log = [];
    let done = null;
    const control = stream_directory(fake_opendir(names, log), '/d', { on_chunk() { }, on_done: (all) => { done = all; } }, { chunk_size: 50 });
    control.pause();
    for (let i = 0; i < 10; i++) { await tick(); }
    const read_while_paused = log.filter((x) => typeof (x) === 'number').length;
    assert.ok(read_while_paused < 300, 'a paused read does not run to the end');
    for (let i = 0; i < 10; i++) { await tick(); }
    assert.strictEqual(log.filter((x) => typeof (x) === 'number').length, read_while_paused, 'and reads nothing more');
    assert.strictEqual(done, null);

    control.resume();
    while (done == null) { await tick(); }
    assert.strictEqual(done.length, 300);

    // cancelling a paused read ends it
    const log2 = [];
    const paused = stream_directory(fake_opendir(names, log2), '/d', { on_chunk() { }, on_done() { } });
    paused.pause();
    await tick();
    paused();
    for (let i = 0; i < 5; i++) { await tick(); }
    assert.ok(log2.includes('closed'));
});

test('dirindex: only wanted directories keep reading; the others pause and are given up after the timeout', async () => {
    const names = Array.from({ length: 200 }, (_, i) => `n${i}`);
    const timers = [];
    let id = 0;
    const fake = {
        setTimeout: (fn, ms) => { timers.push({ id: ++id, fn, ms }); return id; },
        clearTimeout: (i) => { const k = timers.findIndex((t) => t.id === i); if (k >= 0) { timers.splice(k, 1); } },
    };
    const io = {
        opendir: async () => fake_opendir(names)(),
        opendir_sync: () => ({ readSync: () => null, closeSync() { } }),
        readdir_sync: () => names.slice(),
        mtime_of: () => 1,
    };
    const index = create_dirindex(io, { quick_limit: 1, chunk_size: 20, idle_timeout: 30000, timers: fake });

    const errors = [];
    let done_b = null;
    index.request('/a', { on_chunk() { }, on_done() { }, on_error: (e) => errors.push(e.message) });
    index.request('/b', { on_chunk() { }, on_done: (all) => { done_b = all; } });
    index.set_wanted(['/b']);
    assert.strictEqual(index.is_paused('/a'), true);
    assert.strictEqual(index.is_paused('/b'), false);
    while (done_b == null) { await tick(); }
    for (let i = 0; i < 5; i++) { await tick(); }
    assert.strictEqual(index.is_complete('/a'), false, 'the unwanted read did not finish');

    // coming back resumes it and cancels the countdown
    let done_a = null;
    index.request('/a', { on_chunk() { }, on_done: (all) => { done_a = all; } });
    assert.strictEqual(index.is_paused('/a'), false);
    assert.strictEqual(timers.some((t) => t.ms === 30000), false, 'idle timer cleared');
    while (done_a == null) { await tick(); }
    assert.strictEqual(done_a.length, 200);

    // not coming back: the read is given up after the timeout
    const names2 = names; // second directory
    index.request('/c', { on_chunk() { }, on_done() { }, on_error: (e) => errors.push(e.message) });
    index.set_wanted(['/b']);
    const timeout = timers.find((t) => t.ms === 30000);
    assert.ok(timeout, 'a countdown started when it paused');
    timeout.fn();
    assert.strictEqual(index.is_reading('/c'), false);
    assert.match(errors[errors.length - 1], /given up/);
    assert.strictEqual(names2.length, 200);
});

// ---- first image of a directory ----

const { create_first_image_finder } = require('../lib/first_image');

function finder_rig({ dirs, quick_dirs, blacklisted = [] }) {
    // dirs: { '/d': { entries: {name: type}, arrived: [names], reading: bool } }
    const opened = [];
    const timers = [];
    const requested = [];
    const index = {
        quick: (d) => (quick_dirs.includes(d) ? Object.keys(dirs[d].entries).sort() : null),
        partial: (d) => (dirs[d].reading ? dirs[d].arrived : null),
        is_reading: (d) => !!dirs[d].reading,
        request: (d) => { requested.push(d); dirs[d].reading = true; },
    };
    const finder = create_first_image_finder({
        dirindex: index,
        is_blacklisted: (p) => blacklisted.includes(p),
        sort: (infos, d) => (dirs[d].order ? dirs[d].order.map((n) => infos.find((i) => i.filename === n)).filter(Boolean) : infos),
        get_path_info: (p) => {
            const dir = p.slice(0, p.lastIndexOf('/'));
            const type = dirs[dir] && dirs[dir].entries[p.slice(dir.length + 1)];
            return type ? { type } : null;
        },
        join_path: (a) => a.join('/'),
        is_supported_image_file: (n) => n.endsWith('.png'),
        open: (p, root) => opened.push([p, root]),
        set_timer: (fn) => { timers.push(fn); return timers.length; },
        clear_timer: (id) => { timers[id - 1] = null; },
    });
    return { finder, opened, timers, requested, dirs };
}

test('first image: a small directory is sorted with the sorting method that applies there', () => {
    const r = finder_rig({
        quick_dirs: ['/d'],
        dirs: { '/d': { entries: { 'a.png': 'regular_file', 'b.png': 'regular_file', 'note.txt': 'regular_file' }, order: ['b.png', 'a.png', 'note.txt'] } },
    });
    assert.strictEqual(r.finder.open_first_image_in('/d', '/d'), true);
    assert.deepStrictEqual(r.opened, [['/d/b.png', '/d']]);
});

test('first image: goes into sub directories and skips blacklisted entries', () => {
    const r = finder_rig({
        quick_dirs: ['/d', '/d/sub'],
        blacklisted: ['/d/sub/1.png'],
        dirs: {
            '/d': { entries: { sub: 'directory', 'z.png': 'regular_file' }, order: ['sub', 'z.png'] },
            '/d/sub': { entries: { '1.png': 'regular_file', '2.png': 'regular_file' } },
        },
    });
    r.finder.open_first_image_in('/d', '/d');
    assert.deepStrictEqual(r.opened, [['/d/sub/2.png', '/d']]);
});

test('first image: a big directory uses what has arrived, and waits (without blocking) until something has', () => {
    const r = finder_rig({
        quick_dirs: [],
        dirs: { '/big': { entries: { 'q.png': 'regular_file', 'r.txt': 'regular_file' }, arrived: [], reading: false } },
    });
    assert.strictEqual(r.finder.open_first_image_in('/big', '/big'), false);
    assert.deepStrictEqual(r.requested, ['/big'], 'the read was started');
    assert.strictEqual(r.finder.is_waiting(), true);

    r.dirs['/big'].arrived.push('r.txt'); // only a non image so far
    r.timers[0]();
    assert.strictEqual(r.opened.length, 0);
    assert.strictEqual(r.finder.is_waiting(), true);

    r.dirs['/big'].arrived.push('q.png');
    r.timers[1]();
    assert.deepStrictEqual(r.opened, [['/big/q.png', '/big']]);
    assert.strictEqual(r.finder.is_waiting(), false);
    assert.deepStrictEqual(r.requested, ['/big'], 'the read was shared, not restarted');
});

test('first image: cancel ends the wait', () => {
    const r = finder_rig({ quick_dirs: [], dirs: { '/big': { entries: {}, arrived: [], reading: false } } });
    r.finder.open_first_image_in('/big', '/big');
    r.finder.cancel();
    assert.strictEqual(r.finder.is_waiting(), false);
    assert.strictEqual(r.timers[0], null);
});
