import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';

// The panel state is written through dataDir(), so this suite points it at its own
// throwaway folder even when it is run on its own.
const appData = tempDir('sb-getting-started-');
process.env.APPDATA = appData;

const { applyListAnswer, gettingStartedView, listQuestion, panelAtStart, panelMayShow, readGettingStarted, startMarks, writeGettingStarted, cleanGettingStarted } = await import('../core/getting-started.js');
const settingsModule = await import('../core/settings.js');
const { loadSettings, saveSettings } = settingsModule;
const { windowAtStart } = await import('../core/startup.js');

// A sample address built from parts, so no literal address sits in the source.
const EMAIL = ['you', 'example.com'].join('@');
const signedIn = (extra = {}) => ({ signedIn: true, level: 'ok', detail: 'Signed in', ...extra });
const acct = (id, provider, login = signedIn(), label = id) => ({ id, provider, label, home: `/accounts/${id}`, login });
const lane = (id, harness, accountId, billing = 'subscription') => ({ id, harness, accountId, billing });
const BOTH = new Set(['claude', 'codex']);
const START_OFF = { supported: true, on: false, disabledByWindows: false };
const START_ON = { supported: true, on: true, disabledByWindows: false };
// The new person the plan pictures: one Claude Code and one Codex account, both signed in,
// "Do nothing", and Start with Windows off.
const NEW_PERSON = {
  installed: BOTH,
  accounts: [acct('c1', 'claude', signedIn({ email: EMAIL, plan: 'Pro' }), 'Main'), acct('x1', 'codex', signedIn(), 'Main')],
  mode: 'off',
  lanes: [],
  thresholds: { session: 80, week: 85 },
  startWithWindows: START_OFF,
};
const step = (view, id) => view.steps.find((s) => s.id === id);

test('a new person with one Claude Code and one Codex account sees the panel in full, worded as the plan has it', () => {
  const view = gettingStartedView(NEW_PERSON);
  assert.equal(view.show, 'full');
  assert.equal(view.countText, '1 of 3 done');
  assert.deepEqual(view.steps.map((s) => [s.title, s.done]), [
    ['1. Your sign-ins', true],
    ['2. Add a second account', false],
    ['3. Choose what happens when an account runs out', false],
    ['4. Keep Switchboard running', false],
  ]);
  assert.equal(step(view, 'signins').line, `Found and signed in: Claude Code (${EMAIL}, Pro plan) and Codex.`);
  assert.equal(step(view, 'second').optional, true);
  assert.equal(step(view, 'second').line, 'Switchboard switches between accounts of the same tool, so switching needs two.');
  assert.deepEqual(step(view, 'second').add.map((a) => a.label), ['+ Claude Code', '+ Codex']);
  assert.deepEqual(step(view, 'runout').choices.map((c) => [c.label, c.on]), [['Do nothing', true], ['Tell me', false], ['Switch automatically', false]]);
  assert.equal(step(view, 'runout').line, 'You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at 80% of the five-hour limit and 85% of the weekly limit.');
  assert.equal(step(view, 'start').line, 'Start it with Windows so usage and alerts are there after a restart.');
  assert.deepEqual(step(view, 'start').switch, { label: 'Start with Windows', on: false, disabled: false });
});

test('with no AI tool installed, step 1 says so and points at Tools', () => {
  const view = gettingStartedView({ ...NEW_PERSON, installed: new Set(), accounts: [] });
  const s = step(view, 'signins');
  assert.equal(s.done, false);
  assert.equal(s.line, 'No AI tool found. Install Claude Code or Codex first.');
  assert.deepEqual(s.link, { label: 'Open Tools', tab: 'providers' });
  assert.deepEqual(step(view, 'second').add, [], 'no add buttons for tools that are not installed');
  assert.equal(step(view, 'runout').line, 'No account is set up yet, so there is nothing to switch between.');
  assert.equal(view.countText, '0 of 3 done');
});

test('an installed tool with no account is not called signed in', () => {
  const view = gettingStartedView({ ...NEW_PERSON, installed: new Set(['codex']), accounts: [] });
  const s = step(view, 'signins');
  assert.equal(s.done, false);
  assert.equal(s.line, 'Codex is installed, but no account is set up yet. Add one with the buttons in step 2.');
  assert.deepEqual(step(view, 'second').add.map((a) => a.id), ['codex'], 'only installed tools get a button');
  const blind = gettingStartedView({ ...NEW_PERSON, installed: new Set(['gemini']), accounts: [] });
  assert.equal(step(blind, 'signins').line, 'Gemini CLI is installed, but no account is set up yet. Add one with Add account in the list below.', 'a tool step 2 cannot add is sent to the list on the page');
  assert.deepEqual(step(blind, 'second').add, [], 'a tool with no usage reading cannot switch, so step 2 offers no button for it');
});

test('an account that is signed out, or whose sign-in could not be read, leaves step 1 unticked and says which', () => {
  const out = gettingStartedView({ ...NEW_PERSON, accounts: [NEW_PERSON.accounts[0], acct('x1', 'codex', { signedIn: false, level: 'warn', detail: 'Not signed in' })] });
  assert.equal(step(out, 'signins').done, false);
  assert.equal(step(out, 'signins').line, `Signed in: Claude Code (${EMAIL}, Pro plan). Codex is not signed in yet. Use Sign in on its card below.`);
  const unknown = gettingStartedView({ ...NEW_PERSON, accounts: [acct('c1', 'claude', { signedIn: null, level: 'info', detail: 'Sign-in status unavailable' }), NEW_PERSON.accounts[1]] });
  assert.equal(step(unknown, 'signins').done, false, 'unread is not counted as signed in');
  assert.equal(step(unknown, 'signins').line, 'Signed in: Codex. Switchboard could not check whether Claude Code is signed in.');
  const none = gettingStartedView({ ...NEW_PERSON, accounts: [acct('c1', 'claude', { signedIn: false }), acct('x1', 'codex', { signedIn: false })] });
  assert.equal(step(none, 'signins').line, 'Claude Code and Codex are not signed in yet. Use Sign in on their cards below.');
});

test('a tool with two accounts is named by count, and a signed-out one of them by its own name', () => {
  const two = [acct('x1', 'codex', signedIn(), 'Main'), acct('x2', 'codex', signedIn(), 'Work')];
  const all = gettingStartedView({ ...NEW_PERSON, accounts: [NEW_PERSON.accounts[0], ...two] });
  assert.equal(step(all, 'signins').line, `Found and signed in: Claude Code (${EMAIL}, Pro plan) and Codex (2 accounts).`);
  assert.equal(step(all, 'second').done, true, 'step 2 ticks once a tool that can switch has two accounts');
  assert.equal(all.countText, '1 of 3 done', 'step 2 is optional and never counted');
  const one = gettingStartedView({ ...NEW_PERSON, accounts: [two[0], { ...two[1], login: { signedIn: false } }] });
  assert.equal(step(one, 'signins').line, 'Signed in: Main (Codex). Work (Codex) is not signed in yet. Use Sign in on its card below.');
});

test('step 3 ticks on Tell me and Switch automatically, never on Do nothing', () => {
  assert.equal(step(gettingStartedView({ ...NEW_PERSON, mode: 'off' }), 'runout').done, false);
  assert.equal(step(gettingStartedView({ ...NEW_PERSON, mode: 'notify' }), 'runout').done, true);
  assert.equal(step(gettingStartedView({ ...NEW_PERSON, mode: 'auto' }), 'runout').done, true);
  const levels = gettingStartedView({ ...NEW_PERSON, thresholds: { session: 70, week: 90 } });
  assert.match(step(levels, 'runout').line, /warns you at 70% of the five-hour limit and 90% of the weekly limit\.$/, 'the real warning levels are named');
  const two = gettingStartedView({ ...NEW_PERSON, mode: 'notify', accounts: [...NEW_PERSON.accounts, acct('c2', 'claude')] });
  assert.equal(step(two, 'runout').line, 'A Windows notification names the next account with room. Click it to switch.', 'with something to switch to, the line is the chosen choice\'s own');
});

test('Switch automatically with two Codex accounts off the switching list asks once to put both on it', () => {
  const codex = [acct('x1', 'codex'), acct('x2', 'codex')];
  const base = { ...NEW_PERSON, mode: 'auto', accounts: [NEW_PERSON.accounts[0], ...codex] };
  const s = step(gettingStartedView(base), 'runout');
  assert.deepEqual(s.question, { toolId: 'codex', text: 'Put both Codex accounts on the switching list? Codex only switches by itself from that list.', accountIds: ['x1', 'x2'] });
  assert.equal(s.line, null, 'the question takes the line\'s place');
  assert.equal(step(gettingStartedView({ ...base, mode: 'notify' }), 'runout').question, null, 'only on Switch automatically');
  assert.equal(step(gettingStartedView({ ...base, saved: { listAnswered: ['codex'] } }), 'runout').question, null, 'asked once: an answer either way is kept');
  assert.equal(step(gettingStartedView({ ...base, lanes: [lane('l1', 'codex', 'x1'), lane('l2', 'codex', 'x2')] }), 'runout').question, null, 'nothing to ask when both are on the list');
  const partial = listQuestion({ mode: 'auto', accounts: base.accounts, lanes: [lane('l1', 'codex', 'x1')], installed: BOTH });
  assert.deepEqual(partial, { toolId: 'codex', text: 'Put your other Codex account on the switching list? Codex only switches by itself from that list.', accountIds: ['x2'] });
  const metered = listQuestion({ mode: 'auto', accounts: base.accounts, lanes: [lane('l1', 'codex', 'x1', 'metered')], installed: BOTH });
  assert.deepEqual(metered.accountIds, ['x1', 'x2'], 'a pay-per-use row does not count as being on the list for the plan');
  assert.equal(listQuestion({ mode: 'auto', accounts: [acct('c1', 'claude'), acct('c2', 'claude')], installed: BOTH }), null, 'Claude Code switches on its own readings, so it is never asked about');
  assert.equal(listQuestion({ mode: 'auto', accounts: codex, installed: new Set(['claude']) }), null, 'a tool that is not installed is not asked about');
});

test('step 4 ticks when the start-up entry is on, and says so when it cannot be read or Windows switched it off', () => {
  assert.equal(step(gettingStartedView({ ...NEW_PERSON, startWithWindows: START_ON }), 'start').done, true);
  const unknown = step(gettingStartedView({ ...NEW_PERSON, startWithWindows: { supported: true, on: null } }), 'start');
  assert.equal(unknown.done, false, 'unknown is not on');
  assert.equal(unknown.note, 'Switchboard could not read whether it starts with Windows.');
  const off = step(gettingStartedView({ ...NEW_PERSON, startWithWindows: { supported: true, on: false, disabledByWindows: true } }), 'start');
  assert.equal(off.note, 'Windows has it switched off under Startup apps. Turning it on here turns it back on.');
  const away = gettingStartedView({ ...NEW_PERSON, startWithWindows: { supported: false, on: false } });
  assert.equal(step(away, 'start').switch.disabled, true);
  assert.equal(away.countText, '1 of 2 done', 'a step that cannot be done here is not counted');
});

test('the panel shrinks to one line when steps 1, 3 and 4 are ticked, and stays hidden once hidden', () => {
  const done = { ...NEW_PERSON, mode: 'notify', startWithWindows: START_ON };
  const view = gettingStartedView(done);
  assert.equal(view.countText, '3 of 3 done');
  assert.equal(view.show, 'line');
  assert.equal(gettingStartedView({ ...done, saved: { panel: 'hidden' } }).show, 'hidden', 'Got it hides it');
  assert.equal(gettingStartedView({ ...NEW_PERSON, saved: { panel: 'hidden' } }).show, 'hidden', 'Hide works before anything is ticked');
  assert.equal(gettingStartedView({ ...done, saved: { panel: 'open' } }).show, 'full', 'brought back with the ? button it shows in full, to be read again');
  assert.equal(gettingStartedView({ ...done, mode: 'off' }).show, 'full', 'one step unticked keeps it in full');
});

test('Switch automatically keeps the panel open with the switching list question until it is answered, whatever is ticked', () => {
  const asking = { ...NEW_PERSON, mode: 'auto', startWithWindows: START_ON, accounts: [NEW_PERSON.accounts[0], acct('x1', 'codex'), acct('x2', 'codex')] };
  const view = gettingStartedView(asking);
  assert.equal(view.countText, '3 of 3 done', 'every counted step is ticked');
  assert.equal(view.show, 'full', 'yet the panel stays in full, because the one-line form has no room for the question');
  assert.ok(step(view, 'runout').question, 'and the question is there to answer');
  assert.equal(gettingStartedView({ ...asking, saved: { listAnswered: ['codex'] } }).show, 'line', 'once answered, it shrinks as usual');
  assert.equal(gettingStartedView({ ...asking, saved: { panel: 'hidden' } }).show, 'hidden', 'a panel the person hid stays hidden');
});

test('Yes puts every account the question names on the switching list with an id each, and either answer is kept', () => {
  const accounts = [NEW_PERSON.accounts[0], acct('x1', 'codex'), acct('x2', 'codex')];
  const settings = { ...loadSettings(path.join(tempDir('sb-getting-started-'), 'settings.json')), quotaWatch: 'auto', lanes: [] };
  const yes = applyListAnswer({ settings, accounts, installed: BOTH, toolId: 'codex', yes: true, now: 1000 });
  assert.equal(yes.ok, true);
  assert.equal(yes.added, 2);
  assert.deepEqual(yes.settings.lanes.map((l) => [l.accountId, l.billing]), [['x1', 'subscription'], ['x2', 'subscription']]);
  const ids = yes.settings.lanes.map((l) => l.id);
  assert.notEqual(ids[0], ids[1], 'two rows added in the same millisecond still have ids of their own');
  assert.deepEqual(yes.settings.gettingStarted.listAnswered, ['codex'], 'the answer is kept, so the question is asked once');
  assert.equal(listQuestion({ mode: 'auto', accounts, lanes: yes.settings.lanes, installed: BOTH, answered: [] }), null, 'nothing left to ask');
  const no = applyListAnswer({ settings, accounts, installed: BOTH, toolId: 'codex', yes: false });
  assert.deepEqual([no.ok, no.added, no.settings.lanes.length], [true, 0, 0]);
  assert.deepEqual(no.settings.gettingStarted.listAnswered, ['codex']);
  assert.deepEqual(applyListAnswer({ settings: yes.settings, accounts, installed: BOTH, toolId: 'codex', yes: true }), { ok: false, error: 'That question no longer applies.' }, 'answered once, a second Yes adds nothing');
  assert.equal(applyListAnswer({ settings, accounts, installed: BOTH, toolId: 'claude', yes: true }).ok, false, 'only the tool the question names');
  assert.equal(settings.lanes.length, 0, 'the settings handed in are not changed');
});

test('the marks a start saves come as one change, and nothing when there is nothing to mark', () => {
  assert.equal(startMarks({}, {}), null);
  assert.deepEqual(startMarks({}, { markFirstStart: true }), { firstStartDone: true });
  assert.deepEqual(startMarks({ gettingStarted: { panel: 'auto', listAnswered: ['codex'] } }, { markFirstStart: true, markNoticeShown: true, panel: 'hidden' }), {
    firstStartDone: true,
    stillRunningNoticeShown: true,
    gettingStarted: { panel: 'hidden', listAnswered: ['codex'] },
  }, 'the panel keeps the answers it already holds');
  // What a real start decides, end to end: an existing computer on its first start of this version.
  const at = windowAtStart({ starter: 'windows', firstStartDone: false, setUpBefore: true });
  assert.deepEqual(startMarks({}, { ...at, panel: panelAtStart({ firstStartDone: false, setUpBefore: true }) }), {
    firstStartDone: true,
    stillRunningNoticeShown: true,
    gettingStarted: { panel: 'hidden', listAnswered: [] },
  });
});

test('only a panel that can show needs a fresh reading of the start-up entry', () => {
  assert.equal(panelMayShow({ panel: 'auto' }), true);
  assert.equal(panelMayShow({ panel: 'open' }), true);
  assert.equal(panelMayShow(undefined), true, 'never touched');
  assert.equal(panelMayShow({ panel: 'hidden' }), false);
});

test('a computer set up before this version starts with the panel hidden, a new one with it showing', () => {
  assert.equal(panelAtStart({ firstStartDone: false, setUpBefore: false }), null, 'a new install keeps the panel');
  assert.equal(panelAtStart({ firstStartDone: false, setUpBefore: true }), 'hidden', 'an existing computer, first start of this version');
  assert.equal(panelAtStart({ firstStartDone: true, setUpBefore: true }), null, 'decided once: later starts leave what the person chose');
  // The same people the first-start window is kept from.
  for (const firstStartDone of [false, true]) {
    for (const setUpBefore of [false, true]) {
      const at = windowAtStart({ firstStartDone, setUpBefore });
      assert.equal(panelAtStart({ firstStartDone, setUpBefore }) === 'hidden', at.markFirstStart && !at.firstStart);
    }
  }
});

test('what the person did with the panel is saved under its own key and survives a restart', () => {
  const file = path.join(tempDir('sb-getting-started-'), 'settings.json');
  saveSettings({ ...loadSettings(file), quotaWatch: 'notify', theme: 'dark' }, file);
  assert.deepEqual(readGettingStarted({ file }), { panel: 'auto', listAnswered: [] }, 'a computer that never touched it');
  // Each write answers with the state it saved: the window's Hide, Got it and ? button
  // report the panel from it (core/app-actions.js, gettingStartedFromWindow).
  assert.deepEqual(writeGettingStarted({ panel: 'hidden' }, { file }), { panel: 'hidden', listAnswered: [] });
  assert.deepEqual(writeGettingStarted({ listAnswered: 'codex' }, { file }), { panel: 'hidden', listAnswered: ['codex'] });
  assert.deepEqual(writeGettingStarted({ listAnswered: 'codex' }, { file }), { panel: 'hidden', listAnswered: ['codex'] }, 'a tool answered twice is kept once');
  assert.deepEqual(readGettingStarted({ file }), { panel: 'hidden', listAnswered: ['codex'] });
  writeGettingStarted({ panel: 'open' }, { file });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw.gettingStarted, { panel: 'open', listAnswered: ['codex'] });
  assert.equal(raw.quotaWatch, 'notify', 'nothing else in the file is touched');
  assert.equal(raw.theme, 'dark');
  assert.throws(() => writeGettingStarted({ panel: 'sideways' }, { file }), /unknown panel state/);
  assert.throws(() => writeGettingStarted({ panel: null }, { file }), /unknown panel state/);
  assert.throws(() => writeGettingStarted({ listAnswered: 'nothing' }, { file }), /unknown tool/);
  assert.equal(readGettingStarted({ file }).panel, 'open', 'a refused value changes nothing');
});

test('a damaged saved value reads as never touched', () => {
  const file = path.join(tempDir('sb-getting-started-'), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ gettingStarted: 'yes' }));
  assert.deepEqual(loadSettings(file).gettingStarted, { panel: 'auto', listAnswered: [] });
  assert.deepEqual(cleanGettingStarted({ panel: 'gone', listAnswered: ['codex', 'codex', 7, 'nothing'] }), { panel: 'auto', listAnswered: ['codex'] });
});

test('a settings file that cannot be written costs only the mark: nothing is thrown, and it is said once', () => {
  const { saveSettingsOrSay } = settingsModule;
  // A file whose folder is really a file cannot be written on any system.
  const blocker = path.join(tempDir('sb-getting-started-'), 'not-a-folder');
  fs.writeFileSync(blocker, '');
  const file = path.join(blocker, 'settings.json');
  const said = [];
  const log = (m) => said.push(m);
  assert.equal(saveSettingsOrSay({ firstStartDone: true }, 'the first-start marks', { file, log }), false);
  assert.equal(saveSettingsOrSay({ firstStartDone: true }, 'the first-start marks', { file, log }), false);
  assert.equal(said.length, 1, 'said once, not at every start or close');
  assert.match(said[0], /^Switchboard could not save the first-start marks to its settings file: /);
  const ok = path.join(tempDir('sb-getting-started-'), 'settings.json');
  assert.equal(saveSettingsOrSay({ ...loadSettings(ok), firstStartDone: true }, 'the first-start marks', { file: ok, log }), true);
  assert.equal(loadSettings(ok).firstStartDone, true);
});
