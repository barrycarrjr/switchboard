import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';
import { RUN_ID } from '../test-support/fake-registry.js';
import { HIDDEN_FLAG } from '../core/startup.js';

/**
 * `switchboard settings watch` and `switchboard settings start-with-windows`, the command
 * line's way to the two settings that moved into the window. Each command is run for real,
 * with its data folder pointed at a throwaway one and its reg.exe replaced by the pretend
 * registry (test-support/fake-reg-preload.mjs), so nothing here can reach this computer's
 * own settings or start-up entry.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = pathToFileURL(path.join(root, 'test-support', 'fake-reg-preload.mjs')).href;
const onWindows = process.platform === 'win32';
const EXE = 'C:\\Program Files\\Switchboard\\Switchboard.exe';

/** A throwaway data folder and registry file; `values` are what the registry holds at the start. */
function machine({ values = {}, options = {} } = {}) {
  const dir = tempDir('sb-settings-cli-');
  const appdata = path.join(dir, 'appdata');
  fs.mkdirSync(appdata, { recursive: true });
  const registry = path.join(dir, 'registry.json');
  fs.writeFileSync(registry, JSON.stringify({ values, options, calls: [] }));
  return {
    appdata,
    settingsFile: path.join(appdata, 'Switchboard', 'settings.json'),
    registry: () => JSON.parse(fs.readFileSync(registry, 'utf8')),
    run: (...args) => {
      const env = { ...process.env, APPDATA: appdata, USERPROFILE: dir, HOME: dir, SB_TEST_FAKE_REGISTRY: registry };
      const r = spawnSync(process.execPath, ['--import', PRELOAD, path.join(root, 'bin', 'cli.js'), 'settings', ...args], { env, encoding: 'utf8', timeout: 60000 });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
  };
}

const writes = (m) => m.registry().calls.filter((c) => c[0] === 'add' || c[0] === 'delete');

test('settings watch shows the setting in the window\'s words and says how to change it', () => {
  const m = machine();
  const r = m.run('watch');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), 'When an account runs out: Do nothing. One setting for all tools. Change it with: switchboard settings watch off|notify|auto');
});

test('settings watch notify saves the choice, and --json answers in the shape scripts read', () => {
  const m = machine();
  const r = m.run('watch', 'notify', '--json');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { watch: 'notify' });
  assert.equal(JSON.parse(fs.readFileSync(m.settingsFile, 'utf8')).quotaWatch, 'notify', 'under the key every version has written');
  const again = m.run('watch', 'auto');
  assert.equal(again.code, 0, again.err);
  assert.equal(again.out.trim(), 'When an account runs out: Switch automatically. One setting for all tools.');
});

test('settings watch refuses a choice it does not know, and two choices, and writes nothing', () => {
  const m = machine();
  const bad = m.run('watch', 'sometimes');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /unknown choice: sometimes\. Use off, notify, auto/);
  const two = m.run('watch', 'off', 'notify');
  assert.equal(two.code, 1);
  assert.match(two.err, /usage: switchboard settings watch \[off\|notify\|auto\]/);
  assert.equal(fs.existsSync(m.settingsFile), false, 'no settings file was written');
});

test('settings start-with-windows refuses an argument it does not know before touching the registry', () => {
  const m = machine();
  for (const args of [['maybe'], ['on', 'off']]) {
    const r = m.run('start-with-windows', ...args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.err, /usage: switchboard settings start-with-windows \[on\|off\]/);
  }
  assert.deepEqual(m.registry().calls, [], 'reg.exe was never run');
});

test('settings start-with-windows on is refused from a source checkout, which has no program to start', () => {
  const m = machine();
  const r = m.run('start-with-windows', 'on');
  assert.equal(r.code, 1);
  assert.match(r.err, /Only the installed Switchboard can start with Windows/);
  assert.deepEqual(writes(m), [], 'nothing was written');
});

test('settings start-with-windows reads on and off, and --json keeps its shape', { skip: !onWindows && 'Start with Windows is read only on Windows' }, () => {
  const on = machine({ values: { [RUN_ID]: `"${EXE}" ${HIDDEN_FLAG}` } });
  const r = on.run('start-with-windows');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), 'Start with Windows: on');
  assert.deepEqual(JSON.parse(on.run('start-with-windows', '--json').out), { startWithWindows: true, supported: true, disabledByWindows: false });
  assert.equal(machine().run('start-with-windows').out.trim(), 'Start with Windows: off');
  assert.deepEqual(writes(on), [], 'reading writes nothing');
});

test('settings start-with-windows off removes the entry and reads it back', { skip: !onWindows && 'Start with Windows is read only on Windows' }, () => {
  const m = machine({ values: { [RUN_ID]: `"${EXE}" ${HIDDEN_FLAG}` } });
  // A read first, to prove the pretend registry answered: had the stand-in for reg.exe not
  // loaded, the change below would reach this computer's own start-up entry.
  m.run('start-with-windows');
  assert.ok(m.registry().calls.length > 0, 'the pretend registry is the one in use');
  const r = m.run('start-with-windows', 'off');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), 'Start with Windows: off');
  assert.equal(m.registry().values[RUN_ID], undefined, 'the entry is gone');
});

test('a start-up entry that cannot be read is printed as unknown, never as off', { skip: !onWindows && 'Start with Windows is read only on Windows' }, () => {
  const m = machine({ values: { [RUN_ID]: `"${EXE}" ${HIDDEN_FLAG}` }, options: { refused: true } });
  const r = m.run('start-with-windows');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), 'Start with Windows: unknown (Switchboard could not read the start-up entry)');
  assert.equal(JSON.parse(m.run('start-with-windows', '--json').out).startWithWindows, null);
  const listing = m.run();
  assert.match(listing.out, /^Start with Windows: unknown \(Switchboard could not read the start-up entry\) \(switchboard settings start-with-windows on\|off\)$/m);
  assert.ok(m.registry().calls.length > 0, 'the pretend registry is the one in use, so the change below cannot reach this computer');
  const off = m.run('start-with-windows', 'off');
  assert.equal(off.code, 1, 'a change that cannot be checked is not reported as done');
  assert.match(off.err, /could not read the start-up entry back/);
});

test('the settings listing names both everyday settings, and its --json answer keeps the shape it had', () => {
  const m = machine();
  const r = m.run();
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^When an account runs out: Do nothing \(switchboard settings watch off\|notify\|auto\)$/m);
  assert.match(r.out, /^Start with Windows: .+ \(switchboard settings start-with-windows on\|off\)$/m);
  const json = JSON.parse(m.run('--json').out);
  assert.equal('watch' in json || 'startWithWindows' in json, false, 'the two settings have their own commands; the listing\'s JSON is unchanged');
});
