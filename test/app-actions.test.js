import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';
import { tempDir } from '../test-support/tempdir.js';
import {
  answerListQuestionFromWindow,
  everydaySettingsFor,
  gettingStartedForAccounts,
  gettingStartedFromWindow,
  installedToolIds,
  judgeStart,
  quitFromWindow,
  startWithWindowsActions,
  startupTargetFor,
  stillRunningNotifier,
  takeInstallerMarkerFile,
  tellEverydayChanged,
  watchModeActions,
} from '../core/app-actions.js';
import { readWatchMode, runOutView, writeWatchMode } from '../core/everyday.js';
import { gettingStartedView, writeGettingStarted } from '../core/getting-started.js';
import { loadSettings, saveSettings, saveSettingsOrSay, settingsFile } from '../core/settings.js';
import { HIDDEN_FLAG, INSTALLER_MARKER, STILL_RUNNING_NOTICE, readStartupEntry, repairStartupEntry, startWithWindowsNote, startupReader, windowAtStart, writeStartupEntry } from '../core/startup.js';
import { RUN_ID, fakeReg } from '../test-support/fake-registry.js';

// The tests that run a handler with the real settings writer save through dataDir(), so
// this suite points it at a throwaway folder even when it is run on its own; each of those
// tests then takes a new folder of its own.
process.env.APPDATA = tempDir('sb-app-actions-');

/**
 * What the main process does when a setting changes, the panel is answered, the window is
 * closed, the app quits or starts. The bodies live in core/app-actions.js and run here with
 * stand-ins that record what they were asked, in order. src/main.js needs Electron, so the
 * last part of this file reads it at source to check that each handler passes the real
 * things in, as test/ui-cards.test.js reads the Accounts wiring.
 */

/** A list of what was called, and a maker of stand-ins that add to it. */
function recorder() {
  const log = [];
  const fn = (name, answer) => (...args) => { log.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; };
  return { log, fn, names: () => log.map((e) => e[0]) };
}

/** A stand-in for startupReader: what was recorded, and the last reading. */
function fakeReader(initial = null) {
  let state = initial;
  const sets = [];
  const freshCalls = [];
  return {
    sets,
    freshCalls,
    set: (s) => { sets.push(s); state = s; return s; },
    last: () => state,
    fresh: async (opts) => { freshCalls.push(opts); return state; },
  };
}

const ON = { supported: true, on: true, entry: `"X:\\S.exe" ${HIDDEN_FLAG}`, disabledByWindows: false, needsRepair: false };
const OFF = { supported: true, on: false, entry: null, disabledByWindows: false, needsRepair: false };

test('the tools on this computer are the ones detect says are installed', async () => {
  const ids = await installedToolIds(async () => [{ id: 'claude', installed: true }, { id: 'codex', installed: false }, { id: 'gemini', installed: true }]);
  assert.deepEqual([...ids], ['claude', 'gemini']);
});

test('the start-up entry starts the installed app on its own, and Electron with the checkout\'s folder', () => {
  let asked = 0;
  const appPath = () => { asked += 1; return 'X:\\checkout'; };
  assert.deepEqual(startupTargetFor({ packaged: true, exePath: 'X:\\S.exe', appPath }), { exePath: 'X:\\S.exe', appArgs: [] });
  assert.equal(asked, 0, 'the installed app has no folder to pass');
  assert.deepEqual(startupTargetFor({ packaged: false, exePath: 'X:\\electron.exe', appPath }), { exePath: 'X:\\electron.exe', appArgs: ['X:\\checkout'] });
});

test('the installer\'s file is read for its age and removed, so it speaks for one start only, and only the installed app looks', () => {
  const folder = tempDir('sb-app-actions-');
  const exePath = path.join(folder, 'Switchboard.exe');
  const marker = path.join(folder, INSTALLER_MARKER);
  fs.writeFileSync(marker, '');
  const written = new Date(2026, 0, 1, 12, 0, 0);
  fs.utimesSync(marker, written, written);
  assert.equal(takeInstallerMarkerFile({ packaged: false, exePath }), null, 'a checkout has no install folder');
  assert.equal(fs.existsSync(marker), true, 'and leaves the file alone');
  assert.equal(takeInstallerMarkerFile({ packaged: true, exePath, now: () => written.getTime() + 5000 }), 5000);
  assert.equal(fs.existsSync(marker), false, 'the file is gone after it is read');
  assert.equal(takeInstallerMarkerFile({ packaged: true, exePath }), null, 'and the next start finds none');
});

test('a change to either everyday setting redraws the tray and the pages, then tells the window', () => {
  const r = recorder();
  tellEverydayChanged({ refresh: r.fn('refresh'), send: r.fn('send') });
  assert.deepEqual(r.log, [['refresh'], ['send', 'sb:everydayChanged']]);
});

function watchSetup({ saved = 'off', write } = {}) {
  const r = recorder();
  let mode = saved;
  const actions = watchModeActions({
    write: r.fn('write', write ?? ((m) => { mode = m; })),
    read: () => mode,
    changed: r.fn('changed'),
    runWatch: r.fn('runWatch'),
    refresh: r.fn('refresh'),
    showError: r.fn('showError'),
  });
  return { r, actions, setOnDisk: (m) => { mode = m; } };
}

test('choosing "When an account runs out" writes it, redraws every screen, and starts the watch unless it is Do nothing', () => {
  const { r, actions } = watchSetup();
  actions.start();
  actions.set('auto');
  assert.deepEqual(r.log, [['write', 'auto'], ['changed'], ['runWatch']]);
  r.log.length = 0;
  actions.set('off');
  assert.deepEqual(r.log, [['write', 'off'], ['changed']], 'Do nothing starts no watch');
  r.log.length = 0;
  assert.deepEqual(actions.fromWindow('notify'), { ok: true, mode: 'notify' }, 'the window is told the setting as saved');
  assert.deepEqual(r.names(), ['write', 'changed', 'runWatch']);
});

test('a choice that cannot be saved tells no screen; from the window it fails, from the tray it is shown in a box', () => {
  const { r, actions } = watchSetup({ write: () => { throw new Error('the settings file is read-only'); } });
  assert.throws(() => actions.fromWindow('auto'), /read-only/, 'the window says so itself');
  assert.deepEqual(r.names(), ['write']);
  r.log.length = 0;
  assert.doesNotThrow(() => actions.fromTray('auto'), 'a tray click never takes the app down');
  assert.deepEqual(r.log, [['write', 'auto'], ['refresh'], ['showError', 'When an account runs out', 'the settings file is read-only']], 'the menu is put back to what the file says');
  const ok = watchSetup();
  ok.actions.fromTray('notify');
  assert.deepEqual(ok.r.names(), ['write', 'changed', 'runWatch'], 'a tray choice that saves is the same as any other');
});

test('a change written by the command line is told once, and the app\'s own saves are not told twice', () => {
  const { r, actions, setOnDisk } = watchSetup({ saved: 'off' });
  actions.noticeFileChange();
  assert.deepEqual(r.log, [], 'before the start has read it, a change of the file only records the mode');
  actions.start();
  setOnDisk('auto');
  actions.noticeFileChange();
  assert.deepEqual(r.log, [['changed'], ['runWatch']], '`switchboard settings watch auto` reaches every screen and starts the watch');
  r.log.length = 0;
  actions.noticeFileChange();
  assert.deepEqual(r.log, [], 'a file change that leaves the mode as it was says nothing');
  setOnDisk('off');
  actions.noticeFileChange();
  assert.deepEqual(r.log, [['changed']], 'Do nothing starts no watch');
  r.log.length = 0;
  actions.set('notify');
  actions.noticeFileChange();
  assert.deepEqual(r.names(), ['write', 'changed', 'runWatch'], 'the file change from the app\'s own save is not told again');
});

test('a change of the file seen before the start read the mode is the one the next change is told against', () => {
  const { r, actions, setOnDisk } = watchSetup({ saved: 'off' });
  actions.noticeFileChange();
  setOnDisk('auto');
  actions.noticeFileChange();
  assert.deepEqual(r.log, [['changed'], ['runWatch']]);
});

test('the start records the mode in force, so the first change of the file is told against it', () => {
  // The first change after the start, with nothing seen before it: only the start's
  // reading can tell that the mode moved.
  const { r, actions, setOnDisk } = watchSetup({ saved: 'notify' });
  actions.start();
  setOnDisk('auto');
  actions.noticeFileChange();
  assert.deepEqual(r.log, [['changed'], ['runWatch']], 'reaches every screen and starts the watch');
  const off = watchSetup({ saved: 'notify' });
  off.actions.start();
  off.setOnDisk('off');
  off.actions.noticeFileChange();
  assert.deepEqual(off.r.log, [['changed']]);
  const still = watchSetup({ saved: 'notify' });
  still.actions.start();
  still.actions.noticeFileChange();
  assert.deepEqual(still.r.log, [], 'nothing moved since the start');
});

function startSetup({ write, read } = {}) {
  const r = recorder();
  const reader = fakeReader(OFF);
  const target = { exePath: 'X:\\S.exe', appArgs: [] };
  const actions = startWithWindowsActions({
    write: r.fn('write', write ?? (async (on) => (on ? ON : OFF))),
    read: r.fn('read', read ?? (async () => OFF)),
    reader,
    target: r.fn('target', target),
    changed: r.fn('changed'),
    showError: r.fn('showError'),
  });
  return { r, reader, actions, target };
}

test('turning Start with Windows on records what Windows now holds, tells every screen, and answers with it', async () => {
  const { r, reader, actions, target } = startSetup();
  const st = await actions.set(1);
  assert.deepEqual(r.log, [['target'], ['write', true, target], ['changed']], 'written for this program, then every screen told');
  assert.deepEqual(reader.sets, [ON], 'the tray menu is built from it from now on');
  assert.equal(st, ON);
  assert.deepEqual(await actions.fromWindow(0), { ok: true, on: false }, 'the window is told what Windows holds, as a yes or no');
  assert.deepEqual(r.log.slice(3).map((e) => e.slice(0, 2)), [['target'], ['write', false], ['changed']]);
});

test('a change Windows refuses records the entry as it really is, still tells every screen, and fails', async () => {
  const { r, reader, actions } = startSetup({ write: async () => { throw new Error('Windows did not accept the start-up entry.'); }, read: async () => ON });
  await assert.rejects(actions.fromWindow(false), /did not accept/, 'the window says so');
  assert.deepEqual(r.names(), ['target', 'write', 'read', 'changed']);
  assert.deepEqual(reader.sets, [ON], 'what Windows still holds, so no screen shows the switch where the person left it');
  const unread = startSetup({ write: async () => { throw new Error('refused'); }, read: async () => { throw new Error('no reg.exe'); } });
  await assert.rejects(unread.actions.set(true), /refused/);
  assert.deepEqual(unread.reader.sets, [null], 'a reading that also fails is recorded as unknown');
  assert.deepEqual(unread.r.names(), ['target', 'write', 'read', 'changed']);
});

test('from the tray, a change that fails is shown in a box and never thrown out of the click', async () => {
  const { r, actions } = startSetup({ write: async () => { throw new Error('Windows did not accept the start-up entry.'); } });
  await actions.fromTray(true);
  assert.deepEqual(r.log.at(-1), ['showError', 'Start with Windows', 'Windows did not accept the start-up entry.']);
  const ok = startSetup();
  assert.equal(await ok.actions.fromTray(true), ON);
  assert.deepEqual(ok.r.names(), ['target', 'write', 'changed'], 'a change that works shows no box');
});

function noticeSetup({ shown = false, save, show } = {}) {
  const r = recorder();
  const settings = { stillRunningNoticeShown: shown, theme: 'dark' };
  const notifier = stillRunningNotifier({ load: r.fn('load', () => settings), save: r.fn('save', save ?? true), show: r.fn('show', show) });
  return { r, notifier };
}

test('the first close saves the mark, then shows the still running notice', () => {
  const { r, notifier } = noticeSetup();
  assert.equal(notifier.onClose({ quitting: false }), true);
  assert.deepEqual(r.log, [
    ['load'],
    ['save', { stillRunningNoticeShown: true, theme: 'dark' }, 'that the still running notice was shown'],
    ['show', { title: STILL_RUNNING_NOTICE.title, body: STILL_RUNNING_NOTICE.body }],
  ], 'the mark first, so a notice that fails to appear is not retried at every close');
});

test('the notice is shown once even when its mark cannot be saved, and never while quitting or once shown', () => {
  // saveSettingsOrSay returns false on a file that cannot be written; the file keeps saying "not shown".
  const { r, notifier } = noticeSetup({ save: false });
  notifier.onClose();
  notifier.onClose();
  notifier.onClose();
  assert.equal(r.names().filter((n) => n === 'show').length, 1, 'one notice in this run');
  const quitting = noticeSetup();
  assert.equal(quitting.notifier.onClose({ quitting: true }), false);
  assert.deepEqual(quitting.r.names(), ['load']);
  const before = noticeSetup({ shown: true });
  before.notifier.onClose();
  assert.deepEqual(before.r.names(), ['load'], 'shown in an earlier run');
  const broken = noticeSetup({ show: () => { throw new Error('notifications are off'); } });
  assert.doesNotThrow(() => broken.notifier.onClose(), 'a desktop that cannot show notices loses the hint, not the close');
});

function judge({ startSettings = {}, setUpBefore = false, repair = async () => ({ oldEntryPresent: false, state: OFF }), argv = ['X:\\S.exe'], markerAge = null, latest = {}, save } = {}) {
  const r = recorder();
  const reader = fakeReader();
  const done = judgeStart({
    startSettings,
    setUpBefore,
    repair: r.fn('repair', repair),
    reader,
    argv,
    takeInstallerMarker: r.fn('takeInstallerMarker', markerAge),
    load: r.fn('load', () => latest),
    save: r.fn('save', save ?? true),
  });
  return done.then((atStart) => ({ atStart, r, reader }));
}

test('a new person\'s first start opens the window, and the marks are saved on the settings as they are now', async () => {
  const { atStart, r, reader } = await judge({ latest: { quotaWatch: 'off', registered: 'after detect' } });
  assert.equal(atStart.open, true);
  assert.equal(atStart.firstStart, true);
  assert.deepEqual(r.names(), ['repair', 'takeInstallerMarker', 'load', 'save'], 'the repair first, then the decision, then the marks');
  assert.deepEqual(r.log.at(-1), ['save', { quotaWatch: 'off', registered: 'after detect', firstStartDone: true }, 'the first-start marks']);
  assert.deepEqual(reader.sets, [OFF], 'what the repair read is the tray\'s first reading');
});

test('a computer set up before stays quiet on an update, and gets the panel hidden and the notice marked as shown', async () => {
  const { atStart, r } = await judge({ setUpBefore: true, argv: ['X:\\S.exe', '--updated'], latest: { gettingStarted: { panel: 'auto', listAnswered: ['codex'] } } });
  assert.equal(atStart.open, false);
  assert.deepEqual(r.log.at(-1)[1], { firstStartDone: true, stillRunningNoticeShown: true, gettingStarted: { panel: 'hidden', listAnswered: ['codex'] } });
  const person = await judge({ setUpBefore: true });
  assert.equal(person.atStart.open, true, 'a person starting it still gets the window');
  const seen = await judge({ setUpBefore: true, startSettings: { stillRunningNoticeShown: true } });
  assert.deepEqual(seen.r.log.at(-1)[1], { firstStartDone: true, gettingStarted: { panel: 'hidden', listAnswered: [] } }, 'a notice already marked as shown is not marked again');
});

test('after the first start, who made it decides, and an old entry or the installer\'s file keeps it quiet', async () => {
  const later = { firstStartDone: true, stillRunningNoticeShown: true };
  const person = await judge({ startSettings: later, setUpBefore: true });
  assert.equal(person.atStart.open, true);
  assert.equal(person.r.names().includes('save'), false, 'nothing left to mark, nothing saved');
  assert.equal((await judge({ startSettings: later, setUpBefore: true, argv: ['X:\\S.exe', HIDDEN_FLAG] })).atStart.open, false, 'Windows at sign-in');
  assert.equal((await judge({ startSettings: later, setUpBefore: true, markerAge: 2000 })).atStart.open, false, 'the installer, by its file');
  const old = await judge({ startSettings: later, setUpBefore: true, repair: async () => ({ oldEntryPresent: true, state: ON }) });
  assert.equal(old.atStart.open, false, 'an old entry Windows may have started');
  assert.deepEqual(old.reader.sets, [ON]);
  // A new person who has not closed the window yet keeps their notice for the first close.
  const fresh = await judge({ startSettings: { firstStartDone: true, stillRunningNoticeShown: false } });
  assert.equal(fresh.atStart.markNoticeShown, false);
});

test('a repair that fails costs only what it would have found, never the start', async () => {
  const { atStart, reader } = await judge({ startSettings: { firstStartDone: true }, setUpBefore: true, repair: async () => { throw new Error('reg.exe went away'); } });
  assert.equal(atStart.open, true, 'nothing found, so a person\'s start opens the window');
  assert.deepEqual(reader.sets, [null], 'and the tray starts from an unknown reading');
});

const signedIn = { signedIn: true, level: 'ok', detail: 'Signed in' };
const acct = (id, provider) => ({ id, provider, label: id, home: `/a/${id}`, login: signedIn });

test('the Getting started panel on Accounts is built from every setting it shows, with a fresh reading only for a panel that can show', async () => {
  const installed = new Set(['claude', 'codex']);
  const unread = { supported: true, on: null, disabledByWindows: false };
  const one = { settings: { gettingStarted: { panel: 'open', listAnswered: [] }, quotaWatch: 'notify', lanes: [], thresholds: { session: 70, week: 90 } }, accounts: [acct('c1', 'claude'), acct('x1', 'codex')] };
  const two = { settings: { gettingStarted: { panel: 'auto', listAnswered: [] }, quotaWatch: 'auto', lanes: [{ id: 'lane-1', harness: 'codex', accountId: 'x1', billing: 'subscription' }], thresholds: { session: 80, week: 85 } }, accounts: [acct('c1', 'claude'), acct('x1', 'codex'), acct('x2', 'codex')] };
  for (const { settings, accounts } of [one, two]) {
    const reader = fakeReader(ON);
    const view = await gettingStartedForAccounts({ settings, installed, accounts, reader, maxAgeMs: 30000, unread });
    const expected = gettingStartedView({ saved: settings.gettingStarted, installed, accounts, mode: settings.quotaWatch, lanes: settings.lanes, thresholds: settings.thresholds, startWithWindows: ON });
    assert.deepEqual(view, expected);
    assert.deepEqual(reader.freshCalls, [{ maxAgeMs: 30000 }], 'read again, at most once in the age given');
  }
  // The two pictures differ in every field the panel takes, so none of them can be dropped unseen.
  const shown = await gettingStartedForAccounts({ ...one, installed, reader: fakeReader(ON), maxAgeMs: 1, unread });
  assert.equal(shown.show, 'full', 'brought back with the ? button');
  assert.match(shown.steps[2].line, /70% of the five-hour limit and 90% of the weekly limit/);
  assert.equal(shown.steps[2].done, true, 'Tell me ticks step 3');
  const asked = await gettingStartedForAccounts({ ...two, installed, reader: fakeReader(ON), maxAgeMs: 1, unread });
  assert.match(asked.steps[2].question.text, /^Put your other Codex account on the switching list\?/, 'the row already on the list is counted');
  const claudeOnly = await gettingStartedForAccounts({ ...one, installed: new Set(['claude']), reader: fakeReader(ON), maxAgeMs: 1, unread });
  assert.match(claudeOnly.steps[0].line, /^Found and signed in: Claude Code\.$/, 'a tool that is not installed is not named');
  const hidden = fakeReader(OFF);
  const h = await gettingStartedForAccounts({ settings: { ...one.settings, gettingStarted: { panel: 'hidden' } }, installed, accounts: one.accounts, reader: hidden, maxAgeMs: 1, unread });
  assert.equal(h.show, 'hidden');
  assert.deepEqual(hidden.freshCalls, [], 'a hidden panel costs no reading');
  const before = await gettingStartedForAccounts({ ...one, installed, reader: fakeReader(null), maxAgeMs: 1, unread });
  assert.equal(before.steps[3].note, startWithWindowsNote(unread), 'before any reading, unknown, not off');
});

test('the Everyday settings card gets both settings worded by core, a fresh reading, and the warning levels', async () => {
  const r = recorder();
  const settings = { quotaWatch: 'auto', lanes: [], thresholds: { session: 70, week: 90 } };
  const accounts = [acct('c1', 'claude'), acct('c2', 'claude')];
  const card = await everydaySettingsFor({
    load: r.fn('load', settings),
    installedTools: r.fn('installedTools', async () => new Set(['claude'])),
    accounts: r.fn('accounts', accounts),
    startWithWindows: r.fn('startWithWindows', async () => ({ ...ON, disabledByWindows: true, on: false })),
    unread: null,
  });
  assert.deepEqual(r.names(), ['load', 'installedTools', 'startWithWindows', 'accounts']);
  assert.deepEqual(card.runOut, runOutView({ mode: 'auto', accounts, lanes: [], installed: new Set(['claude']) }));
  assert.deepEqual(card.startWithWindows, { supported: true, on: false, disabledByWindows: true, note: startWithWindowsNote({ supported: true, on: false, disabledByWindows: true }) });
  assert.deepEqual(card.thresholds, { session: 70, week: 90 });
  const unread = { supported: true, on: null, disabledByWindows: false };
  const before = await everydaySettingsFor({ load: () => settings, installedTools: async () => new Set(), accounts: () => [], startWithWindows: async () => null, unread });
  assert.deepEqual(before.startWithWindows, { supported: true, on: null, disabledByWindows: false, note: 'Switchboard could not read whether it starts with Windows.' });
});

test('Hide, Got it and the ? button save the panel state through core and answer with what was saved', () => {
  const r = recorder();
  const write = r.fn('write', (change) => ({ panel: change.panel ?? 'auto', listAnswered: [] }));
  assert.deepEqual(gettingStartedFromWindow({ panel: 'hidden', extra: 'dropped' }, { write }), { ok: true, panel: 'hidden' });
  assert.deepEqual(r.log, [['write', { panel: 'hidden' }]], 'only the panel is handed on');
});

test('the switching list question is answered in core, saved with the rows, and the screens redrawn', async () => {
  const accounts = [acct('c1', 'claude'), acct('x1', 'codex'), acct('x2', 'codex')];
  const settings = { quotaWatch: 'auto', lanes: [], gettingStarted: { panel: 'auto', listAnswered: [] } };
  const run = async (yes, { lanes = accounts, saved = settings } = {}) => {
    const r = recorder();
    const answer = await answerListQuestionFromWindow('codex', yes, {
      installedTools: r.fn('installedTools', async () => new Set(['claude', 'codex'])),
      loadSettings: r.fn('loadSettings', saved),
      saveSettings: r.fn('saveSettings'),
      accounts: r.fn('accounts', accounts),
      laneAccounts: r.fn('laneAccounts', async () => lanes),
      refresh: r.fn('refresh'),
    });
    return { answer, r };
  };
  const yes = await run(true);
  assert.deepEqual(yes.answer, { ok: true, added: 2 });
  assert.deepEqual(yes.r.names(), ['installedTools', 'laneAccounts', 'loadSettings', 'accounts', 'saveSettings', 'refresh']);
  const saved = yes.r.log.find((e) => e[0] === 'saveSettings')[1];
  assert.deepEqual(saved.lanes.map((l) => l.accountId), ['x1', 'x2'], 'the rows and the answer in one save');
  assert.deepEqual(saved.gettingStarted.listAnswered, ['codex']);
  await assert.rejects(run(true, { lanes: [] }), 'a row may only name an account the switching list knows');
  const no = await run('yes');
  assert.deepEqual(no.answer, { ok: true, added: 0 }, 'only a real true is Yes');
  assert.equal(no.r.names().includes('laneAccounts'), false, 'No adds no rows, so it needs no account list');
  assert.deepEqual(no.r.names().slice(-2), ['saveSettings', 'refresh'], 'No is kept too, so it is asked once');
  const stale = await run(true, { saved: { ...settings, quotaWatch: 'off' } });
  assert.deepEqual(stale.answer, { ok: false, error: 'That question no longer applies.' });
  assert.equal(stale.r.names().includes('saveSettings'), false, 'nothing is saved');
  assert.equal(stale.r.names().includes('refresh'), false);
});

test('Quit on Settings, General marks the app as quitting before it quits', () => {
  const r = recorder();
  assert.deepEqual(quitFromWindow({ markQuitting: r.fn('markQuitting'), quit: r.fn('quit') }), { ok: true });
  assert.deepEqual(r.names(), ['markQuitting', 'quit'], 'so the window closing on the way out is not hidden to the tray');
});

// The same functions with the real things main.js hands them: the settings reader and
// writer on a settings file in a new throwaway folder, the start-up reader and writer on
// the pretend registry, and runOutView and gettingStartedView as they are. A stand-in can
// answer what the real function would not (a writer that returns nothing, an input that
// changes nothing), so each handler is run at least once this way too. What stays a
// stand-in: detecting the installed tools and the accounts' own folders (they would read
// this computer), and Electron's redraw, error box, notification and quit.
const freshAppData = () => { process.env.APPDATA = tempDir('sb-app-actions-'); };
const EXE_TARGET = { exePath: 'X:\\S.exe', appArgs: [] };
const onFake = (fake) => ({
  read: () => readStartupEntry({ platform: 'win32', reg: fake.reg }),
  write: (on, target) => writeStartupEntry(on, { ...target, platform: 'win32', reg: fake.reg }),
});

test('Hide, Got it and the ? button answer with the state the real writer saved', () => {
  freshAppData();
  saveSettings({ ...loadSettings(), quotaWatch: 'notify' });
  assert.deepEqual(gettingStartedFromWindow({ panel: 'hidden' }, { write: writeGettingStarted }), { ok: true, panel: 'hidden' });
  assert.deepEqual(gettingStartedFromWindow({ panel: 'open' }, { write: writeGettingStarted }), { ok: true, panel: 'open' });
  const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  assert.deepEqual(raw.gettingStarted, { panel: 'open', listAnswered: [] });
  assert.equal(raw.quotaWatch, 'notify', 'nothing else in the file is touched');
  assert.throws(() => gettingStartedFromWindow({ panel: 'sideways' }, { write: writeGettingStarted }), /unknown panel state/, 'a state the page cannot send is refused');
  assert.throws(() => gettingStartedFromWindow(undefined, { write: writeGettingStarted }), /unknown panel state/, 'and so is no change at all');
  assert.equal(loadSettings().gettingStarted.panel, 'open', 'neither saves anything');
});

test('"When an account runs out" with the real writer and reader: saved, told once, and a command-line change noticed', () => {
  freshAppData();
  const r = recorder();
  const make = () => watchModeActions({ write: writeWatchMode, read: readWatchMode, changed: r.fn('changed'), runWatch: r.fn('runWatch'), refresh: r.fn('refresh'), showError: r.fn('showError') });
  const actions = make();
  actions.start();
  assert.deepEqual(actions.fromWindow('auto'), { ok: true, mode: 'auto' });
  assert.equal(loadSettings().quotaWatch, 'auto');
  actions.noticeFileChange();
  assert.deepEqual(r.names(), ['changed', 'runWatch'], 'the app\'s own save is told once');
  writeWatchMode('off');
  actions.noticeFileChange();
  assert.deepEqual(r.names(), ['changed', 'runWatch', 'changed'], '`switchboard settings watch off` reaches every screen');
  r.log.length = 0;
  actions.fromTray('sideways');
  assert.deepEqual(r.names(), ['refresh', 'showError'], 'a choice the file cannot take is shown in a box');
  assert.equal(readWatchMode(), 'off');
  // A new run: the start reads the file, so the first change after it is told.
  r.log.length = 0;
  const next = make();
  next.start();
  writeWatchMode('notify');
  next.noticeFileChange();
  assert.deepEqual(r.names(), ['changed', 'runWatch']);
});

test('Start with Windows with the real writer, reader and start-up reader: Windows holds what the switch says, or the switch goes back', async () => {
  const fake = fakeReg();
  const reader = startupReader({ read: onFake(fake).read });
  const r = recorder();
  const make = (f) => startWithWindowsActions({ ...onFake(f), reader, target: () => EXE_TARGET, changed: r.fn('changed'), showError: r.fn('showError') });
  const actions = make(fake);
  assert.deepEqual(await actions.fromWindow(true), { ok: true, on: true });
  assert.equal(fake.run(), `"X:\\S.exe" ${HIDDEN_FLAG}`, 'the entry starts this program with the marker');
  assert.equal(reader.last().on, true, 'and the tray menu is built from it');
  assert.deepEqual(await actions.fromWindow(false), { ok: true, on: false });
  assert.equal(fake.run(), undefined);
  assert.equal(reader.last().on, false);
  const refused = fakeReg({}, { addRefused: true });
  const blocked = make(refused);
  await assert.rejects(blocked.fromWindow(true), /did not accept/);
  assert.equal(reader.last().on, false, 'what Windows really holds');
  r.log.length = 0;
  await blocked.fromTray(true);
  assert.deepEqual(r.log.at(-1), ['showError', 'Start with Windows', 'Windows did not accept the start-up entry.']);
});

test('the still running notice with the real settings: the mark is saved, so the next run does not show it again', () => {
  freshAppData();
  const shown = [];
  const notifier = () => stillRunningNotifier({ load: loadSettings, save: saveSettingsOrSay, show: (n) => shown.push(n) });
  assert.equal(notifier().onClose({ quitting: false }), true);
  assert.equal(loadSettings().stillRunningNoticeShown, true);
  assert.equal(notifier().onClose({ quitting: false }), false);
  assert.equal(shown.length, 1, 'once ever');
});

test('the start with the real repair, reader and settings: the old entry gets its marker, the tray reads it, the marks are saved on the settings', async () => {
  freshAppData();
  saveSettings({ ...loadSettings(), quotaWatch: 'notify' });
  const fake = fakeReg({ [RUN_ID]: '"X:\\S.exe"' });
  const reader = startupReader({ read: onFake(fake).read });
  const atStart = await judgeStart({
    startSettings: loadSettings(),
    setUpBefore: false,
    repair: () => repairStartupEntry({ target: EXE_TARGET, platform: 'win32', reg: fake.reg, tempFolder: tempDir('sb-app-actions-') }),
    reader,
    argv: ['X:\\S.exe'],
    takeInstallerMarker: () => null,
    load: loadSettings,
    save: saveSettingsOrSay,
  });
  assert.deepEqual(atStart, windowAtStart({ starter: 'person', firstStartDone: false, setUpBefore: false, oldEntryPresent: true, noticeShown: false }));
  assert.equal(fake.run(), `"X:\\S.exe" ${HIDDEN_FLAG}`, 'repaired');
  assert.deepEqual([reader.last().on, reader.last().needsRepair], [true, false], 'the tray\'s first reading is the repaired entry');
  const saved = loadSettings();
  assert.deepEqual([saved.firstStartDone, saved.quotaWatch], [true, 'notify'], 'the marks, on the settings as they are');
});

const lanesFor = (harness, ...ids) => ids.map((accountId, i) => ({ id: `lane-${i + 1}`, harness, accountId, billing: 'subscription' }));

test('the Getting started panel with the real start-up reader and settings: step 4 shows what Windows holds, and a hidden panel reads nothing', async () => {
  freshAppData();
  saveSettings({ ...loadSettings(), quotaWatch: 'auto', lanes: lanesFor('codex', 'x1') });
  const fake = fakeReg({ [RUN_ID]: `"X:\\S.exe" ${HIDDEN_FLAG}` });
  const reader = startupReader({ read: onFake(fake).read });
  const installed = new Set(['claude', 'codex']);
  const accounts = [acct('c1', 'claude'), acct('x1', 'codex'), acct('x2', 'codex')];
  const unread = { supported: true, on: null, disabledByWindows: false };
  const settings = loadSettings();
  const view = await gettingStartedForAccounts({ settings, installed, accounts, reader, maxAgeMs: 30000, unread });
  const st = await readStartupEntry({ platform: 'win32', reg: fake.reg });
  assert.equal(st.on, true);
  assert.deepEqual(view, gettingStartedView({ saved: settings.gettingStarted, installed, accounts, mode: 'auto', lanes: settings.lanes, thresholds: settings.thresholds, startWithWindows: st }));
  writeGettingStarted({ panel: 'hidden' });
  const before = fake.calls.length;
  const hidden = await gettingStartedForAccounts({ settings: loadSettings(), installed, accounts, reader, maxAgeMs: 0, unread });
  assert.equal(hidden.show, 'hidden');
  assert.equal(fake.calls.length, before, 'no reading for a hidden panel');
});

test('the Everyday settings card with the real settings and runOutView tells apart a switching list and a tool that is not installed', async () => {
  const accounts = [acct('c1', 'claude'), acct('c2', 'claude'), acct('x1', 'codex'), acct('x2', 'codex')];
  const fake = fakeReg();
  const card = async ({ lanes, installed }) => {
    freshAppData();
    saveSettings({ ...loadSettings(), quotaWatch: 'auto', lanes, thresholds: { session: 70, week: 90 } });
    const reader = startupReader({ read: onFake(fake).read });
    return everydaySettingsFor({ load: loadSettings, installedTools: async () => installed, accounts: () => accounts, startWithWindows: () => reader.fresh({ maxAgeMs: 3000 }), unread: null });
  };
  // Both Codex accounts on the switching list: the card says so, and drops "Use for new terminals".
  const both = new Set(['claude', 'codex']);
  const listed = await card({ lanes: lanesFor('codex', 'x1', 'x2'), installed: both });
  const lanes = loadSettings().lanes;
  assert.deepEqual(listed.runOut, runOutView({ mode: 'auto', accounts, lanes, installed: both }));
  assert.notDeepEqual(listed.runOut, runOutView({ mode: 'auto', accounts, lanes: [], installed: both }), 'without the list the words differ, so the list is needed');
  assert.match(listed.runOut.note, /^Codex is on the switching list/);
  assert.deepEqual(listed.startWithWindows, { supported: true, on: false, disabledByWindows: false, note: null });
  assert.deepEqual(listed.thresholds, { session: 70, week: 90 });
  // Codex removed but its accounts kept: Codex is not named.
  const claudeOnly = new Set(['claude']);
  const removed = await card({ lanes: [], installed: claudeOnly });
  assert.deepEqual(removed.runOut, runOutView({ mode: 'auto', accounts, lanes: [], installed: claudeOnly }));
  assert.notDeepEqual(removed.runOut, runOutView({ mode: 'auto', accounts, lanes: [] }), 'without the installed tools the words differ, so they are needed');
  assert.doesNotMatch(JSON.stringify(removed.runOut), /Codex/);
});

test('the switching list question with the real settings: the rows and the answer are saved together', async () => {
  freshAppData();
  saveSettings({ ...loadSettings(), quotaWatch: 'auto', theme: 'dark' });
  const accounts = [acct('c1', 'claude'), acct('x1', 'codex'), acct('x2', 'codex')];
  const r = recorder();
  const answer = await answerListQuestionFromWindow('codex', true, { installedTools: async () => new Set(['claude', 'codex']), loadSettings, saveSettings, accounts: () => accounts, laneAccounts: async () => accounts, refresh: r.fn('refresh') });
  assert.deepEqual(answer, { ok: true, added: 2 });
  const saved = loadSettings();
  assert.deepEqual(saved.lanes.map((l) => [l.harness, l.accountId]), [['codex', 'x1'], ['codex', 'x2']]);
  assert.deepEqual(saved.gettingStarted.listAnswered, ['codex'], 'so it is asked once');
  assert.equal(saved.theme, 'dark');
  assert.deepEqual(r.names(), ['refresh']);
  const again = await answerListQuestionFromWindow('codex', true, { installedTools: async () => new Set(['claude', 'codex']), loadSettings, saveSettings, accounts: () => accounts, laneAccounts: async () => accounts, refresh: r.fn('refresh') });
  assert.equal(again.ok, false, 'an answered question no longer applies');
  assert.equal(loadSettings().lanes.length, 2, 'and adds nothing');
});

// How src/main.js uses the functions above. Each handler is one line that hands over the
// real things, so each line is pinned exactly: a handler that drops one, or a call that is
// lost, fails here even though the function it calls is still tested.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Read with its comments taken out, so a pinned line that is commented out fails here.
const MAIN = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
const START = MAIN.slice(MAIN.indexOf('app.whenReady().then(async () => {'));
const has = (text, line, why) => assert.ok(text.includes(line), `${why}: ${line}`);

test('main.js imports every name the first minutes use from the core module that has it', () => {
  const imported = new Map();
  for (const m of MAIN.matchAll(/^import \{([^}]+)\} from '(\.\.\/core\/[\w-]+\.js)';$/gm)) {
    for (const name of m[1].split(',').map((n) => n.trim()).filter(Boolean)) imported.set(name, m[2]);
  }
  const expected = {
    '../core/settings.js': ['loadSettings', 'saveSettings', 'saveSettingsOrSay', 'settingsFile'],
    '../core/everyday.js': ['readWatchMode', 'runOutView', 'writeWatchMode'],
    '../core/getting-started.js': ['writeGettingStarted'],
    '../core/startup.js': ['readStartupEntry', 'repairStartupEntry', 'secondStartShowsWindow', 'startupReader', 'wasSetUpBefore', 'writeStartupEntry'],
    '../core/app-actions.js': ['answerListQuestionFromWindow', 'everydaySettingsFor', 'gettingStartedForAccounts', 'gettingStartedFromWindow', 'installedToolIds', 'judgeStart', 'quitFromWindow', 'startWithWindowsActions', 'startupTargetFor', 'stillRunningNotifier', 'takeInstallerMarkerFile', 'tellEverydayChanged', 'watchModeActions'],
  };
  for (const [from, names] of Object.entries(expected)) {
    for (const name of names) assert.equal(imported.get(name), from, `${name} is imported from ${from}`);
  }
});

test('the two everyday settings are wired to core with the real reader, writer, redraw and error box', () => {
  has(MAIN, "const watchMode = watchModeActions({ write: writeWatchMode, read: readWatchMode, changed: () => everydayChanged(), runWatch: () => runQuotaWatch(), refresh: () => refresh(), showError: (title, text) => dialog.showErrorBox(title, text) });", '"When an account runs out"');
  has(MAIN, "const startWithWindows = startWithWindowsActions({ write: writeStartupEntry, read: () => readStartupEntry(), reader: startup, target: startupTarget, changed: () => everydayChanged(), showError: (title, text) => dialog.showErrorBox(title, text) });", '"Start with Windows"');
  has(MAIN, "  return startupTargetFor({ packaged: app.isPackaged, exePath: process.execPath, appPath: () => app.getAppPath() });", 'the program the entry starts');
  has(MAIN, "  tellEverydayChanged({ refresh, send: (channel) => { if (win && !win.isDestroyed()) win.webContents.send(channel); } });", 'every screen is told');
  has(MAIN, 'const STARTUP_EVENT_MAX_AGE_MS = 3000;', 'events that come in bursts share one reading');
  has(MAIN, 'const STARTUP_PAGE_MAX_AGE_MS = 30 * 1000;', 'Accounts reads at most twice a minute');
  has(MAIN, "const STARTUP_UNREAD = { supported: process.platform === 'win32', on: null, disabledByWindows: false };", 'before the first reading: unknown, not off');
});

test('the tray menu\'s choices go through the guarded tray actions', () => {
  has(MAIN, "...row.modes.map((m) => ({ label: m.label, type: 'radio', checked: m.checked, click: () => watchMode.fromTray(m.id) })),", 'the three watch choices');
  has(MAIN, '          click: (item) => startWithWindows.fromTray(item.checked),', 'the Start with Windows tick');
  has(START, "  tray.on('right-click', () => { startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }); });", 'a menu opened by right-click reads the entry for the next opening');
});

test('the window\'s handlers each hand the real things to core', () => {
  has(MAIN, "ipcMain.handle('sb:everydaySettings', () => everydaySettingsFor({ load: loadSettings, installedTools: () => installedToolIds(detectInstalled), accounts: () => registry().accounts, startWithWindows: () => startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }), unread: STARTUP_UNREAD }));", 'Settings, General');
  has(MAIN, "ipcMain.handle('sb:setWatchMode', (_e, mode) => watchMode.fromWindow(mode));", 'the window\'s run-out choice');
  has(MAIN, "ipcMain.handle('sb:setStartWithWindows', (_e, on) => startWithWindows.fromWindow(on));", 'the window\'s switch');
  has(MAIN, "ipcMain.handle('sb:setGettingStarted', (_e, change) => gettingStartedFromWindow(change, { write: writeGettingStarted }));", 'Hide, Got it and ?');
  has(MAIN, "ipcMain.handle('sb:answerListQuestion', (_e, toolId, yes) => answerListQuestionFromWindow(toolId, yes, { installedTools: () => installedToolIds(detectInstalled), loadSettings, saveSettings, accounts: () => registry().accounts, laneAccounts: () => resolveAllAccounts(registry()), refresh }));", 'the switching list question');
  has(MAIN, "ipcMain.handle('sb:quit', () => quitFromWindow({ markQuitting: () => { quitting = true; }, quit: () => app.quit() }));", 'Quit Switchboard');
  // The warning levels moved to Settings, General; the panel on Accounts names them.
  const notify = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:setNotifySettings'"));
  has(notify.slice(0, notify.indexOf('\n});')), "  if (thresholds && typeof thresholds === 'object') refresh();", 'a changed warning level redraws Accounts');
});

test('Accounts is sent the run-out row, each tool\'s line and the panel, built in core', () => {
  const from = MAIN.indexOf('async function stateSnapshot(');
  const snapshot = MAIN.slice(from, MAIN.indexOf('\n}\n', from));
  has(snapshot, '  const runOut = runOutView({ mode: settings.quotaWatch, accounts: reg.accounts, lanes: settings.lanes, installed });', 'the setting worded for this computer');
  has(snapshot, '    gettingStarted: await gettingStartedForAccounts({ settings, installed, accounts, reader: startup, maxAgeMs: STARTUP_PAGE_MAX_AGE_MS, unread: STARTUP_UNREAD }),', 'the panel');
  assert.ok(snapshot.indexOf('const runOut = ') < snapshot.indexOf('runOutLine: runOut.toolLines[p.id] ?? null,'), 'worded before the tools use it');
});

test('the start judges the window from core, before the tray exists, and records the watch mode in force', () => {
  has(START, '  const startSettings = loadSettings();', 'the settings as this start found them');
  const judged = "  const atStart = await judgeStart({ startSettings, setUpBefore, repair: () => repairStartupEntry({ target: startupTarget() }), reader: startup, argv: process.argv, takeInstallerMarker: () => takeInstallerMarkerFile({ packaged: app.isPackaged, exePath: process.execPath }), load: loadSettings, save: saveSettingsOrSay });\n  watchMode.start();\n";
  has(START, judged, 'the start');
  assert.ok(START.indexOf(judged) > START.indexOf('saveRegistry(reg);'), 'after the sign-ins found on this computer are registered, so the marks are saved on top of them');
  assert.ok(START.indexOf(judged) < START.indexOf('tray = new Tray('), 'before the tray, which is built from the reading the repair made');
  // has(START, '  settingsWatcher = createSettingsWatcher({ file: settingsFile(), onChange: () => { applyGatewaySettings(); watchMode.noticeFileChange(); attention.noticeSettings(loadSettings()); } });', 'a change of the settings file reaches every screen, and runs the checks again when it changes what they read');
  has(START, '  settingsWatcher = createSettingsWatcher({ file: settingsFile(), onChange: () => { stateDrawings.drop(); applyGatewaySettings(); watchMode.noticeFileChange(); attention.noticeSettings(loadSettings()); } });', 'a change of the settings file reaches every screen, and runs the checks again when it changes what they read');
});

test('the first close of the window goes through the still running notice, with the real settings and notification', () => {
  has(MAIN, 'const stillRunning = stillRunningNotifier({ load: loadSettings, save: saveSettingsOrSay, show: (notice) => new Notification(notice).show() });', 'the notice');
  const close = MAIN.slice(MAIN.indexOf("win.on('close', (e) => {"), MAIN.indexOf("win.on('closed'"));
  assert.match(close, /win\.hide\(\);\n\s+stillRunning\.onClose\(\{ quitting \}\);/, 'the close handler asks for it');
});
