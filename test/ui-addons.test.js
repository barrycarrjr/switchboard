import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeRulesSetup } from '../core/rules-sync.js';
import { loadPage, makeNode as pageNode, textOf, buttonNamed } from '../test-support/fake-page.js';

/**
 * The Add-ons tab's pages (Rules, Skills & plugins, MCP servers, Browse, Scheduled) are
 * drawn by the single-file page, so these tests lift its helpers out of index.html and
 * run them against a DOM small enough to read. What they protect: an empty list says
 * what it is for and gives one button rather than a command, a filter's miss says only
 * that nothing matches, Set up lists what will change before anything does, and filled
 * blue is kept for the one next step.
 */
const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8');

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
  const src = [lift('el'), lift('esc'), ...names.map(lift), `return { ${exports.join(', ')} };`].join('\n');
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
  ];
  assert.deepEqual(results.map(mcpAddLineLevel), ['warn', 'info', 'info', 'bad', 'ok']);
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
  const parts = ['MARK', ...EMPTY, 'addonsInput', 'automationRunNote', 'automationIntervalLabel', 'RUN_NOW_OFF', 'renderCustomizationsAutomations'];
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
  'mcpOpenDetails', 'mcpActionsLabel', 'mcpRow'];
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
  const page = loadPage(MCP_ROW, ['mcpRow', 'mcpAddControl', 'mcpProviderControl', 'mcpOwnServerStart'], { globals, lets: { mcpLastAdd: null, ...extra.lets } });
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
  'customizationClientChip', 'customizationProviderControl', 'addonsEmptyText', 'addonsEmptyRow', 'addonsInput', 'rulesSourceSummary',
  'skillsSyncSummary', 'rulesSetupView', 'openRulesSetup', 'rulesSetupRow', 'rulesSetupBox', 'mcpMissingShelf', 'renderMcp'];

function addonsPage({ view, cust = {}, sb = {}, lets = {}, globals = {} }) {
  const tab = pageNode('div');
  tab.id = 'tab-mcp';
  const page = loadPage(ADDONS_PAGE, ['renderMcp', 'custInstalledQuery'], {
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

// ---- Quick win 12: Recent activity ----

test('on Recent activity a result label never splits or runs off the card, a place label stays on one line, and the account dot keeps clear of the name', () => {
  const css = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>')).replace(/\/\*[\s\S]*?\*\//g, '');
  const rulesFor = (selector) => [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter((m) => m[1].split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]).join(';');
  // One rounded block: an inline pill that wraps breaks into two half-pills.
  assert.match(rulesFor('.gw-feed-outcome'), /display:\s*inline-block/);
  // Some results are whole sentences; held on one line they run past the card's edge.
  assert.doesNotMatch(rulesFor('.gw-feed-outcome'), /white-space:\s*nowrap/);
  assert.match(rulesFor('.gw-scope-badge'), /white-space:\s*nowrap/);
  assert.match(rulesFor('.gw-table td > .color-dot'), /margin-right:\s*\d/);
});
