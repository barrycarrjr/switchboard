import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOutView } from '../core/everyday.js';
import { startWithWindowsNote } from '../core/startup.js';
import { pageWithoutComments } from '../test-support/code-only.js';
import { statusView } from '../core/attention.js';
import { trayFlyoutModel } from '../core/tray.js';
import { resetWhen } from '../core/lanes-util.js';
import { pageText, rulesOf, styleOf } from '../test-support/stylesheet.js';

/**
 * The two settings that moved out of the tray menu into the window: the Everyday settings
 * card on Settings, General, the same choice as a row at the top of Accounts, the fold on
 * Alerts, and the Usage Monitor's link. The page helpers are lifted out of the HTML by text
 * and run against a DOM small enough to read, fed with what core really sends (runOutView).
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Read with their comments taken out, so a pinned line that is commented out fails here.
const HTML = pageWithoutComments(pageText('window'));
const MONITOR = pageWithoutComments(fs.readFileSync(path.join(root, 'src', 'ui', 'usage-monitor.html'), 'utf8'));

function lift(name, source = HTML) {
  const lines = source.split('\n');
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
      value: '',
      checked: false,
      disabled: false,
      dataset: {},
      attrs: {},
      children: [],
      parentElement: null,
      handlers: {},
      get innerHTML() { return node._html; },
      set innerHTML(v) { node._html = String(v); node.children = []; },
      get textContent() { return node._html.replace(/<[^>]+>/g, '') + node.children.map((c) => c.textContent).join(''); },
      set textContent(v) { node._html = String(v); node.children = []; },
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => node.className.split(' ').includes(c),
        toggle: (c, on) => (on ? node.classList.add(c) : node.classList.remove(c)),
      },
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      fire: async (ev, extra = {}) => { for (const fn of node.handlers[ev] || []) await fn({ preventDefault() {}, ...extra }); },
      appendChild: (child) => { child.parentElement = node; node.children.push(child); return child; },
      append: (...kids) => kids.forEach((k) => node.appendChild(typeof k === 'string' ? Object.assign(createElement('#text'), { _html: k }) : k)),
      click: () => node.fire('click'),
      blur: () => {},
    };
    return node;
  };
  return { createElement };
}

/** Every node under one, depth first. */
const walk = (node) => [node, ...node.children.flatMap(walk)];
const byClass = (node, cls) => walk(node).filter((n) => n.className.split(' ').includes(cls));
const byTag = (node, tag) => walk(node).filter((n) => n.tag === tag);

function load() {
  const { createElement } = makeDom();
  const calls = [];
  const toasts = [];
  const sb = {
    setStartWithWindows: async (on) => { calls.push(['setStartWithWindows', on]); return { ok: true, on }; },
    setWatchMode: async (mode) => { calls.push(['setWatchMode', mode]); return { ok: true, mode }; },
    setNotifySettings: async (opts) => { calls.push(['setNotifySettings', opts]); return { ok: true }; },
  };
  const names = ['el', 'esc', 'themeChoiceStep', 'everydayCard', 'warningLevel', 'chooseWatchMode', 'runOutRow', 'runOutChoiceGroup', 'CARD_CHEVRON', 'foldToggle', 'foldRow', 'alertsFoldOpen'];
  const src = `${names.map((n) => lift(n)).join('\n')}\nreturn { ${names.join(', ')} };`;
  const document = { createElement };
  const api = new Function('document', 'sb', 'toast', 'refreshEverydayCard', 'renderAccounts', src)(document, sb, (m) => toasts.push(m), () => {}, () => {});
  return { ...api, calls, toasts };
}

const EVERYDAY = (over = {}) => ({
  runOut: runOutView({ mode: 'off', accounts: [{ id: 'c1', provider: 'claude' }, { id: 'x1', provider: 'codex' }], installed: new Set(['claude', 'codex']) }),
  startWithWindows: { supported: true, on: false, disabledByWindows: false },
  thresholds: { session: 80, week: 85 },
  ...over,
});

test('Settings, General opens with the Everyday settings card, worded as the picture has it', () => {
  const { everydayCard } = load();
  const card = everydayCard(EVERYDAY());
  const text = card.textContent;
  assert.ok(text.startsWith('Everyday settings'), 'the card title comes first');
  for (const words of [
    'Start with Windows',
    'Keeps usage, alerts, switching and lending working after a restart.',
    'When an account runs out',
    'One setting for all tools',
    'Do nothing', 'You choose the account yourself on the Accounts tab.',
    'Tell me', 'A Windows notification names the next account with room. Click it to switch.',
    'Switch automatically', 'Switchboard picks the account for new terminals: the one with room whose week resets soonest. Codex switches once its accounts are on the switching list.',
    'You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at the levels below.',
    'Warn me at', '% of the five-hour limit and', '% of the weekly limit.',
  ]) assert.ok(text.includes(words), `shows: ${words}`);
  const radios = byTag(card, 'input').filter((n) => n.type === 'radio');
  assert.deepEqual(radios.map((r) => [r.value, r.checked]), [['off', true], ['notify', false], ['auto', false]]);
  const sw = byClass(card, 'sw')[0];
  assert.equal(sw.type, 'checkbox');
  assert.equal(sw.attrs.role, 'switch');
  assert.equal(sw.checked, false);
  const boxes = byTag(card, 'input').filter((n) => n.type === 'text');
  assert.deepEqual(boxes.map((b) => b.value), ['80', '85']);
});

test('the switch and the choices change the settings through the bridge', async () => {
  const { everydayCard, calls } = load();
  const card = everydayCard(EVERYDAY());
  const sw = byClass(card, 'sw')[0];
  sw.checked = true;
  await sw.fire('change');
  const auto = byTag(card, 'input').find((n) => n.type === 'radio' && n.value === 'auto');
  await auto.fire('change');
  assert.deepEqual(calls, [['setStartWithWindows', true], ['setWatchMode', 'auto']]);
});

test('a warning level is saved as a whole number from 1 to 100, and anything else is put back', async () => {
  const { everydayCard, warningLevel, calls, toasts } = load();
  assert.equal(warningLevel('90'), 90);
  assert.equal(warningLevel(' 75 % '), 75);
  for (const bad of ['0', '101', '7.5', 'abc', '', '-3']) assert.equal(warningLevel(bad), null, bad);
  const card = everydayCard(EVERYDAY());
  const [session, week] = byTag(card, 'input').filter((n) => n.type === 'text');
  session.value = '90';
  await session.fire('change');
  week.value = 'lots';
  await week.fire('change');
  assert.deepEqual(calls, [['setNotifySettings', { thresholds: { session: 90 } }]], 'only the five-hour level is saved, and only that key');
  assert.equal(week.value, '85', 'a value that is not a level is put back');
  assert.ok(toasts.some((t) => /whole number from 1 to 100/.test(t)));
});

test('Start with Windows says when it cannot be read or Windows has switched it off', () => {
  const { everydayCard } = load();
  assert.equal(startWithWindowsNote({ supported: true, on: true }), null);
  assert.equal(startWithWindowsNote({ supported: true, on: false }), null);
  assert.match(startWithWindowsNote({ supported: true, on: null }), /could not read/);
  assert.match(startWithWindowsNote({ supported: true, on: false, disabledByWindows: true }), /Windows has it switched off/);
  assert.equal(startWithWindowsNote({ supported: false, on: false }), 'Only on Windows.');
  // Shaped as sb.everydaySettings() sends it: the note is worded in core and sent along.
  const sent = (st) => ({ ...st, note: startWithWindowsNote(st) });
  const unknown = everydayCard(EVERYDAY({ startWithWindows: sent({ supported: true, on: null }) }));
  assert.equal(byClass(unknown, 'sw')[0].checked, false, 'unknown is not drawn as on');
  assert.ok(unknown.textContent.includes('Switchboard could not read whether it starts with Windows.'));
  const off = everydayCard(EVERYDAY({ startWithWindows: sent({ supported: true, on: false, disabledByWindows: true }) }));
  assert.ok(off.textContent.includes('Windows has it switched off under Startup apps.'));
  const away = everydayCard(EVERYDAY({ startWithWindows: sent({ supported: false, on: false }) }));
  assert.equal(byClass(away, 'sw')[0].disabled, true);
});

test('Accounts shows the same three choices as one row, with the one in use lit', async () => {
  const { runOutRow, calls } = load();
  const choices = runOutView({ mode: 'notify' }).choices.map(({ id, label, on }) => ({ id, label, on }));
  const row = runOutRow(choices);
  assert.ok(row.textContent.startsWith('When an account runs out'));
  assert.ok(row.textContent.endsWith('One setting for all tools'));
  const buttons = byClass(row, 'choice');
  assert.deepEqual(buttons.map((b) => [b.textContent, b.attrs['aria-checked']]), [['Do nothing', 'false'], ['Tell me', 'true'], ['Switch automatically', 'false']]);
  await buttons[1].click();
  assert.deepEqual(calls, [], 'the choice already in use asks for nothing');
  await buttons[2].click();
  assert.deepEqual(calls, [['setWatchMode', 'auto']]);
});

test('on Alerts, Send to Slack and Run a command fold behind one row that opens when either is set', () => {
  const { foldRow, alertsFoldOpen } = load();
  assert.equal(alertsFoldOpen({ webhookUrl: null, command: null }), false);
  assert.equal(alertsFoldOpen({ webhookUrl: null, command: 'node alert.js' }), true, 'a saved alert is never hidden');
  const { toggle, list } = foldRow(false, { label: 'Send to Slack or run a command' });
  assert.equal(list.classList.contains('open'), false);
  assert.equal(toggle.children[0].innerHTML, 'Send to Slack or run a command');
  toggle.click();
  assert.equal(list.classList.contains('open'), true);
  assert.equal(toggle.attrs['aria-expanded'], 'true');
  assert.equal(toggle.children[0].innerHTML, 'Send to Slack or run a command', 'the same label open: the chevron turns');
  // The warning levels are not on Alerts any more: they moved to the Everyday settings card.
  const alerts = lift('renderAlerts');
  assert.doesNotMatch(alerts, /thresholds|warning \(%\)/i, 'Alerts neither shows nor saves the warning levels');
  assert.match(alerts, /foldRow\(alertsFoldOpen\(notifyState\), \{ label: 'Send to Slack or run a command' \}\)/);
});

test('the Usage Monitor shows the setting as a link to Settings, General, and still changes nothing itself', () => {
  assert.match(MONITOR, /<button type="button" class="mode-link" id="watchLink">/);
  assert.match(MONITOR, /getElementById\('watchLink'\)\.addEventListener\('click', \(\) => sb\?\.flyoutAction\('open:settings'\)\)/);
  assert.match(MONITOR, /modeText\.textContent = `\$\{model\.watchMode\?\.label \?\? 'Do nothing'\}\. `;/);
  assert.match(MONITOR, /change\.textContent = 'Change';/);
  assert.doesNotMatch(MONITOR, /setWatchMode|setStartWithWindows/, 'the panel never writes either setting');
  assert.doesNotMatch(MONITOR, /flyout-mode|watchBadge/, 'the rounded label that did nothing is gone');
  // No test can draw the stylesheet, so its rules for the link are pinned whole: a link
  // coloured and underlined as one, on one line of its own under the title bar (beside the
  // title and the window buttons it ran to three lines), with a focus ring.
  assert.ok(MONITOR.indexOf('<div class="mode-row"><button type="button" class="mode-link" id="watchLink">') > MONITOR.indexOf('</div>', MONITOR.indexOf('<div class="head-right">')), 'under the title bar, not in it');
  const css = MONITOR.slice(MONITOR.indexOf('  .mode-row {'), MONITOR.indexOf('  .win-controls {'));
  assert.equal(css, [
    '  .mode-row {',
    '    flex-shrink: 0;',
    '    padding: var(--sp-4) var(--sp-6) 0;',
    '  }',
    '  .mode-link {',
    '    font: inherit;',
    '    font-size: var(--fs-sm);',
    '    line-height: 1.4;',
    '    color: var(--accent);',
    '    background: none;',
    '    border: none;',
    '    padding: 0;',
    '    text-align: left;',
    '    white-space: normal;',
    '    min-width: 0;',
    '    cursor: pointer;',
    '  }',
    '  .mode-link .ml-line { display: inline; }',
    '  .mode-link .ml-line + .ml-line { margin-left: var(--sp-2); }',
    '  .mode-link .ml-text { text-decoration: underline; text-underline-offset: 3px; }',
    '  .mode-link .ml-change { white-space: nowrap; }',
    '  .mode-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }',
    '  .mode-link svg {',
    '    width: 11px;',
    '    height: 11px;',
    '    margin-left: var(--sp-1);',
    '    vertical-align: -1.5px;',
    '    stroke: currentColor;',
    '    fill: none;',
    '    stroke-width: 1.75;',
    '    stroke-linecap: round;',
    '    stroke-linejoin: round;',
    '  }',
    '',
  ].join('\n'));
});

/**
 * The Usage Monitor's paint(), lifted out of usage-monitor.html and run against a small
 * page with the elements it looks up by id. The helpers it calls that only measure or
 * remember sizes are stood in for; the ones that draw (renderMeter and what it uses) are
 * the page's own.
 */
function paintMonitor(model, { flyoutResize = null, shellRows = null, bodyHeight = 0, rowRatios = {}, onUpdateRowScales = null } = {}) {
  const make = (tag, id = '') => {
    const node = {
      tag,
      id,
      className: '',
      _html: '',
      title: '',
      dataset: {},
      attrs: {},
      children: [],
      handlers: {},
      style: { setProperty: (k, v) => { node.style[k] = v; } },
      get innerHTML() { return node._html; },
      set innerHTML(v) { node._html = String(v); node.children = []; },
      get textContent() { return node._html.replace(/<[^>]+>/g, '') + node.children.map((c) => c.textContent).join(''); },
      set textContent(v) { node._html = String(v); node.children = []; },
      classList: {
        add: (...cs) => cs.forEach((c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); }),
        remove: (...cs) => { node.className = node.className.split(' ').filter((x) => x && !cs.includes(x)).join(' '); },
        toggle: (c, on) => (on ? node.classList.add(c) : node.classList.remove(c)),
      },
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      appendChild: (child) => { node.children.push(child); return child; },
      replaceChildren: (...kids) => { node.children = kids; },
      insertAdjacentHTML: (where, html) => { assert.equal(where, 'beforeend'); node.children.push(Object.assign(make('#html'), { _html: html })); },
    };
    return node;
  };
  const byId = Object.fromEntries(['shell', 'watchLink', 'btnTheme', 'themeIcon', 'btnPin', 'btnMax', 'maxIcon', 'btnDock', 'footNote', 'body'].map((id) => [id, make(id === 'watchLink' || id === 'btnTheme' ? 'button' : 'div', id)]));
  if (shellRows) {
    // The panel's fixed rows by height, with the body in its place among them.
    byId.body.scrollHeight = bodyHeight;
    byId.shell.children = shellRows.map((h) => (h === 'body' ? byId.body : Object.assign(make('div'), { offsetHeight: h })));
  }
  const document = { createElement: (tag) => make(tag), createTextNode: (text) => Object.assign(make('#text'), { _html: String(text) }), getElementById: (id) => byId[id] ?? null, querySelector: () => null };
  const sb = { trayFlyoutState: async () => model, flyoutAction: (action) => { (paintMonitor.actions ||= []).push(action); } };
  if (flyoutResize) sb.flyoutResize = flyoutResize;
  const names = ['esc', 'safeHexColor', 'defaultRowWeight', 'barTone', 'formatResetInfo', 'renderMeter', 'toneClass', 'badgeNode', 'noteChipNode', 'footNoteText', 'statusLineNode', 'statusShown', 'keptStatusLine', 'openingHeight', 'refitDockedFlyout', 'paint'];
  const src = `${names.map((n) => lift(n, MONITOR)).join('\n')}\nreturn paint();`;
  const standIns = {
    hideAccountHover: () => {},
    applyFlyoutTheme: () => {},
    loadRowWeights: () => ({}),
    loadRowRatios: () => rowRatios,
    attachRowResizer: () => {},
    bindAccountHover: () => {},
    updateRowScales: () => { if (onUpdateRowScales) onUpdateRowScales(byId); },
    requestAnimationFrame: () => {},
  };
  return new Function('document', 'sb', ...Object.keys(standIns), src)(document, sb, ...Object.values(standIns)).then(() => byId);
}

/** One line per node: tag.class#id, its HTML or text, then its children indented. */
function monitorOutline(node, depth = 0) {
  const head = `${node.tag}${node.className ? `.${node.className.split(' ').join('.')}` : ''}${node.id ? `#${node.id}` : ''}${node._html ? ` ${JSON.stringify(node._html)}` : ''}`;
  return [`${'  '.repeat(depth)}${head}`, ...node.children.map((c) => monitorOutline(c, depth + 1))].join('\n');
}

const MONITOR_MODEL = {
  watchMode: { label: 'Switch automatically' },
  warnings: [{ label: 'An account is close to its limit', action: 'open:accounts' }],
  providers: [{ id: 'claude', name: 'Claude Code', summary: 'Two accounts', accounts: [{ label: 'Main', rank: 1, active: true, session: { usedPercent: 42 }, week: { usedPercent: 10 } }] }],
};

test('the Usage Monitor draws "When an account runs out" as one link naming the choice, then the usage', async () => {
  const page = await paintMonitor(MONITOR_MODEL);
  assert.equal(monitorOutline(page.watchLink), [
    'button#watchLink',
    '  span.ml-line "<span class=\\"ml-text\\">When an account runs out:</span>"',
    '  span.ml-line',
    '    span.ml-text "Switch automatically. "',
    '      span.ml-change "Change"',
    '        #html "<svg viewBox=\\"0 0 16 16\\" aria-hidden=\\"true\\"><path d=\\"M5 11 11 5M6 5h5v5\\"/></svg>"',
  ].join('\n'), '"Change" and its arrow stay together, so the arrow never wraps onto a line alone');
  assert.deepEqual(page.body.children.map((c) => c.className), ['warn-banner', 'prov-group'], 'the warnings and every tool are still drawn after it');
  assert.match(page.body.children[1].textContent, /Five-hour: 42% used/);
  const unread = await paintMonitor({ ...MONITOR_MODEL, watchMode: undefined });
  assert.equal(unread.watchLink.children[1].children[0].textContent, 'Do nothing. Change', 'with no setting sent, the default choice');
});

// The Usage Monitor's part of the fit and status work: the status sentence, a footer that
// says where accounts are switched, words for the order, and reset times that fit.

test('the Usage Monitor starts with the same status sentence, and Show opens Switchboard on the first thing', async () => {
  const status = statusView({ checks: [{ id: 'cred-claude-work', level: 'warn', title: 'Claude Code Work is not signed in' }], watchMode: 'auto', lending: { on: true, needsYou: false } });
  paintMonitor.actions = [];
  const page = await paintMonitor({ ...MONITOR_MODEL, status });
  const line = page.body.children[0];
  assert.equal(line.className, 'status-line warn');
  assert.deepEqual(page.body.children.map((c) => c.className), ['status-line warn', 'warn-banner', 'prov-group'], 'above the warnings and the tools');
  assert.equal(line.children[1].textContent, '1 thing needs you: Claude Code Work is not signed in. Show');
  const show = line.children[1].children.find((c) => c.tag === 'button');
  for (const fn of show.handlers.click) await fn({});
  assert.deepEqual(paintMonitor.actions, ['open:health?check=cred-claude-work'], 'Show opens Health with that check brought into view');
  const calm = await paintMonitor({ ...MONITOR_MODEL, status: statusView({ checks: [], watchMode: 'auto', lending: { on: true, needsYou: false } }) });
  assert.equal(calm.body.children[0].className, 'status-line ok');
  assert.equal(calm.body.children[0].textContent, 'Nothing needs you. Switching: automatic. Lending: on.');
  const none = await paintMonitor(MONITOR_MODEL);
  assert.notEqual(none.body.children[0].className.split(' ')[0], 'status-line', 'no sentence sent, none drawn');
});

test('the Usage Monitor footer says when it was drawn in one short line, beside the buttons that open the window', async () => {
  const page = await paintMonitor(MONITOR_MODEL);
  assert.match(page.footNote.textContent, /^Updated \d{1,2}:\d{2}( [AP]M)?\.$/);
  assert.match(MONITOR, /<button class="btn primary" id="btnOpen">Open Switchboard<\/button>/, 'Open Switchboard says where accounts are switched');
  assert.doesNotMatch(MONITOR, /Read-only/, 'the old wording is gone from the panel');
});

// test('an account card shows its place in words when core sends one, and no number', async () => {
//   const one = await paintMonitor(MONITOR_MODEL);
//   assert.doesNotMatch(one.body.children[1].textContent, /#1/, 'one account: nothing at the right end');
//   const ordered = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
//     { label: 'Main', rank: 1, active: true, badge: 'NEW TERMINALS', badgeTone: 'current', order: null },
//     { label: 'Work', rank: 2, order: 'next' },
//     { label: 'Spare', rank: 3, order: 'then' },
//   ] }] };
//   const page = await paintMonitor(ordered);
//   const ranks = (node) => (node.className === 'acct-rank' ? [node.textContent] : node.children.flatMap(ranks));
//   assert.deepEqual(ranks(page.body), ['next', 'then']);
// });
test('an account card shows its #1, #2, #3 place at the top right, plus core\'s next or then word while automatic switching follows the list', async () => {
  const one = await paintMonitor(MONITOR_MODEL);
  const ranks = (node) => (node.className === 'acct-rank' ? [node.textContent] : node.children.flatMap(ranks));
  assert.deepEqual(ranks(one.body), ['#1']);
  const ordered = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true, badge: 'NEW TERMINALS', badgeTone: 'current', order: null },
    { label: 'Work', rank: 2, order: 'next' },
    { label: 'Spare', rank: 3, order: 'then' },
  ] }] };
  const page = await paintMonitor(ordered);
  assert.deepEqual(ranks(page.body), ['#1', '#2 \u00b7 next', '#3 \u00b7 then']);
  const manual = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true, badge: 'NEW TERMINALS', badgeTone: 'current', order: null },
    { label: 'Work', rank: 2, order: null },
  ] }] };
  assert.deepEqual(ranks((await paintMonitor(manual)).body), ['#1', '#2']);
});

// Lifted inside each test, so a helper missing from the page fails that test alone.
const monitorReset = () => new Function(`${lift('esc', MONITOR)}\n${lift('formatResetInfo', MONITOR)}\nreturn formatResetInfo;`)();

test('a reset time is worded by core, the way the Switching list words it, and keeps its time up to seven days out', () => {
  const resetInfo = monitorReset();
  const now = new Date(2026, 11, 17, 9, 0).getTime();
  const at = (days, hour, minute) => new Date(2026, 11, 17 + days, hour, minute).getTime();
  // The panel model carries core's words for each window (resetText, from resetWhen).
  const windowAt = (resetsAt) => {
    const model = trayFlyoutModel({
      providers: [{ id: 'claude', name: 'Claude Code' }], accounts: [{ id: 'w', provider: 'claude', label: 'Work', home: 'x' }],
      activeIds: { claude: 'w' }, signedIn: { w: true }, now,
      quotas: { w: { windows: [{ key: 'session', usedPercent: 10, resetsAt }, { key: 'week', usedPercent: 20, resetsAt }] } },
    });
    return model.providers[0].accounts[0].windows[0];
  };
  for (const days of [0, 3, 6.25, 6.9, 20]) {
    const when = at(Math.floor(days), 17, 45) + (days % 1) * 24 * 60 * 60 * 1000;
    const win = windowAt(when);
    assert.equal(win.resetText, resetWhen(when, now), `${days} days out: the Switching list's words`);
    assert.equal(resetInfo(win, now), ` &middot; Resets ${win.resetText}`);
  }
  assert.match(resetInfo(windowAt(at(0, 17, 45)), now), /^ &middot; Resets \d{1,2}:45( [AP]M)?$/, 'the time alone today');
  assert.match(resetInfo(windowAt(at(3, 17, 45)), now), /^ &middot; Resets [A-Z][a-z]{2} \d{1,2}:45( [AP]M)?$/, 'such as "Resets Sun 5:45 PM"');
  assert.match(resetInfo(windowAt(at(6, 3, 45)), now), /\d{1,2}:45/, 'six days out a weekly limit keeps its time');
  assert.match(resetInfo(windowAt(at(20, 17, 45)), now), /^ &middot; Resets ([A-Z][a-z]{2} \d{1,2}|\d{1,2} [A-Z][a-z]{2})$/, 'a month name and day, no time');
  assert.equal(resetInfo({ resetsAt: at(-1, 9, 0), resetText: 'Wed 9:00 AM' }, now), ' &middot; Reset passed');
  assert.doesNotMatch(lift('formatResetInfo', MONITOR), /toLocale/, 'the panel words no time itself');
});

// test('the Usage Monitor keeps every card at its natural height and its text at its normal size, at its own size and maximised', () => {
//   const rules = rulesOf(styleOf(pageText('monitor')));
//   const scaled = rules.flatMap((r) => Object.entries(r.decls).filter(([, v]) => /var\(--(row|bar|pad|head)-scale/.test(v)).map(([k, v]) => `${r.head} {${k}:${v}}`));
//   assert.deepEqual(scaled, [], 'no size grows with the room the panel has');
//   const meters = rules.find((r) => r.head === '.meters');
//   assert.notEqual(meters.decls['justify-content'], 'space-evenly', 'the meters sit at the top of their card, not spread over a stretched one');
// });
// test('the Usage Monitor keeps scale 1 when docked at the 650 px tray floor and scales without overlap or drift only when maximised or user-sized with spare room', () => {
test('the Usage Monitor keeps untouched docked rows at scale 1, scales single rows up or compact at any size, and shares spare room without overlap or drift', () => {
  const rules = rulesOf(styleOf(pageText('monitor')));
  const meters = rules.find((r) => r.head === '.meters');
  assert.equal(meters.decls['justify-content'], 'space-evenly', 'meters distribute evenly across stretched cards');
  const fillRule = rules.find((r) => r.head === '.flyout-body.fill-height .prov-group');
  assert.ok(fillRule && /--prov-weight/.test(fillRule.decls.flex ?? ''), 'fill-height shares surplus height by row weight');
  const compactRule = rules.find((r) => r.head === '.flyout-body.fill-height .prov-group.lane-compacted');
  assert.equal(compactRule?.decls.flex, '0 0 auto', 'compacted rows opt out of fill-height stretching');
  assert.equal(compactRule?.decls['min-height'], '0');

  const mkGroup = ({ naturalGroupH = 170, naturalListH = 128, getAllocGroupH = () => 170, getAllocListH = () => 128, overflowAtScale = Infinity } = {}) => {
    const style = {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
      getPropertyValue(k) { return this[k] ?? ''; },
    };
    const classes = new Set(['prov-group']);
    const curScale = () => Number(style['--row-scale']) || 1;
    const listEl = {
      clientWidth: 640,
      get offsetHeight() { return Math.round(naturalListH * curScale()); },
      get clientHeight() { return bodyState.fill && !classes.has('lane-compacted') ? getAllocListH() : Math.round(naturalListH * curScale()); },
    };
    return {
      dataset: { meters: '2', provKey: 'claude', defaultWeight: '1.28' },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      style,
      clientWidth: 640,
      get offsetHeight() { return Math.round(naturalGroupH * curScale()); },
      get clientHeight() { return bodyState.fill && !classes.has('lane-compacted') ? getAllocGroupH() : Math.round(naturalGroupH * curScale()); },
      get scrollHeight() {
        const ag = getAllocGroupH();
        return curScale() > overflowAtScale ? ag + 14 : ag;
      },
      querySelector: () => listEl,
      querySelectorAll: (sel) => (sel === '.acct-row' ? [{ clientWidth: 620 }] : []),
    };
  };

  const src = ['naturalGroupMetrics', 'largestFittingScale', 'labelsOnOneLine', 'updateRowScales'].map((n) => lift(n, MONITOR)).join('\n');
  const statusChild = { offsetHeight: 28, classList: { contains: () => false } };
  let bodyState = { fill: false };

  const makeBody = (clientHeight, children) => {
    const classes = new Set();
    bodyState = { get fill() { return classes.has('fill-height'); } };
    return {
      classes,
      body: {
        clientHeight,
        children,
        classList: {
          add: (...c) => c.forEach((x) => classes.add(x)),
          remove: (...c) => c.forEach((x) => classes.delete(x)),
        },
      },
    };
  };

  // 1. Tray-opened docked panel at 650 px minimum height (body 522 px, two small 1-account tools
  //    taking ~368 px): untouched rows keep scale 1 and fill-height off while offering the drag bars,
  //    and saved row sizes grow or compact directly in the docked panel without turning fill-height on.
  const dockedG1 = mkGroup({ naturalGroupH: 170, naturalListH: 128, getAllocGroupH: () => 230, getAllocListH: () => 188 });
  const dockedG2 = mkGroup({ naturalGroupH: 170, naturalListH: 128, getAllocGroupH: () => 230, getAllocListH: () => 188 });
  const docked = makeBody(522, [statusChild, dockedG1, dockedG2]);
  const runDocked = () => new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: docked.body, shell: { classList: { contains: () => false } } })[id],
    querySelectorAll: () => [dockedG1, dockedG2],
  });
  runDocked();
  // assert.deepEqual([...docked.classes], [], 'docked tray flyout never stretches or shows drag bars even with spare height');
  assert.deepEqual([...docked.classes], ['can-resize-rows'], 'docked tray flyout keeps drag bars available without auto-stretching');
  assert.equal(dockedG1.style['--row-scale'], '1');
  assert.equal(dockedG2.style['--row-scale'], '1');

  dockedG1.dataset.laneRatio = '1.45';
  dockedG2.dataset.laneRatio = '0.72';
  runDocked();
  assert.deepEqual([...docked.classes], ['can-resize-rows'], 'docked tray flyout keeps fill-height off even with saved row sizes');
  assert.equal(dockedG1.style['--lane-min-h'], `${Math.round(170 * 1.45)}px`, 'docked enlarged row applies --lane-min-h');
  assert.ok(Number(dockedG1.style['--row-scale']) > 1, 'docked enlarged row scales up');
  assert.equal(dockedG2.classList.contains('lane-compacted'), true, 'docked compacted row carries lane-compacted');
  assert.ok(Number(dockedG2.style['--row-scale']) < 1, 'docked compacted row scales down');

  // 2. Maximised panel when cards + resizers exceed the viewport (776 px natural in 596 px body,
  //    such as a 1080p display at 150% scaling with many accounts): keeps drag bars available while
  //    scrolling cleanly at scale 1, and honours direct per-lane compact (< 1) or enlarged (> 1) ratios.
  const crowdedGroups = [1, 2, 3, 4].map(() => mkGroup({ naturalGroupH: 194, naturalListH: 152 }));
  const crowded = makeBody(596, [statusChild, ...crowdedGroups]);
  new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: crowded.body, shell: { classList: { contains: (c) => c === 'maximized' } } })[id],
    querySelectorAll: () => crowdedGroups,
  });
  // assert.deepEqual([...crowded.classes], [], 'maximised without spare height scrolls cleanly at scale 1');
  assert.deepEqual([...crowded.classes], ['can-resize-rows'], 'crowded maximised screen still shows drag bars on every row');

  crowdedGroups[0].dataset.laneRatio = '0.72';
  crowdedGroups[1].dataset.laneRatio = '1.45';
  new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: crowded.body, shell: { classList: { contains: (c) => c === 'maximized' } } })[id],
    querySelectorAll: () => crowdedGroups,
  });
  assert.equal(crowdedGroups[0].classList.contains('lane-compacted'), true, 'compacted lane carries lane-compacted class');
  assert.equal(crowdedGroups[1].classList.contains('lane-compacted'), false);
  assert.ok(Number(crowdedGroups[0].style['--row-scale']) < 1, `compacted lane shrinks text (${crowdedGroups[0].style['--row-scale']})`);
  assert.ok(Number(crowdedGroups[0].style['--pad-scale']) < 0.7, `compacted lane tightens padding (${crowdedGroups[0].style['--pad-scale']})`);
  assert.equal(crowdedGroups[1].style['--lane-min-h'], `${Math.round(194 * 1.45)}px`, 'enlarged lane sets target min-height');
  assert.ok(Number(crowdedGroups[1].style['--row-scale']) > 1, `enlarged lane grows text (${crowdedGroups[1].style['--row-scale']})`);
  assert.ok(Number(crowdedGroups[1].style['--bar-scale']) > 1, `enlarged lane grows bars (${crowdedGroups[1].style['--bar-scale']})`);

  // All rows compacted in a spacious maximised window: fill-height stays off so compacted rows stay compact.
  const allCompactGroups = [mkGroup({ naturalGroupH: 170, naturalListH: 128 }), mkGroup({ naturalGroupH: 170, naturalListH: 128 })];
  allCompactGroups[0].dataset.laneRatio = '0.72';
  allCompactGroups[1].dataset.laneRatio = '0.75';
  const allCompactBody = makeBody(900, [statusChild, ...allCompactGroups]);
  new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: allCompactBody.body, shell: { classList: { contains: (c) => c === 'maximized' } } })[id],
    querySelectorAll: () => allCompactGroups,
  });
  assert.deepEqual([...allCompactBody.classes], ['can-resize-rows'], 'fill-height stays off when every row is compacted');

  // Sub-1 weights on active rows are normalized to sum >= 1 before fill-height turns on, preventing an empty band.
  const lowW1 = mkGroup({ naturalGroupH: 170, naturalListH: 128, getAllocGroupH: () => 300, getAllocListH: () => 258 });
  const lowW2 = mkGroup({ naturalGroupH: 170, naturalListH: 128, getAllocGroupH: () => 300, getAllocListH: () => 258 });
  lowW1.style.setProperty('--prov-weight', '0.01');
  lowW2.style.setProperty('--prov-weight', '0.01');
  const lowWBody = makeBody(900, [statusChild, lowW1, lowW2]);
  new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: lowWBody.body, shell: { classList: { contains: (c) => c === 'maximized' } } })[id],
    querySelectorAll: () => [lowW1, lowW2],
  });
  assert.ok(Number(lowW1.style['--prov-weight']) + Number(lowW2.style['--prov-weight']) >= 1, 'active weights sum to at least 1 in fill-height');

  // 3. Maximised / user-sized panel with genuine spare height: scales up, counts the 16 px drag bar
  //    in --base-group-h, caps scale before overflowing allocGroupH, and shrinking back matches a
  //    fresh open (if updateRowScales failed to reset scales before measuring offsetHeight, the
  //    getter above would return 170 * bigRowScale and fail this check).
  let currentAllocListH = 360;
  let currentAllocGroupH = 402;
  const tallGroup = mkGroup({
    naturalGroupH: 170,
    naturalListH: 128,
    getAllocGroupH: () => currentAllocGroupH,
    getAllocListH: () => currentAllocListH,
  });
  const tall = makeBody(900, [statusChild, tallGroup]);
  const runTall = () => new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: tall.body, shell: { classList: { contains: (c) => c === 'custom-sized' } } })[id],
    querySelectorAll: () => [tallGroup],
  });
  runTall();
  assert.deepEqual([...tall.classes].sort(), ['can-resize-rows', 'fill-height']);
  assert.equal(tallGroup.style['--base-group-h'], '170px', 'measured natural height with 16 px resizer is stored');
  const bigRowScale = Number(tallGroup.style['--row-scale']);
  for (const k of ['--row-scale', '--bar-scale', '--pad-scale', '--head-scale']) {
    assert.ok(Number(tallGroup.style[k]) > 1, `${k} grows above 1 on a larger screen (${tallGroup.style[k]})`);
  }

  // Shrink from 900 px down to 320 px body: must match a fresh open at 320 px, not keep prior scale.
  tall.body.clientHeight = 320;
  currentAllocGroupH = 240;
  currentAllocListH = 198;
  runTall();
  const shrunkScale = tallGroup.style['--row-scale'];
  assert.ok(Number(shrunkScale) < bigRowScale, `shrinking lowers scale from ${bigRowScale} to ${shrunkScale}`);

  const freshGroup = mkGroup({ naturalGroupH: 170, naturalListH: 128, getAllocGroupH: () => 240, getAllocListH: () => 198 });
  const fresh = makeBody(320, [statusChild, freshGroup]);
  new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: fresh.body, shell: { classList: { contains: (c) => c === 'custom-sized' } } })[id],
    querySelectorAll: () => [freshGroup],
  });
  assert.equal(shrunkScale, freshGroup.style['--row-scale'], 'shrinking matches opening fresh at that height');

  // Overflow cap: if growing above 1.15 would push content past allocGroupH, updateRowScales steps back.
  const cappedGroup = mkGroup({ naturalGroupH: 170, naturalListH: 128, getAllocGroupH: () => 280, getAllocListH: () => 238, overflowAtScale: 1.15 });
  const capped = makeBody(400, [statusChild, cappedGroup]);
  new Function('document', `${src}\nupdateRowScales();`)({
    getElementById: (id) => ({ body: capped.body, shell: { classList: { contains: (c) => c === 'maximized' } } })[id],
    querySelectorAll: () => [cappedGroup],
  });
  assert.ok(Number(cappedGroup.style['--row-scale']) <= 1.15, `capped before overlapping next row (${cappedGroup.style['--row-scale']})`);
});

test('saved Usage Monitor row weights and sizes ignore bad storage entries and clamp out-of-range numbers', () => {
  const store = new Map();
  const localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  const src = ['ROW_WEIGHTS_KEY', 'ROW_RATIOS_KEY', 'loadRowWeights', 'loadRowRatios'].map((n) => lift(n, MONITOR)).join('\n');
  const probe = new Function('localStorage', `let memoryRowWeights = {};\nlet memoryRowRatios = {};\n${src}\nreturn { loadRowWeights, loadRowRatios };`)(localStorage);
  for (const bad of ['{not-json', '[]', '[1,2]', '"str"', '42', 'null']) {
    store.set('sb:flyoutRowWeights', bad);
    store.set('sb:flyoutRowRatios', bad);
    assert.deepEqual(probe.loadRowWeights(), {});
    assert.deepEqual(probe.loadRowRatios(), {});
  }
  store.set('sb:flyoutRowWeights', '{"__proto__":{"polluted":1},"constructor":2,"claude":1.5,"tiny":0.001,"bad":"0x10","bool":true,"neg":-2,"huge":1e308}');
  store.set('sb:flyoutRowRatios', '{"__proto__":{"polluted":1},"claude":0.2,"codex":9.5,"nearOne":1.01,"str":"1.4","arr":[2],"ok":1.4}');
  assert.equal(({}).polluted, undefined, 'no prototype pollution');
  assert.deepEqual(probe.loadRowWeights(), { claude: 1.5, tiny: 0.005, huge: 20 });
  assert.deepEqual(probe.loadRowRatios(), { claude: 0.68, codex: 3, ok: 1.4 });
});

// test('dragging a Usage Monitor tool row divider adjusts row weights and double-clicking resets them', () => {
test('dragging a Usage Monitor tool row divider grows or compacts a row, trades spare-height weights safely, refits when docked, and resets on double-click', () => {
  const winListeners = {};
  const window = {
    addEventListener: (ev, fn) => { winListeners[ev] = fn; },
    removeEventListener: (ev) => { delete winListeners[ev]; },
  };
  const store = new Map();
  const localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k),
  };
  const mkRowGroup = (key, height) => {
    let curHeight = height;
    const g = {
      dataset: { provKey: key, meters: '2', defaultWeight: '1.28', laneRatio: '1', naturalHeight: '168' },
      style: { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] ?? ''; } },
      children: [],
      clientWidth: 480,
      get clientHeight() { return curHeight; },
      setHeight(h) { curHeight = h; },
      getBoundingClientRect: () => ({ height: curHeight }),
      querySelector: () => ({ clientWidth: 480 }),
      querySelectorAll: () => [{ clientWidth: 460 }],
      appendChild(c) { this.children.push(c); return c; },
    };
    return g;
  };

  const src = [
    'ROW_WEIGHTS_KEY',
    'ROW_RATIOS_KEY',
    'loadRowWeights',
    'saveRowWeights',
    'loadRowRatios',
    'saveRowRatios',
    'openingHeight',
    'refitDockedFlyout',
    'resetRowWeights',
    'naturalGroupMetrics',
    'attachRowResizer',
  ].map((n) => lift(n, MONITOR)).join('\n');

  const makeRunner = ({ groups, inFill = false, docked = false, bodyScrollHeight = 520, onResize = null, onScale = null }) => {
    const bodyClasses = new Set(inFill ? ['fill-height', 'can-resize-rows'] : ['can-resize-rows']);
    const body = {
      scrollHeight: bodyScrollHeight,
      style: {},
      classList: {
        add: (...cs) => cs.forEach((c) => bodyClasses.add(c)),
        remove: (...cs) => cs.forEach((c) => bodyClasses.delete(c)),
        contains: (c) => bodyClasses.has(c),
      },
    };
    const shell = {
      dataset: { docked: docked ? '1' : '0' },
      children: [{ offsetHeight: 40 }, { offsetHeight: 28 }, body, { offsetHeight: 50 }],
    };
    const handles = [];
    const document = {
      getElementById: (id) => ({ body, shell })[id] ?? null,
      createElement: () => {
        const h = {
          className: '',
          title: '',
          handlers: {},
          classList: { add: () => {}, remove: () => {} },
          addEventListener(ev, fn) { (this.handlers[ev] ||= []).push(fn); },
        };
        handles.push(h);
        return h;
      },
      querySelectorAll: () => groups,
    };
    const sb = onResize ? { flyoutResize: onResize } : {};
    const api = new Function(
      'document',
      'window',
      'localStorage',
      'sb',
      'requestAnimationFrame',
      'updateRowScales',
      `let memoryRowWeights = {};\nlet memoryRowRatios = {};\n${src}\nreturn { attachRowResizer, loadRowWeights, loadRowRatios, saveRowRatios, resetRowWeights };`,
    )(document, window, localStorage, sb, (fn) => fn(), () => { if (onScale) onScale({ body, groups }); });
    return { api, handles, body, shell };
  };

  // 1. Spare-height fill mode: trades weights, clears stale per-row ratio, respects enlarged neighbour base,
  //    never refits when not docked, and double-click resets.
  const g1 = mkRowGroup('claude', 342);
  g1.style.setProperty('--base-group-h', '252px');
  const g2 = mkRowGroup('codex', 258);
  g2.style.setProperty('--base-group-h', '168px');
  const g3 = mkRowGroup('gemini', 258);
  g3.style.setProperty('--base-group-h', '168px');
  g2.dataset.laneRatio = '1.4';
  store.set('sb:flyoutRowRatios', JSON.stringify({ codex: 1.4 }));
  const nonDockedResizes = [];
  const fillRun = makeRunner({ groups: [g1, g2, g3], inFill: true, docked: false, onResize: (h) => nonDockedResizes.push(h) });
  fillRun.api.attachRowResizer(g1, () => [g1, g2, g3]);
  fillRun.api.attachRowResizer(g2, () => [g1, g2, g3]);
  fillRun.api.attachRowResizer(g3, () => [g1, g2, g3]);
  fillRun.handles[1].handlers.mousedown[0]({ button: 0, clientY: 258, preventDefault() {} });
  // Purely sideways move (rawDelta === 0 before first vertical move) must leave g2's 1.4 ratio intact.
  winListeners.mousemove({ clientY: 258 });
  assert.equal(g2.dataset.laneRatio, '1.4', 'sideways zero-pixel move before vertical movement keeps enlarged ratio');
  winListeners.mousemove({ clientY: 278 });
  const movedWeight = Number(g2.style['--prov-weight']);
  // Returning to startY during an active drag restores the starting weight share.
  winListeners.mousemove({ clientY: 258 });
  assert.ok(Number(g2.style['--prov-weight']) < movedWeight, 'returning cursor to startY reverses the mid-drag weight change');
  winListeners.mousemove({ clientY: 268 });
  winListeners.mouseup();
  assert.equal(nonDockedResizes.length, 0, 'non-docked window never calls flyoutResize on mouseup');
  assert.equal(g2.dataset.laneRatio, '1', 'trading weights within fill-height clears stale direct ratio');
  assert.deepEqual(JSON.parse(store.get('sb:flyoutRowRatios')), {});
  assert.ok(Number(g2.style['--prov-weight']) > Number(g1.style['--prov-weight']), 'dragging Codex down grows Codex weight above enlarged Claude without stealing Claude base');
  assert.ok(Number(g2.style['--prov-weight']) > Number(g3.style['--prov-weight']), 'dragging Codex down drains Gemini below it');
  const weightSum3 = Number(g1.style['--prov-weight']) + Number(g2.style['--prov-weight']) + Number(g3.style['--prov-weight']);
  assert.ok(Math.abs(weightSum3 - 3) < 0.01, `active weights normalize to active count (${weightSum3})`);
  fillRun.handles[1].handlers.dblclick[0]({ preventDefault() {}, stopPropagation() {} });
  assert.equal(nonDockedResizes.length, 0, 'non-docked window never calls flyoutResize on double-click reset');
  assert.equal(store.has('sb:flyoutRowWeights'), false, 'double-clicking clears saved weights');
  assert.equal(g1.style['--prov-weight'], '1.28');
  assert.equal(g2.style['--prov-weight'], '1.28');

  // 2. Dragging a fill-height row up into the 1x snap band keeps its floor weight instead of jumping to defaultWeight.
  const s1 = mkRowGroup('claude', 287);
  const s2 = mkRowGroup('codex', 287);
  const s3 = mkRowGroup('gemini', 287);
  const snapRun = makeRunner({ groups: [s1, s2, s3], inFill: true });
  snapRun.api.attachRowResizer(s1, () => [s1, s2, s3]);
  snapRun.api.attachRowResizer(s2, () => [s1, s2, s3]);
  snapRun.api.attachRowResizer(s3, () => [s1, s2, s3]);
  snapRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 287, preventDefault() {} });
  winListeners.mousemove({ clientY: 165 }); // 165 / 168 = 0.982, inside 1x snap band
  winListeners.mouseup();
  assert.equal(s1.dataset.laneRatio, '1');
  assert.ok(Number(s1.style['--prov-weight']) < 0.02, `row at 1x snap floor keeps 0.005 floor weight (${s1.style['--prov-weight']})`);
  assert.equal(snapRun.api.loadRowWeights().claude, 0.005, '0.005 floor weight persists and reloads without dropping to defaultWeight');
  store.clear();

  // 3. Lone row stretched by fill-height (or lone compacted row expanding back into fill-height):
  //    never saves a hidden enlarged ratio, and compacts cleanly on upward drag.
  const lone = mkRowGroup('claude', 783);
  lone.dataset.naturalHeight = '166';
  const loneRun = makeRunner({ groups: [lone], inFill: true });
  loneRun.api.attachRowResizer(lone, () => [lone]);
  loneRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 783, preventDefault() {} });
  winListeners.mousemove({ clientY: 1450 }); // +667 px so directDesired > startHeights (783), testing maxH > startHeights guard
  winListeners.mouseup();
  assert.equal(lone.dataset.laneRatio, '1', 'downward drag on already-stretched >3x lone row never saves 3x');
  assert.deepEqual(loneRun.api.loadRowRatios(), {});
  loneRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 783, preventDefault() {} });
  winListeners.mousemove({ clientY: 733 });
  winListeners.mouseup();
  assert.ok(Number(lone.dataset.laneRatio) < 0.75, `upward drag compacts lone row (${lone.dataset.laneRatio})`);

  // Lone compacted row starting with fill-height off, where restoring 1x re-enables fill-height mid-drag:
  lone.setHeight(120);
  const loneRestoreRun = makeRunner({
    groups: [lone],
    inFill: false,
    onScale: ({ body }) => {
      if (Number(lone.dataset.laneRatio) >= 0.999) {
        body.classList.add('fill-height');
        lone.setHeight(810);
      } else {
        body.classList.remove('fill-height');
        lone.setHeight(120);
      }
    },
  });
  loneRestoreRun.api.attachRowResizer(lone, () => [lone]);
  loneRestoreRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 120, preventDefault() {} });
  winListeners.mousemove({ clientY: 240 });
  winListeners.mouseup();
  assert.equal(lone.dataset.laneRatio, '1', 'restoring a lone compacted row into fill-height keeps ratio at 1');
  assert.deepEqual(loneRestoreRun.api.loadRowRatios(), {});
  store.clear();

  // 4. Restoring or nudging a compacted row while other rows fill the window:
  //    nudging inside the compacted range leaves other active rows untouched and measures from directBaseH,
  //    while restoring above 1x follows the cursor smoothly without jumping to defaultWeight.
  const w1 = mkRowGroup('claude', 220);
  const w2 = mkRowGroup('codex', 354);
  const w3 = mkRowGroup('gemini', 354);
  const weightRun = makeRunner({ groups: [w1, w2, w3], inFill: true });
  weightRun.api.attachRowResizer(w1, () => [w1, w2, w3]);
  weightRun.api.attachRowResizer(w2, () => [w1, w2, w3]);
  weightRun.api.attachRowResizer(w3, () => [w1, w2, w3]);
  weightRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 220, preventDefault() {} });
  winListeners.mousemove({ clientY: 126 });
  winListeners.mouseup();
  // Set drawn height to 136 (higher than 168 * 0.75 = 126) to prove baseForDirect uses directBaseH (126), not drawn 136.
  w1.setHeight(136);
  w2.setHeight(406);
  w3.setHeight(354);
  assert.equal(w1.dataset.laneRatio, '0.75');
  const beforeW2 = w2.style['--prov-weight'];
  const beforeW3 = w3.style['--prov-weight'];
  assert.ok(Math.abs(Number(beforeW2) + Number(beforeW3) - 2) < 0.01);
  // Grab already-compacted w1 and nudge 2 px up: w1 shrinks below 0.75 (no upward creep) and w2/w3 weights stay unchanged.
  weightRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 136, preventDefault() {} });
  winListeners.mousemove({ clientY: 134 });
  winListeners.mouseup();
  assert.ok(Number(w1.dataset.laneRatio) < 0.75, `upward nudge shrinks compacted ratio without pixel creep (${w1.dataset.laneRatio})`);
  assert.equal(w2.style['--prov-weight'], beforeW2, 'nudging an already-compacted row does not drain the neighbour below it');
  assert.equal(w3.style['--prov-weight'], beforeW3, 'other active rows keep their exact share');
  // Snap back to 1x from equal active neighbours (380 / 380): recovery up to natural height is shared proportionally.
  w2.setHeight(380);
  w3.setHeight(380);
  weightRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 136, preventDefault() {} });
  winListeners.mousemove({ clientY: 178 }); // directBaseH 124 + 42 = 166, inside 1x snap band
  winListeners.mouseup();
  assert.equal(w1.dataset.laneRatio, '1');
  assert.equal(w2.style['--prov-weight'], w3.style['--prov-weight'], 'recovery up to natural height is shared proportionally across active rows');
  // Reset w1 compacted again and drag +82 px past natural height (directBaseH 124 + 82 = 206, 38 px above 168):
  w1.dataset.laneRatio = '0.738';
  w1.setHeight(136);
  weightRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 136, preventDefault() {} });
  winListeners.mousemove({ clientY: 218 });
  winListeners.mouseup();
  assert.equal(w1.dataset.laneRatio, '1');
  assert.ok(Number(w1.style['--prov-weight']) < 0.5, `restored row takes cursor share instead of jumping (${w1.style['--prov-weight']})`);
  const sumW3 = Number(w1.style['--prov-weight']) + Number(w2.style['--prov-weight']) + Number(w3.style['--prov-weight']);
  assert.ok(Math.abs(sumW3 - 3) < 0.01, `active weights sum to 3 (${sumW3})`);
  store.clear();

  // 5. Direct resizing when there is no spare window height (docked popup or 150%-scaled screen):
  //    grows, compacts, snaps back to 1x near natural height, refits docked popup on mouseup and reset.
  const c1 = mkRowGroup('claude', 168);
  const c2 = mkRowGroup('codex', 168);
  const dockedResizes = [];
  const crowdedRun = makeRunner({
    groups: [c1, c2],
    inFill: false,
    docked: true,
    bodyScrollHeight: 490,
    onResize: (h) => dockedResizes.push(h),
  });
  crowdedRun.api.attachRowResizer(c1, () => [c1, c2]);
  crowdedRun.api.attachRowResizer(c2, () => [c1, c2]);

  // Drag down by 72 px on a 168 px lane -> grows above 1x and refits docked popup on mouseup.
  crowdedRun.handles[0].handlers.mousedown[0]({ button: 0, clientY: 200, preventDefault() {} });
  winListeners.mousemove({ clientY: 272 });
  assert.equal(dockedResizes.length, 0, 'docked window does not jump mid-drag');
  winListeners.mouseup();
  assert.equal(dockedResizes.length, 1, 'docked popup refits immediately when drag ends');
  assert.ok(Number(c1.dataset.laneRatio) > 1.35, `dragging down enlarges lane in scrolling window (${c1.dataset.laneRatio})`);
  assert.ok(crowdedRun.api.loadRowRatios().claude > 1.35, 'persisted through real saveRowRatios');

  // Drag up by 45 px on a 168 px lane -> compacts below 1x.
  crowdedRun.handles[1].handlers.mousedown[0]({ button: 0, clientY: 400, preventDefault() {} });
  winListeners.mousemove({ clientY: 355 });
  winListeners.mouseup();
  c2.setHeight(123);
  assert.ok(Number(c2.dataset.laneRatio) < 0.8, `dragging up compacts lane in scrolling window (${c2.dataset.laneRatio})`);
  assert.ok(crowdedRun.api.loadRowRatios().codex < 0.8);

  // Drag compacted c2 back within 2 px of 168 px -> snaps cleanly back to 1x.
  crowdedRun.handles[1].handlers.mousedown[0]({ button: 0, clientY: 123, preventDefault() {} });
  winListeners.mousemove({ clientY: 167 });
  winListeners.mouseup();
  assert.equal(c2.dataset.laneRatio, '1', 'snaps cleanly back to 1x near natural height');
  assert.equal(crowdedRun.api.loadRowRatios().codex, undefined);

  // Double-click resets both ratios and weights and refits docked popup.
  const beforeResetCount = dockedResizes.length;
  crowdedRun.handles[0].handlers.dblclick[0]({ preventDefault() {}, stopPropagation() {} });
  assert.equal(store.has('sb:flyoutRowRatios'), false, 'double-clicking clears saved per-lane ratios');
  assert.equal(c1.dataset.laneRatio, '1');
  assert.equal(c2.dataset.laneRatio, '1');
  assert.equal(dockedResizes.length, beforeResetCount + 1, 'double-click reset refits docked popup');
});

test('the Usage Monitor draws a 3 px coloured top stripe only for valid hex colours, and both windows cycle themes from their top bar', async () => {
  const model = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true, color: '#2563eb' },
    { label: 'Work', rank: 2, active: false, color: '#16a34a' },
    { label: 'Bad', rank: 3, active: false, color: 'red; position:fixed' },
  ] }] };
  const page = await paintMonitor(model);
  const rows = [];
  const walkRows = (n) => { if (/\bacct-row\b/.test(n.className)) rows.push(n); n.children.forEach(walkRows); };
  walkRows(page.body);
  assert.equal(rows[0].style.boxShadow, 'inset 3px 0 0 var(--accent), inset 0 3px 0 #2563eb');
  assert.equal(rows[1].style.boxShadow, 'inset 0 3px 0 #16a34a');
  assert.equal(rows[2].style.boxShadow, undefined, 'an invalid colour string never reaches inline boxShadow');

  // Top-bar theme button in the main window updates its icon, label and the Settings radio group together.
  const { createElement } = makeDom();
  const rootEl = createElement('html');
  const topBtn = createElement('button');
  topBtn.id = 'themeBtn';
  const darkRadio = createElement('button');
  darkRadio.className = 'choice';
  darkRadio.dataset.themeMode = 'dark';
  const lightRadio = createElement('button');
  lightRadio.className = 'choice on';
  lightRadio.dataset.themeMode = 'light';
  let cycled = 0;
  const winDoc = {
    documentElement: rootEl,
    querySelector: (s) => (s === '#themeBtn' ? topBtn : null),
    querySelectorAll: (s) => (s === '.choice[data-theme-mode]' ? [lightRadio, darkRadio] : []),
  };
  const winThemeSrc = ['$', 'THEME_ICONS', 'applyThemeInfo', 'cycleThemeChoice'].map((n) => lift(n, HTML)).join('\n');
  const winTheme = new Function('document', 'sb', `${winThemeSrc}\nreturn { applyThemeInfo, cycleThemeChoice };`)(winDoc, {
    cycleTheme: async () => {
      cycled += 1;
      return { theme: 'dark', effectiveTheme: 'dark', title: 'Appearance: Dark (click for Match Windows)' };
    },
  });
  await winTheme.cycleThemeChoice();
  assert.equal(cycled, 1);
  assert.equal(rootEl.getAttribute('data-theme'), 'dark');
  assert.equal(rootEl.getAttribute('data-theme-mode'), 'dark');
  assert.equal(topBtn.title, 'Appearance: Dark (click for Match Windows)');
  assert.equal(topBtn.getAttribute('aria-label'), 'Appearance: Dark (click for Match Windows)');
  assert.equal(darkRadio.getAttribute('aria-checked'), 'true', 'Settings, General Appearance stays in sync');
  assert.equal(lightRadio.getAttribute('aria-checked'), 'false');

  // Top-bar theme button in the Usage Monitor cycles through the same bridge call.
  const flyRoot = createElement('html');
  const flyBtn = createElement('button');
  flyBtn.id = 'btnTheme';
  const flyIcon = createElement('svg');
  flyIcon.id = 'themeIcon';
  let flyCycled = 0;
  const flyDoc = {
    documentElement: flyRoot,
    getElementById: (id) => ({ btnTheme: flyBtn, themeIcon: flyIcon })[id] ?? null,
  };
  const flyThemeSrc = ['FLYOUT_THEME_ICONS', 'applyFlyoutTheme', 'cycleFlyoutTheme'].map((n) => lift(n, MONITOR)).join('\n');
  const flyTheme = new Function('document', 'sb', `${flyThemeSrc}\nreturn { applyFlyoutTheme, cycleFlyoutTheme };`)(flyDoc, {
    cycleTheme: async () => {
      flyCycled += 1;
      return { theme: 'light', effectiveTheme: 'light', title: 'Appearance: Light (click for Dark)' };
    },
  });
  await flyTheme.cycleFlyoutTheme();
  assert.equal(flyCycled, 1);
  assert.equal(flyRoot.getAttribute('data-theme'), 'light');
  assert.equal(flyRoot.getAttribute('data-theme-mode'), 'light');
  assert.equal(flyBtn.title, 'Appearance: Light (click for Dark)');
  assert.match(flyIcon.innerHTML, /<circle cx="12" cy="12" r="4"\/>/);
});

// test('the Usage Monitor asks for room for every fixed row it draws, the run-out link included, so the last card is never cut', async () => {
test('the Usage Monitor restores saved row sizes on paint and asks for room for every fixed row after scaling, so the last card is never cut', async () => {
  const asked = [];
  let scaledBeforeMeasure = false;
  // Title bar 40, the run-out link's row 28, the body, the footer 50; updateRowScales runs first and sets body scrollHeight to 632.
  const page = await paintMonitor(
    { ...MONITOR_MODEL, maximized: false, antigravity: { windows: [{ label: 'Five-hour', usedPercent: 12 }] } },
    {
      rowRatios: { claude: 1.45, antigravity: 0.78 },
      onUpdateRowScales: (byId) => {
        scaledBeforeMeasure = true;
        byId.body.scrollHeight = 632;
      },
      flyoutResize: (h) => asked.push(h),
      shellRows: [40, 28, 'body', 50],
      bodyHeight: 500,
    },
  );
  assert.equal(scaledBeforeMeasure, true, 'updateRowScales runs before measuring docked height');
  assert.deepEqual(asked, [40 + 28 + 50 + 632 + 4]);
  const groups = page.body.children.filter((c) => c.className === 'prov-group');
  assert.equal(groups[0].dataset.laneRatio, '1.45', 'paint restores saved provider row ratio');
  assert.equal(groups[1].dataset.laneRatio, '0.78', 'paint restores saved Antigravity row ratio');
});

test('a meter\'s labels are never cut and never broken inside, in the Usage Monitor', () => {
  const rules = rulesOf(styleOf(pageText('monitor')));
  const rule = (sel) => rules.find((r) => r.selectors.includes(sel));
  assert.equal(rule('.meter-left').decls['white-space'], 'nowrap');
  assert.equal(rule('.meter-right').decls['white-space'], 'nowrap');
  assert.equal(rule('.meter-right').decls['text-overflow'], undefined, 'no three dots');
  assert.equal(rule('.meter-right').decls.overflow, undefined);
});

// test('the Usage Monitor draws an account\'s colour square first and keeps its space for an account with no colour, so the names line up', async () => {
test('the Usage Monitor draws an account\'s colour square first and keeps its space for an account with no colour beside a coloured one, so the names line up', async () => {
  const model = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true, color: '#2563eb' },
    { label: 'Spare', rank: 2 },
  ] }] };
  const page = await paintMonitor(model);
  const ids = [];
  const walk = (n) => { if (/\bacct-id\b/.test(n.className)) ids.push(n); n.children.forEach(walk); };
  walk(page.body);
  assert.equal(ids.length, 2);
  const firstTwo = (n) => n.children.slice(0, 2).map((c) => c.className);
  assert.deepEqual(firstTwo(ids[0]), ['dot', 'acct-label'], 'the square, then the name');
  assert.deepEqual(firstTwo(ids[1]), ['dot no-color', 'acct-label'], 'the same space, drawn empty');
  const rule = rulesOf(styleOf(pageText('monitor'))).find((r) => r.selectors.includes('.dot.no-color'));
  assert.equal(rule?.decls.visibility, 'hidden');
});

test('the Usage Monitor keeps no empty square in a tool where no account has a colour, so each name starts flush with its meters', async () => {
  const model = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true },
    { label: 'Spare', rank: 2 },
  ] }] };
  const page = await paintMonitor(model);
  const ids = [];
  const walk = (n) => { if (/\bacct-id\b/.test(n.className)) ids.push(n); n.children.forEach(walk); };
  walk(page.body);
  assert.deepEqual(ids.map((n) => n.children[0].className), ['acct-label', 'acct-label']);
});

test('the Usage Monitor draws core\'s badge and chip in core\'s tones: Not signed in amber, LIMIT REACHED red', async () => {
  const model = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true, badge: 'NEW TERMINALS', badgeTone: 'current' },
    { label: 'Work', rank: 2, badge: 'LIMIT REACHED', badgeTone: 'bad' },
    { label: 'Personal', rank: 3, noteChip: 'Not signed in', noteTone: 'warn', signedIn: false },
    { label: 'Spare', rank: 4, noteChip: 'usage unknown', noteTone: 'off' },
  ] }] };
  const page = await paintMonitor(model);
  const marks = (node) => (/\bbadge\b/.test(node.className) ? [[node.className, node.textContent]] : node.children.flatMap(marks));
  assert.deepEqual(marks(page.body), [
    ['badge current', 'NEW TERMINALS'],
    ['badge bad', 'LIMIT REACHED'],
    ['badge note warn', 'Not signed in'],
    ['badge note off', 'usage unknown'],
  ]);
  const rule = rulesOf(styleOf(MONITOR)).find((r) => r.selectors.includes('.badge.note.warn'));
  assert.equal(rule.decls.color, 'var(--tone)', 'an amber chip is drawn in the amber tone');
});
