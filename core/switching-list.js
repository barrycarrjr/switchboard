import { PROVIDERS } from './accounts.js';
import { RUN_OUT_CHOICES } from './everyday.js';
import { addLane, VENDOR_NAMES } from './lane-admin.js';
import { approvalFix, laneApproval } from './lane-tokens.js';
import { laneStatus, ordersBySoonestReset, soonestResetOrder, tooFullForDefault } from './lanes.js';
import { gatingWindowsOf, resetWhen, takenAt } from './lanes-util.js';
import { savedFallback, savedFallbackNow } from './ollama.js';
import { stateTone } from './state-tones.js';
import { toolName } from './providers.js';
import { readClaudeAccountIdentity } from './quota.js';
import { reportsUsage, usageReporting } from './usage-reading.js';

/**
 * What the Switching list page says and offers, and the line under each tool's heading on
 * Accounts. The page draws these and decides nothing: the order a row is really used in,
 * its one state, whether it is approved for lending, which accounts "Put my accounts on
 * the list" adds and every word come from here, from the same settings, sign-ins and
 * usage readings the tray menu and `switchboard run` use (core/lanes.js), so none of them
 * can say something another does not.
 *
 * The command line keeps its own words (`switchboard lanes`); a row is called a lane only
 * once, in the line at the foot of the page.
 */

export const SWITCHING_LIST_LEAD = 'The accounts Switchboard may move work between or lend, and how each is billed.';
export const SWITCHING_LIST_EMPTY = 'You may not need this yet. This list matters when you have two or more accounts in total, including one Claude Code and one Codex, or when you lend an account on the Other places tab.';
export const SWITCHING_LIST_FOOT = 'The command line calls each row a lane (switchboard lanes).';
export const PUT_ON_LIST = 'Put my accounts on the list';
export const ADD_TO_LIST = '+ Add an account to the list';
export const REMOVE_ROW_CONFIRM = 'Remove this row from the switching list? Its approval and spending limit are discarded. The account and its sign-in stay.';

/** The two ways a row is billed, as the add form offers them and as a row names its own. */
export const BILLING_CHOICES = [
  { id: 'subscription', label: 'Subscription (your plan)', short: 'Subscription' },
  { id: 'metered', label: 'Pay per use (API key, needs a spending limit)', short: 'Pay per use (API key)' },
];

/** "A", "A and B", "A, B and C". */
function listed(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

/** The choice "When an account runs out" is set to, in its own words. */
function modeLabel(mode) {
  return (RUN_OUT_CHOICES.find((c) => c.id === mode) ?? RUN_OUT_CHOICES[0]).label;
}

// /**
//  * When a limit resets, short enough for one row: "Thu 8:00 PM" within the coming six days,
//  * otherwise the date and time. The formatting is an argument so a test can pin it; left
//  * alone it follows the machine, as the tray's times do.
//  */
// export function resetWhen(at, now = Date.now(), { locale, timeZone } = {}) {
//   const when = new Date(at);
//   if (at - now < 6 * 24 * 60 * 60 * 1000) return when.toLocaleString(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone });
//   return when.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
// }
// A reset time is worded by one function, shared with the Usage Monitor (core/lanes-util.js).
export { resetWhen };

/**
 * When something was last read, short enough for one row: the time alone on the same day,
 * otherwise the date and time, the way the account cards say when a sign-in was checked.
 */
export function readWhen(at, now = Date.now(), { locale, timeZone } = {}) {
  const when = new Date(at);
  const day = (d) => d.toLocaleDateString(locale, { timeZone });
  if (day(when) === day(new Date(now))) return when.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone });
  return when.toLocaleString(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
}

/**
 * The reset time of the fullest window a reading reports, or null when it states none. The
 * windows are the ones the nearly-at-limit rule judged (gatingWindowsOf), so the time is the
 * one that rule found full, Antigravity's windows included.
 */
function fullestReset(snapshot) {
  // const windows = (snapshot?.windows ?? []).filter((w) => (w.key === 'session' || w.key === 'week') && w.usedPercent != null);
  const windows = gatingWindowsOf(snapshot).map(({ window }) => window);
  if (!windows.length) return null;
  return windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)).resetsAt ?? null;
}

/**
 * One row's state: a tone (from core/state-tones.js, the table the account cards use), the
 * words, and the button that fixes it when there is one. In the order a person needs to
 * know them: a row that can never be picked, then a sign-in, then a missing spending limit,
 * then a limit, then what is fine. What cannot be read says how old the last reading is, as
 * the account cards do: `checkedAt` is when the sign-in was last checked.
 */
function rowState(lane, { account, registered, status, quotas, isDefault, budget, now, format, checkedAt, antigravity = null }) {
  if (!account) return { tone: stateTone('row-account-gone'), text: 'Cannot be picked: the account is no longer on Switchboard\'s list', action: { kind: 'remove', label: 'Remove', confirm: REMOVE_ROW_CONFIRM } };
  if (status.status === 'signed-out') return { tone: stateTone('signed-out'), text: 'Not signed in', action: registered ? { kind: 'signin', label: 'Sign in' } : null };
  // if (status.status === 'unknown') return { tone: 'unknown', text: 'Sign-in not known', action: null };
  if (status.status === 'unknown') return { tone: stateTone('sign-in-unknown'), text: checkedAt ? `Sign-in not known · checked ${readWhen(checkedAt, now, format)}` : 'Sign-in not known', action: null };
  // A login that has ended or ends soon still works for now, but needs a new sign-in: the
  // same state, words and colour as its account card, rather than a green "Ready" beside it.
  if (account.login?.signedIn === true && account.login?.level === 'warn') return { tone: stateTone('renew'), text: 'Needs a new sign-in', action: registered ? { kind: 'signin', label: 'Sign in again' } : null };
  if (lane.billing === 'metered' && !budget) return { tone: stateTone('row-no-spending-limit'), text: 'No spending limit, so this row is skipped', action: { kind: 'budget', label: 'Set spending limit' } };
  if (status.status === 'exhausted' || status.status === 'cooldown') {
    // return { tone: 'warn', text: status.resetsAt ? `Limit reached, back ${resetWhen(status.resetsAt, now, format)}` : 'Limit reached', action: null };
    return { tone: stateTone('limit-reached'), text: status.resetsAt ? `Limit reached, back ${resetWhen(status.resetsAt, now, format)}` : 'Limit reached', action: null };
  }
  // if (status.status === 'quota-unknown') return { tone: 'unknown', text: 'Usage unknown', action: null };
  if (status.status === 'quota-unknown') {
    // A tool Switchboard reads no usage for never gets a reading, so its row says what its
    // account card says rather than waiting for one (usageReporting).
    // const usage = usageReporting(lane.harness);
    const usage = usageReporting(lane.harness, { antigravity });
    if (!usage.reported) return { tone: stateTone('usage-not-reported'), text: usage.title, action: null };
    const reading = quotas[lane.accountId];
    const at = takenAt(reading);
    // A reading that failed and does not say when it was taken was still read, so it is
    // not "not read yet".
    // return { tone: 'unknown', text: at ? `Usage unknown · last read ${readWhen(at, now, format)}` : 'Usage unknown · not read yet', action: null };
    return { tone: stateTone('usage-unknown'), text: at ? `Usage unknown · last read ${readWhen(at, now, format)}` : (reading ? 'Usage unknown' : 'Usage unknown · not read yet'), action: null };
  }
  if (lane.billing !== 'metered' && tooFullForDefault(quotas[lane.accountId], isDefault)) {
    const at = fullestReset(quotas[lane.accountId]);
    return { tone: stateTone('nearly-at-limit'), text: at ? `Nearly at limit, resets ${resetWhen(at, now, format)}` : 'Nearly at limit', action: null };
  }
  return { tone: stateTone('row-ready'), text: isDefault ? 'New terminals use this' : 'Ready', action: null };
}

/**
 * The switching list rows the page draws in amber (rowState), as things that need the person
 * for the status sentence (core/attention.js), so the sentence never says nothing needs the
 * person beside one: a row whose account is no longer on Switchboard's list, a row that is
 * not signed in, and a pay per use row with no spending limit. A row whose account is one of
 * Switchboard's own accounts and is not signed in, or needs a new sign-in, is not counted
 * here, because its health check already names that sign-in; a row for a tool Switchboard
 * found on this computer but does not keep on its list (Antigravity, Copilot CLI and the
 * like) has no health check, so its row is counted. A pay per use row that is also not
 * signed in, or needs a new sign-in, says only that, so it is counted once, for that: each
 * item names its account (`accountId`), and the status answer drops it when a health check
 * already names that account's sign-in (core/attention.js onceByAccount), whether or not the
 * accounts handed in here carry their sign-in. Usage nearing or at
 * a limit is not counted (core/attention.js says why).
 *
 * `accounts` are the accounts a row can name (the page's laneAccounts), `registered` the
 * accounts on Switchboard's own list (the health checks name these), and Show goes to the
 * Switching list.
 */
export function switchingListNeeds({ settings = {}, accounts = [], registered = accounts.filter((a) => a && a.singleSignIn !== true) } = {}) {
  const lanes = Array.isArray(settings?.lanes) ? settings.lanes : [];
  const spendPolicies = settings?.spendPolicies ?? {};
  const checked = (account) => Boolean(PROVIDERS[account.provider]) && registered.some((a) => a.id === account.id);
  const needs = [];
  for (const lane of lanes) {
    if (!lane) continue;
    const account = accounts.find((a) => a.id === lane.accountId) ?? null;
    const signedOut = account?.login?.signedIn === false;
    if (!account) {
      needs.push({ id: `lane-gone-${lane.id}`, level: 'warn', title: 'A switching list row names an account that is no longer on Switchboard\'s list', place: 'lanes' });
    } else if (signedOut) {
      if (!checked(account)) needs.push({ id: `lane-signed-out-${lane.id}`, level: 'warn', title: `${account.label} on the switching list is not signed in`, place: 'lanes', accountId: account.id });
    } else if (lane.billing === 'metered' && !(spendPolicies[lane.id]?.budget ?? null)) {
      // `accountId` lets the status answer drop this when a health check already names the
      // account's sign-in (core/attention.js onceByAccount): the row then shows the sign-in.
      needs.push({ id: `lane-budget-${lane.id}`, level: 'warn', title: `${account.label} on the switching list has no spending limit`, place: 'lanes', accountId: account.id });
    }
  }
  return needs;
}

/**
 * Whether a Claude Code row is approved for lending, by laneApproval, the rule lending and
 * `switchboard run` use: an approval (setup token) counts only while it matches the sign-in
 * its folder holds now (`identity`). One that was never given says Approve; one that no
 * longer matches says so, as Health does, with Approve again; one that was cancelled, ran
 * out or cannot be read on this computer says Approve again. Other tools are never lent
 * this way, so they say nothing. The Approve button opens the same window as the one on
 * Health (approvalFix).
 */
function rowLending(lane, settings, label, identity) {
  if (lane.harness !== 'claude') return null;
  // const state = laneTokenState(settings, lane.id);
  // if (state === 'live') return { text: 'Approved for lending', approve: null };
  // `identity` is a function, so the folder's sign-in is read only for a row that holds a
  // live approval: every state read draws this list, and most rows hold none.
  const state = laneApproval(settings, lane.id, identity);
  if (state === 'approved') return { text: 'Approved for lending', approve: null };
  const approve = label ? approvalFix(lane.id, label, state !== 'none') : null;
  if (state === 'mismatch') return { text: 'Approval no longer matches the sign-in', approve };
  return { text: 'Not approved for lending', approve };
}

/** What "New terminals:" says: what this list does for the account new terminals use. */
function newTerminalsUse({ mode, lanes, registered }) {
  if (mode === 'off') return 'When an account runs out is set to Do nothing, so this list does not change new terminals.';
  if (!lanes.length) return 'Nothing is on this list yet, so it does not change new terminals.';
  if (mode === 'notify') return 'When an account runs out is set to Tell me, so a Windows notification names the next ready account on this list.';
  // On Switch automatically each tool that has rows takes its account from them
  // (defaultFollowsLanes); only a tool Switchboard reads usage for is moved between
  // subscription accounts, so only those are named.
  // A tool it reads no usage for (Gemini CLI, Qwen Code) is named apart, because its rows
  // are never picked between and a person seeing two of them would expect otherwise.
  const groups = [];
  const blind = [];
  let several = false;
  for (const p of Object.values(PROVIDERS)) {
    const mine = lanes.filter((l) => l?.harness === p.id);
    const known = (list) => [...new Set(list.map((l) => l.accountId))].map((id) => registered.find((a) => a.id === id)?.label).filter(Boolean);
    const names = known(mine.filter((l) => l.billing !== 'metered'));
    if (known(mine).length > 1) several = true;
    if (names.length < 2) continue;
    if (reportsUsage(p.id)) groups.push({ tool: p.name, names });
    else blind.push(p.name);
  }
  // if (!groups.length) return 'Each tool has one account on this list, so there is nothing to switch to.';
  const blindLine = blind.length
    ? `${listed(blind)} report${blind.length === 1 ? 's' : ''} no usage, so ${blind.length === 1 ? 'its' : 'their'} plan accounts are not switched.`
    : null;
  if (!groups.length) {
    if (blindLine) return blindLine;
    return several ? 'No tool has two subscription accounts on this list, so Switchboard does not switch between plans.' : 'Each tool has one account on this list, so there is nothing to switch to.';
  }
  // One tool needs no name, unless another tool is named beside it.
  const picks = groups.length === 1 && !blindLine
    ? `Switchboard picks between ${listed(groups[0].names)}.`
    : `Switchboard picks between ${groups.map((g) => `${listed(g.names)} for ${g.tool}`).join(', and between ')}.`;
  return blindLine ? `${picks} ${blindLine}` : picks;
}

/**
 * What "switchboard run:" says, from the rows in the order they are used, and the model
 * chosen on Local models for a job no row can start (core/ollama.js savedFallbackChoice
 * decides which jobs that is: only a prompt of several words in quotes). `fallback` is
 * savedFallbackNow's answer, or null when none is chosen: a chosen model that cannot run on
 * this computer now is said as that, as Local models says it and as run then refuses.
 */
function runUse(ordered, fallback = null) {
  const model = fallback?.lane ?? null;
  const runs = Boolean(model) && fallback.can;
  const blocked = model && !runs ? ` ${model.name} is chosen for a job no row can start, but cannot run on this computer now (Tools, Local models says why).` : '';
  const tail = runs ? ` When no row can start a job that is only a prompt of several words in quotes, Pi runs it on this computer with ${model.name} (Tools, Local models).` : blocked;
  if (!ordered.length) {
    return runs
      ? `a job started with this command needs at least one row here, unless it is only a prompt of several words in quotes: Pi then runs it on this computer with ${model.name} (Tools, Local models).`
      : 'a job started with this command needs at least one row here.' + blocked;
  }
  if (ordered.length === 1) return 'a job runs on the one row here.' + tail;
  const tools = [...new Set(ordered.map((l) => l.harness))].map((id) => toolName(id));
  if (tools.length === 1) return 'a job moves to the next ready row.' + tail;
  if (tools.length === 2) return `a job moves to the next ready row, also from ${tools[0]} to ${tools[1]}.` + tail;
  return 'a job moves to the next ready row, also from one tool to another.' + tail;
}

/**
 * The registered accounts that have no subscription row yet, in the order "Put my accounts
 * on the list" adds them: tool by tool as Switchboard knows them, the account new terminals
 * use first, then the rest as registered. `toolId` narrows it to one tool.
 */
export function accountsOffList({ accounts = [], lanes = [], activeIds = {}, toolId = null } = {}) {
  const covered = (a) => lanes.some((l) => l?.accountId === a.id && (l.billing ?? 'subscription') !== 'metered');
  const out = [];
  for (const id of Object.keys(PROVIDERS)) {
    if (toolId && id !== toolId) continue;
    const mine = accounts.filter((a) => a.provider === id && !covered(a));
    mine.sort((a, b) => Number(b.id === activeIds[id]) - Number(a.id === activeIds[id]));
    out.push(...mine);
  }
  return out;
}

/**
 * Everything the Switching list page shows. `settings` as loadSettings reads them,
 * `accounts` the registered accounts, `laneAccounts` every account a row may name with its
 * sign-in (resolveAllAccounts plus the sign-ins read for the window), `quotas` the usage
 * readings by account id, `activeIds` the account new terminals use by tool id. `checkedAt`
 * is when each account's sign-in was last checked, a time or a function of the account, as
 * accountCardViews takes it. `identityOf` reads who a Claude Code folder is signed in as
 * now, which decides whether its approval still counts (laneApproval). `antigravity` is
 * what antigravityPresence last found, so an Antigravity row says whether its usage is
 * reported in the same words as its card (antigravityUsage). `home` is the home folder whose
 * Pi decides whether a chosen Ollama fallback can run here (core/ollama.js savedFallbackNow);
 * it exists for tests.
 *
 * Rows stay in the order of the list, because that is what dragging changes; each row's
 * number is its place in the order really used, which on Switch automatically is soonest
 * weekly reset first (soonestResetOrder, the order `switchboard run` takes).
 */
export function switchingListView({ settings = {}, accounts = [], laneAccounts = accounts, quotas = {}, activeIds = {}, toolNames = {}, vendorNames = VENDOR_NAMES, now = Date.now(), format = {}, checkedAt = null, identityOf = (a) => readClaudeAccountIdentity(a.home), antigravity = null, home = undefined } = {}) {
  const lanes = Array.isArray(settings.lanes) ? settings.lanes : [];
  const mode = settings.quotaWatch ?? 'off';
  const spendPolicies = settings.spendPolicies ?? {};
  const loginStates = Object.fromEntries(laneAccounts.map((a) => [a.id, a.login ?? null]).filter(([, l]) => l));
  const context = { now, quotas, loginStates, spendPolicies, cooldowns: settings.cooldowns ?? {}, cooldownSince: settings.cooldownSince ?? {} };
  const ordered = ordersBySoonestReset(settings) ? soonestResetOrder(lanes, context) : lanes;
  const empty = lanes.length === 0;
  const reorderable = lanes.length > 1;

  const rows = lanes.map((lane) => {
    const account = laneAccounts.find((a) => a.id === lane.accountId) ?? null;
    const registered = Boolean(account) && accounts.some((a) => a.id === account.id);
    const budget = spendPolicies[lane.id]?.budget ?? null;
    const status = laneStatus(lane, context);
    const tool = toolNames[lane.harness] ?? toolName(lane.harness);
    const maker = vendorNames[lane.provider] ?? null;
    const billing = (BILLING_CHOICES.find((b) => b.id === lane.billing) ?? BILLING_CHOICES[0]).short;
    const parts = [maker && maker !== tool ? `${tool} (${maker})` : tool, billing];
    if (lane.billing === 'metered' && budget) parts.push(`Spending limit $${budget}`);
    const menu = [];
    if (registered) menu.push({ kind: 'color', label: 'Color' });
    if (lane.billing === 'metered') menu.push({ kind: 'budget', label: 'Set spending limit' });
    menu.push({ kind: 'remove', label: 'Remove', danger: true, confirm: REMOVE_ROW_CONFIRM });
    return {
      id: lane.id,
      number: ordered.indexOf(lane) + 1,
      name: account ? account.label : 'Account missing',
      accountId: lane.accountId,
      account: registered ? { id: account.id, label: account.label, color: account.color ?? null } : null,
      color: account?.color ?? null,
      tool: parts.join(' · '),
      budget,
      // state: rowState(lane, { account, registered, status, quotas, isDefault: Boolean(account) && activeIds[lane.harness] === lane.accountId, budget, now, format }),
      // lending: rowLending(lane, settings, registered ? account.label : null),
      // state: rowState(lane, { account, registered, status, quotas, isDefault: Boolean(account) && activeIds[lane.harness] === lane.accountId, budget, now, format, checkedAt: account && typeof checkedAt === 'function' ? checkedAt(account) : checkedAt }),
      state: rowState(lane, { account, registered, status, quotas, isDefault: Boolean(account) && activeIds[lane.harness] === lane.accountId, budget, now, format, checkedAt: account && typeof checkedAt === 'function' ? checkedAt(account) : checkedAt, antigravity }),
      // lending: rowLending(lane, settings, registered ? account.label : null, lane.harness === 'claude' && account ? identityOf(account) : null),
      // lending: rowLending(lane, settings, registered ? account.label : null, () => (lane.harness === 'claude' && account ? identityOf(account) : null)),
      // A row whose account is gone can never be picked or lent, and its own line already
      // says so with Remove, so it says nothing about an approval it can no longer use.
      lending: account ? rowLending(lane, settings, registered ? account.label : null, () => (lane.harness === 'claude' ? identityOf(account) : null)) : null,
      menu,
    };
  });

  const offList = accountsOffList({ accounts, lanes, activeIds });
  return {
    empty,
    reorderable,
    count: empty ? 'Nothing on the list yet' : `${lanes.length} row${lanes.length === 1 ? '' : 's'}${reorderable ? ' · drag to reorder' : ''}`,
    intro: empty ? SWITCHING_LIST_EMPTY : null,
    lead: SWITCHING_LIST_LEAD,
    // The order rows are used in, as parts the page sets in bold or plain type. Said only
    // when there are rows to order.
    rule: empty ? null : {
      parts: [
        { text: 'When an account runs out', bold: true },
        { text: ' is set to ', bold: false },
        { text: modeLabel(mode), bold: true },
        { text: mode === 'auto' ? ': the account whose week resets soonest goes first, and this list decides the rest.' : ': rows are used in this order.', bold: false },
      ],
      link: 'Change',
    },
    uses: [
      // With no rule line there is nowhere else to change the setting from, so the first
      // line carries the link when it names Do nothing.
      { label: 'New terminals:', text: newTerminalsUse({ mode, lanes, registered: accounts }), link: empty && mode === 'off' ? 'Change' : null },
      { label: 'switchboard run:', text: runUse(ordered, savedFallback(settings) ? savedFallbackNow(settings, { home }) : null), link: null },
      { label: 'Other places:', text: `${settings.gateway?.enabled === true ? 'lending is on' : 'lending is off'}. Only accounts on this list can be lent.`, link: null },
    ],
    rows,
    putMine: offList.length ? { label: PUT_ON_LIST } : null,
    add: {
      label: ADD_TO_LIST,
      accounts: laneAccounts.map((a) => ({ id: a.id, label: `${a.label} (${toolNames[a.provider] ?? toolName(a.provider)})` })),
      billing: BILLING_CHOICES.map(({ id, label }) => ({ id, label })),
    },
    foot: SWITCHING_LIST_FOOT,
  };
}

/**
 * Put accounts on the list as subscription rows, each added by addLane, the way the add
 * form and `switchboard lanes add` add one, so rows added together still get ids of their
 * own. `toolId` narrows it to one tool's accounts ("Add both accounts" under a tool on
 * Accounts); without it every registered account goes on ("Put my accounts on the list").
 * Returns the settings to save and how many rows were added.
 */
export function putAccountsOnList(settings = {}, { accounts = [], laneAccounts = accounts, activeIds = {}, toolId = null, now = Date.now() } = {}) {
  let next = settings;
  let added = 0;
  for (const account of accountsOffList({ accounts, lanes: settings.lanes ?? [], activeIds, toolId })) {
    next = addLane(next, { accountId: account.id, billing: 'subscription' }, laneAccounts, now).settings;
    added += 1;
  }
  return { settings: next, added };
}

/**
 * The body of the window's sb:putOnList handler (src/main.js), taking what it touches as
 * arguments, as core/app-actions.js does: read the settings and accounts now, add the rows,
 * save once and redraw the tray and the pages, because whether a tool has rows decides
 * whether its account can be chosen by hand (defaultFollowsLanes).
 */
export async function putOnListFromWindow(toolId, { loadSettings, saveSettings, accounts, laneAccounts, activeId, refresh }) {
  const tool = typeof toolId === 'string' && toolId ? toolId : null;
  if (tool && !PROVIDERS[tool]) return { ok: false, error: `${tool} accounts cannot go on the switching list` };
  const registered = accounts();
  const activeIds = Object.fromEntries(Object.keys(PROVIDERS).map((id) => [id, activeId(id)]));
  try {
    // The settings are read after the slow part, just before the save, so a change saved
    // meanwhile by the tray or the command line is not undone.
    const rowAccounts = await laneAccounts();
    const { settings, added } = putAccountsOnList(loadSettings(), { accounts: registered, laneAccounts: rowAccounts, activeIds, toolId: tool });
    if (!added) return { ok: true, added: 0 };
    saveSettings(settings);
    refresh();
    return { ok: true, added };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

/**
 * The line under one tool's heading on Accounts, or null when no account of the tool is the
 * one new terminals use (the page then says how many accounts or folders it has). It says
 * who new terminals use and why there is or is not something to switch to. `tool` is the
 * tool as stateSnapshot sends it (name, hasQuota, followsLanes, ranksByReset,
 * activeOnMetered, runOutLine from runOutView), `accounts` that tool's accounts with their
 * sign-ins, `lanes` the switching list.
 *
 * A tool other than Claude Code that only switches by itself from the switching list gets
 * a link that puts its accounts on the list, through putAccountsOnList.
 */
export function toolSummary({ tool = {}, accounts = [], mode = 'off', lanes = [] } = {}) {
  const active = accounts.find((a) => a.id === tool.activeAccountId);
  if (!active) return null;
  const head = `New terminals use: ${active.label}.`;
  const others = accounts.filter((a) => a.id !== active.id);
  if (!others.length) return { text: `${head} There is no other account to switch to.`, link: null };
  const out = others.filter((a) => a.login?.signedIn === false).map((a) => a.label);
  if (out.length === others.length) {
    return { text: `${head} ${listed(out)} ${out.length === 1 ? 'is' : 'are'} not signed in, so there is nothing to switch to.`, link: null };
  }
  if (tool.followsLanes && tool.hasQuota !== false) {
    const byReset = tool.ranksByReset !== false && tool.activeOnMetered !== true;
    return { text: `${head} Switchboard picks it from the switching list${byReset ? ', soonest weekly reset first' : ''}.`, link: null };
  }
  const onList = lanes.some((l) => l?.harness === tool.id);
  const link = mode === 'auto' && tool.id !== 'claude' && tool.hasQuota !== false && !onList
    ? { label: accounts.length === 2 ? 'Add both accounts' : `Add all ${accounts.length} accounts`, toolId: tool.id }
    : null;
  // A tool Switchboard reads no usage for is not switched from the list, yet while it is on
  // the list its cards offer no Use for new terminals either (defaultFollowsLanes), so the
  // line says where the button went and how to get it back.
  if (tool.followsLanes) {
    const hidden = `${tool.name} is on the switching list, so Use for new terminals is not offered. To choose by hand, set When an account runs out to Tell me or Do nothing.`;
    return { text: [head, tool.runOutLine, hidden].filter(Boolean).join(' '), link: null };
  }
  if (tool.runOutLine) return { text: `${head} ${tool.runOutLine}`, link };
  if (mode === 'off') return { text: `${head} You choose which one with Use for new terminals.`, link: null };
  return { text: head, link };
}

/** toolSummary for every tool, by tool id, from what stateSnapshot (src/main.js) has read. */
export function toolSummaries({ providers = {}, accounts = [], mode = 'off', lanes = [] } = {}) {
  return Object.fromEntries(Object.values(providers).map((p) => [p.id, toolSummary({ tool: p, accounts: accounts.filter((a) => a.provider === p.id), mode, lanes })]));
}
