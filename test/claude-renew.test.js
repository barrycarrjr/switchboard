import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import {
  CLAUDE_RENEW_ARGS,
  answeredLocally,
  claudeLoginRenewal,
  claudeRenewLaunch,
  createLoginRenewer,
} from '../core/claude-renew.js';
import { providerQuota } from '../core/quota.js';

// An idle Claude account holds an expired access token, and Claude Code only renews it
// while it runs, so every usage check on that account failed and its card showed the
// figure from before the week turned over. Switchboard now asks Claude Code itself to
// renew it, through a command that is answered without a model, and never renews the
// token on its own.

const NOW = 1_796_000_000_000;
const HOUR = 60 * 60 * 1000;

function writeLogin(home, { expiresAt, refreshToken = 'refresh-placeholder', refreshTokenExpiresAt = NOW + 1000 * HOUR, accessToken = 'access-placeholder' } = {}) {
  const claudeAiOauth = { accessToken, expiresAt, refreshTokenExpiresAt };
  if (refreshToken !== null) claudeAiOauth.refreshToken = refreshToken;
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth }));
}

const LOCAL_REPORT = JSON.stringify({ is_error: false, num_turns: 0, total_cost_usd: 0, result: 'Current week (all models): 0% used' });

function expiredAccount() {
  const home = tempDir('sb-renew-');
  writeLogin(home, { expiresAt: NOW - 1 });
  return { id: 'claude-idle', provider: 'claude', label: 'idle', home };
}

test('only an expired token whose login can still renew it is renewable', () => {
  const home = tempDir('sb-renew-');
  assert.equal(claudeLoginRenewal(home, NOW), 'cannot', 'no login file at all');

  writeLogin(home, { expiresAt: NOW - 1 });
  assert.equal(claudeLoginRenewal(home, NOW), 'renewable');

  writeLogin(home, { expiresAt: NOW + HOUR });
  assert.equal(claudeLoginRenewal(home, NOW), 'current',
    'a token in date belongs to a Claude Code that renews it itself');

  writeLogin(home, { expiresAt: NOW - 1, refreshToken: null });
  assert.equal(claudeLoginRenewal(home, NOW), 'cannot', 'nothing to renew it with');

  writeLogin(home, { expiresAt: NOW - 1, refreshTokenExpiresAt: NOW - 1 });
  assert.equal(claudeLoginRenewal(home, NOW), 'cannot', 'the login itself ran out and needs a real sign-in');
});

test('a renewal counts as free only when Claude Code reports no turn and no cost', () => {
  assert.equal(answeredLocally(LOCAL_REPORT), true);
  assert.equal(answeredLocally(JSON.stringify({ num_turns: 1, total_cost_usd: 0.001 })), false);
  assert.equal(answeredLocally(JSON.stringify({ num_turns: 0, total_cost_usd: 0.002 })), false);
  assert.equal(answeredLocally('not json'), false, 'a report that cannot be read is not proof of anything');
  assert.equal(answeredLocally(''), false);
});

test('the renewal command is fixed, light, and keeps no session', () => {
  assert.deepEqual([...CLAUDE_RENEW_ARGS], [
    '-p', '/usage', '--safe-mode', '--no-session-persistence', '--strict-mcp-config',
    '--model', 'haiku', '--output-format', 'json',
  ]);
  const launch = claudeRenewLaunch('claude.exe');
  assert.equal(launch.file, 'claude.exe');
  assert.deepEqual(launch.args, [...CLAUDE_RENEW_ARGS]);
});

test('an expired account is renewed by Claude Code in its own folder, and confirmed from the file', async () => {
  const account = expiredAccount();
  const calls = [];
  const renewer = createLoginRenewer({
    now: () => NOW,
    executable: () => 'claude.exe',
    baseEnv: { PATH: 'x', CLAUDE_CODE_OAUTH_TOKEN: 'inherited-placeholder' },
    runImpl: async (file, args, options) => {
      calls.push({ file, args, options });
      writeLogin(account.home, { expiresAt: NOW + 8 * HOUR });
      return { stdout: LOCAL_REPORT };
    },
  });
  assert.equal(await renewer.renew(account), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, [...CLAUDE_RENEW_ARGS]);
  assert.equal(calls[0].options.env.CLAUDE_CONFIG_DIR, account.home, 'pointed at this account and no other');
  assert.equal(calls[0].options.env.CLAUDE_CODE_OAUTH_TOKEN, undefined, 'an inherited token cannot answer for the folder');
  assert.equal(calls[0].options.windowsHide, true);
});

test('a run that exits cleanly but leaves the token expired is not reported as renewed', async () => {
  const account = expiredAccount();
  const renewer = createLoginRenewer({ now: () => NOW, runImpl: async () => ({ stdout: LOCAL_REPORT }) });
  assert.equal(await renewer.renew(account), false);
});

test('a token still in date, or a login that cannot renew, starts nothing', async () => {
  let runs = 0;
  const runImpl = async () => { runs += 1; return { stdout: LOCAL_REPORT }; };
  const renewer = createLoginRenewer({ now: () => NOW, runImpl });

  const current = expiredAccount();
  writeLogin(current.home, { expiresAt: NOW + HOUR });
  assert.equal(await renewer.renew(current), false);

  const ended = expiredAccount();
  writeLogin(ended.home, { expiresAt: NOW - 1, refreshTokenExpiresAt: NOW - 1 });
  assert.equal(await renewer.renew(ended), false);

  assert.equal(await renewer.renew({ id: 'codex', provider: 'codex', home: current.home }), false);
  assert.equal(runs, 0);
});

test('a failed renewal waits an hour before the same folder is tried again', async () => {
  const account = expiredAccount();
  let clock = NOW;
  let runs = 0;
  const renewer = createLoginRenewer({
    now: () => clock,
    runImpl: async () => { runs += 1; throw Object.assign(new Error('timed out'), { stdout: '' }); },
  });
  assert.equal(await renewer.renew(account), false);
  clock += HOUR - 1;
  assert.equal(await renewer.renew(account), false);
  assert.equal(runs, 1, 'the poll every minute must not start Claude Code every minute');
  clock += 1;
  assert.equal(await renewer.renew(account), false);
  assert.equal(runs, 2);
  assert.equal(renewer.stoppedReason, null, 'a failure is not a reason to stop for good');
});

test('two cards asking at once share one run', async () => {
  const account = expiredAccount();
  let runs = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const renewer = createLoginRenewer({
    now: () => NOW,
    runImpl: async () => {
      runs += 1;
      await gate;
      writeLogin(account.home, { expiresAt: NOW + 8 * HOUR });
      return { stdout: LOCAL_REPORT };
    },
  });
  const both = Promise.all([renewer.renew(account), renewer.renew(account)]);
  release();
  assert.deepEqual(await both, [true, true]);
  assert.equal(runs, 1);
});

// Renewing a login must never cost the account quota. If a future Claude Code ever
// answered `/usage` with a model run, renewing stops for the rest of the process.
test('renewing stops for good the first time a run reports a model turn', async () => {
  const first = expiredAccount();
  const second = expiredAccount();
  let runs = 0;
  const renewer = createLoginRenewer({
    now: () => NOW,
    runImpl: async () => {
      runs += 1;
      return { stdout: JSON.stringify({ num_turns: 1, total_cost_usd: 0.0004 }) };
    },
  });
  assert.equal(await renewer.renew(first), false);
  assert.match(renewer.stoppedReason, /model run/);
  assert.equal(await renewer.renew(second), false);
  assert.equal(runs, 1);
});

const LIVE_USAGE = { five_hour: { utilization: 3 } };

test('a usage check refused for an expired sign-in renews it and reads again', async () => {
  const home = tempDir('sb-renew-');
  writeLogin(home, { expiresAt: NOW - 1 });
  let fetches = 0;
  const fetchImpl = async () => { fetches += 1; return { ok: true, json: async () => LIVE_USAGE }; };
  let renewals = 0;
  const q = await providerQuota('claude', home, {
    fetchImpl,
    now: NOW,
    desktopProfile: null,
    allowDesktopFallback: false,
    renewLogin: async () => {
      renewals += 1;
      writeLogin(home, { expiresAt: NOW + 8 * HOUR });
      return true;
    },
  });
  assert.equal(renewals, 1);
  assert.equal(fetches, 1, 'the expired token itself is never presented');
  assert.equal(q.source, 'token');
  assert.equal(q.windows[0].usedPercent, 3);
});

test('a usage check that works, or a renewal that fails, asks nothing more', async () => {
  const home = tempDir('sb-renew-');
  writeLogin(home, { expiresAt: NOW + HOUR });
  let renewals = 0;
  const renewLogin = async () => { renewals += 1; return false; };
  const fetchImpl = async () => ({ ok: true, json: async () => LIVE_USAGE });
  const live = await providerQuota('claude', home, { fetchImpl, now: NOW, desktopProfile: null, allowDesktopFallback: false, renewLogin });
  assert.equal(live.source, 'token');
  assert.equal(renewals, 0);

  writeLogin(home, { expiresAt: NOW - 1 });
  const refused = await providerQuota('claude', home, { fetchImpl, now: NOW, desktopProfile: null, allowDesktopFallback: false, renewLogin });
  assert.deepEqual(refused, { error: 'auth' });
  assert.equal(renewals, 1);

  const thrown = await providerQuota('claude', home, {
    fetchImpl, now: NOW, desktopProfile: null, allowDesktopFallback: false,
    renewLogin: async () => { throw new Error('no claude here'); },
  });
  assert.deepEqual(thrown, { error: 'auth' }, 'a renewal that breaks leaves the honest answer standing');

  const noRenewer = await providerQuota('claude', home, { fetchImpl, now: NOW, desktopProfile: null, allowDesktopFallback: false });
  assert.deepEqual(noRenewer, { error: 'auth' }, 'callers that do not opt in never start a process');
});
