import { laneTokenState, laneTokenIdentityMatches } from './lane-tokens.js';
import { LENDING_SCOPE_WORDS, normalizeGatewaySettings } from './gateway-keys.js';
import { toolName } from './providers.js';
import { readClaudeAccountIdentity } from './quota.js';
import { startWithWindowsNote } from './startup.js';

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

/**
 * Whether one Claude Code row's approval (setup token) would really be used, in one word:
 * `approved`, `mismatch` (stored and alive, but given under another sign-in, or with no
 * record of who gave it, so lending refuses it), or laneTokenState's `none`, `dead` or
 * `unreadable`. `identity` is who the row's folder is signed in as now
 * (readClaudeAccountIdentity). It is the rule lending applies (inspectLaneLeaseCredential
 * in core/gateway.js), so a step is never ticked for an approval lending would refuse.
 *
 * This is the one place the setup steps judge an approval. The Switching list work brings
 * the same rule to core/lane-tokens.js as laneApproval, with this signature and these
 * words; when both are in one branch, this function becomes a call to that one.
 */
export function lendingApproval(settings, laneId, identity) {
  const state = laneTokenState(settings, laneId);
  if (state !== 'live') return state;
  return laneTokenIdentityMatches(settings?.laneTokens?.[laneId], identity) ? 'approved' : 'mismatch';
}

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
    return { lane: l, account, state: lendingApproval(settings, l.id, identityOf(account)) };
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
    action: { kind: 'approve', laneId: next.lane.id, accountLabel: next.account.label, label: next.state === 'none' ? 'Approve' : 'Approve again' },
    waiting,
    approved,
  };
}

/**
 * Step 3: lending on, with a Who may connect wide enough for the place. Switchboard never
 * widens it by itself: turning lending on for a place the setting shuts out asks first,
 * and a "no" turns lending on as it is. The button is never greyed out; when nothing could
 * be lent outside this computer yet, a warning says so instead, because a pay per use row
 * and a place on this same computer need no approval.
 */
function lendingStep(place, { running, scope, rows, approve }) {
  const needs = PLACE_NEEDS[place];
  const fits = WHO_ORDER.indexOf(scope) >= WHO_ORDER.indexOf(needs);
  const step = {
    id: 'lending',
    title: '3. Turn lending on',
    done: running && fits,
    choose: { label: 'Who may connect:', value: scope, choices: WHO_ORDER.map((value) => ({ value, label: LENDING_SCOPE_WORDS[value] })) },
  };
  const lines = [running ? 'Lending is on.' : 'Lending is off.'];
  const placeName = place === 'wsl' ? 'WSL' : 'Another computer';
  if (!fits) lines.push(`${placeName} can connect only with ${LENDING_SCOPE_WORDS[needs]} under Who may connect.`);
  if (place === 'another') lines.push('Windows Firewall must also allow Switchboard, or that computer cannot reach it.');
  if (place === 't3' && !running) lines.push('Set up in step 5 turns it on for you.');
  step.note = lines.join(' ');
  if (!running) {
    const ask = fits ? null : `${placeName} can connect only with ${LENDING_SCOPE_WORDS[needs]} under Who may connect. Change it to that now?${place === 'another' ? ' Windows Firewall must also allow Switchboard.' : ''} If you say no, lending is turned on as it is.`;
    step.action = { kind: 'lending', on: true, label: 'Turn lending on', widen: ask ? { to: needs, ask } : null };
  } else {
    step.action = { kind: 'lending', on: false, label: 'Turn lending off', widen: null };
  }
  // With nothing on the list yet, step 1 is the next thing to do and says so; the warning is
  // for the case the button could mislead, a list with nothing approved on it.
  if (rows.length && !approve.approved.length && approve.waiting.length && rows.every((l) => l.billing !== 'metered')) {
    step.warn = 'No Claude Code account is approved yet, so WSL and other computers get nothing. You can still turn lending on: a pay per use row, or a place on this same computer, needs no approval.';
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

/** The access keys a place's own key could be: readable, not one a T3 Code setup made for itself. */
function placeKeys(settings, wanted) {
  return Object.values(settings?.gatewayKeys ?? {})
    .filter((e) => e && typeof e === 'object' && typeof e.token === 'string' && e.token.length > 0 && !e.unreadable && e.purpose !== 't3-environment')
    .filter((e) => wanted.includes(e.scope))
    .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0));
}

/**
 * Step 5: connect the place. WSL is done once a key that WSL may use exists, because
 * Switchboard puts every key it makes into WSL itself. Another computer is done only once
 * that computer has borrowed with its key, because the key has to be carried there by hand.
 * T3 Code is done once one of its environments is set up and working.
 */
function connectStep(place, { settings, t3Environments }) {
  if (place === 't3') {
    const envs = Array.isArray(t3Environments) ? t3Environments : [];
    const ok = envs.filter((e) => e?.state === 'ok');
    const broken = envs.filter((e) => e?.state !== 'ok');
    const lines = [];
    if (ok.length) lines.push(`T3 Code is set up in ${listed(ok.map((e) => String(e.id)))}.`);
    if (broken.length) lines.push(`${listed(broken.map((e) => String(e.id)))} ${broken.length === 1 ? 'needs' : 'need'} Set up again under Connect T3 Code.`);
    if (!envs.length) lines.push('Set up gives T3 Code its own access key and turns lending on. Pick WSL or another computer there.');
    return { id: 'connect', title: '5. Connect T3 Code', done: ok.length > 0, note: lines.join(' '), action: ok.length ? null : { kind: 't3-setup', label: 'Set up' } };
  }
  const key = KEY_FOR[place];
  const make = { kind: 'make-key', label: 'Make access key', keyLabel: key.keyLabel, keyScope: key.keyScope };
  if (place === 'wsl') {
    const have = placeKeys(settings, ['localhost-wsl', 'lan']);
    if (have.length) {
      return { id: 'connect', title: '5. Connect WSL', done: true, note: `Access key made: ${have[0].label}. In WSL, start Claude Code with ${LEASE_COMMAND} where you would type claude.`, action: null };
    }
    return { id: 'connect', title: '5. Connect WSL', done: false, note: `Make a key and Switchboard puts it into WSL for you. Then start Claude Code there with ${LEASE_COMMAND}`, action: make };
  }
  const have = placeKeys(settings, ['lan']);
  const used = have.find((e) => Number(e.lastUsedAt) > 0);
  if (used) return { id: 'connect', title: '5. Connect another computer', done: true, note: `That computer has borrowed with the access key ${used.label}.`, action: null };
  if (have.length) {
    return { id: 'connect', title: '5. Connect another computer', done: false, note: `Access key made: ${have[0].label}. Put it into that computer with How to connect under Access keys.`, action: null };
  }
  return { id: 'connect', title: '5. Connect another computer', done: false, note: 'Make a key for that computer, then put it there with How to connect under Access keys.', action: make };
}

/** The five steps for one place, the count, and which button is the one next step. */
function placeView(place, input) {
  const { settings, accounts, running, startWithWindows, t3Environments, identityOf } = input;
  const claude = accounts.filter((a) => a?.provider === 'claude');
  // A row whose account is no longer on Switchboard's list can never be lent, so it counts
  // for nothing here.
  const rows = (Array.isArray(settings?.lanes) ? settings.lanes : [])
    .filter((l) => l?.harness === 'claude' && claude.some((a) => a.id === l.accountId));
  const scope = normalizeGatewaySettings(settings?.gateway).scope;
  const approve = approveStep(claude, rows, settings, identityOf);
  const steps = [
    listStep(claude, rows),
    approve,
    lendingStep(place, { running, scope, rows, approve }),
    runningStep(startWithWindows),
    connectStep(place, { settings, t3Environments }),
  ].map(({ waiting, approved, ...step }) => step);
  // Only the first step still to do has the filled button, and only when its control is a
  // button that can be pressed: one next step on the screen.
  const next = steps.find((s) => !s.done);
  if (next?.action && !next.action.disabled) next.action.primary = true;
  const done = steps.filter((s) => s.done).length;
  return { place, steps, done, total: LENDING_STEP_COUNT, countText: `${done} of ${LENDING_STEP_COUNT} done` };
}

/**
 * Everything the setup box shows, for each place, so choosing a place needs no new reading.
 * `settings` as loadSettings reads them, `accounts` the accounts on Switchboard's list (the
 * ones lending picks from), `running` whether lending answers now, `startWithWindows` the
 * start-up entry reading (startupReader), `t3Environments` the T3 Code environments as
 * currentT3Status lists them, and `identityOf` who a Claude Code folder is signed in as now.
 */
export function lendingSetup({ settings = {}, accounts = [], running = false, startWithWindows = null, t3Environments = [], identityOf = (a) => (a?.home ? readClaudeAccountIdentity(a.home) : null) } = {}) {
  const input = { settings, accounts: Array.isArray(accounts) ? accounts : [], running: running === true, startWithWindows, t3Environments, identityOf };
  return {
    places: LENDING_PLACES.map((p) => ({ ...p })),
    views: Object.fromEntries(LENDING_PLACES.map((p) => [p.id, placeView(p.id, input)])),
  };
}
