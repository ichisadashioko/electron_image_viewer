/**
 * Hide the mouse cursor after it rested on `element` for `get_delay()` ms; show it again as
 * soon as it moves (or a button is pressed, or it leaves the element).
 *
 * @param {object} p
 * @param {HTMLElement} p.element
 * @param {function(): number} p.get_delay  ms; 0 or less disables hiding (read on every move)
 * @param {{setTimeout: function, clearTimeout: function}} [p.timers]
 */
function create_cursor_autohider({ element, get_delay, timers }) {
    const { setTimeout: set_timer, clearTimeout: clear_timer } = timers || { setTimeout, clearTimeout };
    let timer = null;
    let hidden = false;

    function set_hidden(value) {
        hidden = value;
        element.classList.toggle('cursor_hidden', value);
    }

    function cancel() {
        if (timer != null) {
            clear_timer(timer);
            timer = null;
        }
    }

    function on_activity() {
        cancel();
        if (hidden) {
            set_hidden(false);
        }

        const delay = get_delay();
        if (delay > 0) {
            timer = set_timer(() => {
                timer = null;
                set_hidden(true);
            }, delay);
        }
    }

    function on_leave() {
        cancel();
        set_hidden(false);
    }

    element.addEventListener('mousemove', on_activity);
    element.addEventListener('mousedown', on_activity);
    element.addEventListener('mouseleave', on_leave);

    return { is_hidden: () => hidden, on_activity, on_leave };
}

module.exports = { create_cursor_autohider };
