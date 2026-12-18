import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAntigravityUsage } from '../core/quota.js';
import { withoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';
import { statusView } from '../core/attention.js';
import { colorDotBitmap, orderWords, trayModel, trayWarnings, trayWarningNeeds, trayTooltip, trayFlyoutModel, accountNote, accountUsage, noteSaysOut, whenBack, WATCH_MODES, TOOLTIP_LIMIT, antigravityMenuUsage, antigravityTooltipLines, parseAntigravityWindows } from '../core/tray.js';

/**
 * The tray menu is the part of Switchboard most people see most days, and until the rows
 * were separated from the Electron wiring it was also the only part with nothing behind
 * it that could be checked. It had been changed once since the app was written: one line,
 * adding an About entry, while lanes, MCP, per-account terminals and the apps list all
 * shipped without it noticing.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 7, 21, 12, 0, 0);

const FMT = { locale: 'en-GB', timeZone: 'UTC' };

const PROVIDERS = [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }];
const ACCOUNTS = [
  { id: 'claude-default', provider: 'claude', label: 'Main Account' },
  { id: 'claude-account-2', provider: 'claude', label: 'Secondary' },
  { id: 'codex-default', provider: 'codex', label: 'Default' },
];

const model = (over = {}) => trayModel({
  providers: PROVIDERS,
  accounts: ACCOUNTS,
  activeIds: { claude: 'claude-account-2', codex: 'codex-default' },
  watchMode: 'auto',
  now: NOW,

  ...over,
});

const labels = (rows) => rows.filter((r) => r.kind !== 'separator').map((r) => r.label);
const kinds = (rows, kind) => rows.filter((r) => r.kind === kind);

test('every registered account gets a row, under its own tool', () => {
  const rows = model();
  const headings = kinds(rows, 'heading').map((r) => r.label);
  assert.ok(headings.includes('Claude Code') && headings.includes('Codex'));
  assert.deepEqual(kinds(rows, 'account').map((r) => r.accountId), ['claude-default', 'claude-account-2', 'codex-default']);
});

test('the account in use is the one ticked, per tool', () => {
  const ticked = kinds(model(), 'account').filter((r) => r.checked).map((r) => r.accountId);
  assert.deepEqual(ticked, ['claude-account-2', 'codex-default'], 'one per tool, and only the active one');
});

// With lanes and the watch switching automatically, a row picked here would be switched
// straight back within five minutes, so the rows stop being choices for that tool only.
const LANES = [
  { id: 'lane-1', harness: 'claude', provider: 'anthropic', accountId: 'claude-default', billing: 'subscription' },
  { id: 'lane-2', harness: 'claude', provider: 'anthropic', accountId: 'claude-account-2', billing: 'subscription' },
];

test('a tool whose default follows its lanes shows its accounts without offering to switch', () => {
  const rows = model({ watchMode: 'auto', lanes: LANES });
  const claude = kinds(rows, 'account').filter((r) => r.accountId.startsWith('claude'));
  assert.deepEqual(claude.map((r) => r.enabled), [false, false]);
  assert.deepEqual(claude.filter((r) => r.checked).map((r) => r.accountId), ['claude-account-2'], 'the one in use is still ticked');
  assert.ok(kinds(rows, 'heading').some((r) => r.label === 'Claude Code, soonest weekly reset first'), 'and the heading says how it is picked');
  const codex = kinds(rows, 'account').find((r) => r.accountId === 'codex-default');
  assert.equal(codex.enabled, true, 'a tool with no lanes is untouched');
  assert.ok(kinds(rows, 'heading').some((r) => r.label === 'Codex'));
});

// Asked for on 2026-10-26: the heading said how accounts were picked while the rows sat in
// the order they were registered, so the list looked like the rule was not being followed.
test('a tool whose account is picked by reset lists its accounts in the order they would be used', () => {
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 21 }, { key: 'week', usedPercent: 6, resetsAt: NOW + 6 * DAY }] },
    'claude-account-2': { windows: [{ key: 'session', usedPercent: 1 }, { key: 'week', usedPercent: 84, resetsAt: NOW + 3 * HOUR }] },
  };
  const signedIn = { 'claude-default': true, 'claude-account-2': true };
  const order = (over) => kinds(model({ lanes: LANES, quotas, signedIn, ...over }), 'account').map((r) => r.accountId);
  assert.deepEqual(order({ watchMode: 'auto' }), ['claude-account-2', 'claude-default', 'codex-default']);
  assert.deepEqual(order({ watchMode: 'notify' }), ['claude-default', 'claude-account-2', 'codex-default'],
    'when a person is choosing, the list stays as registered');
  assert.deepEqual(order({ watchMode: 'auto', signedIn: { ...signedIn, 'claude-account-2': false } }), ['claude-default', 'claude-account-2', 'codex-default'],
    'an account that cannot run is not listed first, whatever its reading says');
  assert.deepEqual(order({ watchMode: 'auto', cooldowns: { 'lane-2': NOW + HOUR } }), ['claude-default', 'claude-account-2', 'codex-default'],
    'nor is one whose lane is cooling down');
  // Lanes set in the opposite order to registration, so a list that fell back to the
  // registry would be caught.
  const reversed = [LANES[1], LANES[0]];
  assert.deepEqual(order({ watchMode: 'auto', lanes: reversed, quotas: {}, signedIn: {} }), ['claude-account-2', 'claude-default', 'codex-default'],
    'before anything has been read, the lane order is all there is to go on');
});

// A hold the meter has overtaken is over for these lists as well (cooldownEnd in
// core/lanes.js). Left out of them, the tray would go on listing an account as waiting
// behind the others while the broker was already lending it again.
test('an account whose cooldown a newer reading has lifted is listed where it would be used again', () => {
  const reset = NOW + 3 * HOUR;
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 21 }, { key: 'week', usedPercent: 6, resetsAt: NOW + 6 * DAY }] },
    // Read ten minutes ago: the week this account was refused for has been handed back.
    'claude-account-2': { observedAt: NOW - 10 * 60 * 1000, windows: [{ key: 'session', usedPercent: 1 }, { key: 'week', usedPercent: 0, resetsAt: reset }] },
  };
  const held = { watchMode: 'auto', lanes: LANES, quotas, signedIn: { 'claude-default': true, 'claude-account-2': true }, cooldowns: { 'lane-2': reset } };
  const lists = {
    'the menu': (over) => kinds(model({ ...held, ...over }), 'account').map((r) => r.accountId).slice(0, 2),
    'the usage monitor': (over) => trayFlyoutModel({ providers: PROVIDERS, accounts: ACCOUNTS, activeIds: { claude: 'claude-default' }, now: NOW, ...held, ...over })
      .providers[0].accounts.map((a) => a.id),
  };
  for (const [name, list] of Object.entries(lists)) {
    assert.deepEqual(list({}), ['claude-default', 'claude-account-2'], `${name}: held, as nothing says when the hold began`);
    assert.deepEqual(list({ cooldownSince: { 'lane-2': NOW - HOUR } }), ['claude-account-2', 'claude-default'],
      `${name}: read after the hold began, so the account is back and its sooner reset puts it first`);
    assert.deepEqual(list({ cooldownSince: { 'lane-2': NOW - 60 * 1000 } }), ['claude-default', 'claude-account-2'],
      `${name}: a reading older than the hold changes nothing`);
  }
});

// Found in review: the account that resets soonest drops down the list once it is too
// full to take the default, which looked out of order under "soonest weekly reset first".
test('an account listed lower for being near its limit says so', () => {
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 21 }, { key: 'week', usedPercent: 6, resetsAt: NOW + 6 * DAY }] },
    'claude-account-2': { windows: [{ key: 'session', usedPercent: 93 }, { key: 'week', usedPercent: 40, resetsAt: NOW + 3 * HOUR }] },
  };
  const rows = kinds(model({ lanes: LANES, quotas, signedIn: { 'claude-default': true, 'claude-account-2': true }, activeIds: { claude: 'claude-default', codex: 'codex-default' } }), 'account');
  assert.deepEqual(rows.map((r) => r.label).slice(0, 2), ['Main Account', 'Secondary, nearly at limit']);
  assert.equal(kinds(model({ lanes: LANES, quotas, watchMode: 'notify' }), 'account').find((r) => r.accountId === 'claude-account-2').label, 'Secondary',
    'only where the watch is picking: a person choosing sees the list as it always was');
});

// Gemini CLI has no usage reading, so nothing ranks its accounts by reset and the watch
// leaves its default where it is; saying either beside its rows would be false.
test('a tool whose lanes are not ranked by reset is headed "set by the switching list", and one with no usage reading "no usage reading"', () => {
  const providers = [{ id: 'gemini', name: 'Gemini CLI' }, { id: 'claude', name: 'Claude Code' }];
  const accounts = [
    { id: 'g1', provider: 'gemini', label: 'Work' }, { id: 'g2', provider: 'gemini', label: 'Home' },
    { id: 'c1', provider: 'claude', label: 'Only' },
  ];
  const lanes = [
    { id: 'lg1', harness: 'gemini', accountId: 'g1', billing: 'subscription' },
    { id: 'lg2', harness: 'gemini', accountId: 'g2', billing: 'subscription' },
    { id: 'lc1', harness: 'claude', accountId: 'c1', billing: 'subscription' },
  ];
  const headings = kinds(trayModel({ providers, accounts, lanes, watchMode: 'auto', now: NOW }), 'heading').map((r) => r.label);
  assert.ok(headings.includes('Gemini CLI, no usage reading'), JSON.stringify(headings));
  assert.ok(headings.includes('Claude Code, set by the switching list'), 'one account has nothing to rank against');
});

test('the rows stay choices when the watch only tells you, does nothing, or there are no lanes', () => {
  for (const over of [{ watchMode: 'notify', lanes: LANES }, { watchMode: 'off', lanes: LANES }, { watchMode: 'auto', lanes: [] }]) {
    const rows = model(over);
    assert.ok(kinds(rows, 'account').every((r) => r.enabled === true), JSON.stringify(over.watchMode));
    assert.ok(kinds(rows, 'heading').some((r) => r.label === 'Claude Code'));
  }
});

test('a tool with no accounts of its own is left out', () => {
  const rows = model({ accounts: ACCOUNTS.filter((a) => a.provider === 'claude') });
  assert.ok(!kinds(rows, 'heading').some((r) => r.label === 'Codex'), 'the window is where you add one');
});

// The complaint that started this: the Accounts window shows six accounts on this
// machine and the tray showed three. The three it dropped hold one sign-in each, so
// there is nothing to switch between, but they are still accounts you have.
test('tools with a single sign-in are listed, as lines rather than choices', () => {
  const rows = model({
    alsoSignedIn: [
      { name: 'Antigravity', who: 'a google account, Google AI Pro', signedIn: true },
      { name: 'Copilot CLI', who: 'someone', signedIn: true },
      { name: 'Junie', who: null, signedIn: true },
      { name: 'Gemini CLI', who: null, signedIn: false },
    ],
  });
  const shown = kinds(rows, 'status').map((r) => r.label);
  assert.deepEqual(shown, [
    'Antigravity, a google account, Google AI Pro',
    'Copilot CLI, someone',
    'Junie, signed in',
    'Gemini CLI, not signed in',
  ]);
  assert.ok(kinds(rows, 'heading').some((r) => r.label === 'Also signed in'));
  assert.ok(shown.every((label) => !kinds(rows, 'account').some((a) => a.label === label)), 'never clickable');
});

test('nothing is said about single-sign-in tools when there are none', () => {
  assert.equal(kinds(model(), 'status').length, 0);
  assert.ok(!kinds(model(), 'heading').some((r) => r.label === 'Also signed in'));
});

// ---- The state word on a row ----

test('an account that is simply ready says nothing extra', () => {
  const fine = { windows: [{ key: 'session', usedPercent: 10 }, { key: 'week', usedPercent: 20 }] };
  assert.equal(accountNote({ signedIn: true }, fine, NOW), null);
  const rows = model({ notes: { 'claude-default': null } });
  assert.ok(kinds(rows, 'account').some((r) => r.label === 'Main Account'), 'the bare label, as before');
});

test('an account that cannot be clicked usefully says why', () => {
  assert.equal(accountNote({ signedIn: false }, null, NOW), 'signed out');
  assert.equal(accountNote({ signedIn: true }, { error: 'rate-limited' }, NOW), 'usage unknown');
  assert.equal(
    accountNote({ signedIn: true }, { windows: [{ key: 'week', usedPercent: 100, resetsAt: NOW + 3 * DAY }] }, NOW, FMT),
    'out until Monday',
  );
  assert.equal(
    accountNote({ signedIn: true }, { windows: [{ key: 'session', usedPercent: 100, resetsAt: NOW + 2 * HOUR }] }, NOW, FMT),
    'out until 14:00',
  );
});

test('an account with no reset time still says it is out', () => {
  const noReset = { sampledAt: NOW - HOUR, stale: true, windows: [{ key: 'week', usedPercent: 100, resetsAt: null }] };
  assert.equal(accountNote({ signedIn: true }, noReset, NOW), 'limit reached');
});

test('both ways a note can say an account is out are read as out, and nothing else is', () => {
  assert.equal(noteSaysOut('out until 14:00'), true);
  assert.equal(noteSaysOut('limit reached'), true);
  assert.equal(noteSaysOut('nearly at limit'), false);
  assert.equal(noteSaysOut(null), false);
  assert.equal(noteSaysOut(undefined), false);
});

test('the compact usage text names the five-hour and overall weekly meters', () => {
  const snapshot = { windows: [
    { key: 'session', usedPercent: 56 },
    { key: 'week', usedPercent: 90 },
    { key: 'week_sonnet', usedPercent: 5 },
  ] };
  assert.equal(accountUsage(snapshot), 'five-hour 56%, week 90%');
  assert.equal(accountUsage({ windows: [{ key: 'week', usedPercent: 19 }] }), 'week 19%');
  assert.equal(accountUsage({ ...snapshot, stale: true }), null, 'an old reading is not presented as current usage');
});

test('the state word is appended to the label, because Windows has no second line', () => {
  const rows = model({ notes: { 'claude-default': 'out until Monday' } });
  const row = kinds(rows, 'account').find((r) => r.accountId === 'claude-default');
  assert.equal(row.label, 'Main Account, out until Monday');
});

test('a reset is named by clock, weekday or date depending on how far off it is', () => {
  assert.equal(whenBack(NOW + 2 * HOUR, NOW, FMT), '14:00');
  assert.equal(whenBack(NOW + 3 * DAY, NOW, FMT), 'Monday');
  assert.match(whenBack(NOW + 30 * DAY, NOW, FMT), /\d/, 'a date, once a weekday would be ambiguous');
});

// ---- Warnings the app knew and the tray used to keep to itself ----

test('a machine with nothing wrong shows no warnings at all', () => {
  assert.equal(kinds(model(), 'warning').length, 0);
});

test('each thing that is wrong gets one row that leads to the right place', () => {
  const rows = model({
    accounts: [],
    overrideBlocking: true,
    strandedProviders: ['Claude Code'],
    update: 'v0.10.4',
  });
  assert.deepEqual(kinds(rows, 'warning').map((r) => [r.label, r.action]), [
    ['No accounts set up yet, open Switchboard', 'open:accounts'],
    ['A sign-in setting is blocking switching: open the health checks', 'open:health'],
    ['Claude Code is pointed at a folder that is not one of your accounts', 'open:accounts'],
    ['Update available: v0.10.4', 'open:about'],
  ]);
});

test('warnings come first, so they are read before anything is clicked', () => {
  const rows = model({ update: 'v0.10.4' });
  assert.equal(rows[0].kind, 'warning');
  assert.equal(rows[1].kind, 'separator');
});

// ---- Opening a terminal ----

// This shipped in v0.6.12 and never had a tray entry. It is the only thing here that
// changes nothing machine-wide: the terminal gets the account through its own
// environment, so it is a click rather than a decision.
test('every installed CLI can be opened on each of its accounts', () => {
  const rows = model({
    terminals: [
      { name: 'Claude Code', bin: 'claude', accounts: [{ id: 'claude-default', label: 'Main Account' }, { id: 'claude-account-2', label: 'Secondary' }] },
      { name: 'Codex', bin: 'codex', accounts: [{ id: 'codex-default', label: 'Default' }] },
    ],
  });
  const submenu = kinds(rows, 'submenu')[0];
  assert.equal(submenu.label, 'Open a terminal');
  assert.deepEqual(submenu.items.map((i) => i.label), [
    'Claude Code on Main Account',
    'Claude Code on Secondary',
    'Codex on Default',
  ]);
  assert.deepEqual(submenu.items[0], { kind: 'terminal', label: 'Claude Code on Main Account', bin: 'claude', accountId: 'claude-default', color: null });
});

test('a CLI with no accounts of its own opens on whatever is current', () => {
  const rows = model({ terminals: [{ name: 'Gemini CLI', bin: 'gemini', accounts: [] }] });
  assert.deepEqual(kinds(rows, 'submenu')[0].items, [{ kind: 'terminal', label: 'Gemini CLI', bin: 'gemini', accountId: null, color: null }]);
});

test('no installed CLI means no terminal entry rather than an empty one', () => {
  assert.equal(kinds(model({ terminals: [] }), 'submenu').length, 0);
  assert.equal(kinds(model({ terminals: [{ name: 'Ghost', bin: null, accounts: [] }] }), 'submenu').length, 0);
});

// ---- The watch, in the words it uses now ----

test('the current mode is on the parent, so it reads without opening', () => {
  assert.equal(kinds(model({ watchMode: 'auto' }), 'watch')[0].label, 'When an account runs out: Switch automatically');
  assert.equal(kinds(model({ watchMode: 'notify' }), 'watch')[0].label, 'When an account runs out: Tell me');
  assert.equal(kinds(model({ watchMode: 'off' }), 'watch')[0].label, 'When an account runs out: Do nothing');
});

test('the three modes are the three the app already had', () => {
  assert.deepEqual(WATCH_MODES.map(([id]) => id), ['off', 'notify', 'auto'], 'wording changed, behaviour did not');
  const watch = kinds(model({ watchMode: 'notify' }), 'watch')[0];
  assert.deepEqual(watch.modes.filter((m) => m.checked).map((m) => m.id), ['notify']);
  // The menu names the switching list, which those modes follow, and opens it.
  assert.deepEqual(watch.more, { label: 'Open the switching list...', action: 'open:lanes' });
});

test('an unrecognised mode falls back to doing nothing', () => {
  assert.equal(kinds(model({ watchMode: 'nonsense' }), 'watch')[0].label, 'When an account runs out: Do nothing');
});

// ---- The rest of the menu ----

test('the menu always ends with the same four entries', () => {
  const rows = model().filter((r) => r.kind !== 'separator');
  assert.deepEqual(labels(rows).slice(-4), ['Run health checks', 'About Switchboard', 'Start with Windows', 'Quit']);
});

test('opening Switchboard lands somewhere predictable', () => {
  const open = model().find((r) => r.label === 'Open Switchboard');
  assert.equal(open.action, 'open:accounts', 'not whichever tab happened to be open last');
});

test('Start with Windows reports the real setting', () => {
  assert.equal(model({ startWithWindows: true }).find((r) => r.kind === 'checkbox').checked, true);
  assert.equal(model({ startWithWindows: false }).find((r) => r.kind === 'checkbox').checked, false);
  assert.equal(model({ startWithWindows: false }).find((r) => r.kind === 'checkbox').label, 'Start with Windows');
});

test('Start with Windows that could not be read says so, rather than showing an empty box that reads as off', () => {
  const row = model({ startWithWindows: null }).find((r) => r.kind === 'checkbox');
  assert.equal(row.checked, false);
  assert.equal(row.label, 'Start with Windows (could not read it)');
});

// The tray menu is built synchronously from the last reading of the start-up entry, so
// these are what keep that reading current when the entry is changed outside the app
// (the command line, Windows' own Startup apps page). Pinned at source because main.js
// needs Electron to run.
test('the tray menu is given the start-up entry as last read, and the reading is renewed before the menu is looked at', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  assert.match(main, /startWithWindows: startup\.last\(\)\?\.on \?\? null,/, 'the tick follows the reading, unknown included');
  assert.match(main, /const startup = startupReader\(\{ onChange: \(\) => everydayChanged\(\) \}\);/, 'a changed reading redraws the tray and the window');
  assert.match(main, /tray\.on\('mouse-enter', \(\) => \{ startup\.fresh\(/, 'the pointer reaching the icon reads it again');
  // assert.match(main, /setInterval\(\(\) => \{ startup\.fresh\(\{ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS \}\); \}, 5 \* 60 \* 1000\);/, 'and so does the five-minute pass');
  assert.match(main, /const trayPass = passOneAtATime\(\[[^]*?\(\) => startup\.fresh\(\{ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS \}\),\n\s+\]\);\n\s+setTimeout\(trayPass, 20 \* 1000\);\n\s+setInterval\(trayPass, TRAY_PASS_MS\);/, 'and so does the five-minute pass');
  assert.match(main, /win\.on\('focus', \(\) => \{ startup\.fresh\(/, 'the window brought forward reads it again');
  assert.match(main, /win\.on\('show', \(\) => \{ startup\.fresh\(/, 'and so does the window shown');
  assert.match(main, /gettingStarted: await gettingStartedForAccounts\(\{ settings, installed, accounts, reader: startup, maxAgeMs: STARTUP_PAGE_MAX_AGE_MS, unread: STARTUP_UNREAD \}\),/, 'Accounts reads it for a panel that can show (core/app-actions.js decides when)');
  assert.match(main, /startWithWindows: \(\) => startup\.fresh\(\{ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS \}\), unread: STARTUP_UNREAD \}\)\);/, 'Settings, General reads it when it opens');
  assert.doesNotMatch(main, /getLoginItemSettings|setLoginItemSettings/, 'Electron\'s own login item is never read or written beside core');
});

test('no two separators ever sit together, and none opens or closes the menu', () => {
  const rows = model({
    update: 'v0.10.4',
    alsoSignedIn: [{ name: 'Junie', who: null, signedIn: true }],
    terminals: [{ name: 'Codex', bin: 'codex', accounts: [] }],
  });
  assert.notEqual(rows[0].kind, 'separator');
  assert.notEqual(rows[rows.length - 1].kind, 'separator');
  for (let i = 1; i < rows.length; i++) {
    assert.ok(!(rows[i].kind === 'separator' && rows[i - 1].kind === 'separator'), `double separator at ${i}`);
  }
});

test('an empty machine still offers the way out of being empty', () => {
  const rows = model({ accounts: [] });
  assert.equal(kinds(rows, 'account').length, 0);
  assert.equal(kinds(rows, 'heading').length, 0, 'no empty tool headings');
  assert.ok(kinds(rows, 'warning').some((r) => r.action === 'open:accounts'));
  assert.ok(labels(rows).includes('Quit'), 'and the menu still works');
});

// ---- The hover text ----
//
// The complaint that started this: hovering the tray showed which account each tool was
// set to and nothing else, while the menu one click away said one of the Claude accounts
// was out of quota. Two descriptions of the same machine, and the shorter one was the one
// shown without asking.

const tip = (over = {}) => trayTooltip({
  providers: PROVIDERS,
  accounts: ACCOUNTS,
  activeIds: { claude: 'claude-account-2', codex: 'codex-default' },
  ...over,
});

test('the hover names the account each tool is set to', () => {
  assert.equal(tip(), 'Claude Code:\n\u2003Secondary\nCodex:\n\u2003Default');
});

test('the hover does not spend the Windows limit repeating the app name', () => {
  assert.doesNotMatch(tip(), /^Switchboard(?:\n|$)/);
});

test('the hover shows five-hour and weekly usage for every active account', () => {
  assert.equal(tip({
    quotas: {
      'claude-account-2': { windows: [{ key: 'session', usedPercent: 56 }, { key: 'week', usedPercent: 90 }] },
      'codex-default': { windows: [{ key: 'session', usedPercent: 19 }, { key: 'week', usedPercent: 68 }] },
    },
  }), 'Claude Code:\n\u2003Secondary, five-hour 56%, week 90%\nCodex:\n\u2003Default, five-hour 19%, week 68%');
});

test('cached usage from another signed-in account is also put in the hover', () => {
  assert.equal(tip({
    signedIn: { 'claude-default': true },
    quotas: {
      'claude-default': { windows: [{ key: 'session', usedPercent: 99 }, { key: 'week', usedPercent: 100 }] },
    },
  }), 'Claude Code:\n\u2003Secondary\n\u2003Main Account, five-hour 99%, week 100%\nCodex:\n\u2003Default');
});

test('all four signed-in usage accounts fit in the real Windows tooltip limit', () => {
  const accounts = [
    { id: 'primary', provider: 'claude', label: 'primary-acct-1' },
    { id: 'backup', provider: 'claude', label: 'backup-acct' },
    { id: 'secondary', provider: 'claude', label: 'secondary-acct2' },
    { id: 'codex', provider: 'codex', label: 'Default' },
  ];
  const quota = (session, week) => ({ windows: [
    { key: 'session', usedPercent: session },
    { key: 'week', usedPercent: week },
  ] });
  const text = trayTooltip({
    providers: PROVIDERS,
    accounts,
    activeIds: { claude: 'primary', codex: 'codex' },
    signedIn: Object.fromEntries(accounts.map((account) => [account.id, true])),
    quotas: {
      primary: quota(88, 95),
      backup: quota(0, 97),
      secondary: quota(0, 100),
      codex: { windows: [{ key: 'week', usedPercent: 21 }] },
    },
  });
  assert.equal(text, [
    'Claude Code:',
    '\u2003primary-acct-1 5h88% wk95%',
    '\u2003backup-acct 5h0% wk97%',
    '\u2003secondary-acct2 5h0% wk100%',
    'Codex:',
    '\u2003Default wk21%',
  ].join('\n'));
  assert.equal(text.length, TOOLTIP_LIMIT - 'Switchboard\n'.length);
});

test('a signed-out state takes precedence over usage from the old login', () => {
  const lines = tip({
    notes: { 'claude-account-2': 'signed out' },
    quotas: { 'claude-account-2': { windows: [{ key: 'session', usedPercent: 56 }, { key: 'week', usedPercent: 90 }] } },
  }).split('\n');
  assert.ok(lines.includes('\u2003Secondary, signed out'));
});

test('the state of the account in use is said where the account is named', () => {
  const lines = tip({ notes: { 'claude-account-2': 'out until 7:00 PM' } }).split('\n');
  assert.ok(lines.includes('\u2003Secondary, out until 7:00 PM'));
});

test('an account you are not on is still mentioned when it needs attention', () => {
  const lines = tip({ notes: { 'claude-default': 'limit reached' } }).split('\n');
  assert.deepEqual(lines, ['Claude Code:', '\u2003Secondary', '\u2003Main Account, limit reached', 'Codex:', '\u2003Default']);
});

test('an account that is simply ready adds nothing to the hover', () => {
  assert.equal(tip({ notes: { 'claude-default': null } }), tip());
});

test('what is wrong is said before what is merely worth knowing', () => {
  const lines = tip({ update: 'v0.13.0', notes: { 'claude-default': 'limit reached' } }).split('\n');
  assert.ok(lines.indexOf('Update available: v0.13.0') < lines.findIndex((line) => line.includes('Main Account, limit reached')));
});

test('the hover never exceeds what Windows will show, and counts what it left out', () => {
  const many = [];
  const providers = [];
  for (let i = 0; i < 8; i++) {
    providers.push({ id: `tool-${i}`, name: `A tool with a long name ${i}` });
    many.push({ id: `acct-${i}`, provider: `tool-${i}`, label: `An account with a long label ${i}` });
  }
  const text = trayTooltip({ providers, accounts: many, activeIds: Object.fromEntries(providers.map((p, i) => [p.id, `acct-${i}`])) });
  assert.ok(text.length <= TOOLTIP_LIMIT, `${text.length} characters is more than Windows shows`);
  assert.match(text.split('\n').at(-1), /^and \d+ more$/);
  // Every provider that survived kept its account beneath it: no orphaned heading or
  // account line is passed off as a complete group.
  const lines = text.split('\n').slice(0, -1);
  for (let i = 0; i < lines.length; i += 2) {
    assert.match(lines[i], /^A tool with a long name \d:$/);
    assert.match(lines[i + 1], /^\u2003An account with a long label \d$/);
  }
});

test('an empty machine says so in the hover too', () => {
  assert.equal(trayTooltip({ providers: PROVIDERS, accounts: [] }), 'No accounts set up yet, open Switchboard');
});

test('the resident tray pass forwards every cached usage reading without polling providers when switching is off', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  const collect = main.indexOf('else reads.push(Promise.resolve(cachedQuotaIfPresent(a)));');
  const store = main.indexOf('trayFacts.quotas = snapshots;', collect);
  const gate = main.indexOf("if (settings.quotaWatch === 'off') return;", collect);
  assert.ok(collect >= 0 && store > collect, 'the tray gathers and stores all cache-only account usage');
  assert.ok(gate > store, 'the switching-mode gate comes after the hover facts are current');
  assert.doesNotMatch(main, /activeQuotaAccountIds/, 'cache-only tray usage is not restricted to the selected defaults');
  assert.match(main, /const QUOTA_TTL_MS = 5 \* 60 \* 1000;/, 'normal automatic reads are shared for five minutes');
  assert.match(main, /const RATE_LIMIT_BACKOFF_MS = 30 \* 60 \* 1000;/, 'a 429 slows automatic checks down further');
  assert.match(main, /const AUTH_FAILURE_BACKOFF_MS = 60 \* 60 \* 1000;/, 'a refused credential is not retried in a tight loop');
  assert.match(main, /function quotaAccountCacheKey\(account\)[\s\S]*credentialStamp\(account\)/, 'changing the credential ends its old cooldown');
  assert.match(main, /if \(!force && !hit\) \{\s+const shared = readSharedQuota\(/, 'a reading another process already made prevents a duplicate request');
  assert.match(main, /quotas: trayFacts\.quotas,/, 'the pure tooltip receives those snapshots');
  assert.match(main, /signedIn: trayFacts\.signedIn,/, 'the pure tooltip knows which registered accounts are signed in');
});

test('quota replies update only the tray instead of recursively redrawing the Accounts page', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  const start = main.indexOf("ipcMain.handle('sb:quota'");
  const end = main.indexOf("ipcMain.handle('sb:setUsageSource'", start);
  const handler = main.slice(start, end);
  assert.match(handler, /trayFacts\.quotas = \{ \.\.\.trayFacts\.quotas, \[account\.id\]: result \};\s+refreshTray\(\);/);
  assert.doesNotMatch(handler, /\brefresh\(\);/, 'a quota response must not trigger another render and another quota response');
});

/**
 * Antigravity's meters as core's own reader makes them from the CLI's reply, so these tests
 * find the windows by the keys and names a real reading carries ("gemini-5h-", "Gemini
 * (five-hour)"), not by ones a test made up.
 */
const AG_WINDOWS = parseAntigravityUsage({ groups: [
  { name: 'Gemini', buckets: [{ name: '5-hour', window: '5h', used_percent: 19 }, { name: 'Weekly', window: 'weekly', used_percent: 1 }] },
  { name: 'Claude & GPT', buckets: [{ name: '5-hour', window: '5h', used_percent: 0 }, { name: 'Weekly', window: 'weekly', used_percent: 0 }] },
] });

test('antigravityMenuUsage formats rate limits and credits for the menu', () => {
  const snapshot = {
    source: 'live',
    windows: [
      ...AG_WINDOWS,
      { key: 'credits', label: 'Credits', valueLabel: '$10.00 of $10.00 left' },
    ],
  };
  const lines = antigravityMenuUsage(snapshot, NOW);
  assert.deepEqual(lines, [
    'Gemini: five-hour 19%, week 1%',
    'Claude & GPT: five-hour 0%, week 0%',
    'Credits: $10.00 of $10.00 left',
  ]);
});

test('trayModel appends antigravity rate limits under Also signed in', () => {
  const snapshot = {
    source: 'live',
    windows: [
      ...AG_WINDOWS,
    ],
  };
  const rows = model({
    alsoSignedIn: [
      { name: 'Antigravity', who: 'test-account, Pro', signedIn: true },
    ],
    antigravityQuota: snapshot,
  });
  const statusRows = kinds(rows, 'status').map((r) => r.label);
  assert.deepEqual(statusRows, [
    'Antigravity, test-account, Pro',
    '  Gemini: five-hour 19%, week 1%',
    '  Claude & GPT: five-hour 0%, week 0%',
  ]);
});

test('trayTooltip includes Antigravity usage and stays within Windows limit', () => {
  const agSnapshot = {
    source: 'live',
    windows: [
      ...AG_WINDOWS,
    ],
  };
  const text = trayTooltip({
    providers: PROVIDERS,
    accounts: [
      { id: 'claude-1', provider: 'claude', label: 'primary-user' },
      { id: 'codex-1', provider: 'codex', label: 'Default' },
    ],
    activeIds: { claude: 'claude-1', codex: 'codex-1' },
    quotas: {
      'claude-1': { windows: [{ key: 'session', usedPercent: 1 }, { key: 'week', usedPercent: 98 }] },
      'codex-1': { windows: [{ key: 'week', usedPercent: 95 }] },
    },
    antigravityQuota: agSnapshot,
  });
  assert.ok(text.length <= TOOLTIP_LIMIT, `Tooltip length ${text.length} exceeds ${TOOLTIP_LIMIT}`);
  assert.ok(text.includes('Antigravity:'));
  assert.ok(text.includes('Gemini'));
  assert.ok(text.includes('Claude'));
});

test('trayTooltip prioritizes active accounts across providers when multiple accounts overflow', () => {
  const agSnapshot = {
    source: 'live',
    windows: [
      ...AG_WINDOWS,
    ],
  };
  const accounts = [
    { id: 'c1', provider: 'claude', label: 'primary-acct-1' },
    { id: 'c2', provider: 'claude', label: 'backup-acct' },
    { id: 'c3', provider: 'claude', label: 'secondary-acct2' },
    { id: 'codex', provider: 'codex', label: 'Default' },
  ];
  const quota = (session, week) => ({ windows: [
    { key: 'session', usedPercent: session },
    { key: 'week', usedPercent: week },
  ] });
  const text = trayTooltip({
    providers: PROVIDERS,
    accounts,
    activeIds: { claude: 'c1', codex: 'codex' },
    signedIn: { c1: true, c2: true, c3: true, codex: true },
    quotas: {
      c1: quota(88, 95),
      c2: quota(0, 97),
      c3: quota(0, 100),
      codex: { windows: [{ key: 'week', usedPercent: 21 }] },
    },
    antigravityQuota: agSnapshot,
  });
  assert.ok(text.length <= TOOLTIP_LIMIT, `Tooltip length ${text.length} exceeds ${TOOLTIP_LIMIT}`);
  assert.ok(text.includes('Claude Code:'));
  assert.ok(text.includes('Codex:'));
  assert.ok(text.includes('Antigravity:'));
  // Two Claude accounts were left out to make room, and the hover says so.
  if (!text.includes('backup-acct') && !text.includes('secondary-acct2')) {
    assert.match(text, /and \d+ more/, `the accounts left out must be counted:\n${text}`);
  }
});

test('an account row and its terminal entry carry the account color, and a plain one carries none', () => {
  const accounts = ACCOUNTS.map((a) => (a.id === 'claude-default' ? { ...a, color: '#2563eb' } : a));
  const rows = model({
    accounts,
    terminals: [{ name: 'Claude Code', bin: 'claude', accounts: [{ id: 'claude-default', label: 'Main', color: '#2563eb' }, { id: 'claude-account-2', label: 'Two' }] }],
  });
  const colors = Object.fromEntries(kinds(rows, 'account').map((r) => [r.accountId, r.color]));
  assert.equal(colors['claude-default'], '#2563eb');
  assert.equal(colors['claude-account-2'], null);
  assert.deepEqual(kinds(rows, 'submenu')[0].items.map((i) => i.color), ['#2563eb', null]);
  assert.equal(kinds(rows, 'account')[0].label, 'Main Account', 'the color never changes the words on the row');
});

test('the tray swatch is exactly that color on a clear background', () => {
  const dot = colorDotBitmap('#2563eb');
  assert.equal(dot.width, 16);
  assert.equal(dot.height, 16);
  assert.equal(dot.buffer.length, 16 * 16 * 4);
  const pixel = (x, y) => [...dot.buffer.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
  assert.deepEqual(pixel(8, 8), [0xeb, 0x63, 0x25, 255], 'the middle is the color itself, stored blue first');
  assert.deepEqual(pixel(0, 0), [0, 0, 0, 0], 'the edge stays see-through, so the swatch sits apart from the words');
  assert.equal(colorDotBitmap('blue'), null, 'a value that is not hex draws nothing');
  assert.equal(colorDotBitmap(null), null);
});

test('the tray menu draws an account\'s color as a small square, as the window and the Usage Monitor do, never as a round state dot', () => {
  const dot = colorDotBitmap('#2563eb');
  const alpha = (x, y) => dot.buffer[(y * 16 + x) * 4 + 3];
  // Near the corner of the square a round dot of the same size would be see-through.
  assert.equal(alpha(3, 3), 255);
  assert.equal(alpha(12, 12), 255);
  assert.equal(alpha(3, 12), 255);
  assert.equal(alpha(1, 8), 0, 'with a clear edge around it');
});

test('an account with no color still takes a dot-sized space once a neighbour has one', () => {
  const blank = colorDotBitmap(null, 16, { keepSpace: true });
  assert.equal(blank.width, 16);
  assert.ok(blank.buffer.every((v) => v === 0), 'the stand-in is fully see-through');
  const rows = model({ accounts: ACCOUNTS.map((a) => (a.id === 'claude-default' ? { ...a, color: '#2563eb' } : a)) });
  assert.ok(kinds(rows, 'account').every((r) => r.provider), 'each row says which tool it belongs to, so space is kept per tool');
});

test('trayFlyoutModel returns read-only accounts in automatic failover order with 5h and 7d progress bars', () => {
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 21, resetsAt: NOW + 2 * HOUR }, { key: 'week', usedPercent: 6, resetsAt: NOW + 6 * DAY }] },
    'claude-account-2': { windows: [{ key: 'session', usedPercent: 14, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 84, resetsAt: NOW + 3 * HOUR }] },
  };
  const signedIn = { 'claude-default': true, 'claude-account-2': true, 'codex-default': true };
  const flyout = trayFlyoutModel({
    providers: PROVIDERS,
    accounts: ACCOUNTS.map((a) => (a.id === 'claude-account-2' ? { ...a, color: '#2563eb' } : a)),
    activeIds: { claude: 'claude-account-2', codex: 'codex-default' },
    lanes: LANES,
    quotas,
    signedIn,
    watchMode: 'auto',
    alsoSignedIn: [{ name: 'Antigravity', who: 'test-account, Pro', signedIn: true }],
    antigravityQuota: {
      source: 'live',
      windows: AG_WINDOWS.slice(0, 2),
    },
    now: NOW,
  });

  assert.equal(flyout.providers.length, 2);
  const claude = flyout.providers[0];
  assert.equal(claude.id, 'claude');
  assert.equal(claude.how, 'soonest weekly reset first');
  assert.deepEqual(claude.accounts.map((a) => a.id), ['claude-account-2', 'claude-default']);
  assert.deepEqual(claude.accounts.map((a) => a.rank), [1, 2]);
  assert.equal(claude.accounts[0].badge, 'NEW TERMINALS');
  assert.equal(claude.accounts[0].color, '#2563eb');
  assert.equal(claude.accounts[0].session.usedPercent, 14);
  assert.equal(claude.accounts[0].week.usedPercent, 84);
  assert.ok(flyout.antigravity);
  assert.equal(flyout.antigravity.who, 'test-account, Pro');
  assert.equal(flyout.antigravity.windows.length, 2);
  // The Usage Monitor draws fullLabel, the meter name the reading carries.
  assert.deepEqual(flyout.antigravity.windows.map((w) => w.fullLabel), ['Gemini (five-hour)', 'Gemini (week)']);
});

test('trayFlyoutModel badges 100%-used accounts as LIMIT REACHED instead of NEARLY AT LIMIT', () => {
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 0, resetsAt: NOW + 2 * HOUR }, { key: 'week', usedPercent: 100, resetsAt: NOW + 2 * HOUR }] },
    'claude-account-2': { windows: [{ key: 'session', usedPercent: 14, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 63, resetsAt: NOW + 3 * HOUR }] },
  };
  const flyout = trayFlyoutModel({
    providers: PROVIDERS,
    accounts: ACCOUNTS,
    activeIds: { claude: 'claude-account-2', codex: 'codex-default' },
    lanes: LANES,
    quotas,
    signedIn: { 'claude-default': true, 'claude-account-2': true, 'codex-default': true },
    watchMode: 'auto',
    now: NOW,
  });
  const claude = flyout.providers.find((p) => p.id === 'claude');
  const exhausted = claude.accounts.find((a) => a.id === 'claude-default');
  assert.equal(exhausted.badge, 'LIMIT REACHED');
  assert.match(exhausted.note, /^out/);
  assert.equal(exhausted.badgeTone, 'bad', 'red, the tone the window\'s card gives LIMIT REACHED');
  assert.equal(exhausted.noteChip, null, 'the note says what the badge says, so no chip repeats it');
});

test('the Usage Monitor draws the badge words and colour the panel model gives it, and never matches on the words itself', () => {
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 0, resetsAt: NOW + 2 * HOUR }, { key: 'week', usedPercent: 100, resetsAt: NOW + 2 * HOUR }] },
    'claude-account-2': { windows: [{ key: 'session', usedPercent: 14, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 63, resetsAt: NOW + 3 * HOUR }] },
  };
  const flyout = trayFlyoutModel({
    providers: PROVIDERS, accounts: ACCOUNTS, lanes: LANES, quotas, watchMode: 'auto', now: NOW,
    activeIds: { claude: 'claude-account-2', codex: 'codex-default' },
    signedIn: { 'claude-default': true, 'claude-account-2': true, 'codex-default': true },
  });
  for (const a of flyout.providers.flatMap((p) => p.accounts)) {
    if (a.badge) assert.ok(['current', 'bad', 'warn'].includes(a.badgeTone), `${a.badge} has a colour`);
    else assert.equal(a.badgeTone, null);
  }
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const panel = fs.readFileSync(path.join(root, 'src', 'ui', 'usage-monitor.html'), 'utf8');
  assert.match(panel, /b\.textContent = a\.badge;/);
  assert.match(panel, /n\.textContent = a\.noteChip;/);
  assert.match(panel, /n\.className = 'badge note ' \+ toneClass\(a\.noteTone\);/, 'the chip takes core\'s tone too');
  assert.doesNotMatch(panel, /a\.badge === '|a\.note !== '|a\.note\.startsWith\(/,
    'the panel does not repeat the wording rules core/tray.js decides');
});

test('when 600ms dwell hover flyout is enabled, the native hover tooltip is suppressed', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  assert.match(main, /tray\.setToolTip\(loadSettings\(\)\.trayHoverFlyout \|\| flyoutOpen \? '' : trayTooltip\(inputs\)\)/);
  assert.match(main, /tray\.setToolTip\(loadSettings\(\)\.trayHoverFlyout \? '' : trayTooltip\(startupTray\)\)/);
});

test('the Usage Monitor window is resizable, movable, maximizable, pinnable across close, and remembers its bounds in settings across restarts', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  const settings = fs.readFileSync(path.join(root, 'core', 'settings.js'), 'utf8');
  const usageMonitorHtml = fs.readFileSync(path.join(root, 'src', 'ui', 'usage-monitor.html'), 'utf8');
  assert.match(settings, /flyoutBounds:\s*null/);
  assert.match(settings, /flyoutPinned:\s*false/);
  assert.match(main, /resizable:\s*true/);
  assert.match(main, /movable:\s*true/);
  assert.match(main, /maximizable:\s*true/);
  assert.match(main, /flyoutWin\.on\('resize',\s*rememberFlyoutBounds\)/);
  assert.match(main, /flyoutWin\.on\('move',\s*rememberFlyoutBounds\)/);
  // assert.match(main, /settings\.flyoutBounds\s*=\s*\{\s*x:\s*b\.x,\s*y:\s*b\.y,\s*width:\s*b\.width,\s*height:\s*b\.height\s*\}/);
  assert.match(main, /settings\.flyoutBounds\s*=\s*\{\s*x:\s*b\.x,\s*y:\s*b\.y,\s*width:\s*b\.width,\s*height:\s*b\.height,\s*userSized\s*\}/);
  assert.match(main, /if \(action === 'close'\) \{\s*\/\/[^\n]*\s*\/\/[^\n]*\s*hideFlyout\(\{ force: true \}\);\s*return \{ ok: true \};\s*\}/);
  assert.match(usageMonitorHtml, /id="btnPin"/);
  assert.match(usageMonitorHtml, /id="btnMin"/);
  assert.match(usageMonitorHtml, /id="btnMax"/);
  assert.match(usageMonitorHtml, /id="btnClose"/);
  const items = model();
  const monitorItem = items.find((r) => r.label === 'Usage Monitor');
  assert.ok(monitorItem, 'right-click menu includes Usage Monitor');
  assert.equal(monitorItem.action, 'open:flyout');
});

test('main window and Usage Monitor share Light / Dark / System theme and green/amber/red usage bars, and Health and Settings keep their sub-pages', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const settings = fs.readFileSync(path.join(root, 'core', 'settings.js'), 'utf8');
  const indexHtml = pageText('window');
  const usageMonitorHtml = fs.readFileSync(path.join(root, 'src', 'ui', 'usage-monitor.html'), 'utf8');

  // The theme choice lives on Settings, General now; its three saved values are unchanged.
  assert.match(settings, /THEME_MODES = \['system', 'light', 'dark'\]/);
  assert.match(indexHtml, /\['light', 'Light',/);
  assert.match(indexHtml, /\['dark', 'Dark',/);
  assert.match(indexHtml, /\['system', 'Match Windows',/);

  assert.match(indexHtml, /pages: \[\['health', 'Checks'\], \['provider-status', 'Service status'\]\]/);
  assert.match(indexHtml, /pages: \[\['settings', 'General'\], \['alerts', 'Alerts'\], \['backup', 'Backup'\], \['about', 'About'\]\]/);
  assert.match(indexHtml, /id="tab-health"/);
  assert.match(indexHtml, /id="tab-provider-status"/);
  assert.match(indexHtml, /id="tab-settings"/);
  assert.match(indexHtml, /id="tab-about"/);

  assert.match(usageMonitorHtml, /<title>Usage Monitor<\/title>/);
  assert.match(usageMonitorHtml, /function applyFlyoutTheme\(info\)/);
  assert.match(usageMonitorHtml, /function bindAccountHover\(el, text\)/);
  assert.match(usageMonitorHtml, /function attachRowResizer\(group, getGroups\)/);
  // The bars and the words beside them take the shared state colours (test/ui-status.test.js
  // keeps the window's and the Usage Monitor's copies equal): green, amber and red fills.
  assert.match(usageMonitorHtml, /--ok-fill: #107c41;/);
  assert.match(usageMonitorHtml, /--warn-fill: #d99a00;/);
  assert.match(usageMonitorHtml, /--bad-fill: #d13438;/);
  // Words of a meter that is fine stay in ink, as every OK state does; amber and red colour them.
  // assert.match(usageMonitorHtml, /\.meter-left\.warn,\s*\.meter-left\.bad \{ color: var\(--tone\); \}/);
  // Every meter's percentage text takes the same green, amber or red state colour as its bar.
  assert.match(usageMonitorHtml, /\.meter-left\.ok,\s*\.meter-left\.warn,\s*\.meter-left\.bad \{ color: var\(--tone\); \}/);
  assert.match(usageMonitorHtml, /\.bar\.ok > i,\s*\.bar\.warn > i,\s*\.bar\.bad > i,\s*\.bar\.off > i \{ background: var\(--tone-fill\); \}/);
  assert.match(usageMonitorHtml, /\.meter-name \{\s*color: var\(--ink\);/);
  assert.match(usageMonitorHtml, /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 320px\), 1fr\)\)/);
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  assert.match(usageMonitorHtml, /<strong>\$\{pct\}%<\/strong> used/);
  assert.match(usageMonitorHtml, /return ' &middot; Resets ' \+ esc\(timeStr\);/);
  assert.match(main, /function createWindow\(\) \{[\s\S]*?show:\s*false,/);
});








// The status sentence comes first in the hover text, as under the window's tab strip and at
// the top of the Usage Monitor, and the whole still fits in what Windows shows.
test('the hover starts with the status sentence and fits the accounts into what is left', () => {
  const status = statusView({ checks: [], watchMode: 'auto', lending: { on: true, needsYou: false } });
  assert.equal(tip({ status }), 'Nothing needs you. Switching: automatic. Lending: on.\nClaude Code:\n\u2003Secondary\nCodex:\n\u2003Default');
  const busy = statusView({ checks: [{ id: 'cred-claude-default', level: 'warn', title: 'Claude Code Main Account is not signed in' }], lending: { on: false, needsYou: true } });
  const many = Array.from({ length: 8 }, (_, i) => ({ id: `acct-${i}`, provider: 'claude', label: `Account number ${i}` }));
  const text = trayTooltip({ providers: PROVIDERS, accounts: many, activeIds: { claude: 'acct-0' }, signedIn: Object.fromEntries(many.map((a) => [a.id, true])), status: busy });
  assert.ok(text.length <= TOOLTIP_LIMIT, `${text.length}: ${text}`);
  assert.ok(text.startsWith(`${busy.tray}\n`), text);
  assert.match(text, /Claude Code:\n\u2003Account number 0/, 'the account new terminals use still shows');
});

test('the Usage Monitor is handed the same status sentence', () => {
  const status = statusView({ checks: [], watchMode: 'off', lending: { on: false, needsYou: false } });
  assert.equal(trayFlyoutModel({ providers: PROVIDERS, accounts: ACCOUNTS, now: NOW, status }).status, status);
  assert.equal(trayFlyoutModel({ providers: PROVIDERS, accounts: ACCOUNTS, now: NOW }).status, null);
});

test('an account card in the Usage Monitor says where it stands in words, only while that order is used', () => {
  const quotas = {
    'claude-default': { windows: [{ key: 'session', usedPercent: 21, resetsAt: NOW + 2 * HOUR }, { key: 'week', usedPercent: 6, resetsAt: NOW + 6 * DAY }] },
    'claude-account-2': { windows: [{ key: 'session', usedPercent: 14, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 30, resetsAt: NOW + 3 * HOUR }] },
  };
  const signedIn = { 'claude-default': true, 'claude-account-2': true, 'codex-default': true };
  const words = (watchMode, lanes, activeIds = { claude: 'claude-account-2', codex: 'codex-default' }) => {
    const flyout = trayFlyoutModel({ providers: PROVIDERS, accounts: ACCOUNTS, activeIds, lanes, quotas, signedIn, watchMode, now: NOW });
    return Object.fromEntries(flyout.providers.map((p) => [p.id, p.accounts.map((a) => a.order)]));
  };
  assert.deepEqual(words('auto', LANES), { claude: [null, 'next'], codex: [null] }, 'NEW TERMINALS already says it for the first; one Codex account shows nothing');
  assert.deepEqual(words('notify', LANES), { claude: [null, null], codex: [null] }, 'not on Switch automatically');
  assert.deepEqual(words('auto', []), { claude: [null, null], codex: [null] }, 'not on the switching list');
  // assert.deepEqual(words('auto', LANES, {}), { claude: ['next', 'then'], codex: [null] }, 'with no account in use, none is called the one new terminals use');
  // New terminals on a folder that is none of the accounts: the watch moves nothing then, so
  // no card claims a place in an order nobody follows.
  assert.deepEqual(words('auto', LANES, {}), { claude: [null, null], codex: [null] }, 'with no account in use, no card says next or then');
  const decided = (o) => Object.fromEntries(orderWords(o));
  assert.deepEqual(decided({ accounts: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], listedIds: ['a', 'b', 'c', 'd'], currentId: 'a', followsLanes: true }), { a: null, b: 'next', c: 'then', d: 'then' });
  assert.deepEqual(decided({ accounts: [{ id: 'a' }], listedIds: ['a'], currentId: 'a', followsLanes: true }), { a: null });
});

test('a tool with one account, or with new terminals on none of its accounts, shows no "next" or "then"', () => {
  const decided = (o) => Object.fromEntries(orderWords(o));
  // One account on the list, and new terminals on a folder that is not it: nothing, ever.
  assert.deepEqual(decided({ accounts: [{ id: 'a' }], listedIds: ['a'], currentId: null, followsLanes: true }), { a: null });
  assert.deepEqual(decided({ accounts: [{ id: 'a' }], listedIds: ['a'], currentId: 'elsewhere', followsLanes: true }), { a: null });
  // Two listed, new terminals on neither: the watch plans no switch then (core/watch.js), so nothing.
  assert.deepEqual(decided({ accounts: [{ id: 'a' }, { id: 'b' }], listedIds: ['a', 'b'], currentId: null, followsLanes: true }), { a: null, b: null });
  assert.deepEqual(decided({ accounts: [{ id: 'a' }, { id: 'b' }], listedIds: ['a', 'b'], currentId: 'elsewhere', followsLanes: true }), { a: null, b: null });
  // Through the Usage Monitor's own model, one Claude Code account on the list and new terminals elsewhere.
  const lone = [{ id: 'solo', provider: 'claude', label: 'Solo' }];
  const flyout = trayFlyoutModel({ providers: [PROVIDERS[0]], accounts: lone, activeIds: {}, lanes: [{ id: 'l1', harness: 'claude', provider: 'anthropic', accountId: 'solo', billing: 'subscription' }], signedIn: { solo: true }, watchMode: 'auto', now: NOW });
  assert.equal(flyout.providers[0].accounts[0].order, null);
});

test('"next" and "then" go only to accounts on the switching list, never to one Switchboard does not move to', () => {
  const accounts = [
    { id: 'work', provider: 'claude', label: 'Work' },
    { id: 'personal', provider: 'claude', label: 'Personal' },
    { id: 'spare', provider: 'claude', label: 'Spare' },
  ];
  const signedIn = { work: true, personal: true, spare: true };
  const words = (lanes, activeIds = { claude: 'work' }) => {
    const flyout = trayFlyoutModel({ providers: [PROVIDERS[0]], accounts, activeIds, lanes, signedIn, watchMode: 'auto', now: NOW });
    return Object.fromEntries(flyout.providers[0].accounts.map((a) => [a.id, a.order]));
  };
  const lane = (id, accountId) => ({ id, harness: 'claude', provider: 'anthropic', accountId, billing: 'subscription' });
  assert.deepEqual(words([lane('l1', 'work')]), { work: null, personal: null, spare: null }, 'only Work is on the list, so there is no order to tell');
  assert.deepEqual(words([lane('l1', 'work'), lane('l2', 'personal')]), { work: null, personal: 'next', spare: null }, 'Spare is off the list and is never moved to');
  assert.deepEqual(words([lane('l1', 'work'), lane('l2', 'personal'), lane('l3', 'spare')]), { work: null, personal: 'next', spare: 'then' });
});

test('only the account new terminals really use is marked as theirs, whether or not it is on the switching list', () => {
  const accounts = [
    { id: 'work', provider: 'claude', label: 'Work' },
    { id: 'personal', provider: 'claude', label: 'Personal' },
    { id: 'spare', provider: 'claude', label: 'Spare' },
  ];
  const lane = (id, accountId) => ({ id, harness: 'claude', provider: 'anthropic', accountId, billing: 'subscription' });
  const cards = (lanes, signedIn = { work: true, personal: true, spare: true }) => {
    const flyout = trayFlyoutModel({ providers: [PROVIDERS[0]], accounts, activeIds: { claude: 'work' }, lanes, signedIn, watchMode: 'auto', now: NOW });
    const group = flyout.providers[0];
    return { group, marks: Object.fromEntries(group.accounts.map((a) => [a.id, [a.badge, a.order]])) };
  };
  const newTerminals = (marks) => Object.entries(marks).filter(([, [badge, order]]) => badge === 'NEW TERMINALS' || order === 'new terminals').map(([id]) => id);
  // Work is in use and on the list.
  const on = cards([lane('l1', 'work'), lane('l2', 'personal'), lane('l3', 'spare')]);
  assert.deepEqual(newTerminals(on.marks), ['work']);
  assert.deepEqual(on.marks.personal[1], 'next');
  // Work is in use but not on the list: it alone is still the one new terminals use, and
  // the listed accounts read "next" and "then".
  const off = cards([lane('l2', 'personal'), lane('l3', 'spare')]);
  assert.deepEqual(newTerminals(off.marks), ['work']);
  assert.deepEqual([off.marks.personal[1], off.marks.spare[1], off.marks.work[1]], ['next', 'then', null]);
  assert.match(off.group.summary, /^New terminals use: Work/);
  const signedOut = cards([lane('l2', 'personal'), lane('l3', 'spare')], { work: true, personal: false, spare: false });
  assert.deepEqual(newTerminals(signedOut.marks), ['work']);
  // With none of the accounts in use, none is named as the one new terminals use.
  const none = trayFlyoutModel({ providers: [PROVIDERS[0]], accounts, activeIds: {}, lanes: [lane('l2', 'personal'), lane('l3', 'spare')], signedIn: { work: true, personal: true, spare: true }, watchMode: 'auto', now: NOW });
  assert.deepEqual(newTerminals(Object.fromEntries(none.providers[0].accounts.map((a) => [a.id, [a.badge, a.order]]))), []);
  assert.doesNotMatch(none.providers[0].summary, /New terminals use/);
});

test('a signed-out account reads "Not signed in" in amber in the Usage Monitor, as its card does', () => {
  const flyout = trayFlyoutModel({
    providers: [PROVIDERS[0]], accounts: ACCOUNTS.slice(0, 2), activeIds: { claude: 'claude-account-2' },
    signedIn: { 'claude-default': false, 'claude-account-2': true }, now: NOW,
    quotas: { 'claude-account-2': { windows: [{ key: 'session', usedPercent: 10, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 20, resetsAt: NOW + DAY }] } },
  });
  const out = flyout.providers[0].accounts.find((a) => a.id === 'claude-default');
  assert.equal(out.noteChip, 'Not signed in');
  assert.equal(out.noteTone, 'warn');
  assert.equal(out.note, 'signed out', 'the tray menu keeps its own short word');
  const fine = flyout.providers[0].accounts.find((a) => a.id === 'claude-account-2');
  assert.equal(fine.noteChip, null);
  assert.equal(fine.noteTone, null);
});

test('the warnings the Usage Monitor draws in amber are things that need the person, with where Show goes', () => {
  const facts = { accounts: [], overrideBlocking: true, strandedProviders: ['Codex'], update: 'v9.9.9' };
  assert.deepEqual(trayWarningNeeds(facts).map((n) => [n.id, n.place]), [['no-accounts', 'accounts'], ['override-blocking', 'health'], ['stranded-Codex', 'accounts'], ['update', 'about']]);
  assert.deepEqual(trayWarningNeeds(facts, { checksKnown: true }).map((n) => n.id), ['no-accounts', 'stranded-Codex', 'update'], 'a blocking sign-in setting is a health check of its own once the checks have run');
  // assert.deepEqual(trayWarnings(facts).map((w) => w.label), trayWarningNeeds(facts).map((n, i) => trayWarnings(facts)[i].label), 'the same warnings, in the same order');
  // Each amber warning the Usage Monitor draws has its counted item, in the same order.
  assert.equal(trayWarnings(facts).length, trayWarningNeeds(facts).length, 'one counted item per warning');
  assert.deepEqual(trayWarnings(facts).map((w) => w.action), trayWarningNeeds(facts).map((n) => `open:${n.place}`), 'the same warnings, in the same order, each Show going where its warning goes');
  assert.ok(trayWarningNeeds(facts).every((n) => n.level === 'warn' && n.title));
});
