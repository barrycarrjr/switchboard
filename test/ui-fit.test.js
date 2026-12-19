import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageText, styleOf, scriptOf, markupOf, rulesOf } from '../test-support/stylesheet.js';
import { loadPage, makeNode, all, buttonNamed, lift } from '../test-support/fake-page.js';
import { TOOLS } from '../core/providers.js';
import { LENDING_SCOPE_WORDS } from '../core/gateway-keys.js';
import { pageWithoutComments } from '../test-support/code-only.js';

// The window opens 560 px wide, which leaves 544 px for the page, and that is the size every
// page is drawn for: nothing scrolls sideways, no button leaves the window, no sentence is
// cut. No test can draw the page, so these read the rules that make that true, and fail on
// a new table, row of buttons or box that would break it.

const WINDOW = pageText('window');
const WINDOW_CODE = scriptOf(WINDOW);
const MONITOR = pageText('monitor');
const PAGES = { window: WINDOW, monitor: MONITOR };

test('nothing in the window or the Usage Monitor scrolls sideways', () => {
  const offenders = [];
  for (const [name, html] of Object.entries(PAGES)) {
    for (const r of rulesOf(styleOf(html))) {
      for (const prop of ['overflow-x', 'overflow']) {
        if (/^(auto|scroll)\b/.test(r.decls[prop] ?? '')) offenders.push(`${name}: ${r.head} {${prop}:${r.decls[prop]}}`);
      }
    }
    const inline = markupOf(html) + scriptOf(html);
    for (const m of inline.matchAll(/overflow(?:-x)?\s*:\s*(?:auto|scroll)\b|overflow(?:X)?\s*=\s*'(?:auto|scroll)'/g)) offenders.push(`${name}: ${m[0]}`);
  }
  assert.deepEqual(offenders, []);
});

// A flex row that does not wrap pushes whatever does not fit past the edge of the card, where
// the card hides it. These rows are known to fit at 544 px, each for the reason given; any
// other row wraps. A new row of buttons either wraps or is added here with its reason.
const ONE_CONTROL = 'one button, mark or label: the row is its own icon and words';
const TEXT_SHRINKS = 'a mark or a few buttons beside text that wraps inside its own box (min-width:0)';
const OVERLAY = 'a box laid over the page, centred or opened as a column by another rule';
const FITS = {
  window: {
    '.appicon': ONE_CONTROL, '.choice': ONE_CONTROL, '.themebtn': ONE_CONTROL, '.helpbtn': ONE_CONTROL, '.step-mark': ONE_CONTROL, '.details-btn': ONE_CONTROL,
    '.btn.term': ONE_CONTROL, '.caret': ONE_CONTROL, '.prov .pi': ONE_CONTROL, '.hi': ONE_CONTROL, '.phc-head .pi': ONE_CONTROL,
    '.account-head-toggle': ONE_CONTROL, '.state': ONE_CONTROL, '.menu-holder': ONE_CONTROL, '.sl-dot': ONE_CONTROL, '.cust-badge': ONE_CONTROL,
    '.cust-pop-wrap': ONE_CONTROL, '.cust-pop-check': ONE_CONTROL, '.mkt-icon': ONE_CONTROL, '.gw-status-pill': ONE_CONTROL, '.gw-url': ONE_CONTROL,
    '.gw-key-label': ONE_CONTROL, '.menu button.has-dot': ONE_CONTROL, '.cust-pop-item': ONE_CONTROL, '.split': ONE_CONTROL,
    '.step-switch': ONE_CONTROL, '.tick': ONE_CONTROL, '.mcp-choose-item': ONE_CONTROL, '.account-meter-left': ONE_CONTROL,
    '.cust-sec-head .grouphead': ONE_CONTROL, '.color-hex': ONE_CONTROL,
    '.titlebar': TEXT_SHRINKS, '.step': TEXT_SHRINKS, '.gs-line': TEXT_SHRINKS, '.account-title': TEXT_SHRINKS, '.phc-head': TEXT_SHRINKS,
    '.phc-row': TEXT_SHRINKS, '.mcp-added-line': TEXT_SHRINKS, '.signin-headline': TEXT_SHRINKS, '.quota-source': TEXT_SHRINKS,
    '.tool-row': TEXT_SHRINKS, '.fold': ONE_CONTROL, '.fold.fold-row': TEXT_SHRINKS, '.account-area.lend-step': TEXT_SHRINKS, '.lend-field': TEXT_SHRINKS,
    '.acct.sl-row': TEXT_SHRINKS, '.gw-route-left': TEXT_SHRINKS, '.lend-pick': TEXT_SHRINKS, '.step-pick': TEXT_SHRINKS,
    '.prov.tool-card .tool-status': TEXT_SHRINKS, '.mkt-card-head': TEXT_SHRINKS,
    '.status-line': TEXT_SHRINKS, '.lm-box .lm-target': TEXT_SHRINKS, '.lm-box .opt-text .state': ONE_CONTROL,
    '.cust-modal-backdrop': OVERLAY, '.cust-pop.open': OVERLAY,
    // A button is one control: its words and an optional icon on one line (white-space:nowrap).
    '.btn': ONE_CONTROL, '.gw-key-actions .btn': ONE_CONTROL, 'td.cell-actions .btn': ONE_CONTROL,
    '.phc-pill': ONE_CONTROL, '.note-fold > summary': ONE_CONTROL, '.gw-feed-outcome': TEXT_SHRINKS,
  },
  monitor: {
    '.flyout-title': ONE_CONTROL, '.win-controls': ONE_CONTROL, '.win-btn': ONE_CONTROL, '.acct-id': TEXT_SHRINKS, '.meter-left': ONE_CONTROL,
    '.flyout-head': TEXT_SHRINKS, '.head-right': TEXT_SHRINKS, '.warn-banner': TEXT_SHRINKS, '.acct-top': TEXT_SHRINKS,
    '.status-line': TEXT_SHRINKS,
    '.flyout-body.can-resize-rows .prov-resizer': ONE_CONTROL,
    '.btn': ONE_CONTROL,
  },
};

/** The flex rows of one stylesheet that neither wrap nor run as a column, by selector. */
function rowsThatDoNotWrap(html) {
  const rules = rulesOf(styleOf(html));
  const settles = (prop, re) => new Set(rules.filter((r) => re.test(r.decls[prop] ?? '')).flatMap((r) => r.selectors));
  const wraps = settles('flex-wrap', /^wrap/);
  const columns = settles('flex-direction', /^column/);
  return [...new Set(rules.filter((r) => /^(inline-)?flex$/.test(r.decls.display ?? '')).flatMap((r) => r.selectors))]
    .filter((s) => !wraps.has(s) && !columns.has(s));
}

test('every flex row in the window and the Usage Monitor wraps, unless it is listed as one that fits, with why', () => {
  for (const [name, html] of Object.entries(PAGES)) {
    const unlisted = rowsThatDoNotWrap(html).filter((s) => !FITS[name][s]);
    assert.deepEqual(unlisted, [], `${name}: these rows neither wrap nor are listed as fitting`);
  }
});

test('a flex row drawn with an inline style wraps or runs as a column', () => {
  const offenders = [];
  for (const [name, html] of Object.entries(PAGES)) {
    const code = markupOf(html) + scriptOf(html);
    // A style string: markup style="..." and cssText.
    for (const m of code.matchAll(/display\s*:\s*(?:inline-)?flex[^"'`]*/g)) {
      if (!/flex-wrap\s*:\s*wrap|flex-direction\s*:\s*column/.test(m[0])) offenders.push(`${name}: ${m[0]}`);
    }
    // One property at a time: the same element must also wrap or run as a column within the
    // next few lines, or be a tick and its words (a label with one box in it).
    const lines = scriptOf(html).split('\n');
    lines.forEach((line, i) => {
      const m = line.match(/^\s*(\w+)\.style\.display\s*=\s*'(?:inline-)?flex'/);
      if (!m) return;
      const near = lines.slice(i, i + 7).join('\n');
      const settled = new RegExp(`${m[1]}\\.style\\.(flexWrap\\s*=\\s*'wrap'|flexDirection\\s*=\\s*'column')`).test(near);
      const tickLabel = /el\('label'\)/.test(lines.slice(Math.max(0, i - 2), i).join('\n'));
      if (!settled && !tickLabel) offenders.push(`${name}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);
});

// ---- tables

test('every table stacks into rows below about 700 px of room, which includes the window\'s own 544 px', () => {
  const rules = rulesOf(styleOf(WINDOW));
  const narrow = rules.filter((r) => /max-width\s*:\s*(\d+)px/.test(r.media) && Number(r.media.match(/max-width\s*:\s*(\d+)px/)[1]) >= 700);
  const has = (selector, prop, re) => narrow.some((r) => r.selectors.includes(selector) && re.test(r.decls[prop] ?? ''));
  // Written for every table, not one class, so a table added later follows it.
  assert.ok(has('table', 'display', /^block/), 'a table becomes a block');
  assert.ok(has('thead', 'display', /^none/), 'its column heads are hidden');
  assert.ok(has('tr', 'display', /^flex/) && has('tr', 'flex-wrap', /^wrap/), 'each row is a block whose parts wrap');
  assert.ok(has('td', 'flex', /^1 1 100%/) && has('td', 'overflow-wrap', /^anywhere/), 'each detail takes a line of its own and breaks a long word');
  assert.ok(has('td[data-label]::before', 'content', /^attr\(data-label\)/), 'each detail shows its short label beside it');
  assert.ok(has('td[data-label]::before', 'display', /^inline-block/) && has('td[data-label]::before', 'width', /^112px/), 'the label is an inline block of its own width, so its value sits on its line');
  assert.ok(has('td[data-label] .gw-scope-select', 'width', /^auto/), 'a list too, not stretched to the whole line under its label');
  assert.ok(has('td.cell-lead', 'order', /^-2/) && has('td.cell-state', 'order', /^-1/), 'the name and its state lead the row');
  assert.ok(has('td.cell-actions', 'flex-wrap', /^wrap/), 'the buttons come last and wrap inside the card');
  // The window is drawn for 544 px, so the stacked look must be what it shows at that size.
  const width = Number(narrow.find((r) => r.selectors.includes('table')).media.match(/max-width\s*:\s*(\d+)px/)[1]);
  assert.ok(width >= 544 + 156, `the rule reaches past the window's size with room for the panel and card padding (${width} px)`);
});

test('a table is only ever built through fitTable, and its rows through fitRow', () => {
  const script = scriptOf(WINDOW);
  const lines = script.split('\n');
  const insideHelper = (i) => {
    for (let j = i; j >= 0; j -= 1) {
      const m = lines[j].match(/^(?:async )?function (\w+)\(/);
      if (m) return ['fitTable', 'fitRow'].includes(m[1]);
    }
    return false;
  };
  const offenders = [];
  lines.forEach((line, i) => {
    if (/el\('table'|<table\b/.test(line) && !insideHelper(i)) offenders.push(`table: ${line.trim()}`);
    // A row that spans every column (a drawer under a row) is the one row drawn by hand.
    if (/el\('tr'/.test(line) && !insideHelper(i) && !/colSpan/.test(lines.slice(i, i + 4).join('\n'))) offenders.push(`row: ${line.trim()}`);
    if (/<t[dh]\b|<tr\b/.test(line)) offenders.push(`markup: ${line.trim()}`);
  });
  assert.ok(!/<table\b/.test(markupOf(WINDOW)), 'no table in the markup');
  assert.deepEqual(offenders, []);
});

test('no table cell is held to one line, so a cell cannot push its row past the edge', () => {
  const offenders = [];
  for (const r of rulesOf(styleOf(WINDOW))) {
    if (r.selectors.some((s) => /\b(td|th)\b/.test(s)) && /nowrap/.test(r.decls['white-space'] ?? '') && !r.media) offenders.push(r.head);
  }
  for (const m of scriptOf(WINDOW).matchAll(/(\w*Td)\.style\.cssText\s*=\s*'[^']*white-space:\s*nowrap/g)) offenders.push(m[0]);
  assert.deepEqual(offenders, []);
});

const fitPage = () => loadPage(['fitTable', 'fitRow'], ['fitTable', 'fitRow']);

test('fitTable writes the column heads and fitRow gives each cell its part or its head as its label', () => {
  const { fitTable, fitRow } = fitPage();
  const columns = [{ head: 'Environment', part: 'lead' }, { head: 'State', part: 'state' }, { head: 'Detail' }, { head: '', part: 'actions' }];
  const { table, body } = fitTable('gw-table', columns);
  assert.equal(table.className, 'gw-table');
  assert.deepEqual(table.children.map((n) => n.tag), ['thead', 'tbody']);
  assert.deepEqual(table.children[0].children[0].children.map((th) => th.innerHTML), ['Environment', 'State', 'Detail', '']);
  assert.equal(body, table.children[1]);
  const cells = ['wsl:Ubuntu', 'Ready', '3 accounts', ''].map((t) => { const td = makeNode('td'); td.innerHTML = t; return td; });
  const row = fitRow(columns, cells);
  assert.equal(row.tag, 'tr');
  assert.deepEqual(row.children.map((td) => td.className), ['cell-lead', 'cell-state', '', 'cell-actions']);
  assert.deepEqual(row.children.map((td) => td.getAttribute('data-label')), [null, null, 'Detail', null],
    'only a plain detail carries a label: the name, the state and the buttons say what they are');
});

// ---- boxes

test('every text box holds only a short example, short enough not to be cut at 544 px', () => {
  const placeholders = [
    ...[...markupOf(WINDOW).matchAll(/placeholder="([^"]*)"/g)].map((m) => m[1]),
    ...[...scriptOf(WINDOW).matchAll(/\.placeholder\s*=\s*(?:\w+ === '\w+' \? )?'([^']*)'(?:\s*:\s*'([^']*)')?/g)].flatMap((m) => [m[1], m[2]].filter(Boolean)),
    ...[...scriptOf(WINDOW).matchAll(/addonsInput\('([^']*)'/g)].map((m) => m[1]),
  ].map((p) => p.replace(/&hellip;/g, '...'));
  assert.ok(placeholders.length >= 15, `found the boxes (${placeholders.length})`);
  const long = placeholders.filter((p) => p.length > 30);
  assert.deepEqual(long, [], 'what a box is for goes in the short label above it (fieldBox), not inside it');
});

// A box that is the only one on its row, opened by a button that already says what it is
// for, or a search box, may go without a label above it. Every other box has one.
const NO_LABEL = {
  hex: 'the colour picker\'s hex box, beside the swatches it matches',
  wheel: 'the colour picker\'s colour wheel',
  input: 'a name box on its own: the inline rename of an account or an access key, or the form + Add account opened',
  sw: 'an on/off switch with its words beside it',
  btn: 'an MCP server\'s on/off switch at the left of its row, named for screen readers, its words beside it',
  tog: 'a scheduled prompt\'s on/off switch at the left of its row, named for screen readers, its words beside it',
  radio: 'a choice with its words beside it',
  box: 'a tick with its words beside it',
  tick: 'a tick with its words beside it',
  hoverCheck: 'a tick with its words beside it',
  searchIn: 'a search box: its example says what it searches',
  q: 'a search box: its example says what it searches, and it has a name for screen readers',
  type: 'the Type list on Browse, with its Type label beside it',
  srcSelect: 'a filter on Browse, beside the search box, with a name for screen readers',
  cat: 'a filter on the MCP list, with a name for screen readers',
  ghInput: 'the only box on its row, beside Install, under the heading that says what it takes',
  rowScopeSelect: 'inside a table row, whose stacked look shows the column head above it',
  pick: 'step 3\'s Who may connect, with its words beside it in the step',
};

test('a box on a row with other boxes has a short label above it', () => {
  const script = scriptOf(WINDOW);
  const boxes = [...new Set([...script.matchAll(/const (\w+) = (?:el\('(?:input|select|textarea)'|addonsInput\()/g)].map((m) => m[1]))];
  assert.ok(boxes.length >= 25, `found the boxes (${boxes.length})`);
  const labelled = new Set([...script.matchAll(/fieldBox\('[^']*', (\w+)/g)].map((m) => m[1]));
  assert.deepEqual(boxes.filter((b) => !labelled.has(b) && !NO_LABEL[b]), [], 'each of these needs fieldBox, or a line above saying why it does not');
  for (const id of ['bridgeName', 'bridgeRenameName', 'repoInput']) {
    assert.match(markupOf(WINDOW), new RegExp(`<label class="field"><span class="field-label">[^<]+</span><input id="${id}"`), `${id} has its label above it`);
  }
  assert.match(markupOf(WINDOW), /<span class="field-label"[^>]*>Text in its command line<\/span>/, 'the match box in Add a background program has its label');
});

test('fieldBox puts a short label above the box it is given', () => {
  const { fieldBox } = loadPage(['fieldBox'], ['fieldBox']);
  const input = makeNode('input');
  const field = fieldBox('Who is it for?', input, { flex: '1 1 190px' });
  assert.equal(field.tag, 'label', 'a label, so a click on the words reaches the box');
  assert.equal(field.className, 'field');
  assert.equal(field.children[0].className, 'field-label');
  assert.equal(field.children[0].innerHTML, 'Who is it for?');
  assert.equal(field.children[1], input);
  assert.equal(field.style.flex, '1 1 190px');
  assert.equal(fieldBox('Prompt to run', makeNode('input'), { cls: 'narrow' }).className, 'field narrow');
  assert.equal(fieldBox('<b>', makeNode('input')).children[0].innerHTML, '&lt;b&gt;', 'the label is escaped');
});

// ---- messages with something to act on

const notePage = ({ clipboard = { writeText: async () => {} } } = {}) => {
  const notices = makeNode('div');
  notices.id = 'notices';
  const toasts = [];
  const page = loadPage(['cardButton', 'actionNote', 'copyNoteText'], ['actionNote'], {
    roots: [notices],
    globals: { toast: (t) => toasts.push(t), navigator: { clipboard } },
  });
  return { ...page, notices, toasts };
};

test('the message box sits right under the tab strip and the status sentence, outside the box the page scrolls in, so it is in view wherever the person pressed', () => {
  const markup = markupOf(WINDOW);
  const tabsEnd = markup.indexOf('</div>', markup.indexOf('<div class="tabs">'));
  const notices = markup.indexOf('<div class="notices" id="notices"');
  assert.ok(notices > tabsEnd, 'after the tabs');
  assert.ok(notices < markup.indexOf('<p class="purpose"') && notices < markup.indexOf('<div class="panel'), 'before the purpose line and every page');
  // Only the status sentence's line sits between them (core/attention.js, statusView).
  assert.equal(markup.slice(tabsEnd + '</div>'.length, notices).trim(), '<div class="status-line" id="statusLine" role="status" hidden></div>', 'directly under the strip and its status sentence');
  // A message added to the top of the scrolling box while the person is lower on a long
  // page lands far above what is on screen, and Chromium keeps the view still, so nothing
  // seems to happen. Outside that box it is always in view.
  const pageOpen = markup.indexOf('<div class="page" id="page">');
  assert.ok(pageOpen > notices, 'the box that scrolls starts after the messages, so they are not inside it');
  const rule = rulesOf(styleOf(WINDOW)).find((r) => r.selectors.includes('.notices'));
  assert.ok(rule && !/fixed|absolute/.test(rule.decls.position ?? ''), 'in the flow of the window, so it never covers the page');
  assert.equal(rule.decls['flex'], '0 0 auto', 'it keeps its height and the page takes the rest');
  assert.match(rule.decls['overflow-y'] ?? '', /auto/, 'a stack of messages scrolls in its own band and never pushes the page out of the window');
});

test('a message with a command stays under the tabs until Dismiss, with the command on its own line and Copy', async () => {
  const copied = [];
  const p = notePage({ clipboard: { writeText: async (t) => { copied.push(t); } } });
  const note = p.actionNote('Added "Work". Sign it in from a terminal:', { command: 'claude auth login --claudeai' });
  assert.equal(p.notices.children.length, 1);
  assert.equal(note.className, 'notice');
  const words = note.children[0];
  assert.ok(words.innerHTML.startsWith('Added &quot;Work&quot;. Sign it in from a terminal:'), 'the words, escaped');
  assert.equal(words.children[0].tag, 'code');
  assert.equal(words.children[0].innerHTML, 'claude auth login --claudeai');
  await buttonNamed(note, 'Copy').click();
  assert.deepEqual(copied, ['claude auth login --claudeai']);
  assert.equal(p.notices.children.length, 1, 'copying does not dismiss it');
  await buttonNamed(note, 'Dismiss').click();
  assert.equal(p.notices.children.length, 0, 'Dismiss does');
});

test('the same message again replaces the first, and a different one is added under it', () => {
  const p = notePage();
  p.actionNote('Still not seeing agy. Check the terminal output.');
  p.actionNote('Still not seeing agy. Check the terminal output.');
  assert.equal(p.notices.children.length, 1);
  p.actionNote('Codex has no remove command. Take it out from inside Codex.');
  assert.equal(p.notices.children.length, 2);
  assert.ok(!buttonNamed(p.notices.children[0], 'Copy'), 'no Copy without a command');
});

test('a message that cannot be copied leaves its line in place to copy by hand', async () => {
  const p = notePage({ clipboard: { writeText: async () => { throw new Error('denied'); } } });
  const note = p.actionNote('Could not put the address on the clipboard. Copy it from here:', { command: 'http://127.0.0.1:8318' });
  await buttonNamed(note, 'Copy').click();
  assert.equal(p.notices.children.length, 1);
  assert.match(p.toasts[0], /copy it by hand/);
});

test('nothing makes a message with something to act on go away by itself', () => {
  for (const name of ['actionNote', 'copyNoteText']) {
    const lines = WINDOW.split('\n');
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
    const end = lines.findIndex((l, i) => i > start && l === '}');
    assert.ok(start >= 0 && end > start, `found ${name}`);
    assert.doesNotMatch(lines.slice(start, end).join('\n'), /setTimeout|setInterval/, name);
  }
});

test('adding an account offers the sign-in scoped to that account, never a line that signs in another folder', async () => {
  const notes = [];
  const toasts = [];
  const signins = [];
  const { addToolAccount } = loadPage(['addToolAccount', 'signInAdded'], ['addToolAccount'], {
    globals: {
      sb: { addAccount: async () => ({ ok: true, account: { id: 'claude-work', label: 'Work' }, loginHint: 'claude auth login --claudeai' }), signin: async (id) => signins.push(id) },
      actionNote: (text, opts) => notes.push([text, opts]),
      toast: (t) => toasts.push(t),
      renderAccounts: () => {},
    },
  });
  await addToolAccount({ id: 'claude' });
  assert.equal(notes.length, 1);
  const [text, opts] = notes[0];
  assert.equal(text, 'Added "Work". If its folder is not signed in yet, sign it in now or later from its card.');
  // The tool's own sign-in line would sign in the folder new terminals use (and for some
  // tools it is not a command at all), so nothing is offered to copy.
  assert.equal(opts.command, undefined);
  assert.equal(opts.button.label, 'Sign in');
  await opts.button.run();
  assert.deepEqual(signins, ['claude-work'], 'the sign-in the card uses, for the account just added');
  assert.deepEqual(toasts, []);
});

test('a message button takes its step and closes the message; Copy stays for a real command', () => {
  const notices = makeNode('div');
  notices.id = 'notices';
  const ran = [];
  const p = loadPage(['cardButton', 'actionNote'], ['actionNote'], { roots: [notices], globals: { copyNoteText: () => {} } });
  p.actionNote('Added "Work".', { button: { label: 'Sign in', run: () => ran.push('signin') } });
  const note = notices.children[0];
  assert.deepEqual(all(note).filter((n) => n.tag === 'button').map((n) => n.innerHTML), ['Sign in', 'Dismiss'], 'no Copy without a command');
  for (const fn of buttonNamed(note, 'Sign in').handlers.click) fn({});
  assert.deepEqual(ran, ['signin']);
  assert.equal(notices.children.length, 0, 'the message closes once its step is taken');
  p.actionNote('Run this:', { command: 'gh auth login' });
  assert.deepEqual(all(notices.children[0]).filter((n) => n.tag === 'button').map((n) => n.innerHTML), ['Copy', 'Dismiss']);
});

/**
 * Every toast(...) call in the window's script, with its argument as written. Comments are
 * already gone (scriptOf keeps code only), and the argument is read to its closing bracket.
 */
function toastArguments(script) {
  const out = [];
  const re = /(^|[^\w.])toast\(/g;
  let m;
  while ((m = re.exec(script))) {
    // The function's own definition is not a toast.
    if (/function\s*$/.test(script.slice(Math.max(0, m.index - 12), m.index + m[1].length))) continue;
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    let quote = null;
    for (; i < script.length && depth > 0; i += 1) {
      const c = script[i];
      if (quote) {
        if (c === '\\') i += 1;
        else if (c === quote) quote = null;
      } else if (c === "'" || c === '"' || c === '`') quote = c;
      else if (c === '/' && /[(,=:[!&|?{};]\s*$/.test(script.slice(Math.max(0, i - 3), i))) quote = '/';
      else if (c === '(') depth += 1;
      else if (c === ')') depth -= 1;
    }
    out.push(script.slice(start, i - 1).trim());
  }
  return out;
}

// What a command looks like inside words a person reads: a program this app or its tools
// start (each tool's own program name from core, plus the few others the window names),
// followed by a word in lower case, such as "gh auth login" or "codex login".
const COMMAND_PROGRAMS = [...new Set([...TOOLS.map((t) => t.bin).filter(Boolean), 'switchboard', 'gh', 'git', 'npm', 'npx', 'wsl', 'winget', 'setx', 'powershell'])];
const COMMAND_IN_WORDS = new RegExp(`(^|[^\\w-])(${COMMAND_PROGRAMS.join('|')}) (-{1,2})?[a-z][a-z-]*`);

// Every name a toast is built from, beside its words, must be one of these, each with why it
// carries no command and no key. A new kind of name fails until it is looked at and added
// here, or its message is sent through actionNote. The words themselves are checked against
// COMMAND_IN_WORDS.
const SAFE_TOAST_NAMES = [
  // Error text from a call that failed, shown as it came: core and the main process word
  // their errors for the window, and one with a command goes through actionNote instead.
  /^(e|e\.message|err|r\.error|res\??\.error|result\.error|result\.detail|widened\??\.error|res\.failed|r)$/,
  // A name, label, count or other fact about a thing on the page, never a command.
  /\.(label|name|title|id|tag|version|plan|path|file|changed|accounts|summary|filePath|toLabel|accountLabel|keyLabel|endpointUrl|length|alreadyListed|ok|running|status|did|webhook|command|clients|key|scope|scopeWords|on|checked|value|dataset|drawn|summary\.files)$/,
  /^(length|x|name|label|where|wslNote|distros|files|warning|lines|failed|msg|message|nextEnabled|off|unsure|expectInstalled|latest|chosen|t)$/,
  // An update check's words once updateErrorNote has found no command in them; one with a
  // command goes through actionNote (tested below).
  /^note\.text$/,
  // The command a terminal was just opened running: it is already running there, so there
  // is nothing left to type, and the message only says what started.
  /^r\.cmd$/,
  // A failure a sync's answer reports, in the words syncFailure makes of its error and the
  // places it could not write; Send test alert's line (testAlertResult) and the tone of a
  // toast, each worked out from the answer beside the words it is drawn with.
  /^(failure|said\.text|said\.tone|tone|result)$/,
];
// The page's helpers that word a fact (each returns words about a thing, never a command),
// and plain methods on text and lists.
const SAFE_TOAST_CALLS = new Set(['String', 'ipcErrorText', 'mcpError', 'words', 'gatewayScopeLabel', 'configFilesNote', 'mcpClientNames', 'join', 'replace', 'map', 'trim', 'pop', 'split']);

/** The words in one toast's argument, and the names and calls it is built from. */
function toastParts(source) {
  // A pattern given to .replace is not words and not a name.
  const arg = source.replace(/\.replace\(\/(?:\\.|[^/])+\/[a-z]*/g, '.replace(');
  const words = [];
  const code = [];
  let rest = '';
  for (let i = 0; i < arg.length; i += 1) {
    const c = arg[i];
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      let text = '';
      while (j < arg.length && arg[j] !== c) {
        if (arg[j] === '\\') { text += arg[j + 1]; j += 2; continue; }
        if (c === '`' && arg[j] === '$' && arg[j + 1] === '{') {
          let depth = 1;
          let k = j + 2;
          while (k < arg.length && depth > 0) { if (arg[k] === '{') depth += 1; else if (arg[k] === '}') depth -= 1; k += 1; }
          code.push(...toastParts(arg.slice(j + 2, k - 1)).code);
          words.push(...toastParts(arg.slice(j + 2, k - 1)).words);
          text += ' ';
          j = k;
          continue;
        }
        text += arg[j];
        j += 1;
      }
      words.push(text);
      rest += " '' ";
      i = j;
    } else rest += c;
  }
  for (const m of rest.matchAll(/[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*(\s*\()?/g)) {
    const chain = m[0].replace(/\s*\($/, '');
    if (['true', 'false', 'null', 'undefined'].includes(chain)) continue;
    if (m[1]) {
      const fn = chain.split(/\??\./).pop();
      const head = chain.includes('.') ? chain.slice(0, chain.lastIndexOf('.')).replace(/\?$/, '') : null;
      code.push({ call: fn });
      if (head) code.push({ name: head });
    } else code.push({ name: chain });
  }
  return { words, code };
}

test('a toast never carries a command to type or a key: each one is checked by what it is made of', () => {
  // A toast fades after a few seconds, before a command can be typed from it. Every toast is
  // taken apart: its words must hold no command, and every name and call it is built from
  // must be one the lists above explain. Text that can carry a command goes through actionNote.
  const args = toastArguments(scriptOf(WINDOW));
  assert.ok(args.length > 100, `found the toasts (${args.length})`);
  const offenders = [];
  for (const arg of args) {
    if (/secret|token|apiKey|\.key\b(?!\.label|\.scope)/i.test(arg)) { offenders.push(`a key: ${arg}`); continue; }
    const { words, code } = toastParts(arg);
    for (const w of words) if (COMMAND_IN_WORDS.test(w)) offenders.push(`a command in words: ${arg}`);
    for (const part of code) {
      if (part.call !== undefined ? !SAFE_TOAST_CALLS.has(part.call) : !SAFE_TOAST_NAMES.some((re) => re.test(part.name))) {
        offenders.push(`${part.call !== undefined ? `a call to ${part.call}` : `the name ${part.name}`} in: ${arg}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

test('the update check from the title bar keeps a sign-in command until dismissed, and words alone may fade', () => {
  const notes = [];
  const toasts = [];
  const sb = {};
  const ver = makeNode('span');
  ver.id = 'ver';
  const page = loadPage(['UPDATE_ERRORS', 'updateErrorNote', 'updateErrorText', 'manualUpdateCheck'], ['manualUpdateCheck', 'updateErrorNote'], {
    roots: [ver],
    globals: { actionNote: (text, opts) => notes.push([text, opts]), toast: (t) => toasts.push(t), showUpdateButton: () => {}, openRepoModal: () => {}, sb },
  });
  for (const r of [{ error: 'no-auth' }, { error: 'rate-limited', ghError: 'no-auth' }, { error: 'rate-limited', ghError: 'no-gh' }, { error: 'rate-limited' }, { error: 'no-gh' }, { error: 'no-release' }, { error: 'api' }]) {
    const note = page.updateErrorNote(r);
    // Whatever the words say, a command in them is carried as the command too.
    assert.equal(COMMAND_IN_WORDS.test(note.text), Boolean(note.command), JSON.stringify(r));
  }
  return (async () => {
    sb.updateCheck = async () => ({ error: 'no-auth' });
    await page.manualUpdateCheck();
    assert.deepEqual(notes, [['gh is not signed in; run: gh auth login', { command: 'gh auth login' }]]);
    assert.deepEqual(toasts, []);
    sb.updateCheck = async () => ({ error: 'api' });
    await page.manualUpdateCheck();
    assert.deepEqual(toasts, ['Update check failed; try again later.']);
  })();
});

test('a toast\'s edge says what it reports: OK only for something done, Not working for a failure, plain for anything else', () => {
  const t = makeNode('div');
  t.id = 'toast';
  const page = loadPage(['toast'], ['toast'], { roots: [t], globals: { toastTimer: null, setTimeout: () => 0, clearTimeout: () => {} } });
  page.toast('Added "Work".', 'ok');
  assert.deepEqual(t.className.split(' ').sort(), ['ok', 'show', 'toast']);
  page.toast('Could not add that account: busy', 'bad');
  assert.deepEqual(t.className.split(' ').sort(), ['bad', 'show', 'toast'], 'a failure is never drawn beside the OK colour');
  page.toast('Tick at least one tool first.');
  assert.deepEqual(t.className.split(' ').sort(), ['show', 'toast']);
  const rules = rulesOf(styleOf(WINDOW));
  const base = rules.find((r) => r.head.startsWith('.toast{') || r.head === '.toast');
  assert.doesNotMatch(base.decls['border-left'], /--(ok|bad|warn)/, 'the plain edge is no state colour');
  assert.ok(rules.some((r) => r.selectors.includes('.toast.ok') && r.selectors.includes('.toast.bad') && /--tone-fill/.test(r.decls['border-left-color'])));
  // Every failure the page reports in a toast passes the Not working tone.
  const calls = [...WINDOW_CODE.matchAll(/(?<![\w.])toast\((['`])(Could not|[A-Z][a-z]+ failed:)/g)];
  assert.ok(calls.length > 20, 'the failures were found');
  for (const m of calls) {
    const line = WINDOW_CODE.slice(m.index, WINDOW_CODE.indexOf('\n', m.index));
    assert.match(line, /, 'bad'\);\s*$|\? 'ok' : 'bad'\);/, line.trim());
  }
});

test('a result that reports a failure is drawn with the not-working edge: Send test alert and adding a server to one tool', async () => {
  const { testAlertResult } = loadPage(['testAlertResult'], ['testAlertResult']);
  assert.deepEqual(testAlertResult({ webhook: { ok: true } }), { text: 'Test alert dispatched. Webhook: sent.', tone: 'ok' });
  assert.deepEqual(testAlertResult({ webhook: { ok: true }, command: { ok: false, error: 'exit 2' } }), { text: 'Test alert dispatched. Webhook: sent. Command: exit 2.', tone: 'bad' });
  assert.equal(testAlertResult({ webhook: { ok: false, error: 'HTTP 404' } }).tone, 'bad');
  assert.equal(testAlertResult({}).tone, 'ok', 'nothing set up to fail');
  const said = [];
  let results = [];
  const page = loadPage(['mcpAddToOneTool'], ['mcpAddToOneTool'], { globals: { sb: { mcpAddToTools: async () => ({ results }) }, toast: (m, tone) => said.push([m, tone]) } });
  const client = { id: 'codex', name: 'Codex' };
  for (const outcome of ['added', 'already', 'failed', 'cannot', 'unknown']) {
    results = [{ outcome, line: `Codex: ${outcome}.` }];
    await page.mcpAddToOneTool({ name: 'docs' }, client);
  }
  results = [];
  await page.mcpAddToOneTool({ name: 'docs' }, client);
  assert.deepEqual(said.map((x) => x[1]), ['ok', 'ok', 'bad', 'bad', '', ''], 'could not add or cannot use is a failure; not known and not on this computer stay plain');
});

// Lists drawn at the width of their own longest choice, so nothing can cut it: each with why.
const SIZED_BY_THEIR_WORDS = {
  type: 'Browse\'s Type list, at its own width in the filter row (.mcpfilters select has no flex)',
  srcSelect: 'Browse\'s source list, at its own width beside its heading (.browse-head select)',
  cat: 'Browse\'s category list, at its own width beside its heading (.browse-head select)',
  intSelect: 'Scheduled tasks\' How often, in a narrow field sized by its list (.field.narrow)',
  rowScopeSelect: 'a key row\'s Who may connect, at its own width beside its label in a stacked row',
};

test('every list in the window is at least as wide as its longest choice at 544 px: shared out by its choices, or at its own width', () => {
  const code = scriptOf(pageWithoutComments(WINDOW));
  const lists = [...code.matchAll(/const (\w+) = el\('select'/g)].map((m) => m[1]);
  assert.ok(lists.length >= 10, `found the lists (${lists.length})`);
  for (const name of lists) {
    if (SIZED_BY_THEIR_WORDS[name]) continue;
    assert.match(code, new RegExp(`fitsChoices\\(${name}[,)]`), `${name} takes its width from its longest choice (fitsChoices), or is listed above with why`);
    assert.doesNotMatch(code, new RegExp(`fieldBox\\([^\\n]*, ${name}, \\{ flex`), `${name}'s field is not given a fixed width of its own`);
  }
  // The rule itself: the box's basis is the longest choice's length, with the list's room.
  const { fitsChoices, LIST_ROOM_PX } = loadPage(['LIST_ROOM_PX', 'fitsChoices'], ['fitsChoices', 'LIST_ROOM_PX']);
  const list = makeNode('select');
  for (const word of Object.values(LENDING_SCOPE_WORDS)) { const o = makeNode('option'); o.text = word; list.appendChild(o); }
  const box = makeNode('label');
  assert.equal(fitsChoices(list, box), box);
  const longest = Math.max(...Object.values(LENDING_SCOPE_WORDS).map((w) => w.length));
  assert.equal(box.style.flex, `1 1 calc(${longest}ch + ${LIST_ROOM_PX}px)`, '"This computer, WSL and my network" sets the room, not a fixed 170 px');
  assert.ok(LIST_ROOM_PX >= 40, 'padding on both sides, the arrow and the edge');
  // The box shares out the line: it may grow, and it wraps to a line of its own.
  const rules = rulesOf(styleOf(WINDOW));
  assert.ok(rules.some((r) => r.selectors.includes('.card-form') && r.decls['flex-wrap'] === 'wrap'));
  assert.ok(rules.some((r) => r.selectors.includes('.lend-field') && r.decls['flex-wrap'] === 'wrap'));
});

// ---- one look for one kind of control

test('a link-like action is drawn one way: the blue link, never a grey dotted button', () => {
  const { cardButton } = loadPage(['cardButton'], ['cardButton']);
  const link = cardButton('Choose the folder in Add-ons, Rules', () => {}, { link: true });
  assert.equal(link.className, 'linkbtn');
  assert.equal(cardButton('Clear color', () => {}, { link: true, disabled: true }).className, 'linkbtn');
  assert.equal(cardButton('Save', () => {}, { primary: true }).className, 'btn primary', 'buttons keep theirs');
  const rules = rulesOf(styleOf(WINDOW));
  assert.ok(!rules.some((r) => r.selectors.some((sel) => /\.btn\.link\b/.test(sel))), 'no second link look is left in the stylesheet');
  assert.ok(rules.some((r) => r.selectors.includes('.linkbtn[disabled]')), 'a link that cannot be used yet is drawn faint');
  // A link inside a sentence is blue and underlined, as .linkbtn.in-sentence is.
  const inSentence = rules.find((r) => r.selectors.includes('.linkbtn.in-sentence'));
  const noteLink = rules.find((r) => r.selectors.includes('.qnote a'));
  assert.equal(noteLink.decls['text-decoration'], inSentence.decls['text-decoration']);
  assert.equal(noteLink.decls['text-underline-offset'], inSentence.decls['text-underline-offset']);
});

test('a field\'s label is drawn one way: in a form, beside a filter list, in a lending step and in a stacked table row', () => {
  const rules = rulesOf(styleOf(WINDOW));
  const look = rules.find((r) => r.selectors.includes('.field-label'));
  assert.deepEqual([look.decls['font-size'], look.decls['font-weight'], look.decls.color], ['var(--fs-sm)', '600', 'var(--muted)']);
  assert.equal(look.decls['text-transform'], undefined, 'sentence case');
  const stacked = rules.find((r) => r.selectors.includes('td[data-label]::before'));
  for (const prop of ['font-size', 'font-weight', 'color']) assert.equal(stacked.decls[prop], look.decls[prop], `the stacked row's label: ${prop}`);
  assert.equal(stacked.decls['text-transform'], undefined, 'not in capitals one row above a form that writes it in sentence case');
  const code = scriptOf(pageWithoutComments(WINDOW));
  assert.match(code, /el\('label', 'field-label', 'Type'\)/, 'Browse\'s Type');
  assert.match(code, /el\('span', 'field-label', esc\(step\.choose\.label\)\)/, 'the lending step\'s Who may connect');
  assert.doesNotMatch(code, /'Who may connect:'/);
});

test('a command named in a sentence is drawn one way, in code type, wherever the window names it', () => {
  const { commandHtml } = loadPage(['commandHtml'], ['commandHtml']);
  assert.equal(commandHtml('switchboard run:'), '<code class="cmd">switchboard run</code>:', 'the Switching list\'s label');
  assert.equal(commandHtml('Needed for lending; switchboard run uses it too.'), 'Needed for lending; <code class="cmd">switchboard run</code> uses it too.');
  assert.equal(commandHtml('press Add the models to T3 Code (switchboard t3 setup local --ollama-only).'), 'press Add the models to T3 Code (<code class="cmd">switchboard t3 setup local --ollama-only</code>).');
  assert.equal(commandHtml('switchboard t3 ollama fallback chooses the model'), '<code class="cmd">switchboard t3 ollama fallback</code> chooses the model');
  assert.equal(commandHtml('start <b> with ~/.local/bin/switchboard-lease'), 'start &lt;b&gt; with <code class="cmd">~/.local/bin/switchboard-lease</code>', 'escaped first');
  const code = scriptOf(pageWithoutComments(WINDOW));
  for (const [where, line] of [
    ['the Switching list', "box.appendChild(el('b', null, commandHtml(use.label)));"],
    ['Local models', "wrap.appendChild(el('p', 'panelnote lead', commandHtml(LOCAL_MODELS_FALLBACK_NOTE)));"],
    ['Local models, why the fallback cannot run', "line.appendChild(el('span', null, commandHtml(why)));"],
    ['Health', "if (g.line) body.appendChild(el('div', 'qnote', commandHtml(g.line)));"],
    ['a lending step', 'return commandHtml(text);'],
    ['How to connect on a key', "else box.appendChild(el('div', 'muted', commandHtml('The steps for putting this key"],
    ['the Switching list\'s foot', "section.appendChild(el('p', 'panelnote sl-foot', commandHtml(view.foot)));"],
    ['a health check', '<span>${commandHtml(c.windowDetail ?? c.detail)}</span>'],
  ]) assert.ok(code.includes(line), where);
  const rules = rulesOf(styleOf(WINDOW));
  assert.match(rules.find((r) => r.selectors.includes('code.cmd')).decls['font-family'], /^Consolas/);
  assert.ok(!rules.some((r) => r.selectors.some((sel) => /\.lend-made-line code|\.step-note code/.test(sel))), 'no second command look');
});

test('a link at the end of a tool\'s summary never stands alone on its own line: the summary\'s lines are balanced', () => {
  const rule = rulesOf(styleOf(WINDOW)).find((r) => r.selectors.includes('.provider-summary') && r.selectors.length === 1);
  assert.equal(rule.decls['text-wrap'], 'pretty');
});

// ---- one way to show and hide

test('a short explanation stays a plain line in sight, and a long one folds under its title, closed, with its words inside', () => {
  const { noteFold, NOTE_FOLD_AT } = loadPage([], ['noteFold', 'NOTE_FOLD_AT']);
  const short = noteFold('x'.repeat(NOTE_FOLD_AT));
  assert.equal(short.tag, 'p', 'a short one is a plain line');
  assert.equal(short.className, 'panelnote');
  const words = 'y'.repeat(NOTE_FOLD_AT + 1);
  const long = noteFold(words, { title: 'On the command line' });
  assert.equal(long.tag, 'details');
  assert.equal(long.className, 'note-fold panelnote');
  assert.equal(long.getAttribute('open'), null, 'closed until it is opened');
  assert.equal(long.children[0].tag, 'summary');
  assert.match(long.children[0].innerHTML, /^On the command line<svg /, 'its title, then the chevron every fold uses');
  assert.equal(long.children[1].innerHTML, words, 'the words are inside, not lost');
  assert.match(noteFold(words).children[0].innerHTML, /^How this works<svg /, 'the title it has by default');
});

test('every fold in the window is the one control: a label and a chevron that turns, and what it opens is set apart', () => {
  const rules = rulesOf(styleOf(WINDOW));
  const look = rules.find((r) => r.selectors.includes('.fold'));
  for (const sel of ['.details-btn', '.account-head-toggle', '.note-fold > summary']) assert.ok(look.selectors.includes(sel), `${sel} is drawn by the same rule`);
  const turn = rules.find((r) => r.selectors.includes('.fold[aria-expanded="true"] svg'));
  for (const sel of ['.details-btn[aria-expanded="true"] svg', '.account-head-toggle[aria-expanded="true"] svg', '.note-fold[open] > summary svg']) assert.ok(turn.selectors.includes(sel), `${sel} turns the same way`);
  assert.equal(turn.decls.transform, 'rotate(180deg)');
  const apart = rules.find((r) => r.selectors.includes('.fold-body'));
  assert.ok(apart.selectors.includes('.note-fold > .note-fold-text'), 'an opened note is set apart as an opened list is');
  assert.match(apart.decls['border-left'], /solid var\(--line\)/);
  assert.ok(apart.decls['padding-left'], 'with an indent');
  // None of the older ways is left: a dashed row whose words swap, an arrow before the words,
  // an arrow typed into a button's words, a blue link that says Show all.
  const code = scriptOf(pageWithoutComments(WINDOW));
  assert.doesNotMatch(code, /closedLabel|fold-arrow|How to connect \\u25|phc-more|'Show only installed tools'/);
  assert.doesNotMatch(code, /'Hide (other tools|Send to Slack)/);
});

test('a fold keeps its label open or closed; only the chevron and aria-expanded change', () => {
  const { foldRow } = loadPage([], ['foldRow']);
  const seen = [];
  const { toggle, list } = foldRow(false, { label: '3 more tools that take MCP servers', hint: 'Junie, Kiro', onToggle: (open) => seen.push(open) });
  const label = () => toggle.children.find((c) => c.className === 'fold-label').innerHTML;
  assert.equal(label(), '3 more tools that take MCP servers');
  assert.equal(toggle.children.find((c) => c.className === 'fold-hint').innerHTML, 'Junie, Kiro');
  toggle.click();
  assert.equal(label(), '3 more tools that take MCP servers');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(list.classList.contains('open') && list.classList.contains('fold-body'));
  toggle.click();
  assert.deepEqual(seen, [true, false], 'the caller hears each change, so a redraw keeps it');
});

test('a row with no state keeps its mark\'s room, so its words line up with the rows beside it, and a note is the grey dot', () => {
  const rules = rulesOf(styleOf(WINDOW));
  const hidden = rules.filter((r) => r.selectors.some((sel) => /\.hi\b/.test(sel)) && (r.decls.display === 'none' || r.decls.visibility === 'hidden'));
  assert.deepEqual(hidden.map((r) => r.decls), [{ visibility: 'hidden' }], 'never display:none, which took the room away and moved the words');
  assert.ok(!hidden[0].selectors.some((sel) => /\.info\b(?![^(]*\))/.test(sel.replace(/:not\([^)]*\)/g, ''))), 'a note or a state not known is not hidden: it is the grey dot');
  const info = rules.find((r) => r.selectors.includes('.info'));
  assert.equal(info.decls['--tone-fill'], 'var(--off-fill)');
});

test('on and off is the one switch everywhere: no round button drawn like a state mark', () => {
  const code = scriptOf(pageWithoutComments(WINDOW));
  assert.doesNotMatch(code, /el\('button', 'hi'/, 'a round .hi button read as a status');
  assert.ok(!rulesOf(styleOf(WINDOW)).some((r) => r.selectors.some((sel) => sel.startsWith('button.hi'))));
});

test('quiet text has a style of its own, and the Usage Monitor keeps its footer buttons at the right of its note', () => {
  const muted = rulesOf(styleOf(WINDOW)).find((r) => r.head === '.muted');
  assert.deepEqual(muted?.decls, { color: 'var(--muted)', 'font-size': 'var(--fs-sm)' }, 'it printed full size in ink before');
  const monitor = rulesOf(styleOf(pageText('monitor')));
  const btns = monitor.find((r) => r.head === '.foot-btns');
  assert.equal(btns.decls['margin-left'], 'auto', 'the buttons keep to the right, also when they wrap under the note');
  const note = monitor.find((r) => r.head === '.readonly-note');
  assert.equal(note.decls.flex, '1 1 auto');
  assert.match(markupOf(pageText('monitor')), /<div class="readonly-note" id="footNote"><\/div>\s*<div class="foot-btns">/, 'the note, then the buttons, on one row');
});

test('a section that holds one card of the same name draws no heading over it, so the name is said once', () => {
  const { toolSection } = loadPage(['toolSection'], ['toolSection']);
  const plain = toolSection('about-notifications', 'Alerts', 'Send a Slack message or run a command when an account nears its limit.', { headed: false });
  assert.equal(all(plain).filter((n) => n.tag === 'h2').length, 0);
  assert.equal(plain.getAttribute('aria-label'), 'Alerts', 'still named for a screen reader');
  assert.equal(plain.children[0].className, 'panelnote', 'its line stays, as a plain line');
  const headed = toolSection('lanes', 'Switching list', '2 rows');
  assert.equal(all(headed).filter((n) => n.tag === 'h2')[0].innerHTML, 'Switching list', 'other sections keep their heading');
  for (const page of ['renderAlerts', 'sharedFolderSection']) assert.match(lift(page), /\{ headed: false \}\)/, `${page}: its card has the section's name`);
});

test('Hide is drawn one way wherever a box can be hidden', () => {
  const code = scriptOf(pageWithoutComments(WINDOW));
  const hides = [...code.matchAll(/el\('button', '([^']*)', 'Hide'\)/g)].map((m) => m[1]);
  assert.ok(hides.length >= 2, 'Getting started and the MCP result box');
  assert.deepEqual([...new Set(hides)], ['linkbtn']);
});
