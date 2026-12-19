// Tests must never touch the Switchboard data the installed app uses.
//
// A machine's real usage cache was found holding two invented accounts from a test run
// (2026-09-14), because a suite reached dataDir() without pointing APPDATA elsewhere
// first. test-support/isolate-appdata.js now points it at a throwaway folder in every
// test process, and these tests are what stop that protection from quietly going away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('npm test loads the app data isolation into every test process', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.test, /--import \.\/test-support\/isolate-appdata\.js/,
    'without it, a test that forgets to set APPDATA writes into the real app data folder');
});

test('the isolation points APPDATA at a throwaway folder before any test code runs', () => {
  // const realLooking = path.join(os.homedir(), 'AppData', 'Roaming');
  // Not under the home folder: npm test points that at a throwaway folder in the temp dir
  // too, and the stand-in for the real folder must be one the temp-dir check can tell apart.
  const realLooking = path.join(path.parse(os.tmpdir()).root, 'sb-real-looking', 'AppData', 'Roaming');
  const seen = execFileSync(
    process.execPath,
    ['--import', './test-support/isolate-appdata.js', '-e', 'process.stdout.write(process.env.APPDATA)'],
    { cwd: root, env: { ...process.env, APPDATA: realLooking }, encoding: 'utf8' },
  );
  const inTemp = path.resolve(seen).toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase());
  assert.notEqual(path.resolve(seen), path.resolve(realLooking), 'the real folder is gone from view');
  assert.ok(inTemp, `a throwaway folder under the system temp dir, not ${seen}`);
});

test('a bare run of the suites that write through dataDir(), as CLAUDE.md runs one suite, leaves the app data folder it was given untouched', () => {
  // `node --test test/<name>.test.js` does not load the isolation, so each of these suites
  // must point APPDATA elsewhere itself. The folder handed in stands for the real one.
  const given = tempDir('sb-isolated-appdata-');
  const env = { ...process.env, APPDATA: given };
  // Inside a test run this is set for the child, and a nested runner would then report to
  // this one instead of running its own files.
  delete env.NODE_TEST_CONTEXT;
  const suites = ['gateway', 'lending-steps', 't3env'].map((n) => path.join('test', `${n}.test.js`));
  // A failing test in those suites is theirs to report; this one asks only where they wrote.
  const run = spawnSync(process.execPath, ['--test', ...suites], { cwd: root, env, encoding: 'utf8', timeout: 180000 });
  assert.match(String(run.stdout), /tests \d+/, 'the suites ran');
  assert.deepEqual(fs.readdirSync(given), [], 'nothing was written into the folder APPDATA named');
});
