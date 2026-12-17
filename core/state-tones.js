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
});

/** The tone of a state by its name: grey for a name nobody knows, never a guessed colour. */
export function stateTone(state) {
  return Object.prototype.hasOwnProperty.call(STATE_TONES, state) ? STATE_TONES[state] : 'off';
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
