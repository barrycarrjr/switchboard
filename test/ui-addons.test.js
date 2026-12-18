import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeRulesSetup } from '../core/rules-sync.js';
import { loadPage, makeNode as pageNode, textOf, buttonNamed, buttonName, liftShared } from '../test-support/fake-page.js';
import { pageText, rulesOf, styleOf } from '../test-support/stylesheet.js';
import { pageWithoutComments } from '../test-support/code-only.js';

/**
 * The Add-ons tab's pages (Rules, Skills & plugins, MCP servers, Browse, Scheduled) are
 * drawn by the single-file page, so these tests lift its helpers out of index.html and
 * run them against a DOM small enough to read. What they protect: an empty list says
 * what it is for and gives one button rather than a command, a filter's miss says only
 * that nothing matches, Set up lists what will change before anything does, and filled
 * blue is kept for the one next step.
 */
// Read as code, with comments out, so a commented-out line cannot pass (test-support/code-only.js).
const HTML = pageWithoutComments(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8'));

/** One top-level const or function, by the column-0 rule the page keeps. */
function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  if (lines[start].startsWith('const ') && lines[start].trimEnd().endsWith(';')) return lines[start];
  const closer = lines[start].startsWith('const ') ? '};' : '}';
  const end = lines.findIndex((l, i) => i > start && l === closer);
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function makeNode(tag) {
  const node = {
    tag,
    className: '',
    innerHTML: '',
    textContent: '',
    title: '',
    disabled: false,
    hidden: false,
    checked: false,
    value: '',
    attrs: {},
    style: {},
    children: [],
    handlers: {},
    setAttribute: (k, v) => { node.attrs[k] = v; },
    addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
    appendChild: (child) => { node.children.push(child); return child; },
    append: (...kids) => { node.children.push(...kids); },
    replaceChildren: (...kids) => { node.children = kids; },
    insertBefore: (child) => { node.children.unshift(child); return child; },
    click: async () => { for (const fn of node.handlers.click || []) await fn({ stopPropagation() {} }); },
  };
  return node;
}

/** Load page helpers with the given globals (sb, toast, renderMcp and the like) in scope. */
function load(names, exports, globals = {}) {
  const document = { createElement: makeNode, querySelector: () => null };
  const keys = ['document', 'Option', ...Object.keys(globals)];
  const Option = function Option(text, value) { return { text, value }; };
  const src = [lift('el'), lift('esc'), ...liftShared(names), ...names.map(lift), `return { ${exports.join(', ')} };`].join('\n');
  return new Function(...keys, src)(document, Option, ...Object.values(globals));
}

/** Every node under one, the node itself first. */
function all(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  out.push(node);
  for (const c of node.children || []) all(c, out);
  return out;
}
const text = (node) => all(node).map((n) => n.innerHTML || n.textContent || '').join(' ');
const buttons = (node) => all(node).filter((n) => n.tag === 'button');

// ---- Empty sections ----

const EMPTY = ['addonsEmptyText', 'addonsEmptyRow'];

test('every empty list on Add-ons says what it is for, in the plan\'s words where it gave them', () => {
  const { addonsEmptyText } = load(EMPTY, ['addonsEmptyText']);
  const say = (kind) => { const t = addonsEmptyText(kind, ''); return `${t.title} ${t.text}`; };
  assert.equal(say('plugins'), 'No plugins yet. Plugins add ready-made skills to your tools.');
  assert.equal(say('mcp'), 'No MCP servers yet. An MCP server lets your AI tools use another service, such as Jira.');
  for (const kind of ['skills', 'agents', 'rules', 'scheduled', 'market', 'catalog']) {
    const t = addonsEmptyText(kind, '');
    assert.match(t.title, /^No /, `${kind} says there is none`);
    assert.ok(t.text.length > 20, `${kind} says what it is for or what to do`);
    assert.doesNotMatch(t.text, /switchboard [a-z]/, `${kind} gives no command to type`);
  }
});

test('a list a filter emptied says only that nothing matches, never that there are none', () => {
  const { addonsEmptyText } = load(EMPTY, ['addonsEmptyText']);
  assert.deepEqual(addonsEmptyText('plugins', 'jira'), { title: 'No plugins match', text: 'Nothing matches "jira".' });
  assert.equal(addonsEmptyText('mcp', 'zzz').title, 'No MCP servers match');
  assert.equal(addonsEmptyText('skills', true).text, 'Nothing matches what you typed or chose.', 'a chosen kind with nothing typed is a miss too');
  assert.equal(addonsEmptyText('plugins', '   ').title, 'No plugins yet.', 'spaces alone are not a filter');
});

test('an empty list offers its one button, and a filter\'s miss offers none', () => {
  const { addonsEmptyRow } = load(EMPTY, ['addonsEmptyRow']);
  const browse = makeNode('button');
  browse.innerHTML = 'Browse';
  const none = addonsEmptyRow('mcp', '', browse);
  assert.equal(buttons(none).length, 1);
  const missed = addonsEmptyRow('mcp', 'jira', browse);
  assert.equal(buttons(missed).length, 0, 'Browse is beside the point when a search found nothing on your own list');
});

// ---- Shared rules: Set up ----

const SETUP = ['MARK', 'rulesSourceSummary', 'rulesSetupView', 'rulesSetupRow', 'rulesSetupBox'];

// The plan comes from core with its own words (core/rules-sync.js planRulesSetup).
const planOf = (targets) => ({ targets, ...describeRulesSetup(targets) });

test('Set up lists every file that will change, and says the old file is kept, before anything changes', async () => {
  const calls = [];
  const sb = { rulesAddSource: async () => { calls.push('add'); return { ok: true }; } };
  let redrawn = 0;
  const env = { sb, toast: (m) => calls.push('toast:' + m), renderMcp: () => { redrawn += 1; }, mcpError: String, rulesSetupOpen: true, openRulesSetup: () => {} };
  const { rulesSetupBox, rulesSetupView } = load(SETUP, ['rulesSetupBox', 'rulesSetupView'], env);
  const plan = planOf([
    { clientId: 'claude', clientNames: ['Claude Code'], shown: '~/.claude/CLAUDE.md', action: 'replace' },
    { clientId: 'antigravity', clientNames: ['Antigravity', 'Gemini CLI'], shown: '~/.gemini/GEMINI.md', action: 'replace' },
  ]);
  assert.deepEqual(rulesSetupView(plan).items, [
    'Claude Code: ~/.claude/CLAUDE.md is replaced',
    'Antigravity and Gemini CLI: ~/.gemini/GEMINI.md is replaced',
  ]);
  const box = rulesSetupBox(plan);
  const words = text(box);
  assert.ok(words.includes('Claude Code: ~/.claude/CLAUDE.md is replaced'), 'each file is listed');
  assert.ok(words.includes('This replaces the current rules file of each tool. A copy of the old one is kept.'), 'word for word');
  assert.deepEqual(calls, [], 'showing the list changes nothing');
  const choose = buttons(box).find((b) => b.innerHTML === 'Choose a rule file...');
  assert.ok(choose, 'the way on is the rule file chooser');
  assert.match(choose.className, /primary/, 'the one next step once Set up is open');
  await choose.click();
  assert.deepEqual(calls, ['add', 'toast:Rule file added and synced to every tool.'], 'only then is a rule file added, the same way the Shared AI folder card adds one');
  assert.equal(redrawn, 1);
});

test('Set up never says a file is replaced when every file is new, or when no tool reads one', () => {
  const env = { sb: {}, toast: () => {}, renderMcp: () => {}, mcpError: String, rulesSetupOpen: true, openRulesSetup: () => {} };
  const { rulesSetupBox } = load(SETUP, ['rulesSetupBox'], env);
  const fresh = text(rulesSetupBox(planOf([{ clientId: 'claude', clientNames: ['Claude Code'], shown: '~/.claude/CLAUDE.md', action: 'create' }])));
  assert.ok(fresh.includes('Claude Code: ~/.claude/CLAUDE.md is made (it does not exist yet)'));
  assert.doesNotMatch(fresh, /This replaces|copy of the old one/, 'nothing is replaced, so nothing says so');
  assert.ok(fresh.includes('Each of these files is new, so nothing is replaced.'));
  const none = text(rulesSetupBox(planOf([])));
  assert.ok(none.includes('nothing changes until one is'));
  assert.doesNotMatch(none, /This replaces|copy of the old one/);
});

// A plan that could not be read once showed "None of your AI tools that read a rules file
// is on this computer", above a working chooser.
test('a Set up plan that could not be read says so and changes nothing', async () => {
  let added = 0;
  const env = { sb: { rulesAddSource: async () => { added += 1; return { ok: true }; } }, toast: () => {}, renderMcp: () => {}, mcpError: String, rulesSetupOpen: true, openRulesSetup: () => {} };
  const { rulesSetupBox } = load(SETUP, ['rulesSetupBox'], env);
  const box = rulesSetupBox(null);
  assert.match(text(box), /could not work out which rules files would change/);
  assert.doesNotMatch(text(box), /None of your AI tools/);
  const choose = buttons(box).find((b) => b.innerHTML === 'Choose a rule file...');
  assert.equal(choose.disabled, true, 'nothing says what would change, so nothing may change yet');
});

test('shared rules that are off say so with Set up, the page\'s one filled button, and no command', () => {
  const { rulesSetupRow } = load(SETUP, ['rulesSetupRow'], { rulesSetupOpen: false, openRulesSetup: () => {} });
  const row = rulesSetupRow();
  assert.ok(text(row).includes('Shared rules: off.'));
  assert.ok(text(row).includes('Each tool reads its own rules file (CLAUDE.md, AGENTS.md).'));
  const [setUp] = buttons(row);
  assert.equal(setUp.innerHTML, 'Set up');
  assert.equal(row.children[0].innerHTML, 'i', 'marked as information');
  assert.match(setUp.className, /primary/);
  assert.doesNotMatch(text(row), /switchboard rules/);
});

test('with no tool that reads a rules file, Set up says nothing changes yet rather than listing nothing', () => {
  const { rulesSetupView } = load(SETUP, ['rulesSetupView'], { rulesSetupOpen: true, openRulesSetup: () => {} });
  const view = rulesSetupView(planOf([]));
  assert.deepEqual(view.items, []);
  assert.match(view.empty, /nothing changes until one is/);
  assert.equal(view.warning, null);
});

// ---- The Shared AI folder card ----

test('on a computer without the shared folder, its card says it is optional and when Switchboard will use it', () => {
  const { sharedFolderCardView } = load(['sharedFolderLine', 'sharedFolderCardView'], ['sharedFolderCardView']);
  const fresh = sharedFolderCardView({ setting: '~/.ai', path: 'X:\\home\\.ai', exists: false, problem: null });
  assert.equal(fresh.line, 'Optional. One folder for the rules and skills that all your AI tools share. Switchboard will use ~/.ai once it exists.');
  assert.equal(fresh.choose, 'Choose another folder');
  assert.equal(fresh.off, 'Do not use a shared folder');
  const there = sharedFolderCardView({ setting: '~/.ai', path: 'X:\\home\\.ai', exists: true });
  assert.equal(there.line, 'X:\\home\\.ai', 'a folder that is there is shown as before');
  assert.equal(there.off, 'Turn off');
  const off = sharedFolderCardView({ setting: '', path: null, exists: false });
  assert.equal(off.off, 'Use ~/.ai', 'switched off, it still offers the usual folder');
  const refused = sharedFolderCardView({ setting: '~', path: 'X:\\home', exists: false, problem: 'it is your home folder itself' });
  assert.match(refused.line, /cannot be used/, 'a refused folder is not called optional');
});

// ---- Browse ----

test('Browse has one Type over both catalogues, and each Type shows every list that holds that kind', () => {
  const { browseSections, browseTypeFor } = load(['browseTypeFor', 'browseSections'], ['browseSections', 'browseTypeFor']);
  assert.deepEqual(browseSections('all'), { market: true, catalog: true, marketKind: 'skills-and-plugins' });
  assert.deepEqual(browseSections('mcp'), { market: false, catalog: true, marketKind: 'skills-and-plugins' });
  assert.deepEqual(browseSections('skill'), { market: true, catalog: false, marketKind: 'skill' });
  assert.deepEqual(browseSections('plugin'), { market: true, catalog: false, marketKind: 'plugin' });
  assert.equal(browseTypeFor('market'), 'all', 'the old Marketplace opens on everything');
  assert.equal(browseTypeFor('catalog'), 'mcp', 'the old MCP Catalog opens on MCP servers');
  assert.equal(browseTypeFor('plugin'), 'plugin');
  assert.equal(browseTypeFor('constructor'), 'all', 'an unknown name opens on everything');
  const page = lift('renderAddonsBrowse');
  assert.equal((page.match(/el\('select'\)/g) || []).length, 1, 'one Type list on the page, not two stacked');
  assert.doesNotMatch(lift('renderCustomizationsMarketplace'), /'All Types'/, 'the second type list is gone');
});

// ---- MCP servers: the lines after Add to my tools ----

test('the lines after Add to my tools are core\'s own, each marked by what it says', () => {
  const { mcpAddResultBox, mcpAddLineLevel } = load(['MARK', 'mcpAddLineLevel', 'mcpAddResultBox'], ['mcpAddResultBox', 'mcpAddLineLevel']);
  const results = [
    { outcome: 'added', signIn: 'needed', line: 'Claude Code: added. Sign in to it inside Claude Code the first time it connects.' },
    { outcome: 'added', signIn: 'unknown', line: 'Codex: added, sign-in not known.' },
    { outcome: 'cannot', line: 'Junie: cannot use it. Because.' },
    { outcome: 'failed', line: 'VS Code: could not add it. Broken.' },
    { outcome: 'added', signIn: 'none', line: 'Antigravity: added.' },
    { outcome: 'unknown', line: 'Codex: not known whether it was added. Codex said it added it, but its config could not be read afterwards.' },
    { outcome: 'already', signIn: 'signed-in', line: 'Claude Code: already had it, and already signed in.' },
  ];
  assert.deepEqual(results.map(mcpAddLineLevel), ['warn', 'info', 'info', 'bad', 'ok', 'warn', 'ok'], 'not known is a warning, never a tick or a cross');
  const box = mcpAddResultBox({ title: 'Tracker', results }, () => {});
  for (const r of results) assert.ok(text(box).includes(r.line), `shows "${r.line}" as core wrote it`);
  assert.ok(text(box).includes('Tracker: what happened in each tool'));
  assert.ok(buttons(box).some((b) => b.innerHTML === 'Hide'), 'and it can be put away');
});

// ---- Scheduled ----

test('Scheduled says it does not work yet, and Run now is shown but cannot be pressed, with the reason in plain sight', async () => {
  let ran = 0;
  const sb = {
    automationsState: async () => ({
      automations: [{ id: 'a1', name: 'Nightly check', prompt: 'Check the skills', intervalMinutes: 1440, enabled: true }],
      presets: [{ minutes: 1440, label: 'Daily (24h)' }],
    }),
    automationsRun: async () => { ran += 1; },
  };
  const parts = ['MARK', ...EMPTY, 'addonsInput', 'fieldBox', 'automationRunNote', 'automationIntervalLabel', 'RUN_NOW_OFF', 'renderCustomizationsAutomations'];
  const { renderCustomizationsAutomations } = load(parts, ['renderCustomizationsAutomations'], { sb, toast: () => {}, renderMcp: () => {}, mcpError: String, confirm: () => false });
  const panel = makeNode('div');
  await renderCustomizationsAutomations(panel);
  const words = text(panel);
  assert.ok(words.includes('Scheduled prompts.'));
  assert.ok(words.includes('Not working yet: nothing runs a saved prompt today.'));
  const run = buttons(panel).find((b) => b.innerHTML === 'Run now');
  assert.ok(run, 'Run now is still shown');
  assert.equal(run.disabled, true, 'and switched off');
  assert.equal((run.handlers.click || []).length, 0, 'with nothing wired to it');
  assert.ok(words.includes('Run now is switched off until Switchboard can really start a saved prompt.'), 'the reason is drawn, not only hover text');
  assert.ok(words.includes('Daily (24h)'), 'the timer reads as words, not "every 1440m"');
  assert.ok(!buttons(panel).some((b) => /primary/.test(b.className)), 'saving a prompt nothing runs is not the next step');
  assert.equal(ran, 0);
});

// ---- One blue button a screen ----

test('the Add-ons row and page builders keep filled blue off anything repeated down a list', () => {
  for (const name of ['mcpProviderControl', 'customizationProviderControl', 'customizationMarketplaceRow', 'mcpAddControl', 'mcpRow', 'renderAddonsBrowse', 'renderCustomizationsMarketplace', 'renderMcpBrowse', 'renderCustomizationsAutomations']) {
    assert.doesNotMatch(lift(name), /btn primary/, `${name} draws no filled blue button`);
  }
});

// ---- The code that draws the Add-ons pages, run on a small fake page ----
//
// The tests above run the helpers. These run the drawing code itself: a plugins list a
// filter emptied, the ticks "Add to the chosen tools" reads, "Add..." on an empty rule
// file list, Set up with the shared folder unreadable, and "Turn on for all".

const MCP_ROW = ['MARK', 'MCP_CHIP', 'mcpStillOn', 'mcpWhyNotAddable', 'mcpAddPayload', 'mcpRemoveQuestion', 'mcpDisableQuestion',
  'mcpClientNames', 'mcpError', 'mcpToggle', 'mcpChip', 'mcpProviderControl', 'mcpAddLineLevel', 'mcpAddResultBox',
  'mcpToolTicks', 'mcpAddToMyTools', 'mcpAddToOneTool', 'mcpOwnServerStart', 'mcpAddControl', 'mcpWhere', 'mcpDetailsItem',
  'mcpOpenDetails', 'mcpActionsLabel', 'mcpRowLevel', 'mcpRow'];
const TWO = [{ id: 'claude', name: 'Claude Code', canRemove: true, available: true }, { id: 'codex', name: 'Codex', canRemove: true, available: true }];

function mcpEnv(extra = {}) {
  const calls = { added: [], saved: [], toasts: [], tabs: [], details: [] };
  const sb = {
    mcpAdd: async (payload) => { calls.saved.push(payload); return { ok: true }; },
    mcpAddToTools: async (name, ids) => {
      calls.added.push([name, ids]);
      return { title: name, results: (ids || ['claude', 'codex']).map((id) => ({ clientId: id, outcome: 'added', signIn: 'none', line: `${id}: added.` })) };
    },
    customizationsMarketplace: async () => ({ items: [{ name: 'sentry', kind: 'mcp-remote', description: 'The whole description of Sentry.', sources: ['mcp-registry'], url: 'https://mcp.sentry.dev/mcp' }] }),
    ...extra.sb,
  };
  const globals = {
    sb,
    toast: (m) => calls.toasts.push(m),
    openTab: (name) => calls.tabs.push(name),
    confirm: () => true,
    openMarketplaceOverviewModal: (item) => calls.details.push(item),
    ...extra.globals,
  };
  const page = loadPage(MCP_ROW, ['mcpRow', 'mcpAddControl', 'mcpProviderControl', 'mcpOwnServerStart', 'mcpAddResultBox'], { globals, lets: { mcpLastAdd: null, ...extra.lets } });
  return { ...page, calls };
}

test('Add to the chosen tools sends only the ticked tools', async () => {
  const { mcpAddControl, calls } = mcpEnv();
  const control = mcpAddControl({ name: 'sentry', cannot: {} }, TWO);
  await buttonNamed(control, 'Choose tools').click();
  const ticks = all(control).filter((n) => n.tag === 'input');
  ticks[1].checked = false;
  await buttonNamed(control, 'Add to the chosen tools').click();
  assert.deepEqual(calls.added, [['sentry', ['claude']]], 'Codex was unticked, so it is not sent');
  assert.deepEqual(calls.tabs, ['mcp:mcp'], 'and the lines are shown on MCP servers');
});

test('Add your own checks the ticks before it saves anything, and a second press after a failure does not stop at "already on the list"', async () => {
  let fail = true;
  const { mcpAddControl, mcpOwnServerStart, calls } = mcpEnv({
    sb: { mcpAddToTools: async () => { if (fail) throw new Error('the window lost its connection'); return { title: 'tracker', results: [] }; } },
  });
  const typed = ['tracker', 'https://mcp.example.com/mcp', ''];
  const control = mcpAddControl(null, TWO, mcpOwnServerStart(() => typed));
  await buttonNamed(control, 'Choose tools').click();
  const ticks = all(control).filter((n) => n.tag === 'input');
  for (const t of ticks) t.checked = false;
  await buttonNamed(control, 'Add to the chosen tools').click();
  assert.deepEqual(calls.saved, [], 'with nothing ticked, nothing is saved');
  assert.deepEqual(calls.toasts, ['Tick at least one tool first.']);
  ticks[0].checked = true;
  await buttonNamed(control, 'Add to the chosen tools').click();
  assert.equal(calls.saved.length, 1, 'saved once');
  fail = false;
  await buttonNamed(control, 'Add to the chosen tools').click();
  assert.equal(calls.saved.length, 1, 'the second press does not save the same server again');
  assert.deepEqual(calls.tabs, ['mcp:mcp'], 'and this time it finishes');
});

test('Turn on for all goes through the same core function as Add to my tools, for the tools that do not have it yet', async () => {
  const { mcpProviderControl, calls, vars } = mcpEnv();
  const server = { name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'off' } };
  const control = mcpProviderControl(server, TWO, () => {});
  await buttonNamed(control, 'Turn on for all').click();
  assert.deepEqual(calls.added, [['sentry', ['codex']]], 'only Codex, which did not have it');
  assert.equal(vars().mcpLastAdd.results[0].line, 'codex: added.', 'core\'s own line per tool is kept for the box');
  assert.deepEqual(calls.tabs, ['mcp:mcp']);
  assert.ok(!calls.toasts.some((m) => /every tool that can use it/.test(m)), 'no blanket claim of success');
});

test('turning a server on in one more tool says core\'s line for it, not a guess', async () => {
  const { mcpProviderControl, calls } = mcpEnv({
    sb: { mcpAddToTools: async (name, ids) => ({ title: name, results: [{ outcome: 'failed', line: 'Codex: could not add it. Codex said it added it, but its config does not list it.' }] }) },
  });
  const control = mcpProviderControl({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'off' } }, TWO, () => {});
  const codex = all(control).find((n) => n.className === 'cust-pop-item' && textOf(n).includes('Codex'));
  await codex.click();
  assert.deepEqual(calls.toasts, ['Codex: could not add it. Codex said it added it, but its config does not list it.']);
});

test('an MCP row on Browse shows where the server points and opens Details with the catalogue\'s full entry', async () => {
  const { mcpRow, calls } = mcpEnv();
  const row = mcpRow({ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', description: 'Error tracking', addable: true, runtime: 'remote', state: { claude: 'off', codex: 'off' } }, TWO, () => {}, { showCategory: true });
  assert.ok(textOf(row).includes('https://mcp.sentry.dev/mcp'), 'the address is on the row');
  await buttonNamed(row, 'Details').click();
  assert.equal(calls.details.length, 1, 'Details opens');
  const item = calls.details[0];
  assert.equal(item.url, 'https://mcp.sentry.dev/mcp', 'with the address its Endpoint line shows');
  assert.equal(item.description, 'The whole description of Sentry.', 'the full description, not the row\'s cut one');
  assert.deepEqual(item.sources, ['mcp-registry'], 'and the catalogue that lists it');
  assert.match(item.kind, /^mcp/, 'opened as an MCP server');
});

test('a server no catalogue lists still opens Details, with its command', async () => {
  const { mcpRow, calls } = mcpEnv({ sb: { customizationsMarketplace: async () => ({ items: [] }) } });
  const row = mcpRow({ name: 'workspace', command: 'node', addable: true, state: { claude: 'on' } }, TWO, () => {});
  assert.ok(textOf(row).includes('Started by the tool: node'));
  await buttonNamed(row, 'Details').click();
  assert.equal(calls.details[0].command, 'node');
  assert.equal(calls.details[0].kind, 'mcp-stdio');
  assert.deepEqual(calls.details[0].sources, [], 'no catalogue is claimed for it');
});

// ---- renderMcp itself ----

const ADDONS_PAGE = [...MCP_ROW, 'renderSeqs', 'beginRender', 'isCurrentRender', 'custInstalledQuery', 'toolAccountsSuffix',
  'customizationClientChip', 'customizationProviderControl', 'addonsEmptyText', 'addonsEmptyRow', 'addonsInput', 'fieldBox', 'rulesSourceSummary',
  'skillsSyncSummary', 'rulesSetupView', 'openRulesSetup', 'rulesSetupRow', 'rulesSetupBox', 'mcpUnreadableRows', 'mcpMissingShelf', 'renderMcp'];

function addonsPage({ view, cust = {}, sb = {}, lets = {}, globals = {}, without = [] }) {
  const tab = pageNode('div');
  tab.id = 'tab-mcp';
  const page = loadPage(ADDONS_PAGE.filter((n) => !without.includes(n)), ['renderMcp', 'custInstalledQuery'], {
    roots: [tab],
    lets: { mcpView: view, custSkillFilter: 'all', rulesSetupOpen: false, mcpLastAdd: null, mcpMissingOpen: false, ...lets },
    globals: {
      sb: {
        mcpState: async () => ({ servers: [], local: [], clients: TWO }),
        customizationsState: async () => ({ clients: TWO, plugins: [], skills: [], agents: [], rules: { instructionFiles: [] }, ...cust }),
        sharedFolderState: async () => null,
        rulesSetupPlan: async () => ({ targets: [], ...describeRulesSetup([]) }),
        rulesState: async () => ({ sources: [], targets: [] }),
        skillsSyncState: async () => ({ off: true }),
        ...sb,
      },
      tabSubtabs: () => pageNode('nav'),
      openTab: () => {},
      toast: () => {},
      confirm: () => false,
      sharedFolderSection: () => pageNode('section'),
      openMarketplaceOverviewModal: () => {},
      ...globals,
    },
  });
  return { ...page, tab };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a plugins list a filter emptied says "No plugins match", and an empty one says "No plugins yet."', async () => {
  const plugins = [{ name: 'chrome-devtools', title: 'Chrome DevTools', skills: ['inspect'], state: {} }];
  const filtered = addonsPage({ view: 'skills', cust: { plugins } });
  filtered.custInstalledQuery.skills = 'zzz';
  await filtered.renderMcp();
  assert.ok(textOf(filtered.tab).includes('No plugins match'), 'a typed filter that hides every plugin');
  assert.ok(!textOf(filtered.tab).includes('No plugins yet.'));
  assert.equal(buttonNamed(filtered.tab, 'Browse'), null, 'and no Browse, which is beside the point for a search');

  const empty = addonsPage({ view: 'skills' });
  await empty.renderMcp();
  assert.ok(textOf(empty.tab).includes('No plugins yet.'));
  assert.ok(buttonNamed(empty.tab, 'Browse'), 'with its one button');
});

test('Set up opens its box even when the shared folder could not be read', async () => {
  const page = addonsPage({ view: 'rules', lets: { rulesSetupOpen: true } });
  await page.renderMcp();
  await settle();
  const words = textOf(page.tab);
  assert.ok(words.includes('Shared rules: off.'));
  assert.ok(page.tab.querySelector('.rules-setup'), 'the box is drawn, so pressing Set up does more than hide its own button');
  assert.ok(words.includes('nothing changes until one is'));
});

test('"Add..." on an empty rule file list goes through Set up and adds nothing yet', async () => {
  const calls = [];
  const button = (label, onClick) => { const b = pageNode('button'); b.innerHTML = label; b.addEventListener('click', onClick); return b; };
  const { sharedFolderSection } = loadPage(['toolSection', 'sharedFolderLine', 'sharedFolderCardView', 'sharedFolderSection'], ['sharedFolderSection'], {
    globals: {
      sb: { rulesAddSource: async () => { calls.push('added'); return { ok: true }; } },
      sharedFolderAction: () => (btn, act) => act(),
      cardButton: button,
      cardShell: () => ({ card: pageNode('div') }),
      cardArea: (card) => { const area = pageNode('div'); const head = pageNode('div'); card.append(head, area); return { area, head }; },
      cardNote: () => {},
      oneColumn: (card) => card,
      openRulesSetup: () => calls.push('set up'),
      renderMcp: () => {},
      confirm: () => false,
    },
  });
  const empty = sharedFolderSection({ setting: '~/.ai', path: 'X:\\home\\.ai', exists: true, rulesSources: [] });
  await buttonNamed(empty, 'Add...').click();
  assert.deepEqual(calls, ['set up'], 'the first file goes through Set up, which says what will change');
  const some = sharedFolderSection({ setting: '~/.ai', path: 'X:\\home\\.ai', exists: true, rulesSources: ['~/.ai/rules/global.md'] });
  await buttonNamed(some, 'Add...').click();
  assert.deepEqual(calls, ['set up', 'added'], 'once shared rules are on, Add... adds straight away');
});

test('on a computer without the shared folder, its card says in full, wrapped, that the folder is optional and which one will be used', () => {
  const shells = [];
  const button = (label, onClick) => { const b = pageNode('button'); b.innerHTML = label; b.addEventListener('click', onClick); return b; };
  const { sharedFolderSection } = loadPage(['toolSection', 'sharedFolderLine', 'sharedFolderCardView', 'sharedFolderSection'], ['sharedFolderSection'], {
    globals: {
      sb: {},
      sharedFolderAction: () => (btn, act) => act(),
      cardButton: button,
      cardShell: (opts) => { shells.push(opts); return { card: pageNode('div') }; },
      cardArea: (card) => { const area = pageNode('div'); const head = pageNode('div'); card.append(head, area); return { area, head }; },
      cardNote: () => {},
      oneColumn: (card) => card,
      openRulesSetup: () => {},
      renderMcp: () => {},
      confirm: () => false,
    },
  });
  sharedFolderSection({ setting: '~/.ai', path: 'X:\home\.ai', exists: false, rulesSources: [] });
  assert.equal(shells.length, 1);
  assert.equal(shells[0].person, 'Optional. One folder for the rules and skills that all your AI tools share. Switchboard will use ~/.ai once it exists.', 'quick win 14, word for word, under the title');
  assert.equal(shells[0].wrapPerson, true, 'wrapped, so the narrow window keeps which folder will be used');
  assert.equal(shells[0].title, 'Shared AI folder');
  assert.deepEqual(shells[0].actions.map((b) => b.innerHTML), ['Choose another folder', 'Do not use a shared folder']);
});

test('Add to my tools cannot be pressed twice: it says "Adding..." while the tools answer, and comes back if the call fails', async () => {
  let release;
  let fail = false;
  const { mcpAddControl, calls } = mcpEnv({
    sb: {
      mcpAddToTools: (name, ids) => new Promise((resolve, reject) => {
        calls.added.push([name, ids]);
        release = () => (fail ? reject(new Error('the window lost its connection')) : resolve({ title: name, results: [] }));
      }),
    },
  });
  const control = mcpAddControl({ name: 'sentry', cannot: {} }, TWO);
  const add = buttonNamed(control, 'Add to my tools');
  const pressed = add.click();
  await settle();
  assert.equal(add.disabled, true, 'switched off while the tools answer');
  assert.equal(add.innerHTML || add.textContent, 'Adding...');
  release();
  await pressed;
  assert.deepEqual(calls.tabs, ['mcp:mcp']);

  fail = true;
  const again = mcpAddControl({ name: 'sentry', cannot: {} }, TWO);
  const btn = buttonNamed(again, 'Add to my tools');
  const second = btn.click();
  await settle();
  release();
  await second;
  assert.equal(btn.disabled, false, 'a failed call gives the button back');
  assert.equal(btn.innerHTML || btn.textContent, 'Add to my tools');
  assert.deepEqual(calls.toasts, ['the window lost its connection']);
});

test('every empty Add-ons list is drawn as the one empty state, grey words with no mark, and a Browse search that finds nothing names its own list', () => {
  const { addonsEmptyRow, addonsEmptyText } = load(EMPTY, ['addonsEmptyRow', 'addonsEmptyText']);
  for (const kind of ['plugins', 'skills', 'mcp', 'agents', 'rules', 'scheduled', 'market', 'catalog']) {
    const row = addonsEmptyRow(kind, '', null);
    assert.equal(row.className, 'empty-state', `${kind} is the one empty state`);
    assert.ok(!row.children.some((c) => /\bhi\b/.test(c.className)), `${kind} has no round letter mark`);
  }
  assert.equal(addonsEmptyText('market', 'x').title, 'No skills or plugins match');
  assert.equal(addonsEmptyText('catalog', 'x').title, 'No MCP servers match');
});

// ---- Quick win 12: Recent activity ----

test('on Recent activity a result label never splits or runs off the card, a place label stays on one line, and the account dot keeps clear of the name', () => {
  const css = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rulesFor = (selector) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => m[1].split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join(';');
  // One block: the status mark, a dot and the words, which wrap beside the dot rather than
  // breaking a pill into two halves.
  assert.match(rulesFor('.gw-feed-outcome'), /display:\s*inline-flex/);
  // Some results are whole sentences; held on one line they run past the card's edge.
  assert.doesNotMatch(rulesFor('.gw-feed-outcome'), /white-space:\s*nowrap/);
  assert.match(rulesFor('.gw-scope-badge'), /white-space:\s*nowrap/);
  assert.match(rulesFor('.gw-table td > .color-dot'), /margin-right:\s*var\(--sp-\d\)/);
});

// ---- MCP servers, Skills & plugins: every state a person can meet, drawn ----

const THREE = [...TWO, { id: 'junie', name: 'Junie', available: false, site: 'https://www.jetbrains.com/junie/' }];

test('an empty MCP servers page says what an MCP server is and offers Browse; a filter\'s miss says only that nothing matches', async () => {
  const tabs = [];
  const empty = addonsPage({ view: 'mcp', globals: { openTab: (t) => tabs.push(t) } });
  await empty.renderMcp();
  const words = textOf(empty.tab);
  assert.ok(words.includes('No MCP servers yet.'));
  assert.ok(words.includes('An MCP server lets your AI tools use another service, such as Jira.'));
  await buttonNamed(empty.tab, 'Browse').click();
  assert.deepEqual(tabs, ['mcp:browse-mcp'], 'Browse opens on MCP servers');
  assert.ok(words.includes('Add one here and switch it on for the tools you choose.'), 'a tool here takes MCP servers, so the page can add one');
  assert.ok(words.includes('Add your own'), 'and the form is there');

  const servers = [{ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'off' } }];
  const missed = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers, local: [], clients: TWO }) } });
  missed.custInstalledQuery.mcp = 'zzz';
  await missed.renderMcp();
  assert.ok(textOf(missed.tab).includes('No MCP servers match'));
  assert.ok(!textOf(missed.tab).includes('No MCP servers yet.'));
  assert.equal(buttonNamed(missed.tab, 'Browse'), null, 'no Browse for a search miss');

  const shown = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers, local: [], clients: TWO }) } });
  await shown.renderMcp();
  assert.ok(textOf(shown.tab).includes('MCP servers (1)'));
  assert.ok(textOf(shown.tab).includes('Sentry'), 'a server is drawn as a row');
  assert.ok(shown.tab.querySelector('.cust-search'), 'with a filter box once there is something to filter');
});

test('MCP tools that are not on this computer wait in a fold while a tool is here, and stay open when none is', async () => {
  const folded = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers: [], local: [], clients: THREE }) } });
  await folded.renderMcp();
  const toggle = folded.tab.querySelector('.fold-row');
  assert.ok(toggle, 'one folded row');
  assert.equal(textOf(toggle.querySelector('.fold-label')), '1 more tool that takes MCP servers', 'the verb follows the count');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  const shelf = folded.tab.querySelector('.tool-shelf');
  assert.ok(!shelf.classList.contains('open'), 'folded');
  assert.ok(textOf(shelf).includes('Not installed on this computer.'));
  await toggle.click();
  assert.ok(shelf.classList.contains('open'), 'and it opens');
  assert.equal(folded.vars().mcpMissingOpen, true);

  const four = [...THREE, { id: 'vscode', name: 'VS Code', available: false, site: 'https://code.visualstudio.com/' }];
  const two = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers: [], local: [], clients: four }) } });
  await two.renderMcp();
  assert.equal(textOf(two.tab.querySelector('.fold-label')), '2 more tools that take MCP servers', 'and with two, the plural verb');

  const none = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers: [], local: [], clients: [THREE[2]] }) } });
  await none.renderMcp();
  const words = textOf(none.tab);
  assert.equal(none.tab.querySelector('.fold-row'), null, 'with no tool here they are the way forward, so not folded');
  assert.ok(words.includes('No tool that takes MCP servers was found on this computer.'));
  assert.ok(words.includes('Junie<span>Not installed on this computer.</span>'));
  assert.ok(buttonNamed(none.tab, 'Get it'), 'each with its way to get it');
  assert.ok(!words.includes('Add one here'), 'nothing here can add one, so the page does not say it can');
  assert.ok(words.includes('Connections that let an AI tool use another service, such as Jira.'));
  assert.ok(!words.includes('Add your own'));
});

test('a tool whose list could not be read shows as not known on MCP servers: never off, never offered, with core\'s words', async () => {
  const unreadable = [{ clientId: 'codex', clientName: 'Codex', line: 'Not known which MCP servers Codex has: Switchboard could not read its config.' }];
  const sentence = 'Not known whether Codex has it.';
  const servers = [
    { name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'on', codex: 'unknown' }, cannot: {}, unknown: { codex: sentence } },
    { name: 'tracker', label: 'Tracker', url: 'https://mcp.example.com/mcp', addable: true, state: { claude: 'off', codex: 'unknown' }, cannot: {}, unknown: { codex: sentence } },
  ];
  const added = [];
  const page = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers, local: [], clients: TWO, unreadable }), mcpAddToTools: async (name, ids) => { added.push([name, ids]); return { title: name, results: [] }; } } });
  await page.renderMcp();
  const warn = page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Not known which MCP servers Codex has'));
  assert.ok(warn, 'the line is drawn');
  assert.match(warn.className, /warn/, 'as a warning');
  assert.equal(warn.firstChild.innerHTML, '!', 'with the warning mark');
  assert.ok(page.tab.children.indexOf(warn) < page.tab.children.indexOf(page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Sentry'))), 'above the rows');

  const sentry = page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Sentry<span>'));
  const sentryText = all(sentry).find((n) => n.className === 'hm');
  assert.ok(textOf(sentryText).includes(sentence), 'the row says Codex is not known, in plain sight, not only in the list behind a button');
  assert.ok(textOf(sentry).includes('On in 1 of 2'), 'Codex is not counted as having it');
  const item = all(sentry).find((n) => String(n.className).startsWith('cust-pop-item') && textOf(n).includes('Codex'));
  assert.equal(item.disabled, true, 'and is not offered to add');
  assert.equal(item.getAttribute('aria-pressed'), 'false');
  assert.ok(textOf(item).includes('<small>' + sentence + '</small>'), 'with the sentence under its name');
  assert.equal(item.title, sentence);
  await buttonNamed(sentry, 'Turn on for all').click();
  assert.deepEqual(added, [], 'Turn on for all does not count a tool nobody could read as missing');

  const tracker = page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Tracker<span>'));
  assert.ok(textOf(all(tracker).find((n) => n.className === 'hm')).includes(sentence));
  assert.ok(buttonNamed(tracker, 'Add to my tools'), 'no tool is known to have it, so the one way in is offered');
  await buttonNamed(tracker, 'Choose tools').click();
  const codexTick = all(tracker).find((n) => n.tag === 'label' && textOf(n).includes('Codex'));
  assert.ok(textOf(codexTick).includes('<small>' + sentence + '</small>'), 'its tick says it is not known');
  assert.equal(all(codexTick).find((n) => n.tag === 'input').checked, true, 'and stays ticked: core asks it and says what it found');
});

test('Turn on for all with only a not-known tool left says it is on wherever its config could be read, and adds nothing', async () => {
  const { mcpProviderControl, mcpRow, calls } = mcpEnv();
  const server = { name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'on', codex: 'unknown' }, unknown: { codex: 'Not known whether Codex has it.' } };
  await buttonNamed(mcpProviderControl(server, TWO, () => {}), 'Turn on for all').click();
  assert.deepEqual(calls.added, []);
  assert.deepEqual(calls.toasts, ['Sentry is on in every tool whose config Switchboard could read.']);
  const everywhere = { ...server, state: { claude: 'on', codex: 'on' }, unknown: {} };
  await buttonNamed(mcpProviderControl(everywhere, TWO, () => {}), 'Turn on for all').click();
  assert.equal(calls.toasts[1], 'Sentry is already on in every tool that can use it.');
  const none = mcpRow({ ...server, state: { claude: 'off', codex: 'unknown' } }, TWO, () => {});
  assert.match(none.className, /\binfo\b/, 'a server only a not-known tool might have is not drawn as on');
  assert.ok(buttonNamed(none, 'Add to my tools'));
});

test('a chip for a tool whose config could not be read is neither on nor something to add', () => {
  const { mcpChip } = loadPage(MCP_ROW, ['mcpChip'], { globals: { sb: {}, toast: () => {}, confirm: () => true } });
  const chip = mcpChip({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { codex: 'unknown' }, unknown: { codex: 'Not known whether Codex has it.' } }, TWO[1], () => {});
  assert.equal(chip.innerHTML, '? Codex');
  assert.equal(chip.disabled, true);
  assert.equal(chip.title, 'Not known whether Codex has it.');
});

test('the box after Add to my tools sits at the top of MCP servers until it is hidden', async () => {
  let redrawn = 0;
  const last = { title: 'Sentry', results: [{ outcome: 'failed', line: "Codex: could not add it. Codex's own command reported an error. To see Codex's own message, add the server inside Codex." }] };
  const page = addonsPage({ view: 'mcp', lets: { mcpLastAdd: last } });
  await page.renderMcp();
  const box = page.tab.querySelector('.mcp-added');
  assert.ok(box, 'the box is drawn');
  assert.ok(textOf(box).includes('add the server inside Codex.'), "core's line, as it came");
  assert.equal(page.tab.children.indexOf(box), 1, 'right under the sub-page buttons');
  await buttonNamed(box, 'Hide').click();
  assert.equal(page.vars().mcpLastAdd, null, 'Hide puts it away');
});

test('an empty skills list says "No skills yet.", a kind with none in it says nothing matches, and the strip names each tool\'s accounts in words', async () => {
  const clients = [{ id: 'claude', name: 'Claude Code', available: true, accountCount: 2 }, { id: 'codex', name: 'Codex', available: true, accountCount: 1 }];
  const empty = addonsPage({ view: 'skills', cust: { clients } });
  await empty.renderMcp();
  const words = textOf(empty.tab);
  assert.ok(words.includes('No skills yet.'));
  assert.ok(words.includes('Make one with the boxes below, or add one from Browse.'));
  assert.ok(buttonNamed(empty.tab, '+ Create skill in every tool'), 'the boxes below are there');
  assert.ok(words.includes('Claude Code (2 accounts) &middot; Codex &middot;'), 'the strip says "(2 accounts)", not "*2"');
  assert.ok(words.includes('Your AI tools (2)'));
  assert.equal(empty.tab.querySelector('.cust-search'), null, 'nothing to filter, so no filter box');
  assert.equal(empty.tab.querySelector('.cust-pills'), null, 'nor kind buttons');

  const skills = [{ name: 'code-audit', title: 'Code audit', builtin: false, state: {} }];
  const narrowed = addonsPage({ view: 'skills', cust: { clients, skills }, lets: { custSkillFilter: 'builtin' }, globals: { customizationSkillRow: () => pageNode('div') } });
  await narrowed.renderMcp();
  assert.ok(textOf(narrowed.tab).includes('No skills match'), 'Built-in with none built in is a miss');
  assert.ok(!textOf(narrowed.tab).includes('No skills yet.'));
  assert.ok(narrowed.tab.querySelector('.cust-pills'), 'the kind buttons are there to change it');
});

test('Browse names a tool whose list could not be read above its MCP servers', async () => {
  const unreadable = [{ clientId: 'codex', clientName: 'Codex', line: 'Not known which MCP servers Codex has: Switchboard could not read its config.' }];
  const panel = pageNode('div');
  const { renderMcpBrowse } = loadPage(['MARK', 'addonsEmptyText', 'addonsEmptyRow', 'mcpUnreadableRows', 'renderSeqs', 'beginRender', 'isCurrentRender', 'renderMcpBrowse'], ['renderMcpBrowse'], {
    globals: { sb: { mcpBrowse: async () => ({ total: 0, matched: 0, categories: [], servers: [], unreadable }) }, mcpRow: () => pageNode('div') },
    lets: { browseQuery: '', mcpCategory: '' },
  });
  await renderMcpBrowse(panel, TWO);
  assert.ok(textOf(panel).includes('Not known which MCP servers Codex has'));
  assert.ok(textOf(panel).includes('No MCP servers to show.'), 'and the empty list still says so');
});

// ---- Browse, drawn whole: both catalogues under one Type list and one search box ----

const BROWSE_PAGE = ['MARK', 'renderSeqs', 'beginRender', 'isCurrentRender', 'mcpError', 'addonsEmptyText', 'addonsEmptyRow', 'addonsInput',
  'mcpUnreadableRows', 'marketplaceSourceLabel', 'customizationMarketplaceRow', 'browseSections', 'renderAddonsBrowse',
  'renderCustomizationsMarketplace', 'renderMcpBrowse'];

function browsePage({ type = 'all', query = '', source = 'all', market = {}, catalog = {}, install } = {}) {
  const calls = { market: [], catalog: [], toasts: [], tabs: [], redraws: 0, added: [], details: [], installs: [], timers: [] };
  const panel = pageNode('div');
  const page = loadPage(BROWSE_PAGE, ['renderAddonsBrowse'], {
    lets: { browseType: type, browseQuery: query, browseSearchTimer: null, mktSource: source, mcpCategory: '' },
    globals: {
      sb: {
        customizationsMarketplace: async (opts) => {
          calls.market.push(opts);
          return { total: 2, kindTotal: 2, matched: 1, items: [{ name: 'code-audit', title: 'Code audit', kind: 'skill', sources: ['anthropic'] }], ...market };
        },
        mcpBrowse: async (opts) => {
          calls.catalog.push(opts);
          return { total: 3, matched: 1, categories: [{ name: 'Monitoring', count: 1 }], servers: [{ name: 'sentry', label: 'Sentry' }], ...catalog };
        },
        customizationsInstall: install ?? (async (spec) => { calls.installs.push(spec); return { name: spec.target, clients: ['claude', 'codex'] }; }),
      },
      mcpRow: (s) => { const row = pageNode('div'); row.className = 'mcp-row'; row.innerHTML = s.label; return row; },
      mcpAddToMyTools: (name) => calls.added.push(name),
      openMarketplaceOverviewModal: (item, a, b, done) => { calls.details.push(item.name); done(); },
      toast: (m) => calls.toasts.push(m),
      openTab: (t) => calls.tabs.push(t),
      renderMcp: () => { calls.redraws++; },
      setTimeout: (fn) => { calls.timers.push(fn); return calls.timers.length; },
      clearTimeout: (id) => { if (id) calls.timers[id - 1] = null; },
    },
  });
  return { ...page, panel, calls, draw: () => page.renderAddonsBrowse(panel, TWO, TWO) };
}

test('Browse on All shows the search box, the Type list, skills and plugins with their count, and MCP servers with theirs', async () => {
  const page = browsePage({ query: 'audit' });
  await page.draw();
  const words = textOf(page.panel);
  const q = page.panel.querySelector('input');
  // Only a short example sits inside the box, so it is never cut; the whole sentence is its
  // name for a screen reader.
  assert.equal(q.placeholder, 'Search by name or word...');
  assert.equal(q.getAttribute('aria-label'), 'Search skills, plugins and MCP servers');
  assert.equal(q.value, 'audit', 'the search a person typed is still there after a redraw');
  const type = page.panel.querySelector('#browseType');
  assert.deepEqual(type.options.map((o) => [o.value, o.text]), [['all', 'All'], ['skill', 'Skills'], ['plugin', 'Plugins'], ['mcp', 'MCP servers']]);
  assert.equal(type.value, 'all');
  assert.ok(words.includes('Skills and plugins'), 'the first heading');
  const where = page.panel.querySelector('[aria-label="Where from"]');
  assert.deepEqual(where.options.map((o) => o.text), ['All trusted sources', 'Google Antigravity', 'Anthropic Claude', 'OpenAI Codex', 'Official MCP Registry']);
  assert.ok(buttonNamed(page.panel, 'Install from GitHub'), 'with the GitHub box');
  assert.ok(all(page.panel).find((n) => n.tag === 'input' && n.placeholder === 'GitHub owner/repo or link'));
  assert.ok(words.includes('1 of 2 skills and plugins matches'), 'a search counts what matched out of all');
  assert.ok(words.includes('Code audit'), 'the card is drawn');
  assert.ok(words.includes('Anthropic Claude'), 'naming the catalogue that vouches for it, once, as its pill');
  assert.ok(!words.includes('trusted: Anthropic Claude'), 'and not a second time under the title');
  assert.deepEqual(page.panel.querySelectorAll('h2').map((h) => h.innerHTML), ['Skills and plugins', 'MCP servers'], 'one heading over each list');
  assert.deepEqual(page.panel.querySelector('[aria-label="Category"]').options.map((o) => o.text), ['All categories', 'Monitoring (1)']);
  assert.ok(words.includes('1 of 3 servers match'));
  assert.ok(words.includes('Sentry'), 'the server row is drawn');
  assert.deepEqual(page.calls.market, [{ query: 'audit', source: 'all', kind: 'skills-and-plugins' }]);
  assert.deepEqual(page.calls.catalog, [{ query: 'audit', category: '' }]);
});

test('the count of skills and plugins on Browse agrees with its numbers, so one reads in the singular', async () => {
  const one = browsePage({ type: 'skill', market: { items: [{ name: 'code-audit', title: 'Code audit', kind: 'skill', sources: ['anthropic'] }], total: 1, kindTotal: 1, matched: 1 } });
  await one.draw();
  assert.ok(textOf(one.panel).includes('1 skill'), 'one skill in all is "1 skill"');
  assert.ok(!textOf(one.panel).includes('1 skills'));
  const searched = browsePage({ type: 'plugin', query: 'x', market: { total: 1, kindTotal: 1, matched: 1 } });
  await searched.draw();
  assert.ok(textOf(searched.panel).includes('1 of 1 plugin matches'));
  const two = browsePage({ query: 'x', market: { total: 5, kindTotal: 5, matched: 2 } });
  await two.draw();
  assert.ok(textOf(two.panel).includes('2 of 5 skills and plugins match'), 'two that match take the plural verb');
});

test('without a search, Browse counts everything, and an empty catalogue says so', async () => {
  const page = browsePage({ market: { items: [], total: 0, kindTotal: 0 }, catalog: { servers: [], total: 0 } });
  await page.draw();
  const words = textOf(page.panel);
  assert.ok(words.includes('0 skills and plugins'));
  assert.ok(words.includes('0 servers'));
  assert.ok(words.includes(addonsEmpty('market')), 'the skills list says it is empty');
  assert.ok(words.includes('No MCP servers to show.'), 'and so does the server list');
});

function addonsEmpty(kind) {
  const { addonsEmptyText } = loadPage(['addonsEmptyText'], ['addonsEmptyText']);
  return addonsEmptyText(kind, '').title;
}

test('the Type list redraws Browse with the kind chosen, and each kind shows only its own lists', async () => {
  const page = browsePage();
  await page.draw();
  const type = page.panel.querySelector('#browseType');
  type.value = 'mcp';
  for (const fn of type.handlers.change) fn();
  assert.equal(page.vars().browseType, 'mcp');
  assert.equal(page.calls.redraws, 1, 'the page is drawn again');

  const servers = browsePage({ type: 'mcp' });
  await servers.draw();
  assert.ok(!textOf(servers.panel).includes('Skills and plugins'), 'MCP servers only');
  assert.equal(servers.calls.market.length, 0);
  const skills = browsePage({ type: 'skill' });
  await skills.draw();
  assert.equal(skills.calls.catalog.length, 0, 'Skills shows no servers');
  assert.equal(skills.calls.market[0].kind, 'skill');
  assert.ok(textOf(skills.panel).includes('2 skills'), 'and counts skills by name');
});

test('typing in Browse waits a moment, then redraws both lists with the words typed', async () => {
  const page = browsePage();
  await page.draw();
  const q = page.panel.querySelector('input');
  q.value = 'sentry';
  for (const fn of q.handlers.input) fn();
  q.value = 'sentry';
  for (const fn of q.handlers.input) fn();
  assert.equal(page.vars().browseQuery, 'sentry');
  const waiting = page.calls.timers.filter(Boolean);
  assert.equal(waiting.length, 1, 'one redraw waits, however fast the typing');
  await waiting[0]();
  await settle();
  assert.deepEqual(page.calls.market.at(-1).query, 'sentry');
  assert.deepEqual(page.calls.catalog.at(-1).query, 'sentry');
});

test('a source or category chosen on Browse redraws that list with it', async () => {
  const page = browsePage();
  await page.draw();
  const where = page.panel.querySelector('[aria-label="Where from"]');
  where.value = 'openai';
  for (const fn of where.handlers.change) await fn();
  await settle();
  assert.equal(page.vars().mktSource, 'openai');
  assert.equal(page.calls.market.at(-1).source, 'openai');
  assert.ok(textOf(page.panel).includes('1 of 2 skills and plugins matches'), 'a source counts as a filter');
  const cat = page.panel.querySelector('[aria-label="Category"]');
  cat.value = 'Monitoring';
  for (const fn of cat.handlers.change) await fn();
  await settle();
  assert.equal(page.calls.catalog.at(-1).category, 'Monitoring');
});

test('Install on a Browse card installs it into every tool, says so, and opens Skills; a failure says why and lets it be pressed again', async () => {
  const page = browsePage();
  await page.draw();
  await buttonNamed(page.panel, 'Install').click();
  assert.deepEqual(page.calls.installs, [{ target: 'code-audit', clients: ['claude', 'codex'] }]);
  assert.deepEqual(page.calls.toasts, ['Installed Code audit into 2 tools.']);
  assert.deepEqual(page.calls.tabs, ['mcp:skills']);
  await buttonNamed(page.panel, 'Details').click();
  assert.deepEqual(page.calls.details, ['code-audit'], 'Details opens the overview');
  assert.deepEqual(page.calls.tabs, ['mcp:skills', 'mcp:skills'], 'and after an install there, Skills');

  const failing = browsePage({ install: async () => { throw new Error('no such repository'); } });
  await failing.draw();
  const btn = buttonNamed(failing.panel, 'Install');
  await btn.click();
  assert.equal(failing.calls.toasts.length, 1);
  assert.equal(btn.disabled, false, 'it can be pressed again');
  assert.equal(btn.innerHTML, 'Install');
});

test('Install from GitHub asks for an address first, then installs it into every tool', async () => {
  const page = browsePage();
  await page.draw();
  const gh = buttonNamed(page.panel, 'Install from GitHub');
  // The box sits on its own wrapping line under the heading, on the card colour, so it reads
  // as a field to type into rather than a second heading.
  const box = all(page.panel).find((n) => n.tag === 'input' && n.placeholder === 'GitHub owner/repo or link');
  assert.equal(box.parent, gh.parent, 'the box and its button share one bar');
  assert.deepEqual({ ...gh.parent.style }, { flexWrap: 'wrap', gap: 'var(--sp-3)', marginTop: '0', marginBottom: 'var(--sp-4)' });
  assert.equal(box.style.background, 'var(--card)');
  assert.equal(box.style.color, 'var(--ink)');
  await gh.click();
  assert.deepEqual(page.calls.toasts, ['Enter a GitHub owner/repo or URL first.']);
  assert.deepEqual(page.calls.installs, []);
  all(page.panel).find((n) => n.tag === 'input' && n.placeholder === 'GitHub owner/repo or link').value = ' owner/repo ';
  await gh.click();
  assert.deepEqual(page.calls.installs, [{ target: 'owner/repo', clients: ['claude', 'codex'] }]);
  assert.equal(page.calls.toasts[1], 'Installed owner/repo into 2 tools.');
  assert.deepEqual(page.calls.tabs, ['mcp:skills']);
});

test('an MCP server card on Browse adds it to my tools rather than installing it', async () => {
  const page = browsePage({ market: { items: [{ name: 'sentry', title: 'Sentry', kind: 'mcp-remote' }] } });
  await page.draw();
  await buttonNamed(page.panel, 'Add to my tools').click();
  assert.deepEqual(page.calls.added, ['sentry']);
  assert.deepEqual(page.calls.installs, []);
});

// ---- Rules, drawn whole: Set up, the rule file line, each tool's rules file, custom agents ----

function setupEnv(sb = {}) {
  const calls = { toasts: [], redraws: 0 };
  const page = loadPage([...SETUP, 'mcpError', 'openRulesSetup'], ['rulesSetupBox', 'rulesSetupRow'], {
    lets: { rulesSetupOpen: true },
    globals: { sb, toast: (m) => calls.toasts.push(m), renderMcp: async () => { calls.redraws++; } },
  });
  return { ...page, calls };
}

test('the Set up box is headed by what it lists, waits while a file is chosen, and closes once one is added', async () => {
  let finish;
  const { rulesSetupBox, vars, calls } = setupEnv({ rulesAddSource: () => new Promise((resolve) => { finish = resolve; }) });
  const plan = planOf([{ clientId: 'codex', clientNames: ['Codex'], shown: '~/.codex/AGENTS.md', action: 'replace' }]);
  const box = rulesSetupBox(plan);
  assert.ok(textOf(box).includes(plan.title), 'the heading is the plan\'s own title');
  const choose = buttonNamed(box, 'Choose a rule file...');
  const pressed = choose.click();
  assert.equal(choose.disabled, true, 'it cannot be pressed twice while the chooser is open');
  finish({ ok: true });
  await pressed;
  assert.equal(vars().rulesSetupOpen, false, 'the box closes once a file is added');
  assert.equal(calls.redraws, 1);
});

test('a rule file that could not be added says why and leaves Set up open; Cancel closes it', async () => {
  const { rulesSetupBox, vars, calls } = setupEnv({ rulesAddSource: async () => { throw new Error('Error invoking remote method: the folder is gone'); } });
  const box = rulesSetupBox(planOf([]));
  await buttonNamed(box, 'Choose a rule file...').click();
  assert.equal(calls.toasts.length, 1, 'the failure is said');
  assert.equal(vars().rulesSetupOpen, true, 'and Set up stays open');
  await buttonNamed(box, 'Cancel').click();
  assert.equal(vars().rulesSetupOpen, false);
  assert.equal(calls.redraws, 2, 'Cancel redraws the page without the box');
});

test('Set up opens its box and brings it into view', async () => {
  const box = pageNode('div');
  box.className = 'rules-setup';
  const tab = pageNode('div');
  tab.id = 'tab-mcp';
  tab.appendChild(box);
  const page = loadPage([...SETUP, 'openRulesSetup'], ['rulesSetupRow'], { lets: { rulesSetupOpen: false }, roots: [tab], globals: { renderMcp: async () => {} } });
  await buttonNamed(page.rulesSetupRow(), 'Set up').click();
  await settle();
  assert.equal(page.vars().rulesSetupOpen, true);
  assert.equal(box.scrolled, true, 'scrolled to');
});

test('with no rule file known, Rules offers Set up at once, with its box when open', async () => {
  const page = addonsPage({ view: 'rules', lets: { rulesSetupOpen: true }, sb: { sharedFolderState: async () => ({ rulesSources: [] }) } });
  await page.renderMcp();
  assert.ok(textOf(page.tab).includes('Shared rules: off.'));
  assert.ok(page.tab.querySelector('.rules-setup'), 'the box is drawn');
  assert.ok(!textOf(page.tab).includes('Checking...'), 'without waiting on the rules state');
});

test('with rule files chosen, Rules says whether every tool is in step and offers Sync now, which says how it went', async () => {
  const toasts = [];
  const tones = [];
  let answer = { targets: [{ action: 'same' }] };
  const page = addonsPage({
    view: 'rules',
    sb: {
      sharedFolderState: async () => ({ rulesSources: ['~/.ai/rules/global.md'] }),
      rulesState: async () => ({ sources: ['global.md'], targets: [{ action: 'same' }, { action: 'same' }] }),
      rulesSync: async () => { if (answer instanceof Error) throw answer; return answer; },
    },
    // globals: { toast: (m) => toasts.push(m) },
    globals: { toast: (m, tone) => { toasts.push(m); tones.push(tone); } },
  });
  await page.renderMcp();
  await settle();
  const row = page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Built from your rule files'));
  assert.equal(row.className, 'hc ok', 'in step is marked ok');
  assert.equal(row.firstChild.innerHTML, '&#10003;');
  assert.ok(textOf(row).includes('1 source file · all 2 rules files in step'));
  const sync = buttonNamed(row, 'Sync now');
  assert.ok(sync, 'Sync now is offered');
  await sync.click();
  assert.equal(sync.disabled, true, 'it cannot be pressed again while it runs');
  assert.deepEqual(toasts, ['Rules synced to every tool.']);
  answer = { targets: [{ action: 'failed', file: 'X:/one/AGENTS.md' }] };
  await sync.click();
  assert.equal(toasts[1], 'Could not write 1 rules file: X:/one/AGENTS.md');
  answer = new Error('Error invoking remote method: the disk is full');
  await sync.click();
  assert.equal(toasts.length, 3, 'a failure is said too');
  answer = { error: 'A rule file is missing: X:/rules/global.md', targets: [] };
  await sync.click();
  assert.equal(toasts[3], 'A rule file is missing: X:/rules/global.md');
  assert.deepEqual(tones, ['ok', 'bad', 'bad', 'bad'], 'files not written is drawn as not working, never with the green edge of something done');
});

test('Skills, Sync now: copies it could not write, or an error, are said with the not-working edge', async () => {
  const said = [];
  let answer = { targets: [{ action: 'same' }] };
  const page = addonsPage({
    view: 'skills',
    sb: {
      sharedFolderState: async () => ({ rulesSources: [] }),
      skillsSyncState: async () => ({ skills: [{ name: 'one' }], targets: [{ action: 'same' }] }),
      skillsSync: async () => answer,
    },
    globals: { toast: (m, tone) => said.push([m, tone]) },
  });
  await page.renderMcp();
  await settle();
  const sync = buttonNamed(page.tab, 'Sync now');
  assert.ok(sync, 'Sync now is offered');
  await sync.click();
  answer = { targets: [{ action: 'failed', path: 'X:/one/skills/one' }, { action: 'failed', path: 'X:/two/skills/one' }] };
  await sync.click();
  answer = { error: 'The shared AI folder cannot be read.', targets: [] };
  await sync.click();
  assert.deepEqual(said, [
    ['Skills synced to every tool.', 'ok'],
    ['Could not write 2 skill copies: X:/one/skills/one, X:/two/skills/one', 'bad'],
    ['The shared AI folder cannot be read.', 'bad'],
  ]);
});

test('each tool\'s rules file is listed with Open file when it exists, and the empty list offers Open Tools', async () => {
  const opened = [];
  const tabs = [];
  const instructionFiles = [
    { clientName: 'Codex', fileName: 'AGENTS.md', exists: true, sizeBytes: 12, preview: '# My rules', path: 'X:/home/.codex/AGENTS.md' },
    { clientName: 'Claude Code', fileName: 'CLAUDE.md', exists: false, path: 'X:/home/.claude/CLAUDE.md' },
  ];
  const page = addonsPage({ view: 'rules', cust: { rules: { instructionFiles } }, sb: { openPath: (p) => opened.push(p) } });
  await page.renderMcp();
  const words = textOf(page.tab);
  assert.ok(words.includes("Each tool's rules file (2)"));
  assert.ok(words.includes('Not created yet in X:/home/.claude/CLAUDE.md'));
  const buttonsHere = page.tab.querySelectorAll('button').filter((b) => b.innerHTML === 'Open file');
  assert.equal(buttonsHere.length, 1, 'only the file that exists can be opened');
  await buttonsHere[0].click();
  assert.deepEqual(opened, ['X:/home/.codex/AGENTS.md']);

  const empty = addonsPage({ view: 'rules', globals: { openTab: (t) => tabs.push(t) } });
  await empty.renderMcp();
  assert.ok(textOf(empty.tab).includes("Each tool's rules file (0)"));
  await buttonNamed(empty.tab, 'Open Tools').click();
  assert.deepEqual(tabs, ['providers']);
});

test('custom agents are listed with their model and can be switched per tool, which says so', async () => {
  const toasts = [];
  const set = [];
  let toggle = null;
  let custReads = 0;
  const page = addonsPage({
    view: 'rules',
    without: ['customizationProviderControl'],
    sb: {
      customizationsSetAgent: async (...a) => { set.push(a); },
      customizationsState: async () => { custReads++; return { clients: TWO, plugins: [], skills: [], agents: [{ name: 'reviewer', title: 'Reviewer', description: 'Reads diffs' }], rules: { instructionFiles: [] } }; },
    },
    globals: {
      toast: (m) => toasts.push(m),
      customizationProviderControl: (item, clients, onToggle) => { toggle = onToggle; const n = pageNode('div'); n.innerHTML = 'switches'; return n; },
    },
  });
  await page.renderMcp();
  const words = textOf(page.tab);
  assert.ok(words.includes('Custom agents (1)'));
  assert.ok(words.includes('Reviewer<span>model: inherit &middot; Reads diffs</span>'));
  const agentRow = page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Reviewer'));
  assert.equal(agentRow.firstChild.innerHTML, '&#10003;', 'ticked');
  assert.ok(words.includes('switches'), 'with its per-tool switches');
  const btn = pageNode('button');
  await toggle(TWO[1], true, btn);
  assert.deepEqual(set, [['reviewer', 'codex', true]]);
  assert.equal(btn.disabled, true, 'the switch waits while it works');
  assert.deepEqual(toasts, ['Turned the agent reviewer on in Codex.']);
  await settle();
  assert.equal(custReads, 2, 'a switch that worked draws the page again, so the row shows its new state');
  await toggle(TWO[1], false, btn, { silent: true });
  assert.equal(toasts.length, 1, 'a silent switch says nothing');
  await settle();
  assert.equal(custReads, 2, 'and a silent one leaves the drawing to whoever asked for it');

  const none = addonsPage({ view: 'rules' });
  await none.renderMcp();
  assert.ok(textOf(none.tab).includes('Custom agents (0)'));
  assert.ok(textOf(none.tab).includes(addonsEmpty('agents')), 'the empty list says what agents are for');
});

// ---- MCP servers and Skills & plugins: the parts of each page a person uses ----

test('the fold of missing MCP tools names them, is the one fold control, says when it is open, and each row offers Get it', async () => {
  const opened = [];
  const page = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers: [], local: [], clients: THREE }), openExternal: (u) => opened.push(u) } });
  await page.renderMcp();
  const toggle = page.tab.querySelector('.fold-row');
  assert.equal(toggle.className, 'fold fold-row');
  assert.equal(toggle.querySelector('.fold-label').innerHTML, '1 more tool that takes MCP servers');
  assert.ok(toggle.querySelector('.fold-chevron'), 'the chevron that says it opens');
  assert.equal(toggle.querySelector('.fold-hint').innerHTML, 'Junie', 'the folded tools are named');
  await toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'a screen reader hears that it opened');
  assert.equal(toggle.querySelector('.fold-label').innerHTML, '1 more tool that takes MCP servers', 'the label is the same open');
  assert.ok(page.tab.querySelector('.tool-shelf').className.includes('fold-body'), 'the opened list is set apart');
  const row = page.tab.querySelector('.tool-shelf').querySelector('.hc');
  assert.equal(row.firstChild.innerHTML, 'i', 'marked as information');
  await buttonNamed(page.tab.querySelector('.tool-shelf'), 'Get it').click();
  assert.deepEqual(opened, ['https://www.jetbrains.com/junie/']);
});

test('with no MCP tool here, each missing tool is marked and its Get it opens the vendor site', async () => {
  const opened = [];
  const page = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers: [], local: [], clients: [THREE[2]] }), openExternal: (u) => opened.push(u) } });
  await page.renderMcp();
  const row = page.tab.querySelectorAll('.hc').find((n) => textOf(n).includes('Junie'));
  assert.equal(row.firstChild.innerHTML, 'i');
  await buttonNamed(row, 'Get it').click();
  assert.deepEqual(opened, ['https://www.jetbrains.com/junie/']);
});

test('Add your own has its three boxes and the add buttons under its heading', async () => {
  const page = addonsPage({ view: 'mcp' });
  await page.renderMcp();
  const form = page.tab.querySelector('.mcp-add-form');
  assert.ok(form, 'the form is drawn');
  // Each box has a short label above it and only a short example inside (fieldBox).
  assert.deepEqual(form.querySelectorAll('input').filter((n) => n.placeholder).map((n) => n.placeholder),
    ['For example my-tracker', 'https://.../mcp or a command', 'For a command']);
  assert.deepEqual(form.querySelectorAll('.field-label').map((n) => n.innerHTML), ['Name', 'Address or command', 'Extra arguments (optional)']);
  assert.ok(buttonNamed(form, 'Add to my tools'), 'with the button that adds it');
  assert.equal(form.querySelector('.field').style.flex, '1 1 180px', 'each box keeps its width on the row');
});

test('the filter box keeps what was typed and filters as a person types', async () => {
  const servers = [{ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'off' } }];
  const page = addonsPage({ view: 'mcp', sb: { mcpState: async () => ({ servers, local: [], clients: TWO }) } });
  page.custInstalledQuery.mcp = 'sen';
  await page.renderMcp();
  const box = page.tab.querySelector('.cust-search');
  assert.equal(box.value, 'sen');
  assert.equal(box.placeholder, 'Filter MCP servers...');
  box.value = 'zzz';
  for (const fn of box.handlers.input) fn();
  await settle();
  assert.equal(page.custInstalledQuery.mcp, 'zzz');
  assert.ok(textOf(page.tab).includes('No MCP servers match'), 'and the page is drawn again with it');
});

test('an empty plugins list\'s Browse opens Browse on plugins, and the skill kind buttons sort the list', async () => {
  const tabs = [];
  const skills = [{ name: 'code-audit', title: 'Code audit', builtin: false, state: {} }];
  const page = addonsPage({ view: 'skills', cust: { skills }, globals: { openTab: (t) => tabs.push(t), customizationSkillRow: () => pageNode('div') } });
  await page.renderMcp();
  await buttonNamed(page.tab, 'Browse').click();
  assert.deepEqual(tabs, ['mcp:browse-plugins']);
  const pills = page.tab.querySelector('.cust-pills');
  assert.deepEqual(pills.children.map((b) => b.innerHTML), ['All (1)', 'Custom / Global (1)', 'Built-in (0)']);
  await buttonNamed(pills, 'Built-in (0)').click();
  await settle();
  assert.equal(page.vars().custSkillFilter, 'builtin');
  assert.ok(textOf(page.tab).includes('No skills match'), 'the list is drawn again for that kind');
});

// ---- The pieces every MCP row and the add form are built from ----

test('the box after Add to my tools is read out, marks each line, and says when nothing was tried', () => {
  const { mcpAddResultBox } = mcpEnv();
  const box = mcpAddResultBox({ title: 'Sentry', results: [{ outcome: 'added', signIn: 'none', line: 'Codex: added.' }] }, () => {});
  assert.equal(box.getAttribute('role'), 'status', 'a screen reader reads it out when it appears');
  const line = box.querySelector('.mcp-added-line');
  assert.equal(line.firstChild.innerHTML, '&#10003;', 'an added line is ticked');
  const none = mcpAddResultBox({ title: 'Sentry', results: [] }, () => {});
  assert.ok(textOf(none).includes('Nothing was added: no tool was chosen, or none of your tools takes MCP servers.'));
});

test('Choose tools is the one fold control: it opens real ticks, keeps its label, and Add says which tools it will use', async () => {
  const { mcpAddControl } = mcpEnv();
  const control = mcpAddControl({ name: 'sentry', cannot: {} }, TWO);
  const choose = buttonNamed(control, 'Choose tools');
  assert.equal(choose.className, 'fold');
  await choose.click();
  assert.equal(buttonName(choose), 'Choose tools', 'the same label open');
  assert.equal(choose.getAttribute('aria-expanded'), 'true');
  assert.ok(buttonNamed(control, 'Add to the chosen tools'), 'Add says it uses the ticks');
  assert.ok(control.querySelectorAll('input').every((t) => t.type === 'checkbox'), 'each tool is a tick box');
  await choose.click();
  assert.equal(choose.getAttribute('aria-expanded'), 'false');
  assert.ok(buttonNamed(control, 'Add to my tools'), 'closed again, every tool');
});

test('in the Add your own form the ticks and the buttons take a line of their own under the boxes, ticks first', () => {
  const rules = rulesOf(styleOf(pageText('window')));
  const line = rules.find((r) => r.head === '.mcp-add-form > .mcp-add');
  assert.equal(line?.decls.flex, '1 1 100%');
  assert.equal(rules.find((r) => r.head === '.mcp-add-form > .mcp-add > .mcp-choose')?.decls.order, '-1');
});

test('Add to my tools with nothing chosen changes nothing; a failure says why and gives the button back; success says it went', async () => {
  const calls = { added: [], toasts: [], tabs: [] };
  const { mcpAddToMyTools } = loadPage(MCP_ROW, ['mcpAddToMyTools'], {
    lets: { mcpLastAdd: null },
    globals: {
      sb: { mcpAddToTools: async (name) => { if (name === 'broken') throw new Error('Error invoking remote method: the window lost its connection'); calls.added.push(name); return { results: [] }; } },
      toast: (m) => calls.toasts.push(m),
      openTab: (t) => calls.tabs.push(t),
    },
  });
  assert.equal(await mcpAddToMyTools('sentry', []), false);
  assert.deepEqual(calls.added, [], 'no tool was asked');
  assert.deepEqual(calls.toasts, ['Tick at least one tool first.']);
  const btn = pageNode('button');
  btn.textContent = 'Add to my tools';
  assert.equal(await mcpAddToMyTools('broken', null, btn), false);
  assert.equal(calls.toasts.length, 2, 'the failure is said');
  assert.equal(btn.disabled, false, 'the button can be pressed again');
  assert.equal(btn.textContent, 'Add to my tools');
  assert.equal(await mcpAddToMyTools('sentry', null), true, 'a finished add says so to whoever pressed');
  assert.deepEqual(calls.tabs, ['mcp:mcp']);
});

test('Add your own adds a typed server in one press, and a server that cannot be saved stops there and says why', async () => {
  const { mcpAddControl, mcpOwnServerStart, calls } = mcpEnv();
  const typed = ['tracker', 'https://mcp.example.com/mcp', ''];
  await buttonNamed(mcpAddControl(null, TWO, mcpOwnServerStart(() => typed)), 'Add to my tools').click();
  assert.deepEqual(calls.added, [['tracker', null]], 'saved and added in the same press');

  const refused = mcpEnv({ sb: { mcpAdd: async () => { throw new Error('Error invoking remote method: invalid server name'); } } });
  await buttonNamed(refused.mcpAddControl(null, TWO, refused.mcpOwnServerStart(() => ['Bad Name', 'https://mcp.example.com/mcp', ''])), 'Add to my tools').click();
  assert.equal(refused.calls.toasts.length, 1, 'the reason is said');
  assert.deepEqual(refused.calls.added, [], 'and nothing is added to any tool');
});

test('Turn on for all says so when every tool that can use the server has it already', async () => {
  const { mcpProviderControl, calls } = mcpEnv();
  const control = mcpProviderControl({ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'ready' } }, TWO, () => {});
  const all = buttonNamed(control, 'Turn on for all');
  if (all) {
    await all.click();
    assert.deepEqual(calls.toasts, ['Sentry is already on in every tool that can use it.']);
    assert.deepEqual(calls.added, [], 'nothing is asked of any tool');
    assert.equal(all.disabled, false, 'and the button stays usable');
  }
  const half = mcpProviderControl({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'off' } }, TWO, () => {});
  const btn = buttonNamed(half, 'Turn on for all');
  await btn.click();
  assert.equal(btn.disabled, true, 'a finished add leaves it pressed until the page is drawn again');
});

test('a row\'s tool that cannot take a server is greyed and says why on hover', () => {
  const { mcpProviderControl } = mcpEnv();
  const control = mcpProviderControl({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, only: ['claude'], state: { claude: 'off', codex: 'off' } }, TWO, () => {});
  const codex = all(control).find((n) => n.className.startsWith('cust-pop-item') && textOf(n).includes('Codex'));
  assert.equal(codex.disabled, true);
  assert.ok(codex.title.length > 0, 'with the reason');
});

test('turning a server on in one tool from its chip goes through Add to my tools, with core\'s line', async () => {
  const { mcpRow, calls } = mcpEnv();
  const row = mcpRow({ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { claude: 'ready', codex: 'off' } }, TWO, () => {}, { togglable: true });
  const chip = all(row).find((n) => n.tag === 'button' && /Codex/.test(n.innerHTML) && !n.className.startsWith('cust-pop-item'))
    ?? all(row).find((n) => n.className.startsWith('cust-pop-item') && textOf(n).includes('Codex'));
  await chip.click();
  assert.deepEqual(calls.added, [['sentry', ['codex']]]);
  assert.deepEqual(calls.toasts, ['codex: added.']);
});

test('an MCP row offers its actions, which open and close a list of what the server lets a tool do', async () => {
  const { mcpRow } = mcpEnv({ sb: { mcpServerTools: async () => ({ count: 1, tools: [{ name: 'search_issues', description: 'Find issues' }] }) } });
  const row = mcpRow({ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, toolCount: 1, state: { claude: 'ready' } }, TWO, () => {});
  const actions = buttonNamed(row, '1 action');
  assert.ok(actions, 'the count is a button');
  await actions.click();
  const drawer = row.querySelector('.mcp-tools-drawer');
  assert.ok(drawer.innerHTML.includes('<b>search_issues</b> &middot; Find issues'));
  await actions.click();
  assert.equal(row.querySelector('.mcp-tools-drawer'), null, 'a second press closes it');
});

test('a skill or agent chip names the tool with its account count in words', () => {
  const { customizationClientChip } = loadPage(['MARK', 'toolAccountsSuffix', 'customizationClientChip'], ['customizationClientChip']);
  const chip = customizationClientChip({ name: 'code-audit', state: { claude: 'on' } }, { id: 'claude', name: 'Claude Code', accountCount: 2 }, () => {});
  assert.equal(chip.innerHTML, '&#10003; Claude Code (2 accounts)');
});

test('Details on an MCP server adds it through Add to my tools and closes, without a second "installed" step', async () => {
  const added = [];
  let after = 0;
  const { openMarketplaceOverviewModal, document } = loadPage(['MARK', 'mcpError', 'marketplaceSourceLabel', 'openMarketplaceOverviewModal'], ['openMarketplaceOverviewModal'], {
    globals: { sb: { openExternal: () => {} }, toast: () => {}, mcpAddToMyTools: async (...a) => { added.push(a); return true; } },
  });
  openMarketplaceOverviewModal({ name: 'sentry', title: 'Sentry', kind: 'mcp-remote', url: 'https://mcp.sentry.dev/mcp' }, TWO, [], () => { after++; });
  const backdrop = document.body.lastChild;
  await buttonNamed(backdrop, 'Add to the chosen tools').click();
  assert.equal(added.length, 1, 'added once');
  assert.equal(added[0][0], 'sentry');
  assert.equal(document.body.children.includes(backdrop), false, 'the window closed');
  assert.equal(after, 0, 'Add to my tools already shows where it went');
});

test('Browse drawn again keeps the source a person chose', async () => {
  const page = browsePage({ source: 'openai' });
  await page.draw();
  assert.equal(page.panel.querySelector('[aria-label="Where from"]').value, 'openai');
});

test('Sync now and an agent switch each draw Rules again, and a failed switch says why', async () => {
  let stateReads = 0;
  let custReads = 0;
  const toasts = [];
  let toggle = null;
  const page = addonsPage({
    view: 'rules',
    without: ['customizationProviderControl'],
    cust: { agents: [{ name: 'reviewer' }] },
    sb: {
      sharedFolderState: async () => ({ rulesSources: ['~/.ai/rules/global.md'] }),
      rulesState: async () => { stateReads++; return { sources: ['global.md'], targets: [] }; },
      rulesSync: async () => ({ targets: [] }),
      customizationsState: async () => { custReads++; return { clients: TWO, plugins: [], skills: [], agents: [{ name: 'reviewer' }], rules: { instructionFiles: [] } }; },
      customizationsSetAgent: async () => { throw new Error("Error invoking remote method 'sb:customizationsSetAgent': Error: the file is locked"); },
    },
    globals: {
      toast: (m) => toasts.push(m),
      customizationProviderControl: (item, clients, onToggle) => { toggle = onToggle; return pageNode('div'); },
    },
  });
  await page.renderMcp();
  await settle();
  await buttonNamed(page.tab, 'Sync now').click();
  await settle();
  assert.equal(stateReads, 2, 'the rules line is read again after a sync');
  const before = custReads;
  await toggle(TWO[0], true, pageNode('button'));
  await settle();
  assert.equal(toasts.at(-1), 'the file is locked', 'the reason, without the window\'s own words');
  assert.equal(custReads, before + 1, 'and the page is drawn again');
});

test('a server chip turns the server on in that tool through Add to my tools', async () => {
  const { calls, ...page } = mcpEnv();
  const { mcpChip } = loadPage(MCP_ROW, ['mcpChip'], {
    lets: { mcpLastAdd: null },
    globals: {
      sb: { mcpAddToTools: async (name, ids) => { calls.added.push([name, ids]); return { results: [{ line: 'Codex: added.' }] }; } },
      toast: (m) => calls.toasts.push(m),
      confirm: () => true,
    },
  });
  void page;
  await mcpChip({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, state: { codex: 'off' } }, TWO[1], () => {}).click();
  assert.deepEqual(calls.added, [['sentry', ['codex']]]);
  assert.deepEqual(calls.toasts, ['Codex: added.']);
});

test('a timer no preset names reads as minutes in words', () => {
  const { automationIntervalLabel } = loadPage(['automationIntervalLabel'], ['automationIntervalLabel']);
  assert.equal(automationIntervalLabel(45, []), 'every 45 minutes');
  assert.equal(automationIntervalLabel(1, []), 'every 1 minute');
});

test('hover text on a server row says what Details and the actions button do, and Run now says why it is off', async () => {
  const { mcpRow } = mcpEnv({ sb: { mcpServerTools: async () => ({ tools: [] }) } });
  const row = mcpRow({ name: 'sentry', label: 'Sentry', url: 'https://mcp.sentry.dev/mcp', addable: true, toolCount: 2, state: { claude: 'ready' } }, TWO, () => {});
  assert.equal(buttonNamed(row, 'Details').title, 'Everything about Sentry, with where it points');
  assert.equal(buttonNamed(row, '2 actions').title, 'See the actions Sentry offers');
  assert.match(HTML, /^ {4}runBtn\.title = RUN_NOW_OFF;$/m, 'Run now keeps the reason on hover too');
});

// The drawing code reads and writes these page-level values. The tests hand each one in,
// so this pins that the page itself still declares every one, with the value it starts at.
test('every page-level value the Tools and Add-ons pages keep is declared, with its starting value', () => {
  for (const line of ['let toolShelfOpen = null;', 'let serviceStatusShowAll = false;', 'let mcpLastAdd = null;', 'let rulesSetupOpen = false;',
    'let mcpMissingOpen = false;', "let browseType = 'all';", "let browseQuery = '';", 'let browseSearchTimer = null;']) {
    assert.ok(HTML.split('\n').includes(line), line);
  }
});

// ---- The stylesheet rules this slice added, pinned whole ----

// No test can draw the stylesheet, so each rule the Tools and Add-ons pages added is pinned
// here as written, in runs that sit together in the page. A rule commented out, dropped or
// changed fails this, which a test that asks for one property at a time cannot promise.
const SLICE_STYLE_RUNS = [
  [
    '.panelnote.lead{margin:0 var(--sp-1) var(--sp-1)}',
    '.prov.tool-card{display:grid;grid-template-columns:26px minmax(0,1fr) auto;column-gap:var(--sp-5);row-gap:var(--sp-1);align-items:center;margin:var(--sp-4) 0}',
    '.prov.tool-card .pi{grid-column:1;grid-row:1}',
    '.prov.tool-card .pm{grid-column:2;grid-row:1;display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-2) var(--sp-4);min-width:0}',
    '.prov.tool-card .pm b{display:inline}',
    '.prov.tool-card .pm .ext{margin-left:calc(-1 * var(--sp-2))}',
    '.prov.tool-card .pm .src-pill{font-size:var(--fs-xs);color:var(--muted);white-space:nowrap}',
    '.prov.tool-card .pm .chip{margin:0;white-space:nowrap}',
    '.prov.tool-card .tool-actions{grid-column:3;grid-row:1;display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-2)}',
    '.prov.tool-card .tool-status{grid-column:2 / span 2;grid-row:2;display:flex;align-items:center;gap:var(--sp-4);color:var(--muted);font-size:var(--fs-sm);line-height:1.45}',
    '.prov.tool-card .tool-status-text{flex:1 1 auto;min-width:0}',
    // Inline on purpose: the page's own `.tick` (a tick box with its label) is a flex row,
    // which would put this tick mark on a line of its own above the status words.
    '.prov.tool-card .tool-status .tick{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ok-fill);color:transparent;overflow:hidden;vertical-align:middle;font-size:var(--fs-xs);margin-right:var(--sp-3)}',
    '.prov.tool-card .tool-status .good{color:var(--ink);font-weight:600}',
    // An update on offer is a step, in the accent; amber is kept for what needs the person.
    // '.prov.tool-card .tool-status .step{color:var(--accent)}',
    // Now bold in the plain colour beside its Update button: blue is for buttons, never a state.
    '.prov.tool-card .tool-status .btn{flex:0 0 auto}',
    // "not on PATH": the line saying what to do, and the chip in core's amber.
    '.prov.tool-card .tool-path-note{grid-column:2 / span 2;grid-row:3;color:var(--muted);font-size:var(--fs-sm);line-height:1.45}',
    '.prov.tool-card .pm .chip.warn{background:var(--tone-bg);color:var(--tone)}',
    '.tool-shelf .prov.tool-card{margin:0}',
    '.tool-shelf .panelnote{margin-top:var(--sp-2)}',
  ],
  [
    '.phc-head .phc-title{white-space:normal;overflow:visible;overflow-wrap:anywhere}',
    '.phc-pill{white-space:nowrap}',
    '.phc-row{align-items:flex-start}',
    '.phc-row .phc-name{flex:1 1 auto;min-width:0}',
    '.phc-row .dot{margin:.42em var(--sp-1) 0 0}',
    '.phc-foot span:first-child{white-space:nowrap}',
    '.phc-foot span:last-child{text-align:right}',
  ],
  [
    '.mcp-add{display:flex;flex-direction:column;align-items:flex-end;gap:var(--sp-3);margin-left:auto;max-width:100%}',
    '.mcp-add-buttons{display:flex;align-items:center;gap:var(--sp-5);flex-wrap:wrap;justify-content:flex-end}',
    '.mcp-choose{display:flex;flex-direction:column;gap:var(--sp-2);font-size:var(--fs-sm);max-width:100%}',
    '.mcp-choose[hidden]{display:none}',
    '.mcp-choose-item{display:flex;align-items:flex-start;gap:var(--sp-3);cursor:pointer}',
    '.mcp-choose-item input{margin-top:var(--sp-1)}',
    '.mcp-choose-item.cannot{color:var(--muted);cursor:default}',
    '.mcp-choose-item small{display:block;font-size:var(--fs-sm);color:var(--muted)}',
    '.cust-pop-item small{display:block;font-size:var(--fs-sm);font-weight:400;color:var(--muted)}',
    '.mcp-added{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:var(--sp-4) var(--sp-5);margin:var(--sp-3) 0 var(--sp-5);font-size:var(--fs-md)}',
    '.mcp-added-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:var(--sp-4);margin-bottom:var(--sp-1)}',
    '.mcp-added-line{display:flex;align-items:flex-start;gap:var(--sp-4);margin:var(--sp-3) 0;line-height:1.4;overflow-wrap:anywhere}',
    '.healthfoot.mcp-add-form{flex-wrap:wrap;gap:var(--sp-3);align-items:flex-end}',
    '.mcp-add-form > .mcp-add{flex:1 1 100%;align-items:stretch;margin-left:0}',
    '.mcp-add-form > .mcp-add > .mcp-choose{order:-1}',
    '.hm .linkbtn.mcp-details{display:inline-block;font-size:var(--fs-sm);padding:0;margin-top:var(--sp-1)}',
  ],
  [
    '.rules-setup{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:var(--sp-5) var(--sp-5);margin:var(--sp-3) 0 var(--sp-5);font-size:var(--fs-md);line-height:1.45}',
    '.rules-setup ul{margin:var(--sp-3) 0 var(--sp-4) var(--sp-6);padding:0}',
    '.rules-setup li{margin:var(--sp-1) 0;overflow-wrap:anywhere}',
    '.rules-setup .rules-setup-warn{font-weight:600;margin:var(--sp-4) 0 var(--sp-1)}',
    '.rules-setup .rules-setup-actions{display:flex;gap:var(--sp-4);align-items:center;margin-top:var(--sp-5);flex-wrap:wrap}',
    '.browse-head{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-4);flex-wrap:wrap;margin:var(--sp-5) var(--sp-1) var(--sp-3)}',
    '.browse-head .grouphead{margin:0}',
    '.browse-head select{font:inherit;font-size:var(--fs-sm);padding:var(--sp-1) var(--sp-3);border:1px solid var(--line);border-radius:6px}',
  ],
  // (.btn.btn-off[disabled]: its stronger disabled look is now every disabled button's, .btn[disabled].)
  [
    '.gw-scope-badge{white-space:nowrap}',
    '.gw-table td > .color-dot{margin-right:var(--sp-3)}',
  ],
];

test('every stylesheet rule the Tools and Add-ons pages added is in the page exactly as written', () => {
  const css = HTML.slice(HTML.indexOf('<style>') + '<style>'.length, HTML.indexOf('</style>'));
  const rules = css.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const run of SLICE_STYLE_RUNS) {
    const at = rules.indexOf(run[0]);
    assert.ok(at >= 0, 'found: ' + run[0]);
    assert.deepEqual(rules.slice(at, at + run.length), run, 'the run that starts ' + run[0]);
  }
});
