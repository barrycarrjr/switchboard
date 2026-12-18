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
const HTML = pageWithoutComments(fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8'));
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
function paintMonitor(model, { flyoutResize = null, shellRows = null, bodyHeight = 0 } = {}) {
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
  const byId = Object.fromEntries(['shell', 'watchLink', 'btnPin', 'btnMax', 'maxIcon', 'btnDock', 'footNote', 'body'].map((id) => [id, make(id === 'watchLink' ? 'button' : 'div', id)]));
  if (shellRows) {
    // The panel's fixed rows by height, with the body in its place among them.
    byId.body.scrollHeight = bodyHeight;
    byId.shell.children = shellRows.map((h) => (h === 'body' ? byId.body : Object.assign(make('div'), { offsetHeight: h })));
  }
  const document = { createElement: (tag) => make(tag), createTextNode: (text) => Object.assign(make('#text'), { _html: String(text) }), getElementById: (id) => byId[id] ?? null, querySelector: () => null };
  const sb = { trayFlyoutState: async () => model, flyoutAction: (action) => { (paintMonitor.actions ||= []).push(action); } };
  if (flyoutResize) sb.flyoutResize = flyoutResize;
  const names = ['esc', 'defaultRowWeight', 'barTone', 'formatResetInfo', 'renderMeter', 'toneClass', 'badgeNode', 'noteChipNode', 'footNoteText', 'statusLineNode', 'statusShown', 'keptStatusLine', 'openingHeight', 'paint'];
  const src = `${names.map((n) => lift(n, MONITOR)).join('\n')}\nreturn paint();`;
  const standIns = {
    hideAccountHover: () => {},
    applyFlyoutTheme: () => {},
    loadRowWeights: () => ({}),
    attachRowResizer: () => {},
    bindAccountHover: () => {},
    updateRowScales: () => {},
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

test('an account card shows its place in words when core sends one, and no number', async () => {
  const one = await paintMonitor(MONITOR_MODEL);
  assert.doesNotMatch(one.body.children[1].textContent, /#1/, 'one account: nothing at the right end');
  const ordered = { ...MONITOR_MODEL, providers: [{ ...MONITOR_MODEL.providers[0], accounts: [
    { label: 'Main', rank: 1, active: true, badge: 'NEW TERMINALS', badgeTone: 'current', order: null },
    { label: 'Work', rank: 2, order: 'next' },
    { label: 'Spare', rank: 3, order: 'then' },
  ] }] };
  const page = await paintMonitor(ordered);
  const ranks = (node) => (node.className === 'acct-rank' ? [node.textContent] : node.children.flatMap(ranks));
  assert.deepEqual(ranks(page.body), ['next', 'then']);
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

test('the Usage Monitor keeps every card at its natural height and its text at its normal size, at its own size and maximised', () => {
  // Every size in a card is a plain step of the scale: nothing multiplies a font size, a
  // padding, a bar or a mark by a factor set while the panel runs.
  const rules = rulesOf(styleOf(pageText('monitor')));
  const scaled = rules.flatMap((r) => Object.entries(r.decls).filter(([, v]) => /var\(--(row|bar|pad|head)-scale/.test(v)).map(([k, v]) => `${r.head} {${k}:${v}}`));
  assert.deepEqual(scaled, [], 'no size grows with the room the panel has');
  const meters = rules.find((r) => r.head === '.meters');
  assert.notEqual(meters.decls['justify-content'], 'space-evenly', 'the meters sit at the top of their card, not spread over a stretched one');
  // And updateRowScales, run on a maximised panel with room to spare, stretches nothing.
  const group = { dataset: { meters: '2' }, style: { setProperty(k, v) { this[k] = v; } }, clientWidth: 1200, clientHeight: 900, querySelector: () => ({ clientWidth: 1200, clientHeight: 860 }), querySelectorAll: () => [{ clientWidth: 600 }] };
  const classes = new Set();
  const body = { clientHeight: 900, classList: { add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)) } };
  const shell = { classList: { contains: (c) => c === 'maximized' } };
  const document = { getElementById: (id) => ({ body, shell })[id], querySelectorAll: () => [group] };
  const src = ['naturalGroupMetrics', 'largestFittingScale', 'labelsOnOneLine', 'updateRowScales'].map((n) => lift(n, MONITOR)).join('\n');
  new Function('document', `${src}\nupdateRowScales();`)(document);
  assert.deepEqual([...classes], [], 'the panel does not fill its height or offer the row resizer');
  for (const k of ['--row-scale', '--bar-scale', '--pad-scale', '--head-scale']) {
    assert.ok(group.style[k] === undefined || Number(group.style[k]) === 1, `${k} stays at its normal size`);
  }
});

test('the Usage Monitor asks for room for every fixed row it draws, the run-out link included, so the last card is never cut', async () => {
  const asked = [];
  // Title bar 40, the run-out link's row 28, the body, the footer 50; the cards need 632.
  await paintMonitor({ ...MONITOR_MODEL, maximized: false }, { flyoutResize: (h) => asked.push(h), shellRows: [40, 28, 'body', 50], bodyHeight: 632 });
  assert.deepEqual(asked, [40 + 28 + 50 + 632 + 4]);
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
