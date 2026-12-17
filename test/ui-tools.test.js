import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, holdsSeveralAccounts } from '../core/providers.js';
import { loadPage, makeNode, textOf, buttonNamed } from '../test-support/fake-page.js';

/**
 * The Tools tab and Health, Service status live in the single-file UI, so there is nothing
 * to import. These tests lift the decisions those pages make out of index.html and run
 * them: which tools are cards and which wait in the folded row, what the folded row says,
 * which of the three update states a card is in, and which service cards are shown.
 */
const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8');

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
  assert.equal(waiting.tone, 'warn');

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

test('Service status shows the services of the installed tools, and Show all adds the rest', () => {
  const list = TOOLS.map((t) => ({ id: t.id, name: t.name, installed: ['claude', 'codex'].includes(t.id) }));
  const mine = serviceStatusView(list, false);
  assert.deepEqual(mine.shown.map((e) => e.name), ['Claude Code', 'Codex']);
  assert.equal(mine.link, 'Show all 14');
  const all = serviceStatusView(list, true);
  assert.equal(all.shown.length, 14);
  assert.deepEqual(all.shown.slice(0, 2).map((e) => e.id), ['claude', 'codex'], 'the installed ones stay first');
  assert.equal(all.link, 'Show only installed tools', 'and there is a way back');
});

test('a service whose install state is unknown is shown, and no link offers nothing', () => {
  const unknown = TOOLS.map((t) => ({ id: t.id, name: t.name, installed: null }));
  const view = serviceStatusView(unknown, false);
  assert.equal(view.shown.length, 14);
  assert.equal(view.link, null);
  const none = serviceStatusView(TOOLS.map((t) => ({ id: t.id, name: t.name, installed: false })), false);
  assert.equal(none.shown.length, 0);
  assert.equal(none.noneInstalled, true);
  assert.equal(none.link, 'Show all 14');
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

const TOOL_PAGE = ['renderSeqs', 'beginRender', 'isCurrentRender', 'TOOL_COLORS', 'TOOL_NOTE', 'TOOLS_INSTALL_NOTE',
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
  assert.ok(words.includes('You only need the ones you already use.'), 'the line under the sub-page buttons');
  assert.ok(panel.querySelector('.grouphead').innerHTML === 'On this computer (2)', 'the heading, with the count');
  assert.equal(panel.querySelectorAll('.tool-card').length - panel.querySelector('.tool-shelf').querySelectorAll('.tool-card').length, 2, 'two cards above the fold');
  assert.ok(words.includes('12 more tools you can add'), 'and the folded row');
  assert.ok(words.includes('Installed, up to date'), 'a tool the check answered for');
  assert.ok(words.includes('update status unknown'), 'and one it did not, in words');
});

test('with every tool installed, the note on how installs run still shows under the cards', async () => {
  const { renderProviders, panel } = toolsPage({ installedIds: TOOLS.map((t) => t.id) });
  await renderProviders();
  assert.equal(panel.querySelector('.tool-shelf'), null, 'there is nothing to fold');
  assert.ok(textOf(panel).includes('Install, update, and uninstall run in a visible terminal'), 'and the note is not lost with the fold');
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

const ADD_ACCOUNT = ['toolSection', 'shelfNote', 'shelfSection', 'addAccountTarget', 'openAddAccount'];

function accountsPage(build) {
  const tab = makeNode('div');
  tab.id = 'tab-accounts';
  const calls = { forms: [], toasts: [], tabs: [], renders: 0 };
  const globals = {
    openTab: (name) => calls.tabs.push(name),
    renderAccounts: async () => { calls.renders += 1; build(tab, page); },
    addAccountForm: (p, button) => calls.forms.push({ id: p.id, name: p.name, button }),
    addToolAccount: () => { throw new Error('the folder picker is not the add form'); },
    cardButton: (label, onClick) => { const b = makeNode('button'); b.className = 'btn'; b.innerHTML = label; b.addEventListener('click', onClick); return b; },
    toast: (m) => calls.toasts.push(m),
  };
  const page = loadPage(ADD_ACCOUNT, ['toolSection', 'shelfSection', 'openAddAccount'], { globals, roots: [tab] });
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
  const fold = tab.querySelector('.addbtn');
  assert.equal(fold.getAttribute('aria-expanded'), 'true', 'the fold is opened');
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
  assert.equal(calls.toasts.length, 1);
  assert.match(calls.toasts[0], /Qwen Code is not on the Accounts tab yet/);
});
