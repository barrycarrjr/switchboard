import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMeterTones } from '../core/hooks.js';
import { pageText } from '../test-support/stylesheet.js';

const HTML = pageText('window');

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
  const src = [...[...deps, 'safeColor', 'colorDot', 'accountDot', 'CARD_CHEVRON', 'meterTone', 'stripMeters'].filter((n, i, a) => a.indexOf(n) === i).map(lift), `return { ${returns.join(', ')} };`].join('\n\n');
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

  // The reading as the window is sent it, each meter with core's colour on it.
  const reading = withMeterTones({
    windows: [
      { key: 'session', label: 'Session (5h)', usedPercent: 29 },
      { key: 'week', label: 'Week (all models)', usedPercent: 10 },
      { key: 'extra', label: 'Extra usage', usedPercent: 80 },
    ],
  }, { session: 80, week: 85 });

  updateAccountBar(barEl, reading);
  assert.equal(barEl.style.display, 'block');
  assert.equal(barEl.children.length, 2, 'renders 2 rows: session and week, ignoring extra usage');

  // Row 0: Session (5h) - 29% used
  const row0 = barEl.children[0];
  assert.equal(row0.className, 'account-meter-row');
  const head0 = row0.children[0];
  const bar0 = row0.children[1];
  assert.equal(head0.className, 'account-meter-head');
  assert.equal(head0.children[0].className, 'account-meter-left ok');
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
  assert.equal(head1.children[0].className, 'account-meter-left ok');
  assert.equal(head1.children[0].children[0].textContent, 'Week (all models):');
  assert.equal(head1.children[0].children[1].textContent, ' 10%');
  assert.equal(head1.children[0].children[2].textContent, ' used');
  assert.match(head1.children[1].textContent, /90% left/);
  assert.equal(bar1.attrs['role'], 'progressbar');
  assert.equal(bar1.attrs['aria-valuenow'], '10');
  assert.equal(bar1.children[0].style.width, '10%');
});

// test('updateAccountBar draws each meter in the tone core sent: amber from the person\'s own warning level for that window, red from 90% (or at the limit when the warning level is 90% or higher)', () => {
test('updateAccountBar draws each meter in the tone core sent: amber from 70% and red from 90%, whatever warning levels the person set', () => {
  const { updateAccountBar, createElement } = load(['updateAccountBar'], ['updateAccountBar']);
  const barEl = createElement('div');
  const drawn = (key, label, usedPercent, thresholds) => {
    updateAccountBar(barEl, withMeterTones({ windows: [{ key, label, usedPercent }] }, thresholds));
    const row = barEl.children[0];
    assert.equal(row.children[1].className, `bar quota-bar ${row.children[0].children[0].className.split(' ')[1]}`, 'the words and the bar agree');
    return row.children[0].children[0].className.split(' ')[1];
  };
  const defaults = { session: 80, week: 85 };
  // assert.equal(drawn('session', 'Five-hour', 79, defaults), 'ok');
  // assert.equal(drawn('session', 'Five-hour', 80, defaults), 'warn', 'the five-hour warning level');
  // assert.equal(drawn('session', 'Five-hour', 99, defaults), 'warn', 'nearly at the limit still works: amber, not red');
  // assert.equal(drawn('session', 'Five-hour', 89, defaults), 'warn', 'amber up to 89%');
  // assert.equal(drawn('session', 'Five-hour', 90, defaults), 'bad', 'red from 90%');
  // assert.equal(drawn('session', 'Five-hour', 100, defaults), 'bad', 'the limit reached');
  // assert.equal(drawn('week', 'Week (all models)', 84, defaults), 'ok', 'the weekly level is its own, 85% by default');
  // assert.equal(drawn('week', 'Week (all models)', 85, defaults), 'warn');
  // assert.equal(drawn('week', 'Week (all models)', 90, defaults), 'bad');
  // assert.equal(drawn('session', 'Five-hour', 60, { session: 60, week: 85 }), 'warn', 'a person who set 60% sees amber at 60%');
  // assert.equal(drawn('session', 'Five-hour', 99, { session: 95, week: 95 }), 'warn', 'a 95% warning level stays amber up to 99%');
  // assert.equal(drawn('week_sonnet', 'Week (Sonnet)', 84, defaults), 'ok', 'a meter with no level of its own takes the weekly one');
  assert.equal(drawn('session', 'Five-hour', 69, defaults), 'ok');
  assert.equal(drawn('session', 'Five-hour', 70, defaults), 'warn', 'amber from 70%');
  assert.equal(drawn('session', 'Five-hour', 89, defaults), 'warn', 'amber up to 89%');
  assert.equal(drawn('session', 'Five-hour', 90, defaults), 'bad', 'red from 90%');
  assert.equal(drawn('session', 'Five-hour', 100, defaults), 'bad', 'the limit reached');
  assert.equal(drawn('week', 'Week (all models)', 69, defaults), 'ok', 'the weekly meter by the same rule');
  assert.equal(drawn('week', 'Week (all models)', 70, defaults), 'warn');
  assert.equal(drawn('week', 'Week (all models)', 91, { session: 80, week: 95 }), 'bad', 'red at 91% under a weekly warning level of 95%');
  assert.equal(drawn('session', 'Five-hour', 60, { session: 60, week: 85 }), 'ok', 'a warning level of 60% leaves the meter green at 60%');
  assert.equal(drawn('session', 'Five-hour', 99, { session: 95, week: 95 }), 'bad', 'red at 99%, whatever the warning level');
  assert.equal(drawn('week_sonnet', 'Week (Sonnet)', 84, defaults), 'warn', 'a model\'s own week by the same rule');

  updateAccountBar(barEl, withMeterTones({ windows: [{ key: 'session', label: 'Five-hour', usedPercent: 100 }] }, defaults));
  const rowHot = barEl.children[0];
  assert.equal(rowHot.children[1].children[0].style.width, '100%');
  assert.equal(rowHot.children[0].children[0].children[1].textContent, ' 100%');
  assert.match(rowHot.children[0].children[1].textContent, /0% left/);

  // A reading that came with no tone is grey, never a colour the page worked out.
  updateAccountBar(barEl, { windows: [{ key: 'session', label: 'Five-hour', usedPercent: 100 }] });
  assert.equal(barEl.children[0].children[1].className, 'bar quota-bar off');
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
  assert.match(tog.innerHTML, /^Details<svg /, 'Details and its chevron, the same fold control as on every account card');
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
