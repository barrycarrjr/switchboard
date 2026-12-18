import fs from 'node:fs';
import path from 'node:path';
import { dataDir, writeJsonAtomic } from './paths.js';
import { PROVIDERS, antigravityAccount } from './accounts.js';
import { DESKTOP_STALE_MS, heldReadingIsNewer, inheritResetTimes, providerQuota, withPlainLabels } from './quota.js';

/**
 * A quota reading shared across processes, on disk.
 *
 * The tray app, `switchboard status`, `switchboard dry-run` and `switchboard quota`
 * all want the same numbers, but only the app kept a cache, and only in memory. Every
 * CLI invocation therefore hit the live usage endpoints fresh, for every account, and
 * the CLI is exactly the surface other tools automate (Paperclip and the Slack bridge
 * both run `dry-run` before spawning work). The endpoints rate-limit aggressively, so
 * the busiest surface was the one with no cache at all.
 *
 * This file is that cache: any process that fetches a live reading writes it here, and
 * any process that needs one reads it first. Only live readings are shared; fallback
 * sources (Claude Desktop history, Codex session logs) are themselves files that cost
 * nothing to re-read, and caching them would add a second layer of staleness to
 * readings that already carry their own sample time.
 */

/**
 * How long a shared reading stands in for a live call. Matched to the tray app's
 * five-minute watch, which keeps this file warm: a CLI caller inside the window rides
 * the app's reading instead of spending a request of its own. Usage percentages move
 * slowly enough that five minutes cannot misdescribe an account's health, and every
 * decision reader (core/lanes.js) treats missing-or-old as unknown, never as empty.
 */
export const SHARED_QUOTA_TTL_MS = 5 * 60 * 1000;

export function quotaCacheFile() {
  return path.join(dataDir(), 'quota-cache.json');
}

/**
 * The key a shared reading is filed under. Includes the credential file's size and
 * mtime so a re-authentication (or sign-out) invalidates every reading taken with the
 * old credential, the same way the app's in-memory caches key on a credential stamp.
 */
export function sharedQuotaKey(provider, home) {
  const def = PROVIDERS[provider];
  let stamp = 'missing';
  if (def?.credFile) {
    try {
      const stat = fs.statSync(path.join(home, def.credFile));
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      stamp = 'missing';
    }
  }
  return `${provider}:${path.resolve(home).toLowerCase()}:${stamp}`;
}

/** The shared reading for one account, or null when there is none fresh enough. */
export function readSharedQuota(accountId, key, now = Date.now(), file = quotaCacheFile(), ttl = SHARED_QUOTA_TTL_MS) {
  try {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'))?.[accountId];
    if (!entry || entry.key !== key) return null;
    // A clock that moved backwards makes `at` look future-dated; treat that as absent
    // rather than serving a reading whose age cannot be known.
    if (typeof entry.at !== 'number' || entry.at > now || now - entry.at > ttl) return null;
    if (!entry.result || entry.result.error) return null;
    // A reading an older version wrote can carry a retired meter name until it is replaced.
    return { ...withPlainLabels(entry.result), observedAt: entry.at, cached: true };
  } catch {
    return null;
  }
}

/** Whether a reading came from the vendor's own live answer, not a failure or a fallback. */
function isLive(result) {
  return Boolean(result) && !result.error && (result.source === 'token' || result.source === 'cli');
}

/** Record a live reading for other processes. Failures and fallbacks are never shared. */
export function writeSharedQuota(accountId, key, result, at = Date.now(), file = quotaCacheFile()) {
  if (!isLive(result)) return;
  let all = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) all = parsed;
  } catch {
    // a torn or missing file simply starts over
  }
  all[accountId] = { key, at, result };
  try {
    writeJsonAtomic(file, all);
  } catch {
    // the cache is an optimization; failing to write it must never fail the reading
  }
}

/**
 * Share a live Antigravity reading the tray took, under the account every CLI reader asks
 * for (see antigravityAccount).
 *
 * The tray reads Antigravity on every five-minute pass, but it used to keep the answer to
 * itself, unlike its Claude and Codex readings. So the shared entry was only ever filled by
 * a CLI caller that found it missing or old, and that caller then waited while the `agy`
 * CLI started twice, which takes several seconds and is only cut off at fifteen. The Slack
 * bridge allows `dry-run` eight seconds and was running past it (diagnosed 2026-09-25).
 * With the tray's reading shared, that wait is normally the tray's.
 */
export function shareAntigravityQuota(result, at = Date.now(), file = quotaCacheFile()) {
  const account = antigravityAccount();
  writeSharedQuota(account.id, sharedQuotaKey(account.provider, account.home), result, at, file);
}

/**
 * The last shared reading for one account at ANY age, with `observedAt` saying when it
 * arrived. It is used for turnover-time inheritance, because an old reading's future
 * resetsAt is still the truth, and to decide whether a fallback snapshot is older than
 * it. Its percentages are served past the TTL only in that second case, marked as the
 * last known reading and stale once they are old enough.
 *
 * Deliberately NOT key-checked, unlike readSharedQuota. The key embeds the credential
 * file's size and mtime, and the CLI rewrites that file on every token refresh, which
 * is the same account on the same schedule; rejecting it there threw the turnover away
 * exactly when the account was in active use. What must not be carried across is a
 * different SUBSCRIPTION, and inheritResetTimes enforces that on the account identity
 * stamped into the readings themselves.
 */
export function lastSharedQuota(accountId, file = quotaCacheFile()) {
  try {
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'))?.[accountId];
    if (!entry?.result || entry.result.error) return null;
    const result = withPlainLabels(entry.result);
    return typeof entry.at === 'number' ? { ...result, observedAt: entry.at } : result;
  } catch {
    return null;
  }
}

/**
 * providerQuota with the shared cache in front of it: serve a fresh-enough shared
 * reading, otherwise fetch live and share the result. The CLI's one quota path.
 * A fetched reading missing turnover times (the Desktop fallback never has them)
 * inherits any still-future ones the last shared reading knew; see inheritResetTimes.
 *
 * A fallback snapshot older than the last shared reading does not replace it: the
 * shared reading is served instead, saying the newer check failed, and stale past the
 * same bound the tray uses. See heldReadingIsNewer.
 *
 * Every reading that comes back says when it was taken: `observedAt` for a live one,
 * fetched just now or served from the cache, and `sampledAt` for a fallback.
 */
export async function sharedProviderQuota(account, { usageSource = null, now = Date.now(), fetchImpl = fetch, file = quotaCacheFile(), antigravityQuotaFn = undefined } = {}) {
  const key = sharedQuotaKey(account.provider, account.home);
  const hit = readSharedQuota(account.id, key, now, file);
  if (hit) return hit;
  const fetched = await providerQuota(account.provider, account.home, { fetchImpl, usageSource, now, ...(antigravityQuotaFn ? { antigravityQuotaFn } : {}) });
  const held = lastSharedQuota(account.id, file);
  const result = inheritResetTimes(fetched, held, now);
  if (heldReadingIsNewer(result, held, held?.observedAt)) {
    const aged = now - held.observedAt > DESKTOP_STALE_MS;
    return { ...held, cached: true, refreshError: result.fallbackReason ?? 'unavailable', ...(aged ? { stale: true } : {}) };
  }
  const at = Date.now();
  writeSharedQuota(account.id, key, result, at, file);
  // A live reading says when it arrived, exactly as it will once it is served from the
  // cache above. Left without a time, the freshest reading there is would be the one
  // reading nothing can date: it could not be placed after the moment a lane was put on
  // cooldown (see limitLifted in core/lanes-util.js), so a lane the cached reading let
  // back in would be held again by the fresh one, and let back in by the next cached one.
  // A fallback already carries the time its sample was taken, and keeps it.
  return isLive(result) ? { ...result, observedAt: result.observedAt ?? at } : result;
}
