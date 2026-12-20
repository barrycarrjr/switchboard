// Lending this computer's Codex and Antigravity sign-ins to the other places T3 Code runs.
//
// Claude is lent through the broker with a setup token. Codex and Antigravity have no such
// token, so their sign-in files are copied instead, and each needs its own rule to make a copy
// safe (measured on a LAN worker, 2026-12-18):
//
// - Codex keeps an access key that lasts about ten days and a renewal key that works once:
//   every renewal hands back a new renewal key and retires the old one. Two machines holding
//   the same renewal key sign each other out ("your refresh token was already used"). So only
//   this computer ever renews. The other machines get a copy whose renewal key is replaced by
//   a placeholder, which can never use up the real one, and this computer renews well before
//   the access key runs out and sends the new copy round. Codex re-reads its auth.json before
//   it would renew and after a refused request, so it picks a new copy up without a restart.
//   An access key stays valid after a renewal, so a machine still holding the old copy keeps
//   working until its own copy runs out.
// - Antigravity's sign-in is an ordinary Google one: Google keeps the same renewal key when it
//   is used, so a plain copy works on several machines at once, each renewing for itself.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './paths.js';
import { enabledAntigravityIds, antigravityProfileName, ANTIGRAVITY_TOKEN_FILES, LENT_CODEX_REFRESH_TOKEN } from './t3env.js';

export { LENT_CODEX_REFRESH_TOKEN };

/**
 * Renew when the access key has less than this left. Long before Codex itself would (five
 * minutes before the end), so this computer's Codex and Switchboard never renew at the same
 * moment, and a machine that misses one round still has days in hand.
 */
export const CODEX_RENEW_AHEAD_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * At most one renewal in this long. A sign-in has a fixed end (30 days after it was made, seen
 * 2026-12-18), and near that end a renewal hands back a key with the same end date, so without
 * a pause the "less than three days left" rule would renew on every round.
 */
export const CODEX_RENEW_MIN_GAP_MS = 12 * 60 * 60 * 1000;

/** Once the access key has run out, a renewal is tried at most this often. */
export const CODEX_RENEW_EXPIRED_GAP_MS = 60 * 60 * 1000;

// What Codex itself uses when the sign-in names no issuer or client (codex-rs/login, 0.17x).
const CODEX_ISSUER = 'https://auth.openai.com';
const CODEX_CLIENT = 'app_EMoamEEZ73f0CkXaXp7hrann';

/** The claims of a JWT, unverified, or null. Only dates and ids are read from them. */
export function jwtClaims(token) {
  if (typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * The facts about a Codex sign-in (the parsed auth.json) that lending needs, or null when it
 * holds no ChatGPT sign-in (an API key only, or nothing).
 */
export function codexAuthFacts(auth) {
  const t = auth?.tokens;
  if (!t || typeof t.access_token !== 'string' || !t.access_token) return null;
  const access = jwtClaims(t.access_token);
  const id = jwtClaims(t.id_token);
  const exp = Number(access?.exp);
  const signedIn = Number(id?.auth_time);
  const last = Date.parse(auth.last_refresh ?? '');
  const accountId = (typeof t.account_id === 'string' && t.account_id)
    || access?.['https://api.openai.com/auth']?.chatgpt_account_id
    || null;
  return {
    accountId,
    accessExpiresAt: Number.isFinite(exp) && exp > 0 ? exp * 1000 : null,
    signedInAt: Number.isFinite(signedIn) && signedIn > 0 ? signedIn * 1000 : null,
    lastRefreshAt: Number.isFinite(last) ? last : null,
    lent: t.refresh_token === LENT_CODEX_REFRESH_TOKEN,
    renewable: typeof t.refresh_token === 'string' && t.refresh_token !== '' && t.refresh_token !== LENT_CODEX_REFRESH_TOKEN,
  };
}

/** Whether a sign-in with these facts should be renewed now. */
export function codexRenewalDue(facts, now = Date.now()) {
  if (!facts?.renewable || facts.accessExpiresAt == null) return false;
  const since = facts.lastRefreshAt == null ? Infinity : now - facts.lastRefreshAt;
  if (facts.accessExpiresAt <= now) return since >= CODEX_RENEW_EXPIRED_GAP_MS;
  return facts.accessExpiresAt - now < CODEX_RENEW_AHEAD_MS && since >= CODEX_RENEW_MIN_GAP_MS;
}

/** The text of a lent copy: the same sign-in with the renewal key replaced. */
export function lentCodexAuthText(auth) {
  if (!codexAuthFacts(auth)) throw new Error('this Codex sign-in holds no ChatGPT sign-in to lend');
  const copy = JSON.parse(JSON.stringify(auth));
  copy.tokens.refresh_token = LENT_CODEX_REFRESH_TOKEN;
  return `${JSON.stringify(copy, null, 2)}\n`;
}

/** Read and parse an auth.json, or null when it is missing or not JSON. */
export function readCodexAuth(file, readFile = fs.readFileSync) {
  try {
    return JSON.parse(readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Write a sign-in file through a temp file and a rename, readable by its owner only. Not
 * writeJsonAtomic: that one leaves the mode to the umask, and this file is a secret.
 */
export function writeSecretJson(file, value) {
  const tmp = `${file}.switchboard-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the rename's error is the one to report */ }
    throw e;
  }
}

/**
 * Why a renewal was refused, from the reply's error code. Matched on Codex's own codes, so a
 * passing network fault is never called a refused sign-in.
 */
export function classifyCodexRenewRefusal(status, bodyText) {
  let code = '';
  try {
    const body = JSON.parse(bodyText);
    code = String(body?.error?.code ?? body?.error ?? body?.code ?? '').toLowerCase();
  } catch { /* not JSON */ }
  if (code === 'refresh_token_expired') return { refused: true, reason: 'expired' };
  if (code === 'refresh_token_reused') return { refused: true, reason: 'used-elsewhere' };
  if (code === 'refresh_token_invalidated') return { refused: true, reason: 'revoked' };
  if (status === 401 || (status === 400 && code === 'invalid_grant')) return { refused: true, reason: 'refused' };
  return { refused: false, reason: `status ${status}` };
}

const REFUSED_WORDS = {
  expired: 'its sign-in has run out',
  'used-elsewhere': 'its sign-in was renewed somewhere else',
  revoked: 'its sign-in was signed out',
  refused: 'OpenAI refused its sign-in',
};

/**
 * Renew one Codex sign-in on this computer when it is due, and save the result at once.
 * Returns { state, expiresAt, message }:
 *   renewed       a new access key was saved
 *   fresh         nothing to do yet
 *   missing       no auth.json (Codex may keep its sign-in in the system keyring instead)
 *   no-sign-in    the file holds no ChatGPT sign-in
 *   lent-copy     the file is itself a lent copy, which cannot renew
 *   refused       OpenAI refused the renewal: Codex here must be signed in again
 *   changed       the file changed while the renewal ran (Codex renewed, or a new sign-in);
 *                 nothing was written over it
 *   busy          another Switchboard process (the tray, or a command) is renewing right now
 *   failed        the renewal could not be made (network); tried again next round
 *   save-failed   renewed, but auth.json could not be replaced; the new sign-in was put in
 *                 auth.json.switchboard-pending beside it, to be copied over by hand
 * Nothing secret is ever in the result.
 */
export async function renewCodexSignIn(file, { fetchImpl = fetch, now = Date.now(), readFile = fs.readFileSync, write = writeSecretJson, lockFile = path.join(dataDir(), 'codex-renew.lock') } = {}) {
  let text;
  try {
    text = readFile(file, 'utf8');
  } catch {
    return { state: 'missing', expiresAt: null, message: 'no auth.json here' };
  }
  let auth;
  try {
    auth = JSON.parse(text);
  } catch {
    return { state: 'no-sign-in', expiresAt: null, message: 'auth.json is not readable' };
  }
  const facts = codexAuthFacts(auth);
  if (!facts) return { state: 'no-sign-in', expiresAt: null, message: 'no ChatGPT sign-in in auth.json' };
  if (facts.lent) return { state: 'lent-copy', expiresAt: facts.accessExpiresAt, message: 'this is a lent copy' };
  if (!codexRenewalDue(facts, now)) return { state: 'fresh', expiresAt: facts.accessExpiresAt, message: '' };

  // A renewal key works once, so two Switchboard processes (the tray's round and a command
  // run at the same moment) must never both send it.
  const lock = takeLock(lockFile, now);
  if (!lock) return { state: 'busy', expiresAt: facts.accessExpiresAt, message: 'another Switchboard process is renewing it right now' };
  try {
    return await renewLocked(file, auth, facts, { fetchImpl, now, readFile, write });
  } finally {
    lock.release();
  }
}

/**
 * Take a lock file that works across processes, or null when another holds it. One left by a
 * process that died is taken over after two minutes, longer than a renewal can take.
 */
function takeLock(lockFile, now) {
  const LOCK_STALE_MS = 2 * 60 * 1000;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.mkdirSync(path.dirname(lockFile), { recursive: true });
      fs.writeFileSync(lockFile, String(now), { flag: 'wx' });
      return { release: () => { try { fs.rmSync(lockFile, { force: true }); } catch { /* gone already */ } } };
    } catch (e) {
      if (e?.code !== 'EEXIST') return null;
      let age = 0;
      try { age = Date.now() - fs.statSync(lockFile).mtimeMs; } catch { continue; }
      if (age < LOCK_STALE_MS) return null;
      try { fs.rmSync(lockFile, { force: true }); } catch { return null; }
    }
  }
  return null;
}

async function renewLocked(file, auth, facts, { fetchImpl, now, readFile, write }) {
  const used = auth.tokens.refresh_token;
  const issuer = String(auth.tokens.oauth_provenance?.issuer || CODEX_ISSUER).replace(/\/+$/, '');
  const clientId = auth.tokens.oauth_provenance?.client_id || CODEX_CLIENT;
  let res;
  let body = '';
  try {
    res = await fetchImpl(`${issuer}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ grant_type: 'refresh_token', client_id: clientId, refresh_token: used }),
    });
    body = await res.text();
  } catch (e) {
    return { state: 'failed', expiresAt: facts.accessExpiresAt, message: `could not reach OpenAI (${String(e?.message || e)})` };
  }
  if (!res.ok) {
    const why = classifyCodexRenewRefusal(res.status, body);
    // Codex here may have renewed between the read and this request: then the file holds a
    // newer, good sign-in and the refusal says nothing about it.
    if (why.refused && readCodexAuth(file, readFile)?.tokens?.refresh_token !== used) {
      return { state: 'changed', expiresAt: facts.accessExpiresAt, message: 'auth.json was renewed elsewhere meanwhile; left as it is' };
    }
    return why.refused
      ? { state: 'refused', expiresAt: facts.accessExpiresAt, message: `Codex on this computer must be signed in again: ${REFUSED_WORDS[why.reason]}` }
      : { state: 'failed', expiresAt: facts.accessExpiresAt, message: `OpenAI answered ${why.reason}` };
  }
  let reply;
  try {
    reply = JSON.parse(body);
  } catch {
    reply = null;
  }
  if (typeof reply?.access_token !== 'string' || !reply.access_token) {
    return { state: 'failed', expiresAt: facts.accessExpiresAt, message: 'OpenAI answered without a new access key' };
  }

  // The renewal has already used the old renewal key, so the new keys must be saved; but not
  // over a file that changed meanwhile, which holds a sign-in newer than the one renewed here.
  const latest = readCodexAuth(file, readFile);
  if (latest?.tokens?.refresh_token !== used) {
    return { state: 'changed', expiresAt: facts.accessExpiresAt, message: 'auth.json changed while it was being renewed; left as it is' };
  }
  latest.tokens.access_token = reply.access_token;
  if (typeof reply.id_token === 'string' && reply.id_token) latest.tokens.id_token = reply.id_token;
  if (typeof reply.refresh_token === 'string' && reply.refresh_token) latest.tokens.refresh_token = reply.refresh_token;
  latest.last_refresh = new Date(now).toISOString();
  const expiresAt = codexAuthFacts(latest)?.accessExpiresAt ?? null;
  // The old renewal key is spent, so the new one must not be lost: a file held open by an
  // antivirus or an indexer is tried again, and if it still cannot be replaced the new
  // sign-in goes into a file beside it, and the state says so.
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      write(file, latest);
      return { state: 'renewed', expiresAt, message: '' };
    } catch (e) {
      lastError = e;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  const pending = `${file}.switchboard-pending`;
  let kept = false;
  try { write(pending, latest); kept = true; } catch { /* reported below */ }
  return {
    state: 'save-failed',
    expiresAt: facts.accessExpiresAt,
    message: kept
      ? `Codex on this computer was renewed but auth.json could not be replaced (${String(lastError?.code || lastError?.message || lastError)}); copy auth.json.switchboard-pending over auth.json in its folder, or sign Codex in again`
      : `Codex on this computer was renewed but the result could not be saved (${String(lastError?.code || lastError?.message || lastError)}); sign Codex in again here`,
  };
}

/**
 * The Antigravity sign-in this computer's T3 holds, as the text of its token file, or null.
 * Taken from the first enabled Antigravity entry that is signed in, in the file the current
 * program reads (antigravity-oauth-token). Only a file that holds a renewal key is lent: a copy
 * without one would stop working within the hour.
 */
export function localAntigravitySignIn({ t3Settings, providersDir, readFile = fs.readFileSync } = {}) {
  for (const id of enabledAntigravityIds(t3Settings)) {
    const file = path.join(providersDir, antigravityProfileName(id), 'antigravity-acp', ANTIGRAVITY_TOKEN_FILES.new);
    try {
      const text = readFile(file, 'utf8');
      const parsed = JSON.parse(text);
      if (typeof parsed?.token?.refresh_token === 'string' && parsed.token.refresh_token) return text;
    } catch { /* not signed in on this entry */ }
  }
  return null;
}

/**
 * Note each account's last renewal outcome in the settings (`codexRenewals`), for Health and
 * `t3 status`: { [id]: { at, state, expiresAt, message } }. A round with nothing due after a
 * renewal keeps when that renewal was; after any other outcome it replaces it, since a sign-in
 * that needs no renewal is a good one (someone signed in again after a refusal, say).
 */
export function rememberCodexRenewals(settings, outcomes = [], now = Date.now()) {
  if (!outcomes.length) return settings;
  const all = { ...(settings?.codexRenewals ?? {}) };
  for (const o of outcomes) {
    all[o.id] = o.state === 'fresh' && all[o.id]?.state === 'renewed'
      ? { ...all[o.id], expiresAt: o.expiresAt ?? null, checkedAt: now }
      : { at: now, checkedAt: now, state: o.state, expiresAt: o.expiresAt ?? null, message: o.message ?? '' };
  }
  return { ...settings, codexRenewals: all };
}

/** How long a Codex sign-in lasts, whatever is renewed meanwhile (seen 2026-12-18, see above). */
export const CODEX_SIGN_IN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Warn this long before a Codex sign-in on this computer ends. */
export const CODEX_SIGN_IN_WARN_AHEAD_MS = 3 * 24 * 60 * 60 * 1000;

/** The command that signs one Codex account in again on this computer. */
function codexLoginCommand(home) {
  const isDefault = String(home ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() === '.codex';
  return isDefault ? 'codex login' : `set CODEX_HOME=${home} and run codex login`;
}

/** The Codex accounts some remembered machine borrows (`settings.t3Environments[*].codexLent`). */
function lentCodexIds(settings) {
  return new Set(Object.values(settings?.t3Environments ?? {}).flatMap((e) => e?.codexLent ?? []));
}

/**
 * The Codex sign-ins on this computer that need a person: one that ends within
 * CODEX_SIGN_IN_WARN_AHEAD_MS ('ending'), one that has run out ('ended'), or one OpenAI refused
 * to renew ('refused', from the last renewal round in `settings.codexRenewals`). A refusal
 * older than the sign-in in auth.json, or than its last renewal (`last_refresh`, which a new
 * sign-in also writes), is over, so it is not said. Only files are read, never the network.
 * Returns [{ id, label, kind, stage, signedInAt, endsAt, title, text }]: `stage` is 'ending'
 * or 'out' (ended and refused alike), which is what freshCodexSignInWarnings remembers.
 */
export function codexSignInWarnings({ registry, settings = {}, now = Date.now(), readFile = fs.readFileSync } = {}) {
  const warnings = [];
  const lent = lentCodexIds(settings);
  for (const acc of registry?.accounts ?? []) {
    if (acc?.provider !== 'codex' || !acc.home) continue;
    const facts = codexAuthFacts(readCodexAuth(path.join(acc.home, 'auth.json'), readFile));
    if (!facts || facts.lent) continue;
    const label = String(acc.label ?? acc.id);
    const login = codexLoginCommand(acc.home);
    const endsAt = facts.signedInAt == null ? null : facts.signedInAt + CODEX_SIGN_IN_LIFETIME_MS;
    const renewal = settings?.codexRenewals?.[acc.id];
    const newer = (t) => t != null && t > renewal.at;
    const refused = renewal?.state === 'refused' && !newer(facts.signedInAt) && !newer(facts.lastRefreshAt);
    const ran = (endsAt != null && endsAt <= now) || (!facts.renewable && facts.accessExpiresAt != null && facts.accessExpiresAt <= now);
    let kind = null;
    if (refused) kind = 'refused';
    else if (ran) kind = 'ended';
    else if (endsAt != null && endsAt - now <= CODEX_SIGN_IN_WARN_AHEAD_MS) kind = 'ending';
    if (!kind) continue;
    const isLent = lent.has(acc.id);
    const text = kind === 'ending'
      ? `The Codex sign-in on this computer (${label}) ends ${new Date(endsAt).toLocaleString()}. Sign in again before then (${login})${isLent ? ', or Codex here and the copies lent to other machines stop working' : ', or Codex here stops working'}.`
      : `Codex on this computer (${label}) ${kind === 'refused' ? 'was refused a renewal by OpenAI' : 'has run out of its sign-in'}, so it does not work here${isLent ? ', and the copies lent to other machines stop when they run out' : ''}. Sign in again (${login}).`;
    warnings.push({
      id: acc.id,
      label,
      kind,
      stage: kind === 'ending' ? 'ending' : 'out',
      signedInAt: facts.signedInAt,
      endsAt,
      title: kind === 'ending' ? 'Switchboard: Codex needs signing in again soon' : 'Switchboard: Codex needs signing in again',
      text: isLent ? `${text} Switchboard sends the new sign-in to the other machines on its next round.` : text,
    });
  }
  return warnings;
}

/**
 * Which of these warnings have not been shown yet, and the memory to save
 * (`settings.codexSignInNoticed`, { [id]: { signedInAt, shown: [stage] } }). Each stage is
 * shown once per sign-in, whatever the renewal rounds say in between (a refused round, then a
 * network failure, then a refusal again is one "needs signing in", not three). A pass with no
 * warning for an account (signed in again, or auth.json being rewritten that moment) keeps its
 * memory; a new sign-in starts it afresh, and an account no longer in `accountIds` drops it.
 */
export function freshCodexSignInWarnings(warnings = [], memory = {}, accountIds = null) {
  const next = {};
  for (const [id, m] of Object.entries(memory ?? {})) {
    if (!accountIds || accountIds.includes(id)) next[id] = m;
  }
  const show = [];
  for (const w of warnings) {
    const kept = next[w.id];
    const m = kept?.signedInAt === w.signedInAt && Array.isArray(kept.shown) ? kept : { signedInAt: w.signedInAt, shown: [] };
    if (!m.shown.includes(w.stage)) {
      show.push(w);
      next[w.id] = { signedInAt: w.signedInAt, shown: [...m.shown, w.stage] };
    } else {
      next[w.id] = m;
    }
  }
  return { show, memory: next };
}
