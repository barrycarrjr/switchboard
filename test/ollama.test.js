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

// ---- The window's Local models page and `switchboard t3 ollama` share these ----

import { checkOllama, modelState, problemKind, savedFallback, setOllamaFallback, savedFallbackChoice, rememberOllamaHandover, localModelsState } from '../core/ollama.js';
import { runT3Setup, handOverModels } from '../core/t3env-run.js';
import { loadSettings, saveSettings } from '../core/settings.js';

// runT3Setup reads and writes the settings file, so this file keeps its own data folder even
// when it is run on its own, outside npm test.
process.env.APPDATA = tempDir('sb-ollama-');

/** Settings held in memory, read and written the way core reads and writes the file. */
function memory(initial = {}) {
  let held = { ...initial };
  return { load: () => ({ ...held }), save: (next) => { held = { ...next }; }, now: () => held };
}

/** An Ollama server as fetch sees it: the models it has, and the ones it has loaded (null: no answer). */
function ollama({ tags = [], ps = null, status = 200 } = {}) {
  const asked = [];
  const request = async (url) => {
    asked.push(url);
    if (url.endsWith('/api/tags')) return { ok: status === 200, status, json: async () => ({ models: tags.map((name) => ({ name })) }) };
    if (ps === null) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ models: ps.map((name) => ({ name })) }) };
  };
  return { request, asked };
}
const M14 = 'qwen2.5-coder:14b-t3';
const M7 = 'qwen2.5-coder:7b-t3';

test('a typed address is saved only once both models are on that server, and a check of the saved one saves nothing', async () => {
  const none = memory();
  const half = await checkOllama(origin + '/v1/', { ...none, request: ollama({ tags: [M7] }).request });
  assert.equal(half.ok, true, 'the server answered');
  assert.equal(half.complete, false);
  assert.equal(half.saved, false);
  assert.equal(none.now().ollamaEndpoint, undefined, 'one model missing: not saved');
  const both = await checkOllama(' ' + origin + '/v1/ ', { ...none, request: ollama({ tags: [M7, M14] }).request });
  assert.deepEqual([both.ok, both.complete, both.saved, both.origin], [true, true, true, origin]);
  assert.equal(none.now().ollamaEndpoint, origin, 'saved as its origin, the form setup uses');
  const store = memory({ ollamaEndpoint: origin, theme: 'dark' });
  let writes = 0;
  const again = await checkOllama(null, { load: store.load, save: () => { writes += 1; }, request: ollama({ tags: [M7, M14] }).request });
  assert.deepEqual([again.ok, again.typed, again.saved, again.origin], [true, false, false, origin]);
  assert.equal(writes, 0, 'checking the saved address writes nothing');
});

test('each model is loaded, on the server, missing, or of unknown loaded state, and both front ends get the same four', async () => {
  assert.equal(modelState({ available: false, warm: true }), 'missing');
  assert.equal(modelState({ available: true, warm: null }), 'unknown');
  assert.equal(modelState({ available: true, warm: true }), 'warm');
  assert.equal(modelState({ available: true, warm: false }), 'available');
  const store = memory({ ollamaEndpoint: origin });
  const loaded = await checkOllama(null, { ...store, request: ollama({ tags: [M7, M14], ps: [M14] }).request });
  assert.deepEqual(loaded.states, { 'qwen-14b': 'warm', 'qwen-7b': 'available' });
  const silent = await checkOllama(null, { ...store, request: ollama({ tags: [M14] }).request });
  assert.deepEqual(silent.states, { 'qwen-14b': 'unknown', 'qwen-7b': 'missing' }, 'no answer about loaded models is unknown, never "not loaded"');
});

test('a check that fails says which kind of failure, and keeps the words the command line has always printed', async () => {
  const at = () => 1000;
  const unset = await checkOllama(null, { ...memory(), now: at, request: async () => { throw new Error('the network must not be asked'); } });
  assert.deepEqual(unset.problem, { kind: 'not-set', message: 'Configure Ollama first with t3 ollama <url>.' });
  assert.equal(unset.checkedAt, 1000);
  const bad = await checkOllama('http://user:pass@example.test', { ...memory(), request: async () => { throw new Error('not asked'); } });
  assert.equal(bad.problem.kind, 'address');
  assert.equal(bad.problem.message, 'Use an HTTP or HTTPS Ollama address without credentials or parameters.');
  const store = memory({ ollamaEndpoint: origin });
  const kind = async (request) => (await checkOllama(null, { ...store, request })).problem;
  assert.equal((await kind(async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); })).kind, 'timeout');
  assert.deepEqual(await kind(async () => { throw new TypeError('fetch failed'); }), { kind: 'unreachable', message: 'fetch failed', status: null });
  assert.deepEqual(await kind(ollama({ status: 503 }).request), { kind: 'refused', message: '/api/tags returned HTTP 503', status: 503 });
  assert.equal((await kind(async () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }))).kind, 'unexpected');
  assert.equal(problemKind(new TypeError('fetch failed, maybe')), 'unexpected', 'matched on the exact message, not on a word in it');
});

test('the fallback is off until someone chooses a model, needs a saved server, and can be switched off again', () => {
  assert.equal(savedFallback({}), null, 'off by default');
  assert.equal(savedFallback({ ollamaFallback: 'qwen-99b' }), null, 'a value it does not know reads as off');
  const store = memory();
  assert.throws(() => setOllamaFallback('qwen-7b', store), /Configure Ollama first/);
  assert.equal(store.now().ollamaFallback, undefined, 'nothing saved');
  const ready = memory({ ollamaEndpoint: origin });
  assert.deepEqual(setOllamaFallback('qwen-14b', ready), { fallback: 'qwen-14b' });
  assert.equal(savedFallback(ready.now()), 'qwen-14b');
  assert.throws(() => setOllamaFallback('qwen-99b', ready), /Choose qwen-14b, qwen-7b or off/);
  assert.deepEqual(setOllamaFallback('off', ready), { fallback: null });
  assert.equal(savedFallback(ready.now()), null);
  assert.deepEqual(setOllamaFallback('off', memory()), { fallback: null }, 'off needs no server');
});

test('only a plain prompt goes to the saved fallback, and an explicit choice is read before it', () => {
  const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
  const choice = savedFallbackChoice(settings, ['--', 'explain', 'this']);
  assert.deepEqual([choice.lane.id, choice.prompt, choice.fallback], ['qwen-7b', 'explain this', true]);
  assert.equal(savedFallbackChoice({ ollamaEndpoint: origin }, ['--', 'hello']), null, 'off: nothing moves');
  assert.equal(savedFallbackChoice(settings, ['--spec', 'x.json', '--', 'hello']), null, 'a run with its own options stays as it was');
  assert.equal(savedFallbackChoice(settings, ['--', '-p', 'hello']), null, 'a tool flag is not a prompt');
  assert.equal(savedFallbackChoice(settings, ['--']), null);
  assert.equal(qwenChoice(['--fallback-lane', 'qwen-14b', '--', 'hello']).lane.id, 'qwen-14b', 'the explicit flag keeps its own model');
});

test('the page lists the environments set up before, this computer and each WSL distro, and suggests the set-up ones without both models for the saved address', () => {
  let settings = {
    ollamaEndpoint: origin,
    ollamaFallback: 'qwen-14b',
    t3Environments: {
      'ssh:worker': { id: 'ssh:worker', kind: 'ssh', name: 'worker' },
      'wsl:Ubuntu': { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' },
      'ssh:old': { id: 'ssh:old', kind: 'ssh', name: 'old' },
    },
  };
  settings = rememberOllamaHandover(settings, 'wsl:Ubuntu', { ok: true, origin }, 5000);
  settings = rememberOllamaHandover(settings, 'ssh:old', { ok: true, origin: 'http://before.test:11434' }, 4000);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: false, error: 'Missing models: x', origin }, 3000);
  const state = localModelsState({ settings, distros: ['Ubuntu', 'Debian'], local: true });
  assert.equal(state.endpoint, origin);
  assert.equal(state.fallback, 'qwen-14b');
  assert.deepEqual(state.models.map((m) => m.name), ['Qwen2.5-Coder 14B', 'Qwen2.5-Coder 7B']);
  assert.deepEqual(state.targets.map((t) => [t.id, t.label, t.setUp, t.suggested]), [
    ['local', 'This computer', false, false],
    ['wsl:Debian', 'WSL: Debian', false, false],
    ['wsl:Ubuntu', 'WSL: Ubuntu', true, false],
    ['ssh:old', 'Another computer: old', true, true],
    ['ssh:worker', 'Another computer: worker', true, true],
  ], 'one row per place, a distro set up before listed once');
  const byId = Object.fromEntries(state.targets.map((t) => [t.id, t.handover]));
  assert.deepEqual(byId['wsl:Ubuntu'], { at: 5000, ok: true, error: null, current: true });
  assert.equal(byId['ssh:old'].current, false, 'added for an older address');
  assert.deepEqual(byId['ssh:worker'], { at: 3000, ok: false, error: 'Missing models: x', current: true });
  assert.equal(byId.local, null);
  const unset = localModelsState({ settings: { t3Environments: settings.t3Environments }, distros: [], local: false });
  assert.equal(unset.endpoint, null);
  assert.equal(unset.fallback, null);
  assert.ok(unset.targets.every((t) => !t.suggested), 'nothing is suggested before a server is saved');
});

test('giving the models to T3 Code remembers each environment\'s outcome for the saved address', async () => {
  saveSettings({ ...loadSettings(), ollamaEndpoint: origin, ollamaHandovers: {} });
  const worker = { id: 'ssh:worker', kind: 'ssh', name: 'worker' };
  const other = { id: 'ssh:other', kind: 'ssh', name: 'other' };
  const lines = [];
  const reports = await runT3Setup([worker, other], {
    ollamaOnly: true,
    onProgress: (l) => lines.push(l),
    run: async (t) => (t === worker ? { code: 0, stdout: '[{"id":"qwen-14b"}]\n', stderr: '' } : { code: 1, stdout: '', stderr: 'Missing models: qwen2.5-coder:7b-t3\n' }),
  });
  assert.deepEqual(reports.map((r) => [r.target, r.ok, r.error ?? null]), [['ssh:worker', true, null], ['ssh:other', false, 'Ollama: Missing models: qwen2.5-coder:7b-t3']]);
  const handovers = loadSettings().ollamaHandovers;
  assert.equal(handovers['ssh:worker'].ok, true);
  assert.equal(handovers['ssh:worker'].origin, origin);
  assert.deepEqual([handovers['ssh:other'].ok, handovers['ssh:other'].error], [false, 'Missing models: qwen2.5-coder:7b-t3']);
  assert.deepEqual(lines, ['Setting up Pi on ssh:worker', 'Setting up Pi on ssh:other']);
});

test('adding the models runs the setup that leaves lending alone, on the environments named, one setup at a time', async () => {
  const seen = [];
  const resolve = async (specs) => specs.map((id) => ({ id }));
  const setup = async (targets, opts) => { seen.push([targets.map((t) => t.id), opts]); return targets.map((t) => ({ target: t.id, ok: true })); };
  const lock = async (fn) => ({ busy: false, value: await fn() });
  const done = await handOverModels(['wsl:Ubuntu', 'ssh:worker'], { resolve, setup, lock });
  assert.equal(done.ok, true);
  assert.deepEqual(seen, [[['wsl:Ubuntu', 'ssh:worker'], { ollamaOnly: true }]]);
  assert.deepEqual(await handOverModels([], { resolve, setup, lock }), { ok: false, error: 'No T3 Code environment was chosen.' });
  const busy = await handOverModels(['local'], { resolve, setup, lock: async () => ({ busy: true }) });
  assert.match(busy.error, /already running/);
  const refused = await handOverModels(['bad name'], { resolve: async () => { throw new Error('"bad name" is not a usable environment name'); }, setup, lock });
  assert.deepEqual(refused, { ok: false, error: '"bad name" is not a usable environment name' });
  assert.equal(seen.length, 1, 'nothing ran for the empty, busy or refused ones');
});
