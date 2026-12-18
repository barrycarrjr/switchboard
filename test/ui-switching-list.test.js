import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments, withoutComments } from '../test-support/code-only.js';
import { button, byClass, lifter, lines, makeDocument, outline, walk } from '../test-support/fake-card-page.js';
import { switchingListView } from '../core/switching-list.js';
import { pageText, rulesOf, styleOf } from '../test-support/stylesheet.js';

/**
 * Every line the Switching list work drew or wired in the window. The page helpers are
 * lifted out of index.html by text and run against the small DOM in
 * test-support/fake-card-page.js, fed with what core really sends (switchingListView).
 * Each drawing is compared whole as one outline, so a node, an attribute or a listener that
 * goes missing fails here, and each listener is then fired to check what it does. The few
 * lines inside renderAccounts, which needs the whole app to run, are pinned at source at the
 * end, with the stylesheet rules.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8');
// Read with its comments taken out, so a pinned line that is commented out fails here.
const HTML = pageWithoutComments(RAW);
const lift = lifter(HTML);

const HELPERS = ['el', 'esc', 'STATUS_TONES', 'statusTone', 'statusMark', 'accountBadgeMark', 'fieldBox', 'LIST_ROOM_PX', 'fitsChoices', 'commandHtml', 'noteUnderContent', 'safeColor', 'colorDot', 'dragHandle', 'cardButton', 'attachMenu', 'closeMenus', 'placeMenu', 'toolSection',
  'switchingRuleLine', 'switchingSettingLink', 'switchingUses', 'switchingRow', 'switchingAction', 'switchingDrag', 'putOnListButton',
  'switchingAddForm', 'switchingListPage', 'switchingWatch', 'switchingBusy', 'editingIn', 'keepFocus', 'shouldPollUsage', 'USAGE_POLL_MS'];

/** The helpers above, with a stand-in bridge and page, all recording what they were asked in `calls`. */
function load({ sb: sbOver = {}, page: pageOver = {}, real = [] } = {}) {
  const document = makeDocument();
  // The real page hands a drawing's childNodes to replaceChildren; the stand-in keeps them
  // as children.
  const make = document.createElement;
  document.createElement = (tag, text) => {
    const n = make(tag, text);
    Object.defineProperty(n, 'childNodes', { get: () => n.children });
    return n;
  };
  const calls = [];
  const toasts = [];
  const record = (name, answer) => (...args) => { calls.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; };
  const sb = {
    signin: record('signin', async () => ({ ok: true })),
    fix: record('fix', async () => ({ ok: true, did: 'A window has opened.' })),
    setLaneBudget: record('setLaneBudget', async () => ({ ok: true })),
    removeLane: record('removeLane', async () => ({ ok: true })),
    updateLaneOrder: record('updateLaneOrder', async () => ({ ok: true })),
    putOnList: record('putOnList', async () => ({ ok: true, added: 2 })),
    addLane: record('addLane', async () => ({ ok: true })),
    state: record('state', async () => ({ switchingList: switchingListView({ settings: { lanes: [] } }), t3Colors: { a: '#123456' } })),
    ...sbOver,
  };
  const panel = document.createElement('div');
  const seqs = { lanes: 0 };
  const timers = [];
  const page = {
    toast: (m) => toasts.push(m),
    // A message with something to act on (actionNote) is read beside the toasts.
    actionNote: (m, o) => toasts.push(o?.command ? `${m} ${o.command}` : m),
    renderLanes: record('renderLanes'),
    refreshLanesIfChanged: record('refreshLanesIfChanged'),
    switchingHoldOver: record('switchingHoldOver'),
    watchSwitchingList: record('watchSwitchingList'),
    watchSwitchingRow: record('watchSwitchingRow'),
    pollUntil: record('pollUntil'),
    renderSeqs: seqs,
    setInterval: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; },
    clearInterval: (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; },
    renderAccounts: record('renderAccounts'),
    openTab: record('openTab'),
    openColorPicker: record('openColorPicker'),
    tabSubtabs: (top, active) => { const n = document.createElement('div'); n.className = `subtabs ${top}-${active}`; return n; },
    confirm: record('confirm', true),
    prompt: record('prompt', '40'),
    t3Colors: { 'claude-work': '#0ea5e9' },
    $: (sel) => (sel === '#tab-lanes' ? panel : null),
    beginRender: (key) => { seqs[key] += 1; return seqs[key]; },
    isCurrentRender: (key, seq) => seqs[key] === seq,
    window: { innerHeight: 761, innerWidth: 544, addEventListener() {}, removeEventListener() {} },
    ...pageOver,
  };
  // renderLanes is a stand-in that records being asked, unless a test runs the real one.
  for (const name of real) delete page[name];
  const helpers = [...HELPERS, ...real].filter((n) => !(n in pageOver));
  const src = `${helpers.map((n) => lift(n)).join('\n')}\nreturn { ${helpers.join(', ')}, getT3Colors: () => t3Colors };`;
  const api = new Function('document', 'sb', ...Object.keys(page), src)(document, sb, ...Object.values(page));
  return { ...api, document, calls, toasts, panel, seqs, timers, names: () => calls.map((c) => c[0]) };
}

const tick = () => new Promise((r) => setImmediate(r));

const NOW = Date.UTC(2026, 11, 17, 12, 0);
const DAY = 24 * 60 * 60 * 1000;
const signedIn = { signedIn: true, level: 'ok', detail: 'Signed in' };
const reading = (week, resetIn) => ({ windows: [{ key: 'session', usedPercent: 4, resetsAt: NOW + 3600e3 }, { key: 'week', usedPercent: week, resetsAt: NOW + resetIn }] });
const work = { id: 'claude-work', provider: 'claude', label: 'Work', color: '#2563eb', login: signedIn };
const personal = { id: 'claude-personal', provider: 'claude', label: 'Personal', color: '#9333ea', login: signedIn };
const main = { id: 'codex-main', provider: 'codex', label: 'Main', login: signedIn };
const lane = (id, accountId, harness, provider, billing = 'subscription') => ({ id, harness, provider, accountId, billing, capabilities: ['chat'] });

/** The mockup's page, from core. Work's approval is stamped with the sign-in its folder holds. */
const MOCKUP = switchingListView({
  settings: { lanes: [lane('lane-1', 'claude-work', 'claude', 'anthropic'), lane('lane-2', 'claude-personal', 'claude', 'anthropic'), lane('lane-3', 'codex-main', 'codex', 'openai')], quotaWatch: 'auto', laneTokens: { 'lane-1': { token: 'tok', accountId: 'claude-work', mintedAt: 1, organizationUuid: 'org-1', accountUuid: 'acct-work' } } },
  identityOf: (a) => ({ organizationUuid: 'org-1', accountUuid: a.id === 'claude-work' ? 'acct-work' : 'acct-other' }),
  accounts: [work, personal, main],
  quotas: { 'claude-work': reading(18, 3 * DAY), 'claude-personal': reading(30, 5 * DAY), 'codex-main': reading(9, 4 * DAY) },
  activeIds: { claude: 'claude-work', codex: 'codex-main' },
  toolNames: { claude: 'Claude Code', codex: 'Codex' },
  now: NOW,
});
const EMPTY = switchingListView({ settings: { lanes: [], quotaWatch: 'off' }, accounts: [work, main], toolNames: { claude: 'Claude Code', codex: 'Codex' }, now: NOW });

// ---- the parts of the page

test('the rule line sets core\'s parts in bold or plain type and ends with Change, which opens Settings', async () => {
  const page = load();
  const box = page.switchingRuleLine(MOCKUP.rule);
  assert.equal(outline(box), lines(`
    div.sl-rule
      b "When an account runs out"
      #text " is set to "
      b "Switch automatically"
      #text ": the account whose week resets soonest goes first, and this list decides the rest."
      #text " "
      button.linkbtn type=button on:click "Change"
  `));
  await button(box, 'Change').click();
  assert.deepEqual(page.calls, [['openTab', 'settings']]);
});

test('the three lines are a bold label and core\'s words, and a line core gives a link carries it', async () => {
  const page = load();
  assert.equal(outline(page.switchingUses(MOCKUP.uses)), lines(`
    div.sl-uses
      b "New terminals:"
      span "Switchboard picks between Work and Personal."
      b "<code class=\\"cmd\\">switchboard run</code>:"
      span "a job moves to the next ready row, also from Claude Code to Codex."
      b "Other places:"
      span "lending is off. Only accounts on this list can be lent."
  `));
  const empty = page.switchingUses(EMPTY.uses);
  assert.equal(outline(empty.children[1]), lines(`
    span "When an account runs out is set to Do nothing, so this list does not change new terminals."
      #text " "
      button.linkbtn type=button on:click "Change"
  `));
  await button(empty, 'Change').click();
  assert.deepEqual(page.calls, [['openTab', 'settings']]);
  // Text from core is escaped before it goes into the page.
  const odd = page.switchingUses([{ label: '<b>x</b>', text: 'a <i>b</i>', link: null }]);
  assert.equal(odd.children[0].innerHTML, '&lt;b&gt;x&lt;/b&gt;');
  assert.equal(odd.children[1].innerHTML, 'a &lt;i&gt;b&lt;/i&gt;');
});

test('a row is one line: grip, number, color, name, tool and billing, its state and lending, its buttons in one column at the right, and the menu', async () => {
  const page = load();
  const row = page.switchingRow(MOCKUP.rows[1], { reorderable: true, onAction: () => {} });
  assert.equal(outline(row), lines(`
    article.acct.sl-row aria-labelledby=lane-lane-2
      span.drag-handle title=Drag to reorder aria-hidden=true
      span.sl-num "2"
      div.sl-main
        div.sl-line1
          span.sl-dot "<i class=\\"color-dot\\" style=\\"background:#9333ea\\"></i>"
          span.sl-name id=lane-lane-2 "Personal"
          span.sl-tool "Claude Code (Anthropic) · Subscription"
        div.sl-line2
          span.state.ok
            i
            #text "Ready"
          span.sl-lend "Not approved for lending"
      div.sl-actions
        button.btn.sl-btn type=button on:click "Approve"
      span.menu-holder
        button.kebab title=More aria-haspopup=true aria-expanded=false aria-label=More for Personal on:click "&#8943;"
        div.menu
          button on:click "Color"
          button.danger on:click "Remove"
  `));
  assert.equal(row.draggable, true);
  // The "..." button opens its menu and places it where it fits in the window.
  const placed = [];
  const placing = load({ page: { placeMenu: (toggle, menu) => placed.push([toggle.className, menu.className]) } });
  await byClass(placing.switchingRow(MOCKUP.rows[1], {}), 'kebab')[0].click();
  assert.deepEqual(placed, [['kebab', 'menu open']]);
  // One row cannot be dragged, and a row with no color keeps the swatch's width.
  const single = page.switchingRow(MOCKUP.rows[2], {});
  assert.equal(single.draggable, false);
  assert.equal(byClass(single, 'drag-handle').length, 0);
  assert.equal(byClass(single, 'sl-dot')[0].innerHTML, '<i class="color-dot" style="visibility:hidden"></i>');
  assert.equal(byClass(single, 'sl-lend').length, 0, 'a Codex row says nothing about lending');
  assert.equal(byClass(page.switchingRow(MOCKUP.rows[0], {}), 'sl-lend')[0].textContent, 'Approved for lending');
  assert.equal(walk(page.switchingRow(MOCKUP.rows[0], {})).filter((n) => n.tag === 'button' && n.className.includes('btn')).length, 0, 'nothing to fix, nothing to approve');
});

test('a row\'s fix button, Approve and each menu item hand core\'s item to the action with where to anchor it', async () => {
  const page = load();
  const seen = [];
  const missing = switchingListView({ settings: { lanes: [lane('lane-9', 'claude-gone', 'claude', 'anthropic')] }, accounts: [], now: NOW }).rows[0];
  const row = page.switchingRow(missing, { onAction: (item, anchor) => seen.push([item.kind, anchor.className]) });
  await button(row, 'Remove').click();
  assert.deepEqual(seen, [['remove', 'acct sl-row']]);
  const r2 = page.switchingRow(MOCKUP.rows[1], { onAction: (item, anchor) => seen.push([item.kind, item.label, item.args ?? null, anchor.className]) });
  seen.length = 0;
  await button(r2, 'Approve').click();
  const menu = byClass(r2, 'menu')[0];
  await menu.children[0].fire('click');
  await menu.children[1].fire('click');
  assert.deepEqual(seen, [
    ['approve', 'Approve', { laneId: 'lane-2', label: 'Personal' }, 'acct sl-row'],
    ['color', 'Color', null, 'kebab'],
    ['remove', 'Remove', null, 'kebab'],
  ]);
});

test('each action does its own thing only, and an action core does not name does nothing', async () => {
  const page = load();
  await page.switchingAction({ kind: 'unknown' }, MOCKUP.rows[0], null);
  assert.deepEqual(page.calls, []);
  assert.deepEqual(page.toasts, []);
});

test('Sign in opens the sign-in and watches that row until it changes; one that fails says why', async () => {
  const page = load();
  const row = { id: 'lane-2', accountId: 'claude-personal' };
  await page.switchingAction({ kind: 'signin' }, row, null);
  assert.deepEqual(page.calls, [['signin', 'claude-personal'], ['watchSwitchingRow', row]], 'nothing has changed yet, so nothing is drawn yet');
  const failing = load({ sb: { signin: async () => { throw new Error('no terminal'); } } });
  await failing.switchingAction({ kind: 'signin' }, { accountId: 'x' }, null);
  assert.deepEqual(failing.toasts, ['Could not open sign-in: no terminal']);
  assert.deepEqual(failing.names(), []);
});

test('Approve asks first, opens the approval window and says so; refused does nothing, and a failure says why', async () => {
  const item = { kind: 'approve', ...MOCKUP.rows[1].lending.approve };
  const page = load();
  await page.switchingAction(item, MOCKUP.rows[1], null);
  assert.deepEqual(page.calls, [['confirm', item.confirm], ['fix', 'mint-lane-token', { laneId: 'lane-2', label: 'Personal' }], ['watchSwitchingRow', MOCKUP.rows[1]]]);
  assert.deepEqual(page.toasts, ['A window has opened.']);
  const quiet = load({ sb: { fix: async () => ({ ok: true }) } });
  await quiet.switchingAction(item, MOCKUP.rows[1], null);
  assert.deepEqual(quiet.toasts, ['Done.']);
  const refused = load({ page: { confirm: () => false } });
  await refused.switchingAction(item, MOCKUP.rows[1], null);
  assert.deepEqual(refused.names(), []);
  const failing = load({ sb: { fix: async () => { throw new Error('Claude Code is not installed'); } } });
  await failing.switchingAction(item, MOCKUP.rows[1], null);
  assert.deepEqual(failing.toasts, ['Could not open the approval: Claude Code is not installed']);
  assert.deepEqual(failing.names(), ['confirm'], 'no window opened, so nothing to watch');
});

test('Color opens the chooser for the row\'s account at the menu button, and redraws the page when saved', async () => {
  const page = load();
  await page.switchingAction({ kind: 'color' }, MOCKUP.rows[0], 'anchor');
  assert.equal(page.calls.length, 1);
  const [name, anchor, account, opts] = page.calls[0];
  assert.deepEqual([name, anchor, account], ['openColorPicker', 'anchor', { id: 'claude-work', label: 'Work', color: '#2563eb' }]);
  assert.equal(opts.t3Color, '#0ea5e9');
  opts.onSaved();
  assert.deepEqual(page.calls.slice(1), [['renderLanes']], 'saving a color draws the page again');
});

test('Set spending limit saves a number, clears on empty, refuses anything else, and does nothing when cancelled', async () => {
  const row = { id: 'lane-4', budget: 25 };
  const page = load();
  await page.switchingAction({ kind: 'budget' }, row, null);
  assert.deepEqual(page.calls, [['prompt', 'Spending limit for this row, in dollars (a number only):', 25], ['setLaneBudget', 'lane-4', 40], ['renderLanes']]);
  const empty = load({ page: { prompt: () => '  ' } });
  await empty.switchingAction({ kind: 'budget' }, { id: 'lane-4', budget: null }, null);
  assert.deepEqual(empty.calls, [['setLaneBudget', 'lane-4', null], ['renderLanes']]);
  const bad = load({ page: { prompt: () => 'lots' } });
  await bad.switchingAction({ kind: 'budget' }, row, null);
  assert.deepEqual(bad.names(), []);
  assert.deepEqual(bad.toasts, ['That is not a spending limit Switchboard can use. Enter a number, or leave it empty to clear it.']);
  const cancelled = load({ page: { prompt: () => null } });
  await cancelled.switchingAction({ kind: 'budget' }, row, null);
  assert.deepEqual(cancelled.names(), []);
  const asked = load({ page: { prompt: (q, v) => { asked.seen = v; return null; } } });
  await asked.switchingAction({ kind: 'budget' }, { id: 'lane-4', budget: null }, null);
  assert.equal(asked.seen, '', 'no limit yet: the box starts empty');
});

test('Remove asks with core\'s words, takes the row off and redraws; refused does nothing, and a refusal by core says why', async () => {
  const item = MOCKUP.rows[0].menu.find((m) => m.kind === 'remove');
  const page = load();
  await page.switchingAction(item, MOCKUP.rows[0], null);
  assert.deepEqual(page.calls, [['confirm', item.confirm], ['removeLane', 'lane-1'], ['renderLanes']]);
  const refused = load({ page: { confirm: () => false } });
  await refused.switchingAction(item, MOCKUP.rows[0], null);
  assert.deepEqual(refused.names(), []);
  const gone = load({ sb: { removeLane: async () => ({ ok: false, error: 'that row is no longer on the switching list' }) } });
  await gone.switchingAction(item, MOCKUP.rows[0], null);
  assert.deepEqual(gone.toasts, ['Could not remove that row: that row is no longer on the switching list']);
  assert.deepEqual(gone.names(), ['confirm', 'renderLanes']);
});

test('dragging a row onto another puts it in that place, saves the order through core and redraws', async () => {
  const page = load();
  const drag = { id: null };
  const ids = ['lane-1', 'lane-2', 'lane-3'];
  const a = page.document.createElement('article');
  const c = page.document.createElement('article');
  page.switchingDrag(a, 'lane-1', ids, drag);
  page.switchingDrag(c, 'lane-3', ids, drag);
  await c.fire('dragstart');
  assert.equal(drag.id, 'lane-3');
  assert.equal(c.className, 'dragging');
  const over = await a.fire('dragover');
  assert.equal(over.prevented, true);
  assert.equal(a.className, 'dragover');
  await a.fire('dragleave');
  assert.equal(a.className, '');
  const self = await c.fire('dragover');
  assert.equal(self.prevented, false, 'a row cannot be dropped on itself');
  await a.fire('dragover');
  await a.fire('drop');
  assert.equal(a.className, '', 'the drop clears the highlight');
  assert.deepEqual(page.calls, [['updateLaneOrder', ['lane-3', 'lane-1', 'lane-2']], ['renderLanes']]);
  await c.fire('dragend');
  assert.equal(drag.id, null);
  assert.equal(c.className, '');
  assert.deepEqual(page.calls.at(-1), ['switchingHoldOver'], 'a change held back during the drag is drawn now');
  page.calls.length = 0;
  const dropped = await a.fire('drop');
  assert.equal(dropped.prevented, true);
  assert.deepEqual(page.calls, [], 'nothing was being dragged');
});

test('a put-on-list button asks core for the tool it names, says what happened and draws its page again', async () => {
  const page = load();
  const redraw = () => page.calls.push(['redraw']);
  const b = page.putOnListButton('Add both accounts', 'codex', 'linkbtn', redraw);
  assert.equal(outline(b), 'button.linkbtn type=button on:click "Add both accounts"');
  await b.click();
  assert.deepEqual(page.calls, [['putOnList', 'codex'], ['redraw']]);
  assert.deepEqual(page.toasts, ['Added to the switching list.']);
  const refused = load({ sb: { putOnList: async () => ({ ok: false, error: 'codex accounts cannot go on the switching list' }) } });
  await refused.putOnListButton('x', 'codex', 'btn', () => refused.calls.push(['redraw'])).click();
  assert.deepEqual(refused.toasts, ['Could not change the switching list: codex accounts cannot go on the switching list']);
  assert.deepEqual(refused.names(), ['redraw']);
  const failing = load({ sb: { putOnList: async () => { throw new Error('busy'); } } });
  await failing.putOnListButton('x', null, 'btn', () => failing.calls.push(['redraw'])).click();
  assert.deepEqual(failing.toasts, ['Could not change the switching list: busy']);
  assert.deepEqual(failing.names(), ['redraw'], 'drawn again whatever happened');
});

test('the add form offers core\'s accounts and billing choices, with Add and Cancel', async () => {
  const page = load();
  const holder = page.document.createElement('section');
  const add = page.document.createElement('button');
  holder.appendChild(add);
  const form = page.switchingAddForm(EMPTY.add, add);
  add.replaceWith(form);
  assert.equal(outline(form), lines(`
    div.sl-add.acct
      div.card-form
        label.field style.flex=1 1 calc(18ch + 44px)
          span.field-label "Account"
          select
            option "Select account..."
            option value=claude-work "Work (Claude Code)"
            option value=codex-main "Main (Codex)"
        label.field style.flex=1 1 calc(45ch + 44px)
          span.field-label "Billed as"
          select
            option value=subscription "Subscription (your plan)"
            option value=metered "Pay per use (API key, needs a spending limit)"
        button.btn.primary type=button on:click "Add"
        button.btn type=button on:click "Cancel"
  `));
  // Each list has its short label above it (fieldBox).
  const [account, billing] = form.children[0].children.slice(0, 2).map((field) => field.children[1]);
  assert.equal(account.children[0].value, '', 'the first choice names no account');
  await button(form, 'Add').click();
  assert.deepEqual(page.toasts, ['Choose an account first.']);
  account.value = 'codex-main';
  billing.value = 'metered';
  await button(form, 'Add').click();
  assert.deepEqual(page.calls, [['addLane', { accountId: 'codex-main', billing: 'metered' }], ['renderLanes']]);
  page.calls.length = 0;
  await button(form, 'Cancel').click();
  assert.equal(holder.children[0], add, 'Cancel puts the add button back');
  assert.deepEqual(page.calls, [['switchingHoldOver']], 'and lets a change the open form held back be drawn');
});

test('an add that core refuses or that fails says why and leaves the form', async () => {
  for (const [answer, said] of [[async () => ({ ok: false, error: 'already on the switching list' }), 'already on the switching list'], [async () => null, 'unknown reason'], [async () => { throw new Error('busy'); }, 'busy']]) {
    const page = load({ sb: { addLane: answer } });
    const form = page.switchingAddForm(EMPTY.add, page.document.createElement('button'));
    form.children[0].children[0].children[1].value = 'claude-work';
    await button(form, 'Add').click();
    assert.deepEqual(page.toasts, [`Could not add that account to the list: ${said}`]);
    assert.deepEqual(page.names(), []);
  }
});

test('the mockup\'s page, drawn whole from core\'s view', () => {
  const page = load();
  const drawn = page.switchingListPage(MOCKUP);
  const section = drawn.children[1];
  assert.equal(drawn.children[0].className, 'subtabs accounts-lanes');
  // assert.deepEqual(section.children.map((n) => n.className), ['provider-head sl-head', 'sl-lead', 'sl-rule', 'sl-uses', 'sl-list', 'addbtn', 'panelnote sl-foot']);
  // What the list is comes under the rows and the add button, before the foot (noteUnderContent).
  assert.deepEqual(section.children.map((n) => n.className), ['provider-head sl-head', 'sl-rule', 'sl-uses', 'sl-list', 'addbtn', 'panelnote under-content', 'panelnote sl-foot']);
  assert.equal(outline(section.children[0]), lines(`
    div.provider-head.sl-head
      h2.grouphead id=provider-lanes "Switching list"
      div.provider-summary "3 rows · drag to reorder"
  `));
  assert.equal(section.attrs['aria-labelledby'], 'provider-lanes');
  // assert.equal(section.children[1].textContent, 'The accounts Switchboard may move work between or lend, and how each is billed.');
  // const rows = section.children[4].children;
  assert.equal(section.children[5].textContent, 'The accounts Switchboard may move work between or lend, and how each is billed.');
  const rows = section.children[3].children;
  assert.deepEqual(rows.map((r) => [r.draggable, byClass(r, 'sl-num')[0].textContent, byClass(r, 'sl-name')[0].textContent]), [[true, '1', 'Work'], [true, '2', 'Personal'], [true, '3', 'Main']]);
  assert.deepEqual(rows.map((r) => Object.keys(r.handlers).sort().join(',')), Array(3).fill('dragend,dragleave,dragover,dragstart,drop'), 'every row can be dragged');
  // assert.equal(outline(section.children[5]), 'button.addbtn type=button on:click "+ Add an account to the list"');
  assert.equal(outline(section.children[4]), 'button.addbtn type=button on:click "+ Add an account to the list"');
  // assert.equal(outline(section.children[6]), 'p.panelnote.sl-foot "The command line calls each row a lane (switchboard lanes)."');
  assert.equal(outline(section.children[6]), 'p.panelnote.sl-foot "The command line calls each row a lane (<code class=\\"cmd\\">switchboard lanes</code>)."');
});

test('an empty list draws its first words, no rows, Put my accounts on the list, and the add button opens the form', async () => {
  const page = load();
  const drawn = page.switchingListPage(EMPTY);
  const section = drawn.children[1];
  // assert.deepEqual(section.children.map((n) => n.className), ['provider-head sl-head', 'sl-lead', 'sl-lead', 'sl-uses', 'btn sl-put', 'addbtn', 'panelnote sl-foot']);
  // The first words and what the list is come under the add button, before the foot.
  assert.deepEqual(section.children.map((n) => n.className), ['provider-head sl-head', 'sl-uses', 'btn sl-put', 'addbtn', 'panelnote under-content', 'panelnote under-content', 'panelnote sl-foot']);
  assert.equal(section.children[0].children[1].textContent, 'Nothing on the list yet');
  // assert.equal(section.children[1].textContent, EMPTY.intro);
  assert.equal(section.children[4].textContent, EMPTY.intro);
  assert.equal(section.children[5].textContent, EMPTY.lead);
  await button(section, 'Put my accounts on the list').click();
  assert.deepEqual(page.calls, [['putOnList', null], ['renderLanes']]);
  // await section.children[5].click();
  // assert.equal(section.children[5].className, 'sl-add acct', 'the add button gives way to the form');
  await section.children[3].click();
  assert.equal(section.children[3].className, 'sl-add acct', 'the add button gives way to the form');
  // One row: no grip, no drag.
  const one = switchingListView({ settings: { lanes: [lane('lane-1', 'claude-work', 'claude', 'anthropic')] }, accounts: [work], now: NOW });
  const row = page.switchingListPage(one).children[1].children.find((n) => n.className === 'sl-list').children[0];
  assert.equal(row.draggable, false);
  assert.deepEqual(Object.keys(row.handlers), []);
});

test('a row on the page runs its own actions: its Sign in goes to that row\'s account', async () => {
  const out = switchingListView({ settings: { lanes: [lane('lane-1', 'claude-work', 'claude', 'anthropic')] }, accounts: [{ ...work, login: { signedIn: false } }], now: NOW });
  const page = load();
  const drawn = page.switchingListPage(out);
  await button(drawn, 'Sign in').click();
  assert.deepEqual(page.calls, [['signin', 'claude-work'], ['watchSwitchingRow', out.rows[0]]]);
});

test('renderLanes draws core\'s view into the panel, says when the state cannot be read, and drops a drawing overtaken by a newer one', async () => {
  const page = load({ real: ['renderLanes'], sb: { state: async () => ({ switchingList: MOCKUP, t3Colors: { 'claude-work': '#16a34a' } }) } });
  await page.renderLanes();
  assert.deepEqual(page.panel.children.map((n) => n.className), ['subtabs accounts-lanes', 'provider-section']);
  assert.deepEqual(page.getT3Colors(), { 'claude-work': '#16a34a' });
  assert.equal(page.switchingWatch.drawn, JSON.stringify(MOCKUP), 'what it was drawn from is kept, to notice a change');
  assert.deepEqual(page.calls.at(-1), ['watchSwitchingList', 1], 'and the minute check starts for this drawing');
  const failing = load({ real: ['renderLanes'], sb: { state: async () => { throw new Error('<gone>'); } } });
  failing.switchingWatch.drawn = 'the last good drawing';
  await failing.renderLanes();
  assert.equal(failing.panel.innerHTML, '<div class="empty">Could not load the switching list: &lt;gone&gt;</div>');
  // Nothing on screen is core's view now, so the minute check tries the page again rather
  // than find no change and leave the error up.
  assert.equal(failing.switchingWatch.drawn, null);
  assert.deepEqual(failing.calls.at(-1), ['watchSwitchingList', 1]);
  const broken = load({ real: ['renderLanes'], sb: { state: async () => ({ switchingList: null }) } });
  await broken.renderLanes();
  assert.match(broken.panel.innerHTML, /^<div class="empty">Could not load the switching list: /, 'a page that cannot be drawn says so');
  // A second drawing started while the first waited wins; the first draws nothing.
  let release;
  const slow = load({ real: ['renderLanes'], sb: { state: () => new Promise((r) => { release = r; }) } });
  const first = slow.renderLanes();
  slow.seqs.lanes += 1;
  release({ switchingList: MOCKUP, t3Colors: {} });
  await first;
  assert.deepEqual(slow.panel.children, []);
  const late = load({ real: ['renderLanes'], sb: { state: () => new Promise((r, j) => { release = j; }) } });
  const lateRun = late.renderLanes();
  late.seqs.lanes += 1;
  release(new Error('x'));
  await lateRun;
  assert.equal(late.panel.innerHTML, '', 'an overtaken failure says nothing either');
});

// ---- keeping the page current

test('the page draws itself again when core says something else, only while it is on screen and nothing is half done', async () => {
  const changed = switchingListView({ settings: { lanes: [] }, accounts: [work], now: NOW });
  const page = load({ real: ['refreshLanesIfChanged'], sb: { state: async () => { page.calls.push(['state']); return { switchingList: changed }; } } });
  page.seqs.lanes = 3;
  page.switchingWatch.drawn = JSON.stringify(MOCKUP);
  assert.equal(await page.refreshLanesIfChanged(), false, 'off screen');
  assert.deepEqual(page.calls, [], 'off screen nothing is read');
  page.panel.classList.add('on');
  assert.equal(await page.refreshLanesIfChanged(), true);
  assert.deepEqual(page.names(), ['state', 'renderLanes']);
  page.calls.length = 0;
  page.switchingWatch.drawn = JSON.stringify(changed);
  assert.equal(await page.refreshLanesIfChanged(), false, 'nothing changed, nothing drawn');
  assert.deepEqual(page.names(), ['state']);
  // An open add form or "..." menu is left alone.
  page.switchingWatch.drawn = 'before';
  const form = page.document.createElement('div');
  form.className = 'sl-add acct';
  page.panel.appendChild(form);
  page.calls.length = 0;
  assert.equal(await page.refreshLanesIfChanged(), false);
  form.className = 'menu open';
  assert.equal(await page.refreshLanesIfChanged(), false);
  form.className = 'menu';
  assert.equal(await page.refreshLanesIfChanged(), true, 'a closed menu is no reason to wait');
  assert.deepEqual(page.names(), ['state', 'state', 'state', 'renderLanes']);
  // Nor a row being dragged: a drawing makes new rows, which would refuse the drop.
  page.calls.length = 0;
  page.switchingWatch.held = false;
  form.className = 'acct sl-row dragging';
  assert.equal(await page.refreshLanesIfChanged(), false);
  assert.equal(page.switchingWatch.held, true, 'held back, to be drawn when the drag ends');
  form.className = 'acct sl-row';
  // Nor someone typing or choosing in a box on the page.
  for (const [tag, type] of [['input', undefined], ['input', 'text'], ['select', undefined], ['textarea', undefined]]) {
    const box = page.document.createElement(tag);
    if (type) box.type = type;
    form.appendChild(box);
    box.focus();
    page.switchingWatch.held = false;
    assert.equal(await page.refreshLanesIfChanged(), false, `${tag} ${type ?? ''}`);
    assert.equal(page.switchingWatch.held, true);
  }
  // A focused button or check box is not a reason: a mouse click leaves the focus on what it
  // clicked, and a row's own Sign in or Approve would go on offering a fix that is done.
  page.calls.length = 0;
  const focused = page.document.createElement('button');
  form.appendChild(focused);
  focused.focus();
  assert.equal(await page.refreshLanesIfChanged(), true, 'a focused button');
  const check = page.document.createElement('input');
  check.type = 'checkbox';
  form.appendChild(check);
  check.focus();
  assert.equal(await page.refreshLanesIfChanged(), true, 'a focused check box');
  page.document.activeElement = null;
  assert.equal(await page.refreshLanesIfChanged(), true, 'nothing focused is no reason to wait');
  page.document.activeElement = page.document.createElement('input');
  assert.equal(await page.refreshLanesIfChanged(), true, 'nor a box off this page');
  assert.deepEqual(page.names(), ['state', 'renderLanes', 'state', 'renderLanes', 'state', 'renderLanes', 'state', 'renderLanes']);
  // A state that cannot be read, or a drawing started meanwhile, draws nothing.
  const broken = load({ real: ['refreshLanesIfChanged'], sb: { state: async () => { throw new Error('busy'); } } });
  broken.panel.classList.add('on');
  assert.equal(await broken.refreshLanesIfChanged(), false);
  let release;
  const slow = load({ real: ['refreshLanesIfChanged'], sb: { state: () => new Promise((r) => { release = r; }) } });
  slow.panel.classList.add('on');
  const run = slow.refreshLanesIfChanged();
  slow.seqs.lanes += 1;
  release({ switchingList: changed });
  assert.equal(await run, false);
  assert.deepEqual(slow.names(), []);
});

test('the minute check reads only while the page is on screen, is current and the window is not away, and the next drawing replaces it', () => {
  const page = load({ real: ['watchSwitchingList'] });
  page.seqs.lanes = 2;
  page.watchSwitchingList(2);
  assert.equal(page.timers.length, 1);
  assert.equal(page.timers[0].ms, 60 * 1000);
  page.timers[0].fn();
  assert.deepEqual(page.calls, [], 'the page is not on screen');
  page.panel.classList.add('on');
  page.timers[0].fn();
  assert.deepEqual(page.names(), ['refreshLanesIfChanged']);
  page.document.hidden = true;
  page.timers[0].fn();
  page.document.hidden = false;
  page.seqs.lanes = 3;
  page.timers[0].fn();
  assert.deepEqual(page.names(), ['refreshLanesIfChanged'], 'nothing while the window is away, or after a newer drawing');
  page.watchSwitchingList(3);
  assert.deepEqual(page.timers.map((t) => t.cleared), [true, false], 'one timer at a time');
  assert.equal(page.switchingWatch.timer, 2);
});

test('after a row\'s own Sign in or Approve, that row is watched once until core says something else about it', async () => {
  let rows = MOCKUP.rows;
  const page = load({ real: ['watchSwitchingRow'], sb: { state: async () => ({ switchingList: { rows } }) } });
  const row = MOCKUP.rows[1];
  page.watchSwitchingRow(row);
  page.watchSwitchingRow(row);
  assert.equal(page.calls.length, 1, 'one watch for one row');
  const [name, condition, onDone, onTimeout] = page.calls[0];
  assert.equal(name, 'pollUntil');
  assert.equal(onDone, onTimeout);
  assert.equal(await condition(), false, 'the row still says what it said');
  rows = [MOCKUP.rows[0], { ...row, lending: { text: 'Approved for lending', approve: null } }, MOCKUP.rows[2]];
  assert.equal(await condition(), true, 'the approval landed');
  rows = [MOCKUP.rows[0], { ...row, state: { tone: 'warn', text: 'Not signed in', action: null } }, MOCKUP.rows[2]];
  assert.equal(await condition(), true, 'its state changed');
  rows = [MOCKUP.rows[0]];
  assert.equal(await condition(), true, 'the row is gone');
  onDone();
  // assert.deepEqual(page.calls.at(-1), ['refreshLanesIfChanged', false], 'drawn even with the keyboard still on the row\'s button');
  assert.deepEqual(page.calls.at(-1), ['refreshLanesIfChanged'], 'the page is drawn again');
  page.watchSwitchingRow(row);
  assert.equal(page.names().filter((n) => n === 'pollUntil').length, 2, 'watched again once the first watch is over');
});

test('the window going away to the tray ends a row watch without reading or drawing anything more', async () => {
  const page = load({ real: ['watchSwitchingRow'] });
  page.watchSwitchingRow(MOCKUP.rows[1]);
  const [, condition, onDone] = page.calls[0];
  page.calls.length = 0;
  page.document.hidden = true;
  assert.equal(await condition(), true, 'the watch is over');
  assert.deepEqual(page.calls, [], 'nothing was read');
  onDone();
  assert.deepEqual(page.calls, [], 'and nothing drawn: showing the window draws the page anyway');
  page.watchSwitchingRow(MOCKUP.rows[1]);
  assert.deepEqual(page.names(), ['pollUntil'], 'the row can be watched again');
});

test('a change held back is drawn once what held it ends, and only then', async () => {
  const page = load({ real: ['switchingHoldOver'] });
  page.switchingHoldOver();
  assert.deepEqual(page.calls, [], 'nothing was held back');
  page.switchingWatch.held = true;
  page.switchingHoldOver();
  assert.deepEqual(page.calls, [['refreshLanesIfChanged']]);
  assert.equal(page.switchingWatch.held, false);
  // The focus leaving a box on the page may end the hold; whether it did is decided again.
  const watching = load();
  const section = watching.switchingListPage(MOCKUP).children[1];
  await section.fire('focusout', { relatedTarget: byClass(section, 'addbtn')[0] });
  await section.fire('focusout', { relatedTarget: null });
  assert.deepEqual(watching.calls, [['switchingHoldOver'], ['switchingHoldOver']]);
});

/**
 * The page with what keeps it current running for real, from two views core gives: Work not
 * signed in, then signed in. Only the five-minute row watch (pollUntil) is a stand-in, so a
 * test can end it or run it out.
 */
function landingPage() {
  const rows = (login) => switchingListView({ settings: { lanes: [lane('lane-1', 'claude-work', 'claude', 'anthropic')] }, accounts: [{ ...work, login }], now: NOW });
  const before = rows({ signedIn: false });
  const after = rows(signedIn);
  let view = before;
  const page = load({
    real: ['renderLanes', 'refreshLanesIfChanged', 'switchingHoldOver', 'watchSwitchingList', 'watchSwitchingRow'],
    sb: { state: async () => ({ switchingList: view, t3Colors: {} }) },
  });
  page.panel.classList.add('on');
  const state = () => byClass(page.panel, 'state')[0].textContent;
  return { page, state, land: () => { view = after; } };
}
const settle = async () => { for (let i = 0; i < 5; i += 1) await tick(); };

test('after Sign in, with the focus left on its button, the window shown again draws the sign-in that landed', async () => {
  const { page, state, land } = landingPage();
  await page.renderLanes();
  assert.equal(state(), 'Not signed in');
  const signIn = button(page.panel, 'Sign in');
  signIn.focus();
  await signIn.click();
  assert.equal(page.document.activeElement, signIn, 'the click leaves the focus on Sign in');
  const [, condition, onDone] = page.calls.find((c) => c[0] === 'pollUntil');
  // The window goes to the tray while the person signs in; the watch ends there.
  page.document.hidden = true;
  assert.equal(await condition(), true);
  onDone();
  land();
  page.document.hidden = false;
  // What the window does when it is shown again.
  assert.equal(await page.refreshLanesIfChanged(), true);
  await settle();
  assert.notEqual(state(), 'Not signed in');
  assert.equal(button(page.panel, 'Sign in'), undefined, 'no Sign in is offered for a sign-in that landed');
});

test('a sign-in that lands after the row watch ran out is drawn by the minute check, with the focus still on Sign in', async () => {
  const { page, state, land } = landingPage();
  await page.renderLanes();
  const signIn = button(page.panel, 'Sign in');
  signIn.focus();
  await signIn.click();
  const [, , , onTimeout] = page.calls.find((c) => c[0] === 'pollUntil');
  onTimeout();
  await settle();
  assert.equal(state(), 'Not signed in', 'nothing had changed when the watch ran out');
  land();
  page.timers.filter((t) => !t.cleared).at(-1).fn();
  await settle();
  assert.notEqual(state(), 'Not signed in');
});

test('a change held while a menu or the add form was open is drawn when it closes, whatever button has the focus', async () => {
  const { page, state, land } = landingPage();
  await page.renderLanes();
  const toggle = byClass(page.panel, 'kebab')[0];
  toggle.focus();
  // What the "..." button's own click does (attachMenu); placing it needs a real layout.
  byClass(page.panel, 'menu')[0].classList.add('open');
  land();
  assert.equal(await page.refreshLanesIfChanged(), false, 'held while the menu is open');
  // The menu closes on the next click anywhere (closeMenus); the page hears that click too.
  byClass(page.panel, 'menu')[0].classList.remove('open');
  page.switchingHoldOver();
  await settle();
  // The keyboard keeps its place: the same row's "..." button in the new drawing (keepFocus).
  assert.notEqual(page.document.activeElement, toggle, 'the old button went with the old drawing');
  assert.equal(page.document.activeElement, byClass(page.panel, 'kebab')[0]);
  assert.deepEqual(page.document.activeElement.focusOptions, { preventScroll: true });
  assert.notEqual(state(), 'Not signed in');

  const form = landingPage();
  await form.page.renderLanes();
  await byClass(form.page.panel, 'addbtn')[0].click();
  const pick = byClass(form.page.panel, 'sl-add')[0].children[0].children[0];
  pick.focus();
  form.land();
  assert.equal(await form.page.refreshLanesIfChanged(), false, 'held while the form is open and its list chosen in');
  const cancel = button(form.page.panel, 'Cancel');
  cancel.focus();
  await cancel.click();
  await settle();
  assert.notEqual(form.state(), 'Not signed in');
});

test('a drawing of the Switching list puts the keyboard back on the same row\'s control without scrolling, and leaves it alone when that control is gone', async () => {
  const view = (workLogin, personalWeek) => switchingListView({
    settings: { lanes: [lane('lane-1', 'claude-work', 'claude', 'anthropic'), lane('lane-2', 'claude-personal', 'claude', 'anthropic')], quotaWatch: 'auto' },
    accounts: [{ ...work, login: workLogin }, personal],
    quotas: { 'claude-personal': reading(personalWeek, 5 * DAY) },
    now: NOW,
  });
  let current = view({ signedIn: false }, 30);
  const page = load({ real: ['renderLanes', 'refreshLanesIfChanged'], sb: { state: async () => ({ switchingList: current, t3Colors: {} }) } });
  page.panel.classList.add('on');
  await page.renderLanes();
  const row = (id) => walk(page.panel).find((n) => n.attrs?.['aria-labelledby'] === `lane-${id}`);
  assert.ok(button(row('lane-1'), 'Approve') && button(row('lane-2'), 'Approve'), 'both rows offer Approve');
  // On Personal's Approve when Personal's reading changes.
  const approve = button(row('lane-2'), 'Approve');
  approve.focus();
  current = view({ signedIn: false }, 95);
  assert.equal(await page.refreshLanesIfChanged(), true);
  await settle();
  assert.notEqual(page.document.activeElement, approve, 'the focus is not left on the button the drawing threw away');
  assert.equal(page.document.activeElement, button(row('lane-2'), 'Approve'), 'Personal\'s Approve, not Work\'s');
  assert.deepEqual(page.document.activeElement.focusOptions, { preventScroll: true });
  // On Work's Sign in when its sign-in lands: there is no Sign in to go back to.
  const signIn = button(row('lane-1'), 'Sign in');
  signIn.focus();
  current = view(signedIn, 95);
  assert.equal(await page.refreshLanesIfChanged(), true);
  await settle();
  assert.equal(button(row('lane-1'), 'Sign in'), undefined);
  assert.equal(page.document.activeElement, signIn, 'the focus is left where the drawing put it');
});

test('a refresh, the window coming back and leaving the page reach the Switching list', () => {
  const has = (text) => assert.ok(HTML.includes(text), text);
  has('sb.onRefresh(() => {\n  renderAccounts();\n  refreshLanesIfChanged();\n});\n');
  has("    if ($('#tab-accounts').classList.contains('on')) refreshVisibleUsage();\n    refreshLanesIfChanged();\n");
  has("  if (dest.panel !== 'lanes' && switchingWatch.timer) {\n    clearInterval(switchingWatch.timer);\n    switchingWatch.timer = null;\n  }\n");
  // A menu closes on any click or Escape in the window, so both may end the hold it put on.
  has("document.addEventListener('click', () => switchingHoldOver(), true);\ndocument.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') switchingHoldOver(); });\n");
  assert.ok(lift('openTab').includes('switchingWatch.timer'));
});

// ---- the lines inside renderAccounts, pinned at source

test('Accounts puts core\'s line under each tool heading, with the link that puts its accounts on the list', () => {
  const render = lift('renderAccounts');
  const has = (text) => assert.ok(render.includes(text), text);
  has('    const summary = state.toolSummaries?.[p.id] ?? null;\n');
  has('    const section = toolSection(p.id, p.name, summary ? summary.text : accountsSectionSummary(mine.length, found.length, active, p.followsLanes === true && p.hasQuota !== false, p.ranksByReset !== false && p.activeOnMetered !== true));\n');
  has("    if (summary?.link) section.querySelector('.provider-summary').append(' ', putOnListButton(summary.link.label, summary.link.toolId, 'linkbtn in-sentence', renderAccounts));\n");
  has('    const runOutLine = summary ? null : runOutLineFor(p);\n    if (runOutLine) section.appendChild(runOutLine);\n');
});

test('main.js sends the summaries and the page from core, and the bridge has its one new call', () => {
  // Plain script files, so read with the script reader: a line commented out is gone here.
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  const from = main.indexOf('async function stateSnapshot(');
  const snapshot = main.slice(from, main.indexOf('\n}\n', from));
  assert.ok(main.includes("import { putOnListFromWindow, switchingListNeeds, switchingListView, toolSummaries } from '../core/switching-list.js';\n"));
  assert.ok(snapshot.includes('    toolSummaries: toolSummaries({ providers, accounts, mode: settings.quotaWatch, lanes: settings.lanes }),\n'));
  assert.ok(snapshot.includes('    switchingList: switchingListView({ settings, accounts: reg.accounts, laneAccounts, quotas: usageReadings({ quotas: trayFacts.quotas, antigravityQuota: trayFacts.antigravityQuota }), activeIds: Object.fromEntries(Object.values(providers).map((p) => [p.id, p.activeAccountId])), toolNames: toolNames(), vendorNames: VENDOR_NAMES, checkedAt, antigravity }),\n'));
  // The Antigravity row takes Antigravity's presence from one read made for this drawing, the
  // same read its sign-in comes from and as fresh as the card's own (sb:antigravity), never a
  // copy kept from start-up, which went stale after the card's Install CLI or Sign in.
  // assert.ok(snapshot.includes('  const antigravity = await antigravityPresence().catch(() => null);\n  const allAccounts = await resolveAllAccounts(reg, { antigravityImpl: async () => antigravity });\n'));
  // The same one read is handed to the Accounts card with the drawing (antigravityCard), and
  // the tool lookup and the single sign-in tools are read once for it too.
  assert.ok(snapshot.includes('  const antigravity = await antigravityPresence().catch(() => null);\n'));
  assert.ok(snapshot.includes('  const allAccounts = await resolveAllAccounts(reg, { antigravityImpl: async () => antigravity, presenceImpl: async () => presence ?? [], installedImpl: async () => detected });\n'));
  assert.ok(snapshot.includes('    antigravityCard: antigravity ? antigravityForWindow(antigravity) : null,\n'));
  assert.doesNotMatch(main, /trayFacts\.antigravity\b(?!Quota)/, 'no kept copy of the presence is read or written');
  // assert.ok(main.includes("ipcMain.handle('sb:antigravity', async () => antigravityForWindow(await antigravityPresence()));\n"), 'the card reads it fresh too');
  // assert.ok(main.includes("ipcMain.handle('sb:antigravity', async (_e, opts) => antigravityForWindow(await antigravityPresence({ fresh: opts?.fresh === true })));\n"), 'the card reads it fresh too');
  assert.ok(main.includes("ipcMain.handle('sb:antigravity', async (_e, opts) => {\n  const presence = await antigravityPresence({ fresh: opts?.fresh === true });\n"), 'the card reads it fresh too');
  assert.ok(main.includes('  return antigravityForWindow(presence);\n});\n'));
  // And the card's own reading.
  assert.ok(main.includes("ipcMain.handle('sb:antigravityQuota', async (_e, force = false) => {\n  const reading = await getAntigravityQuota(force);\n  trayFacts.antigravityQuota = reading;\n  return withMeterTones(reading, loadSettings().thresholds);\n});\n"));
  // Whether a tool reports usage, and the words for one that does not, are one answer for the
  // cards, the list and the tray (usageReporting), and the Antigravity reading the list gets
  // is the one the tray menu shows.
  assert.ok(main.includes("import { usageReadings, usageReporting } from '../core/usage-reading.js';\n"));
  assert.ok(snapshot.includes('    const usage = usageReporting(p.id);\n'));
  assert.ok(snapshot.includes('      followsLanesNote: followsLanes ? followsLanesNote(p.name, byReset, usage.reported) : null,\n'));
  assert.ok(snapshot.includes('      hasQuota: usage.reported,\n      quotaNote: usage.note,\n      usageTitle: usage.title,\n'));
  assert.ok(main.includes('    antigravityQuota: trayFacts.antigravityQuota,\n'), 'the tray menu is given the same reading');
  assert.ok(main.includes('ranksByReset(settings, account.provider, registry().accounts), usageReporting(account.provider).reported);\n'));
  // The cards and the list say the same time beside a sign-in that is not known.
  assert.ok(snapshot.includes('  const checkedAt = (a) => authCache.get(a.id)?.at ?? Date.now();\n'));
  assert.ok(snapshot.includes('    cards: accountCardViews({ providers, accounts, checkedAt, nameOffers }),\n'));
  assert.ok(main.includes("ipcMain.handle('sb:putOnList', (_e, toolId) => putOnListFromWindow(toolId, { loadSettings, saveSettings, accounts: () => registry().accounts, laneAccounts: () => resolveAllAccounts(registry()), activeId: (id) => activeAccount(registry(), id)?.id ?? null, refresh }));\n"));
  const preload = withoutComments(fs.readFileSync(path.join(root, 'src', 'preload.cjs'), 'utf8'));
  assert.ok(preload.includes("  putOnList: (toolId = null) => ipcRenderer.invoke('sb:putOnList', toolId),\n"));
});

test('the stylesheet rules the Switching list work added are pinned whole', () => {
  // No test can draw the stylesheet, so the rules are compared as one block of text. Read
  // with comments left in, so a rule that is commented out changes the block and fails here.
  const start = RAW.indexOf('  /* The Switching list: the rule in force');
  const end = RAW.indexOf('\n', RAW.indexOf('  .sl-foot{')) + 1;
  assert.ok(start >= 0 && end > start, 'found the block');
  assert.equal(RAW.slice(start, end), [
    '  /* The Switching list: the rule in force, what the list is used for, one line per row. */',
    '  .provider-head.sl-head{flex-direction:row;align-items:baseline;gap:var(--sp-5);margin-top:var(--sp-2)}',
    '  .provider-head.sl-head .provider-summary{text-align:right;flex:0 0 auto}',
    '  /* The list\'s first words are grey notes under it now (noteUnderContent). */',
    '  /* .sl-lead{font-size:var(--fs-md);line-height:1.45;color:var(--ink);margin:0 var(--sp-1) var(--sp-4)} */',
    '  .sl-rule{background:var(--subtle);border-radius:6px;padding:var(--sp-3) var(--sp-4);margin:0 0 var(--sp-5);font-size:var(--fs-sm);line-height:1.5;color:var(--ink);text-wrap:pretty}',
    '  .sl-rule b{font-weight:600}',
    '  .sl-rule .linkbtn,.sl-uses .linkbtn,.linkbtn.in-sentence{font-size:inherit;text-decoration:underline;text-underline-offset:2px}',
    '  .sl-uses{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:var(--sp-4);row-gap:var(--sp-1);margin:0 var(--sp-1) var(--sp-5);color:var(--muted);font-size:var(--fs-sm);line-height:1.45}',
    '  .sl-uses b{color:var(--ink);font-weight:600;white-space:nowrap}',
    '  .sl-list{display:grid;gap:var(--sp-3);margin:0 0 var(--sp-4)}',
    '  .acct.sl-row{display:flex;align-items:center;gap:var(--sp-4);min-height:52px;margin:0;padding:var(--sp-2) var(--sp-4) var(--sp-2) var(--sp-5)}',
    '  .sl-num{flex:0 0 auto;width:12px;text-align:center;font-size:var(--fs-md);font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums}',
    '  .sl-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:var(--sp-1)}',
    '  .sl-line1{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-1) var(--sp-3);min-width:0;line-height:1.3}',
    '  .sl-dot{display:inline-flex;align-items:center}',
    '  .sl-name{font-size:var(--fs-lg);font-weight:700;white-space:nowrap}',
    '  .sl-tool{color:var(--muted);font-size:var(--fs-sm);margin-left:var(--sp-1)}',
    // Every row one height: the second line is as tall as a small button, and a row's
    // buttons stand in one column at the right at that small height (.btn.sl-btn).
    '  .sl-line2{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-1) var(--sp-5);min-width:0;min-height:var(--btn-h-sm)}',
    '  .sl-actions{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-end;gap:var(--sp-2);margin-left:auto}',
    '  .sl-actions + .menu-holder{margin-left:0}',
    '  .sl-line2 .state{min-width:150px;white-space:normal}',
    '  .sl-lend{color:var(--muted);font-size:var(--fs-sm);white-space:nowrap}',
    '  .sl-row .menu-holder{flex:0 0 auto;margin-left:auto}',
    '  .btn.sl-put{margin:0 0 var(--sp-3)}',
    '  .sl-add{margin:var(--sp-2) 0 var(--sp-1)}',
    '  .sl-foot{margin:var(--sp-5) var(--sp-1) var(--sp-1);font-size:var(--fs-sm)}',
    '',
  ].join('\n'));
});

test('every Switching list button is the small height, so a row with a button is no taller than one without', () => {
  const rules = rulesOf(styleOf(pageText('window')));
  const small = rules.find((r) => r.selectors.includes('.btn.sl-btn'));
  assert.equal(small?.decls['min-height'], 'var(--btn-h-sm)', 'the compact button rule names the row buttons');
  const line = rules.find((r) => r.head === '.sl-line2');
  assert.equal(line.decls['min-height'], 'var(--btn-h-sm)', 'and the line beside them is that tall with or without one');
});
