import { PROVIDERS } from './accounts.js';
import { runOutView } from './everyday.js';
import { addLane } from './lane-admin.js';
import { loadSettings, saveSettings } from './settings.js';
import { startWithWindowsNote } from './startup.js';

/**
 * The Getting started panel at the top of Accounts: four steps that tick themselves from
 * what Switchboard can read, a count of the three that matter, and whether the panel shows
 * in full, shrinks to one line, or is hidden. Every one of those answers is decided here,
 * from state the app already has, so the window only draws what it is handed and a test
 * can run each state the plan names without a window.
 *
 * The panel's fixed words (its paragraph, the things that can wait, the one line it
 * shrinks to) live in the page, because they never change with the state.
 */

/**
 * What the person did with the panel, saved as `gettingStarted.panel`:
 * 'auto' (never touched: full until steps 1, 3 and 4 are ticked, then one line),
 * 'hidden' (Hide or Got it), 'open' (brought back with the ? button or from Settings,
 * About: in full whatever is ticked, so the person can read it again).
 */
export const PANEL_STATES = ['auto', 'hidden', 'open'];

const DEFAULT_THRESHOLDS = { session: 80, week: 85 };

/** "A", "A and B", "A, B and C". */
function listed(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

/** The saved panel state in a clean shape, whatever the file held. */
export function cleanGettingStarted(value) {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    panel: PANEL_STATES.includes(v.panel) ? v.panel : 'auto',
    listAnswered: Array.isArray(v.listAnswered) ? [...new Set(v.listAnswered.filter((id) => typeof id === 'string' && PROVIDERS[id]))] : [],
  };
}

/**
 * Whether the panel can show at all (it was not hidden). Only then does drawing Accounts
 * need a fresh reading of the start-up entry for step 4 and the count; a hidden panel
 * shows neither, so it costs no reading.
 */
export function panelMayShow(saved) {
  return cleanGettingStarted(saved).panel !== 'hidden';
}

/** The saved panel state. */
export function readGettingStarted({ file } = {}) {
  return cleanGettingStarted(loadSettings(file).gettingStarted);
}

/**
 * Save what the person did: `{ panel }` (Hide, Got it, the ? button) or `{ listAnswered }`
 * (a tool whose switching list question was answered, yes or no, so it is asked once).
 * Only the one key is written, on settings read just before.
 */
export function writeGettingStarted(change = {}, { file } = {}) {
  const settings = loadSettings(file);
  const current = cleanGettingStarted(settings.gettingStarted);
  const next = { ...current };
  if (change.panel !== undefined) {
    if (!PANEL_STATES.includes(change.panel)) throw new Error(`unknown panel state: ${change.panel}`);
    next.panel = change.panel;
  }
  if (change.listAnswered !== undefined) {
    if (!PROVIDERS[change.listAnswered]) throw new Error(`unknown tool: ${change.listAnswered}`);
    next.listAnswered = [...new Set([...current.listAnswered, change.listAnswered])];
  }
  saveSettings({ ...settings, gettingStarted: next }, file);
  return next;
}

/**
 * The panel state to save at this start, or null to leave it. A computer that used
 * Switchboard before this panel existed gets it hidden on its first start of this version:
 * its accounts are its first screen already, and pushing a checklist in front of them would
 * be news it did not ask for. The ? button brings it back. The test is the one
 * `windowAtStart` uses to keep the first-start window and notice from the same people.
 */
export function panelAtStart({ firstStartDone = false, setUpBefore = false } = {}) {
  return !firstStartDone && setUpBefore ? 'hidden' : null;
}

/** The registered accounts of installed tools, grouped by tool in the order PROVIDERS lists them. */
function toolsWithAccounts(accounts, installed) {
  return Object.values(PROVIDERS)
    .filter((p) => !installed || installed.has(p.id))
    .map((p) => ({ id: p.id, name: p.name, readsUsage: Boolean(p.quota), accounts: accounts.filter((a) => a.provider === p.id) }));
}

/** How one tool is named in step 1: with its email and plan when it has one account that shows them. */
function toolWithDetail(tool, signedIn) {
  if (tool.accounts.length > 1) return `${tool.name} (${tool.accounts.length} accounts)`;
  const login = signedIn[0]?.login ?? {};
  const detail = [login.email, login.plan ? `${login.plan} plan` : null].filter(Boolean);
  return detail.length ? `${tool.name} (${detail.join(', ')})` : tool.name;
}

/** How one account is named in a sentence: its tool alone, or its name and tool when the tool has more than one. */
function accountName(account, tool) {
  return tool.accounts.length > 1 ? `${account.label || 'An account'} (${tool.name})` : tool.name;
}

/**
 * Step 1, "Your sign-ins": ticked only when every account found is signed in, as read.
 * An account whose sign-in could not be read is not counted as signed in.
 */
function signInStep(tools, { addable }) {
  const title = '1. Your sign-ins';
  const installedTools = tools;
  if (!installedTools.length) {
    return { id: 'signins', title, done: false, line: 'No AI tool found. Install Claude Code or Codex first.', link: { label: 'Open Tools', tab: 'providers' } };
  }
  const inUse = installedTools.filter((t) => t.accounts.length);
  if (!inUse.length) {
    const names = installedTools.map((t) => t.name);
    const where = addable.length ? 'Add one with the buttons in step 2.' : 'Add one with Add account in the list below.';
    return { id: 'signins', title, done: false, line: `${listed(names)} ${names.length === 1 ? 'is' : 'are'} installed, but no account is set up yet. ${where}`, link: null };
  }
  const state = (a) => a.login?.signedIn;
  const all = inUse.flatMap((t) => t.accounts.map((a) => ({ a, t })));
  const out = all.filter(({ a }) => state(a) === false);
  const unknown = all.filter(({ a }) => state(a) !== true && state(a) !== false);
  const signedTools = inUse
    .map((t) => ({ t, ok: t.accounts.filter((a) => state(a) === true) }))
    .filter(({ ok }) => ok.length);
  if (!out.length && !unknown.length) {
    return { id: 'signins', title, done: true, line: `Found and signed in: ${listed(signedTools.map(({ t, ok }) => toolWithDetail(t, ok)))}.`, link: null };
  }
  const parts = [];
  if (signedTools.length) parts.push(`Signed in: ${listed(signedTools.map(({ t, ok }) => (ok.length === t.accounts.length ? toolWithDetail(t, ok) : ok.map((a) => accountName(a, t)).join(', '))))}.`);
  if (out.length) {
    const names = out.map(({ a, t }) => accountName(a, t));
    parts.push(out.length === 1
      ? `${names[0]} is not signed in yet. Use Sign in on its card below.`
      : `${listed(names)} are not signed in yet. Use Sign in on their cards below.`);
  }
  if (unknown.length) {
    parts.push(`Switchboard could not check whether ${listed(unknown.map(({ a, t }) => accountName(a, t)))} ${unknown.length === 1 ? 'is' : 'are'} signed in.`);
  }
  return { id: 'signins', title, done: false, line: parts.join(' '), link: null };
}

/**
 * Whether a switching list row already covers this account on its plan. A pay-per-use row
 * is a different thing: it is skipped until a spending limit is set.
 */
function onList(lanes, account) {
  return lanes.some((l) => l?.accountId === account.id && (l.billing ?? 'subscription') !== 'metered');
}

/**
 * The one question step 3 asks when "Switch automatically" is chosen: a tool other than
 * Claude Code that Switchboard reads usage for only switches by itself from the switching
 * list (planDefaultSwitches in core/watch.js), so with two accounts and not all of them on
 * the list, the choice does less than it says. Asked once per tool: an answer either way
 * is saved (`listAnswered`). Null when there is nothing to ask. The window and the main
 * process both ask this function, so the accounts put on the list are the ones the
 * question named, never a list the page sent.
 */
export function listQuestion({ mode = 'off', accounts = [], lanes = [], installed = null, answered = [] } = {}) {
  if (mode !== 'auto') return null;
  for (const t of toolsWithAccounts(accounts, installed)) {
    if (t.id === 'claude' || !t.readsUsage || t.accounts.length < 2 || answered.includes(t.id)) continue;
    const missing = t.accounts.filter((a) => !onList(lanes, a));
    if (!missing.length) continue;
    const n = t.accounts.length;
    let question;
    if (missing.length === n) question = n === 2 ? `Put both ${t.name} accounts on the switching list?` : `Put all ${n} ${t.name} accounts on the switching list?`;
    else question = missing.length === 1 ? `Put your other ${t.name} account on the switching list?` : `Put your other ${missing.length} ${t.name} accounts on the switching list?`;
    return { toolId: t.id, text: `${question} ${t.name} only switches by itself from that list.`, accountIds: missing.map((a) => a.id) };
  }
  return null;
}

/**
 * The answer to that question, as settings to save: with Yes, a switching list row for
 * each account the question names, asked again here from the records as they are now, so
 * the page never decides what goes on the list; either answer is kept under
 * `gettingStarted.listAnswered`, so the question is asked once. Each row is added by
 * addLane, the same way the Switching list page adds one, so several rows added at once
 * still get ids of their own.
 *
 * `accounts` are the registered accounts (for the question), `laneAccounts` the accounts
 * a row may name (resolveAllAccounts), `installed` a Set of tool ids. Returns
 * `{ ok: true, settings, added }`, or `{ ok: false, error }` when the question no longer
 * applies, with nothing to save.
 */
export function applyListAnswer({ settings = {}, accounts = [], laneAccounts = accounts, installed = null, toolId, yes = false, now = Date.now() } = {}) {
  const asked = listQuestion({
    mode: settings.quotaWatch,
    accounts,
    lanes: settings.lanes ?? [],
    installed,
    answered: cleanGettingStarted(settings.gettingStarted).listAnswered,
  });
  if (!asked || asked.toolId !== toolId) return { ok: false, error: 'That question no longer applies.' };
  let next = settings;
  let added = 0;
  if (yes === true) {
    for (const accountId of asked.accountIds) {
      next = addLane(next, { accountId, billing: 'subscription' }, laneAccounts, now).settings;
      added += 1;
    }
  }
  const gs = cleanGettingStarted(next.gettingStarted);
  next = { ...next, gettingStarted: { ...gs, listAnswered: [...new Set([...gs.listAnswered, toolId])] } };
  return { ok: true, settings: next, added };
}

/**
 * The marks to save at a start, as one change to the settings, or null when there is
 * nothing to save: the first start and the notice (from windowAtStart) and the panel's
 * state for a computer set up before it existed (panelAtStart). `saved` is the settings
 * as read just before, so the panel keeps what else it holds.
 */
export function startMarks(saved = {}, { markFirstStart = false, markNoticeShown = false, panel = null } = {}) {
  if (!markFirstStart && !markNoticeShown && !panel) return null;
  return {
    ...(markFirstStart ? { firstStartDone: true } : {}),
    ...(markNoticeShown ? { stillRunningNoticeShown: true } : {}),
    ...(panel ? { gettingStarted: { ...cleanGettingStarted(saved.gettingStarted), panel } } : {}),
  };
}

/**
 * Step 3, "Choose what happens when an account runs out": the same three choices and the
 * same setting as Settings, General; ticked on "Tell me" or "Switch automatically".
 */
function runOutStep(tools, { mode, lanes, installed, thresholds, accounts, answered }) {
  const view = runOutView({ mode, accounts, lanes, installed });
  const inUse = tools.filter((t) => t.accounts.length);
  const th = { ...DEFAULT_THRESHOLDS, ...(thresholds ?? {}) };
  let line;
  if (!inUse.length) line = 'No account is set up yet, so there is nothing to switch between.';
  else if (inUse.every((t) => t.accounts.length < 2)) line = `You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at ${th.session}% of the five-hour limit and ${th.week}% of the weekly limit.`;
  else line = view.choices.find((c) => c.on)?.line ?? null;
  const question = listQuestion({ mode: view.mode, accounts, lanes, installed, answered });
  return {
    id: 'runout',
    title: '3. Choose what happens when an account runs out',
    done: view.mode === 'notify' || view.mode === 'auto',
    choices: view.choices.map(({ id, label, on }) => ({ id, label, on })),
    // The question says what the choice cannot do yet, so it takes the line's place.
    line: question ? null : line,
    question,
  };
}

/** Step 4, "Keep Switchboard running": the Start with Windows switch, ticked when the start-up entry is on. */
function startStep(st) {
  const s = st ?? {};
  return {
    id: 'start',
    title: '4. Keep Switchboard running',
    done: s.on === true,
    // Away from Windows there is no start-up list, so the step cannot be done and is not counted.
    counts: s.supported !== false,
    line: s.supported === false ? startWithWindowsNote(s) : 'Start it with Windows so usage and alerts are there after a restart.',
    note: s.supported === false ? null : startWithWindowsNote(s),
    switch: { label: 'Start with Windows', on: s.on === true, disabled: s.supported === false },
  };
}

/**
 * Everything the panel shows, from the saved panel state, which tools are installed (a Set
 * of ids, or null to count every tool), the registered accounts with their sign-in as read
 * (`login.signedIn`, `email`, `plan`), the run-out setting, the switching list, the two
 * warning levels and the start-up entry as last read.
 *
 * `show` is 'full', 'line' (steps 1, 3 and 4 are ticked, step 3 has no question waiting
 * and the panel was never brought back) or 'hidden'. Step 2 is optional and never counted.
 */
export function gettingStartedView({
  saved = {},
  installed = null,
  accounts = [],
  mode = 'off',
  lanes = [],
  thresholds = DEFAULT_THRESHOLDS,
  startWithWindows = null,
} = {}) {
  const pref = cleanGettingStarted(saved);
  const known = accounts.filter((a) => PROVIDERS[a.provider]);
  const tools = toolsWithAccounts(known, installed);
  const addable = tools.filter((t) => t.readsUsage).map((t) => ({ id: t.id, name: t.name, label: `+ ${t.name}` }));
  const steps = [
    signInStep(tools, { addable }),
    {
      id: 'second',
      title: '2. Add a second account',
      optional: true,
      done: tools.some((t) => t.readsUsage && t.accounts.length >= 2),
      line: 'Switchboard switches between accounts of the same tool, so switching needs two.',
      add: addable,
    },
    runOutStep(tools, { mode, lanes, installed, thresholds, accounts: known, answered: pref.listAnswered }),
    startStep(startWithWindows),
  ];
  const counted = steps.filter((s) => !s.optional && s.counts !== false);
  const done = counted.filter((s) => s.done).length;
  const allDone = done === counted.length;
  // A question still waiting for its answer keeps the panel in full, whatever is ticked:
  // the one-line form has no steps, so shrinking would drop the question unasked.
  const asking = steps.some((s) => s.question);
  const show = pref.panel === 'hidden' ? 'hidden' : pref.panel === 'open' ? 'full' : allDone && !asking ? 'line' : 'full';
  return { show, done, total: counted.length, countText: `${done} of ${counted.length} done`, allDone, steps };
}
