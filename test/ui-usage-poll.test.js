import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { button, byClass, lifter, makeDocument } from '../test-support/fake-card-page.js';

/**
 * The usage cards live in the single-file UI, so there is nothing to import. These
 * tests lift the parts that decide how long a reading may stay on screen and run them
 * against a DOM small enough to read.
 *
 * What they protect is one promise: a figure on screen describes the window it is
 * standing next to. On 2026-08-31 it did not. The cards read usage once as they were
 * drawn and never again, so a five-hour window turned over while the panel sat open
 * and the panel kept showing the spent window's percentages beside a reset time that
 * had already passed, with nothing admitting either. Both accounts were affected and
 * the background watch held the correct figures the whole time.
 */
const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8');

/** Pull one top-level `const x = ...` line or `function x() { ... }` block out of the page. */
function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  if (lines[start].startsWith('const ')) return lines[start];
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function makeDom() {
  const all = [];
  const matches = (node, sel) => {
    if (sel === '#tab-accounts .usage-content') return node.classList.contains('usage-content');
    throw new Error(`unsupported selector: ${sel}`);
  };
  const createElement = (tag) => {
    const node = {
      tag,
      tagName: String(tag).toUpperCase(),
      className: '',
      innerHTML: '',
      textContent: '',
      title: '',
      type: '',
      tabIndex: 0,
      style: {},
      attrs: {},
      children: [],
      parentElement: null,
      handlers: {},
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => node.className.split(' ').includes(c),
        toggle: (c, on) => (on ? node.classList.add(c) : node.classList.remove(c)),
      },
      setAttribute: (k, v) => { node.attrs[k] = v; },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      appendChild: (child) => { child.parentElement = node; node.children.push(child); return child; },
      replaceChildren: (...kids) => { kids.forEach((k) => { k.parentElement = node; }); node.children = kids; },
      contains: (other) => {
        for (let at = other; at; at = at.parentElement) if (at === node) return true;
        return false;
      },
    };
    all.push(node);
    return node;
  };
  const document = {
    createElement,
    createTextNode: (text) => ({ tag: '#text', textContent: text, className: '', parentElement: null }),
    querySelectorAll: (sel) => all.filter((n) => matches(n, sel)),
    activeElement: null,
    hidden: false,
  };
  return { document, createElement };
}

/** Evaluate the lifted helpers against the stub DOM and hand back what the tests drive. */
function load(names, exports, extras = {}) {
  const { document, createElement } = makeDom();
  const argNames = ['document', ...Object.keys(extras)];
  const src = [
    'let usageTimer = null;',
    'let drawnSignIns = null;',
    'let drawnOrder = null;',
    'function setDrawn(value, order = null) { drawnSignIns = value; drawnOrder = order; }',
    lift('el'),
    lift('esc'),
    ...names.map(lift),
    `return { ${exports.join(', ')} };`,
  ].join('\n');
  const api = new Function(...argNames, src)(document, ...Object.values(extras));
  return { ...api, document, createElement };
}

/* ----------------------------- when a tick reads ---------------------------- */

test('a tick reads only when the panel is current, on screen and not away in the tray', () => {
  const { shouldPollUsage } = load(['shouldPollUsage'], ['shouldPollUsage']);
  assert.equal(shouldPollUsage({ current: true, tabOn: true, hidden: false }), true);
  assert.equal(shouldPollUsage({ current: false, tabOn: true, hidden: false }), false, 'a superseded render never reads');
  assert.equal(shouldPollUsage({ current: true, tabOn: false, hidden: false }), false, 'another tab is open');
  assert.equal(shouldPollUsage({ current: true, tabOn: true, hidden: true }), false, 'the window is in the tray');
});

test('being on screen must be answered, while being away has to be claimed', () => {
  const { shouldPollUsage } = load(['shouldPollUsage'], ['shouldPollUsage']);
  // The two that permit a read are required to say yes; the one that forbids it has
  // to say so outright. A browser always answers document.hidden, so the asymmetry
  // only ever settles what an unanswerable question means: keep the figures true.
  assert.equal(shouldPollUsage({ current: undefined, tabOn: true, hidden: false }), false, 'an unknown render is not a current one');
  assert.equal(shouldPollUsage({ current: true, tabOn: undefined, hidden: false }), false, 'an unknown tab is not an open one');
  assert.equal(shouldPollUsage({ current: true, tabOn: true, hidden: undefined }), true, 'an unstated visibility is not a claim of being away');
});

/* ------------------------------ one timer only ------------------------------ */

test('each render replaces the poll rather than stacking another one beside it', () => {
  const started = [];
  const cleared = [];
  let nextId = 1;
  const { watchAccountUsage } = load(
    ['USAGE_POLL_MS', 'shouldPollUsage', 'watchAccountUsage', 'refreshVisibleUsage'],
    ['watchAccountUsage'],
    {
      setInterval: (fn, ms) => { const id = nextId++; started.push({ id, fn, ms }); return id; },
      clearInterval: (id) => cleared.push(id),
      isCurrentRender: () => true,
      $: () => ({ classList: { contains: () => true } }),
    },
  );

  // renderAccounts runs again on every push from the main process, so this is the
  // ordinary case, not an edge one: without the clear, a machine left open all day
  // would accumulate a poller per refresh and ask once per render per minute.
  watchAccountUsage(1);
  watchAccountUsage(2);
  watchAccountUsage(3);

  assert.equal(started.length, 3, 'one poll per render');
  assert.deepEqual(started.map((s) => s.ms), [60000, 60000, 60000], 'a minute apart');
  assert.deepEqual(cleared.slice(1), [1, 2], 'each render stops the one before it');
});

test('each tick checks the sign-in lines as well as the usage figures', () => {
  let tick = null;
  const checked = [];
  const { watchAccountUsage } = load(
    ['USAGE_POLL_MS', 'shouldPollUsage', 'watchAccountUsage'],
    ['watchAccountUsage'],
    {
      setInterval: (fn) => { tick = fn; return 1; },
      clearInterval: () => {},
      isCurrentRender: () => true,
      $: () => ({ classList: { contains: () => true } }),
      refreshVisibleUsage: () => {},
      refreshAccountsIfChanged: (seq) => checked.push(seq),
    },
  );
  watchAccountUsage(7);
  tick();
  assert.deepEqual(checked, [7], 'the tick passes its own render along');
});

/* -------------------------- which cards get re-read ------------------------- */

test('every drawn usage card is re-read, and only a card someone is typing in is left alone', () => {
  const { refreshVisibleUsage, document, createElement } = load(['editingIn', 'keepFocus', 'refreshVisibleUsage'], ['refreshVisibleUsage']);
  const calls = [];
  const card = (name) => {
    const host = createElement('div');
    host.className = 'usage-content';
    host.refreshUsage = () => calls.push(name);
    return host;
  };

  const first = card('first');
  const second = card('second');
  const busy = card('busy');
  const box = createElement('input');
  box.type = 'text';
  busy.appendChild(box);
  document.activeElement = box;

  // A node in the panel that never registered a refresher (a tool with no usage
  // source) must be stepped over rather than thrown on.
  const plain = createElement('div');
  plain.className = 'usage-content';

  refreshVisibleUsage();
  assert.deepEqual(calls, ['first', 'second'], 'both idle cards read; the one being typed in is not torn out from under them');

  document.activeElement = null;
  refreshVisibleUsage();
  assert.deepEqual(calls, ['first', 'second', 'first', 'second', 'busy'], 'it is read again once the typing has moved on');

  // A mouse click leaves the focus on what it clicked: a card's Retry button, or the usage
  // area itself. Neither stops that card being read, or its figures froze until the person
  // clicked somewhere else.
  calls.length = 0;
  const retry = createElement('button');
  busy.appendChild(retry);
  document.activeElement = retry;
  refreshVisibleUsage();
  document.activeElement = busy;
  refreshVisibleUsage();
  assert.deepEqual(calls, ['first', 'second', 'busy', 'first', 'second', 'busy']);
});

/* ----------------------- the sign-in line kept current ---------------------- */

/**
 * On 2026-09-17 all three Claude logins died while the Accounts panel sat open. The
 * usage boxes noticed; the sign-in lines kept saying "Signed in" because they were
 * drawn once and never checked again.
 */
function loadSignIns({ fresh, current = true, focused = null, menus = [] }) {
  const redraws = [];
  // A node counts as on the page when it says so; `menus` are the "..." menus drawn there.
  const panel = { contains: (node) => node?.inside === true, querySelectorAll: (sel) => (sel === '.menu' ? menus : []) };
  const api = load(
    ['editingIn', 'signInSignature', 'listOrderSignature', 'accountsWatch', 'refreshAccountsIfChanged'],
    ['signInSignature', 'listOrderSignature', 'refreshAccountsIfChanged', 'setDrawn'],
    {
      sb: { state: async () => { if (fresh instanceof Error) throw fresh; return fresh; } },
      isCurrentRender: () => current,
      $: () => panel,
      renderAccounts: () => redraws.push('redraw'),
    },
  );
  api.document.activeElement = focused;
  return { ...api, redraws };
}

const signedIn = { id: 'claude-default', login: { signedIn: true, level: 'ok', detail: 'Signed in, login valid until 10/13/2026' } };
const signedOut = { id: 'claude-default', login: { signedIn: false, level: 'warn', detail: 'Not signed in' } };

function withDrawn(api, accounts, providers = undefined) {
  api.setDrawn(api.signInSignature(accounts), api.listOrderSignature(providers));
  return api;
}

// The tray menu re-sorts on every pass, and a page drawn once kept the order it was drawn
// in beside a heading saying how the order is decided.
test('the panel is redrawn when the order accounts would be used in has changed', async () => {
  const before = { claude: { id: 'claude', accountOrder: ['second', 'third', 'main'] } };
  const after = { claude: { id: 'claude', accountOrder: ['third', 'main', 'second'] } };
  const moved = withDrawn(loadSignIns({ fresh: { accounts: [signedIn], providers: after } }), [signedIn], before);
  assert.equal(await moved.refreshAccountsIfChanged(1), true);
  assert.deepEqual(moved.redraws, ['redraw']);

  const same = withDrawn(loadSignIns({ fresh: { accounts: [signedIn], providers: before } }), [signedIn], before);
  assert.equal(await same.refreshAccountsIfChanged(1), false, 'the same order is not a change');
});

test('the panel is redrawn when a sign-in has changed since it was drawn', async () => {
  const api = withDrawn(loadSignIns({ fresh: { accounts: [signedOut] } }), [signedIn]);
  assert.equal(await api.refreshAccountsIfChanged(1), true);
  assert.deepEqual(api.redraws, ['redraw']);
});

test('nothing is redrawn while every sign-in still reads the same', async () => {
  const api = withDrawn(loadSignIns({ fresh: { accounts: [{ ...signedIn, label: 'renamed elsewhere' }] } }), [signedIn]);
  assert.equal(await api.refreshAccountsIfChanged(1), false);
  assert.deepEqual(api.redraws, []);
});

test('the order accounts arrive in is not a change', () => {
  const { signInSignature } = loadSignIns({ fresh: null });
  const other = { id: 'claude-account-2', login: { signedIn: true, level: 'ok', detail: 'Signed in' } };
  assert.equal(signInSignature([signedIn, other]), signInSignature([other, signedIn]));
});

test('a superseded render, a failed reading, or someone typing on the page never triggers a redraw', async () => {
  const stale = withDrawn(loadSignIns({ fresh: { accounts: [signedOut] }, current: false }), [signedIn]);
  assert.equal(await stale.refreshAccountsIfChanged(1), false, 'a newer render already owns the panel');

  const broken = withDrawn(loadSignIns({ fresh: new Error('ipc gone') }), [signedIn]);
  assert.equal(await broken.refreshAccountsIfChanged(1), false, 'a failed read is not a sign-out');

  const typing = withDrawn(loadSignIns({ fresh: { accounts: [signedOut] }, focused: { inside: true, tagName: 'INPUT', type: 'text' } }), [signedIn]);
  assert.equal(await typing.refreshAccountsIfChanged(1), false, 'a redraw would wipe what they typed');

  const open = { classList: { contains: (c) => c === 'open' } };
  const choosing = withDrawn(loadSignIns({ fresh: { accounts: [signedOut] }, menus: [open] }), [signedIn]);
  assert.equal(await choosing.refreshAccountsIfChanged(1), false, 'a redraw would close the menu they opened');

  for (const api of [stale, broken, typing, choosing]) assert.deepEqual(api.redraws, []);
});

test('a button a click left the focus on does not stop the page showing a sign-in that landed', async () => {
  // Sign in on a card keeps the focus after the click. Holding the redraw for that left the
  // card saying "Not signed in" until the person clicked somewhere else.
  for (const focused of [{ inside: true, tagName: 'BUTTON' }, { inside: true, tagName: 'INPUT', type: 'checkbox' }]) {
    const api = withDrawn(loadSignIns({ fresh: { accounts: [signedIn] }, focused }), [signedOut]);
    assert.equal(await api.refreshAccountsIfChanged(1), true, focused.tagName);
    assert.deepEqual(api.redraws, ['redraw']);
  }
  const closed = { classList: { contains: () => false } };
  const api = withDrawn(loadSignIns({ fresh: { accounts: [signedIn] }, menus: [closed] }), [signedOut]);
  assert.equal(await api.refreshAccountsIfChanged(1), true, 'a closed menu is no reason to wait');
});

/* ------------- what the person has open, and the keyboard's place ------------ */

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r)); };

/**
 * The real add form, tool list and minute check of Accounts, on the small page in
 * test-support/fake-card-page.js, with a bridge whose sign-ins have changed since the page
 * was drawn. `renderAccounts` is a stand-in that records being asked.
 */
function accountsPage() {
  const document = makeDocument();
  const calls = [];
  const panel = document.createElement('div');
  const seqs = { accounts: 1 };
  const names = ['el', 'esc', 'cardButton', 'ADD_ACCOUNT_NOTE', 'addAccountForm', 'foldRow', 'shelfNote', 'shelfSection',
    'editingIn', 'signInSignature', 'listOrderSignature', 'accountsWatch', 'refreshAccountsIfChanged', 'accountsHoldOver'];
  const pull = lifter(HTML);
  const src = `let drawnSignIns = null;\nlet drawnOrder = null;\n${names.map(pull).join('\n')}\nreturn { ${names.join(', ')}, setDrawn(a, o) { drawnSignIns = a; drawnOrder = o; } };`;
  const page = {
    sb: { state: async () => ({ accounts: [signedOut] }) },
    toast: () => {},
    renderAccounts: () => calls.push('redraw'),
    addToolAccount: () => calls.push('addToolAccount'),
    isCurrentRender: (key, seq) => seqs[key] === seq,
    renderSeqs: seqs,
    $: (sel) => (sel === '#tab-accounts' ? panel : null),
  };
  const api = new Function('document', ...Object.keys(page), src)(document, ...Object.values(page));
  api.setDrawn(api.signInSignature([signedIn]), api.listOrderSignature(undefined));
  return { ...api, document, panel, calls };
}

test('an open "+ Add ... account" form keeps its typed name through the minute check, whatever has the focus, and the change is drawn once it closes', async () => {
  const page = accountsPage();
  const section = page.document.createElement('section');
  const add = page.el('button', 'addbtn', '+ Add Claude Code account');
  section.appendChild(add);
  page.panel.appendChild(section);
  // A Details button on another card, somewhere else on the page.
  const elsewhere = page.panel.appendChild(page.cardButton('Details', () => {}));
  page.addAccountForm({ id: 'claude', name: 'Claude Code' }, add);
  const form = byClass(page.panel, 'add-account-form')[0];
  byClass(form, 'account-name-input')[0].value = 'Work';
  for (const [where, focus] of [['Add and sign in', () => button(form, 'Add and sign in').focus()], ['Details', () => elsewhere.focus()], ['nothing', () => { page.document.activeElement = null; }]]) {
    focus();
    assert.equal(await page.refreshAccountsIfChanged(1), false, `held with the focus on ${where}`);
  }
  assert.deepEqual(page.calls, [], 'nothing drawn while the form is open');
  assert.equal(byClass(page.panel, 'add-account-form')[0], form, 'the form is still there');
  assert.equal(byClass(form, 'account-name-input')[0].value, 'Work', 'with the name typed in it');
  await button(form, 'Cancel').click();
  await settle();
  assert.deepEqual(page.calls, ['redraw'], 'Cancel draws the change held back, once');
  assert.equal(byClass(page.panel, 'add-account-form').length, 0);
});

test('a "+ Add another tool" list the person opened holds the minute check until it is closed, and one drawn open does not', async () => {
  const page = accountsPage();
  const shelf = page.panel.appendChild(page.shelfSection([{ id: 'qwen', name: 'Qwen Code', note: null }], false, []));
  const [toggle, list] = shelf.children;
  await toggle.click();
  assert.equal(list.classList.contains('open'), true);
  button(list, 'Add account').focus();
  assert.equal(await page.refreshAccountsIfChanged(1), false, 'held with the focus on a button in the list');
  page.document.activeElement = null;
  assert.equal(await page.refreshAccountsIfChanged(1), false, 'held with the focus nowhere');
  assert.deepEqual(page.calls, []);
  await toggle.click();
  await settle();
  assert.deepEqual(page.calls, ['redraw'], 'closing it draws the change held back, once');

  // With nothing registered the list is drawn open, and a drawing opens it again, so it holds nothing.
  const fresh = accountsPage();
  fresh.panel.appendChild(fresh.shelfSection([{ id: 'qwen', name: 'Qwen Code', note: null }], true, []));
  assert.equal(await fresh.refreshAccountsIfChanged(1), true);
  assert.deepEqual(fresh.calls, ['redraw']);
});

test('a drawing of Accounts puts the keyboard back on the same card\'s control without scrolling; a control that is gone, or a focus moved on, is left alone', () => {
  const document = makeDocument();
  const { keepFocus } = new Function('document', `${lifter(HTML)('keepFocus')}\nreturn { keepFocus };`)(document);
  const panel = document.createElement('div');
  // One tool's section with two cards, as renderAccounts draws them: each card and section is
  // named by its aria-labelledby, and both cards have a Details button.
  const drawing = (offerSignIn) => {
    const section = document.createElement('section');
    section.setAttribute('aria-labelledby', 'provider-claude');
    for (const id of ['work', 'personal']) {
      const card = section.appendChild(document.createElement('article'));
      card.setAttribute('aria-labelledby', `account-claude-${id}`);
      card.appendChild(document.createElement('button', 'Details'));
      if (offerSignIn) card.appendChild(document.createElement('button', 'Sign in'));
    }
    section.appendChild(document.createElement('button', '+ Add Claude Code account'));
    return [document.createElement('button', 'Show details'), section];
  };
  const draw = (offerSignIn = false) => {
    const putFocusBack = keepFocus(panel);
    panel.replaceChildren(...drawing(offerSignIn));
    putFocusBack();
  };
  const card = (id) => panel.children[1].children.find((c) => c.attrs['aria-labelledby'] === `account-claude-${id}`);
  draw(true);
  const details = card('personal').children[0];
  details.focus();
  draw(true);
  assert.notEqual(document.activeElement, details);
  assert.equal(document.activeElement, card('personal').children[0], 'Personal\'s Details, not Work\'s');
  assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
  for (const label of ['Show details', '+ Add Claude Code account']) {
    const control = [panel.children[0], panel.children[1].children[2]].find((n) => n.textContent === label);
    control.focus();
    draw(true);
    assert.equal(document.activeElement.textContent, label);
    assert.ok(panel.contains(document.activeElement), label);
  }
  // Work's Sign in is not in the next drawing: the focus is left where it was.
  const signIn = card('work').children[1];
  signIn.focus();
  draw(false);
  assert.equal(document.activeElement, signIn);
  // The person moved on while the page was being drawn.
  draw(true);
  card('work').children[0].focus();
  const putFocusBack = keepFocus(panel);
  const other = document.createElement('button', 'A tab');
  other.focus();
  panel.replaceChildren(...drawing(true));
  putFocusBack();
  assert.equal(document.activeElement, other);
  // Nothing on the page had the focus: nothing to do.
  assert.doesNotThrow(() => draw(true));
  assert.equal(document.activeElement, other);
  // renderAccounts draws through it.
  assert.ok(lifter(HTML)('renderAccounts').includes('  const putFocusBack = keepFocus(realPanel);\n  realPanel.replaceChildren(...panel.childNodes);\n  putFocusBack();\n'));
});

test('a usage card read again by the minute check keeps the keyboard on the button it was on, without scrolling', async () => {
  const document = makeDocument();
  const names = ['el', 'esc', 'setUsageSummary', 'showUsageState', 'editingIn', 'keepFocus', 'refreshVisibleUsage'];
  const api = new Function('document', `${names.map(lifter(HTML)).join('\n')}\nreturn { ${names.join(', ')} };`)(document);
  const panel = document.createElement('div');
  const host = panel.appendChild(document.createElement('div'));
  host.className = 'usage-content';
  const summary = document.createElement('span');
  document.querySelectorAll = (sel) => (sel === '#tab-accounts .usage-content' ? [host] : []);
  let actions = ['Sign in again', 'Retry'];
  const draw = () => api.showUsageState(host, summary, { title: 'Usage authorization failed', detail: 'Sign in again.', tone: 'warn', actions: actions.map((label) => ({ label, onClick() {} })) });
  let reads = 0;
  host.refreshUsage = async () => {
    reads += 1;
    await null;
    draw();
  };
  draw();
  const signIn = button(host, 'Sign in again');
  signIn.focus();
  api.refreshVisibleUsage();
  await settle();
  assert.equal(reads, 1, 'the card is read again, as before');
  assert.notEqual(document.activeElement, signIn, 'the focus is not left on the button the drawing threw away');
  assert.equal(document.activeElement, button(host, 'Sign in again'));
  assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
  // The next reading offers no such button: the focus is left alone.
  const kept = document.activeElement;
  actions = ['Retry'];
  api.refreshVisibleUsage();
  await settle();
  assert.equal(reads, 2);
  assert.equal(document.activeElement, kept);
});

/* --------------------- the reading against the clock ------------------------ */

const USAGE_HELPERS = [
  'barClass', 'fmtAccountTime', 'setUsageSummary', 'showUsageState',
  'quotaProblemLabel', 'quotaSourceRow', 'renderUsageWindows',
];

function drawn(now) {
  const { renderUsageWindows, createElement } = load(USAGE_HELPERS, ['renderUsageWindows']);
  const host = createElement('div');
  const summary = createElement('span');
  const reading = {
    windows: [{ key: 'session', label: 'Session (5h)', usedPercent: 23, resetsAt: Date.parse('2026-08-31T17:49:00Z') }],
    source: 'token',
    vendor: 'Anthropic',
    observedAt: Date.parse('2026-08-31T16:51:00Z'),
  };
  assert.equal(renderUsageWindows(host, summary, reading, null, now), true);
  const metric = host.children[0].children[0];
  const line = metric.children.find((c) => String(c.className).startsWith('quota-reset'));
  assert.ok(line, 'the card states when the window turns over');
  return line;
}

test('a window still running says when it turns over', () => {
  const line = drawn(Date.parse('2026-08-31T16:51:00Z'));
  assert.ok(line.textContent.startsWith('Resets '), line.textContent);
  assert.equal(line.className, 'quota-reset', 'nothing to flag yet');
});

test('the same reading drawn after its window turned over says so, rather than reading as current', () => {
  // The exact case from 2026-08-31: a session window read at 12:51 and reset at 13:49,
  // still on screen at 14:18 showing the spent window's 23%.
  const line = drawn(Date.parse('2026-08-31T18:18:00Z'));
  assert.ok(line.textContent.startsWith('Reset time passed '), line.textContent);
  assert.match(line.textContent, /reading may be stale/);
  assert.equal(line.className, 'quota-reset past', 'and it is marked, not just worded differently');
});

test('a window that has turned over no longer headlines the card', () => {
  const { renderUsageWindows, createElement } = load(USAGE_HELPERS, ['renderUsageWindows']);
  const host = createElement('div');
  const summary = createElement('span');
  const now = Date.parse('2026-09-14T15:30:00Z');
  const session = { key: 'session', label: 'Session (5h)', usedPercent: 95, resetsAt: Date.parse('2026-09-14T15:20:00Z') };
  const week = { key: 'week', label: 'Week (all models)', usedPercent: 40, resetsAt: Date.parse('2026-09-21T07:00:00Z') };
  const reading = {
    windows: [session, week],
    source: 'token',
    vendor: 'Anthropic',
    observedAt: Date.parse('2026-09-14T15:00:00Z'),
    cached: true,
    refreshError: 'rate-limited',
  };

  renderUsageWindows(host, summary, reading, null, now);
  assert.equal(summary.textContent, 'Week (all models): 40% used', 'the spent session has reset, so the week is where it stands');

  renderUsageWindows(host, summary, { ...reading, windows: [session] }, null, now);
  assert.equal(summary.textContent, 'Reset since this reading', 'no figure left that describes a running window');
  assert.equal(summary.className, 'usage-summary warn');
});

test('the moment of drawing is the caller\'s to state, so the verdict cannot be frozen at first draw', () => {
  const before = drawn(Date.parse('2026-08-31T17:48:59Z'));
  const after = drawn(Date.parse('2026-08-31T17:49:01Z'));
  assert.notEqual(before.textContent, after.textContent, 'two seconds either side of the turnover read differently');
});
