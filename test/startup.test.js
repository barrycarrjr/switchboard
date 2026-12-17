import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  HIDDEN_FLAG,
  INSTALLER_MARKER,
  INSTALLER_MARKER_MAX_AGE_MS,
  LOGIN_ITEM_NAME,
  RUN_KEY,
  STILL_RUNNING_NOTICE,
  approvedSaysOff,
  entryStartsTarget,
  readStartupEntry,
  readsAs,
  regValue,
  repairStartupEntry,
  repairedStartupEntry,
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
import { APPROVED_ID as approvedId, RUN_ID as runId, fakeReg } from '../test-support/fake-registry.js';

const EXE = 'C:\\Program Files\\Switchboard\\Switchboard.exe';
const TARGET = { exePath: EXE, appArgs: [] };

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
  await assert.rejects(writeStartupEntry(true, { exePath: null, platform: 'win32', reg: fake.reg }), /installed Switchboard/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'linux', reg: fake.reg }), /only available on Windows/);
  await assert.rejects(writeStartupEntry(true, { exePath: EXE, platform: 'win32', reg: fakeReg({}, { failing: true }).reg }), /did not accept/);
});

test('the repair at start adds the marker to an old entry and says it found one', async () => {
  const fake = fakeReg({ [runId]: `"${EXE}"` });
  const r = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg });
  assert.equal(r.oldEntryPresent, true);
  assert.equal(r.repaired, true);
  assert.equal(r.state.needsRepair, false, 'the state handed on is the one read after the repair');
  assert.equal(fake.run(), `"${EXE}" ${HIDDEN_FLAG}`);
  const again = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg });
  assert.equal(again.oldEntryPresent, false, 'the next start finds nothing to repair');
  assert.equal(fake.calls.filter((c) => c[0] === 'add').length, 1);
  const none = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fakeReg().reg });
  assert.deepEqual([none.oldEntryPresent, none.repaired], [false, false], 'no entry, nothing written: Start with Windows stays off');
});

// A Windows user folder named with a letter outside plain ASCII, and a space. reg.exe
// prints it in the console's code page, so Node reads the letters back changed.
const HOME_EXE = 'X:\\Profiles\\Jos\u00e9 M\u00fcller\\AppData\\Local\\Programs\\Switchboard\\Switchboard.exe';

test('the repair writes the program the app knows, so a folder name outside ASCII comes through unchanged', async () => {
  for (const printing of [{ lossy: true }, { bestFit: true }]) {
    const fake = fakeReg({ [runId]: `"${HOME_EXE}"` }, printing);
    const r = await repairStartupEntry({ target: { exePath: HOME_EXE, appArgs: [] }, platform: 'win32', reg: fake.reg });
    assert.equal(r.repaired, true, JSON.stringify(printing));
    assert.equal(r.oldEntryPresent, true);
    const writes = fake.calls.filter((c) => c[0] === 'add').map((c) => c[c.indexOf('/d') + 1]);
    assert.deepEqual(writes, [`"${HOME_EXE}" ${HIDDEN_FLAG}`], 'the accented letters are written as they are, never as reg.exe printed them');
    assert.ok(!writes[0].includes('\ufffd'));
  }
});

test('an old entry for some other program is left as it is, and an unknown read writes nothing', async () => {
  const elsewhere = fakeReg({ [runId]: '"D:\\Old place\\Switchboard.exe"' });
  const r = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: elsewhere.reg });
  assert.deepEqual([r.oldEntryPresent, r.repaired], [false, false], 'it cannot have started this run, and rewriting it would move where it points');
  assert.equal(elsewhere.calls.filter((c) => c[0] === 'add').length, 0);
  // A checkout run by Electron is not the installed app, so it never repairs the app's entry.
  const checkout = await repairStartupEntry({ target: { exePath: 'C:\\dev\\electron.exe', appArgs: ['C:\\my checkout'] }, platform: 'win32', reg: fakeReg({ [runId]: `"${EXE}"` }).reg });
  assert.equal(checkout.repaired, false);
  const unknown = fakeReg({ [runId]: `"${EXE}"` }, { refused: true });
  const u = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: unknown.reg });
  assert.deepEqual([u.oldEntryPresent, u.repaired, u.state.on], [false, false, null]);
  assert.equal(unknown.calls.filter((c) => c[0] === 'add').length, 0, 'nothing is written on a read that failed');
});

test('an old entry Windows has switched off is repaired, but cannot have made this start', async () => {
  const fake = fakeReg({ [runId]: `"${EXE}"`, [approvedId]: '030000000000000000000000' });
  const r = await repairStartupEntry({ target: TARGET, platform: 'win32', reg: fake.reg });
  assert.equal(r.repaired, true);
  assert.equal(r.oldEntryPresent, false, 'Windows does not start an entry it has switched off, so this start was a person');
  assert.equal(fake.approved(), '030000000000000000000000', 'and it stays switched off');
});

test('a path as reg.exe printed it is matched against the path the app knows, letters outside ASCII aside', () => {
  assert.equal(readsAs('X:\\Profiles\\Jos\ufffd M\ufffdller\\S.exe', 'X:\\Profiles\\Jos\u00e9 M\u00fcller\\S.exe'), true);
  assert.equal(readsAs('X:\\Profiles\\Jose Muller\\S.exe', 'X:\\Profiles\\Jos\u00e9 M\u00fcller\\S.exe'), true);
  assert.equal(readsAs('c:\\program files\\switchboard\\switchboard.exe', EXE), true, 'Windows paths ignore case');
  assert.equal(readsAs('X:\\Profiles\\Jos\ufffd\\Other\\S.exe', 'X:\\Profiles\\Jos\u00e9 M\u00fcller\\S.exe'), false);
  assert.equal(readsAs('X:\\Profiles\\Jo\\x\\S.exe', 'X:\\Profiles\\Jo\u00e9\\S.exe'), false, 'a lost letter never stands for a folder separator');
  assert.equal(entryStartsTarget(`"${EXE}"`, TARGET), true);
  assert.equal(entryStartsTarget(`"${EXE}" --other`, TARGET), false, 'other arguments are another program\'s start');
  assert.equal(entryStartsTarget(`"C:\\dev\\electron.exe" "C:\\my checkout"`, { exePath: 'C:\\dev\\electron.exe', appArgs: ['C:\\my checkout'] }), true);
  assert.equal(entryStartsTarget(`"${EXE}"`, {}), false);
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
  const nsh = fs.readFileSync(new URL('../build/installer.nsh', import.meta.url), 'utf8');
  const custom = nsh.slice(nsh.indexOf('!macro customInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customInstall')));
  assert.match(custom, new RegExp(`FileOpen \\$\\d+ "\\$INSTDIR\\\\${INSTALLER_MARKER}" w`), 'written into the install folder inside customInstall, which runs before the installer starts the app');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.build.nsis.runAfterFinish, true, 'the installer still starts the app after installing; the file is what keeps that start quiet');
  assert.equal(pkg.build.appId, LOGIN_ITEM_NAME);
});

// How src/main.js uses the decisions above. main.js needs Electron to run, so these are
// read at source, as test/ui-cards.test.js reads the Accounts wiring: without them the
// decisions could all pass their own tests while the app never acted on one.
const MAIN = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const START = MAIN.slice(MAIN.indexOf('app.whenReady().then(async () => {'));

test('the first start is judged from the records as they were before this start registered any account', () => {
  const judged = START.indexOf('const setUpBefore = wasSetUpBefore({ accountCount: registry().accounts.length, windowBounds: startSettings.windowBounds });');
  assert.ok(judged > 0, 'main.js asks wasSetUpBefore at start');
  assert.ok(judged < START.indexOf('detectDefaults('), 'before the sign-ins found on this computer are registered');
  assert.ok(judged < START.indexOf('addAccount(reg, f)'));
});

test('the start repairs an old entry from this program\'s own path and opens the window only when windowAtStart says so', () => {
  assert.match(START, /const repair = await repairStartupEntry\(\{ target: startupTarget\(\) \}\)/);
  assert.match(START, /oldEntryPresent: repair\.oldEntryPresent,/, 'what the repair found reaches the decision');
  assert.match(START, /starter: startedBy\(process\.argv, \{ installerMarkerAgeMs: takeInstallerMarker\(\) \}\),/);
  assert.match(START, /createWindow\(\);\n\s+if \(atStart\.open\) showWindow\(\);/, 'the first start, or a person\'s, shows the window');
  assert.match(MAIN, /app\.on\('second-instance', \(_e, argv\) => \{ if \(secondStartShowsWindow\(argv\)\) showWindow\(\); \}\);/);
});

test('the start saves its marks before the tray exists, and a save that fails cannot stop the tray', () => {
  const saved = START.indexOf("if (marks) saveSettingsOrSay({ ...latest, ...marks }, 'the first-start marks');");
  assert.ok(saved > 0, 'the marks from startMarks are saved through saveSettingsOrSay');
  assert.match(START, /const marks = startMarks\(latest, \{ \.\.\.atStart, panel: panelAtStart\(/);
  assert.ok(saved < START.indexOf('tray = new Tray('), 'which is why a failure there is caught');
  assert.equal(START.slice(0, START.indexOf('tray = new Tray(')).match(/\bsaveSettings\(/g), null, 'no save before the tray can throw out of the start');
});

test('the first close of the window shows the still running notice, once, and a failed save cannot break the close', () => {
  const close = MAIN.slice(MAIN.indexOf("win.on('close', (e) => {"), MAIN.indexOf("win.on('closed'"));
  assert.match(close, /win\.hide\(\);\n\s+stillRunningNotice\(\);/, 'the close handler calls the notice');
  const notice = MAIN.slice(MAIN.indexOf('function stillRunningNotice() {'), MAIN.indexOf('const DEFAULT_FLYOUT_WIDTH'));
  assert.match(notice, /showsStillRunningNotice\(\{ noticeShown: settings\.stillRunningNoticeShown, quitting, shownThisRun: stillRunningShownThisRun \}\)/);
  assert.match(notice, /saveSettingsOrSay\(\{ \.\.\.settings, stillRunningNoticeShown: true \}/);
  assert.doesNotMatch(notice, /\bsaveSettings\(/, 'a bare save would throw out of the close listener');
  assert.match(notice, /new Notification\(\{ title: STILL_RUNNING_NOTICE\.title, body: STILL_RUNNING_NOTICE\.body \}\)\.show\(\);/);
});
