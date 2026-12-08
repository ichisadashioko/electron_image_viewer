const fs = require('fs');

// VSCode-style keybindings.
//   [{ "key": "ctrl+n", "command": "window.new", "when": "!double_page", "args": [] }]
// User entries are appended after the defaults and the LAST matching entry wins.
// A command starting with "-" removes earlier entries with the same key and command.

const DEFAULT_KEYBINDINGS = [
    { key: 'ctrl+n', command: 'window.new' },
    { key: 'n', command: 'popup.toggle' },
    { key: 'right', command: 'nav.next' },
    { key: 'left', command: 'nav.previous' },
    { key: 'ctrl+right', command: 'nav.next_force' },
    { key: 'ctrl+left', command: 'nav.previous_force' },
    { key: 'down', command: 'nav.next_directory' },
    { key: 'up', command: 'nav.previous_directory' },
    { key: 'f', command: 'view.fullscreen.toggle' },
    { key: 'i', command: 'view.invert.toggle' },
    { key: 'd', command: 'view.double_page.toggle' },
    { key: 'm', command: 'view.double_page.manga_mode.toggle' },
];

const MODIFIER_ORDER = ['ctrl', 'shift', 'alt', 'meta'];
const MODIFIER_ALIASES = { control: 'ctrl', cmd: 'meta', command: 'meta', win: 'meta', super: 'meta', option: 'alt' };
const KEY_ALIASES = {
    arrowright: 'right', arrowleft: 'left', arrowup: 'up', arrowdown: 'down',
    ' ': 'space', esc: 'escape', plus: '+', return: 'enter',
};

function normalize_key_name(name) {
    const lower = name.toLowerCase();
    return KEY_ALIASES[lower] || lower;
}

/** "Ctrl+Shift+ArrowRight" -> "ctrl+shift+right". Returns null for an invalid chord. */
function normalize_chord(chord_str) {
    if (typeof (chord_str) !== 'string' || chord_str.trim().length === 0) {
        return null;
    }

    // the key itself may be "+", e.g. "ctrl++"
    const parts = chord_str.trim().replace(/\+\+$/, '+plus').split('+');
    const key = normalize_key_name(parts.pop().trim());
    const modifiers = new Set();
    for (const part of parts) {
        const lower = part.trim().toLowerCase();
        const modifier = MODIFIER_ALIASES[lower] || lower;
        if (!MODIFIER_ORDER.includes(modifier)) {
            return null;
        }
        modifiers.add(modifier);
    }

    if (key.length === 0) {
        return null;
    }
    return MODIFIER_ORDER.filter((m) => modifiers.has(m)).concat(key).join('+');
}

/** KeyboardEvent -> normalized chord (modifier-only presses return null). */
function event_to_chord(event) {
    const key = normalize_key_name(event.key || '');
    if (['control', 'shift', 'alt', 'meta', ''].includes(key)) {
        return null;
    }

    const modifiers = [];
    if (event.ctrlKey) { modifiers.push('ctrl'); }
    if (event.shiftKey) { modifiers.push('shift'); }
    if (event.altKey) { modifiers.push('alt'); }
    if (event.metaKey) { modifiers.push('meta'); }
    return modifiers.concat(key).join('+');
}

/**
 * Evaluate a tiny `when` expression against state: `flag`, `!flag`, joined by `&&` / `||`
 * (`&&` binds tighter). An empty/missing expression is true.
 */
function evaluate_when(expression, state) {
    if (expression == null || String(expression).trim() === '') {
        return true;
    }

    return String(expression).split('||').some((conjunction) => {
        return conjunction.split('&&').every((term) => {
            const t = term.trim();
            return t.startsWith('!') ? !state[t.slice(1).trim()] : !!state[t];
        });
    });
}

/**
 * @returns {{keymap: {chord, command, args, when}[], errors: string[]}}
 */
function build_keymap(default_bindings, user_bindings) {
    const errors = [];
    let keymap = [];

    const add = (binding, source) => {
        const chord = normalize_chord(binding && binding.key);
        if (chord == null || typeof (binding.command) !== 'string' || binding.command.length === 0) {
            errors.push(`${source}: invalid keybinding ${JSON.stringify(binding)}`);
            return;
        }

        if (binding.command.startsWith('-')) {
            const removed = binding.command.slice(1);
            keymap = keymap.filter((entry) => !(entry.chord === chord && entry.command === removed));
            return;
        }

        keymap.push({
            chord,
            command: binding.command,
            args: Array.isArray(binding.args) ? binding.args : [],
            when: binding.when,
        });
    };

    default_bindings.forEach((b) => add(b, 'default'));
    (user_bindings || []).forEach((b) => add(b, 'user'));
    return { keymap, errors };
}

/** The last entry bound to `chord` whose `when` holds, or null. */
function resolve_binding(keymap, chord, state) {
    for (let i = keymap.length - 1; i >= 0; i--) {
        if (keymap[i].chord === chord && evaluate_when(keymap[i].when, state)) {
            return keymap[i];
        }
    }
    return null;
}

/** Parse JSON with comments and trailing commas (like VSCode's keybindings.json). */
function parse_jsonc(text) {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (j < text.length && text[j] !== '"') {
                j += text[j] === '\\' ? 2 : 1;
            }
            out += text.slice(i, j + 1);
            i = j + 1;
        } else if (c === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') { i++; }
        } else if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end === -1 ? text.length : end + 2;
        } else {
            out += c;
            i++;
        }
    }
    return JSON.parse(out.replace(/,(\s*[\]}])/g, '$1'));
}

/** @returns {{bindings: object[], errors: string[]}} a missing file is not an error */
function load_user_keybindings(filepath) {
    if (!fs.existsSync(filepath)) {
        return { bindings: [], errors: [] };
    }

    try {
        const parsed = parse_jsonc(fs.readFileSync(filepath, 'utf8'));
        if (!Array.isArray(parsed)) {
            return { bindings: [], errors: [`${filepath}: expected a JSON array`] };
        }
        return { bindings: parsed, errors: [] };
    } catch (error) {
        return { bindings: [], errors: [`${filepath}: ${error.message}`] };
    }
}

module.exports = {
    DEFAULT_KEYBINDINGS,
    normalize_chord,
    event_to_chord,
    evaluate_when,
    build_keymap,
    resolve_binding,
    parse_jsonc,
    load_user_keybindings,
};
