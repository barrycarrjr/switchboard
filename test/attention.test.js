import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionSummary, oneRunAtATime } from '../core/attention.js';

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

test('the answer carries only the check id, level and title, never its detail text', () => {
  const r = attentionSummary({ checks: [{ id: 'x', level: 'warn', title: 'T', detail: 'D', fix: { action: 'a' } }] });
  assert.deepEqual(r.items, [{ id: 'x', level: 'warn', title: 'T' }]);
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
