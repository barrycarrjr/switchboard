import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  HIDDEN_FLAG,
  INSTALLER_MARKER,
  INSTALLER_MARKER_MAX_AGE_MS,
  LOGIN_ITEM_NAME,
  RUN_KEY,
  STILL_RUNNING_NOTICE,
  approvedSaysOff,
  entryStartsTarget,
  exportedValue,
  readStartupEntry,
  readStartupEntryExact,
  regExportText,
  regValue,
  repairStartupEntry,
  repairedStartupEntry,
  runReg,
  secondStartShowsWindow,
  showsStillRunningNotice,
  splitCommandLine,
  startedBy,
  startupCommand,
  startupReader,
  wasSetUpBefore,
  windowAtStart,
  writeStartupEntry,
} from '../core/startup.js';
import { installerScriptWithoutComments, withoutComments } from '../test-support/code-only.js';
import { APPROVED_ID as approvedId, RUN_ID as runId, fakeReg } from '../test-support/fake-registry.js';
import { tempDir } from '../test-support/tempdir.js';

const EXE = 'C:\\Program Files\\Switchboard\\Switchboard.exe';
const TARGET = { exePath: EXE, appArgs: [] };

test('the start-up entry starts the program with the marker that says Windows started it', () => {
  assert.equal(startupCommand(EXE), `"${EXE}" ${HIDDEN_FLAG}`);
  assert.equal(startupCommand('C:\\dev\\electron.exe', ['C:\\my checkout']), `"C:\\dev\\electron.exe" "C:\\my checkout" ${HIDDEN_FLAG}`, 'a checkout keeps its app folder before the marker');
  assert.deepEqual(splitCommandLine(startupCommand('C:\\dev\\electron.exe', ['C:\\my checkout'])), ['C:\\dev\\electron.exe', 'C:\\my checkout', HIDDEN_FLAG]);
  assert.deepEqual(splitCommandLine('"say \\"hi\\" now" next'), ['say "hi" now', 'next'], 'a quote written with a backslash before it stays in its word');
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
  assert.equal(showsStillRunningNotice({ noticeShown: false, quitting: false, shownThisRun: true }), false, 'a mark that could not be saved still keeps it to one notice a run');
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

test('a read that Windows refuses is unknown, not off, while a key without the value is off', async () => {
  // reg.exe exits 1 both for a missing value and for a refused read; only listing the key
  // tells the two apart.
  const refused = await readStartupEntry({ platform: 'win32', reg: fakeReg({ [runId]: `"${EXE}"` }, { refused: true }).reg });
  assert.equal(refused.on, null, 'a policy or a permission that stops the read leaves the answer unknown');
  assert.equal(refused.entry, null);
  const other = await readStartupEntry({ platform: 'win32', reg: fakeReg({ [`${RUN_KEY}|SomethingElse`]: '"C:\\x.exe"' }).reg });
  assert.equal(other.on, false, 'the key reads, our value is not in it: off');
});

test('a change that cannot be read back is reported as unread, not as a change Windows refused', async () => {
  // Writes go through; the read afterwards is refused.
  const fake = fakeReg();
  const reg = async (args) => (args[0] === 'query' ? { code: 1, stdout: '' } : fake.reg(args));
  await assert.rejects(writeStartupEntry(false, { platform: 'win32', reg }), /could not read the start-up entry back/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg }), /could not read the start-up entry back/);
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
  const switchedOff = fakeReg({ [runId]: `"${EXE}" ${HIDDEN_FLAG}`, [approvedId]: '030000000000000000000000' });
  await writeStartupEntry(false, { platform: 'win32', reg: switchedOff.reg });
  assert.equal(switchedOff.approved(), undefined, 'off leaves no record behind that would switch a later entry off');
  // Windows answering a change it did not make: the write is judged by reading back.
  const ignores = async (args) => (args[0] === 'query' ? fakeReg().reg(args) : { code: 0, stdout: '' });
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg: ignores }), /did not keep the start-up entry/);
  const keeps = async (args) => (args[0] === 'query' ? fakeReg({ [runId]: `"${EXE}"` }).reg(args) : { code: 0, stdout: '' });
  await assert.rejects(writeStartupEntry(false, { platform: 'win32', reg: keeps }), /still has the start-up entry/);
  await assert.rejects(writeStartupEntry(true, { exePath: null, platform: 'win32', reg: fake.reg }), /installed Switchboard/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'linux', reg: fake.reg }), /only available on Windows/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg: fakeReg({}, { failing: true }).reg }), /did not accept/);
});

test('the repair at start adds the marker to an old entry and says it found one', async () => {
  const fake = fakeReg({ [runId]: `"${EXE}"` });
  const r = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg, tempFolder: tempDir('sb-startup-') });
  assert.equal(r.oldEntryPresent, true);
  assert.equal(r.repaired, true);
  assert.equal(r.state.needsRepair, false, 'the state handed on is the one read after the repair');
  assert.equal(fake.run(), `"${EXE}" ${HIDDEN_FLAG}`);
  const again = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg, tempFolder: tempDir('sb-startup-') });
  assert.equal(again.oldEntryPresent, false, 'the next start finds nothing to repair');
  assert.equal(fake.calls.filter((c) => c[0] === 'add').length, 1);
  const none = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fakeReg().reg, tempFolder: tempDir('sb-startup-') });
  assert.deepEqual([none.oldEntryPresent, none.repaired], [false, false], 'no entry, nothing written: Start with Windows stays off');
});

// Windows user folders named with letters outside plain ASCII. reg.exe prints them in the
// console's code page, so Node reads them back changed: an accented letter as a mark or a
// near letter, and on Japanese or Traditional Chinese Windows a letter such as ソ or 許 as
// a mark and an extra backslash.
const HOME_EXE = 'X:\\Profiles\\Jos\u00e9 M\u00fcller\\AppData\\Local\\Programs\\Switchboard\\Switchboard.exe';
const DOUBLE_BYTE_EXE = 'X:\\Profiles\\\u8a31\u5fd7\u660e Jos\u00e9\\AppData\\Local\\Programs\\Switchboard\\Switchboard.exe';
const adds = (fake) => fake.calls.filter((c) => c[0] === 'add').map((c) => c[c.indexOf('/d') + 1]);
const exports = (fake) => fake.calls.filter((c) => c[0] === 'export');

test('an own old entry under a folder named outside ASCII is recognised from the exact text, however reg.exe printed it, and written from the app\'s own path', async () => {
  const printings = [{ lossy: true }, { bestFit: true }, { doubleByte: true }];
  for (const [exe, list] of [[HOME_EXE, printings], [DOUBLE_BYTE_EXE, printings]]) {
    for (const printing of list) {
      const folder = tempDir('sb-startup-');
      const fake = fakeReg({ [runId]: `"${exe}"` }, printing);
      const r = await repairStartupEntry({ target: { exePath: exe, appArgs: [] }, platform: 'win32', reg: fake.reg, tempFolder: folder });
      const what = `${exe} ${JSON.stringify(printing)}`;
      assert.equal(r.repaired, true, what);
      assert.equal(r.oldEntryPresent, true, `${what}: this start may have been made by it, so it stays quiet`);
      assert.deepEqual(adds(fake), [`"${exe}" ${HIDDEN_FLAG}`], `${what}: the letters are written as they are, never as reg.exe printed them`);
      assert.equal(exports(fake).length, 1, 'the entry was read exactly once');
      assert.deepEqual(fs.readdirSync(folder), [], 'and the file that read it is gone');
    }
  }
  // The printing this guards against: ソ and 許 print with a backslash that is not in the path.
  const printed = await readStartupEntry({ platform: 'win32', reg: fakeReg({ [runId]: `"${DOUBLE_BYTE_EXE}"` }, { doubleByte: true }).reg });
  assert.equal(printed.entry.split('\\').length, `"${DOUBLE_BYTE_EXE}"`.split('\\').length + 1, '許 prints with a backslash that is not in the path');
  assert.equal(printed.on, true, 'which still reads as on, as every screen needs');
});

test('an old entry for a copy in another folder, or another program, is left as it is, even when reg.exe prints both the same', async () => {
  // Under the double-byte printing these two folders print identically, so only the exact
  // read can tell them apart.
  const mine = 'X:\\Profiles\\\u8a31\\AppData\\Local\\Programs\\Switchboard\\Switchboard.exe';
  const other = 'X:\\Profiles\\\u529f\\AppData\\Local\\Programs\\Switchboard\\Switchboard.exe';
  const fake = fakeReg({ [runId]: `"${other}"` }, { doubleByte: true });
  const printedMine = (await readStartupEntry({ platform: 'win32', reg: fakeReg({ [runId]: `"${mine}"` }, { doubleByte: true }).reg })).entry;
  assert.equal((await readStartupEntry({ platform: 'win32', reg: fake.reg })).entry, printedMine);
  const r = await repairStartupEntry({ target: { exePath: mine, appArgs: [] }, platform: 'win32', reg: fake.reg, tempFolder: tempDir('sb-startup-') });
  assert.deepEqual([r.oldEntryPresent, r.repaired], [false, false]);
  assert.deepEqual(adds(fake), [], 'another copy\'s entry is never written');
  for (const entry of ['"D:\\Old place\\Switchboard.exe"', `"${EXE}" --other`, `"${EXE.replace('Switchboard.exe', 'Other.exe')}"`, `"${HOME_EXE.replace('Jos\u00e9', 'Jose')}"`, `"${HOME_EXE.replace('Jos\u00e9', 'Josh')}"`]) {
    const elsewhere = fakeReg({ [runId]: entry }, { lossy: true });
    const e = await repairStartupEntry({ target: { exePath: entry.includes('Profiles') ? HOME_EXE : EXE, appArgs: [] }, platform: 'win32', reg: elsewhere.reg, tempFolder: tempDir('sb-startup-') });
    assert.deepEqual([e.oldEntryPresent, e.repaired, adds(elsewhere)], [false, false, []], entry);
  }
  // A checkout run by Electron is not the installed app, so it never repairs the app's entry.
  const checkout = await repairStartupEntry({ target: { exePath: 'C:\\dev\\electron.exe', appArgs: ['C:\\my checkout'] }, platform: 'win32', reg: fakeReg({ [runId]: `"${EXE}"` }).reg, tempFolder: tempDir('sb-startup-') });
  assert.equal(checkout.repaired, false);
  // Case is set aside, as Windows sets it aside in a path.
  const upper = fakeReg({ [runId]: `"${EXE.toUpperCase()}"` });
  assert.equal((await repairStartupEntry({ target: TARGET, platform: 'win32', reg: upper.reg, tempFolder: tempDir('sb-startup-') })).repaired, true);
});

test('when the exact read fails, the answer is unknown and nothing is written', async () => {
  for (const options of [{ exportRefused: true, doubleByte: true }, { exportWrongFile: true }, { exportFailsLate: true }, { exportNoFile: true }, { exportRefused: true, addRefused: true }]) {
    const folder = tempDir('sb-startup-');
    const fake = fakeReg({ [runId]: `"${DOUBLE_BYTE_EXE}"` }, options);
    const r = await repairStartupEntry({ target: { exePath: DOUBLE_BYTE_EXE, appArgs: [] }, platform: 'win32', reg: fake.reg, tempFolder: folder });
    assert.deepEqual([r.oldEntryPresent, r.repaired, adds(fake)], [false, false, []], JSON.stringify(options));
    assert.deepEqual(fs.readdirSync(folder), [], 'the file is removed on a failed read too');
  }
  const unknown = fakeReg({ [runId]: `"${EXE}"` }, { refused: true });
  const u = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: unknown.reg, tempFolder: tempDir('sb-startup-') });
  assert.deepEqual([u.oldEntryPresent, u.repaired, u.state.on], [false, false, null]);
  assert.equal(unknown.calls.filter((c) => c[0] === 'add').length, 0, 'nothing is written on a read that failed');
  assert.deepEqual(exports(unknown), [], 'an unknown listing is not followed by an exact read');
  for (const options of [{ exportNoFile: true }, { exportFailsLate: true }, { exportRefused: true }]) {
    assert.deepEqual(await readStartupEntryExact({ reg: fakeReg({ [runId]: `"${EXE}"` }, options).reg, tempFolder: tempDir('sb-startup-') }), { ok: false }, `${JSON.stringify(options)}: unknown, never a throw`);
  }
  assert.deepEqual(await readStartupEntryExact({ reg: fakeReg({ [runId]: `"${EXE}"` }).reg, tempFolder: tempDir('sb-startup-') }), { ok: true, entry: `"${EXE}"` });
  assert.deepEqual(await readStartupEntryExact({ reg: fakeReg().reg, tempFolder: tempDir('sb-startup-') }), { ok: true, entry: null }, 'no entry is an answer too');
});

test('the exact read goes in the system temp folder unless told otherwise', async () => {
  const folder = tempDir('sb-startup-');
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  process.env.TEMP = folder;
  process.env.TMP = folder;
  process.env.TMPDIR = folder;
  try {
    const fake = fakeReg({ [runId]: `"${EXE}"` });
    assert.equal((await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg })).repaired, true);
    assert.ok(exports(fake)[0][2].startsWith(folder), 'the file was written there');
    assert.deepEqual(fs.readdirSync(folder), [], 'and nothing is left behind');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('the exact read leaves nothing behind in a temp folder named outside ASCII, where most of the people it is for keep theirs', async () => {
  for (const name of ['José Müller', '許志明', 'ソラ 功']) {
    const folder = path.join(tempDir('sb-startup-'), name);
    fs.mkdirSync(folder);
    for (const options of [{}, { exportFailsLate: true }, { exportWrongFile: true }]) {
      const fake = fakeReg({ [runId]: `"${EXE}"` }, options);
      await readStartupEntryExact({ reg: fake.reg, tempFolder: folder });
      assert.equal(exports(fake).length, 1);
      assert.deepEqual(fs.readdirSync(folder), [], `${name} ${JSON.stringify(options)}: the list of start-up programs is gone`);
    }
  }
});

test('a repair Windows refuses leaves the old entry, and the start still stays quiet in case Windows made it', async () => {
  const fake = fakeReg({ [runId]: `"${EXE}"` }, { addRefused: true });
  const r = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg, tempFolder: tempDir('sb-startup-') });
  assert.deepEqual([r.oldEntryPresent, r.repaired, fake.run()], [true, false, `"${EXE}"`]);
});

test('the exact read runs only for an entry without the marker, never on the readings the screens ask for', async () => {
  const old = fakeReg({ [runId]: `"${EXE}"` });
  const reader = startupReader({ read: () => readStartupEntry({ platform: 'win32', reg: old.reg }) });
  for (let i = 0; i < 3; i += 1) await reader.fresh();
  await readStartupEntry({ platform: 'win32', reg: old.reg });
  assert.equal(reader.last().needsRepair, true);
  assert.deepEqual(exports(old), [], 'an entry without the marker is read the quick way by every screen');
  const marked = fakeReg({ [runId]: `"${EXE}" ${HIDDEN_FLAG}` });
  await repairStartupEntry({ target: TARGET, platform: 'win32', reg: marked.reg, tempFolder: tempDir('sb-startup-') });
  await writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg: marked.reg });
  await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fakeReg().reg, tempFolder: tempDir('sb-startup-') });
  assert.deepEqual(exports(marked), [], 'an entry with the marker, a change, or no entry needs no exact read');
  // A marker the printing hid is found in the exact text. The folder has a space, so it is
  // written in quotes, and its last letter prints as a mark and a backslash just before the
  // closing quote, which reads as an escaped quote: the quick reading loses the marker.
  const hidden = 'X:\\dev\\my \u30bd';
  const looksOld = fakeReg({ [runId]: startupCommand('X:\\dev\\electron.exe', [hidden]) }, { doubleByte: true });
  assert.equal((await readStartupEntry({ platform: 'win32', reg: looksOld.reg })).needsRepair, true, 'the printing hides the marker');
  looksOld.calls.length = 0;
  const h = await repairStartupEntry({ target: { exePath: 'X:\\dev\\electron.exe', appArgs: [hidden] }, platform: 'win32', reg: looksOld.reg, tempFolder: tempDir('sb-startup-') });
  assert.equal(exports(looksOld).length, 1, 'so the entry is read exactly, once');
  assert.deepEqual([h.repaired, h.oldEntryPresent, adds(looksOld)], [false, false, []], 'and, having the marker, it is not written and cannot keep this start quiet');
});

test('the exact read takes this program\'s value from the export file, quotes and backslashes undone', () => {
  const file = (body) => `Windows Registry Editor Version 5.00\r\n\r\n${body}`;
  const run = '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]';
  const text = file(`${run}\r\n"Other"="\\"C:\\\\x.exe\\""\r\n"${LOGIN_ITEM_NAME}"="\\"X:\\\\\u8a31 Jos\u00e9\\\\S.exe\\" --hidden"\r\n\r\n[${run.slice(1, -1)}\\Sub]\r\n"${LOGIN_ITEM_NAME}"="elsewhere"\r\n`);
  assert.equal(exportedValue(text), `"X:\\\u8a31 Jos\u00e9\\S.exe" --hidden`);
  assert.equal(exportedValue(file(`${run}\r\n"Other"="x"\r\n\r\n[${run.slice(1, -1)}\\Sub]\r\n"${LOGIN_ITEM_NAME}"="elsewhere"\r\n`)), null, 'a value in a key below is not this key\'s');
  assert.equal(exportedValue(file(`${run}\r\n"${LOGIN_ITEM_NAME.toUpperCase()}"="x"\r\n`)), 'x', 'value names ignore case');
  assert.equal(exportedValue(file(`${run}\r\n"${LOGIN_ITEM_NAME}"=hex(2):43,00,3a,00\r\n`)), null, 'a value that is not plain text is not an entry Switchboard wrote');
  assert.equal(exportedValue(file('[HKEY_CURRENT_USER\\Other]\r\n')), undefined, 'a file without the key says nothing');
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  assert.equal(regExportText(bytes), text);
  assert.equal(regExportText(Buffer.from(text, 'utf8')), null, 'only the UTF-16 file reg.exe writes is exact');
  assert.equal(regExportText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('something else', 'utf16le')])), null);
  assert.equal(regExportText(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le')])), null, 'the byte order mark must be the one reg.exe writes');
  assert.equal(regExportText(text), null, 'text that never was a file says nothing');
});

test('an old entry Windows has switched off is repaired, but cannot have made this start', async () => {
  const fake = fakeReg({ [runId]: `"${EXE}"`, [approvedId]: '030000000000000000000000' });
  const r = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg, tempFolder: tempDir('sb-startup-') });
  assert.equal(r.repaired, true);
  assert.equal(r.oldEntryPresent, false, 'Windows does not start an entry it has switched off, so this start was a person');
  assert.equal(fake.approved(), '030000000000000000000000', 'and it stays switched off');
});

test('an entry read exactly starts this program only when every word is the same, letter case and quotes aside', () => {
  assert.equal(entryStartsTarget(`"${EXE}"`, TARGET), true);
  assert.equal(entryStartsTarget(EXE.toLowerCase(), TARGET), false, 'unquoted, a path with a space is two words');
  assert.equal(entryStartsTarget(`"${EXE.toLowerCase()}" ${HIDDEN_FLAG}`, TARGET), true, 'Windows paths ignore case');
  assert.equal(entryStartsTarget(`"${HOME_EXE.replace('é', 'e')}"`, { exePath: HOME_EXE }), false, 'a near letter is another folder');
  assert.equal(entryStartsTarget(`"${HOME_EXE.replace('é', '�')}"`, { exePath: HOME_EXE }), false, 'and so is a mark');
  assert.equal(entryStartsTarget(`"${EXE}" --other`, TARGET), false, 'other arguments are another program\'s start');
  assert.equal(entryStartsTarget(`"C:\\dev\\electron.exe" "C:\\my checkout"`, { exePath: 'C:\\dev\\electron.exe', appArgs: ['C:\\my checkout'] }), true);
  assert.equal(entryStartsTarget(`"${EXE}"`, {}), false);
  assert.equal(entryStartsTarget(null, TARGET), false, 'no entry starts nothing');
});

test('the start-up entry is read again when asked, at most once in the age given, and a change is told', async () => {
  let clock = 0;
  let answer = { supported: true, on: false, disabledByWindows: false };
  let reads = 0;
  const changes = [];
  const reader = startupReader({ read: async () => { reads += 1; return answer; }, onChange: (s) => changes.push(s.on), now: () => clock });
  reader.set({ supported: true, on: false, disabledByWindows: false });
  assert.deepEqual(changes, [], 'what the app read itself is not announced');
  answer = { supported: true, on: true, disabledByWindows: false };
  await reader.fresh({ maxAgeMs: 5000 });
  assert.equal(reads, 0, 'a reading younger than the age given is used as it is');
  clock = 6000;
  assert.equal((await reader.fresh({ maxAgeMs: 5000 })).on, true, 'turned on from the command line');
  assert.deepEqual(changes, [true], 'and every screen is told');
  clock = 20000;
  await Promise.all([reader.fresh(), reader.fresh(), reader.fresh()]);
  assert.equal(reads, 2, 'readings asked for at once share one reg.exe run');
  assert.deepEqual(changes, [true], 'nothing changed, nothing told');
  const failing = startupReader({ read: async () => { throw new Error('gone'); }, onChange: (s) => changes.push(s.on) });
  assert.equal((await failing.fresh()).on, null, 'a reading that fails is unknown');
  assert.equal(failing.last().on, null);
});

test('the installer leaves its file just before it starts the app, under the name the app looks for', () => {
  // Read with its comments taken out, so a line commented out there fails here.
  const nsh = installerScriptWithoutComments(fs.readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8'));
  const custom = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInstall')));
  assert.ok(custom.includes(`  ClearErrors\n  FileOpen $1 "$INSTDIR\\${INSTALLER_MARKER}" w\n  \${IfNot} \${Errors}\n    FileWrite $1 "1"\n    FileClose $1\n  \${EndIf}\n`), 'written into the install folder inside customInstall, which runs before the installer starts the app, and closed');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build.nsis.runAfterFinish, true, 'the installer still starts the app after installing; the file is what keeps that start quiet');
  assert.equal(pkg.build.appId, LOGIN_ITEM_NAME);
});

// How src/main.js uses the decisions above. main.js needs Electron to run, so these are
// read at source, as test/ui-cards.test.js reads the Accounts wiring: without them the
// decisions could all pass their own tests while the app never acted on one.
// Read with its comments taken out, so a pinned line that is commented out fails here.
const MAIN = withoutComments(fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8'));
const START = MAIN.slice(MAIN.indexOf('app.whenReady().then(async () => {'));

test('the first start is judged from the records as they were before this start registered any account', () => {
  const judged = START.indexOf('const setUpBefore = wasSetUpBefore({ accountCount: registry().accounts.length, windowBounds: startSettings.windowBounds });');
  assert.ok(judged > 0, 'main.js asks wasSetUpBefore at start');
  assert.ok(judged < START.indexOf('detectDefaults('), 'before the sign-ins found on this computer are registered');
  const registered = START.indexOf('registerFoundAccounts(reg, found, { newInstall: !setUpBefore })');
  assert.ok(registered > 0, 'the found sign-ins are registered through core, told whether this is a new install');
  assert.ok(judged < registered);
});

test('a start opens the window only when core says so, and no save before the tray can throw out of the start', () => {
  // What the start decides is in core/app-actions.js (judgeStart), run and pinned by
  // test/app-actions.test.js; these are the two lines around it.
  assert.match(START, /createWindow\(\);\n\s+if \(atStart\.open\) showWindow\(\);/, 'the first start, or a person\'s, shows the window');
  assert.match(MAIN, /app\.on\('second-instance', \(_e, argv\) => \{ if \(secondStartShowsWindow\(argv\)\) showWindow\(\); \}\);/);
  assert.equal(START.slice(0, START.indexOf('tray = new Tray(')).match(/\bsaveSettings\(/g), null, 'the marks go through saveSettingsOrSay, so a settings file that cannot be written cannot stop the tray');
});

// Last in this file: it puts the pretend registry in place of reg.exe for this whole
// process, so runReg itself can be run without ever reaching this computer's registry.
test('reg.exe that cannot be started answers with no exit code, and never throws', async () => {
  const file = path.join(tempDir('sb-startup-'), 'registry.json');
  const registry = (options, values = {}) => fs.writeFileSync(file, JSON.stringify({ values, options, calls: [] }));
  registry({ failing: true });
  process.env.SB_TEST_FAKE_REGISTRY = file;
  await import('../test-support/fake-reg-preload.mjs');
  const { spawn } = await import('node:child_process');
  assert.match(String(spawn), /regAnswer/, 'reg.exe is the pretend one before anything is run');
  assert.deepEqual(await runReg(['query', RUN_KEY]), { code: null, stdout: '' }, 'reg.exe went missing');
  registry({ spawnThrows: true });
  assert.deepEqual(await runReg(['query', RUN_KEY]), { code: null, stdout: '' }, 'starting it was refused');
  registry({}, { [runId]: `"${EXE}"` });
  const listed = await runReg(['query', RUN_KEY]);
  assert.equal(listed.code, 0);
  assert.equal(regValue(listed.stdout), `"${EXE}"`, 'and what it prints is collected');
});
