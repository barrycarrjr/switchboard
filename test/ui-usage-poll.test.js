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
      // keepFocus counts the controls under a card that share the focused one's label.
      querySelectorAll: (sel) => {
        if (sel !== '*') throw new Error(`unsupported selector: ${sel}`);
        const under = (n) => (n.children ?? []).filter((c) => c.tag !== '#text').flatMap((c) => [c, ...under(c)]);
        return under(node);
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
    ['editingIn', 'signInSignature', 'listOrderSignature', 'refreshAccountsIfChanged'],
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
 * The real Accounts drawing (renderAccounts) with its real add form, tool list, minute check
 * and keyboard keeper, on the small page in test-support/fake-card-page.js. What the page
 * draws around them (the account cards, Getting started, Antigravity) is stood in for, and
 * each card is just an article named by its account with a Details button. `setAccounts`
 * changes what the bridge says, as a sign-in finished elsewhere would.
 */
function accountsDrawing({ tools = ['claude', 'codex', 'gemini'] } = {}) {
  const document = makeDocument();
  const realPanel = document.createElement('div');
  const ver = document.createElement('span');
  const purpose = document.createElement('div');
  const NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', qwen: 'Qwen Code' };
  const providers = () => Object.fromEntries(tools.map((id) => [id, { id, name: NAMES[id] }]));
  let accounts = [{ ...signedIn, provider: 'claude', label: 'Main' }];
  // Each card drawn, with whether it was told to keep the color square's space.
  const drawnCards = [];
  const page = {
    sb: {
      state: async () => ({ version: '0.0.0', accounts, providers: providers(), cards: {}, signInWaits: [] }),
      candidates: async () => [],
      antigravity: async () => ({ onAccounts: true }),
      presence: async () => [],
    },
    beginRender: () => 1,
    isCurrentRender: () => true,
    renderSeqs: { accounts: 1 },
    $: (sel) => ({ '#tab-accounts': realPanel, '#ver': ver, '#purpose': purpose })[sel] ?? null,
    localStorage: { getItem: () => null, setItem: () => {} },
    tabSubtabs: () => document.createElement('nav'),
    accountsPageTop: () => ({}),
    accountsPageHead: () => [],
    ACCOUNTS_NOTE: '',
    accountsInListOrder: (list) => list,
    accountsSectionSummary: () => '',
    putOnListButton: () => null,
    copyT3ColorsLink: () => null,
    runOutLineFor: () => null,
    accountCard: (p, a, view, opts) => {
      drawnCards.push([a.label, opts?.keepDotSpace === true]);
      const card = document.createElement('article');
      card.setAttribute('aria-labelledby', `account-${p.id}-${a.id}`);
      card.appendChild(document.createElement('button', 'Details'));
      return card;
    },
    candidateCard: () => document.createElement('article'),
    signInWaitCard: () => document.createElement('div'),
    watchSignInWait: () => {},
    antigravitySection: () => document.createElement('section'),
    presenceSection: () => document.createElement('section'),
    antigravityShelfRow: () => document.createElement('div'),
    setCardFolded: () => {},
    purposeShown: () => false,
    watchAccountUsage: () => {},
    toast: () => {},
    addToolAccount: () => {},
    // For "Add account" on a Tools card (openAddAccount), which lands on this page.
    openTab: () => {},
    CSS: { escape: (s) => String(s) },
  };
  // openAddAccount finds its place with the two attribute selectors below, asked of the whole
  // document; this small page answers those two from the drawn Accounts panel.
  document.querySelector = (sel) => {
    const m = /^#tab-accounts (section|\.tool-row)\[([\w-]+)="([^"]*)"\]$/.exec(sel);
    assert.ok(m, `a selector this page answers: ${sel}`);
    const fits = (n) => (m[1] === 'section' ? n.tag === 'section' : n.className.split(' ').includes('tool-row')) && n.getAttribute(m[2]) === m[3];
    return realPanel.querySelectorAll('*').find(fits) ?? null;
  };
  const names = ['el', 'esc', 'safeColor', 'cardButton', 'ADD_ACCOUNT_NOTE', 'addAccountForm', 'accountsOpen', 'CARD_CHEVRON', 'foldToggle', 'foldRow', 'shelfNote', 'shelfSection',
    'toolSection', 'splitToolsByPresence', 'reopenAddForms', 'editingIn', 'keepFocus', 'signInSignature', 'listOrderSignature',
    'refreshAccountsIfChanged', 'renderAccounts', 'addAccountTarget', 'openAddAccount'];
  const src = `let drawnSignIns = null;\nlet drawnOrder = null;\nlet t3Colors = {};\nlet gettingStartedShow = null;\n${names.map(lifter(HTML)).join('\n')}\nreturn { ${names.join(', ')} };`;
  const api = new Function('document', ...Object.keys(page), src)(document, ...Object.values(page));
  return {
    ...api,
    document,
    panel: realPanel,
    setAccounts: (list) => { accounts = list; },
    drawnCards,
    addTool: (id) => { tools = [...tools, id]; },
  };
}

test('a tool\'s cards keep the color square\'s empty space only when one of that tool\'s accounts has a color', async () => {
  const page = accountsDrawing();
  page.setAccounts([
    { ...signedIn, id: 'claude-main', provider: 'claude', label: 'Main' },
    { ...signedIn, id: 'claude-spare', provider: 'claude', label: 'Spare', color: '#2563eb' },
    { ...signedIn, id: 'codex-main', provider: 'codex', label: 'Codex main' },
    { ...signedIn, id: 'codex-spare', provider: 'codex', label: 'Codex spare', color: 'not a color' },
  ]);
  await page.renderAccounts();
  assert.deepEqual(page.drawnCards, [['Main', true], ['Spare', true], ['Codex main', false], ['Codex spare', false]]);
});

test('every drawing of Accounts, the minute check included, draws an opened "Add another tool" list and an open add form again, with the name typed in it and the keyboard back in its box', async () => {
  const page = accountsDrawing();
  await page.renderAccounts();
  const shelfList = () => byClass(page.panel, 'tool-shelf')[0];
  const nameBox = () => byClass(page.panel, 'account-name-input')[0];
  assert.equal(shelfList().classList.contains('open'), false, 'drawn closed while a tool has accounts');
  await button(page.panel, 'Add another tool').click();
  await button(page.panel, '+ Add Claude Code account').click();
  const typed = nameBox();
  assert.equal(page.document.activeElement, typed, 'the form opens with the keyboard in its box');
  typed.value = 'Work';
  await typed.fire('input');

  // A sign-in changes elsewhere while the keyboard is on a card's Details button.
  const details = button(page.panel, 'Details');
  details.focus();
  page.setAccounts([{ ...signedOut, provider: 'claude', label: 'Main' }]);
  assert.equal(await page.refreshAccountsIfChanged(1), true, 'the minute check draws the change at once');
  await settle();
  assert.notEqual(nameBox(), typed, 'the page was drawn again');
  assert.equal(shelfList().classList.contains('open'), true, 'the list the person opened is open in the new drawing');
  assert.equal(button(page.panel, 'Add another tool').attrs['aria-expanded'], 'true');
  assert.equal(nameBox().value, 'Work', 'the form is open again with the name typed in it');
  assert.equal(button(page.panel, '+ Add Claude Code account'), undefined, 'in place of its button');
  assert.notEqual(page.document.activeElement, details);
  assert.equal(page.document.activeElement, button(page.panel, 'Details'), 'the drawing did not take the keyboard into the form');
  assert.equal(await page.refreshAccountsIfChanged(1), false, 'and the change is drawn only once');

  // A drawing asked for by anything else (a refresh from the main process, a sign-in wait
  // ending) while the person is typing in the box.
  nameBox().focus();
  const box = nameBox();
  await page.renderAccounts();
  assert.notEqual(nameBox(), box);
  assert.equal(nameBox().value, 'Work');
  assert.equal(page.document.activeElement, nameBox(), 'the keyboard is back in the name box');
  assert.equal(shelfList().classList.contains('open'), true);

  // What the person closes stays closed.
  await button(page.panel, 'Cancel').click();
  await button(page.panel, 'Add another tool').click();
  await page.renderAccounts();
  assert.equal(byClass(page.panel, 'add-account-form').length, 0, 'a cancelled form is not drawn again');
  assert.ok(button(page.panel, '+ Add Claude Code account'));
  assert.equal(shelfList().classList.contains('open'), false, 'a list closed again is drawn closed');
});

test('with nothing registered, the tool list is drawn open until the person closes it', async () => {
  const page = accountsDrawing();
  page.setAccounts([]);
  await page.renderAccounts();
  const shelfList = () => byClass(page.panel, 'tool-shelf')[0];
  assert.equal(shelfList().classList.contains('open'), true, 'the catalogue is the page');
  await page.renderAccounts();
  assert.equal(shelfList().classList.contains('open'), true);
  await button(page.panel, 'Add another tool').click();
  await page.renderAccounts();
  assert.equal(shelfList().classList.contains('open'), false);
});

test('"Add account" on a Tools card opens its tool\'s add form on Accounts, and every later drawing keeps it there with the list open', async () => {
  const page = accountsDrawing();
  await page.renderAccounts();
  const shelfList = () => byClass(page.panel, 'tool-shelf')[0];
  const row = (id) => byClass(page.panel, 'tool-row').find((r) => r.getAttribute('data-tool') === id);
  const nameBox = () => byClass(page.panel, 'account-name-input')[0];

  // Gemini CLI has no account yet, so it is a row inside the folded "Add another tool" list.
  assert.equal(shelfList().classList.contains('open'), false);
  await page.openAddAccount({ id: 'gemini', name: 'Gemini CLI' });
  assert.equal(shelfList().classList.contains('open'), true, 'the list is opened');
  assert.ok(byClass(row('gemini'), 'add-account-form').length, 'the add form is in Gemini CLI\'s own row');
  assert.equal(page.document.activeElement, nameBox(), 'with the keyboard in its box');
  nameBox().value = 'Work';
  await nameBox().fire('input');

  await page.renderAccounts();
  assert.equal(shelfList().classList.contains('open'), true, 'the next drawing keeps the list open');
  assert.equal(byClass(row('gemini'), 'add-account-form').length, 1, 'and the form in the same row');
  assert.equal(nameBox().value, 'Work', 'with the name typed in it');

  // A tool with a section of its own: its "+ Add" button opens the form there, and it stays.
  await button(page.panel, 'Cancel').click();
  await page.openAddAccount({ id: 'claude', name: 'Claude Code' });
  await page.renderAccounts();
  const claude = page.panel.children.find((c) => c.getAttribute('aria-labelledby') === 'provider-claude');
  assert.equal(byClass(claude, 'add-account-form').length, 1, 'Claude Code\'s form is drawn again in its section');
  assert.equal(button(page.panel, '+ Add Claude Code account'), undefined);
});

test('a form open for a tool with no section is drawn again at the button it was opened at: Getting started\'s or its row under "Add another tool"', () => {
  for (const inShelf of [false, true]) {
    const page = accountsDrawing();
    const { document } = page;
    const panel = document.createElement('div');
    const start = panel.appendChild(document.createElement('button', '+ Claude Code'));
    start.dataset.addTool = 'claude';
    const shelf = panel.appendChild(document.createElement('div'));
    shelf.className = 'tool-shelf open';
    const rowButton = shelf.appendChild(document.createElement('div')).appendChild(document.createElement('button', 'Add account'));
    rowButton.dataset.addTool = 'claude';
    page.accountsOpen.forms.set('claude', { tool: { id: 'claude', name: 'Claude Code' }, name: 'Work', inShelf });
    page.reopenAddForms(panel);
    const form = byClass(panel, 'add-account-form')[0];
    assert.equal(Boolean(form.closest('.tool-shelf')), inShelf, inShelf ? 'in the row it was opened in' : 'in Getting started, where it was opened');
    assert.equal(byClass(form, 'account-name-input')[0].value, 'Work');
  }
});

test('two controls with the same label in one place keep the keyboard on the same one through a drawing, and on neither when their number changes', async () => {
  // Every row under "Add another tool" has an "Add account" button, in no card of its own.
  const page = accountsDrawing({ tools: ['claude', 'codex', 'gemini'] });
  await page.renderAccounts();
  await button(page.panel, 'Add another tool').click();
  const rowButton = (name) => byClass(page.panel, 'tool-row').find((row) => row.textContent.startsWith(name)).children[1];
  const gemini = rowButton('Gemini CLI');
  gemini.focus();
  await page.renderAccounts();
  assert.notEqual(page.document.activeElement, gemini);
  assert.equal(page.document.activeElement, rowButton('Gemini CLI'), 'Gemini CLI\'s Add account, not Codex\'s');
  // A tool joins the list: which "Add account" is the same one cannot be told, so the focus is left alone.
  const before = page.document.activeElement;
  page.addTool('qwen');
  await page.renderAccounts();
  assert.equal(byClass(page.panel, 'tool-row').length, 3);
  assert.equal(page.document.activeElement, before, 'not moved onto another row\'s button');

  // Two waiting cards of one tool, whose buttons share a label inside the tool's section.
  const document = makeDocument();
  const { keepFocus } = new Function('document', `${lifter(HTML)('keepFocus')}\nreturn { keepFocus };`)(document);
  const area = document.createElement('div');
  const waits = (ids) => {
    const section = document.createElement('section');
    section.setAttribute('aria-labelledby', 'provider-claude');
    for (const id of ids) {
      const box = section.appendChild(document.createElement('div'));
      box.dataset.waitFor = id;
      box.appendChild(document.createElement('button', 'Stop waiting'));
    }
    return section;
  };
  const draw = (ids) => {
    const putFocusBack = keepFocus(area);
    area.replaceChildren(waits(ids));
    putFocusBack();
  };
  const stop = (id) => area.children[0].children.find((box) => box.dataset.waitFor === id).children[0];
  draw(['work', 'personal']);
  stop('personal').focus();
  draw(['work', 'personal']);
  assert.equal(document.activeElement, stop('personal'), 'Personal\'s Stop waiting, not Work\'s');
  const kept = document.activeElement;
  draw(['personal']);
  assert.equal(document.activeElement, kept, 'one wait gone: left alone rather than guessed');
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
  // The focus waits for the card's drawing only because each real card's refreshUsage hands
  // back fillQuota's promise, which settles once the card is drawn again. A block body that
  // dropped it would put the focus back before the drawing, which then throws it away.
  for (const card of ['accountCard', 'antigravitySection']) {
    const body = lifter(HTML)(card);
    assert.ok(body.includes('\n    usage.content.refreshUsage = () => fillQuota(1, false);\n'), `${card} hands back the reading's promise`);
    assert.ok(body.includes('\n    const fillQuota = async ('), `${card}: a promise that settles after the drawing`);
  }
});

/* --------------------- the reading against the clock ------------------------ */

const USAGE_HELPERS = [
  'meterTone', 'stripMeters', 'barClass', 'fmtAccountTime', 'setUsageSummary', 'showUsageState',
  'quotaProblemLabel', 'quotaSourceRow', 'renderUsageWindows',
];

function drawn(now) {
  const { renderUsageWindows, createElement } = load(USAGE_HELPERS, ['renderUsageWindows']);
  const host = createElement('div');
  const summary = createElement('span');
  // The five-hour and weekly meters are the card's strip, so the Usage area lists the rest:
  // here a model's own week, which carries the reset being checked.
  const reading = {
    windows: [
      { key: 'session', label: 'Session (5h)', usedPercent: 10 },
      { key: 'week', label: 'Week (all models)', usedPercent: 5 },
      { key: 'week_opus', label: 'Week (Opus)', usedPercent: 23, resetsAt: Date.parse('2026-08-31T17:49:00Z') },
    ],
    source: 'token',
    vendor: 'Anthropic',
    observedAt: Date.parse('2026-08-31T16:51:00Z'),
  };
  assert.equal(renderUsageWindows(host, summary, reading, null, now), true);
  assert.equal(host.children[0].children.length, 1, 'only the meter the strip does not show');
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
  assert.equal(summary.textContent, '', 'the strip shows both meters, so the Usage heading does not say one of them a second time');

  renderUsageWindows(host, summary, { ...reading, windows: [session] }, null, now);
  assert.equal(summary.textContent, 'Reset since this reading', 'no figure left that describes a running window');
  assert.equal(summary.className, 'usage-summary warn');
});

test('the moment of drawing is the caller\'s to state, so the verdict cannot be frozen at first draw', () => {
  const before = drawn(Date.parse('2026-08-31T17:48:59Z'));
  const after = drawn(Date.parse('2026-08-31T17:49:01Z'));
  assert.notEqual(before.textContent, after.textContent, 'two seconds either side of the turnover read differently');
});

test('an open card says each reading once: the strip shows its meters, and the Usage area neither headlines nor lists them again', () => {
  const { renderUsageWindows, createElement } = load(USAGE_HELPERS, ['renderUsageWindows']);
  const host = createElement('div');
  const summary = createElement('span');
  const reading = {
    windows: [
      { key: 'session', label: 'Five-hour', usedPercent: 30 },
      { key: 'week', label: 'Week (all models)', usedPercent: 18 },
      { key: 'week_sonnet', label: 'Week (Sonnet)', usedPercent: 4 },
      { key: 'extra', label: 'Extra usage', usedPercent: null, valueLabel: 'Not enabled' },
    ],
    source: 'token',
    vendor: 'Anthropic',
    observedAt: Date.now(),
  };
  renderUsageWindows(host, summary, reading);
  assert.equal(summary.textContent, '', 'no "Week (all models): 18% used" heading over the strip that says it');
  const labels = host.children[0].children.map((m) => m.children[0].children[0].innerHTML);
  assert.deepEqual(labels, ['Week (Sonnet)', 'Extra usage'], 'only what the strip does not show');
});
