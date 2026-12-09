const { h, clear, by_id } = require('./dom');
const { to_platform_path, to_web_friendly_path } = require('../lib/path_utils');

/**
 * The image preview pane: one image, or a two-page spread.
 * Mouse input is routed through commands (left click: next, right click: previous, wheel).
 *
 * @param {object} state
 * @param {{execute: function}} commands
 */
function create_viewer(state, commands) {
    const preview_panel = by_id('preview_view');

    if (preview_panel) {
        preview_panel.addEventListener('wheel', (event) => {
            event.preventDefault();
            state.nav_source = 'wheel'; // a wheel tick cannot be held (end of directory feedback)
            try {
                commands.execute(event.deltaY > 0 ? 'nav.next' : 'nav.previous');
            } finally {
                state.nav_source = null;
            }
        });
    }

    function create_img(file_info, class_name) {
        return h('img', {
            class: class_name + ' current_image' + (state.invert_image_color ? ' image_invert' : ''),
            // TODO load image asynchronously to reduce disk usage
            props: { src: to_web_friendly_path(to_platform_path(file_info['filepath'])) },
            on: {
                // TODO allow user to configure mouse behavior
                mousedown(event) {
                    if (event.button === 0 || event.button === 2) {
                        if (commands.execute(event.button === 2 ? 'nav.previous' : 'nav.next')) {
                            event.preventDefault();
                        }
                    }
                },
            },
        });
    }

    function remember(file_info) {
        state.showing_image_absolute_path = to_platform_path(file_info['filepath']);
        state.showing_image_parent_path = file_info['parent'];
        state.showing_image_gallery_root = file_info['gallery_root'];
    }

    function mount(node, title) {
        clear(preview_panel).appendChild(node);
        document.title = title;
        return true;
    }

    function show_image(file_info) {
        if (preview_panel == null) {
            return;
        }

        remember(file_info);
        state.double_page_file_info1 = null;
        state.double_page_file_info2 = null;
        return mount(create_img(file_info, 'single_image_auto_fit'), state.showing_image_absolute_path);
    }

    /**
     * Show a spread. `file_info1` is the page the reader is "on" (the anchor navigation steps from);
     * `file_info2` follows it. In manga mode page 1 sits on the right.
     */
    function show_double_image(file_info1, file_info2) {
        if (preview_panel == null) {
            return;
        }

        if (file_info2 == null) {
            return show_image(file_info1);
        }

        remember(file_info1);
        state.double_page_file_info1 = file_info1;
        state.double_page_file_info2 = file_info2;

        const manga = state.double_page_manga_mode;
        const left = create_img(manga ? file_info2 : file_info1, 'double_image double_image_left');
        const right = create_img(manga ? file_info1 : file_info2, 'double_image double_image_right');
        const spread = h('div', { class: 'double_page' }, left, right);

        const title = [file_info1, file_info2].map((f) => to_platform_path(f['filepath'])).join('  |  ');
        return mount(spread, title);
    }

    function set_inversion(is_on) {
        for (const el of document.getElementsByClassName('current_image')) {
            el.classList.toggle('image_invert', is_on);
        }
    }

    return { show_image, show_double_image, set_inversion };
}

module.exports = { create_viewer };
