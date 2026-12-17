import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';

/**
 * The main process hands core's status answer to every screen, and runs the checks again on
 * the events that change it. No test can start src/main.js (it needs Electron), so each line
 * that does this is pinned here, with comments taken out: delete one and its test fails. The
 * decisions themselves are core's and tested there (core/attention.js statusKeeper).
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));

/** The text of one top-level function or handler, to its closing line at column 0. */
function block(start) {
  const from = MAIN.indexOf(start);
  assert.ok(from >= 0, `found ${start}`);
  const end = MAIN.indexOf('\n}', from);
  return MAIN.slice(from, end + 2);
}

test('one keeper holds the answer, runs the checks with the extras, and redraws every screen when it changes', () => {
  assert.match(MAIN, /\nconst attention = statusKeeper\(\{ check: runDoctorChecks, extras: statusExtras, facts: \(\) => statusFacts\(\), redraw: \(\) => refresh\(\) \}\);\n/);
  assert.match(block('function statusFacts('), /return \{ settings: loadSettings\(\), running: gatewayServer\.isRunning\(\), warnings: \(opts\) => trayWarningNeeds\(inputs, opts\) \};/);
  assert.match(block('function statusNow('), /return attention\.answer\(statusFacts\(inputs\)\);/);
  assert.match(block('function noteStatusChange('), /attention\.changed\(\);/);
  const extras = block('async function statusExtras(');
  assert.match(extras, /await readEnvironmentHives\(\{ freshFor: 10 \* 1000 \}\);/);
  assert.match(extras, /return \[\.\.\.switchingListNeeds\(\{ settings, accounts: laneAccounts \}\), \.\.\.t3SignInNeeds\(currentT3Status\(\{ settings, registry: reg \}\)\)\];/);
});

test('the checks read the registry without blocking the main process', () => {
  assert.match(block('async function runDoctorChecks('), /return runChecksWithoutBlocking\(\{ accounts: registry\(\)\.accounts, loginStateOf: \(account\) => cachedLoginState\(account\), settings: loadSettings\(\), extra: t3HealthInputs\(\) \}\);/);
  assert.doesNotMatch(block('async function runDoctorChecks('), /detectInstalled|runChecks\(/, 'the old blocking pass is gone from it');
});

test('the tray hover, the Usage Monitor and the tray icon all take the same answer, drawn at the same moment', () => {
  assert.match(block('function trayInputs('), /const facts = trayFactsNow\(\);\n\s+return \{ \.\.\.facts, status: statusNow\(facts\) \};/);
  const redraw = block('function refreshTray(');
  assert.match(redraw, /const inputs = trayInputs\(\);\n\s+tray\.setContextMenu\(buildTrayMenu\(inputs\)\);\n\s+setTrayIcon\(inputs\.status\);\n\s+attention\.drawn\(inputs\.status\);/);
  assert.match(redraw, /trayTooltip\(inputs\)/);
  const flyout = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:trayFlyoutState'"));
  assert.match(flyout.slice(0, 400), /const inputs = trayInputs\(\);/);
  assert.match(flyout, /\.\.\.trayFlyoutModel\(\{ \.\.\.inputs, accounts, quotas, signedIn, notes \}\),/, 'the Usage Monitor model carries the same inputs, its status sentence with them');
  assert.match(block('function refresh('), /win\.webContents\.send\('sb:refresh'\)[^]*flyoutWin\.webContents\.send\('sb:refresh'\)/, 'the window and the Usage Monitor redraw with the tray');
});

test('at start-up the tray icon is drawn from the first answer and remembered as drawn', () => {
  assert.match(MAIN, /const startupTray = trayInputs\(\);\n\s+trayIconShown = trayIconFile\(startupTray\.status\);\n\s+tray = new Tray\(trayIconImage\(trayIconShown\)\);\n\s+attention\.drawn\(startupTray\.status\);/);
});

test('the checks also run on a timer, at most five minutes old, sharing a run the window caused', () => {
  assert.match(MAIN, /const checksForTray = \(\) => \{ attention\.recent\(DOCTOR_REUSE_MS\)\.catch\(\(\) => \{\}\); \};\n\s+setTimeout\(checksForTray, 25 \* 1000\);\n\s+setInterval\(checksForTray, 5 \* 60 \* 1000\);/);
});

test('the checks run again after a sign-in lands, wherever it is noticed', () => {
  assert.match(MAIN, /trayFacts\.signedIn = signedIn;\n\s+attention\.noticeSignIns\(signedIn\);/, 'the Accounts page reading');
  assert.match(MAIN, /trayFacts\.signedIn = Object\.fromEntries\(reg\.accounts\.map\(\(a\) => \[a\.id, loginStates\[a\.id\]\?\.signedIn \?\? null\]\)\);\n\s+attention\.noticeSignIns\(trayFacts\.signedIn\);/, 'the five-minute usage pass');
});

test('the checks run again when an account is added, removed or renamed', () => {
  assert.match(block('function refresh('), /attention\.noticeAccounts\(accountSignature\(\)\);/);
});

test('the checks run again when the settings file changes what they read, from the window or a terminal', () => {
  assert.match(MAIN, /attention\.noticeSettings\(loadSettings\(\)\);\n\s+settingsWatcher = createSettingsWatcher\(\{ file: settingsFile\(\), onChange: \(\) => \{ applyGatewaySettings\(\); watchMode\.noticeFileChange\(\); attention\.noticeSettings\(loadSettings\(\)\); \} \}\);/);
});

test('the checks run again when lending finishes starting, and when the window is shown', () => {
  assert.match(MAIN, /gatewayServer\.start\(\)\.catch\(\(err\) => \{\n\s+console\.error\('gateway startup error', err\);\n\s+\}\)\.finally\(\(\) => \{ attention\.recheckSoon\(\); \}\);/);
  assert.match(MAIN, /win\.on\('show', \(\) => \{ attention\.recheckSoon\(\); \}\);/);
});

test('the checks run again after T3 Code Set up or Remove, whether or not it worked', () => {
  for (const channel of ['sb:t3EnvSetup', 'sb:t3EnvForget']) {
    const handler = MAIN.slice(MAIN.indexOf(`ipcMain.handle('${channel}'`), MAIN.indexOf('\n});', MAIN.indexOf(`ipcMain.handle('${channel}'`)) + 4);
    assert.match(handler, /\} finally \{\n\s+attention\.recheckSoon\(\);\n\s+\}\n\}\);$/, channel);
  }
});

test('lending turned on or off redraws the answer at once, also when the start failed, and so does a key made or cancelled', () => {
  const toggle = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:gatewayToggle'"), MAIN.indexOf("ipcMain.handle('sb:gatewaySetScope'"));
  assert.match(toggle, /\} finally \{\n\s+noteStatusChange\(\);\n\s+\}/);
  for (const channel of ['sb:gatewayCreateKey', 'sb:gatewayRevokeKey']) {
    const from = MAIN.indexOf(`ipcMain.handle('${channel}'`);
    assert.match(MAIN.slice(from, MAIN.indexOf('\n});', from)), /noteStatusChange\(\);/, channel);
  }
});

test('the window is handed the answer over the bridge, and each T3 Code line carries core\'s words for its state', () => {
  assert.match(MAIN, /ipcMain\.handle\('sb:attention', async \(\) => \{\n\s+await doctorRuns\.recent\(DOCTOR_REUSE_MS\);\n\s+return statusNow\(\);\n\}\);/);
  assert.match(MAIN, /ipcMain\.handle\('sb:status', \(\) => statusNow\(\)\);/);
  assert.match(MAIN, /const environments = currentT3Status\(\)\.map\(\(e\) => \(\{ \.\.\.e, view: environmentStateView\(e\) \}\)\);/);
});

test('each account\'s badge reaches the window with its colour from core', () => {
  assert.match(MAIN, /p\.badges = Object\.fromEntries\(accounts\.filter\(\(a\) => a\.provider === p\.id\)\n\s+\.map\(\(a\) => \[a\.id, accountBadge\(\{ current: a\.id === p\.activeAccountId, out: \(p\.outIds \?\? \[\]\)\.includes\(a\.id\), nearlyOut: \(p\.nearlyOutIds \?\? \[\]\)\.includes\(a\.id\) \}\)\]\)/);
  assert.match(MAIN, /events: \(status\.events \?\? \[\]\)\.map\(\(ev\) => \(\{ \.\.\.ev, \.\.\.gatewayRecordFacts\(ev\) \}\)\)/, 'each request carries its result tone');
});
