import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, holdsSeveralAccounts } from '../core/providers.js';
import { toolSummaries, switchingListView } from '../core/switching-list.js';
import { localModelsState } from '../core/ollama.js';
import { describeRulesSetup } from '../core/rules-sync.js';
import { tempDir } from '../test-support/tempdir.js';
import { loadPage, makeNode, all } from '../test-support/fake-page.js';
import { rulesOf, styleOf, pageText } from '../test-support/stylesheet.js';

/**
 * How much a calm page says before its first real content.
 *
 * In 0.37.0 the first account card on Accounts sat about 397 px down a 761 px window, against
 * about 241 px in 0.36.11, and most of the difference was words: a three-line note about
 * accounts above the cards and a run-out row that took two lines. These tests run the pages'
 * own drawing code on a calm screen (nothing to report) and keep the words drawn above the
 * first card within a bound, and keep the stylesheet's gaps above it within one too, so an
 * explanation or a gap that grows back fails here rather than in a picture.
 *
 * The same held on Command-line tools, Rules, MCP servers, Local models and the empty
 * Switching list: a heading and two or more lines of explanation between the sub-page
 * buttons and the first card or row. Each explanation is now drawn the one way the note
 * about accounts is (noteUnderContent), under the content, and the tests below hold every
 * one of those pages to it.
 */

/**
 * The words a person reads above the first node `isContent` picks, in drawing order. Button
 * labels are left out: the sub-page buttons and the run-out choices are controls, not
 * explanation, and the plan puts them there.
 */
function wordsBefore(panel, isContent) {
  const words = [];
  for (const n of all(panel)) {
    if (isContent(n)) return words;
    if (n.tag === 'button' || n.closest?.('button')) continue;
    const text = String(n.innerHTML ?? '').replace(/<[^>]*>/g, '').trim();
    if (text) words.push({ cls: n.className, text });
  }
  assert.fail('the page drew no content at all');
}

const total = (words) => words.reduce((sum, w) => sum + w.text.length, 0);

/**
 * A section's explanation on the pages that moved it, drawn the one way (noteUnderContent):
 * once, whole, as a plain grey line outside any fold, and after the first node `isContent`
 * picks rather than above it, so the page opens on its content. Above that node no
 * explanation is drawn at all.
 */
function assertUnderContent(panel, start, isContent, where) {
  const nodes = all(panel);
  const first = nodes.findIndex(isContent);
  assert.ok(first >= 0, `${where}: the page drew its content`);
  const notes = nodes.map((n, i) => [n, i]).filter(([n]) => String(n.innerHTML ?? '').startsWith(start));
  assert.equal(notes.length, 1, `${where}: the explanation is drawn once`);
  const [note, at] = notes[0];
  assert.ok(at > first, `${where}: under the first content, not above it`);
  const above = wordsBefore(panel, isContent);
  assert.deepEqual(above.filter((w) => /panelnote|sl-lead/.test(w.cls)), [], `${where}: no grey explanation above the first content`);
  assert.equal(note.tag, 'p', `${where}: as a line of its own`);
  assert.match(note.className, /\bpanelnote under-content\b/, `${where}: drawn the shared way`);
  assert.equal(note.closest?.('details') ?? null, null, `${where}: in plain sight, not folded`);
}

// About two lines of the window's small grey text at its real width. What a calm page may
// say above its first card: a heading, its one line, the run-out row's label and its line.
const WORDS_ABOVE_CONTENT = 160;

const RUN_OUT_CHOICES = [
  { id: 'off', label: 'Do nothing', on: true },
  { id: 'notify', label: 'Tell me', on: false },
  { id: 'auto', label: 'Switch automatically', on: false },
];

const ACCOUNTS_PAGE = ['safeColor', 'cardButton', 'ADD_ACCOUNT_NOTE', 'addAccountForm', 'accountsOpen', 'shelfNote', 'shelfSection',
  'toolSection', 'splitToolsByPresence', 'reopenAddForms', 'editingIn', 'keepFocus', 'signInSignature', 'listOrderSignature',
  'gettingStartedPanel', 'accountsPageTop', 'accountsPageHead', 'runOutRow', 'runOutChoiceGroup', 'runOutLineFor', 'ACCOUNTS_NOTE',
  'renderAccounts'];

/**
 * The real Accounts drawing with its real top (Getting started, the run-out row, the note
 * about accounts) and core's own line under each tool heading. Each account card is stood in
 * for by an article, which is what the test looks for as the first content.
 */
async function drawAccounts(gettingStarted) {
  const accounts = [
    { id: 'claude-main', provider: 'claude', label: 'Main', signedIn: true },
    { id: 'codex-main', provider: 'codex', label: 'Main', signedIn: true },
  ];
  const providers = {
    claude: { id: 'claude', name: 'Claude Code', activeAccountId: 'claude-main', hasQuota: true },
    codex: { id: 'codex', name: 'Codex', activeAccountId: 'codex-main', hasQuota: true },
  };
  const state = {
    version: '0.0.0', accounts, providers, cards: {}, signInWaits: [], gettingStarted,
    runOutChoices: RUN_OUT_CHOICES,
    toolSummaries: toolSummaries({ providers, accounts, mode: 'off', lanes: [] }),
    antigravityCard: { onAccounts: true },
    presence: [],
  };
  const panel = makeNode('div');
  panel.id = 'tab-accounts';
  const ver = makeNode('div');
  ver.id = 'ver';
  const purpose = makeNode('p');
  purpose.id = 'purpose';
  const globals = {
    sb: { state: async () => state, candidates: async () => [] },
    beginRender: () => 1,
    isCurrentRender: () => true,
    localStorage: { getItem: () => null, setItem: () => {} },
    tabSubtabs: () => {
      const nav = makeNode('nav');
      nav.className = 'subtabs';
      for (const label of ['Accounts', 'Switching list']) { const b = makeNode('button'); b.innerHTML = label; nav.appendChild(b); }
      return nav;
    },
    accountsInListOrder: (list) => list,
    accountsSectionSummary: () => '',
    putOnListButton: () => null,
    copyT3ColorsLink: () => null,
    accountCard: () => { const card = makeNode('article'); card.className = 'acct account-card'; return card; },
    candidateCard: () => makeNode('article'),
    signInWaitCard: () => makeNode('div'),
    watchSignInWait: () => {},
    antigravitySection: () => makeNode('section'),
    presenceSection: () => makeNode('section'),
    antigravityShelfRow: () => makeNode('div'),
    setCardFolded: () => {},
    purposeShown: () => true,
    watchAccountUsage: () => {},
    chooseWatchMode: () => {},
    themeChoiceStep: () => 0,
    setGettingStartedPanel: () => {},
    toast: () => {},
    addToolAccount: () => {},
    openTab: () => {},
    GETTING_STARTED_DONE: 'You are set up.',
  };
  const page = loadPage(ACCOUNTS_PAGE, ['renderAccounts'], {
    globals, roots: [panel, ver, purpose], lets: { drawnSignIns: null, drawnOrder: null, t3Colors: {}, gettingStartedShow: null },
  });
  await page.renderAccounts();
  return panel;
}

const isCard = (n) => n.tag === 'article';

test('a calm Accounts page draws at most two short lines of words above its first account card, and no explanation there', async () => {
  const panel = await drawAccounts({ show: 'hidden' });
  const above = wordsBefore(panel, isCard);
  assert.ok(total(above) <= WORDS_ABOVE_CONTENT, `words above the first card: ${total(above)} characters\n${above.map((w) => `${w.cls}: ${w.text}`).join('\n')}`);
  assert.deepEqual(above.filter((w) => /panelnote/.test(w.cls)), [], 'no grey explanation above the cards');
  // What is there is the run-out row and the first tool's heading with core's line.
  assert.deepEqual(above.map((w) => w.text).slice(0, 3), ['When an account runs out', 'One setting for all tools', 'Claude Code']);
});

test('the note about accounts still shows in plain sight on Accounts, under the cards', async () => {
  const panel = await drawAccounts({ show: 'hidden' });
  const nodes = all(panel);
  const note = nodes.findIndex((n) => /panelnote/.test(n.className) && n.innerHTML.startsWith('Each account is one sign-in, kept in its own folder.'));
  assert.ok(note > 0, 'drawn, whole and not folded');
  assert.equal(nodes[note].tag, 'p');
  const lastCard = nodes.map(isCard).lastIndexOf(true);
  assert.ok(note > lastCard, 'after the last account card');
});

test('with Getting started shrunk to its line, that line is the first thing under the sub-page buttons', async () => {
  const panel = await drawAccounts({ show: 'line' });
  assert.deepEqual(wordsBefore(panel, (n) => /\bgs-line\b/.test(n.className) || isCard(n)), []);
});

const TOOL_PAGE = ['renderSeqs', 'beginRender', 'isCurrentRender', 'TOOL_COLORS', 'TOOL_NOTE', 'toolsInstallNote',
  'splitToolsForPage', 'toolShelfTitle', 'toolShelfHint', 'toolStatusView', 'openTerminalTitle', 'installedToolCard',
  'absentToolCard', 'toolShelf', 'renderProviders'];

test('a calm Command-line tools page draws at most two short lines of words above its first tool card, and what a tool is under the cards', async () => {
  const installed = ['claude', 'codex'];
  const panel = makeNode('div');
  panel.id = 'tab-providers';
  const detected = TOOLS.map((t) => ({
    id: t.id, name: t.name, installed: installed.includes(t.id), version: installed.includes(t.id) ? `${t.id} 1.2.3` : null,
    onPath: installed.includes(t.id), install: t.install, url: t.url, note: t.note, severalAccounts: holdsSeveralAccounts(t.id),
  }));
  const globals = {
    sb: { providers: async () => detected, terminals: async () => [], updates: async () => ({}) },
    tabSubtabs: () => makeNode('nav'),
    attachMenu: () => {},
    toast: () => {},
    watchTool: () => {},
    confirm: () => false,
    openAddAccount: () => {},
  };
  const { renderProviders } = loadPage(TOOL_PAGE, ['renderProviders'], { globals, lets: { toolShelfOpen: null }, roots: [panel] });
  await renderProviders();
  const above = wordsBefore(panel, (n) => /\btool-card\b/.test(n.className));
  assert.ok(total(above) <= WORDS_ABOVE_CONTENT, `words above the first card: ${total(above)} characters\n${above.map((w) => `${w.cls}: ${w.text}`).join('\n')}`);
  // What a tool is: under the installed tools, before the row of the ones that are not.
  assertUnderContent(panel, 'A tool is an AI coding program on this computer', (n) => /\btool-card\b/.test(n.className), 'Command-line tools');
  const nodes = all(panel);
  const note = nodes.findIndex((n) => /under-content/.test(n.className));
  assert.ok(note < nodes.findIndex((n) => /\btool-shelf\b/.test(n.className)), 'before the tools that are not installed');
  assert.equal(panel.querySelector('.grouphead').innerHTML, 'On this computer (2)', 'the heading with its count stays first');
});

/** One length from the stylesheet, with the scale's steps (`var(--sp-N)`) worked out. */
function px(value, vars) {
  const v = String(value).trim().replace(/var\((--[\w-]+)\)/g, (_, name) => vars[name]);
  assert.match(v, /^-?\d+(\.\d+)?(px)?$|^0$/, `a plain length: ${value}`);
  return parseFloat(v);
}

/** Top and bottom of a margin or padding shorthand. */
function topAndBottom(value, vars) {
  const parts = String(value).trim().split(/\s+(?![^(]*\))/).map((p) => px(p, vars));
  return [parts[0], parts.length > 2 ? parts[2] : parts[0]];
}

test('the gaps between the status sentence, the purpose line, the sub-page buttons and the run-out row stay small steps of the scale', () => {
  const rules = rulesOf(styleOf(pageText('window'))).filter((r) => !r.media);
  const vars = rules.find((r) => r.selectors.includes(':root')).decls;
  const decl = (selector, prop) => {
    const rule = rules.filter((r) => r.selectors.includes(selector) && r.decls[prop] !== undefined).pop();
    assert.ok(rule, `${selector} sets ${prop}`);
    return rule.decls[prop];
  };
  const gaps = {
    'status sentence': topAndBottom(decl('.status-line', 'padding'), vars),
    'purpose line': [px(topAndBottom(decl('.purpose', 'padding'), vars)[0], vars), 0],
    'page under the purpose line': [px(decl('.purpose:not([hidden]) ~ .panel.on', 'padding-top'), vars), 0],
    'sub-page buttons': topAndBottom(decl('.subtabs', 'margin'), vars),
    'sub-page row on Accounts': topAndBottom(decl('.subrow', 'margin'), vars),
    'run-out row inside': topAndBottom(decl('.runout-row', 'padding'), vars),
    'run-out row after': [topAndBottom(decl('.runout-row', 'margin'), vars)[1], 0],
  };
  for (const [name, [top, bottom]] of Object.entries(gaps)) {
    assert.ok(top <= 8 && bottom <= 8, `${name}: ${top} px above and ${bottom} px below, at most the scale's 8 px step`);
  }
  // Added up, as on Accounts with the run-out row, the opening's gaps stay under 60 px; 0.37.0
  // spent 82 px on them.
  const sum = Object.values(gaps).reduce((s, [a, b]) => s + a + b, 0);
  assert.ok(sum <= 60, `the opening's gaps add up to ${sum} px`);
  // The run-out row is one row of controls: its label over its one line, the choices beside both.
  assert.equal(decl('.runout-row', 'display'), 'grid');
  assert.equal(decl('.runout-row .choices', 'grid-row'), '1 / span 2');
  assert.equal(decl('.runout-row .runout-hint', 'grid-column'), '1');
});

const ADDONS_PAGE = ['MARK', 'MCP_CHIP', 'mcpStillOn', 'mcpWhyNotAddable', 'mcpAddPayload', 'mcpRemoveQuestion', 'mcpDisableQuestion',
  'mcpClientNames', 'mcpError', 'mcpToggle', 'mcpChip', 'mcpProviderControl', 'mcpAddLineLevel', 'mcpAddResultBox',
  'mcpToolTicks', 'mcpAddToMyTools', 'mcpAddToOneTool', 'mcpOwnServerStart', 'mcpAddControl', 'mcpWhere', 'mcpDetailsItem',
  'mcpOpenDetails', 'mcpActionsLabel', 'mcpRowLevel', 'mcpRow', 'renderSeqs', 'beginRender', 'isCurrentRender', 'custInstalledQuery',
  'toolAccountsSuffix', 'customizationClientChip', 'customizationProviderControl', 'addonsEmptyText', 'addonsEmptyRow', 'addonsInput',
  'fieldBox', 'rulesSourceSummary', 'skillsSyncSummary', 'rulesSetupView', 'openRulesSetup', 'rulesSetupRow', 'rulesSetupBox',
  'mcpUnreadableRows', 'mcpMissingShelf', 'renderMcp'];
const TWO = [{ id: 'claude', name: 'Claude Code', canRemove: true, available: true }, { id: 'codex', name: 'Codex', canRemove: true, available: true }];

/** One Add-ons sub-page on a calm, new computer: two tools, nothing added, no rule files chosen. */
async function drawAddons(view) {
  const tab = makeNode('div');
  tab.id = 'tab-mcp';
  const page = loadPage(ADDONS_PAGE, ['renderMcp'], {
    roots: [tab],
    lets: { mcpView: view, custSkillFilter: 'all', rulesSetupOpen: false, mcpLastAdd: null, mcpMissingOpen: false },
    globals: {
      sb: {
        mcpState: async () => ({ servers: [], local: [], clients: TWO }),
        customizationsState: async () => ({ clients: TWO, plugins: [], skills: [], agents: [], rules: { instructionFiles: [] } }),
        sharedFolderState: async () => ({ rulesSources: [] }),
        rulesSetupPlan: async () => ({ targets: [], ...describeRulesSetup([]) }),
        rulesState: async () => ({ sources: [], targets: [] }),
        skillsSyncState: async () => ({ off: true }),
      },
      tabSubtabs: () => { const nav = makeNode('nav'); nav.className = 'subtabs'; return nav; },
      openTab: () => {},
      toast: () => {},
      confirm: () => false,
      sharedFolderSection: () => { const box = makeNode('section'); box.className = 'shared-folder'; return box; },
      openMarketplaceOverviewModal: () => {},
    },
  });
  await page.renderMcp();
  return tab;
}

test('a calm Rules page opens on Shared rules: off, with what shared rules are at the end of their section', async () => {
  const tab = await drawAddons('rules');
  const isRow = (n) => /^hc\b/.test(n.className);
  assertUnderContent(tab, 'The instructions each AI tool reads when it starts', isRow, 'Rules');
  const nodes = all(tab);
  const note = nodes.findIndex((n) => /under-content/.test(n.className));
  assert.ok(note > nodes.findIndex((n) => n.className === 'shared-folder'), 'after the shared AI folder, the rest of the section');
  assert.equal(nodes[note + 1].innerHTML, 'Each tool\'s rules file (0)', 'and right before the next heading');
});

test('a calm MCP servers page opens on its empty list, with what an MCP server is under it', async () => {
  const tab = await drawAddons('mcp');
  const isList = (n) => /\bempty-state\b/.test(n.className);
  assertUnderContent(tab, 'Connections that let an AI tool use another service, such as Jira. Add one here', isList, 'MCP servers');
  assert.equal(tab.querySelector('.grouphead').innerHTML, 'MCP servers (0)', 'the heading with its count stays first');
  const nodes = all(tab);
  const note = nodes.findIndex((n) => /under-content/.test(n.className));
  assert.ok(note < nodes.findIndex((n) => n.innerHTML === 'Add your own'), 'before Add your own');
});

const SWITCHING_PAGE = ['STATUS_TONES', 'statusTone', 'statusMark', 'cardButton', 'toolSection', 'switchingRuleLine', 'switchingSettingLink',
  'switchingUses', 'putOnListButton', 'switchingAddForm', 'switchingListPage'];

test('an empty Switching list opens on its add row, with its first words and what the list is under it', () => {
  const accounts = [
    { id: 'claude-main', provider: 'claude', label: 'Main' },
    { id: 'codex-main', provider: 'codex', label: 'Main' },
  ];
  const view = switchingListView({ settings: { lanes: [], quotaWatch: 'off' }, accounts, toolNames: { claude: 'Claude Code', codex: 'Codex' } });
  assert.ok(view.intro, 'the view of an empty list has its first words');
  const page = loadPage(SWITCHING_PAGE, ['switchingListPage'], {
    globals: {
      sb: {},
      tabSubtabs: () => { const nav = makeNode('nav'); nav.className = 'subtabs'; return nav; },
      renderLanes: () => {},
      openTab: () => {},
      toast: () => {},
      switchingHoldOver: () => {},
    },
  });
  const panel = page.switchingListPage(view);
  const isAddRow = (n) => /\baddbtn\b/.test(n.className);
  assertUnderContent(panel, view.intro, isAddRow, 'Switching list, first words');
  assertUnderContent(panel, view.lead, isAddRow, 'Switching list, what it is');
  const nodes = all(panel);
  const notes = nodes.map((n, i) => (/under-content/.test(n.className) ? i : -1)).filter((i) => i >= 0);
  assert.ok(notes.every((i) => i < nodes.findIndex((n) => /\bsl-foot\b/.test(n.className))), 'above the foot, which stays last');
  assert.equal(nodes.find((n) => /\bprovider-summary\b/.test(n.className)).innerHTML, 'Nothing on the list yet', 'the heading keeps its count');
});

const LOCAL_MODELS_PAGE = ['renderSeqs', 'beginRender', 'isCurrentRender', 'cardButton', 'LOCAL_MODELS_NOTE', 'LOCAL_MODELS_LOADED_NOTE',
  'LOCAL_MODELS_FALLBACK_NOTE', 'localModelsAge', 'localModelsProblemText', 'localModelsServerView', 'localModelsModelView',
  'localModelsAddView', 'localModelsNextStep', 'localModelsTargetText', 'localModelsResultLines', 'localModelsSaveNote',
  'localModelsForm', 'localModelsServerSection', 'localModelsModelsSection', 'localModelsT3Section', 'localModelsFallbackSection',
  'drawLocalModels', 'localModelsRedraw', 'localModelsAsk', 'localModelsSave', 'localModelsAdd', 'localModelsChooseFallback',
  'localModelsChosen', 'localModelsFallbackWhy', 'localModelsDrop', 'keepFocus', 'STATUS_TONES', 'statusTone', 'statusMark', 'fieldBox',
  'localModelsTone', 'failureNote'];

test('a calm Local models page opens on the Ollama server, with what the page is for under that section', () => {
  const state = localModelsState({ settings: {}, distros: [], local: false, home: tempDir('sb-ollama-') });
  const panel = makeNode('div');
  panel.id = 'tab-local-models';
  panel.className = 'panel on';
  const page = loadPage(LOCAL_MODELS_PAGE, ['drawLocalModels'], {
    roots: [panel],
    globals: { sb: {}, tabSubtabs: () => { const nav = makeNode('nav'); nav.className = 'subtabs'; return nav; }, toast: () => {}, openTab: () => {} },
    lets: {
      localModelsCheck: null, localModelsShown: null, localModelsEditing: false, localModelsTyped: '', localModelsFormNote: null,
      localModelsSaving: false, localModelsPicked: null, localModelsBusy: false, localModelsResult: null, localModelsProbeSeq: 0,
      localModelsHost: '', localModelsShownAt: 0,
    },
  });
  page.drawLocalModels(panel, state);
  const isServer = (n) => /\blm-server\b/.test(n.className);
  assertUnderContent(panel, 'Qwen coding models that run on your own Ollama server', isServer, 'Local models');
  const nodes = all(panel);
  const note = nodes.findIndex((n) => /under-content/.test(n.className));
  assert.ok(note < nodes.findIndex((n) => n.innerHTML === 'Models'), 'before the Models section, so it stays on the first screen');
});
