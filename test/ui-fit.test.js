import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageText, styleOf, scriptOf, markupOf, rulesOf } from '../test-support/stylesheet.js';
import { loadPage, makeNode, all, buttonNamed } from '../test-support/fake-page.js';

// The window opens 560 px wide, which leaves 544 px for the page, and that is the size every
// page is drawn for: nothing scrolls sideways, no button leaves the window, no sentence is
// cut. No test can draw the page, so these read the rules that make that true, and fail on
// a new table, row of buttons or box that would break it.

const WINDOW = pageText('window');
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
    '.appicon': ONE_CONTROL, '.choice': ONE_CONTROL, '.helpbtn': ONE_CONTROL, '.step-mark': ONE_CONTROL, '.details-btn': ONE_CONTROL,
    '.btn.term': ONE_CONTROL, '.caret': ONE_CONTROL, '.prov .pi': ONE_CONTROL, '.hi': ONE_CONTROL, '.phc-head .pi': ONE_CONTROL,
    '.account-head-toggle': ONE_CONTROL, '.state': ONE_CONTROL, '.menu-holder': ONE_CONTROL, '.sl-dot': ONE_CONTROL, '.cust-badge': ONE_CONTROL,
    '.cust-pop-wrap': ONE_CONTROL, '.cust-pop-check': ONE_CONTROL, '.mkt-icon': ONE_CONTROL, '.gw-status-pill': ONE_CONTROL, '.gw-url': ONE_CONTROL,
    '.gw-key-label': ONE_CONTROL, '.menu button.has-dot': ONE_CONTROL, '.cust-pop-item': ONE_CONTROL, '.split': ONE_CONTROL,
    '.step-switch': ONE_CONTROL, '.tick': ONE_CONTROL, '.mcp-choose-item': ONE_CONTROL, '.account-meter-left': ONE_CONTROL,
    '.cust-sec-head .grouphead': ONE_CONTROL, '.color-hex': ONE_CONTROL,
    '.titlebar': TEXT_SHRINKS, '.step': TEXT_SHRINKS, '.gs-line': TEXT_SHRINKS, '.account-title': TEXT_SHRINKS, '.phc-head': TEXT_SHRINKS,
    '.phc-row': TEXT_SHRINKS, '.mcp-added-line': TEXT_SHRINKS, '.signin-headline': TEXT_SHRINKS, '.quota-source': TEXT_SHRINKS,
    '.tool-row': TEXT_SHRINKS, '.addbtn.fold-row': TEXT_SHRINKS, '.account-area.lend-step': TEXT_SHRINKS, '.lend-field': TEXT_SHRINKS,
    '.acct.sl-row': TEXT_SHRINKS, '.gw-route-left': TEXT_SHRINKS, '.lend-pick': TEXT_SHRINKS, '.step-pick': TEXT_SHRINKS,
    '.prov.tool-card .tool-status': TEXT_SHRINKS, '.sl-lending': TEXT_SHRINKS, '.mkt-card-head': TEXT_SHRINKS,
    '.status-line': TEXT_SHRINKS,
    '.cust-modal-backdrop': OVERLAY, '.cust-pop.open': OVERLAY,
  },
  monitor: {
    '.flyout-title': ONE_CONTROL, '.win-controls': ONE_CONTROL, '.win-btn': ONE_CONTROL, '.acct-id': TEXT_SHRINKS, '.meter-left': ONE_CONTROL,
    '.flyout-head': TEXT_SHRINKS, '.head-right': TEXT_SHRINKS, '.warn-banner': TEXT_SHRINKS, '.acct-top': TEXT_SHRINKS,
    '.status-line': TEXT_SHRINKS,
    '.flyout-body.can-resize-rows .prov-resizer': ONE_CONTROL,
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
  assert.ok(has('td[data-label]::before', 'content', /^attr\(data-label\)/), 'each detail shows its short label above it');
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
  radio: 'a choice with its words beside it',
  box: 'a tick with its words beside it',
  tick: 'a tick with its words beside it',
  hoverCheck: 'a tick with its words beside it',
  webhookInput: 'has its bold label line above it on Alerts',
  commandInput: 'has its bold label line above it on Alerts',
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

test('the message box sits right under the tab strip, above the page, not over its bottom', () => {
  const markup = markupOf(WINDOW);
  const tabsEnd = markup.indexOf('</div>', markup.indexOf('<div class="tabs">'));
  const notices = markup.indexOf('<div class="notices" id="notices"');
  assert.ok(notices > tabsEnd, 'after the tabs');
  assert.ok(notices < markup.indexOf('<p class="purpose"') && notices < markup.indexOf('<div class="panel'), 'before the purpose line and every page');
  // Only the status sentence's line sits between them (core/attention.js, statusView).
  assert.equal(markup.slice(tabsEnd + '</div>'.length, notices).trim(), '<div class="status-line" id="statusLine" role="status" hidden></div>', 'directly under the strip and its status sentence');
  const rule = rulesOf(styleOf(WINDOW)).find((r) => r.selectors.includes('.notices'));
  assert.ok(rule && !/fixed|absolute/.test(rule.decls.position ?? ''), 'in the flow of the window, so it never covers the page');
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

test('adding an account leaves its sign-in command under the tabs instead of in a toast', async () => {
  const notes = [];
  const toasts = [];
  const { addToolAccount } = loadPage(['addToolAccount'], ['addToolAccount'], {
    globals: {
      sb: { addAccount: async () => ({ ok: true, account: { label: 'Work' }, loginHint: 'claude auth login --claudeai' }) },
      actionNote: (text, opts) => notes.push([text, opts]),
      toast: (t) => toasts.push(t),
    },
  });
  await addToolAccount({ id: 'claude' });
  assert.deepEqual(notes, [['Added "Work". Sign it in from a terminal:', { command: 'claude auth login --claudeai' }]]);
  assert.deepEqual(toasts, []);
});

test('a toast never carries a command to type or a line to copy by hand', () => {
  // A toast fades after a few seconds, before a command can be typed from it.
  const offenders = [...scriptOf(WINDOW).matchAll(/toast\(([^;]*)\);/g)].map((m) => m[1])
    .filter((arg) => /loginHint|Sign it in from a terminal|^p$|^url$|has no remove command|Check the terminal output|Sign in once from its terminal/.test(arg));
  assert.deepEqual(offenders, []);
});
