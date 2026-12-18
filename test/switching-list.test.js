import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN_OUT_CHOICES } from '../core/everyday.js';
import fs from 'node:fs';
import path from 'node:path';
import { approvalFix, laneApproval } from '../core/lane-tokens.js';
import { tempDir } from '../test-support/tempdir.js';
import { addLane, resolveAllAccounts } from '../core/lane-admin.js';
import {
  ADD_TO_LIST, BILLING_CHOICES, PUT_ON_LIST, REMOVE_ROW_CONFIRM, SWITCHING_LIST_EMPTY, SWITCHING_LIST_FOOT, SWITCHING_LIST_LEAD,
  accountsOffList, putAccountsOnList, putOnListFromWindow, readWhen, resetWhen, switchingListNeeds, switchingListView, toolSummaries, toolSummary,
} from '../core/switching-list.js';
import { accountCardView } from '../core/account-cards.js';
import { ANTIGRAVITY_NO_CLI_NOTE, USAGE_NOT_REPORTED, usageReadings, usageReporting } from '../core/usage-reading.js';
import { trayModel } from '../core/tray.js';
import { parseAntigravityUsage } from '../core/quota.js';
import { antigravityForWindow } from '../core/account-cards.js';

/**
 * The Switching list page and the line under each tool's heading on Accounts, as core words
 * them (core/switching-list.js). The page draws exactly these, so each promise is checked
 * here on the view itself: the order a row is really used in, its one state, its approval,
 * the three lines that say what the list is for, and which accounts the buttons put on it.
 */

const NOW = Date.UTC(2026, 11, 17, 12, 0); // a Thursday, noon UTC
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const FORMAT = { locale: 'en-US', timeZone: 'UTC' };
const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
const signedIn = { signedIn: true, level: 'ok', detail: 'Signed in' };
const signedOut = { signedIn: false, level: 'warn', detail: 'Not signed in' };
const reading = (session, week, weekResetsIn = 3 * DAY) => ({
  windows: [
    { key: 'session', usedPercent: session, resetsAt: NOW + 2 * HOUR },
    { key: 'week', usedPercent: week, resetsAt: NOW + weekResetsIn },
  ],
});

const work = { id: 'claude-work', provider: 'claude', label: 'Work', home: 'D:\\w', color: '#2563eb', login: signedIn };
const personal = { id: 'claude-personal', provider: 'claude', label: 'Personal', home: 'D:\\p', color: '#9333ea', login: signedIn };
const main = { id: 'codex-main', provider: 'codex', label: 'Main', home: 'D:\\m', login: signedIn };
const lane = (id, accountId, harness, provider, billing = 'subscription') => ({ id, harness, provider, accountId, billing, capabilities: ['chat'] });
const L1 = lane('lane-1', 'claude-work', 'claude', 'anthropic');
const L2 = lane('lane-2', 'claude-personal', 'claude', 'anthropic');
const L3 = lane('lane-3', 'codex-main', 'codex', 'openai');
// An approval as the mint path stores it: stamped with who gave it. Each Claude Code folder
// here is signed in as its own account of one organization, read through identityOf.
const ORG = 'org-1';
const APPROVED = { token: 'tok', accountId: 'claude-work', mintedAt: 1, organizationUuid: ORG, accountUuid: 'acct-claude-work' };
const identityOf = (a) => ({ organizationUuid: ORG, accountUuid: `acct-${a.id}` });

/** The mockup: two Claude Code accounts and one Codex account, Switch automatically, lending off. */
function mockup(extra = {}) {
  return switchingListView({
    settings: { lanes: [L1, L2, L3], quotaWatch: 'auto', laneTokens: { 'lane-1': APPROVED }, gateway: { enabled: false }, ...extra.settings },
    accounts: [work, personal, main],
    quotas: { 'claude-work': reading(10, 18, 3 * DAY), 'claude-personal': reading(5, 30, 5 * DAY), 'codex-main': reading(3, 9), ...extra.quotas },
    activeIds: { claude: 'claude-work', codex: 'codex-main' },
    toolNames: TOOL_NAMES,
    now: NOW,
    format: FORMAT,
    identityOf,
    ...extra.view,
  });
}

// ---- the page as the mockup draws it

test('the mockup\'s three rows: number, name, tool and billing, one state, and lending on Claude Code rows only', () => {
  const view = mockup();
  assert.equal(view.empty, false);
  assert.equal(view.count, '3 rows · drag to reorder');
  assert.equal(view.reorderable, true);
  assert.equal(view.intro, null, 'the first words for an empty list are not shown once there are rows');
  assert.equal(view.lead, 'The accounts Switchboard may move work between or lend, and how each is billed.');
  assert.deepEqual(view.rows.map((r) => [r.number, r.name, r.tool, r.state.tone, r.state.text, r.lending?.text ?? null, r.lending?.approve?.label ?? null]), [
    [1, 'Work', 'Claude Code (Anthropic) · Subscription', 'ok', 'New terminals use this', 'Approved for lending', null],
    [2, 'Personal', 'Claude Code (Anthropic) · Subscription', 'ok', 'Ready', 'Not approved for lending', 'Approve'],
    [3, 'Main', 'Codex (OpenAI) · Subscription', 'ok', 'New terminals use this', null, null],
  ]);
  assert.deepEqual(view.rows.map((r) => r.color), ['#2563eb', '#9333ea', null]);
  assert.deepEqual(view.rows[0].account, { id: 'claude-work', label: 'Work', color: '#2563eb' });
  assert.deepEqual(view.rows[1].lending.approve, approvalFix('lane-2', 'Personal', false), 'the same Approve button Health carries');
  assert.deepEqual(view.rows[0].menu, [
    { kind: 'color', label: 'Color' },
    { kind: 'remove', label: 'Remove', danger: true, confirm: REMOVE_ROW_CONFIRM },
  ]);
  assert.equal(view.rows[0].state.action, null);
  assert.equal(view.putMine, null, 'every account is on the list, so there is nothing to put on it');
  assert.equal(view.foot, 'The command line calls each row a lane (switchboard lanes).');
});

test('the rule line and the three lines say what the list is used for, with the real state', () => {
  const view = mockup();
  assert.deepEqual(view.rule, {
    parts: [
      { text: 'When an account runs out', bold: true },
      { text: ' is set to ', bold: false },
      { text: 'Switch automatically', bold: true },
      { text: ': the account whose week resets soonest goes first, and this list decides the rest.', bold: false },
    ],
    link: 'Change',
  });
  assert.deepEqual(view.uses, [
    { label: 'New terminals:', text: 'Switchboard picks between Work and Personal.', link: null },
    { label: 'switchboard run:', text: 'a job moves to the next ready row, also from Claude Code to Codex.', link: null },
    { label: 'Other places:', text: 'lending is off. Only accounts on this list can be lent.', link: null },
  ]);
  const lending = mockup({ settings: { gateway: { enabled: true } } });
  assert.equal(lending.uses[2].text, 'lending is on. Only accounts on this list can be lent.');
});

test('the rule names the choice in its own words: Do nothing and Tell me use the list in its order', () => {
  for (const choice of RUN_OUT_CHOICES) {
    const view = mockup({ settings: { quotaWatch: choice.id } });
    assert.equal(view.rule.parts[2].text, choice.label);
    assert.equal(view.rule.parts[3].text, choice.id === 'auto'
      ? ': the account whose week resets soonest goes first, and this list decides the rest.'
      : ': rows are used in this order.');
  }
});

/** A home folder whose own Pi has the Ollama models for this address (null: none), as setup leaves it. */
function piHome(address) {
  const home = tempDir('sb-sl-identity-');
  if (address) {
    const dir = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama', 'agent');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ providers: { 'ollama-vm': { baseUrl: address + '/v1' } } }));
  }
  return home;
}

test('with the Ollama fallback chosen, the switchboard run line says which jobs go to it when no row can start them', () => {
  const run = (view) => view.uses.find((u) => u.label === 'switchboard run:').text;
  const home = piHome('http://model-host:11434');
  assert.equal(run(mockup({ settings: { ollamaEndpoint: 'http://model-host:11434', ollamaFallback: 'qwen-7b' }, view: { home } })),
    'a job moves to the next ready row, also from Claude Code to Codex. When no row can start a job that is only a prompt of several words in quotes, Pi runs it on this computer with Qwen2.5-Coder 7B (Tools, Local models).');
  const empty = switchingListView({ settings: { lanes: [], quotaWatch: 'off', ollamaEndpoint: 'http://model-host:11434', ollamaFallback: 'qwen-14b' }, accounts: [work, main], toolNames: TOOL_NAMES, now: NOW, home });
  assert.equal(run(empty), 'a job started with this command needs at least one row here, unless it is only a prompt of several words in quotes: Pi then runs it on this computer with Qwen2.5-Coder 14B (Tools, Local models).');
  assert.equal(run(mockup({ settings: { ollamaFallback: 'qwen-99b' }, view: { home } })), 'a job moves to the next ready row, also from Claude Code to Codex.', 'a value core does not know is off');
});

test('a chosen Ollama fallback that cannot run on this computer now is said as that, never as Pi running the job', () => {
  const run = (view) => view.uses.find((u) => u.label === 'switchboard run:').text;
  const said = ' Qwen2.5-Coder 7B is chosen for a job no row can start, but cannot run on this computer now (Tools, Local models says why).';
  for (const [why, settings, home] of [
    ['older', { ollamaEndpoint: 'http://model-host:11434' }, piHome('http://old-host:11434')],
    ['missing', { ollamaEndpoint: 'http://model-host:11434' }, piHome(null)],
    ['not-set', {}, piHome('http://model-host:11434')],
  ]) {
    assert.equal(run(mockup({ settings: { ...settings, ollamaFallback: 'qwen-7b' }, view: { home } })), 'a job moves to the next ready row, also from Claude Code to Codex.' + said, why);
    const empty = switchingListView({ settings: { ...settings, lanes: [], quotaWatch: 'off', ollamaFallback: 'qwen-7b' }, accounts: [work, main], toolNames: TOOL_NAMES, now: NOW, home });
    assert.equal(run(empty), 'a job started with this command needs at least one row here.' + said, why);
  }
});

test('an empty list starts with why you may not need it, offers to put your accounts on it, and has no rule line', () => {
  const view = switchingListView({ settings: { lanes: [], quotaWatch: 'off' }, accounts: [work, main], toolNames: TOOL_NAMES, now: NOW });
  assert.equal(view.empty, true);
  assert.equal(view.count, 'Nothing on the list yet');
  assert.equal(view.reorderable, false);
  assert.equal(view.intro, 'You may not need this yet. This list matters when you have two or more accounts in total, including one Claude Code and one Codex, or when you lend an account on the Other places tab.');
  assert.equal(view.rule, null);
  assert.deepEqual(view.rows, []);
  assert.deepEqual(view.uses, [
    { label: 'New terminals:', text: 'When an account runs out is set to Do nothing, so this list does not change new terminals.', link: 'Change' },
    { label: 'switchboard run:', text: 'a job started with this command needs at least one row here.', link: null },
    { label: 'Other places:', text: 'lending is off. Only accounts on this list can be lent.', link: null },
  ]);
  assert.deepEqual(view.putMine, { label: 'Put my accounts on the list' });
  assert.deepEqual(view.add, {
    label: '+ Add an account to the list',
    accounts: [{ id: 'claude-work', label: 'Work (Claude Code)' }, { id: 'codex-main', label: 'Main (Codex)' }],
    billing: [{ id: 'subscription', label: 'Subscription (your plan)' }, { id: 'metered', label: 'Pay per use (API key, needs a spending limit)' }],
  });
  // On the other choices the link is not needed: the line does not name the setting.
  const auto = switchingListView({ settings: { lanes: [], quotaWatch: 'auto' }, accounts: [work], now: NOW });
  assert.deepEqual(auto.uses[0], { label: 'New terminals:', text: 'Nothing is on this list yet, so it does not change new terminals.', link: null });
});

test('the words the page shows are the constants core exports, so nothing else keeps a copy', () => {
  assert.equal(SWITCHING_LIST_LEAD, mockup().lead);
  assert.equal(SWITCHING_LIST_FOOT, mockup().foot);
  assert.equal(SWITCHING_LIST_EMPTY, switchingListView({ settings: { lanes: [] } }).intro);
  assert.equal(PUT_ON_LIST, 'Put my accounts on the list');
  assert.equal(ADD_TO_LIST, mockup().add.label);
  assert.deepEqual(BILLING_CHOICES.map((b) => b.short), ['Subscription', 'Pay per use (API key)']);
  assert.equal(REMOVE_ROW_CONFIRM, 'Remove this row from the switching list? Its approval and spending limit are discarded. The account and its sign-in stay.');
});

// ---- the order really in use

test('on Switch automatically each row is numbered by the order really used, soonest weekly reset first, while the list keeps its order', () => {
  // Personal's week resets a day from now, Work's in five days: Personal is used first.
  const view = mockup({ quotas: { 'claude-work': reading(10, 18, 5 * DAY), 'claude-personal': reading(5, 30, 1 * DAY) } });
  assert.deepEqual(view.rows.map((r) => [r.name, r.number]), [['Work', 2], ['Personal', 1], ['Main', 3]]);
  // On Tell me or Do nothing the list is followed as written.
  const told = mockup({ settings: { quotaWatch: 'notify' }, quotas: { 'claude-work': reading(10, 18, 5 * DAY), 'claude-personal': reading(5, 30, 1 * DAY) } });
  assert.deepEqual(told.rows.map((r) => r.number), [1, 2, 3]);
});

test('one row is not offered for dragging, and its count says so', () => {
  const view = switchingListView({ settings: { lanes: [L1] }, accounts: [work], now: NOW });
  assert.equal(view.count, '1 row');
  assert.equal(view.reorderable, false);
  assert.equal(view.uses[1].text, 'a job runs on the one row here.');
});

// ---- every state a row can be in

test('a row\'s state: not signed in with Sign in, sign-in not known, a limit with when it is back, usage unknown and nearly at limit', () => {
  const row = (account, quota, settings = {}, view = {}) => switchingListView({
    settings: { lanes: [L1, L2], quotaWatch: 'off', ...settings }, accounts: [work, account], quotas: { 'claude-work': reading(1, 1), 'claude-personal': quota }, activeIds: { claude: 'claude-work' }, now: NOW, format: FORMAT, ...view,
  }).rows[1].state;
  assert.deepEqual(row({ ...personal, login: signedOut }, null), { tone: 'warn', text: 'Not signed in', action: { kind: 'signin', label: 'Sign in' } });
  assert.deepEqual(row({ ...personal, login: null }, null), { tone: 'off', text: 'Sign-in not known', action: null }, 'with no time to give');
  // A limit reached is red, as LIMIT REACHED is on the account's card (core/state-tones.js).
  assert.deepEqual(row(personal, reading(100, 40)), { tone: 'bad', text: 'Limit reached, back 2:00 PM', action: null });
  assert.deepEqual(row(personal, { windows: [{ key: 'week', usedPercent: 100 }] }), { tone: 'bad', text: 'Limit reached', action: null }, 'no reset stated');
  assert.deepEqual(row(personal, reading(5, 5), { cooldowns: { 'lane-2': NOW + 2 * DAY } }), { tone: 'bad', text: 'Limit reached, back Sat 12:00 PM', action: null }, 'a row held after a refusal');
  assert.deepEqual(row(personal, { error: 'unavailable' }), { tone: 'off', text: 'Usage unknown', action: null }, 'read, but it failed');
  assert.deepEqual(row(personal, reading(20, 96, 2 * DAY)), { tone: 'warn', text: 'Nearly at limit, resets Sat 12:00 PM', action: null });
  assert.deepEqual(row(personal, { windows: [{ key: 'week', usedPercent: 96 }] }), { tone: 'warn', text: 'Nearly at limit', action: null }, 'no reset stated');
  // A reading with no five-hour or weekly figure cannot show room for the default, so the
  // tray calls it nearly at limit too (tooFullForDefault); it has no reset time to give.
  assert.deepEqual(row(personal, { windows: [{ key: 'week_fable', usedPercent: 50, resetsAt: NOW + DAY }] }), { tone: 'warn', text: 'Nearly at limit', action: null }, 'no five-hour or weekly window');
  assert.deepEqual(row(personal, reading(5, 30)), { tone: 'ok', text: 'Ready', action: null });
});

test('a sign-in or usage that cannot be read says how old the last reading is, as the account cards do', () => {
  const view = (account, quota, extra = {}) => switchingListView({
    settings: { lanes: [L2], quotaWatch: 'off' }, accounts: [account], quotas: { 'claude-personal': quota }, now: NOW, format: FORMAT, ...extra,
  }).rows[0].state.text;
  // The sign-in: when it was checked, a time or a function of the account, as the cards take it.
  assert.equal(view({ ...personal, login: null }, null, { checkedAt: NOW - 2 * HOUR }), 'Sign-in not known · checked 10:00 AM');
  assert.equal(view({ ...personal, login: null }, null, { checkedAt: (a) => (a.id === 'claude-personal' ? NOW - 2 * DAY : null) }), 'Sign-in not known · checked Dec 15, 12:00 PM', 'another day carries its date');
  // The usage: when the last reading was taken, or that there is none yet.
  const stale = { ...reading(5, 30), sampledAt: NOW - 3 * HOUR, stale: true, error: 'unavailable' };
  assert.equal(view(personal, { error: 'unavailable', observedAt: NOW - 30 * 60 * 1000 }), 'Usage unknown · last read 11:30 AM');
  assert.equal(view(personal, stale), 'Usage unknown · last read 9:00 AM', 'a reading that could not be refreshed is dated by when it was taken');
  // A reading that failed without saying when was still read, so it is not "not read yet".
  assert.equal(view(personal, { error: 'unavailable' }), 'Usage unknown');
  assert.equal(view(personal, null), 'Usage unknown · not read yet');
});

test('a row of a tool Switchboard reads no usage for says Usage not reported, as its account card does, on every setting', () => {
  const gemA = { id: 'gemini-a', provider: 'gemini', label: 'GemA', login: signedIn };
  const gemB = { id: 'gemini-b', provider: 'gemini', label: 'GemB', login: signedIn };
  const qwenA = { id: 'qwen-a', provider: 'qwen', label: 'QwenA', login: signedIn };
  const lanes = [lane('lane-g1', 'gemini-a', 'gemini', 'google'), lane('lane-g2', 'gemini-b', 'gemini', 'google'), lane('lane-q', 'qwen-a', 'qwen', 'qwen')];
  for (const quotaWatch of ['off', 'notify', 'auto']) {
    const view = switchingListView({ settings: { lanes, quotaWatch }, accounts: [gemA, gemB, qwenA], activeIds: { gemini: 'gemini-a', qwen: 'qwen-a' }, now: NOW, format: FORMAT });
    // Every row says it, the account new terminals use too, as every card of the tool does.
    assert.deepEqual(view.rows.map((r) => r.state), Array(3).fill({ tone: 'off', text: 'Usage not reported', action: null }), quotaWatch);
    if (quotaWatch === 'auto') assert.equal(view.uses[0].text, 'Gemini CLI reports no usage, so its plan accounts are not switched.', 'the line above says the same thing');
  }
  // The words are the card's (the window sends usageReporting's title as the card's title),
  // and the tray heading of the same tool says it has no usage reading.
  assert.equal(USAGE_NOT_REPORTED, 'Usage not reported');
  for (const id of ['gemini', 'qwen']) assert.equal(usageReporting(id).title, USAGE_NOT_REPORTED);
  const tray = trayModel({ providers: [{ id: 'gemini', name: 'Gemini CLI' }], accounts: [gemA, gemB], watchMode: 'auto', lanes, now: NOW });
  assert.ok(tray.some((r) => r.kind === 'heading' && r.label === 'Gemini CLI, no usage reading'));
  // A pay-per-use row of such a tool runs on its spending limit, so it is ready.
  const metered = switchingListView({ settings: { lanes: [lane('lane-g1', 'gemini-a', 'gemini', 'google', 'metered')], spendPolicies: { 'lane-g1': { budget: 5 } } }, accounts: [gemA], now: NOW }).rows[0].state;
  assert.equal(metered.text, 'Ready');
});

/**
 * Antigravity's reading as its reader makes it (parseAntigravityUsage, from the reply the
 * agy tool gives), with the fields fetchAntigravityQuota adds. Each group has a five-hour and
 * a weekly bucket; `[gemini5h, geminiWeek, other5h, otherWeek]` are the percentages used.
 */
function antigravityReading([gemini5h, geminiWeek, other5h, otherWeek], resets = {}) {
  const bucket = (name, window, used, at) => ({ name, window, used_percent: used, reset_time: at ? new Date(at).toISOString() : undefined });
  const raw = JSON.stringify({
    groups: [
      { name: 'Gemini', buckets: [bucket('5-hour', '5h', gemini5h, resets.gemini5h ?? NOW + 2 * HOUR), bucket('Weekly', 'weekly', geminiWeek, resets.geminiWeek ?? NOW + 3 * DAY)] },
      { name: 'Claude & GPT', buckets: [bucket('5-hour', '5h', other5h, resets.other5h ?? NOW + 4 * HOUR), bucket('Weekly', 'weekly', otherWeek, resets.otherWeek ?? NOW + 5 * DAY)] },
    ],
  });
  return { windows: [...parseAntigravityUsage(raw), { key: 'credits', label: 'Credits', usedPercent: null, resetsAt: null, valueLabel: '100' }], source: 'cli', vendor: 'Google Antigravity' };
}

test('an Antigravity row reads the usage the tray menu shows, judged on the windows its reader gives', () => {
  const ag = { id: 'antigravity', provider: 'antigravity', label: 'Antigravity', login: signedIn };
  const view = (antigravityQuota, mode = 'auto') => switchingListView({
    settings: { lanes: [lane('lane-ag', 'antigravity', 'antigravity', 'google')], quotaWatch: mode },
    accounts: [], laneAccounts: [ag], quotas: usageReadings({ quotas: { 'claude-work': reading(1, 1) }, antigravityQuota }), now: NOW, format: FORMAT,
    antigravity: { cliInstalled: true, signedIn: true },
  }).rows[0].state;
  // assert.deepEqual(view(reading(5, 30)), { tone: 'ok', text: 'Ready', action: null });
  // Light use is ready on every setting, as the Usage Monitor's 5% and 8% say.
  for (const mode of ['off', 'notify', 'auto']) assert.deepEqual(view(antigravityReading([5, 10, 3, 8]), mode), { tone: 'ok', text: 'Ready', action: null }, mode);
  // One window near its limit says so, with that window's reset.
  assert.deepEqual(view(antigravityReading([5, 10, 97, 8])), { tone: 'warn', text: 'Nearly at limit, resets 4:00 PM', action: null });
  assert.deepEqual(view(antigravityReading([5, 96, 3, 8])), { tone: 'warn', text: 'Nearly at limit, resets Sun 12:00 PM', action: null });
  // assert.equal(view({ ...reading(5, 100), observedAt: NOW }).text, 'Limit reached, back Sun 12:00 PM');
  assert.equal(view(antigravityReading([5, 100, 3, 8])).text, 'Limit reached, back Sun 12:00 PM');
  assert.equal(view(null).text, 'Usage unknown · not read yet', 'none taken yet');
  assert.equal(view({ error: 'no-usage-data' }).text, 'Usage unknown', 'its command-line tool had no figures');
  assert.equal(usageReporting('antigravity').reported, true);
});

test('an Antigravity row says Usage not reported where its card does: the desktop app alone, without the command-line tool', () => {
  const ag = { id: 'antigravity', provider: 'antigravity', label: 'Antigravity', login: signedIn };
  const presence = { appInstalled: true, cliInstalled: false, signedIn: true };
  // What the tray pass holds then: agy could not be run.
  const [row] = switchingListView({
    settings: { lanes: [lane('lane-ag', 'antigravity', 'antigravity', 'google')] },
    accounts: [], laneAccounts: [ag], quotas: usageReadings({ antigravityQuota: { error: 'unavailable' } }), now: NOW, antigravity: presence,
  }).rows;
  const card = antigravityForWindow(presence).usage;
  assert.deepEqual(row.state, { tone: 'off', text: card.title, action: null });
  assert.equal(card.title, USAGE_NOT_REPORTED);
  assert.equal(card.note, ANTIGRAVITY_NO_CLI_NOTE);
});

test('an Antigravity row built from the presence read for its drawing says what its card says, after agy is installed or Antigravity signed in', async () => {
  // stateSnapshot reads the presence once and hands that one read to the row's sign-in
  // (resolveAllAccounts) and to whether its usage is reported (switchingListView), as the
  // card is drawn from a fresh read of its own. Each step below is a later drawing.
  const rowFor = async (presence, antigravityQuota) => {
    const laneAccounts = await resolveAllAccounts({ accounts: [] }, { antigravityImpl: async () => presence, presenceImpl: async () => [], installedImpl: async () => [] });
    return switchingListView({
      settings: { lanes: [lane('lane-ag', 'antigravity', 'antigravity', 'google')] },
      accounts: [], laneAccounts, quotas: usageReadings({ antigravityQuota }), now: NOW, antigravity: presence,
    }).rows[0].state.text;
  };
  const steps = [
    [{ appInstalled: true, cliInstalled: false, signedIn: true }, { error: 'unavailable' }, USAGE_NOT_REPORTED],
    // Install CLI: the card now reads the usage, and the row waits for it too.
    [{ appInstalled: true, cliInstalled: true, signedIn: true }, null, 'Usage unknown \u00b7 not read yet'],
    [{ appInstalled: true, cliInstalled: true, signedIn: true }, { error: 'unavailable' }, 'Usage unknown'],
    // Signed out, then signed in again from the card.
    [{ appInstalled: true, cliInstalled: true, signedIn: false }, null, 'Not signed in'],
    [{ appInstalled: true, cliInstalled: true, signedIn: true }, null, 'Usage unknown \u00b7 not read yet'],
  ];
  for (const [presence, reading, text] of steps) {
    const row = await rowFor(presence, reading);
    assert.equal(row, text, JSON.stringify(presence));
    const card = antigravityForWindow(presence).usage;
    if (presence.signedIn) assert.equal(row === USAGE_NOT_REPORTED, card.reported === false, 'the row and the card agree');
  }
});

test('a Claude Code folder\'s sign-in is read only for a row that holds a live approval', () => {
  const asked = [];
  const reader = (a) => { asked.push(a.id); return identityOf(a); };
  switchingListView({ settings: { lanes: [L1, L2] }, accounts: [work, personal], now: NOW, identityOf: reader });
  assert.deepEqual(asked, [], 'no approval, nothing read');
  const view = switchingListView({ settings: { lanes: [L1, L2], laneTokens: { 'lane-1': APPROVED } }, accounts: [work, personal], now: NOW, identityOf: reader });
  assert.deepEqual(asked, ['claude-work']);
  assert.equal(view.rows[0].lending.text, 'Approved for lending');
});

test('a read time is the time alone on the same day, otherwise the date and time', () => {
  assert.equal(readWhen(NOW - 2 * HOUR, NOW, FORMAT), '10:00 AM');
  assert.equal(readWhen(NOW - DAY, NOW, FORMAT), 'Dec 16, 12:00 PM');
});

test('a row whose account Switchboard does not keep cannot be signed in or colored from here', () => {
  const found = { id: 'gemini', provider: 'gemini', label: 'Gemini CLI', login: signedOut };
  const view = switchingListView({ settings: { lanes: [lane('lane-9', 'gemini', 'gemini', 'google')] }, accounts: [], laneAccounts: [found], toolNames: TOOL_NAMES, now: NOW });
  const [r] = view.rows;
  assert.equal(r.name, 'Gemini CLI');
  assert.equal(r.tool, 'Gemini CLI (Google) · Subscription');
  assert.deepEqual(r.state, { tone: 'warn', text: 'Not signed in', action: null });
  assert.equal(r.account, null);
  assert.deepEqual(r.menu.map((m) => m.kind), ['remove']);
  assert.equal(r.lending, null, 'only Claude Code rows are lent');
});

test('a pay-per-use row with no spending limit is skipped and says so, with Set spending limit', () => {
  const metered = lane('lane-4', 'claude-work', 'claude', 'anthropic', 'metered');
  const bare = switchingListView({ settings: { lanes: [metered] }, accounts: [work], quotas: { 'claude-work': reading(1, 1) }, now: NOW }).rows[0];
  assert.equal(bare.tool, 'Claude Code (Anthropic) · Pay per use (API key)');
  assert.deepEqual(bare.state, { tone: 'warn', text: 'No spending limit, so this row is skipped', action: { kind: 'budget', label: 'Set spending limit' } });
  assert.deepEqual(bare.menu.map((m) => m.kind), ['color', 'budget', 'remove']);
  assert.equal(bare.budget, null);
  const set = switchingListView({ settings: { lanes: [metered], spendPolicies: { 'lane-4': { budget: 50 } } }, accounts: [work], quotas: { 'claude-work': reading(1, 1) }, now: NOW }).rows[0];
  assert.equal(set.tool, 'Claude Code (Anthropic) · Pay per use (API key) · Spending limit $50');
  assert.deepEqual(set.state, { tone: 'ok', text: 'Ready', action: null });
  assert.equal(set.budget, 50);
});

test('a row that names an account no longer on the list is called Account missing, with Remove in view', () => {
  const [r] = switchingListView({ settings: { lanes: [lane('lane-5', 'claude-gone', 'claude', 'anthropic')] }, accounts: [work], now: NOW }).rows;
  assert.equal(r.name, 'Account missing');
  assert.deepEqual(r.state, { tone: 'warn', text: 'Cannot be picked: the account is no longer on Switchboard\'s list', action: { kind: 'remove', label: 'Remove', confirm: REMOVE_ROW_CONFIRM } });
  // assert.deepEqual(r.lending, { text: 'Not approved for lending', approve: null }, 'nothing to approve for an account that is gone');
  assert.equal(r.lending, null, 'nothing about lending for an account that is gone');
  assert.equal(r.account, null);
  // Not even an approval it still holds, which can never be used again: the row says only
  // that it cannot be picked, with Remove.
  const [held] = switchingListView({ settings: { lanes: [lane('lane-5', 'claude-gone', 'claude', 'anthropic')], laneTokens: { 'lane-5': { token: 'tok', accountId: 'claude-gone', mintedAt: 1 } } }, accounts: [work], now: NOW }).rows;
  assert.equal(held.lending, null);
});

test('an approval that was cancelled, ran out or cannot be read here asks to be given again', () => {
  const lending = (entry) => switchingListView({ settings: { lanes: [L1], laneTokens: entry ? { 'lane-1': entry } : {} }, accounts: [work], now: NOW, identityOf }).rows[0].lending;
  assert.deepEqual(lending(null), { text: 'Not approved for lending', approve: approvalFix('lane-1', 'Work', false) });
  assert.equal(lending({ ...APPROVED, dead: true, deadReason: 'expired' }).approve.label, 'Approve again');
  assert.equal(lending({ accountId: 'claude-work', mintedAt: 1, unreadable: true }).approve.label, 'Approve again');
  assert.deepEqual(lending(APPROVED), { text: 'Approved for lending', approve: null });
});

test('an approval counts only while it matches the sign-in its folder holds, by the rule lending, switchboard run and Health use', () => {
  const settings = (entry) => ({ lanes: [L1], laneTokens: { 'lane-1': entry } });
  const row = (entry, who) => switchingListView({ settings: settings(entry), accounts: [work], now: NOW, identityOf: () => who }).rows[0].lending;
  const mismatch = { text: 'Approval no longer matches the sign-in', approve: approvalFix('lane-1', 'Work', true) };
  // The folder signed in again as another account of the organization, or in another one.
  assert.deepEqual(row(APPROVED, { organizationUuid: ORG, accountUuid: 'acct-someone-else' }), mismatch);
  assert.deepEqual(row(APPROVED, { organizationUuid: 'org-2', accountUuid: 'acct-claude-work' }), mismatch);
  // The folder's sign-in cannot be read, or the approval does not say who gave it (restored
  // from an older backup, copied by hand): lending refuses both, so the row does too.
  assert.deepEqual(row(APPROVED, null), mismatch);
  const unstamped = { token: 'tok', accountId: 'claude-work', mintedAt: 1 };
  assert.deepEqual(row(unstamped, identityOf(work)), mismatch);
  // The same answer as Health, Checks: it warns about exactly these, and not about a match.
  const health = (entry, who) => laneApproval(settings(entry), 'lane-1', who);
  assert.equal(health(unstamped, identityOf(work)), 'mismatch');
  assert.equal(health(APPROVED, identityOf(work)), 'approved');
  assert.deepEqual(row(APPROVED, identityOf(work)), { text: 'Approved for lending', approve: null });
  // Left alone, the view reads the folder itself, through the reader the lending server uses.
  const home = tempDir('sb-sl-identity-');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: ORG, accountUuid: 'acct-claude-work' } }));
  const read = switchingListView({ settings: settings(APPROVED), accounts: [{ ...work, home }], now: NOW }).rows[0].lending;
  assert.deepEqual(read, { text: 'Approved for lending', approve: null });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: ORG, accountUuid: 'acct-new' } }));
  assert.deepEqual(switchingListView({ settings: settings(APPROVED), accounts: [{ ...work, home }], now: NOW }).rows[0].lending, mismatch);
});

// ---- what the list is used for, in every situation

test('"New terminals:" on Tell me, and on Switch automatically with one account per tool or several tools to pick between', () => {
  assert.equal(mockup({ settings: { quotaWatch: 'notify' } }).uses[0].text, 'When an account runs out is set to Tell me, so a Windows notification names the next ready account on this list.');
  assert.equal(mockup({ settings: { quotaWatch: 'off' } }).uses[0].text, 'When an account runs out is set to Do nothing, so this list does not change new terminals.');
  assert.equal(mockup({ settings: { quotaWatch: 'off' } }).uses[0].link, null, 'the rule line carries the link');
  const one = switchingListView({ settings: { lanes: [L1, L3], quotaWatch: 'auto' }, accounts: [work, main], now: NOW });
  assert.equal(one.uses[0].text, 'Each tool has one account on this list, so there is nothing to switch to.');
  const home = { id: 'codex-home', provider: 'codex', label: 'Home', login: signedIn };
  const two = switchingListView({ settings: { lanes: [L1, L2, L3, lane('lane-6', 'codex-home', 'codex', 'openai')], quotaWatch: 'auto' }, accounts: [work, personal, main, home], now: NOW });
  assert.equal(two.uses[0].text, 'Switchboard picks between Work and Personal for Claude Code, and between Main and Home for Codex.');
  // A tool Switchboard reads no usage for is never moved between subscription accounts.
  const g1 = { id: 'gemini-a', provider: 'gemini', label: 'A', login: signedIn };
  const g2 = { id: 'gemini-b', provider: 'gemini', label: 'B', login: signedIn };
  const gLanes = [lane('g1', 'gemini-a', 'gemini', 'google'), lane('g2', 'gemini-b', 'gemini', 'google')];
  const blind = switchingListView({ settings: { lanes: gLanes, quotaWatch: 'auto' }, accounts: [g1, g2], now: NOW });
  assert.equal(blind.uses[0].text, 'Gemini CLI reports no usage, so its plan accounts are not switched.', 'never "one account" for a tool that has two');
  const both = switchingListView({ settings: { lanes: [L1, L2, ...gLanes], quotaWatch: 'auto' }, accounts: [work, personal, g1, g2], now: NOW });
  assert.equal(both.uses[0].text, 'Switchboard picks between Work and Personal for Claude Code. Gemini CLI reports no usage, so its plan accounts are not switched.');
  const q1 = { id: 'qwen-a', provider: 'qwen', label: 'Q1', login: signedIn };
  const q2 = { id: 'qwen-b', provider: 'qwen', label: 'Q2', login: signedIn };
  const blindTwo = switchingListView({ settings: { lanes: [...gLanes, lane('q1', 'qwen-a', 'qwen', 'qwen'), lane('q2', 'qwen-b', 'qwen', 'qwen')], quotaWatch: 'auto' }, accounts: [g1, g2, q1, q2], now: NOW });
  assert.equal(blindTwo.uses[0].text, 'Gemini CLI and Qwen Code report no usage, so their plan accounts are not switched.');
  // A second account only as a pay-per-use row: there are two accounts, but not two plans.
  const metered = switchingListView({ settings: { lanes: [L1, lane('lane-8', 'claude-personal', 'claude', 'anthropic', 'metered')], quotaWatch: 'auto' }, accounts: [work, personal], now: NOW });
  assert.equal(metered.uses[0].text, 'No tool has two subscription accounts on this list, so Switchboard does not switch between plans.');
  // A row whose account is no longer registered has no name to give, and is not counted.
  const gone = switchingListView({ settings: { lanes: [L1, lane('lane-7', 'claude-gone', 'claude', 'anthropic')], quotaWatch: 'auto' }, accounts: [work], now: NOW });
  assert.equal(gone.uses[0].text, 'Each tool has one account on this list, so there is nothing to switch to.');
});

test('"switchboard run:" names the move between tools only when the list holds them', () => {
  const run = (lanes) => switchingListView({ settings: { lanes }, accounts: [work, personal, main], toolNames: TOOL_NAMES, now: NOW }).uses[1].text;
  assert.equal(run([L1, L2]), 'a job moves to the next ready row.');
  assert.equal(run([L3, L1]), 'a job moves to the next ready row, also from Codex to Claude Code.');
  assert.equal(run([L1, L3, lane('g', 'gemini', 'gemini', 'google')]), 'a job moves to the next ready row, also from one tool to another.');
});

test('a reset time is the time alone today, the weekday and time up to seven days out, and the date alone further out', () => {
  // One function words a reset for the Switching list and the Usage Monitor (core/lanes-util.js).
  assert.equal(resetWhen(NOW + 8 * HOUR, NOW, FORMAT), '8:00 PM');
  assert.equal(resetWhen(NOW + 2 * DAY, NOW, FORMAT), 'Sat 12:00 PM');
  assert.equal(resetWhen(NOW + 6.25 * DAY, NOW, FORMAT), 'Wed 6:00 PM', 'a weekly limit more than six days out keeps its time');
  assert.equal(resetWhen(NOW + 6.5 * DAY, NOW, FORMAT), 'Dec 24, 12:00 AM', 'six and a half days out falls on today\'s weekday, so the date and time');
  assert.equal(resetWhen(NOW + 7 * DAY - HOUR, NOW, FORMAT), 'Dec 24, 11:00 AM', 'on today\'s weekday next week it is the date and time, never a weekday that reads as today');
  assert.equal(resetWhen(NOW + 7 * DAY, NOW, FORMAT), 'Dec 24');
  assert.equal(resetWhen(NOW + 10 * DAY, NOW, FORMAT), 'Dec 27');
});

// ---- putting accounts on the list

test('the accounts not yet on the list: tool by tool, the one new terminals use first, and a pay-per-use row does not count', () => {
  const lanes = [lane('m', 'claude-personal', 'claude', 'anthropic', 'metered')];
  const off = accountsOffList({ accounts: [personal, main, work], lanes, activeIds: { claude: 'claude-work' } });
  assert.deepEqual(off.map((a) => a.id), ['claude-work', 'claude-personal', 'codex-main']);
  assert.deepEqual(accountsOffList({ accounts: [personal, main, work], lanes: [L1], toolId: 'claude' }).map((a) => a.id), ['claude-personal']);
});

test('putting accounts on the list adds a subscription row for each through addLane, each with its own id', () => {
  const { settings, added } = putAccountsOnList({ lanes: [L3] }, { accounts: [work, personal, main], activeIds: { claude: 'claude-work' }, now: 1000 });
  assert.equal(added, 2);
  assert.deepEqual(settings.lanes.map((l) => [l.id, l.accountId, l.billing, l.harness, l.provider]), [
    ['lane-3', 'codex-main', 'subscription', 'codex', 'openai'],
    ['lane-1000', 'claude-work', 'subscription', 'claude', 'anthropic'],
    ['lane-1001', 'claude-personal', 'subscription', 'claude', 'anthropic'],
  ]);
  // The same rows the add form would make.
  assert.deepEqual(settings.lanes[1], addLane({ lanes: [L3] }, { accountId: 'claude-work' }, [work], 1000).lane);
  const one = putAccountsOnList({ lanes: [] }, { accounts: [work, personal, main], toolId: 'codex', now: 5 });
  assert.deepEqual(one.settings.lanes.map((l) => l.accountId), ['codex-main']);
  assert.deepEqual(putAccountsOnList({ lanes: [L1, L2, L3] }, { accounts: [work, personal, main] }), { settings: { lanes: [L1, L2, L3] }, added: 0 });
});

test('the window\'s handler reads the settings now, saves once and redraws, and saves nothing when nothing was added', async () => {
  const calls = [];
  let stored = { lanes: [], quotaWatch: 'auto' };
  const deps = {
    loadSettings: () => { calls.push('load'); return stored; },
    saveSettings: (s) => { calls.push('save'); stored = s; },
    accounts: () => [work, personal],
    laneAccounts: async () => { calls.push('laneAccounts'); return [work, personal]; },
    activeId: (id) => (id === 'claude' ? 'claude-personal' : null),
    refresh: () => calls.push('refresh'),
  };
  assert.deepEqual(await putOnListFromWindow('claude', deps), { ok: true, added: 2 });
  assert.deepEqual(calls, ['laneAccounts', 'load', 'save', 'refresh']);
  assert.deepEqual(stored.lanes.map((l) => l.accountId), ['claude-personal', 'claude-work'], 'the account new terminals use goes first');
  calls.length = 0;
  assert.deepEqual(await putOnListFromWindow(null, deps), { ok: true, added: 0 });
  assert.deepEqual(calls, ['laneAccounts', 'load'], 'nothing saved, nothing redrawn');
  assert.deepEqual(await putOnListFromWindow('nonsense', deps), { ok: false, error: 'nonsense accounts cannot go on the switching list' });
  const broken = { ...deps, loadSettings: () => { throw new Error('the settings file cannot be read'); } };
  assert.deepEqual(await putOnListFromWindow(null, broken), { ok: false, error: 'the settings file cannot be read' });
});

// ---- the line under each tool's heading on Accounts

const CODEX = { id: 'codex', name: 'Codex', hasQuota: true, followsLanes: false, activeAccountId: 'codex-work', runOutLine: null };
const CLAUDE = { id: 'claude', name: 'Claude Code', hasQuota: true, followsLanes: false, activeAccountId: 'claude-work', runOutLine: null };
const cw = { id: 'codex-work', provider: 'codex', label: 'Work', login: signedIn };
const cp = { id: 'codex-personal', provider: 'codex', label: 'Personal', login: signedIn };

test('the line under a tool says who new terminals use and why there is or is not something to switch to', () => {
  // The mockup's two lines.
  assert.deepEqual(toolSummary({ tool: CLAUDE, accounts: [work, { ...personal, login: signedOut }], mode: 'auto' }), {
    text: 'New terminals use: Work. Personal is not signed in, so there is nothing to switch to.', link: null,
  });
  assert.deepEqual(toolSummary({ tool: { ...CODEX, runOutLine: 'Codex only switches by itself from the switching list.' }, accounts: [cw, cp], mode: 'auto', lanes: [] }), {
    text: 'New terminals use: Work. Codex only switches by itself from the switching list.', link: { label: 'Add both accounts', toolId: 'codex' },
  });
});

test('the line under a tool in every other situation', () => {
  assert.equal(toolSummary({ tool: CLAUDE, accounts: [personal] }), null, 'no account of it is the one in use: the page counts them instead');
  assert.deepEqual(toolSummary({ tool: CLAUDE, accounts: [work] }), { text: 'New terminals use: Work. There is no other account to switch to.', link: null });
  const spare = { id: 'claude-spare', provider: 'claude', label: 'Spare', login: signedOut };
  assert.equal(toolSummary({ tool: CLAUDE, accounts: [work, { ...personal, login: signedOut }, spare] }).text, 'New terminals use: Work. Personal and Spare are not signed in, so there is nothing to switch to.');
  assert.equal(toolSummary({ tool: { ...CLAUDE, followsLanes: true, ranksByReset: true }, accounts: [work, personal], mode: 'auto' }).text, 'New terminals use: Work. Switchboard picks it from the switching list, soonest weekly reset first.');
  assert.equal(toolSummary({ tool: { ...CLAUDE, followsLanes: true, ranksByReset: false }, accounts: [work, personal], mode: 'auto' }).text, 'New terminals use: Work. Switchboard picks it from the switching list.');
  assert.equal(toolSummary({ tool: { ...CLAUDE, followsLanes: true, ranksByReset: true, activeOnMetered: true }, accounts: [work, personal], mode: 'auto' }).text, 'New terminals use: Work. Switchboard picks it from the switching list.', 'a pay-per-use row is never ranked by reset');
  assert.deepEqual(toolSummary({ tool: CLAUDE, accounts: [work, personal], mode: 'off' }), { text: 'New terminals use: Work. You choose which one with Use for new terminals.', link: null });
  const told = 'When this account runs out, a Windows notification names an account with room.';
  assert.deepEqual(toolSummary({ tool: { ...CLAUDE, runOutLine: told }, accounts: [work, personal], mode: 'notify' }), { text: `New terminals use: Work. ${told}`, link: null });
  assert.deepEqual(toolSummary({ tool: { ...CODEX, runOutLine: 'x.' }, accounts: [cw, cp, { ...cp, id: 'codex-3', label: 'Third' }], mode: 'auto' }).link, { label: 'Add all 3 accounts', toolId: 'codex' });
  assert.equal(toolSummary({ tool: { ...CODEX, runOutLine: 'x.' }, accounts: [cw, cp], mode: 'notify' }).link, null, 'only Switch automatically switches by itself');
  assert.equal(toolSummary({ tool: { ...CODEX, hasQuota: false, runOutLine: 'Codex reports no usage.' }, accounts: [cw, cp], mode: 'auto' }).link, null, 'a tool with no usage reading is not switched from the list either');
  assert.deepEqual(toolSummary({ tool: { ...CODEX }, accounts: [cw, cp], mode: 'notify', lanes: [] }), { text: 'New terminals use: Work.', link: null });
});

test('a tool with no usage reading that is on the list says why Use for new terminals is not offered, and how to get it back', () => {
  const GEMINI = { id: 'gemini', name: 'Gemini CLI', hasQuota: false, followsLanes: true, activeAccountId: 'gemini-a', runOutLine: 'Gemini CLI reports no usage, so Switchboard does not switch its plan accounts.' };
  const ga = { id: 'gemini-a', provider: 'gemini', label: 'GemA', login: signedIn };
  const gb = { id: 'gemini-b', provider: 'gemini', label: 'GemB', login: signedIn };
  assert.deepEqual(toolSummary({ tool: GEMINI, accounts: [ga, gb], mode: 'auto', lanes: [lane('g1', 'gemini-a', 'gemini', 'google')] }), {
    text: 'New terminals use: GemA. Gemini CLI reports no usage, so Switchboard does not switch its plan accounts. Gemini CLI is on the switching list, so Use for new terminals is not offered. To choose by hand, set When an account runs out to Tell me or Do nothing.',
    link: null,
  });
  assert.equal(toolSummary({ tool: { ...GEMINI, runOutLine: null }, accounts: [ga, gb], mode: 'auto' }).text,
    'New terminals use: GemA. Gemini CLI is on the switching list, so Use for new terminals is not offered. To choose by hand, set When an account runs out to Tell me or Do nothing.');
  // The card agrees: it offers no Use for new terminals while the tool follows the list.
  const card = accountCardView({ tool: GEMINI, account: gb, login: signedIn });
  assert.equal(card.buttons.some((b) => b.kind === 'use'), false);
  // Off the list, the cards offer it again and the line says nothing about it.
  assert.doesNotMatch(toolSummary({ tool: { ...GEMINI, followsLanes: false }, accounts: [ga, gb], mode: 'auto' }).text, /not offered/);
});

test('every tool gets its line, from its own accounts', () => {
  const lines = toolSummaries({ providers: { claude: CLAUDE, codex: CODEX }, accounts: [work, cw], mode: 'off' });
  assert.deepEqual(Object.keys(lines), ['claude', 'codex']);
  assert.equal(lines.claude.text, 'New terminals use: Work. There is no other account to switch to.');
  assert.equal(lines.codex.text, 'New terminals use: Work. There is no other account to switch to.');
});

test('every amber row the Switching list draws is counted once by the status sentence, with or without a health check', () => {
  // One row of every kind that can be amber or red. A presence tool (here Copilot CLI) and
  // Antigravity are on the list without being one of Switchboard's own accounts, so no
  // health check names them; Switchboard's own signed-out account is named by its check.
  const copilot = { id: 'copilot', provider: 'copilot', label: 'Copilot CLI', singleSignIn: true, login: { signedIn: false, level: 'warn', detail: 'CLI installed' } };
  const renewing = { ...personal, login: { signedIn: true, level: 'warn', detail: 'Login expires in 3 days' } };
  const out = { ...main, login: signedOut };
  const spare = { id: 'claude-spare', provider: 'claude', label: 'Spare', home: 'D:\\s', login: signedIn };
  const payOut = { id: 'claude-pay', provider: 'claude', label: 'Pay', home: 'D:\\pay', login: signedOut };
  const registered = [work, renewing, out, spare, payOut];
  const laneAccounts = [...registered, copilot];
  const lanes = [
    L1,
    lane('lane-renew', 'claude-personal', 'claude', 'anthropic'),
    lane('lane-out', 'codex-main', 'codex', 'openai'),
    lane('lane-copilot', 'copilot', 'copilot', 'github'),
    lane('lane-gone', 'claude-gone', 'claude', 'anthropic'),
    lane('lane-metered', 'claude-spare', 'claude', 'anthropic', 'metered'),
    lane('lane-pay-out', 'claude-pay', 'claude', 'anthropic', 'metered'),
  ];
  const settings = { lanes, quotaWatch: 'auto', laneTokens: { 'lane-1': APPROVED } };
  const view = switchingListView({ settings, accounts: registered, laneAccounts, quotas: {}, activeIds: { claude: 'claude-work' }, toolNames: TOOL_NAMES, now: NOW, format: FORMAT, identityOf });
  const needs = switchingListNeeds({ settings, accounts: laneAccounts, registered });
  const counted = new Map(needs.map((n) => [n.id.replace(/^lane-(gone|budget|signed-out)-/, ''), n]));
  const state = Object.fromEntries(view.rows.map((r) => [r.id, r.state]));
  assert.deepEqual(state['lane-renew'], { tone: 'warn', text: 'Needs a new sign-in', action: { kind: 'signin', label: 'Sign in again' } }, 'the same state, words and colour as its card');
  assert.equal(state['lane-copilot'].text, 'Not signed in');
  assert.equal(state['lane-pay-out'].text, 'Not signed in', 'a pay per use row that is signed out says only that');
  // A sign-in on one of Switchboard's own accounts is named by its health check.
  const byCheck = new Set(['lane-renew', 'lane-out', 'lane-pay-out']);
  for (const row of view.rows) {
    const amber = row.state.tone === 'warn' || row.state.tone === 'bad';
    if (!amber) continue;
    if (byCheck.has(row.id)) assert.equal(counted.has(row.id), false, `${row.id} is counted by its health check, not twice`);
    else assert.ok(counted.has(row.id), `${row.id} (${row.state.text}) is counted`);
  }
  assert.deepEqual(needs.map((n) => n.id).sort(), ['lane-budget-lane-metered', 'lane-gone-lane-gone', 'lane-signed-out-lane-copilot']);
  assert.equal(counted.get('lane-copilot').title, 'Copilot CLI on the switching list is not signed in');
  assert.ok(needs.every((n) => n.place === 'lanes' && n.level === 'warn'));
});
