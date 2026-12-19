import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { accountScopedEnv } from './accounts.js';
import { cliLaunch } from './cli-launch.js';
import { toEpochMs } from './quota.js';

/**
 * Letting Claude Code renew an idle account's sign-in, so its usage can be read again.
 *
 * The usage check needs the account's short-lived access token, which lasts about eight
 * hours and is renewed only by Claude Code itself, while it runs. An account nobody has
 * used since its limit was hit therefore holds an expired token, and every usage check
 * on it fails: the card went on showing the old "used up" figure for hours after the week
 * had turned over, which is exactly when that account matters most.
 *
 * Switchboard never renews a Claude token itself (a refresh token works exactly once, so a
 * second program renewing it and keeping the answer signs the folder out). The one sign-in
 * it does renew is a lent Codex one (core/sign-in-lend.js), and it writes the answer back
 * into the same file, where Codex reads it before renewing for itself. It runs Claude
 * Code's own `/usage` command for the account instead: Claude Code renews its own login
 * in its own folder to answer it, the same way it would on any other run. Measured on
 * 2026-12-07 on two expired accounts: renewed in about three seconds, zero turns, zero
 * tokens, no model call. The flags keep the run light and private: no plugins, hooks,
 * CLAUDE.md or MCP servers, and no session saved to the account's history. `--model haiku`
 * is only a floor in case a future Claude Code ever sent the command to a model.
 */
export const CLAUDE_RENEW_ARGS = Object.freeze([
  '-p', '/usage',
  '--safe-mode',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--model', 'haiku',
  '--output-format', 'json',
]);

/** How long a failed renewal waits before the same folder is tried again. */
export const RENEW_RETRY_MS = 60 * 60 * 1000;

const runFile = promisify(execFile);

export function claudeRenewLaunch(executable = 'claude') {
  return cliLaunch(executable, CLAUDE_RENEW_ARGS, { label: 'Claude' });
}

/**
 * What the folder's own login file says: 'current' (the access token still works),
 * 'renewable' (it has expired, and the login behind it can still renew it), or 'cannot'
 * (no file, no refresh token, or the login itself has run out and needs a real sign-in).
 *
 * Only an expired token is ever renewed. A token still in date belongs to a Claude Code
 * that is running or ran recently and renews it on its own schedule; starting a second
 * renewal beside it is how a refresh token gets spent twice.
 */
export function claudeLoginRenewal(home, now = Date.now()) {
  let oauth;
  try {
    oauth = JSON.parse(fs.readFileSync(path.join(home, '.credentials.json'), 'utf8'))?.claudeAiOauth;
  } catch {
    return 'cannot';
  }
  if (typeof oauth?.refreshToken !== 'string' || oauth.refreshToken.length === 0) return 'cannot';
  const login = toEpochMs(oauth.refreshTokenExpiresAt);
  if (typeof login === 'number' && login <= now) return 'cannot';
  const access = toEpochMs(oauth.expiresAt);
  if (typeof access !== 'number') return 'cannot';
  return access <= now ? 'renewable' : 'current';
}

/**
 * Whether the run's own report says it was answered without a model. Anything else,
 * including output that cannot be read, is treated as a run that may have spent quota.
 */
export function answeredLocally(stdout) {
  try {
    const report = JSON.parse(String(stdout ?? '').trim());
    return report?.num_turns === 0 && Number(report?.total_cost_usd ?? 0) === 0;
  } catch {
    return false;
  }
}

/**
 * One renewer per process. It runs at most one renewal per folder at a time, waits
 * RENEW_RETRY_MS after an attempt before trying the same folder again, and stops for good
 * the first time a run does not report itself as answered locally: renewing a login must
 * never cost the account any of its quota, and a Claude Code that changed how `/usage`
 * behaves is the one case where it could. `renew` resolves true only when the folder's
 * file shows a token in date afterwards, never on the command's exit code alone.
 */
export function createLoginRenewer({
  runImpl = runFile,
  executable = () => 'claude',
  now = () => Date.now(),
  retryMs = RENEW_RETRY_MS,
  timeoutMs = 30 * 1000,
  cwd = os.tmpdir(),
  baseEnv = process.env,
} = {}) {
  const attempts = new Map(); // folder -> { at, pending }
  let stopped = null;

  async function attempt(account) {
    let stdout;
    try {
      const launch = claudeRenewLaunch((await executable()) ?? 'claude');
      ({ stdout } = await runImpl(launch.file, launch.args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        cwd,
        ...launch.options,
        env: accountScopedEnv(account, baseEnv),
      }));
    } catch {
      return false;
    }
    if (!answeredLocally(stdout)) {
      stopped = 'Claude Code answered the renewal with a model run, so renewing was switched off';
      return false;
    }
    return claudeLoginRenewal(account.home, now()) === 'current';
  }

  async function renew(account) {
    if (account?.provider !== 'claude' || !account.home || stopped) return false;
    const folder = path.resolve(account.home).toLowerCase();
    const prior = attempts.get(folder);
    if (prior?.pending) return prior.pending;
    if (claudeLoginRenewal(account.home, now()) !== 'renewable') return false;
    if (prior && now() - prior.at < retryMs) return false;
    const entry = { at: now(), pending: null };
    entry.pending = attempt(account).finally(() => { entry.pending = null; });
    attempts.set(folder, entry);
    return entry.pending;
  }

  return {
    renew,
    /** Why renewing was switched off for this process, or null while it is on. */
    get stoppedReason() { return stopped; },
  };
}
