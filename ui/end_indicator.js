const { h } = require('./dom');

const HOLD_MS = 2000;
const BUMP_MS = 350;
const MESSAGE_MS = 1500;

/**
 * Feedback for reaching the end of a directory: the image bumps, a label appears and a bar fills for
 * HOLD_MS. Keeping the key or mouse button down for that long calls `on_complete(backward)`; releasing it cancels.
 *
 * @param {object} p
 * @param {HTMLElement} p.parent    where the overlay goes
 * @param {HTMLElement} p.preview   the image area that bumps
 * @param {function(boolean): void} p.on_complete
 * @param {function(): string} p.describe_action  e.g. "go back to the first image"
 * @param {{setTimeout, clearTimeout}} [p.timers]
 */
function create_end_indicator({ parent, preview, on_complete, describe_action, duration = HOLD_MS, timers }) {
    const { setTimeout: set_timer, clearTimeout: clear_timer } = timers || { setTimeout, clearTimeout };

    const label = h('div', { class: 'end_label ui_text' });
    const fill = h('div', { class: 'end_fill' });
    fill.style.animationDuration = `${duration}ms`;
    const overlay = h('div', { class: 'end_indicator hidden' }, label, h('div', { class: 'end_bar' }, fill));
    parent.appendChild(overlay);

    let hold_timer = null;
    let hide_timer = null;
    let bump_timer = null;
    let holding = null; // { backward } while the bar is filling

    function cancel_timers() {
        [hold_timer, hide_timer].forEach((t) => t != null && clear_timer(t));
        hold_timer = hide_timer = null;
    }

    function hide() {
        cancel_timers();
        holding = null;
        overlay.classList.add('hidden');
        overlay.classList.remove('filling');
    }

    function bump() {
        if (bump_timer != null) { clear_timer(bump_timer); }
        preview.classList.remove('end_bump');
        preview.classList.add('end_bump');
        bump_timer = set_timer(() => { bump_timer = null; preview.classList.remove('end_bump'); }, BUMP_MS);
    }

    return {
        /** A navigation step could not move: the end was reached. Key repeats call this again and change nothing. */
        reached(backward, holdable = true) {
            if (holding != null && holding.backward === backward) {
                return;
            }

            cancel_timers();
            bump();
            if (!holdable) {
                // e.g. the mouse wheel: there is nothing to hold, only feedback
                holding = null;
                label.textContent = `${backward ? 'Start' : 'End'} reached`;
                overlay.classList.remove('hidden', 'filling');
                hide_timer = set_timer(hide, MESSAGE_MS);
                return;
            }

            holding = { backward };
            label.textContent = `${backward ? 'Start' : 'End'} reached – keep holding to ${describe_action(backward)}`;
            overlay.classList.remove('hidden', 'filling');
            void overlay.offsetWidth; // restart the css animation
            overlay.classList.add('filling');
            hold_timer = set_timer(() => {
                hold_timer = null;
                hide();
                on_complete(backward);
            }, duration);
            // a tap (key released before the bar fills) hides it via release()
            hide_timer = set_timer(() => { if (hold_timer == null) { hide(); } }, duration + 500);
        },

        /** The key was released: cancel a hold in progress, leave a short hint on screen. */
        release() {
            if (holding == null) { return; }
            cancel_timers();
            holding = null;
            overlay.classList.remove('filling');
            hide_timer = set_timer(hide, MESSAGE_MS / 2);
        },

        /** Navigation moved normally: forget the end. */
        clear: hide,

        message(text, ms = MESSAGE_MS) {
            cancel_timers();
            holding = null;
            label.textContent = text;
            overlay.classList.remove('hidden', 'filling');
            hide_timer = set_timer(hide, ms);
        },

        is_holding: () => holding != null,
    };
}

module.exports = { create_end_indicator, HOLD_MS };
