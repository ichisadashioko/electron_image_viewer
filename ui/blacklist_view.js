const { h, clear } = require('./dom');

/**
 * Manager screen: every blacklisted image and directory with a button to undo it.
 * @param {object} p
 * @param {HTMLElement} p.parent
 * @param {{list: function(): object[], remove: function(string): boolean}} p.blacklist
 * @param {function(string): void} [p.on_restore]
 */
function create_blacklist_view({ parent, blacklist, on_restore, on_close }) {
    const list = h('div', { class: 'blacklist_list' });
    const title = h('div', { class: 'blacklist_title ui_text' });
    const root = h('div', { class: 'blacklist_view hidden' },
        h('div', { class: 'blacklist_panel' },
            title,
            list,
            h('div', { class: 'blacklist_close ui_text', text: 'Close (Esc)', on: { click: () => close() } })));
    parent.appendChild(root);

    let open = false;

    function render() {
        const entries = blacklist.list().sort((a, b) => String(b.added).localeCompare(String(a.added)));
        title.textContent = `Blacklisted (${entries.length})`;
        clear(list);
        if (entries.length === 0) {
            list.appendChild(h('div', { class: 'ui_text blacklist_empty', text: 'Nothing is blacklisted.' }));
        }
        for (const entry of entries) {
            list.appendChild(h('div', { class: 'blacklist_row' },
                h('span', { class: 'blacklist_kind ui_text', text: entry.kind === 'directory' ? 'dir' : 'img' }),
                h('span', { class: 'blacklist_when ui_text', text: entry.added || '' }),
                h('span', { class: 'blacklist_path ui_text', text: entry.path }),
                h('span', {
                    class: 'blacklist_undo ui_text', text: 'Undo',
                    on: { click: () => { blacklist.remove(entry.path); render(); if (on_restore) { on_restore(entry.path); } } },
                })));
        }
    }

    function show() { open = true; render(); root.classList.remove('hidden'); }
    function close() { open = false; root.classList.add('hidden'); if (on_close) { on_close(); } }

    return { show, close, toggle: () => (open ? close() : show()), refresh: () => open && render(), is_open: () => open };
}

module.exports = { create_blacklist_view };
