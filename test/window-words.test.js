import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { visibleText } from '../test-support/visible-text.js';
import { retiredIn, withoutLogLines } from '../test-support/retired-words.js';
import { ALLOWED, COMMAND_LINE_ONLY } from '../test-support/window-words-allowed.js';
import { trayModel, trayTooltip, trayFlyoutModel } from '../core/tray.js';
import { followsLanesNote } from '../core/lanes.js';
import { lendableClaudeAccounts } from '../core/t3env.js';
import { gatewayRequestKind } from '../core/gateway.js';

/**
 * One plain name for each thing, everywhere a person reads it (docs/references/window-words.md).
 * The window, the Usage Monitor and the tray menu once called the same thing by up to four
 * names, and a retired word slides back in with the next copy change unless something
 * fails. This reads only the text a person sees: words between tags, the title, placeholder,
 * aria-label and alt attributes, and string literals that read like words. Ids, classes,
 * function names, bridge methods and settings keys keep their old words on purpose, because
 * the command line and the settings file still use them.
 *
 * Twice a retired word reached the window from a core/ file nobody had thought to list, so
 * the list is no longer kept by hand: every core/ file the main process loads is read whole,
 * and the few strings in them that only the command line prints, or that no person reads,
 * are allowed one by one in test-support/window-words-allowed.js with the reason.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Every file the main process loads, following relative imports from src/main.js. */
function loadedByMain() {
  const seen = new Set();
  const walk = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    for (const m of read(rel).matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1]));
      if (/\.(c|m)?js$/.test(next) && fs.existsSync(path.join(ROOT, next))) walk(next);
    }
  };
  walk('src/main.js');
  return seen;
}

const LOADED = loadedByMain();
const CORE = fs.readdirSync(path.join(ROOT, 'core')).filter((f) => f.endsWith('.js')).sort().map((f) => `core/${f}`);

/**
 * The files whose text can reach a person through the window, the Usage Monitor, the tray
 * or a notice: the two pages, the bridge, the main process, and every core/ file the main
 * process loads. A new core/ file is read as soon as the main process imports it.
 */
const SCANNED = [
  'src/ui/index.html',
  'src/ui/usage-monitor.html',
  'src/preload.cjs',
  'src/main.js',
  ...CORE.filter((f) => LOADED.has(f)),
];

function offences(rel) {
  const found = [];
  const mine = ALLOWED.filter((a) => a.file === rel);
  const strips = mine.filter((a) => a.strip).map((a) => a.strip);
  const texts = new Set(mine.flatMap((a) => a.texts ?? []));
  for (const { text, line } of visibleText(withoutLogLines(read(rel)), { html: rel.endsWith('.html') })) {
    if (texts.has(text)) continue;
    const kept = strips.reduce((t, re) => t.replace(re, ''), text);
    for (const now of retiredIn(kept)) found.push(`${rel}:${line}: "${text.slice(0, 120)}" (use: ${now})`);
  }
  return found;
}

for (const rel of SCANNED) {
  test(`no retired word in ${rel}`, () => {
    const found = offences(rel);
    assert.deepEqual(found, [], `retired words in visible text (reword them, or allow them with the reason in test-support/window-words-allowed.js if only the command line prints them):\n${found.join('\n')}`);
  });
}

test('every core file is read, unless the main process never loads it', () => {
  const skipped = CORE.filter((f) => !LOADED.has(f));
  assert.deepEqual(skipped, COMMAND_LINE_ONLY.map(([f]) => f).sort(),
    'a core file the main process does not load is named, with its reason, in COMMAND_LINE_ONLY; one it loads is not');
  assert.ok(LOADED.has('core/doctor.js') && LOADED.has('core/gateway.js'), 'the import walk follows core imports');
});

test('every allowance still matches something, so the list says exactly what is kept', () => {
  const stale = [];
  for (const a of ALLOWED) {
    assert.ok(SCANNED.includes(a.file), `${a.file} is a scanned file`);
    const texts = visibleText(withoutLogLines(read(a.file)), { html: a.file.endsWith('.html') }).map((t) => t.text);
    for (const t of a.texts ?? []) if (!texts.includes(t)) stale.push(`${a.file}: "${t}"`);
    if (a.strip && !texts.some((t) => t.replace(a.strip, '') !== t && retiredIn(t).length)) stale.push(`${a.file}: ${a.strip}`);
  }
  assert.deepEqual(stale, [], `allowances that match nothing any more; remove them:\n${stale.join('\n')}`);
});

test('the reader finds a retired word in a sentence and leaves it alone in an identifier', () => {
  // Proves the reader is looking at the right things, so a clean result above means
  // something. Each of these strings was on screen before the words were settled.
  const page = [
    '<style>.badge{} .current{}</style>',
    '<button title="Switch to this">x</button>',
    '<input placeholder="Lane label">',
    '<div id="laneList" class="lane-row" data-gateway="1">Failover Lanes</div>',
    '<script>',
    "const a = el('div', 'badge current', 'CURRENT');",
    "sb.gatewayState(); renderLanes('lanes');",
    "toast(`Revoked ${name}`);",
    '</script>',
  ].join('\n');
  const texts = visibleText(page).map((t) => t.text);
  assert.ok(texts.includes('Switch to this'), 'a title attribute is read');
  assert.ok(texts.includes('Lane label'), 'a placeholder is read');
  assert.ok(texts.includes('Failover Lanes'), 'text between tags is read');
  assert.ok(texts.includes('CURRENT'), 'a capitalised string literal is read');
  assert.ok(texts.includes('Revoked …'), 'a template literal is read with its parts left out');
  assert.ok(!texts.some((t) => /laneList|lane-row|gatewayState|renderLanes|^lanes$|badge current/.test(t)),
    'ids, classes, bridge methods, function names, keys and class lists are not');
});

test('a command a person types keeps its words, and the rest of the sentence is still read', () => {
  assert.deepEqual(retiredIn('Put it on the switching list (switchboard lanes add lane-1).'), []);
  assert.deepEqual(retiredIn('Run: switchboard gateway scope lan'), []);
  assert.deepEqual(retiredIn('Approve it again (switchboard lane-token <id>)'), []);
  assert.ok(retiredIn('Run switchboard lanes to see the lane order').length, 'a retired word after the command is found');
  assert.ok(retiredIn('switchboard lane-token marks the lease dead').length, 'and in the rest of a clause with no comma');
});

test('notice, dialog and log text in the main process: the first two are read, the log is not', () => {
  const main = [
    "new Notification({ title: 'Switchboard', body: `The lane for ${x} is out of quota.` }).show();",
    "dialog.showOpenDialog(win, { title: 'Choose a config folder' });",
    "console.error('gateway startup error', err);",
  ].join('\n');
  const texts = visibleText(withoutLogLines(main), { html: false }).map((t) => t.text);
  assert.ok(texts.some((t) => retiredIn(t).length && /out of quota/.test(t)), 'a notice body is read');
  assert.ok(texts.some((t) => /config folder/.test(t)), 'a dialog title is read');
  assert.ok(!texts.some((t) => /startup error/.test(t)), 'a log line is not');
});

test('the switching list names the command line word once, in small type at its foot', () => {
  const html = read('src/ui/index.html');
  const line = 'The command line calls each row a lane (switchboard lanes).';
  assert.equal(html.split(line).length - 1, 1, 'said exactly once');
});

/** A page-level helper out of index.html, by text: a function to its closing brace, or a const table. */
function lift(name) {
  const lines = read('src/ui/index.html').split('\n');
  const fn = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  if (fn >= 0) return lines.slice(fn, lines.findIndex((l, i) => i > fn && l === '}') + 1).join('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = {`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  return lines.slice(start, lines.findIndex((l, i) => i > start && l === '};') + 1).join('\n');
}

/** Lifted when a test asks, so a page without the helper fails that test alone. */
const liftGatewayEventView = () => new Function(
  `${['GATEWAY_REFUSALS', 'GATEWAY_ASKED', 'GATEWAY_REPORTS', 'ownWords', 'passThroughResult', 'gatewayEventView'].map(lift).join('\n')}\nreturn gatewayEventView;`,
)();

/**
 * What the lending server records, as it records it, with the kind core adds when the main
 * process hands the records to the window (gatewayRequestKind). The server keeps the last
 * 50 in memory until Switchboard stops; the words are built when the row is drawn, so a
 * record made before an update reads the new way too.
 */
const KEY = { keyId: 'wsl-ubuntu', keyLabel: 'WSL Ubuntu', remoteAddress: '172.20.0.5', scope: 'wsl', method: 'POST' };
const NO_KEY = { keyId: null, keyLabel: 'unverified' };
const record = (fields) => ({ ...KEY, ...fields, ...gatewayRequestKind(fields.path) });

/** [what the server recorded, Asked for, Result]: every kind of request it handles. */
const ROWS = [
  [{ path: '/v1/lease', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Leased (lane-1)' }, 'An account', 'Lent Work'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-healthy-lane' }, 'An account', 'Nothing ready to lend'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'needs-setup-token' }, 'An account', 'Nothing approved to lend'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-matching-lanes' }, 'An account', 'No account on the switching list fits'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-lanes-configured' }, 'An account', 'The switching list is empty'],
  [{ ...NO_KEY, path: '/v1/lease', status: 401, outcome: 'invalid-key' }, 'An account', 'Refused: wrong access key'],
  [{ ...NO_KEY, path: '/v1/lease', status: 401, outcome: 'missing-key' }, 'An account', 'Refused: no access key'],
  [{ path: '/v1/lease', status: 403, outcome: 'ip-outside-gateway-scope', scope: 'lan' }, 'An account', 'Refused: not allowed from there'],
  [{ path: '/v1/lease', status: 403, outcome: 'ip-outside-key-scope', scope: null, remoteAddress: '8.8.8.8' }, 'An account', 'Refused: not allowed from there'],
  [{ keyId: null, keyLabel: 'browser-rejected', path: '/v1/lease', status: 403, outcome: 'Browser Origin blocked' }, 'An account', 'Refused: web pages may not ask'],
  [{ path: '/v1/nowhere', status: 404, outcome: 'Unsupported route' }, 'Other request (/v1/nowhere)', 'Refused: not something Switchboard offers'],
  [{ method: 'GET', path: '/v1/switchboard/status', vendor: 'status', accountLabel: 'Gateway Status', status: 200, outcome: '200 OK' }, 'What is ready', 'Answered'],
  [{ method: 'GET', path: '/v1/switchboard/routes', vendor: 'status', accountLabel: 'Gateway Status', status: 200, outcome: '200 OK' }, 'What is ready', 'Answered'],
  [{ method: 'GET', path: '/v1/info', status: 200, outcome: '200 OK' }, 'Where to connect', 'Answered'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Report: ok' }, 'How a job went', 'Job done'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Report: exhausted (cooldown)', failoverFromLabel: 'Work' }, 'How a job went', 'Reached its limit; Work is skipped for now'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Report: auth-failed (token-marked-dead)' }, 'How a job went', 'Sign-in refused'],
  [{ path: '/v1/lease/report', vendor: 'claude', status: 200, outcome: 'Report: constructor' }, 'How a job went', 'Report received'],
  [{ method: 'GET', path: '/v0/management/auth-files', status: 200, outcome: 'T3 Hub (2 accounts)' }, 'The account list (T3 Code)', 'Sent the account list'],
  [{ path: '/v0/management/api-call', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'T3 Hub quota (Work)' }, 'Usage (T3 Code)', 'Sent the usage of Work'],
  // Handed on to the AI service with a pay-per-use row's key, sub-paths included.
  [{ path: '/v1/messages', vendor: 'claude', status: 400, outcome: 'Use /v1/lease for subscription lanes' }, 'A chat request', 'Refused: no pay-per-use row for this tool on the switching list'],
  [{ path: '/v1/messages', vendor: 'claude', status: 503, outcome: 'No ready metered claude lane' }, 'A chat request', 'Nothing pay-per-use ready to lend'],
  [{ path: '/v1/responses', vendor: 'codex', accountLabel: 'Team API', status: 502, outcome: 'Upstream error' }, 'A chat request', 'Could not reach the AI service'],
  [{ path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 200, outcome: 'Failover (Work -> Main)', failoverFromLabel: 'Work' }, 'A chat request', 'Moved from Work to Main'],
  [{ path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 429, outcome: 'Failover (Work -> Main)', failoverFromLabel: 'Work' }, 'A chat request', 'Moved from Work to Main; the AI service answered with an error (429)'],
  [{ path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 200, outcome: '200 OK' }, 'A chat request', 'Lent Main'],
  [{ path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 429, outcome: '429 Upstream' }, 'A chat request', 'The AI service answered with an error (429)'],
  [{ path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 503, outcome: '503 Upstream' }, 'A chat request', 'The AI service answered with an error (503)'],
  [{ path: '/v1/messages/count_tokens', vendor: 'claude', accountLabel: 'Main', status: 429, outcome: '429 Upstream' }, 'A token count', 'The AI service answered with an error (429)'],
  [{ path: '/v1/messages/count_tokens', vendor: 'claude', accountLabel: 'Main', status: 200, outcome: '200 OK' }, 'A token count', 'Lent Main'],
  [{ path: '/v1/messages/count_tokens', vendor: 'claude', accountLabel: 'Main', status: 502, outcome: 'Upstream error' }, 'A token count', 'Could not reach the AI service'],
  [{ path: '/api/event_logging/batch', vendor: 'claude', status: 400, outcome: 'Use /v1/lease for subscription lanes' }, "The tool's own event logging", 'Refused: no pay-per-use row for this tool on the switching list'],
  [{ method: 'GET', path: '/v1/models', vendor: 'codex', status: 503, outcome: 'No ready metered codex lane' }, 'The list of models', 'Nothing pay-per-use ready to lend'],
  [{ path: '/v1/chat/completions', vendor: 'codex', accountLabel: 'Team API', status: 502, outcome: 'Upstream error' }, 'A chat request', 'Could not reach the AI service'],
  [{ path: '/v1/responses/resp_1', vendor: 'codex', accountLabel: 'Team API', status: 404, outcome: '404 Upstream' }, 'A chat request', 'The AI service answered with an error (404)'],
];

test('Recent activity says what each kind of request asked for and what happened, in plain words', () => {
  const view = liftGatewayEventView();
  const wrong = [];
  for (const [fields, asked, result] of ROWS) {
    const v = view(record(fields));
    if (v.asked !== asked || v.result !== result) wrong.push(`${fields.path} ${fields.status} "${fields.outcome}": got "${v.asked}" / "${v.result}", want "${asked}" / "${result}"`);
  }
  assert.deepEqual(wrong, [], wrong.join('\n'));
});

test('Recent activity rows say where a request came from and which account was lent', () => {
  const view = liftGatewayEventView();
  assert.deepEqual(view(record(ROWS[0][0])), { from: 'WSL Ubuntu', place: 'WSL', asked: 'An account', tool: 'Claude Code', lent: 'Work', result: 'Lent Work' });
  assert.equal(view(record(ROWS[5][0])).from, 'No valid key');
  assert.equal(view(record(ROWS[9][0])).from, 'A web page');
  assert.equal(view(record(ROWS[7][0])).place, 'My network');
  assert.equal(view(record(ROWS[8][0])).place, 'Somewhere else');
  assert.equal(view(record(ROWS[11][0])).lent, '', 'a status request lends nothing');
  assert.equal(view({ scope: 'localhost', remoteAddress: '127.0.0.1', keyId: 'pc', keyLabel: 'This PC', method: 'GET', path: '/v1/info', status: 200, outcome: '200 OK', ...gatewayRequestKind('/v1/info') }).place, 'This computer');
  // A key someone named like one of the server's own markers keeps its name: it has an id.
  assert.equal(view(record({ keyLabel: 'unverified', path: '/v1/lease', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Leased (lane-1)' })).from, 'unverified');
  assert.equal(view(record({ keyLabel: 'browser-rejected', path: '/v1/lease', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Leased (lane-1)' })).result, 'Lent Work');
  // A record from a page that was given no kind still reads as plain words.
  assert.equal(view({ ...KEY, path: '/v1/whatever', status: 200, outcome: '200 OK' }).asked, 'Other request (/v1/whatever)');
});

test('Recent activity words hold no retired word, and the record is left as it was', () => {
  const view = liftGatewayEventView();
  const found = [];
  for (const [fields] of ROWS) {
    for (const [field, text] of Object.entries(view(record(fields)))) {
      for (const now of retiredIn(text)) found.push(`${fields.outcome} ${field}: "${text}" (use: ${now})`);
    }
  }
  assert.deepEqual(found, [], found.join('\n'));
  assert.equal(ROWS[0][0].outcome, 'Leased (lane-1)');
});

test('core reads what a request asked for from its path by the rule that routed it', () => {
  assert.deepEqual(gatewayRequestKind('/v1/switchboard/routes'), { kind: 'status', passThrough: false });
  assert.deepEqual(gatewayRequestKind('/v1/switchboard/status?x=1'), { kind: 'status', passThrough: false });
  assert.deepEqual(gatewayRequestKind('/v1/messages/count_tokens'), { kind: 'token-count', passThrough: true });
  assert.deepEqual(gatewayRequestKind('/api/event_logging/batch'), { kind: 'event-log', passThrough: true });
  assert.deepEqual(gatewayRequestKind('/v1/models/gpt'), { kind: 'models', passThrough: true });
  assert.deepEqual(gatewayRequestKind('/v1/chat/completions'), { kind: 'chat', passThrough: true });
  assert.deepEqual(gatewayRequestKind('/v0/management/reset-quota'), { kind: 'other', passThrough: false });
  assert.deepEqual(gatewayRequestKind('/nowhere'), { kind: 'other', passThrough: false });
  assert.deepEqual(gatewayRequestKind(undefined), { kind: 'other', passThrough: false });
});

const liftLendingRouteView = () => new Function(`${lift('lendingRouteView')}\nreturn lendingRouteView;`)();

test('Other places says an account is ready to lend only when it is on the switching list and can be lent', () => {
  const view = liftLendingRouteView();
  // A new install: nothing on the list, so core names the account new terminals use, with no row.
  const fresh = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Main', laneId: null, signedIn: true, tokenStatus: 'no-lane' } });
  assert.equal(fresh.title, 'Claude Code: nothing ready to lend');
  assert.equal(fresh.sub, 'Put an account on the switching list and approve it to lend it.');
  assert.equal(fresh.jump, 'lanes');
  assert.equal(view('codex', { label: 'Codex', primary: { accountLabel: 'Home', laneId: null, signedIn: true, tokenStatus: 'worker-local-login' } }).sub, 'Put an account on the switching list to lend it.');
  assert.equal(view('codex', { label: 'Codex', primary: null }).title, 'Codex: nothing ready to lend');
  // On the list, but waiting for its approval.
  const waits = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', signedIn: true, leaseable: false, tokenStatus: 'needs-setup-token' }, needsSetupTokenLanes: [{}] });
  assert.equal(waits.title, 'Claude Code: nothing ready to lend');
  assert.equal(waits.sub, 'Work is on the switching list and waits for its approval (Health, Checks, Approve).');
  assert.match(view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', leaseable: false, tokenStatus: 'dead' } }).sub, /needs approving again/);
  assert.match(view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', leaseable: false, signedIn: false, tokenStatus: 'ready' } }).sub, /signed out/);
  assert.match(view('codex', { label: 'Codex', primary: { accountLabel: 'Home', laneId: 'l2', leaseable: false, signedIn: true } }).sub, /cannot be lent right now/);
  // Ready: only now does it say so.
  const ready = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', signedIn: true, leaseable: true, sessionPct: 12 }, standbyCount: 0 });
  assert.deepEqual(ready, { title: 'Claude Code: Work (12% of the five-hour limit)', sub: 'Ready to lend', jump: 'accounts' });
  const more = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', leaseable: true }, standbyCount: 2, needsSetupTokenLanes: [{}] });
  assert.equal(more.sub, 'Lent first, 2 more ready on the switching list (1 account needs approval: Health, Checks, Approve)');
  assert.equal(more.jump, 'lanes');
});

test('the reasons Connect T3 Code gives for an account it cannot lend use the new words', () => {
  const registry = { accounts: [
    { id: 'claude-a', provider: 'claude', label: 'Main' },
    { id: 'claude-b', provider: 'claude', label: 'Work' },
    { id: 'claude-c', provider: 'claude', label: 'Spare' },
    { id: 'bad id!', provider: 'claude', label: 'Odd' },
  ] };
  const settings = {
    lanes: [{ id: 'l-a', harness: 'claude', accountId: 'claude-a' }, { id: 'l-b', harness: 'claude', accountId: 'claude-b' }],
    laneTokens: { 'l-b': { token: 'x', dead: true } },
  };
  const { skipped } = lendableClaudeAccounts(registry, settings, { canLend: () => false });
  assert.equal(skipped.length, 4);
  const found = skipped.flatMap((s) => retiredIn(s.reason).map((now) => `"${s.reason}" (use: ${now})`));
  assert.deepEqual(found, [], found.join('\n'));
});

test('the switching list explanation on Accounts and in the Usage Monitor uses the new words', () => {
  for (const args of [['Claude Code'], ['Codex', false], ['Gemini CLI', true, false]]) {
    const note = followsLanesNote(...args);
    assert.deepEqual(retiredIn(note), [], note);
  }
});

const PROVIDERS = [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }];
const ACCOUNTS = [
  { id: 'claude-a', provider: 'claude', label: 'Main' },
  { id: 'claude-b', provider: 'claude', label: 'Work' },
  { id: 'codex-a', provider: 'codex', label: 'Home' },
];
const LANES = [
  { id: 'l1', harness: 'claude', accountId: 'claude-a', billing: 'subscription' },
  { id: 'l2', harness: 'claude', accountId: 'claude-b', billing: 'subscription' },
  { id: 'l3', harness: 'codex', accountId: 'codex-a', billing: 'metered' },
];
const NOW = Date.parse('2026-06-01T12:00:00Z');
const HOUR = 3600 * 1000;
const QUOTAS = {
  'claude-a': { sampledAt: NOW, windows: [{ key: 'session', usedPercent: 100, resetsAt: NOW + HOUR }, { key: 'week', usedPercent: 40, resetsAt: NOW + 30 * HOUR }] },
  'claude-b': { sampledAt: NOW, windows: [{ key: 'session', usedPercent: 10, resetsAt: NOW + 2 * HOUR }, { key: 'week', usedPercent: 99, resetsAt: NOW + 50 * HOUR }] },
};

/** Every string anywhere in a built menu or panel model: labels, notes, badges, headings. */
function stringsIn(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => stringsIn(v, out));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      // Ids, actions and colours are code, not words a person reads.
      if (!/^(id|action|accountId|color|key|provider|harness|kind|type|badgeTone)$/.test(key)) stringsIn(v, out);
    }
  }
  return out;
}

test('the tray menu, its hover text and the Usage Monitor are built from the new words too', () => {
  for (const watchMode of ['auto', 'notify', 'off']) {
    const input = {
      providers: PROVIDERS, accounts: ACCOUNTS, lanes: LANES, quotas: QUOTAS, watchMode, now: NOW,
      activeIds: { claude: 'claude-a', codex: 'codex-a' },
      signedIn: { 'claude-a': true, 'claude-b': true, 'codex-a': true },
    };
    const built = [
      ...stringsIn(trayModel(input)),
      ...stringsIn(trayFlyoutModel(input)),
      // The compact hover text has its own short forms, allowed above, so only the full one is read.
      trayTooltip({ ...input, compact: false }),
    ];
    const found = [];
    for (const text of built) {
      for (const now of retiredIn(text)) found.push(`${watchMode}: "${text}" (use: ${now})`);
    }
    assert.deepEqual(found, [], found.join('\n'));
  }
});
