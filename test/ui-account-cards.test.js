import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountBadge } from '../core/state-tones.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';
import { button, byClass, lifter, lines, makeDocument, outline, walk } from '../test-support/fake-card-page.js';
import { ADD_ACCOUNT_NOTE as CORE_ADD_ACCOUNT_NOTE, accountCardView, antigravityForWindow, createSignInWaits, signInWaitViews } from '../core/account-cards.js';
import { runOutView } from '../core/everyday.js';
import { PROVIDERS as TOOL_DEFS } from '../core/accounts.js';
import { switchingListView } from '../core/switching-list.js';
import { usageReporting } from '../core/usage-reading.js';

/**
 * Every line the account card work drew or wired in the window. The page helpers are lifted
 * out of index.html by text and run against a small DOM that records every attribute,
 * property, style and listener, fed with what core really sends (core/account-cards.js).
 * Each drawing is compared whole, as one outline, so a node, an attribute or a listener that
 * goes missing fails here; each listener is then fired to check what it does. The few lines
 * inside the big render functions, which need the whole app to run, are pinned at source at
 * the end, with the stylesheet rules.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = pageText('window');
// Read with its comments taken out, so a pinned line that is commented out fails here.
const HTML = pageWithoutComments(RAW);
const lift = lifter(HTML);

const EMAIL = ['you', 'example.com'].join('@');
const signedIn = (extra = {}) => ({ signedIn: true, level: 'ok', detail: 'Signed in', ...extra });
const signedOut = () => ({ signedIn: false, level: 'warn', detail: 'Not signed in' });
// main.js gives each tool its accounts' badges from core (core/state-tones.js accountBadge).
const CLAUDE = { id: 'claude', name: 'Claude Code', installed: true, hasQuota: false, quotaNote: 'No reading here.', usageTitle: 'Usage not reported', canSignOut: true, followsLanes: false, activeAccountId: 'claude-work', badges: { 'claude-work': accountBadge({ current: true }) } };

const HELPERS = ['el', 'esc', 'ipcErrorText', 'signInFailed', 'commandHtml', 'CARD_CHEVRON', 'NOTE_FOLD_AT', 'noteFold', 'emptyState', 'meterTone', 'stripMeters', 'STATUS_TONES', 'statusTone', 'statusMark', 'accountBadgeMark', 'fieldBox', 'safeColor', 'colorDot', 'accountDot', 'cardStartsFolded', 'setCardFolded', 'setAllCardsFolded', 'detailsCardShell', 'cardShell',
  'cardButton', 'cardArea', 'cardUsage', 'cardSignIn', 'setUsageSummary', 'showUsageState', 'accountBadge', 'attachMenu', 'closeMenus',
  'cardStateMark', 'cardLines', 'placeMenu', 'accountCard', 'ADD_ACCOUNT_NOTE', 'signInWaitCard', 'answerSignInWait', 'signInWatches',
  'watchSignInWait', 'themeChoiceStep', 'runOutChoiceGroup', 'antigravityInstallButton', 'antigravityShelfRow', 'MARK', 'healthCheckRow',
  'toolSection', 'antigravitySection'];

/**
 * The helpers above, run with a stand-in bridge (`sb`) and stand-ins for the rest of the
 * page, all recording what they were asked in `calls`.
 */
function load({ sb: sbOver = {}, page: pageOver = {} } = {}) {
  const document = makeDocument();
  const calls = [];
  const toasts = [];
  const record = (name, answer) => (...args) => { calls.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; };
  const stored = new Map();
  const sb = {
    signin: record('signin', async () => ({ ok: true })),
    stopWaiting: record('stopWaiting', async () => ({ ok: true })),
    setActive: record('setActive', async () => ({ ok: true })),
    rename: record('rename', async () => ({ ok: true })),
    signout: record('signout', async () => ({ ok: true, detail: 'Signed out.' })),
    removeAccount: record('removeAccount', async () => ({ ok: true })),
    openTerminal: record('openTerminal', async () => ({ ok: true })),
    openPath: record('openPath'),
    answerListQuestion: record('answerListQuestion', async () => ({ ok: true })),
    install: record('install', async () => ({ ok: true, cmd: 'npm install -g example' })),
    antigravity: record('antigravity', async () => ({ cliInstalled: true })),
    fix: record('fix', async () => ({ ok: true, did: 'A terminal has opened.' })),
    state: record('state', async () => ({ signInWaits: [] })),
    ...sbOver,
  };
  const listeners = [];
  const page = {
    toast: (m) => toasts.push(m),
    // A message with something to act on stays under the tabs (actionNote); the tests read
    // it beside the toasts, with its command after the words.
    actionNote: (m, o) => toasts.push(o?.command ? `${m} ${o.command}` : m),
    renderAccounts: record('renderAccounts'),
    renderHealth: record('renderHealth'),
    openColorPicker: record('openColorPicker'),
    chooseWatchMode: record('chooseWatchMode'),
    pollUntil: record('pollUntil'),
    confirm: record('confirm', true),
    t3Colors: {},
    localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) },
    window: {
      innerHeight: 761,
      innerWidth: 544,
      addEventListener: (ev, fn, capture) => listeners.push([ev, fn, capture]),
      removeEventListener: (ev, fn) => { const i = listeners.findIndex((l) => l[0] === ev && l[1] === fn); if (i >= 0) listeners.splice(i, 1); },
    },
    ...pageOver,
  };
  const helpers = HELPERS.filter((n) => !(n in pageOver));
  const src = `${helpers.map((n) => lift(n)).join('\n')}\nreturn { ${helpers.join(', ')} };`;
  const api = new Function('document', 'sb', ...Object.keys(page), src)(document, sb, ...Object.values(page));
  return { ...api, document, calls, toasts, stored, listeners, names: () => calls.map((c) => c[0]) };
}

const tick = () => new Promise((r) => setImmediate(r));

// ---- the card head with Details

test('a card on Accounts starts folded unless it needs the person or was opened last time', () => {
  const { cardStartsFolded } = load();
  assert.equal(cardStartsFolded(false, 'true'), false, 'a card that needs the person is open whatever was saved');
  assert.equal(cardStartsFolded(true, null), true);
  assert.equal(cardStartsFolded(null, null), true, 'folded by default');
  assert.equal(cardStartsFolded(true, 'false'), false, 'opened by the person last time');
  assert.equal(cardStartsFolded(true, 'true'), true);
});

test('folding a card says so on its Details button and, given storage, is remembered by the card name', () => {
  const { setCardFolded, document, stored } = load();
  const card = document.createElement('article');
  card.setAttribute('aria-labelledby', 'account-claude-work');
  const more = document.createElement('button');
  setCardFolded(card, more, true, { setItem: (k, v) => stored.set(k, v) });
  assert.equal(card.className, 'compact');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  assert.equal(stored.get('sb-card-compact:account-claude-work'), 'true');
  setCardFolded(card, more, false, { setItem: (k, v) => stored.set(k, v) });
  assert.equal(card.className, '');
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  assert.equal(stored.get('sb-card-compact:account-claude-work'), 'false');
  // No button and no storage are both allowed, and storage that throws costs nothing.
  setCardFolded(card, null, true, null);
  assert.equal(card.className, 'compact');
  setCardFolded(card, more, false, { setItem: () => { throw new Error('full'); } });
  assert.equal(card.className, '');
});

test('the Details card head puts the name and its buttons on one row, then the lines, then the folder', () => {
  const { cardShell, document, stored } = load();
  const extra = document.createElement('span');
  extra.className = 'extra';
  const line = document.createElement('div');
  line.className = 'head-line';
  const action = document.createElement('button');
  action.className = 'act';
  const { card, name } = cardShell({
    titleId: 'account-claude-work', title: 'Work', badge: 'NEW TERMINALS', folder: 'D:\\work\\.claude', actions: [action], accent: true,
    color: '#2563EB', onColor: () => {}, details: true, compact: true, titleExtra: extra, lines: [line],
  });
  assert.equal(name.id, 'account-claude-work');
  assert.equal(outline(card), lines(`
    article.acct.account-card.is-default.has-color.compact aria-labelledby=account-claude-work style.--acct-color=#2563eb
      header.account-head.stacked on:click
        div.head-row
          div.account-title
            button.account-dot type=button title=Shown in #2563eb. Click to change it aria-label=Color for Work style.--acct-color=#2563eb on:click
            h3.account-name id=account-claude-work "Work"
            span.badge.default-badge "NEW TERMINALS"
            span.extra
          div.account-actions
            button.act
            button.details-btn type=button aria-label=Details for Work aria-expanded=false on:click "Details<svg viewBox=\\"0 0 24 24\\" aria-hidden=\\"true\\"><path d=\\"M6 9l6 6 6-6\\"/></svg>"
        div.head-line
        button.account-path type=button title=Open folder: D:\\work\\.claude aria-label=Open Work folder: D:\\work\\.claude on:click "D:\\\\work\\\\.claude"
  `));
  assert.equal(stored.size, 0, 'drawing a card saves nothing');
});

// test('Details opens and folds only its own card, remembered, and so does a click on the head outside a button', async () => {
// Details folds every card on the page since that was asked back (2026-12-19); a card
// that is on no page yet has only itself to fold.
test('Details opens and folds a card on no page, remembered for the page, and so does a click on the head outside a button', async () => {
  const { cardShell, stored } = load();
  const { card } = cardShell({ titleId: 'a', title: 'Work', details: true });
  const more = byClass(card, 'details-btn')[0];
  const click = await more.fire('click');
  assert.equal(click.stopped, true, 'the head under it does not fold the card straight back');
  assert.equal(card.classList.contains('compact'), false);
  assert.equal(more.getAttribute('aria-expanded'), 'true');
  // assert.equal(stored.get('sb-card-compact:a'), 'false');
  assert.equal(stored.get('sb-compact-cards'), 'false');
  const head = card.children[0];
  await head.fire('click', { target: more });
  assert.equal(card.classList.contains('compact'), false, 'a click on a button in the head is that button\'s');
  await head.fire('click', { target: head });
  assert.equal(card.classList.contains('compact'), true);
  // assert.equal(stored.get('sb-card-compact:a'), 'true');
  assert.equal(stored.get('sb-compact-cards'), 'true');
  assert.equal(stored.has('sb-card-compact:a'), false, 'nothing is kept for one card on its own');
});

test('Details on one card folds or opens every card on the page, under every tool, and rewords Show details', async () => {
  const { cardShell, el, stored } = load();
  const page = el('div', 'panel on');
  const allBtn = page.appendChild(el('button', 'btn cards-fold-all', 'Show details'));
  const claude = page.appendChild(el('div', 'account-grid'));
  const codex = page.appendChild(el('div', 'account-grid'));
  const work = claude.appendChild(cardShell({ titleId: 'w', title: 'Work', details: true }).card);
  const needs = claude.appendChild(cardShell({ titleId: 'n', title: 'Needs', details: true, compact: false }).card);
  const other = codex.appendChild(cardShell({ titleId: 'o', title: 'Default', details: true }).card);
  const elsewhere = el('div', 'panel').appendChild(cardShell({ titleId: 'x', title: 'Elsewhere', details: true }).card);
  const cards = [work, needs, other];
  const folded = () => cards.map((c) => c.classList.contains('compact'));
  const expanded = () => cards.map((c) => byClass(c, 'details-btn')[0].getAttribute('aria-expanded'));
  assert.deepEqual(folded(), [true, false, true], 'drawn folded, except the card that needs the person');

  await byClass(work, 'details-btn')[0].fire('click');
  assert.deepEqual(folded(), [false, false, false], 'opening one opens them all');
  assert.deepEqual(expanded(), ['true', 'true', 'true']);
  assert.equal(allBtn.textContent, 'Hide details');
  assert.equal(allBtn.dataset.folded, 'false', 'so its next click folds them');
  assert.equal(stored.get('sb-compact-cards'), 'false');

  await needs.children[0].fire('click', { target: needs.children[0] });
  assert.deepEqual(folded(), [true, true, true], 'folding one folds them all, the one that needs the person too');
  assert.deepEqual(expanded(), ['false', 'false', 'false']);
  assert.equal(allBtn.textContent, 'Show details');
  assert.equal(allBtn.dataset.folded, 'true');
  assert.equal(stored.get('sb-compact-cards'), 'true');
  assert.equal(elsewhere.classList.contains('compact'), true, 'a card on another page is left as it was');
  await byClass(other, 'details-btn')[0].fire('click');
  assert.equal(elsewhere.classList.contains('compact'), true);
  assert.deepEqual(folded(), [false, false, false]);
});

test('the card whose Details was clicked stays where it was while the cards above it open', async () => {
  const { cardShell, el } = load();
  const scroller = el('div', 'page');
  const page = scroller.appendChild(el('div', 'panel on'));
  const grid = page.appendChild(el('div', 'account-grid'));
  const above = grid.appendChild(cardShell({ titleId: 'a', title: 'Above', details: true }).card);
  const clicked = grid.appendChild(cardShell({ titleId: 'b', title: 'Clicked', details: true }).card);
  // Where the clicked card is drawn: the card above it is 300 high open and 60 folded.
  clicked.getBoundingClientRect = () => ({ top: (above.classList.contains('compact') ? 160 : 400) - scroller.scrollTop });
  scroller.scrollTop = 50;
  await byClass(clicked, 'details-btn')[0].fire('click');
  assert.equal(above.classList.contains('compact'), false);
  assert.equal(scroller.scrollTop, 290, 'scrolled by the 240 the card above grew');
  assert.equal(clicked.getBoundingClientRect().top, 110, 'drawn where it was clicked');
  await byClass(clicked, 'details-btn')[0].fire('click');
  assert.equal(scroller.scrollTop, 50);
});

// test('a card opened last time opens again, a card that needs the person is open, and the folder button opens the folder', async () => {
test('cards open again when the page was left open, a card that needs the person is open, and the folder button opens the folder', async () => {
  const opened = load();
  // opened.stored.set('sb-card-compact:a', 'false');
  opened.stored.set('sb-compact-cards', 'false');
  assert.equal(opened.cardShell({ titleId: 'a', title: 'Work', details: true }).card.classList.contains('compact'), false);
  const old = load();
  old.stored.set('sb-card-compact:a', 'false');
  assert.equal(old.cardShell({ titleId: 'a', title: 'Work', details: true }).card.classList.contains('compact'), true, 'what one card kept before is not read');
  const needs = load();
  // needs.stored.set('sb-card-compact:a', 'true');
  needs.stored.set('sb-compact-cards', 'true');
  const { card } = needs.cardShell({ titleId: 'a', title: 'Work', details: true, compact: false, folder: 'D:\\w' });
  assert.equal(card.classList.contains('compact'), false);
  await byClass(card, 'account-path')[0].fire('click');
  assert.deepEqual(needs.calls, [['openPath', 'D:\\w']]);
});

test('a Details card with no lines of its own shows the person, if any, as its line', () => {
  const { cardShell } = load();
  const { card } = cardShell({ titleId: 'b', title: 'Antigravity', person: 'Signed in with Google', badge: accountBadge({ out: true }), details: true });
  assert.equal(outline(card.children[0]), lines(`
    header.account-head.stacked on:click
      div.head-row
        div.account-title
          h3.account-name id=b "Antigravity"
          span.badge.default-badge.bad "LIMIT REACHED"
        div.account-actions
          button.details-btn type=button aria-label=Details for Antigravity aria-expanded=false on:click "Details<svg viewBox=\\"0 0 24 24\\" aria-hidden=\\"true\\"><path d=\\"M6 9l6 6 6-6\\"/></svg>"
      div.head-line "<div class=\\"account-person\\">Signed in with Google</div>"
  `));
  assert.equal(cardShell({ titleId: 'c', title: 'X', details: true }).card.children[0].children.length, 1, 'no person, no line');
});

// ---- the state and the lines under the name

test('the state is a dot and core\'s words, and an unknown one says when it was checked', () => {
  const { cardStateMark } = load();
  const card = accountCardView({ tool: CLAUDE, account: { id: 'claude-work', provider: 'claude', label: 'Work' }, login: signedIn(), isDefault: true });
  assert.equal(outline(cardStateMark(card)), lines(`
    span.state.ok
      i
      #text "Signed in"
  `));
  const at = new Date(2026, 11, 17, 15, 45).getTime();
  const unknown = accountCardView({ tool: CLAUDE, account: { id: 'claude-x', provider: 'claude', label: 'X' }, login: null, checkedAt: at });
  const mark = cardStateMark(unknown);
  // Core's unknown tone is the grey Off state, the shared status mark's word for it.
  assert.equal(mark.className, 'state off');
  assert.equal(mark.children[1].textContent, `Sign-in not known · checked ${new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
});

test('the lines under the name: who it is with the state at the end, or the state beside the name and the quiet line', () => {
  const { cardLines } = load();
  const inView = accountCardView({ tool: CLAUDE, account: { id: 'claude-work', provider: 'claude', label: 'Work' }, login: signedIn({ email: EMAIL, plan: 'Max' }), isDefault: true });
  assert.equal(cardLines(inView).map((n) => outline(n)).join('\n'), lines(`
    div.head-line
      div.account-person title=${EMAIL} · Max plan "${EMAIL} · Max plan"
      span.state.ok
        i
        #text "Signed in"
  `));
  const out = accountCardView({ tool: { ...CLAUDE, hasQuota: true }, account: { id: 'claude-personal', provider: 'claude', label: 'Personal' }, login: signedOut() });
  assert.equal(cardLines(out).map((n) => outline(n)).join('\n'), 'div.head-line.quiet "Sign in to see usage."');
  const renew = accountCardView({ tool: CLAUDE, account: { id: 'claude-work', provider: 'claude', label: 'Work' }, login: signedIn({ email: EMAIL, level: 'warn', detail: 'Login expired 1/1/2027. Sign in again' }), isDefault: true });
  assert.equal(cardLines(renew).map((n) => outline(n)).join('\n'), lines(`
    div.head-line
      div.account-person title=${EMAIL} "${EMAIL}"
    div.head-line.quiet "Login expired 1/1/2027. Sign in again."
  `));
});

test('a "..." menu opens fixed below its button, above it when there is no room, and closes when the page scrolls', () => {
  const page = load({ page: { closeMenus: () => page.closed++ } });
  page.closed = 0;
  const { placeMenu, document, listeners } = page;
  const toggle = { getBoundingClientRect: () => ({ top: 100, bottom: 132, right: 500 }) };
  const menu = Object.assign(document.createElement('div'), { offsetHeight: 200 });
  placeMenu(toggle, menu);
  assert.equal(menu.className, '', 'a closed menu is left alone');
  menu.classList.add('open');
  placeMenu(toggle, menu);
  assert.equal(menu.className, 'open floating');
  assert.deepEqual({ ...menu.style }, { top: '136px', right: '44px' });
  const low = { getBoundingClientRect: () => ({ top: 650, bottom: 682, right: 540 }) };
  placeMenu(low, menu);
  assert.deepEqual({ ...menu.style }, { top: '446px', right: '8px' }, 'above, and never past the window edge');
  assert.equal(listeners.length, 2);
  assert.deepEqual(listeners.map((l) => [l[0], l[2]]), [['scroll', true], ['scroll', true]]);
  listeners[0][1]();
  assert.equal(page.closed, 1);
  assert.equal(listeners.length, 1, 'the scroll listener goes with the menu');
});

// ---- the account card

const card = (login, { label = 'Work', id = 'claude-work', tool = CLAUDE, isDefault = id === tool.activeAccountId, offerName = false } = {}) => {
  const account = { id, provider: 'claude', label, home: `D:\\${label}\\.claude`, login };
  return { account, view: accountCardView({ tool, account, login, isDefault, offerName }) };
};

test('a signed-out card draws core\'s view: the state beside the name, Sign in, the menu, its lines, and the sign-in in full', () => {
  const page = load();
  const { account, view } = card(signedOut(), { label: 'Personal', id: 'claude-personal' });
  const drawn = page.accountCard(CLAUDE, account, view);
  assert.equal(outline(drawn.children[0]), lines(`
    header.account-head.stacked on:click
      div.head-row
        div.account-title
          h3.account-name id=account-claude-claude-personal "Personal"
          span.state.warn
            i
            #text "Not signed in"
        div.account-actions
          button.btn.primary type=button title=Opens a terminal where you sign in to Personal on:click "Sign in"
          span.menu-holder
            button.kebab title=More aria-haspopup=true aria-expanded=false aria-label=More for Personal on:click "&#8943;"
            div.menu
              button on:click "Open terminal"
              button on:click "Rename"
              button on:click "Color"
              button.danger on:click "Remove"
          button.details-btn type=button aria-label=Details for Personal aria-expanded=false on:click "Details<svg viewBox=\\"0 0 24 24\\" aria-hidden=\\"true\\"><path d=\\"M6 9l6 6 6-6\\"/></svg>"
      button.account-path type=button title=Open folder: D:\\Personal\\.claude aria-label=Open Personal folder: D:\\Personal\\.claude on:click "D:\\\\Personal\\\\.claude"
  `));
  assert.equal(drawn.className, 'acct account-card compact', 'folded, as the mockup draws it: the head says what to do');
  assert.deepEqual(drawn.children.slice(1).map((n) => n.className), ['account-meter', 'account-area usage-area', 'account-area signin-area warn']);
  assert.equal(byClass(drawn, 'signin-actions').length, 0, 'its buttons are on the head and in the menu now');
});

test('the account new terminals use draws its email line with the state at the end, Open terminal and the menu', () => {
  const page = load();
  const { account, view } = card(signedIn({ email: EMAIL, plan: 'Max' }));
  const drawn = page.accountCard(CLAUDE, account, view);
  assert.equal(drawn.className, 'acct account-card is-default compact');
  const head = drawn.children[0];
  assert.deepEqual(head.children.map((n) => n.className), ['head-row', 'head-line', 'account-path']);
  const actions = byClass(head, 'account-actions')[0];
  assert.deepEqual(actions.children.map((n) => n.className), ['btn', 'menu-holder', 'details-btn']);
  assert.equal(actions.children[0].textContent, 'Open terminal');
  assert.equal(actions.children[0].title, 'Only that window uses Work. Everything else stays as it is.');
  assert.deepEqual(byClass(head, 'menu')[0].children.map((b) => b.textContent), ['Rename', 'Color', 'Sign in again', 'Sign out']);
  assert.equal(byClass(head, 'badge')[0].textContent, 'NEW TERMINALS');
});

test('each button and menu item on a card does what it says', async () => {
  const page = load();
  const { account, view } = card(signedIn(), { label: 'Personal', id: 'claude-personal' });
  const drawn = page.accountCard(CLAUDE, account, view);
  const head = drawn.children[0];
  await button(head, 'Use for new terminals').fire('click');
  await tick();
  assert.deepEqual(page.calls.at(-1), ['setActive', 'claude-personal']);
  assert.equal(page.toasts.at(-1), 'New terminals and apps will use Claude Code: Personal. Running processes are unchanged.');
  await button(head, 'Open terminal').fire('click');
  assert.deepEqual(page.calls.at(-1), ['openTerminal', 'claude', 'claude-personal']);
  const item = (text) => byClass(head, 'menu')[0].children.find((b) => b.textContent === text);
  await item('Sign in again').fire('click', { stopPropagation() {} });
  await tick();
  assert.deepEqual(page.calls.slice(-2), [['signin', 'claude-personal'], ['renderAccounts']], 'the waiting card takes over');
  await item('Color').fire('click', { stopPropagation() {} });
  assert.equal(page.calls.at(-1)[0], 'openColorPicker');
  assert.equal(page.calls.at(-1)[1], byClass(head, 'kebab')[0], 'the chooser opens by the "..." button');
  assert.equal(page.calls.at(-1)[2], account);
  await item('Sign out').fire('click', { stopPropagation() {} });
  await tick();
  assert.match(page.calls.find((c) => c[0] === 'confirm')[1], /^Sign "Personal" out of Claude Code\?/);
  assert.deepEqual(page.calls.slice(-2), [['signout', 'claude-personal'], ['renderAccounts']]);
  assert.equal(page.toasts.at(-1), 'Signed out.');
  await item('Remove').fire('click', { stopPropagation() {} });
  await tick();
  assert.match(page.calls.at(-2)[1], /^Remove "Personal" from Switchboard's list\?/);
  assert.deepEqual(page.calls.at(-1), ['removeAccount', 'claude-personal']);
});

test('a refused confirm does nothing, and a failed call says why', async () => {
  const page = load({ page: { confirm: () => false }, sb: { signin: async () => { throw new Error('gone'); }, setActive: async () => { throw new Error('busy'); } } });
  const { account, view } = card(signedIn(), { label: 'Personal', id: 'claude-personal' });
  const head = page.accountCard(CLAUDE, account, view).children[0];
  const item = (text) => byClass(head, 'menu')[0].children.find((b) => b.textContent === text);
  await item('Sign out').fire('click', { stopPropagation() {} });
  await item('Remove').fire('click', { stopPropagation() {} });
  await tick();
  assert.deepEqual(page.names(), []);
  await item('Sign in again').fire('click', { stopPropagation() {} });
  await button(head, 'Use for new terminals').fire('click');
  await tick();
  assert.deepEqual(page.toasts, ['Could not open sign-in. gone', 'Switch failed: busy']);
  assert.deepEqual(page.names(), [], 'no redraw after a sign-in that did not open');
});

test('a sign-out that ran but left the credential readable is said with the not-working edge, one that worked with the done edge', async () => {
  const said = [];
  let answer = { ok: false, signedIn: true, detail: 'Claude Code ran its sign-out but the credential in this folder is still readable.' };
  const page = load({ sb: { signout: async () => answer }, page: { toast: (m, tone) => said.push([m, tone]) } });
  const { account, view } = card(signedIn(), { label: 'Personal', id: 'claude-personal' });
  const head = page.accountCard(CLAUDE, account, view).children[0];
  const signOut = () => byClass(head, 'menu')[0].children.find((b) => b.textContent === 'Sign out').fire('click', { stopPropagation() {} });
  await signOut();
  await tick();
  answer = { ok: true, signedIn: false, detail: 'Personal is signed out.' };
  await signOut();
  await tick();
  assert.deepEqual(said, [
    ['Claude Code ran its sign-out but the credential in this folder is still readable.', 'bad'],
    ['Personal is signed out.', 'ok'],
  ]);
});

test('an uncolored card keeps the color square\'s empty space only when another account of its tool has a color', () => {
  const page = load();
  const { account, view } = card(signedIn(), { label: 'Personal', id: 'claude-personal' });
  const firstOfTitle = (drawn) => drawn.children[0].children[0].children[0].children[0].className;
  assert.equal(firstOfTitle(page.accountCard(CLAUDE, account, view)), 'account-name', 'none colored: the name starts flush with the lines under it');
  assert.equal(firstOfTitle(page.accountCard(CLAUDE, account, view, { keepDotSpace: true })), 'account-dot no-color', 'one colored: the names line up');
});

test('a Remove that fails says why', async () => {
  const page = load({ sb: { removeAccount: async () => { throw new Error('locked'); } } });
  const { account, view } = card(signedIn(), { label: 'Personal', id: 'claude-personal' });
  const head = page.accountCard(CLAUDE, account, view).children[0];
  await byClass(head, 'menu')[0].children.find((b) => b.textContent === 'Remove').fire('click', { stopPropagation() {} });
  await tick();
  assert.deepEqual(page.toasts, ['Remove failed: locked']);
});

test('the "..." button on a card places its menu so the card cannot clip it', async () => {
  const placed = [];
  const page = load({ page: { placeMenu: (toggle, menu) => placed.push([toggle, menu]) } });
  const { account, view } = card(signedIn());
  const head = page.accountCard(CLAUDE, account, view).children[0];
  const kebab = byClass(head, 'kebab')[0];
  await kebab.fire('click', { stopPropagation() {} });
  assert.deepEqual(placed, [[kebab, byClass(head, 'menu')[0]]]);
});

test('signing out the account new terminals use warns that they will have no sign-in', async () => {
  const page = load();
  const { account, view } = card(signedIn());
  const head = page.accountCard(CLAUDE, account, view).children[0];
  await byClass(head, 'menu')[0].children.find((b) => b.textContent === 'Sign out').fire('click', { stopPropagation() {} });
  assert.match(page.calls[0][1], /Work is the account new Claude Code terminals use, so they will have no sign-in until it is signed in again\.$/);
});

test('Rename opens a name box in place of the name; Enter saves a new name, and the same name saves nothing', async () => {
  const page = load();
  const { account, view } = card(signedIn(), { label: 'Default', id: 'claude-default', tool: { ...CLAUDE, activeAccountId: 'claude-default' } });
  const drawn = page.accountCard({ ...CLAUDE, activeAccountId: 'claude-default' }, account, view);
  const rename = button(drawn.children[0], 'Rename');
  assert.equal(rename.getAttribute('aria-label'), 'Rename Default');
  await rename.fire('click');
  const input = walk(drawn).find((n) => n.tag === 'input');
  assert.equal(outline(input), 'input.account-name-input id=account-claude-claude-default value=Default aria-label=New name for Default on:keydown on:blur');
  assert.equal(input.focused, true);
  assert.equal(input.selected, true);
  assert.equal(rename.disabled, true);
  input.value = 'Main';
  await input.fire('keydown', { key: 'Enter' });
  await tick();
  assert.deepEqual(page.calls, [['rename', 'claude-default', 'Main']]);
  await input.fire('blur');
  assert.equal(page.calls.length, 1, 'one answer per box');

  const same = load();
  const again = same.accountCard({ ...CLAUDE, activeAccountId: 'claude-default' }, account, view);
  await button(again.children[0], 'Rename').fire('click');
  await walk(again).find((n) => n.tag === 'input').fire('blur');
  await tick();
  assert.deepEqual(same.calls, [['renderAccounts']], 'an unchanged name is not saved, the card is drawn again');
  const esc = load();
  const third = esc.accountCard({ ...CLAUDE, activeAccountId: 'claude-default' }, account, view);
  await button(third.children[0], 'Rename').fire('click');
  const box = walk(third).find((n) => n.tag === 'input');
  const ev = await box.fire('keydown', { key: 'Escape' });
  await box.fire('blur');
  assert.equal(ev.prevented, true);
  assert.deepEqual(esc.calls, [['renderAccounts']], 'Escape puts the name back without saving');
});

test('a card of a tool that reports no usage says core\'s title and reason, the words its switching list row says', () => {
  // The tool as stateSnapshot sends it: hasQuota, quotaNote and usageTitle from usageReporting.
  const usage = usageReporting('gemini');
  const gemini = { id: 'gemini', name: 'Gemini CLI', installed: true, hasQuota: usage.reported, quotaNote: usage.note, usageTitle: usage.title, canSignOut: false, followsLanes: true, activeAccountId: 'gemini-a' };
  const account = { id: 'gemini-b', provider: 'gemini', label: 'GemB', home: 'D:\\GemB\\.gemini', login: signedIn() };
  const drawn = load().accountCard(gemini, account, accountCardView({ tool: gemini, account, login: account.login }));
  const box = byClass(drawn, 'usage-state')[0];
  assert.equal(box.children[0].textContent, 'Usage not reported');
  assert.equal(box.children[1].textContent, TOOL_DEFS.gemini.quotaNote);
  const row = switchingListView({ settings: { lanes: [{ id: 'l', harness: 'gemini', provider: 'google', accountId: 'gemini-b', billing: 'subscription' }], quotaWatch: 'auto' }, accounts: [account] }).rows[0];
  assert.equal(row.state.text, box.children[0].textContent, 'the card and the row say the same');
});

test('a failed rename says why and draws the card again', async () => {
  const page = load({ sb: { rename: async () => { throw new Error('taken'); } } });
  const { account, view } = card(signedIn(), { label: 'Default', id: 'claude-default' });
  const drawn = page.accountCard(CLAUDE, account, view);
  await button(drawn.children[0], 'Rename').fire('click');
  const input = walk(drawn).find((n) => n.tag === 'input');
  input.value = 'Work';
  await input.fire('keydown', { key: 'Enter' });
  await tick();
  assert.deepEqual(page.toasts, ['Rename failed: taken']);
  assert.deepEqual(page.names(), ['renderAccounts']);
});

test('a card a new install offers for naming opens with its name box, not focused, and any answer closes it', async () => {
  const tool = { ...CLAUDE, activeAccountId: 'claude-default' };
  const offered = () => {
    const page = load();
    const { account, view } = card(signedIn({ email: EMAIL }), { label: 'you', id: 'claude-default', tool, offerName: true });
    const drawn = page.accountCard(tool, account, view);
    return { page, input: walk(drawn).find((n) => n.tag === 'input'), drawn };
  };
  const a = offered();
  assert.ok(a.input, 'the box is open');
  assert.equal(a.input.focused, undefined, 'not focused: the page is read first');
  assert.equal(button(a.drawn.children[0], 'Rename').disabled, true);
  await a.input.fire('keydown', { key: 'Enter' });
  await tick();
  assert.deepEqual(a.page.calls, [['rename', 'claude-default', 'you']], 'the offered name, unchanged, is saved, which closes the offer');
  const b = offered();
  await b.input.fire('keydown', { key: 'Escape' });
  await tick();
  assert.deepEqual(b.page.calls, [['rename', 'claude-default', 'you']], 'Escape keeps the offered name');
});

// ---- the add form and the waiting card

test('the note under the name box is core\'s words', () => {
  const { ADD_ACCOUNT_NOTE } = load();
  assert.equal(ADD_ACCOUNT_NOTE, CORE_ADD_ACCOUNT_NOTE);
});

const PROVIDERS = { claude: { ...CLAUDE, hasQuota: true }, codex: { id: 'codex', name: 'Codex', installed: true, hasQuota: true, followsLanes: false, activeAccountId: 'codex-work' } };
const waitView = ({ provider = 'claude', id = `${provider}-personal`, landed = false, added = true, now = 1000, settings = {} } = {}) => {
  const waits = createSignInWaits({ now: () => 0 });
  waits.start({ id, provider }, { added, before: { signedIn: false, stamp: null } });
  const accounts = [
    { id: `${provider}-work`, provider, label: 'Work', login: signedIn({ email: EMAIL }) },
    { id, provider, label: 'Personal', login: landed ? signedIn({ email: EMAIL }) : signedOut() },
  ];
  return signInWaitViews({ waits: waits.list(), accounts, providers: PROVIDERS, settings, installed: new Set(['claude', 'codex']), now })[0];
};
const CHOICES = runOutView({ mode: 'off' }).choices.map(({ id, label, on }) => ({ id, label, on }));

test('the waiting card says what it waits for, with Open the terminal again and Stop waiting', () => {
  const { signInWaitCard } = load();
  assert.equal(outline(signInWaitCard(waitView(), CHOICES)), lines(`
    div.signin-wait.waiting data-waitFor=claude-personal role=status
      div.signin-wait-text id=wait-claude-personal "Waiting for you to sign in to Personal in the terminal that just opened."
      div.signin-wait-actions
        button.btn type=button on:click "Open the terminal again"
        button.btn type=button on:click "Stop waiting"
  `));
});

test('the landed card offers the switch, asks what happens when one runs out, and warns about the same email', () => {
  const { signInWaitCard } = load();
  assert.equal(outline(signInWaitCard(waitView({ landed: true }), CHOICES)), lines(`
    div.signin-wait.landed data-waitFor=claude-personal role=status
      div.signin-wait-text id=wait-claude-personal "Personal is signed in."
      div.signin-wait-warn "Personal signed in with the same email as Work, so they may be one subscription. Check that you used the account you meant."
      div.signin-wait-actions
        button.btn.primary type=button on:click "Use Personal for new terminals now"
        button.btn type=button on:click "Keep using Work"
      div.signin-wait-ask
        span id=wait-claude-personal-ask "What should happen when one runs out?"
        div.choices role=radiogroup aria-labelledby=wait-claude-personal-ask on:keydown
          button.choice.on type=button tabIndex=0 data-watchMode=off role=radio aria-checked=true on:click "Do nothing"
          button.choice type=button tabIndex=-1 data-watchMode=notify role=radio aria-checked=false on:click "Tell me"
          button.choice type=button tabIndex=-1 data-watchMode=auto role=radio aria-checked=false on:click "Switch automatically"
  `));
});

test('after a second Codex account the landed card offers the switching list, and the answer goes to core', async () => {
  const page = load();
  const box = page.signInWaitCard(waitView({ provider: 'codex', landed: true, settings: { quotaWatch: 'auto', lanes: [] } }), CHOICES);
  const ask = byClass(box, 'signin-wait-ask')[1];
  assert.equal(outline(ask), lines(`
    div.signin-wait-ask
      span "Put both Codex accounts on the switching list? Codex only switches by itself from that list."
      button.btn type=button on:click "Yes"
      button.btn.ghost type=button on:click "No"
  `));
  await button(ask, 'Yes').fire('click');
  await tick();
  assert.deepEqual(page.calls, [['answerListQuestion', 'codex', true], ['renderAccounts']]);
  assert.deepEqual(page.toasts, ['Added to the switching list.']);
  await button(ask, 'No').fire('click');
  await tick();
  assert.deepEqual(page.calls.slice(-2), [['answerListQuestion', 'codex', false], ['renderAccounts']]);
  const refused = load({ sb: { answerListQuestion: async () => ({ ok: false, error: 'That question no longer applies.' }) } });
  await button(byClass(refused.signInWaitCard(waitView({ provider: 'codex', landed: true, settings: { quotaWatch: 'auto' } }), CHOICES), 'signin-wait-ask')[1], 'Yes').fire('click');
  await tick();
  assert.deepEqual(refused.toasts, ['That question no longer applies.']);
  const failed = load({ sb: { answerListQuestion: async () => { throw new Error('read-only'); } } });
  await button(byClass(failed.signInWaitCard(waitView({ provider: 'codex', landed: true, settings: { quotaWatch: 'auto' } }), CHOICES), 'signin-wait-ask')[1], 'No').fire('click');
  await tick();
  assert.deepEqual(failed.toasts, ['Could not change the switching list: read-only']);
});

test('each waiting card button ends the wait, except Open the terminal again, and the page is drawn again', async () => {
  const page = load();
  const w = waitView({ landed: true });
  await page.answerSignInWait(w, 'reopen');
  assert.deepEqual(page.calls, [['signin', 'claude-personal'], ['renderAccounts']]);
  page.calls.length = 0;
  await page.answerSignInWait(w, 'use');
  assert.deepEqual(page.calls, [['setActive', 'claude-personal'], ['stopWaiting', 'claude-personal'], ['renderAccounts']]);
  assert.deepEqual(page.toasts, ['New terminals and apps will use it now. Running processes are unchanged.']);
  page.calls.length = 0;
  await page.answerSignInWait(w, 'keep');
  assert.deepEqual(page.calls, [['stopWaiting', 'claude-personal'], ['renderAccounts']]);
  const failed = load({ sb: { stopWaiting: async () => { throw new Error('gone'); } } });
  await failed.answerSignInWait(w, 'stop');
  assert.deepEqual(failed.toasts, ['Could not do that: gone']);
  assert.deepEqual(failed.names(), ['renderAccounts']);
  // The card's own buttons reach it.
  const drawn = load({ page: { answerSignInWait: (...args) => drawn.calls.push(['answer', ...args.slice(1)]) } });
  await button(drawn.signInWaitCard(w, CHOICES), 'Keep using Work').fire('click');
  assert.deepEqual(drawn.calls, [['answer', 'keep']]);
});

test('a waiting card is watched once until core says something else about it, and only while it is waiting', async () => {
  const page = load();
  const w = waitView();
  page.watchSignInWait(w);
  page.watchSignInWait(w);
  page.watchSignInWait({ ...w, kind: 'late' });
  assert.equal(page.calls.length, 1, 'one watch for one card');
  const [, condition, onDone, onTimeout] = page.calls[0];
  assert.equal(onDone, onTimeout, 'landing and running out of time both draw the page again');
  assert.equal(await condition(), true, 'the wait is gone from core');
  const still = load({ sb: { state: async () => ({ signInWaits: [{ accountId: 'claude-personal', kind: 'waiting' }] }) } });
  still.watchSignInWait(w);
  assert.equal(await still.calls[0][1](), false);
  onDone();
  assert.deepEqual(page.calls.at(-1), ['renderAccounts']);
  page.watchSignInWait(w);
  assert.equal(page.calls.filter((c) => c[0] === 'pollUntil').length, 2, 'watched again once the first watch is over');
});

// ---- Antigravity and Health

test('Antigravity\'s Install CLI opens the install and waits for the program, on its card and its shelf row', async () => {
  const page = load();
  const row = page.antigravityShelfRow();
  assert.equal(outline(row), lines(`
    div.tool-row data-tool=antigravity
      div.tool-row-text
        b "Antigravity (Google)"
        span "One Google login per machine"
      button.btn.primary type=button on:click "Install CLI"
  `));
  const install = row.children[1];
  await install.fire('click');
  assert.equal(install.disabled, true);
  assert.deepEqual(page.calls[0], ['install', 'antigravity', 'install']);
  assert.deepEqual(page.toasts, ['Opened a terminal running: npm install -g example']);
  assert.equal(install.textContent, 'Waiting for install…');
  const [, condition, onDone, onTimeout] = page.calls[1];
  assert.equal(await condition(), true);
  onDone();
  onTimeout();
  assert.deepEqual(page.toasts.slice(1), ['Antigravity CLI installed. Sign in once from its terminal.', 'Still not seeing agy. Check the terminal output.']);
  assert.deepEqual(page.names().slice(-2), ['renderAccounts', 'renderAccounts']);
});

test('the Antigravity card says what core says about its usage, in the words its switching list row uses', async () => {
  const page = load({ sb: { antigravityQuota: async (force) => { page.calls.push(['antigravityQuota', force]); return { error: 'unavailable' }; } } });
  const usageOf = (section) => byClass(section, 'usage-state')[0];
  // The desktop app alone, signed in: no command-line tool to read the usage with.
  const appOnly = antigravityForWindow({ appInstalled: true, cliInstalled: false, signedIn: true, who: 'Someone' });
  const box = usageOf(page.antigravitySection(appOnly));
  assert.equal(box.children[0].textContent, appOnly.usage.title);
  assert.equal(box.children[1].textContent, appOnly.usage.note);
  assert.equal(box.textContent, 'Usage not reported' + appOnly.usage.note);
  const signedOutAg = antigravityForWindow({ cliInstalled: true, signedIn: false });
  assert.equal(usageOf(page.antigravitySection(signedOutAg)).textContent, 'Usage not reported' + signedOutAg.usage.note);
  assert.deepEqual(page.names().filter((n) => n === 'antigravityQuota'), [], 'neither asks for a reading');
  // Signed in with the command-line tool: the card reads it.
  page.antigravitySection(antigravityForWindow({ cliInstalled: true, signedIn: true }));
  await tick();
  assert.deepEqual(page.calls.filter((c) => c[0] === 'antigravityQuota'), [['antigravityQuota', false]]);
});

test('a Health row shows the window\'s words with the fix on the same line, and a fix with nothing to confirm runs at once', async () => {
  const page = load();
  const check = { id: 'cred-claude-work', level: 'warn', title: 'Claude Code Work is not signed in', detail: 'Not signed in. Sign in with: claude auth login --claudeai', windowDetail: 'Not signed in.', fix: { action: 'signin', args: { id: 'claude-work' }, label: 'Sign in' } };
  const row = page.healthCheckRow(check);
  // The row carries its check's id, so Show on the status sentence can bring it into view.
  assert.equal(outline(row), lines(`
    div.hc.warn data-check=cred-claude-work
      div.hi "!"
      div.hm "Claude Code Work is not signed in<span>Not signed in.</span>"
      button.btn on:click "Sign in"
  `));
  await row.children[2].fire('click');
  await tick();
  assert.deepEqual(page.calls, [['fix', 'signin', { id: 'claude-work' }], ['renderHealth', { fresh: true }]]);
  assert.deepEqual(page.toasts, ['A terminal has opened.']);
  assert.equal(row.children[2].disabled, true);
  assert.equal(page.healthCheckRow({ level: 'ok', title: 'Fine', detail: 'All good' }).children[1].innerHTML, 'Fine<span>All good</span>', 'a check with no window words shows its detail');
});

test('a Health fix that asks first does nothing when refused, and a failed fix says why and can be tried again', async () => {
  const refused = load({ page: { confirm: (m) => { refused.asked = m; return false; } } });
  const check = { level: 'bad', title: 'T', detail: 'D', fix: { action: 'remove-user-env', args: {}, label: 'Remove', confirm: 'Remove it?' } };
  await refused.healthCheckRow(check).children[2].fire('click');
  assert.equal(refused.asked, 'Remove it?');
  assert.deepEqual(refused.names(), []);
  const failed = load({ sb: { fix: async () => { throw new Error('denied'); } } });
  const row = failed.healthCheckRow(check);
  await row.children[2].fire('click');
  await tick();
  assert.equal(row.children[2].disabled, false);
  assert.deepEqual(failed.toasts, ['Fix failed: denied']);
  const plain = load({ sb: { fix: async () => ({ ok: true }) } });
  await plain.healthCheckRow(check).children[2].fire('click');
  await tick();
  assert.deepEqual(plain.toasts, ['Done.']);
});

// ---- the lines inside the big render functions, pinned at source

test('Accounts draws each card from core, the waiting cards above Add, and Antigravity where core says', () => {
  const has = (fn, line) => assert.ok(lift(fn).includes(line), `${fn}: ${line}`);
  // has('renderAccounts', "    for (const c of realPanel.querySelectorAll('.account-card')) setCardFolded(c, c.querySelector('.details-btn'), isCompact, localStorage);\n  });");
  has('renderAccounts', "  const toggleBtn = el('button', 'btn cards-fold-all', isCompact ? 'Show details' : 'Hide details');");
  has('renderAccounts', "  toggleBtn.dataset.folded = isCompact ? 'true' : 'false';");
  has('renderAccounts', "    setAllCardsFolded(realPanel, toggleBtn.dataset.folded !== 'true', localStorage);\n  });");
  // has('renderAccounts', '      for (const a of mine) accountGrid.appendChild(accountCard(p, a, state.cards[a.id]));\n');
  has('renderAccounts', '      for (const a of mine) accountGrid.appendChild(accountCard(p, a, state.cards[a.id], { keepDotSpace }));\n');
  has('renderAccounts', [
    '    for (const w of (state.signInWaits ?? []).filter((x) => x.provider === p.id)) {',
    '      section.appendChild(signInWaitCard(w, state.runOutChoices));',
    '      watchSignInWait(w);',
    '    }',
    '',
    "    const add = el('button', 'addbtn', `+ Add ${esc(p.name)} account`);",
  ].join('\n'));
  // has('renderAccounts', [
  //   '  const ag = await sb.antigravity();',
  //   '  if (ag.onAccounts) panel.appendChild(antigravitySection(ag));',
  // ].join('\n'));
  // From the drawing's own state, read once for it (stateSnapshot), else asked for.
  has('renderAccounts', [
    '  const ag = state.antigravityCard ?? await sb.antigravity();',
    '  if (ag.onAccounts) panel.appendChild(antigravitySection(ag));',
  ].join('\n'));
  has('renderAccounts', [
    '  if (absent.length || !ag.onAccounts) {',
    '',
    '',
    '    const shelf = shelfSection(absent, accountsOpen.shelf ?? present.length === 0, state.accounts);',
    "    if (!ag.onAccounts) shelf.querySelector('.tool-shelf').appendChild(antigravityShelfRow());",
    '    panel.appendChild(shelf);',
    '  }',
  ].join('\n'));
  has('renderAccounts', [
    '  if (!isCompact) {',
    "    for (const c of panel.querySelectorAll('.account-card')) setCardFolded(c, c.querySelector('.details-btn'), false, null);",
    '  }',
  ].join('\n'));
  assert.doesNotMatch(lift('renderAccounts'), /antigravitySection\(\)|account-head-toggle/, 'the old Antigravity call and triangle are gone');
  has('antigravitySection', "function antigravitySection(ag) {\n\n  const section = toolSection('antigravity', 'Antigravity (Google)', 'One Google login per machine');");
  has('antigravitySection', "    person: ag.signedIn ? (who || 'Signed in with Google') : null,\n    details: true,\n  });");
  has('antigravitySection', '  } else {\n    button = antigravityInstallButton();\n  }');
  has('candidateCard', "    badge: 'FOUND',\n    folder: c.home,\n    details: true,\n");
  has('presenceSection', "      person: [t.account, t.who].filter(Boolean).join(' · '),\n      details: true,\n    });");
  // has('cardShell', '  if (details) return detailsCardShell(card, { titleId, title, badge, person, folder, actions, color: shade, onColor, compact, titleExtra, lines, storage });\n');
  // assert.ok(lift('cardShell').startsWith('function cardShell({ titleId, title, badge = null, person = null, wrapPerson = false, folder = null, actions = [], accent = false, handle = false, compact = null, color = null, onColor = null, details = false, titleExtra = null, lines = null }) {'));
  has('cardShell', '  if (details) return detailsCardShell(card, { titleId, title, badge, person, folder, actions, color: shade, onColor, keepDotSpace, compact, titleExtra, lines, storage });\n');
  assert.ok(lift('cardShell').startsWith('function cardShell({ titleId, title, badge = null, person = null, wrapPerson = false, folder = null, actions = [], accent = false, handle = false, compact = null, color = null, onColor = null, keepDotSpace = false, details = false, titleExtra = null, lines = null }) {'));
});

test('Desktop apps has no Terminals strip, and its note says where Open terminal went, for a tool with an account card or without (its card on Command-line tools, or the tray menu)', () => {
  const apps = lift('renderApps');
  // Open terminal's one line stays in plain sight; the rest is long, so it folds under How
  // this works (noteFold) and the apps come first.
  assert.ok(apps.includes("  panel.appendChild(el('p', 'panelnote', APPS_TERMINAL_NOTE));\n  panel.appendChild(noteFold(APPS_NOTE));\n  realPanel.replaceChildren(...panel.childNodes);\n"));
  assert.doesNotMatch(apps, /fillTerminals\(|'grouphead', 'Open terminal'|A terminal button opens/);
  assert.equal(lift('APPS_TERMINAL_NOTE'), "const APPS_TERMINAL_NOTE = 'To open a tool in a terminal, use Open terminal on its account card on Accounts: it opens that tool on that account in a new terminal. Only that window uses it.';");
  assert.equal(lift('APPS_NOTE'), "const APPS_NOTE = 'An app that keeps each account in its own data folder can open on any of them from the arrow beside Launch, which can also add another folder. Switchboard only names the folder on the command line: signing in is still done in the app itself, and a running application is never touched. A green dot on an app means a process of it is running right now. A tool with no account card opens from Open terminal on its card on Command-line tools, or from Open a terminal in the tray menu.';");
});

test('Health draws every check through the row that carries its fix', () => {
  assert.ok(lift('renderHealth').includes('    for (const c of g.items) body.appendChild(healthCheckRow(c));\n'));
});

test('the stylesheet rules the account card work added are pinned whole', () => {
  // No test can draw the stylesheet, so the rules are compared as one block of text. Read
  // with comments left in, so a rule that is commented out changes the block and fails here.
  const start = RAW.indexOf('  .account-head.stacked{');
  const end = RAW.indexOf('\n', RAW.indexOf('  .add-account-note{')) + 1;
  assert.ok(start >= 0 && end > start, 'found the block');
  assert.equal(RAW.slice(start, end), [
    '  .account-head.stacked{display:block}',
    '  .head-row{display:flex;align-items:center;gap:var(--sp-4);min-width:0;flex-wrap:wrap}',
    '  .head-row .account-title{flex:1 1 auto;min-width:0}',
    "  /* The buttons share the name's row while they fit, drop under it when they do not, and",
    '     wrap onto a second line when even a row of their own is too narrow, because the card',
    '     hides whatever spills past its edge. */',
    '  .head-row .account-actions{width:auto;margin-left:auto;justify-content:flex-end;flex-wrap:wrap;flex:0 1 auto;max-width:100%}',
    '  .head-line{display:flex;align-items:center;gap:var(--sp-5);flex-wrap:wrap;margin-top:var(--sp-1);font-size:var(--fs-sm);line-height:1.4;min-width:0}',
    '  .head-line .account-person{margin-top:0;min-width:0}',
    '  .head-line.quiet{color:var(--muted)}',
    "  /* The one status mark every page uses (statusMark): a round dot in the state's colour and",
    '     the words. Green OK keeps the ink colour so a page full of good rows stays calm; the',
    "     other three colour their words as well. An account's own colour is a square",
    '     (.account-dot, .color-dot), so it cannot be read as one of these. */',
    '  .state{display:inline-flex;align-items:center;gap:var(--sp-3);font-size:var(--fs-sm);font-weight:600;color:var(--ink);white-space:nowrap}',
    '  .state i{width:8px;height:8px;border-radius:50%;background:var(--tone-fill,var(--off-fill));flex:0 0 auto}',
    '  .state.warn,.state.bad,.state.off,.state.unknown{color:var(--tone)}',
    '  .state + .state{margin-left:var(--sp-4)}',
    '  .menu-holder{display:inline-flex}',
    '  .menu.floating{position:fixed;left:auto}',
    '  /* A sign-in being waited for, and what to do once it lands. */',
    '  .signin-wait{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:var(--sp-4) var(--sp-5);margin:var(--sp-4) 0 var(--sp-1);font-size:var(--fs-md);line-height:1.42}',
    '  .signin-wait.late{border-color:var(--warn)}',
    '  .signin-wait.landed{border-style:solid}',
    '  .signin-wait-actions{display:flex;flex-wrap:wrap;gap:var(--sp-3);margin-top:var(--sp-3)}',
    '  .signin-wait-warn{color:var(--warn);font-size:var(--fs-sm);margin-top:var(--sp-2)}',
    '  .signin-wait-ask{display:flex;align-items:center;gap:var(--sp-3) var(--sp-5);flex-wrap:wrap;margin-top:var(--sp-4);font-size:var(--fs-sm)}',
    '  .add-account-note{flex-basis:100%;color:var(--muted);font-size:var(--fs-sm);line-height:1.42;margin:var(--sp-1) var(--sp-1) 0}',
    '',
  ].join('\n'));
});
