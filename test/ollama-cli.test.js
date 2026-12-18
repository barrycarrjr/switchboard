import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';
import { withoutComments } from '../test-support/code-only.js';
import { saveSettings } from '../core/settings.js';
import { checkOllama } from '../core/ollama.js';

/**
 * `switchboard t3 ollama`, `t3 ollama fallback` and the saved fallback in `switchboard run`,
 * each run for real against an Ollama server this test starts on 127.0.0.1, so no request
 * leaves this computer. Every run gets throwaway data, home and tool folders and the empty
 * registry (test-support/no-registry.mjs, which answers reg.exe started either way, with spawn
 * or with spawnSync), so nothing here reaches this computer's own settings. The window's Local models page calls the same core function the command line
 * does; the last tests hold the two to the same answer.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = pathToFileURL(path.join(root, 'test-support', 'no-registry.mjs')).href;
const M14 = 'qwen2.5-coder:14b-t3';
const M7 = 'qwen2.5-coder:7b-t3';

/** An Ollama server on 127.0.0.1 with these models, these of them loaded (null: no answer). */
async function ollamaServer({ tags, ps = null }) {
  const server = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/api/tags') return send(200, { models: tags.map((name) => ({ name })) });
    if (req.url === '/api/ps' && ps) return send(200, { models: ps.map((name) => ({ name })) });
    return send(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** A throwaway machine: its data folder, home and tool folders, and a way to run the CLI there. */
function machine(settings = null) {
  const dir = tempDir('sb-ollama-cli-');
  const appdata = path.join(dir, 'appdata');
  const home = path.join(dir, 'home');
  fs.mkdirSync(appdata, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const settingsFile = path.join(appdata, 'Switchboard', 'settings.json');
  if (settings) saveSettings(settings, settingsFile);
  const env = {
    ...process.env, APPDATA: appdata, LOCALAPPDATA: path.join(dir, 'local'), USERPROFILE: home, HOME: home,
    CLAUDE_CONFIG_DIR: path.join(dir, 'claude'), CODEX_HOME: path.join(dir, 'codex'), GEMINI_HOME: path.join(dir, 'gemini'),
  };
  delete env.SB_TEST_FAKE_REGISTRY;
  delete env.SB_TEST_REGISTRY;
  // Started without waiting on it, so the server in this process can answer while it runs.
  const run = (...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', PRELOAD, path.join(root, 'bin', 'cli.js'), ...args], { env, cwd: dir });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), 60000);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
  const saved = () => (fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {});
  return { dir, home, run, saved };
}

test('t3 ollama <url> saves the address only once both models are there, and prints each model in its own words', async () => {
  const half = await ollamaServer({ tags: [M7] });
  const both = await ollamaServer({ tags: [M7, M14], ps: [M14] });
  try {
    const m = machine();
    const missing = await m.run('t3', 'ollama', half.origin);
    assert.equal(missing.code, 1, 'a model missing is exit 1');
    assert.deepEqual(missing.out.trim().split(/\r?\n/), [`qwen-14b  ${M14}  missing`, `qwen-7b  ${M7}  warm state unknown`]);
    assert.equal(m.saved().ollamaEndpoint, undefined, 'and nothing is saved');
    const ok = await m.run('t3', 'ollama', both.origin + '/v1');
    assert.equal(ok.code, 0, ok.err);
    assert.deepEqual(ok.out.trim().split(/\r?\n/), [`qwen-14b  ${M14}  warm`, `qwen-7b  ${M7}  available`]);
    assert.equal(m.saved().ollamaEndpoint, both.origin);
    const json = await m.run('t3', 'ollama', '--json');
    assert.equal(json.code, 0, json.err);
    const body = JSON.parse(json.out);
    assert.deepEqual(Object.keys(body), ['origin', 'lanes'], 'the --json shape scripts read is unchanged');
    assert.deepEqual(Object.keys(body.lanes[0]), ['id', 'harness', 'provider', 'model', 'name', 'available', 'warm']);
  } finally {
    await half.close();
    await both.close();
  }
});

test('t3 ollama says why a check failed, with the message it has always printed, and exits 1', async () => {
  const gone = await ollamaServer({ tags: [] });
  await gone.close();
  const m = machine();
  const unset = await m.run('t3', 'ollama');
  assert.equal(unset.code, 1);
  assert.equal(unset.err.trim(), 'Configure Ollama first with t3 ollama <url>.');
  const down = await m.run('t3', 'ollama', gone.origin);
  assert.equal(down.code, 1);
  assert.equal(down.err.trim(), 'fetch failed');
  const bad = await m.run('t3', 'ollama', 'http://127.0.0.1:1/api');
  assert.equal(bad.err.trim(), 'Use an HTTP or HTTPS Ollama address without credentials or parameters.');
});

test('a blank address is refused with the released words and exit code, and the saved server is not checked in its place', async () => {
  const server = await ollamaServer({ tags: [M7, M14] });
  try {
    const m = machine({ ollamaEndpoint: server.origin });
    const empty = await m.run('t3', 'ollama', '');
    assert.deepEqual([empty.code, empty.err.trim(), empty.out], [1, 'Configure Ollama first with t3 ollama <url>.', '']);
    const spaces = await m.run('t3', 'ollama', '   ');
    assert.deepEqual([spaces.code, spaces.err.trim(), spaces.out], [1, 'Invalid URL', '']);
    assert.equal(m.saved().ollamaEndpoint, server.origin, 'the saved address stays');
  } finally {
    await server.close();
  }
});

test('t3 ollama fallback chooses, shows and clears the model, and refuses one it does not know', async () => {
  const m = machine({ ollamaEndpoint: 'http://127.0.0.1:1' });
  fakePi(m.home, 'http://127.0.0.1:1');
  assert.equal((await m.run('t3', 'ollama', 'fallback')).out.trim(), 'Fallback: off', 'off until someone chooses');
  const set = await m.run('t3', 'ollama', 'fallback', 'qwen-7b');
  assert.equal(set.code, 0, set.err);
  assert.equal(set.out.trim(), 'Fallback: qwen-7b');
  assert.equal(m.saved().ollamaFallback, 'qwen-7b');
  assert.deepEqual(JSON.parse((await m.run('t3', 'ollama', 'fallback', '--json')).out), { fallback: 'qwen-7b' });
  const wrong = await m.run('t3', 'ollama', 'fallback', 'qwen-99b');
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /Choose qwen-14b, qwen-7b or off\./);
  assert.equal(m.saved().ollamaFallback, 'qwen-7b', 'a refused choice changes nothing');
  const blank = await m.run('t3', 'ollama', 'fallback', '');
  assert.equal(blank.code, 1, 'a blank choice is refused, not read as off');
  assert.match(blank.err, /Choose qwen-14b, qwen-7b or off\./);
  assert.equal(m.saved().ollamaFallback, 'qwen-7b');
  assert.deepEqual(JSON.parse((await m.run('t3', 'ollama', 'fallback', 'off', '--json')).out), { fallback: null });
  const noServer = machine();
  const refused = await noServer.run('t3', 'ollama', 'fallback', 'qwen-14b');
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Configure Ollama first/);
});

test('t3 ollama fallback refuses a model until this computer\'s own Pi has the models for the saved address, as the window does', async () => {
  const m = machine({ ollamaEndpoint: 'http://127.0.0.1:1' });
  const none = await m.run('t3', 'ollama', 'fallback', 'qwen-7b');
  assert.equal(none.code, 1);
  assert.equal(none.err.trim(), 'This computer does not have the models yet. Run t3 setup local --ollama-only first.');
  fakePi(m.home, 'http://127.0.0.1:2');
  const older = await m.run('t3', 'ollama', 'fallback', 'qwen-7b');
  assert.equal(older.code, 1);
  assert.equal(older.err.trim(), 'This computer has the models for another server address. Run t3 setup local --ollama-only first.');
  assert.equal(m.saved().ollamaFallback, undefined, 'nothing was saved');
  assert.equal((await m.run('t3', 'ollama', 'fallback', 'off')).code, 0, 'off can always be chosen');
});

/** Pi as runQwen starts it: a launcher that prints what it was given, and the model list setup writes. */
function fakePi(home, origin) {
  const base = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
  fs.mkdirSync(path.join(base, 'agent'), { recursive: true });
  fs.writeFileSync(path.join(base, 'agent', 'models.json'), JSON.stringify({ providers: { 'ollama-vm': { baseUrl: origin + '/v1' } } }));
  fs.writeFileSync(path.join(base, 'pi.js'), "console.log('PI ' + JSON.stringify(process.argv.slice(2)));\n");
}

test('switchboard run hands a plain prompt to the saved fallback when no account can take it, and leaves every other run as it was', async () => {
  const server = await ollamaServer({ tags: [M7, M14] });
  try {
    const on = machine({ ollamaEndpoint: server.origin, ollamaFallback: 'qwen-7b' });
    fakePi(on.home, server.origin);
    const moved = await on.run('run', '--', 'hello there');
    assert.equal(moved.code, 0, moved.err);
    assert.match(moved.out, /No account lane is available\. Using qwen-7b/);
    assert.match(moved.out, /PI \[.*"--model","ollama-vm\/qwen2\.5-coder:7b-t3","-p","hello there"\]/);
    const explicit = await on.run('run', '--fallback-lane', 'qwen-14b', '--', 'hello');
    assert.match(explicit.out, /Using qwen-14b/, 'an explicit --fallback-lane wins over the saved one');
    for (const args of [
      ['--quiet', '--', 'hello there'],
      ['--', 'fix the failing tests', '--model', 'opus'],
      ['--', 'claude', '-p', 'hi'],
      ['--', 'mcp', 'list'],
      ['--', 'update'],
      ['--', 'hello', 'there'],
    ]) {
      const kept = await on.run('run', ...args);
      assert.equal(kept.code, 1, `not moved: ${args.join(' ')}`);
      assert.doesNotMatch(kept.out + kept.err, /PI \[|Using qwen/, args.join(' '));
    }
    const off = machine({ ollamaEndpoint: server.origin });
    fakePi(off.home, server.origin);
    const stays = await off.run('run', '--', 'hello');
    assert.equal(stays.code, 1, 'with the fallback off nothing moves');
    assert.doesNotMatch(stays.out, /PI \[|Using qwen/);
  } finally {
    await server.close();
  }
});

test('dry-run names the saved fallback whenever run with the same arguments would take it, and only then', async () => {
  const m = machine({ ollamaEndpoint: 'http://127.0.0.1:1', ollamaFallback: 'qwen-7b' });
  fakePi(m.home, 'http://127.0.0.1:1');
  const said = await m.run('dry-run', '--', 'explain this project');
  assert.equal(said.code, 1, 'still no account lane');
  assert.deepEqual(said.out.trim().split(/\r?\n/), ['No lanes are configured.', `Fallback: qwen-7b (switchboard run hands this prompt to Pi on this computer, with ${M7} from your Ollama server)`]);
  const json = await m.run('dry-run', '--json', '--', 'explain this project');
  assert.equal(json.code, 1);
  assert.deepEqual(JSON.parse(json.out), { available: false, reason: 'No lanes are configured.', fallback: { laneId: 'qwen-7b', harness: 'pi', model: M7 } });
  const tool = await m.run('dry-run', '--json', '--', 'mcp', 'list');
  assert.deepEqual(JSON.parse(tool.out), { available: false, reason: 'No lanes are configured.' }, 'a run the fallback would not take is answered as before');
  const off = machine({ ollamaEndpoint: 'http://127.0.0.1:1' });
  assert.deepEqual(JSON.parse((await off.run('dry-run', '--json', '--', 'explain this project')).out), { available: false, reason: 'No lanes are configured.' });
});

test('a run on a Pi lane with no Pi set up here says what to run', async () => {
  const server = await ollamaServer({ tags: [M7, M14] });
  try {
    const m = machine({ ollamaEndpoint: server.origin });
    const res = await m.run('run', '--lane', 'qwen-7b', '--', 'hello');
    assert.equal(res.code, 1);
    assert.equal(res.err.trim(), 'Run t3 setup local --ollama-only first.');
  } finally {
    await server.close();
  }
});

test('the window\'s check and the command line give the same answer for the same server, and save under the same rule', async () => {
  const server = await ollamaServer({ tags: [M7, M14], ps: [M7] });
  try {
    const m = machine();
    const cli = JSON.parse((await m.run('t3', 'ollama', server.origin, '--json')).out);
    let held = {};
    const win = await checkOllama(server.origin, { load: () => held, save: (next) => { held = next; } });
    assert.deepEqual({ origin: win.origin, lanes: win.lanes }, cli);
    assert.equal(held.ollamaEndpoint, m.saved().ollamaEndpoint, 'both saved the same address');
  } finally {
    await server.close();
  }
});

test('the window reaches core\'s Local models functions through src/main.js, with no decision of its own', () => {
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  const lines = main.split('\n');
  for (const line of [
    // "import { checkOllama, setOllamaFallback, localModelsState, dropOllamaHandover } from '../core/ollama.js';",
    // "import { checkOllama, setOllamaFallback, localModelsState, dropOllamaHandover, keptOllamaCheck, localModelsNeeds, savedFallbackNowWithoutBlocking } from '../core/ollama.js';",
    "import { checkOllama, setOllamaFallback, localModelsState, dropOllamaHandover, localModelsNeeds, savedFallbackNowWithoutBlocking } from '../core/ollama.js';",
    "ipcMain.handle('sb:localModels', async () => localModelsState({ settings: loadSettings(), distros: await wslDistrosCached().catch(() => []), local: process.platform === 'win32' }));",
    // "ipcMain.handle('sb:localModelsFallback', (_e, choice) => { try { return { ok: true, ...setOllamaFallback(choice) }; } catch (e) { return { ok: false, error: String(e.message || e) }; } });",
    // // The check is also kept for the status answer (test/status-wiring.test.js pins that part).
    // "  const answer = await checkOllama(typeof address === 'string' ? address : null);",
    // The check goes to the page only; nothing keeps it (test/status-wiring.test.js).
    "ipcMain.handle('sb:localModelsCheck', (_e, address) => checkOllama(typeof address === 'string' ? address : null));",
    "    return { ok: true, ...setOllamaFallback(choice) };",
    "    return { ok: false, error: String(e.message || e) };",
    "ipcMain.handle('sb:localModelsHandOver', (_e, targets) => handOverModels(targets));",
    "    return dropOllamaHandover(String(targetId), how, { distros: await wslDistrosCached().catch(() => []), local: process.platform === 'win32' });",
  ]) {
    assert.ok(lines.includes(line), line);
  }
  assert.match(main, /import \{[^}]*\bhandOverModels\b[^}]*\} from '\.\.\/core\/t3env-run\.js';/);
  // Remove and Clear on Use in T3 Code reach only core's dropOllamaHandover, never forgetT3.
  const at = main.indexOf("ipcMain.handle('sb:localModelsDrop'");
  assert.ok(at >= 0, 'the drop handler is there');
  const handler = main.slice(at, main.indexOf('\n});', at));
  assert.ok(handler.includes('dropOllamaHandover(') && !handler.includes('forgetT3'), 'and it never calls forgetT3');
});

test('a saved fallback that cannot run here now is said the same way by dry-run, run and t3 ollama fallback, and run stops with that reason', async () => {
  const server = await ollamaServer({ tags: [M7, M14] });
  try {
    const cases = [
      ['older', { ollamaEndpoint: server.origin }, 'http://127.0.0.1:2', 'This computer has the models for another server address. Run t3 setup local --ollama-only first.'],
      ['missing', { ollamaEndpoint: server.origin }, null, 'This computer does not have the models yet. Run t3 setup local --ollama-only first.'],
      ['not-set', {}, server.origin, 'Configure Ollama first with t3 ollama <url>.'],
    ];
    for (const [reason, saved, pi, message] of cases) {
      const m = machine({ ...saved, ollamaFallback: 'qwen-7b' });
      if (pi) fakePi(m.home, pi);
      const line = `Fallback: qwen-7b is chosen, but cannot run on this computer now: ${message}`;
      const dry = await m.run('dry-run', '--', 'explain this project');
      assert.equal(dry.code, 1, reason);
      assert.deepEqual(dry.out.trim().split(/\r?\n/), ['No lanes are configured.', line], reason);
      const json = JSON.parse((await m.run('dry-run', '--json', '--', 'explain this project')).out);
      assert.deepEqual(json, { available: false, reason: 'No lanes are configured.', fallback: { laneId: 'qwen-7b', harness: 'pi', model: M7 }, fallbackCannotRun: { reason, message } }, reason);
      const run = await m.run('run', '--', 'explain this project');
      assert.equal(run.code, 1, reason);
      assert.deepEqual(run.out.trim().split(/\r?\n/), ['No lanes are configured.', line], `${reason}: run refuses with the same line`);
      assert.doesNotMatch(run.out + run.err, /Using qwen|PI \[/, `${reason}: Pi is never announced or started`);
      assert.equal((await m.run('t3', 'ollama', 'fallback')).out.trim(), line, reason);
      assert.deepEqual(JSON.parse((await m.run('t3', 'ollama', 'fallback', '--json')).out), { fallback: 'qwen-7b', fallbackCannotRun: { reason, message } }, reason);
    }
  } finally {
    await server.close();
  }
});

test('t3 ollama <url> says when the new address leaves the chosen fallback unable to run here', async () => {
  const first = await ollamaServer({ tags: [M7, M14] });
  const second = await ollamaServer({ tags: [M7, M14] });
  try {
    const m = machine({ ollamaEndpoint: first.origin, ollamaFallback: 'qwen-7b' });
    fakePi(m.home, first.origin);
    const same = await m.run('t3', 'ollama', first.origin);
    assert.equal(same.code, 0, same.err);
    assert.doesNotMatch(same.out, /Fallback/, 'the same address: the fallback still runs, so nothing more is said');
    const moved = await m.run('t3', 'ollama', second.origin);
    assert.equal(moved.code, 0, moved.err);
    assert.equal(m.saved().ollamaEndpoint, second.origin);
    assert.equal(moved.out.trim().split(/\r?\n/).at(-1), 'Fallback: qwen-7b is chosen, but cannot run on this computer now: This computer has the models for another server address. Run t3 setup local --ollama-only first.');
    const json = await m.run('t3', 'ollama', second.origin, '--json');
    assert.deepEqual(Object.keys(JSON.parse(json.out)), ['origin', 'lanes'], 'the released --json answer is unchanged');
    assert.match(json.err, /^Fallback: qwen-7b is chosen, but cannot run on this computer now: /, 'the line goes to stderr there');
  } finally {
    await first.close();
    await second.close();
  }
});
