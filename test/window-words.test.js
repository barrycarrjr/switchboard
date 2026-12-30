import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { styleClasses, visibleText } from '../test-support/visible-text.js';
import { pageAssets, pageText, styleOf } from '../test-support/stylesheet.js';
import { retiredIn, withoutLogLines } from '../test-support/retired-words.js';
import { ALLOWED, COMMAND_LINE_ONLY } from '../test-support/window-words-allowed.js';
import { trayModel, trayTooltip, trayFlyoutModel } from '../core/tray.js';
import { followsLanesNote } from '../core/lanes.js';
import { SWITCHING_LIST_FOOT, switchingListView } from '../core/switching-list.js';
import { pageWithoutComments } from '../test-support/code-only.js';
import { lendableClaudeAccounts } from '../core/t3env.js';
import { createGatewayServer, gatewayRecordFacts, gatewayRequestKind } from '../core/gateway.js';
import { classifyRemoteAddress, createGatewayKey, verifyGatewayKey } from '../core/gateway-keys.js';
import { mapUsage, mapCodexRateLimits, parseAntigravityUsage, parseCopilotUsage, plainWindowLabel, withPlainLabels } from '../core/quota.js';
import { formatNotificationText } from '../core/hooks.js';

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

const WINDOW_ASSETS = pageAssets('window');
const WINDOW_FILES = new Set([WINDOW_ASSETS.html, ...WINDOW_ASSETS.scripts]);
const WINDOW_CLASSES = styleClasses(styleOf(pageText('window')));

/**
 * The files whose text can reach a person through the window, the Usage Monitor, the tray
 * or a notice: the two pages (and every script index.html loads), the bridge, the main
 * process, and every core/ file the main process loads. A new core/ file is read as soon as
 * the main process imports it, and a new window script as soon as index.html loads it.
 */
const SCANNED = [
  WINDOW_ASSETS.html,
  ...WINDOW_ASSETS.scripts,
  'src/ui/usage-monitor.html',
  'src/preload.cjs',
  'src/main.js',
  ...CORE.filter((f) => LOADED.has(f)),
];

function visibleOptions(rel) {
  return { html: rel.endsWith('.html'), classes: WINDOW_FILES.has(rel) ? WINDOW_CLASSES : null };
}

function offences(rel) {
  const found = [];
  const mine = ALLOWED.filter((a) => a.file === rel);
  const strips = mine.filter((a) => a.strip).map((a) => a.strip);
  const texts = new Set(mine.flatMap((a) => a.texts ?? []));
  for (const { text, line } of visibleText(withoutLogLines(read(rel)), visibleOptions(rel))) {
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
    const texts = visibleText(withoutLogLines(read(a.file)), visibleOptions(a.file)).map((t) => t.text);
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
    // A name in a placeholder, then the words: the only letter comes after the space.
    "const label = `${groupPrefix} (5h)`;",
    '</script>',
  ].join('\n');
  const texts = visibleText(page).map((t) => t.text);
  assert.ok(texts.includes('… (5h)'), 'a template whose words follow a placeholder is read');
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
  const line = 'The command line calls each row a lane (switchboard lanes).';
  // Worded in core with the rest of the page, said exactly once there, and the page keeps
  // no live copy of its own (the old page stays only as commented-out code).
  assert.equal(SWITCHING_LIST_FOOT, line);
  assert.equal(read('core/switching-list.js').split(line).length - 1, 1, 'said exactly once');
  assert.ok(!pageWithoutComments(pageText('window')).includes(line), 'the page draws core\'s words');
  // Small type, and the last thing the switching list page adds, so it sits at the foot.
  const page = lift('switchingListPage');
  // const foot = "  section.appendChild(el('p', 'panelnote sl-foot', esc(view.foot)));\n";
  // Its command in code type, as every command the window names (commandHtml).
  const foot = "  section.appendChild(el('p', 'panelnote sl-foot', commandHtml(view.foot)));\n";
  assert.ok(page.includes(foot), 'drawn as the foot line');
  assert.doesNotMatch(page.slice(page.indexOf(foot) + foot.length), /section\.appendChild\(/, 'and nothing is added to the page after it');
  assert.ok(pageText('window').includes('  .sl-foot{margin:var(--sp-5) var(--sp-1) var(--sp-1);font-size:var(--fs-sm)}\n'), 'in the small grey type every secondary line uses');
});

/** A page-level helper out of the window scripts, by text: a function to its closing brace, or a const table. */
function lift(name) {
  const lines = pageText('window').split('\n');
  const fn = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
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
 * What the lending server records, as it records it (pushEvent in core/gateway.js: every
 * field, with `scope` read from the address and `accountColor`), plus what core adds when
 * the main process hands the records to the window (gatewayRecordFacts: the kind of
 * request and the tool's name). The server keeps the last 50 in memory until Switchboard
 * stops; the words are built when the row is drawn, so a record made before an update
 * reads the new way too. The test after the table checks these shapes against records a
 * running server really writes.
 */
const KEY = { keyId: 'wsl-ubuntu', keyLabel: 'WSL Ubuntu', remoteAddress: '172.20.0.5', method: 'POST' };
const BLANK = {
  time: 0, keyId: null, keyLabel: null, remoteAddress: '', method: 'POST', path: '', userAgent: '',
  vendor: null, accountId: null, accountLabel: null, laneId: null, failoverFromLaneId: null, status: 0, outcome: '',
};
const recorded = (fields) => {
  const ev = { ...BLANK, ...KEY, ...fields };
  const scope = ev.scope ?? (ev.remoteAddress ? classifyRemoteAddress(ev.remoteAddress) : 'local');
  return { ...ev, scope, accountColor: ev.accountColor ?? null };
};
const record = (fields) => {
  const ev = recorded(fields);
  return { ...ev, ...gatewayRecordFacts(ev) };
};

/**
 * The three refusals made before a key is trusted, built from what verifyGatewayKey really
 * returns, the way the server turns it into a record: a refusal for where the request came
 * from is made before the key is looked at, so it carries no key at all.
 */
const refusalRecord = (gatewayScope, keyScope, token, remoteAddress) => {
  const made = createGatewayKey({ gateway: { scope: gatewayScope } }, { label: 'WSL Ubuntu', scope: keyScope, now: 1 });
  const v = verifyGatewayKey(made.settings, token === 'good' ? made.secret : token, remoteAddress);
  assert.equal(v.ok, false);
  return { keyId: v.keyId ?? null, keyLabel: v.keyLabel ?? 'unverified', remoteAddress, path: '/v1/lease', status: v.status, outcome: v.reason };
};
const FROM_NETWORK = refusalRecord('localhost-wsl', 'lan', 'good', '192.168.1.7');
const KEY_TOO_NARROW = refusalRecord('lan', 'localhost', 'good', '172.20.0.5');
const WRONG_KEY = refusalRecord('lan', 'lan', 'sb-key-not-one-of-ours', '172.20.0.5');
const NO_KEY_GIVEN = refusalRecord('lan', 'lan', '', '172.20.0.5');

/**
 * [what the server recorded, Asked for, Result]: every outcome the server can record.
 * GET /v1/info is answered without a record, so it has no row.
 */
const ROWS = [
  [{ path: '/v1/lease', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', laneId: 'lane-1', status: 200, outcome: 'Leased (lane-1)' }, 'An account', 'Lent Work'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-healthy-lane' }, 'An account', 'Nothing ready to lend'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'needs-setup-token' }, 'An account', 'Nothing approved to lend'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-matching-lanes' }, 'An account', 'No account on the switching list fits'],
  [{ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-lanes-configured' }, 'An account', 'The switching list is empty'],
  [WRONG_KEY, 'An account', 'Refused: wrong access key'],
  [NO_KEY_GIVEN, 'An account', 'Refused: no access key'],
  [FROM_NETWORK, 'An account', 'Refused: Who may connect does not include this place'],
  [KEY_TOO_NARROW, 'An account', "Refused: this key's Who may connect does not include this place"],
  [{ keyId: null, keyLabel: 'browser-rejected', path: '/v1/lease', status: 403, outcome: 'Browser Origin blocked' }, 'An account', 'Refused: web pages may not ask'],
  [{ path: '/v1/nowhere', status: 404, outcome: 'Unsupported route' }, 'Other request (/v1/nowhere)', 'Refused: not something Switchboard offers'],
  [{ method: 'GET', path: '/v1/switchboard/status', vendor: 'status', accountLabel: 'Gateway Status', status: 200, outcome: '200 OK' }, 'What is ready', 'Answered'],
  [{ method: 'GET', path: '/v1/switchboard/routes', vendor: 'status', accountLabel: 'Gateway Status', status: 200, outcome: '200 OK' }, 'What is ready', 'Answered'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', laneId: 'lane-1', status: 200, outcome: 'Report: ok' }, 'How a job went', 'Job done'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', laneId: 'lane-1', failoverFromLaneId: 'lane-1', failoverFromLabel: 'Work', status: 200, outcome: 'Report: exhausted (cooldown)' }, 'How a job went', 'Reached its limit; Work is skipped for now'],
  // The server accepts the word the other place sends in any case and records it as sent.
  [{ path: '/v1/lease/report', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', laneId: 'lane-1', failoverFromLaneId: 'lane-1', failoverFromLabel: 'Work', status: 200, outcome: 'Report: Rate-Limited (cooldown)' }, 'How a job went', 'Slowed down by the AI service; Work is skipped for now'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', laneId: 'lane-1', failoverFromLaneId: 'lane-1', failoverFromLabel: 'Work', status: 200, outcome: 'Report: auth-failed (token-marked-dead)' }, 'How a job went', 'Sign-in refused; Work is skipped for now'],
  [{ path: '/v1/lease/report', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', laneId: 'lane-1', status: 200, outcome: 'Report: error' }, 'How a job went', 'Job failed'],
  [{ path: '/v1/lease/report', vendor: null, accountLabel: null, laneId: 'row-gone', status: 200, outcome: 'Report: constructor' }, 'How a job went', 'Report received'],
  [{ method: 'GET', path: '/v0/management/auth-files', status: 200, outcome: 'T3 Hub (2 accounts)' }, 'The account list (T3 Code)', 'Sent the account list'],
  [{ path: '/v0/management/api-call', vendor: 'claude', accountId: 'claude-work', accountLabel: 'Work', status: 200, outcome: 'T3 Hub quota (Work)' }, 'Usage (T3 Code)', 'Sent the usage of Work'],
  // Handed on to the AI service with a pay-per-use row's key, sub-paths included.
  [{ path: '/v1/messages', vendor: 'claude', status: 400, outcome: 'Use /v1/lease for subscription lanes' }, 'A chat request', 'Refused: no pay-per-use row for this tool on the switching list'],
  [{ path: '/v1/messages', vendor: 'claude', status: 503, outcome: 'No ready metered claude lane' }, 'A chat request', 'Nothing pay-per-use ready to lend'],
  [{ path: '/v1/responses', vendor: 'codex', accountId: 'codex-team', accountLabel: 'Team API', laneId: 'lane-3', status: 502, outcome: 'Upstream error' }, 'A chat request', 'Could not reach the AI service'],
  [{ path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLaneId: 'lane-1', failoverFromLabel: 'Work', status: 200, outcome: 'Failover (Work -> Main)' }, 'A chat request', 'Moved from Work to Main'],
  [{ path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLaneId: 'lane-1', failoverFromLabel: 'Work', status: 429, outcome: 'Failover (Work -> Main)' }, 'A chat request', 'Moved from Work to Main; the AI service answered with an error (429)'],
  [{ path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLabel: null, status: 200, outcome: '200 OK' }, 'A chat request', 'Lent Main'],
  [{ path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLabel: null, status: 429, outcome: '429 Upstream' }, 'A chat request', 'The AI service answered with an error (429)'],
  [{ path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLabel: null, status: 503, outcome: '503 Upstream' }, 'A chat request', 'The AI service answered with an error (503)'],
  [{ path: '/v1/messages/count_tokens', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLabel: null, status: 429, outcome: '429 Upstream' }, 'A token count', 'The AI service answered with an error (429)'],
  [{ path: '/v1/messages/count_tokens', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', failoverFromLabel: null, status: 200, outcome: '200 OK' }, 'A token count', 'Lent Main'],
  [{ path: '/v1/messages/count_tokens', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Main', laneId: 'lane-2', status: 502, outcome: 'Upstream error' }, 'A token count', 'Could not reach the AI service'],
  [{ path: '/api/event_logging/batch', vendor: 'claude', status: 400, outcome: 'Use /v1/lease for subscription lanes' }, "The tool's own event logging", 'Refused: no pay-per-use row for this tool on the switching list'],
  [{ method: 'GET', path: '/v1/models', vendor: 'codex', status: 503, outcome: 'No ready metered codex lane' }, 'The list of models', 'Nothing pay-per-use ready to lend'],
  [{ path: '/v1/chat/completions', vendor: 'codex', accountId: 'codex-team', accountLabel: 'Team API', laneId: 'lane-3', status: 502, outcome: 'Upstream error' }, 'A chat request', 'Could not reach the AI service'],
  [{ path: '/v1/responses/resp_1', vendor: 'codex', accountId: 'codex-team', accountLabel: 'Team API', laneId: 'lane-3', failoverFromLabel: null, status: 404, outcome: '404 Upstream' }, 'A chat request', 'The AI service answered with an error (404)'],
  [{ path: '/v1/mcp', status: 200, outcome: 'MCP list (2)' }, 'MCP tools', 'Sent the tool list'],
  [{ path: '/v1/mcp', status: 200, outcome: 'MCP search' }, 'MCP tools', 'Searched tools'],
  [{ path: '/v1/mcp', status: 200, outcome: 'MCP call: sentry__get_issue' }, 'MCP tools', 'Ran sentry__get_issue'],
  [{ path: '/v1/mcp/files', status: 200, outcome: 'MCP file uploaded' }, 'An MCP file', 'Transferred the file'],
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
  assert.equal(view(record(WRONG_KEY)).from, 'No valid key');
  assert.equal(view(record(NO_KEY_GIVEN)).from, 'No valid key');
  // Turned away for where it came from before its key was looked at: the key may be good.
  assert.equal(FROM_NETWORK.keyId, null, 'the server records no key for it');
  assert.equal(view(record(FROM_NETWORK)).from, 'Key not checked');
  assert.equal(view(record(FROM_NETWORK)).place, 'My network');
  // A key whose own Who may connect is too narrow was checked, and keeps its name.
  assert.equal(view(record(KEY_TOO_NARROW)).from, 'WSL Ubuntu');
  assert.equal(view(record({ keyId: null, keyLabel: 'browser-rejected', path: '/v1/lease', status: 403, outcome: 'Browser Origin blocked' })).from, 'A web page');
  assert.equal(view(record(refusalRecord('lan', 'lan', 'good', '8.8.8.8'))).place, 'Somewhere else', 'a public address can only be turned away, and says so');
  assert.equal(view(record({ ...ROWS[11][0], remoteAddress: '127.0.0.1' })).place, 'This computer');
  assert.equal(view(record(ROWS[11][0])).lent, '', 'a status request lends nothing');
  assert.equal(view(record(ROWS[11][0])).tool, '', 'and is for no tool');
  assert.equal(view(record(ROWS[23][0])).tool, 'Codex');
  // A key someone named like one of the server's own markers keeps its name: it has an id.
  assert.equal(view(record({ keyLabel: 'unverified', path: '/v1/lease', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Leased (lane-1)' })).from, 'unverified');
  assert.equal(view(record({ keyLabel: 'browser-rejected', path: '/v1/lease', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Leased (lane-1)' })).result, 'Lent Work');
  // A record from a page that was given no kind or tool name still reads as plain words.
  assert.equal(view(recorded({ path: '/v1/whatever', status: 200, outcome: '200 OK' })).asked, 'Other request (/v1/whatever)');
  assert.equal(view(recorded({ path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-healthy-lane' })).tool, '', 'never the tool id');
});

/** Sends one request to a running lending server and waits for the answer. */
async function ask(base, path, { key = null, method = 'GET', origin = null, body = null } = {}) {
  const headers = {};
  if (key) headers.authorization = `Bearer ${key}`;
  if (origin) headers.origin = origin;
  if (body) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  await res.arrayBuffer();
  return res.status;
}

test('the records a running lending server writes have the shape the table above uses, and read the same', async () => {
  // Every outcome a request from this computer can reach with no account set up. The two
  // refusals for where a request came from need another computer, so they are built from
  // verifyGatewayKey above instead.
  const made = createGatewayKey({ gateway: { scope: 'localhost' }, lanes: [] }, { label: 'WSL Ubuntu', scope: 'localhost', now: 1 });
  let settings = made.settings;
  const server = createGatewayServer({
    getSettings: () => settings,
    setSettings: (next) => { settings = next; },
    getRegistry: () => ({ accounts: [] }),
    fetchImpl: async () => { throw new Error('no network in tests'); },
    nowFn: () => NOW,
  });
  const started = await server.start({ port: 0, scope: 'localhost' });
  const base = `http://127.0.0.1:${started.port}`;
  try {
    await ask(base, '/v1/lease', { method: 'POST', body: { provider: 'claude' } });
    await ask(base, '/v1/lease', { key: 'sb-key-not-one-of-ours', method: 'POST', body: { provider: 'claude' } });
    await ask(base, '/v1/lease', { key: made.secret, origin: 'http://a-web-page.example' });
    await ask(base, '/v1/nowhere', { key: made.secret });
    await ask(base, '/v1/switchboard/status', { key: made.secret });
    await ask(base, '/v1/lease', { key: made.secret, method: 'POST', body: { provider: 'claude' } });
    await ask(base, '/v1/messages', { key: made.secret, method: 'POST', body: {} });
    await ask(base, '/v0/management/auth-files', { key: made.secret });
  } finally {
    await server.stop();
  }
  const real = server.events().reverse();
  assert.deepEqual(real.map((ev) => ev.outcome), ['missing-key', 'invalid-key', 'Browser Origin blocked', 'Unsupported route', '200 OK', 'no-lanes-configured', 'Use /v1/lease for subscription lanes', 'T3 Hub (0 accounts)']);
  const view = liftGatewayEventView();
  const wrong = [];
  for (const ev of real) {
    const row = ROWS.find(([fields]) => recorded(fields).outcome === ev.outcome && gatewayRequestKind(recorded(fields).path).kind === gatewayRequestKind(ev.path).kind)
      ?? ROWS.find(([fields]) => recorded(fields).outcome.replace(/\d+/g, 'N') === ev.outcome.replace(/\d+/g, 'N'));
    if (!row) { wrong.push(`no row for "${ev.outcome}"`); continue; }
    const fixture = recorded(row[0]);
    const fieldsOf = (r) => Object.keys(r).filter((k) => k !== 'failoverFromLabel').sort().join(',');
    if (fieldsOf(fixture) !== fieldsOf(ev)) wrong.push(`"${ev.outcome}": the server writes ${fieldsOf(ev)}, the table has ${fieldsOf(fixture)}`);
    for (const k of ['keyId', 'keyLabel', 'vendor', 'status']) {
      const same = k === 'keyId' ? (fixture[k] === null) === (ev[k] === null) : (k === 'keyLabel' && ev.keyId) ? true : fixture[k] === ev[k];
      if (!same) wrong.push(`"${ev.outcome}": ${k} is ${JSON.stringify(ev[k])} from the server, ${JSON.stringify(fixture[k])} in the table`);
    }
    const shown = view({ ...ev, ...gatewayRecordFacts(ev) });
    if (shown.result !== row[2] && !ev.outcome.startsWith('T3 Hub')) wrong.push(`"${ev.outcome}": reads "${shown.result}", the table says "${row[2]}"`);
  }
  assert.deepEqual(wrong, [], wrong.join('\n'));
  // A new kind of record in the server is a new row here: there are this many places that write one.
  assert.equal(read('core/gateway.js').split('pushEvent({').length - 1, 16, 'every place the server records a request has its rows in the table above');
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

// The strip lendingRouteView worded is switched off; its promise (never "ready" while nothing
// can be lent) is kept by core now and tested in test/lending-steps.test.js, on lendingSetup's status.
// const liftLendingRouteView = () => new Function(`${lift('lendingRouteView')}\nreturn lendingRouteView;`)();
//
// test('Other places says an account is ready to lend only when it is on the switching list and can be lent', () => {
//   const view = liftLendingRouteView();
//   // A new install: nothing on the list, so core names the account new terminals use, with no row.
//   const fresh = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Main', laneId: null, signedIn: true, tokenStatus: 'no-lane' } });
//   assert.equal(fresh.title, 'Claude Code: nothing ready to lend');
//   assert.equal(fresh.sub, 'Put an account on the switching list and approve it to lend it.');
//   assert.equal(fresh.jump, 'lanes');
//   assert.equal(view('codex', { label: 'Codex', primary: { accountLabel: 'Home', laneId: null, signedIn: true, tokenStatus: 'worker-local-login' } }).sub, 'Put an account on the switching list to lend it.');
//   assert.equal(view('codex', { label: 'Codex', primary: null }).title, 'Codex: nothing ready to lend');
//   // On the list, but waiting for its approval.
//   const waits = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', signedIn: true, leaseable: false, tokenStatus: 'needs-setup-token' }, needsSetupTokenLanes: [{}] });
//   assert.equal(waits.title, 'Claude Code: nothing ready to lend');
//   assert.equal(waits.sub, 'Work is on the switching list and waits for its approval (Health, Checks, Approve).');
//   assert.match(view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', leaseable: false, tokenStatus: 'dead' } }).sub, /needs approving again/);
//   assert.match(view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', leaseable: false, signedIn: false, tokenStatus: 'ready' } }).sub, /signed out/);
//   assert.match(view('codex', { label: 'Codex', primary: { accountLabel: 'Home', laneId: 'l2', leaseable: false, signedIn: true } }).sub, /cannot be lent right now/);
//   // Ready: only now does it say so.
//   const ready = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', signedIn: true, leaseable: true, sessionPct: 12 }, standbyCount: 0 });
//   assert.deepEqual(ready, { title: 'Claude Code: Work (12% of the five-hour limit)', sub: 'Ready to lend', jump: 'accounts' });
//   const more = view('claude', { label: 'Claude Code', primary: { accountLabel: 'Work', laneId: 'l1', leaseable: true }, standbyCount: 2, needsSetupTokenLanes: [{}] });
//   assert.equal(more.sub, 'Lent first, 2 more ready on the switching list (1 account needs approval: Health, Checks, Approve)');
//   assert.equal(more.jump, 'lanes');
// });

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
const resetsIn = (ms) => Math.floor((NOW + ms) / 1000);

/**
 * Readings as core's own parsers make them, so every meter name the window, the Usage Monitor
 * and an alert can show is the one a real reading carries, not one a test made up. Each
 * vendor shape is here: the usage endpoint's limits list and its older named objects, Codex's
 * windows of every length, Antigravity's JSON and its text table, and Copilot.
 */
const READINGS = {
  claudeLimits: mapUsage({ limits: [
    { kind: 'session', percent: 100, resets_at: resetsIn(HOUR) },
    { kind: 'weekly_all', percent: 40, resets_at: resetsIn(30 * HOUR) },
    { kind: 'weekly_opus', percent: 20 },
    { kind: 'weekly_scoped', percent: 5, scope: { model: { display_name: 'Haiku' } } },
  ], extra_usage: { is_enabled: true, used_credits: 120, monthly_limit: 5000 } }),
  claudeNamed: mapUsage({ five_hour: { utilization: 10, resets_at: resetsIn(2 * HOUR) }, seven_day: { utilization: 99, resets_at: resetsIn(50 * HOUR) }, seven_day_sonnet: { utilization: 3 } }),
  codex: mapCodexRateLimits({ primary: { used_percent: 30, window_minutes: 300 }, secondary: { used_percent: 60, window_minutes: 10080 }, credits: { has_credits: true, balance: 4 } }),
  codexOdd: [30, 120, 1440, 2000].flatMap((minutes) => mapCodexRateLimits({ primary: { used_percent: 1, window_minutes: minutes } })),
  antigravity: parseAntigravityUsage({ groups: [
    { name: 'Gemini Models', buckets: [{ name: '5-hour', window: '5h', used_percent: 92 }, { name: 'Weekly', window: 'weekly', used_percent: 10 }, { name: 'Daily', window: 'daily', used_percent: 1 }] },
    { name: 'Claude and GPT models', buckets: [{ name: 'five hour', used_percent: 50 }, { name: 'weekly', used_percent: 4 }] },
  ] }),
  antigravityTable: parseAntigravityUsage('Bucket\tUsed\tReset\nGemini 5h\t20%\t\nClaude wk\t45%\t'),
  copilot: parseCopilotUsage({ quota_snapshots: { premium_interactions: { percent_remaining: 70 }, chat: { percent_remaining: 90 } } }).windows,
};

const QUOTAS = {
  'claude-a': { sampledAt: NOW, windows: READINGS.claudeLimits },
  'claude-b': { sampledAt: NOW, windows: READINGS.claudeNamed },
  'codex-a': { sampledAt: NOW, windows: READINGS.codex },
};
const ANTIGRAVITY = { source: 'cli', windows: READINGS.antigravity };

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
      alsoSignedIn: [{ name: 'Antigravity', who: 'signed in', signedIn: true }], antigravityQuota: ANTIGRAVITY,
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

test('every meter name a reading can carry says five-hour and week, never 5h, wk or session', () => {
  const found = [];
  for (const [source, windows] of Object.entries(READINGS)) {
    for (const w of windows ?? []) {
      // The name on the meter, and the card's summary line built from it (renderUsageWindows).
      for (const text of [w.label, `${w.label}: 50% used`]) {
        for (const now of retiredIn(text)) found.push(`${source} ${w.key}: "${text}" (use: ${now})`);
      }
    }
  }
  assert.deepEqual(found, [], found.join('\n'));
  // Spot checks that the readings above are the shapes they claim to be.
  assert.equal(READINGS.antigravity[0].label, 'Gemini (five-hour)');
  assert.equal(READINGS.antigravity[1].label, 'Gemini (week)');
  assert.equal(READINGS.antigravity[3].label, 'Claude & GPT (five-hour)');
  assert.equal(READINGS.antigravityTable[0].label, 'Gemini five-hour');
  assert.deepEqual(READINGS.codexOdd.map((w) => w.label), ['Last 30 minutes', 'Last 2 hours', 'Last 1 day', 'Last 33 hours']);
});

test('a meter keeps the key the rest of the app finds it by, whatever its name now says', () => {
  // The tray and the switching rules find a window with no id of its own by its key, which
  // is still made from the name it had before; a new name must not move the key.
  assert.deepEqual(READINGS.antigravity.map((w) => w.key), ['gemini-5h-', 'gemini-week-', 'gemini-daily-', 'claude-gpt-5h-', 'claude-gpt-week-']);
  assert.deepEqual(READINGS.antigravityTable.map((w) => w.key), ['gemini-5h', 'claude-wk']);
  // And every one of them is still found: the Usage Monitor draws all four meters.
  const flyout = trayFlyoutModel({ providers: [], accounts: [], quotas: {}, alsoSignedIn: [{ name: 'Antigravity', signedIn: true }], antigravityQuota: ANTIGRAVITY, now: NOW });
  assert.deepEqual(flyout.antigravity.windows.map((w) => w.fullLabel), ['Gemini (five-hour)', 'Gemini (week)', 'Claude & GPT (five-hour)', 'Claude & GPT (week)']);
});

test('a reading kept by an older version is shown with the new meter names', () => {
  assert.equal(plainWindowLabel('Session (5h)'), 'Five-hour');
  assert.equal(plainWindowLabel('Gemini (5h)'), 'Gemini (five-hour)');
  assert.equal(plainWindowLabel('Claude wk'), 'Claude week');
  assert.equal(plainWindowLabel('Week (all models)'), 'Week (all models)');
  const old = { windows: [{ key: 'session', label: 'Session (5h)', usedPercent: 3 }, { key: 'week', label: 'Week (all models)', usedPercent: 4 }] };
  assert.deepEqual(withPlainLabels(old).windows.map((w) => [w.key, w.label]), [['session', 'Five-hour'], ['week', 'Week (all models)']]);
  assert.equal(old.windows[0].label, 'Session (5h)', 'the reading itself is not changed');
});

test('alerts name the tool and the limit in words, while the payload keeps the ids', () => {
  const texts = [];
  for (const [source, windows] of Object.entries(READINGS)) {
    for (const w of windows ?? []) {
      texts.push(formatNotificationText({ kind: 'threshold', provider: 'claude', accountLabel: 'Work', window: w.key, windowLabel: w.label, usedPercent: 82, threshold: 80 }) + ` [${source}]`);
    }
  }
  for (const provider of ['claude', 'codex']) {
    texts.push(formatNotificationText({ kind: 'switch', provider, reason: 'Work is close to its limit; Main has room' }));
    texts.push(formatNotificationText({ kind: 'exhausted', provider }));
    texts.push(formatNotificationText({ kind: 'threshold', provider, accountLabel: 'Work', window: 'session', usedPercent: 82, threshold: 80 }));
  }
  texts.push(formatNotificationText({ kind: 'test', accountLabel: 'Test Account', usedPercent: 82 }));
  const found = texts.flatMap((t) => retiredIn(t).map((now) => `"${t}" (use: ${now})`));
  assert.deepEqual(found, [], found.join('\n'));
  assert.ok(!texts.some((t) => /\((claude|codex)\)|new (claude|codex) terminals|no (claude|codex) account/.test(t)), texts.join('\n'));
  assert.equal(formatNotificationText({ kind: 'threshold', provider: 'claude', accountLabel: 'Work', window: 'session', windowLabel: 'Five-hour', usedPercent: 82, threshold: 80 }),
    '[Switchboard] Work (Claude Code) reached 82% of its five-hour limit (threshold: 80%).');
  assert.equal(formatNotificationText({ kind: 'switch', provider: 'codex', reason: 'x' }), '[Switchboard] Switched new Codex terminals: x.');
});

/**
 * Where a tool's id may still be written into text: places that build a key or an element
 * id, an id nobody has a name for, and values the window rewords before it shows them. Any
 * other `${x.provider}`, `${harness}` or `${vendor}` in a scanned file fails, so a notice or
 * a page that prints "claude" where "Claude Code" belongs is caught.
 */
const ID_SPOTS = [
  ['core/account-cards.js', '${account.provider}-default', 'the short name used in commands, compared, never shown'],
  ['src/main.js', 'unknown tool: ${provider}', 'an id no tool has: there is no name to give'],
  ["src/main.js", "${account?.provider ?? ''}:${path.resolve", 'a lookup key'],
  ['src/ui/shell.js', '${q.vendor} usage', "the maker's name the reading carries (Anthropic), not an id"],
  ['src/ui/accounts.js', 'candidate-${c.provider}', 'an element id'],
  ['core/accounts.js', 'unknown provider: ${provider}', 'an id no tool has, reached only from the command line'],
  ['core/accounts.js', '${provider}-${slug(label)}', 'a new account id'],
  ['core/config.js', 'does not know: ${provider}', 'an id no tool has: there is no name to give'],
  ['core/config.js', '${provider}:${path.win32', 'a lookup key'],
  ['core/config.js', 'activeAccounts.${provider}', 'the field in the file that is wrong'],
  ['core/gateway.js', 'No ready metered ${vendor} lane', 'a record value Recent activity rewords'],
  ['core/gateway.js', 'No metered ${vendor} lane with', "an answer to the other place's program"],
  ['core/gateway.js', 'Upstream ${vendor} request failed', "an answer to the other place's program"],
  ['core/lane-admin.js', '${provider} accounts cannot go', 'an id no tool has: there is no name to give'],
  ['core/quota-cache.js', '${provider}:${path.resolve', 'a cache key'],
  ['core/t3env.js', '${x.provider}:${x.account}', 'a lookup key'],
];

/**
 * Whether a line writes a tool id into text: a `${...}` that holds the word provider, harness
 * or vendor and does not look the name up inside the same braces. `${x.provider || 'AI'}`
 * counts, which the first form of this check missed; `${toolName(x.provider)}` and
 * `${provider.name}` do not.
 */
function showsToolId(line) {
  const NAME_LOOKUP = /toolName\(|toolNames\?*\.?\[|PROVIDERS\[|\.(name|note)\b/;
  return [...line.matchAll(/\$\{([^}]*)\}/g)].some(([, inner]) => /\b(provider|harness|vendor)\b/.test(inner) && !NAME_LOOKUP.test(inner));
}

test('the tool id check sees an id behind a fallback, and lets a looked-up name through', () => {
  for (const line of ['`Switched new ${event.provider} terminals`', "`no ${event.provider || 'AI'} account has room`", "`${x.vendor ?? ''} usage`", '`${harness} is not installed`']) {
    assert.ok(showsToolId(line), line);
  }
  for (const line of ['`Switched new ${toolName(event.provider)} terminals`', "`no ${event.provider ? toolName(event.provider) : 'AI'} account`", '`${provider.name}:`', '`${PROVIDERS[provider].name} accounts`', '`${state.toolNames?.[a.provider] ?? a.provider}`', '`${account.label} is signed in`']) {
    assert.ok(!showsToolId(line), line);
  }
});

test('a tool is named in text a person reads, never shown by its id', () => {
  const found = [];
  for (const rel of SCANNED) {
    read(rel).split('\n').forEach((line, i) => {
      if (!showsToolId(line) || /console\.(log|info|warn|error|debug)\(/.test(line)) return;
      if (ID_SPOTS.some(([file, snippet]) => file === rel && line.includes(snippet))) return;
      found.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  assert.deepEqual(found, [], `name the tool (toolName in core/providers.js), or add the place to ID_SPOTS with the reason:\n${found.join('\n')}`);
  for (const [file, snippet] of ID_SPOTS) assert.ok(read(file).includes(snippet), `${file} still has ${snippet}`);
});

test('the names the page shows for tools, makers and Who may connect come from core', () => {
  const html = pageText('window');
  // The page keeps no list of its own: no maker table, no scope words, no tool names by id.
  assert.doesNotMatch(html, /VENDOR_NAMES|'Only this computer'|'This computer and WSL'|vendor === 'claude' \? 'Claude Code'/);
  const main = read('src/main.js');
  assert.match(main, /scopeWords: LENDING_SCOPE_WORDS/);
  assert.match(main, /toolNames: toolNames\(\),\n\s+vendorNames: VENDOR_NAMES,/);
  assert.match(main, /\.\.\.gatewayRecordFacts\(ev\)/);
  // The page's helpers word what core sends.
  const scope = new Function(`${lift('gatewayScopeLabel')}\nreturn gatewayScopeLabel;`)();
  const words = { localhost: 'Only this computer', 'localhost-wsl': 'This computer and WSL', lan: 'This computer, WSL and my network' };
  assert.equal(scope('lan', words), words.lan);
  assert.equal(scope('nonsense', words), words['localhost-wsl'], 'a value core does not word reads as the default choice');
  assert.equal(scope('constructor', words), words['localhost-wsl']);
  // A Switching list row names its tool and maker from core's lists (switchingListView), and
  // leaves out a maker that has no name rather than showing its id.
  const row = (harness, provider, names) => switchingListView({ settings: { lanes: [{ id: 'l', harness, provider, accountId: 'a', billing: 'subscription' }] }, accounts: [{ id: 'a', provider: harness, label: 'A' }], toolNames: names, vendorNames: { anthropic: 'Anthropic' }, identityOf: () => null }).rows[0].tool;
  assert.equal(row('claude', 'anthropic', { claude: 'Claude Code' }), 'Claude Code (Anthropic) · Subscription');
  assert.equal(row('qwen', 'qwen', { qwen: 'Qwen Code' }), 'Qwen Code · Subscription', 'a maker with no name is left out, not shown as its id');
  // The watch's three choices are quoted in the Switching list's rule line; they must be core's words.
  const auto = trayModel({ providers: [], accounts: [], watchMode: 'auto' }).find((r) => r.modes)?.modes.find((m) => m.id === 'auto').label;
  assert.equal(auto, 'Switch automatically');
  const rule = switchingListView({ settings: { lanes: [{ id: 'l', harness: 'claude', provider: 'anthropic', accountId: 'a' }], quotaWatch: 'auto' }, identityOf: () => null }).rule.parts.map((p) => p.text).join('');
  assert.ok(rule.startsWith(`When an account runs out is set to ${auto}: the account`), 'the switching list sentences name the choice by its own words');
  const off = trayModel({ providers: [], accounts: [], watchMode: 'off' }).find((r) => r.modes)?.modes.find((m) => m.id === 'off').label;
  assert.ok(read('src/ui/usage-monitor.html').includes(`?? '${off}'`), 'the Usage Monitor falls back to the same words');
});

test('drawn text leaves out hover text, hints and a named text that nothing draws', () => {
  const drawn = (script) => visibleText(`<p title="Hover words in markup">Words between tags</p><script>${script}</script>`, { html: true, drawnOnly: true }).map((t) => t.text);
  assert.deepEqual(drawn(''), ['Words between tags'], 'a title attribute is hover text');
  assert.deepEqual(drawn("const NOTE = 'A named text that is drawn';\nel('p', 'panelnote', NOTE);"), ['Words between tags', 'A named text that is drawn']);
  assert.deepEqual(drawn("const NOTE = 'A named text nothing uses';"), ['Words between tags'], 'written down but never drawn');
  assert.deepEqual(drawn("const NOTE = 'A named text used as a hover';\ncard.title = NOTE;\nel('b', { title: NOTE });"), ['Words between tags'], 'used only as hover text');
  assert.deepEqual(
    drawn("card.title = 'Assigned as a hover';\nel('i', { title: 'A hover by key', 'aria-label': 'A label for a screen reader', placeholder: 'A hint in a box' }, 'A child that is drawn');\nbox.setAttribute('title', 'A hover by attribute');"),
    ['Words between tags', 'A child that is drawn'],
  );
  assert.deepEqual(drawn("const o = { subtitle: 'A subtitle is drawn text' };"), ['Words between tags', 'A subtitle is drawn text'], 'a key that only ends in title is not a hover');
  // Without the option all of it is readable text, which is what the word check wants.
  assert.equal(visibleText('<p title="Hover words in markup">Words between tags</p>').length, 2);
});

test('no page helper is left defined with nothing calling it, so dead code cannot keep a one line in plain sight', () => {
  // The check below reads the page as text, so a retired helper left defined would keep its
  // sentence "drawn" after nothing draws it any more. A helper nothing calls is commented
  // out instead, the project's undo path, which the check skips. These three were already
  // uncalled before the window redesign and belong to pages it has not rebuilt yet.
  const OLDER = ['barClass', 'mcpChip', 'customizationClientChip'];
  const page = pageWithoutComments(pageText('window'));
  const names = [...page.matchAll(/^(?:async function|function|const|let) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  assert.ok(names.length > 200, `read the helpers (${names.length})`);
  // A name used anywhere but its own definition, a spread such as `...name(` included.
  const uncalled = names.filter((n) => (page.match(new RegExp(`(?<![\\w$])${n.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) ?? []).length < 2);
  assert.deepEqual(uncalled.filter((n) => !OLDER.includes(n)), [], 'helpers nothing calls');
});

/**
 * The texts the window folds under How this works: every explanation given to noteFold or
 * cardNote that is longer than the fold's threshold (NOTE_FOLD_AT). Each argument is worked
 * out from the page itself (a named text, esc of one, a quoted text, or a page function that
 * builds one), so a new fold is read without being listed here.
 */
function foldedTexts(page) {
  const top = (name) => {
    const lines = page.split('\n');
    const at = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`));
    if (at < 0) return null;
    if (lines[at].startsWith('const ')) return lines[at];
    const end = lines.findIndex((l, i) => i > at && l === '}');
    return lines.slice(at, end + 1).join('\n');
  };
  const limit = Number(top('NOTE_FOLD_AT').match(/= (\d+);/)[1]);
  /** The arguments of one call, split at its top-level commas. */
  const argsAt = (from) => {
    const parts = [];
    let depth = 0;
    let quote = null;
    let cur = '';
    for (let i = from; i < page.length; i += 1) {
      const c = page[i];
      if (quote) {
        cur += c;
        if (c === '\\') { cur += page[i + 1]; i += 1; } else if (c === quote) quote = null;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; continue; }
      if (c === '(' || c === '{' || c === '[') depth += 1;
      if (c === ')' || c === '}' || c === ']') {
        if (depth === 0) { parts.push(cur.trim()); return parts; }
        depth -= 1;
      }
      if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    return parts;
  };
  const texts = [];
  for (const [call, index] of [['noteFold', 0], ['cardNote', 2]]) {
    for (const m of page.matchAll(new RegExp(`(?<![\\w.])${call}\\(`, 'g'))) {
      if (/function\s*$/.test(page.slice(Math.max(0, m.index - 12), m.index))) continue;
      const expr = argsAt(m.index + m[0].length)[index];
      if (!expr || expr === 'html') continue;
      const names = [...new Set(expr.match(/\b[A-Za-z_]\w*\b/g) ?? [])].filter((n) => n !== 'esc' && top(n));
      const values = [];
      for (const arg of [true, false]) {
        // A page function that builds the text is run both ways round on its one argument
        // (toolsInstallNote, with and without the arrow it names).
        const call = expr.match(/^([A-Za-z_]\w*)\(([\s\S]*)\)$/);
        // const body = call && top(call[1])?.startsWith('function') ? `${call[1]}(__arg)` : expr;
        // A function given words of its own (a quoted sentence or a named text, as
        // commandHtml is) runs on those words as written.
        const ownWords = call && /^(['"`]|[A-Z_][A-Z0-9_]*$)/.test(call[2].trim());
        const body = call && !ownWords && top(call[1])?.startsWith('function') ? `${call[1]}(__arg)` : expr;
        const run = new Function('esc', '__arg', `${names.map(top).join('\n')}\nreturn (${body});`);
        values.push(String(run((t) => t, arg)));
      }
      for (const v of new Set(values)) if (v.length > limit) texts.push(v.replace(/&#8599;/g, '\u2197'));
    }
  }
  return texts;
}

test('every one line in the words reference is in plain sight in the window, or says why not yet', () => {
  // The reference promises the line the window shows under each name; this keeps that true.
  // Only drawn text counts: a one line is never only hover text, and a line kept as a named
  // text that nothing draws is not shown either.
  // The pages are read with their comments taken out, so a line kept only in commented-out
  // code is not shown. The Switching list's words are core's (switchingListView), which the
  // page draws as they come, so they are read from the view itself.
  const doc = read('docs/references/window-words.md');
  const list = switchingListView({ settings: { lanes: [{ id: 'l', harness: 'claude', provider: 'anthropic', accountId: 'a' }], quotaWatch: 'auto' }, identityOf: () => null });
  const fromCore = [list.lead, list.foot, list.rule.parts.map((p) => p.text).join(''), switchingListView({ settings: { lanes: [] } }).intro];
  const shown = [pageText('window'), read('src/ui/usage-monitor.html')]
    .flatMap((src) => visibleText(pageWithoutComments(src), { html: true, drawnOnly: true }).map((t) => t.text.toLowerCase()))
    .concat(fromCore.map((t) => t.toLowerCase()))
    .join('\n');
  const rows = doc.split('\n').filter((l) => /^\| /.test(l) && !/^\| (Thing|---)/.test(l)).map((l) => l.split(' | '));
  assert.ok(rows.length >= 40, `read the tables (${rows.length} rows)`);
  // A long explanation folds under How this works (noteFold, cardNote), which is not plain
  // sight: a one line found only inside a folded text counts as not shown, so folding one
  // later fails here instead of passing because its words are still in the page.
  const folded = foldedTexts(pageWithoutComments(pageText('window'))).map((t) => t.toLowerCase().replace(/\s+/g, ' '));
  assert.ok(folded.length >= 4, `read the folded explanations (${folded.length})`);
  const outsideFolds = folded.reduce((text, f) => text.split(f).join('\u0000'), shown);
  const missing = [];
  let later = 0;
  for (const cells of rows) {
    const line = cells[2]?.trim() ?? '';
    if (/^Not shown/.test(line)) { later += 1; continue; }
    const wanted = line.toLowerCase().replace(/\.$/, '');
    if (!shown.includes(wanted)) missing.push(`${cells[0].replace(/^\| /, '')}: "${line}"`);
    else if (!outsideFolds.includes(wanted)) missing.push(`${cells[0].replace(/^\| /, '')} (only inside a fold): "${line}"`);
  }
  assert.deepEqual(missing, [], `one lines the window does not show:\n${missing.join('\n')}`);
  // assert.ok(later <= 8, 'only the rows whose page is still to be rebuilt are marked not shown yet');
  // Nine once the Accounts work and the Other places work met: seven rows the Accounts work says
  // why it never shows, and the two Other places rows whose words change with the state. Each
  // says why; a new one still has to raise this on purpose.
  assert.ok(later <= 9, 'only the rows whose page is still to be rebuilt are marked not shown yet');
  assert.ok(shown.includes('a tool is an ai coding program on this computer, such as claude code or codex'), 'the one line for tool, under Command-line tools');
});
