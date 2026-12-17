import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOutView } from '../core/everyday.js';
import { startWithWindowsNote } from '../core/startup.js';

/**
 * The two settings that moved out of the tray menu into the window: the Everyday settings
 * card on Settings, General, the same choice as a row at the top of Accounts, the fold on
 * Alerts, and the Usage Monitor's link. The page helpers are lifted out of the HTML by text
 * and run against a DOM small enough to read, fed with what core really sends (runOutView).
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8');
const MONITOR = fs.readFileSync(path.join(root, 'src', 'ui', 'usage-monitor.html'), 'utf8');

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
  const names = ['el', 'esc', 'themeChoiceStep', 'everydayCard', 'warningLevel', 'chooseWatchMode', 'runOutRow', 'runOutChoiceGroup', 'foldRow', 'alertsFoldOpen'];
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
  const { toggle, list } = foldRow(false, { closedLabel: '+ Send to Slack or run a command', openLabel: 'Hide Send to Slack and Run a command' });
  assert.equal(list.classList.contains('open'), false);
  assert.equal(toggle.textContent, '+ Send to Slack or run a command');
  toggle.click();
  assert.equal(list.classList.contains('open'), true);
  assert.equal(toggle.attrs['aria-expanded'], 'true');
  assert.equal(toggle.textContent, 'Hide Send to Slack and Run a command');
  // The warning levels are not on Alerts any more: they moved to the Everyday settings card.
  const alerts = lift('renderAlerts');
  assert.doesNotMatch(alerts, /thresholds|warning \(%\)/i, 'Alerts neither shows nor saves the warning levels');
  assert.match(alerts, /foldRow\(alertsFoldOpen\(notifyState\)/);
});

test('the Usage Monitor shows the setting as a link to Settings, General, and still changes nothing itself', () => {
  assert.match(MONITOR, /<button type="button" class="mode-link" id="watchLink">/);
  assert.match(MONITOR, /getElementById\('watchLink'\)\.addEventListener\('click', \(\) => sb\?\.flyoutAction\('open:settings'\)\)/);
  assert.match(MONITOR, /`\$\{model\.watchMode\?\.label \?\? 'Do nothing'\}\. Change`/);
  assert.doesNotMatch(MONITOR, /setWatchMode|setStartWithWindows/, 'the panel never writes either setting');
  assert.doesNotMatch(MONITOR, /flyout-mode|watchBadge/, 'the rounded label that did nothing is gone');
});
