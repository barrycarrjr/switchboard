import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import { REMOVABLE_USER_ENV_VARS } from '../core/fixes.js';
import {
  runChecks,
  claudeLoginState,
  accountLoginState,
  parseClaudeAuthStatus,
  claudeAuthStatusLaunch,
  verifiedAccountLoginState,
  claudePlanName,
} from '../core/doctor.js';

const noFetch = async () => { throw new Error('offline'); };
const envNone = { user: () => null, machine: () => null };

function tmpHome() {
  return tempDir('sb-d-');
}

test('a stray API key is a hard failure naming the scope, with a user-scope fix', async () => {
  const env = { user: (n) => (n === 'ANTHROPIC_API_KEY' ? 'sk-x' : null), machine: () => null };
  const checks = await runChecks({ env, fetchImpl: noFetch });
  const c = checks.find((x) => x.id === 'billing-override-ANTHROPIC_API_KEY');
  assert.equal(c.level, 'bad');
  assert.match(c.detail, /user scope/);
  assert.equal(c.fix.args.name, 'ANTHROPIC_API_KEY');
});

test('no API keys reads as ok', async () => {
  const checks = await runChecks({ env: envNone, fetchImpl: noFetch });
  assert.equal(checks.find((x) => x.id === 'billing-override').level, 'ok');
  // Said as what is not happening, in the window and in `switchboard doctor` alike.
  assert.equal(checks.find((x) => x.id === 'billing-override').title, 'No API key is set that would bill Claude Code per use');
});

test('a persistent oauth token warns, and offers a user-scope removal fix', async () => {
  const env = { user: (n) => (n === 'CLAUDE_CODE_OAUTH_TOKEN' ? 'oat' : null), machine: () => null };
  const checks = await runChecks({ env, fetchImpl: noFetch });
  const c = checks.find((x) => x.id === 'token-pin');
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /outranks/);
  assert.equal(c.fix.action, 'remove-user-env');
  assert.equal(c.fix.args.name, 'CLAUDE_CODE_OAUTH_TOKEN');
  assert.ok(c.fix.confirm.length > 20);
});

test('a machine-scope-only token gets no one-click fix (needs an admin terminal)', async () => {
  const env = { user: () => null, machine: (n) => (n === 'CLAUDE_CODE_OAUTH_TOKEN' ? 'oat' : null) };
  const checks = await runChecks({ env, fetchImpl: noFetch });
  const c = checks.find((x) => x.id === 'token-pin');
  assert.equal(c.fix, undefined);
  assert.match(c.detail, /admin terminal/);
});

// It is the login's own expiry that drives the level, not the access token's. The access
// token is hours long by design, so treating it as the signal warned on every account
// permanently. Each account below carries a realistic short-lived access token to prove it
// is ignored.
test('claude account login expiry drives the level, not the access token', async () => {
  const now = Date.parse('2026-08-17T00:00:00Z');
  const accessSoon = now + 8 * 3600 * 1000; // every real account looks like this
  const mk = (refreshTokenExpiresAt, tag) => {
    const home = tmpHome();
    fs.writeFileSync(
      path.join(home, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 't', expiresAt: accessSoon, refreshTokenExpiresAt } }),
    );
    return { id: tag, provider: 'claude', label: 'T', home };
  };
  const accounts = [
    mk(now + 200 * 24 * 3600 * 1000, 'far'),  // login healthy -> ok
    mk(now + 27 * 24 * 3600 * 1000, 'month'), // a month out is still fine -> ok
    mk(now + 3 * 24 * 3600 * 1000, 'soon'),   // login nearly out -> warn
    mk(now - 1000, 'gone'),                   // login expired -> warn
  ];
  const checks = await runChecks({ accounts, env: envNone, fetchImpl: noFetch, now });
  const levels = accounts.map((a) => checks.find((c) => c.id === `cred-${a.id}`).level);
  assert.deepEqual(levels, ['ok', 'ok', 'warn', 'warn']);
  assert.match(checks.find((c) => c.id === 'cred-gone').detail, /Sign in again/);
});

test('a missing credential file reads as not signed in, with the login hint', async () => {
  const account = { id: 'nc', provider: 'claude', label: 'New', home: tmpHome() };
  const checks = await runChecks({ accounts: [account], env: envNone, fetchImpl: noFetch });
  const c = checks.find((x) => x.id === 'cred-nc');
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /claude auth login --claudeai/);
});

test('Health names a signed-out account plainly and puts Sign in on the same line, with the command only in the terminal words', async () => {
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tmpHome() };
  const checks = await runChecks({ accounts: [account], env: envNone, fetchImpl: noFetch });
  const c = checks.find((x) => x.id === 'cred-claude-work');
  assert.equal(c.title, 'Claude Code Work is not signed in');
  assert.deepEqual(c.fix, { action: 'signin', args: { id: 'claude-work' }, label: 'Sign in' });
  assert.equal(c.windowDetail, 'Not signed in.');
  assert.doesNotMatch(c.windowDetail, /claude auth/);
  // `switchboard doctor` prints `detail`, which keeps the command for a terminal.
  assert.match(c.detail, /Sign in with: claude auth login --claudeai/);
});

test('a sign-in that has ended or ends soon gets Sign in again on its Health line; a good one gets no button', async () => {
  const states = {
    'claude-soon': { signedIn: true, level: 'warn', detail: 'Login expires in 2 days, on 1/1/2027. Sign in again before then.' },
    'claude-fine': { signedIn: true, level: 'ok', detail: 'Signed in' },
    'claude-what': { signedIn: null, level: 'info', detail: 'Sign-in status unavailable' },
  };
  const accounts = Object.keys(states).map((id) => ({ id, provider: 'claude', label: id.slice(7), home: tmpHome() }));
  const checks = await runChecks({ accounts, loginStates: states, env: envNone, fetchImpl: noFetch });
  const soon = checks.find((x) => x.id === 'cred-claude-soon');
  // assert.equal(soon.title, 'Claude Code soon is signed in');
  assert.equal(soon.title, 'Claude Code soon needs a new sign-in', 'what needs the person, in the card\'s words');
  assert.equal(soon.needs, 'Claude Code soon needs a new sign-in');
  assert.deepEqual(soon.fix, { action: 'signin', args: { id: 'claude-soon' }, label: 'Sign in again' });
  assert.equal(checks.find((x) => x.id === 'cred-claude-fine').fix, undefined);
  const what = checks.find((x) => x.id === 'cred-claude-what');
  assert.equal(what.title, 'Claude Code what: sign-in is unknown');
  assert.equal(what.fix, undefined);
});

test('a codex custom base_url is flagged; the vendor default is not', async () => {
  const custom = tmpHome();
  fs.writeFileSync(path.join(custom, 'config.toml'), 'base_url = "http://127.0.0.1:9999/v1"\n');
  const stock = tmpHome();
  fs.writeFileSync(path.join(stock, 'config.toml'), 'base_url = "https://api.openai.com/v1"\n');
  const checks = await runChecks({
    accounts: [
      { id: 'c1', provider: 'codex', label: 'Custom', home: custom },
      { id: 'c2', provider: 'codex', label: 'Stock', home: stock },
    ],
    env: envNone,
    fetchImpl: noFetch,
  });
  assert.ok(checks.find((x) => x.id === 'codex-baseurl-c1'));
  assert.equal(checks.find((x) => x.id === 'codex-baseurl-c2'), undefined);
});

test('unreachable ollama is informational, not an error', async () => {
  const checks = await runChecks({ env: envNone, fetchImpl: noFetch });
  assert.equal(checks.find((x) => x.id === 'ollama').level, 'info');
});

test('a computer without Ollama is not told to start it, and nothing asks for it', async () => {
  let asked = 0;
  const counting = async () => { asked += 1; throw new Error('offline'); };
  const checks = await runChecks({ env: envNone, fetchImpl: counting, isInstalled: (id) => id === 'claude' });
  assert.equal(checks.some((x) => x.id === 'ollama'), false, 'no Ollama row on a computer without Ollama');
  assert.equal(asked, 0, 'and its service is not even asked');
});

test('with Ollama installed the check runs as before, for the window and the command line alike', async () => {
  const installed = await runChecks({ env: envNone, fetchImpl: noFetch, isInstalled: (id) => id === 'ollama' });
  assert.equal(installed.find((x) => x.id === 'ollama')?.level, 'info', 'installed but not running is still said');
  const running = await runChecks({ env: envNone, fetchImpl: async () => ({ ok: true }), isInstalled: (id) => id === 'ollama' });
  assert.equal(running.find((x) => x.id === 'ollama')?.level, 'ok');
});

test('the Ollama check says the same words as before, whole, and gives up on a service that does not answer', async () => {
  const signals = [];
  const running = await runChecks({ env: envNone, fetchImpl: async (url, opts) => { signals.push(opts && opts.signal); return { ok: true }; }, isInstalled: (id) => id === 'ollama' });
  assert.deepEqual(running.find((x) => x.id === 'ollama'), { id: 'ollama', level: 'ok', title: 'Ollama service is running', detail: 'Local models are available' });
  assert.ok(signals[0] instanceof AbortSignal, 'the request can be stopped, so a service that hangs does not hold up every check');
  const stopped = await runChecks({ env: envNone, fetchImpl: noFetch, isInstalled: (id) => id === 'ollama' });
  assert.deepEqual(stopped.find((x) => x.id === 'ollama'), { id: 'ollama', level: 'info', title: 'Ollama service not running', detail: 'Start it to use local models' });
});

test('without a way to tell what is installed, the Ollama check still runs', async () => {
  const checks = await runChecks({ env: envNone, fetchImpl: noFetch, isInstalled: null });
  assert.ok(checks.find((x) => x.id === 'ollama'), 'not knowing is no reason to hide it');
});

test('a dead lane token warns, naming the account and the re-mint command, never the value', async () => {
  // Assembled at runtime so the fixture is a realistic secret without the source-tree
  // ratchet (generic.test.js) seeing the credential prefix in this file.
  const secret = ['sk', 'ant', 'oat01', 'SECRET'].join('-');
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tmpHome() };
  const checks = await runChecks({
    accounts: [account],
    env: envNone,
    fetchImpl: noFetch,
    settings: {
      laneTokens: {
        'lane-1': { token: secret, accountId: 'claude-work', mintedAt: 1, dead: true, deadReason: 'revoked or expired', checkedAt: 2 },
        'lane-2': { token: 'tok-live', accountId: 'claude-work', mintedAt: 1 },
      },
    },
  });
  const c = checks.find((x) => x.id === 'lane-token-lane-1');
  assert.equal(c.level, 'warn');
  assert.equal(c.title, 'The approval (setup token) for Work was cancelled or has expired');
  assert.match(c.detail, /\(switchboard lane-token lane-1\)/, 'the window\'s words, with the command in brackets');
  assert.equal(c.fix.label, 'Approve again');
  assert.equal(JSON.stringify(checks).includes(secret), false);
  // A live token is not a finding; only a dead one earns a warning.
  assert.equal(checks.find((x) => x.id === 'lane-token-lane-2'), undefined);
});

test('a live token minted under a different login than the folder now carries warns', async () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { organizationUuid: 'org-new', accountUuid: 'acct-new' },
  }));
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home };
  const checks = await runChecks({
    accounts: [account],
    env: envNone,
    fetchImpl: noFetch,
    settings: {
      laneTokens: {
        'lane-1': { token: 'tok-a', accountId: 'claude-work', mintedAt: 1, organizationUuid: 'org-old', accountUuid: 'acct-old' },
        'lane-2': { token: 'tok-b', accountId: 'claude-work', mintedAt: 1, organizationUuid: 'org-new', accountUuid: 'acct-new' },
        'lane-3': { token: 'tok-c', accountId: 'claude-work', mintedAt: 1 },
      },
    },
  });
  const c = checks.find((x) => x.id === 'lane-token-identity-lane-1');
  assert.equal(c.level, 'warn');
  assert.match(c.title, /no longer matches the folder sign-in/);
  assert.match(c.detail, /switchboard lane-token lane-1/);
  assert.equal(c.fix.action, 'mint-lane-token');
  assert.equal(c.fix.args.laneId, 'lane-1');
  assert.equal(JSON.stringify(checks).includes('tok-a'), false);
  // A stamp matching the folder's login is not a finding. An entry with NO stamp is:
  // no legitimately minted entry lacks one, so it is out of band (hand-edited, copied,
  // restored from an older backup) and stops being handed out until re-minted.
  assert.equal(checks.find((x) => x.id === 'lane-token-identity-lane-2'), undefined);
  const unstamped = checks.find((x) => x.id === 'lane-token-identity-lane-3');
  assert.equal(unstamped.level, 'warn');
  assert.equal(JSON.stringify(checks).includes('tok-c'), false);
});

test('a stamped token whose folder identity is unreadable warns rather than trusts', async () => {
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tmpHome() };
  const checks = await runChecks({
    accounts: [account],
    env: envNone,
    fetchImpl: noFetch,
    settings: {
      laneTokens: {
        'lane-1': { token: 'tok-a', accountId: 'claude-work', mintedAt: 1, organizationUuid: 'org-old' },
      },
    },
  });
  const c = checks.find((x) => x.id === 'lane-token-identity-lane-1');
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /sign-in cannot be read/);
});

test('a dead token whose account is gone still warns, under the account id it knew', async () => {
  const checks = await runChecks({
    env: envNone,
    fetchImpl: noFetch,
    settings: {
      laneTokens: {
        'lane-9': { token: 'tok-x', accountId: 'claude-gone', mintedAt: 1, dead: true, deadReason: 'revoked or expired', checkedAt: 2 },
      },
    },
  });
  const c = checks.find((x) => x.id === 'lane-token-lane-9');
  assert.equal(c.level, 'warn');
  assert.match(c.title, /claude-gone/);
});

// ---- Which expiry stamp the login check reads ----
//
// `expiresAt` is the access token: hours long by design and refreshed silently.
// `refreshTokenExpiresAt` is the login. Reading the first warned on every account
// permanently and could never go green, because an access token is always hours away.

test('a login is healthy even when its access token is hours from lapsing', () => {
  const now = Date.now();
  const s = claudeLoginState({
    expiresAt: now + 8 * 60 * 60 * 1000,
    refreshTokenExpiresAt: now + 27 * 24 * 60 * 60 * 1000,
  }, now);
  assert.equal(s.level, 'ok', 'a short-lived access token is not a problem');
  assert.match(s.detail, /valid until/);
});

test('an already-lapsed access token is still not a warning', () => {
  const now = Date.now();
  const s = claudeLoginState({
    expiresAt: now - 60 * 60 * 1000,
    refreshTokenExpiresAt: now + 20 * 24 * 60 * 60 * 1000,
  }, now);
  assert.equal(s.level, 'ok', 'it refreshes itself on next use');
});

test('the login itself running out is the thing worth warning about', () => {
  const now = Date.now();
  const soon = claudeLoginState({ refreshTokenExpiresAt: now + 3 * 24 * 60 * 60 * 1000 }, now);
  assert.equal(soon.level, 'warn');
  assert.match(soon.detail, /Sign in again before then/);

  const gone = claudeLoginState({ refreshTokenExpiresAt: now - 24 * 60 * 60 * 1000 }, now);
  assert.equal(gone.level, 'warn');
  assert.match(gone.detail, /Login expired/);
});

test('a login comfortably in date reports ok, not a warning', () => {
  const now = Date.now();
  for (const days of [8, 27, 90, 365]) {
    const s = claudeLoginState({ refreshTokenExpiresAt: now + days * 24 * 60 * 60 * 1000 }, now);
    assert.equal(s.level, 'ok', `${days} days out should be ok`);
  }
});

test('an older credential file with no refresh stamp is not warned about', () => {
  const now = Date.now();
  assert.equal(claudeLoginState({ expiresAt: now + 60 * 60 * 1000 }, now).level, 'ok');
  assert.equal(claudeLoginState({ expiresAt: now - 60 * 60 * 1000 }, now).level, 'ok');
  assert.equal(claudeLoginState({}, now).level, 'ok');
  assert.equal(claudeLoginState(undefined, now).level, 'ok');
});

// The old wording rounded 0.33 days up and said "1 days".
test('a sub-day figure is worded in hours, never as "1 days"', () => {
  const now = Date.now();
  const s = claudeLoginState({ refreshTokenExpiresAt: now + 8 * 60 * 60 * 1000 }, now);
  assert.match(s.detail, /about 8 hours/);
  assert.ok(!/1 days/.test(s.detail));
});

test('epoch seconds and epoch milliseconds are both understood', () => {
  const now = Date.now();
  const inTwentyDays = now + 20 * 24 * 60 * 60 * 1000;
  const asMs = claudeLoginState({ refreshTokenExpiresAt: inTwentyDays }, now);
  const asSeconds = claudeLoginState({ refreshTokenExpiresAt: Math.floor(inTwentyDays / 1000) }, now);
  assert.equal(asMs.level, 'ok');
  assert.equal(asSeconds.level, 'ok', 'seconds must not read as 1970');
});

// ---- Login state on the Accounts page ----
//
// The card offers "Sign in again" whatever the state, so without this the link
// reads the same whether the login is good for a month or ran out yesterday.

test('an account with no credential file reads as not signed in', () => {
  const s = accountLoginState({ provider: 'claude', home: tmpHome() });
  assert.equal(s.signedIn, false);
  assert.equal(s.level, 'warn');
  assert.match(s.detail, /Not signed in/);
});

test('a healthy claude account carries its login date, not its access token', () => {
  const now = Date.now();
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: 't',
      expiresAt: now + 6 * 3600 * 1000,
      refreshTokenExpiresAt: now + 27 * 24 * 3600 * 1000,
    },
  }));
  const s = accountLoginState({ provider: 'claude', home }, now);
  assert.equal(s.signedIn, true);
  assert.equal(s.level, 'ok');
  assert.match(s.detail, /valid until/);
});

test('an expired claude login says so on the account card', () => {
  const now = Date.now();
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { refreshToken: 'r', refreshTokenExpiresAt: now - 24 * 3600 * 1000 },
  }));
  const s = accountLoginState({ provider: 'claude', home }, now);
  assert.equal(s.level, 'warn');
  assert.match(s.detail, /Sign in again/);
});

// Codex writes no stamp for the login behind its short-lived tokens. Inventing a date from
// the token it does have would repeat the bug this all came from.
test('codex reports being signed in and claims no expiry it cannot know', () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {} }));
  const s = accountLoginState({ provider: 'codex', home });
  assert.equal(s.signedIn, true);
  assert.equal(s.level, 'ok');
  assert.equal(s.detail, 'Signed in');
});

test('an unreadable credential file is never claimed as a verified sign-in', () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), '{not json');
  const s = accountLoginState({ provider: 'claude', home });
  assert.notEqual(s.signedIn, true);
  assert.notEqual(s.level, 'ok');
});

test('a secure-storage tombstone is not mistaken for a working Claude login', () => {
  const now = Date.now();
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      // This metadata can survive after the usable credential has moved or vanished.
      refreshTokenExpiresAt: now + 60 * 24 * 60 * 60 * 1000,
    },
  }));
  const s = accountLoginState({ provider: 'claude', home }, now);
  assert.notEqual(s.signedIn, true);
  assert.notEqual(s.level, 'ok');
  assert.doesNotMatch(s.detail, /valid until/i);
});

// A refused renewal is worth saying out loud, because the fix is somewhere else entirely:
// some other program on the machine renewed this login and kept the new key to itself.
// Diagnosed 2026-09-19, when a plain "Not signed in" sent two days of searching the wrong way.

function refusedTombstone(home, { now, writtenAt }) {
  const file = path.join(home, '.credentials.json');
  fs.writeFileSync(file, JSON.stringify({
    claudeAiOauth: {
      accessToken: '',
      refreshToken: '',
      expiresAt: 0,
      refreshTokenExpiresAt: now + 29 * 24 * 60 * 60 * 1000,
      subscriptionType: 'max',
    },
  }));
  fs.utimesSync(file, new Date(writtenAt), new Date(writtenAt));
  return file;
}

// The folder-only reader must not accuse anybody: these same marks are left behind by a login
// that moved to the system credential store, and that account is signed in and at fault for
// nothing. The sentence rides along as `ifSignedOut` until a vendor probe settles it.
test('a refused renewal is carried as a reason, not spoken, until the vendor confirms the sign-out', () => {
  const now = new Date('2026-09-19T20:00:00').getTime();
  const home = tmpHome();
  refusedTombstone(home, { now, writtenAt: new Date('2026-09-19T15:26:00').getTime() });
  const s = accountLoginState({ provider: 'claude', home }, now);
  assert.equal(s.signedIn, false);
  assert.equal(s.level, 'warn');
  assert.equal(s.detail, 'Not signed in');
  assert.equal(s.ifSignedOut.reason, 'renewal-refused');
  // Asserted on the shape, not on "3:26 PM": the clock time is rendered in the machine's own
  // locale, and every EU and UK machine writes 15:26.
  assert.match(s.ifSignedOut.detail, /^Signed out at .+: this login's renewal was refused\./);
  assert.match(s.ifSignedOut.detail, /without saving the new key/i);
  assert.equal(s.ifSignedOut.at, new Date('2026-09-19T15:26:00').getTime());
});

test('a refusal from an earlier day carries the date rather than a bare clock time', () => {
  const now = new Date('2026-09-19T20:00:00').getTime();
  const home = tmpHome();
  refusedTombstone(home, { now, writtenAt: new Date('2026-09-17T09:15:00').getTime() });
  const s = accountLoginState({ provider: 'claude', home }, now);
  assert.match(s.ifSignedOut.detail, /Signed out on /);
  assert.doesNotMatch(s.ifSignedOut.detail, /at \d/, 'a two-day-old time of day means nothing on its own');
});

// A stamp from the future is a wrong clock or a restored folder. The reason still stands; the
// moment does not, and printing "signed out at 8:51 PM" at 5:51 PM would invite a wrong guess.
test('a credential stamp from the future costs the time, not the reason', () => {
  const now = new Date('2026-09-19T20:00:00').getTime();
  const home = tmpHome();
  refusedTombstone(home, { now, writtenAt: now + 3 * 60 * 60 * 1000 });
  const s = accountLoginState({ provider: 'claude', home }, now);
  assert.equal(s.ifSignedOut.reason, 'renewal-refused');
  assert.equal(s.ifSignedOut.at, null);
  assert.equal(s.ifSignedOut.detail.startsWith('Signed out: '), true);
});

// The two states look alike in the file and are not the same problem: one needs a fresh
// sign-in, the other needs whatever is eating the refresh keys found and stopped.
// Each of these is a different way to hold no usable login, and none of them is a refusal.
// Offering a cause where there is none would send somebody hunting a program that is not there.
test('the other ways a folder can hold no login carry no cause at all', () => {
  const now = Date.now();
  for (const [what, record] of [
    ['a login that simply ran out', {
      accessToken: '', refreshToken: '', expiresAt: 0, refreshTokenExpiresAt: now - 24 * 60 * 60 * 1000,
    }],
    ['a file with no claude record in it', null],
    ['blank tokens with no login expiry to go with them', { accessToken: '', refreshToken: '', expiresAt: 0 }],
  ]) {
    const home = tmpHome();
    fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify(record ? { claudeAiOauth: record } : { other: 1 }));
    const s = accountLoginState({ provider: 'claude', home }, now);
    assert.equal(s.detail, 'Not signed in', what);
    assert.equal(s.ifSignedOut, undefined, what);
  }

  const never = accountLoginState({ provider: 'claude', home: tmpHome() }, now);
  assert.equal(never.detail, 'Not signed in');
  assert.equal(never.ifSignedOut, undefined);
});

test('an unreadable file timestamp costs the time but never the reason', () => {
  const now = Date.now();
  const home = tmpHome();
  refusedTombstone(home, { now, writtenAt: now });
  const s = accountLoginState({ provider: 'claude', home }, now, fs.readFileSync, () => {
    throw new Error('stat refused');
  });
  assert.equal(s.ifSignedOut.reason, 'renewal-refused');
  assert.equal(s.ifSignedOut.at, null);
  assert.match(s.ifSignedOut.detail, /^Signed out: /);
});

test('the vendor probe keeps the refusal sentence when it agrees nobody is signed in', async () => {
  const now = new Date('2026-09-19T20:00:00').getTime();
  const home = tmpHome();
  refusedTombstone(home, { now, writtenAt: new Date('2026-09-19T15:26:00').getTime() });
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    now,
    runImpl: async () => ({ stdout: '{"loggedIn":false}' }),
  });
  assert.equal(s.signedIn, false);
  assert.equal(s.verified, true);
  assert.match(s.detail, /renewal was refused/i);
});

// The folder's own story is only ever an explanation for being signed out. A vendor that
// says this account IS signed in (a system-store login, say) settles it, and that is exactly
// the account the refusal sentence would wrongly accuse.
test('a vendor-confirmed login is never contradicted by an old tombstone in the folder', async () => {
  const now = Date.now();
  const home = tmpHome();
  refusedTombstone(home, { now, writtenAt: now });
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    now,
    runImpl: async () => ({ stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' }),
  });
  assert.equal(s.signedIn, true);
  assert.doesNotMatch(s.detail, /refused/i);
});

test('parseClaudeAuthStatus allowlists the vendor status and account identity fields', () => {
  const signedIn = parseClaudeAuthStatus(JSON.stringify({
    loggedIn: true,
    authMethod: 'claude.ai',
    apiProvider: 'firstParty',
    email: 'private@example.test',
    orgId: 'org-work',
    orgName: 'Private Organization',
    subscriptionType: 'max',
    accessToken: 'must-never-leave-the-command-parser',
  }));
  assert.equal(signedIn.loggedIn, true);
  assert.equal(signedIn.organizationUuid, 'org-work');
  assert.equal(signedIn.email, 'private@example.test');
  assert.equal(signedIn.plan, 'max');
  assert.equal(JSON.stringify(signedIn).includes('must-never-leave'), false, 'unexpected credential fields are dropped');

  const signedOut = parseClaudeAuthStatus('{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}');
  assert.equal(signedOut.loggedIn, false);
  assert.equal(signedOut.authMethod, 'none');

  assert.equal(parseClaudeAuthStatus('not json'), null);
  assert.equal(parseClaudeAuthStatus('{}'), null);
});

test('the vendor auth probe launches an absolute native executable without a shell', async () => {
  const home = tmpHome();
  const executable = 'C:\\Program Files\\Claude Code\\claude.exe';
  let invocation;
  await verifiedAccountLoginState({ provider: 'claude', home }, {
    executable,
    runImpl: async (file, args, options) => {
      invocation = { file, args, options };
      return { stdout: '{"loggedIn":false}' };
    },
  });

  assert.equal(invocation.file, executable);
  assert.deepEqual(invocation.args, ['auth', 'status', '--json']);
  assert.equal(invocation.options.shell, false);
  assert.equal(invocation.options.windowsVerbatimArguments, undefined);
});

test('the vendor auth probe runs cmd and bat npm shims through a constrained cmd.exe command', async () => {
  const home = tmpHome();
  for (const extension of ['cmd', 'BAT']) {
    const executable = `C:\\Program Files (x86)\\Claude & Co\\claude.${extension}`;
    let invocation;
    await verifiedAccountLoginState({ provider: 'claude', home }, {
      executable,
      runImpl: async (file, args, options) => {
        invocation = { file, args, options };
        return { stdout: '{"loggedIn":false}' };
      },
    });

    assert.equal(invocation.file, 'cmd.exe');
    assert.deepEqual(invocation.args, [
      '/d',
      '/s',
      '/v:off',
      '/c',
      `""${executable}" auth status --json"`,
    ]);
    assert.equal(invocation.options.shell, false);
    assert.equal(invocation.options.windowsVerbatimArguments, true);
    assert.equal(invocation.options.env.CLAUDE_CONFIG_DIR, home);
  }
});

test('a batch-shim path that cmd could expand is rejected before launch', () => {
  assert.throws(
    () => claudeAuthStatusLaunch('C:\\Users\\%USERNAME%\\claude.cmd'),
    /unsafe/i,
  );
});

test('the vendor auth probe overrides a plausible but unusable credential tombstone', async () => {
  const now = Date.now();
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({
    claudeAiOauth: { accessToken: '', refreshToken: '', refreshTokenExpiresAt: now + 60 * 24 * 60 * 60 * 1000 },
  }));
  let invocation;
  const runImpl = async (file, args, options) => {
    invocation = { file, args, options };
    const error = new Error('Command failed with exit code 1');
    error.code = 1;
    // `claude auth status` deliberately exits nonzero when logged out, but its JSON is
    // still the authoritative result and must not be discarded with the rejection.
    error.stdout = '{"loggedIn":false,"authMethod":"none","apiProvider":"firstParty"}';
    throw error;
  };
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, { runImpl, now });
  assert.equal(s.signedIn, false);
  // This fixture is the shape Claude leaves after a refused renewal, and the vendor has just
  // confirmed the sign-out, so the card may now say why. Either way: never a working login.
  assert.equal(s.reason, 'renewal-refused');
  assert.doesNotMatch(s.detail, /^Signed in/);
  assert.match(String(invocation.file), /claude/i);
  assert.deepEqual(invocation.args, ['auth', 'status', '--json']);
  assert.equal(invocation.options.env.CLAUDE_CONFIG_DIR, home);
  assert.equal(invocation.options.windowsHide, true);
});

test('the vendor auth probe recognizes a system-store login even without a token file', async () => {
  const home = tmpHome();
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    runImpl: async () => ({
      stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', orgId: 'org-secure' }),
    }),
  });
  assert.equal(s.signedIn, true);
  assert.equal(s.level, 'ok');
  assert.equal(s.organizationUuid, 'org-secure');
});

test('a Max 20x account is shown as Ultra, the name Claude itself now uses', async () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    oauthAccount: { organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' },
  }));
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    runImpl: async () => ({
      stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }),
    }),
  });
  assert.equal(s.plan, 'Ultra');
});

test('a plan Switchboard has no new name for keeps the vendor word, capitalized', async () => {
  // No .claude.json at all: the tier is unknown, so "max" must not be guessed into Ultra.
  const home = tmpHome();
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    runImpl: async () => ({
      stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' }),
    }),
  });
  assert.equal(s.plan, 'Max');
  assert.equal(claudePlanName('max', 'default_claude_max_5x'), 'Max');
  assert.equal(claudePlanName('pro', null), 'Pro');
  assert.equal(claudePlanName(null, 'default_claude_max_20x'), null);
});

test('API-key auth is not misreported as a Claude subscription login', async () => {
  const home = tmpHome();
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    runImpl: async () => ({
      stdout: JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }),
    }),
  });
  assert.equal(s.signedIn, false);
  assert.equal(s.level, 'warn');
  assert.match(s.detail, /API-key authentication/i);
  assert.equal(s.verified, true);
});

test('a verified subscription login preserves an approaching refresh-expiry warning', async () => {
  const now = 2_000_000_000_000;
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({
    claudeAiOauth: {
      accessToken: 'readable',
      refreshToken: 'refreshable',
      refreshTokenExpiresAt: now + 2 * 24 * 60 * 60 * 1000,
    },
  }));
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    now,
    runImpl: async () => ({ stdout: '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' }),
  });
  assert.equal(s.signedIn, true);
  assert.equal(s.level, 'warn');
  assert.match(s.detail, /expires/i);
});

test('a failed vendor probe is unknown rather than a false negative for secure storage', async () => {
  const home = tmpHome();
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    runImpl: async () => { throw new Error('unavailable'); },
  });
  assert.equal(s.signedIn, null);
  assert.equal(s.level, 'info');
  assert.equal(s.verified, false);
});

test('an unavailable vendor probe falls back without upgrading unknown metadata to signed in', async () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.json'), '{not json');
  const s = await verifiedAccountLoginState({ provider: 'claude', home }, {
    runImpl: async () => { throw new Error('claude is unavailable'); },
  });
  assert.notEqual(s.signedIn, true);
  assert.notEqual(s.level, 'ok');
});

test('Health uses an authoritative supplied login state instead of contradicting Accounts', async () => {
  const account = { id: 'claude-secure', provider: 'claude', label: 'Secure', home: tmpHome() };
  const checks = await runChecks({
    accounts: [account],
    loginStates: { [account.id]: { signedIn: true, level: 'ok', detail: 'Signed in', verified: true } },
    env: envNone,
    fetchImpl: noFetch,
  });
  const credential = checks.find((check) => check.id === `cred-${account.id}`);
  assert.equal(credential.level, 'ok');
  assert.match(credential.title, /signed in/i);
});

test('Health names provider-routing overrides that bypass account folders', async () => {
  const env = {
    user: (name) => (name === 'CLAUDE_CODE_USE_BEDROCK' ? '1' : null),
    machine: () => null,
  };
  const checks = await runChecks({ env, fetchImpl: noFetch });
  const override = checks.find((check) => check.id === 'routing-override-CLAUDE_CODE_USE_BEDROCK');
  assert.equal(override.level, 'warn');
  assert.match(override.detail, /ignore the account Switchboard set for new terminals/i);
  assert.equal(override.fix.args.name, 'CLAUDE_CODE_USE_BEDROCK');
});

test('an unknown provider is reported rather than assumed fine', () => {
  const s = accountLoginState({ provider: 'nope', home: tmpHome() });
  assert.equal(s.signedIn, false);
  assert.equal(s.level, 'warn');
});

test('a registration whose tool has gone is reported, with a fix that only unregisters', async () => {
  const accounts = [
    { id: 'claude-default', provider: 'claude', label: 'Main', home: 'C:\home\.claude' },
    { id: 'qwen-default', provider: 'qwen', label: 'Default', home: 'C:\home\.qwen' },
  ];

  const checks = await runChecks({
    accounts,
    isInstalled: (id) => id === 'claude',
    fetchImpl: async () => { throw new Error('offline'); },
  });

  const stray = checks.find((c) => c.id === 'stray-account-qwen-default');
  assert.ok(stray, 'the missing tool is reported');
  assert.equal(stray.level, 'info', 'nothing is broken, so it is not a warning');
  assert.equal(stray.fix.action, 'unregister-account');
  assert.equal(stray.fix.args.id, 'qwen-default');
  assert.match(stray.detail, /folder .* and its sign-in stay/);
  assert.equal(stray.fix.label, 'Remove');
  assert.match(stray.fix.confirm, /Its folder and sign-in stay on this computer/);
  assert.equal(checks.some((c) => c.id === 'stray-account-claude-default'), false, 'an installed tool is not flagged');
});

test('an account whose tool is not installed gets no Sign in on Health, for every tool, and an installed one still does', async () => {
  const accounts = [
    { id: 'claude-default', provider: 'claude', label: 'Main', home: 'C:\\home\\.claude' },
    { id: 'codex-default', provider: 'codex', label: 'Default', home: 'C:\\home\\.codex' },
    { id: 'gemini-default', provider: 'gemini', label: 'Default', home: 'C:\\home' },
    { id: 'qwen-default', provider: 'qwen', label: 'Default', home: 'C:\\home\\.qwen' },
  ];
  const signedOut = { signedIn: false, level: 'warn', detail: 'Not signed in' };
  const loginStates = Object.fromEntries(accounts.map((a) => [a.id, signedOut]));
  const checks = await runChecks({
    accounts,
    loginStates,
    isInstalled: (id) => id === 'claude',
    fetchImpl: async () => { throw new Error('offline'); },
  });

  for (const id of ['codex-default', 'gemini-default', 'qwen-default']) {
    assert.equal(checks.some((c) => c.id === `cred-${id}`), false, `${id} has no sign-in line`);
    assert.equal(checks.some((c) => c.fix?.action === 'signin' && c.fix.args.id === id), false, `${id} has no Sign in`);
    assert.ok(checks.some((c) => c.id === `stray-account-${id}`), `${id} is reported as not installed`);
  }
  const claude = checks.find((c) => c.id === 'cred-claude-default');
  assert.equal(claude.fix.action, 'signin', 'an installed tool still offers Sign in');
});

test('without a way to tell what is installed, nothing is called stray', async () => {
  const checks = await runChecks({
    accounts: [{ id: 'qwen-default', provider: 'qwen', label: 'Default', home: 'C:\home\.qwen' }],
    fetchImpl: async () => { throw new Error('offline'); },
  });

  assert.equal(checks.some((c) => c.id.startsWith('stray-account-')), false);
});

test('a lane token this machine cannot decrypt warns once, and is not also reported as a mismatch', async () => {
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tmpHome() };
  const checks = await runChecks({
    accounts: [account],
    env: envNone,
    fetchImpl: noFetch,
    settings: {
      laneTokens: {
        'lane-1': { token: null, sealed: 'enc:v1:dpapi:QUJD', unreadable: true, accountId: 'claude-work', mintedAt: 1 },
      },
    },
  });
  const c = checks.find((x) => x.id === 'lane-token-unreadable-lane-1');
  assert.equal(c.level, 'warn');
  assert.equal(c.title, 'The approval (setup token) for Work cannot be read on this computer');
  assert.equal(c.fix.label, 'Approve again');
  assert.match(c.detail, /switchboard lane-token lane-1/);
  // The window shows the same reason without the command, because the fix is a button there.
  assert.equal(c.windowDetail, 'It was saved under a different user name, computer name or home folder, so this account cannot be lent and switchboard run gets no setup token from it; terminals on this computer still use its own sign-in.');
  assert.deepEqual(c.fix.args, { laneId: 'lane-1', label: 'Work' });
  assert.equal(checks.find((x) => x.id === 'lane-token-identity-lane-1'), undefined);
});

test('an API key ignored by a tool in use here is named in Health, and nothing is offered to remove it', async () => {
  const env = {
    user: (name) => (name === 'OPENAI_API_KEY' ? 'k' : null),
    machine: () => null,
    process: () => null,
  };
  const accounts = [{ id: 'codex-work', provider: 'codex', label: 'Work', home: tmpHome() }];
  const checks = await runChecks({ accounts, env, fetchImpl: noFetch });
  const c = checks.find((x) => x.id === 'ignored-key-OPENAI_API_KEY');
  assert.equal(c.level, 'info');
  assert.match(c.title, /Codex/);
  assert.doesNotMatch(c.title, /Qwen/, 'only the tools in use are named');
  // The same variable serves gh, git and other programs Switchboard cannot see.
  assert.equal(c.fix, undefined);
  assert.equal(REMOVABLE_USER_ENV_VARS.includes('OPENAI_API_KEY'), false);
});

test('an API key for a tool nobody uses here is none of Health\'s business', async () => {
  const env = {
    user: (name) => (name === 'GH_TOKEN' || name === 'OPENAI_API_KEY' ? 'k' : null),
    machine: () => null,
    process: () => null,
  };
  const checks = await runChecks({ env, fetchImpl: noFetch });
  assert.equal(checks.some((x) => x.id.startsWith('ignored-key-')), false);
});

test('a Claude lane that holds no setup token at all is a warning while lending is on, with the one-command fix', async () => {
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tmpHome() };
  const checks = await runChecks({
    accounts: [account],
    env: envNone,
    fetchImpl: noFetch,
    settings: {
      gateway: { enabled: true },
      lanes: [
        { id: 'lane-1', harness: 'claude', provider: 'claude', accountId: 'claude-work', billing: 'subscription' },
        { id: 'lane-2', harness: 'claude', provider: 'claude', accountId: 'claude-work', billing: 'subscription' },
        { id: 'lane-3', harness: 'codex', provider: 'codex', accountId: 'codex-work', billing: 'subscription' },
        { id: 'lane-4', harness: 'claude', provider: 'claude', accountId: 'claude-work', billing: 'subscription' },
      ],
      laneTokens: {
        'lane-2': { token: 'tok-live', accountId: 'claude-work', mintedAt: 1 },
        'lane-4': { token: 'tok-dead', accountId: 'claude-work', mintedAt: 1, dead: true, deadReason: 'revoked or expired' },
      },
    },
  });
  const c = checks.find((x) => x.id === 'lane-token-missing-lane-1');
  assert.equal(c.level, 'warn');
  assert.equal(c.title, 'Lending for Work needs approval');
  // The window's words leave the command out: the Approve button is on the same line.
  for (const x of checks.filter((y) => y.id.startsWith('lane-token'))) assert.doesNotMatch(x.windowDetail, /switchboard lane-token/, x.id);
  assert.match(c.detail, /switchboard lane-token lane-1/);
  assert.match(c.detail, /switchboard lane-token --missing/);
  assert.equal(checks.find((x) => x.id === 'lane-token-missing-lane-2'), undefined, 'a live token is not a finding');
  assert.equal(checks.find((x) => x.id === 'lane-token-missing-lane-3'), undefined, 'only Claude lanes carry setup tokens');
  assert.equal(checks.find((x) => x.id === 'lane-token-missing-lane-4'), undefined, 'a dead token has its own line');
  assert.ok(checks.find((x) => x.id === 'lane-token-lane-4'));
  // Both the missing and the dead token carry the approve button for their own row: Approve
  // for one never approved, Approve again for one whose approval ran out.
  assert.deepEqual(c.fix.args, { laneId: 'lane-1', label: 'Work' });
  assert.equal(c.fix.action, 'mint-lane-token');
  assert.equal(c.fix.label, 'Approve');
  assert.equal(checks.find((x) => x.id === 'lane-token-lane-4').fix.label, 'Approve again');
  // These lines are shown in the window, so none of them teaches the word lane or the broker.
  for (const x of checks.filter((y) => y.id.startsWith('lane-token'))) {
    const words = `${x.title} ${x.detail.replace(/\(switchboard lane-token[^)]*\)/g, '')} ${x.fix.label} ${x.fix.confirm}`;
    assert.doesNotMatch(words, /\blanes?\b|broker|\bmint/i, x.id);
  }
  assert.match(c.fix.confirm, /paste it back/);
  assert.deepEqual(checks.find((x) => x.id === 'lane-token-lane-4').fix.args, { laneId: 'lane-4', label: 'Work' });
  // No doctor text may send a caller inside WSL to a "folder mode" it never had.
  assert.ok(!checks.some((x) => /folder mode/i.test(`${x.title} ${x.detail}`)));
});

test('a missing approval raises no alarm while lending is off: the row stays, as information, with its Approve button', async () => {
  const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tmpHome() };
  const lanes = [{ id: 'lane-1', harness: 'claude', provider: 'anthropic', accountId: 'claude-work', billing: 'subscription' }];
  for (const gateway of [undefined, { enabled: false }]) {
    const checks = await runChecks({ accounts: [account], env: envNone, fetchImpl: noFetch, settings: { lanes, ...(gateway ? { gateway } : {}) } });
    const c = checks.find((x) => x.id === 'lane-token-missing-lane-1');
    assert.equal(c.level, 'info', JSON.stringify(gateway));
    assert.equal(c.title, 'Lending for Work needs approval');
    assert.equal(c.fix.label, 'Approve');
  }
});

test('a T3 environment whose setup failed, or whose wrapper is older than this Switchboard, is a warning with the command that fixes it', async () => {
  const settings = {
    lanes: [], laneTokens: {},
    t3Environments: {
      'ssh:w': { id: 'ssh:w', kind: 'ssh', name: 'w', lastOk: false, lastError: 'w cannot reach the broker', accounts: [] },
      'wsl:U': { id: 'wsl:U', kind: 'wsl', name: 'U', lastOk: true, accounts: [], leaseSha: 'old' },
      'wsl:V': { id: 'wsl:V', kind: 'wsl', name: 'V', lastOk: true, accounts: [], leaseSha: 'new' },
    },
  };
  const checks = await runChecks({ settings, env: envNone, fetchImpl: noFetch, t3LeaseSha: 'new' });
  const t3 = checks.filter((c) => c.id.startsWith('t3-env-'));
  assert.deepEqual(t3.map((c) => c.id).sort(), ['t3-env-ssh:w', 't3-env-wsl:U']);
  assert.match(t3.find((c) => c.id === 't3-env-ssh:w').detail, /cannot reach the broker.*switchboard t3 setup ssh:w/);
  // The window gives the button to press instead of the command.
  assert.match(t3.find((c) => c.id === 't3-env-ssh:w').windowDetail, /cannot reach the broker.*\. Use Set up again on Other places\.$/);
  assert.doesNotMatch(t3.find((c) => c.id === 't3-env-ssh:w').windowDetail, /switchboard t3/);
  assert.match(t3.find((c) => c.id === 't3-env-wsl:U').title, /out of date/);
});

test('this machine\'s T3 is a warning while T3 would start a real Claude in a wrapper folder, though its last setup passed', async () => {
  const settings = {
    lanes: [], laneTokens: {},
    t3Environments: { local: { id: 'local', kind: 'local', name: 'this computer', lastOk: true, accounts: [], leaseSha: 'new' } },
  };
  const quiet = await runChecks({ settings, env: envNone, fetchImpl: noFetch, t3LeaseSha: 'new', t3LocalFolders: { takenOver: [], extras: [] } });
  assert.equal(quiet.find((c) => c.id === 't3-env-local'), undefined);

  // T3 lists such an entry as healthy and the wrapper is never run, so this line is the one
  // place a person is told the entry is on this machine's own sign-in.
  const checks = await runChecks({ settings, env: envNone, fetchImpl: noFetch, t3LeaseSha: 'new', t3LocalFolders: { takenOver: ['switchboard-lease'], extras: ['switchboard-lease'] } });
  const c = checks.find((x) => x.id === 't3-env-local');
  assert.equal(c.level, 'warn');
  assert.match(c.title, /cannot borrow accounts from Switchboard/);
  assert.match(c.detail, /copy of Claude found in switchboard-lease in place of Switchboard's start script.*Run: switchboard t3 setup local/);

  const untidy = await runChecks({ settings, env: envNone, fetchImpl: noFetch, t3LeaseSha: 'new', t3LocalFolders: { takenOver: [], extras: ['t3-claude-default'] } });
  assert.match(untidy.find((x) => x.id === 't3-env-local').title, /out of date/);
});

test('Health says to restart T3 Code for a day after a real Claude was moved out, without telling anyone to set up again', async () => {
  const now = Date.parse('2026-11-27T21:00:00Z');
  const hour = 60 * 60 * 1000;
  const settings = {
    lanes: [], laneTokens: {},
    t3Environments: { local: { id: 'local', kind: 'local', name: 'this computer', lastOk: true, accounts: [], leaseSha: 'new', restartT3At: now - hour, setAside: '/kept/here' } },
  };
  const inputs = { settings, env: envNone, fetchImpl: noFetch, t3LeaseSha: 'new', t3LocalFolders: { takenOver: [], extras: [] } };

  // The tray moves the copy out at start with nobody watching, and its steps are not shown.
  // T3 then cannot start those entries until it is restarted, and this is where that is said.
  const c = (await runChecks({ ...inputs, now })).find((x) => x.id === 't3-env-local');
  assert.equal(c.level, 'info', 'not a warning: Switchboard cannot tell whether T3 was restarted since');
  assert.match(c.title, /T3 Code may need a restart/);
  assert.match(c.detail, /a copy of Claude was moved out of its start-script folders 1 h ago \(kept in \/kept\/here\): restart T3 Code if its Switchboard entries do not start\.$/);
  assert.doesNotMatch(c.detail, /switchboard t3 setup/, 'setting up again would change nothing');

  assert.equal((await runChecks({ ...inputs, now: now + 25 * hour })).find((x) => x.id === 't3-env-local'), undefined);
});
