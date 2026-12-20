// Lending this computer's Codex and Antigravity sign-ins (core/sign-in-lend.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import {
  LENT_CODEX_REFRESH_TOKEN, CODEX_RENEW_AHEAD_MS, CODEX_RENEW_MIN_GAP_MS, CODEX_RENEW_EXPIRED_GAP_MS,
  codexAuthFacts, codexRenewalDue, lentCodexAuthText, renewCodexSignIn, classifyCodexRenewRefusal,
  localAntigravitySignIn, rememberCodexRenewals,
  CODEX_SIGN_IN_LIFETIME_MS, CODEX_SIGN_IN_WARN_AHEAD_MS, codexSignInWarnings, freshCodexSignInWarnings,
} from '../core/sign-in-lend.js';
import { antigravityProfileName } from '../core/t3env.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

// A stand-in JWT: only the claims are read, never the signature.
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

function authJson({ exp = NOW + 5 * DAY, lastRefresh = NOW - 5 * DAY, refresh = 'rt-real-renewal-key', account = 'acct-1', issuer = 'https://issuer.example' } = {}) {
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({ auth_time: Math.floor((NOW - 20 * DAY) / 1000) }),
      access_token: jwt({ exp: Math.floor(exp / 1000) }),
      refresh_token: refresh,
      oauth_provenance: { issuer, client_id: 'client-x' },
      login_owner_id: 'owner-1',
      account_id: account,
    },
    last_refresh: new Date(lastRefresh).toISOString(),
  };
}

const lockFile = () => path.join(tempDir('sb-signin-lend-'), 'codex-renew.lock');

function authFile(auth) {
  const dir = tempDir('sb-signin-lend-');
  const file = path.join(dir, 'auth.json');
  fs.writeFileSync(file, JSON.stringify(auth, null, 2));
  return file;
}

test('the facts lending needs are read from a Codex sign-in: account, when the key runs out, and whether it can renew', () => {
  const f = codexAuthFacts(authJson());
  assert.equal(f.accountId, 'acct-1');
  assert.equal(f.accessExpiresAt, NOW + 5 * DAY);
  assert.equal(f.signedInAt, NOW - 20 * DAY);
  assert.equal(f.renewable, true);
  assert.equal(f.lent, false);
  assert.equal(codexAuthFacts({ OPENAI_API_KEY: 'x' }), null, 'an API key only is not a ChatGPT sign-in');
  assert.equal(codexAuthFacts(JSON.parse(lentCodexAuthText(authJson()))).renewable, false, 'a lent copy cannot renew');
});

test('a lent copy is the same sign-in with only the renewal key replaced', () => {
  const auth = authJson();
  const copy = JSON.parse(lentCodexAuthText(auth));
  assert.equal(copy.tokens.refresh_token, LENT_CODEX_REFRESH_TOKEN);
  assert.ok(!lentCodexAuthText(auth).includes('rt-real-renewal-key'), 'the real renewal key never leaves this computer');
  assert.deepEqual({ ...copy, tokens: { ...copy.tokens, refresh_token: 'rt-real-renewal-key' } }, auth);
  assert.equal(auth.tokens.refresh_token, 'rt-real-renewal-key', 'the original is not changed');
});

test('a renewal is due under three days before the key runs out, at most every twelve hours, and hourly once it has run out', () => {
  const facts = (o) => codexAuthFacts(authJson(o));
  assert.equal(codexRenewalDue(facts({ exp: NOW + CODEX_RENEW_AHEAD_MS + 60000 }), NOW), false, 'more than three days left');
  assert.equal(codexRenewalDue(facts({ exp: NOW + 2 * DAY }), NOW), true);
  assert.equal(codexRenewalDue(facts({ exp: NOW + 2 * DAY, lastRefresh: NOW - CODEX_RENEW_MIN_GAP_MS + 60000 }), NOW), false,
    'renewed within twelve hours: near the end of a sign-in a renewal gives the same end date, so it would renew every round');
  assert.equal(codexRenewalDue(facts({ exp: NOW - 1000, lastRefresh: NOW - CODEX_RENEW_EXPIRED_GAP_MS + 60000 }), NOW), false);
  assert.equal(codexRenewalDue(facts({ exp: NOW - 1000, lastRefresh: NOW - CODEX_RENEW_EXPIRED_GAP_MS - 1 }), NOW), true);
  assert.equal(codexRenewalDue(codexAuthFacts(JSON.parse(lentCodexAuthText(authJson({ exp: NOW + DAY })))), NOW), false, 'a lent copy is never renewed');
});

test('a due renewal is sent as Codex sends it and saved at once, keeping everything else in the file', async () => {
  const file = authFile(authJson({ exp: NOW + DAY }));
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, init });
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: jwt({ exp: Math.floor((NOW + 10 * DAY) / 1000) }), id_token: jwt({ auth_time: 1 }), refresh_token: 'rt-next' }) };
  };
  const r = await renewCodexSignIn(file, { fetchImpl, now: NOW, lockFile: lockFile() });
  assert.equal(r.state, 'renewed');
  assert.equal(r.expiresAt, NOW + 10 * DAY);
  assert.equal(sent[0].url, 'https://issuer.example/oauth/token', 'the issuer the sign-in names');
  assert.deepEqual(JSON.parse(sent[0].init.body), { grant_type: 'refresh_token', client_id: 'client-x', refresh_token: 'rt-real-renewal-key' });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.tokens.refresh_token, 'rt-next');
  assert.equal(saved.last_refresh, new Date(NOW).toISOString());
  assert.equal(saved.tokens.login_owner_id, 'owner-1');
  assert.equal(saved.tokens.account_id, 'acct-1');
  assert.ok(!JSON.stringify(r).includes('rt-'), 'nothing secret in the result');
});

test('a renewal OpenAI refuses is reported as a sign-in to redo here, and the file is left as it was', async () => {
  const before = authJson({ exp: NOW + DAY });
  const file = authFile(before);
  const fetchImpl = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { code: 'refresh_token_reused' } }) });
  const r = await renewCodexSignIn(file, { fetchImpl, now: NOW, lockFile: lockFile() });
  assert.equal(r.state, 'refused');
  assert.match(r.message, /signed in again: its sign-in was renewed somewhere else/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), before);
});

test('a network fault or a server error is a failure to try again, never a refused sign-in', async () => {
  const file = authFile(authJson({ exp: NOW + DAY }));
  assert.equal((await renewCodexSignIn(file, { fetchImpl: async () => { throw new Error('ECONNRESET'); }, now: NOW, lockFile: lockFile() })).state, 'failed');
  assert.equal((await renewCodexSignIn(file, { fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'busy' }), now: NOW, lockFile: lockFile() })).state, 'failed');
  assert.deepEqual(classifyCodexRenewRefusal(500, '{"error":"oops"}'), { refused: false, reason: 'status 500' });
  assert.equal(classifyCodexRenewRefusal(401, '').refused, true);
  assert.equal(classifyCodexRenewRefusal(400, '{"error":"invalid_grant"}').refused, true);
});

test('a file that changed while the renewal ran is not written over', async () => {
  const file = authFile(authJson({ exp: NOW + DAY }));
  const fetchImpl = async () => {
    // Codex renewed (or someone signed in again) while the request was out.
    fs.writeFileSync(file, JSON.stringify(authJson({ refresh: 'rt-from-codex' })));
    return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: jwt({ exp: 1 }), refresh_token: 'rt-mine' }) };
  };
  const r = await renewCodexSignIn(file, { fetchImpl, now: NOW, lockFile: lockFile() });
  assert.equal(r.state, 'changed');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tokens.refresh_token, 'rt-from-codex');
});

test('nothing is asked of OpenAI when no renewal is due, for a lent copy, or without a sign-in file', async () => {
  const fetchImpl = async () => { throw new Error('must not be called'); };
  assert.equal((await renewCodexSignIn(authFile(authJson()), { fetchImpl, now: NOW, lockFile: lockFile() })).state, 'fresh');
  assert.equal((await renewCodexSignIn(authFile(JSON.parse(lentCodexAuthText(authJson({ exp: NOW + DAY })))), { fetchImpl, now: NOW, lockFile: lockFile() })).state, 'lent-copy');
  assert.equal((await renewCodexSignIn(path.join(tempDir('sb-signin-lend-'), 'auth.json'), { fetchImpl, now: NOW, lockFile: lockFile() })).state, 'missing');
});

test('this computer\'s Antigravity sign-in is taken from an enabled entry that holds a renewal key', () => {
  const providersDir = tempDir('sb-signin-lend-');
  const put = (id, body) => {
    const dir = path.join(providersDir, antigravityProfileName(id), 'antigravity-acp');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'antigravity-oauth-token'), body);
  };
  const good = JSON.stringify({ token: { access_token: 'a', refresh_token: 'r' } });
  put('antigravity', good);
  put('antigravity_1', JSON.stringify({ token: { access_token: 'a' } }));
  const t3 = (enabled) => ({ providerInstances: Object.fromEntries(enabled.map(([id, on]) => [id, { driver: 'antigravity', enabled: on }])) });
  assert.equal(localAntigravitySignIn({ t3Settings: t3([['antigravity', false], ['antigravity_1', true]]), providersDir }), null,
    'a disabled entry is not lent, and one without a renewal key would stop within the hour');
  assert.equal(localAntigravitySignIn({ t3Settings: t3([['antigravity', true]]), providersDir }), good);
});

test('each account\'s last renewal is noted; a round with nothing due keeps when the last renewal was, and clears a refusal', () => {
  let s = rememberCodexRenewals({}, [{ id: 'codex-main', state: 'renewed', expiresAt: 5, message: '' }], 100);
  assert.deepEqual(s.codexRenewals['codex-main'], { at: 100, checkedAt: 100, state: 'renewed', expiresAt: 5, message: '' });
  s = rememberCodexRenewals(s, [{ id: 'codex-main', state: 'fresh', expiresAt: 9, message: '' }], 200);
  assert.deepEqual(s.codexRenewals['codex-main'], { at: 100, checkedAt: 200, state: 'renewed', expiresAt: 9, message: '' });
  s = rememberCodexRenewals(s, [{ id: 'codex-main', state: 'refused', expiresAt: 9, message: 'sign in again' }], 300);
  assert.equal(s.codexRenewals['codex-main'].state, 'refused');
  s = rememberCodexRenewals(s, [{ id: 'codex-main', state: 'fresh', expiresAt: 20, message: '' }], 400);
  assert.equal(s.codexRenewals['codex-main'].state, 'fresh', 'signed in again here, so the refusal no longer stands');
});

test('a refusal after Codex here renewed meanwhile is not taken for a sign-in to redo', async () => {
  const file = authFile(authJson({ exp: NOW + DAY }));
  const fetchImpl = async () => {
    fs.writeFileSync(file, JSON.stringify(authJson({ refresh: 'rt-from-codex' })));
    return { ok: false, status: 400, text: async () => JSON.stringify({ error: { code: 'refresh_token_reused' } }) };
  };
  const r = await renewCodexSignIn(file, { fetchImpl, now: NOW, lockFile: lockFile() });
  assert.equal(r.state, 'changed');
});

test('only one Switchboard process renews at a time, and a lock left by a dead one is taken over', async () => {
  const lock = lockFile();
  fs.writeFileSync(lock, 'held');
  const fetchImpl = async () => { throw new Error('must not be called while another renews'); };
  assert.equal((await renewCodexSignIn(authFile(authJson({ exp: NOW + DAY })), { fetchImpl, now: NOW, lockFile: lock })).state, 'busy');
  const old = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  const ok = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ access_token: jwt({ exp: 1 }), refresh_token: 'rt-n' }) });
  assert.equal((await renewCodexSignIn(authFile(authJson({ exp: NOW + DAY })), { fetchImpl: ok, now: NOW, lockFile: lock })).state, 'renewed');
  assert.equal(fs.existsSync(lock), false, 'released afterwards');
});

test('a renewed sign-in that cannot be saved over auth.json is kept beside it, never lost', async () => {
  const file = authFile(authJson({ exp: NOW + DAY }));
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ access_token: jwt({ exp: 1 }), refresh_token: 'rt-new' }) });
  const write = (target, value) => {
    if (target === file) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    fs.writeFileSync(target, JSON.stringify(value));
  };
  const r = await renewCodexSignIn(file, { fetchImpl, now: NOW, write, lockFile: lockFile() });
  assert.equal(r.state, 'save-failed');
  assert.match(r.message, /copy auth\.json\.switchboard-pending over auth\.json/);
  assert.equal(JSON.parse(fs.readFileSync(`${file}.switchboard-pending`, 'utf8')).tokens.refresh_token, 'rt-new');
});

// Warnings about a Codex sign-in on this computer that is ending, has ended, or was refused.

function codexHome(auth, folder = '.codex') {
  const home = path.join(tempDir('sb-signin-lend-'), folder);
  fs.mkdirSync(home, { recursive: true });
  if (auth) fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify(auth, null, 2));
  return home;
}

function signedInAt(when, opts = {}) {
  const auth = authJson({ exp: when + 10 * DAY, ...opts });
  auth.tokens.id_token = jwt({ auth_time: Math.floor(when / 1000) });
  return auth;
}

const codexRegistry = (home, extra = {}) => ({ accounts: [{ id: 'codex-default', provider: 'codex', label: 'Default', home, ...extra }] });

test('a Codex sign-in with weeks left needs no warning', () => {
  const home = codexHome(signedInAt(NOW - 10 * DAY));
  assert.deepEqual(codexSignInWarnings({ registry: codexRegistry(home), now: NOW }), []);
});

test('a Codex sign-in is warned about a few days before its fixed end, with the date and the command to sign in again', () => {
  const made = NOW - CODEX_SIGN_IN_LIFETIME_MS + CODEX_SIGN_IN_WARN_AHEAD_MS - 60 * 1000;
  const [w, ...rest] = codexSignInWarnings({ registry: codexRegistry(codexHome(signedInAt(made))), now: NOW });
  assert.equal(rest.length, 0);
  assert.equal(w.kind, 'ending');
  assert.equal(w.endsAt, Math.floor(made / 1000) * 1000 + CODEX_SIGN_IN_LIFETIME_MS);
  assert.match(w.text, /\(Default\) ends .*codex login/);
  assert.ok(!w.text.includes('CODEX_HOME'), 'the default Codex folder needs no CODEX_HOME');
  const early = codexSignInWarnings({ registry: codexRegistry(codexHome(signedInAt(made + 2 * 60 * 1000))), now: NOW });
  assert.deepEqual(early, [], 'not before the warning window');
});

test('a Codex sign-in past its end is said to have run out, even while its access key still looks good', () => {
  const [w] = codexSignInWarnings({ registry: codexRegistry(codexHome(signedInAt(NOW - CODEX_SIGN_IN_LIFETIME_MS - DAY))), now: NOW });
  assert.equal(w.kind, 'ended');
  assert.match(w.text, /has run out of its sign-in/);
});

test('a refusal from the last renewal round is said, until someone signs in again', () => {
  const home = codexHome(signedInAt(NOW - 10 * DAY, { lastRefresh: NOW - 10 * DAY }));
  const refused = { codexRenewals: { 'codex-default': { at: NOW - DAY, state: 'refused', message: 'x' } } };
  const [w] = codexSignInWarnings({ registry: codexRegistry(home), settings: refused, now: NOW });
  assert.equal(w.kind, 'refused');
  assert.equal(w.stage, 'out');
  assert.match(w.text, /refused a renewal/);
  const after = { codexRenewals: { 'codex-default': { at: NOW - 11 * DAY, state: 'refused', message: 'x' } } };
  assert.deepEqual(codexSignInWarnings({ registry: codexRegistry(home), settings: after, now: NOW }), [], 'a sign-in newer than the refusal is a good one');
});

test('a new sign-in that keeps an older identity check still ends the refusal, by its newer last renewal', () => {
  // codex login can reuse a browser session, so auth_time may predate the refusal; last_refresh
  // is written by the sign-in itself.
  const home = codexHome(signedInAt(NOW - 10 * DAY, { lastRefresh: NOW - 60 * 1000 }));
  const refused = { codexRenewals: { 'codex-default': { at: NOW - DAY, state: 'refused', message: 'x' } } };
  assert.deepEqual(codexSignInWarnings({ registry: codexRegistry(home), settings: refused, now: NOW }), []);
});

test('only a Codex account lent to another machine is said to have lent copies', () => {
  const home = codexHome(signedInAt(NOW - CODEX_SIGN_IN_LIFETIME_MS - DAY));
  const [alone] = codexSignInWarnings({ registry: codexRegistry(home), now: NOW });
  assert.ok(!/lent|other machines/.test(alone.text), alone.text);
  const lentTo = { t3Environments: { 'wsl:Ubuntu': { codexLent: ['codex-default'] } } };
  const [lent] = codexSignInWarnings({ registry: codexRegistry(home), settings: lentTo, now: NOW });
  assert.match(lent.text, /copies lent to other machines/);
  assert.match(lent.text, /sends the new sign-in to the other machines/);
});
test('lent copies, missing files and other tools give no Codex warning; a second Codex folder names CODEX_HOME', () => {
  const old = signedInAt(NOW - CODEX_SIGN_IN_LIFETIME_MS - DAY);
  const lent = codexHome(JSON.parse(lentCodexAuthText(old)));
  const none = codexHome(null);
  const claude = codexHome(old);
  const reg = { accounts: [
    { id: 'codex-lent', provider: 'codex', home: lent },
    { id: 'codex-none', provider: 'codex', home: none },
    { id: 'claude-x', provider: 'claude', home: claude },
  ] };
  assert.deepEqual(codexSignInWarnings({ registry: reg, now: NOW }), []);
  const second = codexHome(old, 'work');
  const [w] = codexSignInWarnings({ registry: codexRegistry(second, { id: 'codex-work', label: 'Work' }), now: NOW });
  assert.match(w.text, new RegExp(`set CODEX_HOME=${second.replace(/\\/g, '\\\\')} and run codex login`));
});

test('each Codex warning is shown once per sign-in, again when it gets worse, and afresh for a new sign-in', () => {
  const w = (stage, signedInAt = 1) => ({ id: 'codex-default', stage, signedInAt });
  const first = freshCodexSignInWarnings([w('ending')], {});
  assert.deepEqual(first.show, [w('ending')]);
  assert.deepEqual(freshCodexSignInWarnings([w('ending')], first.memory).show, [], 'not twice');
  const out = freshCodexSignInWarnings([w('out')], first.memory);
  assert.deepEqual(out.show, [w('out')], 'running out is said even after the early warning');
  assert.deepEqual(freshCodexSignInWarnings([w('ending')], out.memory).show, [], 'a round that flips back does not say ending again');
  assert.deepEqual(freshCodexSignInWarnings([w('ending', 2)], out.memory).show, [w('ending', 2)], 'the next sign-in is warned about again');
});

test('refused and run out are one Codex warning, however the renewal rounds flip between them', () => {
  let memory = {};
  let shown = 0;
  for (const kind of ['refused', 'ended', 'refused', 'ended']) {
    const r = freshCodexSignInWarnings([{ id: 'codex-default', kind, stage: 'out', signedInAt: 1 }], memory);
    shown += r.show.length;
    memory = r.memory;
  }
  assert.equal(shown, 1);
});

test('a pass with no Codex warning keeps what was shown; an account removed from the registry is forgotten', () => {
  const first = freshCodexSignInWarnings([{ id: 'codex-default', stage: 'out', signedInAt: 1 }], {}, ['codex-default']);
  const quiet = freshCodexSignInWarnings([], first.memory, ['codex-default']);
  assert.deepEqual(quiet.memory, first.memory, 'an unreadable auth.json for one pass does not bring the notice back');
  assert.deepEqual(freshCodexSignInWarnings([{ id: 'codex-default', stage: 'out', signedInAt: 1 }], quiet.memory).show, []);
  assert.deepEqual(freshCodexSignInWarnings([], first.memory, []).memory, {});
  assert.deepEqual(freshCodexSignInWarnings([{ id: 'codex-default', stage: 'out', signedInAt: 1 }], { 'codex-default': 'garbled' }).show.length, 1, 'a damaged record is started afresh');
});
