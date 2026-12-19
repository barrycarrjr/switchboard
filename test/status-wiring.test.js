import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments, withoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';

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
  // assert.match(block('function statusFacts('), /return \{ settings: loadSettings\(\), running: gatewayServer\.isRunning\(\), warnings: \(opts\) => trayWarningNeeds\(inputs, opts\) \};/);
  // assert.match(block('function statusFacts('), /const settings = loadSettings\(\);\n\s+return \{\n\s+settings,\n\s+running: gatewayServer\.isRunning\(\),\n\s+warnings: \(opts\) => trayWarningNeeds\(inputs, opts\),\n\s+others: localModelsNeeds\(\{ settings, check: ollamaChecked, fallbackNow: ollamaFallbackSeen \}\),\n\s+\};/);
  assert.match(block('function statusFacts('), /const settings = loadSettings\(\);\n\s+return \{\n\s+settings,\n\s+running: gatewayServer\.isRunning\(\),\n\s+warnings: \(opts\) => trayWarningNeeds\(inputs, opts\),\n\s+others: localModelsNeeds\(\{ settings, fallbackNow: ollamaFallbackSeen \}\),\n\s+\};/);
  assert.match(block('function statusNow('), /return attention\.answer\(statusFacts\(inputs\)\);/);
  assert.match(block('function noteStatusChange('), /attention\.changed\(\);/);
  const extras = block('async function statusExtras(');
  assert.match(extras, /await readEnvironmentHives\(\{ freshFor: 10 \* 1000 \}\);/);
  // Every amber or red mark a run finds beside the checks, each part on its own.
  assert.match(extras, /return switchingListNeeds\(\{ settings, accounts: laneAccounts, registered: reg\.accounts \}\);/, 'switching list rows, the account list telling which have a health check');
  assert.match(extras, /part\('t3', async \(\) => t3SignInNeeds\(currentT3Status\(\{ settings, registry: reg \}\)\)\)/);
  // assert.match(extras, /const needs = mcpNeeds\(mcpWindowState\(\{ registry: loadServers\(\), clients: await cachedMcpClients\(\), sync: \(\) => \{\} \}\)\);/, 'MCP servers, read without writing anything');
  // assert.match(extras, /const rules = rulesNeeds\(rulesState\(installedToolIds\)\);\n\s+const skills = skillsNeeds\(skillsState\(installedToolIds\)\);/);
  // The MCP, rules and skills parts are the kept answers while what they read is unchanged.
  assert.match(extras, /const needs = sharedNeeds\.get\('mcp', await mcpKey\(clients\), \(\) => mcpNeeds\(mcpWindowState\(\{ registry: loadServers\(\), clients, sync: \(\) => \{\} \}\)\)\);/, 'MCP servers, read without writing anything');
  assert.match(extras, /const rules = sharedNeeds\.get\('rules', rulesKey\(installedToolIds\), \(\) => rulesNeeds\(rulesState\(installedToolIds\)\)\);\n\s+const skills = sharedNeeds\.get\('skills', skillsKey\(installedToolIds\), \(\) => skillsNeeds\(skillsState\(installedToolIds\)\)\);/);
  assert.match(extras, /return \[\.\.\.rules, \.\.\.skills\];/);
  assert.match(extras, /return parts\.flat\(\);/);
  assert.match(extras, /lastExtras\[name\] = await find\(\);[^]*return lastExtras\[name\] \?\? \[\];/, 'a part that fails keeps its last answer');
});

// test('Local models is counted from what is already known: the page\'s last check of the saved server and a fallback read without blocking', ...
test('Local models is counted from saved state only: no check of the server is kept, and the fallback is read without blocking', () => {
  // The page's check of the server goes back to the page and is kept nowhere: a status run
  // never asks the server, so a check's answer is the result of something just done.
  // assert.match(check, /const answer = await checkOllama\(typeof address === 'string' \? address : null\);\n\s+ollamaChecked = keptOllamaCheck\(ollamaChecked, answer, loadSettings\(\)\);\n\s+noteStatusChange\(\);\n\s+return answer;/);
  assert.match(MAIN, /\nipcMain\.handle\('sb:localModelsCheck', \(_e, address\) => checkOllama\(typeof address === 'string' \? address : null\)\);\n/);
  assert.doesNotMatch(MAIN, /ollamaChecked|keptOllamaCheck/, 'nothing in the main process keeps a check');
  assert.doesNotMatch(block('function statusFacts('), /check:/, 'the status answer is handed no check');
  const extras = block('async function statusExtras(');
  assert.match(extras, /part\('local-models', async \(\) => \{\n\s+ollamaFallbackSeen = await savedFallbackNowWithoutBlocking\(settings\);\n\s+return \[\];\n\s+\}\)/);
  assert.doesNotMatch(extras, /checkOllama|localModelsState|savedFallbackNow\(|localPiState\(/, 'no request and no file read that holds the main process');
  // A refusal core marked reaches the window in its own words, for a message that stays.
  assert.match(block("ipcMain.handle('sb:localModelsFallback'"), /if \(isMarked\(e\)\) return windowFailure\(e\);/);
});

test('a page that shows a different answer about MCP servers, rules or skills has the checks run again', () => {
  // The page's answer is noticed (a different one runs the checks) and kept for the next run.
  assert.match(MAIN, /const needs = mcpNeeds\(state\);\n\s+sharedNeeds\.set\('mcp', key, needs\);\n\s+attention\.notice\('mcp', JSON\.stringify\(needs\)\);/);
  assert.match(MAIN, /const state = rulesState\(installedToolIds\);\n\s+const needs = rulesNeeds\(state\);\n\s+sharedNeeds\.set\('rules', rulesKey\(installedToolIds\), needs\);\n\s+attention\.notice\('rules', JSON\.stringify\(needs\)\);/);
  assert.match(MAIN, /const state = skillsState\(installedToolIds\);\n\s+const needs = skillsNeeds\(state\);\n\s+sharedNeeds\.set\('skills', skillsKey\(installedToolIds\), needs\);\n\s+attention\.notice\('skills', JSON\.stringify\(needs\)\);/);
  // The run itself only remembers what it found, so it never starts a second run.
  const extras = block('async function statusExtras(');
  for (const name of ['mcp', 'rules', 'skills']) assert.match(extras, new RegExp(`attention\\.remember\\('${name}', JSON\\.stringify\\(`), `the run remembers ${name} under the name its page notices it by`);
  assert.doesNotMatch(extras, /attention\.notice\(/, 'a run that found a change starts no second run');
  // A sync keeps its own result for the next run, so no dry run is needed to count it.
  assert.match(block('function runRulesSync('), /sharedNeeds\.set\('rules', rulesKey\(installedToolIds\), rulesNeeds\(stateAfterSync\(lastRulesSync\)\)\);\n\s+attention\.notice\('rules-sync', syncOutcome\(lastRulesSync\)\);\n\s+return lastRulesSync;/);
  assert.match(block('function runSkillsSync('), /sharedNeeds\.set\('skills', skillsKey\(installedToolIds\), skillsNeeds\(stateAfterSync\(lastSkillsSync\)\)\);[^]*attention\.notice\('skills-sync', syncOutcome\(lastSkillsSync\)\);\n\s+return lastSkillsSync;/);
});

test('the checks read the registry without blocking the main process', () => {
  assert.match(block('async function runDoctorChecks('), /return runChecksWithoutBlocking\(\{ accounts: registry\(\)\.accounts, loginStateOf: \(account\) => cachedLoginState\(account\), settings: loadSettings\(\), extra: t3HealthInputs\(\) \}\);/);
  assert.doesNotMatch(block('async function runDoctorChecks('), /detectInstalled|runChecks\(/, 'the old blocking pass is gone from it');
});

test('the tray hover, the Usage Monitor and the tray icon all take the same answer, drawn at the same moment', () => {
  assert.match(block('function trayInputs('), /const facts = trayFactsNow\(\);\n\s+return \{ \.\.\.facts, status: statusNow\(facts\) \};/);
  const redraw = block('function refreshTray(');
  // assert.match(redraw, /const inputs = trayInputs\(\);\n\s+tray\.setContextMenu\(buildTrayMenu\(inputs\)\);\n\s+setTrayIcon\(inputs\.status\);\n\s+attention\.drawn\(inputs\.status\);/);
  // The window is handed the very answer the tray was drawn from before it is noted as drawn.
  assert.match(redraw, /const inputs = trayInputs\(\);\n\s+tray\.setContextMenu\(buildTrayMenu\(inputs\)\);\n\s+setTrayIcon\(inputs\.status\);\n\s+if \(win && !win\.isDestroyed\(\)\) win\.webContents\.send\('sb:statusChanged', inputs\.status\);\n\s+attention\.drawn\(inputs\.status\);/);
  assert.match(redraw, /trayTooltip\(inputs\)/);
  const flyout = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:trayFlyoutState'"));
  assert.match(flyout.slice(0, 400), /const inputs = trayInputs\(\);/);
  // assert.match(flyout, /\.\.\.trayFlyoutModel\(\{ \.\.\.inputs, accounts, quotas, signedIn, notes, thresholds: s\.thresholds \}\),/, 'the Usage Monitor model carries the same inputs, its status sentence with them, and the warning levels its meter colours come from');
  assert.match(flyout, /\.\.\.trayFlyoutModel\(\{ \.\.\.inputs, accounts, quotas, signedIn, notes, thresholds: s\.thresholds \}\),/, 'the Usage Monitor model carries the same inputs, its status sentence with them, and the warning levels, which it is still handed though no colour reads them');
  assert.match(block('function refresh('), /win\.webContents\.send\('sb:refresh'\)[^]*flyoutWin\.webContents\.send\('sb:refresh'\)/, 'the window and the Usage Monitor redraw with the tray');
});

test('at start-up the tray icon is drawn from the first answer and remembered as drawn', () => {
  assert.match(MAIN, /const startupTray = trayInputs\(\);\n\s+trayIconShown = trayIconFile\(startupTray\.status\);\n\s+tray = new Tray\(trayIconImage\(trayIconShown\)\);\n\s+attention\.drawn\(startupTray\.status\);/);
});

test('the checks also run on a timer, at most five minutes old, sharing a run the window caused', () => {
  // assert.match(MAIN, /const checksForTray = \(\) => \{ attention\.recent\(DOCTOR_REUSE_MS\)\.catch\(\(\) => \{\}\); \};\n\s+setTimeout\(checksForTray, 25 \* 1000\);\n\s+setInterval\(checksForTray, 5 \* 60 \* 1000\);/);
  // One pass, after the usage watch, never two at once (core/attention.js passOneAtATime).
  assert.match(MAIN, /const trayPass = passOneAtATime\(\[\n\s+\(\) => runQuotaWatch\(\),\n\s+\(\) => attention\.recent\(DOCTOR_REUSE_MS\),\n\s+\(\) => startup\.fresh\(\{ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS \}\),\n\s+\]\);\n\s+setTimeout\(trayPass, 20 \* 1000\);\n\s+setInterval\(trayPass, TRAY_PASS_MS\);/);
});

test('the checks run again after a sign-in lands, wherever it is noticed', () => {
  assert.match(MAIN, /trayFacts\.signedIn = signedIn;\n\s+attention\.noticeSignIns\(signedIn\);/, 'the Accounts page reading');
  assert.match(MAIN, /trayFacts\.signedIn = Object\.fromEntries\(reg\.accounts\.map\(\(a\) => \[a\.id, loginStates\[a\.id\]\?\.signedIn \?\? null\]\)\);\n\s+attention\.noticeSignIns\(trayFacts\.signedIn\);/, 'the five-minute usage pass');
});

test('the checks run again when an account is added, removed or renamed', () => {
  assert.match(block('function refresh('), /attention\.noticeAccounts\(accountSignature\(\)\);/);
});

test('the checks run again when the settings file changes what they read, from the window or a terminal', () => {
  // assert.match(MAIN, /attention\.noticeSettings\(loadSettings\(\)\);\n\s+settingsWatcher = createSettingsWatcher\(\{ file: settingsFile\(\), onChange: \(\) => \{ applyGatewaySettings\(\); watchMode\.noticeFileChange\(\); attention\.noticeSettings\(loadSettings\(\)\); \} \}\);/);
  // A change from a terminal also stops the window sharing a drawing begun before it.
  assert.match(MAIN, /attention\.noticeSettings\(loadSettings\(\)\);\n\s+settingsWatcher = createSettingsWatcher\(\{ file: settingsFile\(\), onChange: \(\) => \{ stateDrawings\.drop\(\); applyGatewaySettings\(\); watchMode\.noticeFileChange\(\); attention\.noticeSettings\(loadSettings\(\)\); \} \}\);/);
});

test('the checks run again when lending finishes starting, and when the window is shown', () => {
  assert.match(MAIN, /gatewayServer\.start\(\)\.catch\(\(err\) => \{\n\s+console\.error\('gateway startup error', err\);\n\s+\}\)\.finally\(\(\) => \{ attention\.recheckSoon\(\); \}\);/);
  // assert.match(MAIN, /win\.on\('show', \(\) => \{ attention\.recheckSoon\(\); \}\);/);
  // assert.match(MAIN, /win\.on\('show', \(\) => \{ attention\.recent\(DOCTOR_REUSE_MS\)\.catch\(\(\) => \{\}\); \}\);/, 'an answer under a minute old, shared with the page\'s own ask');
  assert.match(MAIN, /win\.on\('show', \(\) => \{ attention\.whenShown\(\)\.catch\(\(\) => \{\}\); \}\);/, 'an answer under a minute old, shared with the page\'s own ask');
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
  // assert.match(MAIN, /ipcMain\.handle\('sb:attention', async \(\) => \{\n\s+await doctorRuns\.recent\(DOCTOR_REUSE_MS\);\n\s+return statusNow\(\);\n\}\);/);
  assert.match(MAIN, /ipcMain\.handle\('sb:attention', async \(\) => \{\n\s+await doctorRuns\.whenShown\(\);\n\s+return statusNow\(\);\n\}\);/);
  assert.match(MAIN, /ipcMain\.handle\('sb:status', \(\) => statusNow\(\)\);/);
  assert.match(MAIN, /const environments = currentT3Status\(\)\.map\(\(e\) => \(\{ \.\.\.e, view: environmentStateView\(e\) \}\)\);/);
});

test('each account\'s badge reaches the window with its colour from core', () => {
  assert.match(MAIN, /p\.badges = Object\.fromEntries\(accounts\.filter\(\(a\) => a\.provider === p\.id\)\n\s+\.map\(\(a\) => \[a\.id, accountBadge\(\{ current: a\.id === p\.activeAccountId, out: \(p\.outIds \?\? \[\]\)\.includes\(a\.id\), nearlyOut: \(p\.nearlyOutIds \?\? \[\]\)\.includes\(a\.id\) \}\)\]\)/);
  assert.match(MAIN, /events: \(status\.events \?\? \[\]\)\.map\(\(ev\) => \(\{ \.\.\.ev, \.\.\.gatewayRecordFacts\(ev\) \}\)\)/, 'each request carries its result tone');
});

test('the window draws the answer the tray was redrawn from, over the bridge', () => {
  const preload = withoutComments(fs.readFileSync(path.join(root, 'src', 'preload.cjs'), 'utf8'));
  assert.match(preload, /onStatus: \(cb\) => ipcRenderer\.on\('sb:statusChanged', \(_e, status\) => cb\(status\)\),/);
  const page = pageWithoutComments(pageText('window'));
  assert.match(page, /\nif \(sb\.onStatus\) sb\.onStatus\(\(r\) => drawStatus\(r\)\);\n/);
});
