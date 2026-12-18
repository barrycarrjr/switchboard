// A small stand-in for the window's DOM, for the tests that lift helpers out of
// src/ui/index.html and run them. Every property, attribute, style and listener a helper
// sets is kept, and `outline` writes a drawing out one node per line, so a test can compare
// a whole drawing at once: an attribute, a label, a listener or a node that goes missing
// changes the outline. It lives here rather than in test/ because `node --test` would run
// anything under test/ as a suite.
import assert from 'node:assert/strict';

/** Pull one top-level `const x = ...` line or `function x() { ... }` block out of the page text. */
export function lifter(html) {
  return (name) => {
    const lines = html.split('\n');
    const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
    assert.ok(start >= 0, `found ${name}`);
    if (lines[start].startsWith('const ')) return lines[start];
    const end = lines.findIndex((l, i) => i > start && l === '}');
    assert.ok(end > start, `found the end of ${name}`);
    return lines.slice(start, end + 1).join('\n');
  };
}

export function makeDocument() {
  const document = { activeElement: null, body: null };
  const walk = (node) => [node, ...node.children.flatMap(walk)];
  document.createTextNode = (text) => document.createElement('#text', String(text));
  // Only closeMenus asks the whole document, for menus left open; none are in these tests.
  document.querySelectorAll = () => [];
  document.createElement = (tag, text = '') => {
    const style = {};
    Object.defineProperty(style, 'setProperty', { value: (k, v) => { style[k] = v; }, enumerable: false });
    const node = {
      tag,
      // The page tells a text box from a button by its tag name, as a browser gives it.
      tagName: String(tag).toUpperCase(),
      className: '',
      _html: text,
      dataset: {},
      attrs: {},
      style,
      children: [],
      handlers: {},
      parentElement: null,
      // renderAccounts moves a drawing across with `replaceChildren(...panel.childNodes)`.
      get childNodes() { return node.children; },
      get innerHTML() { return node._html; },
      set innerHTML(v) { node._html = String(v); node.children = []; },
      get textContent() { return node._html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&') + node.children.map((c) => c.textContent).join(''); },
      set textContent(v) { node._html = String(v); node.children = []; },
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => node.className.split(' ').includes(c),
        toggle: (c, on = !node.classList.contains(c)) => { if (on) node.classList.add(c); else node.classList.remove(c); return on; },
      },
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      async fire(ev, extra = {}) {
        const event = { prevented: false, stopped: false, preventDefault() { event.prevented = true; }, stopPropagation() { event.stopped = true; }, ...extra };
        for (const fn of node.handlers[ev] || []) await fn(event);
        return event;
      },
      appendChild: (child) => { child.parentElement = node; node.children.push(child); return child; },
      append: (...kids) => kids.forEach((k) => node.appendChild(typeof k === 'string' ? document.createTextNode(k) : k)),
      replaceChildren: (...kids) => { node.children = []; kids.forEach((k) => node.appendChild(k)); },
      replaceWith: (other) => { const p = node.parentElement; p.children[p.children.indexOf(node)] = other; other.parentElement = p; node.parentElement = null; },
      // '*' is every element under the node, as a browser gives it: text nodes are not elements.
      // A bare tag name (such as 'button') matches by tag, a '.name' by class.
      querySelectorAll: (sel) => walk(node).slice(1).filter((n) => (sel === '*' ? n.tag !== '#text' : sel.startsWith('.') ? n.className.split(' ').includes(sel.slice(1)) : /^[a-z]+$/.test(sel) && n.tag === sel)),
      querySelector: (sel) => node.querySelectorAll(sel)[0] ?? null,
      contains: (other) => walk(node).includes(other),
      closest: (sel) => {
        const tags = sel.split(',').map((x) => x.trim());
        for (let n = node; n; n = n.parentElement) {
          if (tags.some((t) => (t.startsWith('.') ? n.className.split(' ').includes(t.slice(1)) : n.tag === t))) return n;
        }
        return null;
      },
      // What the focus was given with is kept, so a test can tell that it did not scroll.
      focus: (options) => { document.activeElement = node; node.focused = true; node.focusOptions = options; },
      select: () => { node.selected = true; },
      scrollIntoView: (options) => { node.scrolled = options ?? true; },
      click: () => node.fire('click'),
    };
    return node;
  };
  return document;
}

const SHOWN = ['id', 'type', 'value', 'checked', 'disabled', 'tabIndex', 'hidden', 'title', 'placeholder'];

/** One line per node, indented by depth: tag.class, then every property, data-, attribute, style and listener it has. */
export function outline(node, depth = 0) {
  const bits = [`${node.tag}${node.className ? `.${node.className.split(' ').filter(Boolean).join('.')}` : ''}`];
  for (const k of SHOWN) if (node[k] !== undefined && node[k] !== '' && node[k] !== false) bits.push(`${k}=${node[k]}`);
  for (const [k, v] of Object.entries(node.dataset ?? {})) bits.push(`data-${k}=${v}`);
  for (const [k, v] of Object.entries(node.attrs ?? {})) bits.push(`${k}=${v}`);
  for (const [k, v] of Object.entries(node.style ?? {})) bits.push(`style.${k}=${v}`);
  for (const ev of Object.keys(node.handlers ?? {})) bits.push(`on:${ev}`);
  if (node._html) bits.push(JSON.stringify(node._html));
  return [`${'  '.repeat(depth)}${bits.join(' ')}`, ...(node.children ?? []).map((c) => outline(c, depth + 1))].join('\n');
}

export const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
export const byClass = (node, cls) => walk(node).filter((n) => (n.className ?? '').split(' ').includes(cls));
export const button = (node, text) => walk(node).find((n) => n.tag === 'button' && n.textContent === text);
/** A template literal's lines, without the indent the test source gives them. */
export const lines = (text) => text.replace(/^\n/, '').replace(/\n\s*$/, '').split('\n').map((l) => l.replace(/^ {4}/, '')).join('\n');
