import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments } from './code-only.js';

/**
 * A page small enough to read, for running the window's own drawing code in a test.
 *
 * The window is one file with no build step, so its functions are lifted out of
 * index.html by text and run against these nodes. The nodes keep a parent, so code that
 * moves, replaces or removes a node behaves as it would on the real page, and they answer
 * the simple selectors the drawing code uses (`.class`, `tag`, `[attr="value"]`, joined
 * in one compound, the last part of a longer selector counting). Text set as innerHTML is
 * kept as text and never parsed: a test reads it, the code under test does not look
 * inside it.
 */
// Comments are taken out first, so a line switched off by commenting it out is gone here
// too, as it is on the real page (test-support/code-only.js).
export const HTML = pageWithoutComments(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8'));

/** One top-level const, let or function, by the column-0 rule the page keeps. */
export function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`let ${name} = `)
    || l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  const first = lines[start];
  if (/^(const|let) /.test(first) && first.trimEnd().endsWith(';')) return first;
  const closer = /^(const|let) /.test(first) ? '};' : '}';
  const end = lines.findIndex((l, i) => i > start && l === closer);
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function classesOf(node) {
  return String(node.className || '').split(/\s+/).filter(Boolean);
}

/** Whether one node matches one compound selector such as `button.btn[data-tool="x"]`. */
function matchesCompound(node, compound) {
  if (!node || node.tag === '#text') return false;
  if (compound === '*') return true;
  const re = /([.#]?)([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g;
  let m;
  let matchedAny = false;
  while ((m = re.exec(compound))) {
    matchedAny = true;
    if (m[3]) {
      const v = node.getAttribute(m[3]);
      if (v === null || (m[4] !== undefined && v !== m[4])) return false;
    } else if (m[1] === '.') {
      if (!classesOf(node).includes(m[2])) return false;
    } else if (m[1] === '#') {
      if (node.id !== m[2]) return false;
    } else if (node.tag !== m[2]) {
      return false;
    }
  }
  return matchedAny;
}

function matches(node, selector) {
  const parts = String(selector).trim().split(/\s+(?![^[]*\])/);
  return matchesCompound(node, parts[parts.length - 1]);
}

/** Every node under one, the node itself first. */
export function all(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const c of node.children || []) all(c, out);
  return out;
}

export function makeNode(tag) {
  let inner = '';
  const node = {
    tag,
    id: '',
    className: '',
    title: '',
    type: '',
    disabled: false,
    hidden: false,
    checked: false,
    value: '',
    placeholder: '',
    attrs: {},
    style: {},
    dataset: {},
    children: [],
    handlers: {},
    parent: null,
    // How many times the node was taken out of its parent, so a test can tell a node left in
    // place from one taken out and put back (which on the real page shuts an open list).
    detached: 0,
    scrolled: false,
    focused: false,
    // The DOM's own names, for page helpers that walk up or compare kinds (keepFocus).
    get tagName() { return String(tag).toUpperCase(); },
    get parentElement() { return node.parent; },
    get innerHTML() { return inner; },
    set innerHTML(v) { inner = String(v ?? ''); for (const c of node.children) { c.parent = null; c.detached += 1; } node.children = []; },
    get textContent() { return inner; },
    set textContent(v) { node.innerHTML = v; },
    get childNodes() { return [...node.children]; },
    get parentNode() { return node.parent; },
    // A select's choices, for code that asks whether it has been filled yet.
    get options() { return node.children.filter((c) => c.tag === 'option'); },
    get firstChild() { return node.children[0] ?? null; },
    get lastChild() { return node.children[node.children.length - 1] ?? null; },
    get classList() {
      const set = (list) => { node.className = list.join(' '); };
      return {
        contains: (c) => classesOf(node).includes(c),
        add: (...cs) => set([...new Set([...classesOf(node), ...cs])]),
        remove: (...cs) => set(classesOf(node).filter((c) => !cs.includes(c))),
        toggle: (c, force) => {
          const on = force === undefined ? !classesOf(node).includes(c) : Boolean(force);
          set(on ? [...new Set([...classesOf(node), c])] : classesOf(node).filter((x) => x !== c));
          return on;
        },
      };
    },
    setAttribute: (k, v) => { node.attrs[k] = String(v); },
    removeAttribute: (k) => { delete node.attrs[k]; },
    getAttribute: (k) => (Object.prototype.hasOwnProperty.call(node.attrs, k) ? node.attrs[k] : null),
    addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
    appendChild: (child) => {
      const c = typeof child === 'string' ? textNode(child) : child;
      if (c.parent) c.remove();
      c.parent = node;
      node.children.push(c);
      return c;
    },
    append: (...kids) => { for (const k of kids) node.appendChild(k); },
    replaceChildren: (...kids) => {
      for (const c of node.children) { c.parent = null; c.detached += 1; }
      node.children = [];
      node.append(...kids);
    },
    insertBefore: (child, ref) => {
      if (child.parent) child.remove();
      const i = ref ? node.children.indexOf(ref) : -1;
      child.parent = node;
      if (i < 0) node.children.push(child);
      else node.children.splice(i, 0, child);
      return child;
    },
    remove: () => {
      if (!node.parent) return;
      node.parent.children = node.parent.children.filter((x) => x !== node);
      node.parent = null;
      node.detached += 1;
    },
    replaceWith: (other) => {
      const p = node.parent;
      if (!p) return;
      if (other.parent) other.remove();
      p.children[p.children.indexOf(node)] = other;
      other.parent = p;
      node.parent = null;
      node.detached += 1;
    },
    after: (other) => {
      const p = node.parent;
      if (!p) return;
      if (other.parent) other.remove();
      p.children.splice(p.children.indexOf(node) + 1, 0, other);
      other.parent = p;
    },
    matches: (sel) => matches(node, sel),
    closest: (sel) => {
      for (let n = node; n; n = n.parent) if (matches(n, sel)) return n;
      return null;
    },
    querySelector: (sel) => all(node).slice(1).find((n) => matches(n, sel)) ?? null,
    querySelectorAll: (sel) => all(node).slice(1).filter((n) => matches(n, sel)),
    scrollIntoView: () => { node.scrolled = true; },
    // On a node in the page, the focus moves there, as document.activeElement says. The options
    // are kept, so a test can tell a focus that scrolls the page from one that does not.
    focus: (options) => {
      node.focused = true;
      node.focusOptions = options ?? null;
      let top = node;
      while (top.parent) top = top.parent;
      if (top.ownerDocument) top.ownerDocument.activeElement = node;
    },
    contains: (other) => {
      for (let n = other; n; n = n.parent) if (n === node) return true;
      return false;
    },
    setSelectionRange: () => {},
    // Runs the handlers in turn and waits for each, so a test can await what a press does.
    click: async () => {
      for (const fn of [...(node.handlers.click || [])]) {
        await fn({ stopPropagation() {}, preventDefault() {}, target: node });
      }
    },
  };
  return node;
}

function textNode(text) {
  const n = makeNode('#text');
  n.textContent = text;
  return n;
}

/** All the words under a node, buttons and hover text left out. */
export const textOf = (node) => all(node).map((n) => n.innerHTML || '').filter(Boolean).join(' ');
export const buttonsOf = (node) => all(node).filter((n) => n.tag === 'button');
/** A button's name: its words, or for the one fold control (foldToggle) the label in it. */
export const buttonName = (b) => (b.children?.[0]?.className === 'fold-label' ? b.children[0].innerHTML : b.innerHTML);
export const buttonNamed = (node, label) => buttonsOf(node).find((b) => buttonName(b) === label) ?? null;

/**
 * Load page functions with the given globals in scope. `lets` are page-level variables
 * the code reads and writes (`{ mcpView: 'skills' }`); `vars()` on the result reads them
 * back. `document` is a fake with a body and whatever `root` nodes the test hands in.
 */
/** Shared page helpers every loaded page gets, as it gets el and esc. */
// export const SHARED = ['CARD_CHEVRON', 'NOTE_FOLD_AT', 'noteFold', 'emptyState', 'meterTone', 'stripMeters', 'foldToggle', 'foldRow'];
// export const SHARED = ['CARD_CHEVRON', 'NOTE_FOLD_AT', 'noteFold', 'emptyState', 'meterTone', 'stripMeters', 'foldToggle', 'foldRow', 'RULES_FILES', 'SKILL_COPIES', 'syncFailure', 'LIST_ROOM_PX', 'fitsChoices', 'commandHtml'];
export const SHARED = ['CARD_CHEVRON', 'NOTE_FOLD_AT', 'noteFold', 'noteUnderContent', 'emptyState', 'meterTone', 'stripMeters', 'foldToggle', 'foldRow', 'RULES_FILES', 'SKILL_COPIES', 'syncFailure', 'LIST_ROOM_PX', 'fitsChoices', 'commandHtml'];

export function loadPage(names, exportNames, { globals = {}, lets = {}, roots = [] } = {}) {
  const body = makeNode('body');
  for (const r of roots) body.appendChild(r);
  const document = {
    body,
    createElement: makeNode,
    // A text node, as statusMark makes one for its words: a node whose words are its text.
    createTextNode: (text) => { const n = makeNode('#text'); n.textContent = String(text); return n; },
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  body.ownerDocument = document;
  const Option = function Option(text, value) { const o = makeNode('option'); o.text = text; o.value = value; return o; };
  const CSS = { escape: (s) => String(s).replace(/["\\]/g, '\\$&') };
  const base = { document, Option, CSS, ...globals };
  const letLines = Object.entries(lets).map(([k, v]) => `let ${k} = ${JSON.stringify(v)};`);
  const src = [
    ...letLines,
    lift('el'),
    lift('esc'),
    "const $ = (s, root = document) => root.querySelector(s);",
    // The page's shared drawing helpers that many page functions call (the design polish
    // added them), lifted as el and esc are, unless the test lifts one itself.
    ...SHARED.filter((n) => !names.includes(n)).map(lift),
    ...names.map(lift),
    `return { ${exportNames.join(', ')}, vars: () => ({ ${Object.keys(lets).join(', ')} }) };`,
  ].join('\n');
  return { ...new Function(...Object.keys(base), src)(...Object.values(base)), document };
}

/** The shared page helpers above, lifted, for a test with a loader of its own; `names` are the ones it lifts itself. */
export function liftShared(names = []) {
  return SHARED.filter((n) => !names.includes(n)).map(lift);
}
