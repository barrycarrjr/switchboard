import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * test-support/no-registry.mjs stands in for the registry in every command-line run a test
 * starts. It must still refuse any real registry read, and otherwise behave as the real
 * child_process does, or a test of a command's output passes or fails for the wrong reason.
 * Each check runs in a child process started with the stand-in, as the suites that use it do.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = pathToFileURL(path.join(root, 'test-support', 'no-registry.mjs')).href;

function runWithStandIn(script, registry = null) {
  const env = { ...process.env };
  if (registry) env.SB_TEST_REGISTRY = JSON.stringify(registry);
  else delete env.SB_TEST_REGISTRY;
  const out = execFileSync(process.execPath, ['--import', PRELOAD, '--input-type=module', '-e', script], { cwd: root, env, encoding: 'utf8', windowsHide: true });
  return JSON.parse(out.trim().split(/\r?\n/).pop());
}

test('promisify(execFile) resolves { stdout, stderr } as the real one does', () => {
  const got = runWithStandIn(`
    import { execFile } from 'node:child_process';
    import { promisify } from 'node:util';
    const run = promisify(execFile);
    const r = await run(process.execPath, ['-e', 'process.stdout.write("hello")']);
    let failed = null;
    try { await run('reg', ['query', 'HKCU\\\\Environment', '/v', 'Path']); } catch (e) { failed = { stdout: e.stdout, hasStderr: typeof e.stderr === 'string' }; }
    console.log(JSON.stringify({ type: typeof r, stdout: r.stdout, failed }));
  `);
  assert.equal(got.type, 'object');
  assert.equal(got.stdout, 'hello');
  assert.deepEqual(got.failed, { stdout: '', hasStderr: true }, 'a refused program rejects with an error carrying both outputs');
});

test('a registry listing answers the values a test named, as a single reading does, and nothing real', { skip: process.platform !== 'win32' && 'the registry exists on Windows only' }, () => {
  const script = `
    const env = await import('./core/env.js');
    const single = env.readUserEnv('CODEX_HOME');
    env.__testing.reset();
    const listed = await env.readEnvironmentHives();
    console.log(JSON.stringify({ single, listed: listed.user('CODEX_HOME'), machine: listed.machine('GEMINI_HOME'), after: env.readUserEnv('CODEX_HOME'), other: listed.user('Path') }));
  `;
  const got = runWithStandIn(script, { user: { CODEX_HOME: 'C:\\sb-test\\codex-home' }, machine: { GEMINI_HOME: 'C:\\sb-test\\gemini-home' } });
  assert.equal(got.single, 'C:\\sb-test\\codex-home');
  assert.equal(got.listed, 'C:\\sb-test\\codex-home', 'the listing holds it too');
  assert.equal(got.machine, 'C:\\sb-test\\gemini-home');
  assert.equal(got.after, 'C:\\sb-test\\codex-home', 'and a single reading after the listing still answers it');
  assert.equal(got.other, null, 'a value the test did not name is not set, whatever this computer holds');
  const none = runWithStandIn(script);
  assert.deepEqual(none, { single: null, listed: null, machine: null, after: null, other: null }, 'with nothing named, an empty registry');
});
