const { h, clear } = require('./dom');
const { PAGE_SIZE, STEP, window_for, advance, retreat } = require('../lib/windowed');

/**
 * Call `callback` once when `element` scrolls into view (default observer for the listing).
 * @param {HTMLElement} root  the scrolling container
 */
function observe_visible(element, callback, root) {
    if (typeof (IntersectionObserver) === 'undefined') {
        return;
    }

    const observer = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
            observer.disconnect();
            callback();
        }
    }, { root: root || null });
    observer.observe(element);
}

/**
 * Expandable directory tree shown in the popup panel.
 * A directory only ever renders PAGE_SIZE entries; the window slides by STEP entries when the
 * "more above/below" row at either edge scrolls into view.
 *
 * @param {object} services  everything that touches the file system / app state:
 *   get_path_info(path) -> {type}
 *   list_children(path) -> string[]        sorted child names
 *   join_path(string[]) -> string
 *   is_supported_image_file(name) -> boolean
 *   get_filename(path) -> string
 *   resolve(path) -> string                absolute platform path
 *   first_image_in(path) -> string|null
 *   parent_of(path) -> string
 *   open_image({filepath, parent, gallery_root})
 *   stream_children?(path, {on_chunk, on_done, on_error}) -> cancel   continuous reading; when given, it
 *                                          replaces list_children and sort_names(path, names) sorts the result
 *   is_hidden?(path) -> boolean            blacklisted entries are left out
 *   observe(element, callback)?            override how "more" rows are detected (tests)
 *   scroll_root?                           scrolling element, used to keep the view steady
 *   expanded?: Set<string>                 directories to (re)expand, updated as the user expands
 *   page_size?, step?
 */
function create_listing(services) {
    const expanded = services.expanded || new Set();
    const models = new Map(); // expanded directory path -> its window model
    const page_size = services.page_size || PAGE_SIZE;
    const step = services.step || STEP;
    const observe = services.observe || ((el, cb) => observe_visible(el, cb, services.scroll_root));

    /**
     * @param {{display_name, filepath, parent, gallery_root}[]} entries
     * @returns {HTMLElement[]}
     */
    function render_entries(entries, first_index = 0) {
        return entries.map((entry, i) => render_entry(entry, first_index + i));
    }

    function render_entry(entry, index) {
        const name_div = h('div', {
            class: 'display_name ui_text',
            text: entry.display_name,
            on: { click: (event) => on_click(event, entry, name_div, li) },
        });
        const li = h('div', { class: 'listing_entry ' + (index % 2 === 0 ? 'even' : 'odd') }, name_div);
        li.entry_path = entry.filepath;

        if (expanded.has(entry.filepath)) {
            expand_directory(entry, name_div, li);
        }
        return li;
    }

    function on_click(event, entry, name_div, li) {
        const local_path = entry.filepath;

        if (event.ctrlKey || event.shiftKey) {
            // open the first image found below this location
            const first = services.first_image_in(local_path);
            if (first != null) {
                services.open_image({
                    filepath: first,
                    parent: services.parent_of(local_path),
                    gallery_root: entry.gallery_root,
                });
            }
            return;
        }

        if (name_div.classList.contains('expanded')) {
            name_div.classList.remove('expanded');
            expanded.delete(local_path);
            stop_loading(local_path);
            const container = li.querySelector('.child_container');
            if (container) {
                clear(container);
            }
            return;
        }

        const type = services.get_path_info(local_path)['type'];
        if (type === 'directory') {
            expand_directory(entry, name_div, li);
        } else if (type === 'regular_file') {
            const filename = services.get_filename(local_path);
            if (services.is_supported_image_file(filename)) {
                services.open_image({
                    filepath: services.resolve(local_path),
                    parent: entry.parent,
                    gallery_root: entry.gallery_root,
                });
            }
        } else {
            // TODO handle error
            console.log('cannot open', local_path, type);
        }
    }

    function expand_directory(entry, name_div, li) {
        let container = li.querySelector('.child_container');
        if (container == null) {
            container = h('div', { class: 'child_container' });
            li.appendChild(container);
        }

        const model = { entry, names: [], offset: 0, container, loading: false, cancel: null };
        models.set(entry.filepath, model);

        if (services.stream_children) {
            // show the first entries at once; the rest keeps loading and is sorted when complete
            model.loading = true;
            model.cancel = services.stream_children(entry.filepath, {
                on_chunk: (names) => {
                    const was_filling = model.names.length < model.offset + page_size;
                    model.names.push(...visible_names(entry.filepath, names));
                    if (was_filling) {
                        render_window(model);
                    } else {
                        update_status(model);
                    }
                },
                on_done: (names) => {
                    model.loading = false;
                    model.cancel = null;
                    const sorted = services.sort_names
                        ? services.sort_names(entry.filepath, visible_names(entry.filepath, names))
                        : visible_names(entry.filepath, names);
                    const anchor = view_anchor(model);
                    model.names = sorted;
                    model.offset = 0;
                    if (anchor) {
                        // keep the reader where they were: show the sorted window around the entry they were looking at
                        const at = sorted.indexOf(anchor.name);
                        model.offset = at < 0 ? 0 : Math.max(0, at - anchor.row_index);
                    }
                    rerender_keeping_view(model, anchor);
                },
                on_error: (error) => {
                    console.log('cannot list', entry.filepath, error);
                    model.loading = false;
                    model.cancel = null;
                    clear(container);
                    name_div.classList.remove('expanded');
                    expanded.delete(entry.filepath);
                },
            });
            render_window(model);
        } else {
            try {
                model.names = visible_names(entry.filepath, services.list_children(entry.filepath));
            } catch (error) {
                console.log('cannot list', entry.filepath, error);
            }
            if (model.names.length === 0) {
                // TODO handle empty directory
                models.delete(entry.filepath);
                li.removeChild(container);
                return;
            }
            render_window(model);
        }

        name_div.classList.add('expanded');
        expanded.add(entry.filepath);
    }

    function stop_loading(path) {
        const model = models.get(path);
        if (model && model.cancel) {
            model.cancel();
        }
        models.delete(path);
    }

    function status_text(model) {
        return `Loading\u2026 ${model.names.length} entries (sorted when complete)`;
    }

    function update_status(model) {
        const row = model.container.children.find((c) => c.classList.contains('listing_status'));
        if (row) {
            row.textContent = status_text(model);
        }
    }

    function more_row(model, text, direction) {
        const row = h('div', { class: 'listing_more ui_text', text });
        observe(row, () => shift_window(model, direction));
        return row;
    }

    /** (Re)build the children of a directory for the current window. */
    function render_window(model) {
        const { entry, names, container } = model;
        const win = window_for(names.length, model.offset, page_size);
        model.offset = win.offset;

        clear(container);
        if (model.loading) {
            container.appendChild(h('div', { class: 'listing_more listing_status ui_text', text: status_text(model) }));
        }
        if (win.before > 0) {
            container.appendChild(more_row(model, `↑ ${win.before} more above`, 'up'));
        }

        const children = names.slice(win.start, win.end).map((name) => ({
            display_name: name,
            filepath: services.join_path([entry.filepath, name]),
            parent: entry.filepath,
            gallery_root: entry.gallery_root,
        }));
        for (const child of render_entries(children, win.start)) {
            container.appendChild(child);
        }

        if (win.after > 0) {
            container.appendChild(more_row(model, `↓ ${win.after} more below`, 'down'));
        }
    }

    function visible_names(dir, names) {
        if (!services.is_hidden) { return names; }
        return names.filter((name) => !services.is_hidden(services.join_path([dir, name])));
    }

    function entry_rows(model) {
        return [...model.container.children].filter((el) => el.entry_path);
    }

    const top_of = (el) => (el && typeof (el.getBoundingClientRect) === 'function' ? el.getBoundingClientRect().top : null);

    /**
     * The entry the reader is looking at: the first row inside the scrolling viewport.
     * Returns null at the top of the directory (nothing to hold on to).
     */
    function view_anchor(model) {
        const rows = entry_rows(model);
        if (rows.length === 0) { return null; }

        const root = services.scroll_root;
        let row_index = 0;
        if (root && typeof (root.getBoundingClientRect) === 'function') {
            const view_top = root.getBoundingClientRect().top;
            const found = rows.findIndex((el) => top_of(el) >= view_top);
            row_index = found < 0 ? 0 : found;
        }
        if (row_index === 0 && model.offset === 0) { return null; }

        const el = rows[row_index];
        return { el, path: el.entry_path, name: el.entry_path.split('/').pop(), row_index, top: top_of(el) };
    }

    /** Re-render, then scroll so the anchor entry stays at the same place on screen. */
    function rerender_keeping_view(model, anchor) {
        render_window(model);
        const root = services.scroll_root;
        if (root && anchor && anchor.top != null) {
            const moved = entry_rows(model).find((el) => el.entry_path === anchor.path);
            if (moved) {
                root.scrollTop += top_of(moved) - anchor.top;
            }
        }
    }

    /** Slide the window and keep the entry the reader is looking at where it was. */
    function shift_window(model, direction) {
        const total = model.names.length;
        const next = direction === 'down' ? advance(total, model.offset, step, page_size) : retreat(total, model.offset, step, page_size);
        if (next === model.offset) {
            return;
        }

        const rows = entry_rows(model);
        // the entry next to the edge that triggered the shift stays in view
        const el = direction === 'down' ? rows[rows.length - 1] : rows[0];
        const anchor = el ? { path: el.entry_path, top: top_of(el) } : null;

        model.offset = next;
        rerender_keeping_view(model, anchor);
    }

    return { render_entries, expanded_paths: () => [...expanded] };
}

module.exports = { create_listing, observe_visible };
