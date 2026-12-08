/**
 * Run `fn` unless another navigation is in progress (state.change_image_lock).
 * Returns fn's result, or false when locked or on error.
 */
function run_locked(state, fn) {
    if (state.change_image_lock) {
        console.log('next image lock is on');
        return false;
    }

    state.change_image_lock = true;
    try {
        return fn();
    } catch (error) {
        console.log(error);
        return false;
    } finally {
        state.change_image_lock = false;
    }
}

/**
 * The single place where every user-triggerable action is defined.
 * Keyboard shortcuts, toolbar buttons (data-command) and mouse input all go through `execute`.
 *
 * A command: { title, run(...args) -> truthy when handled, locked? }
 *   locked: serialise with other navigation commands (see run_locked)
 */
function create_command_registry(state) {
    const commands = new Map();

    function register(id, definition) {
        if (commands.has(id)) {
            throw new Error(`command "${id}" is already registered`);
        }
        commands.set(id, definition);
    }

    /** @returns {boolean} true when the command ran and reports it handled the input */
    function execute(id, ...args) {
        const command = commands.get(id);
        if (command == null) {
            console.error(`unknown command "${id}"`);
            return false;
        }

        const run = () => command.run(...args);
        try {
            return !!(command.locked ? run_locked(state, run) : run());
        } catch (error) {
            console.error(error);
            return false;
        }
    }

    return {
        register,
        execute,
        has: (id) => commands.has(id),
        list: () => [...commands.entries()].map(([id, c]) => ({ id, title: c.title })),
    };
}

module.exports = { create_command_registry, run_locked };
