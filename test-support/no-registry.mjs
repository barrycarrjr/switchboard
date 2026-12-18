// Loaded with `node --import` into a command-line run started by a test, so that run reads
// an empty registry and never this computer's own.
//
// Pointing APPDATA and the home folder at a throwaway folder is not enough for a command
// that reaches a tool's config: core/env.js also reads per-user and machine-wide values
// (CLAUDE_CONFIG_DIR, CODEX_HOME, GEMINI_HOME) with `reg query`, and a real per-user
// CLAUDE_CONFIG_DIR points at the real Claude Code config. A run without this wrote into
// that config once. Replacing spawnSync and spawn on the built-in module and then syncing
// its ES module exports makes every later `import { spawnSync } from 'node:child_process'`
// get the stand-in, and execFile, which lists the registry, gets it too (with the promisify
// form the real one has, resolving `{ stdout, stderr }`). It answers `reg` as a registry with
// no such value, refuses `setx` and a PowerShell command that sets a variable, and hands every
// other program to the real one.
//
// A test that needs a saved value (a per-user CODEX_HOME, or one set machine-wide) names it
// in SB_TEST_REGISTRY as JSON, {"user": {"CODEX_HOME": "..."}, "machine": {...}}, and
// `reg query` answers that value for that hive, as the real one prints it, for a single value
// (`reg query <hive> /v <name>`) and for a listing of the hive (`reg query <hive>`) alike.
// Nothing else is ever answered, and nothing is ever written.
import { EventEmitter } from 'node:events';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import util from 'node:util';

const childProcess = createRequire(import.meta.url)('node:child_process');
const realSpawnSync = childProcess.spawnSync;
const realSpawn = childProcess.spawn;

/** The values a test named for one hive, by name. */
function cannedHive(hive) {
  let table = {};
  try { table = JSON.parse(process.env.SB_TEST_REGISTRY || '{}'); } catch { table = {}; }
  const scope = /^HKCU\\/i.test(hive) ? table.user : /^HKLM\\/i.test(hive) ? table.machine : null;
  return Object.fromEntries(Object.entries(scope ?? {}).filter(([, v]) => typeof v === 'string' && v));
}

/** The value a test named for `reg query <hive> /v <name>`, or null. */
function cannedValue(args) {
  const [verb, hive, flag, name] = (args ?? []).map(String);
  if (verb !== 'query' || flag !== '/v' || !name) return null;
  return cannedHive(hive)[name] ?? null;
}

/**
 * What `reg query <hive>` prints for the values a test named, or null for any other command.
 * A hive the test named nothing for lists nothing, as an empty hive does.
 */
function cannedListing(command, args) {
  const name = path.basename(String(command)).toLowerCase().replace(/\.exe$/, '');
  const list = (args ?? []).map(String);
  if (name !== 'reg' || list.length !== 2 || list[0] !== 'query') return null;
  const lines = Object.entries(cannedHive(list[1])).map(([k, v]) => `    ${k}    REG_SZ    ${v}`);
  return `\r\n${list[1]}\r\n${lines.join('\r\n')}\r\n\r\n`;
}

/** Why a program must not run here, or null when it may. */
function refusal(command, args) {
  const name = path.basename(String(command)).toLowerCase().replace(/\.exe$/, '');
  if (name === 'reg') return 'ERROR: The system was unable to find the specified registry key or value.';
  if (name === 'setx') return 'refused: a test run never writes the registry';
  if (name === 'powershell' && /SetEnvironmentVariable/i.test((args ?? []).join(' '))) return 'refused: a test run never writes the registry';
  return null;
}

childProcess.spawnSync = function spawnSync(command, args, ...rest) {
  const name = path.basename(String(command)).toLowerCase().replace(/\.exe$/, '');
  const canned = name === 'reg' ? cannedValue(args) : null;
  if (canned) {
    const stdout = `\r\n${args[1]}\r\n    ${args[3]}    REG_SZ    ${canned}\r\n\r\n`;
    return { pid: 0, status: 0, signal: null, output: [null, stdout, ''], stdout, stderr: '' };
  }
  const why = refusal(command, args);
  if (why) return { pid: 0, status: 1, signal: null, output: [null, '', why], stdout: '', stderr: why };
  return realSpawnSync.call(this, command, args, ...rest);
};

childProcess.spawn = function spawn(command, args, ...rest) {
  if (!refusal(command, args)) return realSpawn.call(this, command, args, ...rest);
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.unref = () => {};
  child.kill = () => true;
  setImmediate(() => {
    child.emit('exit', 1, null);
    child.emit('close', 1, null);
  });
  return child;
};
// The registry listing (core/env.js readEnvironmentHives) is read with execFile, which waits on
// nothing; it is refused the same way, so a run that lists the registry reads an empty one too.
const realExecFile = childProcess.execFile;
childProcess.execFile = function execFile(command, args, options, callback) {
  const list = Array.isArray(args) ? args : [];
  const done = [args, options, callback].find((a) => typeof a === 'function');
  const listed = cannedListing(command, list);
  const why = listed == null ? refusal(command, list) : null;
  if (listed == null && !why) return realExecFile.apply(this, arguments);
  const child = new EventEmitter();
  child.kill = () => true;
  setImmediate(() => {
    if (done) {
      if (listed != null) done(null, listed, '');
      else done(Object.assign(new Error(why), { code: 1, stdout: '', stderr: why }), '', why);
    }
    child.emit('exit', listed != null ? 0 : 1, null);
    child.emit('close', listed != null ? 0 : 1, null);
  });
  return child;
};
// promisify(execFile) on the real one resolves `{ stdout, stderr }` and rejects with an error
// carrying both; without this it would resolve with the bare output, and every
// `const { stdout } = await run(...)` in a run started with this file would read undefined.
childProcess.execFile[util.promisify.custom] = (command, args, options) => new Promise((resolve, reject) => {
  childProcess.execFile(command, args, options, (err, stdout, stderr) => {
    if (err) reject(Object.assign(err, { stdout, stderr }));
    else resolve({ stdout, stderr });
  });
});
syncBuiltinESMExports();
