// Exercises the ui/ modules against a minimal fake DOM (no browser or Electron needed).
const test = require('node:test');
const assert = require('node:assert');

const { FakeEl } = require('./fake_dom');

const byId = {};
const withData = [];
global.window = { location: { search: '' } };
global.document = {
    createElement: (t) => new FakeEl(t),
    getElementById: (id) => byId[id] || null,
    getElementsByClassName: () => [],
    querySelectorAll: (sel) => withData.filter((e) => e.matches(sel)),
    title: '',
};

const { h, clear } = require('../ui/dom');
const { create_viewer } = require('../ui/viewer');
const { create_listing } = require('../ui/listing');
const { bind_controls } = require('../ui/controls');
const { create_command_registry } = require('../lib/commands');

test('h builds elements', () => {
    let clicked = 0;
    const child = h('span', { text: 'x' });
    const el = h('div', { class: 'a b', attrs: { id: 'q' }, on: { click: () => clicked++ } }, child);
    assert.ok(el.classList.contains('a') && el.classList.contains('b'));
    assert.strictEqual(el.attrs.id, 'q');
    el.fire('click');
    assert.strictEqual(clicked, 1);
    assert.strictEqual(clear(el).children.length, 0);
});

test('bind_controls: data-state, data-action, radios', () => {
    const mkEl = (tag, data) => { const e = new FakeEl(tag); e.dataset = data; e.matches = (sel) => sel === (data.state ? '[data-state]' : '[data-command]'); withData.push(e); return e; };
    const cb = mkEl('input', { state: 'loop' });
    const btn = mkEl('button', { command: 'go' });
    byId.sorting_method_container = new FakeEl('div');
    const state = { loop: true, sorting_method: 'B' };
    let went = 0;
    const changed = [];
    const commands = create_command_registry(state);
    commands.register('go', { run: () => { went++; return true; } });
    bind_controls(state, commands, ['A', 'B'], (key) => changed.push(key));

    assert.strictEqual(cb.checked, true);
    cb.checked = false; cb.fire('change');
    assert.strictEqual(state.loop, false);
    assert.deepStrictEqual(changed, ['loop']);
    btn.fire('click');
    assert.strictEqual(went, 1);

    const radios = byId.sorting_method_container.children.map((d) => d.children[0]);
    assert.deepStrictEqual(radios.map((r) => r.checked), [false, true]);
    radios[0].fire('click');
    assert.strictEqual(state.sorting_method, 'A');
});

test('listing expands, collapses and opens images', () => {
    const opened = [];
    const first_opened = [];
    const tree = { '/r': ['a.png', 'sub'], '/r/sub': [] };
    const listing = create_listing({
        get_path_info: (p) => ({ type: tree[p] ? 'directory' : 'regular_file' }),
        list_children: (p) => tree[p],
        join_path: (a) => a.join('/'),
        get_filename: (p) => p.split('/').pop(),
        is_supported_image_file: (n) => n.endsWith('.png'),
        resolve: (p) => p,
        parent_of: () => '/',
        open_first_image: (p, root) => first_opened.push([p, root]),
        open_image: (i) => opened.push(i),
    });

    const [li] = listing.render_entries([{ display_name: '/r', filepath: '/r', gallery_root: '/r' }]);
    const name = li.children[0];
    name.fire('click');
    assert.ok(name.classList.contains('expanded'));
    const container = li.querySelector('.child_container');
    assert.strictEqual(container.children.length, 2);

    container.children[0].children[0].fire('click'); // a.png
    assert.deepStrictEqual(opened, [{ filepath: '/r/a.png', parent: '/r', gallery_root: '/r' }]);

    container.children[1].children[0].fire('click'); // empty dir: no expand
    assert.ok(!container.children[1].children[0].classList.contains('expanded'));

    name.fire('click'); // collapse
    assert.ok(!name.classList.contains('expanded'));
    assert.strictEqual(container.children.length, 0);

    name.fire('click', { shiftKey: true }); // shift+click: the first image, no expanding
    assert.deepStrictEqual(first_opened, [['/r', '/r']]);
    assert.ok(!name.classList.contains('expanded'));
    name.fire('click', { ctrlKey: true }); // ctrl does nothing special any more
    assert.strictEqual(first_opened.length, 1);
    assert.ok(name.classList.contains('expanded'));
});

test('viewer renders single image and manga/normal spreads', () => {
    byId.preview_view = new FakeEl('div');
    const state = { double_page_manga_mode: true, invert_image_color: false };
    const viewer = create_viewer(state, { execute: () => true });
    const f1 = { filepath: '/p/1.png', parent: '/p', gallery_root: '/p' };
    const f2 = { filepath: '/p/2.png', parent: '/p', gallery_root: '/p' };
    const src = (img) => img.src.split('/').pop();

    viewer.show_image(f1);
    assert.strictEqual(byId.preview_view.children.length, 1);
    assert.strictEqual(src(byId.preview_view.children[0]), '1.png');
    assert.strictEqual(state.showing_image_absolute_path, '/p/1.png');

    // manga: page 1 (anchor) on the right
    viewer.show_double_image(f1, f2);
    let spread = byId.preview_view.children[0];
    assert.ok(spread.classList.contains('double_page'));
    assert.deepStrictEqual(spread.children.map(src), ['2.png', '1.png']);
    assert.strictEqual(state.showing_image_absolute_path, '/p/1.png');
    assert.strictEqual(state.double_page_file_info2, f2);

    state.double_page_manga_mode = false;
    viewer.show_double_image(f1, f2);
    spread = byId.preview_view.children[0];
    assert.deepStrictEqual(spread.children.map(src), ['1.png', '2.png']);

    // no second page -> falls back to a single image and clears the pair
    viewer.show_double_image(f2, null);
    assert.strictEqual(byId.preview_view.children[0].classList.contains('double_page'), false);
    assert.strictEqual(state.double_page_file_info1, null);
});

test('viewer mouse and wheel go through commands', () => {
    byId.preview_view = new FakeEl('div');
    const executed = [];
    const viewer = create_viewer({}, { execute: (id) => { executed.push(id); return true; } });
    byId.preview_view.fire('wheel', { deltaY: 5 });
    byId.preview_view.fire('wheel', { deltaY: -5 });
    viewer.show_image({ filepath: '/p/1.png' });
    const img = byId.preview_view.children[0];
    img.fire('mousedown', { button: 0 });
    img.fire('mousedown', { button: 2 });
    img.fire('mousedown', { button: 1 });
    assert.deepStrictEqual(executed, ['nav.next', 'nav.previous', 'nav.next', 'nav.previous']);
});
