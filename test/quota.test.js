import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import { toEpochMs, mapUsage, readAccessToken, fetchClaudeQuota, accountQuota, inheritResetTimes, heldReadingIsNewer, toExactPercent, fractionToPercent, codexWindowLabel, mapCodexRateLimits, codexSessionQuota, codexAccountQuota, codexLiveRateLimits, fetchCodexQuota, readCodexAuth, providerQuota, parseAntigravityUsage, parseAntigravityTsvUsage, parseAntigravityCredits, fetchAntigravityQuota } from '../core/quota.js';

// A window's turnover time is schedule knowledge, not a meter level: once read, it
// stays true until that instant passes, however many later readings fail to restate
// it. Clocks are carried, never percentages, and only clocks still in the future.

const ORG = 'org-1';
const previousFor = (windows, organizationUuid = ORG) => ({ windows, organizationUuid });

test('inheritResetTimes fills a missing turnover from the previous reading, per window', () => {
  const NOW = 1_000_000;
  const previous = previousFor([
    { key: 'session', usedPercent: 40, resetsAt: NOW + 1_000 },
    { key: 'week', usedPercent: 60, resetsAt: NOW + 9_000 },
  ]);
  const fresh = { windows: [
    { key: 'session', usedPercent: 45, resetsAt: null },
    { key: 'week', usedPercent: 62, resetsAt: null },
  ], source: 'desktop', organizationUuid: ORG };
  const merged = inheritResetTimes(fresh, previous, NOW);
  assert.equal(merged.windows[0].resetsAt, NOW + 1_000);
  assert.equal(merged.windows[1].resetsAt, NOW + 9_000);
  assert.equal(merged.windows[0].usedPercent, 45, 'percentages stay the fresh reading\'s own');
  assert.equal(merged.source, 'desktop', 'everything but the clocks is untouched');
});

test('inheritResetTimes never overwrites a turnover the fresh reading states itself', () => {
  const NOW = 1_000_000;
  const previous = previousFor([{ key: 'week', usedPercent: 60, resetsAt: NOW + 9_000 }]);
  const fresh = { windows: [{ key: 'week', usedPercent: 62, resetsAt: NOW + 8_000 }], organizationUuid: ORG };
  assert.equal(inheritResetTimes(fresh, previous, NOW).windows[0].resetsAt, NOW + 8_000);
});

test('inheritResetTimes drops a turnover that has already passed', () => {
  const NOW = 1_000_000;
  const previous = previousFor([{ key: 'week', usedPercent: 60, resetsAt: NOW - 1 }]);
  const fresh = { windows: [{ key: 'week', usedPercent: 2, resetsAt: null }], organizationUuid: ORG };
  assert.equal(inheritResetTimes(fresh, previous, NOW).windows[0].resetsAt, null,
    'a passed turnover says nothing about the window that replaced it');
});

// A schedule belongs to a subscription. Carrying one across a re-login would stamp the
// old account's turnover onto the new account's percentages, and because the merged
// reading is stored and re-inherited, the graft would outlive the mistake.
test('inheritResetTimes refuses to carry a schedule across a change of account', () => {
  const NOW = 1_000_000;
  const previous = previousFor([{ key: 'week', usedPercent: 60, resetsAt: NOW + 9_000 }], 'org-A');
  const fresh = { windows: [{ key: 'week', usedPercent: 5, resetsAt: null }], organizationUuid: 'org-B' };
  assert.equal(inheritResetTimes(fresh, previous, NOW).windows[0].resetsAt, null);
});

test('inheritResetTimes refuses when either side cannot name its account', () => {
  const NOW = 1_000_000;
  const windows = [{ key: 'week', usedPercent: 5, resetsAt: null }];
  const known = previousFor([{ key: 'week', usedPercent: 60, resetsAt: NOW + 9_000 }]);
  assert.equal(inheritResetTimes({ windows }, known, NOW).windows[0].resetsAt, null,
    'an account we cannot name is one we cannot prove is the same one');
  assert.equal(inheritResetTimes({ windows, organizationUuid: ORG }, { windows: known.windows }, NOW).windows[0].resetsAt, null);
});

test('inheritResetTimes passes errors and shapeless readings through untouched', () => {
  const previous = previousFor([{ key: 'week', usedPercent: 60, resetsAt: 2_000_000 }]);
  const failed = { error: 'rate-limited' };
  assert.equal(inheritResetTimes(failed, previous, 1_000_000), failed);
  const fresh = { windows: [{ key: 'week', usedPercent: 2, resetsAt: null }], organizationUuid: ORG };
  assert.equal(inheritResetTimes(fresh, null, 1_000_000), fresh);
  assert.equal(inheritResetTimes(fresh, { error: 'unavailable' }, 1_000_000), fresh);
  assert.equal(inheritResetTimes(null, previous, 1_000_000), null);
});

// A clock belongs to one window. The case from 2026-09-14: Claude Desktop's last sample
// of an account was taken the evening before its weekly reset, a live reading taken
// after the reset knew the next turnover, and the sample was handed that turnover, so
// the week that had just ended was shown as the one now running.
test('inheritResetTimes gives no clock to a sample taken before that window opened', () => {
  const NOW = Date.parse('2026-09-14T12:30:00Z');
  const previous = previousFor([
    { key: 'session', usedPercent: 3, resetsAt: Date.parse('2026-09-14T15:20:00Z') },
    { key: 'week', usedPercent: 0, resetsAt: Date.parse('2026-09-21T07:00:00Z') },
  ]);
  const lastWeek = {
    windows: [
      { key: 'session', usedPercent: 2, resetsAt: null },
      { key: 'week', usedPercent: 94, resetsAt: null },
    ],
    source: 'desktop',
    sampledAt: Date.parse('2026-09-13T21:42:00Z'),
    organizationUuid: ORG,
  };
  const merged = inheritResetTimes(lastWeek, previous, NOW);
  assert.equal(merged.windows.find((w) => w.key === 'week').resetsAt, null, 'the week it describes ended at the reset');
  assert.equal(merged.windows.find((w) => w.key === 'session').resetsAt, null, 'and so did its five-hour window');
});

test('inheritResetTimes still carries a clock onto a sample taken inside that window', () => {
  const NOW = Date.parse('2026-09-14T12:30:00Z');
  const weekReset = Date.parse('2026-09-21T07:00:00Z');
  const previous = previousFor([{ key: 'week', usedPercent: 10, resetsAt: weekReset }]);
  const thisWeek = {
    windows: [{ key: 'week', usedPercent: 12, resetsAt: null }],
    source: 'desktop',
    sampledAt: Date.parse('2026-09-14T07:00:01Z'),
    organizationUuid: ORG,
  };
  assert.equal(inheritResetTimes(thisWeek, previous, NOW).windows[0].resetsAt, weekReset);
});

test('inheritResetTimes gives no clock to a sample whose window length it does not know', () => {
  const NOW = 1_000_000;
  const previous = previousFor([{ key: 'monthly', usedPercent: 10, resetsAt: NOW + 9_000 }]);
  const fresh = { windows: [{ key: 'monthly', usedPercent: 12, resetsAt: null }], sampledAt: NOW - 1_000, organizationUuid: ORG };
  assert.equal(inheritResetTimes(fresh, previous, NOW).windows[0].resetsAt, null,
    'without the length there is no telling whether the sample is inside the window');
});

// A fallback snapshot is what could be read once the live check failed, which is not the
// same as the newest thing known. The case from 2026-09-14: a live reading of 0% of the
// week, then one rate-limited check, and the card showed Claude Desktop's sample from
// the night before in its place, at 94%.
test('heldReadingIsNewer keeps a live reading over an older snapshot of the same account', () => {
  const held = { windows: [{ key: 'week', usedPercent: 0 }], source: 'token', organizationUuid: ORG };
  const snapshot = {
    windows: [{ key: 'week', usedPercent: 94 }],
    source: 'desktop',
    sampledAt: Date.parse('2026-09-13T21:42:00Z'),
    organizationUuid: ORG,
    fallbackReason: 'rate-limited',
  };
  assert.equal(heldReadingIsNewer(snapshot, held, Date.parse('2026-09-14T12:25:00Z')), true);
});

test('heldReadingIsNewer lets a snapshot taken after the held reading replace it', () => {
  const held = { windows: [{ key: 'week', usedPercent: 10 }], source: 'token', organizationUuid: ORG };
  const snapshot = { windows: [{ key: 'week', usedPercent: 12 }], source: 'desktop', sampledAt: 2_000, organizationUuid: ORG };
  assert.equal(heldReadingIsNewer(snapshot, held, 1_000), false);
  assert.equal(heldReadingIsNewer(snapshot, held, 2_000), false, 'a tie goes to the fresh snapshot, as it always did');
});

test('heldReadingIsNewer never holds back a live answer, and a failure is not its question', () => {
  const held = { windows: [{ key: 'week', usedPercent: 10 }], source: 'token', organizationUuid: ORG };
  const live = { windows: [{ key: 'week', usedPercent: 12 }], source: 'token', organizationUuid: ORG };
  assert.equal(heldReadingIsNewer(live, held, 5_000), false);
  assert.equal(heldReadingIsNewer({ error: 'rate-limited' }, held, 5_000), false);
  assert.equal(heldReadingIsNewer(null, held, 5_000), false);
});

test('heldReadingIsNewer compares only figures that belong to the same account', () => {
  const snapshot = { windows: [{ key: 'week', usedPercent: 94 }], source: 'desktop', sampledAt: 1_000, organizationUuid: 'org-B' };
  const held = { windows: [{ key: 'week', usedPercent: 0 }], source: 'token', organizationUuid: 'org-A' };
  assert.equal(heldReadingIsNewer(snapshot, held, 5_000), false, 'another subscription\'s figures are not newer, only different');
  assert.equal(heldReadingIsNewer(snapshot, { ...held, organizationUuid: undefined }, 5_000), false, 'an unnamed side cannot be matched');
  // Codex names no account on either side: both readings came from the account's own folder.
  const codexHeld = { windows: [{ key: 'week', usedPercent: 21 }], source: 'token' };
  const codexLog = { windows: [{ key: 'week', usedPercent: 40 }], source: 'session-log', sampledAt: 1_000 };
  assert.equal(heldReadingIsNewer(codexLog, codexHeld, 5_000), true);
});

test('heldReadingIsNewer dates a held snapshot by its sample, and gives up when a time is missing', () => {
  const older = { windows: [{ key: 'week', usedPercent: 94 }], source: 'desktop', sampledAt: 2_000, organizationUuid: ORG };
  const heldSnapshot = { windows: [{ key: 'week', usedPercent: 10 }], source: 'desktop', sampledAt: 3_000, organizationUuid: ORG };
  assert.equal(heldReadingIsNewer(older, heldSnapshot, 1_000), true, 'when it was sampled, not when it was read');
  const held = { windows: [{ key: 'week', usedPercent: 0 }], source: 'token', organizationUuid: ORG };
  assert.equal(heldReadingIsNewer(older, held, null), false, 'a held reading of unknown age cannot be shown to be newer');
  assert.equal(heldReadingIsNewer({ ...older, sampledAt: null }, held, 5_000), false, 'nor an undated snapshot to be older');
  assert.equal(heldReadingIsNewer(older, null, 5_000), false);
  assert.equal(heldReadingIsNewer(older, { error: 'unavailable' }, 5_000), false);
});

test('toExactPercent reads every value as a percent, clamps, and passes null through', () => {
  assert.equal(toExactPercent(34), 34);
  assert.equal(toExactPercent(62), 62);
  assert.equal(toExactPercent(1), 1);      // one percent, never a full fraction
  assert.equal(toExactPercent(0.4), 0);
  assert.equal(toExactPercent(140), 100);
  assert.equal(toExactPercent(-5), 0);
  assert.equal(toExactPercent(null), null);
  assert.equal(toExactPercent('nan'), null);
});

test('fractionToPercent converts a genuine 0-1 ratio', () => {
  assert.equal(fractionToPercent(0.248), 25);
  assert.equal(fractionToPercent(1), 100);
  assert.equal(fractionToPercent(null), null);
});

test('toEpochMs handles seconds, ms, and ISO strings', () => {
  assert.equal(toEpochMs(1766000000), 1766000000000);
  assert.equal(toEpochMs(1766000000000), 1766000000000);
  assert.equal(toEpochMs('2026-08-17T12:00:00Z'), Date.parse('2026-08-17T12:00:00Z'));
  assert.equal(toEpochMs('garbage'), null);
  assert.equal(toEpochMs(null), null);
});

test('mapUsage maps the named windows and reports extra usage in dollars from cents', () => {
  const windows = mapUsage({
    five_hour: { utilization: 34, resets_at: 1766000000 },
    seven_day: { utilization: 62, resets_at: '2026-08-20T09:00:00Z' },
    seven_day_opus: { utilization: 91 },
    extra_usage: { is_enabled: true, used_credits: 1240, monthly_limit: 5000 },
  });
  const byKey = Object.fromEntries(windows.map((w) => [w.key, w]));
  assert.equal(byKey.session.usedPercent, 34);
  assert.equal(byKey.session.resetsAt, 1766000000000);
  assert.equal(byKey.week.usedPercent, 62);
  assert.equal(byKey.week_opus.usedPercent, 91);
  assert.equal(byKey.extra.valueLabel, '$12.40 / $50.00');
  assert.equal(byKey.extra.usedPercent, 25);
});

// The shape of a real 2026-08-21 reply from an account that had used 2% and 1%.
// Reading either as a 0-1 fraction reported "limit reached" for a nearly unused
// subscription, and with the quota watch on auto that switched the machine default.
test('mapUsage reads one percent as one percent, from the limits array', () => {
  const windows = mapUsage({
    five_hour: { utilization: 2.0, resets_at: '2026-08-21T18:30:00Z' },
    seven_day: { utilization: 1.0, resets_at: '2026-08-28T01:00:00Z' },
    limits: [
      { kind: 'session', percent: 2, resets_at: '2026-08-21T18:30:00Z', scope: null },
      { kind: 'weekly_all', percent: 1, resets_at: '2026-08-28T01:00:00Z', scope: null },
      { kind: 'weekly_scoped', percent: 0, resets_at: null, scope: { model: { id: null, display_name: 'Fable' } } },
    ],
    extra_usage: { is_enabled: false },
  });
  const byKey = Object.fromEntries(windows.map((w) => [w.key, w]));
  assert.equal(byKey.session.usedPercent, 2);
  assert.equal(byKey.session.resetsAt, Date.parse('2026-08-21T18:30:00Z'));
  assert.equal(byKey.week.usedPercent, 1);
  assert.equal(byKey.week.label, 'Week (all models)');
  assert.equal(byKey.week_fable.usedPercent, 0);
  assert.equal(byKey.week_fable.label, 'Week (Fable)');
  assert.equal(byKey.extra.valueLabel, 'Not enabled');
});

test('mapUsage keeps an unfamiliar limit without letting it take a known key', () => {
  const windows = mapUsage({
    limits: [
      { kind: 'weekly_all', percent: 3 },
      { kind: 'monthly_experiment', percent: 7 },
      { kind: 'weekly_all', percent: 9 },
    ],
  });
  assert.deepEqual(windows.map((w) => [w.key, w.label, w.usedPercent]), [
    ['week', 'Week (all models)', 3],
    ['monthly_experiment', 'Monthly experiment', 7],
    ['week2', 'Week (all models)', 9],
  ]);
});

test('mapUsage ignores a limit that carries no reading', () => {
  const windows = mapUsage({ limits: [{ kind: 'session', percent: null }, { kind: 'weekly_all', percent: 4 }] });
  assert.deepEqual(windows.map((w) => w.key), ['week']);
});

test('mapUsage reports disabled extra usage without inventing numbers', () => {
  const windows = mapUsage({ extra_usage: { is_enabled: false } });
  assert.equal(windows[0].valueLabel, 'Not enabled');
  assert.equal(windows[0].usedPercent, null);
});

test('mapUsage of an empty body is empty, not fabricated', () => {
  assert.deepEqual(mapUsage({}), []);
});

test('readAccessToken reads the vendor credential file and tolerates absence', () => {
  const dir = tempDir('sb-q-');
  assert.equal(readAccessToken(dir), null);
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'tok-123' } }));
  assert.equal(readAccessToken(dir), 'tok-123');
  fs.writeFileSync(path.join(dir, '.credentials.json'), 'not json');
  assert.equal(readAccessToken(dir), null);
});

test('fetchClaudeQuota sends the bearer token and beta header', async () => {
  let seen = null;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => ({ five_hour: { utilization: 10 } }) };
  };
  const windows = await fetchClaudeQuota('tok-abc', fakeFetch);
  assert.equal(windows[0].usedPercent, 10);
  assert.match(seen.url, /oauth\/usage/);
  assert.equal(seen.init.headers.authorization, 'Bearer tok-abc');
  assert.equal(seen.init.headers['anthropic-beta'], 'oauth-2025-04-20');
});

test('accountQuota reports unknowns instead of guessing, and names auth failures', async () => {
  const dir = tempDir('sb-q2-');
  assert.deepEqual(await accountQuota(dir), { error: 'no-credentials' });
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  const failWith = (status) => async () => ({ ok: false, status, json: async () => ({}) });
  assert.deepEqual(await accountQuota(dir, failWith(500)), { error: 'unavailable' });
  assert.deepEqual(await accountQuota(dir, failWith(401)), { error: 'auth' });
  assert.deepEqual(await accountQuota(dir, failWith(403)), { error: 'auth' });
  assert.deepEqual(await accountQuota(dir, failWith(429)), { error: 'rate-limited' });
});

// Presenting an expired token earns a guaranteed 401, and the endpoint answers
// repeated bad credentials with hour-long lockouts that then read as "rate-limited".
// The expiry is in the credentials file, so the call must never be made.
test('accountQuota reports auth locally instead of presenting a token the file says has expired', async () => {
  const dir = tempDir('sb-q3-');
  const cred = (expiresAt) => fs.writeFileSync(
    path.join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 't', expiresAt } }),
  );
  let calls = 0;
  const spyFetch = async () => { calls += 1; return { ok: true, json: async () => ({ five_hour: { utilization: 5 } }) }; };

  cred(1_000);
  assert.deepEqual(await accountQuota(dir, spyFetch, null, 2_000, null, false), { error: 'auth' });
  assert.equal(calls, 0);

  // A future expiry is presented normally.
  cred(9_000);
  const live = await accountQuota(dir, spyFetch, null, 2_000, null, false);
  assert.equal(live.source, 'token');
  assert.equal(calls, 1);

  // No expiry recorded means unknown, which is still worth one request, not a guess.
  fs.writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't' } }));
  assert.equal((await accountQuota(dir, spyFetch, null, 2_000, null, false)).source, 'token');
  assert.equal(calls, 2);
});

/* Codex: a live endpoint when the sign-in allows it, the account's own session logs when it does not. */

function codexHome(days = [['2026', '08', '19']]) {
  const dir = tempDir('sb-codex-');
  for (const [y, m, d] of days) fs.mkdirSync(path.join(dir, 'sessions', y, m, d), { recursive: true });
  return dir;
}

function writeSession(home, [y, m, d], name, lines) {
  const file = path.join(home, 'sessions', y, m, d, name);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
}

function tokenCount(limits, timestamp) {
  return { timestamp, type: 'event_msg', payload: { type: 'token_count', info: {}, rate_limits: limits } };
}

const LIMITS = {
  limit_id: 'codex',
  primary: { used_percent: 6.0, window_minutes: 10080, resets_at: 1787400916 },
  secondary: { used_percent: 41.5, window_minutes: 300, resets_at: 1787200000 },
  credits: { has_credits: false, unlimited: false, balance: '0' },
  plan_type: 'plus',
};

test('toExactPercent reads a percent as a percent: 6.0 is six, never six hundred', () => {
  assert.equal(toExactPercent(6.0), 6);
  assert.equal(toExactPercent(0.6), 1);   // rounds, never rescaled to 60
  assert.equal(toExactPercent(0), 0);
  assert.equal(toExactPercent(120), 100);
  assert.equal(toExactPercent(null), null);
});

test('codexWindowLabel names the windows the vendor actually uses', () => {
  assert.equal(codexWindowLabel(300), 'Five-hour');
  assert.equal(codexWindowLabel(10080), 'Week');
  // In whole words, never the short forms 30m, 2h or 1d.
  assert.equal(codexWindowLabel(30), 'Last 30 minutes');
  assert.equal(codexWindowLabel(1), 'Last 1 minute');
  assert.equal(codexWindowLabel(120), 'Last 2 hours');
  assert.equal(codexWindowLabel(1440), 'Last 1 day');
  assert.equal(codexWindowLabel(4320), 'Last 3 days');
  assert.equal(codexWindowLabel(null), 'Usage');
});

test('mapCodexRateLimits keeps window keys unique and hides credits nobody has', () => {
  const windows = mapCodexRateLimits(LIMITS);
  assert.deepEqual(windows.map((w) => [w.key, w.label, w.usedPercent]), [
    ['week', 'Week', 6],
    ['session', 'Five-hour', 42],
  ]);
  assert.equal(windows[0].resetsAt, 1787400916000);
  assert.equal(windows.some((w) => w.key === 'credits'), false);

  const withCredits = mapCodexRateLimits({ ...LIMITS, credits: { has_credits: true, unlimited: false, balance: '12.50' } });
  assert.equal(withCredits.at(-1).valueLabel, '12.50');

  // Two windows of the same size must not collide onto one key.
  const twoWeeks = mapCodexRateLimits({
    primary: { used_percent: 1, window_minutes: 10080 },
    secondary: { used_percent: 2, window_minutes: 10080 },
  });
  assert.deepEqual(twoWeeks.map((w) => w.key), ['week', 'week2']);
  assert.deepEqual(mapCodexRateLimits(null), []);
});

test('codexSessionQuota reads the newest session log and stamps when it was sampled', () => {
  const home = codexHome([['2026', '08', '18'], ['2026', '08', '19']]);
  writeSession(home, ['2026', '08', '18'], 'rollout-2026-08-18T09-00-00-old.jsonl', [
    tokenCount({ ...LIMITS, primary: { used_percent: 1, window_minutes: 10080 } }, '2026-08-18T09:00:00.000Z'),
  ]);
  writeSession(home, ['2026', '08', '19'], 'rollout-2026-08-19T20-56-32-new.jsonl', [
    { timestamp: '2026-08-19T20:56:32.000Z', type: 'response_item', payload: { type: 'message' } },
    tokenCount(LIMITS, '2026-08-19T21:03:24.593Z'),
  ]);

  const now = Date.parse('2026-08-19T22:00:00.000Z');
  const q = codexSessionQuota(home, now);
  assert.equal(q.error, undefined);
  assert.equal(q.source, 'session-log');
  assert.equal(q.plan, 'plus');
  assert.equal(q.sampledAt, Date.parse('2026-08-19T21:03:24.593Z'));
  assert.equal(q.stale, false);
  assert.equal(q.windows[0].usedPercent, 6);

  // The same snapshot read a week later is the same numbers, honestly labelled old.
  assert.equal(codexSessionQuota(home, now + 3 * 24 * 60 * 60 * 1000).stale, true);
});

test('codexSessionQuota falls back to an older log, and says so when there is none', () => {
  const home = codexHome([['2026', '08', '18'], ['2026', '08', '19']]);
  writeSession(home, ['2026', '08', '18'], 'rollout-a.jsonl', [tokenCount(LIMITS, '2026-08-18T09:00:00.000Z')]);
  // A newer session that never got a rate-limit reply (a run that failed early).
  writeSession(home, ['2026', '08', '19'], 'rollout-b.jsonl', [{ timestamp: '2026-08-19T09:00:00.000Z', type: 'session_meta' }]);
  assert.equal(codexSessionQuota(home).sampledAt, Date.parse('2026-08-18T09:00:00.000Z'));

  assert.deepEqual(codexSessionQuota(codexHome([])), { error: 'no-usage-data' });
  assert.deepEqual(codexSessionQuota(tempDir('sb-empty-')), { error: 'no-usage-data' });
});

test('a truncated or oversized line is skipped, never half-parsed into a number', () => {
  const home = codexHome();
  const file = path.join(home, 'sessions', '2026', '08', '19', 'rollout-c.jsonl');
  fs.writeFileSync(file, [
    JSON.stringify(tokenCount(LIMITS, '2026-08-19T10:00:00.000Z')),
    '{"timestamp":"2026-08-19T11:00:00.000Z","payload":{"rate_limits":{"primary":{"used_perc',
  ].join('\n') + '\n');
  const q = codexSessionQuota(home);
  assert.equal(q.sampledAt, Date.parse('2026-08-19T10:00:00.000Z'));
});

test('providerQuota routes by tool and refuses to invent one for the rest', async () => {
  const home = codexHome();
  writeSession(home, ['2026', '08', '19'], 'rollout-d.jsonl', [tokenCount(LIMITS, '2026-08-19T10:00:00.000Z')]);
  assert.equal((await providerQuota('codex', home)).source, 'session-log');
  assert.deepEqual(await providerQuota('gemini', home), { error: 'unsupported' });
  assert.deepEqual(await providerQuota('claude', tempDir('sb-c-')), { error: 'no-credentials' });
});

/* The live source: the same account's ChatGPT sign-in, asked directly. */

const LIVE = {
  plan_type: 'plus',
  rate_limit: {
    primary_window: { used_percent: 75, limit_window_seconds: 604800, reset_at: 1788123384 },
    secondary_window: null,
  },
  credits: { has_credits: false, unlimited: false, balance: '0' },
};

function codexHomeWithAuth(tokens) {
  const dir = codexHome([]);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens }));
  return dir;
}

test('readCodexAuth reads the vendor credential file and tolerates absence', () => {
  const dir = tempDir('sb-cx-');
  assert.equal(readCodexAuth(dir), null);
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'tok-1', account_id: 'acct-9' } }));
  assert.deepEqual(readCodexAuth(dir), { token: 'tok-1', accountId: 'acct-9' });
  // An API-key sign-in has no ChatGPT subscription behind it, so there is nothing to ask.
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ tokens: { account_id: 'acct-9' } }));
  assert.equal(readCodexAuth(dir), null);
  fs.writeFileSync(path.join(dir, 'auth.json'), 'not json');
  assert.equal(readCodexAuth(dir), null);
});

test('codexLiveRateLimits states the same windows as a session log, in the log\'s units', () => {
  const limits = codexLiveRateLimits(LIVE);
  assert.equal(limits.primary.window_minutes, 10080);
  assert.equal(limits.primary.used_percent, 75);
  assert.equal(limits.primary.resets_at, 1788123384);
  assert.equal(limits.secondary, null);
  assert.equal(limits.plan_type, 'plus');

  const windows = mapCodexRateLimits(limits);
  assert.deepEqual(windows.map((w) => [w.key, w.label, w.usedPercent]), [['week', 'Week', 75]]);
  assert.equal(windows[0].resetsAt, 1788123384000);
  assert.deepEqual(codexLiveRateLimits({}), { primary: null, secondary: null, credits: null, plan_type: null });
});

test('a window whose length the vendor did not state is not filed as a week', () => {
  const windows = mapCodexRateLimits({ primary: { used_percent: 12, window_minutes: null } });
  assert.deepEqual(windows.map((w) => [w.key, w.label]), [['usage', 'Usage']]);
});

test('fetchCodexQuota sends the bearer token and the account it belongs to', async () => {
  let seen = null;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    return { ok: true, json: async () => LIVE };
  };
  const live = await fetchCodexQuota({ token: 'tok-abc', accountId: 'acct-9' }, fakeFetch);
  assert.equal(live.plan, 'plus');
  assert.equal(live.windows[0].usedPercent, 75);
  assert.match(seen.url, /wham\/usage/);
  assert.equal(seen.init.headers.authorization, 'Bearer tok-abc');
  assert.equal(seen.init.headers['chatgpt-account-id'], 'acct-9');

  // A reply we cannot read is a failure, never an empty card presented as a reading.
  await assert.rejects(fetchCodexQuota({ token: 't' }, async () => ({ ok: true, json: async () => ({}) })));
});

test('codexAccountQuota prefers the live reading over the snapshot', async () => {
  const home = codexHomeWithAuth({ access_token: 'tok-1', account_id: 'acct-9' });
  fs.mkdirSync(path.join(home, 'sessions', '2026', '08', '19'), { recursive: true });
  writeSession(home, ['2026', '08', '19'], 'rollout-live.jsonl', [tokenCount(LIMITS, '2026-08-19T10:00:00.000Z')]);

  const q = await codexAccountQuota(home, async () => ({ ok: true, json: async () => LIVE }));
  assert.equal(q.source, 'token');
  assert.equal(q.vendor, 'OpenAI');
  assert.equal(q.plan, 'plus');
  assert.equal(q.windows[0].usedPercent, 75);
  assert.equal(q.sampledAt, undefined);
});

test('a refused live reading keeps the snapshot and says why it is standing in', async () => {
  const home = codexHomeWithAuth({ access_token: 'stale-token' });
  fs.mkdirSync(path.join(home, 'sessions', '2026', '08', '19'), { recursive: true });
  writeSession(home, ['2026', '08', '19'], 'rollout-old.jsonl', [tokenCount(LIMITS, '2026-08-19T10:00:00.000Z')]);
  const failWith = (status) => async () => ({ ok: false, status, json: async () => ({}) });

  const stale = await codexAccountQuota(home, failWith(401));
  assert.equal(stale.source, 'session-log');
  assert.equal(stale.fallbackReason, 'auth');
  assert.equal(stale.windows[0].usedPercent, 6);
  assert.equal((await codexAccountQuota(home, failWith(429))).fallbackReason, 'rate-limited');
  assert.equal((await codexAccountQuota(home, failWith(500))).fallbackReason, 'unavailable');
  // Offline is the same story: the numbers on file are still the numbers on file.
  assert.equal((await codexAccountQuota(home, async () => { throw new Error('offline'); })).fallbackReason, 'unavailable');
});

test('codexAccountQuota names the failure when there is no snapshot to fall back on', async () => {
  const home = codexHomeWithAuth({ access_token: 'stale-token' });
  const failWith = (status) => async () => ({ ok: false, status, json: async () => ({}) });
  assert.deepEqual(await codexAccountQuota(home, failWith(401)), { error: 'auth' });
  assert.deepEqual(await codexAccountQuota(home, failWith(429)), { error: 'rate-limited' });
  // No sign-in at all and nothing recorded: run it once, rather than a wrong reason.
  assert.deepEqual(await codexAccountQuota(codexHome([])), { error: 'no-usage-data' });
});

test('providerQuota reads Codex live when the account can be asked', async () => {
  const home = codexHomeWithAuth({ access_token: 'tok-1' });
  const q = await providerQuota('codex', home, { fetchImpl: async () => ({ ok: true, json: async () => LIVE }) });
  assert.equal(q.source, 'token');
  assert.equal(q.vendor, 'OpenAI');
});

/* Antigravity: rate limits and credit balance read via agy CLI */

test('parseAntigravityUsage parses JSON rate limits with reset times', () => {
  const rawJson = JSON.stringify({
    groups: [
      {
        name: 'Gemini',
        buckets: [
          { name: '5-hour', window: '5h', used_percent: 15, reset_time: '2026-09-21T05:00:00Z' },
          { name: 'Weekly', window: 'weekly', used_percent: 30, reset_time: '2026-09-27T00:00:00Z' },
        ],
      },
      {
        name: 'Claude & GPT',
        buckets: [
          { name: '5-hour', window: '5h', used_percent: 50, reset_time: '2026-09-21T04:30:00Z' },
          { name: 'Weekly', window: 'weekly', used_percent: 75, reset_time: '2026-09-26T12:00:00Z' },
        ],
      },
    ],
  });

  const parsed = parseAntigravityUsage(rawJson);
  assert.equal(parsed.length, 4);
  // The names say five-hour and week, as every other meter does; the keys keep the form
  // the tray and the switching rules find a window by.
  assert.equal(parsed[0].label, 'Gemini (five-hour)');
  assert.equal(parsed[0].key, 'gemini-5h-');
  assert.equal(parsed[1].label, 'Gemini (week)');
  assert.equal(parsed[1].key, 'gemini-week-');
  assert.equal(parsed[0].usedPercent, 15);
  assert.equal(parsed[0].resetsAt, Date.parse('2026-09-21T05:00:00Z'));
  assert.equal(parsed[3].label, 'Claude & GPT (week)');
  assert.equal(parsed[3].key, 'claude-gpt-week-');
  assert.equal(parsed[3].usedPercent, 75);
});

test('parseAntigravityTsvUsage parses fallback TSV format', () => {
  const rawTsv = 'Bucket\tUsed\tReset\nGemini 5h\t20%\t2026-09-21T05:00:00Z\nClaude Week\t45%\t';
  const parsed = parseAntigravityTsvUsage(rawTsv);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].usedPercent, 20);
  assert.equal(parsed[0].label, 'Gemini five-hour', 'the short form a tool sends is spelled out');
  assert.equal(parsed[0].key, 'gemini-5h', 'and the key is made from what the tool sent');
  assert.equal(parsed[1].label, 'Claude Week');
  assert.equal(parsed[1].usedPercent, 45);
  assert.equal(parsed[1].resetsAt, null);
});

test('parseAntigravityCredits extracts remaining credits', () => {
  assert.equal(parseAntigravityCredits(JSON.stringify({ remaining_credits: 42.50 })), 42.50);
  assert.equal(parseAntigravityCredits(''), null);
});

test('fetchAntigravityQuota runs agy usage and credits commands and returns unified quota', async () => {
  const fakeRun = async (file, args) => {
    if (args && args.includes('/usage')) {
      return {
        stdout: JSON.stringify({
          groups: [
            {
              name: 'Gemini',
              buckets: [{ name: '5-hour', window: '5h', used_percent: 10, reset_time: '2026-09-21T05:00:00Z' }],
            },
          ],
        }),
      };
    }
    if (args && args.includes('/credits')) {
      return { stdout: JSON.stringify({ remaining_credits: 100 }) };
    }
    return { stdout: '' };
  };

  const quota = await fetchAntigravityQuota({ agyBin: 'agy', runImpl: fakeRun, now: 1000, plan: 'Ultra' });
  assert.equal(quota.source, 'cli');
  assert.equal(quota.plan, 'Ultra');
  assert.equal(quota.vendor, 'Google Antigravity');
  assert.equal(quota.windows.length, 2);
  assert.equal(quota.windows[0].usedPercent, 10);
  assert.equal(quota.windows[1].key, 'credits');
  assert.equal(quota.windows[1].valueLabel, '100');
});
