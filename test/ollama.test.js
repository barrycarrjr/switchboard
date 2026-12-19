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

import { checkOllama, modelState, problemKind, savedFallback, setOllamaFallback, savedFallbackChoice, rememberOllamaHandover, localModelsState,
  promptAfterDashes, localPiState, fallbackAvailability, runArgsOfDryRun, runNodeModule, savedFallbackNow, fallbackCannotRunLine, dropOllamaHandover } from '../core/ollama.js';
import { EventEmitter } from 'node:events';
import { runT3Setup, handOverModels, resolveTargets, forgetT3 } from '../core/t3env-run.js';
import { piFolder, localT3State, piStartFile, t3TakesForNpmInstall } from '../core/ollama.js';
import { spawnSync } from 'node:child_process';
import { t3SettingsFile } from '../core/t3colors.js';
import { loadSettings, saveSettings, settingsFile } from '../core/settings.js';
import http from 'node:http';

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

/** A home folder whose own Pi was set up for this address (null: none set up), as installPi leaves it. */
function piHome(address = origin) {
  const home = tempDir('sb-ollama-');
  if (address) writeJsonAtomic(path.join(home, '.local/share/switchboard/pi-ollama/agent/models.json'), { providers: { 'ollama-vm': { baseUrl: address + '/v1' } } });
  return home;
}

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

/** fetch's own error for a connection that failed this way. */
function fetchFailed(cause) {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(cause.message ?? 'x'), cause.code ? { code: cause.code } : {}) });
}

test('nothing answering, a redirect, and https typed for a plain http server each get a kind of their own, from real servers on this computer', async () => {
  const redirect = http.createServer((req, res) => { res.writeHead(302, { location: 'http://127.0.0.1:9/' }); res.end(); });
  await new Promise((r) => redirect.listen(0, '127.0.0.1', r));
  const closed = http.createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const closedPort = closed.address().port;
  await new Promise((r) => closed.close(r));
  const port = redirect.address().port;
  try {
    const kindOf = async (address) => (await checkOllama(address, { ...memory() })).problem.kind;
    assert.equal(await kindOf(`http://127.0.0.1:${port}`), 'redirect');
    assert.equal(await kindOf(`https://127.0.0.1:${port}`), 'plain-http');
    assert.equal(await kindOf(`http://127.0.0.1:${closedPort}`), 'unreachable');
  } finally {
    await new Promise((r) => redirect.close(r));
  }
  assert.equal(problemKind(fetchFailed({ code: 'ENOTFOUND' })), 'unreachable');
  assert.equal(problemKind(fetchFailed({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })), 'certificate');
  assert.equal(problemKind(fetchFailed({ message: 'bad port' })), 'failed', 'a cause it does not know is not called "nothing answered"');
});

test('the fallback is off until someone chooses a model, needs a saved server, and can be switched off again', () => {
  assert.equal(savedFallback({}), null, 'off by default');
  assert.equal(savedFallback({ ollamaFallback: 'qwen-99b' }), null, 'a value it does not know reads as off');
  const home = piHome();
  const store = memory();
  assert.throws(() => setOllamaFallback('qwen-7b', { ...store, home }), /Configure Ollama first/);
  assert.equal(store.now().ollamaFallback, undefined, 'nothing saved');
  const ready = memory({ ollamaEndpoint: origin });
  assert.deepEqual(setOllamaFallback('qwen-14b', { ...ready, home }), { fallback: 'qwen-14b' });
  assert.equal(savedFallback(ready.now()), 'qwen-14b');
  assert.throws(() => setOllamaFallback('qwen-99b', { ...ready, home }), /Choose qwen-14b, qwen-7b or off/);
  assert.deepEqual(setOllamaFallback('off', { ...ready, home }), { fallback: null });
  assert.equal(savedFallback(ready.now()), null);
  assert.deepEqual(setOllamaFallback('off', { ...memory(), home: piHome(null) }), { fallback: null }, 'off needs no server and no Pi here');
});

test('a blank or loose fallback choice is refused rather than read as off', () => {
  const ready = memory({ ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' });
  for (const choice of ['', '  ', ' qwen-7b', 'OFF', null, undefined, 7]) {
    assert.throws(() => setOllamaFallback(choice, { ...ready, home: piHome() }), /Choose qwen-14b, qwen-7b or off\./, String(choice));
  }
  assert.equal(ready.now().ollamaFallback, 'qwen-7b', 'and the saved choice is untouched');
});

test('a fallback model can be chosen only once this computer\'s own Pi has the models for the saved address, since the fallback runs Pi here', () => {
  const none = memory({ ollamaEndpoint: origin });
  assert.throws(() => setOllamaFallback('qwen-7b', { ...none, home: piHome(null) }), /^Error: This computer does not have the models yet\. Run t3 setup local --ollama-only first\.$/);
  assert.throws(() => setOllamaFallback('qwen-7b', { ...none, home: piHome('http://before.test:11434') }), /^Error: This computer has the models for another server address\. Run t3 setup local --ollama-only first\.$/);
  assert.equal(none.now().ollamaFallback, undefined, 'nothing saved either time');
  assert.deepEqual(fallbackAvailability({}, { home: piHome() }), { can: false, reason: 'not-set', message: 'Configure Ollama first with t3 ollama <url>.' });
  assert.deepEqual(fallbackAvailability({ ollamaEndpoint: origin }, { home: piHome(null) }).reason, 'missing');
  assert.deepEqual(fallbackAvailability({ ollamaEndpoint: origin }, { home: piHome(origin) }), { can: true, reason: null, message: null });
  assert.deepEqual(localPiState(origin, { home: piHome(origin) }), { ready: true, reason: null, message: null });
});

test('a run with no Pi set up here says what to run, never a raw missing-file error', async () => {
  const choice = qwenChoice(['--lane', 'qwen-7b', '--', 'hello']);
  const execute = () => { throw new Error('Pi must not start'); };
  await assert.rejects(runQwen(origin, choice, { home: piHome(null), request: available(M7), execute }), /^Error: Run t3 setup local --ollama-only first\.$/);
  await assert.rejects(runQwen(origin, choice, { home: piHome('http://before.test:11434'), request: available(M7), execute }), /^Error: Run t3 setup local --ollama-only first\.$/);
});

test('a blank typed address is refused as the released command line refused it, never read as the saved one', async () => {
  const store = memory({ ollamaEndpoint: origin });
  const asked = [];
  const request = async (url) => { asked.push(url); throw new Error('not asked'); };
  const empty = await checkOllama('', { ...store, request });
  assert.deepEqual([empty.ok, empty.typed, empty.problem.kind, empty.problem.message], [false, true, 'address', 'Configure Ollama first with t3 ollama <url>.']);
  const spaces = await checkOllama('   ', { ...store, request });
  assert.deepEqual([spaces.ok, spaces.problem.kind, spaces.problem.message], [false, 'address', 'Invalid URL']);
  assert.deepEqual(asked, [], 'the saved server is not asked in its place');
});

test('only a run that is nothing but one quoted prompt of several words goes to the saved fallback, and an explicit choice is read before it', () => {
  const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
  const choice = savedFallbackChoice(settings, ['--', 'explain this project']);
  assert.deepEqual([choice.lane.id, choice.prompt, choice.fallback], ['qwen-7b', 'explain this project', true]);
  assert.equal(savedFallbackChoice({ ollamaEndpoint: origin }, ['--', 'explain this']), null, 'off: nothing moves');
  for (const [args, why] of [
    [['--spec', 'x.json', '--', 'explain this'], 'a run with its own options'],
    [['--', '-p', 'hello'], 'a tool flag'],
    [['--', 'fix the failing tests', '--model', 'opus'], 'a prompt followed by a tool flag'],
    [['--', 'claude', '-p', 'hi'], 'a tool name and its flags'],
    [['--', 'mcp', 'list'], 'a tool subcommand'],
    [['--', 'update'], 'one word, which a tool reads as its own command'],
    [['--', 'explain', 'this'], 'several arguments, which the tool gets one by one'],
    [['--', '  -p hi'], 'one argument that is a flag'],
    [['--'], 'nothing at all'],
  ]) {
    assert.equal(savedFallbackChoice(settings, args), null, why);
  }
  assert.equal(qwenChoice(['--fallback-lane', 'qwen-14b', '--', 'hello']).lane.id, 'qwen-14b', 'the explicit flag keeps its own model');
});

test('one judge reads the words after -- for both fallbacks, and --fallback-lane still takes what it took when released', () => {
  assert.deepEqual(promptAfterDashes(['fix the failing tests', '--model', 'opus']), { prompt: 'fix the failing tests --model opus', plain: false });
  assert.deepEqual(promptAfterDashes(['explain this project']), { prompt: 'explain this project', plain: true });
  assert.deepEqual(promptAfterDashes(['-p', 'hi']), { prompt: null, plain: false });
  assert.deepEqual(promptAfterDashes([]), { prompt: null, plain: false });
  // --fallback-lane joins the words and hands that one prompt to an account lane too, so these
  // stay as released: a prompt on either.
  assert.equal(qwenChoice(['--fallback-lane', 'qwen-7b', '--', 'claude', '-p', 'hi']).prompt, 'claude -p hi');
  assert.equal(qwenChoice(['--fallback-lane', 'qwen-7b', '--', 'update']).prompt, 'update');
  assert.throws(() => qwenChoice(['--fallback-lane', 'qwen-7b', '--', '-p', 'hi']), /Usage: run/);
  assert.throws(() => qwenChoice(['--lane', 'qwen-7b', '--']), /Usage: run/);
});

test('dry-run judges the same arguments run would get, without its own flags', () => {
  assert.deepEqual(runArgsOfDryRun(['--json', '--with-token', '--', 'explain this']), ['--', 'explain this']);
  assert.deepEqual(runArgsOfDryRun(['--json', '--harnesses', 'claude', '--', 'x y']), ['--harnesses', 'claude', '--', 'x y']);
  assert.deepEqual(runArgsOfDryRun(['--', 'x y', '--json']), ['--', 'x y', '--json'], 'after -- every word is the run\'s own');
});

test('the page lists the environments set up before, this computer and each WSL distro, and suggests the ones Switchboard\'s record says lack both models for the saved address', () => {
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
  const state = localModelsState({ settings, distros: ['Ubuntu', 'Debian'], local: true, home: piHome(null) });
  assert.equal(state.endpoint, origin);
  assert.equal(state.fallback, 'qwen-14b');
  assert.deepEqual(state.models.map((m) => m.name), ['Qwen2.5-Coder 14B', 'Qwen2.5-Coder 7B']);
  assert.deepEqual(state.targets.map((t) => [t.id, t.label, t.setUp, t.suggested]), [
    ['local', 'This computer', false, false],
    ['wsl:Debian', 'WSL: Debian', false, false],
    ['wsl:Ubuntu', 'WSL: Ubuntu', true, false],
    ['ssh:old', 'Another computer: old', true, true],
    ['ssh:worker', 'Another computer: worker', true, false],
  ], 'one row per place, a distro set up before listed once; a failed try is not ticked for the person');
  const byId = Object.fromEntries(state.targets.map((t) => [t.id, t.handover]));
  assert.deepEqual(byId['wsl:Ubuntu'], { at: 5000, ok: true, error: null, current: true });
  assert.equal(byId['ssh:old'].current, false, 'added for an older address');
  assert.deepEqual(byId['ssh:worker'], { at: 3000, ok: false, error: 'Missing models: x', current: true });
  assert.equal(byId.local, null);
  assert.deepEqual(state.fallbackAvailable, { can: false, reason: 'missing' }, 'no Pi on this computer, so no fallback model yet');
  assert.deepEqual(localModelsState({ settings, home: piHome() }).fallbackAvailable, { can: true, reason: null });
  const unset = localModelsState({ settings: { t3Environments: settings.t3Environments }, distros: [], local: false, home: piHome(null) });
  assert.equal(unset.endpoint, null);
  assert.equal(unset.fallback, null);
  assert.ok(unset.targets.every((t) => !t.suggested), 'nothing is suggested before a server is saved');
});

test('an environment with no record of being given the models is not known to have them, and is never suggested', () => {
  // As 0.36.11 left a machine: a server saved and environments set up, and no record at all.
  const settings = { ollamaEndpoint: origin, t3Environments: { 'wsl:Ubuntu': { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' }, 'ssh:worker': { id: 'ssh:worker', kind: 'ssh', name: 'worker' } } };
  const state = localModelsState({ settings, distros: ['Ubuntu'], local: true, home: piHome(null) });
  assert.deepEqual(state.targets.map((t) => [t.id, t.handover, t.suggested]), [['local', null, false], ['wsl:Ubuntu', null, false], ['ssh:worker', null, false]]);
});

test('an environment given the models from the command line alone is listed, as setup names it', () => {
  let settings = { ollamaEndpoint: origin };
  settings = rememberOllamaHandover(settings, 'ssh:gpu-box', { ok: true, origin }, 5000);
  settings = rememberOllamaHandover(settings, 'wsl:Debian', { ok: false, error: 'Missing models: x', origin }, 6000);
  settings = rememberOllamaHandover(settings, 'not an id', { ok: true, origin }, 7000);
  const state = localModelsState({ settings, distros: ['Debian'], local: false, home: piHome(null) });
  assert.deepEqual(state.targets.map((t) => [t.id, t.label, t.setUp, t.suggested]), [
    ['wsl:Debian', 'WSL: Debian', false, false],
    ['ssh:gpu-box', 'Another computer: gpu-box', false, false],
  ], 'listed once each, a record of a failed try not suggested again, and a record that names nothing left out');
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

test('t3 setup <ssh host> --ollama-only is remembered by the same function, and the page lists that computer', async () => {
  saveSettings({ ...loadSettings(), ollamaEndpoint: origin, ollamaHandovers: {}, t3Environments: {} });
  const [target] = await resolveTargets(['ssh:gpu-box'], { wslDistros: [], settings: {} });
  const reports = await runT3Setup([target], { ollamaOnly: true, run: async () => ({ code: 0, stdout: '[{"id":"qwen-14b"}]\n', stderr: '' }) });
  assert.equal(reports[0].ok, true);
  const settings = loadSettings();
  assert.deepEqual(settings.t3Environments, {}, 'nothing else was set up');
  const listed = localModelsState({ settings, home: piHome(null) }).targets.find((t) => t.id === 'ssh:gpu-box');
  assert.deepEqual([listed.label, listed.handover.ok, listed.handover.current], ['Another computer: gpu-box', true, true]);
});

test('a settings file that cannot be written costs only the record: every environment is still tried and each says its own outcome', async (t) => {
  saveSettings({ ...loadSettings(), ollamaEndpoint: origin, ollamaHandovers: {} });
  const file = settingsFile();
  fs.chmodSync(file, 0o444);
  try {
    let writable = true;
    try { saveSettings(loadSettings()); } catch { writable = false; }
    if (writable) { t.skip('this file system lets a read-only settings file be replaced'); return; }
    const ran = [];
    const one = { id: 'ssh:one', kind: 'ssh', name: 'one' };
    const two = { id: 'ssh:two', kind: 'ssh', name: 'two' };
    const reports = await runT3Setup([one, two], {
      ollamaOnly: true,
      run: async (target) => { ran.push(target.id); return target === one ? { code: 0, stdout: '[]\n', stderr: '' } : { code: 1, stdout: '', stderr: 'Missing models: x\n' }; },
    });
    assert.deepEqual(ran, ['ssh:one', 'ssh:two'], 'the second environment was still tried');
    assert.deepEqual(reports.map((r) => [r.target, r.ok, r.error ?? null]), [['ssh:one', true, null], ['ssh:two', false, 'Ollama: Missing models: x']]);
    for (const r of reports) {
      assert.equal(r.notes.length, 1, r.target);
      assert.match(r.notes[0], /^Switchboard could not note this in its settings, so the window may not show it: /);
    }
  } finally {
    fs.chmodSync(file, 0o644);
    for (const f of fs.readdirSync(path.dirname(file))) if (f.startsWith(path.basename(file) + '.tmp-')) fs.rmSync(path.join(path.dirname(file), f), { force: true });
  }
});

test('t3 forget keeps its released behaviour: it forgets a set-up environment only, and leaves Switchboard\'s record of the models alone', () => {
  let settings = { ...loadSettings(), ollamaEndpoint: origin, t3Environments: { 'wsl:Ubuntu': { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' } }, ollamaHandovers: {} };
  settings = rememberOllamaHandover(settings, 'wsl:Ubuntu', { ok: true, origin }, 1);
  settings = rememberOllamaHandover(settings, 'ssh:gpu-box', { ok: true, origin }, 2);
  saveSettings(settings);
  forgetT3('wsl:Ubuntu');
  assert.deepEqual([Object.keys(loadSettings().t3Environments), Object.keys(loadSettings().ollamaHandovers).sort()], [[], ['ssh:gpu-box', 'wsl:Ubuntu']]);
  assert.throws(() => forgetT3('ssh:gpu-box'), /no T3 environment "ssh:gpu-box" is remembered/, 'one known only by the record is not a T3 Code environment');
  assert.throws(() => forgetT3('ssh:never'), /no T3 environment "ssh:never" is remembered/);
});

test('Remove and Clear drop only Switchboard\'s record, never a T3 Code environment, judged again from the settings at the press', () => {
  const lending = { id: 'ssh:gpu-box', kind: 'ssh', name: 'gpu-box' };
  const worker = { id: 'ssh:worker', kind: 'ssh', name: 'worker' };
  let settings = { ...loadSettings(), ollamaEndpoint: origin, t3Environments: { 'ssh:worker': worker }, ollamaHandovers: {} };
  settings = rememberOllamaHandover(settings, 'ssh:gpu-box', { ok: false, error: 'ssh: Could not resolve hostname gpu-box', origin }, 1);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: false, error: 'Missing models: x', origin }, 2);
  saveSettings(settings);
  const home = piHome(null);
  // Set up from the command line after the page was drawn: Remove must not take its setup away.
  saveSettings({ ...loadSettings(), t3Environments: { ...loadSettings().t3Environments, 'ssh:gpu-box': lending } });
  assert.deepEqual(dropOllamaHandover('ssh:gpu-box', 'remove', { home }), { ok: false, error: 'Another computer: gpu-box is now set up on Other places, so it stays on this list. Nothing was removed.' });
  assert.deepEqual(Object.keys(loadSettings().t3Environments).sort(), ['ssh:gpu-box', 'ssh:worker'], 'its lending setup stays');
  assert.equal(loadSettings().ollamaHandovers['ssh:gpu-box'].ok, false, 'and so does the record');
  // Clear on a set-up row with a failed try: only the record goes.
  assert.deepEqual(dropOllamaHandover('ssh:worker', 'clear', { home }), { ok: true, dropped: true });
  assert.deepEqual([Object.keys(loadSettings().t3Environments).sort(), Object.keys(loadSettings().ollamaHandovers)], [['ssh:gpu-box', 'ssh:worker'], ['ssh:gpu-box']]);
  // Known only by its record again: Remove drops the record and nothing else.
  saveSettings({ ...loadSettings(), t3Environments: { 'ssh:worker': worker } });
  assert.deepEqual(dropOllamaHandover('ssh:gpu-box', 'remove', { home }), { ok: true, dropped: true });
  assert.deepEqual([Object.keys(loadSettings().t3Environments), loadSettings().ollamaHandovers], [['ssh:worker'], {}]);
  assert.deepEqual(dropOllamaHandover('ssh:gpu-box', 'remove', { home }), { ok: true, dropped: false }, 'pressed twice: already gone, not an error');
  // A try that has since finished is not cleared, and a found distro is not removed.
  saveSettings(rememberOllamaHandover(loadSettings(), 'wsl:Debian', { ok: true, origin }, 3));
  assert.deepEqual(dropOllamaHandover('wsl:Debian', 'clear', { home, distros: ['Debian'] }), { ok: false, error: 'The last try on WSL: Debian has since finished, so there is no failed try to clear.' });
  assert.deepEqual(dropOllamaHandover('wsl:Debian', 'remove', { home, distros: ['Debian'] }), { ok: false, error: 'WSL: Debian was found on this computer, so it stays on this list. Nothing was removed.' });
  assert.equal(loadSettings().ollamaHandovers['wsl:Debian'].ok, true);
  assert.throws(() => dropOllamaHandover('wsl:Debian', 'forget', { home }), /Say remove or clear/);
});

test('a failed try never makes a row suggested, whatever kind of row it is, and each such row can clear that record', () => {
  const home = piHome(null);
  const older = piHome('http://before.test:11434');
  const failed = (s, id) => rememberOllamaHandover(s, id, { ok: false, error: 'Pi could not list both models.', origin }, 1);
  const local = (s, h = home) => localModelsState({ settings: s, local: true, home: h }).targets.find((t) => t.id === 'local');
  const setUp = { ollamaEndpoint: origin, t3Environments: { local: { id: 'local', kind: 'local', name: 'this computer' } } };
  // The record term of this computer's rule: an add that finished counts, a failed try does not.
  assert.deepEqual([local(rememberOllamaHandover({ ollamaEndpoint: origin }, 'local', { ok: true, origin }, 1)).suggested], [true], 'given the models before, and missing now: ticked');
  assert.deepEqual([local(failed({ ollamaEndpoint: origin }, 'local')).suggested, local(failed({ ollamaEndpoint: origin }, 'local')).dropRecord], [false, 'clear'], 'only found here, with a failed try');
  assert.deepEqual([local(failed(setUp, 'local')).suggested, local(failed(setUp, 'local')).dropRecord], [false, 'clear'], 'set up here, with a failed try');
  assert.equal(local(failed({ ollamaEndpoint: origin }, 'local'), older).suggested, false, 'for an older address, with a failed try');
  assert.equal(local(setUp).suggested, true, 'set up and missing, with no try yet: ticked');
  assert.equal(local(setUp).dropRecord, null, 'nothing to drop without a record');
});

test('adding the models with an empty, missing or non-list choice does nothing and says so, with the real resolver', async () => {
  const seen = [];
  const resolve = (specs) => resolveTargets(specs, { wslDistros: ['Ubuntu', 'Debian'], settings: {} });
  const setup = async (targets) => { seen.push(targets.map((t) => t.id)); return targets.map((t) => ({ target: t.id, ok: true })); };
  const lock = async (fn) => ({ busy: false, value: await fn() });
  for (const choice of [[], undefined, null, 'ssh:worker', [''], ['  '], [7]]) {
    assert.deepEqual(await handOverModels(choice, { resolve, setup, lock }), { ok: false, error: 'No T3 Code environment was chosen.' }, JSON.stringify(choice));
  }
  assert.deepEqual(seen, [], 'no distro was set up for an empty choice');
  assert.deepEqual(await resolve([]).then((t) => t.map((x) => x.id)), ['wsl:Ubuntu', 'wsl:Debian'], 'which the real resolver reads as every distro');
  const done = await handOverModels(['wsl:ubuntu'], { resolve, setup, lock });
  assert.equal(done.ok, true);
  assert.deepEqual(seen, [['wsl:Ubuntu']]);
});

test('this computer gets the models from a Node of its own, so the asking process keeps answering', async () => {
  const sent = [];
  const target = { id: 'local', kind: 'local', name: 'this computer' };
  const answer = await distributePi(target, origin, async () => { throw new Error('ssh is not used for this computer'); }, {
    runLocal: async (source, opts) => { sent.push([source, opts]); return { code: 0, stdout: 'npm noise\n[{"id":"qwen-14b"}]\n', stderr: '' }; },
  });
  assert.deepEqual(answer, [{ id: 'qwen-14b' }]);
  assert.equal(sent.length, 1);
  assert.ok(sent[0][0].includes('async function installPi('), 'the same installer another computer gets');
  assert.ok(sent[0][0].includes('await installPi(...' + JSON.stringify([origin, ollamaLanes]).slice(0, -1)), 'for the saved address and both models');
  assert.ok(!sent[0][0].includes('SB_PI'), 'with no shell around it');
  assert.equal(sent[0][1].timeoutMs, 200000);
  await assert.rejects(distributePi(target, origin, null, { runLocal: async () => ({ code: 1, stdout: '', stderr: 'Missing models: x\n' }) }), /^Error: Missing models: x$/);
});

test('a Node module run on this computer does not hold up the process that started it', async () => {
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 20);
  try {
    // The child waits 600 ms without giving way, as an npm install started with spawnSync would.
    const res = await runNodeModule("Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600); console.log('done');", { timeoutMs: 20000 });
    assert.deepEqual([res.code, res.stdout.trim()], [0, 'done'], res.stderr);
  } finally {
    clearInterval(timer);
  }
  assert.ok(ticks >= 10, `this process kept running meanwhile (${ticks} ticks)`);
  const slow = await runNodeModule('setTimeout(() => {}, 10000);', { timeoutMs: 300 });
  assert.equal(slow.code, 1);
  assert.match(slow.stderr, /took too long and was stopped/);
});

test('adding the models runs the setup that leaves lending alone, on the environments named, one setup at a time', async () => {
  const seen = [];
  const resolve = async (specs) => specs.map((id) => ({ id }));
  const setup = async (targets, opts) => { seen.push([targets.map((t) => t.id), opts]); return targets.map((t) => ({ target: t.id, ok: true })); };
  const lock = async (fn) => ({ busy: false, value: await fn() });
  const done = await handOverModels(['wsl:Ubuntu', 'ssh:worker'], { resolve, setup, lock });
  assert.equal(done.ok, true);
  assert.deepEqual(seen, [[['wsl:Ubuntu', 'ssh:worker'], { ollamaOnly: true }]]);
  const busy = await handOverModels(['local'], { resolve, setup, lock: async () => ({ busy: true }) });
  assert.match(busy.error, /already running/);
  const refused = await handOverModels(['bad name'], { resolve: async () => { throw new Error('"bad name" is not a usable environment name'); }, setup, lock });
  assert.deepEqual(refused, { ok: false, error: '"bad name" is not a usable environment name' });
  assert.equal(seen.length, 1, 'nothing ran for the busy or refused ones');
});

// ---- Round 2: one answer about the fallback and about this computer ----

test('the saved fallback and whether it can run here come as one answer, and a choice that cannot run has one line on the command line', () => {
  const ready = savedFallbackNow({ ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' }, { home: piHome(origin) });
  assert.deepEqual([ready.fallback, ready.lane.id, ready.can, ready.reason], ['qwen-7b', 'qwen-7b', true, null]);
  assert.equal(fallbackCannotRunLine(ready), null, 'one that can run needs no line');
  const older = savedFallbackNow({ ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' }, { home: piHome('http://before.test:11434') });
  assert.deepEqual([older.can, older.reason], [false, 'older']);
  assert.equal(fallbackCannotRunLine(older), 'Fallback: qwen-7b is chosen, but cannot run on this computer now: This computer has the models for another server address. Run t3 setup local --ollama-only first.');
  const missing = savedFallbackNow({ ollamaEndpoint: origin, ollamaFallback: 'qwen-14b' }, { home: piHome(null) });
  assert.equal(fallbackCannotRunLine(missing), 'Fallback: qwen-14b is chosen, but cannot run on this computer now: This computer does not have the models yet. Run t3 setup local --ollama-only first.');
  const unset = savedFallbackNow({ ollamaFallback: 'qwen-7b' }, { home: piHome(origin) });
  assert.equal(fallbackCannotRunLine(unset), 'Fallback: qwen-7b is chosen, but cannot run on this computer now: Configure Ollama first with t3 ollama <url>.');
  const off = savedFallbackNow({ ollamaEndpoint: origin }, { home: piHome(null) });
  assert.deepEqual([off.fallback, off.lane, off.can, off.reason], [null, null, false, 'missing'], 'off still says whether a model could be chosen');
  assert.equal(fallbackCannotRunLine(off), null, 'and off needs no line');
  for (const home of [piHome(origin), piHome(null), piHome('http://before.test:11434')]) {
    const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
    const state = localModelsState({ settings, home });
    const now = savedFallbackNow(settings, { home });
    assert.deepEqual(state.fallbackAvailable, { can: now.can, reason: now.reason }, 'the page reads the same answer');
  }
});

test('this computer\'s row carries core\'s own reading of its Pi, the very fact the fallback reads, and is suggested only where T3 Code is known to be', () => {
  const settings = { ollamaEndpoint: origin };
  const local = (s, home) => localModelsState({ settings: s, local: true, home }).targets.find((t) => t.id === 'local');
  for (const [home, pi, reason] of [[piHome(origin), true, null], [piHome(null), false, 'missing'], [piHome('http://before.test:11434'), false, 'older']]) {
    const row = local(settings, home);
    const state = localModelsState({ settings, local: true, home });
    assert.deepEqual(row.here, { ready: false, pi, reason, t3: 'not-found' }, 'no T3 Code settings here, so never both models here');
    assert.deepEqual([state.fallbackAvailable.can, state.fallbackAvailable.reason], [pi, reason], 'the row\'s Pi and the fallback can never disagree');
  }
  assert.equal(local(settings, piHome(null)).suggested, false, 'only found here, with no record: T3 Code may not be installed, so not ticked');
  assert.equal(local(settings, piHome('http://before.test:11434')).suggested, true, 'set up for an older address: T3 Code was there, so ticked');
  const setUp = { ...settings, t3Environments: { local: { id: 'local', kind: 'local', name: 'this computer' } } };
  assert.equal(local(setUp, piHome(null)).suggested, true, 'set up from Other places and missing the models');
  const given = rememberOllamaHandover(setUp, 'local', { ok: true, origin }, 1);
  assert.equal(local(given, withT3Entry(piHome(origin))).suggested, false, 'the models are here, for Pi and for T3 Code');
  assert.equal(local(given, piHome(null)).suggested, true, 'a record says they were added, but they are not here now: the reading wins');
  assert.equal(localModelsState({ settings: { ...setUp, ollamaEndpoint: undefined }, local: true, home: piHome(null) }).targets[0].suggested, false, 'nothing before a server is saved');
});

test('a computer known only by Switchboard\'s record can be removed, and one whose only record is a failed try is never suggested', () => {
  let settings = { ollamaEndpoint: origin, t3Environments: { 'ssh:worker': { id: 'ssh:worker', kind: 'ssh', name: 'worker' } } };
  settings = rememberOllamaHandover(settings, 'ssh:gpu-bx', { ok: false, error: 'ssh: Could not resolve hostname gpu-bx', origin }, 1);
  settings = rememberOllamaHandover(settings, 'ssh:retired', { ok: true, origin: 'http://before.test:11434' }, 2);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: false, error: 'Missing models: x', origin }, 3);
  settings = rememberOllamaHandover(settings, 'wsl:Debian', { ok: false, error: 'Missing models: x', origin }, 4);
  const state = localModelsState({ settings, distros: ['Debian'], local: false, home: piHome(null) });
  assert.deepEqual(state.targets.map((t) => [t.id, t.onlyRecord, t.suggested, t.dropRecord]), [
    ['wsl:Debian', false, false, 'clear'],
    ['ssh:gpu-bx', true, false, 'remove'],
    ['ssh:retired', true, true, 'remove'],
    ['ssh:worker', false, false, 'clear'],
  ], 'a distro found here and one set up are not record-only; no failed try is tried again unasked');
});

test('Check and save that cannot write Switchboard\'s settings says so with the command line\'s words, never as something the server did', async () => {
  const store = memory();
  const save = () => { throw Object.assign(new Error('EPERM: operation not permitted, rename settings.json'), { code: 'EPERM' }); };
  const r = await checkOllama(origin, { load: store.load, save, request: ollama({ tags: [M7, M14] }).request });
  assert.deepEqual([r.ok, r.saved, r.complete, r.problem.kind, r.problem.message], [false, false, true, 'save', 'EPERM: operation not permitted, rename settings.json']);
  assert.deepEqual(r.lanes.map((l) => l.available), [true, true], 'what the server said is kept');
  const real = await checkOllama(origin, { load: store.load, save: store.save, request: ollama({ tags: [M7, M14] }).request });
  assert.equal(real.saved, true, 'a writable file saves as before');
});

test('a settings file that cannot be replaced leaves no temp file beside it', () => {
  const dir = tempDir('sb-ollama-');
  const target = path.join(dir, 'settings.json');
  // A folder in the file's place cannot be replaced by a rename on any system.
  fs.mkdirSync(target);
  assert.throws(() => writeJsonAtomic(target, { a: 1 }));
  assert.deepEqual(fs.readdirSync(dir), ['settings.json']);
});

test('this computer\'s add without Node says so plainly, not as a raw spawn error', async () => {
  const spawnChild = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end: () => {} });
    child.kill = () => {};
    setImmediate(() => child.emit('error', Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' })));
    return child;
  };
  const res = await runNodeModule('1', { spawnChild, timeoutMs: 5000 });
  assert.deepEqual([res.code, res.stderr], [1, 'Node.js was not found on this computer, and adding the models here needs it.']);
});

// ---- Round 4: this computer needs both facts the installer checks; failed tries for an older address ----

/** Give a home folder T3 Code settings that carry the Ollama VM entry exactly as setup writes it, and answer the home. */
function withT3Entry(home, binary = piStartFile(home)) {
  writeJsonAtomic(t3SettingsFile(home), mergePi({ theme: 'dark' }, binary, path.join(piFolder(home), 'pi.js')));
  return home;
}

test('this computer has both models only when Pi has them for the saved address and T3 Code\'s settings here carry the Ollama VM entry, read without writing', () => {
  const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
  const read = (home) => {
    const state = localModelsState({ settings, local: true, home });
    const row = state.targets.find((t) => t.id === 'local');
    return { ...row.here, suggested: row.suggested, fallback: state.fallbackAvailable.can };
  };
  const home = piHome(origin);
  assert.deepEqual(read(home), { ready: false, pi: true, reason: null, t3: 'not-found', suggested: false, fallback: true },
    'Pi alone, with no T3 Code settings here: not both, not ticked (T3 Code may not be installed), and the fallback, which needs Pi only, can run');
  const file = t3SettingsFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"providerInstances":{}}');
  assert.deepEqual(read(home), { ready: false, pi: true, reason: null, t3: 'not-listed', suggested: true, fallback: true },
    'Pi alone, and T3 Code here without the entry: ticked for Add');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"providerInstances":{}}', 'T3 Code\'s settings are only read');
  withT3Entry(home);
  assert.deepEqual(read(home), { ready: true, pi: true, reason: null, t3: 'listed', suggested: false, fallback: true }, 'both facts: here, nothing to add');
  withT3Entry(home, path.join(piFolder(home), 'pi.js'));
  assert.equal(read(home).t3, 'listed', 'started through the launcher, which the installer also takes as its own');
  withT3Entry(home, path.join(piFolder(home), 'pi.cmd'));
  assert.equal(read(home).t3, 'listed', 'or through the .cmd an earlier version wrote in the Pi folder, with no npm package beside it here');
  withT3Entry(home, path.join(tempDir('sb-ollama-'), 'pi.cmd'));
  assert.deepEqual([read(home).ready, read(home).t3], [false, 'not-listed'], 'an entry that starts another Pi is not the one setup writes');
  fs.writeFileSync(file, JSON.stringify({ providerInstances: { pi_sb_ollama: { driver: 'codex', config: { binaryPath: path.join(piFolder(home), 'pi.cmd') } } } }));
  assert.equal(read(home).t3, 'not-listed', 'nor is one with another driver');
  fs.writeFileSync(file, '[]');
  assert.equal(read(home).t3, 'not-found', 'a file that is not T3 Code\'s settings is as good as none');
  const noPi = withT3Entry(piHome(null));
  assert.deepEqual(read(noPi), { ready: false, pi: false, reason: 'missing', t3: 'listed', suggested: false, fallback: false }, 'T3 Code\'s entry without Pi\'s models is not both either');
  assert.deepEqual(localT3State({ home: tempDir('sb-ollama-') }), { t3: 'not-found' });
});

test('a failed try for an older address, as every record is right after Check and save of a new one, still never makes a row suggested and can still be cleared', () => {
  const before = 'http://before.test:11434';
  const worker = { id: 'ssh:worker', kind: 'ssh', name: 'worker' };
  let settings = { ollamaEndpoint: origin, t3Environments: { 'ssh:worker': worker } };
  for (const id of ['local', 'wsl:docker-desktop', 'ssh:worker', 'ssh:gpu-bx']) {
    settings = rememberOllamaHandover(settings, id, { ok: false, error: 'bash: line 1: node: command not found', origin: before }, 1);
  }
  for (const home of [piHome(null), piHome(before), withT3Entry(piHome(before))]) {
    const state = localModelsState({ settings, distros: ['docker-desktop'], local: true, home });
    assert.deepEqual(state.targets.map((t) => [t.id, t.handover.current, t.suggested, t.dropRecord]), [
      ['local', false, false, 'clear'],
      ['wsl:docker-desktop', false, false, 'clear'],
      ['ssh:gpu-bx', false, false, 'remove'],
      ['ssh:worker', false, false, 'clear'],
    ], 'this computer, a found distro, a set-up computer and a typed one');
  }
  let held = { ...settings };
  const io = { distros: ['docker-desktop'], local: true, home: piHome(null), load: () => ({ ...held }), save: (next) => { held = next; } };
  for (const id of ['local', 'wsl:docker-desktop', 'ssh:worker']) assert.deepEqual(dropOllamaHandover(id, 'clear', io), { ok: true, dropped: true }, id);
  assert.deepEqual(Object.keys(held.ollamaHandovers), ['ssh:gpu-bx'], 'each cleared record went, and only those');
});

// ---- The status answer: what Local models draws in amber, counted from what is known ----

import * as ollamaModule from '../core/ollama.js';
import { localModelsNeeds, savedFallbackNowWithoutBlocking } from '../core/ollama.js';
import { isMarked, windowFailure } from '../core/command-text.js';
import { stateTone } from '../core/state-tones.js';

test('a status run reads whether the fallback can run without blocking, and judges the file exactly as the command line does', async () => {
  const homes = { ready: piHome(origin), older: piHome('http://before.test:11434'), missing: piHome(null) };
  for (const [name, home] of Object.entries(homes)) {
    const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
    const reads = [];
    const readFile = (file, enc) => { reads.push(file); return fs.promises.readFile(file, enc); };
    const quiet = await savedFallbackNowWithoutBlocking(settings, { home, readFile });
    const { endpoint: about, ...rest } = quiet;
    assert.deepEqual(rest, savedFallbackNow(settings, { home }), `${name}: the same answer as savedFallbackNow`);
    assert.equal(about, origin, 'with the address it was judged for');
    assert.equal(reads.length, 1, `${name}: one read, through the reader that does not block`);
  }
  // A fallback that is off needs no reading at all; one with no server saved cannot run.
  const reads = [];
  const off = await savedFallbackNowWithoutBlocking({ ollamaEndpoint: origin }, { home: homes.ready, readFile: async (f) => { reads.push(f); return ''; } });
  assert.equal(off.fallback, null);
  assert.deepEqual(reads, []);
  const noServer = await savedFallbackNowWithoutBlocking({ ollamaFallback: 'qwen-7b' }, { home: homes.ready });
  assert.deepEqual([noServer.can, noServer.reason], [false, 'not-set']);
});

// test('only a check of the saved server is kept for the status answer, about the address it checked', ...
// The kept check was removed: a status run never asks the server, so what a check found is the
// result of something just done on the page, and nothing about it is kept or counted.
test('no check of the server is kept for the status answer: a status run cannot know what the server holds', async () => {
  assert.equal(ollamaModule.keptOllamaCheck, undefined, 'core keeps no check of the server');
  const settings = { ollamaEndpoint: origin };
  const down = await checkOllama(null, { ...memory(settings), request: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }, now: () => 7 });
  const short = await checkOllama(null, { ...memory(settings), request: ollama({ tags: [M14] }).request, now: () => 8 });
  assert.equal(down.ok, false);
  assert.equal(short.lanes.find((l) => l.id === 'qwen-7b').available, false);
  // Even handed a check, as the kept one was, the answer counts nothing about the server.
  for (const check of [down, short, { endpoint: origin, ok: false, missing: [] }, { endpoint: origin, ok: true, missing: ['qwen-7b'] }]) {
    assert.deepEqual(localModelsNeeds({ settings, check }), [], 'a check is not counted');
  }
});

test('every amber mark Local models draws from saved state is a thing that needs the person, and nothing grey or stale is', () => {
  const lane7 = ollamaLanes.find((l) => l.id === 'qwen-7b');
  const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
  const ids = (o) => localModelsNeeds(o).map((n) => n.id);
  assert.deepEqual(ids({ settings: {} }), [], 'nothing set up asks for nothing');
  assert.deepEqual(ids({ settings, fallbackNow: { fallback: 'qwen-7b', lane: lane7, can: true, endpoint: origin } }), []);
  const cannot = { fallback: 'qwen-7b', lane: lane7, can: false, reason: 'missing', endpoint: origin };
  assert.deepEqual(localModelsNeeds({ settings, fallbackNow: cannot }), [{ id: 'ollama-fallback', level: 'warn', title: 'Qwen2.5-Coder 7B is chosen for a job no account can take, but cannot run on this computer now', place: 'local-models' }]);
  assert.deepEqual(ids({ settings: { ...settings, ollamaFallback: 'qwen-14b' }, fallbackNow: cannot }), [], 'a reading of another choice is not used');
  assert.deepEqual(ids({ settings: { ...settings, ollamaEndpoint: 'http://new.test:11434' }, fallbackNow: cannot }), [], 'nor one of another address');
  assert.deepEqual(ids({ settings: { ...settings, ollamaFallback: null }, fallbackNow: { ...cannot, fallback: null } }), [], 'none chosen: only a note');
  let withTries = rememberOllamaHandover(settings, 'wsl:Ubuntu', { ok: false, error: 'Pi could not list both models.', origin }, 1);
  withTries = rememberOllamaHandover(withTries, 'ssh:worker', { ok: true, origin }, 2);
  withTries = rememberOllamaHandover(withTries, 'local', { ok: false, error: 'x', origin }, 3);
  assert.deepEqual(localModelsNeeds({ settings: withTries }).map((n) => n.title), [
    'Adding the models to T3 Code did not finish (This computer)',
    'Adding the models to T3 Code did not finish (WSL: Ubuntu)',
  ], 'each try that did not finish, named as its row is, and none that did');
  // The page draws each of these in core's amber, and the grey ones grey. The server's and a
  // model's amber are a check's answer, the result of something just done (not counted).
  const tones = localModelsState({ settings, home: piHome(null) }).tones;
  for (const state of ['ollama-server-not-working', 'ollama-model-missing', 'ollama-handover-failed', 'ollama-fallback-cannot-run']) assert.equal(tones[state], 'warn', state);
  for (const state of ['ollama-server-not-checked', 'ollama-model-on-server', 'ollama-model-unknown']) assert.equal(tones[state], 'off', state);
  for (const [state, tone] of Object.entries(tones)) assert.equal(tone, stateTone(state), `${state} from the one table`);
});

test('a fallback this computer cannot run is refused in the window\'s own words, and the command line keeps its command', () => {
  const none = memory({ ollamaEndpoint: origin });
  let refused = null;
  try { setOllamaFallback('qwen-7b', { ...none, home: piHome(null) }); } catch (e) { refused = e; }
  assert.ok(refused && isMarked(refused));
  assert.match(refused.message, /Run t3 setup local --ollama-only first\./);
  assert.deepEqual(windowFailure(refused), { ok: false, error: 'Not saved: this computer cannot run that model now. Local models says why and how to fix it, under When no account can take a job.', command: null });
});

// ---- Round 5: T3 Code's own Update button cannot replace the Pi that setup installs ----

/** The npm package's own package.json in a home's Pi folder, which is what T3 Code looks for beside a start file. */
function piManifest(home) {
  return path.join(piFolder(home), 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json');
}

/**
 * A throwaway home whose private Pi is already in place, so npm never runs: a stand-in that
 * lists both models and says what it was started with. T3 Code's settings there are `{}`.
 */
function homeWithStandInPi() {
  const home = tempDir('sb-ollama-');
  writeJsonAtomic(t3SettingsFile(home), {});
  writeJsonAtomic(piManifest(home), { version: '1.10.0' });
  fs.writeFileSync(path.join(piFolder(home), '.switchboard'), 'pi-1.10.0');
  const cli = path.join(path.dirname(piManifest(home)), 'dist', 'bundle', 'cli.js');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.writeFileSync(cli, `console.log(${JSON.stringify(`${M14} ${M7}`)});\nconsole.log('PI STARTED ' + JSON.stringify(process.argv.slice(2)));\n`);
  return home;
}

test('T3 Code takes a start file\'s folder for an npm install of Pi only on Windows and only with the package beside it, which the start file setup writes never has', () => {
  const home = tempDir('sb-ollama-');
  const base = piFolder(home);
  const inPiFolder = path.join(base, 'pi.cmd');
  assert.equal(t3TakesForNpmInstall(inPiFolder, { platform: 'win32' }), false, 'no package there yet');
  writeJsonAtomic(piManifest(home), { version: '1.10.0' });
  assert.equal(t3TakesForNpmInstall(inPiFolder, { platform: 'win32' }), true, 'the start file earlier versions wrote: T3 Code would run npm on the Pi folder');
  assert.equal(t3TakesForNpmInstall(path.join(base, 'pi.js'), { platform: 'win32' }), true, 'any program in that folder, whatever its name');
  for (const platform of ['linux', 'darwin']) {
    assert.equal(t3TakesForNpmInstall(path.join(base, 'pi.js'), { platform }), false, `${platform}: T3 Code does not look beside the program there`);
  }
  const now = piStartFile(home, 'win32');
  assert.equal(path.dirname(now), path.join(base, 't3'), 'on Windows the start file has a folder of its own under the Pi folder');
  assert.equal(t3TakesForNpmInstall(now, { platform: 'win32' }), false, 'which has no package beside it');
  assert.equal(piStartFile(home, 'linux'), path.join(base, 'pi.js'), 'elsewhere T3 Code starts the launcher itself');
  const asked = [];
  t3TakesForNpmInstall(now, { platform: 'win32', exists: (file) => { asked.push(file); return false; } });
  assert.deepEqual(asked, [path.join(base, 't3', 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json')], 'the one place T3 Code 0.1.16 looks');
  for (const none of [undefined, null, '']) assert.equal(t3TakesForNpmInstall(none, { platform: 'win32' }), false);
});

test('an Ollama VM entry that T3 Code\'s Update button would replace Pi through is said as that, never as both models here, and is ticked for Add wherever Pi is ready', () => {
  const settings = { ollamaEndpoint: origin, ollamaFallback: 'qwen-7b' };
  const read = (home, platform) => {
    const state = localModelsState({ settings, local: true, home, platform });
    const row = state.targets.find((t) => t.id === 'local');
    return { ...row.here, suggested: row.suggested, fallback: state.fallbackAvailable.can };
  };
  const home = piHome(origin);
  writeJsonAtomic(piManifest(home), { version: '1.10.0' });
  // As an earlier version left a Windows computer: T3 Code starts Pi from inside the Pi folder.
  withT3Entry(home, path.join(piFolder(home), 'pi.cmd'));
  const before = fs.readFileSync(t3SettingsFile(home), 'utf8');
  assert.deepEqual(localT3State({ home, platform: 'win32' }), { t3: 'replaceable' });
  assert.deepEqual(read(home, 'win32'), { ready: false, pi: true, reason: null, t3: 'replaceable', suggested: true, fallback: true },
    'not both models here, ticked for Add with no record and no setup on Other places (T3 Code is known to be here), and the fallback, which runs Pi alone, can run');
  assert.deepEqual(read(home, 'linux'), { ready: true, pi: true, reason: null, t3: 'listed', suggested: false, fallback: true },
    'the same files where T3 Code does not look beside the program');
  assert.equal(fs.readFileSync(t3SettingsFile(home), 'utf8'), before, 'T3 Code\'s settings are only read');
  const failed = rememberOllamaHandover(settings, 'local', { ok: false, error: 'x', origin }, 1);
  assert.equal(localModelsState({ settings: failed, local: true, home, platform: 'win32' }).targets[0].suggested, false, 'a failed last try is still never ticked for the person');
  // Adding the models again points the entry at the start file setup writes now.
  withT3Entry(home, piStartFile(home, 'win32'));
  assert.deepEqual(read(home, 'win32'), { ready: true, pi: true, reason: null, t3: 'listed', suggested: false, fallback: true }, 'out of T3 Code\'s reach: both models here, nothing to add');
  // An entry whose path differs only in the case of its letters is the same file to the row,
  // and the add the row sends the person to takes it over as its own, too.
  const shouted = path.join(piFolder(home), 'pi.cmd').toUpperCase();
  withT3Entry(home, shouted);
  assert.equal(read(home, 'win32').t3, 'replaceable');
  const taken = mergePi(JSON.parse(fs.readFileSync(t3SettingsFile(home), 'utf8')), piStartFile(home, 'win32'), [path.join(piFolder(home), 'pi.js'), path.join(piFolder(home), 'pi.cmd')]);
  assert.equal(taken.providerInstances.pi_sb_ollama.config.binaryPath, piStartFile(home, 'win32'), 'taken over, never "need manual review"');
  const noPi = piHome(null);
  writeJsonAtomic(piManifest(noPi), { version: '1.10.0' });
  withT3Entry(noPi, path.join(piFolder(noPi), 'pi.cmd'));
  assert.deepEqual(read(noPi, 'win32'), { ready: false, pi: false, reason: 'missing', t3: 'replaceable', suggested: false, fallback: false }, 'without Pi\'s models the row is judged as any other that lacks them');
});

test('setup takes the Ollama VM entry over from every place it pointed it before, keeps what the person set on it, and from nowhere else', () => {
  const earlier = ['/home/pi-ollama/pi.js', '/home/pi-ollama/pi.cmd'];
  for (const from of earlier) {
    const old = mergePi({ theme: 'dark' }, from);
    old.providerInstances.pi_sb_ollama.enabled = false;
    old.providerInstances.pi_sb_ollama.accentColor = '#123456';
    const next = mergePi(old, '/home/pi-ollama/t3/pi.cmd', earlier);
    const entry = next.providerInstances.pi_sb_ollama;
    assert.equal(entry.config.binaryPath, '/home/pi-ollama/t3/pi.cmd', from);
    assert.deepEqual([entry.enabled, entry.accentColor, next.theme], [false, '#123456', 'dark'], 'switched off stays off, and nothing else changes');
    assert.deepEqual(mergePi(next, '/home/pi-ollama/t3/pi.cmd', earlier), next, 'and a second setup changes nothing');
  }
  assert.throws(() => mergePi(mergePi({}, '/someone/elses/pi.cmd'), '/home/pi-ollama/t3/pi.cmd', earlier), /manual review/, 'an entry that starts another Pi is left for a person');
  assert.throws(() => mergePi({ providerInstances: { pi_sb_ollama: { driver: 'pi', config: {} } } }, '/home/pi-ollama/t3/pi.cmd', earlier), /manual review/, 'and so is one that names no program');
  const retyped = mergePi(mergePi({}, '/HOME/Pi-Ollama/pi.cmd'), '/home/pi-ollama/t3/pi.cmd', earlier);
  assert.equal(retyped.providerInstances.pi_sb_ollama.config.binaryPath, '/home/pi-ollama/t3/pi.cmd', 'a path that differs only in case is the same file, as it is to the window');
});

test('setup leaves T3 Code no way to replace Pi: an entry an earlier version wrote is pointed at the start file out of npm\'s reach, and the launcher turns an update away, with the real installer', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [{ name: M7 }, { name: M14 }] })); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const address = `http://127.0.0.1:${server.address().port}`;
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  try {
    const home = homeWithStandInPi();
    const base = piFolder(home);
    // As an earlier version left it: T3 Code starts Pi from inside the Pi folder.
    const earlierStart = path.join(base, process.platform === 'win32' ? 'pi.cmd' : 'pi.js');
    const earlierCmd = '@echo off\r\nnode "%~dp0pi.js" %*\r\n';
    if (process.platform === 'win32') fs.writeFileSync(earlierStart, earlierCmd);
    const mine = mergePi({ theme: 'dark' }, earlierStart, path.join(base, 'pi.js'));
    mine.providerInstances.pi_sb_ollama.enabled = false;
    writeJsonAtomic(t3SettingsFile(home), mine);
    assert.equal(localT3State({ home, platform: 'win32' }).t3, 'replaceable', 'before: on Windows T3 Code\'s Update button would run npm on the Pi folder');
    // The installer runs in a Node of its own, which finds this home as its own.
    Object.assign(process.env, { USERPROFILE: home, HOME: home });
    const lanes = await distributePi({ id: 'local', kind: 'local', name: 'this computer' }, address, null);
    assert.deepEqual(lanes.map((l) => l.available), [true, true]);
    const entry = JSON.parse(fs.readFileSync(t3SettingsFile(home), 'utf8')).providerInstances.pi_sb_ollama;
    const start = entry.config.binaryPath;
    assert.equal(start, piStartFile(home), 'the installer points T3 Code at the start file core names');
    assert.equal(entry.enabled, false, 'and leaves the entry switched off, as the person had it');
    assert.equal(t3TakesForNpmInstall(start), false, 'T3 Code does not take its folder for an npm install');
    assert.equal(localT3State({ home }).t3, 'listed');
    if (process.platform === 'win32') {
      assert.deepEqual(fs.readdirSync(path.dirname(start)), ['pi.cmd'], 'the start file is alone in its folder');
      assert.equal(fs.readFileSync(start, 'utf8').split('\r\n').at(-2), 'node "%~dp0..\\pi.js" %*', 'it starts the launcher one folder up, in lines cmd.exe reads');
      assert.doesNotMatch(fs.readFileSync(start, 'utf8').replaceAll('\r\n', ''), /[\r\n]/, 'every line ends as a batch file\'s must');
      assert.equal(fs.readFileSync(earlierStart, 'utf8'), earlierCmd, 'the earlier one is left as it was, for a Pi still running through it');
    }
    // The launcher answers Pi's update command itself, in every form Pi would read as that command.
    const launcher = path.join(base, 'pi.js');
    const run = (...args) => spawnSync(process.execPath, [launcher, ...args], { encoding: 'utf8', windowsHide: true });
    for (const args of [['update', '--self'], ['update'], ['update', '--all'], ['--agent-dir', 'elsewhere', 'update', '--self']]) {
      const r = run(...args);
      assert.equal(r.status, 1, `${args.join(' ')}: said as not done`);
      assert.equal(r.stderr, 'Switchboard installed this Pi for the Ollama VM models and keeps it at the version it was set up with, so it is not updated from here. Nothing was changed.\n');
      assert.doesNotMatch(r.stdout, /PI STARTED/, `${args.join(' ')}: Pi is never started`);
    }
    const asked = run('--offline', '-p', 'update');
    assert.equal(asked.status, 0, asked.stderr);
    assert.ok(asked.stdout.includes('PI STARTED ["--offline","-p","update"]'), 'a prompt that is the word update is still Pi\'s to answer');
    if (process.platform === 'win32') {
      // Through the start file, as T3 Code runs it: "update --self" is what its Update button sends.
      const pressed = spawnSync(`"${start}" update --self`, { shell: true, encoding: 'utf8', windowsHide: true });
      assert.equal(pressed.status, 1, pressed.stderr);
      assert.match(pressed.stderr, /is not updated from here\. Nothing was changed\./);
      const started = spawnSync(`"${start}" --list-models qwen`, { shell: true, encoding: 'utf8', windowsHide: true });
      assert.ok(started.stdout.includes('PI STARTED ["--list-models","qwen"]'), started.stderr || started.stdout);
    }
    assert.equal(JSON.parse(fs.readFileSync(piManifest(home), 'utf8')).version, '1.10.0', 'and the Pi setup installed is still the one there');
    // Where that button was pressed before the start file moved, another Pi lies there. The
    // add stops, says what happened and what puts it right, and changes nothing.
    writeJsonAtomic(piManifest(home), { version: '1.12.0' });
    const settingsBefore = fs.readFileSync(t3SettingsFile(home), 'utf8');
    const launcherBefore = fs.readFileSync(launcher, 'utf8');
    let refusal = null;
    try { await distributePi({ id: 'local', kind: 'local', name: 'this computer' }, address, null); } catch (e) { refusal = e; }
    assert.ok(refusal, 'the add did not finish');
    assert.equal(refusal.message, `Unexpected Pi version: ${base} holds Pi 1.12.0, not the 1.10.0 that Switchboard installs there, so something replaced it (the Update button that T3 Code has for Ollama VM does). Close the Ollama VM chats in T3 Code, delete the node_modules folder in ${base}, then add the models again.`);
    assert.equal(fs.readFileSync(t3SettingsFile(home), 'utf8'), settingsBefore, 'T3 Code\'s settings are as they were');
    assert.equal(fs.readFileSync(launcher, 'utf8'), launcherBefore, 'and so is the launcher');
    assert.ok(fs.existsSync(piManifest(home)), 'nothing was deleted');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => server.close(r));
  }
});
