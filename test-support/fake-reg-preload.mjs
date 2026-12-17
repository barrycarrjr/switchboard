// Loaded with `node --import` into a command-line run started by a test, so that run's
// reg.exe is the pretend registry in fake-registry.js and never this computer's own.
//
// core/startup.js starts reg.exe through child_process.spawn. Replacing spawn on the
// built-in module and then syncing its ES module exports makes every later
// `import { spawn } from 'node:child_process'` get the stand-in, which answers reg.exe and
// hands every other program to the real spawn.
//
// The registry is kept in the JSON file named by SB_TEST_FAKE_REGISTRY:
// `{ "values": { "<key>|<name>": "<data>" }, "options": { ... }, "calls": [] }`. Each run
// of reg.exe is appended to `calls`, so a test can check what was written. With no file
// named, the registry starts empty and lives in memory for this one run.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { regAnswer } from './fake-registry.js';

const childProcess = createRequire(import.meta.url)('node:child_process');
const realSpawn = childProcess.spawn;
const file = process.env.SB_TEST_FAKE_REGISTRY || null;
let memory = { values: {}, options: {}, calls: [] };

function load() {
  if (!file) return memory;
  try {
    return { values: {}, options: {}, calls: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return { values: {}, options: {}, calls: [] };
  }
}

function store(state) {
  if (file) fs.writeFileSync(file, JSON.stringify(state, null, 2));
  else memory = state;
}

childProcess.spawn = function spawn(command, args, ...rest) {
  if (!/^reg(\.exe)?$/i.test(path.basename(String(command)))) return realSpawn.call(this, command, args, ...rest);
  const state = load();
  // `spawnThrows`: starting reg.exe throws at once, as spawn does for a refused start.
  if (state.options.spawnThrows) throw Object.assign(new Error('spawn reg.exe EPERM'), { code: 'EPERM' });
  const values = new Map(Object.entries(state.values));
  const answer = regAnswer(values, args, state.options);
  store({ ...state, values: Object.fromEntries(values), calls: [...state.calls, args] });
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  setImmediate(() => {
    if (answer.code === null) {
      child.emit('error', Object.assign(new Error('spawn reg.exe ENOENT'), { code: 'ENOENT' }));
      return;
    }
    if (answer.stdout) child.stdout.emit('data', Buffer.from(answer.stdout, 'utf8'));
    child.emit('close', answer.code);
  });
  return child;
};
syncBuiltinESMExports();
