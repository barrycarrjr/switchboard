import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rulesOf, styleOf } from '../test-support/stylesheet.js';
import { TOOLS, holdsSeveralAccounts, offPathNote } from '../core/providers.js';
import { loadPage, makeNode, textOf, buttonNamed } from '../test-support/fake-page.js';
import { pageWithoutComments } from '../test-support/code-only.js';

/**
 * The Tools tab and Health, Service status live in the single-file UI, so there is nothing
 * to import. These tests lift the decisions those pages make out of index.html and run
 * them: which tools are cards and which wait in the folded row, what the folded row says,
 * which of the three update states a card is in, and which service cards are shown.
 */
// Read as code, with comments out, so a commented-out line cannot pass (test-support/code-only.js).
const HTML = pageWithoutComments(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8'));

function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

const make = (name) => new Function(`${lift(name)}\nreturn ${name};`)();
const splitToolsForPage = make('splitToolsForPage');
const toolShelfTitle = make('toolShelfTitle');
const toolShelfHint = make('toolShelfHint');
const toolStatusView = make('toolStatusView');
const serviceStatusView = make('serviceStatusView');
const phFoot = make('phFoot');
const openTerminalTitle = make('openTerminalTitle');

// The shape sb.providers() sends for each tool (core/providers.js detectTool), for a new
// person who has Claude Code and Codex and nothing else.
const detected = (installedIds) => TOOLS.map((t) => ({
  id: t.id,
  name: t.name,
  installed: installedIds.includes(t.id),
  version: installedIds.includes(t.id) ? `${t.id} 1.2.3` : null,
  onPath: installedIds.includes(t.id),
  install: t.install,
  url: t.url,
  note: t.note,
  severalAccounts: holdsSeveralAccounts(t.id),
}));

test('only the installed tools are cards; the rest wait in the folded row, several-account tools first', () => {
  const { installed, absent } = splitToolsForPage(detected(['claude', 'codex']));
  assert.deepEqual(installed.map((t) => t.name), ['Claude Code', 'Codex']);
  assert.equal(absent.length, 12);
  assert.deepEqual(absent.slice(0, 3).map((t) => t.name), ['Gemini CLI', 'Qwen Code', 'Copilot CLI'], 'the tools that can hold several accounts lead');
  assert.deepEqual(absent.slice(2).map((t) => t.id), TOOLS.map((t) => t.id).filter((id) => !['claude', 'codex', 'gemini', 'qwen'].includes(id)), 'the rest keep the tool table order');
});

test('the folded row says how many tools there are and names the first three', () => {
  const { installed, absent } = splitToolsForPage(detected(['claude', 'codex']));
  assert.equal(toolShelfTitle(absent.length, installed.length > 0), '12 more tools you can add');
  assert.equal(toolShelfHint(absent.map((t) => t.name)), 'Gemini CLI, Qwen Code, Copilot CLI and 9 more');
  assert.equal(toolShelfTitle(14, false), '14 tools you can add', 'with nothing installed there is no "more"');
  assert.equal(toolShelfTitle(1, true), '1 more tool you can add');
  assert.equal(toolShelfHint(['Amp', 'Aider']), 'Amp and Aider');
  assert.equal(toolShelfHint(['Amp', 'Aider', 'Ollama']), 'Amp, Aider and Ollama');
  assert.equal(toolShelfHint(['Amp']), 'Amp');
});

test('a card is green and up to date only when the update check really answered for it', () => {
  const claude = { id: 'claude', name: 'Claude Code', version: '2.1.335', severalAccounts: true };
  const current = toolStatusView(claude, { updateAvailable: false, latest: null }, 1);
  assert.equal(current.tone, 'ok');
  assert.equal(current.lead, 'Installed, up to date');
  assert.deepEqual(current.parts, ['2.1.335', '1 account']);

  const unknown = toolStatusView(claude, { updateAvailable: null, latest: null }, 2);
  assert.equal(unknown.tone, 'muted', 'a check with no answer is grey');
  assert.equal([unknown.lead, ...unknown.parts].join(' · '), 'Installed · update status unknown · 2.1.335 · 2 accounts', 'and keeps the version and the account count');
  assert.equal(toolStatusView(claude, null, 1).state, 'unknown', 'a tool the check said nothing about is unknown too');

  const waiting = toolStatusView(claude, { updateAvailable: true, latest: '2.1.400' }, 1);
  assert.equal(waiting.state, 'update');
  assert.equal(waiting.lead, 'Installed, update available: 2.1.400');
  // assert.equal(waiting.tone, 'warn');
  // assert.equal(waiting.tone, 'step', 'an update on offer is a step, drawn in the accent, never amber');
  // Core's tone for it (toolUpdateTone): grey, never amber and never the button blue.
  assert.equal(waiting.tone, 'off', 'an update with no tone from core is grey');
  assert.equal(toolStatusView(claude, { updateAvailable: true, latest: '2.1.400', tone: 'off' }, 1).tone, 'off');

  const checking = toolStatusView(claude, undefined, 1);
  assert.equal(checking.state, 'checking', 'before the check answers nothing is claimed');
  assert.notEqual(checking.tone, 'ok');
});

test('a version that repeats the tool name shows only the number', () => {
  const claude = { id: 'claude', name: 'Claude Code', version: '2.1.335 (Claude Code)', severalAccounts: true };
  assert.deepEqual(toolStatusView(claude, { updateAvailable: false }, 1).parts, ['2.1.335', '1 account']);
  const codex = { id: 'codex', name: 'Codex', version: 'codex-cli 0.178.0', severalAccounts: true };
  assert.deepEqual(toolStatusView(codex, { updateAvailable: false }, 1).parts, ['codex-cli 0.178.0', '1 account'], 'any other text is kept as the tool printed it');
});

test('a tool with one sign-in per computer shows no account count', () => {
  const copilot = { id: 'copilot', name: 'Copilot CLI', version: '1.0.90', severalAccounts: false };
  assert.deepEqual(toolStatusView(copilot, { updateAvailable: false }, 0).parts, ['1.0.90']);
  const noVersion = { id: 'junie', name: 'Junie CLI', version: null, severalAccounts: false };
  assert.deepEqual(toolStatusView(noVersion, { updateAvailable: null }, 0).parts, ['update status unknown']);
});

test('Service status shows the services of the installed tools, and the rest wait in a fold whose label does not change', () => {
  const list = TOOLS.map((t) => ({ id: t.id, name: t.name, installed: ['claude', 'codex'].includes(t.id) }));
  const mine = serviceStatusView(list, false);
  assert.deepEqual(mine.shown.map((e) => e.name), ['Claude Code', 'Codex']);
  assert.equal(mine.more, '12 more, for tools not on this computer');
  const all = serviceStatusView(list, true);
  assert.equal(all.shown.length, 14);
  assert.deepEqual(all.shown.slice(0, 2).map((e) => e.id), ['claude', 'codex'], 'the installed ones stay first');
  assert.equal(all.more, mine.more, 'the same label open');
});

test('a service whose install state is unknown is shown, and no link offers nothing', () => {
  const unknown = TOOLS.map((t) => ({ id: t.id, name: t.name, installed: null }));
  const view = serviceStatusView(unknown, false);
  assert.equal(view.shown.length, 14);
  assert.equal(view.more, null);
  const none = serviceStatusView(TOOLS.map((t) => ({ id: t.id, name: t.name, installed: false })), false);
  assert.equal(none.shown.length, 0);
  assert.equal(none.noneInstalled, true);
  assert.equal(none.more, '14 more, for tools not on this computer');
});

test('the Ollama card footer points at Health, Checks, not at a check below', () => {
  assert.deepEqual(phFoot({ tier: 'local', installed: true }), ['Local check', 'See Health, Checks']);
  assert.deepEqual(phFoot({ tier: 'local', installed: false }), ['Local check', 'Not installed']);
});

test('the Tools pages and Service status have no filled blue button, because none of them has one next step', () => {
  // A guard on the source rather than a run: these pages draw their buttons in several
  // functions, and a filled button is a class name, so the class is what is checked.
  for (const name of ['renderProviders', 'installedToolCard', 'absentToolCard', 'toolShelf', 'renderApps', 'providerHealthSection', 'providerHealthCard']) {
    assert.doesNotMatch(lift(name), /btn primary|primary: true/, `${name} draws only outlined buttons`);
  }
});

// ---- The code that draws the Tools page, run on a small fake page ----
//
// The tests above run the decisions. These run the drawing code itself, so a page that
// drops the grey line, renames the heading, puts "Add account" on every tool, never shows
// Update or sends "Add account" nowhere fails here.

const TOOL_PAGE = ['renderSeqs', 'beginRender', 'isCurrentRender', 'TOOL_COLORS', 'TOOL_NOTE', 'toolsInstallNote',
  'splitToolsForPage', 'toolShelfTitle', 'toolShelfHint', 'toolStatusView', 'openTerminalTitle', 'installedToolCard',
  'absentToolCard', 'toolShelf', 'renderProviders'];

function toolsPage({ installedIds, updates = {}, terminals = [] }) {
  const calls = { opened: [], installs: [] };
  const panel = makeNode('div');
  panel.id = 'tab-providers';
  const globals = {
    sb: {
      providers: async () => detected(installedIds),
      terminals: async () => terminals,
      updates: async () => updates,
      install: async (id, how) => { calls.installs.push([id, how]); return { cmd: 'not run' }; },
      openTerminal: async () => {},
      openExternal: () => {},
    },
    tabSubtabs: () => makeNode('nav'),
    attachMenu: () => {},
    toast: () => {},
    watchTool: () => {},
    confirm: () => false,
    openAddAccount: (tool) => { calls.opened.push(tool); },
  };
  const page = loadPage(TOOL_PAGE, ['renderProviders', 'installedToolCard'], { globals, lets: { toolShelfOpen: null }, roots: [panel] });
  return { ...page, panel, calls };
}

test('Command-line tools draws its grey line, the "On this computer" heading and one card per installed tool', async () => {
  const { renderProviders, panel } = toolsPage({ installedIds: ['claude', 'codex'], updates: { claude: { updateAvailable: false }, codex: { updateAvailable: null } } });
  await renderProviders();
  const words = textOf(panel);
  // assert.ok(words.includes('You only need the ones you already use.'), 'the line under the sub-page buttons');
  assert.ok(words.includes('You only need the ones you already use.'), 'the grey line, under the cards (test/ui-calm-top.test.js)');
  assert.ok(panel.querySelector('.grouphead').innerHTML === 'On this computer (2)', 'the heading, with the count');
  assert.equal(panel.querySelectorAll('.tool-card').length - panel.querySelector('.tool-shelf').querySelectorAll('.tool-card').length, 2, 'two cards above the fold');
  assert.ok(words.includes('12 more tools you can add'), 'and the folded row');
  assert.ok(words.includes('Installed, up to date'), 'a tool the check answered for');
  assert.ok(words.includes('update status unknown'), 'and one it did not, in words');
});

test('with every tool installed, the note on how installs run still shows under the cards, and names no icon none of them shows', async () => {
  const { renderProviders, panel } = toolsPage({ installedIds: TOOLS.map((t) => t.id) });
  await renderProviders();
  assert.equal(panel.querySelector('.tool-shelf'), null, 'there is nothing to fold');
  assert.ok(textOf(panel).includes('Install, update, and uninstall run in a visible terminal'), 'and the note is not lost with the fold');
  assert.ok(textOf(panel).includes('Re-detect by reopening this tab.'));
  assert.doesNotMatch(textOf(panel), /icon opens the vendor site/, 'an installed tool\'s card has no arrow, so the note does not mention one');
});

test('inside the folded row the note names the arrow, which the cards there show', async () => {
  const { renderProviders, panel } = toolsPage({ installedIds: ['claude'] });
  await renderProviders();
  const shelf = panel.querySelector('.tool-shelf');
  assert.ok(shelf.querySelector('.ext'), 'a card in the fold shows the arrow');
  assert.match(textOf(shelf), /The &#8599; icon opens the vendor site\./);
});

test('with nothing installed the page says so, and the folded row starts open with every tool', async () => {
  const { renderProviders, panel } = toolsPage({ installedIds: [] });
  await renderProviders();
  assert.ok(textOf(panel).includes('No AI tool is installed yet. Install the ones you use from the list below.'));
  assert.ok(panel.querySelector('.grouphead').innerHTML === 'On this computer (0)');
  const toggle = panel.querySelector('.fold-row');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'open, since the list below is the way forward');
  assert.ok(textOf(toggle).includes('14 tools you can add'));
  assert.equal(panel.querySelector('.tool-shelf').querySelectorAll('.tool-card').length, 14);
});

test('the folded row opens and closes, and stays as the person left it', async () => {
  const { renderProviders, panel, vars } = toolsPage({ installedIds: ['claude', 'codex'] });
  await renderProviders();
  const toggle = panel.querySelector('.fold-row');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'folded while a tool is installed');
  assert.ok(textOf(toggle).includes('Gemini CLI, Qwen Code, Copilot CLI and 9 more'), 'with a taste of what is inside');
  await toggle.click();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(panel.querySelector('.tool-shelf').classList.contains('open'));
  assert.equal(vars().toolShelfOpen, true, 'remembered for the next draw');
});

test('a tool with no automatic install has no Install button, and one with an install runs it', async () => {
  const { panel, renderProviders, calls } = toolsPage({ installedIds: [] });
  await renderProviders();
  const cards = panel.querySelectorAll('.tool-card');
  const cardOf = (name) => { const c = cards.find((n) => textOf(n).includes('<b>' + name + '</b>')); assert.ok(c, name + ' has a card'); return c; };
  const cursor = cardOf('Cursor CLI (cursor-agent)');
  assert.equal(buttonNamed(cursor, 'Install'), null, 'Cursor CLI says it has none');
  assert.ok(textOf(cursor).includes('No automated Windows install from the vendor yet'), 'and says why');
  await buttonNamed(cardOf('Codex'), 'Install').click();
  assert.deepEqual(calls.installs, [['codex', 'install']]);
});

test('Add account is only on the tools that can hold several accounts, and it goes to that tool\'s add form', async () => {
  const { installedToolCard, calls } = toolsPage({ installedIds: [] });
  const [claude, copilot, ollama] = detected(['claude', 'copilot', 'ollama']).filter((t) => t.installed);
  assert.ok(buttonNamed(installedToolCard(claude, null).card, 'Add account'), 'Claude Code has it');
  assert.equal(buttonNamed(installedToolCard(copilot, null).card, 'Add account'), null, 'Copilot CLI has one sign-in per computer');
  assert.equal(buttonNamed(installedToolCard(ollama, null).card, 'Add account'), null, 'Ollama has none');
  await buttonNamed(installedToolCard(claude, null).card, 'Add account').click();
  assert.deepEqual(calls.opened, [{ id: 'claude', name: 'Claude Code' }]);
});

test('a card offers Update only once the check says a newer version is out, and Update runs the update', async () => {
  const { installedToolCard, calls } = toolsPage({ installedIds: [] });
  const [codex] = detected(['codex']).filter((t) => t.installed);
  const { card, setStatus } = installedToolCard(codex, null);
  assert.equal(buttonNamed(card, 'Update'), null, 'nothing while the check runs');
  setStatus({ updateAvailable: false });
  assert.equal(buttonNamed(card, 'Update'), null, 'nothing when it is up to date');
  setStatus({ updateAvailable: true, latest: '9.9.9' });
  const update = buttonNamed(card, 'Update');
  assert.ok(update, 'Update appears');
  assert.ok(textOf(card).includes('Installed, update available: 9.9.9'));
  await update.click();
  assert.deepEqual(calls.installs, [['codex', 'update']]);
  setStatus({ updateAvailable: false });
  assert.equal(buttonNamed(card, 'Update'), null, 'and goes again when a later answer says there is none');
});

test('Open terminal names the account new terminals use only when that is the account it opens', () => {
  const t = { id: 'codex', name: 'Codex' };
  const real = { openAccountId: 'a', openLabel: 'Work', accounts: [{ id: 'a', label: 'Work', isDefault: true }] };
  assert.equal(openTerminalTitle(t, real), 'Opens Codex on Work, the account new terminals use');
  const standIn = { openAccountId: 'a', openLabel: 'Work', accounts: [{ id: 'a', label: 'Work', isDefault: false }, { id: 'b', label: 'Home', isDefault: false }] };
  assert.equal(openTerminalTitle(t, standIn), 'Opens Codex on Work, its first account', 'core picked the first account; new terminals use a folder that is not one of them');
  assert.equal(openTerminalTitle(t, null), "Opens Codex on this computer's own sign-in");
});

// ---- "Add account" lands on a form, also for a tool with no account yet ----

const ADD_ACCOUNT = ['toolSection', 'shelfNote', 'foldRow', 'shelfSection', 'addAccountTarget', 'openAddAccount'];

function accountsPage(build) {
  const tab = makeNode('div');
  tab.id = 'tab-accounts';
  const calls = { forms: [], toasts: [], notes: [], tabs: [], renders: 0 };
  const globals = {
    openTab: (name) => calls.tabs.push(name),
    renderAccounts: async () => { calls.renders += 1; build(tab, page); },
    addAccountForm: (p, button) => calls.forms.push({ id: p.id, name: p.name, button }),
    addToolAccount: () => { throw new Error('the folder picker is not the add form'); },
    cardButton: (label, onClick) => { const b = makeNode('button'); b.className = 'btn'; b.innerHTML = label; b.addEventListener('click', onClick); return b; },
    toast: (m) => calls.toasts.push(m),
    actionNote: (m) => calls.notes.push(m),
    // What the Accounts page remembers the person has open (index.html, accountsOpen): the
    // fold's own button records there whether it is open.
    accountsOpen: { shelf: null, forms: new Map() },
  };
  const page = loadPage(ADD_ACCOUNT, ['toolSection', 'shelfSection', 'openAddAccount'], { globals, roots: [tab] });
  calls.open = globals.accountsOpen;
  return { page, tab, calls };
}

test('Add account on a tool with no account yet opens the fold on the Accounts tab and the add form in that tool\'s row', async () => {
  const gemini = { id: 'gemini', name: 'Gemini CLI' };
  const { page, tab, calls } = accountsPage((root, p) => {
    root.replaceChildren(p.shelfSection([gemini, { id: 'qwen', name: 'Qwen Code' }], false, []));
  });
  await page.openAddAccount(gemini);
  assert.deepEqual(calls.tabs, ['accounts']);
  assert.equal(calls.renders, 1, 'the page is drawn once, since the tool was not on it');
  const fold = tab.querySelector('.fold');
  assert.equal(fold.getAttribute('aria-expanded'), 'true', 'the fold is opened');
  assert.equal(calls.open.shelf, true, 'and remembered as open, so the next drawing of Accounts keeps it open');
  assert.equal(calls.forms.length, 1, 'and the add form opens');
  assert.deepEqual([calls.forms[0].id, calls.forms[0].name], ['gemini', 'Gemini CLI']);
  assert.equal(calls.forms[0].button.parent.getAttribute('data-tool'), 'gemini', 'in Gemini CLI\'s own row, not another tool\'s');
  assert.deepEqual(calls.toasts, []);
});

test('Add account on a tool with its own section presses that section\'s "+ Add" button', async () => {
  const claude = { id: 'claude', name: 'Claude Code' };
  let pressed = 0;
  const { page, calls } = accountsPage((root, p) => {
    const section = p.toolSection('claude', 'Claude Code', '');
    const add = makeNode('button');
    add.className = 'addbtn';
    add.innerHTML = '+ Add Claude Code account';
    add.addEventListener('click', () => { pressed += 1; });
    section.appendChild(add);
    root.replaceChildren(section);
  });
  await page.openAddAccount(claude);
  assert.equal(pressed, 1);
  assert.equal(calls.forms.length, 0, 'the section\'s own button opens its form');
});

test('Add account on a tool the Accounts tab does not list says so instead of doing nothing', async () => {
  const { page, calls } = accountsPage((root) => { root.replaceChildren(); });
  await page.openAddAccount({ id: 'qwen', name: 'Qwen Code' });
  // It asks the person to come back later, so it stays under the tabs until dismissed.
  assert.equal(calls.toasts.length, 0);
  assert.equal(calls.notes.length, 1);
  assert.match(calls.notes[0], /Qwen Code is not on the Accounts tab yet/);
});

// ---- Service status, run on a small fake page ----

const SERVICE_PAGE = ['TOOL_COLORS', 'phFoot', 'providerHealthCard', 'providerHealthSummary', 'serviceStatusView', 'providerHealthSection'];

function servicePage(installedIds) {
  const list = TOOLS.map((t) => ({ id: t.id, name: t.name, tier: 'limited', level: 'info', installed: installedIds === null ? null : installedIds.includes(t.id) }));
  let refreshed = 0;
  const page = loadPage(SERVICE_PAGE, ['providerHealthSection'], {
    globals: { sb: { openExternal: () => {} }, phLabel: () => 'No live check', phRelTime: () => 'just now' },
    lets: { serviceStatusShowAll: false },
  });
  const section = page.providerHealthSection(list, () => { refreshed += 1; });
  return { ...page, section, refreshed: () => refreshed };
}

test('Service status draws the services of the installed tools, and the fold under them draws the rest, set apart, until it is closed', async () => {
  const { section, vars } = servicePage(['claude', 'codex']);
  assert.deepEqual(section.querySelectorAll('.phc-title').map((n) => n.innerHTML), ['Claude Code', 'Codex']);
  assert.ok(section.querySelector('.phc-summary'), 'the counts strip counts only what is shown');
  assert.ok(textOf(section.querySelector('.phc-summary')).includes('<b>2</b> no live signal'));
  const more = buttonNamed(section, '12 more, for tools not on this computer');
  assert.ok(more, 'the way to the rest');
  assert.equal(more.className, 'fold fold-row', 'the one fold control, not a blue link');
  await more.click();
  assert.equal(section.querySelectorAll('.phc').length, 14);
  assert.equal(section.querySelector('.fold-body').querySelectorAll('.phc').length, 12, 'the rest are set apart in the opened fold');
  assert.equal(vars().serviceStatusShowAll, true, 'kept for Check now and a return to the page');
  const back = buttonNamed(section, '12 more, for tools not on this computer');
  assert.equal(back.getAttribute('aria-expanded'), 'true', 'the same label, open');
  await back.click();
  assert.equal(section.querySelectorAll('.phc').length, 2);
});

test('Service status with nothing installed says so and still offers the rest', () => {
  const { section } = servicePage([]);
  assert.equal(section.querySelectorAll('.phc').length, 0);
  assert.ok(textOf(section).includes('No AI tool is installed on this computer yet, so there is no service of yours to show.'));
  assert.ok(buttonNamed(section, '14 more, for tools not on this computer'));
  assert.ok(buttonNamed(section, 'Check now'));
});

test('Service status with the installed list unknown shows every service and no link', async () => {
  const { section, refreshed } = servicePage(null);
  assert.equal(section.querySelectorAll('.phc').length, 14);
  assert.equal(section.querySelector('.fold'), null);
  await buttonNamed(section, 'Check now').click();
  assert.equal(refreshed(), 1, 'Check now asks again');
});

// ---- One tool card, every part a person uses ----

function cardEnv({ confirmAnswer = true, openFails = false } = {}) {
  const calls = { terminals: [], installs: [], toasts: [], menus: [], watched: [], external: [] };
  const globals = {
    sb: {
      openTerminal: async (bin, account) => { if (openFails) throw new Error('no terminal'); calls.terminals.push([bin, account]); },
      install: async (id, how) => { calls.installs.push([id, how]); return { cmd: `${how} ${id}` }; },
      openExternal: (u) => calls.external.push(u),
    },
    attachMenu: (host, items) => calls.menus.push(items),
    toast: (m) => calls.toasts.push(m),
    watchTool: (...a) => calls.watched.push(a),
    confirm: () => confirmAnswer,
    openAddAccount: () => {},
  };
  const page = loadPage(TOOL_PAGE, ['installedToolCard', 'absentToolCard', 'toolShelf'], { globals, lets: { toolShelfOpen: null } });
  return { ...page, calls };
}

const CLAUDE = { id: 'claude', name: 'Claude Code', bin: 'claude', onPath: true, installed: true, version: '1.2.3', severalAccounts: true, url: 'https://code.claude.com', uninstallCmd: 'winget uninstall --id Anthropic.ClaudeCode', install: { via: 'winget' } };
const CHIP = { toolId: 'claude', openAccountId: 'work', openLabel: 'Work', accounts: [{ id: 'work', label: 'Work', isDefault: true }, { id: 'home', label: 'Home', color: '#123456', home: 'X:/home/.claude-home' }] };

test('an installed card shows the tool\'s colour, name, "Several accounts" and a warning when it is not on PATH', () => {
  const { installedToolCard } = cardEnv();
  // const { card } = installedToolCard({ ...CLAUDE, onPath: false }, null);
  // The record as core sends it (detectTool): found in its install folder, not on PATH.
  const off = { ...CLAUDE, onPath: false, path: 'C:\\tools\\claude.exe' };
  const { card } = installedToolCard({ ...off, pathNote: offPathNote(off) }, null);
  assert.equal(card.querySelector('.pi').style.background, '#c96f4a', 'the tool\'s own colour');
  const pm = card.querySelector('.pm');
  assert.ok(pm, 'the name block is on the card');
  assert.ok(textOf(pm).includes('<b>Claude Code</b>'));
  assert.ok(textOf(pm).includes('Several accounts'));
  assert.ok(textOf(pm).includes('not on PATH'));
  // Amber, because Open terminal and Sign in cannot start it, with core's words for what to do.
  assert.equal(card.querySelector('.chip').className, 'chip warn');
  assert.equal(card.querySelector('.tool-path-note').innerHTML, 'Open terminal and Sign in cannot start Claude Code, because it is not on PATH. Add C:\\tools to PATH, or install it again.');
  assert.ok(!textOf(installedToolCard(CLAUDE, null).card).includes('not on PATH'), 'and none when it is');
  assert.equal(installedToolCard(CLAUDE, null).card.querySelector('.tool-path-note'), null);
  assert.ok(textOf(card.querySelector('.tool-status')).length > 0, 'the status line is filled in at once');
});

test('Open terminal opens the tool on the account its button names, and a failure says so', async () => {
  const ok = cardEnv();
  const okCard = ok.installedToolCard(CLAUDE, CHIP).card;
  assert.equal(buttonNamed(okCard, 'Open terminal').title, 'Opens Claude Code on Work, the account new terminals use', 'its hover text names the account');
  assert.equal(buttonNamed(okCard, 'Add account').title, 'Opens the Accounts tab at "+ Add Claude Code account"');
  await buttonNamed(okCard, 'Open terminal').click();
  assert.deepEqual(ok.calls.terminals, [['claude', 'work']]);
  const failing = cardEnv({ openFails: true });
  await buttonNamed(failing.installedToolCard(CLAUDE, CHIP).card, 'Open terminal').click();
  assert.deepEqual(failing.calls.toasts, ['Could not open Claude Code: no terminal']);
});

test('the "..." menu opens a terminal on each other account, reinstalls, uninstalls and opens the vendor site', async () => {
  const { installedToolCard, calls } = cardEnv();
  installedToolCard(CLAUDE, CHIP);
  const [items] = calls.menus;
  assert.deepEqual(items.map((i) => i.label), ['Open terminal on Home', 'Reinstall', 'Uninstall', 'Vendor site'], 'the account Open terminal opens is not offered twice');
  assert.deepEqual(items.map((i) => i.danger === true), [false, false, true, false], 'only Uninstall is drawn in red');
  assert.equal(items[0].color, '#123456');
  await items[0].onClick();
  assert.deepEqual(calls.terminals, [['claude', 'home']]);
  await items[1].onClick();
  assert.deepEqual(calls.installs, [['claude', 'reinstall']]);
  assert.deepEqual(calls.toasts, ['Reinstalling in the terminal: reinstall claude']);
  await items[2].onClick();
  assert.deepEqual(calls.installs[1], ['claude', 'uninstall']);
  assert.equal(calls.toasts[1], 'Opened a terminal running: uninstall claude');
  assert.equal(calls.watched.length, 1, 'and it watches for the tool to go');
  items[3].onClick();
  assert.deepEqual(calls.external, ['https://code.claude.com']);
});

test('Reinstall and Uninstall ask first, and change nothing when the answer is no', async () => {
  const { installedToolCard, calls } = cardEnv({ confirmAnswer: false });
  installedToolCard(CLAUDE, CHIP);
  for (const item of calls.menus[0].filter((i) => i.label === 'Reinstall' || i.label === 'Uninstall')) await item.onClick();
  assert.deepEqual(calls.installs, []);
});

test('Update says the terminal opened and cannot be pressed twice', async () => {
  const { installedToolCard, calls } = cardEnv();
  const { card, setStatus } = installedToolCard(CLAUDE, null);
  setStatus({ updateAvailable: true, latest: '9.9.9' });
  const update = buttonNamed(card, 'Update');
  await update.click();
  assert.equal(update.disabled, true);
  assert.equal(update.innerHTML, 'Terminal opened');
  assert.deepEqual(calls.toasts, ['Opened a terminal running: update claude']);
  setStatus({ updateAvailable: true, latest: '9.9.10' });
  assert.equal(card.querySelector('.tool-status').querySelectorAll('button').length, 1, 'a later answer replaces the button rather than adding a second');
});

test('a card in the fold shows the tool\'s colour and "Several accounts", its arrow opens the vendor site, and Install runs once and is watched', async () => {
  const { absentToolCard, calls } = cardEnv();
  const card = absentToolCard({ id: 'gemini', name: 'Gemini CLI', url: 'https://github.com/google-gemini/gemini-cli', severalAccounts: true, install: { via: 'npm' } });
  assert.equal(card.querySelector('.pi').style.background, '#4285f4');
  assert.ok(textOf(card).includes('Several accounts'));
  const arrow = card.querySelector('.ext');
  assert.equal(arrow.title, 'Vendor site', 'the arrow says where it goes');
  await arrow.click();
  assert.deepEqual(calls.external, ['https://github.com/google-gemini/gemini-cli']);
  const install = buttonNamed(card, 'Install');
  await install.click();
  assert.equal(install.disabled, true, 'it cannot be pressed twice');
  assert.deepEqual(calls.toasts, ['Opened a terminal running: install gemini']);
  assert.equal(calls.watched.length, 1, 'and it watches for the tool to arrive');
  assert.equal(calls.watched[0][1], install);
});

test('the folded row is the one fold control: its label, the chevron that says it opens, and a taste of what is inside', () => {
  const { toolShelf } = cardEnv();
  const shelf = toolShelf([{ id: 'gemini', name: 'Gemini CLI', install: { via: 'npm' } }], true);
  const row = shelf.querySelector('.fold-row');
  assert.equal(row.className, 'fold fold-row');
  assert.deepEqual(row.children.map((c) => c.className), ['fold-label', 'fold-chevron', 'fold-hint']);
  assert.equal(row.children[1].innerHTML, `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`, 'the same chevron as Details');
});

test('Service status is headed, its counts filter the cards, and the fold of the rest says whether it is open', async () => {
  const list = [
    { id: 'claude', name: 'Claude Code', tier: 'live', level: 'warn', installed: true, summary: 'Slow replies', pageUrl: 'https://status.example.com', components: [{ name: 'API', level: 'warn', status: 'Degraded' }] },
    { id: 'codex', name: 'Codex', tier: 'live', level: 'ok', installed: true },
    { id: 'gemini', name: 'Gemini CLI', tier: 'limited', level: 'info', installed: false },
  ];
  const opened = [];
  const page = loadPage(SERVICE_PAGE, ['providerHealthSection'], {
    globals: { sb: { openExternal: (u) => opened.push(u) }, phLabel: () => 'Degraded', phRelTime: () => 'just now' },
    lets: { serviceStatusShowAll: false },
  });
  const section = page.providerHealthSection(list, () => {});
  assert.equal(section.querySelector('.grouphead').innerHTML, 'Service status');
  const claude = section.querySelectorAll('.phc')[0];
  assert.ok(textOf(claude).includes('<span class="phc-name">API</span>'), 'each part of the service is listed, its state said once on the card head');
  const issue = claude.querySelector('.phc-issue');
  assert.equal(issue.children[0].innerHTML, ' ', 'a space keeps the link off the last word');
  await issue.querySelector('a').click();
  assert.deepEqual(opened, ['https://status.example.com']);
  const degraded = section.querySelectorAll('.phc-filter').find((b) => b.innerHTML.includes('degraded'));
  await degraded.click();
  assert.deepEqual(section.querySelectorAll('.phc').map((c) => c.hidden), [false, true], 'only the degraded card stays');
  const more = section.querySelector('.fold');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  await more.click();
  assert.equal(section.querySelector('.fold').getAttribute('aria-expanded'), 'true');
});

test('Add account brings the form it opens into view', async () => {
  const gemini = { id: 'gemini', name: 'Gemini CLI' };
  const { page, calls } = accountsPage((root, p) => {
    root.replaceChildren(p.shelfSection([gemini], false, []));
  });
  await page.openAddAccount(gemini);
  assert.equal(calls.forms[0].button.scrolled, true, 'scrolled to the row, not left below the fold');
});

test('a link to a Browse kind opens Browse on that kind', () => {
  let drawn = 0;
  const page = loadPage(['resolveTab', 'browseTypeFor', 'openTab'], ['openTab'], {
    lets: { mcpView: 'rules', browseType: 'all', runningTimer: null, gatewayTimer: null },
    globals: { TOP_TABS: [{ id: 'mcp', purpose: 'Add-ons' }], renderMcp: () => { drawn++; }, switchingWatch: { timer: null } },
  });
  page.openTab('mcp:browse-mcp');
  assert.equal(page.vars().browseType, 'mcp', 'MCP servers chosen in the Type list');
  assert.equal(drawn, 1);
});

// ---- Desktop apps, drawn ----

test('Desktop apps draws every app: an installed one with Launch, one with an install with Install, a manual one with Get', async () => {
  const tab = makeNode('div');
  tab.id = 'tab-apps';
  const calls = { opened: [], installs: [], watched: [], toasts: [] };
  const apps = [
    { id: 'desk', name: 'Desk App', installed: true },
    { id: 'store', name: 'Store App', installed: false, install: { via: 'winget' } },
    { id: 'site', name: 'Site App', installed: false, install: { via: 'manual', url: 'https://example.com/get' } },
  ];
  const { renderApps } = loadPage(['renderSeqs', 'beginRender', 'isCurrentRender', 'APPS_TERMINAL_NOTE', 'APPS_NOTE', 'renderApps'], ['renderApps'], {
    roots: [tab],
    globals: {
      sb: { apps: async () => apps, appInstall: async (id, how) => { calls.installs.push([id, how]); return { cmd: `${how} ${id}` }; }, openExternal: (u) => calls.opened.push(u) },
      tabSubtabs: () => makeNode('nav'),
      dragHandle: () => makeNode('span'),
      APP_COLORS: {},
      appLaunchPlan: () => ({ openLabel: null, openDir: null, items: [] }),
      colorDot: () => '',
      openApp: (a) => calls.opened.push(a.id),
      attachMenu: () => {},
      openPicker: () => {},
      fillTerminals: () => {},
      watchRunning: () => {},
      watchApp: (...a) => calls.watched.push(a),
      toast: (m) => calls.toasts.push(m),
      confirm: () => true,
    },
  });
  await renderApps();
  const rows = tab.querySelectorAll('.prov');
  assert.equal(rows.length, 3, 'one row per app');
  const launch = buttonNamed(rows[0], 'Launch');
  assert.ok(launch, 'an installed app can be launched');
  assert.equal(launch.className, 'btn', 'outlined, as every button repeated on each card');
  await launch.click();
  assert.deepEqual(calls.opened, ['desk']);
  const install = buttonNamed(rows[1], 'Install');
  assert.equal(install.className, 'btn');
  await install.click();
  assert.deepEqual(calls.installs, [['store', 'install']]);
  assert.equal(install.disabled, true, 'pressed once');
  assert.deepEqual(calls.toasts, ['Opened a terminal running: install store']);
  assert.equal(calls.watched.length, 1);
  await buttonNamed(rows[2], 'Get').click();
  assert.deepEqual(calls.opened.slice(-1), ['https://example.com/get']);
});

test('a Service status card says its state once: a part in the same state is only named, and a part that differs keeps its dot and words', () => {
  const page = loadPage(SERVICE_PAGE, ['providerHealthCard'], { globals: { sb: { openExternal: () => {} }, phLabel: () => 'Operational', phRelTime: () => 'just now' } });
  const card = page.providerHealthCard({ id: 'claude', name: 'Claude Code', tier: 'live', level: 'ok', installed: true, components: [
    { name: 'API', level: 'ok', status: 'Operational' },
    { name: 'Console', level: 'warn', status: 'Degraded' },
  ] });
  const rows = card.querySelectorAll('.phc-row');
  assert.equal(rows[0].innerHTML, '<span class="phc-name">API</span>', 'no second dot and no second "Operational"');
  assert.equal(rows[1].innerHTML, '<span class="dot warn"></span><span class="phc-name">Console</span><b>Degraded</b>');
  assert.equal(card.querySelectorAll('.phc-pill').length, 1, 'the one mark on the card head');
});

test('Service status cards stand in one column at the window\'s width, so no name is squeezed and no short card sits beside a tall one', () => {
  const grid = rulesOf(styleOf(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8'))).find((r) => r.head === '.phc-grid');
  const min = Number(grid.decls['grid-template-columns'].match(/(\d+)px/)[1]);
  // 544 px inside, less the page's own padding on both sides: two columns need twice the
  // minimum and the gap, which must not fit.
  assert.ok(min * 2 + 8 > 544 - 24, `two ${min} px columns do not fit at the window's width`);
});
