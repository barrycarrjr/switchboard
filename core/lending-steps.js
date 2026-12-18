// import { laneTokenState, laneTokenIdentityMatches } from './lane-tokens.js';
import { approvalFix, laneApproval } from './lane-tokens.js';
import { DEFAULT_GATEWAY_SCOPE, GATEWAY_SCOPES, LENDING_SCOPE_WORDS, listGatewayKeys, normalizeGatewaySettings, readWslKeyPut } from './gateway-keys.js';
import { gatewayRequestKind } from './gateway.js';
import { toolName } from './providers.js';
import { signInsLeftCount } from './t3env.js';
import { readClaudeAccountIdentity } from './quota.js';
import { startWithWindowsNote } from './startup.js';
import { stateTone } from './state-tones.js';

/**
 * The setup box at the top of Other places: where the accounts are to be used, and five
 * steps that tick themselves from what Switchboard can read. Every answer is decided here,
 * from the same settings, accounts and readings the rest of the app uses, so the window
 * only draws what it is handed, the command line could print the same answers, and a test
 * can run every state without a window.
 *
 * Only Claude Code accounts are lent this way. Codex and Antigravity are signed in again in
 * the other place, which the box says in its fixed words (they live in the page, because
 * they never change with the state).
 */

/** The three answers to "Where do you want to use them?", in the order they are offered. */
export const LENDING_PLACES = [
  { id: 'wsl', label: 'WSL on this computer' },
  { id: 't3', label: 'T3 Code' },
  { id: 'another', label: 'Another computer' },
];

/** How many steps the box counts. */
export const LENDING_STEP_COUNT = 5;

/** The command a person starts Claude Code with in the other place. */
const LEASE_COMMAND = '~/.local/bin/switchboard-lease';

/** What a key for another computer says until that computer has used it. */
export const KEY_WAITING = 'Waiting for the first request from that computer.';

/**
 * What a key for another computer says when it has been used but the record is from before
 * Switchboard kept where each use came from, so whether that computer used it is not known.
 */
export const KEY_WHERE_UNKNOWN = 'This key has been used, but Switchboard cannot tell yet whether that computer used it. It can after the next request.';

/** What to do with a key for another computer: the line goes there, by hand. */
export const KEY_FOR_ANOTHER = 'Copy puts the line that connects that computer on the clipboard; paste it into a terminal there.';

/**
 * A key for another computer is put into WSL too (every key made in the window is), in place
 * of the key WSL had, so the box says so rather than leave it to be found out.
 */
export const KEY_ALSO_IN_WSL = 'It was also put into WSL on this computer, in place of any key there, so WSL can use it too.';

/**
 * A key made with Only this computer: other computers are refused with it, so the box after it
 * and How to connect say so, and say which key works in WSL, rather than tell anyone to use it
 * there. WSL is said only to be possibly refused: in WSL's usual setup it reaches Switchboard
 * from an address of its own and is refused, but with WSL 1 or mirrored networking it comes
 * from this computer's own address, which such a key lets in, and Switchboard cannot tell
 * those requests from this computer's.
 */
export const KEY_THIS_COMPUTER = `This key is meant for this computer only: other computers are refused with it, and WSL may be refused with it too. A key made with ${LENDING_SCOPE_WORDS['localhost-wsl']} works in WSL.`;

/**
 * A key made with Only this computer is still put into WSL, as every key made in the window or
 * with switchboard gateway provision-client is, in place of the key WSL had. The box says what
 * that may mean for WSL (KEY_THIS_COMPUTER says why only "may").
 */
export const KEY_THIS_COMPUTER_IN_WSL = 'It was also put into WSL on this computer, in place of any key there, so WSL may be refused until it has a key that lets it in.';

/**
 * Step 5 for WSL when Switchboard has no record of putting a key into WSL (a settings file from
 * before it kept one) while a key WSL could be using exists: it cannot see inside WSL, so it
 * says it cannot tell rather than guess.
 */
export const WSL_KEY_UNKNOWN = 'Switchboard cannot tell which access key WSL holds.';

/** Step 5 for WSL before any key WSL could use exists: the mockup's line. */
export const WSL_FIRST = `Make a key and Switchboard puts it into WSL for you. Then start Claude Code there with ${LEASE_COMMAND}`;

/** Step 5 for WSL when the list of WSL distros could not be read (wsl.exe timed out or failed). */
export const WSL_NOT_CHECKED = 'Switchboard could not check whether WSL is on this computer just now.';

/**
 * Step 5 for T3 Code, and the Connect T3 Code card's status, when the T3 Code environments
 * could not be read: said as not read, never as none set up.
 */
export const T3_NOT_READ = 'Switchboard could not read the T3 Code environments just now.';

/** Step 5 for WSL when wsl.exe answered that there is none. */
export const WSL_NONE = 'No WSL was found on this computer. Install WSL first; then Make access key puts the key into it.';

/** What a key that was just put into WSL says to do there. */
export const KEY_IN_WSL = `The key was put into WSL for you. In WSL, start Claude Code with ${LEASE_COMMAND} where you would type claude.`;

/**
 * What a key that was just made says when no WSL took it: making a key puts it into every
 * WSL distro there is, so none answered, or there is none.
 */
export const KEY_NOT_IN_WSL = 'No WSL took the key, so it is saved on this computer only. Put this key into WSL again once WSL is set up.';

/**
 * The line that connects another computer: the address and the access key, as the
 * switchboard-lease command reads them. The address goes in SWITCHBOARD_URL, which the
 * command reads as well as its older name, so the line a person sees and pastes carries no
 * word the window no longer uses. With a key's masked hint it is the line shown on screen;
 * with the key itself it is only ever put on the clipboard.
 */
export function connectLine(endpointUrl, token) {
  return `export SWITCHBOARD_URL="${String(endpointUrl ?? '')}" SWITCHBOARD_CLIENT_KEY="${String(token ?? '')}"`;
}

/**
 * The whole line for one access key, the key in it, for Copy: `{ ok, line, keyLabel }`, or
 * `{ ok: false, error }` for a key that is not there or cannot be read on this computer.
 * Only the main process calls this, and it puts the line on the clipboard itself, so the
 * key never reaches the window.
 */
export function connectLineFor(settings, keyId, endpointUrl) {
  const keys = settings?.gatewayKeys ?? {};
  const entry = typeof keyId === 'string' && Object.hasOwn(keys, keyId) ? keys[keyId] : null;
  if (!entry || typeof entry.token !== 'string' || !entry.token || entry.unreadable) {
    return { ok: false, error: 'That access key cannot be read on this computer. Make a new one.' };
  }
  return { ok: true, line: connectLine(endpointUrl, entry.token), keyLabel: entry.label };
}

/** A key's Who may connect as lending checks it: a stored key with none valid gets the default. */
function keyScopeOf(entry) {
  return GATEWAY_SCOPES.includes(entry?.scope) ? entry.scope : DEFAULT_GATEWAY_SCOPE;
}

/** When a stored key was last used from one kind of address ('localhost', 'wsl', 'lan'), or 0. */
function usedFrom(entry, place) {
  return Number(entry?.lastUsedFrom?.[place]) || 0;
}

/** Whether a stored key's record says where its uses came from (recordGatewayKeyUse's `lastUsedFrom`). */
function knowsWhere(entry) {
  return Boolean(entry?.lastUsedFrom && typeof entry.lastUsedFrom === 'object');
}

/**
 * What a key for another computer says about that computer: nothing once a request with it
 * came from my network; that the place is not known for a key used before Switchboard kept
 * where; and otherwise that it is waiting. A use from this computer or WSL never counts,
 * because Switchboard puts the same key into both.
 */
function farKeyWaiting(entry) {
  if (usedFrom(entry, 'lan') > 0) return null;
  if (Number(entry?.lastUsedAt) > 0 && !knowsWhere(entry)) return KEY_WHERE_UNKNOWN;
  return KEY_WAITING;
}

/**
 * What How to connect and the box after a new key show for each access key, by key id: the
 * line with the key's masked hint; for a key that lets my network in, whether Switchboard is
 * still waiting for that computer; the first line of How to connect for a key WSL and other
 * computers are refused with (`refused`, null otherwise); and what the box says after the key
 * is made (`made`), for when WSL took it and when none did. Where a key goes is not decided
 * here: every key is put into WSL the same way (makeAccessKeyForWindow). `keys` as
 * listGatewayKeys lists them, `settings` as loadSettings reads them (for where each key was
 * used from, which the listed keys leave out).
 */
export function keyConnectViews(keys, endpointUrl, settings = {}) {
  const stored = settings?.gatewayKeys ?? {};
  return Object.fromEntries((Array.isArray(keys) ? keys : []).filter((k) => k && typeof k.id === 'string').map((k) => {
    const entry = Object.hasOwn(stored, k.id) ? stored[k.id] : k;
    const scope = keyScopeOf(k);
    const made = scope === 'lan' ? { tookWsl: [KEY_FOR_ANOTHER, KEY_ALSO_IN_WSL], noWsl: [KEY_FOR_ANOTHER] }
      : scope === 'localhost' ? { tookWsl: [KEY_THIS_COMPUTER, KEY_THIS_COMPUTER_IN_WSL], noWsl: [KEY_THIS_COMPUTER] }
        : { tookWsl: [KEY_IN_WSL], noWsl: [KEY_NOT_IN_WSL] };
    return [k.id, {
      line: connectLine(endpointUrl, k.hint),
      waiting: scope === 'lan' ? farKeyWaiting(entry) : null,
      refused: scope === 'localhost' ? KEY_THIS_COMPUTER : null,
      made,
    }];
  }));
}

/**
 * Who may connect, narrowest first. A place needs at least the setting named for it in
 * PLACE_NEEDS, and a wider one serves it too.
 */
const WHO_ORDER = ['localhost', 'localhost-wsl', 'lan'];
const PLACE_NEEDS = { wsl: 'localhost-wsl', t3: 'localhost', another: 'lan' };

/** The Who may connect a key for each place is made with, and the name it is given. */
const KEY_FOR = {
  wsl: { keyLabel: 'WSL on this computer', keyScope: 'localhost-wsl' },
  another: { keyLabel: 'Another computer', keyScope: 'lan' },
};

/** "A", "A and B", "A, B and C". */
function listed(names) {
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : String(names[0] ?? '');
}

// Replaced by laneApproval in core/lane-tokens.js once the Switching list work and this work
// were in one branch, so the Switching list, lending and these steps judge an approval by one
// rule. The stand-in is kept below as the team keeps replaced code.
// /**
//  * Whether one Claude Code row's approval (setup token) would really be used, in one word:
//  * `approved`, `mismatch` (stored and alive, but given under another sign-in, or with no
//  * record of who gave it, so lending refuses it), or laneTokenState's `none`, `dead` or
//  * `unreadable`. `identity` is who the row's folder is signed in as now
//  * (readClaudeAccountIdentity). It is the rule lending applies (inspectLaneLeaseCredential
//  * in core/gateway.js), so a step is never ticked for an approval lending would refuse.
//  *
//  * This is the one place the setup steps judge an approval. The Switching list work brings
//  * the same rule to core/lane-tokens.js as laneApproval, with this signature and these
//  * words; when both are in one branch, this function becomes a call to that one.
//  */
// export function lendingApproval(settings, laneId, identity) {
//   const state = laneTokenState(settings, laneId);
//   if (state !== 'live') return state;
//   return laneTokenIdentityMatches(settings?.laneTokens?.[laneId], identity) ? 'approved' : 'mismatch';
// }

/** The words for a row whose approval does not count yet, by its state. */
function approvalLine(name, state) {
  if (state === 'mismatch') return `The approval for ${name} no longer matches its sign-in.`;
  if (state === 'dead') return `The approval for ${name} was cancelled or has run out.`;
  if (state === 'unreadable') return `The approval for ${name} cannot be read on this computer.`;
  return `${name} is not approved yet.`;
}

/** Step 1: the Claude Code accounts on the switching list, and the next one to add. */
function listStep(claude, rows) {
  const onList = claude.filter((a) => rows.some((l) => l.accountId === a.id));
  const offList = claude.filter((a) => !onList.includes(a));
  const tool = toolName('claude');
  const step = { id: 'list', title: '1. Put the accounts to lend on the switching list', done: onList.length > 0 };
  if (!claude.length) {
    step.note = `No ${tool} account is on Switchboard yet. Add one on Accounts first.`;
    step.action = { kind: 'open-tab', tab: 'accounts', label: 'Accounts' };
    return step;
  }
  const off = offList.map((a) => a.label);
  const offLine = off.length ? `${listed(off)} (${tool}) ${off.length === 1 ? 'is' : 'are'} not on the list yet.` : '';
  if (!onList.length) {
    step.note = `${offLine} The list is also used for automatic switching and for switchboard run.`;
  } else {
    const on = onList.map((a) => a.label);
    step.note = [`${listed(on)} ${on.length === 1 ? 'is' : 'are'} on the list.`, offLine].filter(Boolean).join(' ');
  }
  step.action = offList.length ? { kind: 'add-to-list', accountId: offList[0].id, accountLabel: offList[0].label, label: `Add ${offList[0].label}` } : null;
  return step;
}

/**
 * Step 2: every Claude Code subscription row approved. A pay per use row needs no approval,
 * so a list of only those is done. `waiting` is handed on, because step 3 warns from it.
 */
function approveStep(claude, rows, settings, identityOf) {
  const step = { id: 'approve', title: '2. Approve each Claude Code account' };
  const base = 'About once a year. Your browser asks you to approve (this makes a setup token).';
  const plan = rows.filter((l) => l.billing !== 'metered');
  const judged = plan.map((l) => {
    const account = claude.find((a) => a.id === l.accountId);
    // return { lane: l, account, state: lendingApproval(settings, l.id, identityOf(account)) };
    // laneApproval reads who the folder is signed in as only for a live approval.
    return { lane: l, account, state: laneApproval(settings, l.id, () => identityOf(account)) };
  });
  const waiting = judged.filter((j) => j.state !== 'approved');
  const approved = judged.filter((j) => j.state === 'approved');
  if (!rows.length) {
    return { ...step, done: false, note: base, action: { kind: 'approve', label: 'Approve', disabled: true, after: 'after step 1' }, waiting, approved };
  }
  if (!waiting.length) {
    const names = approved.map((j) => j.account.label);
    const note = names.length
      ? `${listed(names)} ${names.length === 1 ? 'is' : 'are'} approved. An approval lasts about a year.`
      : 'Pay per use rows need no approval.';
    return { ...step, done: true, note, action: null, waiting, approved };
  }
  const next = waiting[0];
  const lines = waiting.map((j) => approvalLine(j.account.label, j.state));
  if (waiting.length > 1) lines.push(`Approve starts with ${next.account.label}.`);
  return {
    ...step,
    done: false,
    note: `${base} ${lines.join(' ')}`,
    help: 'A window opens and your browser asks you to approve. Copy the code it shows and paste it back into that window.',
    // action: { kind: 'approve', laneId: next.lane.id, accountLabel: next.account.label, label: next.state === 'none' ? 'Approve' : 'Approve again' },
    // The same approval as on the Switching list rows and Health (approvalFix): the same
    // window, the same Approve or Approve again, and the same question before it opens.
    action: { kind: 'approve', laneId: next.lane.id, accountLabel: next.account.label, ...approvalFix(next.lane.id, next.account.label, next.state !== 'none') },
    waiting,
    approved,
  };
}

/**
 * Step 3: lending on, with a Who may connect wide enough for the place. Switchboard never
 * widens it by itself: turning lending on for a place the setting shuts out asks first,
 * and a "no" turns lending on as it is. The button is never greyed out; when nothing could
 * be lent outside this computer yet, a warning says so instead, because a pay per use row
 * and a place on this same computer need no approval. For T3 Code, the line that step 5's Set
 * up turns lending on is said only while that Set up is offered (`t3Ready` false: no
 * environment works yet); once one does, Set up is gone and Turn lending on is the next step.
 */
function lendingStep(place, { running, scope, rows, approve, t3Ready }) {
  const needs = PLACE_NEEDS[place];
  const fits = WHO_ORDER.indexOf(scope) >= WHO_ORDER.indexOf(needs);
  const step = {
    id: 'lending',
    title: '3. Turn lending on',
    done: running && fits,
    // choose: { label: 'Who may connect:', value: scope, choices: WHO_ORDER.map((value) => ({ value, label: LENDING_SCOPE_WORDS[value] })) },
    // The label is drawn as every field label is, with no colon after it.
    choose: { label: 'Who may connect', value: scope, choices: WHO_ORDER.map((value) => ({ value, label: LENDING_SCOPE_WORDS[value] })) },
  };
  const lines = [running ? 'Lending is on.' : 'Lending is off.'];
  const placeName = place === 'wsl' ? 'WSL' : 'Another computer';
  if (!fits) lines.push(`${placeName} can connect only with ${LENDING_SCOPE_WORDS[needs]} under Who may connect.`);
  if (place === 'another') lines.push('Windows Firewall must also allow Switchboard, or that computer cannot reach it.');
  if (place === 't3' && !running && !t3Ready) lines.push('Set up in step 5 turns it on for you.');
  step.note = lines.join(' ');
  const question = `${placeName} can connect only with ${LENDING_SCOPE_WORDS[needs]} under Who may connect. Change it to that now?${place === 'another' ? ' Windows Firewall must also allow Switchboard.' : ''}`;
  if (!running) {
    const ask = fits ? null : `${question} If you say no, lending is turned on as it is.`;
    step.action = { kind: 'lending', on: true, label: 'Turn lending on', widen: ask ? { to: needs, ask } : null };
  } else if (!fits) {
    // Lending is on but shuts the place out: what is missing is the wider setting, so the
    // step's one button asks for it (and changes nothing on a no). Turn lending off would stop
    // lending for every place and move this one no nearer.
    step.action = { kind: 'widen', to: needs, toLabel: LENDING_SCOPE_WORDS[needs], ask: question, label: place === 'another' ? 'Let my network connect' : 'Let WSL connect' };
  } else {
    step.action = { kind: 'lending', on: false, label: 'Turn lending off', widen: null };
  }
  // With nothing on the list yet, step 1 is the next thing to do and says so; the warning is
  // for the case the button could mislead, a list with nothing approved on it.
  if (rows.length && !approve.approved.length && approve.waiting.length && rows.every((l) => l.billing !== 'metered')) {
    step.warn = 'No Claude Code account is approved yet, so WSL and other computers get nothing. You can still turn lending on: a pay per use row, or a place on this same computer, needs no approval.';
    // Grey: Health's own check for an approval that is missing is the amber one, counted
    // while lending is on (core/state-tones.js).
    step.warnTone = stateTone('lending-not-approved-yet');
  }
  return step;
}

/** Step 4: the start-up entry, read through the same reading as Settings and the tray. */
function runningStep(startWithWindows) {
  const st = startWithWindows ?? null;
  const extra = startWithWindowsNote(st ?? {});
  return {
    id: 'running',
    title: '4. Keep Switchboard running',
    done: st?.on === true,
    note: ['Lending stops when Switchboard is not running.', extra].filter(Boolean).join(' '),
    switch: { label: 'Start with Windows', on: st?.on === true, disabled: st?.supported === false },
    action: null,
  };
}

/** Whether a stored key can be presented at all: it has a key this computer can read. */
function readableKey(e) {
  return Boolean(e && typeof e === 'object' && typeof e.token === 'string' && e.token.length > 0 && !e.unreadable);
}

/**
 * The access keys a place's own key could be: readable, not one a T3 Code setup made for
 * itself, with a Who may connect (as lending checks it) the place is in.
 */
function placeKeys(settings, wanted) {
  return Object.values(settings?.gatewayKeys ?? {})
    .filter((e) => readableKey(e) && e.purpose !== 't3-environment')
    .filter((e) => wanted.includes(keyScopeOf(e)))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

/** Most recently used from one kind of address first. */
function byUseFrom(place) {
  return (a, b) => usedFrom(b, place) - usedFrom(a, place);
}

/**
 * Step 5 for WSL, from the record of the last key Switchboard put into WSL (readWslKeyPut,
 * which every writer of WSL's key file saves through saveWslKeyPut: the window, the command
 * line and T3 Code's own setup of a WSL distro). Done only while that key is still there (not
 * cancelled), can be read, has a Who may connect meant for WSL, and at least one distro that
 * took it is still on this computer. Every later put replaces the record, so a key WSL may be
 * refused with, or a put no distro took, un-ticks it. With no record the step is not ticked:
 * Switchboard cannot see which key WSL holds, and says so whenever any stored key lets WSL
 * in. Where requests come from is not read here, so
 * how WSL reaches Switchboard (its own address, or this computer's with WSL 1 or mirrored
 * networking) cannot change the answer, and a key for Only this computer is said only to be
 * possibly refused in WSL (KEY_THIS_COMPUTER).
 */
function wslConnectStep({ settings, wslDistros }) {
  const title = '5. Connect WSL';
  const start = `In WSL, start Claude Code with ${LEASE_COMMAND} where you would type claude.`;
  const make = { kind: 'make-key', label: 'Make access key', ...KEY_FOR.wsl };
  const thenStart = `then ${start.charAt(0).toLowerCase()}${start.slice(1)}`;
  const makeNote = `Make access key puts a new key into WSL for you; ${thenStart}`;
  const notChecked = Array.isArray(wslDistros) ? [] : [WSL_NOT_CHECKED];
  const waiting = (why, action = make, how = makeNote) => ({ id: 'connect', title, done: false, note: [...notChecked, why, how].filter(Boolean).join(' '), action });
  if (Array.isArray(wslDistros) && !wslDistros.length) return { id: 'connect', title, done: false, note: WSL_NONE, action: make };
  const rec = readWslKeyPut(settings);
  if (!rec) {
    // No record: a key WSL could be using may be there from before, so the step cannot tell,
    // and offers to put the newest key made for WSL there (or else the newest that lets WSL
    // in). A key a T3 Code setup made is never offered, but it may be the one in WSL: a T3
    // Code setup before the record existed put its own key into a distro and saved nothing.
    // So while any stored key lets WSL in, the step says it cannot tell and offers a new key;
    // only with no such key at all could nothing be connected yet, and the first line is the
    // plain one.
    const fits = placeKeys(settings, ['localhost-wsl', 'lan']);
    const candidate = fits.filter((e) => keyScopeOf(e) === 'localhost-wsl').pop() ?? fits.pop();
    if (!candidate) {
      const anyLetsWslIn = Object.values(settings?.gatewayKeys ?? {}).some((e) => readableKey(e) && ['localhost-wsl', 'lan'].includes(keyScopeOf(e)));
      return anyLetsWslIn ? waiting(WSL_KEY_UNKNOWN) : waiting('', make, WSL_FIRST);
    }
    const put = { kind: 'put-key', keyId: candidate.id, keyLabel: candidate.label, label: 'Put a key into WSL' };
    return waiting(WSL_KEY_UNKNOWN, put, `Put a key into WSL puts the access key ${candidate.label} there for you; ${thenStart}`);
  }
  const stored = settings?.gatewayKeys ?? {};
  const entry = rec.keyId && Object.hasOwn(stored, rec.keyId) ? stored[rec.keyId] : null;
  const label = entry ? String(entry.label ?? rec.keyId) : '';
  if (!entry) return waiting('The access key Switchboard last put into WSL has been cancelled, so WSL is refused with it.');
  if (!readableKey(entry)) return waiting(`The access key Switchboard last put into WSL, ${label}, cannot be read on this computer.`);
  if (!['localhost-wsl', 'lan'].includes(keyScopeOf(entry))) {
    return waiting(`The access key Switchboard last put into WSL, ${label}, was made with ${LENDING_SCOPE_WORDS.localhost}: it is meant for this computer only, so WSL may be refused with it.`);
  }
  if (!rec.distros.length) return waiting(`No WSL distro took the access key Switchboard last put in, ${label}.`);
  // The distros wsl.exe lists now, when it could be asked: a distro that took the key and was
  // removed since holds nothing, so only those still listed count (WSL's names are not
  // case-sensitive). When the list could not be read, nothing is claimed about which are still
  // there: the record stands, and the line says the list was not checked.
  if (Array.isArray(wslDistros)) {
    const listedNow = new Set(wslDistros.map((d) => String(d).toLowerCase()));
    const still = rec.distros.filter((d) => listedNow.has(d.toLowerCase()));
    if (!still.length) {
      return waiting(`No WSL distro that took the access key Switchboard last put in, ${label} (${listed(rec.distros)}), is on this computer now.`);
    }
    return { id: 'connect', title, done: true, note: `Switchboard put the access key ${label} into WSL (${listed(still)}). ${start}`, action: null };
  }
  return { id: 'connect', title, done: true, note: [...notChecked, `Switchboard put the access key ${label} into WSL (${listed(rec.distros)}). ${start}`].join(' '), action: null };
}

/**
 * Step 5: connect the place, ticked only from what belongs to that place. WSL: from the record
 * of the key Switchboard last put there (wslConnectStep). Another computer: done only once a
 * request with its key came from my network, because the same key is also put into this
 * computer and WSL, so a use from either says nothing about that computer. T3 Code: done once
 * one of its environments is set up and working.
 */
function connectStep(place, { settings, t3Environments, wslDistros }) {
  if (place === 't3') {
    if (t3Environments === null) {
      return { id: 'connect', title: '5. Connect T3 Code', done: false, note: T3_NOT_READ, action: { kind: 't3-setup', label: 'Set up' } };
    }
    const envs = Array.isArray(t3Environments) ? t3Environments : [];
    const ok = envs.filter((e) => e?.state === 'ok');
    const broken = envs.filter((e) => e?.state !== 'ok');
    const lines = [];
    // if (ok.length) lines.push(`T3 Code is set up in ${listed(ok.map((e) => String(e.id)))}.`);
    // An environment where T3 Code still needs a sign-in says so, as its row on the table does.
    if (ok.length) lines.push(`T3 Code is set up in ${listed(ok.map(withSignInsLeft))}.`);
    if (broken.length) lines.push(`${listed(broken.map((e) => String(e.id)))} ${broken.length === 1 ? 'needs' : 'need'} Set up again under Connect T3 Code.`);
    if (!envs.length) lines.push('Set up gives T3 Code its own access key and turns lending on. Pick WSL or another computer there.');
    return { id: 'connect', title: '5. Connect T3 Code', done: ok.length > 0, note: lines.join(' '), action: ok.length ? null : { kind: 't3-setup', label: 'Set up' } };
  }
  if (place === 'wsl') return wslConnectStep({ settings, wslDistros });
  const key = KEY_FOR[place];
  const make = { kind: 'make-key', label: 'Make access key', keyLabel: key.keyLabel, keyScope: key.keyScope };
  const title = '5. Connect another computer';
  const have = placeKeys(settings, ['lan']);
  const used = have.filter((e) => usedFrom(e, 'lan') > 0).sort(byUseFrom('lan'))[0];
  if (used) return { id: 'connect', title, done: true, note: `That computer has borrowed with the access key ${used.label}.`, action: null };
  if (have.length) {
    // Copy hands the whole line to the clipboard through the main process, so the key is
    // never drawn on the screen (connectLine below).
    return {
      id: 'connect',
      title,
      done: false,
      note: `Access key made: ${have[0].label}. ${KEY_FOR_ANOTHER} ${farKeyWaiting(have[0])}`,
      action: { kind: 'copy-line', keyId: have[0].id, keyLabel: have[0].label, label: 'Copy' },
    };
  }
  return { id: 'connect', title, done: false, note: 'Make a key for that computer, then put it there with How to connect under Access keys.', action: make };
}

/**
 * The Claude Code accounts, the rows of theirs on the switching list, and Who may connect,
 * as every step and the status line read them.
 */
function listFacts({ settings, accounts }) {
  const claude = accounts.filter((a) => a?.provider === 'claude');
  // A row whose account is no longer on Switchboard's list can never be lent, so it counts
  // for nothing here.
  const rows = (Array.isArray(settings?.lanes) ? settings.lanes : [])
    .filter((l) => l?.harness === 'claude' && claude.some((a) => a.id === l.accountId));
  const scope = normalizeGatewaySettings(settings?.gateway).scope;
  return { claude, rows, scope };
}

/** The five steps for one place, the count, and which button is the one next step. */
function placeView(place, input) {
  const { settings, running, startWithWindows, t3Environments, identityOf, wslDistros } = input;
  const { claude, rows, scope } = listFacts(input);
  const approve = approveStep(claude, rows, settings, identityOf);
  const connect = connectStep(place, { settings, t3Environments, wslDistros });
  const t3Ready = place === 't3' && connect.done;
  const steps = [
    listStep(claude, rows),
    approve,
    lendingStep(place, { running, scope, rows, approve, t3Ready }),
    runningStep(startWithWindows),
    connect,
  ].map(({ waiting, approved, ...step }) => step);
  // The next step is the first one still to do, except a step a later one covers: for T3
  // Code, its own Set up (step 5) turns lending on, so step 3 being off is not the next
  // thing to do while that Set up is still offered. Once T3 Code is set up, step 5 is ticked
  // and has no Set up, so Turn lending on is the next step again. Only the next step has the
  // filled button, and only when its control is a button that can be pressed and moves the
  // step toward done: one next step on the screen, and never Turn lending off.
  const covered = (s) => place === 't3' && s.id === 'lending' && !running && !connect.done;
  const next = steps.find((s) => !s.done && !covered(s)) ?? null;
  const towardDone = (a) => a && !a.disabled && !(a.kind === 'lending' && a.on === false);
  if (towardDone(next?.action)) next.action.primary = true;
  const done = steps.filter((s) => s.done).length;
  return { place, steps, next: next?.id ?? null, done, total: LENDING_STEP_COUNT, countText: `${done} of ${LENDING_STEP_COUNT} done` };
}

/** "1 account needs approval." or "3 accounts need approval.", or nothing. */
function needsApprovalLine(count) {
  if (!count) return '';
  return `${count} account${count === 1 ? ' needs' : 's need'} approval.`;
}

/**
 * The status line under the setup box: whether Claude Code accounts can be lent to WSL or
 * another computer now, decided from the same list, approvals and lending state the steps
 * tick from. It never says ready while no row is on the switching list, nothing on it can
 * be used (approved, or pay per use), or lending is off. `route` is lending's own reading
 * of what it would hand out first (resolveGatewayRoutes, Claude Code part): when it is
 * there, it also decides, so an account that is signed out or at its limit is not called
 * ready. Not ready offers Set up, which goes to the next step the person needs, the one
 * placeView names as `next` (for T3 Code that may be the Start with Windows switch or its own
 * Set up, not Turn lending on).
 */
function lendingStatus(input) {
  const { settings, running, identityOf, route } = input;
  const { claude, rows, scope } = listFacts(input);
  const tool = toolName('claude');
  const setUp = { kind: 'next-step', label: 'Set up' };
  const list = { kind: 'open-tab', tab: 'lanes', label: 'Switching list' };
  const notReady = (note, action = setUp) => ({ ready: false, title: `${tool}: not ready to lend.`, note, action });
  if (!claude.length) return notReady(`No ${tool} account is on Switchboard yet.`);
  if (!rows.length) return notReady(`0 of ${claude.length} accounts on the switching list.`);
  const { approved, waiting } = approveStep(claude, rows, settings, identityOf);
  const usable = approved.length + rows.filter((l) => l.billing === 'metered').length;
  const needs = needsApprovalLine(waiting.length);
  if (!usable) return notReady(needs);
  if (!running) return notReady(['Lending is off.', needs].filter(Boolean).join(' '));
  const first = route?.primary;
  if (first && first.laneId != null && first.leaseable === false) {
    const name = String(first.accountLabel || first.accountId || 'The first account');
    const why = first.signedIn === false ? ` ${name} is signed out.` : '';
    return notReady(`No account on the switching list can be lent right now.${why}${needs ? ` ${needs}` : ''}`, list);
  }
  // Ready, but with Only this computer under Who may connect, WSL and other computers are
  // still turned away, so the line says so rather than leave "ready" to mean every place.
  const narrow = scope === 'localhost' ? ` Who may connect lets in ${LENDING_SCOPE_WORDS.localhost.toLowerCase()}.` : '';
  const ready = (note) => ({ ready: true, title: `${tool}: ready to lend.`, note: note + narrow, action: list });
  if (first && first.laneId != null && first.leaseable === true) {
    const pct = first.sessionPct != null ? ` (${first.sessionPct}% of the five-hour limit)` : '';
    const more = Number(route.standbyCount) || 0;
    const parts = [`${String(first.accountLabel || first.accountId)} is lent first${pct}.`];
    if (more) parts.push(`${more} more ready on the switching list.`);
    if (needs) parts.push(needs);
    return ready(parts.join(' '));
  }
  return ready([`${usable} of ${rows.length} accounts on the switching list can be lent.`, needs].filter(Boolean).join(' '));
}

/** An environment's name, with the sign-ins T3 Code still needs there: "wsl:Ubuntu (1 sign-in left)". */
function withSignInsLeft(e) {
  const left = signInsLeftCount(e);
  return left ? `${String(e.id)} (${left} sign-in${left === 1 ? '' : 's'} left)` : String(e.id);
}

/**
 * The one grey status beside each folded card under the setup box, from the same readings
 * the cards themselves draw: the T3 Code environments, the access keys (as listGatewayKeys
 * lists them) and the requests lending has recorded since Switchboard started (it keeps
 * the last 50, in memory only).
 */
function lendingCards({ t3Environments, keys, events }) {
  const envs = Array.isArray(t3Environments) ? t3Environments : [];
  const unread = t3Environments === null;
  // const ok = envs.filter((e) => e?.state === 'ok').map((e) => String(e.id));
  const ok = envs.filter((e) => e?.state === 'ok').map(withSignInsLeft);
  const broken = envs.filter((e) => e?.state !== 'ok').map((e) => String(e?.id));
  const t3 = unread ? T3_NOT_READ : envs.length
    ? [ok.length ? `Ready in ${listed(ok)}.` : '', broken.length ? `${listed(broken)} ${broken.length === 1 ? 'needs' : 'need'} Set up again.` : ''].filter(Boolean).join(' ')
    : 'No T3 Code environment set up yet.';
  const list = Array.isArray(keys) ? keys : [];
  const used = list.filter((k) => Number(k?.lastUsedAt) > 0).length;
  const count = `${list.length} key${list.length === 1 ? '' : 's'}`;
  const keysLine = !list.length ? 'No keys yet.'
    : !used ? `${count}, not used yet.`
      : list.length === 1 ? `${count}, used.` : `${count}, ${used} used so far.`;
  const seen = Array.isArray(events) ? events : [];
  // A request Switchboard handed on to the AI service with an account lent (a pay per use
  // row) can come back with any error from that service; Switchboard did not refuse it, so
  // it is counted apart, as the table under the card words it. One that never reached the AI
  // service (the server records it as "Upstream error") is counted apart again, because its
  // row says Switchboard could not reach the AI service, not that the service answered.
  const failed = seen.filter((e) => Number(e?.status) >= 400);
  const handedOn = (e) => gatewayRequestKind(e?.path).passThrough && Boolean(e?.accountId || e?.accountLabel);
  const unreached = failed.filter((e) => handedOn(e) && e?.outcome === 'Upstream error').length;
  const errors = failed.filter(handedOn).length - unreached;
  const refused = failed.length - errors - unreached;
  const refusedNote = [
    refused ? `, ${refused} refused` : '',
    errors ? `, ${errors} with an error from the AI service` : '',
    unreached ? `, ${unreached} that could not reach the AI service` : '',
  ].join('');
  const activity = !seen.length ? 'Nothing yet.'
    : seen.length >= MAX_SHOWN_REQUESTS ? `The last ${MAX_SHOWN_REQUESTS} requests${refusedNote}.`
      : `${seen.length} request${seen.length === 1 ? '' : 's'} since Switchboard started${refusedNote}.`;
  return { t3, keys: keysLine, activity };
}

/** Lending keeps this many requests (MAX_EVENTS in core/gateway.js), and Recent activity shows them all. */
const MAX_SHOWN_REQUESTS = 50;

/**
 * Everything the setup box shows, for each place, so choosing a place needs no new reading,
 * with the status line and the folded cards' statuses under it. `settings` as loadSettings
 * reads them, `accounts` the accounts on Switchboard's list (the ones lending picks from),
 * `running` whether lending answers now, `startWithWindows` the start-up entry reading
 * (startupReader), `t3Environments` the T3 Code environments as currentT3Status lists them
 * (null when that reading failed),
 * `identityOf` who a Claude Code folder is signed in as now, `route` lending's reading of
 * what it would lend first (the Claude Code part of resolveGatewayRoutes; optional),
 * `events` the requests lending recorded, and `wslDistros` the WSL distros on this computer
 * (wslDistrosRead: null when the listing could not be read).
 */
export function lendingSetup({ settings = {}, accounts = [], running = false, startWithWindows = null, t3Environments = [], identityOf = (a) => (a?.home ? readClaudeAccountIdentity(a.home) : null), route = null, events = [], wslDistros = null, now = Date.now() } = {}) {
  // Who a folder is signed in as is read once per account, however many places and lines
  // ask, because each reading opens a file.
  const known = new Map();
  const identity = (a) => {
    const id = a?.id ?? '';
    if (!known.has(id)) known.set(id, identityOf(a));
    return known.get(id);
  };
  const input = { settings, accounts: Array.isArray(accounts) ? accounts : [], running: running === true, startWithWindows, t3Environments, identityOf: identity, route, wslDistros };
  return {
    places: LENDING_PLACES.map((p) => ({ ...p })),
    views: Object.fromEntries(LENDING_PLACES.map((p) => [p.id, placeView(p.id, input)])),
    status: lendingStatus(input),
    cards: lendingCards({ t3Environments, keys: listGatewayKeys(settings, now), events }),
  };
}
