const { h, by_id } = require('./dom');

/**
 * Wire the popup panel declaratively:
 *   <input type="checkbox" data-state="some_flag">   <-> state.some_flag
 *   <button data-command="nav.next">                 ->  commands.execute('nav.next')
 * plus the sorting-method radios and the opacity slider.
 * Adding a new setting or button needs only HTML (and a command in index.js).
 *
 * @param {function(string)=} on_state_change called with the state key after a checkbox changed
 */
function bind_controls(state, commands, sorting_methods, on_state_change) {
    for (const el of document.querySelectorAll('[data-state]')) {
        const key = el.dataset.state;
        el.checked = !!state[key];
        el.addEventListener('change', () => {
            state[key] = el.checked;
            if (on_state_change) { on_state_change(key); }
        });
    }

    for (const el of document.querySelectorAll('[data-command]')) {
        const id = el.dataset.command;
        if (!commands.has(id)) {
            console.error(`no command named "${id}"`);
            continue;
        }
        el.addEventListener('click', () => commands.execute(id));
    }

    render_sorting_methods(state, sorting_methods);
    bind_opacity_slider();
}

function render_sorting_methods(state, sorting_methods) {
    const container = by_id('sorting_method_container');
    if (container == null) {
        return;
    }

    for (const method of sorting_methods) {
        const radio = h('input', {
            attrs: { type: 'radio', name: 'sorting_method_radio', id: method },
            props: { checked: state.sorting_method === method },
            on: { click() { state.sorting_method = method; } },
        });
        const label = h('label', { text: method, attrs: { for: method } });
        container.appendChild(h('div', {}, radio, label));
    }
}

function bind_opacity_slider() {
    const slider = by_id('popup_opacity_slider');
    const popup = by_id('popup_container');
    if (slider == null || popup == null) {
        return;
    }

    const apply = () => {
        const min = Number(slider.min);
        const opacity = (Number(slider.value) - min) / (Number(slider.max) - min);
        popup.style.background = `rgba(0,0,0,${opacity})`;
    };
    slider.addEventListener('input', apply);
    apply();
}

module.exports = { bind_controls };
