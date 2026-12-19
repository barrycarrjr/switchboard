import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolExecutable } from './providers.js';
import { cliLaunch } from './cli-launch.js';
import { agyStampPath, markAgyCheckDone } from './agy-updates.js';
import { watchLeftovers } from './leftovers.js';
import { WINDOW_LIFETIME_MS } from './lanes-util.js';
import { openCodeCredential } from './opencode-auth.js';

const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const OAUTH_BETA = 'oauth-2025-04-20';

/**
 * Read the OAuth access token from a Claude config home, transiently, along with
 * the expiry the CLI stamped next to it. The token is returned to the caller for
 * one request and never stored or logged.
 */
export function readClaudeCredential(home) {
  try {
    const raw = fs.readFileSync(path.join(home, '.credentials.json'), 'utf8');
    const oauth = JSON.parse(raw)?.claudeAiOauth;
    const token = typeof oauth?.accessToken === 'string' && oauth.accessToken.length > 0 ? oauth.accessToken : null;
    const expiresAt = typeof oauth?.expiresAt === 'number' && oauth.expiresAt > 0 ? oauth.expiresAt : null;
    return { token, expiresAt };
  } catch {
    return { token: null, expiresAt: null };
  }
}

export function readAccessToken(home) {
  return readClaudeCredential(home).token;
}

/**
 * Percent-only conversion to a 0-100 integer, shared by every usage source here.
 *
 * Every source reports percentages, never 0-1 fractions: the usage endpoint sends
 * "utilization": 1.0 for an account that has used ONE percent, and says so twice in
 * the same reply ("limits":[{"kind":"weekly_all","percent":1}]). Reading a value of
 * 1 or less as a fraction therefore turns 1% into 100%, which shows a healthy account
 * as "limit reached" and lets the quota watch switch away from it. Verified against a
 * live response on 2026-08-21.
 */
export function toExactPercent(value) {
  if (value == null || Number.isNaN(Number(value))) return null;
  return Math.max(0, Math.min(100, Math.round(Number(value))));
}

/** For the one genuine ratio in this file: extra-usage credits spent over the cap. */
export function fractionToPercent(fraction) {
  if (fraction == null || Number.isNaN(Number(fraction))) return null;
  return toExactPercent(Number(fraction) * 100);
}

/** Normalize a reset timestamp (epoch seconds, epoch ms, or ISO string) to epoch ms. */
export function toEpochMs(value) {
  if (value == null) return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The window each entry of the endpoint's `limits` array describes. The keys are the
 * contract the rest of the app reads by name (see core/lanes-util.js), so a limit that
 * is not one of these may never take their key. The labels are what a person reads on
 * every meter. The five-hour window is called "Five-hour" because the word session also
 * meant a terminal and was retired for both.
 */
const LIMIT_KINDS = {
  session: ['session', 'Five-hour'],
  weekly_all: ['week', 'Week (all models)'],
  weekly_opus: ['week_opus', 'Week (Opus)'],
  weekly_sonnet: ['week_sonnet', 'Week (Sonnet)'],
};

function humanKind(kind) {
  const text = String(kind ?? '').replace(/_/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : 'Usage';
}

/**
 * One entry of the `limits` array. An unfamiliar kind is still a real limit, so it is
 * named from what the reply itself says rather than dropped; `used` keeps every key
 * distinct so one window can never overwrite another.
 */
function limitWindow(limit, used) {
  if (!limit || limit.percent == null) return null;
  const model = typeof limit.scope?.model?.display_name === 'string' && limit.scope.model.display_name.length
    ? limit.scope.model.display_name
    : null;
  let [key, label] = LIMIT_KINDS[limit.kind] ?? [];
  if (!key) {
    const slug = String(model ?? limit.kind ?? 'usage').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    key = (String(limit.kind ?? '').startsWith('weekly') ? `week_${slug}` : slug) || 'usage';
    label = model ? `Week (${model})` : humanKind(limit.kind);
  }
  while (used.has(key)) key += '2';
  used.add(key);
  return { key, label, usedPercent: toExactPercent(limit.percent), resetsAt: toEpochMs(limit.resets_at) };
}

/**
 * Map the usage endpoint's body into display windows. Pure, so it is testable and so a
 * silent change in the (undocumented) endpoint shows up as nulls, never as invented data.
 *
 * `limits` is preferred because it states each window's kind and integer percent
 * outright; the named objects are the older shape and are read only when it is absent.
 */
export function mapUsage(body) {
  const windows = [];
  const used = new Set();
  const push = (key, label, w) => {
    if (!w) return;
    used.add(key);
    windows.push({ key, label, usedPercent: toExactPercent(w.utilization), resetsAt: toEpochMs(w.resets_at) });
  };
  if (Array.isArray(body.limits) && body.limits.length > 0) {
    for (const limit of body.limits) {
      const window = limitWindow(limit, used);
      if (window) windows.push(window);
    }
  } else {
    push('session', 'Five-hour', body.five_hour);
    push('week', 'Week (all models)', body.seven_day);
    push('week_sonnet', 'Week (Sonnet)', body.seven_day_sonnet);
    push('week_opus', 'Week (Opus)', body.seven_day_opus);
  }
  const extra = body.extra_usage;
  if (extra) {
    const enabled = extra.is_enabled !== false;
    const used_credits = Number(extra.used_credits);
    const limit = Number(extra.monthly_limit);
    const share = extra.utilization != null
      ? toExactPercent(extra.utilization)
      : (limit > 0 ? fractionToPercent(used_credits / limit) : null);
    windows.push({
      key: 'extra',
      label: 'Extra usage',
      usedPercent: enabled ? share : null,
      resetsAt: null,
      // the endpoint reports cents
      valueLabel: enabled && Number.isFinite(used_credits) && Number.isFinite(limit)
        ? `$${(used_credits / 100).toFixed(2)} / $${(limit / 100).toFixed(2)}`
        : (enabled ? null : 'Not enabled'),
    });
  }
  return windows;
}

/** Fetch usage for one token. Throws on any non-OK response; callers show "unavailable". */
export async function fetchClaudeQuota(token, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetchImpl(USAGE_URL, {
      headers: { authorization: `Bearer ${token}`, 'anthropic-beta': OAUTH_BETA },
      signal: controller.signal,
    });
    if (!resp.ok) {
      const err = new Error(`usage endpoint returned ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return mapUsage(await resp.json());
  } finally {
    clearTimeout(timer);
  }
}

export const DESKTOP_STALE_MS = 15 * 60 * 1000;

/** The standard Claude Desktop profile on Windows, when one is available. */
export function defaultClaudeDesktopProfile(env = process.env) {
  return typeof env.APPDATA === 'string' && env.APPDATA.length > 0
    ? path.join(env.APPDATA, 'Claude')
    : null;
}

/**
 * Read only the stable, non-secret identity used to match this Claude account to
 * Claude Desktop's usage samples. Never infer identity from folder order or recency.
 */
export function readClaudeAccountIdentity(home) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    const oauth = parsed?.oauthAccount;
    const organizationUuid = typeof oauth?.organizationUuid === 'string' && oauth.organizationUuid.length > 0
      ? oauth.organizationUuid
      : null;
    const accountUuid = typeof oauth?.accountUuid === 'string' && oauth.accountUuid.length > 0
      ? oauth.accountUuid
      : null;
    return organizationUuid ? { organizationUuid, accountUuid } : null;
  } catch {
    return null;
  }
}

/**
 * Fallback source: the usage history the Claude Desktop app maintains for its accounts
 * (plan-usage-history.json). Percentages only; no credentials involved. Callers pass the
 * expected organization so a recent sample from another Desktop login is never borrowed.
 */
export function readDesktopUsage(profileDir, now = Date.now(), expectedOrganizationUuid = null) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(profileDir, 'plan-usage-history.json'), 'utf8'));
    const samples = Array.isArray(parsed?.samples) ? parsed.samples : [];
    const matching = samples.filter((sample) => (
      sample
      && typeof sample.t === 'number'
      && sample.u
      && (!expectedOrganizationUuid || sample.org === expectedOrganizationUuid)
    ));
    const last = matching.reduce((newest, sample) => (!newest || sample.t > newest.t ? sample : newest), null);
    if (!last) return { error: expectedOrganizationUuid ? 'no-matching-account' : 'unreadable' };
    const sessionUsed = toExactPercent(last.u.fh);
    const weekUsed = toExactPercent(last.u.sd);
    // A matching row with an unrecognized payload is not a reading. Treating it as
    // success would let an old/malformed profile hide a newer valid Desktop source.
    if (sessionUsed == null && weekUsed == null) return { error: 'unreadable' };
    const windows = [
      // Desktop history already stores percentages (including the value 1 for one
      // percent), unlike the usage endpoint's fractional schema.
      { key: 'session', label: 'Five-hour', usedPercent: sessionUsed, resetsAt: null },
      { key: 'week', label: 'Week (all models)', usedPercent: weekUsed, resetsAt: null },
    ];
    const extraUsed = Number(last.u.xu);
    if (last.u.xu != null && Number.isFinite(extraUsed)) {
      windows.push({ key: 'extra', label: 'Extra usage', usedPercent: null, resetsAt: null, valueLabel: `$${extraUsed.toFixed(2)}` });
    }
    return {
      windows,
      source: 'desktop',
      sampledAt: last.t,
      stale: now - last.t > DESKTOP_STALE_MS,
      organizationUuid: typeof last.org === 'string' ? last.org : null,
    };
  } catch {
    return { error: 'unreadable' };
  }
}

/**
 * Which account a Claude Desktop profile folder is signed in as, read from the
 * organization stamped on its newest usage sample. Identity only: no percentages and
 * no credentials, and nothing is inferred from the folder's name or its position on
 * disk, so an unsampled profile answers "unknown" rather than guessing.
 */
export function readDesktopOrganization(profileDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(profileDir, 'plan-usage-history.json'), 'utf8'));
    const samples = Array.isArray(parsed?.samples) ? parsed.samples : [];
    const newest = samples.reduce((best, sample) => {
      if (!sample || typeof sample.t !== 'number' || typeof sample.org !== 'string' || !sample.org) return best;
      return !best || sample.t > best.t ? sample : best;
    }, null);
    return newest?.org ?? null;
  } catch {
    return null;
  }
}

/**
 * Fold turnover times a previous reading knew into a fresh reading that lacks them.
 *
 * A window's resetsAt is schedule knowledge, not a meter level: once read, it stays
 * true until that instant passes, however many later readings fail to restate it. The
 * Desktop fallback is the case in point: it knows percentages but never turnover
 * times, so one rate-limited tick swapped an account's reading to a resetsAt-less
 * shape, the spend-down watch could no longer prove the account's week was about to
 * turn over, and the machine default bounced away and back once per cooldown for as
 * long as the endpoint stayed flaky. Only clocks are carried, never percentages, and
 * only clocks still in the future: a turnover that has passed says nothing about the
 * window that replaced it.
 *
 * A clock also belongs to one window, so it is carried only onto a sample taken inside
 * that window. A Claude Desktop sample from the night before a weekly reset was handed
 * the new week's turnover, and last week's usage was shown as this week's. A sample
 * that predates the window keeps no clock at all, and a window whose length is not
 * known cannot show that its sample is inside it.
 */
export function inheritResetTimes(fresh, previous, now = Date.now()) {
  if (!fresh?.windows || fresh.error || !previous?.windows) return fresh;
  // Only from the SAME account. A schedule belongs to a subscription, so carrying one
  // across a re-login would stamp the old account's turnover onto the new account's
  // percentages, and the merged reading is stored and re-inherited, so the graft
  // outlives the mistake. The credential file is the wrong thing to compare: the CLI
  // rewrites it on every token refresh, which is the same account on the same
  // schedule, and treating that as a new identity threw the inheritance away exactly
  // when the account was in use. Identity is required on both sides: an account we
  // cannot name is one we cannot prove is the same one.
  if (!fresh.organizationUuid || fresh.organizationUuid !== previous.organizationUuid) return fresh;
  const windows = fresh.windows.map((w) => {
    if (w.resetsAt != null) return w;
    const before = previous.windows.find((p) => p.key === w.key);
    if (before?.resetsAt == null || before.resetsAt <= now) return w;
    if (fresh.sampledAt != null) {
      const lifetime = WINDOW_LIFETIME_MS[w.key];
      if (lifetime == null || fresh.sampledAt < before.resetsAt - lifetime) return w;
    }
    return { ...w, resetsAt: before.resetsAt };
  });
  return { ...fresh, windows };
}

/**
 * Whether a snapshot the fallback ladder just produced is older than the reading
 * already held for the same account, so the held reading should stay on show.
 *
 * The ladder answers "what can be read right now", which is the right question when
 * nothing is held and the wrong one when something is. One rate-limited check swapped a
 * live reading taken minutes earlier for Claude Desktop's sample from the night before,
 * so an account that had just been read at 0% of its week showed 94%. Newer figures
 * win whichever source they came from, so a snapshot taken after the held reading
 * still replaces it.
 *
 * Only a snapshot can lose this way: a live answer is the newest thing there is, and a
 * failure is not a reading at all. The two must agree on whose figures they are, as for
 * inheritResetTimes. When neither names an account, as with Codex, both came from the
 * same account folder, which is the only identity that tool has.
 *
 * `heldReceivedAt` is when a live reading arrived, which only the caller knows; a
 * snapshot carries its own sample time and that is used instead.
 */
export function heldReadingIsNewer(fresh, held, heldReceivedAt = null) {
  if (!fresh?.windows || fresh.error || fresh.source === 'token') return false;
  if (!held?.windows || held.error) return false;
  if ((fresh.organizationUuid ?? null) !== (held.organizationUuid ?? null)) return false;
  const heldAt = held.sampledAt ?? heldReceivedAt;
  if (heldAt == null || fresh.sampledAt == null) return false;
  return heldAt > fresh.sampledAt;
}

/**
 * Quota for one registered Claude account. Never throws; unknown is reported, not
 * guessed. Ladder: the account's own token, then an associated Claude Desktop
 * profile's identity-matched usage history, then honest unavailability.
 */
export async function accountQuota(
  home,
  fetchImpl = fetch,
  usageSource = null,
  now = Date.now(),
  desktopProfile = defaultClaudeDesktopProfile(),
  allowDesktopFallback = true,
) {
  const { token, expiresAt } = readClaudeCredential(home);
  // Which account this reading belongs to, stamped onto whatever comes back so a
  // later reading can tell "the same subscription, refreshed" from "a different
  // subscription in the same folder". See inheritResetTimes.
  const stamp = (reading) => {
    const organizationUuid = readClaudeAccountIdentity(home)?.organizationUuid ?? null;
    return organizationUuid ? { ...reading, organizationUuid } : reading;
  };
  let tokenError = null;
  if (token && expiresAt != null && expiresAt <= now) {
    // A token the file itself says has expired earns a guaranteed 401, and the
    // endpoint answers repeated bad credentials with hour-long lockouts that hide
    // the real problem behind "rate-limited" (this exact loop kept an account
    // unreadable for three days on 2026-08-24). The expiry is on disk, so say
    // "auth" without spending a request. The vendor CLI refreshes the token on
    // its next real use; until then the desktop fallback below still applies.
    tokenError = { error: 'auth' };
  } else if (token) {
    try {
      return stamp({ windows: await fetchClaudeQuota(token, fetchImpl), source: 'token', vendor: 'Anthropic' });
    } catch (e) {
      // 401/403 means the stored access token is stale; the vendor CLI refreshes it
      // on its next real use. 429 means we asked too often; callers should serve
      // their cached numbers rather than an error.
      if (e.status === 401 || e.status === 403) tokenError = { error: 'auth' };
      else if (e.status === 429) tokenError = { error: 'rate-limited' };
      else tokenError = { error: 'unavailable' };
    }
  }

  const identity = readClaudeAccountIdentity(home);
  if (allowDesktopFallback && identity?.organizationUuid) {
    const sources = [...new Set(
      [usageSource, desktopProfile]
        .filter((p) => typeof p === 'string' && p.length > 0)
        .map((p) => path.resolve(p)),
    )];
    const readings = sources
      .map((source) => readDesktopUsage(source, now, identity.organizationUuid))
      .filter((desktop) => !desktop.error)
      .sort((a, b) => (b.sampledAt ?? 0) - (a.sampledAt ?? 0));
    if (readings.length > 0) {
      const desktop = readings[0];
      return tokenError ? { ...desktop, fallbackReason: tokenError.error } : desktop;
    }
  }
  return tokenError ?? { error: 'no-credentials' };
}

/* ------------------------------------------------------------------------- *
 * Codex
 *
 * Two sources, same ladder as Claude. The account's own ChatGPT sign-in can ask
 * OpenAI what it has spent, which is a live answer costing nothing. When that is
 * refused (a token the CLI has not refreshed in a while) or the machine is offline,
 * the CLI's own session log still holds every rate-limit reply it has received, so
 * the newest one is a real answer with a real timestamp. A snapshot is worth more
 * than a blank card as long as its age is shown rather than passed off as live.
 * ------------------------------------------------------------------------- */

const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

/** How old a session snapshot may be before it is called stale rather than current. */
export const CODEX_STALE_MS = 24 * 60 * 60 * 1000;

const CODEX_TAIL_BYTES = 256 * 1024;
const CODEX_FILES_SCANNED = 8;

/**
 * Read the ChatGPT access token from a Codex config home, transiently. The token is
 * returned to the caller for one request and never stored, logged or rewritten: the
 * CLI owns auth.json, and refreshing it here and keeping the answer could rotate the refresh
 * token out from under the CLI and sign the account out. An expired token is left to expire.
 * (Lending, core/sign-in-lend.js, does renew, and writes the answer back into auth.json.)
 */
export function readCodexAuth(home) {
  try {
    const tokens = JSON.parse(fs.readFileSync(path.join(home, 'auth.json'), 'utf8'))?.tokens;
    const token = tokens?.access_token;
    if (typeof token !== 'string' || token.length === 0) return null;
    return {
      token,
      accountId: typeof tokens.account_id === 'string' && tokens.account_id.length > 0 ? tokens.account_id : null,
    };
  } catch {
    return null;
  }
}

// Codex reports 6.0 meaning six percent, so it shares toExactPercent above.

// A meter's name is read by a person, so an unusual window is named in whole words, never
// in short forms such as 5h or 30m: "Last 2 hours", not "Last 2h".
const lastSpan = (n, unit) => `Last ${n} ${unit}${n === 1 ? '' : 's'}`;

export function codexWindowLabel(minutes) {
  const n = Number(minutes);
  if (!Number.isFinite(n) || n <= 0) return 'Usage';
  if (n === 300) return 'Five-hour';
  if (n === 10080) return 'Week';
  if (n < 60) return lastSpan(n, 'minute');
  if (n < 1440) return lastSpan(Math.round(n / 60), 'hour');
  if (n % 1440 === 0) return lastSpan(n / 1440, 'day');
  return lastSpan(Math.round(n / 60), 'hour');
}

/**
 * A meter name in the window's words. Every label Switchboard makes itself is already
 * written that way; this is for the two kinds of label it does not make: a name a tool
 * sends with its reading (Antigravity's own bucket names, such as "Gemini 5h"), and a
 * reading kept on disk by an older version ("Session (5h)"), which is shown until the next
 * reading replaces it. Only the retired short forms are changed; a window's key, which the
 * rest of the app reads by name, is never made from the result.
 */
export function plainWindowLabel(label) {
  if (typeof label !== 'string') return label;
  if (/^session \(5h\)$/i.test(label.trim())) return 'Five-hour';
  return label
    .replace(/\b5\s?h\b|\b5-hour\b|\bfive hour\b/gi, 'five-hour')
    .replace(/\bwk\b/gi, 'week');
}

/** A reading with every meter name passed through plainWindowLabel, or the reading as it was. */
export function withPlainLabels(reading) {
  if (!reading || !Array.isArray(reading.windows)) return reading;
  return { ...reading, windows: reading.windows.map((w) => (w && typeof w.label === 'string' ? { ...w, label: plainWindowLabel(w.label) } : w)) };
}

/** Map one rate_limits record into the same window shape the Claude cards use. */
export function mapCodexRateLimits(limits) {
  if (!limits || typeof limits !== 'object') return [];
  const windows = [];
  const used = new Set();
  const push = (w) => {
    if (!w || w.used_percent == null) return;
    const minutes = Number(w.window_minutes);
    // A window whose length the vendor did not state is not filed as a week anyway:
    // the lane rules read these keys by name, so a guess there becomes a wrong rule.
    const known = Number.isFinite(minutes) && minutes > 0;
    let key = !known ? 'usage' : minutes <= 1440 ? 'session' : 'week';
    while (used.has(key)) key += '2';
    used.add(key);
    windows.push({
      key,
      label: codexWindowLabel(minutes),
      usedPercent: toExactPercent(w.used_percent),
      resetsAt: toEpochMs(w.resets_at),
    });
  };
  push(limits.primary);
  push(limits.secondary);
  const credits = limits.credits;
  if (credits && (credits.unlimited || credits.has_credits)) {
    windows.push({
      key: 'credits',
      label: 'Credits',
      usedPercent: null,
      resetsAt: null,
      valueLabel: credits.unlimited ? 'Unlimited' : String(credits.balance ?? ''),
    });
  }
  return windows;
}

/**
 * The live endpoint and the session log describe the same windows in different units:
 * the endpoint counts seconds and calls the reset `reset_at`, the log counts minutes
 * and calls it `resets_at`. Normalizing here means one mapper, one set of window keys
 * and one label table serve both, so the card cannot say two different things
 * depending on which source answered.
 */
export function codexLiveRateLimits(body) {
  const window = (w) => {
    if (!w || w.used_percent == null) return null;
    const seconds = Number(w.limit_window_seconds);
    return {
      used_percent: w.used_percent,
      window_minutes: Number.isFinite(seconds) && seconds > 0 ? seconds / 60 : null,
      resets_at: w.reset_at ?? null,
    };
  };
  const limit = body?.rate_limit ?? {};
  return {
    primary: window(limit.primary_window),
    secondary: window(limit.secondary_window),
    credits: body?.credits ?? null,
    plan_type: body?.plan_type ?? null,
  };
}

/**
 * Ask OpenAI what this Codex sign-in has spent. Throws on any non-OK response, and on
 * a reply carrying no recognizable window, so that callers fall back to the last
 * session snapshot instead of showing an empty card as though it were a reading.
 */
export async function fetchCodexQuota(auth, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const headers = { authorization: `Bearer ${auth.token}`, originator: 'codex_cli_rs' };
    if (auth.accountId) headers['chatgpt-account-id'] = auth.accountId;
    const resp = await fetchImpl(CODEX_USAGE_URL, { headers, signal: controller.signal });
    if (!resp.ok) {
      const err = new Error(`codex usage endpoint returned ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    const body = await resp.json();
    const windows = mapCodexRateLimits(codexLiveRateLimits(body));
    if (windows.length === 0) throw new Error('codex usage endpoint returned no recognized window');
    return { windows, plan: body?.plan_type ?? null };
  } finally {
    clearTimeout(timer);
  }
}

/** Read the last whole lines of a file without pulling a long session into memory. */
function tailLines(file, bytes = CODEX_TAIL_BYTES) {
  let fd;
  try {
    const size = fs.statSync(file).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buffer, 0, length, size - length);
    const lines = buffer.toString('utf8').split(/\r?\n/);
    // The first line is cut in half whenever the file is longer than the window.
    if (length < size) lines.shift();
    return lines;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already gone */ }
  }
}

/**
 * Session logs are filed as sessions/YYYY/MM/DD/rollout-*.jsonl. Walking newest-first
 * by that structure keeps the scan to a handful of files however long the account has
 * been in use.
 */
export function findCodexSessionFiles(home, limit = CODEX_FILES_SCANNED) {
  const root = path.join(home, 'sessions');
  const found = [];
  const descend = (dir, depth) => {
    if (found.length >= limit) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (depth === 3) {
      const files = entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name).sort().reverse();
      for (const name of files) {
        if (found.length >= limit) return;
        found.push(path.join(dir, name));
      }
      return;
    }
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
    for (const name of dirs) descend(path.join(dir, name), depth + 1);
  };
  descend(root, 0);
  return found;
}

/** Pull the newest rate_limits record out of one session log, or null. */
export function lastRateLimitsIn(file) {
  const lines = tailLines(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"rate_limits"')) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // a torn or oversized line is skipped, never guessed at
    }
    const limits = parsed?.payload?.rate_limits ?? parsed?.rate_limits;
    if (!limits) continue;
    return { limits, sampledAt: toEpochMs(parsed.timestamp) };
  }
  return null;
}

/**
 * The snapshot source: the newest rate-limit reply this account's own session logs
 * hold. Never throws; an account that has not run yet reports that, rather than zero.
 */
export function codexSessionQuota(home, now = Date.now()) {
  for (const file of findCodexSessionFiles(home)) {
    const hit = lastRateLimitsIn(file);
    if (!hit) continue;
    const windows = mapCodexRateLimits(hit.limits);
    if (windows.length === 0) continue;
    const sampledAt = hit.sampledAt ?? null;
    return {
      windows,
      source: 'session-log',
      sampledAt,
      stale: sampledAt == null || now - sampledAt > CODEX_STALE_MS,
      plan: hit.limits.plan_type ?? null,
    };
  }
  return { error: 'no-usage-data' };
}

/**
 * Quota for one registered Codex account. Never throws; unknown is reported, not
 * guessed. Ladder: the account's own ChatGPT sign-in, then the newest session
 * snapshot (kept, but labelled with why it is standing in), then honest
 * unavailability. A live reading that fails must never erase a snapshot that exists.
 */
export async function codexAccountQuota(home, fetchImpl = fetch, now = Date.now()) {
  const auth = readCodexAuth(home);
  let tokenError = null;
  if (auth) {
    try {
      const live = await fetchCodexQuota(auth, fetchImpl);
      return { windows: live.windows, source: 'token', plan: live.plan, vendor: 'OpenAI' };
    } catch (e) {
      // 401/403 means the stored token is stale; the CLI refreshes it on its next
      // real use, which is why the card says to run Codex once. 429 means we asked
      // too often. Everything else (offline, endpoint moved) is plain unavailable.
      if (e.status === 401 || e.status === 403) tokenError = { error: 'auth' };
      else if (e.status === 429) tokenError = { error: 'rate-limited' };
      else tokenError = { error: 'unavailable' };
    }
  }
  const snapshot = codexSessionQuota(home, now);
  if (!snapshot.error) return tokenError ? { ...snapshot, fallbackReason: tokenError.error } : snapshot;
  return tokenError ?? snapshot;
}

/**
 * Usage for any account, routed by what its vendor actually exposes. A provider with
 * no usable source says so once, here, instead of every caller inventing an answer.
 *
 * `renewLogin`, when given, is asked to renew a Claude sign-in the check was refused
 * for (see core/claude-renew.js), and the check runs once more only if it says it did.
 * The caller decides whether renewing is allowed at all, because it starts a process.
 */
export async function providerQuota(provider, home, {
  fetchImpl = fetch,
  usageSource = null,
  desktopProfile = defaultClaudeDesktopProfile(),
  now = Date.now(),
  allowDesktopFallback = true,
  antigravityQuotaFn = fetchAntigravityQuota,
  copilotQuotaFn = copilotAccountQuota,
  renewLogin = null,
} = {}) {
  if (provider === 'claude') {
    const read = () => accountQuota(home, fetchImpl, usageSource, now, desktopProfile, allowDesktopFallback);
    const first = await read();
    const refused = first.error === 'auth' || first.fallbackReason === 'auth';
    if (!refused || typeof renewLogin !== 'function') return first;
    let renewed = false;
    try {
      renewed = (await renewLogin()) === true;
    } catch {
      renewed = false;
    }
    return renewed ? read() : first;
  }
  if (provider === 'codex') return codexAccountQuota(home, fetchImpl, now);
  if (provider === 'antigravity') return antigravityQuotaFn({ now });
  if (provider === 'copilot') return copilotQuotaFn(home, fetchImpl, now);
  return { error: 'unsupported' };
}

/**
 * Parse the structured JSON output of `agy --output-format json -p /usage`.
 * Maps groups and buckets to Switchboard window shapes.
 */
export function parseAntigravityUsage(raw) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw.trim()) : raw;
  } catch {
    return parseAntigravityTsvUsage(String(raw));
  }

  const groups = parsed?.command?.data?.groups || parsed?.data?.groups || parsed?.groups;
  if (!Array.isArray(groups)) return null;

  const windows = [];
  for (const group of groups) {
    const rawGroupName = String(group?.name ?? '').trim();
    const groupPrefix = rawGroupName.toLowerCase().startsWith('gemini')
      ? 'Gemini'
      : rawGroupName.toLowerCase().includes('claude') || rawGroupName.toLowerCase().includes('gpt')
        ? 'Claude & GPT'
        : rawGroupName.replace(/\s+models$/i, '').trim();

    for (const bucket of group?.buckets || []) {
      const windowType = String(bucket.window ?? '').toLowerCase();
      const bucketName = String(bucket.name ?? '').toLowerCase();
      const fiveHour = windowType === '5h' || bucketName.includes('five hour') || bucketName.includes('5-hour');
      const week = !fiveHour && (windowType === 'weekly' || bucketName.includes('weekly'));
      // The label is what a person reads, in the names the rest of the window uses. The key
      // is still made from the form the label had before ("gemini-5h-"), because a window
      // with no id of its own is found by that key in the tray and the switching rules
      // (core/lanes-util.js reads "5h" in a key as a five-hour window).
      const label = fiveHour
        ? `${groupPrefix} (five-hour)`
        : week
          ? `${groupPrefix} (week)`
          : `${groupPrefix} (${plainWindowLabel(bucket.name || 'Usage')})`;
      const keyFrom = fiveHour ? `${groupPrefix} (5h)` : week ? `${groupPrefix} (Week)` : `${groupPrefix} (${bucket.name || 'Usage'})`;

      let usedPercent = null;
      if (bucket.remaining_fraction != null) {
        usedPercent = toExactPercent((1 - Number(bucket.remaining_fraction)) * 100);
      } else if (bucket.used_fraction != null) {
        usedPercent = toExactPercent(Number(bucket.used_fraction) * 100);
      } else if (bucket.used_percent != null) {
        usedPercent = toExactPercent(bucket.used_percent);
      }

      windows.push({
        key: bucket.id || keyFrom.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        label,
        usedPercent,
        resetsAt: toEpochMs(bucket.reset_time),
      });
    }
  }

  return windows.length > 0 ? windows : null;
}

export function parseAntigravityTsvUsage(raw) {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const windows = [];
  for (const line of lines) {
    const parts = line.split('\t');
    if (parts.length < 2) continue;
    const name = parts[0].trim();
    if (name.toLowerCase() === 'bucket' || name.toLowerCase() === 'model') continue;
    const used = Number(parts[1].replace('%', '').trim());
    const reset = parts[2]?.trim() || null;
    windows.push({
      key: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      label: plainWindowLabel(name),
      usedPercent: Number.isFinite(used) ? toExactPercent(used) : null,
      resetsAt: toEpochMs(reset),
    });
  }
  return windows.length > 0 ? windows : null;
}

/**
 * Parse the structured JSON output of `agy --output-format json -p /credits`.
 */
export function parseAntigravityCredits(raw) {
  if (!raw) return null;
  let parsed;
  try {
    parsed = typeof raw === 'string' ? JSON.parse(raw.trim()) : raw;
  } catch {
    return null;
  }
  const credits = parsed?.command?.data?.remaining_credits
    ?? parsed?.data?.remaining_credits
    ?? parsed?.remaining_credits;
  return typeof credits === 'number' ? credits : null;
}

/**
 * Quota for Antigravity via the `agy` CLI. Queries usage rate limit windows and remaining credits.
 *
 * Each of the two starts of the CLI also starts every MCP server in its lists, and the
 * CLI ends without stopping them, so the reading is not finished until they have been
 * stopped (see core/leftovers.js for the machine that ended up with 3,935 of them).
 * `watchImpl` replaces the thing that does that; a caller that passes only `runImpl`
 * starts no real process and so has nothing to stop.
 */
export async function fetchAntigravityQuota({
  agyBin = null,
  runImpl = null,
  watchImpl = null,
  agyStamp = null,
  now = Date.now(),
  plan = null,
} = {}) {
  try {
    let bin = agyBin;
    if (!bin) {
      bin = await toolExecutable('antigravity');
    }
    if (!bin) {
      const candidates = [
        path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
        path.join(os.homedir(), '.local', 'bin', 'agy'),
        path.join(os.homedir(), '.agy', 'bin', 'agy'),
      ];
      bin = candidates.find((c) => fs.existsSync(c)) ?? null;
    }
    if (!bin) return { error: 'unavailable' };

    // Reading the quota starts the CLI, and a CLI that thinks it is due a version check
    // starts one in a command window of its own. Switchboard runs that update itself now
    // (see core/agy-updates.js), so the check is marked done before the CLI can decide.
    const updateCheckMarked = markAgyCheckDone(agyStamp ?? agyStampPath());

    // The CLI's own program is kept out of what gets stopped: the one thing it starts on
    // purpose to outlive it is a copy of itself that updates it. Away from Windows that
    // copy cannot be told apart from the rest, so there the tidying only happens when the
    // CLI has just been told not to start one.
    const watch = runImpl && !watchImpl
      ? null
      : (watchImpl ?? watchLeftovers)({ keep: [path.basename(bin)], wholeGroup: updateCheckMarked });
    const execFn = runImpl || ((file, args, options) => watch.run(file, args, options));

    const usageLaunch = cliLaunch(bin, ['--output-format', 'json', '-p', '/usage']);
    const creditsLaunch = cliLaunch(bin, ['--output-format', 'json', '-p', '/credits']);

    let usageRes;
    let creditsRes;
    try {
      [usageRes, creditsRes] = await Promise.allSettled([
        execFn(usageLaunch.file, usageLaunch.args, { ...usageLaunch.options, windowsHide: true, timeout: 15000 }),
        execFn(creditsLaunch.file, creditsLaunch.args, { ...creditsLaunch.options, windowsHide: true, timeout: 15000 }),
      ]);
    } finally {
      // Whatever the two runs came to, and a failed or timed-out one most of all. A
      // tidying that goes wrong must not cost the reading.
      try { await watch?.sweep(); } catch { /* the reading stands */ }
    }

    if (usageRes.status !== 'fulfilled') {
      return { error: 'unavailable' };
    }

    const usageStdout = usageRes.value?.stdout ?? '';
    const windows = parseAntigravityUsage(usageStdout);
    if (!windows || windows.length === 0) {
      return { error: 'no-usage-data' };
    }

    if (creditsRes.status === 'fulfilled') {
      const credits = parseAntigravityCredits(creditsRes.value?.stdout ?? '');
      if (credits != null && credits > 0) {
        windows.push({
          key: 'credits',
          label: 'Credits',
          usedPercent: null,
          resetsAt: null,
          valueLabel: String(credits),
        });
      }
    }

    let resolvedPlan = plan;
    if (!resolvedPlan) {
      try {
        const { antigravityPresence } = await import('./apps.js');
        const pres = await antigravityPresence();
        resolvedPlan = pres?.plan ?? null;
      } catch { /* presence lookup optional */ }
    }

    return {
      windows,
      source: 'cli',
      vendor: 'Google Antigravity',
      plan: resolvedPlan,
      observedAt: now,
    };
  } catch {
    return { error: 'unavailable' };
  }
}


/* ------------------------------------------------------------------------- *
 * GitHub Copilot
 *
 * Resolves Copilot/GitHub tokens from environment variables, local Copilot
 * config files, GitHub CLI config, or OpenCode's auth bridge, and queries
 * GitHub's internal user quota endpoint.
 * ------------------------------------------------------------------------- */

export function readCopilotToken(home = null, env = process.env) {
  // Not GH_TOKEN, GITHUB_TOKEN or COPILOT_GITHUB_TOKEN: a Copilot run starts without them
  // (CREDENTIAL_ENV_VARS), so a reading taken through one of them would describe an
  // account the lane's runs never use.
  const envToken = env.COPILOT_API_TOKEN || env.COPILOT_TOKEN;
  if (typeof envToken === 'string' && envToken.trim()) return envToken.trim();

  if (home) {
    const candidates = [
      path.join(home, 'hosts.json'),
      path.join(home, 'config.json'),
    ];
    for (const file of candidates) {
      try {
        if (fs.existsSync(file)) {
          const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
          const token = raw?.['github.com']?.oauth_token || raw?.oauth_token || raw?.token;
          if (typeof token === 'string' && token.trim()) return token.trim();
        }
      } catch {}
    }
  }

  const userHome = os.homedir();
  const localAppData = env.LOCALAPPDATA || path.join(userHome, 'AppData', 'Local');
  const appData = env.APPDATA || path.join(userHome, 'AppData', 'Roaming');

  const copilotConfigPaths = [
    path.join(localAppData, 'github-copilot', 'hosts.json'),
    path.join(userHome, '.config', 'github-copilot', 'hosts.json'),
  ];
  for (const file of copilotConfigPaths) {
    try {
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const token = raw?.['github.com']?.oauth_token || raw?.oauth_token;
        if (typeof token === 'string' && token.trim()) return token.trim();
      }
    } catch {}
  }

  const ghConfigPaths = [
    path.join(appData, 'GitHub CLI', 'hosts.yml'),
    path.join(userHome, '.config', 'gh', 'hosts.yml'),
  ];
  for (const file of ghConfigPaths) {
    try {
      if (fs.existsSync(file)) {
        const text = fs.readFileSync(file, 'utf8');
        const match = text.match(/oauth_token:\s*([^\s\r\n]+)/);
        if (match?.[1]) return match[1].trim();
      }
    } catch {}
  }

  try {
    const openCodeToken = openCodeCredential('github-copilot');
    if (openCodeToken) return openCodeToken;
  } catch {}

  return null;
}

export function parseCopilotUsage(body) {
  if (!body || typeof body !== 'object') return { error: 'no-usage-data' };
  const resetsAt = toEpochMs(body.quota_reset_date);
  const snapshots = body.quota_snapshots || {};
  const windows = [];

  const premium = snapshots.premium_interactions;
  if (premium && typeof premium.percent_remaining === 'number') {
    const used = toExactPercent(100 - premium.percent_remaining);
    windows.push({
      key: 'session',
      label: 'Premium (monthly)',
      usedPercent: used,
      resetsAt,
      resetDescription: `${used}% used`,
    });
  }

  const chat = snapshots.chat;
  if (chat && typeof chat.percent_remaining === 'number') {
    const used = toExactPercent(100 - chat.percent_remaining);
    windows.push({
      key: 'week',
      label: 'Chat (monthly)',
      usedPercent: used,
      resetsAt,
      resetDescription: `${used}% used`,
    });
  }

  const planRaw = body.copilot_plan;
  const plan = planRaw ? `Copilot ${planRaw.charAt(0).toUpperCase() + planRaw.slice(1)}` : 'Copilot';

  return {
    windows,
    source: 'token',
    plan,
    vendor: 'GitHub',
  };
}

export async function fetchCopilotQuota(token, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl('https://api.github.com/copilot_internal/user', {
      headers: {
        authorization: `token ${token}`,
        accept: 'application/json',
        'editor-version': 'vscode/1.96.2',
        'editor-plugin-version': 'copilot-chat/0.26.7',
        'user-agent': 'GitHubCopilotChat/0.26.7',
        'x-github-api-version': '2025-04-01',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`copilot usage endpoint returned ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const body = await res.json();
    return parseCopilotUsage(body);
  } finally {
    clearTimeout(timer);
  }
}

export async function copilotAccountQuota(home, fetchImpl = fetch, now = Date.now(), env = process.env) {
  const token = readCopilotToken(home, env);
  if (!token) return { error: 'no-credentials' };

  try {
    return await fetchCopilotQuota(token, fetchImpl);
  } catch (e) {
    if (e.status === 401 || e.status === 403) return { error: 'auth' };
    if (e.status === 429) return { error: 'rate-limited' };
    return { error: 'unavailable' };
  }
}
