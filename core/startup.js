import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * How Switchboard starts: the "Start with Windows" entry, whether a start opens the
 * window, and the one notice shown the first time the window is closed.
 *
 * The window, the tray menu and the command line all read and write the start-up entry
 * through `readStartupEntry` and `writeStartupEntry` here, so the three can never disagree
 * about whether Switchboard starts with Windows or about what the entry says. The
 * decisions about a start are pure functions, because none of them can be photographed:
 * the tray, a Windows notification and the first start only exist on a real desktop.
 */

// The value name in the user's Run key: the app id from package.json (`build.appId`),
// which is also the AppUserModelId, and the name Electron's own login item used, so an
// entry an older version wrote is found and repaired rather than doubled.
// test/gateway.test.js holds the two equal.
export const LOGIN_ITEM_NAME = 'io.switchboard.app';
export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
// Where Windows records that a start-up entry was switched off in Task Manager or in
// Settings, Apps, Startup. The Run entry stays when that happens, so reading only the Run
// key would report "on" for an entry Windows will not start.
export const APPROVED_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';

/**
 * The marker a start by Windows at sign-in carries. A start by a person (the desktop or
 * Start menu shortcut) has none, which is how the two are told apart: one opens the window
 * and the other stays quiet by the clock.
 */
export const HIDDEN_FLAG = '--hidden';
// What the installer passes when electron-builder's updater runs it, and what our own
// installer leaves a file for (see `installerMarkerName`): a start made by the installer,
// not by a person.
export const UPDATED_FLAG = '--updated';

/**
 * The file build/installer.nsh writes beside Switchboard.exe just before the installer
 * starts the app. The installer starts it the same way a shortcut would, with no marker,
 * so without this an update or a re-install would open the window on a computer that is
 * already set up. The app removes the file at start.
 */
export const INSTALLER_MARKER = 'started-by-setup';
// A marker older than this was left by an install that did not start the app (a silent
// install), so it says nothing about the start reading it, which may be a person days later.
export const INSTALLER_MARKER_MAX_AGE_MS = 10 * 60 * 1000;

/**
 * The second line under "Start with Windows", for the states the switch alone cannot show,
 * or null when the switch says it all. Settings, General and the Getting started panel both
 * draw it, so the two cannot word the same state differently.
 */
export function startWithWindowsNote(st) {
  if (!st || st.supported === false) return 'Only on Windows.';
  if (st.on === null || st.on === undefined) return 'Switchboard could not read whether it starts with Windows.';
  if (st.disabledByWindows) return 'Windows has it switched off under Startup apps. Turning it on here turns it back on.';
  return null;
}

/** The notice shown the first time the window is closed, once ever. */
export const STILL_RUNNING_NOTICE = {
  title: 'Switchboard is still running',
  body: 'It lives by the clock, sometimes behind the small arrow. Click the S icon to see your usage. Double-click it to open Switchboard.',
};

/** One argument as Windows reads it back from a command line: quoted when it has a space or a quote. */
function quoteArg(arg) {
  const s = String(arg);
  return /[\s"]/.test(s) || s === '' ? `"${s.replace(/"/g, '\\"')}"` : s;
}

/**
 * The text of the start-up entry: the program, any arguments it needs (a checkout run by
 * Electron needs the app folder), then the marker. The program is always quoted, as
 * Electron quoted it, because an install folder usually has a space in it.
 */
export function startupCommand(exePath, appArgs = []) {
  return [`"${exePath}"`, ...appArgs.map(quoteArg), HIDDEN_FLAG].join(' ');
}

/**
 * The words of a command line, honouring double quotes. Enough for what a Run entry holds
 * (a program and a few arguments); not a full reading of Windows' quoting rules.
 */
export function splitCommandLine(text) {
  const words = [];
  let current = '';
  let inQuotes = false;
  let started = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === '"') { current += '"'; i += 1; started = true; continue; }
    if (c === '"') { inQuotes = !inQuotes; started = true; continue; }
    if (!inQuotes && /\s/.test(c)) {
      if (started) { words.push(current); current = ''; started = false; }
      continue;
    }
    current += c;
    started = true;
  }
  if (started) words.push(current);
  return words;
}

/**
 * What an existing start-up entry should say instead, or null when it is already right.
 *
 * Every entry written before the marker existed (by Electron's login item, or by
 * `switchboard gateway provision-client`) starts Switchboard with no marker, which a new
 * version would read as a person starting it and open the window at every sign-in. The
 * answer keeps the program and arguments the entry already had, with the marker added.
 * It is used to tell whether an entry needs the marker; the repair itself writes the entry
 * from the program the app knows (repairStartupEntry), never from the entry as read.
 */
export function repairedStartupEntry(entry) {
  if (typeof entry !== 'string' || !entry.trim()) return null;
  const words = splitCommandLine(entry.trim());
  if (!words.length || words.slice(1).includes(HIDDEN_FLAG)) return null;
  return startupCommand(words[0], words.slice(1));
}

/**
 * Who started this run, from its own command line and the installer's marker file.
 * 'windows': the start-up entry at sign-in. 'installer': the installer, after an install
 * or an update. 'person': anything else, which is a shortcut, the Start menu, or a typed
 * command. `installerMarkerAgeMs` is how old the installer's file is, or null when there
 * is none.
 */
export function startedBy(argv = [], { installerMarkerAgeMs = null } = {}) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes(HIDDEN_FLAG)) return 'windows';
  if (args.includes(UPDATED_FLAG)) return 'installer';
  if (Number.isFinite(installerMarkerAgeMs) && installerMarkerAgeMs >= 0 && installerMarkerAgeMs < INSTALLER_MARKER_MAX_AGE_MS) return 'installer';
  return 'person';
}

/**
 * Whether this computer was using Switchboard before the first-start mark existed. Read
 * from the records as they were BEFORE this start registered anything: the app registers
 * the sign-ins it finds for installed tools on every start, so counting after that would
 * call every new install "already set up". A saved window size means the window has been
 * open before, which is the other thing a new install cannot have.
 */
export function wasSetUpBefore({ accountCount = 0, windowBounds = null } = {}) {
  return accountCount > 0 || Boolean(windowBounds);
}

/**
 * Whether the main window opens by itself at this start, and which saved marks to set.
 *
 * - The very first start opens it, whoever made the start: a new person has nothing else
 *   to go on but an icon Windows often hides. A computer that already holds Switchboard
 *   records counts as past its first start, so an update does not open the window for
 *   everyone who already uses it.
 * - After that, a start by a person opens it, and a start by Windows or by the installer
 *   stays quiet.
 * - `oldEntryPresent` is a start-up entry for this program written before the marker
 *   existed, found at this start (and repaired by it). Windows starts such an entry with no
 *   marker, exactly as a person does, so the start that finds it cannot be told apart and
 *   stays quiet. Otherwise an existing user would get the window at their next sign-in
 *   because of the update. If Windows refuses the repair, every start that finds the old
 *   entry stays quiet the same way; a second double-click still shows the window.
 *
 * Returns `{ open, firstStart, markFirstStart, markNoticeShown }`: the two marks to save
 * as done (when they are not already), so the decision and what it remembers stay together.
 */
export function windowAtStart({ starter = 'person', firstStartDone = false, setUpBefore = false, oldEntryPresent = false, noticeShown = false } = {}) {
  const firstStart = !firstStartDone && !setUpBefore;
  const open = firstStart || (starter === 'person' && !oldEntryPresent);
  return {
    open,
    firstStart,
    markFirstStart: !firstStartDone,
    // Someone who used Switchboard before this version has closed the window many times;
    // the notice teaching where it went is for a new person only.
    markNoticeShown: !noticeShown && setUpBefore && !firstStartDone,
  };
}

/**
 * Whether a second start, made while Switchboard is already running, brings the window
 * forward. A person double-clicking the shortcut again always gets it; a start by Windows
 * (which only happens if the first was started some other way before sign-in finished)
 * does not.
 */
export function secondStartShowsWindow(argv = []) {
  return startedBy(argv) !== 'windows';
}

/**
 * Whether closing the window now shows the "still running" notice: only the first time,
 * ever, and never when the close is part of quitting. `shownThisRun` covers a settings
 * file that cannot be written: the saved mark then never sticks, and without it the
 * notice would come back at every close.
 */
export function showsStillRunningNotice({ noticeShown = false, quitting = false, shownThisRun = false } = {}) {
  return !noticeShown && !quitting && !shownThisRun;
}

/** Run reg.exe and collect what it printed. Never rejects: a failure to start is code null. */
export function runReg(args) {
  return new Promise((resolve) => {
    let stdout = '';
    let child;
    try {
      child = spawn('reg.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve({ code: null, stdout: '' });
      return;
    }
    child.stdout.on('data', (d) => { stdout += d; });
    child.on('error', () => resolve({ code: null, stdout }));
    child.on('close', (code) => resolve({ code, stdout }));
  });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The data of one value in `reg query` output, or null when the output does not hold it. */
export function regValue(stdout, name = LOGIN_ITEM_NAME) {
  const m = new RegExp(`^\\s*${escapeRe(name)}\\s+REG_\\w+\\s+(.*?)\\s*$`, 'mi').exec(String(stdout ?? ''));
  return m ? m[1] : null;
}

/**
 * Whether a StartupApproved value says the entry was switched off. Windows writes 12
 * bytes; the first is even when the entry may run (02, 06) and odd when a person turned
 * it off (03, 07).
 */
export function approvedSaysOff(hex) {
  const first = parseInt(String(hex ?? '').trim().slice(0, 2), 16);
  return Number.isFinite(first) && (first & 1) === 1;
}

/** The answer when the start-up entry could not be read: unknown, never off. */
const UNKNOWN = Object.freeze({ supported: true, on: null, entry: null, disabledByWindows: false, needsRepair: false });

/**
 * Whether Switchboard starts with Windows, read from the Run key and Windows' own record
 * of entries a person switched off.
 *
 * `{ supported, on, entry, disabledByWindows, needsRepair }`. `on` is null when the answer
 * could not be read, which every screen shows as unknown rather than as off. `supported`
 * is false away from Windows.
 *
 * The whole Run key is listed rather than the one value asked for, because reg.exe exits
 * 1 both for "no such value" and for "the read was refused" (a policy, a permission), and
 * only the first means off. Listing the key fails only when the key cannot be read, so a
 * listing without our value is a real "off" and a failed listing is unknown.
 *
 * `entry` is the text as reg.exe printed it. reg.exe prints in the console's code page, so
 * a letter outside plain ASCII in a folder name may come back changed, and in a double-byte
 * code page (Japanese, Chinese) part of one letter can even come back as a backslash. That
 * is good enough for what every screen needs, which is on, off or unknown and whether the
 * marker is there (plain ASCII always comes through), but never for telling whose entry
 * it is or for writing back: the repair reads the entry exactly first
 * (readStartupEntryExact).
 */
export async function readStartupEntry({ platform = process.platform, reg = runReg } = {}) {
  if (platform !== 'win32') return { supported: false, on: false, entry: null, disabledByWindows: false, needsRepair: false };
  const run = await reg(['query', RUN_KEY]);
  if (run.code !== 0) return { ...UNKNOWN };
  const entry = regValue(run.stdout);
  if (!entry) return { supported: true, on: false, entry: null, disabledByWindows: false, needsRepair: false };
  // A failed read here is taken as "not switched off". reg.exe has just read the Run key,
  // so it can read this part of the registry; what usually fails is that Windows has not
  // made the StartupApproved key yet, which it does the first time an entry is switched off.
  const approved = await reg(['query', APPROVED_KEY, '/v', LOGIN_ITEM_NAME]);
  const disabledByWindows = approved.code === 0 && approvedSaysOff(regValue(approved.stdout));
  return { supported: true, on: !disabledByWindows, entry, disabledByWindows, needsRepair: repairedStartupEntry(entry) !== null };
}

/**
 * Write the Run value that starts `exePath` (with `appArgs`, then the marker). The one
 * place the value is written: turning the switch on and repairing an old entry both come
 * here, so both write the program the app knows exactly, from its own path, and neither
 * ever writes back text read from reg.exe.
 */
async function putStartupEntry({ exePath, appArgs = [] }, reg) {
  const wrote = await reg(['add', RUN_KEY, '/v', LOGIN_ITEM_NAME, '/t', 'REG_SZ', '/d', startupCommand(exePath, appArgs), '/f']);
  if (wrote.code !== 0) throw new Error('Windows did not accept the start-up entry.');
}

/**
 * Turn "Start with Windows" on or off, then read it back, so the answer is what Windows
 * now holds rather than what was asked for.
 *
 * On: writes the entry with the marker, and removes any record that the entry was switched
 * off in Task Manager, because a person who turns it on here means it to run. Off: removes
 * both. `exePath` is the program to start; `appArgs` what it needs before the marker.
 */
export async function writeStartupEntry(on, { exePath, appArgs = [], platform = process.platform, reg = runReg } = {}) {
  if (platform !== 'win32') throw new Error('Start with Windows is only available on Windows.');
  if (on) {
    if (!exePath) throw new Error('Only the installed Switchboard can start with Windows.');
    await putStartupEntry({ exePath, appArgs }, reg);
    await reg(['delete', APPROVED_KEY, '/v', LOGIN_ITEM_NAME, '/f']);
  } else {
    // A value that is already gone is the state asked for, so a failed delete is judged
    // by reading back below rather than by its exit code.
    await reg(['delete', RUN_KEY, '/v', LOGIN_ITEM_NAME, '/f']);
    await reg(['delete', APPROVED_KEY, '/v', LOGIN_ITEM_NAME, '/f']);
  }
  const now = await readStartupEntry({ platform, reg });
  if (now.on === null) throw new Error('Switchboard could not read the start-up entry back to check the change.');
  if (now.on !== Boolean(on)) throw new Error(on ? 'Windows did not keep the start-up entry.' : 'Windows still has the start-up entry.');
  return now;
}

// The registry root as `reg export` writes it in a section header.
const exportKeyName = (key) => key.replace(/^HKCU\\/i, 'HKEY_CURRENT_USER\\');

// One quoted string in a .reg file, where a backslash is written \\ and a quote \".
const REG_STRING = '"((?:[^"\\\\]|\\\\.)*)"';
const unescapeRegString = (s) => s.replace(/\\(.)/g, '$1');

/**
 * The data of value `name` in the section for `key` of a file `reg export` wrote, as
 * text. `undefined` when the file has no section for the key (so it says nothing), null
 * when the section has no such value, or when the value is not plain text (an expandable
 * string or a number is written as hex, and no entry Switchboard or Electron wrote is one).
 * Only the key's own section is read: an export also holds every key under it.
 */
export function exportedValue(text, { key = RUN_KEY, name = LOGIN_ITEM_NAME } = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  const header = `[${exportKeyName(key)}]`.toLowerCase();
  const start = lines.findIndex((l) => l.trim().toLowerCase() === header);
  if (start < 0) return undefined;
  const valueLine = new RegExp(`^${REG_STRING}=(.*)$`);
  const plain = new RegExp(`^${REG_STRING}\\s*$`);
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('[')) break;
    const m = valueLine.exec(line);
    // Value names are compared as Windows compares them, letter case aside.
    if (!m || unescapeRegString(m[1]).toLowerCase() !== name.toLowerCase()) continue;
    const data = plain.exec(m[2]);
    return data ? unescapeRegString(data[1]) : null;
  }
  return null;
}

/**
 * The text of a file `reg export` wrote, or null when it is not the UTF-16 file reg.exe
 * writes (which starts with the byte order mark FF FE). Only that file holds every letter
 * exactly, whatever language Windows is set to.
 */
export function regExportText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 2 || buffer[0] !== 0xff || buffer[1] !== 0xfe) return null;
  const text = buffer.subarray(2).toString('utf16le');
  return text.startsWith('Windows Registry Editor Version 5.00') ? text : null;
}

/**
 * The start-up entry exactly as Windows holds it, letter for letter in any language:
 * `{ ok: true, entry }` (entry null when there is none), or `{ ok: false }` when it could
 * not be read that way, which the caller treats as unknown.
 *
 * reg.exe can only print in the console's code page (see readStartupEntry), but
 * `reg export` writes the whole Run key to a UTF-16 file. The file goes in a folder of
 * its own in the system temp folder and is removed straight after, whatever happens,
 * because it lists every program this person starts with Windows. It costs a file and a
 * reg.exe run, so only the repair at start asks for it, and only for an entry that is
 * there and has no marker yet.
 */
export async function readStartupEntryExact({ reg = runReg, tempFolder = os.tmpdir() } = {}) {
  let folder = null;
  let file = null;
  try {
    folder = fs.mkdtempSync(path.join(tempFolder, 'switchboard-startup-read-'));
    file = path.join(folder, 'run.reg');
    const run = await reg(['export', RUN_KEY, file, '/y']);
    if (run.code !== 0) return { ok: false };
    const text = regExportText(fs.readFileSync(file));
    const entry = text === null ? undefined : exportedValue(text);
    return entry === undefined ? { ok: false } : { ok: true, entry };
  } catch {
    return { ok: false };
  } finally {
    if (folder) removeExportFolder(folder, file);
  }
}

/**
 * Remove the export's file and its folder. Removing the folder with everything in it
 * (fs.rmSync with `recursive`) has been seen to return without an error and leave both in
 * place when the path holds a letter outside plain ASCII (Node 25 on Windows), and the temp
 * folder of a person whose user folder is named that way has such a path. So the file and
 * then the empty folder are removed one at a time, which works there too, and the removal
 * of everything is only for a folder that somehow holds more. Nothing else in the app
 * would ever remove it.
 */
function removeExportFolder(folder, file) {
  try { fs.unlinkSync(file); } catch { /* never written, or already gone */ }
  try {
    fs.rmdirSync(folder);
  } catch {
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* nothing more can be done from here */ }
  }
}

/**
 * Whether an entry, read exactly, starts this program: its program and its arguments (the
 * marker aside) are the ones `target` would write. Compared letter for letter, with only
 * letter case set aside, as Windows sets it aside in a path, and the quotes around each
 * word. There is no near match of any kind: an entry for another program, another
 * folder or another copy is never taken for this one.
 */
export function entryStartsTarget(entry, { exePath, appArgs = [] } = {}) {
  if (typeof entry !== 'string' || !exePath) return false;
  const words = splitCommandLine(entry.trim()).filter((w) => w !== HIDDEN_FLAG);
  if (!words.length || words.length !== 1 + appArgs.length) return false;
  const same = (a, b) => a.toLowerCase() === String(b).toLowerCase();
  return same(words[0], exePath) && appArgs.every((arg, i) => same(words[i + 1], arg));
}

/**
 * Add the marker to an entry written before it existed, at start. `target` is the program
 * this run is (`{ exePath, appArgs }`, as for writeStartupEntry).
 *
 * The entry is rewritten from `target`, through the same writer as the switch, and only
 * when the old entry starts this very program. Whose entry it is is decided on the entry
 * read exactly (readStartupEntryExact), never on what reg.exe printed, because a letter
 * outside plain ASCII in a folder name can print as something else. That exact read runs
 * only when an entry is there without the marker, so once per start at most and never on
 * the readings the screens ask for. An entry that points somewhere else (an older
 * install, or the installed app seen from a checkout) is left as it is: rewriting it would
 * move where it points, and it cannot have started this run. Nothing is written on an
 * unknown read, the exact one included.
 *
 * Returns `oldEntryPresent`, which `windowAtStart` needs: true when an old entry for this
 * program was found and Windows would start it, so this start may have been made by it.
 * An entry Windows has switched off is still repaired, but cannot have made this start.
 */
export async function repairStartupEntry({ target = {}, platform = process.platform, reg = runReg, tempFolder } = {}) {
  const state = await readStartupEntry({ platform, reg });
  if (state.on === null || !state.entry || !state.needsRepair) {
    return { oldEntryPresent: false, repaired: false, state };
  }
  const exact = await readStartupEntryExact({ reg, tempFolder });
  if (!exact.ok || repairedStartupEntry(exact.entry) === null || !entryStartsTarget(exact.entry, target)) {
    return { oldEntryPresent: false, repaired: false, state };
  }
  const oldEntryPresent = state.on === true;
  try {
    await putStartupEntry(target, reg);
  } catch {
    return { oldEntryPresent, repaired: false, state };
  }
  const now = await readStartupEntry({ platform, reg });
  return { oldEntryPresent, repaired: true, state: now.on === null ? state : now };
}

/**
 * The start-up entry as the running app last read it, read again when a screen that shows
 * it is about to be looked at. The entry can change outside the app (the command line,
 * Windows' own Startup apps page), and nothing tells the app, so the tray menu, the
 * Getting started panel and Settings, General each ask for a fresh reading at the moment
 * they matter rather than trusting a copy.
 *
 * `fresh({ maxAgeMs })` reads again unless the last reading is younger than `maxAgeMs`,
 * shares a reading already under way, and calls `onChange(state)` when what a screen shows
 * (on, off, unknown, switched off by Windows) has changed. A failed reading counts as
 * unknown. `set(state)` records a reading the app made itself (at start, or after its own
 * change) without calling `onChange`, because the app tells its screens itself then.
 */
export function startupReader({ read = () => readStartupEntry(), onChange = () => {}, now = () => Date.now() } = {}) {
  let state = null;
  let readAt = -Infinity;
  let inFlight = null;
  const shown = (s) => (s ? `${s.supported}|${s.on}|${s.disabledByWindows}` : 'none');
  const record = (next, tell) => {
    const before = shown(state);
    state = next;
    readAt = now();
    if (tell && shown(next) !== before) onChange(next);
    return next;
  };
  return {
    last: () => state,
    set: (next) => record(next ?? { ...UNKNOWN }, false),
    fresh({ maxAgeMs = 0 } = {}) {
      if (inFlight) return inFlight;
      if (state && now() - readAt < maxAgeMs) return Promise.resolve(state);
      inFlight = Promise.resolve()
        .then(read)
        .catch(() => ({ ...UNKNOWN }))
        .then((next) => record(next ?? { ...UNKNOWN }, true))
        .finally(() => { inFlight = null; });
      return inFlight;
    },
  };
}
