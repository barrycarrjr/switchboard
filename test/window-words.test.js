import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { visibleText } from '../test-support/visible-text.js';
import { trayModel, trayTooltip, trayFlyoutModel } from '../core/tray.js';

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
  [/\bclient keys?\b|\bsecret key\b/i, 'access key'],
  [/quick-connect/i, 'How to connect'],
  [/\brevoked?\b/i, 'Cancel key'],
  [/allowed scope|\bscope\b/i, 'Who may connect'],
  [/get new token|\bmint(ed|ing)?\b|lane token/i, 'Approval (setup token), Approve, Approve again'],
  [/\bproviders?\b/i, 'tool, or AI service'],
  [/\bclients?\b(?!-)/i, 'tool'],
  [/customizations?/i, 'Add-ons'],
  [/global rules/i, 'Shared rules'],
  [/marketplace|mcp catalog/i, 'Browse'],
  [/\bdoctor\b/i, 'health checks'],
  [/\bCURRENT\b/, 'NEW TERMINALS'],
  [/new sessions|switch to this|make default/i, 'New terminals use, Use for new terminals'],
  [/\bsessions?\b/i, 'new terminals, five-hour limit'],
  [/\bquota\b|\bOUT OF QUOTA\b|\bNEARLY OUT\b|nearly out\b|\ballowance\b/i, 'usage limit, LIMIT REACHED, NEARLY AT LIMIT'],
  [/\bmetered\b|\bbudget\b/i, 'Pay per use (API key), Spending limit'],
  [/flyout|usage panel|tray panel/i, 'Usage Monitor'],
  [/\bunregister(ed)?\b|\bforget\b|stop offering|stop watching|remove launcher|clear registration/i, 'Remove'],
  [/re-?authenticate/i, 'Sign in again'],
  [/expand all|compact all/i, 'Show details, Hide details'],
  [/notification hooks?|command hook|save hooks/i, 'Alerts'],
  [/\b5h\b|\bwk\b/, 'five-hour, week'],
];

/**
 * The places an old word is still the right one, each with its reason. Everything else
 * is a failure.
 */
const ALLOWED = [
  // The one line that tells a person the command line's word for a switching list row.
  { file: 'src/ui/index.html', text: 'The command line calls each row a lane (switchboard lanes).' },
  // The compact hover text has about 127 characters for every account, so it keeps the
  // short forms; the menu and the Usage Monitor spell them out.
  { file: 'core/tray.js', text: 'wk out' },
];

/** A command written for a person to type keeps the command line's words: (switchboard lanes). */
const withoutCommands = (text) => text.replace(/\(switchboard [^)]*\)|switchboard (lanes|lane-token|gateway)\b[^.,;)]*/g, '');

function offences(rel) {
  const found = [];
  for (const { text, line } of visibleText(read(rel), { html: rel.endsWith('.html') })) {
    if (ALLOWED.some((a) => a.file === rel && a.text === text)) continue;
    const words = withoutCommands(text);
    for (const [re, now] of RETIRED) {
      if (re.test(words)) found.push(`${rel}:${line}: "${text.slice(0, 120)}" (use: ${now})`);
    }
  }
  return found;
}

test('the window, the Usage Monitor and the tray menu show no retired word', () => {
  const found = ['src/ui/index.html', 'src/ui/usage-monitor.html', 'core/tray.js'].flatMap(offences);
  assert.deepEqual(found, [], `retired words in visible text:\n${found.join('\n')}`);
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

test('the switching list names the command line word once, in small type at its foot', () => {
  const html = read('src/ui/index.html');
  const line = 'The command line calls each row a lane (switchboard lanes).';
  assert.equal(html.split(line).length - 1, 1, 'said exactly once');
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
      if (!/^(id|action|accountId|color|key|provider|harness|kind|type)$/.test(key)) stringsIn(v, out);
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
      for (const [re, now] of RETIRED) {
        if (re.test(withoutCommands(text))) found.push(`${watchMode}: "${text}" (use: ${now})`);
      }
    }
    assert.deepEqual(found, [], found.join('\n'));
  }
});
