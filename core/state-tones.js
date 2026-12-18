/**
 * The four colours a state can have, decided in one place.
 *
 * Every page and the Usage Monitor draw a state in one of four tones: green OK, amber Needs
 * you, red Not working and grey Off. Which tone a state gets is decided here and nowhere
 * else, so a signed-out account or a limit that has been reached has the same colour on the
 * Accounts cards, the Switching list, the Usage Monitor and every other place that shows it.
 * The core functions that describe a state (an account card, a switching list row, a request
 * that was lent, the status sentence, a T3 Code environment) take their tone from
 * `stateTone`, and the pages only turn a tone into a colour.
 */

export const TONES = Object.freeze(['ok', 'warn', 'bad', 'off']);

/**
 * Each state by name, and its tone. A name added to a describing function goes here first;
 * `test/state-tones.test.js` walks those functions and fails on a state that is missing.
 */
export const STATE_TONES = Object.freeze({
  // An account's sign-in, the same on its card, its switching list row and the Usage Monitor.
  'signed-in': 'ok',
  renew: 'warn',
  'signed-out': 'warn',
  'sign-in-unknown': 'off',
  // An account's usage. Nearly at a limit still works, so it asks the person to watch it;
  // a limit reached does not work until it resets.
  'nearly-at-limit': 'warn',
  'limit-reached': 'bad',
  // A usage meter below the person's warning level for its window (core/hooks.js meterTone);
  // from that level it is nearly at its limit, from 90% it is nearly out of room, and at 100%
  // the limit is reached.
  'usage-has-room': 'ok',
  'usage-nearly-out': 'bad',
  'usage-unknown': 'off',
  'usage-not-reported': 'off',
  // A switching list row beyond its account's own state.
  'row-account-gone': 'warn',
  'row-no-spending-limit': 'warn',
  'row-ready': 'ok',
  // The status sentence under the tab strip and at the top of the Usage Monitor.
  'needs-you': 'warn',
  'nothing-needs-you': 'ok',
  'not-checked': 'off',
  // A request another place sent through lending. One that was moved to another account
  // and then answered worked; one that failed is a failure even when it was moved first.
  'request-answered': 'ok',
  'request-moved': 'ok',
  'request-failed': 'bad',
  // A T3 Code environment, and the sign-ins still to do there.
  'environment-ready': 'ok',
  'environment-out-of-date': 'warn',
  'environment-not-working': 'bad',
  'environment-unknown': 'off',
  'sign-ins-left': 'warn',
  // The one sign-in of a tool whose accounts Switchboard does not switch (the Antigravity
  // card, the cards under "Other tool accounts"): nothing Switchboard does waits on it, and
  // no health check names it, so signed out there is grey, a note, never amber. A switching
  // list row for such a tool is amber when it is signed out, and counted (core/switching-list.js).
  'other-tool-signed-out': 'off',
  // A tool's own update is a step on offer (its Update button), not a state that needs the
  // person: vendors ship them every few days and the status sentence does not count them.
  'tool-update-available': 'off',
  'tool-up-to-date': 'ok',
  // A tool found in a known install folder but not on PATH: Open terminal and Sign in start
  // it by name and fail, so it needs the person, and its health check counts it.
  'tool-not-on-path': 'warn',
  // The lending step's caution that no account is approved yet. Health's own check for the
  // same thing is amber and counted only while lending is on, so the caution is grey.
  'lending-not-approved-yet': 'off',
  // Tools, Local models (core/ollama.js localModelsState hands these to the page). A saved
  // server whose check failed, a model missing from it, a try at adding the models to T3 Code
  // that did not finish and a chosen fallback that cannot run here each stop something the
  // person set up, so they are amber. localModelsNeeds counts the last two, which are saved
  // state; the first two are the answer of a check the page just made (only the page asks the
  // server), shown where it was made and not counted. A server not checked yet, a model whose
  // state is not known and a model on the server but not loaded (it loads when first used)
  // ask for nothing, so they are grey.
  'ollama-server-reachable': 'ok',
  'ollama-server-not-working': 'warn',
  'ollama-server-not-checked': 'off',
  'ollama-model-loaded': 'ok',
  'ollama-model-on-server': 'off',
  'ollama-model-missing': 'warn',
  'ollama-model-unknown': 'off',
  'ollama-handover-failed': 'warn',
  'ollama-fallback-cannot-run': 'warn',
});

/** The tone of a state by its name: grey for a name nobody knows, never a guessed colour. */
export function stateTone(state) {
  return Object.prototype.hasOwnProperty.call(STATE_TONES, state) ? STATE_TONES[state] : 'off';
}

/**
 * The sign-in of a tool whose accounts Switchboard does not switch, as its card draws it:
 * the words and the tone (grey when it is not signed in, see 'other-tool-signed-out').
 */
export function otherToolSignIn(signedIn) {
  return signedIn === true
    ? { text: 'Signed in', tone: stateTone('signed-in') }
    : { text: 'Not signed in', tone: stateTone('other-tool-signed-out') };
}

/**
 * The tone of a tool's update line on Command-line tools, from the update check's answer:
 * grey for an update on offer, green for up to date, grey when it is not known.
 */
export function toolUpdateTone(update) {
  if (update?.updateAvailable === true) return stateTone('tool-update-available');
  if (update?.updateAvailable === false) return stateTone('tool-up-to-date');
  return 'off';
}

/**
 * The badge beside an account's name, the same in the window and the Usage Monitor. NEW
 * TERMINALS is a label, not a state, so it has no tone and is drawn in the accent colour; a
 * limit reached and nearly at a limit are states. Null when the account needs no badge.
 */
export function accountBadge({ current = false, out = false, nearlyOut = false } = {}) {
  if (current) return { text: 'NEW TERMINALS', tone: null };
  if (out) return { text: 'LIMIT REACHED', tone: stateTone('limit-reached') };
  if (nearlyOut) return { text: 'NEARLY AT LIMIT', tone: stateTone('nearly-at-limit') };
  return null;
}

/**
 * The state of a request another place sent through lending (core/gateway.js keeps the
 * record). An error wins over a move to another account: a request that was moved and then
 * failed did not work.
 */
export function requestState(ev) {
  if (Number(ev?.status) >= 400) return 'request-failed';
  if (ev?.failoverFromLaneId || ev?.failoverFromLabel) return 'request-moved';
  return 'request-answered';
}
