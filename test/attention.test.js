import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionSummary, keptAnswers, lendingAttention, onceByAccount, oneRunAtATime, statusKeeper, statusSettingsKey, statusView, trayIconFile, STATUS_TRAY_MAX } from '../core/attention.js';
import { trayWarningNeeds } from '../core/tray.js';
import { switchingListNeeds } from '../core/switching-list.js';
import { t3SignInNeeds } from '../core/t3env.js';
import { createGatewayKey, recordGatewayKeyUse } from '../core/gateway-keys.js';

test('nothing needs the person when every check is green or only a note', () => {
  const r = attentionSummary({ checks: [
    { id: 'billing-override', level: 'ok', title: 'No API key overriding subscription billing' },
    { id: 'ollama', level: 'info', title: 'Ollama service not running' },
    { id: 'stray-account-gemini', level: 'info', title: 'Gemini CLI is not installed' },
  ] });
  assert.deepEqual(r, { needed: false, count: 0, items: [] });
});

test('a warning or a failure needs the person, and each one is counted', () => {
  const r = attentionSummary({ checks: [
    { id: 'cred-claude-work', level: 'warn', title: 'Claude Code "Work" is not signed in' },
    { id: 'ollama', level: 'info', title: 'Ollama service not running' },
    { id: 'billing-override-ANTHROPIC_API_KEY', level: 'bad', title: 'ANTHROPIC_API_KEY would override subscription billing' },
    { id: 'lane-token-missing-lane-1', level: 'warn', title: 'Work has no approval (setup token) yet' },
  ] });
  assert.equal(r.needed, true);
  assert.equal(r.count, 3);
  assert.equal(r.items[0].level, 'bad', 'the worst comes first');
  assert.deepEqual(r.items.map((i) => i.id).sort(), ['billing-override-ANTHROPIC_API_KEY', 'cred-claude-work', 'lane-token-missing-lane-1']);
});

test('no checks, or an answer that is not a list, reads as nothing to do rather than failing', () => {
  assert.deepEqual(attentionSummary(), { needed: false, count: 0, items: [] });
  assert.deepEqual(attentionSummary({ checks: null }), { needed: false, count: 0, items: [] });
  assert.deepEqual(attentionSummary({ checks: [null, { level: 'warn' }] }).count, 1);
});

test('the answer carries only the check id, level and title, and where Show goes, never its detail text', () => {
  const r = attentionSummary({ checks: [{ id: 'x', level: 'warn', title: 'T', detail: 'D', fix: { action: 'a' } }] });
  assert.deepEqual(r.items, [{ id: 'x', level: 'warn', title: 'T', place: 'health' }]);
});

test('a second request while the checks are running shares that run instead of starting another', async () => {
  let runs = 0;
  let finish;
  const checks = oneRunAtATime(() => { runs += 1; return new Promise((resolve) => { finish = resolve; }); });
  const first = checks.run();
  const second = checks.run();
  const dot = checks.recent(60000);
  await Promise.resolve();
  finish(['answer']);
  assert.deepEqual(await Promise.all([first, second, dot]), [['answer'], ['answer'], ['answer']]);
  assert.equal(runs, 1);
});

test('the dot takes an answer younger than its limit, and a new run starts once it is older', async () => {
  let clock = 1000;
  let runs = 0;
  const checks = oneRunAtATime(async () => { runs += 1; return runs; }, { now: () => clock });
  assert.equal(await checks.recent(60000), 1);
  clock += 59000;
  assert.equal(await checks.recent(60000), 1, 'still fresh');
  clock += 2000;
  assert.equal(await checks.recent(60000), 2, 'too old, so the checks run again');
  assert.equal(await checks.run(), 3, 'Run checks again always runs');
});

test('a run that fails lets the next request start a new one', async () => {
  let runs = 0;
  const checks = oneRunAtATime(async () => { runs += 1; if (runs === 1) throw new Error('boom'); return 'ok'; });
  await assert.rejects(checks.run(), /boom/);
  assert.equal(await checks.recent(60000), 'ok');
});

test('a fresh run waits for the run in progress and then runs again, so a change made meanwhile shows', async () => {
  let state = 'before the fix';
  let runs = 0;
  let finish;
  const checks = oneRunAtATime(() => {
    runs += 1;
    const seen = state;
    return new Promise((resolve) => { finish = () => resolve(seen); });
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const dot = checks.run();
  await settle();
  state = 'after the fix';
  const afterFix = checks.fresh();
  const again = checks.fresh();
  finish();
  assert.equal(await dot, 'before the fix', 'the run already working keeps its own answer');
  await settle();
  finish();
  assert.deepEqual(await Promise.all([afterFix, again]), ['after the fix', 'after the fix']);
  assert.equal(runs, 2, 'the two fresh requests share one new run');
  const failing = oneRunAtATime(async () => { throw new Error('boom'); });
  const first = failing.run();
  await assert.rejects(failing.fresh(), /boom/, 'a failed run in progress does not stop the fresh one');
  await assert.rejects(first, /boom/);
});

// The status sentence: one answer for the window, the Usage Monitor, the tray hover and the
// tray icon (core/attention.js, statusView).
const signedOut = { id: 'cred-claude-work', level: 'warn', title: 'Claude Code Work is not signed in' };
const allGreen = [{ id: 'billing-override', level: 'ok', title: 'No API key is set that would bill Claude Code per use' }];

test('lending being off needs the person only when something depends on it', () => {
  assert.deepEqual(lendingAttention({ settings: {}, running: false }), { on: false, needsYou: false }, 'a new computer: off, nothing set up');
  assert.deepEqual(lendingAttention({ settings: { gateway: { enabled: true } }, running: true }), { on: true, needsYou: false });
  assert.deepEqual(lendingAttention({ settings: { gateway: { enabled: true } }, running: false }), { on: false, needsYou: true }, 'turned on but not running');
  assert.deepEqual(lendingAttention({ settings: { gatewayKeys: { k1: { id: 'k1' } } }, running: false }), { on: false, needsYou: true }, 'an access key that cannot be used');
  assert.deepEqual(lendingAttention({ settings: { t3Environments: { local: { id: 'local' } } }, running: false }), { on: false, needsYou: true }, 'a T3 Code environment that cannot borrow');
  assert.deepEqual(lendingAttention({ settings: { gatewayKeys: { k1: { id: 'k1' } } }, running: true }), { on: true, needsYou: false }, 'on never needs the person');
  assert.deepEqual(lendingAttention(), { on: false, needsYou: false });
});

test('lending that needs the person is one more thing, after the checks, and Show for it goes to Other places', () => {
  const r = attentionSummary({ checks: [signedOut, { id: 'b', level: 'bad', title: 'Broken' }], lending: { on: false, needsYou: true } });
  assert.deepEqual(r.items.map((i) => [i.id, i.place]), [['b', 'health'], ['cred-claude-work', 'health'], ['lending-off', 'gateway']]);
  assert.equal(r.count, 3);
  assert.equal(attentionSummary({ checks: [], lending: { on: false, needsYou: false } }).needed, false);
});

test('with nothing to do the sentence says so, and names the switching choice and lending as they are', () => {
  const view = (watchMode, on) => statusView({ checks: allGreen, watchMode, lending: { on, needsYou: false } });
  assert.equal(view('auto', true).text, 'Nothing needs you. Switching: automatic. Lending: on.');
  assert.equal(view('notify', false).text, 'Nothing needs you. Switching: tell me. Lending: off.');
  assert.equal(view('off', false).text, 'Nothing needs you. Switching: off. Lending: off.');
  assert.equal(view('something old', false).text, 'Nothing needs you. Switching: off. Lending: off.', 'an unknown setting reads as the default');
  const calm = view('auto', true);
  assert.equal(calm.needed, false);
  assert.equal(calm.show, null, 'nothing to show');
  assert.equal(calm.tray, calm.text, 'the tray hover says the same');
});

test('with things to do the sentence counts them, names each, and Show goes to the first', () => {
  const r = statusView({ checks: [signedOut], watchMode: 'auto', lending: { on: false, needsYou: true } });
  assert.equal(r.text, '2 things need you: Claude Code Work is not signed in. Lending is off.');
  assert.deepEqual(r.show, { place: 'health', id: 'cred-claude-work', action: 'open:health?check=cred-claude-work' });
  assert.equal(r.tray, r.text);
  const one = statusView({ checks: [], lending: { on: false, needsYou: true } });
  assert.equal(one.text, '1 thing needs you: Lending is off.');
  assert.deepEqual(one.show, { place: 'gateway', id: 'lending-off', action: 'open:gateway' });
});

test('the window names three things and counts the rest', () => {
  const checks = ['A', 'B', 'C', 'D', 'E'].map((t) => ({ id: t, level: 'warn', title: `Check ${t} needs you.` }));
  assert.equal(statusView({ checks }).text, '5 things need you: Check A needs you. Check B needs you. Check C needs you. And 2 more.');
});

test('the tray hover keeps the sentence short enough to leave the accounts room, naming fewer things or only the count', () => {
  const long = (id) => ({ id, level: 'warn', title: `Claude Code Work ${id} account is not signed in` });
  const two = statusView({ checks: [long('1'), long('2')] });
  assert.ok(two.tray.length <= STATUS_TRAY_MAX, two.tray);
  assert.equal(two.text, '2 things need you: Claude Code Work 1 account is not signed in. Claude Code Work 2 account is not signed in.', 'the window names both');
  assert.equal(two.tray, '2 things need you: Claude Code Work 1 account is not signed in. And 1 more.');
  const huge = statusView({ checks: [{ id: 'x', level: 'bad', title: 'x'.repeat(200) }] });
  assert.equal(huge.tray, '1 thing needs you.', 'when not even one fits, only the count');
});

test('before the checks have run it does not claim that nothing needs the person', () => {
  const r = statusView({ checks: null, watchMode: 'auto', lending: { on: true, needsYou: false } });
  assert.equal(r.known, false);
  assert.equal(r.text, 'Not checked yet. Switching: automatic. Lending: on.');
  const withLending = statusView({ checks: null, lending: { on: false, needsYou: true } });
  assert.equal(withLending.text, '1 thing needs you: Lending is off.', 'what is known to need the person is still said');
});

test('the tray icon gets the amber dot while something needs the person, and only then', () => {
  assert.equal(trayIconFile(statusView({ checks: [signedOut] })), 'tray-attention.png');
  assert.equal(trayIconFile(statusView({ checks: allGreen })), 'tray.png');
  assert.equal(trayIconFile(statusView({ checks: null })), 'tray.png', 'not checked yet is no alarm');
  assert.equal(trayIconFile(null), 'tray.png');
});

// ---- Everything amber the sentence covers, and when the answer is worked out again.

test('the Usage Monitor\'s warnings, switching list rows and T3 Code sign-ins left are counted, so "Nothing needs you" never sits beside them', () => {
  const warnings = trayWarningNeeds({ accounts: [{ id: 'a' }], strandedProviders: ['Codex'], update: 'v9.9.9' }, { checksKnown: true });
  const lanes = switchingListNeeds({
    settings: { lanes: [{ id: 'l1', accountId: 'gone' }, { id: 'l2', accountId: 'work', billing: 'metered' }, { id: 'l3', accountId: 'work', billing: 'metered' }], spendPolicies: { l3: { budget: 20 } } },
    accounts: [{ id: 'work', label: 'Work' }],
  });
  const t3 = t3SignInNeeds([{ id: 'wsl:Ubuntu', state: 'ok', signInsMissing: ['Codex'] }, { id: 'local', state: 'ok', signInsMissing: [] }]);
  const r = statusView({ checks: [], watchMode: 'auto', lending: { on: true, needsYou: false }, others: [...warnings, ...lanes, ...t3] });
  assert.equal(r.needed, true);
  assert.equal(r.count, 5);
  assert.deepEqual(r.items.map((i) => i.place), ['accounts', 'about', 'lanes', 'lanes', 'gateway']);
  assert.equal(r.text, '5 things need you: Codex is pointed at a folder that is not one of your accounts. Update available: v9.9.9. A switching list row names an account that is no longer on Switchboard\'s list. And 2 more.');
  assert.ok(r.items.some((i) => i.title === 'Work on the switching list has no spending limit'));
  assert.ok(r.items.some((i) => i.title === 'T3 Code in wsl:Ubuntu still needs 1 sign-in'));
  assert.equal(r.healthCount, 0, 'none of them is on Health, so the Health dot stays off');
  assert.equal(r.tone, 'warn');
  assert.equal(statusView({ checks: [], others: [] }).text, 'Nothing needs you. Switching: off. Lending: off.');
});

test('before the checks have run, the warnings still count, and the one the checks name is counted until they have', () => {
  const facts = { accounts: [], overrideBlocking: true };
  const before = statusView({ checks: null, others: trayWarningNeeds(facts, { checksKnown: false }) });
  assert.equal(before.text, '2 things need you: No accounts are set up yet. A sign-in setting is blocking switching.');
  const after = statusView({ checks: [{ id: 'billing-override-ANTHROPIC_API_KEY', level: 'bad', title: 'ANTHROPIC_API_KEY would override subscription billing' }], others: trayWarningNeeds(facts, { checksKnown: true }) });
  assert.equal(after.count, 2, 'the check and the missing accounts, not the warning a second time');
  assert.equal(after.healthCount, 1);
});

test('the settings that start a new run are the ones the checks read, kept only as a hash', () => {
  const base = { gateway: { enabled: false }, gatewayKeys: { k: { token: 'secret-value' } }, lanes: [], windowBounds: { x: 1 } };
  const key = statusSettingsKey(base);
  assert.equal(statusSettingsKey({ ...base, windowBounds: { x: 2 }, theme: 'dark', quotaWatch: 'auto' }), key, 'where a window was left changes nothing');
  assert.notEqual(statusSettingsKey({ ...base, gatewayKeys: {} }), key, 'a key cancelled from a terminal');
  assert.notEqual(statusSettingsKey({ ...base, t3Environments: { local: { id: 'local' } } }), key);
  assert.notEqual(statusSettingsKey({ ...base, spendPolicies: { l1: { budget: 5 } } }), key);
  assert.doesNotMatch(key, /secret/);
});

test('a change to the Local models server, fallback or a try at adding the models runs the checks again, so its fallback is read again', () => {
  const base = { ollamaEndpoint: 'http://model-host:11434', ollamaFallback: null, ollamaHandovers: {} };
  const key = statusSettingsKey(base);
  assert.notEqual(statusSettingsKey({ ...base, ollamaFallback: 'qwen-7b' }), key, 'a fallback chosen');
  assert.notEqual(statusSettingsKey({ ...base, ollamaEndpoint: 'http://other:11434' }), key, 'another server saved');
  assert.notEqual(statusSettingsKey({ ...base, ollamaHandovers: { local: { at: 1, ok: true, origin: base.ollamaEndpoint } } }), key, 'an add that wrote this computer\'s Pi');
});

test('the answer counts what is known at the moment of asking without a run, such as Local models', async () => {
  const keeper = statusKeeper({
    check: async () => [],
    // facts: () => ({ settings: {}, running: false, others: [{ id: 'ollama-server', level: 'warn', title: 'The Ollama server did not pass its last check', place: 'local-models' }] }),
    facts: () => ({ settings: {}, running: false, others: [{ id: 'ollama-fallback', level: 'warn', title: 'Qwen2.5-Coder 7B is chosen for a job no account can take, but cannot run on this computer now', place: 'local-models' }] }),
  });
  await keeper.run();
  const r = keeper.answer();
  // assert.deepEqual(r.items.map((i) => i.id), ['ollama-server']);
  assert.deepEqual(r.items.map((i) => i.id), ['ollama-fallback']);
  assert.equal(r.show.action, 'open:local-models', 'Show opens Local models');
});

/** A clock and timers a test moves by hand. */
function fakeTimers() {
  let next = 1;
  const pending = new Map();
  return {
    setTimer: (fn, ms) => { const id = next++; pending.set(id, fn); return id; },
    clearTimer: (id) => { pending.delete(id); },
    flush: () => { const fns = [...pending.values()]; pending.clear(); for (const fn of fns) fn(); },
    count: () => pending.size,
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a sign-in that lands runs the checks again, and the sentence, the dot and every screen follow from one answer', async () => {
  const timers = fakeTimers();
  let signedIn = false;
  let runs = 0;
  const drawn = [];
  const keeper = statusKeeper({
    check: async () => { runs += 1; return signedIn ? [] : [signedOut]; },
    facts: () => ({ settings: { quotaWatch: 'auto' }, running: false }),
    redraw: (view) => drawn.push(view.text),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  assert.equal(keeper.answer().text, 'Not checked yet. Switching: automatic. Lending: off.');
  await keeper.run();
  assert.deepEqual(drawn, ['1 thing needs you: Claude Code Work is not signed in.']);
  keeper.noticeSignIns({ 'claude-work': false });
  assert.equal(timers.count(), 0, 'the first reading is only remembered');
  signedIn = true;
  keeper.noticeSignIns({ 'claude-work': true });
  keeper.noticeSignIns({ 'claude-work': true });
  assert.equal(timers.count(), 1);
  timers.flush();
  await settle();
  assert.equal(runs, 2);
  assert.deepEqual(drawn, ['1 thing needs you: Claude Code Work is not signed in.', 'Nothing needs you. Switching: automatic. Lending: off.']);
  assert.equal(keeper.answer().healthCount, 0);
});

test('a burst of events costs one run, a run never starts beside another, and an unchanged answer redraws nothing', async () => {
  const timers = fakeTimers();
  let runs = 0;
  let finish = null;
  const drawn = [];
  const keeper = statusKeeper({
    check: () => { runs += 1; return new Promise((resolve) => { finish = resolve; }); },
    redraw: (view) => drawn.push(view.text),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  const first = keeper.run();
  keeper.recheckSoon();
  keeper.recheckSoon();
  keeper.recheckSoon();
  assert.equal(timers.count(), 1, 'one timer for the burst');
  timers.flush();
  await settle();
  assert.equal(runs, 1, 'the new run waits for the one working');
  finish([]);
  await first;
  await settle();
  assert.equal(runs, 2, 'then runs once');
  finish([]);
  await settle();
  assert.deepEqual(drawn, ['Nothing needs you. Switching: off. Lending: off.'], 'the same answer twice is drawn once');
  keeper.drawn(keeper.answer());
  assert.equal(keeper.changed(), false);
});

test('settings and accounts start a run only when what the checks read changes', () => {
  const timers = fakeTimers();
  const keeper = statusKeeper({ check: async () => [], setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  keeper.noticeSettings({ gatewayKeys: {} });
  keeper.noticeSettings({ gatewayKeys: {}, windowBounds: { x: 9 } });
  assert.equal(timers.count(), 0);
  keeper.noticeSettings({ gatewayKeys: { k: { id: 'k' } } });
  assert.equal(timers.count(), 1, 'a key made from a terminal');
  timers.clearTimer(1);
  keeper.noticeAccounts('a|b');
  keeper.noticeAccounts('a|b');
  assert.equal(timers.count(), 0, 'the first list of accounts is only remembered');
  keeper.noticeAccounts('a');
  assert.equal(timers.count(), 1, 'an account removed: one pending run');
});

test('the answer counts the warnings of the moment and the extras of the last run', async () => {
  const keeper = statusKeeper({
    check: async () => [],
    extras: async () => [{ id: 'lane-budget-l2', level: 'warn', title: 'Work on the switching list has no spending limit', place: 'lanes' }],
    facts: () => ({ settings: {}, running: false, warnings: (opts) => trayWarningNeeds({ accounts: [{ id: 'a' }], update: 'v9.9.9', overrideBlocking: true }, opts) }),
  });
  await keeper.run();
  const r = keeper.answer();
  assert.deepEqual(r.items.map((i) => i.id), ['update', 'lane-budget-l2'], 'the blocking setting is left to the checks once they have run');
  assert.equal(r.show.action, 'open:about');
  const failing = statusKeeper({ check: async () => [], extras: async () => { throw new Error('no'); } });
  await failing.run();
  assert.equal(failing.answer().text, 'Nothing needs you. Switching: off. Lending: off.', 'extras that fail cost nothing but themselves');
});

test('a lent request\'s bookkeeping write runs nothing again; a change the checks read still does', async () => {
  const timers = fakeTimers();
  let runs = 0;
  const keeper = statusKeeper({ check: async () => { runs += 1; return []; }, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  // The settings as lending keeps them, with a real access key and an approval.
  let settings = { gateway: { enabled: true }, lanes: [{ id: 'l1', harness: 'claude', accountId: 'work', billing: 'subscription' }] };
  settings = createGatewayKey(settings, { label: 'WSL' }).settings;
  settings = { ...settings, laneTokens: { l1: { token: 'tok', accountId: 'work', organizationUuid: 'org' } } };
  const keyId = Object.keys(settings.gatewayKeys)[0];
  keeper.noticeSettings(settings);
  // Each request lending serves writes the key's last use, where from, the account and row
  // it lent and its count for the day; the hourly approval check stamps its time.
  for (let i = 0; i < 10; i += 1) {
    settings = recordGatewayKeyUse(settings, keyId, { accountId: 'work', laneId: 'l1', from: i % 2 ? 'wsl' : 'lan', now: 1_000_000 + i * 20_000 });
    keeper.noticeSettings(settings);
  }
  settings = { ...settings, laneTokens: { l1: { ...settings.laneTokens.l1, checkedAt: 5 } } };
  keeper.noticeSettings(settings);
  assert.equal(timers.count(), 0, 'no run is waiting');
  timers.flush();
  await settle();
  assert.equal(runs, 0, 'and none ran');
  assert.equal(statusSettingsKey(settings), statusSettingsKey({ ...settings, gatewayKeys: { [keyId]: { ...settings.gatewayKeys[keyId], lastUsedAt: 1, requestsToday: 99, lastUsedFrom: { wsl: 2 }, lastAccountId: 'x', lastLaneId: 'y', dayStamp: 'z' } } }));
  // What the checks do read still runs them again.
  for (const changed of [
    { ...settings, gateway: { enabled: false } },
    { ...settings, gatewayKeys: {} },
    { ...settings, laneTokens: { l1: { ...settings.laneTokens.l1, dead: true } } },
    { ...settings, laneTokens: { l1: { ...settings.laneTokens.l1, organizationUuid: 'other' } } },
    { ...settings, spendPolicies: { l1: { budget: 5 } } },
    { ...settings, lanes: [] },
  ]) assert.notEqual(statusSettingsKey(changed), statusSettingsKey(settings), JSON.stringify(Object.keys(changed)));
  keeper.noticeSettings({ ...settings, gateway: { enabled: false } });
  assert.equal(timers.count(), 1, 'lending turned off starts one run');
});

test('extras that fail keep the last answer, so an amber row is not dropped from the sentence', async () => {
  let fail = false;
  const row = { id: 'lane-budget-l1', level: 'warn', title: 'Work on the switching list has no spending limit', place: 'lanes' };
  const keeper = statusKeeper({ check: async () => [], extras: async () => { if (fail) throw new Error('could not read'); return [row]; } });
  await keeper.run();
  assert.equal(keeper.answer().count, 1);
  fail = true;
  await keeper.fresh();
  assert.equal(keeper.answer().count, 1, 'the last answer stands');
  assert.equal(keeper.answer().items[0].id, 'lane-budget-l1');
});

test('anything else a run reads is noticed under its own name, and only a change runs the checks again', () => {
  const timers = fakeTimers();
  const keeper = statusKeeper({ check: async () => [], setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  keeper.notice('rules', '[]');
  keeper.notice('rules', '[]');
  keeper.notice('mcp', '[]');
  assert.equal(timers.count(), 0, 'the first value of each is only remembered, and the same one again starts nothing');
  keeper.notice('rules', '[{"id":"rules-out-of-step"}]');
  assert.equal(timers.count(), 1);
});

test('a run that finds a changed answer remembers it and starts no second run; a page showing another answer still does', async () => {
  const timers = [];
  let extrasRuns = 0;
  let mcp = '[]';
  let keeper = null;
  keeper = statusKeeper({
    check: async () => [],
    // The run's own parts remember what they found, as statusExtras does.
    extras: async () => { extrasRuns += 1; keeper.remember('mcp', mcp); return []; },
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
  });
  assert.equal(typeof keeper.remember, 'function', 'a run can remember what it found without starting another');
  await keeper.run();
  mcp = '[{"id":"mcp-needs-auth-x"}]';
  await keeper.run();
  assert.equal(timers.length, 0, 'the run that noticed the change already holds it');
  // Remembered as the page will notice it, so the same answer from the page starts nothing.
  keeper.remember('rules', 'a');
  keeper.notice('rules', 'a');
  assert.equal(timers.length, 0);
  // The page then shows the same answer: nothing more.
  keeper.notice('mcp', mcp);
  assert.equal(timers.length, 0);
  // A page that shows something else has the checks run again.
  keeper.notice('mcp', '[]');
  assert.equal(timers.length, 1);
  assert.equal(extrasRuns, 2);
});

test('an answer kept between runs is worked out again only when what it was worked out from changed', () => {
  const kept = keptAnswers();
  let work = 0;
  const get = (key) => kept.get('rules', key, () => { work += 1; return [`for ${key}`]; });
  assert.deepEqual(get('a'), ['for a']);
  assert.deepEqual(get('a'), ['for a']);
  assert.equal(work, 1, 'the same key costs no work');
  assert.deepEqual(get('b'), ['for b']);
  assert.equal(work, 2);
  kept.set('rules', 'b', ['from the sync that just ran']);
  assert.deepEqual(get('b'), ['from the sync that just ran'], 'a sync or a page that worked it out is kept as it is');
  assert.equal(work, 2);
});

test('a pay per use row with no spending limit that is also signed out, or needs a new sign-in, is counted once', () => {
  const lane = { id: 'lane-pay', harness: 'claude', provider: 'anthropic', accountId: 'claude-pay', billing: 'metered' };
  const pay = { id: 'claude-pay', provider: 'claude', label: 'Pay', home: 'x' };
  // The accounts statusExtras hands in carry no sign-in, so the row's missing limit is found.
  const others = switchingListNeeds({ settings: { lanes: [lane] }, accounts: [pay], registered: [pay] });
  assert.deepEqual(others.map((o) => [o.id, o.accountId]), [['lane-budget-lane-pay', 'claude-pay']]);
  for (const needs of ['Claude Code Pay is not signed in', 'Claude Code Pay needs a new sign-in']) {
    const checks = [{ id: 'cred-claude-pay', level: 'warn', title: needs, needs, signInOf: 'claude-pay' }];
    const view = statusView({ checks, others });
    assert.equal(view.count, 1, view.text);
    assert.equal(view.text, `1 thing needs you: ${needs}.`);
  }
  // Signed in: the row says only that it has no spending limit, and that is counted.
  const fine = statusView({ checks: [{ id: 'cred-claude-pay', level: 'ok', title: 'Claude Code Pay is signed in' }], others });
  assert.equal(fine.text, '1 thing needs you: Pay on the switching list has no spending limit.');
  // Another account's sign-in drops nothing of this one.
  assert.equal(onceByAccount([{ level: 'warn', signInOf: 'claude-other' }], others).length, 1);
});
