import { PROVIDERS } from './accounts.js';
import { loadAlertMemory, saveAlertMemory } from './hooks.js';
import { defaultFollowsLanes } from './lanes.js';
import { loadSettings, saveSettings, WATCH_MODES } from './settings.js';

/**
 * "When an account runs out": the one setting that decides what Switchboard does when the
 * account new terminals use reaches its limit. It used to live only in the tray menu. The
 * window (Settings, General and the top of Accounts), the tray menu and the command line
 * (`switchboard settings watch`) now all read it with `readWatchMode` and change it with
 * `writeWatchMode`, and word it from `RUN_OUT_CHOICES` and `runOutView`, so none of them
 * can say something another does not. The stored key and its values (quotaWatch: off,
 * notify, auto) are the ones every earlier version wrote.
 *
 * "Start with Windows", the other setting that moved into the window, is read and written
 * in core/startup.js (readStartupEntry, writeStartupEntry), next to the start decisions.
 */

/** The three choices, each with its one line. The tray menu and the Usage Monitor use the labels. */
export const RUN_OUT_CHOICES = [
  { id: 'off', label: 'Do nothing', line: 'You choose the account yourself on the Accounts tab.' },
  { id: 'notify', label: 'Tell me', line: 'A Windows notification names the next account with room. Click it to switch.' },
  { id: 'auto', label: 'Switch automatically', line: 'Switchboard picks the account for new terminals: the one with room whose week resets soonest.' },
];

/** The setting as saved, always one of off, notify and auto (loadSettings repairs anything else). */
export function readWatchMode({ file } = {}) {
  return loadSettings(file).quotaWatch;
}

/**
 * Change the setting. Choosing a mode again is asking to be told again, so what the
 * desktop has already said about a suggested switch is forgotten; threshold alerts are not
 * part of that, they are said once per reset period whatever the setting. Only the one key
 * is written, on settings read just before, so nothing another process saved is undone.
 */
export function writeWatchMode(mode, { file, alertFile } = {}) {
  if (!WATCH_MODES.includes(mode)) throw new Error(`unknown choice: ${mode}. Use ${WATCH_MODES.join(', ')}`);
  saveSettings({ ...loadSettings(file), quotaWatch: mode }, file);
  saveAlertMemory('tray', { ...loadAlertMemory(alertFile).tray, notices: {} }, alertFile);
  return mode;
}

/** "A", "A and B", "A, B and C". */
function listed(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

/**
 * The tools a sentence about switching can be about: installed (when `installed` is
 * given) and with at least one account. A tool with no accounts has nothing to switch, and
 * naming it would say something about a tool the person does not use.
 */
function toolsInUse(accounts, installed) {
  return Object.values(PROVIDERS)
    .filter((p) => !installed || installed.has(p.id))
    .map((p) => ({ id: p.id, name: p.name, count: accounts.filter((a) => a.provider === p.id).length, readsUsage: Boolean(p.quota) }))
    .filter((t) => t.count > 0);
}

/**
 * What the setting cannot do on this computer, as sentences for the end of the "Switch
 * automatically" line. Claude Code is decided on its own usage readings; any other tool
 * Switchboard reads usage for (Codex) is only switched from its rows on the switching
 * list; Gemini CLI and Qwen Code report no usage, so their plan accounts are never moved
 * (planDefaultSwitches in core/watch.js is where each of these is true).
 */
function runOutLimits(tools, lanes) {
  const onList = (id) => lanes.some((l) => l?.harness === id);
  const waiting = tools.filter((t) => t.readsUsage && t.id !== 'claude' && !onList(t.id)).map((t) => t.name);
  const blind = tools.filter((t) => !t.readsUsage).map((t) => t.name);
  const out = [];
  if (waiting.length) out.push(`${listed(waiting)} switch${waiting.length === 1 ? 'es' : ''} once ${waiting.length === 1 ? 'its' : 'their'} accounts are on the switching list.`);
  if (blind.length) out.push(`${listed(blind)} report${blind.length === 1 ? 's' : ''} no usage, so ${blind.length === 1 ? 'its' : 'their'} plan accounts are not switched.`);
  return out;
}

/**
 * The line under one tool's heading on Accounts: what the setting does for that tool, or
 * null when it adds nothing to the heading's own "New terminals use" summary (the setting
 * is Do nothing, the tool has one account, or its accounts follow the switching list and
 * the summary already says how they are picked).
 */
function toolLine(tool, mode, lanes) {
  if (mode === 'off' || tool.count < 2) return null;
  if (!tool.readsUsage) return `${tool.name} reports no usage, so Switchboard does not switch its plan accounts.`;
  const onList = lanes.some((l) => l?.harness === tool.id);
  if (tool.id !== 'claude' && !onList) {
    return mode === 'auto'
      ? `${tool.name} only switches by itself from the switching list.`
      : `Switchboard only names a next ${tool.name} account from the switching list.`;
  }
  if (mode === 'notify') {
    return onList
      ? 'When this account runs out, a Windows notification names the next ready account on the switching list.'
      : 'When this account runs out, a Windows notification names an account with room.';
  }
  return onList ? null : 'When this account runs out, Switchboard moves new terminals to an account with room.';
}

/**
 * The soft note under the three choices, worded from what is really here, or null when
 * there is nothing the choices do not already say.
 */
function runOutNote(tools, mode, lanes) {
  if (!tools.length) return 'No accounts are set up yet, so there is nothing to switch between. Add one on the Accounts tab.';
  if (tools.every((t) => t.count < 2)) return 'You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at the levels below.';
  if (mode !== 'auto') return null;
  const picked = tools.filter((t) => defaultFollowsLanes({ quotaWatch: mode, lanes }, t.id)).map((t) => t.name);
  if (!picked.length) return null;
  return picked.length === 1
    ? `${picked[0]} is on the switching list, so Switchboard picks its account and Use for new terminals is not offered.`
    : `${listed(picked)} are on the switching list, so Switchboard picks their accounts and Use for new terminals is not offered.`;
}

/**
 * Everything the window shows about the setting, from the saved mode, the registered
 * accounts, the switching list and which tools are installed (a Set of ids, or null to
 * count every tool). `choices` carry their own lines, the last one ending with what the
 * setting cannot do here; `note` is the soft box under them; `toolLines` the line under
 * each tool's heading on Accounts, by tool id.
 */
export function runOutView({ mode = 'off', accounts = [], lanes = [], installed = null } = {}) {
  const current = WATCH_MODES.includes(mode) ? mode : 'off';
  const tools = toolsInUse(accounts, installed);
  const limits = runOutLimits(tools, lanes);
  const choices = RUN_OUT_CHOICES.map((c) => ({
    ...c,
    line: c.id === 'auto' ? `${c.line} ${limits.length ? limits.join(' ') : 'Terminals already open keep their account.'}` : c.line,
    on: c.id === current,
  }));
  const toolLines = Object.fromEntries(tools.map((t) => [t.id, toolLine(t, current, lanes)]));
  return { mode: current, choices, note: runOutNote(tools, current, lanes), toolLines };
}
