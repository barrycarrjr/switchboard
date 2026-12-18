import fs from 'node:fs';
import path from 'node:path';
import { runOutView } from './everyday.js';
import { applyListAnswer, gettingStartedView, panelAtStart, panelMayShow, startMarks } from './getting-started.js';
import { INSTALLER_MARKER, STILL_RUNNING_NOTICE, showsStillRunningNotice, startWithWindowsNote, startedBy, windowAtStart } from './startup.js';

/**
 * What the main process does when a person changes an everyday setting, answers the
 * Getting started panel, closes the window or quits, and what it decides at start.
 *
 * src/main.js needs Electron to run, so no test can run its handlers. Each handler's body
 * lives here instead, taking what it touches as arguments (the settings reader and writer,
 * the start-up reader and writer, the redraw, the error box), and main passes the real
 * ones in one line per handler. The tests run these with stand-ins and check the order
 * and the conditions; test/app-actions.test.js also checks, by reading main.js, that each
 * handler hands over the real things.
 */

/** The ids of the tools on this computer, as a Set, from `detectInstalled` (core/detect.js). */
export async function installedToolIds(detectInstalled) {
  return new Set((await detectInstalled()).filter((t) => t.installed).map((t) => t.id));
}

/**
 * The program the start-up entry starts: the installed app, or Electron with this checkout's
 * folder when run from a checkout. `appPath` is asked only for a checkout.
 */
export function startupTargetFor({ packaged, exePath, appPath }) {
  return { exePath, appArgs: packaged ? [] : [appPath()] };
}

/**
 * How old the installer's marker file is, or null when there is none, removing it so it
 * speaks for this one start only (core/startup.js, INSTALLER_MARKER). Only the installed
 * app has an install folder for the installer to write into.
 */
export function takeInstallerMarkerFile({ packaged, exePath, now = Date.now }) {
  if (!packaged) return null;
  const file = path.join(path.dirname(exePath), INSTALLER_MARKER);
  try {
    const age = now() - fs.statSync(file).mtimeMs;
    fs.rmSync(file, { force: true });
    return age;
  } catch {
    return null;
  }
}

/**
 * One of the two everyday settings changed: the tray menu, the Usage Monitor's link, the
 * Accounts row and the Settings card all show it, so all of them are redrawn at once.
 * `refresh` redraws the tray and the pages; `send` tells the window, which redraws the
 * Settings card.
 */
export function tellEverydayChanged({ refresh, send }) {
  refresh();
  send('sb:everydayChanged');
}

/**
 * "When an account runs out", from the tray menu, the window or a change on disk. The
 * setting is written by core (writeWatchMode), which the command line uses too; these only
 * tell every screen that shows it, and start the watch when it is switched on.
 *
 * The mode last seen is kept so a change written by the command line
 * (`switchboard settings watch`) is noticed when the settings file changes, and the app's
 * own saves are not announced twice. `start()` records it once at start.
 */
export function watchModeActions({ write, read, changed, runWatch, refresh, showError }) {
  let lastSeen = null;
  const set = (mode) => {
    write(mode);
    lastSeen = mode;
    changed();
    if (mode !== 'off') runWatch();
  };
  return {
    start() { lastSeen = read(); },
    set,
    /** The window's three choices: the answer is the setting as saved. */
    fromWindow(mode) {
      set(mode);
      return { ok: true, mode: read() };
    },
    /**
     * The tray menu's three choices. A tray click must never take the app down, so a save
     * that fails is shown, and the menu is put back to what the file says (Electron has
     * already moved the tick).
     */
    fromTray(mode) {
      try {
        set(mode);
      } catch (e) {
        refresh();
        showError('When an account runs out', String(e.message || e));
      }
    },
    /** The settings file changed: tell every screen only when the mode in it moved. */
    noticeFileChange() {
      const mode = read();
      if (lastSeen === null || mode === lastSeen) {
        lastSeen = mode;
        return;
      }
      lastSeen = mode;
      changed();
      if (mode !== 'off') runWatch();
    },
  };
}

/**
 * "Start with Windows", from the tray menu or the window, written by core
 * (writeStartupEntry) for `target()`, the program this run is. What Windows holds
 * afterwards is recorded in `reader` (startupReader), even when the change failed, and
 * every screen is told either way, so none keeps showing the switch where the person left
 * it when Windows did not follow.
 */
export function startWithWindowsActions({ write, read, reader, target, changed, showError }) {
  const set = async (on) => {
    try {
      reader.set(await write(Boolean(on), target()));
    } catch (e) {
      reader.set(await read().catch(() => null));
      throw e;
    } finally {
      changed();
    }
    return reader.last();
  };
  return {
    set,
    /** The window's switch: the answer is what Windows now holds. */
    async fromWindow(on) {
      const st = await set(Boolean(on));
      return { ok: true, on: st.on };
    },
    /** The tray menu's tick: a change that fails is shown in a box, never thrown out of the click. */
    fromTray(checked) {
      return set(checked).catch((e) => showError('Start with Windows', String(e.message || e)));
    },
  };
}

/**
 * The one notice shown the first time the window is closed, so a new person learns that
 * Switchboard is still running by the clock and how to get back. Once ever: the mark is
 * saved before the notice is shown, so a notice that fails to appear is not retried at
 * every close. `save` is saveSettingsOrSay, so a save that fails costs only the mark, never
 * the close; the notice is then still kept to once in this run, or it would come back at
 * every close. `show` puts up a Windows notification.
 */
export function stillRunningNotifier({ load, save, show }) {
  let shownThisRun = false;
  return {
    onClose({ quitting = false } = {}) {
      const settings = load();
      if (!showsStillRunningNotice({ noticeShown: settings.stillRunningNoticeShown, quitting, shownThisRun })) return false;
      shownThisRun = true;
      save({ ...settings, stillRunningNoticeShown: true }, 'that the still running notice was shown');
      try {
        show({ title: STILL_RUNNING_NOTICE.title, body: STILL_RUNNING_NOTICE.body });
      } catch { /* a desktop that cannot show notices loses the hint, not the app */ }
      return true;
    },
  };
}

/**
 * What a start decides, in the order it must happen. An entry written before the start-up
 * marker existed is repaired (`repair`, repairStartupEntry for this program), and what it
 * found goes into `reader`, so the tray's first menu shows it. Then windowAtStart decides
 * whether the window opens: who made the start (`argv` and the installer's marker file,
 * which `takeInstallerMarker` removes), the saved marks as they were when this start began
 * (`startSettings`), whether this computer was set up before (`setUpBefore`) and whether an
 * old entry may have made this start.
 *
 * The marks are saved on the settings as they are now (`load`, after the start registered
 * the sign-ins it found), with the panel hidden for a computer set up before the panel
 * existed. The tray does not exist yet, so `save` is saveSettingsOrSay: a settings file
 * that cannot be written costs only the marks. Returns windowAtStart's answer.
 */
export async function judgeStart({ startSettings, setUpBefore, repair, reader, argv, takeInstallerMarker, load, save }) {
  const found = await repair().catch(() => ({ oldEntryPresent: false, state: null }));
  reader.set(found.state);
  const atStart = windowAtStart({
    starter: startedBy(argv, { installerMarkerAgeMs: takeInstallerMarker() }),
    firstStartDone: startSettings.firstStartDone,
    setUpBefore,
    oldEntryPresent: found.oldEntryPresent,
    noticeShown: startSettings.stillRunningNoticeShown,
  });
  const latest = load();
  const marks = startMarks(latest, { ...atStart, panel: panelAtStart({ firstStartDone: startSettings.firstStartDone, setUpBefore }) });
  if (marks) save({ ...latest, ...marks }, 'the first-start marks');
  return atStart;
}

/**
 * The Getting started panel for the Accounts page. The start-up entry is read again
 * (`reader.fresh`, at most once in `maxAgeMs`) only for a panel that can show, because the
 * command line or Windows' own Startup apps page may have changed it; a hidden panel uses
 * the last reading and costs none. `unread` stands in before any reading.
 */
export async function gettingStartedForAccounts({ settings, installed, accounts, reader, maxAgeMs, unread }) {
  const startWithWindows = (panelMayShow(settings.gettingStarted) ? await reader.fresh({ maxAgeMs }) : reader.last()) ?? unread;
  return gettingStartedView({
    saved: settings.gettingStarted,
    installed,
    accounts,
    mode: settings.quotaWatch,
    lanes: settings.lanes,
    thresholds: settings.thresholds,
    startWithWindows,
  });
}

/**
 * The Everyday settings card on Settings, General: both settings that used to be only in
 * the tray menu, worded by core, and the two warning levels. Windows is asked afresh
 * (`startWithWindows`, a reading through startupReader), so the card never shows an older
 * answer than the tray menu.
 */
export async function everydaySettingsFor({ load, installedTools, accounts, startWithWindows, unread }) {
  const settings = load();
  const installed = await installedTools();
  const st = (await startWithWindows()) ?? unread;
  return {
    runOut: runOutView({ mode: settings.quotaWatch, accounts: accounts(), lanes: settings.lanes, installed }),
    startWithWindows: { supported: Boolean(st.supported), on: st.on, disabledByWindows: Boolean(st.disabledByWindows), note: startWithWindowsNote(st) },
    thresholds: settings.thresholds,
  };
}

/**
 * The Getting started panel's Hide, Got it, the ? button and Settings, About: the panel
 * state is saved through core (`write`, writeGettingStarted). Only the Accounts page shows
 * the panel, and it redraws itself after the answer, so nothing else is told.
 */
export function gettingStartedFromWindow(change, { write }) {
  const saved = write({ panel: change?.panel ?? null });
  return { ok: true, panel: saved.panel };
}

/**
 * The panel's one question when "Switch automatically" is chosen: put a tool's accounts on
 * the switching list. The answer is decided in core (applyListAnswer), which asks the
 * question again from the records as they are now, so the page never decides what goes
 * on the list, and adds each row the way the Switching list page does. The rows and the
 * answer are saved together, so the question is asked once. Only Yes adds rows, so only
 * Yes needs every account a row may name (`laneAccounts`, resolveAllAccounts).
 */
export async function answerListQuestionFromWindow(toolId, yes, { installedTools, loadSettings, saveSettings, accounts, laneAccounts, refresh }) {
  const installed = await installedTools();
  const rowAccounts = yes === true ? await laneAccounts() : [];
  const answer = applyListAnswer({ settings: loadSettings(), accounts: accounts(), laneAccounts: rowAccounts, installed, toolId, yes: yes === true });
  if (!answer.ok) return { ok: false, error: answer.error };
  saveSettings(answer.settings);
  refresh();
  return { ok: true, added: answer.added };
}

/**
 * "Quit Switchboard" on Settings, General: the same as Quit in the tray menu. The app is
 * marked as quitting first, so closing the window on the way out does not hide it to the
 * tray or show the still running notice.
 */
export function quitFromWindow({ markQuitting, quit }) {
  markQuitting();
  quit();
  return { ok: true };
}
