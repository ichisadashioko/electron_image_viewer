// Tiny dependency-free DOM helpers.

/**
 * Create an element.
 *   h('div', { class: 'a b', text: 'hi', attrs: { id: 'x' }, on: { click: fn } }, child1, child2)
 */
function h(tag, props, ...children) {
    const el = document.createElement(tag);
    const { class: cls, text, attrs, on, props: dom_props } = props || {};

    if (cls) {
        el.classList.add(...cls.split(/\s+/).filter(Boolean));
    }
    if (text != null) {
        el.textContent = text;
    }
    for (const [name, value] of Object.entries(attrs || {})) {
        el.setAttribute(name, value);
    }
    Object.assign(el, dom_props || {});
    for (const [type, handler] of Object.entries(on || {})) {
        el.addEventListener(type, handler);
    }
    for (const child of children) {
        el.appendChild(child);
    }
    return el;
}

function clear(node) {
    while (node.firstChild) {
        node.removeChild(node.firstChild);
    }
    return node;
}

/** getElementById that logs (instead of throwing) when the element is missing. */
function by_id(id) {
    const el = document.getElementById(id);
    if (el == null) {
        console.error(`element #${id} not found`);
    }
    return el;
}

module.exports = { h, clear, by_id };
