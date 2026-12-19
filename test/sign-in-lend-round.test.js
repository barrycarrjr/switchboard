// The regular Codex round (core/t3env-run.js runCodexLendRound): this computer renews when due
// and sends each machine its lent copy. Run against a throwaway settings folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';

process.env.APPDATA = tempDir('sb-signin-lend-');
const { saveSettings, loadSettings } = await import('../core/settings.js');
const { saveRegistry } = await import('../core/accounts.js');
const { runCodexLendRound } = await import('../core/t3env-run.js');
const { LENT_CODEX_REFRESH_TOKEN } = await import('../core/t3env.js');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const mark = (k, v) => `@@${k}=${Buffer.from(v).toString('base64')}`;

function setUp({ exp = NOW + 5 * DAY } = {}) {
  const home = path.join(tempDir('sb-signin-lend-'), '.codex');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({
    tokens: { id_token: jwt({}), access_token: jwt({ exp: Math.floor(exp / 1000) }), refresh_token: 'rt-real', account_id: 'acct-1' },
    last_refresh: new Date(NOW - 5 * DAY).toISOString(),
  }));
  saveRegistry({ accounts: [{ id: 'codex-main', provider: 'codex', label: 'Main', home }] });
  saveSettings({
    t3Environments: {
      'ssh:w1': { id: 'ssh:w1', kind: 'ssh', name: 'w1', lastOk: true, codexLent: ['codex-main'] },
      'ssh:w2': { id: 'ssh:w2', kind: 'ssh', name: 'w2', lastOk: true, codexLent: [] },
    },
  });
}

const resolve = async (ids) => ids.map((id) => ({ id, kind: 'ssh', name: id.slice(4) }));

test('a round sends the lent copy only to the machines that have one, and notes when it was sent', async () => {
  setUp();
  const scripts = [];
  const run = async (target, script) => {
    scripts.push([target.id, script]);
    return { code: 0, stdout: [mark('codexlend', '.codex written'), mark('done', '1')].join('\n'), stderr: '' };
  };
  const fetchImpl = async () => { throw new Error('no renewal is due, so OpenAI is not asked'); };
  const res = await runCodexLendRound({ run, resolve, now: NOW, fetchImpl });
  assert.deepEqual(res.sent, [{ target: 'ssh:w1', ok: true, error: null, written: ['.codex'] }]);
  assert.deepEqual(scripts.map(([id]) => id), ['ssh:w1'], 'w2 has nothing lent, so it is not contacted');
  const lent = JSON.parse(Buffer.from(/put "\$f" 600 '([^']+)'/.exec(scripts[0][1])[1], 'base64').toString('utf8'));
  assert.equal(lent.tokens.refresh_token, LENT_CODEX_REFRESH_TOKEN, 'the real renewal key stays here');
  assert.equal(lent.tokens.account_id, 'acct-1');
  const env = loadSettings().t3Environments['ssh:w1'];
  assert.equal(env.codexLendAt, NOW);
  assert.equal(env.codexLendError, null);
  assert.equal(loadSettings().codexRenewals['codex-main'].state, 'fresh');
});

test('a machine that does not answer keeps its copy and gets the reason noted; a sign-in OpenAI refused sends nothing', async () => {
  setUp();
  const quiet = async () => ({ code: 255, stdout: '', stderr: 'ssh: connect to host w1 port 22: No route to host' });
  const res = await runCodexLendRound({ run: quiet, resolve, now: NOW });
  assert.equal(res.sent[0].ok, false);
  assert.match(loadSettings().t3Environments['ssh:w1'].codexLendError, /No route to host/);

  setUp({ exp: NOW + DAY });
  const refused = async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { code: 'refresh_token_expired' } }) });
  const calls = [];
  const res2 = await runCodexLendRound({ run: async (...a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; }, resolve, now: NOW, fetchImpl: refused });
  assert.equal(calls.length, 0);
  assert.match(res2.sent[0].error, /nothing to send: Codex on this computer must be signed in again/);
  assert.equal(loadSettings().codexRenewals['codex-main'].state, 'refused');
});
