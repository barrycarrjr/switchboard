import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';

/**
 * The main process takes the shared answers core keeps (the registry listing, the one tool
 * lookup, the status answer for a shown window) instead of working each out again. No test can
 * start src/main.js (it needs Electron), so each line that does this is pinned here with
 * comments taken out; the answers themselves are core's and tested there (test/spawn-counts,
 * test/path-lookup, test/status-reuse).
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
const HTML = pageText('window');

/** The text of one top-level function or handler, to its closing line at column 0. */
function block(start) {
  const from = MAIN.indexOf(start);
  assert.ok(from >= 0, `found ${start}`);
  const end = MAIN.indexOf('\n}', from);
  return MAIN.slice(from, end + 2);
}

test('readings come from the registry listing, taken once before anything at start-up reads', () => {
  const ready = MAIN.slice(MAIN.indexOf('app.whenReady().then(async () => {'));
  // assert.match(ready.slice(0, 300), /^app\.whenReady\(\)\.then\(async \(\) => \{\n\s+answerFromListings\(\{ onChange: \(\) => refresh\(\) \}\);\n\s+await readEnvironmentHives\(\)\.catch\(\(\) => \{\}\);/);
  // A changed listing (a sign-in variable or a PATH folder set in a terminal) drops the tool
  // lookup and runs the checks again soon, so the tray menu and the sentence never disagree.
  assert.match(ready.slice(0, 400), /^app\.whenReady\(\)\.then\(async \(\) => \{\n\s+answerFromListings\(\{ onChange: \(\) => \{ forgetInstalledTools\(\); refresh\(\); attention\.recheckSoon\(\); \} \}\);\n\s+await readEnvironmentHives\(\)\.catch\(\(\) => \{\}\);/);
});

test('one Accounts drawing looks for the tools once and reads the single sign-in tools once, and hands both to the page', () => {
  const snapshot = block('async function stateSnapshot(');
  assert.equal(snapshot.split('detectInstalled(').length - 1, 1, 'one tool lookup per drawing');
  assert.equal(snapshot.split('detectPresence(').length - 1, 1);
  assert.equal(snapshot.split('antigravityPresence(').length - 1, 1);
  assert.match(snapshot, /resolveAllAccounts\(reg, \{ antigravityImpl: async \(\) => antigravity, presenceImpl: async \(\) => presence \?\? \[\], installedImpl: async \(\) => detected \}\)/);
  assert.match(snapshot, /antigravityCard: antigravity \? antigravityForWindow\(antigravity\) : null,\n\s+presence,/);
  assert.match(HTML, /const ag = state\.antigravityCard \?\? await sb\.antigravity\(\);/);
  assert.match(HTML, /const presence = Array\.isArray\(state\.presence\) \? state\.presence : await sb\.presence\(\);/);
});

test('a drawing already being worked out is shared only with asks made before the next write, and any change starts a new one', () => {
  const handler = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:state'"), MAIN.indexOf('\n});', MAIN.indexOf("ipcMain.handle('sb:state'")) + 4);
  // assert.match(handler, /if \(force\) return stateSnapshot\(force\);\n\s+if \(!stateInFlight\) \{\n\s+const job = stateSnapshot\(null\);\n\s+stateInFlight = job;/);
  // assert.match(block('function refresh('), /^function refresh\(\) \{\n\s+stateInFlight = null;/);
  // The sharing and the write count are core's (sharedUntilWritten, test/state-drawing.test.js).
  assert.match(MAIN, /\nconst stateDrawings = sharedUntilWritten\(\(\) => stateSnapshot\(null\)\);\n/);
  assert.match(handler, /if \(force\) return stateSnapshot\(force\);\n\s+return stateDrawings\.ask\(\);\n\}\);$/);
  assert.match(block('function refresh('), /^function refresh\(\) \{\n\s+stateDrawings\.drop\(\);/);
  assert.equal(MAIN.split('stateSnapshot(null)').length - 1, 1, 'no other way to a shared drawing');
});

test('installing, updating or removing a tool through Switchboard drops the one kept tool lookup', () => {
  assert.match(block('function invalidateCliDetectionCaches('), /forgetInstalledTools\(\);/);
  // assert.match(MAIN, /ipcMain\.handle\('sb:install',[^]*?invalidateCliDetectionCaches\(\);/);
  // Inside the handler itself, not anywhere later in the file.
  const install = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:install',"), MAIN.indexOf('\n});', MAIN.indexOf("ipcMain.handle('sb:install',")) + 4);
  assert.match(install, /invalidateCliDetectionCaches\(\);/);
  assert.match(block('async function installedCustomizationToolIds('), /return \(await detectInstalled\(\)\)\.filter\(\(t\) => t\.installed\)\.map\(\(t\) => t\.id\);/);
});

test('whatever a person asks to see again reads PATH fresh: Command-line tools, the Install CLI wait, Run checks again', () => {
  assert.match(MAIN, /\nipcMain\.handle\('sb:providers', \(\) => detectAll\(\{ fresh: true \}\)\);\n/);
  // assert.match(MAIN, /\nipcMain\.handle\('sb:antigravity', async \(_e, opts\) => antigravityForWindow\(await antigravityPresence\(\{ fresh: opts\?\.fresh === true \}\)\)\);\n/);
  assert.match(MAIN, /\nipcMain\.handle\('sb:antigravity', async \(_e, opts\) => \{\n  const presence = await antigravityPresence\(\{ fresh: opts\?\.fresh === true \}\);\n/);
  const preload = fs.readFileSync(path.join(root, 'src', 'preload.cjs'), 'utf8');
  assert.match(preload, /\n  antigravity: \(opts\) => ipcRenderer\.invoke\('sb:antigravity', opts\),\n/);
  assert.match(HTML, /\n    pollUntil\(async \(\) => \(await sb\.antigravity\(\{ fresh: true \}\)\)\.cliInstalled, \(\) => \{\n/);
  // Run checks again (sb:doctor with fresh) is pinned in test/ui-tabs.test.js.
  assert.match(MAIN, /forgetInstalledTools\(\);\n\s+return doctorRuns\.fresh\(\);/);
});

test('MCP availability keeps no minute of its own on top of the PATH listing', () => {
  const clients = block('async function cachedMcpClients(');
  assert.doesNotMatch(clients, /CLI_DETECT_CACHE_TTL_MS|mcpClientAvailCache/);
  assert.match(clients, /await clientAvailable\(c\.id\)/);
});

test('the usage watch takes a registry listing at most 15 seconds old before it judges', () => {
  assert.match(block('async function runQuotaWatchOnce('), /^async function runQuotaWatchOnce\(\) \{\n\s+try \{\n\s+await readEnvironmentHives\(\{ freshFor: READING_KEPT_MS \}\)\.catch\(\(\) => \{\}\);/);
});

test('the usage watch runs one pass at a time, wherever it is asked for', () => {
  assert.match(MAIN, /const quotaWatchRuns = oneRunAtATime\(runQuotaWatchOnce\);\nfunction runQuotaWatch\(\) \{\n\s+return quotaWatchRuns\.fresh\(\);\n\}/);
  assert.equal(MAIN.split('runQuotaWatchOnce').length - 1, 2, 'its definition and the one runner that calls it');
});
