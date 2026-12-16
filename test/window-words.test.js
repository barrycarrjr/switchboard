import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { visibleText } from '../test-support/visible-text.js';
import { trayModel, trayTooltip, trayFlyoutModel } from '../core/tray.js';
import { followsLanesNote } from '../core/lanes.js';
import { lendableClaudeAccounts } from '../core/t3env.js';

/**
 * One plain name for each thing, everywhere a person reads it (docs/references/window-words.md).
 * The window, the Usage Monitor and the tray menu once called the same thing by up to four
 * names, and a retired word slides back in with the next copy change unless something
 * fails. This reads only the text a person sees: words between tags, the title, placeholder,
 * aria-label and alt attributes, and string literals that read like words. Ids, classes,
 * function names, bridge methods and settings keys keep their old words on purpose, because
 * the command line and the settings file still use them.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Each retired word, and the name that replaced it. Case matters only where it says so. */
const RETIRED = [
  [/\blanes?\b/i, 'switching list, or a row of it'],
  [/\bfailover\b/i, 'switching list'],
  [/\bgateway\b/i, 'Other places, lending'],
  [/\bbroker\b/i, 'lending'],
  [/\bhub\b/i, 'address'],
  [/\bclient keys?\b|\bsecret key\b|key hint|\bissued\b/i, 'access key'],
  [/quick-connect/i, 'How to connect'],
  [/\brevoked?\b/i, 'Cancel key'],
  [/allowed scope|\bscope\b/i, 'Who may connect'],
  [/\blocalhost\b/i, 'Only this computer'],
  [/\bLAN\b/, 'my network'],
  [/\bStopped\b|\bListening\b/, 'Lending is off, Lending is on'],
  // "switchboard-lease" is the new name of the command, so only the bare word is retired.
  [/(?<!switchboard-)\bleas(e|ed|es|ing)\b/i, 'lend, lent, Lent Work'],
  [/\bpool\b/i, 'switching list'],
  [/get new token|\bmint(ed|ing)?\b|lane token/i, 'Approval (setup token), Approve, Approve again'],
  [/\bwrappers?\b|binary path/i, 'the switchboard-lease command'],
  [/live feed|routed target/i, 'Recent activity'],
  [/\bproviders?\b/i, 'tool, or AI service'],
  [/\bclients?\b(?!-)/i, 'tool'],
  [/\bharness(es)?\b/i, 'tool'],
  [/\bvia\b/i, 'through'],
  [/tools & apps|apps & bridges|\bbridges?\b/i, 'Tools, Background programs'],
  [/more actions/i, 'More'],
  [/watched process|background process(es)?\b/i, 'background program'],
  [/customizations?/i, 'Add-ons'],
  [/global rules|rules from one source|instruction files?/i, 'Shared rules'],
  [/slash commands?|\bslug\b/i, 'Skills, Short name'],
  [/marketplace|mcp catalog/i, 'Browse'],
  [/\bautomations?\b/i, 'Scheduled prompts'],
  [/\bdoctor\b/i, 'health checks'],
  [/health & settings/i, 'Health, Settings'],
  [/\bWatch:/, 'When an account runs out'],
  [/\bCURRENT\b/, 'NEW TERMINALS'],
  [/new sessions|switch to this|make default|active account|\bthe default\b/i, 'New terminals use, Use for new terminals'],
  [/\bsessions?\b/i, 'new terminals, five-hour limit'],
  [/\bquota\b|\bOUT OF QUOTA\b|\bNEARLY OUT\b|nearly out\b|\ballowance\b/i, 'usage limit, LIMIT REACHED, NEARLY AT LIMIT'],
  [/\bmetered\b|\bbudget\b/i, 'Pay per use (API key), Spending limit'],
  [/flyout|usage panel|tray panel/i, 'Usage Monitor'],
  [/\bregistrations?\b|config[- ]folder|\bprofiles?\b/i, 'account'],
  [/\bunregister(ed)?\b|\bforget\b|stop offering|stop watching|remove launcher|clear registration/i, 'Remove'],
  [/re-?authenticate/i, 'Sign in again'],
  [/expand all|compact all/i, 'Show details, Hide details'],
  [/notification hooks?|command hook|save hooks/i, 'Alerts'],
  [/\b5h\b|\bwk\b/, 'five-hour, week'],
];

/**
 * Every file whose text reaches a person through the window, the Usage Monitor, the tray
 * or a notice, and how it gets there. The whole file is read, so a new sentence anywhere in
 * it is checked without anyone remembering to add it here.
 */
const SCANNED = [
  ['src/ui/index.html', 'the window'],
  ['src/ui/usage-monitor.html', 'the Usage Monitor'],
  ['core/tray.js', 'the tray menu, its hover text and the Usage Monitor model'],
  ['src/main.js', 'notices, dialog boxes, and the error text the window shows as a toast'],
  ['core/doctor.js', 'Health, Checks (shared with switchboard doctor)'],
  ['core/watch.js', 'the notices when an account runs out (shared with switchboard watch)'],
  ['core/fixes.js', 'the toast after a fix on Health, Checks'],
  ['core/hooks.js', 'Settings, Alerts, and the Slack text they send'],
  ['core/quota.js', 'the label on every meter'],
  ['core/attention.js', 'the Health dot'],
  ['core/provider-status.js', 'Health, Service status'],
];

/**
 * The places an old word is still the right one, each with its reason. `text` allows one
 * exact string; `strip` takes a phrase out of every string of that file before it is read.
 * Everything else is a failure.
 */
const ALLOWED = [
  // The one line that tells a person the command line's word for a switching list row.
  { file: 'src/ui/index.html', text: 'The command line calls each row a lane (switchboard lanes).' },
  // The compact hover text has about 127 characters for every account, so it keeps the
  // short forms; the menu and the Usage Monitor spell them out.
  { file: 'core/tray.js', text: 'wk out' },
  // Windows says an environment variable is set at machine or user scope. That scope is
  // Windows' own word, not "who may connect".
  { file: 'core/doctor.js', strip: /(\bmachine|\buser|…) scope\b/gi },
];

/** A command written for a person to type keeps the command line's words: (switchboard lanes). */
const withoutCommands = (text) => text.replace(/\(switchboard [^)]*\)|switchboard (lanes|lane-token|gateway)\b[^.,;)]*/g, '');

/** Lines written to the log file go to a developer reading a log, never to the person. */
const withoutLogLines = (src) => src.replace(/console\.(log|info|warn|error|debug)\([^\n]*/g, (m) => ' '.repeat(m.length));

function retiredIn(text) {
  const words = withoutCommands(text);
  return RETIRED.filter(([re]) => re.test(words)).map(([, now]) => now);
}

function offences(rel) {
  const found = [];
  const strips = ALLOWED.filter((a) => a.file === rel && a.strip).map((a) => a.strip);
  for (const { text, line } of visibleText(withoutLogLines(read(rel)), { html: rel.endsWith('.html') })) {
    if (ALLOWED.some((a) => a.file === rel && a.text === text)) continue;
    const kept = strips.reduce((t, re) => t.replace(re, ''), text);
    for (const now of retiredIn(kept)) found.push(`${rel}:${line}: "${text.slice(0, 120)}" (use: ${now})`);
  }
  return found;
}

for (const [rel, where] of SCANNED) {
  test(`no retired word in ${rel} (${where})`, () => {
    const found = offences(rel);
    assert.deepEqual(found, [], `retired words in visible text:\n${found.join('\n')}`);
  });
}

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
  `${['GATEWAY_REFUSALS', 'GATEWAY_ASKED', 'GATEWAY_REPORTS', 'gatewayEventView'].map(lift).join('\n')}\nreturn gatewayEventView;`,
)();

/**
 * What the lending server records, as it records it. Older records stay in the list after
 * an update, which is why their words are built when the row is drawn.
 */
const KEY = { keyLabel: 'WSL Ubuntu', remoteAddress: '172.20.0.5', scope: 'wsl', method: 'POST' };
const EVENTS = [
  { ...KEY, path: '/v1/lease', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Leased (lane-1)' },
  { ...KEY, path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-healthy-lane' },
  { ...KEY, path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'needs-setup-token' },
  { ...KEY, path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-matching-lanes' },
  { ...KEY, path: '/v1/lease', vendor: 'claude', status: 503, outcome: 'no-lanes-configured' },
  { ...KEY, keyLabel: 'unverified', path: '/v1/lease', status: 401, outcome: 'invalid-key' },
  { ...KEY, keyLabel: 'unverified', path: '/v1/lease', status: 401, outcome: 'missing-key' },
  { ...KEY, path: '/v1/lease', status: 403, outcome: 'ip-outside-gateway-scope', scope: 'lan' },
  { ...KEY, path: '/v1/lease', status: 403, outcome: 'ip-outside-key-scope', scope: null, remoteAddress: '8.8.8.8' },
  { ...KEY, keyLabel: 'browser-rejected', path: '/v1/lease', status: 403, outcome: 'Browser Origin blocked' },
  { ...KEY, path: '/v1/nowhere', status: 404, outcome: 'Unsupported route' },
  { ...KEY, method: 'GET', path: '/v1/switchboard/status', vendor: 'status', accountLabel: 'Gateway Status', status: 200, outcome: '200 OK' },
  { ...KEY, path: '/v1/lease/report', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Report: ok' },
  { ...KEY, path: '/v1/lease/report', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Report: exhausted (cooldown)', failoverFromLabel: 'Work' },
  { ...KEY, path: '/v1/lease/report', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'Report: auth-failed (token-marked-dead)' },
  { ...KEY, method: 'GET', path: '/v0/management/auth-files', status: 200, outcome: 'T3 Hub (2 accounts)' },
  { ...KEY, path: '/v0/management/api-call', vendor: 'claude', accountLabel: 'Work', status: 200, outcome: 'T3 Hub quota (Work)' },
  { ...KEY, path: '/v1/messages', vendor: 'claude', status: 400, outcome: 'Use /v1/lease for subscription lanes' },
  { ...KEY, path: '/v1/messages', vendor: 'claude', status: 503, outcome: 'No ready metered claude lane' },
  { ...KEY, path: '/v1/responses', vendor: 'codex', accountLabel: 'Team API', status: 502, outcome: 'Upstream error' },
  { ...KEY, path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 200, outcome: 'Failover (Work -> Main)', failoverFromLabel: 'Work' },
  { ...KEY, path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 200, outcome: '200 OK' },
  { ...KEY, path: '/v1/messages', vendor: 'claude', accountLabel: 'Main', status: 429, outcome: '429 Upstream' },
  { scope: 'localhost', remoteAddress: '127.0.0.1', keyLabel: 'This PC', method: 'GET', path: '/v1/info', status: 200, outcome: '200 OK' },
];

test('Recent activity reads in plain words, built from each record when it is drawn', () => {
  const views = EVENTS.map(liftGatewayEventView());
  assert.deepEqual(views[0], { from: 'WSL Ubuntu', place: 'WSL', asked: 'An account', tool: 'Claude Code', lent: 'Work', result: 'Lent Work' });
  assert.equal(views[1].result, 'Nothing ready to lend');
  assert.equal(views[5].result, 'Refused: wrong access key');
  assert.equal(views[5].from, 'No valid key');
  assert.equal(views[7].place, 'My network');
  assert.equal(views[8].place, 'Somewhere else');
  assert.equal(views[11].lent, '', 'a status request lends nothing');
  assert.equal(views[13].result, 'Reached its limit; Work is skipped for now');
  assert.equal(views[20].result, 'Moved from Work to Main');
  assert.equal(views[23].place, 'This computer');
  const found = [];
  views.forEach((v, i) => {
    for (const [field, text] of Object.entries(v)) {
      for (const now of retiredIn(text)) found.push(`${EVENTS[i].outcome} ${field}: "${text}" (use: ${now})`);
    }
  });
  assert.deepEqual(found, [], found.join('\n'));
  assert.equal(EVENTS[0].outcome, 'Leased (lane-1)', 'the record itself is left as it was');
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
