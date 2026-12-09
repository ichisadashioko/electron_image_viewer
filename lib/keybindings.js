const fs = require('fs');

// VSCode-style keybindings, kept in a plain text file (user_data/keybindings.txt).
//   key<TAB>command<TAB>when<TAB>args     e.g.   ctrl+n   window.new   !double_page
// (the examples below use the same fields as objects)
//   [{ "key": "ctrl+n", "command": "window.new", "when": "!double_page", "args": [] }]
// User entries are appended after the defaults and the LAST matching entry wins.
// A command starting with "-" removes earlier entries with the same key and command.

const DEFAULT_KEYBINDINGS = [
    { key: 'ctrl+n', command: 'window.new' },
    { key: 'n', command: 'popup.toggle' },
    { key: 'right', command: 'nav.next' },
    { key: 'left', command: 'nav.previous' },
    { key: 'shift+right', command: 'nav.next_force' },
    { key: 'shift+left', command: 'nav.previous_force' },
    { key: 'shift+down', command: 'nav.next_directory' },
    { key: 'shift+up', command: 'nav.previous_directory' },
    { key: 'shift+home', command: 'nav.first' },
    { key: 'shift+end', command: 'nav.last' },
    { key: 'shift+delete', command: 'image.blacklist' },
    { key: 'shift+enter delete', command: 'directory.blacklist' },
    { key: 'b', command: 'blacklist.manager.toggle' },
    { key: 'e', command: 'nav.end_action.toggle' },
    { key: 'escape', command: 'blacklist.manager.close', when: 'blacklist_manager_open' },
    { key: 'shift+c', command: 'path.copy_image' },
    { key: 'shift+enter c', command: 'path.copy_parent' },
    { key: 'shift+o', command: 'sort.remember', args: ['directory'] },
    { key: 'shift+enter o', command: 'sort.remember', args: ['gallery'] },
    // a sequence: press shift+enter, release, then the arrow (like vscode chords)
    { key: 'shift+enter left', command: 'nav.history_back' },
    { key: 'shift+enter right', command: 'nav.history_forward' },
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

/**
 * "Ctrl+Shift+ArrowRight" -> "ctrl+shift+right". Returns null for an invalid chord.
 * A sequence of chords separated by spaces ("shift+enter left") is normalised per chord.
 */
function normalize_chord(chord_str) {
    if (typeof (chord_str) !== 'string' || chord_str.trim().length === 0) {
        return null;
    }

    const steps = chord_str.trim().split(/\s+/);
    if (steps.length > 1) {
        const normalized = steps.map(normalize_single_chord);
        return normalized.includes(null) ? null : normalized.join(' ');
    }
    return normalize_single_chord(steps[0]);
}

function normalize_single_chord(chord_str) {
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

/**
 * Feeds key chords one at a time and resolves multi-step sequences ("shift+enter left").
 * `feed(chord)` -> { binding } when a binding fired, { pending: true } while a longer sequence is
 * still possible, {} when nothing matches. A chord that breaks a pending sequence is retried alone.
 */
function create_sequence_matcher(get_keymap, state) {
    let pending = [];

    function has_longer(prefix) {
        return get_keymap().some((entry) => entry.chord.startsWith(prefix + ' ') && evaluate_when(entry.when, state));
    }

    function feed(chord) {
        const sequence = pending.concat(chord).join(' ');
        const binding = resolve_binding(get_keymap(), sequence, state);
        if (binding != null) {
            pending = [];
            return { binding };
        }
        if (has_longer(sequence)) {
            pending = pending.concat(chord);
            return { pending: true };
        }
        if (pending.length > 0) {
            pending = [];
            return feed(chord);
        }
        return {};
    }

    return { feed, reset: () => { pending = []; }, is_pending: () => pending.length > 0 };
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

const { parse_table, format_table } = require('./table_text');

const KEYBINDINGS_HEADER = [
    'keybindings: one binding per line, columns separated by a tab or two or more spaces',
    'key                 command                       when (optional, - for none)    args (optional, separated by spaces)',
    'a key may be a sequence with single spaces, e.g.  shift+enter left',
    'user entries come after the defaults and the last match wins;',
    'a command starting with "-" removes the default binding of that key and command, e.g.  d   -view.double_page.toggle',
];

function parse_arg(token) {
    if (/^-?\d+(\.\d+)?$/.test(token)) { return Number(token); }
    if (token === 'true') { return true; }
    if (token === 'false') { return false; }
    return token;
}

/** keybindings text -> binding objects `{key, command, when?, args}` */
function parse_keybindings_text(text) {
    return parse_table(text, 4).map(([key, command, when, args]) => ({
        key,
        command,
        when: when == null || when === '-' ? undefined : when,
        args: args ? args.split(/\s+/).map(parse_arg) : [],
    }));
}

function format_keybindings_text(bindings) {
    const rows = bindings.map((b) => {
        const row = [String(b.key), String(b.command)];
        const args = Array.isArray(b.args) ? b.args : [];
        if (b.when || args.length > 0) { row.push(b.when || '-'); }
        if (args.length > 0) { row.push(args.join(' ')); }
        return row;
    });
    return format_table(rows, KEYBINDINGS_HEADER);
}

/**
 * Load `user_data/keybindings.txt`. A missing file is not an error. An old `keybindings.json`
 * (VSCode style) next to it is converted once: the text file is written and the json kept as `.bak`.
 * @returns {{bindings: object[], errors: string[]}}
 */
function load_user_keybindings(filepath) {
    const legacy = filepath.replace(/\.[^./\\]+$/, '.json');
    try {
        if (!fs.existsSync(filepath) && legacy !== filepath && fs.existsSync(legacy)) {
            const parsed = parse_jsonc(fs.readFileSync(legacy, 'utf8'));
            if (!Array.isArray(parsed)) {
                return { bindings: [], errors: [`${legacy}: expected a JSON array`] };
            }
            fs.writeFileSync(filepath, format_keybindings_text(parsed));
            fs.renameSync(legacy, legacy + '.bak');
        }

        if (!fs.existsSync(filepath)) {
            return { bindings: [], errors: [] };
        }
        return { bindings: parse_keybindings_text(fs.readFileSync(filepath, 'utf8')), errors: [] };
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
    create_sequence_matcher,
    parse_jsonc,
    load_user_keybindings,
    parse_keybindings_text,
    format_keybindings_text,
};
