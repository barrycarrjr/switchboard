import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';
import { mcpRowState } from '../core/mcp.js';

/**
 * The MCP panel lives in the single-file UI, so there is nothing to import. These tests
 * lift its row and chip builders out of index.html and run them against a DOM small
 * enough to read. What they protect is the promise the panel makes: a row says what the
 * server actually is, and a button is offered only when pressing it can work.
 */
// Read as code, with comments out, so a commented-out line cannot pass (test-support/code-only.js).
const HTML = pageWithoutComments(pageText('window'));

/** Pull one top-level const (single line or block) or function out of the page. */
function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  if (lines[start].startsWith('const ') && lines[start].trimEnd().endsWith(';')) return lines[start];
  const closer = lines[start].startsWith('const ') ? '};' : '}';
  const end = lines.findIndex((l, i) => i > start && l === closer);
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function makeDom() {
  const createElement = (tag) => {
    const node = {
      tag,
      className: '',
      innerHTML: '',
      textContent: '',
      title: '',
      disabled: false,
      attrs: {},
      children: [],
      handlers: {},
      setAttribute: (k, v) => { node.attrs[k] = v; },
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      style: {},
      appendChild: (child) => { node.children.push(child); return child; },
      append: (...kids) => { node.children.push(...kids); },
      replaceChildren: (...kids) => { node.children = kids; },
    };
    return node;
  };
  return { document: { createElement } };
}

function load(names, exports) {
  const { document } = makeDom();
  const src = [lift('el'), lift('esc'), ...names.map(lift), `return { ${exports.join(', ')} };`].join('\n');
  return new Function('document', src)(document);
}

const CLIENTS = [
  { id: 'claude', name: 'Claude Code', canRemove: true },
  { id: 'codex', name: 'Codex', canRemove: true },
];

const rowParts = ['MARK', 'CARD_CHEVRON', 'foldToggle', 'MCP_CHIP', 'mcpStillOn', 'mcpWhyNotAddable', 'mcpRemoveQuestion', 'mcpDisableQuestion', 'mcpClientNames', 'mcpError', 'mcpToggle', 'mcpChip', 'mcpProviderControl', 'mcpToolTicks', 'mcpAddControl', 'mcpWhere', 'mcpDetailsItem', 'mcpActionsLabel', 'mcpRowLevel', 'mcpRow'];
// const loadRow = () => load(rowParts, ['mcpRow', 'mcpChip', 'mcpProviderControl', 'mcpWhyNotAddable', 'mcpToggle', 'mcpClientNames', 'mcpDisableQuestion', 'mcpRemoveQuestion']);
// Core sends every row with its colour (core/mcp.js mcpRowState); the rows here are given it
// the same way, so the page draws what core decided.
const withRow = (server) => (server.row ? server : { ...server, row: mcpRowState(server, CLIENTS.map((c) => c.id)) });
const loadRow = () => {
  const page = load(rowParts, ['mcpRow', 'mcpChip', 'mcpProviderControl', 'mcpWhyNotAddable', 'mcpToggle', 'mcpClientNames', 'mcpDisableQuestion', 'mcpRemoveQuestion']);
  return { ...page, mcpRow: (server, ...rest) => page.mcpRow(withRow(server), ...rest) };
};

/** The words a row shows, buttons included. */
function readRow(row) {
  const text = row.children.map((c) => c.innerHTML || '').join(' ');
  // The row's buttons stand on their own line under its words (mcp-row-actions).
  const acts = row.children.find((c) => c.className === 'mcp-row-actions');
  const buttons = [...row.children, ...(acts?.children ?? [])].filter((c) => c.tag === 'button');
  return { text, buttons, acts };
}

test('a server found in a tool config says what it runs, not "undefined"', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'unifi-home', command: 'D:\\tools\\unifi.exe', addable: false, state: {} }, CLIENTS, () => {});
  const { text } = readRow(row);
  assert.ok(text.includes('unifi-home'), 'the name is shown');
  assert.ok(text.includes('Started by the tool: D:\\tools\\unifi.exe'), 'and the program the tool starts');
  assert.ok(!text.includes('undefined'), 'a missing address is never printed as undefined');
});

test('a remote server shows its address when the catalogue has no description', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'phpstorm', url: 'http://127.0.0.1:64410/stream', addable: false, state: {} }, CLIENTS, () => {});
  assert.ok(readRow(row).text.includes('http://127.0.0.1:64410/stream'));
});

// Once Browse listed MCP servers only on these rows, a row that showed its description in
// place of its address left nothing on screen saying where a tool would connect.
test('a row says what a server is and then where it points', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', description: 'Error tracking', addable: true, state: {} }, CLIENTS, () => {});
  const { text } = readRow(row);
  assert.ok(text.includes('Error tracking &middot; https://mcp.sentry.dev/mcp'), 'the description, then the address');
  const local = readRow(mcpRow({ name: 'workspace', command: 'node', description: 'A local helper', addable: true, state: {} }, CLIENTS, () => {})).text;
  assert.ok(local.includes('A local helper &middot; Started by the tool: node'), 'and for a program the tool starts, the program');
});

test('browse marks a suggestion as suggested, above its own category', () => {
  const { mcpRow } = loadRow();
  const server = { name: 'linear', url: 'https://mcp.linear.app/mcp', description: 'Track issues', category: 'productivity', featured: true, addable: true, state: {} };
  const browse = readRow(mcpRow(server, CLIENTS, () => {}, { showCategory: true })).text;
  assert.ok(browse.includes('suggested'), 'so the order at the top of the list is explained');
  assert.ok(browse.includes('productivity'), 'without losing its real category');

  const active = readRow(mcpRow(server, CLIENTS, () => {})).text;
  assert.ok(!active.includes('suggested'), 'the active list is not a place for advertising');
});

test('a chip is offered for a client that does not have the server yet', () => {
  const { mcpChip } = loadRow();
  const chip = mcpChip({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: {} }, CLIENTS[0], () => {});
  assert.equal(chip.disabled, false);
  assert.ok(chip.innerHTML.includes('Claude Code'));
  assert.equal(chip.title, 'Add sentry to Claude Code');
});

test('a registered chip says it can be clicked to remove', () => {
  const { mcpChip } = loadRow();
  const chip = mcpChip({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready' } }, CLIENTS[0], () => {});
  assert.equal(chip.attrs['aria-pressed'], 'true');
  assert.ok(chip.title.includes('Click to remove.'), 'removing is a click, and the row has to say so');
});

// A button that can only fail is worse than a greyed one. Why each tool cannot take a
// server is worded in core (cannotAddReason, tested in mcp.test.js) and sent with the
// server as `cannot`; the page shows that sentence and keeps no copy of its own.
test('a server Switchboard cannot write is greyed out with the reason core gives', () => {
  const { mcpChip } = loadRow();
  const why = 'unifi-home starts a program with characters Switchboard will not put on a command line, so it has to be set up inside Claude Code.';
  const local = mcpChip({ name: 'unifi-home', command: 'D:\\tools\\unifi.exe & more', addable: false, cannot: { claude: why }, state: {} }, CLIENTS[0], () => {});
  assert.equal(local.disabled, true);
  assert.equal(local.title, why);

  const loopback = mcpChip({ name: 'phpstorm', url: 'http://127.0.0.1:64410/stream', addable: false, cannot: { codex: 'core sentence for Codex' }, state: {} }, CLIENTS[1], () => {});
  assert.equal(loopback.disabled, true);
  assert.equal(loopback.title, 'core sentence for Codex', 'the sentence for that tool, not another');
});

test('a server that cannot work in a client keeps saying so, ahead of anything else', () => {
  const { mcpChip } = loadRow();
  const caveat = 'Only clients Slack has pre-registered can sign in. Others cannot use it at all.';
  const chip = mcpChip({
    name: 'slack',
    url: 'https://mcp.slack.com/mcp',
    only: ['claude'],
    caveat,
    cannot: { codex: caveat },
    addable: true,
    state: {},
  }, CLIENTS[1], () => {});
  assert.equal(chip.disabled, true);
  assert.ok(chip.title.includes('pre-registered'));
});

test('Remove is offered only for a server added by hand', () => {
  const { mcpRow } = loadRow();
  const server = { name: 'my-tracker', url: 'https://mcp.example.com/mcp', addable: true, state: {} };
  const mine = readRow(mcpRow(server, CLIENTS, () => {}, { forgettable: true }));
  assert.ok(mine.buttons.some((b) => b.innerHTML === 'Remove'));

  const theirs = readRow(mcpRow(server, CLIENTS, () => {}));
  assert.ok(!theirs.buttons.some((b) => b.innerHTML === 'Remove'), 'nothing to remove for a catalogue entry');
});

test('an MCP row\'s buttons stand on a line of their own under its words, so the words have the row\'s whole width', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, cannot: {}, state: { claude: 'off', codex: 'off' } }, CLIENTS, () => {}, { forgettable: true });
  assert.deepEqual(row.children.map((c) => c.className), ['hi', 'hm', 'mcp-row-actions'], 'the mark, the words, then the buttons, last');
  const { acts } = readRow(row);
  assert.deepEqual(acts.children.map((c) => c.className), ['mcp-add', 'btn ghost danger']);
  const css = pageText('window');
  assert.match(css, /\n  \.hc > \.mcp-row-actions\{flex:1 1 100%;/, 'a whole line of the row');
});

// Removing a server that Switchboard could not have added is a one-way door: it has no
// address to register, so it exists only because the client itself was set up with it.
test('removing a server that cannot be put back says so', () => {
  const { mcpRemoveQuestion } = load([...rowParts, 'mcpRemoveQuestion'], ['mcpRemoveQuestion']);
  const oneWay = mcpRemoveQuestion({ name: 'unifi-home', command: 'D:\\tools\\unifi.exe', addable: false }, CLIENTS[0]);
  assert.ok(oneWay.includes('Remove "unifi-home" from Claude Code?'));
  assert.ok(oneWay.includes('cannot put it back'), 'the part that stops a click being regretted');

  const ordinary = mcpRemoveQuestion({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true }, CLIENTS[0]);
  assert.equal(ordinary, 'Remove "sentry" from Claude Code?', 'nothing extra when it can simply be added again');

  const routed = mcpRemoveQuestion({ name: 'slack', url: 'https://mcp.slack.com/mcp', addable: true, hubRouted: true }, CLIENTS[1]);
  assert.ok(routed.includes('Remove "slack" from Codex?'));
  assert.ok(routed.includes('reaches it through Switchboard'));
});

// ---- Switching a whole server off from its mark ----
//
// Unchecking client by client is a click each, and for a server the client starts itself
// there is nothing to uncheck at all: those buttons are greyed because Switchboard could
// never put such a server back. The mark at the left of the row is the switch for the
// whole server, and it is only a switch where pressing it can do something.

test('the mark on an active row is a switch, and says which way it is set', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'MCP_DOCKER', command: 'docker', addable: false, state: { claude: 'on' } }, CLIENTS, () => {}, { togglable: true });
  const mark = row.children[0];
  assert.equal(mark.tag, 'input', 'the window\'s on/off switch, not the round mark a state is drawn with');
  assert.equal(mark.className, 'sw');
  assert.equal(mark.attrs.role, 'switch');
  assert.equal(mark.checked, true);
  assert.ok(mark.title.includes('off in every tool'), 'so a click is not a surprise');
});

test('a switched-off row can be switched back on, and says where it will go', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({
    name: 'MCP_DOCKER',
    command: 'docker',
    disabled: true,
    disabledClients: ['claude', 'codex'],
    addable: false,
    state: {},
  }, CLIENTS, () => {}, { togglable: true });
  const mark = row.children[0];
  assert.equal(mark.tag, 'input');
  assert.equal(mark.checked, false);
  assert.ok(mark.title.includes('back on'));
  assert.ok(row.className.includes('off'), 'and it does not look like a running server');
  const text = row.children.map((c) => c.innerHTML || '').join(' ');
  assert.ok(text.includes('Switched off'), 'an off row must not read as one that was never switched on');
  assert.ok(text.includes('Claude Code and Codex'), 'named by the buttons they are on');
});

// Switched off here, then put back into a client by some other route. Greyed out, the row
// would say the server is quiet while a client is still loading it.
test('a row switched off here but still on in a client says so instead of looking off', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({
    name: 'home-assistant',
    command: 'uvx',
    disabled: true,
    disabledClients: ['claude'],
    addable: true,
    state: { claude: 'on-despite-disabled', codex: 'off' },
  }, CLIENTS, () => {}, { togglable: true });
  assert.ok(!row.className.includes('off'), 'it is not shown as a quiet server');
  assert.ok(row.className.includes('warn'));
  const text = row.children.map((c) => c.innerHTML || '').join(' ');
  assert.ok(text.includes('Switched off here, but still on in Claude Code'), 'naming the client that still has it');
  const mark = row.children[0];
  assert.equal(mark.tag, 'input');
  assert.ok(mark.title.includes('back on in every tool'), 'and the mark says what pressing it will do');
});

test('the mark stays a plain mark where there is nothing to switch', () => {
  const { mcpRow } = loadRow();
  const browse = mcpRow({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready' } }, CLIENTS, () => {});
  assert.equal(browse.children[0].tag, 'div', 'the browse list switches nothing off');

  const unused = mcpRow({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: {} }, CLIENTS, () => {}, { togglable: true });
  assert.equal(unused.children[0].tag, 'div', 'a server no client has is already off');
});

test('the question before switching off says it can be switched back on', () => {
  const { mcpDisableQuestion } = loadRow();
  const asked = mcpDisableQuestion({ name: 'MCP_DOCKER' });
  assert.ok(asked.includes('Switch "MCP_DOCKER" off in every tool?'));
  assert.ok(asked.includes('switched back on'), 'the part that makes it a decision rather than a gamble');
});

test('client ids are reported as the names on their buttons', () => {
  const { mcpClientNames } = loadRow();
  assert.equal(mcpClientNames(['claude'], CLIENTS), 'Claude Code');
  assert.equal(mcpClientNames(['claude', 'codex'], CLIENTS), 'Claude Code and Codex');
  assert.equal(mcpClientNames([], CLIENTS), '');
  assert.equal(mcpClientNames(['junie'], CLIENTS), 'junie', 'a client that is not here is still named, not dropped');
});

test('the add form sends an https address as a remote server and anything else as a local command', () => {
  const mcpAddPayload = new Function(`${lift('mcpAddPayload')}\nreturn mcpAddPayload;`)();
  assert.deepEqual(mcpAddPayload(' tracker ', ' https://mcp.example.com/mcp ', ''), { name: 'tracker', url: 'https://mcp.example.com/mcp', label: 'tracker' });
  assert.deepEqual(mcpAddPayload('workspace', 'node', '  server.mjs   --port 3000 '), { name: 'workspace', command: 'node', args: ['server.mjs', '--port', '3000'], label: 'workspace' });
  assert.deepEqual(mcpAddPayload('bare', 'node', ''), { name: 'bare', command: 'node', args: [], label: 'bare' });
  assert.deepEqual(mcpAddPayload('empty', '', ''), { name: 'empty', url: '', label: 'empty' }, 'nothing typed is reported as a missing address');
});

test('an MCP server row counts what it lets a tool do as actions', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'home-assistant', url: 'https://ha.example.com/api/mcp', toolCount: 72, addable: true, state: { claude: 'ready' } }, CLIENTS, () => {});
  assert.ok(readRow(row).text.includes('72 actions'), 'tool already means an AI program on this computer');
  assert.ok(!readRow(row).text.includes('72 tools'));
});

test('customizationSkillRow and customizationMarketplaceRow render compact provider popover and rich marketplace cards', () => {
  const custParts = [...rowParts, 'toolAccountsSuffix', 'customizationClientChip', 'customizationProviderControl', 'customizationSkillRow', 'marketplaceSourceLabel', 'customizationMarketplaceRow'];
  const { customizationSkillRow, customizationMarketplaceRow } = load(custParts, ['customizationSkillRow', 'customizationMarketplaceRow']);
  const dynClients = [
    { id: 'claude', name: 'Claude Code', accountCount: 2 },
    { id: 'grok', name: 'Grok CLI', accountCount: 1 },
  ];
  const skillRow = customizationSkillRow(
    { name: 'frontend-design', title: 'Frontend Design', description: 'UI polish', state: { claude: 'on', grok: 'off' } },
    dynClients,
    () => {},
  );
  const skillOut = readRow(skillRow);
  assert.ok(skillOut.text.includes('/frontend-design'));
  const targetsWrap = skillRow.children[2];
  assert.equal(targetsWrap.className, 'cust-targets');
  assert.ok(targetsWrap.children[0].innerHTML.includes('Claude Code (2 accounts)'), 'the account count reads as words, not a star');
  assert.ok(!targetsWrap.children[0].innerHTML.includes('*2'));
  const popWrap = targetsWrap.children[1];
  assert.ok(popWrap.children[0].innerHTML.includes('On in 1 of 2 tools'));

  const mktCard = customizationMarketplaceRow({
    name: 'chrome-devtools-plugin',
    title: 'Chrome DevTools',
    kind: 'plugin',
    featured: true,
    sources: ['google', 'anthropic'],
    category: 'browser',
    description: 'Live Chrome inspection.',
  }, () => {});
  assert.ok(mktCard.className.includes('mkt-card'));
  const foot = mktCard.children[mktCard.children.length - 1];
  assert.equal(foot.children[0].innerHTML, 'Install');
  assert.equal(foot.children[0].className, 'btn', 'repeated on every card, so outlined rather than filled blue');
  assert.equal(foot.children[1].innerHTML, 'Details');
});


// ---- Adding an MCP server has one way in ----

const findAll = (node, pred, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  for (const c of node.children || []) findAll(c, pred, out);
  return out;
};

test('a server no tool has yet offers Add to my tools, with a small Choose tools beside it, both outlined', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, cannot: {}, state: { claude: 'off', codex: 'off' } }, CLIENTS, () => {}, { showCategory: true });
  const buttons = findAll(row, (n) => n.tag === 'button');
  const add = buttons.find((b) => b.innerHTML === 'Add to my tools');
  const choose = buttons.find((b) => b.children?.[0]?.innerHTML === 'Choose tools');
  assert.ok(add && choose, 'both are on the row');
  assert.equal(add.className, 'btn', 'outlined, because Browse repeats it on every row');
  assert.equal(choose.className, 'fold', 'the smaller one beside it, the one fold control');
  assert.ok(!buttons.some((b) => /primary/.test(b.className)), 'no filled blue on a row');
  assert.ok(!buttons.some((b) => /On in/.test(b.innerHTML)), 'the list of tools waits until a tool has it');
});

test('once a tool has a server, its row keeps the list of tools for turning it on in more or taking it out of one', () => {
  const { mcpRow } = loadRow();
  const row = mcpRow({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, cannot: {}, state: { claude: 'ready', codex: 'off' } }, CLIENTS, () => {});
  const trigger = findAll(row, (n) => n.tag === 'button' && /On in 1 of 2/.test(n.innerHTML))[0];
  assert.ok(trigger, 'the list of tools is there');
  assert.equal(trigger.className, 'btn', 'outlined on every row');
  const removeChip = findAll(row, (n) => n.className === 'cust-badge' && /Claude Code/.test(n.innerHTML))[0];
  assert.ok(removeChip && /Click to remove/.test(removeChip.title), 'taking it out of one tool is still a click');
});

test('Choose tools ticks every tool that can take the server, and greys one that cannot with the reason in plain sight', () => {
  const { mcpToolTicks } = load(['mcpToolTicks'], ['mcpToolTicks']);
  const why = 'Only apps Slack has approved in advance can sign in. Others cannot use it at all.';
  const ticks = mcpToolTicks({ name: 'slack', cannot: { codex: why } }, CLIENTS);
  const [claude, codex] = ticks.box.children;
  assert.equal(claude.children[0].checked, true);
  assert.equal(codex.children[0].checked, false);
  assert.equal(codex.children[0].disabled, true);
  assert.ok(codex.children[1].innerHTML.includes(why), 'the reason is drawn beside the tool, not hidden in hover text');
  assert.deepEqual(ticks.chosen(), ['claude']);
  claude.children[0].checked = false;
  assert.deepEqual(ticks.chosen(), [], 'unticking leaves nothing chosen');
});

// ---- MCP Hub detail controls, OAuth sign-in, worker lending, tool loading, and presets ----

function loadHubUi(sbOverrides = {}) {
  const calls = {
    policies: [],
    oauthSaves: [],
    oauthSignIns: [],
    presetCopies: [],
    presetImports: [],
    toasts: [],
  };
  const sb = {
    mcpHubSetPolicy: async (name, patch) => {
      calls.policies.push([name, patch]);
      return { ok: true, policy: patch };
    },
    mcpOAuthSave: async (name, creds) => {
      calls.oauthSaves.push([name, creds]);
      return { ok: true };
    },
    mcpOAuthSignIn: async (name, opts) => {
      calls.oauthSignIns.push([name, opts]);
      return { ok: true, serverName: name };
    },
    mcpPresetCopy: async (name) => {
      calls.presetCopies.push(name);
      return { ok: true, name };
    },
    mcpPresetImport: async (raw) => {
      calls.presetImports.push(raw);
      return { ok: true, name: 'team-slack', label: 'Team Slack' };
    },
    ...sbOverrides,
  };
  const toast = (msg, tone = '') => { calls.toasts.push([msg, tone]); };
  const { document } = makeDom();
  const names = [
    'MARK',
    'CARD_CHEVRON',
    'foldToggle',
    'fieldBox',
    'addonsInput',
    'mcpError',
    'mcpHubControlsSection',
    'mcpPresetImportBox',
  ];
  const src = [
    lift('el'),
    lift('esc'),
    ...names.map(lift),
    'return { mcpHubControlsSection, mcpPresetImportBox };',
  ].join('\n');
  const ui = new Function('document', 'sb', 'toast', src)(document, sb, toast);
  return { ...ui, calls };
}

const treeText = (node) => [
  node.innerHTML || node.textContent || '',
  ...((node.children || []).map(treeText)),
].join(' ');

test('mcpHubControlsSection renders Sign in, Client ID and Client Secret inputs, Copy Preset, My sessions, Lend to workers, Tool loading, and per-action checkboxes', async () => {
  const { mcpHubControlsSection, calls } = loadHubUi();
  const server = { name: 'slack', label: 'Slack', url: 'https://mcp.slack.com/mcp' };
  const detail = {
    policy: {
      enabled: true,
      exposure: 'auto',
      disabledTools: ['slack_send_message'],
      workerMode: 'custom',
      workerAllowedTools: ['slack_read_canvas_comments'],
      localHostOnly: false,
    },
    oauth: {
      configured: false,
      signedIn: false,
      needsSignIn: false,
      hasCustomClient: false,
    },
    tools: [
      { name: 'slack_read_canvas_comments', description: 'Read canvas comment threads', readOnly: true },
      { name: 'slack_send_message', description: 'Post a live message', readOnly: false },
    ],
  };

  let changedCount = 0;
  const section = mcpHubControlsSection(server, detail, () => { changedCount += 1; });
  const words = treeText(section);
  assert.ok(words.includes('Client ID (optional)'));
  assert.ok(words.includes('Client Secret (optional)'));
  assert.ok(words.includes('My sessions'));
  assert.ok(words.includes('Lend to workers'));
  assert.ok(words.includes('Tool loading'));
  assert.ok(words.includes('Actions in My sessions (2)'));
  assert.ok(words.includes('Allowed on workers (1 of 2)'));
  assert.ok(words.includes('slack_read_canvas_comments (read-only)'));

  const buttons = findAll(section, (n) => n.tag === 'button');
  assert.ok(!buttons.some((b) => /primary/.test(b.className)), 'no primary blue button inside detail controls');

  const inputs = findAll(section, (n) => n.tag === 'input');
  const clientIdIn = inputs.find((i) => i.placeholder === 'Optional app ID');
  const clientSecretIn = inputs.find((i) => i.placeholder === 'Optional app secret');
  assert.ok(clientIdIn && clientSecretIn);
  assert.equal(clientSecretIn.type, 'password');

  clientIdIn.value = 'app-client-123';
  clientSecretIn.value = 'app-secret-456';
  const signInBtn = buttons.find((b) => b.innerHTML === 'Sign in');
  assert.ok(signInBtn);
  await signInBtn.handlers.click[0]();
  assert.deepEqual(calls.oauthSignIns, [['slack', { clientId: 'app-client-123', clientSecret: 'app-secret-456' }]]);
  assert.equal(changedCount, 1);

  clientIdIn.value = 'saved-id';
  clientSecretIn.value = 'saved-secret';
  const saveBtn = buttons.find((b) => b.innerHTML === 'Save credentials');
  await saveBtn.handlers.click[0]();
  assert.deepEqual(calls.oauthSaves, [['slack', { clientId: 'saved-id', clientSecret: 'saved-secret' }]]);

  const copyBtn = buttons.find((b) => b.innerHTML === 'Copy Preset');
  await copyBtn.handlers.click[0]();
  assert.deepEqual(calls.presetCopies, ['slack']);

  // Toggle My sessions switch
  const mySwitch = inputs.find((i) => i.attrs.role === 'switch');
  assert.equal(mySwitch.checked, true);
  mySwitch.checked = false;
  await mySwitch.handlers.change[0]();
  assert.deepEqual(calls.policies[0], ['slack', { enabled: false }]);

  // Switch Lend to workers to Read-only and Tool loading to On-demand search
  const readOnlyBtn = buttons.find((b) => b.innerHTML === 'Read-only');
  await readOnlyBtn.handlers.click[0]();
  assert.deepEqual(calls.policies[1], ['slack', { workerMode: 'read-only' }]);

  const searchModeBtn = buttons.find((b) => b.innerHTML === 'On-demand search');
  await searchModeBtn.handlers.click[0]();
  assert.deepEqual(calls.policies[2], ['slack', { exposure: 'search' }]);

  // Per-tool checkboxes: first two checkboxes after the switch are Actions in My sessions, next two are Allowed on workers
  const checkboxes = inputs.filter((i) => i.type === 'checkbox' && i.attrs.role !== 'switch');
  assert.equal(checkboxes.length, 4);
  assert.equal(checkboxes[0].checked, true, 'slack_read_canvas_comments enabled in My sessions');
  assert.equal(checkboxes[1].checked, false, 'slack_send_message disabled in My sessions');
  checkboxes[1].checked = true;
  await checkboxes[1].handlers.change[0]();
  assert.deepEqual(calls.policies[3], ['slack', { disabledTools: [] }]);

  assert.equal(checkboxes[2].checked, true, 'slack_read_canvas_comments allowed on workers');
  assert.equal(checkboxes[3].checked, false, 'slack_send_message not allowed on workers');
  checkboxes[3].checked = true;
  await checkboxes[3].handlers.change[0]();
  assert.deepEqual(calls.policies[4], ['slack', { workerAllowedTools: ['slack_read_canvas_comments', 'slack_send_message'] }]);
});

test('mcpHubControlsSection offers Re-sign in when already signed in, and locks worker lending to Off for localHostOnly servers', () => {
  const { mcpHubControlsSection } = loadHubUi();
  const signedInSection = mcpHubControlsSection(
    { name: 'sentry', url: 'https://mcp.sentry.dev/mcp' },
    {
      policy: { enabled: true, exposure: 'direct', disabledTools: [], workerMode: 'read-only', workerAllowedTools: [], localHostOnly: false },
      oauth: { configured: true, signedIn: true, needsSignIn: false, hasCustomClient: true },
      tools: [],
    },
    () => {},
  );
  const signedBtns = findAll(signedInSection, (n) => n.tag === 'button');
  assert.ok(signedBtns.some((b) => b.innerHTML === 'Re-sign in'));
  assert.ok(treeText(signedInSection).includes('Custom OAuth app saved'));

  const localOnlySection = mcpHubControlsSection(
    { name: 'phpstorm', url: 'http://127.0.0.1:64410/stream' },
    {
      policy: { enabled: true, exposure: 'auto', disabledTools: [], workerMode: 'off', workerAllowedTools: [], localHostOnly: true },
      oauth: { configured: false, signedIn: false, needsSignIn: false, hasCustomClient: false },
      tools: [],
    },
    () => {},
  );
  const localBtns = findAll(localOnlySection, (n) => n.tag === 'button');
  assert.ok(!localBtns.some((b) => b.innerHTML === 'Sign in' || b.innerHTML === 'Copy Preset'), 'local loopback servers have no OAuth or preset block');
  assert.equal(localBtns.find((b) => b.innerHTML === 'Read-only').disabled, true);
  assert.equal(localBtns.find((b) => b.innerHTML === 'Custom').disabled, true);
  assert.ok(treeText(localOnlySection).includes('Runs only on this computer'));
});

test('mcpPresetImportBox folds open and imports a pasted team preset JSON string', async () => {
  const { mcpPresetImportBox, calls } = loadHubUi();
  let importedCount = 0;
  const box = mcpPresetImportBox(() => { importedCount += 1; });
  const buttons = findAll(box, (n) => n.tag === 'button');
  const foldBtn = buttons.find((b) => b.className === 'fold');
  const importBtn = buttons.find((b) => b.innerHTML === 'Import');
  assert.ok(foldBtn && importBtn);
  assert.equal(box.children[1].hidden, true);

  foldBtn.handlers.click[0]();
  assert.equal(box.children[1].hidden, false);

  const input = findAll(box, (n) => n.tag === 'input')[0];
  input.value = ' {"name":"team-slack","url":"https://mcp.slack.com/mcp"} ';
  await importBtn.handlers.click[0]();
  assert.deepEqual(calls.presetImports, ['{"name":"team-slack","url":"https://mcp.slack.com/mcp"}']);
  assert.equal(importedCount, 1);
  assert.equal(box.children[1].hidden, true, 'folds back up after import');
});

test('mcpRow displays hub OAuth and worker lending status and offers an outlined Re-sign in button when needed', async () => {
  const { document } = makeDom();
  let reSigned = 0;
  const sb = { mcpOAuthSignIn: async () => { reSigned += 1; return { ok: true }; } };
  const src = [
    lift('el'),
    lift('esc'),
    ...rowParts.map(lift),
    'return { mcpRow };',
  ].join('\n');
  const { mcpRow } = new Function('document', 'sb', 'toast', src)(document, sb, () => {});

  const row = mcpRow(withRow({
    name: 'slack',
    label: 'Slack',
    url: 'https://mcp.slack.com/mcp',
    addable: true,
    state: { claude: 'ready', codex: 'ready' },
    hub: {
      policy: { enabled: true, exposure: 'search', disabledTools: [], workerMode: 'read-only', workerAllowedTools: [], localHostOnly: false },
      oauth: { configured: true, signedIn: false, needsSignIn: true, hasCustomClient: true },
    },
  }), CLIENTS, () => {});

  const { text, buttons } = readRow(row);
  assert.ok(text.includes('Needs sign-in'));
  assert.ok(text.includes('Workers: read-only'));
  const resignBtn = buttons.find((b) => b.innerHTML === 'Re-sign in');
  assert.ok(resignBtn, 'Re-sign in button is offered on the row');
  assert.equal(resignBtn.className, 'btn', 'outlined, never primary blue on a row');
  await resignBtn.handlers.click[0]();
  assert.equal(reSigned, 1);
});
