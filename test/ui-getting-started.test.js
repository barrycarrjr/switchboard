import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gettingStartedView } from '../core/getting-started.js';
import { pageWithoutComments, withoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';

/**
 * The Getting started panel at the top of Accounts. The page helpers are lifted out of the
 * HTML by text and run against a DOM small enough to read, fed with what core really sends
 * (gettingStartedView), so each picture the plan names is checked as the page draws it.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Read with their comments taken out, so a pinned line that is commented out fails here.
const HTML = pageWithoutComments(pageText('window'));
const readCode = (...parts) => withoutComments(fs.readFileSync(path.join(root, ...parts), 'utf8'));

function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name}`);
  if (lines[start].startsWith('const ')) return lines[start];
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function makeDom() {
  const createElement = (tag) => {
    const node = {
      tag,
      className: '',
      _html: '',
      id: '',
      type: '',
      checked: false,
      disabled: false,
      tabIndex: 0,
      dataset: {},
      attrs: {},
      children: [],
      handlers: {},
      scrolled: false,
      get innerHTML() { return node._html; },
      set innerHTML(v) { node._html = String(v); node.children = []; },
      get textContent() { return node._html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') + node.children.map((c) => c.textContent).join(''); },
      set textContent(v) { node._html = String(v); node.children = []; },
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        contains: (c) => node.className.split(' ').includes(c),
      },
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      fire: async (ev) => { for (const fn of node.handlers[ev] || []) await fn({ preventDefault() {} }); },
      appendChild: (child) => { node.children.push(child); return child; },
      click: () => node.fire('click'),
      scrollIntoView: () => { node.scrolled = true; },
    };
    return node;
  };
  return { createElement };
}

const walk = (node) => [node, ...node.children.flatMap(walk)];
const byClass = (node, cls) => walk(node).filter((n) => n.className.split(' ').includes(cls));
const button = (node, text) => walk(node).find((n) => n.tag === 'button' && n.textContent === text);

function load({ below = [] } = {}) {
  const { createElement } = makeDom();
  const calls = [];
  const toasts = [];
  const sb = {
    setGettingStarted: async (change) => { calls.push(['setGettingStarted', change]); return { ok: true, panel: change.panel }; },
    setWatchMode: async (mode) => { calls.push(['setWatchMode', mode]); return { ok: true, mode }; },
    setStartWithWindows: async (on) => { calls.push(['setStartWithWindows', on]); return { ok: true, on }; },
    answerListQuestion: async (toolId, yes) => { calls.push(['answerListQuestion', toolId, yes]); return { ok: true, added: yes ? 2 : 0 }; },
  };
  const names = ['el', 'esc', 'themeChoiceStep', 'chooseWatchMode', 'cardButton', 'runOutChoiceGroup', 'GETTING_STARTED_LEAD', 'GETTING_STARTED_LATER', 'GETTING_STARTED_DONE',
    'setGettingStartedPanel', 'showGettingStarted', 'addFromGettingStarted', 'stepMark', 'gettingStartedStep', 'gettingStartedPanel', 'purposeShown', 'accountsPageTop',
    'runOutRow', 'accountsPageHead', 'runOutLineFor'];
  const src = `${names.map((n) => lift(n)).join('\n')}\nreturn { ${names.join(', ')} };`;
  const document = { createElement, querySelectorAll: () => below };
  const page = {
    toast: (m) => toasts.push(m),
    refreshEverydayCard: () => calls.push(['refreshEverydayCard']),
    renderAccounts: () => calls.push(['renderAccounts']),
    openTab: (name) => calls.push(['openTab', name]),
    addAccountForm: (tool, where) => calls.push(['addAccountForm', tool.id, where]),
  };
  const api = new Function('document', 'sb', ...Object.keys(page), src)(document, sb, ...Object.values(page));
  return { ...api, calls, toasts };
}

// A sample address built from parts, so no literal address sits in the source.
const EMAIL = ['you', 'example.com'].join('@');
const signedIn = (extra = {}) => ({ signedIn: true, level: 'ok', detail: 'Signed in', ...extra });
const acct = (id, provider, login = signedIn(), label = 'Main') => ({ id, provider, label, home: `/accounts/${id}`, login });
const NEW_PERSON = {
  installed: new Set(['claude', 'codex']),
  accounts: [acct('c1', 'claude', signedIn({ email: EMAIL, plan: 'Pro' })), acct('x1', 'codex')],
  mode: 'off',
  thresholds: { session: 80, week: 85 },
  startWithWindows: { supported: true, on: false, disabledByWindows: false },
};

test('the first screen draws the panel word for word, in the order of the picture', () => {
  const { gettingStartedPanel } = load();
  const box = gettingStartedPanel(gettingStartedView(NEW_PERSON));
  const text = box.textContent;
  const inOrder = [
    'Getting started',
    '1 of 3 done',
    'Hide',
    'Every AI subscription has a usage limit. Switchboard is like an old telephone switchboard operator: when you open a terminal, it plugs you into whichever of your accounts has room, then steps out of the way. The AI tool talks straight to its maker, exactly as if you had signed in yourself. You can let it choose, or choose yourself.',
    '1. Your sign-ins',
    `Found and signed in: Claude Code (${EMAIL}, Pro plan) and Codex.`,
    '2. Add a second account', 'optional', '+ Claude Code', '+ Codex',
    'Switchboard switches between accounts of the same tool, so switching needs two.',
    '3. Choose what happens when an account runs out',
    'Do nothing', 'Tell me', 'Switch automatically',
    'You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at 80% of the five-hour limit and 85% of the weekly limit.',
    '4. Keep Switchboard running', 'Start with Windows',
    'Start it with Windows so usage and alerts are there after a restart.',
    'You can ignore these for now',
    'Switching list: the accounts Switchboard may move work between or lend.',
    'Other places: lends your Claude Code accounts to WSL, T3 Code or another computer.',
    'Add-ons: rules, skills and MCP servers for the tools you choose.',
  ];
  let at = -1;
  for (const words of inOrder) {
    const next = text.indexOf(words, at + 1);
    assert.ok(next > at, `shows, after what comes before it: ${words}`);
    at = next;
  }
  // Ticks only where core said so: step 1 done, step 2 with no ring, steps 3 and 4 rings.
  const marks = byClass(box, 'step-mark').map((m) => (m.className.includes('done') ? 'done' : m.className.includes('todo') ? 'ring' : 'none'));
  assert.deepEqual(marks, ['done', 'none', 'ring', 'ring']);
  assert.deepEqual(byClass(box, 'choice').map((c) => [c.textContent, c.attrs['aria-checked']]), [['Do nothing', 'true'], ['Tell me', 'false'], ['Switch automatically', 'false']]);
  const sw = byClass(box, 'sw')[0];
  assert.equal(sw.attrs.role, 'switch');
  assert.equal(sw.checked, false);
});

test('Hide saves the choice and draws Accounts again', async () => {
  const { gettingStartedPanel, calls } = load();
  const box = gettingStartedPanel(gettingStartedView(NEW_PERSON));
  await button(box, 'Hide').click();
  assert.deepEqual(calls, [['setGettingStarted', { panel: 'hidden' }], ['renderAccounts']]);
});

test('step 3 and step 4 change the same two settings as Settings, General', async () => {
  const { gettingStartedPanel, calls } = load();
  const box = gettingStartedPanel(gettingStartedView(NEW_PERSON));
  await button(box, 'Tell me').click();
  const sw = byClass(box, 'sw')[0];
  sw.checked = true;
  await sw.fire('change');
  assert.deepEqual(calls, [['setWatchMode', 'notify'], ['setStartWithWindows', true], ['renderAccounts']]);
});

test('step 2 opens the add-account form by the tool\'s cards, or in place when the tool has no cards yet', async () => {
  const below = Object.assign(makeDom().createElement('button'), { dataset: { addTool: 'codex' } });
  const { gettingStartedPanel, calls } = load({ below: [below] });
  const box = gettingStartedPanel(gettingStartedView(NEW_PERSON));
  await button(box, '+ Codex').click();
  assert.deepEqual(calls[0].slice(0, 2), ['addAccountForm', 'codex']);
  assert.equal(calls[0][2], below, 'the form opens at the tool\'s own add button');
  assert.equal(below.scrolled, true, 'which is scrolled into view');
  const plus = button(box, '+ Claude Code');
  await plus.click();
  assert.deepEqual(calls[1], ['addAccountForm', 'claude', plus], 'no section below for it here, so the form takes the small button\'s place');
});

test('with no AI tool installed, step 1 links to Tools', async () => {
  const { gettingStartedPanel, calls } = load();
  const box = gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, installed: new Set(), accounts: [] }));
  assert.ok(box.textContent.includes('No AI tool found. Install Claude Code or Codex first.'));
  assert.equal(button(box, '+ Claude Code'), undefined, 'no add button for a tool that is not installed');
  await button(box, 'Open Tools').click();
  assert.deepEqual(calls, [['openTab', 'providers']]);
});

test('the switching list question is asked with Yes and No, and either answer goes to the main process', async () => {
  const base = { ...NEW_PERSON, mode: 'auto', accounts: [NEW_PERSON.accounts[0], acct('x1', 'codex'), acct('x2', 'codex', signedIn(), 'Work')] };
  const { gettingStartedPanel, calls } = load();
  const box = gettingStartedPanel(gettingStartedView(base));
  assert.ok(box.textContent.includes('Put both Codex accounts on the switching list? Codex only switches by itself from that list.'));
  await button(box, 'Yes').click();
  await button(box, 'No').click();
  assert.deepEqual(calls, [['answerListQuestion', 'codex', true], ['renderAccounts'], ['answerListQuestion', 'codex', false], ['renderAccounts']]);
});

test('once steps 1, 3 and 4 are ticked the panel is one line with Got it, and hidden it draws nothing', async () => {
  const { gettingStartedPanel, calls } = load();
  const done = gettingStartedView({ ...NEW_PERSON, mode: 'notify', startWithWindows: { supported: true, on: true } });
  const line = gettingStartedPanel(done);
  assert.equal(line.textContent, 'You are set up. Switchboard keeps working from the icon by the clock: click it to see your usage, double-click it to open this window.Got it');
  await button(line, 'Got it').click();
  assert.deepEqual(calls, [['setGettingStarted', { panel: 'hidden' }], ['renderAccounts']]);
  assert.equal(gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, saved: { panel: 'hidden' } })), null);
});

test('the purpose line, the run-out row and the accounts note give way only while the panel shows in full', () => {
  const { purposeShown, accountsPageTop } = load();
  assert.equal(purposeShown('accounts', 'full'), false);
  assert.equal(purposeShown('accounts', 'line'), true);
  assert.equal(purposeShown('accounts', 'hidden'), true);
  assert.equal(purposeShown('lanes', 'full'), true, 'the Switching list sub-page has no panel');
  assert.equal(purposeShown('settings', 'full'), true);
  assert.equal(purposeShown('accounts', null), true, 'before Accounts has drawn');
  assert.deepEqual(accountsPageTop('full'), { runOutRow: false, accountsNote: false });
  assert.deepEqual(accountsPageTop('line'), { runOutRow: true, accountsNote: true });
  assert.deepEqual(accountsPageTop('hidden'), { runOutRow: true, accountsNote: true });
});

test('the ? button and Settings, About bring the panel back in full on Accounts', async () => {
  const { showGettingStarted, calls } = load();
  await showGettingStarted();
  assert.deepEqual(calls, [['setGettingStarted', { panel: 'open' }], ['openTab', 'accounts'], ['renderAccounts']]);
  // The round ? sits in the title bar just before the version label, and About offers the same.
  assert.match(HTML, /<button type="button" class="helpbtn" id="gsHelp"[^>]*>\?<\/button>\n\s*<div class="ver" id="ver"/);
  assert.match(HTML, /\$\('#gsHelp'\)\.addEventListener\('click', showGettingStarted\);/);
  assert.match(lift('renderAbout'), /cardButton\('Show Getting started again', showGettingStarted\)/);
});

test('names and addresses from the records are escaped before they reach the page', () => {
  const { gettingStartedPanel } = load();
  const box = gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, accounts: [acct('x1', 'codex', signedIn(), '<img src=x>'), acct('x2', 'codex', { signedIn: false }, 'Work')] }));
  const html = walk(box).map((n) => n._html).join('\n');
  assert.ok(!html.includes('<img'), 'no tag from a label is drawn');
  assert.ok(html.includes('&lt;img src=x&gt; (Codex)'));
});

test('the top of Accounts holds the panel, and the run-out row only once the panel is not in full', () => {
  const { accountsPageHead } = load();
  const choices = [{ id: 'off', label: 'Do nothing', on: true }, { id: 'notify', label: 'Tell me', on: false }, { id: 'auto', label: 'Switch automatically', on: false }];
  const kinds = (state) => accountsPageHead(state).map((n) => n.className);
  assert.deepEqual(kinds({ gettingStarted: gettingStartedView(NEW_PERSON), runOutChoices: choices }), ['gs'], 'in full: step 3 is the setting, so no row beside it');
  const done = gettingStartedView({ ...NEW_PERSON, mode: 'notify', startWithWindows: { supported: true, on: true } });
  assert.deepEqual(kinds({ gettingStarted: done, runOutChoices: choices }), ['gs gs-line', 'runout-row'], 'one line, then the row');
  const row = accountsPageHead({ gettingStarted: gettingStartedView({ ...NEW_PERSON, saved: { panel: 'hidden' } }), runOutChoices: choices });
  assert.deepEqual(row.map((n) => n.className), ['runout-row'], 'hidden: the row alone');
  assert.ok(row[0].textContent.startsWith('When an account runs outDo nothingTell meSwitch automatically'), 'with the three choices core named');
});

test('the line under a tool heading is drawn from what core worded, escaped, and only when there is one', () => {
  const { runOutLineFor } = load();
  const line = runOutLineFor({ runOutLine: 'Codex <b>only</b> switches by itself from the switching list.' });
  assert.equal(line.className, 'runout-line');
  assert.equal(line.innerHTML, 'Codex &lt;b&gt;only&lt;/b&gt; switches by itself from the switching list.');
  assert.equal(runOutLineFor({ runOutLine: null }), null);
});

// renderAccounts needs the whole app to run, and main.js needs Electron, so the wiring
// that puts the pieces above on screen is read at source, as test/ui-cards.test.js does.
test('Accounts draws the top and the tool lines from those helpers, and main.js sends what they need', () => {
  const render = lift('renderAccounts');
  assert.match(render, /for \(const node of accountsPageHead\(state\)\) panel\.appendChild\(node\);/);
  // The tool's line now comes inside core's summary (toolSummary), so the separate line is
  // drawn only for a tool with no summary.
  assert.match(render, /const runOutLine = summary \? null : runOutLineFor\(p\);\n\s+if \(runOutLine\) section\.appendChild\(runOutLine\);/);
  // Both of its sentences are one lines the words reference promises in plain sight, so the
  // note is drawn whole and never folded; it sits under the cards (test/ui-calm-top.test.js).
  // assert.match(render, /\n  if \(top\.accountsNote\) panel\.appendChild\(el\('p', 'panelnote', ACCOUNTS_NOTE\)\);/);
  // assert.match(render, /\n  if \(top\.accountsNote\) panel\.appendChild\(el\('p', 'panelnote accounts-note', ACCOUNTS_NOTE\)\);/);
  assert.match(render, /\n  if \(top\.accountsNote\) panel\.appendChild\(noteUnderContent\(ACCOUNTS_NOTE\)\);/);
  const main = readCode('src', 'main.js');
  const from = main.indexOf('async function stateSnapshot(');
  const snapshot = main.slice(from, main.indexOf('\n}\n', from));
  assert.match(snapshot, /gettingStarted: await gettingStartedForAccounts\(\{/, 'the panel comes from core with the state');
  assert.match(snapshot, /runOutChoices: runOut\.choices\.map\(/, 'and the row\'s choices');
  assert.match(snapshot, /runOutLine: runOut\.toolLines\[p\.id\] \?\? null,/, 'and each tool\'s line');
});

test('every bridge method the first minutes use is in the preload, has a handler, and is called by the page', () => {
  const preload = readCode('src', 'preload.cjs');
  const main = readCode('src', 'main.js');
  for (const name of ['everydaySettings', 'setWatchMode', 'setStartWithWindows', 'quit', 'setGettingStarted', 'answerListQuestion']) {
    assert.match(preload, new RegExp(`${name}: .*ipcRenderer\\.invoke\\('sb:${name}'`), `${name} is in the bridge`);
    assert.match(main, new RegExp(`ipcMain\\.handle\\('sb:${name}'`), `${name} has a handler`);
    assert.match(HTML, new RegExp(`sb\\.${name}\\(`), `${name} is called by the page`);
  }
  assert.match(preload, /onEverydayChanged: \(cb\) => ipcRenderer\.on\('sb:everydayChanged'/);
  assert.match(main, /tellEverydayChanged\(\{ refresh, send: \(channel\) => \{ if \(win && !win\.isDestroyed\(\)\) win\.webContents\.send\(channel\); \} \}\);/, 'the main process says when either setting changed (core/app-actions.js sends sb:everydayChanged)');
  assert.match(HTML, /if \(sb\.onEverydayChanged\) sb\.onEverydayChanged\(\(\) => refreshEverydayCard\(\)\);/, 'and Settings, General redraws its card');
  // Yes and No are decided in core and saved together (answerListQuestionFromWindow, run by
  // test/app-actions.test.js); the handler adds no row of its own.
  const answer = main.slice(main.indexOf("ipcMain.handle('sb:answerListQuestion'"), main.indexOf("ipcMain.handle('sb:quit'"));
  assert.match(answer, /answerListQuestionFromWindow\(toolId, yes, \{/);
  assert.doesNotMatch(answer, /addLane\(/, 'the handler adds no row of its own');
});
