// Loaded with `node --import` into a command-line run started by a test, so that run reads
// an empty registry and never this computer's own.
//
// Pointing APPDATA and the home folder at a throwaway folder is not enough for a command
// that reaches a tool's config: core/env.js also reads per-user and machine-wide values
// (CLAUDE_CONFIG_DIR, CODEX_HOME, GEMINI_HOME) with `reg query`, and a real per-user
// CLAUDE_CONFIG_DIR points at the real Claude Code config. A run without this wrote into
// that config once. Replacing spawnSync and spawn on the built-in module and then syncing
// its ES module exports makes every later `import { spawnSync } from 'node:child_process'`
// get the stand-in. It answers `reg` as a registry with no such value, refuses `setx` and
// a PowerShell command that sets a variable, and hands every other program to the real one.
import { EventEmitter } from 'node:events';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const childProcess = createRequire(import.meta.url)('node:child_process');
const realSpawnSync = childProcess.spawnSync;
const realSpawn = childProcess.spawn;

/** Why a program must not run here, or null when it may. */
function refusal(command, args) {
  const name = path.basename(String(command)).toLowerCase().replace(/\.exe$/, '');
  if (name === 'reg') return 'ERROR: The system was unable to find the specified registry key or value.';
  if (name === 'setx') return 'refused: a test run never writes the registry';
  if (name === 'powershell' && /SetEnvironmentVariable/i.test((args ?? []).join(' '))) return 'refused: a test run never writes the registry';
  return null;
}

childProcess.spawnSync = function spawnSync(command, args, ...rest) {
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
syncBuiltinESMExports();
