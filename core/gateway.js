import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { loadRegistry, activeAccount, PROVIDERS } from './accounts.js';
import { accountLoginState } from './doctor.js';
import { loadSettings, saveSettings } from './settings.js';
import { cooldownEnd, laneStatus, narrowPool, ordersBySoonestReset, selectLaneAsNeeded, soonestResetOrder } from './lanes.js';
import { holdLane, markLaneTokenDead, releaseLanes } from './lane-admin.js';
import { laneTokenFor, laneTokenIdentityMatches } from './lane-tokens.js';
import { readClaudeAccountIdentity, toEpochMs } from './quota.js';
import { lastSharedQuota, sharedProviderQuota } from './quota-cache.js';
import { matchT3Colors, readT3Instances } from './t3colors.js';
import { toolName } from './providers.js';
import { requestState, stateTone } from './state-tones.js';
import { classifyMcpCaller, createMcpHub } from './mcp-hub.js';
import {
  DEFAULT_GATEWAY_PORT,
  DEFAULT_GATEWAY_SCOPE,
  GATEWAY_SCOPES,
  classifyRemoteAddress,
  createGatewayKey,
  detectGatewayHostIp,
  listGatewayKeys,
  normalizeGatewayPort,
  normalizeGatewayScope,
  normalizeGatewaySettings,
  normalizeRemoteAddress,
  recordGatewayKeyUse,
  saveWslKeyPut,
  verifyGatewayKey,
} from './gateway-keys.js';

export const GATEWAY_CONTRACT_VERSION = 1;

export const UPSTREAM_TARGETS = {
  claude: 'https://api.anthropic.com',
  codex: 'https://api.openai.com',
};

const MAX_EVENTS = 50;
const DEFAULT_FAILOVER_COOLDOWN_MS = 5 * 60 * 1000;
const SETUP_TOKEN_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Determine which route a request path belongs to:
 * - 'info'   -> GET /v1/info
 * - 'status' -> GET /v1/switchboard/status or /v1/switchboard/routes
 * - 'lease'  -> GET or POST /v1/lease
 * - 'report' -> POST /v1/lease/report
 * - 'claude' -> POST /v1/messages (metered pass-through only)
 * - 'codex'  -> POST /v1/responses or /v1/chat/completions (metered pass-through only)
 */
export function routeVendorForPath(urlPath) {
  const clean = String(urlPath ?? '').split('?')[0];
  if (clean === '/v1/info') return 'info';
  if (clean === '/v1/switchboard/status' || clean === '/v1/switchboard/routes') return 'status';
  if (clean === '/v1/lease') return 'lease';
  if (clean === '/v1/lease/report') return 'report';
  if (clean === '/v1/mcp') return 'mcp';
  if (clean === '/v1/mcp/files' || clean.startsWith('/v1/mcp/files/')) return 'mcp-files';
  if (clean.startsWith('/v0/management/')) return 'management';
  if (
    clean === '/v1/messages'
    || clean.startsWith('/v1/messages/')
    || clean.startsWith('/api/event_logging/')
  ) {
    return 'claude';
  }
  if (
    clean === '/v1/responses'
    || clean.startsWith('/v1/responses/')
    || clean === '/v1/chat/completions'
    || clean.startsWith('/v1/chat/completions/')
    || clean === '/v1/models'
    || clean.startsWith('/v1/models/')
  ) {
    return 'codex';
  }
  return null;
}

/**
 * What one recorded request asked for, read from its path by the same rule that routed it:
 * { kind, passThrough }. `passThrough` is true for every path the server hands on to the AI
 * service with a pay-per-use row's key, sub-paths included, so the window can tell an error
 * the AI service sent back from one Switchboard gave itself. The kinds are 'lease', 'report',
 * 'status' (under either of its addresses), 'info', 't3-accounts', 't3-usage', 'chat',
 * 'token-count', 'event-log', 'models' and 'other'. The record itself is never changed, so
 * `switchboard gateway status --json` keeps its shape.
 */
export function gatewayRequestKind(urlPath) {
  const clean = String(urlPath ?? '').split('?')[0];
  const route = routeVendorForPath(clean);
  if (route === 'lease' || route === 'report' || route === 'status' || route === 'info' || route === 'mcp' || route === 'mcp-files') {
    return { kind: route, passThrough: false };
  }
  if (route === 'management') {
    if (clean === '/v0/management/auth-files') return { kind: 't3-accounts', passThrough: false };
    if (clean === '/v0/management/api-call') return { kind: 't3-usage', passThrough: false };
    return { kind: 'other', passThrough: false };
  }
  if (route === 'claude' || route === 'codex') {
    if (clean === '/v1/messages/count_tokens') return { kind: 'token-count', passThrough: true };
    if (clean.startsWith('/api/event_logging/')) return { kind: 'event-log', passThrough: true };
    if (clean === '/v1/models' || clean.startsWith('/v1/models/')) return { kind: 'models', passThrough: true };
    return { kind: 'chat', passThrough: true };
  }
  return { kind: 'other', passThrough: false };
}

/**
 * What the window needs, beside the record itself, to word one Recent activity row: the
 * kind of request (gatewayRequestKind) and the name of the tool it was for. The record keeps
 * the tool's id in `vendor`, because `switchboard gateway status --json` and the server's
 * answers use it; the name comes from core so the page keeps no list of tool names.
 */
export function gatewayRecordFacts(ev) {
  const vendor = ev?.vendor;
  // return { ...gatewayRequestKind(ev?.path), toolName: vendor && vendor !== 'status' ? toolName(vendor) : null };
  // The result's colour is decided here too (core/state-tones.js), so a request that was
  // moved to another account and then failed is drawn as a failure, never as working.
  const state = requestState(ev);
  return { ...gatewayRequestKind(ev?.path), toolName: vendor && vendor !== 'status' ? toolName(vendor) : null, resultState: state, resultTone: stateTone(state) };
}

/**
 * Enumerate the host addresses a worker can use to reach the gateway for a given port.
 */
export function collectBoundAddresses(port = DEFAULT_GATEWAY_PORT, interfaces = os.networkInterfaces()) {
  const localhost = `http://127.0.0.1:${port}`;
  let wsl = null;
  const lan = [];
  const all = [localhost];

  for (const [name, list] of Object.entries(interfaces ?? {})) {
    for (const addr of list ?? []) {
      const fam = addr?.family === 4 || addr?.family === 'IPv4';
      if (!fam || addr.internal) continue;
      const ip = String(addr.address ?? '').trim();
      const kind = classifyRemoteAddress(ip);
      const url = `http://${ip}:${port}`;
      if (kind === 'wsl') {
        if (!wsl || /wsl/i.test(name)) wsl = url;
        if (!all.includes(url)) all.push(url);
      } else if (kind === 'lan') {
        if (!lan.includes(url)) lan.push(url);
        if (!all.includes(url)) all.push(url);
      }
    }
  }

  return {
    localhost,
    wsl: wsl ?? localhost,
    lan,
    all,
  };
}

/**
 * Read a metered API key from an account's config folder when billing === 'metered'.
 * Subscription OAuth tokens are never read here.
 */
export function readMeteredApiKey(provider, account, readFile = fs.readFileSync) {
  if (!account?.home) return null;
  if (provider === 'codex') {
    try {
      const parsed = JSON.parse(readFile(path.join(account.home, 'auth.json'), 'utf8'));
      const key = typeof parsed?.OPENAI_API_KEY === 'string' && parsed.OPENAI_API_KEY.trim()
        ? parsed.OPENAI_API_KEY.trim()
        : null;
      return key ? { envVar: 'OPENAI_API_KEY', token: key } : null;
    } catch {
      return null;
    }
  }
  if (provider === 'claude') {
    try {
      const parsed = JSON.parse(readFile(path.join(account.home, '.credentials.json'), 'utf8'));
      const key = typeof parsed?.apiKey === 'string' && parsed.apiKey.trim()
        ? parsed.apiKey.trim()
        : null;
      return key ? { envVar: 'ANTHROPIC_API_KEY', token: key } : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Inspect whether a lane has a usable credential for the broker to hand to a worker.
 * - Claude subscription lane: requires a live, identity-matched setup-token from settings.laneTokens
 *   (unless allowFolder === true for a same-machine Windows caller).
 * - Codex subscription lane: returns the account's identity and codexHomeName (never copies auth.json).
 * - Metered lane: requires a valid API key in the account folder.
 */
export function inspectLaneLeaseCredential(lane, account, settings = {}, { allowFolder = false } = {}) {
  if (!lane || !account) {
    return { ready: false, tokenStatus: 'missing-account', env: {} };
  }
  const provider = String(lane.harness || account.provider || '').toLowerCase();

  if (lane.billing === 'metered') {
    const metered = readMeteredApiKey(provider, account);
    if (!metered) {
      return { ready: false, tokenStatus: 'missing-api-key', env: {} };
    }
    return {
      ready: true,
      tokenStatus: 'metered-key',
      env: { [metered.envVar]: metered.token },
      token: metered.token,
      tokenExpiresAt: null,
    };
  }

  if (provider === 'claude') {
    const tokenEntry = (settings?.laneTokens ?? {})[lane.id];
    const token = laneTokenFor(settings, lane.id);
    if (token) {
      const identity = readClaudeAccountIdentity(account.home);
      if (!laneTokenIdentityMatches(tokenEntry, identity)) {
        return { ready: false, tokenStatus: 'identity-mismatch', env: {} };
      }
      const mintedAt = Number(tokenEntry?.mintedAt) || null;
      const tokenExpiresAt = mintedAt ? new Date(mintedAt + SETUP_TOKEN_LIFETIME_MS).toISOString() : null;
      return {
        ready: true,
        tokenStatus: 'ready',
        env: { CLAUDE_CODE_OAUTH_TOKEN: token },
        token,
        tokenExpiresAt,
      };
    }
    if (tokenEntry?.dead) {
      return {
        ready: false,
        tokenStatus: 'dead',
        deadReason: tokenEntry.deadReason || 'revoked or expired',
        env: {},
      };
    }
    if (allowFolder && account.home) {
      return {
        ready: true,
        tokenStatus: 'folder-only',
        env: { CLAUDE_CONFIG_DIR: account.home },
        tokenExpiresAt: null,
      };
    }
    return {
      ready: false,
      tokenStatus: 'needs-setup-token',
      env: {},
    };
  }

  if (provider === 'codex') {
    return {
      ready: true,
      tokenStatus: 'worker-local-login',
      env: {},
      codexHomeName: path.basename(account.home || `.codex-${account.id}`),
      tokenExpiresAt: null,
    };
  }

  return {
    ready: true,
    tokenStatus: 'ready',
    env: {},
    tokenExpiresAt: null,
  };
}

/**
 * Compute session and weekly headroom (0-100 remaining percentage) and earliest reset ISO
 * timestamp from a quota reading.
 */
export function computeQuotaHeadroom(quota, cooldownUntil = null, now = Date.now()) {
  const windows = Array.isArray(quota?.windows) ? quota.windows : [];
  const sessionWin = windows.find((w) => w.key === 'session');
  const weekWin = windows.find((w) => w.key === 'week');

  const sessionUsed = sessionWin?.usedPercent != null ? Number(sessionWin.usedPercent) : null;
  const weekUsed = weekWin?.usedPercent != null ? Number(weekWin.usedPercent) : null;

  const headroom = {
    session: sessionUsed != null && Number.isFinite(sessionUsed) ? Math.max(0, Math.min(100, 100 - sessionUsed)) : null,
    weekly: weekUsed != null && Number.isFinite(weekUsed) ? Math.max(0, Math.min(100, 100 - weekUsed)) : null,
  };

  const resetCandidates = [];
  if (typeof cooldownUntil === 'number' && cooldownUntil > now) resetCandidates.push(cooldownUntil);
  for (const w of windows) {
    const r = toEpochMs(w?.resetsAt);
    if (typeof r === 'number' && r > now) resetCandidates.push(r);
  }
  resetCandidates.sort((a, b) => a - b);
  const earliestMs = resetCandidates[0] ?? null;

  return {
    headroom,
    sessionUsed,
    weekUsed,
    resetsAtMs: earliestMs,
    resetsAt: earliestMs ? new Date(earliestMs).toISOString() : null,
  };
}

function defaultVendorColor(vendor) {
  return vendor === 'claude' ? '#2563eb' : '#10a37f';
}

function safeMatchT3Colors(registry) {
  try {
    return matchT3Colors(registry, readT3Instances());
  } catch {
    return {};
  }
}

export function binaryForHarness(harness) {
  const clean = String(harness ?? '').toLowerCase();
  if (clean === 'antigravity') return 'agy';
  return clean || 'claude';
}

/**
 * Evaluate and rank all candidate lanes for a provider/request, returning both the selected
 * leaseable lane and full diagnostic metadata for the Gateway tab and /v1/lease.
 */
export async function selectBrokerLease({
  provider = 'claude',
  account = null,
  harnesses = null,
  excludeLanes = [],
  allowFolder = false,
  registry = loadRegistry(),
  settings = loadSettings(),
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const allLanes = settings?.lanes ?? [];
  const excludedSet = new Set(Array.isArray(excludeLanes) ? excludeLanes : []);
  const matchingLanes = narrowPool(allLanes, { account, provider, harnesses })
    .filter((lane) => !excludedSet.has(lane.id));

  if (allLanes.length === 0) {
    return {
      ok: false,
      contract: GATEWAY_CONTRACT_VERSION,
      reason: 'no-lanes-configured',
      message: 'No lanes are configured in Switchboard.',
      retryAfterSeconds: null,
      resetsAt: null,
      candidates: [],
    };
  }

  if (matchingLanes.length === 0) {
    return {
      ok: false,
      contract: GATEWAY_CONTRACT_VERSION,
      reason: 'no-matching-lanes',
      message: 'No configured lanes match the requested provider or harness.',
      retryAfterSeconds: null,
      resetsAt: null,
      candidates: [],
    };
  }

  const accounts = registry?.accounts ?? [];
  const t3Colors = safeMatchT3Colors(registry);
  const loginStates = {};
  const quotas = {};

  const readAccount = async (accountId) => {
    const acc = accounts.find((a) => a.id === accountId);
    if (!acc) return {};
    const login = accountLoginState(acc, now);
    loginStates[accountId] = login;
    const cached = lastSharedQuota(acc.id);
    if (cached) {
      quotas[accountId] = cached;
      return { login, quota: cached };
    }
    if (!PROVIDERS[acc.provider]?.quota) return { login };
    const quota = await sharedProviderQuota(acc, {
      fetchImpl,
      usageSource: settings?.usageSources?.[acc.id] ?? null,
      now,
    });
    quotas[accountId] = quota;
    return { login, quota };
  };

  // Read every candidate's account state so we can compute accurate candidatesRemaining,
  // headroom, and earliest resetsAt across the pool.
  await Promise.all([...new Set(matchingLanes.map((l) => l.accountId))].map(readAccount));

  const context = {
    now,
    loginStates,
    quotas,
    spendPolicies: settings?.spendPolicies ?? {},
    cooldowns: settings?.cooldowns ?? {},
    cooldownSince: settings?.cooldownSince ?? {},
    requirements: { provider },
  };

  const orderedLanes = ordersBySoonestReset(settings)
    ? soonestResetOrder(matchingLanes, context)
    : [...matchingLanes];

  const candidates = orderedLanes.map((lane) => {
    const acc = accounts.find((a) => a.id === lane.accountId);
    const stat = laneStatus(lane, context);
    const cred = inspectLaneLeaseCredential(lane, acc, settings, { allowFolder });
    // The hold `laneStatus` just judged, not the stored one: a cooldown the meter has
    // lifted must not go on being quoted as the time this lane comes back.
    const cooldownUntil = cooldownEnd(lane, context);
    const qInfo = computeQuotaHeadroom(quotas[lane.accountId], cooldownUntil, now);
    const usableStat = stat.status === 'available' || stat.status === 'quota-unknown';
    const leaseable = usableStat && cred.ready;
    return {
      lane,
      account: acc,
      stat,
      cred,
      qInfo,
      leaseable,
      color: acc?.color || (acc ? t3Colors[acc.id] : null) || defaultVendorColor(lane.harness),
    };
  });

  // Prefer 'available' lanes over 'quota-unknown' fallback lanes, matching selectLane.
  const availableReady = candidates.filter((c) => c.leaseable && c.stat.status === 'available');
  const fallbackReady = candidates.filter((c) => c.leaseable && c.stat.status === 'quota-unknown');
  const readyList = [...availableReady, ...fallbackReady];

  if (readyList.length === 0) {
    const missingTokenOnly = candidates.some(
      (c) => (c.stat.status === 'available' || c.stat.status === 'quota-unknown')
        && (c.cred.tokenStatus === 'needs-setup-token' || c.cred.tokenStatus === 'dead'),
    );
    const resetTimes = candidates
      .map((c) => toEpochMs(c.stat.resetsAt) ?? c.qInfo.resetsAtMs)
      .filter((t) => typeof t === 'number' && t > now)
      .sort((a, b) => a - b);
    const earliestResetMs = resetTimes[0] ?? null;
    const retryAfterSeconds = earliestResetMs
      ? Math.max(1, Math.ceil((earliestResetMs - now) / 1000))
      : 300;

    return {
      ok: false,
      contract: GATEWAY_CONTRACT_VERSION,
      reason: missingTokenOnly ? 'needs-setup-token' : 'no-healthy-lane',
      message: missingTokenOnly
        ? 'Healthy Claude lanes exist, but none have a live setup-token minted yet. Run: switchboard lane-token <laneId>'
        : 'No healthy lane is currently available.',
      retryAfterSeconds,
      resetsAt: earliestResetMs ? new Date(earliestResetMs).toISOString() : null,
      candidates,
    };
  }

  const chosen = readyList[0];
  const candidatesRemaining = Math.max(0, readyList.length - 1);
  const leaseId = 'lease_' + crypto.randomBytes(10).toString('hex');
  const harness = String(chosen.lane.harness || chosen.account?.provider || provider).toLowerCase();

  const lease = {
    ok: true,
    contract: GATEWAY_CONTRACT_VERSION,
    leaseId,
    laneId: chosen.lane.id,
    accountId: chosen.lane.accountId,
    accountLabel: chosen.account?.label ?? chosen.lane.accountId,
    accountColor: chosen.color,
    provider: chosen.lane.provider || harness,
    harness,
    binary: binaryForHarness(harness),
    billing: chosen.lane.billing || 'subscription',
    env: chosen.cred.env,
    ...(chosen.cred.codexHomeName ? { codexHomeName: chosen.cred.codexHomeName } : {}),
    tokenExpiresAt: chosen.cred.tokenExpiresAt ?? null,
    resetsAt: chosen.qInfo.resetsAt,
    headroom: chosen.qInfo.headroom,
    candidatesRemaining,
  };

  return {
    ...lease,
    candidates,
  };
}

/**
 * Summarize the active routing state for both Claude and Codex so the Gateway tab's
 * compact "Routing right now" strip can show the active lane, standby count, and whether
 * any Claude lane needs a setup-token minted.
 */
export async function resolveGatewayRoutes({
  registry = loadRegistry(),
  settings = loadSettings(),
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const [claudeSel, codexSel] = await Promise.all([
    selectBrokerLease({ provider: 'claude', registry, settings, now, fetchImpl }),
    selectBrokerLease({ provider: 'codex', registry, settings, now, fetchImpl }),
  ]);

  const summarize = (vendor, sel) => {
    const candidates = sel.candidates ?? [];
    const ready = candidates.filter((c) => c.leaseable);
    const primary = ready[0] ?? candidates[0] ?? null;
    const standby = ready.slice(1);
    const needsSetupTokenLanes = candidates
      .filter((c) => c.cred?.tokenStatus === 'needs-setup-token' || c.cred?.tokenStatus === 'dead')
      .map((c) => ({
        laneId: c.lane.id,
        accountId: c.lane.accountId,
        accountLabel: c.account?.label ?? c.lane.accountId,
        tokenStatus: c.cred.tokenStatus,
        deadReason: c.cred.deadReason ?? null,
      }));

    if (!primary) {
      // Check if there is an active account on the Accounts tab with no lane configured yet
      const fallbackAcc = activeAccount(registry, vendor);
      return {
        vendor,
        label: vendor === 'claude' ? 'Claude Code' : 'Codex',
        pathHint: '/v1/lease (' + vendor + ')',
        primary: fallbackAcc
          ? {
            accountId: fallbackAcc.id,
            accountLabel: fallbackAcc.label,
            color: fallbackAcc.color || defaultVendorColor(vendor),
            laneId: null,
            signedIn: accountLoginState(fallbackAcc, now)?.signedIn === true,
            tokenStatus: vendor === 'claude' ? 'no-lane' : 'worker-local-login',
            sessionPct: null,
            weekPct: null,
          }
          : null,
        standbyCount: 0,
        standbyLabels: [],
        totalCandidates: 0,
        needsSetupTokenLanes,
      };
    }

    return {
      vendor,
      label: vendor === 'claude' ? 'Claude Code' : 'Codex',
      pathHint: '/v1/lease (' + vendor + ')',
      primary: {
        accountId: primary.lane.accountId,
        accountLabel: primary.account?.label ?? primary.lane.accountId,
        color: primary.color,
        laneId: primary.lane.id,
        signedIn: primary.stat.status !== 'signed-out',
        leaseable: primary.leaseable,
        tokenStatus: primary.cred.tokenStatus,
        sessionPct: primary.qInfo.sessionUsed,
        weekPct: primary.qInfo.weekUsed,
        headroom: primary.qInfo.headroom,
        resetsAt: primary.qInfo.resetsAt,
      },
      standbyCount: standby.length,
      standbyLabels: standby.map((s) => s.account?.label ?? s.lane.accountId),
      totalCandidates: candidates.length,
      needsSetupTokenLanes,
    };
  };

  return {
    claude: summarize('claude', claudeSel),
    codex: summarize('codex', codexSel),
  };
}

/**
 * Apply a worker's POST /v1/lease/report outcome to settings.
 * Pure function: returns { settings, action, cooldownUntil, deadMarked }.
 */
export function applyLeaseReport(settings, report = {}, now = Date.now()) {
  const laneId = String(report?.laneId ?? '').trim();
  const outcome = String(report?.outcome ?? 'ok').trim().toLowerCase();
  const reason = String(report?.reason ?? '').trim();

  if (!laneId) {
    throw new Error('laneId is required in /v1/lease/report');
  }
  const laneExists = (settings?.lanes ?? []).some((l) => l.id === laneId);
  if (!laneExists) {
    throw new Error(`unknown laneId "${laneId}"`);
  }

  // 'ok' or 'error' (crash, kill, timeout) never penalizes or cools down the lane.
  if (outcome === 'ok' || outcome === 'error') {
    return {
      settings,
      action: 'none',
      cooldownUntil: null,
      deadMarked: false,
    };
  }

  if (outcome === 'exhausted' || outcome === 'rate-limited') {
    const parsedReset = toEpochMs(report?.resetsAt);
    // Only a reset time the vendor stated can later be matched to a meter, so only then is
    // the moment of the report kept. With none stated the hold is the short failover one.
    const stated = typeof parsedReset === 'number' && parsedReset > now;
    const cooldownUntil = stated ? parsedReset : now + DEFAULT_FAILOVER_COOLDOWN_MS;
    return {
      settings: holdLane(settings, laneId, cooldownUntil, stated ? now : null),
      action: 'cooldown',
      cooldownUntil,
      deadMarked: false,
    };
  }

  if (outcome === 'auth-failed') {
    // A Codex worker reporting that it has no local login for this account skips the lane
    // for that caller without cooling the lane down or marking any token dead.
    if (reason === 'no-local-login') {
      return {
        settings,
        action: 'skip-lane',
        excludeLaneId: laneId,
        cooldownUntil: null,
        deadMarked: false,
      };
    }

    if (settings?.laneTokens?.[laneId]) {
      const deadReason = reason || 'rejected during leased worker run';
      const next = markLaneTokenDead(settings, laneId, deadReason, now);
      return {
        settings: next,
        action: 'token-marked-dead',
        cooldownUntil: null,
        deadMarked: true,
      };
    }

    const cooldownUntil = now + DEFAULT_FAILOVER_COOLDOWN_MS;
    return {
      settings: holdLane(settings, laneId, cooldownUntil),
      action: 'cooldown',
      cooldownUntil,
      deadMarked: false,
    };
  }

  throw new Error(`unknown report outcome "${outcome}". Expected ok, exhausted, rate-limited, auth-failed, or error`);
}

function decodeJwtPayload(jwt) {
  if (typeof jwt !== 'string') return null;
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Read non-secret display metadata (email, workspace id, plan type) from an account's local
 * config folder for the read-only /v0/management/auth-files T3 Hub adapter.
 */
export function readAccountManagementMeta(account, readFile = fs.readFileSync) {
  if (!account?.home) {
    return { email: account?.label || account?.id || 'unknown', planType: null, workspaceId: null };
  }
  if (account.provider === 'claude') {
    try {
      const parsed = JSON.parse(readFile(path.join(account.home, '.claude.json'), 'utf8'));
      const oauth = parsed?.oauthAccount ?? {};
      const email = typeof oauth.emailAddress === 'string' && oauth.emailAddress.trim()
        ? oauth.emailAddress.trim()
        : (account.label || account.id);
      return { email, planType: null, workspaceId: null };
    } catch {
      return { email: account.label || account.id, planType: null, workspaceId: null };
    }
  }
  if (account.provider === 'codex') {
    try {
      const parsed = JSON.parse(readFile(path.join(account.home, 'auth.json'), 'utf8'));
      const tokens = parsed?.tokens ?? {};
      const idClaims = decodeJwtPayload(tokens.id_token) ?? {};
      const accessClaims = decodeJwtPayload(tokens.access_token) ?? {};
      const authClaim = idClaims['https://api.openai.com/auth']
        ?? accessClaims['https://api.openai.com/auth']
        ?? {};
      const profileClaim = accessClaims['https://api.openai.com/profile'] ?? {};
      const email = (typeof idClaims.email === 'string' && idClaims.email.trim())
        || (typeof profileClaim.email === 'string' && profileClaim.email.trim())
        || account.label
        || account.id;
      const workspaceId = (typeof authClaim.chatgpt_account_id === 'string' && authClaim.chatgpt_account_id.trim())
        || (typeof tokens.account_id === 'string' && tokens.account_id.trim())
        || null;
      const planType = (typeof authClaim.chatgpt_plan_type === 'string' && authClaim.chatgpt_plan_type.trim())
        || null;
      return { email, planType, workspaceId };
    } catch {
      return { email: account.label || account.id, planType: null, workspaceId: null };
    }
  }
  return { email: account.label || account.id, planType: null, workspaceId: null };
}

/**
 * Build the /v0/management/auth-files response payload from Switchboard's local registry.
 * Purely read-only metadata; no credentials or tokens are ever included.
 */
export function buildManagementAuthFiles({
  registry = loadRegistry(),
  now = Date.now(),
  readFile = fs.readFileSync,
} = {}) {
  const files = [];
  for (const acc of registry?.accounts ?? []) {
    if (acc.provider !== 'claude' && acc.provider !== 'codex') continue;
    const login = accountLoginState(acc, now);
    const meta = readAccountManagementMeta(acc, readFile);
    const entry = {
      id: acc.id,
      auth_index: acc.id,
      provider: acc.provider,
      email: meta.email || acc.label || acc.id,
      disabled: login?.signedIn === false,
    };
    if (acc.provider === 'codex' && (meta.workspaceId || meta.planType)) {
      entry.id_token = {
        ...(meta.workspaceId ? { chatgpt_account_id: meta.workspaceId } : {}),
        ...(meta.planType ? { plan_type: meta.planType, chatgpt_plan_type: meta.planType } : {}),
      };
    }
    files.push(entry);
  }
  return { files };
}

function toIsoStringOrNull(value) {
  const ms = toEpochMs(value);
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function toEpochSecondsOrNull(value) {
  const ms = toEpochMs(value);
  return typeof ms === 'number' && Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Synthesize a /v0/management/api-call response purely from Switchboard's own local quota
 * cache (sharedProviderQuota / lastSharedQuota), without proxying or spoofing upstream calls.
 */
export async function handleManagementApiCall({
  authIndex,
  url,
  registry = loadRegistry(),
  settings = loadSettings(),
  now = Date.now(),
  fetchImpl = fetch,
  readFile = fs.readFileSync,
} = {}) {
  const cleanId = String(authIndex ?? '').trim();
  const targetUrl = String(url ?? '').trim();
  const acc = (registry?.accounts ?? []).find((a) => a.id === cleanId);
  if (!acc) {
    return {
      status_code: 404,
      body: JSON.stringify({ error: `Unknown account "${cleanId}"` }),
    };
  }

  if (targetUrl.includes('/backend-api/wham/rate-limit-reset-credits')) {
    return {
      status_code: 200,
      body: JSON.stringify({ credits: [] }),
    };
  }

  let quota = lastSharedQuota(acc.id);
  if (!quota && PROVIDERS[acc.provider]?.quota) {
    quota = await sharedProviderQuota(acc, {
      fetchImpl,
      usageSource: settings?.usageSources?.[acc.id] ?? null,
      now,
    });
  }

  const windows = Array.isArray(quota?.windows) ? quota.windows : [];
  const sessionWin = windows.find((w) => w.key === 'session');
  const weekWin = windows.find((w) => w.key === 'week');

  if (acc.provider === 'claude' || targetUrl.includes('/api/oauth/usage')) {
    const fiveHour = sessionWin && sessionWin.usedPercent != null
      ? { utilization: Number(sessionWin.usedPercent), resets_at: toIsoStringOrNull(sessionWin.resetsAt) }
      : null;
    const sevenDay = weekWin && weekWin.usedPercent != null
      ? { utilization: Number(weekWin.usedPercent), resets_at: toIsoStringOrNull(weekWin.resetsAt) }
      : null;
    const limits = [];
    for (const w of windows) {
      if (!w || typeof w.key !== 'string' || !w.key.startsWith('week_') || w.usedPercent == null) continue;
      const modelDisplay = w.key === 'week_sonnet'
        ? 'Sonnet'
        : w.key === 'week_opus'
          ? 'Opus'
          : (w.label || w.key.replace(/^week_/, ''));
      limits.push({
        kind: 'weekly_scoped',
        percent: Number(w.usedPercent),
        resets_at: toIsoStringOrNull(w.resetsAt),
        scope: { model: { display_name: modelDisplay } },
      });
    }
    return {
      status_code: 200,
      body: JSON.stringify({
        five_hour: fiveHour,
        seven_day: sevenDay,
        limits,
      }),
    };
  }

  if (acc.provider === 'codex' || targetUrl.includes('/backend-api/wham/usage')) {
    const meta = readAccountManagementMeta(acc, readFile);
    const primaryWindow = sessionWin && sessionWin.usedPercent != null
      ? {
        used_percent: Number(sessionWin.usedPercent),
        reset_at: toEpochSecondsOrNull(sessionWin.resetsAt),
        limit_window_seconds: 18000,
      }
      : null;
    const secondaryWindow = weekWin && weekWin.usedPercent != null
      ? {
        used_percent: Number(weekWin.usedPercent),
        reset_at: toEpochSecondsOrNull(weekWin.resetsAt),
        limit_window_seconds: 604800,
      }
      : null;
    return {
      status_code: 200,
      body: JSON.stringify({
        plan_type: meta.planType || 'plus',
        rate_limit: {
          primary_window: primaryWindow,
          secondary_window: secondaryWindow,
        },
      }),
    };
  }

  return {
    status_code: 400,
    body: JSON.stringify({ error: `Unsupported management api-call URL "${targetUrl}"` }),
  };
}

/**
 * Extract the caller's presented sb-key-... token from x-api-key or Authorization: Bearer.
 */
export function extractPresentedKey(headers = {}) {
  const apiKey = headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) {
    return apiKey.trim();
  }
  const auth = headers['authorization'];
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1].trim();
  }
  return '';
}

/**
 * Build outgoing upstream headers for a metered API key pass-through request.
 * Subscription OAuth tokens are never passed through here.
 */
export function buildUpstreamHeaders(incomingHeaders = {}, vendor, token, upstreamHost) {
  const out = {};
  const strip = new Set([
    'host',
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'x-api-key',
    'authorization',
    'origin',
    'sec-fetch-mode',
    'sec-fetch-site',
    'sec-fetch-dest',
  ]);

  for (const [rawKey, value] of Object.entries(incomingHeaders ?? {})) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (strip.has(key)) continue;
    out[rawKey] = value;
  }

  out.host = upstreamHost;
  if (vendor === 'claude') {
    out['x-api-key'] = token;
    const hasVersion = Object.keys(out).some((k) => k.toLowerCase() === 'anthropic-version');
    if (!hasVersion) out['anthropic-version'] = '2023-06-01';
  } else {
    out.authorization = `Bearer ${token}`;
  }

  return out;
}

function readRequestBody(req, maxBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body exceeds maximum gateway limit'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJsonBody(buf) {
  if (!buf || buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw Object.assign(new Error('Request body is not valid JSON'), { status: 400 });
  }
}

function forwardUpstreamOnce({ targetBaseUrl, method, urlPath, headers, body, requestFn = null }) {
  return new Promise((resolve, reject) => {
    const targetUrl = new URL(urlPath, targetBaseUrl);
    const isHttps = targetUrl.protocol === 'https:';
    const requester = requestFn ?? (isHttps ? https.request : http.request);

    const reqHeaders = { ...headers };
    if (body && body.length > 0) {
      reqHeaders['content-length'] = String(body.length);
    } else {
      delete reqHeaders['content-length'];
    }

    const upstreamReq = requester(
      targetUrl,
      {
        method,
        headers: reqHeaders,
        timeout: 120_000,
      },
      (upstreamRes) => {
        resolve(upstreamRes);
      },
    );

    upstreamReq.on('timeout', () => {
      upstreamReq.destroy(new Error('Upstream request timed out'));
    });
    upstreamReq.on('error', (err) => {
      reject(err);
    });

    if (body && body.length > 0) {
      upstreamReq.write(body);
    }
    upstreamReq.end();
  });
}

function shouldFailoverStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 529;
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

/**
 * Create a self-contained Switchboard Gateway & Lease Broker server.
 * Supports:
 * - GET /v1/info
 * - GET / POST /v1/lease
 * - POST /v1/lease/report
 * - GET /v1/switchboard/status
 * - POST /v1/messages & /v1/responses (strictly for metered API-key lanes)
 */
export function createGatewayServer({
  getSettings = loadSettings,
  setSettings = saveSettings,
  getRegistry = loadRegistry,
  upstreamTargets = UPSTREAM_TARGETS,
  requestFn = null,
  fetchImpl = fetch,
  mcpHub = null,
  nowFn = () => Date.now(),
} = {}) {
  let server = null;
  let listeningPort = null;
  let listeningHost = null;
  const sockets = new Set();
  const events = [];
  const hub = mcpHub ?? createMcpHub({ fetchImpl, nowFn });

  function pushEvent(ev) {
    const scope = ev.scope ?? (ev.remoteAddress ? classifyRemoteAddress(ev.remoteAddress) : 'local');
    let accountColor = ev.accountColor ?? null;
    if (!accountColor && ev.accountId) {
      try {
        const reg = getRegistry();
        const acc = (reg?.accounts ?? []).find((a) => a.id === ev.accountId);
        accountColor = acc?.color ?? null;
      } catch {}
    }
    events.unshift({ ...ev, scope, accountColor });
    if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  }

  async function handleRequest(req, res) {
    const now = nowFn();
    const remoteAddress = normalizeRemoteAddress(req.socket?.remoteAddress ?? '');
    const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 120);
    const method = String(req.method ?? 'GET').toUpperCase();
    const urlPath = String(req.url ?? '/');

    // Reject browser-originated requests outright (no CORS, no browser probing).
    if (req.headers.origin) {
      pushEvent({
        time: now,
        keyId: null,
        keyLabel: 'browser-rejected',
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor: null,
        accountId: null,
        accountLabel: null,
        laneId: null,
        failoverFromLaneId: null,
        status: 403,
        outcome: 'Browser Origin blocked',
      });
      return sendJson(res, 403, {
        ok: false,
        error: {
          type: 'forbidden',
          message: 'Browser requests are not permitted on the Switchboard Gateway.',
        },
      });
    }

    const settings = getSettings();
    const presentedToken = extractPresentedKey(req.headers);
    const verification = verifyGatewayKey(settings, presentedToken, remoteAddress);
    if (!verification.ok) {
      pushEvent({
        time: now,
        keyId: verification.keyId ?? null,
        keyLabel: verification.keyLabel ?? 'unverified',
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor: null,
        accountId: null,
        accountLabel: null,
        laneId: null,
        failoverFromLaneId: null,
        status: verification.status,
        outcome: verification.reason,
      });
      return sendJson(res, verification.status, {
        ok: false,
        error: {
          type: verification.status === 401 ? 'authentication_error' : 'permission_error',
          message: verification.message,
        },
      });
    }

    const routeKind = routeVendorForPath(urlPath);
    if (!routeKind) {
      pushEvent({
        time: now,
        keyId: verification.key.id,
        keyLabel: verification.key.label,
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor: null,
        accountId: null,
        accountLabel: null,
        laneId: null,
        failoverFromLaneId: null,
        status: 404,
        outcome: 'Unsupported route',
      });
      return sendJson(res, 404, {
        ok: false,
        error: {
          type: 'not_found_error',
          message: `Switchboard Gateway does not route ${urlPath}. Use /v1/info, /v1/lease, /v1/lease/report, or metered /v1/messages and /v1/responses.`,
        },
      });
    }

    const registry = getRegistry();

    // 1. GET /v1/info
    if (routeKind === 'info') {
      const gw = normalizeGatewaySettings(settings.gateway);
      const activePort = listeningPort ?? gw.port ?? DEFAULT_GATEWAY_PORT;
      const addresses = collectBoundAddresses(activePort);
      return sendJson(res, 200, {
        ok: true,
        contract: GATEWAY_CONTRACT_VERSION,
        port: activePort,
        scope: gw.scope,
        bindHost: listeningHost ?? (gw.scope === 'localhost' ? '127.0.0.1' : '0.0.0.0'),
        displayHost: detectGatewayHostIp(gw.scope),
        addresses,
      });
    }

    // 2. GET /v1/switchboard/status
    if (routeKind === 'status') {
      const routes = await resolveGatewayRoutes({ registry, settings, now, fetchImpl });
      pushEvent({
        time: now,
        keyId: verification.key.id,
        keyLabel: verification.key.label,
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor: 'status',
        accountId: null,
        accountLabel: 'Gateway Status',
        laneId: null,
        failoverFromLaneId: null,
        status: 200,
        outcome: '200 OK',
      });
      return sendJson(res, 200, { ok: true, contract: GATEWAY_CONTRACT_VERSION, routes });
    }

    // 3. GET or POST /v1/lease
    if (routeKind === 'lease') {
      let params = {};
      if (method === 'POST') {
        try {
          const rawBody = await readRequestBody(req, 64 * 1024);
          params = parseJsonBody(rawBody);
        } catch (err) {
          return sendJson(res, err.status || 400, {
            ok: false,
            error: { type: 'invalid_request_error', message: String(err.message || err) },
          });
        }
      } else {
        const parsedUrl = new URL(urlPath, 'http://127.0.0.1');
        params = {
          provider: parsedUrl.searchParams.get('provider') || parsedUrl.searchParams.get('harness') || 'claude',
          account: parsedUrl.searchParams.get('account') || null,
          harnesses: parsedUrl.searchParams.get('harnesses')
            ? parsedUrl.searchParams.get('harnesses').split(',').map((s) => s.trim()).filter(Boolean)
            : null,
          excludeLanes: parsedUrl.searchParams.get('excludeLanes')
            ? parsedUrl.searchParams.get('excludeLanes').split(',').map((s) => s.trim()).filter(Boolean)
            : [],
          allowFolder: parsedUrl.searchParams.get('allowFolder') === 'true',
        };
      }

      const wantedProvider = params.provider || params.harness || 'claude';
      const allowFolder = Boolean(params.allowFolder) && classifyRemoteAddress(remoteAddress) === 'localhost';
      const result = await selectBrokerLease({
        provider: wantedProvider,
        account: params.account || null,
        harnesses: Array.isArray(params.harnesses) ? params.harnesses : null,
        excludeLanes: Array.isArray(params.excludeLanes) ? params.excludeLanes : [],
        allowFolder,
        registry,
        settings,
        now,
        fetchImpl,
      });

      if (!result.ok) {
        pushEvent({
          time: now,
          keyId: verification.key.id,
          keyLabel: verification.key.label,
          remoteAddress,
          method,
          path: urlPath,
          userAgent,
          vendor: wantedProvider,
          accountId: null,
          accountLabel: null,
          laneId: null,
          failoverFromLaneId: null,
          status: 503,
          outcome: result.reason,
        });
        const extraHeaders = result.retryAfterSeconds != null
          ? { 'retry-after': String(result.retryAfterSeconds) }
          : {};
        return sendJson(res, 503, {
          ok: false,
          contract: GATEWAY_CONTRACT_VERSION,
          reason: result.reason,
          message: result.message,
          retryAfterSeconds: result.retryAfterSeconds,
          resetsAt: result.resetsAt,
        }, extraHeaders);
      }

      if (method === 'POST') {
        try {
          const latest = getSettings();
          const updated = recordGatewayKeyUse(latest, verification.key.id, {
            accountId: result.accountId,
            laneId: result.laneId,
            from: classifyRemoteAddress(remoteAddress),
            now,
          });
          setSettings(updated);
        } catch {
          // best-effort usage counter update
        }
      }

      pushEvent({
        time: now,
        keyId: verification.key.id,
        keyLabel: verification.key.label,
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor: result.provider,
        accountId: result.accountId,
        accountLabel: result.accountLabel,
        accountColor: result.accountColor,
        laneId: result.laneId,
        failoverFromLaneId: null,
        status: 200,
        outcome: `Leased (${result.laneId})`,
      });

      const { candidates: _internal, accountColor: _color, ...publicLease } = result;
      return sendJson(res, 200, publicLease);
    }

    // 4. POST /v1/lease/report
    if (routeKind === 'report') {
      if (method !== 'POST') {
        return sendJson(res, 405, {
          ok: false,
          error: { type: 'method_not_allowed', message: 'Use POST for /v1/lease/report' },
        });
      }
      let bodyObj;
      try {
        const rawBody = await readRequestBody(req, 64 * 1024);
        bodyObj = parseJsonBody(rawBody);
      } catch (err) {
        return sendJson(res, err.status || 400, {
          ok: false,
          error: { type: 'invalid_request_error', message: String(err.message || err) },
        });
      }

      try {
        const latest = getSettings();
        const applied = applyLeaseReport(latest, bodyObj, now);
        if (applied.settings !== latest) {
          setSettings(applied.settings);
        }
        const lane = (latest.lanes ?? []).find((l) => l.id === bodyObj.laneId);
        const acc = registry.accounts.find((a) => a.id === lane?.accountId);
        const isFailoverTrigger = applied.action === 'cooldown' || applied.action === 'token-marked-dead' || applied.action === 'skip-lane';
        pushEvent({
          time: now,
          keyId: verification.key.id,
          keyLabel: verification.key.label,
          remoteAddress,
          method,
          path: urlPath,
          userAgent,
          vendor: lane?.harness ?? null,
          accountId: acc?.id ?? lane?.accountId ?? null,
          accountLabel: acc?.label ?? lane?.accountId ?? null,
          laneId: bodyObj.laneId,
          failoverFromLaneId: isFailoverTrigger ? bodyObj.laneId : null,
          failoverFromLabel: isFailoverTrigger ? (acc?.label ?? bodyObj.laneId) : null,
          status: 200,
          outcome: `Report: ${bodyObj.outcome || 'ok'}${applied.action !== 'none' ? ` (${applied.action})` : ''}`,
        });
        return sendJson(res, 200, {
          ok: true,
          contract: GATEWAY_CONTRACT_VERSION,
          leaseId: bodyObj.leaseId ?? null,
          laneId: bodyObj.laneId,
          action: applied.action,
          cooldownUntil: applied.cooldownUntil ? new Date(applied.cooldownUntil).toISOString() : null,
          deadMarked: applied.deadMarked,
          ...(applied.excludeLaneId ? { excludeLaneId: applied.excludeLaneId } : {}),
        });
      } catch (err) {
        return sendJson(res, 400, {
          ok: false,
          error: { type: 'invalid_request_error', message: String(err.message || err) },
        });
      }
    }

    // 4b. Read-only T3 Hub management adapter (/v0/management/*)
    // Serves account list and cached quota snapshots locally without proxying upstream calls.
    if (routeKind === 'management') {
      const cleanPath = urlPath.split('?')[0];
      const registry = getRegistry();

      if (cleanPath === '/v0/management/auth-files' && method === 'GET') {
        const payload = buildManagementAuthFiles({ registry, now });
        pushEvent({
          time: now,
          keyId: verification.key.id,
          keyLabel: verification.key.label,
          remoteAddress,
          method,
          path: cleanPath,
          userAgent,
          vendor: null,
          accountId: null,
          accountLabel: null,
          laneId: null,
          failoverFromLaneId: null,
          status: 200,
          outcome: `T3 Hub (${payload.files.length} accounts)`,
        });
        return sendJson(res, 200, payload);
      }

      if (cleanPath === '/v0/management/api-call' && method === 'POST') {
        let bodyObj;
        try {
          const rawBody = await readRequestBody(req, 64 * 1024);
          bodyObj = parseJsonBody(rawBody);
        } catch (err) {
          return sendJson(res, err.status || 400, {
            ok: false,
            error: { type: 'invalid_request_error', message: String(err.message || err) },
          });
        }
        const apiRes = await handleManagementApiCall({
          authIndex: bodyObj.auth_index,
          url: bodyObj.url,
          registry,
          settings,
          now,
          fetchImpl,
        });
        const acc = (registry?.accounts ?? []).find((a) => a.id === bodyObj.auth_index);
        pushEvent({
          time: now,
          keyId: verification.key.id,
          keyLabel: verification.key.label,
          remoteAddress,
          method,
          path: cleanPath,
          userAgent,
          vendor: acc?.provider ?? null,
          accountId: acc?.id ?? null,
          accountLabel: acc?.label ?? bodyObj.auth_index ?? null,
          accountColor: acc?.color ?? null,
          laneId: null,
          failoverFromLaneId: null,
          status: 200,
          outcome: `T3 Hub quota (${acc?.label ?? bodyObj.auth_index ?? 'account'})`,
        });
        return sendJson(res, 200, apiRes);
      }

      if (cleanPath === '/v0/management/reset-quota' && method === 'POST') {
        let bodyObj = {};
        try {
          const rawBody = await readRequestBody(req, 64 * 1024);
          bodyObj = parseJsonBody(rawBody);
        } catch {
          bodyObj = {};
        }
        const targetAccId = String(bodyObj.auth_index ?? '').trim();
        const latest = getSettings();
        const laneIds = (latest.lanes ?? [])
          .filter((lane) => !targetAccId || lane.accountId === targetAccId)
          .map((lane) => lane.id);
        const { settings: released, cleared } = releaseLanes(latest, laneIds);
        if (cleared > 0) {
          setSettings(released);
        }
        return sendJson(res, 200, { ok: true, cleared });
      }

      return sendJson(res, 404, {
        ok: false,
        error: { type: 'not_found_error', message: `Unknown management endpoint "${cleanPath}"` },
      });
    }

    // 4c. MCP Tool Relay (/v1/mcp) & Streaming File Transfer (/v1/mcp/files)
    if (routeKind === 'mcp') {
      if (method !== 'POST') {
        return sendJson(res, 405, {
          ok: false,
          error: { type: 'method_not_allowed', message: 'Use POST for /v1/mcp' },
        });
      }
      let rpcPayload;
      try {
        const rawBody = await readRequestBody(req, 8 * 1024 * 1024);
        rpcPayload = JSON.parse(rawBody.toString('utf8'));
      } catch (err) {
        return sendJson(res, err.status || 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: String(err.message || err) },
        });
      }

      const callerKind = classifyMcpCaller({
        key: verification.key,
        remoteAddress,
        settings,
      });
      const gw = normalizeGatewaySettings(settings.gateway);
      const activePort = listeningPort ?? gw.port ?? DEFAULT_GATEWAY_PORT;
      const rawHostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
      const hostHeader = /^[A-Za-z0-9._:\-[\]]+$/.test(rawHostHeader)
        ? rawHostHeader
        : `127.0.0.1:${activePort}`;
      const baseUrl = `http://${hostHeader}`;

      if (Array.isArray(rpcPayload)) {
        const replies = [];
        let lastSummary = null;
        for (const item of rpcPayload) {
          const handled = await hub.handleJsonRpc(item, {
            callerKind,
            keyId: verification.key.id,
            baseUrl,
          });
          if (handled.response) replies.push(handled.response);
          if (handled.summary) lastSummary = handled.summary;
        }
        if (lastSummary) {
          pushEvent({
            time: now,
            keyId: verification.key.id,
            keyLabel: verification.key.label,
            remoteAddress,
            method,
            path: '/v1/mcp',
            userAgent,
            vendor: null,
            accountId: null,
            accountLabel: null,
            laneId: null,
            failoverFromLaneId: null,
            status: 200,
            outcome: lastSummary,
          });
        }
        if (!replies.length) return sendJson(res, 202, { ok: true });
        return sendJson(res, 200, replies);
      }

      const handled = await hub.handleJsonRpc(rpcPayload, {
        callerKind,
        keyId: verification.key.id,
        baseUrl,
      });

      if (rpcPayload?.method === 'tools/call') {
        try {
          const latest = getSettings();
          setSettings(recordGatewayKeyUse(latest, verification.key.id, {
            from: classifyRemoteAddress(remoteAddress),
            now,
          }));
        } catch { /* best-effort counter */ }
      }

      if (handled.summary && handled.summary !== 'MCP initialize') {
        pushEvent({
          time: now,
          keyId: verification.key.id,
          keyLabel: verification.key.label,
          remoteAddress,
          method,
          path: '/v1/mcp',
          userAgent,
          vendor: null,
          accountId: null,
          accountLabel: null,
          laneId: null,
          failoverFromLaneId: null,
          status: 200,
          outcome: handled.summary,
        });
      }

      if (!handled.response) {
        return sendJson(res, 202, { ok: true });
      }
      return sendJson(res, 200, handled.response);
    }

    if (routeKind === 'mcp-files') {
      const cleanPath = urlPath.split('?')[0];
      if (method === 'POST' && cleanPath === '/v1/mcp/files') {
        const rawName = String(req.headers['x-switchboard-filename'] ?? 'upload.bin');
        const mimeType = String(req.headers['content-type'] ?? 'application/octet-stream');
        try {
          const staged = await hub.fileStore.stageUpload(req, {
            fileName: rawName,
            mimeType,
            keyId: verification.key.id,
          });
          pushEvent({
            time: now,
            keyId: verification.key.id,
            keyLabel: verification.key.label,
            remoteAddress,
            method,
            path: cleanPath,
            userAgent,
            vendor: null,
            accountId: null,
            accountLabel: null,
            laneId: null,
            failoverFromLaneId: null,
            status: 200,
            outcome: 'MCP file uploaded',
          });
          return sendJson(res, 200, {
            ok: true,
            fileId: staged.fileId,
            fileName: staged.fileName,
            mimeType: staged.mimeType,
            bytes: staged.bytes,
            url: staged.url,
          });
        } catch (err) {
          return sendJson(res, err.status || 400, {
            ok: false,
            error: { type: 'invalid_request_error', message: String(err.message || err) },
          });
        }
      }

      if (method === 'GET' && cleanPath.startsWith('/v1/mcp/files/')) {
        let fileId;
        try {
          fileId = decodeURIComponent(cleanPath.slice('/v1/mcp/files/'.length));
        } catch {
          return sendJson(res, 400, {
            ok: false,
            error: { type: 'invalid_request_error', message: 'Invalid file stream path.' },
          });
        }
        const opened = await hub.fileStore.openForRead(fileId, verification.key.id);
        if (!opened) {
          return sendJson(res, 404, {
            ok: false,
            error: { type: 'not_found_error', message: 'MCP file stream not found or expired.' },
          });
        }
        if (opened.forbidden) {
          return sendJson(res, 403, {
            ok: false,
            error: { type: 'permission_error', message: 'This file stream belongs to another access key.' },
          });
        }
        const headers = {
          'content-type': opened.mimeType || 'application/octet-stream',
          'content-disposition': `attachment; filename="${String(opened.fileName || 'file.bin').replace(/["\r\n]/g, '_')}"`,
          'cache-control': 'no-store',
        };
        if (Number.isFinite(opened.contentLength) && opened.contentLength >= 0) {
          headers['content-length'] = String(opened.contentLength);
        }
        res.writeHead(200, headers);
        opened.stream.on('error', () => {
          try { res.destroy(); } catch { /* ignore */ }
          opened.cleanup?.();
        });
        res.on('close', () => {
          opened.cleanup?.();
        });
        opened.stream.pipe(res);
        return;
      }

      return sendJson(res, 405, {
        ok: false,
        error: { type: 'method_not_allowed', message: 'Use POST /v1/mcp/files or GET /v1/mcp/files/<id>' },
      });
    }

    // 5. Metered-only pass-through (/v1/messages for claude, /v1/responses for codex).
    // Subscription lanes are never proxied here so consumer OAuth headers are never rewritten.
    const vendor = routeKind;
    const meteredPool = narrowPool(settings?.lanes ?? [], { provider: vendor })
      .filter((l) => l.billing === 'metered');

    if (meteredPool.length === 0) {
      pushEvent({
        time: now,
        keyId: verification.key.id,
        keyLabel: verification.key.label,
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor,
        accountId: null,
        accountLabel: null,
        laneId: null,
        failoverFromLaneId: null,
        status: 400,
        outcome: 'Use /v1/lease for subscription lanes',
      });
      return sendJson(res, 400, {
        ok: false,
        error: {
          type: 'invalid_request_error',
          message: `Pass-through on ${urlPath} is only enabled for metered API-key lanes. For subscription lanes, request a credential lease from POST /v1/lease so the native CLI connects directly to the vendor.`,
        },
      });
    }

    let body;
    try {
      body = await readRequestBody(req);
    } catch (err) {
      const code = err?.status || 400;
      return sendJson(res, code, {
        ok: false,
        error: { type: 'invalid_request_error', message: String(err?.message || err) },
      });
    }

    const sel = await selectBrokerLease({
      provider: vendor,
      registry,
      settings: { ...settings, lanes: meteredPool },
      now,
      fetchImpl,
    });
    const readyCandidates = (sel.candidates ?? []).filter((c) => c.leaseable && c.cred.token);

    if (readyCandidates.length === 0) {
      pushEvent({
        time: now,
        keyId: verification.key.id,
        keyLabel: verification.key.label,
        remoteAddress,
        method,
        path: urlPath,
        userAgent,
        vendor,
        accountId: null,
        accountLabel: null,
        laneId: null,
        failoverFromLaneId: null,
        status: 503,
        outcome: `No ready metered ${vendor} lane`,
      });
      return sendJson(res, 503, {
        ok: false,
        error: {
          type: 'service_unavailable',
          message: sel.message || `No metered ${vendor} lane with remaining budget and API key is available.`,
        },
      });
    }

    const targetBaseUrl = upstreamTargets[vendor] || UPSTREAM_TARGETS[vendor];
    const upstreamHost = new URL(targetBaseUrl).host;

    let chosen = readyCandidates[0];
    let failoverFrom = null;
    let upstreamRes = null;

    for (let attempt = 0; attempt < Math.min(readyCandidates.length, 2); attempt += 1) {
      const candidate = readyCandidates[attempt];
      chosen = candidate;
      const outHeaders = buildUpstreamHeaders(req.headers, vendor, candidate.cred.token, upstreamHost);
      try {
        const resAttempt = await forwardUpstreamOnce({
          targetBaseUrl,
          method,
          urlPath,
          headers: outHeaders,
          body,
          requestFn,
        });

        if (
          attempt === 0
          && readyCandidates.length > 1
          && shouldFailoverStatus(resAttempt.statusCode)
        ) {
          resAttempt.resume();
          failoverFrom = candidate;
          if (candidate.lane?.id) {
            try {
              setSettings(holdLane(getSettings(), candidate.lane.id, now + DEFAULT_FAILOVER_COOLDOWN_MS));
            } catch {
              // best-effort cooldown update
            }
          }
          continue;
        }

        upstreamRes = resAttempt;
        break;
      } catch (err) {
        if (attempt === 0 && readyCandidates.length > 1) {
          failoverFrom = candidate;
          continue;
        }
        pushEvent({
          time: now,
          keyId: verification.key.id,
          keyLabel: verification.key.label,
          remoteAddress,
          method,
          path: urlPath,
          userAgent,
          vendor,
          accountId: candidate.lane.accountId,
          accountLabel: candidate.account?.label ?? candidate.lane.accountId,
          laneId: candidate.lane.id,
          failoverFromLaneId: failoverFrom?.lane?.id ?? null,
          status: 502,
          outcome: 'Upstream error',
        });
        return sendJson(res, 502, {
          ok: false,
          error: {
            type: 'bad_gateway',
            message: `Upstream ${vendor} request failed: ${String(err?.message || err)}`,
          },
        });
      }
    }

    const statusCode = upstreamRes?.statusCode ?? 502;
    try {
      const latest = getSettings();
      const updated = recordGatewayKeyUse(latest, verification.key.id, {
        accountId: chosen.lane.accountId,
        laneId: chosen.lane.id,
        from: classifyRemoteAddress(remoteAddress),
        now,
      });
      setSettings(updated);
    } catch {
      // best-effort usage counter update
    }

    const chosenLabel = chosen.account?.label ?? chosen.lane.accountId;
    const failoverLabel = failoverFrom ? (failoverFrom.account?.label ?? failoverFrom.lane.accountId) : null;
    const outcome = failoverFrom
      ? `Failover (${failoverLabel} -> ${chosenLabel})`
      : `${statusCode} ${statusCode >= 200 && statusCode < 300 ? 'OK' : 'Upstream'}`;

    pushEvent({
      time: now,
      keyId: verification.key.id,
      keyLabel: verification.key.label,
      remoteAddress,
      method,
      path: urlPath,
      userAgent,
      vendor,
      accountId: chosen.lane.accountId,
      accountLabel: chosenLabel,
      accountColor: chosen.color,
      laneId: chosen.lane.id,
      failoverFromLaneId: failoverFrom?.lane?.id ?? null,
      failoverFromLabel: failoverLabel,
      status: statusCode,
      outcome,
    });

    const responseHeaders = { ...upstreamRes.headers };
    delete responseHeaders['transfer-encoding'];
    responseHeaders['x-switchboard-account'] = chosen.lane.accountId;
    if (chosen.lane?.id) responseHeaders['x-switchboard-lane'] = chosen.lane.id;
    if (failoverFrom) responseHeaders['x-switchboard-failover-from'] = failoverFrom.lane.accountId;

    res.writeHead(statusCode, responseHeaders);
    upstreamRes.pipe(res);
  }

  async function start({ port = null, scope = null } = {}) {
    const current = getSettings();
    const gw = normalizeGatewaySettings(current.gateway);
    const targetPort = port != null ? normalizeGatewayPort(port) : gw.port;
    const targetScope = scope != null ? normalizeGatewayScope(scope) : gw.scope;
    const bindHost = targetScope === 'localhost' ? '127.0.0.1' : '0.0.0.0';

    if (server && listeningPort === targetPort && listeningHost === bindHost) {
      return status();
    }
    if (server) {
      await stop();
    }

    await new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            sendJson(res, 500, {
              ok: false,
              error: { type: 'internal_error', message: String(err?.message || err) },
            });
          } else {
            res.end();
          }
        });
      });

      srv.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      });

      const onError = (err) => {
        srv.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        srv.removeListener('error', onError);
        server = srv;
        const addr = srv.address();
        listeningPort = typeof addr === 'object' && addr ? addr.port : targetPort;
        listeningHost = bindHost;
        resolve();
      };

      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(targetPort, bindHost);
    });

    return status();
  }

  async function stop() {
    if (!server) return status();
    const srv = server;
    server = null;
    listeningPort = null;
    listeningHost = null;
    for (const socket of sockets) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    sockets.clear();
    await hub.close().catch(() => {});
    await new Promise((resolve) => {
      srv.close(() => resolve());
    });
    return status();
  }

  async function status() {
    const settings = getSettings();
    const registry = getRegistry();
    const gw = normalizeGatewaySettings(settings.gateway);
    const activePort = listeningPort ?? gw.port ?? DEFAULT_GATEWAY_PORT;
    const displayHost = detectGatewayHostIp(gw.scope);
    const addresses = collectBoundAddresses(activePort);
    const routes = await resolveGatewayRoutes({ registry, settings, now: nowFn(), fetchImpl });
    const keys = listGatewayKeys(settings, nowFn()).map((k) => {
      const acc = registry.accounts.find((a) => a.id === k.lastAccountId);
      return {
        ...k,
        lastAccountLabel: acc?.label ?? k.lastAccountId ?? null,
        lastAccountColor: acc?.color ?? null,
      };
    });
    return {
      contract: GATEWAY_CONTRACT_VERSION,
      running: Boolean(server),
      enabled: gw.enabled,
      port: activePort,
      scope: gw.scope,
      scopes: GATEWAY_SCOPES,
      bindHost: listeningHost ?? (gw.scope === 'localhost' ? '127.0.0.1' : '0.0.0.0'),
      displayHost,
      endpointUrl: `http://${displayHost}:${activePort}`,
      localhostUrl: `http://127.0.0.1:${activePort}`,
      addresses,
      routes,
      keys,
      events: [...events],
    };
  }

  return {
    start,
    stop,
    status,
    isRunning: () => Boolean(server),
    events: () => [...events],
    mcpHub: hub,
  };
}

function runPipedCommand(file, args, stdinBuffer, spawnImpl = spawn, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let settled = false;
    const child = spawnImpl(file, args, {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error(`${file} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdout = Buffer.concat([stdout, Buffer.from(chunk)]);
    });
    child.stderr?.on('data', (chunk) => {
      stderr = Buffer.concat([stderr, Buffer.from(chunk)]);
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });

    if (stdinBuffer && stdinBuffer.length > 0) {
      child.stdin.write(stdinBuffer);
    }
    child.stdin.end();
  });
}

export function parseWslDistroList(rawBuffer) {
  if (!rawBuffer || rawBuffer.length === 0) return [];
  const text = rawBuffer.includes(0)
    ? rawBuffer.toString('utf16le')
    : rawBuffer.toString('utf8');
  return text
    .replace(/\uFEFF/g, '')
    .replace(/\0/g, '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !/^docker-desktop(-data)?$/i.test(s));
}

/**
 * Where the wrapper lives inside a distro, as bash sees it. `switchboard-lease` itself and
 * the callers that start it (the AI bridge, T3) look for it there.
 */
const WSL_WRAPPER_PATH = '$HOME/.local/bin/switchboard-lease';

/**
 * The wrapper install inside one distro, as one bash script fed the wrapper on stdin. It
 * prints one word and the path (and a symlink's target), which parseWrapperInstallOutput
 * turns into a status. A symlink is left alone unless `replace` is set: on a developer's
 * machine it points into a Switchboard checkout, and writing through it would overwrite
 * that file (found 2026-11-01). A copy that already matches is left untouched, so the tray
 * can run this at every start without churning the file. Run with `--exec`, so wsl.exe
 * hands the script to bash as given instead of through the distro's login shell, which
 * reads quotes and `$` a second time.
 */
export function wrapperInstallScript(replace = false) {
  return [
    'set -u',
    'mkdir -p "$HOME/.local/bin"',
    `p="${WSL_WRAPPER_PATH}"`,
    'tmp=$(mktemp "$HOME/.local/bin/.switchboard-lease.XXXXXX") || exit 1',
    'cat > "$tmp" || exit 1',
    'if [ -L "$p" ]; then',
    `  if [ "${replace ? 1 : 0}" = 1 ]; then rm -f "$p" && mv "$tmp" "$p" && chmod 755 "$p" && printf "replaced %s" "$p"; else t=$(readlink -f "$p"); rm -f "$tmp"; printf "symlink %s -> %s" "$p" "$t"; fi`,
    'elif [ -f "$p" ] && cmp -s "$tmp" "$p"; then rm -f "$tmp"; chmod 755 "$p"; printf "unchanged %s" "$p"',
    'elif [ -f "$p" ]; then mv "$tmp" "$p" && chmod 755 "$p" && printf "updated %s" "$p"',
    'else mv "$tmp" "$p" && chmod 755 "$p" && printf "installed %s" "$p"',
    'fi',
  ].join('\n');
}

const KEY_INSTALL_SCRIPT = 'mkdir -p "$HOME/.config/switchboard" && umask 077 && cat > "$HOME/.config/switchboard/client-key"';

/**
 * What wrapperInstallScript printed, as a status: `installed`, `updated`, `unchanged`,
 * `replaced`, `symlink-kept` (with the link's target), or `failed` when the script did not
 * finish or printed something else.
 */
export function parseWrapperInstallOutput(text, code = 0) {
  const lines = String(text ?? '').replace(/\0/g, '').trim().split(/\r?\n/).filter((l) => l.length > 0);
  const line = lines.length ? lines[lines.length - 1] : '';
  const m = /^(installed|updated|unchanged|replaced|symlink) (\S+)(?: -> (.+))?$/.exec(line);
  if (code !== 0 || !m) return { wrapper: 'failed', path: null, target: null };
  return { wrapper: m[1] === 'symlink' ? 'symlink-kept' : m[1], path: m[2], target: m[3] ?? null };
}

/**
 * What wsl.exe prints when it answers for certain that there is nothing to list: WSL itself is
 * not installed, or it has no distribution. Matched on these phrases, because any other
 * failure says nothing about whether WSL is there.
 */
const WSL_NONE_PHRASES = [/has no installed distributions/i, /Subsystem for Linux is not installed/i];

/**
 * The WSL distros on this computer, Docker's left out, or null when wsl.exe could not be
 * asked: it timed out (5 seconds), failed in a way that says nothing, or would not start for
 * a reason other than not being there. An empty list is a real answer: no wsl.exe, or wsl.exe
 * saying WSL or a distribution is not installed. The setup steps tell the two apart, so a
 * listing that failed is never shown as "No WSL was found".
 */
export async function readWslDistros(spawnImpl = spawn, { timeoutMs = 5000 } = {}) {
  let listRes;
  try {
    listRes = await runPipedCommand('wsl.exe', ['--list', '--quiet'], null, spawnImpl, timeoutMs);
  } catch (e) {
    return e?.code === 'ENOENT' ? [] : null;
  }
  if (listRes.code === 0) return parseWslDistroList(listRes.stdout);
  const said = `${parseWslDistroList(listRes.stdout).join('\n')}\n${parseWslDistroList(listRes.stderr).join('\n')}`;
  return WSL_NONE_PHRASES.some((p) => p.test(said)) ? [] : null;
}

/** The WSL distros for putting a key or the wrapper in place: a listing that failed reaches none. */
export async function listWslDistros(spawnImpl = spawn) {
  return (await readWslDistros(spawnImpl)) ?? [];
}

function readLeaseScript(leaseScriptPath) {
  if (!leaseScriptPath || !fs.existsSync(leaseScriptPath)) return '';
  return fs.readFileSync(leaseScriptPath, 'utf8').replace(/\r\n/g, '\n');
}

async function installWrapperInDistro(distro, leaseScript, { replaceSymlink = false, spawnImpl = spawn } = {}) {
  try {
    const res = await runPipedCommand(
      'wsl.exe',
      ['-d', distro, '--exec', 'bash', '-c', wrapperInstallScript(replaceSymlink)],
      Buffer.from(leaseScript, 'utf8'),
      spawnImpl,
      8000,
    );
    return parseWrapperInstallOutput(res.stdout.toString('utf8'), res.code);
  } catch {
    return { wrapper: 'failed', path: null, target: null };
  }
}

/**
 * One-click provisioning of the Switchboard client key and `switchboard-lease` wrapper:
 * - Writes `~/.config/switchboard/client-key` (mode 0600) in the local user home directory.
 * - On Windows with WSL installed, writes `~/.config/switchboard/client-key` (mode 0600)
 *   and `~/.local/bin/switchboard-lease` (mode 0755) inside each non-Docker WSL distro,
 *   streaming the key over stdin so it never appears on a command line.
 * `distros` reports each distro: whether its key file was written, and what happened to
 * the wrapper (installed, updated, unchanged, symlink-kept, replaced, failed, or
 * not-provided when no wrapper file was given). `wslDistros` and `wslBinaryPath` stay as
 * the Gateway tab reads them. `replaceSymlink` replaces a symlinked wrapper with a copy;
 * by default it is kept and reported with its target.
 *
 * On Windows it then saves, with the rest of the settings, which stored key it put into WSL
 * and which distros took it (saveWslKeyPut: the key's id, never the key). The window and
 * `switchboard gateway provision-client` put keys into WSL through here; T3 Code's own setup
 * of a WSL distro writes the same key file itself and saves the same record through the same
 * helper, so the record names the last key Switchboard put into WSL whoever put it, and step
 * 5 for WSL is ticked from it. A settings file that cannot be written costs only the record
 * (`wslRecorded` false), never the key that was already put in place.
 */
export async function provisionLocalAndWslClient({
  token,
  leaseScriptPath,
  homeDir = os.homedir(),
  platform = process.platform,
  spawnImpl = spawn,
  replaceSymlink = false,
  getSettings = loadSettings,
  setSettings = saveSettings,
  now = Date.now,
} = {}) {
  const cleanToken = String(token ?? '').trim();
  if (!cleanToken.startsWith('sb-key-')) {
    throw new Error('That is not a Switchboard access key (one starts sb-key-), so it cannot be put on this computer and in WSL.');
  }

  const localConfigDir = path.join(homeDir, '.config', 'switchboard');
  const localKeyPath = path.join(localConfigDir, 'client-key');
  fs.mkdirSync(localConfigDir, { recursive: true });
  fs.writeFileSync(localKeyPath, cleanToken + '\n', { encoding: 'utf8', mode: 0o600 });

  const leaseScript = readLeaseScript(leaseScriptPath);
  const distros = [];

  if (platform === 'win32') {
    for (const distro of await listWslDistros(spawnImpl)) {
      const entry = { name: distro, key: 'failed', wrapper: leaseScript ? 'failed' : 'not-provided', path: null, target: null };
      try {
        const keyRes = await runPipedCommand(
          'wsl.exe',
          ['-d', distro, '--exec', 'bash', '-c', KEY_INSTALL_SCRIPT],
          Buffer.from(cleanToken + '\n', 'utf8'),
          spawnImpl,
          8000,
        );
        entry.key = keyRes.code === 0 ? 'written' : 'failed';
      } catch {
        entry.key = 'failed';
      }
      if (entry.key === 'written' && leaseScript) {
        Object.assign(entry, await installWrapperInDistro(distro, leaseScript, { replaceSymlink, spawnImpl }));
      }
      distros.push(entry);
    }
  }

  const provisioned = distros.filter((d) => d.key === 'written');
  const wslRecorded = platform === 'win32'
    ? saveWslKeyPut({ token: cleanToken, distros: provisioned.map((d) => d.name), getSettings, setSettings, now: now() })
    : false;
  return {
    ok: true,
    localKeyPath,
    wslDistros: provisioned.map((d) => d.name),
    wslBinaryPath: provisioned.find((d) => d.path)?.path || '~/.local/bin/switchboard-lease',
    distros,
    wslRecorded,
  };
}

/**
 * Make an access key for the window: save it, then put it in place exactly as
 * `switchboard gateway provision-client` does, through provisionLocalAndWslClient, into this
 * computer's key file and every WSL distro, whatever its Who may connect. The window says
 * afterwards when WSL may be refused with the key; it does not decide where the key goes, so the
 * window and the command line cannot disagree. `save(settings)` stores the new settings
 * before anything is put in place, so a borrow right after it is accepted; `provision` is
 * provisionLocalAndWslClient (a fake in tests). The answer names the key and where it went
 * and never carries the key itself: the window gets the line with the key only through Copy,
 * which the main process puts on the clipboard. The command line makes its keys with
 * createGatewayKey and prints its own.
 */
export async function makeAccessKeyForWindow(settings, { label, scope } = {}, { save, provision, leaseScriptPath } = {}) {
  const { settings: next, key, secret } = createGatewayKey(settings, { label, scope });
  save(next);
  let provisioned = null;
  try {
    provisioned = await provision({ token: secret, leaseScriptPath });
  } catch {
    provisioned = null;
  }
  return { key, provisioned };
}

/**
 * The wrapper alone, into every distro, for the tray at startup: a distro provisioned by
 * an older Switchboard gets the current wrapper, a matching copy is left as it is, and a
 * symlink is never touched. No key is written, so nothing here needs the secret.
 */
export async function syncWslLeaseWrapper({
  leaseScriptPath,
  platform = process.platform,
  spawnImpl = spawn,
  replaceSymlink = false,
} = {}) {
  const leaseScript = readLeaseScript(leaseScriptPath);
  if (platform !== 'win32' || !leaseScript) return { distros: [] };
  const distros = [];
  for (const distro of await listWslDistros(spawnImpl)) {
    distros.push({ name: distro, ...(await installWrapperInDistro(distro, leaseScript, { replaceSymlink, spawnImpl })) });
  }
  return { distros };
}

/**
 * Calls `onChange` shortly after `file` is written by anyone: the CLI (`gateway enable`,
 * `gateway provision-client`), another tray, or a hand edit. Watches the folder, not the
 * file, because an atomic save replaces the file and a watcher on the old inode goes
 * quiet. Bursts of events for one save collapse into one call (`debounceMs`). Not
 * persistent, so the watcher never keeps a process alive on its own. `active` is false
 * when the folder cannot be watched; the caller then simply keeps the old behavior.
 */
export function createSettingsWatcher({
  file,
  onChange,
  watchImpl = fs.watch,
  debounceMs = 400,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const dir = path.dirname(file);
  const name = path.basename(file);
  let timer = null;
  let watcher = null;
  try {
    watcher = watchImpl(dir, { persistent: false }, (_event, filename) => {
      if (filename && String(filename) !== name) return;
      if (timer) clearTimer(timer);
      timer = setTimer(() => {
        timer = null;
        try {
          onChange();
        } catch {
          // the caller's own handler failed; the next change calls it again
        }
      }, debounceMs);
    });
    watcher?.on?.('error', () => {});
  } catch {
    watcher = null;
  }
  return {
    active: Boolean(watcher),
    close() {
      if (timer) clearTimer(timer);
      timer = null;
      try { watcher?.close(); } catch { /* already closed */ }
      watcher = null;
    },
  };
}
