import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';

// Settings and the alert record are written through dataDir(), so this suite points it at
// its own throwaway folder even when it is run on its own.
const appData = tempDir('sb-everyday-');
process.env.APPDATA = appData;

const { RUN_OUT_CHOICES, readWatchMode, writeWatchMode, runOutView } = await import('../core/everyday.js');
const { loadSettings, saveSettings } = await import('../core/settings.js');
const { loadAlertMemory, saveAlertMemory } = await import('../core/hooks.js');
const { WATCH_MODES, trayModel, trayFlyoutModel } = await import('../core/tray.js');

const acct = (id, provider, label = id) => ({ id, provider, label, home: `/accounts/${id}` });
const lane = (id, harness, accountId, billing = 'subscription') => ({ id, harness, accountId, billing, provider: harness === 'claude' ? 'anthropic' : 'openai' });
const choice = (view, id) => view.choices.find((c) => c.id === id);

test('the setting is read and written through one function, under the key every version used', () => {
  const file = path.join(tempDir('sb-everyday-'), 'settings.json');
  const alertFile = path.join(path.dirname(file), 'alerts.json');
  saveSettings({ ...loadSettings(file), theme: 'dark', lanes: [lane('l1', 'claude', 'a')] }, file);
  saveAlertMemory('tray', { thresholds: { x: 1 }, notices: { claude: 'said' } }, alertFile);
  assert.equal(readWatchMode({ file }), 'off', 'a computer that never chose reads Do nothing');
  assert.equal(writeWatchMode('auto', { file, alertFile }), 'auto');
  assert.equal(readWatchMode({ file }), 'auto');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(raw.quotaWatch, 'auto', 'stored as quotaWatch: auto, as before');
  assert.equal(raw.theme, 'dark', 'nothing else in the file is touched');
  assert.equal(raw.lanes.length, 1);
  const told = loadAlertMemory(alertFile).tray;
  assert.deepEqual(told.notices, {}, 'choosing again is asking to be told again');
  assert.deepEqual(told.thresholds, { x: 1 }, 'threshold alerts keep their record');
  assert.throws(() => writeWatchMode('sometimes', { file, alertFile }), /unknown choice/);
  assert.equal(readWatchMode({ file }), 'auto', 'a refused value leaves the setting alone');
});

test('the tray menu and the Usage Monitor name the three choices with the window\'s words', () => {
  assert.deepEqual(WATCH_MODES, RUN_OUT_CHOICES.map((c) => [c.id, c.label]));
  assert.deepEqual(RUN_OUT_CHOICES.map((c) => c.label), ['Do nothing', 'Tell me', 'Switch automatically']);
  const watchRow = trayModel({ providers: [], accounts: [], watchMode: 'notify' }).find((r) => r.kind === 'watch');
  assert.equal(watchRow.label, 'When an account runs out: Tell me');
  assert.equal(trayFlyoutModel({ watchMode: 'auto' }).watchMode.label, 'Switch automatically');
});

test('one account per tool: nothing to switch to yet, and Codex is said to wait for the switching list', () => {
  // The person in the Settings picture: one Claude Code account and one Codex account.
  const view = runOutView({ mode: 'off', accounts: [acct('c1', 'claude'), acct('x1', 'codex')], lanes: [], installed: new Set(['claude', 'codex']) });
  assert.equal(view.mode, 'off');
  assert.deepEqual(view.choices.map((c) => [c.id, c.on]), [['off', true], ['notify', false], ['auto', false]]);
  assert.equal(choice(view, 'off').line, 'You choose the account yourself on the Accounts tab.');
  assert.equal(choice(view, 'notify').line, 'A Windows notification names the next account with room. Click it to switch.');
  assert.equal(choice(view, 'auto').line, 'Switchboard picks the account for new terminals: the one with room whose week resets soonest. Codex switches once its accounts are on the switching list.');
  assert.equal(view.note, 'You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at the levels below.');
  assert.deepEqual(view.toolLines, { claude: null, codex: null }, 'one account has nothing to add under its heading');
});

test('what Switch automatically cannot do is worded from the tools really here', () => {
  const claudeOnly = runOutView({ accounts: [acct('c1', 'claude'), acct('c2', 'claude')] });
  assert.match(choice(claudeOnly, 'auto').line, /resets soonest\. Terminals already open keep their account\.$/, 'nothing it cannot do, so it says what it leaves alone');
  const codexListed = runOutView({ accounts: [acct('c1', 'claude'), acct('x1', 'codex')], lanes: [lane('l1', 'codex', 'x1')] });
  assert.doesNotMatch(choice(codexListed, 'auto').line, /Codex/, 'Codex on the switching list is switched, so it is not named');
  const blind = runOutView({ accounts: [acct('g1', 'gemini'), acct('q1', 'qwen'), acct('c1', 'claude')] });
  assert.match(choice(blind, 'auto').line, /Gemini CLI and Qwen Code report no usage, so their plan accounts are not switched\.$/);
  const oneBlind = runOutView({ accounts: [acct('g1', 'gemini')] });
  assert.match(choice(oneBlind, 'auto').line, /Gemini CLI reports no usage, so its plan accounts are not switched\.$/);
  const notInstalled = runOutView({ accounts: [acct('c1', 'claude'), acct('x1', 'codex')], installed: new Set(['claude']) });
  assert.doesNotMatch(choice(notInstalled, 'auto').line, /Codex/, 'a tool that is not installed is not talked about');
});

test('the note under the choices covers no accounts, one each, and tools the switching list picks for', () => {
  assert.equal(runOutView({ accounts: [] }).note, 'No accounts are set up yet, so there is nothing to switch between. Add one on the Accounts tab.');
  const two = [acct('c1', 'claude'), acct('c2', 'claude'), acct('x1', 'codex'), acct('x2', 'codex')];
  assert.equal(runOutView({ mode: 'off', accounts: two }).note, null, 'more than one account and Do nothing: the choice says it all');
  assert.equal(runOutView({ mode: 'auto', accounts: two }).note, null, 'no switching list: Use for new terminals is still offered, so there is nothing to warn of');
  assert.equal(runOutView({ mode: 'auto', accounts: two, lanes: [lane('l1', 'claude', 'c1')] }).note,
    'Claude Code is on the switching list, so Switchboard picks its account and Use for new terminals is not offered.');
  assert.equal(runOutView({ mode: 'auto', accounts: two, lanes: [lane('l1', 'claude', 'c1'), lane('l2', 'codex', 'x1')] }).note,
    'Claude Code and Codex are on the switching list, so Switchboard picks their accounts and Use for new terminals is not offered.');
  assert.equal(runOutView({ mode: 'notify', accounts: two, lanes: [lane('l1', 'claude', 'c1')] }).note, null, 'on Tell me a person still chooses');
});

test('the line under each tool heading on Accounts says what the setting does for that tool', () => {
  const accounts = [acct('c1', 'claude'), acct('c2', 'claude'), acct('x1', 'codex'), acct('x2', 'codex'), acct('g1', 'gemini'), acct('g2', 'gemini')];
  const auto = runOutView({ mode: 'auto', accounts });
  assert.equal(auto.toolLines.codex, 'Codex only switches by itself from the switching list.');
  assert.equal(auto.toolLines.claude, 'When this account runs out, Switchboard moves new terminals to an account with room.');
  assert.equal(auto.toolLines.gemini, 'Gemini CLI reports no usage, so Switchboard does not switch its plan accounts.');
  const listed = runOutView({ mode: 'auto', accounts, lanes: [lane('l1', 'claude', 'c1'), lane('l2', 'codex', 'x1')] });
  assert.equal(listed.toolLines.claude, null, 'the heading already says how the switching list picks');
  assert.equal(listed.toolLines.codex, null);
  const notify = runOutView({ mode: 'notify', accounts, lanes: [lane('l2', 'codex', 'x1')] });
  assert.equal(notify.toolLines.claude, 'When this account runs out, a Windows notification names an account with room.');
  assert.equal(notify.toolLines.codex, 'When this account runs out, a Windows notification names the next ready account on the switching list.');
  assert.equal(runOutView({ mode: 'notify', accounts }).toolLines.codex, 'Switchboard only names a next Codex account from the switching list.');
  const off = runOutView({ mode: 'off', accounts });
  assert.deepEqual(Object.values(off.toolLines), [null, null, null], 'Do nothing adds nothing under any heading');
});

test('a stored value the program does not know reads as Do nothing', () => {
  assert.equal(runOutView({ mode: 'sometimes' }).mode, 'off');
  assert.equal(runOutView({ mode: 'sometimes' }).choices.find((c) => c.on).id, 'off');
});
