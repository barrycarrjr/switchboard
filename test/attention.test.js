import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionSummary, lendingAttention, oneRunAtATime, statusView, trayIconFile, STATUS_TRAY_MAX } from '../core/attention.js';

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
  assert.deepEqual(r.show, { place: 'health', id: 'cred-claude-work' });
  assert.equal(r.tray, r.text);
  const one = statusView({ checks: [], lending: { on: false, needsYou: true } });
  assert.equal(one.text, '1 thing needs you: Lending is off.');
  assert.deepEqual(one.show, { place: 'gateway', id: 'lending-off' });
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
