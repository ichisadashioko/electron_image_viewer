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
        first_image_in: () => null,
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
        remote: {
            BrowserWindow: class {
                constructor() { opened.push(this); }
                on() { } once() { }
                loadFile(file, options) { this.file = file; this.query = options && options.query; }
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
    return { app: mod.exports, byId, opened, document: global.document };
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
        const query = first.opened[0].query;
        assert.strictEqual(query.profile, 'default');
        assert.ok(query.state, 'the state travels in the URL');

        // the new window starts from that URL
        const second = load_app('?state=' + encodeURIComponent(query.state));
        assert.strictEqual(second.app.state.double_page, true);
        assert.strictEqual(second.app.state.invert_image_color, true);
        assert.strictEqual(second.app.state.sorting_method, 'SORTING_METHOD_BY_INT_GROUPS');
        assert.strictEqual(second.byId.skip_count_input.value, '3');
        assert.deepStrictEqual(second.app.GLOBAL_LISTING_LOCATION_ARRAY, [gallery]);
        assert.strictEqual(second.app.state.showing_image_absolute_path, gallery + '/2.png');
        assert.deepStrictEqual(shown(second), ['3.png', '2.png'], 'shows the same spread');

        // a garbage state is ignored, the window just starts empty
        const broken = load_app('?state=%7Boops');
        assert.strictEqual(broken.app.state.showing_image_absolute_path, null);
        assert.strictEqual(broken.byId.preview_view.children.length, 0);
    } finally {
        process.chdir(cwd);
        fs.rmSync(tmp, { recursive: true });
    }
});
