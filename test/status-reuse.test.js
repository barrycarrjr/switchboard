import { test } from 'node:test';
import assert from 'node:assert/strict';
// import { passOneAtATime, statusKeeper, TRAY_PASS_MS } from '../core/attention.js';
import { passOneAtATime, sharedUntilWritten, statusKeeper, SHOWN_REUSE_MS, TRAY_PASS_MS } from '../core/attention.js';

/**
 * When opening the window runs the health checks, and how the tray's five-minute pass runs its
 * steps. Opening the window used to accept only a minute-old answer, so about four opens in
 * five started every check, and the tray's usage watch and its checks fired at the same moment.
 */

function keeper() {
  let clock = 0;
  let runs = 0;
  let release = null;
  const k = statusKeeper({
    check: async () => { runs += 1; if (release) await release; return []; },
    now: () => clock,
    setTimer: () => 0,
    clearTimer: () => {},
  });
  return {
    k,
    runs: () => runs,
    advance: (ms) => { clock += ms; },
    hold: () => { let open; release = new Promise((resolve) => { open = resolve; }); return () => { release = null; open(); }; },
  };
}

// test('opening the window shows an answer the tray would still show, and runs the checks only for an older one', async () => {
//   const s = keeper();
//   await s.k.whenShown();
//   assert.equal(s.runs(), 1, 'nothing known yet: the checks run');
//   s.advance(TRAY_PASS_MS - 1000);
//   await s.k.whenShown();
//   assert.equal(s.runs(), 1, 'four minutes and more old is still the answer on the tray icon: nothing runs');
//   s.advance(2000);
//   await s.k.whenShown();
//   assert.equal(s.runs(), 2, 'older than the tray pass: one run');
//   assert.equal(TRAY_PASS_MS, 5 * 60 * 1000);
// });
// Five minutes left an account added from a terminal, or a sign-out in a tool's own terminal,
// unseen for up to five minutes after the window opened: nothing else runs the checks for those.
test('opening the window shows an answer under a minute old, and runs the checks for an older one', async () => {
  const s = keeper();
  await s.k.whenShown();
  assert.equal(s.runs(), 1, 'nothing known yet: the checks run');
  s.advance(SHOWN_REUSE_MS - 1000);
  await s.k.whenShown();
  assert.equal(s.runs(), 1, 'under a minute old: nothing runs');
  s.advance(2000);
  await s.k.whenShown();
  assert.equal(s.runs(), 2, 'over a minute old: one run, though the tray pass would still show it');
  assert.equal(SHOWN_REUSE_MS, 60 * 1000);
  assert.ok(SHOWN_REUSE_MS < TRAY_PASS_MS);
});

test("the window's show and the page's own asks share one run", async () => {
  const s = keeper();
  const open = s.hold();
  const asks = [s.k.whenShown(), s.k.whenShown(), s.k.whenShown()];
  open();
  await Promise.all(asks);
  assert.equal(s.runs(), 1);
});

test('the tray pass runs its steps one after another, never two passes at once, and a failed step costs only itself', async () => {
  const order = [];
  let working = 0;
  let most = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const step = (name, { fail = false, wait = null } = {}) => async () => {
    working += 1;
    most = Math.max(most, working);
    order.push(`${name} start`);
    if (wait) await wait;
    working -= 1;
    order.push(`${name} end`);
    if (fail) throw new Error('could not');
  };
  const pass = passOneAtATime([step('watch', { fail: true, wait: gate }), step('checks'), step('startup')]);
  const first = pass();
  const second = pass();
  assert.equal(first, second, 'a pass asked for while one works is that one');
  release();
  await first;
  assert.deepEqual(order, ['watch start', 'watch end', 'checks start', 'checks end', 'startup start', 'startup end']);
  assert.equal(most, 1, 'no two steps at once');
  await pass();
  assert.equal(order.length, 12, 'the next pass runs once this one is done');
});

test('a drawing is shared only with asks made before the next write, and drop stops sharing it', async () => {
  let writes = 0;
  let started = 0;
  let open;
  let gate = new Promise((resolve) => { open = resolve; });
  const shared = sharedUntilWritten(async () => { started += 1; await gate; return started; }, { version: () => writes });
  const a = shared.ask();
  const b = shared.ask();
  assert.equal(a, b, 'asked together with nothing written between: one drawing');
  writes += 1;
  const c = shared.ask();
  assert.notEqual(c, a, 'asked after a write: a drawing of its own');
  assert.equal(shared.ask(), c, 'and that one is shared until the next write');
  shared.drop();
  const d = shared.ask();
  assert.notEqual(d, c, 'dropped: the next ask starts again');
  open();
  await Promise.all([a, c, d]);
  assert.equal(started, 3);
  gate = Promise.resolve();
  const e = shared.ask();
  assert.notEqual(e, d, 'a finished drawing is never handed out again');
  await e;
});
