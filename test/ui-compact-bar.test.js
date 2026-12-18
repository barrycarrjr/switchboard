import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8');

function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  if (lines[start].startsWith('const ')) return lines[start];
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function makeDom() {
  const createElement = (tag) => {
    const node = {
      tag,
      className: '',
      innerHTML: '',
      textContent: '',
      title: '',
      style: {},
      attrs: {},
      children: [],
      handlers: {},
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => node.className.split(' ').includes(c),
        toggle: (c, on) => {
          const has = node.className.split(' ').includes(c);
          const next = on !== undefined ? on : !has;
          if (next) node.classList.add(c);
          else node.classList.remove(c);
          return next;
        },
      },
      setAttribute: (k, v) => { node.attrs[k] = v; },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      appendChild: (child) => { node.children.push(child); return child; },
      replaceChildren: (...kids) => { node.children = kids; },
      click: () => (node.handlers.click || []).forEach((fn) => fn({ target: node, stopPropagation: () => {}, preventDefault: () => {} })),
      closest: (sel) => null,
      querySelector: (sel) => {
        if (sel === '.account-head-toggle') {
          return node.children.find((c) => c.className === 'account-title')?.children.find((c) => c.className === 'account-head-toggle');
        }
        return null;
      },
    };
    return node;
  };
  const document = {
    createElement,
    createTextNode: (text) => ({ tag: '#text', textContent: text, className: '' }),
  };
  return { document, createElement };
}

function load(deps, returns) {
  const src = [...[...deps, 'safeColor', 'colorDot', 'accountDot', 'CARD_CHEVRON', 'meterTone'].filter((n, i, a) => a.indexOf(n) === i).map(lift), `return { ${returns.join(', ')} };`].join('\n\n');
  const { document, createElement } = makeDom();
  const api = new Function('document', 'el', 'esc', src)(
    document,
    (tag, cls, html) => {
      const n = createElement(tag);
      if (cls) n.className = cls;
      if (html != null) {
        n.innerHTML = html;
        n.textContent = html;
      }
      return n;
    },
    (s) => String(s ?? ''),
  );
  return { ...api, document, createElement };
}

test('updateAccountBar renders stacked dual bars for session (5h) and weekly usage', () => {
  const { updateAccountBar, createElement } = load(['updateAccountBar'], ['updateAccountBar']);
  const barEl = createElement('div');

  const reading = {
    windows: [
      { key: 'session', label: 'Session (5h)', usedPercent: 29 },
      { key: 'week', label: 'Week (all models)', usedPercent: 10 },
      { key: 'extra', label: 'Extra usage', usedPercent: 80 },
    ],
  };

  updateAccountBar(barEl, reading);
  assert.equal(barEl.style.display, 'block');
  assert.equal(barEl.children.length, 2, 'renders 2 rows: session and week, ignoring extra usage');

  // Row 0: Session (5h) - 29% used
  const row0 = barEl.children[0];
  assert.equal(row0.className, 'account-meter-row');
  const head0 = row0.children[0];
  const bar0 = row0.children[1];
  assert.equal(head0.className, 'account-meter-head');
  assert.equal(head0.children[0].className, 'account-meter-left good');
  assert.equal(head0.children[0].children[0].textContent, 'Session (5h):');
  assert.equal(head0.children[0].children[1].textContent, ' 29%');
  assert.equal(head0.children[0].children[2].textContent, ' used');
  assert.match(head0.children[1].textContent, /71% left/);
  assert.equal(bar0.attrs['role'], 'progressbar');
  assert.equal(bar0.attrs['aria-valuenow'], '29');
  assert.equal(bar0.children[0].style.width, '29%');

  // Row 1: Week (all models) - 10% used
  const row1 = barEl.children[1];
  assert.equal(row1.className, 'account-meter-row');
  const head1 = row1.children[0];
  const bar1 = row1.children[1];
  assert.equal(head1.className, 'account-meter-head');
  assert.equal(head1.children[0].className, 'account-meter-left good');
  assert.equal(head1.children[0].children[0].textContent, 'Week (all models):');
  assert.equal(head1.children[0].children[1].textContent, ' 10%');
  assert.equal(head1.children[0].children[2].textContent, ' used');
  assert.match(head1.children[1].textContent, /90% left/);
  assert.equal(bar1.attrs['role'], 'progressbar');
  assert.equal(bar1.attrs['aria-valuenow'], '10');
  assert.equal(bar1.children[0].style.width, '10%');
});

test('updateAccountBar shows warn tone from 80% used (the default warning level) and hot tone only at the limit', () => {
  const { updateAccountBar, createElement } = load(['updateAccountBar'], ['updateAccountBar']);
  const barEl = createElement('div');

  // 80% used -> warn
  updateAccountBar(barEl, {
    windows: [{ key: 'session', label: 'Session (5h)', usedPercent: 80 }],
  });
  const rowWarn = barEl.children[0];
  assert.equal(rowWarn.children[0].children[0].className, 'account-meter-left warn');
  assert.equal(rowWarn.children[1].className, 'bar quota-bar warn');
  assert.equal(rowWarn.children[1].children[0].style.width, '80%');
  assert.equal(rowWarn.children[0].children[0].children[1].textContent, ' 80%');
  assert.equal(rowWarn.children[0].children[0].children[2].textContent, ' used');
  assert.match(rowWarn.children[0].children[1].textContent, /20% left/);

  // 96% used still works: amber, not red
  updateAccountBar(barEl, {
    windows: [{ key: 'session', label: 'Session (5h)', usedPercent: 96 }],
  });
  const rowNearly = barEl.children[0];
  assert.equal(rowNearly.children[0].children[0].className, 'account-meter-left warn');
  assert.equal(rowNearly.children[1].className, 'bar quota-bar warn');

  // 100% used -> hot: the limit is reached
  updateAccountBar(barEl, {
    windows: [{ key: 'session', label: 'Session (5h)', usedPercent: 100 }],
  });
  const rowHot = barEl.children[0];
  assert.equal(rowHot.children[0].children[0].className, 'account-meter-left hot');
  assert.equal(rowHot.children[1].className, 'bar quota-bar hot');
  assert.equal(rowHot.children[1].children[0].style.width, '100%');
  assert.equal(rowHot.children[0].children[0].children[1].textContent, ' 100%');
  assert.equal(rowHot.children[0].children[0].children[2].textContent, ' used');
  assert.match(rowHot.children[0].children[1].textContent, /0% left/);
});

test('updateAccountBar hides bar when no windows report percentage', () => {
  const { updateAccountBar, createElement } = load(['updateAccountBar'], ['updateAccountBar']);
  const barEl = createElement('div');

  updateAccountBar(barEl, { windows: [] });
  assert.equal(barEl.style.display, 'none');

  updateAccountBar(barEl, null);
  assert.equal(barEl.style.display, 'none');
});

test('cardShell includes toggle button and toggles compact mode on header click', () => {
  const { cardShell } = load(['cardShell'], ['cardShell']);
  const { card } = cardShell({ titleId: 'acct-1', title: 'Work', person: 'Work Profile' });
  const head = card.children[0];
  const identity = head.children[0];
  const titleRow = identity.children[0];
  const tog = titleRow.children.find((c) => c.className === 'account-head-toggle');

  assert.ok(tog, 'toggle button exists in title row');
  assert.match(tog.innerHTML, /^<svg /, 'the same chevron as Details');
  assert.equal(tog.attrs?.['aria-expanded'] ?? tog.getAttribute?.('aria-expanded'), 'true');

  // Toggle via tog click
  tog.click();
  assert.ok(card.classList.contains('compact'), 'card is now compact');
  assert.equal(tog.attrs?.['aria-expanded'] ?? tog.getAttribute?.('aria-expanded'), 'false', 'the chevron turns by its expanded state');

  tog.click();
  assert.equal(card.classList.contains('compact'), false, 'card is expanded again');
  assert.equal(tog.attrs?.['aria-expanded'] ?? tog.getAttribute?.('aria-expanded'), 'true');
});

test('CSS rules hide account-path when compact and when account has person line', () => {
  assert.match(HTML, /\.account-card\.compact \.account-path\{display:none\}/);
  assert.match(HTML, /\.account-person \+ \.account-path\{display:none\}/);
  assert.match(HTML, /\.account-meter\{/);
});

test('account-meter spans full width of card and account-grid uses responsive multi-column layout', () => {
  assert.match(HTML, /\.account-meter\{[^}]*width:100%/);
  assert.match(HTML, /\.account-meter \.quota-bar\{[^}]*width:100%/);
  assert.match(HTML, /\.account-grid\{display:grid;grid-template-columns:repeat\(auto-fit,/);
  assert.match(HTML, /\.account-grid\.one-column\{grid-template-columns:minmax\(0,1fr\)\}/);
});

test('cardShell persists compact toggle state to localStorage and restores on render', () => {
  const memoryStore = {};
  const mockStorage = {
    getItem: (k) => memoryStore[k] ?? null,
    setItem: (k, v) => { memoryStore[k] = String(v); },
  };
  globalThis.localStorage = mockStorage;

  const { cardShell } = load(['cardShell'], ['cardShell']);

  // Initially not in localStorage -> expanded
  const { card: card1 } = cardShell({ titleId: 'lane-1', title: 'Lane 1' });
  assert.equal(card1.classList.contains('compact'), false);

  // Toggle to compact
  const tog1 = card1.children[0].children[0].children[0].children.find((c) => c.className === 'account-head-toggle');
  tog1.click();
  assert.ok(card1.classList.contains('compact'));
  assert.equal(mockStorage.getItem('sb-card-compact:lane-1'), 'true');

  // Next render restores compact state from storage
  const { card: card2 } = cardShell({ titleId: 'lane-1', title: 'Lane 1' });
  assert.ok(card2.classList.contains('compact'));
  const tog2 = card2.children[0].children[0].children[0].children.find((c) => c.className === 'account-head-toggle');
  assert.equal(tog2.attrs?.['aria-expanded'] ?? tog2.getAttribute?.('aria-expanded'), 'false');

  // Toggle back to expanded
  tog2.click();
  assert.equal(card2.classList.contains('compact'), false);
  assert.equal(mockStorage.getItem('sb-card-compact:lane-1'), 'false');
});

test('responsive rules prevent narrow overflow and clipping across MCP and panels', () => {
  // The pages scroll in one box under the status sentence (#page), which never scrolls sideways.
  assert.match(HTML, /\.page\{[^}]*overflow-x:hidden/);
  assert.match(HTML, /\.hc\{[^}]*flex-wrap:wrap/);
  assert.match(HTML, /\.hc \.hm\{[^}]*overflow-wrap:anywhere/);
  assert.match(HTML, /\.prov\{[^}]*flex-wrap:wrap/);
  assert.match(HTML, /\.prov \.pm\{[^}]*overflow-wrap:anywhere/);
});
