import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { tempDir } from '../test-support/tempdir.js';

/**
 * How many programs the main process starts for what the tray and the window ask, counted with
 * a stand-in for every way core starts one. Nothing real is run: each start is recorded and
 * answered by the stand-in (a registry listing from LISTING, "not found" for everything else).
 *
 * The numbers these pin were measured on a laptop-sized load: one health run started about 50
 * `where.exe`, an Accounts drawing about 36, and every tray redraw 26 `reg.exe` that the whole
 * app waited for. Each test here failed on the code that did that.
 */

const started = [];
const LISTING = { user: '', machine: '' };
const programOf = (file) => path.win32.basename(String(file ?? '')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
const answerFor = (file, args) => {
  const prog = programOf(file);
  if (prog === 'reg' && args?.[0] === 'query' && args.length === 2) {
    const user = String(args[1]).startsWith('HKCU');
    return { status: 0, stdout: `\r\n${args[1]}\r\n${user ? LISTING.user : LISTING.machine}\r\n` };
  }
  if (prog === 'setx') return { status: 0, stdout: 'SUCCESS' };
  return { status: 1, stdout: '' };
};

cp.spawnSync = (file, args = []) => {
  started.push({ how: 'waited for', prog: programOf(file), args });
  const a = answerFor(file, args);
  return { pid: 0, status: a.status, stdout: a.stdout, stderr: '', output: [null, a.stdout, ''] };
};
function fakeExecFile(file, args, options, callback) {
  if (typeof args === 'function') { callback = args; args = []; }
  else if (typeof options === 'function') { callback = options; }
  started.push({ how: 'not waited for', prog: programOf(file), args });
  const a = answerFor(file, args);
  const child = new EventEmitter();
  child.kill = () => true;
  setImmediate(() => {
    if (!callback) return;
    if (a.status === 0) callback(null, a.stdout, '');
    else callback(Object.assign(new Error(`${file} failed`), { code: a.status, stdout: a.stdout, stderr: '' }), a.stdout, '');
  });
  return child;
}
fakeExecFile[util.promisify.custom] = (file, args, options) => new Promise((resolve, reject) => {
  fakeExecFile(file, args, options, (err, stdout, stderr) => (err ? reject(err) : resolve({ stdout, stderr })));
});
cp.execFile = fakeExecFile;
cp.spawn = (file, args = []) => {
  started.push({ how: 'not waited for', prog: programOf(file), args });
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => true;
  child.unref = () => {};
  setImmediate(() => { child.emit('exit', 1); child.emit('close', 1); });
  return child;
};
syncBuiltinESMExports();

// The PATH is one throwaway folder, so what is installed is what the tests put there.
const bin = tempDir('sb-spawns-');
process.env.PATH = bin;
for (const name of ['codex', 'codex.cmd']) fs.writeFileSync(path.join(bin, name), '');

const env = await import('../core/env.js');
const { configuredClaudeCredentialOverrides, activeHome, PROVIDERS } = await import('../core/accounts.js');
const providers = await import('../core/providers.js');
const { runChecksWithoutBlocking } = await import('../core/doctor.js');
const { resolveAllAccounts } = await import('../core/lane-admin.js');
const { clientAvailable, CLIENTS } = await import('../core/mcp.js');

const windows = { skip: process.platform !== 'win32' && 'the registry and where.exe exist on Windows only' };
const count = (how, prog) => started.filter((s) => (!how || s.how === how) && (!prog || s.prog === prog)).length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
// As the main process runs: every reading from the registry listing, taken once first.
const asTheMainProcess = async () => { env.answerFromListings(); await env.readEnvironmentHives(); };

test('the tray reads the Claude Code sign-in variables without waiting on reg, also once the listing is older than 15 seconds', windows, async () => {
  LISTING.user = '    ANTHROPIC_API_KEY    REG_SZ    placeholder\r\n    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-work';
  LISTING.machine = '    ComSpec    REG_EXPAND_SZ    cmd.exe';
  env.answerFromListings();
  await env.readEnvironmentHives();
  started.length = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + 20_000;
  let overrides;
  let homes;
  try {
    // What one tray redraw reads (src/main.js trayFactsNow): eleven names in both hives and
    // the account folder of every tool.
    overrides = configuredClaudeCredentialOverrides({ user: env.readUserEnv, machine: env.readMachineEnv, processEnv: {} });
    homes = Object.keys(PROVIDERS).map((id) => activeHome(id));
  } finally {
    Date.now = realNow;
  }
  assert.equal(count('waited for'), 0, 'no reg the main process waits for');
  assert.deepEqual(overrides, ['ANTHROPIC_API_KEY'], 'answered from the listing');
  assert.equal(homes[0], 'C:\\sb-test\\claude-work');
  assert.ok(count('not waited for', 'reg') <= 2, 'an old listing is renewed in the background, two reg at most');
  await settle();
});

test('a variable Switchboard writes is read back at once, and a renewed listing that differs redraws the screens', windows, async () => {
  let redraws = 0;
  env.answerFromListings({ onChange: () => { redraws += 1; } });
  await env.readEnvironmentHives();
  started.length = 0;
  // setx writes the registry before it returns, so a listing taken after it says the same.
  LISTING.user = '    ANTHROPIC_API_KEY    REG_SZ    placeholder\r\n    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-other';
  env.setUserEnv('CLAUDE_CONFIG_DIR', 'C:\\sb-test\\claude-other');
  assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-other', 'the switch is read back from the kept listing');
  assert.equal(count('waited for', 'reg'), 0);
  await settle();
  const before = redraws;
  await env.readEnvironmentHives();
  assert.equal(redraws, before, 'the same values redraw nothing');
  // A switch made from a terminal: the next listing differs, and the screens are redrawn.
  LISTING.user = '    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-terminal';
  await env.readEnvironmentHives();
  assert.equal(redraws, before + 1);
  assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-terminal');
  assert.equal(count('waited for', 'reg'), 0);
});

test('looking up every known tool starts no program, and finds the launchable copy on PATH', windows, async () => {
  await asTheMainProcess();
  started.length = 0;
  const tools = await providers.detectInstalled();
  assert.equal(count(null, 'where'), 0, 'no where.exe');
  assert.equal(count('waited for'), 0);
  const codex = tools.find((t) => t.id === 'codex');
  assert.equal(codex.installed, true);
  assert.equal(codex.onPath, true);
  assert.equal(codex.path, path.join(bin, 'codex.cmd'), 'the .cmd, not the extensionless npm shim beside it');
  assert.equal(tools.find((t) => t.id === 'gemini').installed, false);
});

test('which tools are installed is one answer kept for a minute, looked up again when Switchboard installs, updates or removes one', windows, async () => {
  await asTheMainProcess();
  providers.forgetInstalledTools();
  const first = await providers.detectInstalled();
  assert.equal(first.find((t) => t.id === 'gemini').installed, false);
  fs.writeFileSync(path.join(bin, 'gemini.cmd'), '');
  const kept = await providers.detectInstalled();
  assert.equal(kept.find((t) => t.id === 'gemini').installed, false, 'the kept answer, not a new lookup');
  kept[0].installed = 'changed by a caller';
  assert.notEqual((await providers.detectInstalled())[0].installed, 'changed by a caller', 'each caller gets its own copy');
  providers.forgetInstalledTools();
  const after = await providers.detectInstalled();
  assert.equal(after.find((t) => t.id === 'gemini').installed, true);
  fs.rmSync(path.join(bin, 'gemini.cmd'));
  providers.forgetInstalledTools();
});

test('the install watcher looks again rather than taking the kept answer', windows, async () => {
  await asTheMainProcess();
  await providers.detectInstalled();
  fs.writeFileSync(path.join(bin, 'qwen.cmd'), '');
  const one = await providers.detectToolById('qwen');
  assert.equal(one.installed, true);
  assert.equal((await providers.detectInstalled()).find((t) => t.id === 'qwen').installed, true, 'and everything asking next sees the same');
  fs.rmSync(path.join(bin, 'qwen.cmd'));
  providers.forgetInstalledTools();
});

test('a health run starts no where.exe and waits on nothing', windows, async () => {
  await asTheMainProcess();
  providers.forgetInstalledTools();
  started.length = 0;
  await runChecksWithoutBlocking({ accounts: [], loginStateOf: async () => ({ signedIn: true }) });
  assert.equal(count(null, 'where'), 0);
  assert.equal(count('waited for'), 0);
  assert.ok(started.length <= 2, `at most the two registry listings, started: ${started.map((s) => s.prog).join(', ')}`);
});

test("the switching list's accounts and the MCP tool list start no where.exe", windows, async () => {
  await asTheMainProcess();
  providers.forgetInstalledTools();
  started.length = 0;
  await resolveAllAccounts({ accounts: [] });
  for (const id of Object.keys(CLIENTS)) await clientAvailable(id);
  assert.equal(count(null, 'where'), 0);
  assert.equal(count('waited for'), 0);
});
