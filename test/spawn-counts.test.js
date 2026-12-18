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
// `failing`: every listing of the registry fails, as a `reg` that errors or runs out of time.
const LISTING = { user: '', machine: '', failing: false };
const programOf = (file) => path.win32.basename(String(file ?? '')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
const answerFor = (file, args) => {
  const prog = programOf(file);
  if (prog === 'reg' && args?.[0] === 'query' && args.length === 2) {
    if (LISTING.failing) return { status: 1, stdout: '' };
    const user = String(args[1]).startsWith('HKCU');
    return { status: 0, stdout: `\r\n${args[1]}\r\n${user ? LISTING.user : LISTING.machine}\r\n` };
  }
  // A single value (`reg query <hive> /v <name>`), answered from the same made-up registry.
  if (prog === 'reg' && args?.[0] === 'query' && args[2] === '/v') {
    const user = String(args[1]).startsWith('HKCU');
    const line = (user ? LISTING.user : LISTING.machine).split(/\r?\n/).find((l) => l.trim().toLowerCase().startsWith(`${String(args[3]).toLowerCase()} `));
    return line ? { status: 0, stdout: `\r\n${args[1]}\r\n${line}\r\n` } : { status: 1, stdout: '' };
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
const { KEEP_MS } = await import('../core/path-lookup.js');

const windows = { skip: process.platform !== 'win32' && 'the registry and where.exe exist on Windows only' };
const count = (how, prog) => started.filter((s) => (!how || s.how === how) && (!prog || s.prog === prog)).length;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
/** Runs `fn` with the clock `ms` ahead, for everything in core that reads Date.now. */
const later = async (ms, fn) => {
  const realNow = Date.now;
  Date.now = () => realNow() + ms;
  try { return await fn(); } finally { Date.now = realNow; }
};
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
  // assert.ok(count('not waited for', 'reg') <= 2, 'an old listing is renewed in the background, two reg at most');
  // Exactly one renewal for the whole redraw (both hives), however many values it read.
  assert.equal(count('not waited for', 'reg'), 2, 'the old listing is renewed in the background, once, one reg per hive');
  await settle();
});

test('a reading renews an old listing, and what changed outside Switchboard is read back and redraws the screens once', windows, async () => {
  let redraws = 0;
  LISTING.user = '    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-work';
  LISTING.machine = '    ComSpec    REG_EXPAND_SZ    cmd.exe';
  env.__testing.reset();
  env.answerFromListings({ onChange: () => { redraws += 1; } });
  await env.readEnvironmentHives();
  started.length = 0;
  // An account switched from a terminal, and a machine variable changed, while the listing aged.
  LISTING.user = '    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-terminal';
  LISTING.machine = '    ComSpec    REG_EXPAND_SZ    cmd.exe\r\n    SB_NEW    REG_SZ    yes';
  assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-work', 'a fresh listing answers as it is, renewing nothing');
  assert.equal(count(null, 'reg'), 0);
  const first = await later(20_000, () => env.readUserEnv('CLAUDE_CONFIG_DIR'));
  assert.equal(first, 'C:\\sb-test\\claude-work', 'the reading itself waits on nothing');
  assert.equal(count('not waited for', 'reg'), 2, 'and starts one renewal');
  await settle();
  assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-terminal', 'the renewal is what later readings answer from');
  assert.equal(env.readMachineEnv('SB_NEW'), 'yes');
  assert.equal(redraws, 1, 'both hives changed: one redraw');
  assert.equal(count('waited for'), 0);
});

test('a renewal that cannot be read keeps the last good listing, redraws nothing, and is tried again later', windows, async () => {
  let redraws = 0;
  LISTING.user = '    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-work\r\n    ANTHROPIC_API_KEY    REG_SZ    placeholder';
  LISTING.machine = '';
  env.__testing.reset();
  env.answerFromListings({ onChange: () => { redraws += 1; } });
  await env.readEnvironmentHives();
  LISTING.failing = true;
  try {
    started.length = 0;
    await later(20_000, () => env.readUserEnv('CLAUDE_CONFIG_DIR'));
    await settle();
    assert.equal(count('not waited for', 'reg'), 2, 'the renewal was tried');
    assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-work', 'not "not set": the account new terminals use stays known');
    assert.equal(env.readUserEnv('ANTHROPIC_API_KEY'), 'placeholder', 'and the sign-in variable warning stays');
    assert.equal(redraws, 0, 'nothing changed, so nothing is redrawn');
    await later(25_000, () => env.readUserEnv('CLAUDE_CONFIG_DIR'));
    assert.equal(count('not waited for', 'reg'), 2, 'not tried again at once');
    LISTING.failing = false;
    LISTING.user = '    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-other';
    await later(40_000, () => env.readUserEnv('CLAUDE_CONFIG_DIR'));
    await settle();
    assert.equal(count('not waited for', 'reg'), 4, 'tried again 15 seconds after the failed try');
    assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-other');
    assert.equal(count('waited for'), 0);
  } finally {
    LISTING.failing = false;
  }
});

test('with no good listing yet, each value is read by itself rather than taken as not set', windows, async () => {
  LISTING.user = '    CLAUDE_CONFIG_DIR    REG_SZ    C:\\sb-test\\claude-work';
  LISTING.machine = '';
  env.__testing.reset();
  env.answerFromListings();
  LISTING.failing = true;
  try {
    const readers = await env.readEnvironmentHives();
    assert.equal(readers.user('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-work', 'the pass that asked reads the value itself');
    assert.equal(env.readUserEnv('CLAUDE_CONFIG_DIR'), 'C:\\sb-test\\claude-work', 'and so does every reading until a listing is read');
  } finally {
    LISTING.failing = false;
    env.__testing.reset();
  }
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

test('a tool installed in a terminal shows within a minute of the PATH listing that missed it, not two', windows, async () => {
  await asTheMainProcess();
  providers.forgetInstalledTools();
  // Something else (the MCP list here) reads PATH first; the tool answer is worked out later.
  await clientAvailable('codex');
  fs.writeFileSync(path.join(bin, 'gemini.cmd'), '');
  try {
    const nearlyAMinute = await later(KEEP_MS - 1000, () => providers.detectInstalled());
    assert.equal(nearlyAMinute.find((t) => t.id === 'gemini').installed, false, 'the listing is still under a minute old');
    const justOver = await later(KEEP_MS + 1, () => providers.detectInstalled());
    assert.equal(justOver.find((t) => t.id === 'gemini').installed, true, 'a minute after the listing was read, not a minute after the answer was');
  } finally {
    fs.rmSync(path.join(bin, 'gemini.cmd'));
    providers.forgetInstalledTools();
  }
});

test('a tool in a folder only the persisted PATH names is found for the tools, but not offered for MCP, which starts it from this PATH', windows, async () => {
  const persisted = tempDir('sb-spawns-');
  fs.writeFileSync(path.join(persisted, 'claude.cmd'), '');
  LISTING.user = `    Path    REG_EXPAND_SZ    ${persisted}`;
  LISTING.machine = '';
  env.__testing.reset();
  await asTheMainProcess();
  providers.forgetInstalledTools();
  try {
    const claude = (await providers.detectInstalled()).find((t) => t.id === 'claude');
    assert.equal(claude.installed, true, 'found through the user PATH from the registry');
    assert.equal(claude.onPath, true);
    assert.equal(claude.path, path.join(persisted, 'claude.cmd'));
    assert.equal(await clientAvailable('claude'), false, "Add-ons' `claude mcp add` could not start it from this PATH");
    assert.equal(await clientAvailable('codex'), true, 'a client on this PATH is offered');
  } finally {
    LISTING.user = '';
    env.__testing.reset();
    providers.forgetInstalledTools();
  }
});

test('a new PATH listing takes the persisted PATH from a registry listing at most 15 seconds old, never an older one', windows, async () => {
  const { READING_KEPT_MS } = env;
  assert.equal(READING_KEPT_MS, 15_000);
  const persisted = tempDir('sb-spawns-');
  fs.writeFileSync(path.join(persisted, 'claude.cmd'), '');
  LISTING.user = '';
  LISTING.machine = '';
  env.__testing.reset();
  await asTheMainProcess();
  providers.forgetInstalledTools();
  // An installer adds a folder holding the tool to the user's PATH after that listing.
  LISTING.user = `    Path    REG_EXPAND_SZ    ${persisted}`;
  try {
    started.length = 0;
    const young = await later(READING_KEPT_MS - 1000, () => providers.detectInstalled());
    assert.equal(young.find((t) => t.id === 'claude').installed, false, 'a listing under 15 seconds old is used as it is');
    assert.equal(count(null, 'reg'), 0, 'and no new one is started');
    providers.forgetInstalledTools();
    const old = await later(READING_KEPT_MS + 1000, () => providers.detectInstalled());
    assert.equal(old.find((t) => t.id === 'claude').installed, true, 'an older one is read again first, so the new folder is looked in');
    assert.ok(count('not waited for', 'reg') >= 1, 'read again without blocking');
    assert.equal(count('waited for'), 0);
  } finally {
    LISTING.user = '';
    env.__testing.reset();
    providers.forgetInstalledTools();
  }
});

test('a person asking to look again sees a tool installed a moment ago: Command-line tools and the Install CLI wait', windows, async () => {
  const { antigravityPresence } = await import('../core/apps.js');
  await asTheMainProcess();
  providers.forgetInstalledTools();
  await providers.detectInstalled();
  fs.writeFileSync(path.join(bin, 'qwen.cmd'), '');
  try {
    assert.equal((await providers.detectAll()).find((t) => t.id === 'qwen').installed, false, 'an ordinary ask takes the kept listing');
    assert.equal((await providers.detectAll({ fresh: true })).find((t) => t.id === 'qwen').installed, true, 'opening Command-line tools looks again');
    await antigravityPresence();
    fs.writeFileSync(path.join(bin, 'agy.cmd'), '');
    assert.equal((await antigravityPresence()).cliInstalled, false, 'the card on its own takes the kept listing');
    assert.equal((await antigravityPresence({ fresh: true })).cliInstalled, true, 'each poll of the Install CLI wait looks again');
    assert.equal((await providers.detectInstalled()).find((t) => t.id === 'antigravity').installed, true, 'and everything asking next sees the same');
  } finally {
    for (const f of ['qwen.cmd', 'agy.cmd']) fs.rmSync(path.join(bin, f), { force: true });
    providers.forgetInstalledTools();
  }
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
