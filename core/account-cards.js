import fs from 'node:fs';
import path from 'node:path';
import { addAccount } from './accounts.js';
import { cleanGettingStarted, listQuestion } from './getting-started.js';
import { offPathNote, TOOLS } from './providers.js';
import { otherToolSignIn, stateTone } from './state-tones.js';
import { antigravityUsage } from './usage-reading.js';

/**
 * What each account card on the Accounts page says and offers, and the card that waits for
 * a sign-in. The page draws these and decides nothing: which state an account is in, which
 * buttons it gets, which card opens by itself, and every word on it come from here, worded
 * from what the main process has really read (each account's sign-in, the tool's settings,
 * the switching list). What cannot be read is said to be unknown, never guessed.
 */

/** How long the waiting card says "Waiting for you to sign in" before it says that no sign-in has been seen yet (lateText). */
export const SIGN_IN_WAIT_MS = 5 * 60 * 1000;

/** The line under the name box of "+ Add <tool> account", so nobody is surprised by the terminal and the browser. */
export const ADD_ACCOUNT_NOTE = 'Switchboard makes a new folder for this account and opens a terminal where you sign in with your browser. Your other accounts are not touched.';

/** What Health says after its Sign in button opened the sign-in terminal. */
export const SIGN_IN_OPENED = 'A terminal has opened. Sign in there with your browser, then run the checks again.';

/** The hover text of "Open terminal" on an account card. */
export function openTerminalTitle(label) {
  return `Only that window uses ${label}. Everything else stays as it is.`;
}

/** The part of an email address before the @, or null when there is none to read. */
function emailName(email) {
  const at = typeof email === 'string' ? email.indexOf('@') : -1;
  return at > 0 ? email.slice(0, at).trim() || null : null;
}

/**
 * The name offered for a sign-in Switchboard found on a new install: for Claude Code the
 * part of the email before the @ when it can be read, otherwise "Main". Never "Default",
 * which read as "the one it came with" rather than as a name.
 */
export function suggestedAccountName({ provider, email } = {}) {
  return (provider === 'claude' && emailName(email)) || 'Main';
}

/**
 * The email address Claude Code records for the sign-in in a folder, or null. It is in the
 * folder's own `.claude.json` when CLAUDE_CONFIG_DIR names the folder, and in the file of
 * that name beside the vendor's own `.claude` folder when nothing does, so both are tried.
 * The address is not a secret; nothing else in the file is read.
 */
export function readClaudeEmail(home, readFile = fs.readFileSync) {
  const files = [path.join(home, '.claude.json')];
  if (path.basename(home).toLowerCase() === '.claude') files.push(path.join(path.dirname(home), '.claude.json'));
  for (const file of files) {
    try {
      const address = JSON.parse(readFile(file, 'utf8'))?.oauthAccount?.emailAddress;
      if (typeof address === 'string' && address.includes('@')) return address;
    } catch {
      // A missing or unreadable file is no address; the next place is tried.
    }
  }
  return null;
}

/**
 * Register the sign-ins found at a start (detectDefaults). Each keeps the short name used
 * in commands that it always had (claude-default), because scripts and the switching list
 * may already name it. On a new install the label is the suggested name instead of
 * "Default", and the account is offered for naming (`offerNames`), so its card opens with
 * the name box. An existing computer's accounts are never renamed by this.
 */
export function registerFoundAccounts(registry, found = [], { newInstall = false, readEmail = readClaudeEmail } = {}) {
  const added = [];
  for (const f of found) {
    const account = addAccount(registry, f);
    if (newInstall) account.label = suggestedAccountName({ provider: f.provider, email: f.provider === 'claude' ? readEmail(f.home) : null });
    added.push(account);
  }
  return { added, offerNames: newInstall ? added.map((a) => a.id) : [] };
}

/**
 * Whether an account still has the name Switchboard gave it when it found the sign-in:
 * the short name made from "Default" (claude-default), with the label "Default", "Main" or
 * the suggested name. While it does, Rename stays in view on its card instead of in the
 * "..." menu, because a person has not named it yet.
 */
export function keepsGivenName(account = {}, login = null) {
  if (account.id !== `${account.provider}-default`) return false;
  return ['Default', 'Main', suggestedAccountName({ provider: account.provider, email: login?.email })].includes(account.label);
}

const NO_READING = { signedIn: null, level: 'info', detail: 'Sign-in status unavailable' };

/**
 * One account's card. `tool` is the tool as the Accounts page gets it (name, installed,
 * hasQuota, followsLanes, canSignOut), `login` the sign-in as read, `isDefault` whether new
 * terminals use it, `checkedAt` when the sign-in was read and `offerName` whether its name
 * box opens by itself (registerFoundAccounts).
 *
 * The state is one of four, each a dot and a few words:
 * - signed-in: green, "Signed in".
 * - renew: signed in, but the sign-in has ended or ends within the week (only Claude Code
 *   says so); amber, "Needs a new sign-in", with "Sign in again" in view.
 * - signed-out: amber, "Not signed in", with "Sign in" as the card's one filled button.
 * - unknown: the sign-in could not be read; grey, "Sign-in not known", with when it was
 *   checked. Not counted as signed out, so it still offers Use for new terminals.
 * A card whose sign-in is about to run out opens by itself; the rest stay folded. A signed-out
 * card stays folded too, as the mockup draws it: its head already says "Not signed in" with
 * Sign in beside it and "Sign in to see usage." under it, and opened it only repeated that.
 */
export function accountCardView({ tool = {}, account = {}, login = null, isDefault = false, checkedAt = null, offerName = false } = {}) {
  const l = login ?? NO_READING;
  const label = account.label;
  const state = l.signedIn === true ? (l.level === 'warn' ? 'renew' : 'signed-in') : l.signedIn === false ? 'signed-out' : 'unknown';
  const stateText = { 'signed-in': 'Signed in', renew: 'Needs a new sign-in', 'signed-out': 'Not signed in', unknown: 'Sign-in not known' }[state];
  // const tone = { 'signed-in': 'ok', renew: 'warn', 'signed-out': 'warn', unknown: 'unknown' }[state];
  // The colour comes from the one table every page uses (core/state-tones.js).
  const tone = stateTone(state === 'unknown' ? 'sign-in-unknown' : state);
  const detail = String(l.detail ?? '').replace(/\.+$/, '');
  // The second line when there is no email to show: why it needs the person, or nothing.
  let quiet = null;
  if (state === 'signed-out') {
    const cause = detail && detail !== 'Not signed in' ? `${detail}. ` : '';
    quiet = `${cause}${tool.hasQuota ? 'Sign in to see usage.' : ''}`.trim() || null;
  } else if (state === 'renew') {
    quiet = detail ? `${detail}.` : null;
  } else if (state === 'unknown') {
    quiet = 'Switchboard could not check this sign-in.';
  }
  const person = state === 'signed-in' || state === 'renew'
    ? [l.email, l.plan ? `${l.plan} plan` : null].filter(Boolean).join(' · ') || null
    : null;
  const bin = tool.installed === false ? null : (TOOLS.find((t) => t.id === account.provider)?.bin ?? null);
  const terminal = bin ? { kind: 'terminal', label: 'Open terminal', title: openTerminalTitle(label), bin } : null;
  const signIn = { kind: 'signin', label: state === 'signed-out' ? 'Sign in' : 'Sign in again', title: `Opens a terminal where you sign in to ${label}` };
  const renameInView = keepsGivenName(account, l);

  const buttons = [];
  if (state === 'signed-out' || state === 'renew') buttons.push({ ...signIn, primary: true });
  // Switching to an account nobody is signed into would hand every new terminal a folder that
  // cannot run anything, so a signed-out card does not offer it. While the switching list
  // picks the tool's account, a switch made here would be put back, so it is not offered either.
  if (!isDefault && !tool.followsLanes && state !== 'signed-out') {
    buttons.push({ kind: 'use', label: 'Use for new terminals', title: `Use ${label} for new ${tool.name} terminals` });
  }
  if (terminal && state !== 'signed-out') buttons.push(terminal);
  if (renameInView) buttons.push({ kind: 'rename', label: 'Rename' });

  const menu = [];
  if (terminal && state === 'signed-out') menu.push(terminal);
  if (!renameInView) menu.push({ kind: 'rename', label: 'Rename' });
  menu.push({ kind: 'color', label: 'Color' });
  if (state === 'signed-in' || state === 'unknown') menu.push(signIn);
  if (tool.canSignOut && l.signedIn === true) menu.push({ kind: 'signout', label: 'Sign out', title: `Runs ${tool.name}'s own sign-out for ${label} (the folder is never deleted)` });
  // The account new terminals use has no Remove: new terminals would be left pointing at a
  // folder Switchboard no longer lists. Another account is made the one first.
  if (!isDefault) menu.push({ kind: 'remove', label: 'Remove', danger: true, title: "Take it off Switchboard's list (the folder is never deleted)" });

  return {
    state,
    stateText,
    tone,
    // Where the dot and its words go: beside the name when the card needs the person, as the
    // mockup draws "Not signed in", otherwise at the end of the line under the name.
    stateAt: state === 'signed-out' || state === 'renew' ? 'name' : 'line',
    person,
    quiet,
    checkedAt: state === 'unknown' ? checkedAt : null,
    // open: state === 'signed-out' || state === 'renew',
    open: state === 'renew',
    offerName: Boolean(offerName),
    buttons,
    menu,
  };
}

/**
 * Every account's card for the Accounts page, by account id, from the tools and the
 * accounts with their sign-ins as stateSnapshot (src/main.js) reads them. `checkedAt` is a
 * time, or a function giving each account's, for when its sign-in was last read.
 */
export function accountCardViews({ providers = {}, accounts = [], checkedAt = null, nameOffers = new Set() } = {}) {
  const cards = {};
  for (const account of accounts) {
    const tool = providers[account.provider];
    if (!tool) continue;
    cards[account.id] = accountCardView({ tool, account, login: account.login, isDefault: account.id === tool.activeAccountId, checkedAt: typeof checkedAt === 'function' ? checkedAt(account) : checkedAt, offerName: nameOffers.has(account.id) });
  }
  return cards;
}

/**
 * The sign-ins Switchboard is waiting for, kept by the main process so the waiting card
 * stays on screen however often the page is drawn. `before` is what was known of the
 * sign-in when the terminal opened (`signedIn` and the credential file's `stamp`), so a
 * second sign-in of an account that was already signed in is noticed by its new file.
 */
export function createSignInWaits({ now = Date.now } = {}) {
  const waits = new Map();
  return {
    // "Open the terminal again" starts the same wait over: the five minutes count from now,
    // but it is still the account that was just added, and what was known before the first
    // terminal opened still decides whether the sign-in has landed.
    start(account, { added = false, before = null } = {}) {
      const was = waits.get(account.id);
      waits.set(account.id, { accountId: account.id, provider: account.provider, startedAt: now(), added: added === true || was?.added === true, before: was?.before ?? before ?? { signedIn: null, stamp: null } });
    },
    stop(accountId) {
      return waits.delete(accountId);
    },
    list() {
      return [...waits.values()];
    },
  };
}

/**
 * What a Sign in says when the account's tool is not on this computer. The sign-in runs the
 * tool's own login command in a terminal, so without the tool the terminal opened only to
 * print PowerShell's "is not recognized as the name of a cmdlet" (2026-12-19: Codex on a
 * laptop where it had never been installed). Saying so, and where to install it, is the
 * honest answer.
 */
export function notInstalledSignInText(toolName) {
  return `${toolName} is not installed on this computer, so there is nothing to sign in with yet. Install it first on the Tools page, then sign in.`;
}

/**
 * Why a Sign in cannot start the account's tool, or null when nothing stands in its way.
 * `tool` is the tool as detectInstalled reads it now (installed, onPath, path, name), or null
 * when it could not be read: unknown is not missing, so that does not stop the sign-in.
 * A tool found only in its install folder, not on PATH, is there but cannot be started by
 * name either, so it gets Health's own words for that (offPathNote).
 */
export function signInBlocker(tool) {
  if (!tool) return null;
  if (tool.installed === false) return notInstalledSignInText(tool.name);
  return offPathNote(tool);
}

/**
 * Open an account's sign-in terminal and start waiting for it. The body of the window's
 * sign-in handler and of the Sign in button on Health: `accounts` reads the registry,
 * `open` opens the terminal, `waits` is createSignInWaits, `before` reads what is known of
 * the sign-in now. `added` marks an account that was just made with "+ Add <tool> account".
 *
 * `tool(provider)` reads the tool as it is on this computer now. Every Sign in button comes
 * here (the account card, Health, the switching list, the waiting card), so the one check
 * covers them all: a tool that cannot be started opens no terminal and starts no wait.
 */
export async function startSignIn(accountId, { added = false } = {}, { accounts, open, waits, before, tool = null }) {
  const account = accounts().find((a) => a.id === accountId);
  if (!account) throw new Error(`no such account: ${accountId}`);
  const why = tool ? signInBlocker(await tool(account.provider)) : null;
  if (why) throw new Error(why);
  const was = before(account);
  await open(account);
  waits.start(account, { added, before: was });
  return { ok: true };
}

/** "A", "A and B". */
function listed(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

/**
 * What the waiting card says once SIGN_IN_WAIT_MS has passed without a new sign-in. It sits
 * beside the account's own card, so it may not contradict it: "Not signed in to Work yet."
 * only while the sign-in reads as signed out and was not signed in before; an account that
 * was signed in when Sign in again opened the terminal still is, so its card says "Signed
 * in" or "Needs a new sign-in" and this says only that no new sign-in has been seen; one
 * whose sign-in cannot be read is not said to be signed out.
 */
function lateText(label, before, login) {
  if (before?.signedIn === true) return `Switchboard has not seen a new sign-in to ${label} yet.`;
  if (login.signedIn === false) return `Not signed in to ${label} yet.`;
  return `Switchboard has not seen a sign-in to ${label} yet.`;
}

/**
 * The waiting cards, one per sign-in being waited for, in the order they started.
 *
 * - waiting: "Waiting for you to sign in to Work in the terminal that just opened." with
 *   "Open the terminal again" and "Stop waiting".
 * - late: after SIGN_IN_WAIT_MS, "Not signed in to Work yet." with the same two buttons, or
 *   "Switchboard has not seen a new sign-in to Work yet." when Work was signed in before
 *   (lateText). Stopping leaves the account as its own card says it is.
 * - landed: "Work is signed in." with "Use Work for new terminals now" and "Keep using
 *   Main" where a switch is allowed, otherwise "Got it". After a second Claude Code or
 *   Codex account it asks what should happen when one runs out (`ask`), and for Codex it
 *   also offers the switching list when core's question applies (`list`). For Claude Code
 *   it warns when the email is one another account already has (`sameEmail`).
 *
 * `stampOf(account)` reads the credential file's stamp now. `settings` is for the switching
 * list question; `installed` is a Set of tool ids.
 */
export function signInWaitViews({ waits = [], accounts = [], providers = {}, settings = {}, installed = null, stampOf = () => null, now = Date.now() } = {}) {
  const views = [];
  for (const w of waits) {
    const account = accounts.find((a) => a.id === w.accountId);
    const tool = providers[w.provider];
    if (!account || !tool) continue;
    const label = account.label;
    const login = account.login ?? NO_READING;
    const landed = login.signedIn === true && (w.before?.signedIn !== true || stampOf(account) !== w.before?.stamp);
    const again = [{ id: 'reopen', label: 'Open the terminal again' }, { id: 'stop', label: 'Stop waiting' }];
    if (!landed) {
      const late = now - w.startedAt >= SIGN_IN_WAIT_MS;
      views.push({
        accountId: account.id,
        provider: w.provider,
        kind: late ? 'late' : 'waiting',
        // text: late ? `Not signed in to ${label} yet.` : `Waiting for you to sign in to ${label} in the terminal that just opened.`,
        text: late ? lateText(label, w.before, login) : `Waiting for you to sign in to ${label} in the terminal that just opened.`,
        buttons: again,
        ask: null,
        list: null,
        sameEmail: null,
      });
      continue;
    }
    const mine = accounts.filter((a) => a.provider === w.provider);
    const active = mine.find((a) => a.id === tool.activeAccountId) ?? null;
    const canUse = !tool.followsLanes && active?.id !== account.id;
    const buttons = canUse
      ? [{ id: 'use', label: `Use ${label} for new terminals now` }, active ? { id: 'keep', label: `Keep using ${active.label}` } : { id: 'done', label: 'Got it' }]
      : [{ id: 'done', label: 'Got it' }];
    const second = w.added && mine.length === 2 && (w.provider === 'claude' || w.provider === 'codex');
    const question = second && w.provider === 'codex'
      ? listQuestion({ mode: settings.quotaWatch, accounts, lanes: settings.lanes ?? [], installed, answered: cleanGettingStarted(settings.gettingStarted).listAnswered })
      : null;
    const email = typeof login.email === 'string' ? login.email.toLowerCase() : null;
    const twins = w.provider === 'claude' && email
      ? mine.filter((a) => a.id !== account.id && typeof a.login?.email === 'string' && a.login.email.toLowerCase() === email).map((a) => a.label)
      : [];
    views.push({
      accountId: account.id,
      provider: w.provider,
      kind: 'landed',
      text: `${label} is signed in.`,
      buttons,
      ask: second ? { text: 'What should happen when one runs out?' } : null,
      list: question && question.toolId === w.provider ? { toolId: question.toolId, text: question.text } : null,
      sameEmail: twins.length ? `${label} signed in with the same email as ${listed(twins)}, so they may be one subscription. Check that you used the account you meant.` : null,
    });
  }
  return views;
}

/**
 * Whether the Antigravity card has a place on Accounts: only when its app or its
 * command-line tool is installed, or it is signed in. Otherwise it is a row in the fold of
 * tools not on this computer, which keeps its "Install CLI" button.
 */
export function antigravityOnAccounts(ag = {}) {
  return Boolean(ag.appInstalled || ag.cliInstalled || ag.signedIn);
}

/**
 * The words on the Antigravity card's sync button. Usage comes from the agy CLI. The plan
 * name (Pro, Ultra) is extra information that only the desktop app records: the CLI reports
 * no plan (checked 2026-12-22 with `agy usage --json`, `agy login --status` and `agy models`).
 * The button always tries the desktop app for the plan, and a missing app is never an error
 * (the owner, 2026-12-22: the plan "is added on information, which is nice, but it's not
 * required"). `appInstalled` only sees the per-user install, so it chooses the words, never
 * whether the app is tried: an install found only on the Start menu is still opened.
 */
export function antigravitySync(ag = {}) {
  if (ag.appInstalled) {
    return {
      label: 'Sync plan',
      title: 'Refresh usage, then open the Antigravity desktop app to read your Google AI plan',
    };
  }
  return {
    label: 'Refresh usage',
    title: 'Refresh Antigravity usage from the agy command line. The plan name is shown when the Antigravity desktop app is installed.',
  };
}

/**
 * The Antigravity presence the window gets: what was read, where Accounts shows it, and
 * whether its usage is reported (antigravityUsage, the answer its switching list row takes).
 */
export function antigravityForWindow(ag = {}) {
  // return { ...ag, onAccounts: antigravityOnAccounts(ag) };
  // return { ...ag, onAccounts: antigravityOnAccounts(ag), usage: antigravityUsage(ag) };
  // `signIn` is the card's words and tone for the sign-in: grey when it is not signed in, as
  // for every tool whose accounts Switchboard does not switch (core/state-tones.js).
  // return { ...ag, onAccounts: antigravityOnAccounts(ag), usage: antigravityUsage(ag), signIn: otherToolSignIn(ag.signedIn) };
  // `sync` is what the card's sync button does (antigravitySync).
  return { ...ag, onAccounts: antigravityOnAccounts(ag), usage: antigravityUsage(ag), signIn: otherToolSignIn(ag.signedIn), sync: antigravitySync(ag) };
}
