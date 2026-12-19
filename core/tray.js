import { PROVIDERS } from './accounts.js';
import { RUN_OUT_CHOICES } from './everyday.js';
import { accountUseOrder, defaultFollowsLanes, ranksByReset, tooFullForDefault } from './lanes.js';
import { pct, readable, resetWhen, spentEvidence } from './lanes-util.js';
import { accountBadge, stateTone } from './state-tones.js';
import { reportsUsage } from './usage-reading.js';
import { meterTone } from './hooks.js';

/**
 * What the tray menu says, as data.
 *
 * The menu is the only part of Switchboard most people see most days, and until now it
 * was also the only part with nothing behind it that could be checked. Building it as a
 * list of plain rows means the wording, the ordering and the decisions about what to hide
 * can be tested without an Electron window; `src/main.js` turns each row into a menu item
 * and attaches the click.
 *
 * Row kinds: warning, heading, account, status, submenu, watch, command, checkbox,
 * separator. Anything that needs to run something carries an `action` naming what, never
 * a function, so a row stays comparable in a test.
 */

/**
 * When a limit comes back: a time today, a weekday this week, otherwise a date.
 *
 * The formatting is an argument so it can be pinned in a test. Left alone it follows the
 * machine, which is what someone reading their own tray wants.
 */
export function whenBack(at, now = Date.now(), { locale, timeZone } = {}) {
  const when = new Date(at);
  const hours = (at - now) / (60 * 60 * 1000);
  if (hours < 12) return when.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit', timeZone });
  if (hours < 24 * 6) return when.toLocaleDateString(locale, { weekday: 'long', timeZone });
  return when.toLocaleDateString(locale, { timeZone });
}

/**
 * The short state word on an account row, or null when the account is plainly fine.
 *
 * A row used to be the label and nothing else, so an account that was signed out or out
 * of quota looked exactly like a working one, and clicking it pointed the whole machine
 * at something that could not run. Saying nothing when all is well keeps the menu quiet:
 * a word here always means "this one is not simply ready".
 */
export function accountNote(login, snapshot, now = Date.now(), format = {}) {
  if (login?.signedIn === false) return 'signed out';
  if (login?.signedIn !== true) return null;
  const evidence = spentEvidence(snapshot, now);
  if (evidence.state === 'spent') {
    return evidence.resetsAt ? `out until ${whenBack(evidence.resetsAt, now, format)}` : 'limit reached';
  }
  if (evidence.state === 'clear' && readable(snapshot)) return null;
  return 'usage unknown';
}

/**
 * Whether an account note says the account has run out: "out until 3:00 PM", or "limit
 * reached" when no reset time is known. The Usage Monitor's LIMIT REACHED badge and the
 * Accounts page both ask this, so the two wordings are recognised in one place.
 */
export function noteSaysOut(note) {
  return typeof note === 'string' && (note.startsWith('out until') || note === 'limit reached');
}

/** The two account-wide meters that fit in the Windows hover text. */
export function accountUsage(snapshot) {
  if (!readable(snapshot)) return null;
  const values = [
    ['five-hour', pct(snapshot, 'session')],
    ['week', pct(snapshot, 'week')],
  ];
  const shown = values
    .filter(([, value]) => value != null && Number.isFinite(Number(value)))
    .map(([label, value]) => `${label} ${Number(value)}%`);
  return shown.length ? shown.join(', ') : null;
}

/**
 * The same two meters, squeezed enough for several accounts in the Windows tooltip. The
 * only place the short forms 5h and wk are kept: this text is used only when the full
 * wording would be cut off at 127 characters, and a cut-off hover hides accounts.
 */
export function compactAccountUsage(snapshot) {
  if (!readable(snapshot)) return null;
  const values = [
    ['5h', pct(snapshot, 'session')],
    ['wk', pct(snapshot, 'week')],
  ];
  const shown = values
    .filter(([, value]) => value != null && Number.isFinite(Number(value)))
    .map(([label, value]) => `${label}${Number(value)}%`);
  return shown.length ? shown.join(' ') : null;
}

/**
 * Extract Antigravity quota rate-limit windows into Gemini, Claude & GPT, and Credits.
 */
export function parseAntigravityWindows(snapshot) {
  if (!readable(snapshot) || !Array.isArray(snapshot?.windows)) return null;
  let gemini5h = null;
  let geminiWeek = null;
  let claude5h = null;
  let claudeWeek = null;
  let credits = null;

  for (const w of snapshot.windows) {
    if (w.key === 'credits') {
      credits = w;
      continue;
    }
    const raw = `${w.label || ''} ${w.key || ''}`.toLowerCase();
    const isGemini = raw.includes('gemini');
    const isClaude = raw.includes('claude') || raw.includes('gpt');
    // The label is matched as well as the key, in each form it has had: a reading kept from
    // an older version says (5h), a new one says (five-hour).
    const is5h = raw.includes('5h') || raw.includes('5-hour') || raw.includes('five-hour') || raw.includes('five hour') || raw.includes('5 hour');
    const isWeek = raw.includes('week') || raw.includes('weekly') || raw.includes('wk');

    if (isGemini) {
      if (is5h) gemini5h = w;
      else if (isWeek) geminiWeek = w;
    } else if (isClaude) {
      if (is5h) claude5h = w;
      else if (isWeek) claudeWeek = w;
    }
  }

  if (!gemini5h && !geminiWeek && !claude5h && !claudeWeek && !credits) return null;
  return { gemini5h, geminiWeek, claude5h, claudeWeek, credits };
}

/**
 * Detailed usage and availability lines for Antigravity in the tray menu.
 */
export function antigravityMenuUsage(snapshot, now = Date.now(), format = {}) {
  const parsed = parseAntigravityWindows(snapshot);
  if (!parsed) return [];
  const lines = [];

  const formatBucket = (name, b5h, bWk) => {
    if (!b5h && !bWk) return null;
    const parts = [];
    if (b5h && b5h.usedPercent != null) {
      if (b5h.usedPercent >= 100) {
        parts.push(b5h.resetsAt ? `five-hour out until ${whenBack(b5h.resetsAt, now, format)}` : 'five-hour limit reached');
      } else {
        parts.push(`five-hour ${b5h.usedPercent}%`);
      }
    }
    if (bWk && bWk.usedPercent != null) {
      if (bWk.usedPercent >= 100) {
        parts.push(bWk.resetsAt ? `week out until ${whenBack(bWk.resetsAt, now, format)}` : 'week limit reached');
      } else {
        parts.push(`week ${bWk.usedPercent}%`);
      }
    }
    return parts.length ? `${name}: ${parts.join(', ')}` : null;
  };

  const gemini = formatBucket('Gemini', parsed.gemini5h, parsed.geminiWeek);
  if (gemini) lines.push(gemini);

  const claude = formatBucket('Claude & GPT', parsed.claude5h, parsed.claudeWeek);
  if (claude) lines.push(claude);

  if (parsed.credits?.valueLabel) {
    lines.push(`Credits: ${parsed.credits.valueLabel}`);
  }

  return lines;
}

/**
 * Compact or detailed usage lines for Antigravity in the tray tooltip.
 */
export function antigravityTooltipLines(snapshot, { compact = false, singleLine = false, now = Date.now(), format = {} } = {}) {
  const parsed = parseAntigravityWindows(snapshot);
  if (!parsed) return [];

  const formatWindow = (b5h, bWk, name, shortName) => {
    if (!b5h && !bWk) return null;
    if (compact) {
      const parts = [];
      if (b5h && b5h.usedPercent != null) {
        if (b5h.usedPercent >= 100) {
          parts.push(b5h.resetsAt ? `out until ${whenBack(b5h.resetsAt, now, format)}` : 'out');
        } else {
          parts.push(`5h${b5h.usedPercent}%`);
        }
      }
      if (bWk && bWk.usedPercent != null) {
        if (bWk.usedPercent >= 100) {
          parts.push(bWk.resetsAt ? `wk out` : 'out');
        } else {
          parts.push(`wk${bWk.usedPercent}%`);
        }
      }
      return parts.length ? `${shortName} ${parts.join(' ')}` : null;
    } else {
      const parts = [];
      if (b5h && b5h.usedPercent != null) {
        if (b5h.usedPercent >= 100) {
          parts.push(b5h.resetsAt ? `out until ${whenBack(b5h.resetsAt, now, format)}` : 'limit reached');
        } else {
          parts.push(`five-hour ${b5h.usedPercent}%`);
        }
      }
      if (bWk && bWk.usedPercent != null) {
        if (bWk.usedPercent >= 100) {
          parts.push(bWk.resetsAt ? `week out until ${whenBack(bWk.resetsAt, now, format)}` : 'week limit reached');
        } else {
          parts.push(`week ${bWk.usedPercent}%`);
        }
      }
      return parts.length ? `${name}, ${parts.join(', ')}` : null;
    }
  };

  const gemini = formatWindow(parsed.gemini5h, parsed.geminiWeek, 'Gemini', 'Gemini');
  const claude = formatWindow(parsed.claude5h, parsed.claudeWeek, 'Claude & GPT', 'Claude');

  const items = [gemini, claude].filter(Boolean);
  if (!items.length) return [];
  if (singleLine) {
    return [items.join(' ')];
  }
  return items;
}

/**
 * The three things the watch can do when an account runs out, in plain words. Taken from
 * core/everyday.js, where the window's Settings card and Accounts row get them too, so the
 * tray menu, the Usage Monitor and the window name each choice the same way.
 */
export const WATCH_MODES = RUN_OUT_CHOICES.map(({ id, label }) => [id, label]);

/**
 * Everything wrong that the tray can say, in the order it should be read.
 *
 * Each of these is something the app already knew and the tray used to keep to itself.
 * They appear only when true, so a machine with nothing wrong sees none of them. The
 * menu and the hover text both build from this one list, because a hover that disagrees
 * with the menu underneath it is worse than a hover that says less.
 */
export function trayWarnings(facts = {}) {
  // const warnings = [];
  // if (accounts.length === 0) {
  //   warnings.push({ kind: 'warning', label: 'No accounts set up yet, open Switchboard', action: 'open:accounts' });
  // }
  // if (overrideBlocking) {
  //   warnings.push({ kind: 'warning', label: 'A sign-in setting is blocking switching: open the health checks', action: 'open:health' });
  // }
  // for (const name of strandedProviders) {
  //   warnings.push({ kind: 'warning', label: `${name} is pointed at a folder that is not one of your accounts`, action: 'open:accounts' });
  // }
  // if (update) {
  //   warnings.push({ kind: 'warning', label: `Update available: ${update}`, action: 'open:about' });
  // }
  // return warnings;
  return warningEntries(facts).map(({ label, action }) => ({ kind: 'warning', label, action }));
}

/**
 * The same warnings as things that need the person, for the status sentence
 * (core/attention.js). The Usage Monitor draws each one in amber right under the sentence,
 * so the sentence counts them rather than saying nothing needs the person above them.
 * `checksKnown` leaves out the one the health checks already name (a sign-in setting that
 * blocks switching is a check of its own), so it is not counted twice.
 */
export function trayWarningNeeds(facts = {}, { checksKnown = false } = {}) {
  return warningEntries(facts)
    .filter((w) => !(checksKnown && w.coveredByChecks))
    .map((w) => ({ id: w.id, level: 'warn', title: w.title, place: w.action.slice('open:'.length) }));
}

/** Each warning once: the words the tray and the Usage Monitor show, and the sentence's. */
function warningEntries({ accounts = [], overrideBlocking = false, strandedProviders = [], update = null } = {}) {
  const entries = [];
  if (accounts.length === 0) {
    entries.push({ id: 'no-accounts', label: 'No accounts set up yet, open Switchboard', title: 'No accounts are set up yet', action: 'open:accounts' });
  }
  if (overrideBlocking) {
    entries.push({ id: 'override-blocking', label: 'A sign-in setting is blocking switching: open the health checks', title: 'A sign-in setting is blocking switching', action: 'open:health', coveredByChecks: true });
  }
  for (const name of strandedProviders) {
    entries.push({ id: `stranded-${name}`, label: `${name} is pointed at a folder that is not one of your accounts`, title: `${name} is pointed at a folder that is not one of your accounts`, action: 'open:accounts' });
  }
  if (update) {
    entries.push({ id: 'update', label: `Update available: ${update}`, title: `Update available: ${update}`, action: 'open:about' });
  }
  return entries;
}

/**
 * The tray keeps one yes, no or unknown per account; the lane rules read a sign-in state.
 * An account with no answer is left out, which they read as unknown.
 */
export function loginStatesFrom(signedIn = {}) {
  return Object.fromEntries(Object.entries(signedIn ?? {})
    .filter(([, value]) => value === true || value === false)
    .map(([id, value]) => [id, { signedIn: value }]));
}

export function trayModel({
  providers = [],
  accounts = [],
  activeIds = {},
  notes = {},
  alsoSignedIn = [],
  terminals = [],
  watchMode = 'off',
  lanes = [],
  // What the tray already holds about each account (usage, signed in or not) and each
  // lane (cooldowns, and when a limit report placed them), to list accounts in the order
  // they would be used.
  quotas = {},
  signedIn = {},
  cooldowns = {},
  cooldownSince = {},
  overrideBlocking = false,
  strandedProviders = [],
  update = null,
  // true, false, or null when the start-up entry could not be read (core/startup.js).
  startWithWindows = false,
  now = Date.now(),
  locale = undefined,
  antigravityQuota = null,
} = {}) {
  const rows = [];

  const warnings = trayWarnings({ accounts, overrideBlocking, strandedProviders, update });
  if (warnings.length) rows.push(...warnings, { kind: 'separator' });

  for (const provider of providers) {
    // When the watch picks this tool's account, a row picked here would be switched
    // straight back, so the rows still show which account is in use but no longer offer
    // to change it, and the heading says how it is picked. The rows are listed in the
    // order they would be used, so the heading and the list agree. See defaultFollowsLanes.
    const followsLanes = defaultFollowsLanes({ quotaWatch: watchMode, lanes }, provider.id);
    const mine = followsLanes
      ? accountUseOrder(accounts, lanes, provider.id, { now, quotas, loginStates: loginStatesFrom(signedIn), cooldowns, cooldownSince }, activeIds[provider.id] ?? null)
      : accounts.filter((a) => a.provider === provider.id);
    if (!mine.length) continue; // a tool with no accounts is the window's business
    // A tool with no usage reading is never moved between subscription accounts (see
    // followsLanesNote), so its heading does not claim the lane order sets it.
    // const how = !PROVIDERS[provider.id]?.quota ? 'no usage reading'
    const how = !reportsUsage(provider.id) ? 'no usage reading'
      : ranksByReset({ quotaWatch: watchMode, lanes }, provider.id, accounts) ? 'soonest weekly reset first' : 'set by the switching list';
    rows.push({ kind: 'heading', label: followsLanes ? `${provider.name}, ${how}` : provider.name });
    for (const account of mine) {
      // An account too close to a limit to take the default is listed after those that
      // can, whatever its reset, so it says why. Without this the list read as out of
      // order beside a heading that says how the order is decided.
      const tooFull = followsLanes && tooFullForDefault(quotas[account.id], activeIds[provider.id] === account.id);
      const note = notes[account.id] ?? (tooFull ? 'nearly at limit' : null);
      rows.push({
        kind: 'account',
        accountId: account.id,
        provider: provider.id,
        label: note ? `${account.label}, ${note}` : account.label,
        checked: activeIds[provider.id] === account.id,
        enabled: !followsLanes,
        color: account.color ?? null,
      });
    }
    rows.push({ kind: 'separator' });
  }

  // Tools that hold one sign-in for the whole machine. There is nothing to pick between,
  // so they are lines to read rather than things to click; they are here because they are
  // accounts you have, and the window was the only place that admitted it.
  if (alsoSignedIn.length) {
    rows.push({ kind: 'heading', label: 'Also signed in' });
    for (const tool of alsoSignedIn) {
      const who = tool.who || (tool.signedIn ? 'signed in' : 'not signed in');
      rows.push({ kind: 'status', label: `${tool.name}, ${who}` });
      const agQuota = tool.quota ?? (tool.name === 'Antigravity' ? antigravityQuota : null);
      if (agQuota && readable(agQuota)) {
        const usageLines = antigravityMenuUsage(agQuota, now, { locale });
        for (const line of usageLines) {
          rows.push({ kind: 'status', label: `  ${line}` });
        }
      }
    }
    rows.push({ kind: 'separator' });
  }

  // Opening a terminal on a named account changes nothing machine-wide, which makes it
  // the one thing in this menu that is a click rather than a decision.
  const openable = terminals.filter((t) => t.bin);
  if (openable.length) {
    const items = [];
    for (const tool of openable) {
      if (!tool.accounts?.length) {
        items.push({ kind: 'terminal', label: tool.name, bin: tool.bin, accountId: null, color: null });
        continue;
      }
      for (const account of tool.accounts) {
        items.push({ kind: 'terminal', label: `${tool.name} on ${account.label}`, bin: tool.bin, accountId: account.id, color: account.color ?? null });
      }
    }
    rows.push({ kind: 'submenu', label: 'Open a terminal', items });
    rows.push({ kind: 'separator' });
  }

  // The old wording ("Notify when the default runs out") described the behaviour before
  // lanes existed. Naming the current mode in the parent shows it without opening it. The
  // last item of its submenu opens the page whose order the modes follow.
  const mode = WATCH_MODES.find(([id]) => id === watchMode) ?? WATCH_MODES[0];
  rows.push({
    kind: 'watch',
    label: `When an account runs out: ${mode[1]}`,
    modes: WATCH_MODES.map(([id, label]) => ({ id, label, checked: watchMode === id })),
    more: { label: 'Open the switching list...', action: 'open:lanes' },
  });
  rows.push({ kind: 'separator' });
  rows.push({ kind: 'command', label: 'Usage Monitor', action: 'open:flyout' });
  rows.push({ kind: 'command', label: 'Open Switchboard', action: 'open:accounts' });
  rows.push({ kind: 'command', label: 'Run health checks', action: 'open:health' });
  rows.push({ kind: 'command', label: 'About Switchboard', action: 'open:about' });
  rows.push({ kind: 'separator' });
  // A tick cannot say "unknown", so a reading that failed says so in the label rather
  // than showing an empty box that reads as off. Clicking it still turns it on.
  rows.push({ kind: 'checkbox', label: startWithWindows === null ? 'Start with Windows (could not read it)' : 'Start with Windows', checked: startWithWindows === true, action: 'startup' });
  rows.push({ kind: 'command', label: 'Quit', action: 'quit' });
  return rows;
}

/**
 * Windows shows at most 127 characters of tray tooltip and cuts whatever follows
 * without saying so, which is why the text below is fitted here rather than there.
 */
export const TOOLTIP_LIMIT = 127;
const TOOLTIP_INDENT = '\u2003';

/**
 * The hover text: every signed-in account, its usage when already cached, and anything
 * about it which is not simply ready.
 *
 * It takes the same input as the menu and says the same things in the same words,
 * because a hover that disagrees with the menu underneath it is worse than one that
 * says less. What cannot be fitted is counted rather than quietly dropped, so the
 * hover never passes off a part as the whole. When multiple accounts overflow the 127-char
 * limit, active accounts across providers are prioritized so each active tool (including
 * Antigravity) remains visible.
 */
export function trayTooltip(options = {}, limit = TOOLTIP_LIMIT) {
  // The status sentence (core/attention.js, statusView) comes first, as it does under the
  // window's tab strip and at the top of the Usage Monitor. The accounts are fitted into
  // what is left, by the same rules as before, so the whole stays within the limit.
  const statusLine = typeof options.status?.tray === 'string' ? options.status.tray.trim() : '';
  if (statusLine && statusLine.length < limit) {
    const room = limit - statusLine.length - 1;
    const rest = trayTooltip({ ...options, status: null }, room);
    return rest.length <= room ? `${statusLine}\n${rest}` : statusLine;
  }
  const {
    providers = [], accounts = [], activeIds = {}, notes = {}, quotas = {}, signedIn = {},
    antigravityQuota = null, alsoSignedIn = [], now = Date.now(), locale = undefined,
  } = options;
  const detailed = [];
  const compact = [];
  const activeDetailed = [];
  const activeCompact = [];

  for (const provider of providers) {
    const mine = accounts
      .filter((a) => a.provider === provider.id)
      .sort((a, b) => Number(activeIds[provider.id] === b.id) - Number(activeIds[provider.id] === a.id));
    const detailedAccounts = [];
    const compactAccounts = [];
    let activeDetailedAccount = null;
    let activeCompactAccount = null;

    for (const account of mine) {
      const note = notes[account.id];
      const usage = accountUsage(quotas[account.id]);
      const compactUsage = compactAccountUsage(quotas[account.id]);
      const selected = activeIds[provider.id] === account.id;
      // A cached usage reading is itself evidence that this account was active. The
      // explicit sign-in state also keeps a ready account visible before it has a reading.
      if (!selected && signedIn[account.id] !== true && !usage && !note) continue;
      // A previous reading belongs to the login that produced it. Once that login is
      // known to be gone, saying so is more useful than repeating its old percentages.
      const detail = note === 'signed out' ? note : (usage ?? note);
      const shortDetail = note === 'signed out' ? note : (compactUsage ?? note);
      const detLine = `${TOOLTIP_INDENT}${account.label}${detail ? `, ${detail}` : ''}`;
      const cmpLine = `${TOOLTIP_INDENT}${account.label}${shortDetail ? ` ${shortDetail}` : ''}`;
      detailedAccounts.push(detLine);
      compactAccounts.push(cmpLine);
      if (selected || !activeDetailedAccount) {
        activeDetailedAccount = detLine;
        activeCompactAccount = cmpLine;
      }
    }
    if (detailedAccounts.length) {
      detailed.push({ lines: [`${provider.name}:`, ...detailedAccounts], count: detailedAccounts.length });
      compact.push({ lines: [`${provider.name}:`, ...compactAccounts], count: compactAccounts.length });
      if (activeDetailedAccount) {
        activeDetailed.push({ lines: [`${provider.name}:`, activeDetailedAccount], count: 1 });
        activeCompact.push({ lines: [`${provider.name}:`, activeCompactAccount], count: 1 });
      }
    }
  }

  const agQuota = antigravityQuota ?? alsoSignedIn.find((t) => t.name === 'Antigravity')?.quota ?? null;
  const hasAgQuota = agQuota && readable(agQuota);
  if (hasAgQuota) {
    const agDetailed = antigravityTooltipLines(agQuota, { compact: false, now, format: { locale } });
    const agCompact = antigravityTooltipLines(agQuota, { compact: true, singleLine: false, now, format: { locale } });

    if (agDetailed.length) {
      const detLines = ['Antigravity:', ...agDetailed.map((l) => `${TOOLTIP_INDENT}${l}`)];
      detailed.push({ lines: detLines, count: agDetailed.length });
      activeDetailed.push({ lines: detLines, count: agDetailed.length });
    }
    if (agCompact.length) {
      const cmpLines = ['Antigravity:', ...agCompact.map((l) => `${TOOLTIP_INDENT}${l}`)];
      compact.push({ lines: cmpLines, count: agCompact.length });
      activeCompact.push({ lines: cmpLines, count: agCompact.length });
    }
  }

  const warnings = trayWarnings(options).map((w) => w.label);

  const complete = (groups) => [...warnings, ...groups.flatMap((group) => group.lines)].join('\n') || 'No accounts signed in';
  const detailedText = complete(detailed);
  if (detailedText.length <= limit) return detailedText;
  const compactText = complete(compact);
  if (compactText.length <= limit) return compactText;

  // Prioritize active accounts so all active providers fit within the limit. The accounts
  // that leaves out are still counted at the end, as everywhere else here: a hover that
  // lists one account per tool must not read as if there were no others.
  const total = (groups) => groups.reduce((sum, group) => sum + group.count, 0);
  const hiddenByActive = activeCompact.length ? Math.max(0, total(compact) - total(activeCompact)) : 0;
  const withTail = (text) => (hiddenByActive > 0 ? `${text}\nand ${hiddenByActive} more` : text);
  if (activeCompact.length) {
    const activeCompactText = withTail(complete(activeCompact));
    if (activeCompactText.length <= limit) return activeCompactText;

    if (hasAgQuota) {
      const agSingle = antigravityTooltipLines(agQuota, { compact: true, singleLine: true, now, format: { locale } });
      if (agSingle.length) {
        const singleCompactGroups = activeCompact.map((group) => {
          if (group.lines[0] === 'Antigravity:') {
            return { lines: ['Antigravity:', `${TOOLTIP_INDENT}${agSingle[0]}`], count: 1 };
          }
          return group;
        });
        const singleCompactText = withTail(complete(singleCompactGroups));
        if (singleCompactText.length <= limit) return singleCompactText;
      }
    }
  }

  const kept = [];
  const keptUnits = [];
  let used = 0;
  let dropped = 0;
  const units = [
    ...warnings.map((line) => ({ lines: [line], count: 1 })),
    ...(activeCompact.length ? activeCompact : compact),
  ];
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    const added = unit.lines.join('\n').length + (kept.length ? 1 : 0);
    if (used + added <= limit) {
      kept.push(...unit.lines);
      keptUnits.push({ ...unit, added });
      used += added;
    } else {
      dropped = units.slice(index).reduce((sum, rest) => sum + rest.count, 0);
      break;
    }
  }
  dropped += hiddenByActive;
  // Give a whole provider group back if that is what it takes to admit there are more.
  while (dropped > 0) {
    const tail = `and ${dropped} more`;
    const added = tail.length + (kept.length ? 1 : 0);
    if (used + added <= limit) {
      kept.push(tail);
      break;
    }
    const removed = keptUnits.pop();
    if (!removed) break;
    kept.splice(kept.length - removed.lines.length, removed.lines.length);
    used -= removed.added;
    dropped += removed.count;
  }
  return kept.join('\n') || 'No accounts signed in';
}

/**
 * The small square swatch drawn beside an account in the tray menu, as raw BGRA pixels.
 * It is square, as the account's mark is everywhere in the window and the Usage Monitor, so
 * an account's own color is never read as a round state dot.
 *
 * A native menu cannot color its text, but it can show an icon. The pixels are drawn here
 * rather than shipped as image files because the color is whatever the person picked, and
 * the edge is softened over one pixel so the square does not look jagged at 100% scaling.
 *
 * An item with an icon has its label pushed right to make room, and an item without one
 * does not, so in a list where only some accounts have a color the plain ones sat a dot's
 * width to the left of their neighbours (seen on screen, 2026-10-23). keepSpace answers
 * for an account with no color with a clear image of the same size, which keeps every
 * account's name in one column.
 */
export function colorDotBitmap(hex, size = 16, { keepSpace = false } = {}) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex ?? ''));
  if (!match) return keepSpace ? { buffer: Buffer.alloc(size * size * 4), width: size, height: size } : null;
  const n = parseInt(match[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const buffer = Buffer.alloc(size * size * 4);
  const centre = (size - 1) / 2;
  // const radius = size * 0.32;
  // Half the side of the square, the size the round dot used to be across.
  const half = size * 0.32;
  const edge = (d) => Math.max(0, Math.min(1, half + 0.5 - d));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // const distance = Math.hypot(x - centre, y - centre);
      // const coverage = Math.max(0, Math.min(1, radius + 0.5 - distance));
      const coverage = edge(Math.abs(x - centre)) * edge(Math.abs(y - centre));
      if (!coverage) continue;
      const at = (y * size + x) * 4;
      // Electron expects premultiplied alpha, so each channel is scaled by the coverage.
      buffer[at] = Math.round(b * coverage);
      buffer[at + 1] = Math.round(g * coverage);
      buffer[at + 2] = Math.round(r * coverage);
      buffer[at + 3] = Math.round(255 * coverage);
    }
  }
  return { buffer, width: size, height: size };
}

/**
 * Structured data model for the Usage Monitor window (called the flyout in code).
 *
 * Strictly read-only for accounts: clicking an account in the Usage Monitor never switches
 * the default (which would fight automatic lane failover). Accounts are listed in the
 * exact failover order (`accountUseOrder`) when `followsLanes` is active, or active-first
 * otherwise, with their session (5h) and weekly (7d) quota progress bars and reset times.
 */
export function trayFlyoutModel({
  providers = [],
  accounts = [],
  activeIds = {},
  notes = {},
  alsoSignedIn = [],
  watchMode = 'off',
  lanes = [],
  quotas = {},
  signedIn = {},
  cooldowns = {},
  cooldownSince = {},
  overrideBlocking = false,
  strandedProviders = [],
  update = null,
  now = Date.now(),
  locale = undefined,
  antigravityQuota = null,
  status = null,
  thresholds = undefined,
} = {}) {
  const warnings = trayWarnings({ accounts, overrideBlocking, strandedProviders, update });
  const modeEntry = WATCH_MODES.find(([id]) => id === watchMode) ?? WATCH_MODES[0];

  const extractWindow = (snapshot, kind) => {
    if (!readable(snapshot)) return null;
    const windows = Array.isArray(snapshot?.windows) ? snapshot.windows : [];
    const match = windows.find((w) => {
      if (w?.key === kind) return true;
      const raw = `${w?.label ?? ''} ${w?.key ?? ''}`.toLowerCase();
      if (kind === 'session') return raw.includes('5h') || raw.includes('5-hour') || raw.includes('five-hour') || raw.includes('session');
      if (kind === 'week') return raw.includes('week') || raw.includes('7d') || raw.includes('7-day');
      return false;
    });
    const usedVal = pct(snapshot, kind);
    if (usedVal == null || !Number.isFinite(Number(usedVal))) return null;
    const usedPercent = Math.max(0, Math.min(100, Math.round(Number(usedPercentOr(usedVal)))));
    const resetsAt = match?.resetsAt ?? null;
    return {
      usedPercent,
      resetsAt,
      resetLabel: resetsAt ? whenBack(resetsAt, now, { locale }) : null,
      // The words the Usage Monitor shows after "Resets", from the function the Switching
      // list uses too (resetWhen), so the two never word one reset differently.
      resetText: resetsAt ? resetWhen(resetsAt, now, { locale }) : null,
      tone: meterTone({ key: kind, usedPercent }, thresholds),
    };
  };

  function usedPercentOr(v) {
    return Number(v);
  }

  const providerGroups = [];
  for (const provider of providers) {
    const followsLanes = defaultFollowsLanes({ quotaWatch: watchMode, lanes }, provider.id);
    const mine = followsLanes
      ? accountUseOrder(accounts, lanes, provider.id, { now, quotas, loginStates: loginStatesFrom(signedIn), cooldowns, cooldownSince }, activeIds[provider.id] ?? null)
      : accounts
          .filter((a) => a.provider === provider.id)
          .sort((a, b) => Number(activeIds[provider.id] === b.id) - Number(activeIds[provider.id] === a.id));
    if (!mine.length) continue;

    const byReset = followsLanes && ranksByReset({ quotaWatch: watchMode, lanes }, provider.id, accounts);
    // const how = !PROVIDERS[provider.id]?.quota
    const how = !reportsUsage(provider.id)
      ? 'no usage reading'
      : followsLanes
        ? (byReset ? 'soonest weekly reset first' : 'set by the switching list')
        : 'chosen by hand';
    // const activeAcct = mine.find((a) => a.id === activeIds[provider.id]) ?? mine[0] ?? null;
    // Only the account new terminals really use is named as theirs. With none of these
    // accounts in use (the folder new terminals use is not one of them), none is named.
    const activeAcct = mine.find((a) => a.id === activeIds[provider.id]) ?? null;
    const pluralAcct = `${mine.length} account${mine.length === 1 ? '' : 's'}`;
    const summary = activeAcct
      ? `New terminals use: ${activeAcct.label}${followsLanes ? (byReset ? ', picked by soonest weekly reset' : ', set by the switching list') : ''} \u00b7 ${pluralAcct}`
      : pluralAcct;

    const extractWindows = (snapshot) => {
      if (!readable(snapshot)) return [];
      const rawWindows = Array.isArray(snapshot?.windows) ? snapshot.windows : [];
      const measured = rawWindows
        .filter((w) => w && w.key !== 'extra' && !/extra\s*usage/i.test(w.label || '') && w.usedPercent != null && Number.isFinite(Number(w.usedPercent)))
        .map((w) => {
          const usedPercent = Math.max(0, Math.min(100, Math.round(Number(w.usedPercent))));
          const resetsAt = w.resetsAt ?? null;
          const fullLabel = w.label || (w.key === 'session' ? 'Five-hour' : w.key === 'week' ? 'Week' : w.key || 'Usage');
          return {
            key: w.key ?? fullLabel,
            label: fullLabel,
            fullLabel,
            usedPercent,
            resetsAt,
            resetLabel: resetsAt ? whenBack(resetsAt, now, { locale }) : null,
            resetText: resetsAt ? resetWhen(resetsAt, now, { locale }) : null,
            // The meter's colour by the one rule the window's meters use too (core/hooks.js
            // meterTone); the warning levels handed over with it decide no colour.
            tone: meterTone({ key: w.key, label: fullLabel, usedPercent }, thresholds),
          };
        });
      if (!measured.length) return [];
      const session = measured.find((m) => m.key === 'session' || /session|5h|five-hour/i.test(m.fullLabel || ''));
      const week = measured.find((m) => m.key === 'week' || /week.*all/i.test(m.fullLabel || ''))
        || measured.find((m) => m !== session && /week/i.test(m.fullLabel || ''));
      if (session && week) return [session, week];
      if (session) {
        const next = measured.find((m) => m !== session);
        return next ? [session, next] : [session];
      }
      if (week) {
        const next = measured.find((m) => m !== week);
        return next ? [week, next] : [week];
      }
      return measured.slice(0, 2);
    };

    const onList = new Set((Array.isArray(lanes) ? lanes : []).filter((l) => l?.harness === provider.id).map((l) => l.accountId));
    // const listed = mine.filter((a) => onList.has(a.id));
    const words = orderWords({ accounts: mine, listedIds: [...onList], currentId: activeIds[provider.id] ?? null, followsLanes });
    const items = mine.map((account, index) => {
      const isCurrent = activeIds[provider.id] === account.id;
      const snapshot = quotas[account.id] ?? null;
      const computedNote = notes[account.id] ?? accountNote({ signedIn: signedIn[account.id] ?? (snapshot ? true : null) }, snapshot, now, { locale });
      const isOut = noteSaysOut(computedNote);
      const tooFull = followsLanes && !computedNote && tooFullForDefault(snapshot, isCurrent);
      const rawNote = computedNote ?? (tooFull ? 'nearly at limit' : null);
      const isSignedOut = rawNote === 'signed out' || signedIn[account.id] === false;
      const session = isSignedOut ? null : extractWindow(snapshot, 'session');
      const week = isSignedOut ? null : extractWindow(snapshot, 'week');
      const windows = isSignedOut ? [] : extractWindows(snapshot);
      // let badge = null;
      // let badgeTone = null;
      // if (isCurrent) { badge = 'NEW TERMINALS'; badgeTone = 'current'; }
      // else if (isOut) { badge = 'LIMIT REACHED'; badgeTone = 'err'; }
      // else if (tooFull) { badge = 'NEARLY AT LIMIT'; badgeTone = 'warn'; }
      // The badge and its colour are the ones the window's cards use (core/state-tones.js).
      // NEW TERMINALS is a label with no tone, and the Usage Monitor draws it in the accent.
      const shownBadge = accountBadge({ current: isCurrent, out: isOut, nearlyOut: tooFull });
      const badge = shownBadge?.text ?? null;
      const badgeTone = shownBadge ? (shownBadge.tone ?? 'current') : null;
      // A note that the account is out or nearly at its limit is never shown beside the name,
      // even on the account new terminals use, whose badge says NEW TERMINALS instead: the
      // meters under the name already show it, as the Usage Monitor always has. Decided here
      // so the Usage Monitor never has to recognise the note's wording itself.
      const saysWhatBadgeSays = isOut || noteSaysOut(rawNote) || rawNote === 'nearly at limit';

      return {
        id: account.id,
        label: account.label,
        person: account.person ?? null,
        color: account.color ?? null,
        rank: index + 1,
        // order: orderWord(mine.filter((a) => a.id !== activeIds[provider.id]).indexOf(account), { followsLanes, count: mine.length, current: isCurrent, hasCurrent: mine.some((a) => a.id === activeIds[provider.id]) }),
        // Only the accounts on the switching list are in the order Switchboard moves between:
        // the others are listed after them but never moved to, so they get no word.
        // order: orderWord(listed.filter((a) => a.id !== activeIds[provider.id]).indexOf(account), { followsLanes, count: listed.length, current: isCurrent, hasCurrent: listed.some((a) => a.id === activeIds[provider.id]) }),
        // One function decides every card's word for the tool (orderWords), so only the
        // account new terminals really use is marked as theirs, on the switching list or not.
        order: words.get(account.id) ?? null,
        active: isCurrent,
        badge,
        badgeTone,
        note: rawNote,
        // noteChip: rawNote && !saysWhatBadgeSays ? rawNote : null,
        // The chip beside the badges, in the window's words and colour for the same state: a
        // signed-out account reads "Not signed in" in amber, as its card does.
        ...noteChipOf(rawNote && !saysWhatBadgeSays ? rawNote : null),
        signedIn: signedIn[account.id] ?? null,
        session,
        week,
        windows,
      };
    });

    providerGroups.push({
      id: provider.id,
      name: provider.name,
      followsLanes,
      how,
      summary,
      accounts: items,
    });
  }

  const agTool = alsoSignedIn.find((t) => t.name === 'Antigravity') ?? null;
  const agQuota = antigravityQuota ?? agTool?.quota ?? null;
  let antigravity = null;
  if (agTool || (agQuota && readable(agQuota))) {
    const parsed = agQuota && readable(agQuota) ? parseAntigravityWindows(agQuota) : null;
    const formatAgWin = (shortLabel, defaultFullLabel, w) => {
      if (!w || w.usedPercent == null || !Number.isFinite(Number(w.usedPercent))) return null;
      const usedPercent = Math.max(0, Math.min(100, Math.round(Number(w.usedPercent))));
      return {
        label: shortLabel,
        fullLabel: w.label || defaultFullLabel,
        usedPercent,
        resetsAt: w.resetsAt ?? null,
        resetLabel: w.resetsAt ? whenBack(w.resetsAt, now, { locale }) : null,
        resetText: w.resetsAt ? resetWhen(w.resetsAt, now, { locale }) : null,
        tone: meterTone({ label: defaultFullLabel, usedPercent }, thresholds),
      };
    };
    const windows = parsed
      ? [
          formatAgWin('Gemini five-hour', 'Gemini (five-hour)', parsed.gemini5h),
          formatAgWin('Gemini week', 'Gemini (week)', parsed.geminiWeek),
          formatAgWin('Claude & GPT five-hour', 'Claude & GPT (five-hour)', parsed.claude5h),
          formatAgWin('Claude & GPT week', 'Claude & GPT (week)', parsed.claudeWeek),
        ].filter(Boolean)
      : [];
    antigravity = {
      name: 'Antigravity',
      who: agTool?.who || (agTool?.signedIn ? 'signed in' : 'active'),
      signedIn: agTool?.signedIn ?? true,
      windows,
      credits: parsed?.credits?.valueLabel ?? null,
    };
  }

  const otherSignedIn = alsoSignedIn
    .filter((t) => t.name !== 'Antigravity' && (t.signedIn || t.who))
    .map((t) => ({
      name: t.name,
      who: t.who || (t.signedIn ? 'signed in' : 'not signed in'),
      signedIn: Boolean(t.signedIn),
    }));

  return {
    warnings,
    watchMode: { id: modeEntry[0], label: modeEntry[1] },
    providers: providerGroups,
    antigravity,
    otherSignedIn,
    // The status sentence (core/attention.js, statusView), handed through as it was given,
    // so the Usage Monitor says what the window and the tray hover say.
    status: status ?? null,
  };
}

/**
 * The chip beside an account's badges in the Usage Monitor, and its tone: the note in the
 * window's words for the same state. Signed out reads "Not signed in" and is amber, as the
 * account's card and its switching list row are; "usage unknown" stays grey. Nothing for
 * no note.
 */
export function noteChipOf(note) {
  if (!note) return { noteChip: null, noteTone: null };
  if (note === 'signed out') return { noteChip: 'Not signed in', noteTone: stateTone('signed-out') };
  if (note === 'usage unknown') return { noteChip: note, noteTone: stateTone('usage-unknown') };
  if (noteSaysOut(note)) return { noteChip: note, noteTone: stateTone('limit-reached') };
  if (note === 'nearly at limit') return { noteChip: note, noteTone: stateTone('nearly-at-limit') };
  // accountNote gives no other note today; one added later is grey until it is given a state.
  return { noteChip: note, noteTone: stateTone('usage-unknown') };
}

// /**
//  * The word at the right end of an account card in the Usage Monitor: where the account
//  * stands in the order Switchboard would use them. Shown only while "Switch automatically"
//  * is on and the tool is on the switching list (`followsLanes`), only for an account that has
//  * a row on that list, and only when more than one of the tool's accounts does, because
//  * otherwise there is no order to tell (the caller passes `place` and `count` among the
//  * listed accounts, and -1 for one that is not listed). The account new
//  * terminals use already says NEW TERMINALS on its card, so it gets no word, and the others
//  * read "next", then "then", in order (`place` counts only them). With no account marked,
//  * the first reads "new terminals".
//  */
// export function orderWord(place, { followsLanes = false, count = 0, current = false, hasCurrent = false } = {}) {
//   if (!followsLanes || count < 2 || current || place < 0) return null;
//   const words = hasCurrent ? ['next'] : ['new terminals', 'next'];
//   return words[place] ?? 'then';
// }
/**
 * The word at the right end of each account card in the Usage Monitor: where the account
 * stands in the order Switchboard would move new terminals through. Decided here for all of
 * a tool's accounts at once, so exactly one account is ever marked as the one new terminals
 * use: the account they really use (`currentId`), which says NEW TERMINALS on its badge and
 * so gets no word here, whether or not it is on the switching list. The accounts on the
 * switching list after it read "next", then "then", in `accounts`' order (the order
 * Switchboard would use them). Nothing is said unless "Switch automatically" is on and the
 * tool is on the switching list (`followsLanes`), and an account that is not on the list
 * gets no word, because Switchboard never moves to it. Nothing is said for a tool with one
 * account, and nothing when the folder new terminals use is none of these accounts: the
 * watch then moves nothing (core/watch.js plans no switch without an account in use), and
 * the Usage Monitor already says new terminals use a folder that is not one of them.
 *
 * Returns a Map from account id to its word, or null for no word.
 */
export function orderWords({ accounts = [], listedIds = [], currentId = null, followsLanes = false } = {}) {
  const words = new Map((Array.isArray(accounts) ? accounts : []).map((a) => [a.id, null]));
  // if (!followsLanes) return words;
  if (!followsLanes || words.size < 2 || !words.has(currentId)) return words;
  const listed = new Set(listedIds);
  const after = [...words.keys()].filter((id) => listed.has(id) && id !== currentId);
  after.forEach((id, i) => words.set(id, i === 0 ? 'next' : 'then'));
  return words;
}

