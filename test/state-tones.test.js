import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountBadge, requestState, stateTone, STATE_TONES, TONES } from '../core/state-tones.js';
import { accountCardView } from '../core/account-cards.js';
import { switchingListView } from '../core/switching-list.js';
import { trayFlyoutModel } from '../core/tray.js';
import { gatewayRecordFacts } from '../core/gateway.js';
import { statusView } from '../core/attention.js';
import { environmentStateView } from '../core/t3env.js';
import { withoutComments } from '../test-support/code-only.js';
import { pageText, scriptOf } from '../test-support/stylesheet.js';

/**
 * One table decides the colour of every state (core/state-tones.js). These tests walk the
 * core functions that describe a state and check each one takes its tone from that table,
 * that one state has one colour in every place that shows it, and that neither core nor the
 * pages decide a state's colour anywhere else.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.UTC(2026, 11, 17, 12, 0);
const HOUR = 60 * 60 * 1000;

test('every state has one of the four tones, and a state nobody knows is grey', () => {
  for (const [state, tone] of Object.entries(STATE_TONES)) assert.ok(TONES.includes(tone), `${state} is ${tone}`);
  assert.deepEqual(TONES, ['ok', 'warn', 'bad', 'off']);
  assert.equal(stateTone('no-such-state'), 'off');
  assert.equal(stateTone(undefined), 'off');
});

test('an account card takes its tone from the table, for every sign-in state', () => {
  const card = (login) => accountCardView({ tool: { name: 'Claude Code', hasQuota: true }, account: { id: 'claude-work', provider: 'claude', label: 'Work' }, login });
  const named = { 'signed-in': 'signed-in', renew: 'renew', 'signed-out': 'signed-out', unknown: 'sign-in-unknown' };
  for (const login of [{ signedIn: true, level: 'ok' }, { signedIn: true, level: 'warn' }, { signedIn: false }, null]) {
    const v = card(login);
    assert.equal(v.tone, stateTone(named[v.state]), v.state);
  }
});

// The same account in the same state, through the window's card, its switching list row and
// the Usage Monitor's card: the tone is the same in all three.
const work = { id: 'claude-work', provider: 'claude', label: 'Work', home: 'x' };
const lane = { id: 'lane-1', harness: 'claude', provider: 'anthropic', accountId: 'claude-work', billing: 'subscription' };
const rowOf = (login, quotas = {}) => switchingListView({ settings: { lanes: [lane], quotaWatch: 'auto' }, accounts: [work], laneAccounts: [{ ...work, login }], quotas, now: NOW, identityOf: () => null }).rows[0].state;
const monitorOf = (signedIn, quotas = {}) => trayFlyoutModel({
  providers: [{ id: 'claude', name: 'Claude Code' }], accounts: [work, { id: 'claude-other', provider: 'claude', label: 'Other', home: 'y' }],
  activeIds: { claude: 'claude-other' }, signedIn: { 'claude-work': signedIn, 'claude-other': true }, quotas, lanes: [lane], watchMode: 'auto', now: NOW,
}).providers[0].accounts.find((a) => a.id === 'claude-work');

test('a signed-out account has one colour on its card, its switching list row and in the Usage Monitor', () => {
  const card = accountCardView({ tool: { name: 'Claude Code', hasQuota: true }, account: work, login: { signedIn: false } });
  const row = rowOf({ signedIn: false });
  const monitor = monitorOf(false);
  assert.equal(card.stateText, 'Not signed in');
  assert.equal(row.text, 'Not signed in');
  assert.equal(monitor.noteChip, 'Not signed in', 'the Usage Monitor uses the window\'s words');
  assert.deepEqual([card.tone, row.tone, monitor.noteTone], ['warn', 'warn', 'warn']);
});

test('a limit reached has one colour on the card badge, the switching list row and in the Usage Monitor', () => {
  const spent = { 'claude-work': { windows: [{ key: 'session', usedPercent: 100, resetsAt: NOW + 2 * HOUR }, { key: 'week', usedPercent: 40, resetsAt: NOW + 50 * HOUR }] } };
  const row = rowOf({ signedIn: true, level: 'ok' }, spent);
  const monitor = monitorOf(true, spent);
  assert.match(row.text, /^Limit reached/);
  assert.equal(monitor.badge, 'LIMIT REACHED');
  assert.deepEqual([accountBadge({ out: true }).tone, row.tone, monitor.badgeTone], ['bad', 'bad', 'bad']);
});

test('every switching list row state takes its tone from the table', () => {
  const states = [
    rowOf({ signedIn: false }),
    rowOf(null),
    rowOf({ signedIn: true, level: 'ok' }),
    rowOf({ signedIn: true, level: 'ok' }, { 'claude-work': { windows: [{ key: 'session', usedPercent: 100, resetsAt: NOW + HOUR }] } }),
    rowOf({ signedIn: true, level: 'ok' }, { 'claude-work': { windows: [{ key: 'session', usedPercent: 10, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 10, resetsAt: NOW + 30 * HOUR }] } }),
  ];
  for (const s of states) assert.ok(TONES.includes(s.tone), `${s.text}: ${s.tone}`);
  const gone = switchingListView({ settings: { lanes: [lane] }, accounts: [], laneAccounts: [], now: NOW }).rows[0].state;
  assert.equal(gone.tone, stateTone('row-account-gone'));
  const metered = switchingListView({ settings: { lanes: [{ ...lane, billing: 'metered' }] }, accounts: [work], laneAccounts: [{ ...work, login: { signedIn: true, level: 'ok' } }], quotas: { 'claude-work': { windows: [{ key: 'session', usedPercent: 1 }] } }, now: NOW, identityOf: () => null }).rows[0].state;
  assert.equal(metered.text, 'No spending limit, so this row is skipped');
  assert.equal(metered.tone, stateTone('row-no-spending-limit'));
});

test('a lent request that was moved to another account and then failed is a failure, never green', () => {
  const moved = { failoverFromLaneId: 'lane-1', failoverFromLabel: 'Work', path: '/v1/messages', vendor: 'claude' };
  assert.equal(gatewayRecordFacts({ ...moved, status: 429 }).resultTone, 'bad', 'the AI service answered with an error on the second account');
  assert.equal(gatewayRecordFacts({ ...moved, status: 502 }).resultTone, 'bad', 'the second account could not be reached');
  assert.equal(gatewayRecordFacts({ ...moved, status: 200 }).resultTone, 'ok', 'moved and answered');
  assert.equal(gatewayRecordFacts({ status: 200, path: '/v1/messages' }).resultTone, 'ok');
  assert.equal(gatewayRecordFacts({ status: 403, path: '/lease' }).resultTone, 'bad');
  for (const ev of [{ ...moved, status: 429 }, { ...moved, status: 200 }, { status: 200 }]) {
    const facts = gatewayRecordFacts(ev);
    assert.equal(facts.resultState, requestState(ev));
    assert.equal(facts.resultTone, stateTone(facts.resultState));
  }
});

test('the status sentence and a T3 Code environment take their tones from the table', () => {
  const busy = statusView({ checks: [{ id: 'x', level: 'warn', title: 'T' }] });
  assert.equal(busy.tone, stateTone('needs-you'));
  assert.equal(statusView({ checks: [] }).tone, stateTone('nothing-needs-you'));
  assert.equal(statusView({ checks: null }).tone, stateTone('not-checked'));
  for (const line of [{ state: 'ok', signInsMissing: ['Codex'] }, { state: 'stale' }, { state: 'failed' }, {}]) {
    const v = environmentStateView(line);
    assert.equal(v.tone, stateTone(v.state));
    if (v.signInsLeft) assert.equal(v.signInsLeft.tone, stateTone(v.signInsLeft.state));
  }
});

test('no core file decides a state\'s colour outside the table', () => {
  // A tone written as a literal beside a state is a second place deciding it. Health check
  // levels (level: 'warn') are a separate thing, the checks' own grading, and are not tones.
  const dir = path.join(root, 'core');
  const offenders = [];
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'state-tones.js')) {
    const code = withoutComments(fs.readFileSync(path.join(dir, name), 'utf8'));
    for (const m of code.matchAll(/\b(tone|badgeTone|noteTone|resultTone)\s*[:=]\s*'(ok|warn|bad|off|unknown|err|good|hot|info|failed|muted)'/g)) offenders.push(`${name}: ${m[0]}`);
  }
  assert.deepEqual(offenders, []);
});

test('the pages draw the tone core sends and never pick a state\'s colour themselves', () => {
  const window = scriptOf(pageText('window'));
  const monitor = scriptOf(pageText('monitor'));
  const body = (src, name) => {
    const lines = src.split('\n');
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
    assert.ok(start >= 0, `found ${name}`);
    const end = lines.findIndex((l, i) => i > start && l === '}');
    return lines.slice(start, end + 1).join('\n');
  };
  // The functions that draw a state named by core: the sentence, the account badge and the
  // Usage Monitor's badge and chip. None of them holds a tone word of its own.
  // Local models decides which of its states applies (it knows the check's age) and takes
  // each state's tone from core (core/ollama.js localModelsState `tones`). Its Last add lines,
  // the answer to the press just made, are worded from core's report and are not a state.
  for (const [src, name] of [[window, 'statusLineView'], [window, 'accountBadgeMark'], [window, 'accountBadge'], [monitor, 'statusLineNode'], [monitor, 'badgeNode'], [monitor, 'noteChipNode'],
    [window, 'localModelsServerView'], [window, 'localModelsModelView'], [window, 'localModelsFallbackSection']]) {
    assert.doesNotMatch(body(src, name), /\? '(ok|warn|bad|off|err|info)'|: '(ok|warn|bad|err|info)'/, `${name} takes the tone from core`);
  }
  assert.match(body(window, 'localModelsT3Section'), /statusMark\(localModelsTone\(state, 'ollama-handover-failed'\), 'Last add did not finish'\)/);
  assert.doesNotMatch(window, /ACCOUNT_BADGE_TONES = /, 'no table of badge words and colours in the window');
  assert.doesNotMatch(window, /isFailover \?/, 'the Recent activity colour is core\'s, not two flags in the page');
  assert.match(window, /const badgeCls = 'gw-feed-outcome ' \+ statusTone\(ev\.resultTone\);/);
  assert.doesNotMatch(monitor, /\['current', 'err', 'warn'\]\.includes/);
  // A label that is not a state is drawn plain: the coloured badge is green OK.
  assert.match(window, /titleLine\.appendChild\(el\('span', 'src-pill', 'Featured'\)\);/);
  assert.doesNotMatch(window, /el\('span', 'badge', 'Featured'\)/);
});
