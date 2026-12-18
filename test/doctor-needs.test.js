import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';
import { withoutComments } from '../test-support/code-only.js';
import { runChecks, claudeLoginState } from '../core/doctor.js';
import { statusView } from '../core/attention.js';

/**
 * The status sentence reads out what needs the person. A health check's title describes the
 * check and can name the part that is fine ("Claude Code Work is signed in" for a login about
 * to run out), so every check that can be amber or red carries its own short words for what
 * needs the person (`needs`), and the sentence uses those. These tests make every amber and
 * red check core/doctor.js can give, and read its source for any new one.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const noFetch = async () => { throw new Error('offline'); };

/** Every amber and red check at once: one of each kind runChecks can give. */
async function everyAmberAndRed() {
  const signedOut = tempDir('sb-dn-');
  const renew = tempDir('sb-dn-');
  const codex = tempDir('sb-dn-');
  fs.writeFileSync(path.join(codex, 'config.toml'), 'base_url = "http://127.0.0.1:9999/v1"\n');
  const lent = tempDir('sb-dn-');
  const set = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN']);
  const env = { user: (n) => (set.has(n) ? 'placeholder' : null), machine: () => null, process: () => null };
  const accounts = [
    { id: 'claude-out', provider: 'claude', label: 'Out', home: signedOut },
    { id: 'claude-renew', provider: 'claude', label: 'Renew', home: renew },
    { id: 'codex-routed', provider: 'codex', label: 'Routed', home: codex },
    { id: 'claude-lent', provider: 'claude', label: 'Lent', home: lent },
  ];
  const loginStates = {
    'claude-out': { signedIn: false, level: 'warn', detail: 'Not signed in' },
    'claude-renew': { signedIn: true, ...claudeLoginState({ refreshTokenExpiresAt: NOW + 3 * DAY }, NOW) },
    'codex-routed': { signedIn: true, level: 'ok', detail: 'Signed in' },
    'claude-lent': { signedIn: true, level: 'ok', detail: 'Signed in' },
  };
  const settings = {
    gateway: { enabled: true },
    lanes: [{ id: 'lane-missing', harness: 'claude', provider: 'anthropic', accountId: 'claude-lent', billing: 'subscription' }],
    laneTokens: {
      'lane-dead': { token: 'tok-dead', accountId: 'claude-lent', dead: true },
      'lane-unreadable': { accountId: 'claude-lent', unreadable: true },
      'lane-mismatch': { token: 'tok-live', accountId: 'claude-lent', organizationUuid: 'org-old' },
    },
    t3Environments: {
      'ssh:w': { id: 'ssh:w', kind: 'ssh', name: 'w', lastOk: false, lastError: 'w cannot reach the broker', accounts: [] },
      'wsl:U': { id: 'wsl:U', kind: 'wsl', name: 'U', lastOk: true, accounts: [], leaseSha: 'old' },
    },
  };
  return runChecks({ accounts, loginStates, settings, env, fetchImpl: noFetch, t3LeaseSha: 'new', isInstalled: () => true, now: NOW });
}

test('every check that can be amber or red says what needs the person in words of its own', async () => {
  const checks = await everyAmberAndRed();
  const needing = checks.filter((c) => c.level === 'warn' || c.level === 'bad');
  // One of every kind core/doctor.js can make amber or red.
  const kinds = new Set(needing.map((c) => c.id.replace(/-(claude|codex)-.*$|-lane-.*$|-ssh:.*$|-wsl:.*$|-(ANTHROPIC|CLAUDE)_.*$/, '')));
  assert.deepEqual([...kinds].sort(), ['billing-override', 'codex-baseurl', 'cred', 'lane-token', 'lane-token-identity', 'lane-token-missing', 'lane-token-unreadable', 'routing-override', 't3-env', 'token-pin'].sort());
  for (const c of needing) {
    assert.equal(typeof c.needs, 'string', `${c.id} has its words`);
    assert.ok(c.needs.trim().length > 0 && c.needs.length <= 80, `${c.id}: short (${c.needs})`);
    assert.doesNotMatch(c.needs, /\bis signed in\b|\bno api key\b|\bis running\b|\bup to date\b/i, `${c.id} names a problem, never the part that is fine: ${c.needs}`);
  }
  assert.equal(checks.find((c) => c.id === 'cred-claude-renew').needs, 'Claude Code Renew needs a new sign-in');
  assert.equal(checks.find((c) => c.id === 'cred-claude-out').needs, 'Claude Code Out is not signed in');
});

test('the sentence names a login about to run out, or run out, as needing a new sign-in, never as signed in', async () => {
  for (const ends of [NOW + 3 * DAY, NOW - 2 * DAY]) {
    const login = { signedIn: true, ...claudeLoginState({ refreshTokenExpiresAt: ends }, NOW) };
    assert.equal(login.level, 'warn');
    const checks = await runChecks({
      accounts: [{ id: 'claude-work', provider: 'claude', label: 'Work', home: tempDir('sb-dn-') }],
      loginStates: { 'claude-work': login },
      env: { user: () => null, machine: () => null, process: () => null },
      fetchImpl: noFetch,
      now: NOW,
    });
    const view = statusView({ checks, watchMode: 'off', lending: { on: false, needsYou: false } });
    assert.equal(view.text, '1 thing needs you: Claude Code Work needs a new sign-in.');
    assert.equal(view.tray, view.text);
    assert.doesNotMatch(view.text, /is signed in/);
    assert.equal(view.show.id, 'cred-claude-work');
  }
});

test('the sentence reads out each check by its words, for every amber and red check', async () => {
  const checks = await everyAmberAndRed();
  const view = statusView({ checks });
  const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
  for (const item of view.items) assert.equal(item.title, byId[item.id].needs, item.id);
  assert.equal(view.healthCount, checks.filter((c) => c.level === 'warn' || c.level === 'bad').length);
});

test('a check added to core/doctor.js that can be amber or red cannot leave out its words', () => {
  // Each check is pushed as one object literal; one whose level can be amber or red (a
  // literal 'warn' or 'bad', or a level taken from elsewhere) must carry `needs`.
  const code = withoutComments(fs.readFileSync(path.join(root, 'core', 'doctor.js'), 'utf8'));
  const body = code.slice(code.indexOf('export async function runChecks('));
  const pushes = [];
  const re = /checks\.push\(\{/g;
  let m;
  while ((m = re.exec(body))) {
    let depth = 1;
    let i = m.index + m[0].length;
    for (; i < body.length && depth > 0; i += 1) {
      if (body[i] === '{') depth += 1;
      else if (body[i] === '}') depth -= 1;
    }
    pushes.push(body.slice(m.index, i));
  }
  assert.ok(pushes.length >= 15, `found the checks (${pushes.length})`);
  const missing = pushes
    .filter((p) => !/level: '(ok|info)',/.test(p))
    .filter((p) => !/\n\s+needs: /.test(p))
    .map((p) => p.slice(0, 120));
  assert.deepEqual(missing, []);
});
