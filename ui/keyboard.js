const { event_to_chord, resolve_binding } = require('../lib/keybindings');

const TEXT_INPUT_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];

/**
 * keydown handler: key chord -> keymap -> command registry.
 * @param {object} state
 * @param {{execute: function}} commands
 * @param {function(): object[]} get_keymap  current keymap (so it can be reloaded)
 */
function create_key_handler(state, commands, get_keymap) {
    return function on_keydown(event) {
        const target = event.target;
        if (target && (TEXT_INPUT_TAGS.includes(target.tagName) || target.isContentEditable)) {
            return;
        }

        const chord = event_to_chord(event);
        const binding = chord && resolve_binding(get_keymap(), chord, state);
        if (binding == null) {
            return;
        }

        if (commands.execute(binding.command, ...binding.args)) {
            event.preventDefault();
        }
    };
}

module.exports = { create_key_handler };
