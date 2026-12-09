const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create_command_registry, run_locked } = require('../lib/commands');
const kb = require('../lib/keybindings');
const { get_profile, get_profile_name } = require('../lib/profiles');
const { create_key_handler } = require('../ui/keyboard');

test('run_locked blocks re-entrancy and always unlocks', () => {
    const state = {};
    assert.strictEqual(run_locked(state, () => run_locked(state, () => true)), false);
    assert.strictEqual(run_locked(state, () => { throw new Error('boom'); }), false);
    assert.strictEqual(state.change_image_lock, false);
    assert.strictEqual(run_locked(state, () => true), true);
});

test('command registry', () => {
    const state = {};
    const reg = create_command_registry(state);
    const seen = [];
    reg.register('a', { run: (...args) => { seen.push(args); return true; } });
    reg.register('nested', { locked: true, run: () => reg.execute('inner') });
    reg.register('inner', { locked: true, run: () => true });
    reg.register('throws', { run: () => { throw new Error('x'); } });

    assert.throws(() => reg.register('a', { run() { } }), /already registered/);
    assert.strictEqual(reg.execute('a', 1, 2), true);
    assert.deepStrictEqual(seen, [[1, 2]]);
    assert.strictEqual(reg.execute('missing'), false);
    assert.strictEqual(reg.execute('throws'), false);
    assert.strictEqual(reg.execute('nested'), false, 'locked command cannot start another locked command');
    assert.strictEqual(state.change_image_lock, false);
    assert.strictEqual(reg.has('a'), true);
});

test('chord normalisation', () => {
    assert.strictEqual(kb.normalize_chord('Ctrl+Shift+ArrowRight'), 'ctrl+shift+right');
    assert.strictEqual(kb.normalize_chord('shift+ctrl+X'), 'ctrl+shift+x');
    assert.strictEqual(kb.normalize_chord('cmd+n'), 'meta+n');
    assert.strictEqual(kb.normalize_chord('ctrl++'), 'ctrl++');
    assert.strictEqual(kb.normalize_chord('bogus+n'), null);
    assert.strictEqual(kb.normalize_chord(''), null);
    assert.strictEqual(kb.normalize_chord(5), null);
    assert.strictEqual(kb.event_to_chord({ key: 'ArrowLeft', ctrlKey: true }), 'ctrl+left');
    assert.strictEqual(kb.event_to_chord({ key: ' ' }), 'space');
    assert.strictEqual(kb.event_to_chord({ key: 'Shift', shiftKey: true }), null);
});

test('when expressions', () => {
    const s = { a: true, b: false };
    assert.strictEqual(kb.evaluate_when(undefined, s), true);
    assert.strictEqual(kb.evaluate_when('a', s), true);
    assert.strictEqual(kb.evaluate_when('b', s), false);
    assert.strictEqual(kb.evaluate_when('!b', s), true);
    assert.strictEqual(kb.evaluate_when('a && !b', s), true);
    assert.strictEqual(kb.evaluate_when('a && b', s), false);
    assert.strictEqual(kb.evaluate_when('b || a', s), true);
});

test('keymap: defaults, override, removal, when, errors', () => {
    const defaults = [{ key: 'n', command: 'popup.toggle' }, { key: 'right', command: 'nav.next' }];
    const user = [
        { key: 'n', command: 'my.cmd' },                              // overrides default
        { key: 'right', command: '-nav.next' },                       // removes default
        { key: 'space', command: 'nav.next', when: '!double_page' },
        { key: 'space', command: 'nav.next_force', args: [1], when: 'double_page' },
        { key: 'nope+x', command: 'a' },                               // invalid
        { command: 'a' },                                             // invalid
    ];
    const { keymap, errors } = kb.build_keymap(defaults, user);
    assert.strictEqual(errors.length, 2);
    assert.strictEqual(kb.resolve_binding(keymap, 'n', {}).command, 'my.cmd');
    assert.strictEqual(kb.resolve_binding(keymap, 'right', {}), null);
    assert.strictEqual(kb.resolve_binding(keymap, 'space', { double_page: false }).command, 'nav.next');
    const b = kb.resolve_binding(keymap, 'space', { double_page: true });
    assert.strictEqual(b.command, 'nav.next_force');
    assert.deepStrictEqual(b.args, [1]);
    assert.strictEqual(kb.resolve_binding(keymap, 'x', {}), null);
});

test('every default keybinding is valid and unique', () => {
    const { keymap, errors } = kb.build_keymap(kb.DEFAULT_KEYBINDINGS, []);
    assert.deepStrictEqual(errors, []);
    assert.strictEqual(new Set(keymap.map((e) => e.chord)).size, keymap.length);
});

test('keybindings text file: parsing, writing, loading, and one-time conversion of the old json', () => {
    const text = `# my bindings
    space           nav.next
    d               -view.double_page.toggle
    shift+enter o   sort.remember    !double_page    directory 3 true
    ctrl++   zoom.in
    `;
    const parsed = kb.parse_keybindings_text(text);
    assert.deepStrictEqual(parsed.map((b) => b.command), ['nav.next', '-view.double_page.toggle', 'sort.remember', 'zoom.in']);
    assert.strictEqual(parsed[2].key, 'shift+enter o', 'single spaces stay inside the key (a sequence)');
    assert.strictEqual(parsed[2].when, '!double_page');
    assert.deepStrictEqual(parsed[2].args, ['directory', 3, true]);
    assert.strictEqual(parsed[0].when, undefined);
    assert.deepStrictEqual(kb.parse_keybindings_text(kb.format_keybindings_text(parsed)), parsed, 'round trip');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-'));
    const file = path.join(dir, 'keybindings.txt');
    assert.deepStrictEqual(kb.load_user_keybindings(file), { bindings: [], errors: [] });
    fs.writeFileSync(file, text);
    assert.strictEqual(kb.load_user_keybindings(file).bindings.length, 4);

    // an old VSCode style json is converted once
    fs.rmSync(file);
    const legacy = path.join(dir, 'keybindings.json');
    fs.writeFileSync(legacy, `// old
    [ { "key": "x", "command": "a", "when": "!double_page", "args": [1] }, { "key": "y", "command": "b//c" }, ]`);
    const loaded = kb.load_user_keybindings(file);
    assert.deepStrictEqual(loaded.bindings.map((b) => [b.key, b.command, b.when, b.args]), [['x', 'a', '!double_page', [1]], ['y', 'b//c', undefined, []]]);
    assert.ok(fs.existsSync(file) && fs.existsSync(legacy + '.bak') && !fs.existsSync(legacy));

    fs.writeFileSync(legacy, '{"not":"array"}');
    fs.rmSync(file);
    assert.match(kb.load_user_keybindings(file).errors[0], /array/);
    fs.rmSync(dir, { recursive: true });
});

test('key handler resolves chords to commands and skips text inputs', () => {
    const state = { double_page: false };
    const calls = [];
    const reg = create_command_registry(state);
    reg.register('nav.next', { run: (...a) => { calls.push(['next', ...a]); return true; } });
    reg.register('noop', { run: () => false });
    const { keymap } = kb.build_keymap([
        { key: 'right', command: 'nav.next', args: [3] },
        { key: 'x', command: 'noop' },
    ], []);
    const on_key = create_key_handler(state, reg, () => keymap);
    const press = (extra) => { const ev = { target: { tagName: 'BODY' }, preventDefault() { ev.prevented = true; }, ...extra }; on_key(ev); return ev; };

    assert.strictEqual(press({ key: 'ArrowRight' }).prevented, true);
    assert.deepStrictEqual(calls, [['next', 3]]);
    assert.strictEqual(press({ key: 'x' }).prevented, undefined, 'unhandled command does not prevent default');
    assert.strictEqual(press({ key: 'ArrowRight', ctrlKey: true }).prevented, undefined, 'exact modifiers required');
    assert.strictEqual(press({ key: 'ArrowRight', target: { tagName: 'INPUT' } }).prevented, undefined);
    assert.strictEqual(calls.length, 1);
});

test('profiles', () => {
    assert.strictEqual(get_profile_name(['electron', '.', '--profile=pixiv'], {}), 'pixiv');
    assert.strictEqual(get_profile_name([], { VIEWER_PROFILE: 'pixiv' }), 'pixiv');
    assert.strictEqual(get_profile_name(['--profile=bogus'], {}), 'default');
    assert.strictEqual(get_profile(null).name, 'default');
    assert.strictEqual(get_profile('pixiv').web_security, false);
});
