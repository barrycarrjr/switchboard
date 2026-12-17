import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { tempDir } from '../test-support/tempdir.js';
import { writeJsonAtomic } from '../core/paths.js';
import { endpoint, mergePi, ollamaLanes, qwenChoice, checkModels, runQwen, distributePi } from '../core/ollama.js';

const origin = 'http://example.test:11434';
function available(...names) {
  return async url => ({
    ok: url.endsWith('/api/tags'),
    json: async () => ({ models: names.map(name => ({ name })) }),
  });
}

test('one origin covers discovery and the compatible API without accepting embedded secrets', () => {
  assert.equal(endpoint(origin + '/v1/'), origin);
  for (const bad of ['file:///tmp', origin + '?key=x', 'http://user:pass@example.test', origin + '/api']) {
    assert.throws(() => endpoint(bad));
  }
});

test('a missing profile and an unknown warm state stay distinct', async () => {
  const result = await checkModels(origin, ollamaLanes, available('qwen2.5-coder:7b-t3'));
  assert.deepEqual(result.map(l => [l.available, l.warm]), [[false, null], [true, null]]);
  await assert.rejects(checkModels(origin, ollamaLanes, async () => ({ ok: false, status: 503 })), /503/);
});

test('setup keeps unrelated providers and preferences and hides Pi default exactly once', () => {
  const current = { providerInstances: { other: { driver: 'pi' } }, providerModelPreferences: { other: {} }, theme: 'dark' };
  const next = mergePi(current, '/pi');
  assert.deepEqual(mergePi(next, '/pi'), next);
  assert.deepEqual(next.providerInstances.other, current.providerInstances.other);
  assert.deepEqual(next.providerModelPreferences, { other: {}, pi_sb_ollama: { hiddenModels: ['default'] } });
  assert.equal(next.theme, 'dark');
  assert.equal(next.providerInstances.pi_sb_ollama.driver, 'pi');
  assert.throws(() => mergePi(next, '/different'));
  assert.throws(() => mergePi({ providerInstances: { pi_ollama_vm: {} } }, '/pi'));
});

test('only an explicit request can use Pi and each lane pins its own model', async () => {
  assert.equal(qwenChoice(['--', '--lane', 'qwen-7b']), null);
  assert.throws(() => qwenChoice(['--lane', 'unknown', '--', 'hello']));
  assert.equal(qwenChoice(['--fallback-lane', 'qwen-7b', '--', 'hello']).fallback, true);
  const home = tempDir('sb-t3env-');
  const file = path.join(home, '.local/share/switchboard/pi-ollama/agent/models.json');
  writeJsonAtomic(file, { providers: { 'ollama-vm': { baseUrl: origin + '/v1' } } });
  for (const size of ['7b', '14b']) {
    const model = 'qwen2.5-coder:' + size + '-t3';
    const choice = qwenChoice(['--lane', 'qwen-' + size, '--', 'hello']);
    const execute = (_, args) => {
      assert.deepEqual(args.slice(-4), ['--model', 'ollama-vm/' + model, '-p', 'hello']);
      return { status: 7 };
    };
    assert.equal(await runQwen(origin, choice, { home, request: available(model), execute }), 7);
    await assert.rejects(runQwen(origin, choice, { home, request: available(), execute }), /Missing model/);
  }
});

test('a worker receives the adapter and both profiles and reports a failed install', async () => {
  const target = { kind: 'ssh' };
  await assert.rejects(distributePi(target, origin, async (t, script) => {
    assert.equal(t, target);
    assert.ok(script.includes(JSON.stringify(fs.readFileSync(new URL('../core/qwen-tools.ts', import.meta.url), 'utf8'))));
    assert.ok(script.includes(JSON.stringify(ollamaLanes)));
    return { code: 1, stderr: 'offline' };
  }), /offline/);
});
