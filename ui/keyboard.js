const { event_to_chord, create_sequence_matcher } = require('../lib/keybindings');

const TEXT_INPUT_TAGS = ['INPUT', 'TEXTAREA', 'SELECT'];

/**
 * keydown handler: key chord -> keymap -> command registry.
 * @param {object} state
 * @param {{execute: function}} commands
 * @param {function(): object[]} get_keymap  current keymap (so it can be reloaded)
 */
function create_key_handler(state, commands, get_keymap) {
    const matcher = create_sequence_matcher(get_keymap, state);

    return function on_keydown(event) {
        const target = event.target;
        if (target && (TEXT_INPUT_TAGS.includes(target.tagName) || target.isContentEditable)) {
            return;
        }

        const chord = event_to_chord(event);
        if (chord == null) {
            return; // a lone modifier does not break a pending sequence
        }

        const { binding, pending } = matcher.feed(chord);
        if (pending) {
            event.preventDefault();
            return;
        }
        if (binding == null) {
            return;
        }

        if (commands.execute(binding.command, ...binding.args)) {
            event.preventDefault();
        }
    };
}

module.exports = { create_key_handler };
