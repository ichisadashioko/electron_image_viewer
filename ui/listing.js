const { h, clear } = require('./dom');

/**
 * Expandable directory tree shown in the popup panel.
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
 */
function create_listing(services) {
    /**
     * @param {{display_name, filepath, parent, gallery_root}[]} entries
     * @returns {HTMLElement[]}
     */
    function render_entries(entries) {
        return entries.map((entry, i) => render_entry(entry, i));
    }

    function render_entry(entry, index) {
        const name_div = h('div', {
            class: 'display_name ui_text',
            text: entry.display_name,
            on: { click: (event) => on_click(event, entry, name_div, li) },
        });
        const li = h('div', { class: 'listing_entry ' + (index % 2 === 0 ? 'even' : 'odd') }, name_div);
        return li;
    }

    function on_click(event, entry, name_div, li) {
        const local_path = entry.filepath;

        if (event.ctrlKey) {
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
        const children = services.list_children(entry.filepath).map((name) => ({
            display_name: name,
            filepath: services.join_path([entry.filepath, name]),
            parent: entry.filepath,
            gallery_root: entry.gallery_root,
        }));

        if (children.length === 0) {
            // TODO handle empty directory
            return;
        }

        let container = li.querySelector('.child_container');
        if (container == null) {
            container = h('div', { class: 'child_container' });
            li.appendChild(container);
        }
        clear(container);
        for (const child of render_entries(children)) {
            container.appendChild(child);
        }
        name_div.classList.add('expanded');
    }

    return { render_entries };
}

module.exports = { create_listing };
