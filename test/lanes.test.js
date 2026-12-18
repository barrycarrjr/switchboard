import test from 'node:test';
import assert from 'node:assert/strict';
import { cooldownEnd, laneStatus, selectLane, selectLaneAsNeeded, narrowPool, lanesCallerCannotDrive, laneAnswersTo, selectionFailure, worthSwitchingTo, defaultFollowsLanes, followsLanesNote, switchedAgainstLanesNote, ordersBySoonestReset, ranksByReset, soonestResetOrder, accountUseOrder, NO_LANES_CONFIGURED, NO_LANES_MATCH, NO_LANE_AVAILABLE } from '../core/lanes.js';
import { expiringWeek, hasHeadroom, isRunningOut, limitLifted, spentEvidence, tightestWindow, weekTurnover, LIMIT_LIFTED_UNDER, SPEND_DOWN_HORIZON_MS, WINDOW_LIFETIME_MS } from '../core/lanes-util.js';

function makeLane(id, accountId, billing = 'subscription') {
  return {
    id,
    harness: 'claude',
    provider: 'anthropic',
    accountId,
    billing,
    capabilities: ['chat'],
  };
}

test('laneStatus reports unknown for missing auth', () => {
  const lane = makeLane('l1', 'a1');
  const ctx = { now: 1000 };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'unknown');
  assert.equal(stat.reason, 'Authentication state is unknown');
});

test('laneStatus reports signed-out', () => {
  const lane = makeLane('l1', 'a1');
  const ctx = {
    now: 1000,
    loginStates: { a1: { signedIn: false } },
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'signed-out');
});

test('laneStatus reports cooldown', () => {
  const lane = makeLane('l1', 'a1');
  const ctx = {
    now: 1000,
    loginStates: { a1: { signedIn: true } },
    cooldowns: { l1: 2000 },
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'cooldown');
  assert.equal(stat.resetsAt, 2000);
});

// An unreadable meter and an unknown sign-in used to be the same answer, so a network
// hiccup on the usage endpoint took every Claude lane out at once.
test('laneStatus separates an unreadable meter from an unknown sign-in', () => {
  const lane = makeLane('l1', 'a1');
  const ctx = {
    now: 1000,
    loginStates: { a1: { signedIn: true } },
    quotas: { a1: { error: 'fetch failed' } },
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'quota-unknown');
  assert.equal(stat.reason, 'Signed in, but its usage could not be read');
  assert.notEqual(laneStatus(lane, { now: 1000 }).status, stat.status, 'an account we cannot vouch for is a different case');
});

test('laneStatus reports available for good subscription quota', () => {
  const lane = makeLane('l1', 'a1');
  const ctx = {
    now: 1000,
    loginStates: { a1: { signedIn: true } },
    quotas: {
      a1: {
        windows: [{ key: 'session', usedPercent: 50 }],
      },
    },
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'available');
});

test('laneStatus reports exhausted and returns latest reset time', () => {
  const lane = makeLane('l1', 'a1');
  const ctx = {
    now: 1000,
    loginStates: { a1: { signedIn: true } },
    quotas: {
      a1: {
        windows: [
          { key: 'session', usedPercent: 100, resetsAt: 5000 },
          { key: 'week', usedPercent: 100, resetsAt: 8000 }
        ],
      },
    },
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'exhausted');
  assert.equal(stat.resetsAt, 8000);
});

test('laneStatus blocks metered lane without spend policy', () => {
  const lane = makeLane('l2', 'a2', 'metered');
  const ctx = {
    now: 1000,
    loginStates: { a2: { signedIn: true } },
    quotas: {},
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'blocked');
});

test('laneStatus reports available for metered with spend policy budget', () => {
  const lane = makeLane('l2', 'a2', 'metered');
  const ctx = { 
    now: 1000,
    loginStates: { a2: { signedIn: true } },
    spendPolicies: { l2: { budget: 10 } },
    quotas: {} 
  };
  const stat = laneStatus(lane, ctx);
  assert.equal(stat.status, 'available');
});

test('selectLane filters by capabilities and harness', () => {
  const lane1 = makeLane('l1', 'a1');
  lane1.capabilities = ['chat'];
  lane1.harness = 'claude';
  
  const lane2 = makeLane('l2', 'a2');
  lane2.capabilities = ['chat', 'edit'];
  lane2.harness = 't3';

  const pool = [lane1, lane2];
  
  const ctx = {
    now: 1000,
    loginStates: {
      a1: { signedIn: true },
      a2: { signedIn: true },
    },
    quotas: {
      a1: { windows: [{ key: 'session', usedPercent: 50 }] },
      a2: { windows: [{ key: 'session', usedPercent: 50 }] },
    },
    requirements: {
      capabilities: ['edit'],
      harness: 't3'
    }
  };

  const selected = selectLane(pool, ctx);
  assert.ok(selected);
  assert.equal(selected.lane.id, 'l2');
});

test('selectLane returns first available lane', () => {
  const pool = [
    makeLane('l1', 'a1'), // exhausted
    makeLane('l2', 'a2'), // unknown auth
    makeLane('l3', 'a3', 'metered'), // available
  ];
  const ctx = {
    now: 1000,
    loginStates: {
      a1: { signedIn: true },
      a3: { signedIn: true },
    }, // a2 is unknown
    spendPolicies: { l3: { budget: 100 } },
    quotas: {
      a1: { windows: [{ key: 'session', usedPercent: 100 }] },
      a2: { stale: true },
    },
  };

  const selected = selectLane(pool, ctx);
  assert.ok(selected);
  assert.equal(selected.lane.id, 'l3');
  assert.equal(selected.status.status, 'available');
});

test('selectLane returns null if no available lanes', () => {
  const pool = [
    makeLane('l1', 'a1'), // signed-out
    makeLane('l2', 'a2'), // unknown auth
  ];
  const ctx = {
    now: 1000,
    loginStates: { a1: { signedIn: false } },
    quotas: {}, // a2 is unknown
  };

  const selected = selectLane(pool, ctx);
  assert.equal(selected, null);
});

// ---- Naming a lane on the command line ----

// A lane carries two names for one thing: the harness that runs it and the vendor behind
// it. `switchboard add` and `switchboard accounts` both speak in harnesses, so callers
// passed --provider claude, which matched nothing at all and fell back silently. The
// Slack bridge and Paperclip were both doing this against a machine with three healthy
// lanes configured.
function mixedPool() {
  const claudeLane = makeLane('l1', 'a1');
  const codexLane = makeLane('l2', 'a2');
  codexLane.harness = 'codex';
  codexLane.provider = 'openai';
  return [claudeLane, codexLane];
}

function healthyContext(requirements) {
  return {
    now: 1000,
    loginStates: { a1: { signedIn: true }, a2: { signedIn: true } },
    quotas: {
      a1: { windows: [{ key: 'session', usedPercent: 10 }] },
      a2: { windows: [{ key: 'session', usedPercent: 10 }] },
    },
    requirements,
  };
}

test('a lane answers to its harness name and to its vendor name', () => {
  const lane = makeLane('l1', 'a1');
  assert.ok(laneAnswersTo(lane, 'claude'), 'the harness that runs it');
  assert.ok(laneAnswersTo(lane, 'anthropic'), 'the vendor behind it');
  assert.ok(laneAnswersTo(lane, 'Anthropic'), 'case is not a filter');
  assert.ok(laneAnswersTo(lane, ''), 'asking for nothing in particular matches');
  assert.ok(laneAnswersTo(lane, null), 'and so does asking for nothing at all');
  assert.ok(!laneAnswersTo(lane, 'openai'), 'a different vendor does not match');
  assert.ok(!laneAnswersTo(lane, 'codex'), 'nor a different harness');
});

test('--provider claude selects the claude lane, which it never used to', () => {
  const selected = selectLane(mixedPool(), healthyContext({ provider: 'claude' }));
  assert.ok(selected, 'a healthy claude lane must be selectable by the name callers use');
  assert.equal(selected.lane.id, 'l1');
});

test('--provider anthropic keeps working', () => {
  const selected = selectLane(mixedPool(), healthyContext({ provider: 'anthropic' }));
  assert.equal(selected.lane.id, 'l1');
});

test('either name for the other lane picks the other lane', () => {
  assert.equal(selectLane(mixedPool(), healthyContext({ provider: 'codex' })).lane.id, 'l2');
  assert.equal(selectLane(mixedPool(), healthyContext({ provider: 'openai' })).lane.id, 'l2');
});

test('a name that belongs to nothing still selects nothing', () => {
  assert.equal(selectLane(mixedPool(), healthyContext({ provider: 'gemini' })), null);
});

test('the harness requirement is unchanged by any of this', () => {
  assert.equal(selectLane(mixedPool(), healthyContext({ harness: 'codex' })).lane.id, 'l2');
  assert.equal(selectLane(mixedPool(), healthyContext({ harness: 'claude', provider: 'openai' })), null, 'both must agree');
});

// ---- Lanes in any order, whatever each caller can drive ----

// The order belongs to whoever owns the machine. This was found the day a Copilot lane was
// added beneath Codex: a Slack bot that drives Claude and Codex only had been told to insist
// on a particular order, because a lane it could not drive sitting above one it could meant
// the usable lane was never offered.
function ownersPool() {
  const copilot = makeLane('l-copilot', 'a3');
  copilot.harness = 'copilot';
  copilot.provider = 'github';
  const [claudeLane, codexLane] = mixedPool();
  return [copilot, claudeLane, codexLane];
}

function ownersContext(overrides = {}) {
  const context = healthyContext({});
  context.loginStates.a3 = { signedIn: true };
  context.quotas.a3 = { windows: [{ key: 'session', usedPercent: 10 }] };
  return { ...context, ...overrides };
}

test('a lane the caller cannot drive is passed over wherever the owner put it', () => {
  const pool = narrowPool(ownersPool(), { harnesses: ['claude', 'codex'] });

  assert.deepEqual(pool.map((l) => l.id), ['l1', 'l2'], 'the owner order of what is left is kept');
  assert.equal(selectLane(pool, ownersContext()).lane.id, 'l1');
});

test('the lane below an undrivable one is reached when the first choice is spent', () => {
  const spentClaude = ownersContext();
  spentClaude.quotas.a1 = { windows: [{ key: 'session', usedPercent: 100, resetsAt: 5000 }] };

  // Copilot sits between nothing and Codex here only by being first in the owner's list;
  // moving it between the two must make no difference either.
  const pool = ownersPool();
  const reordered = [pool[1], pool[0], pool[2]];
  for (const lanes of [pool, reordered]) {
    const selected = selectLane(narrowPool(lanes, { harnesses: ['claude', 'codex'] }), spentClaude);
    assert.equal(selected.lane.id, 'l2', 'Codex takes the work, not the Copilot lane above it');
  }
});

test('a caller that can drive anything keeps every lane', () => {
  assert.equal(narrowPool(ownersPool(), {}).length, 3);
  assert.equal(narrowPool(ownersPool(), { harnesses: null }).length, 3);
  assert.equal(narrowPool(ownersPool()).length, 3);
});

test('tools are matched whatever case the caller wrote them in', () => {
  assert.deepEqual(narrowPool(ownersPool(), { harnesses: ['CoPilot'] }).map((l) => l.id), ['l-copilot']);
});

test('a caller that can drive none of the lanes gets the "nothing matched" answer', () => {
  const lanes = ownersPool();
  const pool = narrowPool(lanes, { harnesses: ['gemini'] });

  assert.deepEqual(pool, []);
  assert.equal(selectionFailure(lanes, pool), NO_LANES_MATCH, 'not "busy": waiting will never fix it');
  assert.deepEqual(narrowPool(lanes, { harnesses: [] }), [], 'and an empty list is not "anything"');
});

test('the account and provider filters still apply alongside the tools', () => {
  const lanes = ownersPool();

  assert.deepEqual(narrowPool(lanes, { provider: 'openai', harnesses: ['claude', 'codex'] }).map((l) => l.id), ['l2']);
  assert.deepEqual(narrowPool(lanes, { account: 'a1', harnesses: ['claude', 'codex'] }).map((l) => l.id), ['l1']);
  assert.deepEqual(narrowPool(lanes, { account: 'a3', harnesses: ['claude', 'codex'] }), []);
});

test('only lanes left out for their tool are reported as left out', () => {
  const lanes = ownersPool();

  assert.deepEqual(lanesCallerCannotDrive(lanes, { harnesses: ['claude', 'codex'] }).map((l) => l.id), ['l-copilot']);
  assert.deepEqual(lanesCallerCannotDrive(lanes, {}), [], 'no restriction, nothing left out');
  // A lane the caller ruled out by name was never in the running, so it is not news.
  assert.deepEqual(lanesCallerCannotDrive(lanes, { provider: 'anthropic', harnesses: ['claude'] }), []);
});

// ---- Telling the three empty answers apart ----

// These strings are a contract: callers read them to decide whether to configure lanes,
// correct the request, or wait and retry. A caller that passed a provider name no lane
// carried was told "no lane is currently available", read it as a busy machine, and fell
// back silently for a full day.
test('an unconfigured machine says so plainly', () => {
  assert.equal(selectionFailure([], []), NO_LANES_CONFIGURED);
});

test('a filter that excludes every lane is a different answer from a busy machine', () => {
  const lanes = mixedPool();
  assert.equal(selectionFailure(lanes, []), NO_LANES_MATCH);
  assert.notEqual(NO_LANES_MATCH, NO_LANE_AVAILABLE);
  assert.notEqual(NO_LANES_MATCH, NO_LANES_CONFIGURED);
});

test('lanes that matched but are all spent is the third answer', () => {
  const lanes = mixedPool();
  assert.equal(selectionFailure(lanes, lanes), NO_LANE_AVAILABLE);
});

test('an empty machine reports being empty even when a filter was given', () => {
  assert.equal(selectionFailure([], []), NO_LANES_CONFIGURED, 'the absence of lanes comes first');
});

// ---- An account whose usage could not be read is a last resort, not a dead lane ----

function poolWithUnreadable() {
  const unreadable = makeLane('l1', 'a1');
  const good = makeLane('l2', 'a2');
  return { unreadable, good, pool: [unreadable, good] };
}

function contextFor({ readable = [], unreadable = [], signedOut = [], now = 1000 } = {}) {
  const loginStates = {};
  const quotas = {};
  for (const id of readable) {
    loginStates[id] = { signedIn: true };
    quotas[id] = { windows: [{ key: 'session', usedPercent: 10 }] };
  }
  for (const id of unreadable) {
    loginStates[id] = { signedIn: true };
    quotas[id] = { error: 'fetch failed' };
  }
  for (const id of signedOut) loginStates[id] = { signedIn: false };
  return { now, loginStates, quotas };
}

test('a lane with a good reading wins, even when the unreadable one comes first', () => {
  const { pool } = poolWithUnreadable();
  const selected = selectLane(pool, contextFor({ unreadable: ['a1'], readable: ['a2'] }));
  assert.equal(selected.lane.id, 'l2', 'a known-good lane is always the first choice');
});

test('an unreadable meter is used when nothing better is left', () => {
  const { pool } = poolWithUnreadable();
  const selected = selectLane(pool, contextFor({ unreadable: ['a1'], signedOut: ['a2'] }));
  assert.equal(selected.lane.id, 'l1', 'better to try than to refuse to start');
  assert.equal(selected.status.status, 'quota-unknown', 'and the answer says why it was chosen');
});

test('the first unreadable lane is the one held back, not the last', () => {
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a2')];
  const selected = selectLane(pool, contextFor({ unreadable: ['a1', 'a2'] }));
  assert.equal(selected.lane.id, 'l1', 'pool order still decides between equals');
});

// The fallback is only for accounts we know are signed in. An account we cannot vouch for
// at all stays unselectable: there is no evidence it would work.
test('an account whose sign-in is unknown is still never selected', () => {
  const pool = [makeLane('l1', 'a1')];
  assert.equal(selectLane(pool, { now: 1000 }), null);
});

test('a signed-out account is still never selected', () => {
  const pool = [makeLane('l1', 'a1')];
  assert.equal(selectLane(pool, contextFor({ signedOut: ['a1'] })), null);
});

test('a lane on cooldown is not resurrected by an unreadable meter', () => {
  const pool = [makeLane('l1', 'a1')];
  const ctx = { ...contextFor({ unreadable: ['a1'] }), cooldowns: { l1: 5000 } };
  assert.equal(selectLane(pool, ctx), null, 'cooldown is a deliberate hold, not a missing reading');
});

test('the filter still applies to a last-resort lane', () => {
  const pool = [makeLane('l1', 'a1')];
  const ctx = contextFor({ unreadable: ['a1'] });
  assert.ok(selectLane(pool, { ...ctx, requirements: { provider: 'claude' } }), 'matching name, so it is offered');
  assert.equal(selectLane(pool, { ...ctx, requirements: { provider: 'openai' } }), null, 'wrong name, so it is not');
});

// ---- A cooldown the meter has overtaken ----
//
// A limit report holds a lane until the reset time the vendor gave with its refusal. The
// vendor sometimes lifts a limit before then, and the hold used to run on regardless. Seen
// 2026-11-24: an account refused two days earlier had been handed its whole week back, its
// reading said 0% used, and the broker went on refusing to lend it, so T3 Code showed the
// account's provider as broken.
//
// A reading may end such a hold now, but only when it proves the limit that was hit is
// gone. Each test below is one piece of that proof, or one way it can be missing. A hold
// is a deliberate thing, so anything short of proof leaves it exactly where it was.

const HELD_AT = 10_000;      // when the limit report arrived
const HELD_UNTIL = 900_000;  // the reset time the vendor stated in it
const READ_AT = 20_000;      // after the report: when the readings below were taken
const JUDGED_AT = 30_000;    // "now" for the lane being judged

/**
 * A reading of the weekly meters, which both turn over at `resetsAt`, taken at READ_AT
 * unless `rest` says otherwise. `opus` is a per-model meter: it never stops an account as
 * a whole, but it can be what refused a run.
 */
function weekReading({ week, opus = null, resetsAt = HELD_UNTIL, ...rest } = {}) {
  const windows = [{ key: 'week', usedPercent: week, resetsAt }];
  if (opus != null) windows.push({ key: 'week_opus', usedPercent: opus, resetsAt });
  return { windows, observedAt: READ_AT, ...rest };
}

/** Lane l1 of account a1, held by a limit report since HELD_AT, judged on one reading. */
function heldStatus(reading, over = {}) {
  return laneStatus(makeLane('l1', 'a1'), {
    now: JUDGED_AT,
    loginStates: { a1: { signedIn: true } },
    quotas: { a1: reading },
    cooldowns: { l1: HELD_UNTIL },
    cooldownSince: { l1: HELD_AT },
    ...over,
  });
}

test('a cooldown ends once a reading taken after it shows the limit that was hit has room again', () => {
  const stat = heldStatus(weekReading({ week: 0, opus: 0 }));
  assert.equal(stat.status, 'available', 'the vendor lifted the limit, so the lane is lent again');
  assert.equal(stat.resetsAt, null, 'and the old reset time is no longer quoted as when it comes back');

  const pool = [makeLane('l1', 'a1')];
  const picked = selectLane(pool, {
    now: JUDGED_AT,
    loginStates: { a1: { signedIn: true } },
    quotas: { a1: weekReading({ week: 0, opus: 0 }) },
    cooldowns: { l1: HELD_UNTIL },
    cooldownSince: { l1: HELD_AT },
  });
  assert.equal(picked?.lane.id, 'l1', 'so selection offers it');
});

test('a reading taken before the refusal cannot end the cooldown that followed it', () => {
  // The usual case straight after a refusal: the reading on hand is a few minutes old and
  // still shows the meter just short of full.
  const before = heldStatus(weekReading({ week: 96, observedAt: HELD_AT - 1 }));
  assert.equal(before.status, 'cooldown');
  assert.equal(before.resetsAt, HELD_UNTIL);
  assert.equal(heldStatus(weekReading({ week: 0, observedAt: HELD_AT })).status, 'cooldown', 'the same instant is not after');
});

test('a reading that does not say when it was taken cannot end a cooldown', () => {
  assert.equal(heldStatus(weekReading({ week: 0, observedAt: undefined })).status, 'cooldown');
  assert.equal(heldStatus(weekReading({ week: 0, observedAt: null })).status, 'cooldown', 'a time nobody recorded is no time');
});

test('a reading dated well after now cannot end a cooldown', () => {
  // A clock that was set back: nothing says whether the reading came before the refusal.
  assert.equal(heldStatus(weekReading({ week: 0, observedAt: JUDGED_AT + 60_001 })).status, 'cooldown');
  // A reading fetched while the lane was being chosen is stamped a moment after `now`,
  // and that one is as current as a reading gets.
  assert.equal(heldStatus(weekReading({ week: 0, observedAt: JUDGED_AT + 2_000 })).status, 'available');
});

test('the time a sample was taken counts, not the time it was served', () => {
  // The Claude Desktop fallback: a sample older than the refusal, read off disk after it.
  const served = weekReading({ week: 0, sampledAt: HELD_AT - 5_000, observedAt: READ_AT });
  assert.equal(heldStatus(served).status, 'cooldown');
  assert.equal(heldStatus(weekReading({ week: 0, sampledAt: READ_AT, observedAt: undefined })).status, 'available', 'a sample taken after it is as good as any reading');
});

test('a cooldown holds while any meter that resets with it is still at its limit', () => {
  // What an account can look like on the day it is refused: the week as a whole has room,
  // and a per-model meter that turns over with it is full.
  assert.equal(heldStatus(weekReading({ week: 88, opus: 100 })).status, 'cooldown', 'the per-model meter is what refused the run');
  assert.equal(heldStatus(weekReading({ week: 100, opus: 40 })).status, 'cooldown');
  assert.equal(heldStatus({ observedAt: READ_AT, windows: [
    { key: 'week', usedPercent: 0, resetsAt: HELD_UNTIL },
    { key: 'week_opus', usedPercent: null, resetsAt: HELD_UNTIL },
  ] }).status, 'cooldown', 'a meter that could not be read cannot be vouched for either');
});

test('a meter only a point or two under its limit does not end a cooldown', () => {
  // The usage sources read a couple of points apart for one account, so 98% after a
  // refusal is the same full meter read from somewhere else, not a limit that was lifted.
  assert.equal(LIMIT_LIFTED_UNDER, 97);
  assert.equal(heldStatus(weekReading({ week: 99 })).status, 'cooldown');
  assert.equal(heldStatus(weekReading({ week: 97 })).status, 'cooldown');
  assert.equal(heldStatus(weekReading({ week: 96 })).status, 'available', 'under 97% is a meter the vendor lowered');
});

test('a reading with no meter that resets when the cooldown ends says nothing about it', () => {
  // Otherwise a hold for a limit the reading cannot see would be lifted by every reading,
  // and the lane would be lent straight back into the same refusal.
  const elsewhere = { observedAt: READ_AT, windows: [
    { key: 'session', usedPercent: 3, resetsAt: HELD_UNTIL - 600_000 },
    { key: 'week', usedPercent: 5, resetsAt: HELD_UNTIL + 600_000 },
  ] };
  assert.equal(heldStatus(elsewhere).status, 'cooldown');
  assert.equal(heldStatus({ observedAt: READ_AT, windows: [{ key: 'week', usedPercent: 0, resetsAt: null }] }).status, 'cooldown', 'a week with no reset stated is not the week that was refused');
  assert.equal(heldStatus({ observedAt: READ_AT, windows: [] }).status, 'cooldown');
});

test('the reset time in a refusal and the one in a reading are matched to the minute', () => {
  // The two the vendor gave for one weekly reset, to the second and to the millisecond.
  const until = 1795741200000;
  const at = (resetsAt) => heldStatus(weekReading({ week: 0, resetsAt, observedAt: 1795557861775 }), {
    now: 1795558000000,
    cooldowns: { l1: until },
    cooldownSince: { l1: 1795361914000 },
  }).status;
  assert.equal(at(1795741199789), 'available');
  assert.equal(at(until + 60_000), 'available', 'a minute either way is still the same reset');
  assert.equal(at(until + 60_001), 'cooldown', 'and anything further off is some other window');
});

test('a cooldown that no limit report placed runs its course whatever the meter says', () => {
  // A short hold after a refused sign-in or a server error, or one written by an older
  // version: nothing ties it to a meter, so no meter can end it.
  const stat = heldStatus(weekReading({ week: 0, opus: 0 }), { cooldownSince: {} });
  assert.equal(stat.status, 'cooldown');
  assert.equal(stat.resetsAt, HELD_UNTIL);
  assert.equal(heldStatus(weekReading({ week: 0 }), { cooldownSince: undefined }).status, 'cooldown', 'a caller that passes nothing gets the hold as it always was');
});

test('a stale or failed reading cannot end a cooldown', () => {
  assert.equal(heldStatus(weekReading({ week: 0, stale: true })).status, 'cooldown');
  assert.equal(heldStatus({ error: 'rate-limited', observedAt: READ_AT }).status, 'cooldown');
  assert.equal(heldStatus(undefined).status, 'cooldown', 'cooldown is a deliberate hold, not a missing reading');
});

test('a lane let off its cooldown is still judged on its meters', () => {
  // The weekly limit was lifted, and the five-hour window has since filled up.
  const stat = heldStatus({ observedAt: READ_AT, windows: [
    { key: 'session', usedPercent: 100, resetsAt: JUDGED_AT + 60_000 },
    { key: 'week', usedPercent: 12, resetsAt: HELD_UNTIL },
  ] });
  assert.equal(stat.status, 'exhausted', 'being let off the hold is not the same as having room');
  assert.equal(stat.resetsAt, JUDGED_AT + 60_000);
});

test('cooldownEnd says when a hold still in force ends, and nothing for one that is over', () => {
  const lane = makeLane('l1', 'a1');
  const held = { now: JUDGED_AT, cooldowns: { l1: HELD_UNTIL }, cooldownSince: { l1: HELD_AT } };
  assert.equal(cooldownEnd(lane, { ...held, quotas: { a1: weekReading({ week: 100 }) } }), HELD_UNTIL);
  assert.equal(cooldownEnd(lane, { ...held, quotas: { a1: weekReading({ week: 0 }) } }), null, 'lifted by the meter');
  assert.equal(cooldownEnd(lane, { ...held, now: HELD_UNTIL }), null, 'run out on its own');
  assert.equal(cooldownEnd(lane, { now: JUDGED_AT }), null, 'never on one');
});

test('limitLifted needs both ends of the hold and the moment it is asked', () => {
  const reading = weekReading({ week: 0 });
  assert.equal(limitLifted(reading, { since: HELD_AT, until: HELD_UNTIL, now: JUDGED_AT }), true);
  assert.equal(limitLifted(reading, { until: HELD_UNTIL, now: JUDGED_AT }), false, 'no start, so no way to say the reading came after it');
  assert.equal(limitLifted(reading, { since: HELD_AT, now: JUDGED_AT }), false);
  assert.equal(limitLifted(reading, { since: HELD_AT, until: HELD_UNTIL }), false);
  assert.equal(limitLifted(reading), false);
});

// ---- Reading accounts only as far as the answer needs ----
//
// Reading an account is the slow part of choosing a lane: an old reading means asking the
// vendor, and Antigravity's means starting its CLI twice. The Slack bridge allows dry-run
// eight seconds and was running past it on readings for lanes it would never have picked.

/** A reader over fixed facts that notes which accounts it was asked about. */
function recordingReader(facts) {
  const asked = [];
  const read = async (accountId) => {
    asked.push(accountId);
    return facts[accountId] ?? {};
  };
  return { read, asked };
}

const ROOM = { login: { signedIn: true }, quota: { windows: [{ key: 'session', usedPercent: 10 }] } };
const SPENT = { login: { signedIn: true }, quota: { windows: [{ key: 'session', usedPercent: 100, resetsAt: 5000 }] } };
const UNREADABLE = { login: { signedIn: true }, quota: { error: 'fetch failed' } };
const SIGNED_OUT = { login: { signedIn: false } };

test('the walk stops at the first lane with room, so the accounts below it are never read', async () => {
  const { read, asked } = recordingReader({ a1: ROOM, a2: ROOM, a3: ROOM });
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a2'), makeLane('l3', 'a3')];
  const selected = await selectLaneAsNeeded(pool, { now: 1000 }, read);
  assert.equal(selected.lane.id, 'l1');
  assert.deepEqual(asked, ['a1'], 'nothing below the answer was read');
});

test('a lane further down is read when the ones above it have no room', async () => {
  const { read, asked } = recordingReader({ a1: SPENT, a2: ROOM, a3: ROOM });
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a2'), makeLane('l3', 'a3')];
  const selected = await selectLaneAsNeeded(pool, { now: 1000 }, read);
  assert.equal(selected.lane.id, 'l2');
  assert.deepEqual(asked, ['a1', 'a2']);
});

test('with no lane that has room every account is read, and the first unreadable one is the last resort', async () => {
  const { read, asked } = recordingReader({ a1: SIGNED_OUT, a2: UNREADABLE, a3: UNREADABLE });
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a2'), makeLane('l3', 'a3')];
  const selected = await selectLaneAsNeeded(pool, { now: 1000 }, read);
  assert.equal(selected.lane.id, 'l2');
  assert.equal(selected.status.status, 'quota-unknown');
  assert.deepEqual(asked, ['a1', 'a2', 'a3'], 'a lane with room further down would have beaten it');
});

test('an unreadable lane above a lane with room still loses to it when read as needed', async () => {
  const { read } = recordingReader({ a1: UNREADABLE, a2: ROOM });
  const selected = await selectLaneAsNeeded([makeLane('l1', 'a1'), makeLane('l2', 'a2')], { now: 1000 }, read);
  assert.equal(selected.lane.id, 'l2');
});

test('an account with two lanes is read once', async () => {
  const { read, asked } = recordingReader({ a1: ROOM });
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a1')];
  const selected = await selectLaneAsNeeded(pool, { now: 1000, cooldowns: { l1: 5000 } }, read);
  assert.equal(selected.lane.id, 'l2');
  assert.deepEqual(asked, ['a1']);
});

test('a lower lane on an account already read does not jump ahead of a lane not read yet', async () => {
  // l3 shares a1 with l1, so reading a1 for l1 makes l3 look ready before l2 has been read.
  const { read } = recordingReader({ a1: ROOM, a2: ROOM });
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a2'), makeLane('l3', 'a1')];
  const selected = await selectLaneAsNeeded(pool, { now: 1000, cooldowns: { l1: 5000 } }, read);
  assert.equal(selected.lane.id, 'l2', 'pool order decides, as it does when everything is read first');
});

test('a lane the requirements rule out is never read', async () => {
  const { read, asked } = recordingReader({ a1: ROOM, a2: ROOM });
  const codex = { ...makeLane('l2', 'a2'), harness: 'codex', provider: 'openai' };
  const selected = await selectLaneAsNeeded([makeLane('l1', 'a1'), codex], { now: 1000, requirements: { provider: 'openai' } }, read);
  assert.equal(selected.lane.id, 'l2');
  assert.deepEqual(asked, ['a2']);
});

test('reading as needed always gives the answer that reading everything first gives', async () => {
  // Every way three accounts can stand, with a fourth lane sharing the first account and
  // with and without a cooldown on the first lane, against selectLane given everything.
  const states = { ROOM, SPENT, UNREADABLE, SIGNED_OUT, MISSING: {} };
  const names = Object.keys(states);
  const pool = [makeLane('l1', 'a1'), makeLane('l2', 'a2'), makeLane('l3', 'a3'), makeLane('l4', 'a1')];
  for (const s1 of names) for (const s2 of names) for (const s3 of names) for (const cooled of [false, true]) {
    const facts = { a1: states[s1], a2: states[s2], a3: states[s3] };
    const context = { now: 1000, cooldowns: cooled ? { l1: 5000 } : {} };
    const everything = { ...context, loginStates: {}, quotas: {} };
    for (const [id, f] of Object.entries(facts)) {
      if (f.login !== undefined) everything.loginStates[id] = f.login;
      if (f.quota !== undefined) everything.quotas[id] = f.quota;
    }
    const expected = selectLane(pool, everything);
    const actual = await selectLaneAsNeeded(pool, context, recordingReader(facts).read);
    const label = `${s1}/${s2}/${s3}${cooled ? ' with l1 cooling down' : ''}`;
    assert.equal(actual?.lane.id ?? null, expected?.lane.id ?? null, label);
    assert.equal(actual?.status.status ?? null, expected?.status.status ?? null, label);
  }
});

// ---- What a reading we could not refresh still proves ----
//
// Anthropic's usage endpoint rate-limits its own callers: a probe on 2026-08-21 returned
// HTTP 429 with retry-after: 0 and no rate-limit headers at all. Switchboard then falls
// back to Claude Desktop's usage history, which records percentages and a sample time but
// never a reset time. That reading used to be discarded for being over fifteen minutes
// old, which turned "this account is plainly out of quota" into "we cannot tell", and a
// lane we cannot tell about stays in the running.

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_000_000_000_000;

/** The shape Claude Desktop's fallback produces: percentages, a sample time, no resets. */
function desktopReading({ session = 0, week = 0, agoMs = 0 }) {
  return {
    source: 'desktop',
    fallbackReason: 'rate-limited',
    stale: agoMs > 15 * 60 * 1000,
    sampledAt: NOW - agoMs,
    windows: [
      { key: 'session', label: 'Session (5h)', usedPercent: session, resetsAt: null },
      { key: 'week', label: 'Week (all models)', usedPercent: week, resetsAt: null },
    ],
  };
}

function statusWith(snapshot) {
  return laneStatus(makeLane('l1', 'a1'), {
    now: NOW,
    loginStates: { a1: { signedIn: true } },
    quotas: { a1: snapshot },
  });
}

test('an old reading that says the account is out still says it is out', () => {
  // The exact state on this machine: week 100%, sampled 153 minutes ago, no reset time.
  const stat = statusWith(desktopReading({ week: 100, agoMs: 153 * 60 * 1000 }));
  assert.equal(stat.status, 'exhausted', 'a weekly window cannot have refilled in two and a half hours');
});

test('a weekly reading stops being evidence once the window itself could have turned over', () => {
  const stat = statusWith(desktopReading({ week: 100, agoMs: 8 * DAY }));
  assert.equal(stat.status, 'quota-unknown', 'past a week we can no longer say');
  assert.notEqual(stat.status, 'exhausted', 'and must not park the account forever');
});

test('a session reading is trusted for hours, not days', () => {
  assert.equal(statusWith(desktopReading({ session: 100, agoMs: 2 * HOUR })).status, 'exhausted');
  assert.equal(statusWith(desktopReading({ session: 100, agoMs: 6 * HOUR })).status, 'quota-unknown');
});

// Dropped deliberately: an old reading may rule an account out, never rule it in. It
// describes a moment that every run since has moved on from.
test('an old reading that says there is room counts for nothing', () => {
  const stat = statusWith(desktopReading({ session: 10, week: 20, agoMs: 40 * 60 * 1000 }));
  assert.equal(stat.status, 'quota-unknown', 'usable as a last resort, never presented as healthy');
  assert.notEqual(stat.status, 'available');
});

test('a current reading that says there is room is still just available', () => {
  const stat = statusWith(desktopReading({ session: 10, week: 20, agoMs: 60 * 1000 }));
  assert.equal(stat.status, 'available');
});

test('the clock is when the reading was taken, not when we read the file', () => {
  const old = desktopReading({ week: 100, agoMs: 6 * DAY });
  assert.equal(statusWith(old).status, 'exhausted', 'six days is inside a weekly window');
  const undated = { ...old, sampledAt: undefined };
  assert.equal(statusWith(undated).status, 'exhausted', 'a reading with no sample time was just fetched');
});

test('a limit whose reset time has passed no longer rules the account out', () => {
  const stat = statusWith({
    windows: [
      { key: 'session', usedPercent: 100, resetsAt: NOW - HOUR },
      { key: 'week', usedPercent: 3, resetsAt: NOW + DAY },
    ],
  });
  assert.equal(stat.status, 'quota-unknown', 'the window turned over, so what has been used since is unknown');
  assert.notEqual(stat.status, 'available', 'and we cannot claim room we did not observe');
});

test('a limit with a reset time still ahead rules it out at any age', () => {
  const stat = statusWith({
    stale: true,
    sampledAt: NOW - 30 * DAY,
    windows: [{ key: 'week', usedPercent: 100, resetsAt: NOW + 2 * DAY }],
  });
  assert.equal(stat.status, 'exhausted', 'the vendor said when it comes back, so age is irrelevant');
  assert.equal(stat.resetsAt, NOW + 2 * DAY, 'and that time is passed on');
});

// Anthropic bills overage credits separately from the usage windows, and documents that a
// per-model limit leaves other models working. Counting either as "out of quota" would
// park an account whose weekly usage is a couple of percent.
test('a full overage credit meter does not put an account out of quota', () => {
  const stat = statusWith({
    windows: [
      { key: 'session', usedPercent: 0, resetsAt: NOW + HOUR },
      { key: 'week', usedPercent: 2, resetsAt: NOW + DAY },
      { key: 'extra', label: 'Extra usage', usedPercent: 100, resetsAt: null },
    ],
  });
  assert.equal(stat.status, 'available');
});

test('a full per-model limit does not put an account out of quota', () => {
  const stat = statusWith({
    windows: [
      { key: 'session', usedPercent: 5, resetsAt: NOW + HOUR },
      { key: 'week', usedPercent: 30, resetsAt: NOW + DAY },
      { key: 'week_opus', usedPercent: 100, resetsAt: NOW + 2 * DAY },
      { key: 'week_fable', usedPercent: 100, resetsAt: null },
    ],
  });
  assert.equal(stat.status, 'available', 'one model being capped is not the account being out');
});

test('an error with no reading at all is still just unknown', () => {
  assert.equal(statusWith({ error: 'rate-limited' }).status, 'quota-unknown');
  assert.equal(statusWith(undefined).status, 'quota-unknown');
});

// ---- The evidence function on its own ----

test('spentEvidence names which of the four cases it is in', () => {
  assert.equal(spentEvidence(desktopReading({ week: 100, agoMs: HOUR }), NOW).state, 'spent');
  assert.equal(spentEvidence(desktopReading({ week: 100, agoMs: 8 * DAY }), NOW).state, 'expired');
  assert.equal(spentEvidence(desktopReading({ week: 4, agoMs: HOUR }), NOW).state, 'clear');
  assert.equal(spentEvidence({ error: 'rate-limited' }, NOW).state, 'none');
  assert.equal(spentEvidence(undefined, NOW).state, 'none');
});

test('the window lengths are the published ones, not invented', () => {
  assert.equal(WINDOW_LIFETIME_MS.session, 5 * HOUR, 'Anthropic publishes a five-hour session window');
  assert.equal(WINDOW_LIFETIME_MS.week, 7 * DAY, 'and a seven-day weekly window');
});

// ---- What it does to lane selection ----

test('a lane held out by an old reading is not selected while a healthy one exists', () => {
  const outOfQuota = makeLane('l1', 'a1');
  const healthy = makeLane('l2', 'a2');
  const selected = selectLane([outOfQuota, healthy], {
    now: NOW,
    loginStates: { a1: { signedIn: true }, a2: { signedIn: true } },
    quotas: {
      a1: desktopReading({ week: 100, agoMs: 153 * 60 * 1000 }),
      a2: { windows: [{ key: 'session', usedPercent: 12, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 3, resetsAt: NOW + 7 * DAY }] },
    },
  });
  assert.equal(selected.lane.id, 'l2');
});

// Before this rule the reading was discarded, the lane read as merely unreadable, and the
// last-resort slot then handed the run to an account with nothing left for days.
test('a lane held out by an old reading is not selected even when it is the only one', () => {
  const selected = selectLane([makeLane('l1', 'a1')], {
    now: NOW,
    loginStates: { a1: { signedIn: true } },
    quotas: { a1: desktopReading({ week: 100, agoMs: 153 * 60 * 1000 }) },
  });
  assert.equal(selected, null, 'better to say there is no lane than to burn a run proving it');
});

// ---- Changing the machine default is a higher bar than picking a lane for one run ----
//
// `setActive` writes CLAUDE_CONFIG_DIR at user scope, so a switch redirects every terminal
// opened afterwards and every agent spawned on this machine, and it persists. A run that
// picks the wrong lane costs one failure and moves on.
test('a last-resort lane may take a run but may not take over the machine default', () => {
  const lastResort = {
    lane: makeLane('l1', 'a1'),
    status: { status: 'quota-unknown', reason: 'Signed in, but its usage could not be read' },
  };
  assert.equal(worthSwitchingTo(lastResort), false);
});

test('a lane with a reading behind it may take over the default', () => {
  const solid = { lane: makeLane('l1', 'a1'), status: { status: 'available', reason: 'Subscription has capacity' } };
  assert.equal(worthSwitchingTo(solid), true);
});

test('no selection at all never switches anything', () => {
  assert.equal(worthSwitchingTo(null), false);
  assert.equal(worthSwitchingTo(undefined), false);
  assert.equal(worthSwitchingTo({ lane: makeLane('l1', 'a1') }), false, 'a result with no status is not a vouched one');
});

// ---- When the default belongs to the lane order ----
//
// On 2026-09-14 "Switch to this" was clicked on a second Claude account while the watch was
// set to switch automatically and both accounts were lanes. The switch worked, and a few
// minutes later the watch put the default back on the first lane, as it is meant to. The
// button was the thing that was wrong: it offered a choice the app was about to undo.

test('the default follows the lanes only with the watch switching automatically', () => {
  const lanes = [makeLane('l1', 'a1'), makeLane('l2', 'a2')];
  assert.equal(defaultFollowsLanes({ quotaWatch: 'auto', lanes }, 'claude'), true);
  assert.equal(defaultFollowsLanes({ quotaWatch: 'notify', lanes }, 'claude'), false, 'telling you moves nothing');
  assert.equal(defaultFollowsLanes({ quotaWatch: 'off', lanes }, 'claude'), false);
});

test('the default follows the lanes only for a tool that has some', () => {
  const codexOnly = [{ ...makeLane('l1', 'c1'), harness: 'codex', provider: 'openai' }];
  assert.equal(defaultFollowsLanes({ quotaWatch: 'auto', lanes: codexOnly }, 'claude'), false, 'Claude has no order to follow');
  assert.equal(defaultFollowsLanes({ quotaWatch: 'auto', lanes: codexOnly }, 'codex'), true);
  assert.equal(defaultFollowsLanes({ quotaWatch: 'auto', lanes: [] }, 'claude'), false);
  assert.equal(defaultFollowsLanes({ quotaWatch: 'auto' }, 'claude'), false, 'settings with no lanes key at all');
  assert.equal(defaultFollowsLanes(null, 'claude'), false);
});

// Built from code points so this file keeps to the no-dash rule it is checking.
const DASHES = new RegExp(`[${String.fromCharCode(0x2013)}${String.fromCharCode(0x2014)}]`);

test('where the switch is withheld, the words say how to choose by hand', () => {
  const ranked = followsLanesNote('Claude Code');
  assert.match(ranked, /new Claude Code terminals use the first ready account on your switching list \(switchboard lanes\), taking subscription accounts soonest weekly reset first/);
  assert.match(ranked, /The order of the list decides everything else/, 'says what the order of the list still does');
  assert.doesNotMatch(ranked, /Reorder the list to change which account/, 'reordering no longer picks between subscriptions, so it is not offered as the way to');
  const asSet = followsLanesNote('Codex', false);
  assert.match(asSet, /new Codex terminals follow your switching list \(switchboard lanes\)/, 'a tool with nothing to rank follows the list as set');
  assert.match(asSet, /Reorder the list/);
  for (const note of [ranked, asSet]) {
    assert.match(note, /"Tell me" or "Do nothing"/, 'names the choices that give the choice back');
    assert.match(note, /^Switchboard is set to switch automatically \(change it in Settings\)/, 'says where the setting is changed now');
    assert.doesNotMatch(note, /tray/, 'the setting is no longer only in the tray menu, so the note does not send people there');
    assert.doesNotMatch(note, DASHES, 'no dashes in user-facing words');
    // The window shows this text, so it uses the window's words and names the command once.
    assert.doesNotMatch(note, /\bsessions?\b|the watch|lane order|quota/, 'none of the retired words');
    assert.equal(note.match(/switchboard lanes/g).length, 1, 'the command is named once');
  }
});

test('a switch made from a terminal anyway says what a running watch will do', () => {
  const ranked = switchedAgainstLanesNote('Claude Code');
  const asSet = switchedAgainstLanesNote('Codex', false);
  for (const note of [ranked, asSet]) {
    assert.match(note, /if the tray app or "switchboard watch" is running/, 'it cannot know that a watch is running, so it does not claim one');
    assert.doesNotMatch(note, DASHES);
  }
  assert.match(ranked, /taking subscription accounts soonest weekly reset first/);
  assert.match(asSet, /first ready account in your lane order/);
});

// Found in review: Gemini CLI and Qwen Code report no usage, so the watch leaves their
// default where it is, yet the words told the user to reorder the lanes to change it and
// warned that a running watch would move a terminal switch back.
test('a tool with no usage reading is not told the lane order moves its default', () => {
  const page = followsLanesNote('Gemini CLI', false, false);
  const terminal = switchedAgainstLanesNote('Gemini CLI', false, false);
  for (const note of [page, terminal]) {
    assert.match(note, /reads no usage for Gemini CLI/);
    assert.doesNotMatch(note, /Reorder the (lanes|list)|lane order|back to/, 'reordering changes nothing for it, and nothing moves it back');
    assert.doesNotMatch(note, DASHES);
  }
  assert.match(page, /"Tell me" or "Do nothing"/, 'still names the way to choose by hand');
  assert.match(page, /Switchboard is set to switch automatically \(change it in Settings\)/);
  assert.doesNotMatch(page, /tray/);
  assert.match(page, /never moves new Gemini CLI terminals between subscription accounts/);
  assert.match(terminal, /never moves new Gemini CLI sessions between subscription accounts/);
});

test('only a tool with readable usage and more than one subscription account is ranked by reset', () => {
  const lane = (id, harness, accountId, billing = 'subscription') => ({ ...makeLane(id, accountId, billing), harness });
  const auto = (lanes) => ({ quotaWatch: 'auto', lanes });
  assert.equal(ranksByReset(auto([lane('1', 'claude', 'a'), lane('2', 'claude', 'b')]), 'claude'), true);
  assert.equal(ranksByReset({ quotaWatch: 'notify', lanes: [lane('1', 'claude', 'a'), lane('2', 'claude', 'b')] }, 'claude'), false, 'only on "Switch automatically"');
  assert.equal(ranksByReset(auto([lane('1', 'claude', 'a'), lane('2', 'claude', 'a')]), 'claude'), false, 'one account has nothing to rank against');
  assert.equal(ranksByReset(auto([lane('1', 'claude', 'a'), lane('2', 'claude', 'b', 'metered')]), 'claude'), false, 'a metered lane is never ranked');
  assert.equal(ranksByReset(auto([lane('1', 'gemini', 'g1'), lane('2', 'gemini', 'g2')]), 'gemini'), false, 'Gemini CLI has no usage reading to rank on');
  assert.equal(defaultFollowsLanes(auto([lane('1', 'gemini', 'g1'), lane('2', 'gemini', 'g2')]), 'gemini'), true, 'its default still follows its lanes, as it always did');
});

// ---- Soonest weekly reset first ----
//
// On 2026-10-26 the watch had moved the default onto the account whose week ended that
// afternoon, and left the other two in lane order: the one resetting the following Monday
// ahead of the one resetting Thursday. Weekly quota is lost at the turnover, so on "Switch
// automatically" every account of a tool is now ranked by it, not only one on its last day.

const weekEnding = (resetsAt, used = 20) => ({
  windows: [
    { key: 'session', usedPercent: 5, resetsAt: NOW + 3 * HOUR },
    { key: 'week', usedPercent: used, resetsAt },
  ],
});

/** What the ranking reads: these readings, every account in them signed in, plus `extra`. */
const ranking = (quotas, extra = {}) => ({
  now: NOW,
  quotas,
  loginStates: Object.fromEntries(Object.keys(quotas).map((id) => [id, { signedIn: true }])),
  ...extra,
});
const ids = (lanes) => lanes.map((l) => l.id);
const codexLane = (id, accountId, billing = 'subscription') => ({ ...makeLane(id, accountId, billing), harness: 'codex', provider: 'openai' });

test('only "Switch automatically" ranks by reset; a person choosing keeps the order they set', () => {
  assert.equal(ordersBySoonestReset({ quotaWatch: 'auto' }), true);
  assert.equal(ordersBySoonestReset({ quotaWatch: 'notify' }), false);
  assert.equal(ordersBySoonestReset({ quotaWatch: 'off' }), false);
  assert.equal(ordersBySoonestReset({}), false);
  assert.equal(ordersBySoonestReset(null), false);
});

test('accounts of one tool are taken soonest weekly reset first, however far off the reset is', () => {
  // Lane order as set on the machine where this was asked for, with the readings of the day.
  const lanes = [makeLane('l-main', 'main'), makeLane('l-second', 'second'), makeLane('l-third', 'third')];
  const quotas = {
    main: weekEnding(NOW + 6 * DAY, 6),
    second: weekEnding(NOW + 2 * HOUR, 84),
    third: weekEnding(NOW + 3 * DAY, 42),
  };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l-second', 'l-third', 'l-main']);
});

test('each tool keeps the places its lanes were given, so the order still says which tool comes first', () => {
  const lanes = [makeLane('c1', 'a'), codexLane('x1', 'x'), makeLane('c2', 'b'), codexLane('x2', 'y')];
  const quotas = {
    a: weekEnding(NOW + 5 * DAY), b: weekEnding(NOW + 1 * DAY),
    x: weekEnding(NOW + 4 * DAY), y: weekEnding(NOW + 2 * DAY),
  };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['c2', 'x2', 'c1', 'x1'],
    'Claude still in the first and third places and Codex in the second and fourth, each soonest first');
});

test('a metered lane never moves, because pay-per-use quota does not expire', () => {
  const lanes = [makeLane('l1', 'a'), makeLane('m', 'm', 'metered'), makeLane('l2', 'b')];
  const quotas = { a: weekEnding(NOW + 5 * DAY), m: weekEnding(NOW + 1000), b: weekEnding(NOW + 1 * DAY) };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l2', 'm', 'l1']);
});

test('an account whose usage cannot be read follows the rest, and a week under way with no stated reset follows the stated ones', () => {
  const lanes = [makeLane('l1', 'unread'), makeLane('l2', 'stale'), makeLane('l3', 'known'), makeLane('l4', 'none')];
  const quotas = {
    unread: { error: 'fetch failed' },
    stale: { ...weekEnding(NOW + 1000), stale: true },
    known: weekEnding(NOW + 6 * DAY),
    // A reading with a week but no stated turnover, as a fallback reading can be.
    none: { windows: [{ key: 'session', usedPercent: 5 }, { key: 'week', usedPercent: 5, resetsAt: null }] },
  };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l3', 'l4', 'l1', 'l2']);
});

test('an account that has hit a limit waits behind every account that can still run', () => {
  const lanes = [makeLane('l1', 'a'), makeLane('l2', 'spent')];
  const quotas = { a: weekEnding(NOW + 5 * DAY), spent: weekEnding(NOW + 1 * DAY, 100) };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l1', 'l2']);
});

// Seen 2026-12-10: the broker lent the account at 96% of its week, then again at 98%, to
// long-running T3 Code sessions, because its week reset soonest, while another account sat
// at 3% and the default at 36%. Both sessions hit the weekly limit mid-build. An account
// whose week is at HEADROOM_AT.week (95) or more now waits behind every account under it.
test('an account under 95% of its week is lent before one past it, however much sooner the fuller one resets', () => {
  const lanes = [makeLane('l-default', 'default'), makeLane('l-two', 'two'), makeLane('l-three', 'three')];
  const quotas = {
    default: weekEnding(NOW + 4 * DAY, 36),
    two: weekEnding(NOW + 6 * DAY, 3),
    three: weekEnding(NOW + 1 * DAY, 96),
  };
  const context = ranking(quotas);
  const order = soonestResetOrder(lanes, context);
  assert.deepEqual(ids(order), ['l-default', 'l-two', 'l-three'], 'those under the mark soonest reset first, then the one past it');
  assert.equal(selectLane(order, context).lane.id, 'l-default');
  const twoAccounts = soonestResetOrder([makeLane('l-three', 'three'), makeLane('l-two', 'two')], context);
  assert.deepEqual(ids(twoAccounts), ['l-two', 'l-three'], 'the 3% account with the later reset beats the 96% one');
});

test('when every account is at 95% or more of its week, the one that resets soonest is still lent, up to the limit', () => {
  const lanes = [makeLane('l1', 'a'), makeLane('l2', 'b'), makeLane('l3', 'c')];
  const quotas = { a: weekEnding(NOW + 5 * DAY, 95), b: weekEnding(NOW + 1 * DAY, 99), c: weekEnding(NOW + 3 * DAY, 97) };
  const context = ranking(quotas);
  const order = soonestResetOrder(lanes, context);
  assert.deepEqual(ids(order), ['l2', 'l3', 'l1']);
  assert.equal(selectLane(order, context).lane.id, 'l2', '99% still runs, so it is lent rather than nothing');
});

test('exactly 95% of the week counts as past the mark, as it does for hasHeadroom', () => {
  const lanes = [makeLane('l1', 'at-mark'), makeLane('l2', 'under')];
  const atMark = weekEnding(NOW + 1 * DAY, 95);
  const justUnder = weekEnding(NOW + 1 * DAY, 94.9);
  assert.equal(hasHeadroom(atMark, { holdsDefault: true }), false, 'hasHeadroom draws the same line: under 95 is room');
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking({ 'at-mark': atMark, under: weekEnding(NOW + 6 * DAY, 10) }))), ['l2', 'l1']);
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking({ 'at-mark': justUnder, under: weekEnding(NOW + 6 * DAY, 10) }))), ['l1', 'l2'],
    'at 94.9 it still has room, so its sooner reset wins as before');
});

test('only the weekly window decides the mark; a full five-hour window does not move an account back', () => {
  const sessionFull = { windows: [
    { key: 'session', usedPercent: 96, resetsAt: NOW + HOUR },
    { key: 'week', usedPercent: 40, resetsAt: NOW + 1 * DAY },
  ] };
  const lanes = [makeLane('l1', 'later'), makeLane('l2', 'busy')];
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking({ later: weekEnding(NOW + 5 * DAY, 10), busy: sessionFull }))), ['l2', 'l1']);
});

test('an account whose week cannot be read, or has turned over, keeps the place it has today', () => {
  const lanes = [makeLane('l1', 'unread'), makeLane('l2', 'full'), makeLane('l3', 'turned'), makeLane('l4', 'roomy')];
  const quotas = {
    unread: { windows: [{ key: 'session', usedPercent: 5 }, { key: 'week', usedPercent: null, resetsAt: NOW + HOUR }] },
    full: weekEnding(NOW + 1 * DAY, 97),
    // A reading taken before its week turned over: 98% then, nothing now.
    turned: weekEnding(NOW - HOUR, 98),
    roomy: weekEnding(NOW + 5 * DAY, 20),
  };
  // Today the order is full (1 day), roomy (5 days), turned (a whole week from now), then
  // unread, unranked, last. Only the full account moves: behind the two with room, still
  // ahead of the unranked one. The turned week is judged on the week it is now in.
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l4', 'l3', 'l2', 'l1']);
});

test('the mark leaves the order alone when nothing is past it, and never moves a metered lane', () => {
  const lanes = [makeLane('l1', 'a'), makeLane('m', 'm', 'metered'), makeLane('l2', 'b'), makeLane('l3', 'c')];
  const quotas = { a: weekEnding(NOW + 5 * DAY, 10), b: weekEnding(NOW + 1 * DAY, 97), c: weekEnding(NOW + 3 * DAY, 50) };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l3', 'm', 'l1', 'l2'],
    'the metered lane keeps its second place; the 97% account takes the last subscription place');
});

// Found in review: a signed-out account still has a usage reading (a session log, or a
// Claude Desktop sample with the reset carried over), so ranked on that alone it took its
// tool's first place, was skipped there, and work went to the metered lane in the next
// place while an account of the same tool had room.
test('an account that cannot take work never takes its tool\'s first place, whatever its reading says', () => {
  const lanes = [codexLane('x', 'x'), codexLane('m', 'm', 'metered'), codexLane('y', 'y')];
  const quotas = { x: weekEnding(NOW + 5 * DAY), m: weekEnding(NOW + DAY), y: weekEnding(NOW + DAY) };
  for (const [why, extra] of [
    ['signed out', { loginStates: { x: { signedIn: true }, m: { signedIn: true }, y: { signedIn: false } } }],
    ['sign-in unreadable', { loginStates: { x: { signedIn: true }, m: { signedIn: true } } }],
    ['on cooldown', { cooldowns: { y: NOW + HOUR } }],
  ]) {
    const order = soonestResetOrder(lanes, ranking(quotas, extra));
    assert.deepEqual(ids(order), ['x', 'm', 'y'], why);
    assert.equal(selectLane(order, { ...ranking(quotas, extra), spendPolicies: { m: { budget: 20 } } }).lane.id, 'x',
      `${why}: the subscription with room is used, not the metered lane`);
  }
});

test('the same holds across tools: a tool that cannot run does not hand its place to another', () => {
  const lanes = [codexLane('x', 'x'), makeLane('a', 'a'), codexLane('y', 'y')];
  const quotas = { x: weekEnding(NOW + 5 * DAY), a: weekEnding(NOW + 2 * DAY), y: weekEnding(NOW + DAY) };
  const context = ranking(quotas, { loginStates: { x: { signedIn: true }, a: { signedIn: true }, y: { signedIn: false } } });
  assert.equal(selectLane(soonestResetOrder(lanes, context), context).lane.id, 'x', 'Codex comes first in the order set, and has an account that can run');
});

test('a stricter test of who may be ranked leaves the places ahead of a metered lane to those who pass it', () => {
  const lanes = [makeLane('l1', 'a'), makeLane('m', 'm', 'metered'), makeLane('l2', 'b')];
  const quotas = { a: weekEnding(NOW + 5 * DAY), b: weekEnding(NOW + DAY) };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas), { canRank: (l) => l.accountId === 'a' })), ['l1', 'm', 'l2'],
    'b may not be ranked, so a keeps the first place rather than handing it, and the metered lane after it, the lead');
});

// A week that has not started (nothing used, no turnover stated) or has turned over since
// the reading was taken is a whole week from its next turnover, later than any week under
// way. Read as "unknown", the account whose week had only just begun was held on to.
test('a week that has just begun ranks after every week already under way', () => {
  const lanes = [makeLane('l1', 'fresh'), makeLane('l2', 'passed'), makeLane('l3', 'late')];
  const quotas = {
    fresh: { windows: [{ key: 'session', usedPercent: 0 }, { key: 'week', usedPercent: 0, resetsAt: null }] },
    passed: weekEnding(NOW - HOUR, 84),
    late: weekEnding(NOW + 6 * DAY),
  };
  assert.deepEqual(ids(soonestResetOrder(lanes, ranking(quotas))), ['l3', 'l1', 'l2'], 'and two of them settle by lane order');
});

test('resets a few milliseconds apart are the same reset, and the order set decides between them', () => {
  // Two readings of one turnover, as the vendor states it: the last digits differ.
  const hour = Math.round(NOW / HOUR) * HOUR + 6 * DAY;
  const lanes = [makeLane('l1', 'a'), makeLane('l2', 'b')];
  for (const [ra, rb] of [[hour - 382, hour - 387], [hour - 387, hour - 382]]) {
    assert.deepEqual(ids(soonestResetOrder(lanes, ranking({ a: weekEnding(ra), b: weekEnding(rb) }))), ['l1', 'l2'], `${ra} against ${rb}`);
  }
});

test('the reset used for ranking is rounded to the minute and only comes from a current reading', () => {
  const minute = Math.ceil(NOW / 60_000) * 60_000 + DAY;
  assert.equal(weekTurnover(weekEnding(minute - 387), NOW), minute, 'a hair under the minute is that minute');
  assert.equal(weekTurnover(weekEnding(minute + 29_000), NOW), minute);
  assert.equal(weekTurnover(weekEnding(minute + 31_000), NOW), minute + 60_000);
  const weekOn = Math.round((NOW + 7 * DAY) / 60_000) * 60_000;
  assert.equal(weekTurnover(weekEnding(NOW - 1000), NOW), weekOn, 'a turnover already past means a new week, a whole week from its next one');
  assert.equal(weekTurnover({ windows: [{ key: 'week', usedPercent: 0, resetsAt: null }] }, NOW), weekOn, 'so does a week nothing has been used of');
  assert.equal(weekTurnover({ windows: [{ key: 'week', usedPercent: 12, resetsAt: null }] }, NOW), null, 'a week under way with no turnover stated says nothing about where it falls');
  assert.equal(weekTurnover({ ...weekEnding(NOW + DAY), stale: true }, NOW), null);
  assert.equal(weekTurnover({ windows: [{ key: 'week', usedPercent: null, resetsAt: NOW + DAY }] }, NOW), null, 'a meter that was not read proves nothing unused');
  assert.equal(weekTurnover(weekEnding(NOW + DAY, 100), NOW), null);
  assert.equal(weekTurnover(undefined, NOW), null);
});

test('the accounts of a tool are listed in the order they would be used', () => {
  // Registered in one order, lanes set in another, so a list that fell back to the
  // registry would be caught.
  const accounts = [
    { id: 'main', provider: 'claude', label: 'Main' },
    { id: 'second', provider: 'claude', label: 'Second' },
    { id: 'third', provider: 'claude', label: 'Third' },
    { id: 'spare', provider: 'claude', label: 'No lane' },
    { id: 'cx', provider: 'codex', label: 'Codex' },
  ];
  const lanes = [makeLane('l-third', 'third'), makeLane('l-main', 'main'), makeLane('l-second', 'second'), codexLane('l-cx', 'cx')];
  const quotas = { main: weekEnding(NOW + 6 * DAY), second: weekEnding(NOW + DAY), third: weekEnding(NOW + 3 * DAY) };
  assert.deepEqual(accountUseOrder(accounts, lanes, 'claude', ranking(quotas)).map((a) => a.id), ['second', 'third', 'main', 'spare'],
    'an account no lane uses comes last, and another tool\'s accounts are not listed');
  assert.deepEqual(accountUseOrder(accounts, lanes, 'claude', { now: NOW }).map((a) => a.id), ['third', 'main', 'second', 'spare'],
    'with nothing read yet, the lane order is all there is to go on');
});

test('ranking by reset reads a tool only once the walk reaches it', async () => {
  const facts = {
    a: { login: { signedIn: true }, quota: weekEnding(NOW + 5 * DAY) },
    b: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY) },
    x: { login: { signedIn: true }, quota: weekEnding(NOW + 2 * DAY) },
    y: { login: { signedIn: true }, quota: weekEnding(NOW + 3 * DAY) },
  };

  const first = recordingReader(facts);
  const pickedCodex = await selectLaneAsNeeded([codexLane('lx', 'x'), makeLane('la', 'a'), makeLane('lb', 'b')], { now: NOW }, first.read, { bySoonestReset: true });
  assert.equal(pickedCodex.lane.id, 'lx');
  assert.deepEqual(first.asked, ['x'], 'the only Codex account answers, so Claude is never read');

  const second = recordingReader(facts);
  const pickedClaude = await selectLaneAsNeeded([makeLane('la', 'a'), makeLane('lb', 'b'), codexLane('lx', 'x'), codexLane('ly', 'y')], { now: NOW }, second.read, { bySoonestReset: true });
  assert.equal(pickedClaude.lane.id, 'lb');
  assert.deepEqual([...second.asked].sort(), ['a', 'b'], 'Claude answers, so neither Codex account is read');
});

test('without ranking by reset, the walk is exactly as it was', async () => {
  const facts = {
    a: { login: { signedIn: true }, quota: weekEnding(NOW + 5 * DAY) },
    b: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY) },
  };
  const { read, asked } = recordingReader(facts);
  const selected = await selectLaneAsNeeded([makeLane('la', 'a'), makeLane('lb', 'b')], { now: NOW }, read);
  assert.equal(selected.lane.id, 'la');
  assert.deepEqual(asked, ['a']);
});

test('ranked by reset, reading as needed always gives the answer that reading everything first gives', async () => {
  const states = {
    SOON: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY) },
    LATE: { login: { signedIn: true }, quota: weekEnding(NOW + 5 * DAY) },
    NO_RESET: { login: { signedIn: true }, quota: weekEnding(null) },
    SPENT: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY, 100) },
    NEARLY_FULL: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * HOUR, 96) },
    OUT_WITH_READING: { login: { signedIn: false }, quota: weekEnding(NOW + 1 * HOUR) },
    UNREADABLE,
  };
  const names = Object.keys(states);
  // Two tools, a metered lane between them, and an account with two lanes.
  const pool = [makeLane('l1', 'a1'), codexLane('l3', 'a3'), makeLane('lm', 'm', 'metered'), makeLane('l2', 'a2'), codexLane('l4', 'a4'), makeLane('l5', 'a1')];
  for (const s1 of names) for (const s2 of names) for (const s3 of names) for (const s4 of names) for (const cooled of [false, true]) {
    const facts = { a1: states[s1], a2: states[s2], a3: states[s3], a4: states[s4], m: { login: { signedIn: true } } };
    const context = { now: NOW, cooldowns: cooled ? { l2: NOW + HOUR } : {}, spendPolicies: { lm: { budget: 20 } } };
    const everything = { ...context, loginStates: {}, quotas: {} };
    for (const [id, f] of Object.entries(facts)) {
      if (f.login !== undefined) everything.loginStates[id] = f.login;
      if (f.quota !== undefined) everything.quotas[id] = f.quota;
    }
    const expected = selectLane(soonestResetOrder(pool, everything), everything);
    const actual = await selectLaneAsNeeded(pool, context, recordingReader(facts).read, { bySoonestReset: true });
    const label = `${s1}/${s2}/${s3}/${s4}${cooled ? ' with l2 cooling down' : ''}`;
    assert.equal(actual?.lane.id ?? null, expected?.lane.id ?? null, label);
    assert.equal(actual?.status.status ?? null, expected?.status.status ?? null, label);
  }
});

// Found in review: a tool with one account and two lanes on it, one cooling down, was
// ranked before its account was read, so a metered lane between them won.
test('a tool with one account is still read before its places are settled', async () => {
  const facts = { cx: { login: { signedIn: true }, quota: weekEnding(NOW + 2 * DAY) }, m: { login: { signedIn: true } } };
  const pool = [codexLane('x1', 'cx'), makeLane('m', 'm', 'metered'), codexLane('x2', 'cx')];
  const context = { now: NOW, cooldowns: { x1: NOW + HOUR }, spendPolicies: { m: { budget: 10 } } };
  const selected = await selectLaneAsNeeded(pool, context, recordingReader(facts).read, { bySoonestReset: true });
  assert.equal(selected.lane.id, 'x2', 'the account has room on its other lane, so nothing metered is billed');
});

// Found in review: ranking read every account of a tool live, so an account whose usage
// call was failing was asked, and waited on, by every dry-run.
test('ranking looks at what is already known, and reads in full only the lanes the walk reaches', async () => {
  const facts = {
    a: { login: { signedIn: true }, quota: weekEnding(NOW + 5 * DAY) },
    b: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY) },
    failing: { login: { signedIn: true }, quota: { error: 'fetch failed' } },
  };
  const full = recordingReader(facts);
  const peeked = [];
  // What the real look returns: the last good reading. A failure is never cached, so the
  // failing account's look is whatever it last read successfully, here a later reset.
  const cached = { ...facts, failing: { login: { signedIn: true }, quota: weekEnding(NOW + 6 * DAY) } };
  const peekAccount = (id) => { peeked.push(id); return cached[id]; };
  const pool = [makeLane('la', 'a'), makeLane('lf', 'failing'), makeLane('lb', 'b')];
  const selected = await selectLaneAsNeeded(pool, { now: NOW }, full.read, { bySoonestReset: true, peekAccount });
  assert.equal(selected.lane.id, 'lb');
  assert.deepEqual([...peeked].sort(), ['a', 'b', 'failing'], 'every account of the tool is looked at, cheaply');
  assert.deepEqual(full.asked, ['b'], 'only the lane chosen is read in full; the failing account is never asked');
});

// Found in review: the look can be minutes or hours old. When the full reading says the
// account it ranked first cannot run after all, the walk used to step to the next place,
// a metered lane here, while another account of the same tool had room.
test('when the full reading contradicts the look, the rest of the tool is ranked again before moving on', async () => {
  const facts = {
    a: { login: { signedIn: true }, quota: weekEnding(NOW + 5 * DAY) },
    b: { login: { signedIn: true }, quota: weekEnding(NOW + DAY, 100) },
    m: { login: { signedIn: true } },
  };
  const cached = { ...facts, b: { login: { signedIn: true }, quota: weekEnding(NOW + DAY, 80) } };
  const pool = [makeLane('la', 'a'), makeLane('lm', 'm', 'metered'), makeLane('lb', 'b')];
  const full = recordingReader(facts);
  const selected = await selectLaneAsNeeded(pool, { now: NOW, spendPolicies: { lm: { budget: 20 } } }, full.read, { bySoonestReset: true, peekAccount: (id) => cached[id] });
  assert.equal(selected.lane.id, 'la', 'a has room, so the metered lane is not billed');
  assert.deepEqual(full.asked, ['b', 'a']);
});

// Found in review: a look that says an account is out until a time that has passed was
// ranked as unknown, so with no tray running to refresh it the account was passed over by
// every run until the others ran out, though its limit had long lifted.
test('a look whose limit has since lifted is ranked on its week, and the full reading settles it', async () => {
  const sessionWasOut = { windows: [
    { key: 'session', usedPercent: 100, resetsAt: NOW - 2 * HOUR },
    { key: 'week', usedPercent: 40, resetsAt: NOW + 2 * DAY },
  ] };
  const facts = {
    main: { login: { signedIn: true }, quota: weekEnding(NOW + 2 * DAY, 40) },
    second: { login: { signedIn: true }, quota: weekEnding(NOW + 6 * DAY) },
  };
  const cached = { ...facts, main: { login: { signedIn: true }, quota: sessionWasOut } };
  const full = recordingReader(facts);
  const selected = await selectLaneAsNeeded([makeLane('l-main', 'main'), makeLane('l-second', 'second')], { now: NOW }, full.read, { bySoonestReset: true, peekAccount: (id) => cached[id] });
  assert.equal(selected.lane.id, 'l-main');
  assert.deepEqual(full.asked, ['main']);

  const stillOut = { ...facts, main: { login: { signedIn: true }, quota: { windows: [{ key: 'session', usedPercent: 100, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 40, resetsAt: NOW + 2 * DAY }] } } };
  const again = recordingReader(facts);
  const meanwhile = await selectLaneAsNeeded([makeLane('l-main', 'main'), makeLane('l-second', 'second')], { now: NOW }, again.read, { bySoonestReset: true, peekAccount: (id) => stillOut[id] });
  assert.equal(meanwhile.lane.id, 'l-second', 'a limit still in force keeps it out of the ranking');
});

test('run and dry-run take an account under 95% of its week before a fuller one that resets sooner', async () => {
  const facts = {
    full: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY, 98) },
    roomy: { login: { signedIn: true }, quota: weekEnding(NOW + 6 * DAY, 3) },
  };
  const pool = [makeLane('l-full', 'full'), makeLane('l-roomy', 'roomy')];
  const full = recordingReader(facts);
  const selected = await selectLaneAsNeeded(pool, { now: NOW }, full.read, { bySoonestReset: true, peekAccount: (id) => facts[id] });
  assert.equal(selected.lane.id, 'l-roomy');
  assert.deepEqual(full.asked, ['roomy'], 'the full account is not read in full when one under the mark answers');

  // When the look said there was room and the full reading says otherwise, the tool is
  // ranked again on the full reading, and the account under the mark takes the place.
  const looked = { ...facts, full: { login: { signedIn: true }, quota: weekEnding(NOW + 1 * DAY, 60) } };
  const again = recordingReader(facts);
  const reranked = await selectLaneAsNeeded(pool, { now: NOW }, again.read, { bySoonestReset: true, peekAccount: (id) => looked[id] });
  assert.equal(reranked.lane.id, 'l-roomy');
  assert.deepEqual(again.asked, ['full', 'roomy']);
});

test('only registered accounts count towards ranking a tool', () => {
  const lanes = [makeLane('1', 'a'), makeLane('2', 'gone')];
  assert.equal(ranksByReset({ quotaWatch: 'auto', lanes }, 'claude'), true, 'without the registry, every lane counts');
  assert.equal(ranksByReset({ quotaWatch: 'auto', lanes }, 'claude', [{ id: 'a', provider: 'claude' }]), false, 'a lane on an account that is gone can never be picked');
});

// Headroom: how full a window may get before an account stops being somewhere to send new
// work. A different question from `spentEvidence`, which answers whether it works at all.

const usage = (session, week) => ({
  windows: [
    { key: 'session', label: 'Session (5h)', usedPercent: session, resetsAt: null },
    { key: 'week', label: 'Week (all models)', usedPercent: week, resetsAt: null },
  ],
});

test('headroom needs room on every gating window, and the five-hour one counts', () => {
  assert.equal(hasHeadroom(usage(5, 10)), true);
  assert.equal(hasHeadroom(usage(90, 10)), false);   // idle for the week, five-hour nearly gone
  assert.equal(hasHeadroom(usage(5, 95)), false);
  assert.equal(hasHeadroom(usage(86, 91)), true);    // just clear on both windows
});

test('an unreadable or stale account never counts as having room', () => {
  assert.equal(hasHeadroom({ error: 'auth' }), false);
  assert.equal(hasHeadroom({ ...usage(5, 10), stale: true }), false);
  assert.equal(hasHeadroom(undefined), false);
  assert.equal(hasHeadroom({ windows: [{ key: 'extra', label: 'Extra usage', usedPercent: 0 }] }), false);
});

// The dead band. Giving the default up and winning it back are asked different questions,
// so a reading that wobbles either side of one mark cannot move the default back and
// forth: an account lets go at 90/95 and only takes it back once it reads under 87/92.

test('the account holding the default keeps it on a reading that would not win it back', () => {
  assert.equal(hasHeadroom(usage(89, 94), { holdsDefault: true }), true);
  assert.equal(hasHeadroom(usage(89, 94)), false, 'the same reading is not enough to take the default off anyone');
});

test('a reading inside the band moves nothing, in either direction', () => {
  for (const session of [87, 88, 89]) {
    assert.equal(hasHeadroom(usage(session, 10), { holdsDefault: true }), true, `keeps the default at ${session}%`);
    assert.equal(hasHeadroom(usage(session, 10)), false, `cannot take the default at ${session}%`);
  }
});

test('an account that has dropped clear of the band is somewhere to send the default again', () => {
  assert.equal(hasHeadroom(usage(86, 10)), true);
  assert.equal(hasHeadroom(usage(10, 91)), true);
});

test('the band has the same shape on the weekly window', () => {
  assert.equal(hasHeadroom(usage(10, 93), { holdsDefault: true }), true);
  assert.equal(hasHeadroom(usage(10, 93)), false);
  assert.equal(hasHeadroom(usage(10, 95), { holdsDefault: true }), false, 'holding it does not survive the leave mark');
});

test('holding the default does not make an unreadable account readable', () => {
  assert.equal(hasHeadroom({ error: 'auth' }, { holdsDefault: true }), false);
  assert.equal(hasHeadroom({ ...usage(5, 10), stale: true }, { holdsDefault: true }), false);
});

test('running out is the same line read from the other side, and says nothing about the unreadable', () => {
  assert.equal(isRunningOut(usage(90, 10)), true);
  assert.equal(isRunningOut(usage(5, 10)), false);
  assert.equal(isRunningOut({ error: 'auth' }), null);
  assert.equal(isRunningOut({ ...usage(100, 100), stale: true }), null);
});

test('the mark for leaving did not move when the one for coming back was added', () => {
  assert.equal(isRunningOut(usage(90, 10)), true);
  assert.equal(isRunningOut(usage(89, 10)), false, 'the band is about coming back, not about leaving');
  assert.equal(isRunningOut(usage(10, 95)), true);
  assert.equal(isRunningOut(usage(10, 94)), false);
});

test('the fullest window is what ranking compares', () => {
  assert.equal(tightestWindow(usage(88, 10)), 88);
  assert.equal(tightestWindow(usage(5, 40)), 40);
  assert.equal(tightestWindow({ error: 'auth' }), null);
});

test('running low is not the same as being out: a lane at 95% is still usable for a run', () => {
  assert.equal(spentEvidence(usage(95, 20), NOW).state, 'clear');
  assert.equal(isRunningOut(usage(95, 20)), true);
});

// ---- Quota about to be forfeited at the weekly turnover ----

const expiringUsage = (session, week, weekReset) => ({
  windows: [
    { key: 'session', label: 'Session (5h)', usedPercent: session, resetsAt: null },
    { key: 'week', label: 'Week (all models)', usedPercent: week, resetsAt: weekReset },
  ],
});

test('a week ending within the horizon with room to spare is about to forfeit quota', () => {
  assert.equal(expiringWeek(expiringUsage(12, 67, NOW + 6 * HOUR), NOW), NOW + 6 * HOUR);
  assert.equal(expiringWeek(expiringUsage(12, 67, NOW + SPEND_DOWN_HORIZON_MS), NOW), NOW + SPEND_DOWN_HORIZON_MS, 'the boundary is inclusive');
});

test('a week ending beyond the horizon is not about to forfeit anything', () => {
  assert.equal(expiringWeek(expiringUsage(12, 67, NOW + SPEND_DOWN_HORIZON_MS + 1), NOW), null);
});

test('a turnover in the past describes a week that already ended', () => {
  assert.equal(expiringWeek(expiringUsage(12, 67, NOW - 1000), NOW), null);
  assert.equal(expiringWeek(expiringUsage(12, 67, NOW), NOW), null);
});

test('no headroom means nothing left to spend, whichever window is the tight one', () => {
  assert.equal(expiringWeek(expiringUsage(95, 67, NOW + 6 * HOUR), NOW), null, 'the five-hour window is full');
  assert.equal(expiringWeek(expiringUsage(12, 96, NOW + 6 * HOUR), NOW), null, 'the week itself is full');
});

// The account already parked here by an earlier spend-down has to keep counting as
// expiring while it sits in the band, or the default would leave mid-window for a lane
// further up the order and the detour would undo itself early.
test('an expiring account holding the default is judged on keeping it, not on winning it', () => {
  const parked = expiringUsage(89, 67, NOW + 6 * HOUR);
  assert.equal(expiringWeek(parked, NOW, { holdsDefault: true }), NOW + 6 * HOUR);
  assert.equal(expiringWeek(parked, NOW), null, 'the same reading is not enough to send the default somewhere new');
});

test('unused quota cannot be claimed about a meter that was not read', () => {
  assert.equal(expiringWeek({ windows: [
    { key: 'session', label: 'Session (5h)', usedPercent: 12, resetsAt: null },
    { key: 'week', label: 'Week (all models)', usedPercent: null, resetsAt: NOW + 6 * HOUR },
  ] }, NOW), null);
  assert.equal(expiringWeek(usage(12, 67), NOW), null, 'no turnover time, no claim');
  assert.equal(expiringWeek({ error: 'auth' }, NOW), null);
  assert.equal(expiringWeek({ ...expiringUsage(12, 67, NOW + 6 * HOUR), stale: true }, NOW), null);
  assert.equal(expiringWeek(undefined, NOW), null);
});

// Antigravity's reader keys its windows by model group, not session and week. With no
// window found by those two keys, every Antigravity reading had no room at a few percent,
// and its switching list row said "Nearly at limit" while the Usage Monitor showed 5%.
test('an Antigravity reading is judged on its own five-hour and weekly windows, as the readers shape them', async () => {
  const { parseAntigravityUsage, parseAntigravityTsvUsage } = await import('../core/quota.js');
  const { tooFullForDefault } = await import('../core/lanes.js');
  const groups = (gemini5h, geminiWeek, other5h, otherWeek) => JSON.stringify({
    groups: [
      { name: 'Gemini', buckets: [{ name: '5-hour', window: '5h', used_percent: gemini5h }, { name: 'Weekly', window: 'weekly', used_percent: geminiWeek }] },
      { name: 'Claude & GPT', buckets: [{ name: '5-hour', window: '5h', used_percent: other5h }, { name: 'Weekly', window: 'weekly', used_percent: otherWeek }] },
    ],
  });
  const reading = (raw) => ({ windows: parseAntigravityUsage(raw), source: 'cli' });
  const light = reading(groups(5, 10, 3, 8));
  assert.equal(hasHeadroom(light), true);
  assert.equal(tooFullForDefault(light), false);
  assert.equal(isRunningOut(light), false);
  assert.equal(tightestWindow(light), 10);
  // One window near its mark: the five-hour mark for a five-hour window, the weekly for a week.
  assert.equal(hasHeadroom(reading(groups(5, 10, 88, 8))), false, 'a five-hour window past 87');
  assert.equal(isRunningOut(reading(groups(5, 10, 88, 8))), false, 'but not yet at 90');
  assert.equal(isRunningOut(reading(groups(5, 10, 91, 8))), true);
  assert.equal(hasHeadroom(reading(groups(5, 90, 3, 8))), true, 'a week at 90 is under the weekly mark');
  assert.equal(hasHeadroom(reading(groups(5, 93, 3, 8))), false);
  // The text table the tool falls back to, and the vendor's own bucket ids, read the same.
  const tsv = { windows: parseAntigravityTsvUsage('Bucket\tUsed\tReset\nGemini 5h\t20%\t\nClaude Week\t45%\t'), source: 'cli' };
  assert.equal(hasHeadroom(tsv), true);
  assert.equal(tightestWindow(tsv), 45);
  const ids = { windows: [{ key: 'b-1', label: 'Gemini (five-hour)', usedPercent: 96 }, { key: 'b-2', label: 'Gemini (week)', usedPercent: 4 }] };
  assert.equal(isRunningOut(ids), true, 'found by its label when its key is the vendor\'s id');
});

test('a reading with five-hour or weekly keys keeps to those two, and a window of unstated length never counts', () => {
  // Claude Code's per-model weeks never stop an account working, so a reading that has the
  // two keys is judged on those alone, as before.
  assert.equal(hasHeadroom({ windows: [{ key: 'session', usedPercent: 4 }, { key: 'week', usedPercent: 10 }, { key: 'week_opus', usedPercent: 99 }] }), true);
  assert.equal(hasHeadroom({ windows: [{ key: 'week_opus', usedPercent: 10, label: 'Week (Opus)' }] }), false, 'a per-model week alone vouches for nothing');
  // Codex files a window whose length its vendor did not state as "usage", so no rule reads it.
  assert.equal(hasHeadroom({ windows: [{ key: 'usage', label: 'Usage', usedPercent: 10 }] }), false);
  assert.equal(isRunningOut({ windows: [{ key: 'usage', label: 'Usage', usedPercent: 99 }] }), null);
  // Credits have no percentage and count for nothing.
  assert.equal(tightestWindow({ windows: [{ key: 'credits', label: 'Credits', usedPercent: null, valueLabel: '100' }, { key: 'gemini-5h-', label: 'Gemini (five-hour)', usedPercent: 7 }] }), 7);
});
