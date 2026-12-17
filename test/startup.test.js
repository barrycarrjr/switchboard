import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  APPROVED_KEY,
  HIDDEN_FLAG,
  INSTALLER_MARKER,
  INSTALLER_MARKER_MAX_AGE_MS,
  LOGIN_ITEM_NAME,
  RUN_KEY,
  STILL_RUNNING_NOTICE,
  approvedSaysOff,
  readStartupEntry,
  regValue,
  repairStartupEntry,
  repairedStartupEntry,
  secondStartShowsWindow,
  showsStillRunningNotice,
  splitCommandLine,
  startedBy,
  startupCommand,
  wasSetUpBefore,
  windowAtStart,
  writeStartupEntry,
} from '../core/startup.js';

/**
 * A pretend Windows registry that answers reg.exe the way the real one does: `query`
 * prints the value in reg's own layout and exits 0, or exits 1 when the value is missing.
 * `failing` makes reg.exe itself fail to start, which is the one case the answer is unknown.
 */
function fakeReg(initial = {}, { failing = false } = {}) {
  const values = new Map(Object.entries(initial));
  const calls = [];
  const reg = async (args) => {
    calls.push(args);
    if (failing) return { code: null, stdout: '' };
    const [verb, key, , name] = args;
    const id = `${key}|${name}`;
    if (verb === 'query') {
      if (!values.has(id)) return { code: 1, stdout: '' };
      const type = key === APPROVED_KEY ? 'REG_BINARY' : 'REG_SZ';
      return { code: 0, stdout: `\r\n${key}\r\n    ${name}    ${type}    ${values.get(id)}\r\n\r\n` };
    }
    if (verb === 'add') {
      values.set(id, args[args.indexOf('/d') + 1]);
      return { code: 0, stdout: '' };
    }
    if (verb === 'delete') return { code: values.delete(id) ? 0 : 1, stdout: '' };
    return { code: 1, stdout: '' };
  };
  return { reg, values, calls, run: () => values.get(`${RUN_KEY}|${LOGIN_ITEM_NAME}`), approved: () => values.get(`${APPROVED_KEY}|${LOGIN_ITEM_NAME}`) };
}

const EXE = 'C:\\Program Files\\Switchboard\\Switchboard.exe';
const runId = `${RUN_KEY}|${LOGIN_ITEM_NAME}`;
const approvedId = `${APPROVED_KEY}|${LOGIN_ITEM_NAME}`;

test('the start-up entry starts the program with the marker that says Windows started it', () => {
  assert.equal(startupCommand(EXE), `"${EXE}" ${HIDDEN_FLAG}`);
  assert.equal(startupCommand('C:\\dev\\electron.exe', ['C:\\my checkout']), `"C:\\dev\\electron.exe" "C:\\my checkout" ${HIDDEN_FLAG}`, 'a checkout keeps its app folder before the marker');
  assert.deepEqual(splitCommandLine(startupCommand('C:\\dev\\electron.exe', ['C:\\my checkout'])), ['C:\\dev\\electron.exe', 'C:\\my checkout', HIDDEN_FLAG]);
});

test('an entry written before the marker existed gets the marker and keeps where it points', () => {
  // The two shapes older versions wrote: Electron's login item, and provision-client's.
  assert.equal(repairedStartupEntry(`"${EXE}"`), `"${EXE}" ${HIDDEN_FLAG}`);
  assert.equal(repairedStartupEntry('C:\\Apps\\Switchboard.exe'), `"C:\\Apps\\Switchboard.exe" ${HIDDEN_FLAG}`);
  assert.equal(repairedStartupEntry(`"C:\\dev\\electron.exe" "C:\\my checkout"`), `"C:\\dev\\electron.exe" "C:\\my checkout" ${HIDDEN_FLAG}`);
  assert.equal(repairedStartupEntry(`"${EXE}" ${HIDDEN_FLAG}`), null, 'an entry that has it is left alone');
  assert.equal(repairedStartupEntry(''), null);
  assert.equal(repairedStartupEntry(null), null);
});

test('who started a run is read from its command line and the installer\'s file', () => {
  assert.equal(startedBy([EXE, HIDDEN_FLAG]), 'windows');
  assert.equal(startedBy([EXE]), 'person');
  assert.equal(startedBy([EXE, '--updated']), 'installer', 'the updater passes --updated');
  assert.equal(startedBy([EXE], { installerMarkerAgeMs: 5000 }), 'installer', 'the installer left its file seconds ago');
  assert.equal(startedBy([EXE], { installerMarkerAgeMs: INSTALLER_MARKER_MAX_AGE_MS + 1 }), 'person', 'a file left by a silent install days ago says nothing about this start');
  assert.equal(startedBy([EXE], { installerMarkerAgeMs: -60000 }), 'person', 'a file dated in the future is not trusted');
  assert.equal(startedBy([EXE, HIDDEN_FLAG], { installerMarkerAgeMs: 5000 }), 'windows');
  assert.equal(startedBy(undefined), 'person');
});

test('the very first start opens the window, whoever made it', () => {
  for (const starter of ['person', 'installer', 'windows']) {
    const d = windowAtStart({ starter, firstStartDone: false, setUpBefore: false });
    assert.equal(d.open, true, starter);
    assert.equal(d.firstStart, true);
    assert.equal(d.markFirstStart, true, 'and it is remembered');
    assert.equal(d.markNoticeShown, false, 'a new person still gets the notice on their first close');
  }
});

test('a computer that already holds Switchboard records is past its first start, so an update stays quiet', () => {
  const update = windowAtStart({ starter: 'installer', firstStartDone: false, setUpBefore: true });
  assert.equal(update.open, false, 'the installer restarting the app after an update');
  assert.equal(update.firstStart, false);
  assert.equal(update.markFirstStart, true, 'the mark is set so this is never asked again');
  assert.equal(update.markNoticeShown, true, 'someone who used Switchboard before has closed its window many times');
  assert.equal(windowAtStart({ starter: 'windows', firstStartDone: false, setUpBefore: true }).open, false);
  assert.equal(windowAtStart({ starter: 'person', firstStartDone: false, setUpBefore: true }).open, true, 'a person starting it still gets the window');
});

test('after the first start, a person gets the window and Windows and the installer do not', () => {
  const later = { firstStartDone: true, setUpBefore: true, noticeShown: true };
  assert.equal(windowAtStart({ ...later, starter: 'person' }).open, true);
  assert.equal(windowAtStart({ ...later, starter: 'windows' }).open, false);
  assert.equal(windowAtStart({ ...later, starter: 'installer' }).open, false);
  const d = windowAtStart({ ...later, starter: 'person' });
  assert.equal(d.markFirstStart, false);
  assert.equal(d.markNoticeShown, false);
  assert.equal(windowAtStart({ firstStartDone: true, setUpBefore: false, noticeShown: false, starter: 'person' }).markNoticeShown, false, 'a new person who has not closed the window yet keeps their notice');
});

test('the start that finds an entry without the marker stays quiet, because Windows may have made it', () => {
  // An existing user signs in after updating: Windows starts the old entry with no marker,
  // exactly as a shortcut would. Opening the window here is what this rule prevents.
  const d = windowAtStart({ starter: 'person', firstStartDone: true, setUpBefore: true, noticeShown: true, oldEntryPresent: true });
  assert.equal(d.open, false);
  assert.equal(windowAtStart({ starter: 'person', firstStartDone: false, setUpBefore: false, oldEntryPresent: true }).open, true, 'a true first start still opens');
});

test('already set up means accounts or a saved window size, read before this start registers anything', () => {
  assert.equal(wasSetUpBefore({ accountCount: 0, windowBounds: null }), false);
  assert.equal(wasSetUpBefore({ accountCount: 2, windowBounds: null }), true);
  assert.equal(wasSetUpBefore({ accountCount: 0, windowBounds: { width: 560, height: 800 } }), true);
  assert.equal(wasSetUpBefore(), false);
});

test('a second start brings the window forward unless Windows made it', () => {
  assert.equal(secondStartShowsWindow([EXE]), true);
  assert.equal(secondStartShowsWindow([EXE, HIDDEN_FLAG]), false);
});

test('the still running notice is shown on the first close only, and never while quitting', () => {
  assert.equal(showsStillRunningNotice({ noticeShown: false, quitting: false }), true);
  assert.equal(showsStillRunningNotice({ noticeShown: true, quitting: false }), false);
  assert.equal(showsStillRunningNotice({ noticeShown: false, quitting: true }), false);
  assert.equal(STILL_RUNNING_NOTICE.title, 'Switchboard is still running');
  assert.equal(STILL_RUNNING_NOTICE.body, 'It lives by the clock, sometimes behind the small arrow. Click the S icon to see your usage. Double-click it to open Switchboard.');
});

test('reg output is read for the one value, and a switched-off record is recognised', () => {
  const out = `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\r\n    ${LOGIN_ITEM_NAME}    REG_SZ    "${EXE}" --hidden\r\n\r\n`;
  assert.equal(regValue(out), `"${EXE}" --hidden`);
  assert.equal(regValue('nothing here'), null);
  assert.equal(approvedSaysOff('030000000000000000000000'), true);
  assert.equal(approvedSaysOff('070000000000000000000000'), true);
  assert.equal(approvedSaysOff('020000000000000000000000'), false);
  assert.equal(approvedSaysOff(null), false);
});

test('Start with Windows reads on, off, switched off by Windows, and unknown', async () => {
  assert.deepEqual(await readStartupEntry({ platform: 'linux', reg: fakeReg().reg }), { supported: false, on: false, entry: null, disabledByWindows: false, needsRepair: false });
  assert.equal((await readStartupEntry({ platform: 'win32', reg: fakeReg().reg })).on, false);
  const on = await readStartupEntry({ platform: 'win32', reg: fakeReg({ [runId]: `"${EXE}" --hidden` }).reg });
  assert.equal(on.on, true);
  assert.equal(on.needsRepair, false);
  const old = await readStartupEntry({ platform: 'win32', reg: fakeReg({ [runId]: `"${EXE}"` }).reg });
  assert.equal(old.on, true);
  assert.equal(old.needsRepair, true);
  const offInTaskManager = await readStartupEntry({ platform: 'win32', reg: fakeReg({ [runId]: `"${EXE}" --hidden`, [approvedId]: '030000000000000000000000' }).reg });
  assert.equal(offInTaskManager.on, false, 'Windows will not start it, so it is not on');
  assert.equal(offInTaskManager.disabledByWindows, true);
  assert.equal((await readStartupEntry({ platform: 'win32', reg: fakeReg({}, { failing: true }).reg })).on, null, 'unreadable is unknown, not off');
});

test('turning it on writes the entry with the marker and clears a switched-off record; off removes both', async () => {
  const fake = fakeReg({ [approvedId]: '030000000000000000000000' });
  const on = await writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg: fake.reg });
  assert.equal(on.on, true);
  assert.equal(fake.run(), `"${EXE}" ${HIDDEN_FLAG}`);
  assert.equal(fake.approved(), undefined, 'a person turning it on here means it to run');
  const off = await writeStartupEntry(false, { platform: 'win32', reg: fake.reg });
  assert.equal(off.on, false);
  assert.equal(fake.run(), undefined);
  await assert.rejects(writeStartupEntry(true, { exePath: null, platform: 'win32', reg: fake.reg }), /installed Switchboard/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'linux', reg: fake.reg }), /only available on Windows/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg: fakeReg({}, { failing: true }).reg }), /did not accept/);
});

test('the repair at start adds the marker to an old entry and says it found one', async () => {
  const fake = fakeReg({ [runId]: `"${EXE}"` });
  const r = await repairStartupEntry({ platform: 'win32', reg: fake.reg });
  assert.equal(r.oldEntryPresent, true);
  assert.equal(r.repaired, true);
  assert.equal(fake.run(), `"${EXE}" ${HIDDEN_FLAG}`);
  const again = await repairStartupEntry({ platform: 'win32', reg: fake.reg });
  assert.equal(again.oldEntryPresent, false, 'the next start finds nothing to repair');
  assert.equal(fake.calls.filter((c) => c[0] === 'add').length, 1);
  const none = await repairStartupEntry({ platform: 'win32', reg: fakeReg().reg });
  assert.deepEqual([none.oldEntryPresent, none.repaired], [false, false], 'no entry, nothing written: Start with Windows stays off');
});

test('the installer leaves its file just before it starts the app, under the name the app looks for', () => {
  const nsh = fs.readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const custom = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInstall')));
  assert.match(custom, new RegExp(`FileOpen \\$\\d+ "\\$INSTDIR\\\\${INSTALLER_MARKER}" w`), 'written into the install folder inside customInstall, which runs before the installer starts the app');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build.nsis.runAfterFinish, true, 'the installer still starts the app after installing; the file is what keeps that start quiet');
  assert.equal(pkg.build.appId, LOGIN_ITEM_NAME);
});
