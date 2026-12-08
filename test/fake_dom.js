class FakeEl {
    constructor(tag) {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.listeners = {};
        this.attrs = {};
        this.dataset = {};
        this.style = {};
        const set = new Set();
        this.classList = {
            add: (...c) => c.forEach((x) => set.add(x)),
            remove: (...c) => c.forEach((x) => set.delete(x)),
            contains: (c) => set.has(c),
            toggle: (c, force) => { const on = force === undefined ? !set.has(c) : force; on ? set.add(c) : set.delete(c); return on; },
        };
        this._cls = set;
    }
    get firstChild() { return this.children[0] || null; }
    appendChild(c) { this.children.push(c); c.parent = this; return c; }
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    fire(t, ev = {}) { (this.listeners[t] || []).forEach((f) => f({ preventDefault() { ev.prevented = true; }, ...ev })); return ev; }
    querySelector(sel) { return this.children.find((c) => c.classList.contains(sel.slice(1))) || null; }
}


module.exports = { FakeEl };
