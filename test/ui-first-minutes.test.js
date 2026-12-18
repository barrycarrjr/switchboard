import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOutView } from '../core/everyday.js';
import { pageWithoutComments } from '../test-support/code-only.js';
import { gettingStartedView } from '../core/getting-started.js';
import { startWithWindowsNote } from '../core/startup.js';

/**
 * Every line the first-minutes work drew or wired in the window. The page helpers are
 * lifted out of index.html by text and run against a small DOM that records every
 * attribute, property and listener, fed with what core really sends. Each drawing is
 * compared whole, as one outline, so an attribute, a label, a listener or a node that goes
 * missing changes the outline and fails here; each listener is then fired to check what it
 * does. The few lines inside the big render functions, which need the whole app to run,
 * are pinned at source at the end, as test/ui-cards.test.js does for Accounts.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Read with its comments taken out, so a pinned line that is commented out fails here.
const HTML = pageWithoutComments(fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8'));

function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name}`);
  if (lines[start].startsWith('const ')) return lines[start];
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

/** A DOM small enough to read: every property a helper sets is kept and shown by `outline`. */
function makeDocument() {
  const document = { activeElement: null };
  const walk = (node) => [node, ...node.children.flatMap(walk)];
  document.createElement = (tag) => {
    const node = {
      tag,
      className: '',
      _html: '',
      dataset: {},
      attrs: {},
      children: [],
      handlers: {},
      parentElement: null,
      get innerHTML() { return node._html; },
      set innerHTML(v) { node._html = String(v); node.children = []; },
      get textContent() { return node._html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') + node.children.map((c) => c.textContent).join(''); },
      set textContent(v) { node._html = String(v); node.children = []; },
      get childNodes() { return node.children; },
      get isConnected() { return node.connected === true || Boolean(node.parentElement?.isConnected); },
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => node.className.split(' ').includes(c),
        toggle: (c, on) => (on ? node.classList.add(c) : node.classList.remove(c)),
      },
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      async fire(ev, extra = {}) {
        const event = { prevented: false, preventDefault() { event.prevented = true; }, ...extra };
        for (const fn of node.handlers[ev] || []) await fn(event);
        return event;
      },
      appendChild: (child) => { child.parentElement = node; node.children.push(child); return child; },
      append: (...kids) => kids.forEach((k) => node.appendChild(typeof k === 'string' ? Object.assign(document.createElement('#text'), { _html: k }) : k)),
      replaceChildren: (...kids) => { node.children = []; kids.forEach((k) => node.appendChild(k)); },
      replaceWith: (other) => { const p = node.parentElement; p.children[p.children.indexOf(node)] = other; other.parentElement = p; node.parentElement = null; },
      querySelectorAll: (sel) => walk(node).slice(1).filter((n) => sel.startsWith('.') && n.className.split(' ').includes(sel.slice(1))),
      contains: (other) => walk(node).includes(other),
      matches: (sel) => sel === 'input[type=text]' && node.tag === 'input' && node.type === 'text',
      focus: () => { document.activeElement = node; },
      blur: () => { node.blurred = (node.blurred ?? 0) + 1; },
      click: () => node.fire('click'),
      scrollIntoView: () => { node.scrolled = true; },
    };
    return node;
  };
  return document;
}

const SHOWN = ['id', 'type', 'name', 'value', 'checked', 'disabled', 'tabIndex', 'inputMode', 'hidden', 'title'];

/** One line per node, indented by depth: tag.class, then every property, data-, attribute and listener it has. */
function outline(node, depth = 0) {
  const bits = [`${node.tag}${node.className ? `.${node.className.split(' ').filter(Boolean).join('.')}` : ''}`];
  for (const k of SHOWN) if (node[k] !== undefined && node[k] !== '' && node[k] !== false) bits.push(`${k}=${node[k]}`);
  for (const [k, v] of Object.entries(node.dataset)) bits.push(`data-${k}=${v}`);
  for (const [k, v] of Object.entries(node.attrs)) bits.push(`${k}=${v}`);
  for (const ev of Object.keys(node.handlers)) bits.push(`on:${ev}`);
  if (node._html) bits.push(JSON.stringify(node._html));
  return [`${'  '.repeat(depth)}${bits.join(' ')}`, ...node.children.map((c) => outline(c, depth + 1))].join('\n');
}

const walk = (node) => [node, ...node.children.flatMap(walk)];
const byClass = (node, cls) => walk(node).filter((n) => n.className.split(' ').includes(cls));
const byTag = (node, tag) => walk(node).filter((n) => n.tag === tag);
const button = (node, text) => walk(node).find((n) => n.tag === 'button' && n.textContent === text);
const lines = (text) => text.trim().split('\n').map((l) => l.replace(/^ {4}/, '')).join('\n');

const PAGE_HELPERS = ['el', 'esc', 'themeChoiceStep', 'cardButton', 'chooseWatchMode', 'runOutChoiceGroup', 'runOutRow',
  'GETTING_STARTED_LEAD', 'GETTING_STARTED_LATER', 'GETTING_STARTED_DONE', 'setGettingStartedPanel', 'showGettingStarted',
  'stepMark', 'gettingStartedStep', 'gettingStartedPanel', 'everydayCard', 'warningLevel', 'refreshEverydayCard',
  'trayIconCard', 'renderSettings'];

/**
 * The page helpers above, run with a stand-in bridge (`sb`) and stand-ins for the rest of
 * the page, all recording what they were asked in `calls`.
 */
function load({ sb: sbOver = {}, page: pageOver = {} } = {}) {
  const document = makeDocument();
  const calls = [];
  const toasts = [];
  const record = (name, answer) => (...args) => { calls.push([name, ...args]); return typeof answer === 'function' ? answer(...args) : answer; };
  const sb = {
    setGettingStarted: record('setGettingStarted', async (change) => ({ ok: true, panel: change.panel })),
    setWatchMode: record('setWatchMode', async (mode) => ({ ok: true, mode })),
    setStartWithWindows: record('setStartWithWindows', async (on) => ({ ok: true, on })),
    answerListQuestion: record('answerListQuestion', async (toolId, yes) => ({ ok: true, added: yes ? 2 : 0 })),
    setNotifySettings: record('setNotifySettings', async () => ({ ok: true })),
    setTrayFlyoutSettings: record('setTrayFlyoutSettings', async () => ({ ok: true })),
    trayFlyoutSettings: record('trayFlyoutSettings', async () => ({ trayHoverFlyout: true })),
    everydaySettings: record('everydaySettings', async () => EVERYDAY()),
    quit: record('quit'),
    ...sbOver,
  };
  const page = {
    toast: (m) => toasts.push(m),
    renderAccounts: record('renderAccounts'),
    openTab: record('openTab'),
    addAccountForm: record('addAccountForm'),
    beginRender: record('beginRender', 1),
    isCurrentRender: () => true,
    renderSeqs: { settings: 1 },
    tabSubtabs: () => Object.assign(document.createElement('nav'), { className: 'subtabs' }),
    appearanceCard: () => Object.assign(document.createElement('article'), { className: 'appearance' }),
    cardShell: record('cardShell', () => ({ card: Object.assign(document.createElement('article'), { className: 'acct account-card' }) })),
    confirm: record('confirm', false),
    $: () => null,
    ...pageOver,
  };
  // A helper the test stands in for is not lifted, or its own definition would win.
  const helpers = PAGE_HELPERS.filter((n) => !(n in pageOver));
  const src = `${helpers.map((n) => lift(n)).join('\n')}\nreturn { ${helpers.join(', ')} };`;
  const api = new Function('document', 'sb', ...Object.keys(page), src)(document, sb, ...Object.values(page));
  return { ...api, document, calls, toasts, names: () => calls.map((c) => c[0]) };
}

/** A promise with its resolve and reject, to look at a page while a call is still waiting. */
function pending() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const EMAIL = ['you', 'example.com'].join('@');
const signedIn = (extra = {}) => ({ signedIn: true, level: 'ok', detail: 'Signed in', ...extra });
const acct = (id, provider, login = signedIn(), label = 'Main') => ({ id, provider, label, home: `/accounts/${id}`, login });
const NEW_PERSON = {
  installed: new Set(['claude', 'codex']),
  accounts: [acct('c1', 'claude', signedIn({ email: EMAIL, plan: 'Pro' })), acct('x1', 'codex')],
  mode: 'off',
  thresholds: { session: 80, week: 85 },
  startWithWindows: { supported: true, on: null, disabledByWindows: false },
};
const CHOICES = runOutView({ mode: 'off' }).choices.map(({ id, label, on }) => ({ id, label, on }));
const EVERYDAY = (over = {}) => {
  const st = { supported: true, on: false, disabledByWindows: true };
  return {
    runOut: runOutView({ mode: 'off', accounts: [{ id: 'c1', provider: 'claude' }, { id: 'x1', provider: 'codex' }], installed: new Set(['claude', 'codex']) }),
    startWithWindows: { ...st, note: startWithWindowsNote(st) },
    thresholds: { session: 80, week: 85 },
    ...over,
  };
};

test('the run-out choices are drawn as one radio group with a single Tab stop, labelled by their heading', () => {
  const { runOutRow } = load();
  assert.equal(outline(runOutRow(CHOICES)), lines(`
    div.runout-row
      span.runout-label id=accounts-runout "When an account runs out"
      div.choices role=radiogroup aria-labelledby=accounts-runout on:keydown
        button.choice.on type=button tabIndex=0 data-watchMode=off role=radio aria-checked=true on:click "Do nothing"
        button.choice type=button tabIndex=-1 data-watchMode=notify role=radio aria-checked=false on:click "Tell me"
        button.choice type=button tabIndex=-1 data-watchMode=auto role=radio aria-checked=false on:click "Switch automatically"
      span.runout-hint "One setting for all tools"
  `));
});

test('the arrow keys move the run-out choice around the group, and other keys are left to the page', async () => {
  const { runOutRow, document, calls } = load();
  const group = byClass(runOutRow(CHOICES), 'choices')[0];
  const [off, notify, auto] = byClass(group, 'choice');
  document.activeElement = off;
  const right = await group.fire('keydown', { key: 'ArrowRight' });
  assert.equal(right.prevented, true, 'the page does not scroll');
  assert.equal(document.activeElement, notify, 'the next choice takes the focus');
  assert.deepEqual(calls, [['setWatchMode', 'notify']], 'and is chosen');
  document.activeElement = off;
  await group.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(document.activeElement, auto, 'from the first, back to the last');
  assert.deepEqual(calls.at(-1), ['setWatchMode', 'auto']);
  const other = await group.fire('keydown', { key: 'a' });
  assert.equal(other.prevented, false);
  assert.equal(calls.length, 2, 'any other key chooses nothing');
});

test('a run-out choice says what it did, and a choice that fails says so and redraws both places that show it', async () => {
  const ok = load();
  await ok.chooseWatchMode('auto', 'Switch automatically');
  assert.deepEqual(ok.toasts, ['When an account runs out: Switch automatically. One setting for all tools.']);
  const failing = load({ sb: { setWatchMode: async () => { throw new Error('the settings file is read-only'); } }, page: { refreshEverydayCard: () => failing.calls.push(['refreshEverydayCard']) } });
  await failing.chooseWatchMode('auto', 'Switch automatically');
  assert.deepEqual(failing.toasts, ['Could not change the setting: the settings file is read-only']);
  assert.deepEqual(failing.names(), ['refreshEverydayCard', 'renderAccounts'], 'the Settings card and Accounts go back to what is saved');
});

test('Hide and the ? button say when the panel state could not be saved, and still draw Accounts', async () => {
  const broken = load({ sb: { setGettingStarted: async () => { throw new Error('read-only'); } } });
  await broken.setGettingStartedPanel('hidden');
  await broken.showGettingStarted();
  assert.deepEqual(broken.toasts, ['Could not save that: read-only', 'Could not save that: read-only']);
  assert.deepEqual(broken.names(), ['renderAccounts', 'openTab', 'renderAccounts']);
});

test('the Getting started panel is drawn in full exactly as core describes it', () => {
  const { gettingStartedPanel } = load();
  const view = gettingStartedView(NEW_PERSON);
  const drawn = outline(gettingStartedPanel(view));
  const lead = JSON.stringify(load().GETTING_STARTED_LEAD);
  assert.equal(drawn, lines(`
    section.gs aria-labelledby=gs-title
      div.gs-top
        h2 id=gs-title "Getting started"
        span.gs-count "1 of 3 done"
        button.linkbtn type=button on:click "Hide"
      p.gs-lead ${lead}
      div.step data-step=signins
        span.step-mark.done role=img aria-label=Done "<svg viewBox=\\"0 0 16 16\\"><path d=\\"M3.4 8.6l3 3 6.2-6.8\\"/></svg>"
        div.step-body
          div.step-row
            b.step-title id=gs-step-signins "1. Your sign-ins"
          div.step-note ${JSON.stringify(`Found and signed in: Claude Code (${EMAIL}, Pro plan) and Codex.`)}
      div.step data-step=second
        span.step-mark aria-hidden=true
        div.step-body
          div.step-row
            b.step-title id=gs-step-second "2. Add a second account"
            span.step-opt "optional"
            span.step-right
              button.btn type=button data-addTool=claude aria-label=Add a Claude Code account on:click "+ Claude Code"
              button.btn type=button data-addTool=codex aria-label=Add a Codex account on:click "+ Codex"
          div.step-note "Switchboard switches between accounts of the same tool, so switching needs two."
      div.step data-step=runout
        span.step-mark.todo role=img aria-label=Not done yet
        div.step-body
          div.step-row
            b.step-title id=gs-step-runout "3. Choose what happens when an account runs out"
          div.step-pick
            div.choices role=radiogroup aria-labelledby=gs-step-runout on:keydown
              button.choice.on type=button tabIndex=0 data-watchMode=off role=radio aria-checked=true on:click "Do nothing"
              button.choice type=button tabIndex=-1 data-watchMode=notify role=radio aria-checked=false on:click "Tell me"
              button.choice type=button tabIndex=-1 data-watchMode=auto role=radio aria-checked=false on:click "Switch automatically"
          div.step-note "You have one account per tool, so there is nothing to switch to yet. Switchboard still warns you at 80% of the five-hour limit and 85% of the weekly limit."
      div.step data-step=start
        span.step-mark.todo role=img aria-label=Not done yet
        div.step-body
          div.step-row
            b.step-title id=gs-step-start "4. Keep Switchboard running"
            span.step-right
              label.step-switch
                span "Start with Windows"
                input.sw type=checkbox role=switch on:change
          div.step-note "Start it with Windows so usage and alerts are there after a restart."
          div.step-note "Switchboard could not read whether it starts with Windows."
      div.gs-later
        h3 "You can ignore these for now"
        div "<b>Switching list:</b> the accounts Switchboard may move work between or lend."
        div "<b>Other places:</b> lends your Claude Code accounts to WSL, T3 Code or another computer."
        div "<b>Add-ons:</b> rules, skills and MCP servers for the tools you choose."
  `));
});

test('the switch in step 4 is drawn on, or switched off where it cannot be used, and step 1 links to Tools when no tool is installed', async () => {
  const { gettingStartedPanel, calls } = load();
  const on = gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, startWithWindows: { supported: true, on: true } }));
  assert.equal(outline(byClass(on, 'sw')[0]), 'input.sw type=checkbox checked=true role=switch on:change');
  const away = gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, startWithWindows: { supported: false, on: false } }));
  assert.equal(outline(byClass(away, 'sw')[0]), 'input.sw type=checkbox disabled=true role=switch on:change');
  const none = gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, installed: new Set(), accounts: [] }));
  const note = walk(none).find((n) => n.dataset.step === 'signins').children[1].children[1];
  assert.equal(outline(note), lines(`
    div.step-note "No AI tool found. Install Claude Code or Codex first."
      button.linkbtn type=button on:click "Open Tools"
  `));
  await note.children[0].click();
  assert.deepEqual(calls, [['openTab', 'providers']]);
});

test('the one-line panel is a labelled box with its sentence and Got it', () => {
  const { gettingStartedPanel } = load();
  const done = gettingStartedView({ ...NEW_PERSON, mode: 'notify', startWithWindows: { supported: true, on: true } });
  assert.equal(outline(gettingStartedPanel(done)), lines(`
    section.gs.gs-line aria-label=Getting started
      span "You are set up. Switchboard keeps working from the icon by the clock: click it to see your usage, double-click it to open this window."
      button.btn type=button on:click "Got it"
  `));
});

test('the step 4 switch is held while Windows answers, then says what happened and draws Accounts again', async () => {
  const wait = pending();
  const { gettingStartedPanel, calls, toasts } = load({ sb: { setStartWithWindows: () => wait.promise } });
  const sw = byClass(gettingStartedPanel(gettingStartedView(NEW_PERSON)), 'sw')[0];
  sw.checked = true;
  const changing = sw.fire('change');
  assert.equal(sw.disabled, true, 'a second click cannot start a second change');
  wait.resolve({ ok: true, on: true });
  await changing;
  assert.deepEqual(toasts, ['Switchboard now starts with Windows.']);
  assert.deepEqual(calls, [['renderAccounts']]);
  const off = load();
  const sw2 = byClass(off.gettingStartedPanel(gettingStartedView({ ...NEW_PERSON, startWithWindows: { supported: true, on: true } })), 'sw')[0];
  sw2.checked = false;
  await sw2.fire('change');
  assert.deepEqual(off.toasts, ['Switchboard no longer starts with Windows.']);
  const refused = load({ sb: { setStartWithWindows: async () => { throw new Error('Windows did not accept the start-up entry.'); } } });
  await byClass(refused.gettingStartedPanel(gettingStartedView(NEW_PERSON)), 'sw')[0].fire('change');
  assert.deepEqual(refused.toasts, ['Could not change Start with Windows: Windows did not accept the start-up entry.']);
  assert.deepEqual(refused.names(), ['renderAccounts'], 'Accounts is drawn again from what Windows holds');
});

test('the switching list question says what each answer did, or why it did nothing', async () => {
  const asking = gettingStartedView({ ...NEW_PERSON, mode: 'auto', accounts: [NEW_PERSON.accounts[0], acct('x1', 'codex'), acct('x2', 'codex', signedIn(), 'Work')] });
  const answer = async (sbAnswer, label) => {
    const page = load({ sb: { answerListQuestion: sbAnswer } });
    await button(page.gettingStartedPanel(asking), label).click();
    return page;
  };
  assert.deepEqual((await answer(async () => ({ ok: true, added: 2 }), 'Yes')).toasts, ['Added to the switching list.']);
  const no = await answer(async () => ({ ok: true, added: 0 }), 'No');
  assert.deepEqual([no.toasts, no.names()], [[], ['renderAccounts']], 'No needs no word, the question just goes');
  assert.deepEqual((await answer(async () => ({ ok: false, error: 'That question no longer applies.' }), 'Yes')).toasts, ['That question no longer applies.']);
  assert.deepEqual((await answer(async () => ({ ok: false }), 'Yes')).toasts, ['That question no longer applies.'], 'with no reason given, the plain one');
  const failed = await answer(async () => { throw new Error('read-only'); }, 'Yes');
  assert.deepEqual([failed.toasts, failed.names()], [['Could not change the switching list: read-only'], ['renderAccounts']]);
});

test('the Everyday settings card is drawn exactly as core describes it', () => {
  const { everydayCard } = load();
  const runOut = EVERYDAY().runOut;
  assert.equal(outline(everydayCard(EVERYDAY())), lines(`
    article.acct.account-card.everyday-card aria-labelledby=settings-everyday
      header.account-head
        div.account-identity
          div.account-title
            h3.account-name id=settings-everyday "Everyday settings"
      section.account-area
        label.opt.lead
          input.sw type=checkbox role=switch on:change
          span.opt-text
            b "Start with Windows"
            span "Keeps usage, alerts, switching and lending working after a restart."
            span "Windows has it switched off under Startup apps. Turning it on here turns it back on."
      section.account-area
        div.runout-head
          h4 id=settings-runout "When an account runs out"
          span "One setting for all tools"
        div role=radiogroup aria-labelledby=settings-runout
          label.opt
            input type=radio name=runout value=off checked=true on:change
            span.opt-text
              b "Do nothing"
              span ${JSON.stringify(runOut.choices[0].line)}
          label.opt
            input type=radio name=runout value=notify on:change
            span.opt-text
              b "Tell me"
              span ${JSON.stringify(runOut.choices[1].line)}
          label.opt
            input type=radio name=runout value=auto on:change
            span.opt-text
              b "Switch automatically"
              span ${JSON.stringify(runOut.choices[2].line)}
        div.usage-state.runout-note ${JSON.stringify(runOut.note)}
      section.account-area.warn-levels
        span "Warn me at"
        input type=text value=80 inputMode=numeric data-saved=80 aria-label=Five-hour limit warning level on:change on:keydown
        span "% of the five-hour limit and"
        input type=text value=85 inputMode=numeric data-saved=85 aria-label=Weekly limit warning level on:change on:keydown
        span "% of the weekly limit."
  `));
  const on = everydayCard(EVERYDAY({ startWithWindows: { supported: true, on: true, note: null } }));
  assert.equal(outline(byClass(on, 'sw')[0]), 'input.sw type=checkbox checked=true role=switch on:change');
  const away = everydayCard(EVERYDAY({ startWithWindows: { supported: false, on: false, note: 'Only on Windows.' } }));
  assert.equal(outline(byClass(away, 'opt')[0]).split('\n').slice(0, 2).join('\n'), 'label.opt.lead.off\n  input.sw type=checkbox disabled=true role=switch on:change');
});

test('the card\'s switch is held while Windows answers, says what happened, and on a failure redraws the card', async () => {
  const wait = pending();
  const page = load({ sb: { setStartWithWindows: () => wait.promise }, page: { refreshEverydayCard: () => page.calls.push(['refreshEverydayCard']) } });
  const sw = byClass(page.everydayCard(EVERYDAY()), 'sw')[0];
  sw.checked = true;
  const changing = sw.fire('change');
  assert.equal(sw.disabled, true, 'a second click cannot start a second change');
  wait.resolve({ ok: true, on: true });
  await changing;
  assert.equal(sw.disabled, false, 'and it is free again after');
  assert.deepEqual(page.toasts, ['Switchboard now starts with Windows.']);
  const off = load();
  const sw2 = byClass(off.everydayCard(EVERYDAY()), 'sw')[0];
  await sw2.fire('change');
  assert.deepEqual(off.toasts, ['Switchboard no longer starts with Windows.']);
  const refused = load({ sb: { setStartWithWindows: async () => { throw new Error('Windows did not accept the start-up entry.'); } }, page: { refreshEverydayCard: () => refused.calls.push(['refreshEverydayCard']) } });
  const sw3 = byClass(refused.everydayCard(EVERYDAY()), 'sw')[0];
  await sw3.fire('change');
  assert.deepEqual(refused.toasts, ['Could not change Start with Windows: Windows did not accept the start-up entry.']);
  assert.deepEqual(refused.names(), ['refreshEverydayCard'], 'the card is drawn again from what Windows holds');
  assert.equal(sw3.disabled, false);
});

test('a warning level is tidied, saved once, said, and put back when it cannot be saved; Enter leaves the box', async () => {
  const page = load();
  const [session] = byTag(page.everydayCard(EVERYDAY()), 'input').filter((n) => n.type === 'text');
  session.value = ' 75 % ';
  await session.fire('change');
  assert.equal(session.value, '75', 'the box shows the level as saved');
  assert.deepEqual(page.calls, [['setNotifySettings', { thresholds: { session: 75 } }]]);
  assert.deepEqual(page.toasts, ['Warning level saved.']);
  session.value = '75';
  await session.fire('change');
  assert.equal(page.calls.length, 1, 'the level just saved is not saved again');
  session.value = '80';
  await session.fire('change');
  assert.equal(page.calls.length, 2, 'the old value is a change again');
  const broken = load({ sb: { setNotifySettings: async () => { throw new Error('read-only'); } } });
  const [box] = byTag(broken.everydayCard(EVERYDAY()), 'input').filter((n) => n.type === 'text');
  box.value = '90';
  await box.fire('change');
  assert.deepEqual(broken.toasts, ['Could not save the warning level: read-only']);
  assert.equal(box.value, '80', 'the box goes back to the saved level');
  await box.fire('keydown', { key: 'Enter' });
  assert.equal(box.blurred, 1, 'Enter leaves the box, which saves it');
  await box.fire('keydown', { key: '9' });
  assert.equal(box.blurred, 1, 'any other key types');
});

/** The Settings page and its card, as refreshEverydayCard finds them through $. */
function settingsPage({ on = true, focus = null } = {}) {
  const page = load({ page: { $: (sel) => (sel === '#tab-settings' ? tab : sel === '#tab-settings .everyday-card' ? card : null) } });
  const tab = Object.assign(page.document.createElement('section'), { className: on ? 'panel on' : 'panel', connected: true });
  const card = page.everydayCard(EVERYDAY());
  tab.appendChild(card);
  if (focus) page.document.activeElement = focus(card);
  return { page, tab, card };
}

test('the Everyday settings card is drawn again in place when a setting changes elsewhere', async () => {
  const { page, tab, card } = settingsPage();
  await page.refreshEverydayCard();
  assert.deepEqual(page.names(), ['everydaySettings']);
  assert.notEqual(tab.children[0], card, 'the card was replaced');
  assert.equal(outline(tab.children[0]), outline(page.everydayCard(EVERYDAY())), 'by a card drawn from the fresh answer');
});

test('the card is left alone on another page, while a warning level is being typed, or when a newer draw has begun', async () => {
  const hidden = settingsPage({ on: false });
  await hidden.page.refreshEverydayCard();
  assert.deepEqual(hidden.page.names(), [], 'Settings is not showing: nothing is asked');
  const none = load();
  await none.refreshEverydayCard();
  assert.deepEqual(none.names(), [], 'no card on the page yet');
  const typing = settingsPage({ focus: (card) => byTag(card, 'input').find((n) => n.type === 'text') });
  await typing.page.refreshEverydayCard();
  assert.deepEqual(typing.page.names(), [], 'what is being typed is kept');
  const onSwitch = settingsPage({ focus: (card) => byClass(card, 'sw')[0] });
  await onSwitch.page.refreshEverydayCard();
  assert.deepEqual(onSwitch.page.names(), ['everydaySettings'], 'focus on the switch is no reason to wait');
  const stale = load({ page: { isCurrentRender: () => false, $: (sel) => (sel === '#tab-settings' ? tab : card) } });
  const tab = Object.assign(stale.document.createElement('section'), { className: 'panel on', connected: true });
  const card = stale.everydayCard(EVERYDAY());
  tab.appendChild(card);
  await stale.refreshEverydayCard();
  assert.equal(tab.children[0], card, 'a page drawn again meanwhile is not overwritten with an older card');
  const gone = settingsPage();
  gone.tab.connected = false;
  await gone.page.refreshEverydayCard();
  assert.equal(gone.tab.children[0], gone.card, 'a card no longer on the page is not replaced');
});

test('Settings, General is the Everyday settings card, the tray icon and Appearance, then the way to quit', async () => {
  const realPanel = { replaced: null, replaceChildren(...kids) { this.replaced = kids; } };
  const page = load({ page: { $: (sel) => (sel === '#tab-settings' ? realPanel : null) } });
  await page.renderSettings();
  assert.deepEqual(page.names().slice(0, 3), ['beginRender', 'trayFlyoutSettings', 'everydaySettings']);
  const [subtabs, cards, quit] = realPanel.replaced;
  assert.equal(subtabs.className, 'subtabs');
  assert.deepEqual(cards.children.map((c) => c.className), ['acct account-card everyday-card', 'acct account-card', 'appearance']);
  assert.equal(outline(cards.children[0]), outline(page.everydayCard(EVERYDAY())), 'the card drawn from sb.everydaySettings()');
  assert.equal(byTag(cards.children[1], 'input')[0].checked, true, 'the tray card drawn from sb.trayFlyoutSettings()');
  assert.equal(outline(quit), lines(`
    div.quit-row
      span "Closing this window keeps Switchboard running by the clock."
      button.btn type=button on:click "Quit Switchboard"
  `));
  await button(quit, 'Quit Switchboard').click();
  assert.deepEqual(page.calls.at(-1), ['confirm', 'Quit Switchboard? Usage, alerts, switching and lending stop until it is started again.']);
  assert.equal(page.names().includes('quit'), false, 'Cancel keeps it running');
  const sure = load({ page: { $: () => realPanel, confirm: () => true } });
  await sure.renderSettings();
  await button(realPanel.replaced[2], 'Quit Switchboard').click();
  assert.equal(sure.names().at(-1), 'quit');
  const older = load({ sb: { trayFlyoutSettings: undefined }, page: { $: () => realPanel } });
  await older.renderSettings();
  assert.equal(byTag(realPanel.replaced[1].children[1], 'input')[0].checked, false, 'without the bridge method, the hover choice reads as off');
});

test('the tray icon card says what each click does and saves the hover choice, on the window\'s one on/off switch', async () => {
  const page = load();
  const card = page.trayIconCard({ trayHoverFlyout: false });
  assert.deepEqual(page.calls[0], ['cardShell', { titleId: 'settings-tray', title: 'Tray icon', person: 'Click: Usage Monitor. Double-click: this window. Right-click: menu.', wrapPerson: true }]);
  assert.equal(outline(card), lines(`
    article.acct.account-card
      section.account-area.note-area
        label.opt.lead
          input.sw type=checkbox role=switch on:change
          span.opt-text
            b "Open the Usage Monitor when the pointer rests on the tray icon"
            span "The small panel that one click on the tray icon opens. It shows usage and changes nothing."
  `));
  const tick = byTag(card, 'input')[0];
  tick.checked = true;
  await tick.fire('change');
  tick.checked = false;
  await tick.fire('change');
  assert.deepEqual(page.toasts, ['The Usage Monitor now opens when the pointer rests on the tray icon.', 'The Usage Monitor now opens on a click only.']);
});

// The lines inside renderAccounts, renderAbout, renderAlerts and openTab, which need the
// whole app to run. Each is pinned as it stands.
test('Accounts, About, Alerts and the tab switch carry the first-minutes lines', () => {
  const has = (fn, line) => assert.ok(lift(fn).includes(line), `${fn}: ${line}`);
  assert.ok(HTML.includes('\nlet gettingStartedShow = null;\n'), 'how the panel was last drawn starts unknown');
  has('openTab', "  if (purpose) purpose.hidden = !purposeShown(dest.panel, gettingStartedShow);");
  has('renderAccounts', "  const subrow = el('div', 'subrow');\n  subrow.appendChild(tabSubtabs('accounts', 'accounts'));\n  panel.appendChild(subrow);\n  const gs = state.gettingStarted ?? null;\n  const top = accountsPageTop(gs?.show);\n  for (const node of accountsPageHead(state)) panel.appendChild(node);\n");
  has('renderAccounts', '  subrow.appendChild(toolbar);\n');
  has('renderAccounts', "    add.dataset.addTool = p.id;\n    add.addEventListener('click', () => addAccountForm(p, add));\n");
  has('renderAccounts', "  gettingStartedShow = gs?.show ?? null;\n  if (realPanel.classList.contains('on')) $('#purpose').hidden = !purposeShown('accounts', gettingStartedShow);\n");
  has('renderAbout', "  const { area: startArea } = cardArea(verCard, 'Getting started', 'note-area');\n  startArea.appendChild(cardButton('Show Getting started again', showGettingStarted));\n");
  has('renderAlerts', "    person: 'Sent when an account reaches the warning levels set on General',\n");
  has('renderAlerts', "  formBox.id = 'alerts-hooks';\n  alertsToggle.setAttribute('aria-controls', 'alerts-hooks');\n  notifConfigArea.appendChild(alertsToggle);\n");
  has('renderAlerts', "  cardNote(notifCard, 'How alerts work', 'An alert is sent when usage reaches or crosses the warning level for the five-hour limit or the weekly limit, which you set on General under Everyday settings. Each level alerts once until that limit resets. Slack receives the message text; a command receives the alert as JSON on standard input.');\n");
});

test('the stylesheet rules the first-minutes work added to the window are pinned whole', () => {
  // No test can draw the stylesheet, so the rules this work added (the Everyday settings
  // card, the on/off switch, the choices, the run-out row, the ? button, the Quit row and the
  // Getting started panel) are compared as one block of text. Read with comments left in, so
  // a rule that is commented out changes the block and fails here.
  const raw = fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8');
  const start = raw.indexOf('  .everyday-card .account-area{');
  const end = raw.indexOf('\n', raw.indexOf('  .gs-line span{')) + 1;
  assert.ok(start >= 0 && end > start, 'found the block');
  assert.equal(raw.slice(start, end), [
    "  .everyday-card .account-area{padding-top:var(--sp-3);padding-bottom:var(--sp-3)}",
    "  .opt{display:grid;grid-template-columns:32px minmax(0,1fr);column-gap:var(--sp-5);align-items:start;cursor:pointer}",
    "  .opt + .opt{margin-top:var(--sp-4)}",
    "  .opt input[type=radio]{width:16px;height:16px;margin:var(--sp-1) 0 0;accent-color:var(--accent)}",
    "  .opt-text b{display:block;font-size:var(--fs-md);line-height:1.4;font-weight:600;color:var(--ink)}",
    "  .opt-text span{display:block;color:var(--muted);font-size:var(--fs-sm);line-height:1.4;margin-top:var(--sp-1)}",
    "  .opt.lead .opt-text b{font-size:var(--fs-md);font-weight:700}",
    "  .opt.off{cursor:default}",
    "  /* An on/off switch: a tick box drawn as a track and a knob, so it keeps the tick box's",
    "     keyboard and screen reader behaviour. */",
    "  .sw{appearance:none;-webkit-appearance:none;width:32px;height:18px;margin:var(--sp-1) 0 0;border-radius:99px;background:var(--bar-track);border:1px solid var(--btn-border);position:relative;cursor:pointer;flex:0 0 auto}",
    "  .sw::before{content:\"\";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:var(--muted);transition:left .12s ease,background .12s ease}",
    "  .sw:checked{background:var(--accent);border-color:var(--accent)}",
    "  .sw:checked::before{left:16px;background:var(--card)}",
    "  .sw:disabled{opacity:.55;cursor:default}",
    "  .sw:focus-visible,.opt input[type=radio]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}",
    "  .runout-head{display:flex;align-items:baseline;justify-content:space-between;gap:var(--sp-5);margin-bottom:var(--sp-3);flex-wrap:wrap}",
    "  .runout-head h4{margin:0;font-size:var(--fs-md);line-height:1.4;font-weight:700;color:var(--ink)}",
    "  .runout-head span{color:var(--muted);font-size:var(--fs-sm)}",
    "  .runout-note{margin-top:var(--sp-4)}",
    "  .warn-levels{display:flex;align-items:center;gap:var(--sp-3);flex-wrap:wrap;font-size:var(--fs-sm)}",
    "  .warn-levels input{font:inherit;font-size:var(--fs-sm);width:42px;padding:var(--sp-1) var(--sp-3);text-align:center;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink)}",
    "  .tick{display:flex;align-items:center;gap:var(--sp-4);cursor:pointer;font-size:var(--fs-md)}",
    "  .tick input{margin:0;accent-color:var(--accent)}",
    "  .quit-row{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-5);margin:var(--sp-4) var(--sp-1) 0;flex-wrap:wrap}",
    "  .quit-row span{color:var(--muted);font-size:var(--fs-sm);line-height:1.4}",
    "  .quit-row .btn{flex:0 0 auto}",
    "  /* Accounts: the same setting as one row at the top, and its result under each tool heading. */",
    "  /* .runout-row{display:flex;align-items:center;gap:var(--sp-3) var(--sp-5);flex-wrap:wrap;margin:0 0 var(--sp-2);padding:var(--sp-4) var(--sp-5);background:var(--card);border:1px solid var(--line);border-radius:8px} */",
    "  /* .runout-row .runout-label{font-weight:600;font-size:var(--fs-md)} */",
    "  /* .runout-row .runout-hint{flex-basis:100%;color:var(--muted);font-size:var(--fs-sm)} */",
    "  /* The row is kept to one line of controls: the label sits over its one line at the left and",
    "     the three choices beside both, so the row is no taller than the choices and the first",
    "     account card is not pushed down by a second line. A narrow window puts the choices under. */",
    "  .runout-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:0 var(--sp-5);margin:0 0 var(--sp-4);padding:var(--sp-2) var(--sp-4);background:var(--card);border:1px solid var(--line);border-radius:8px}",
    "  .runout-row .runout-label{grid-column:1;grid-row:1;font-weight:600;font-size:var(--fs-md);line-height:1.3}",
    "  .runout-row .choices{grid-column:2;grid-row:1 / span 2}",
    "  .runout-row .runout-hint{grid-column:1;grid-row:2;color:var(--muted);font-size:var(--fs-sm);line-height:1.3}",
    "  @media (max-width:480px){",
    "    .runout-row{grid-template-columns:minmax(0,1fr)}",
    "    .runout-row .choices{grid-column:1;grid-row:3;justify-self:start;margin-top:var(--sp-2)}",
    "  }",
    "  .runout-line{color:var(--muted);font-size:var(--fs-sm);line-height:1.4;margin:calc(-1 * var(--sp-1)) var(--sp-1) var(--sp-3)}",
    "  .titlebar .ver{color:var(--muted);font-size:var(--fs-sm);background:var(--card);border:1px solid var(--line);padding:var(--sp-1) var(--sp-3);border-radius:5px}",
    "  /* The round ? beside the version: brings the Getting started panel back. */",
    "  .helpbtn{flex:0 0 auto;width:22px;height:22px;border-radius:50%;border:1px solid var(--btn-border);background:var(--btn-bg);color:var(--muted);font:inherit;font-size:var(--fs-sm);font-weight:700;line-height:1;padding:0;display:inline-flex;align-items:center;justify-content:center;cursor:pointer}",
    "  .helpbtn:hover{border-color:var(--accent);color:var(--accent)}",
    "  .helpbtn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}",
    "  /* Accounts: the sub-page buttons at the left and Show details at the right, on one row. */",
    "  /* .subrow{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-4);margin:var(--sp-1) 0 var(--sp-5);flex-wrap:wrap} */",
    "  .subrow{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-4);margin:0 0 var(--sp-4);flex-wrap:wrap}",
    "  .subrow .subtabs{margin:0}",
    "  .subrow .accounts-toolbar{margin:0;padding:0}",
    "  /* The Getting started panel at the top of Accounts. Its gaps are kept small so that, on a",
    "     new install at the window's real size, the whole panel and the top of the first account",
    "     card fit without scrolling. */",
    "  .gs{background:var(--card);border:1px solid var(--line);border-radius:8px;overflow:hidden;margin:0 0 var(--sp-1)}",
    "  .gs-top{display:flex;flex-wrap:wrap;align-items:baseline;gap:var(--sp-5);padding:var(--sp-4) var(--sp-5) 0}",
    "  .gs-top h2{font-size:var(--fs-xl);line-height:1.3;font-weight:700;margin:0;flex:1}",
    "  .gs-count{color:var(--muted);font-size:var(--fs-sm)}",
    "  .gs-top .linkbtn{font-size:var(--fs-md);text-decoration:underline;text-underline-offset:2px}",
    "  .gs-lead{font-size:var(--fs-lg);line-height:1.42;margin:var(--sp-1) var(--sp-5) var(--sp-3)}",
    "  .step{display:flex;align-items:flex-start;gap:var(--sp-5);border-top:1px solid var(--line);padding:var(--sp-2) var(--sp-5) var(--sp-3)}",
    "  .step-mark{flex:0 0 18px;width:18px;height:18px;border-radius:50%;display:flex;align-items:center;justify-content:center;margin-top:var(--sp-1)}",
    "  .step-mark.todo{border:1.5px solid var(--muted)}",
    "  .step-mark.done{background:var(--ok-bg);color:var(--ok)}",
    "  .step-mark.done svg{width:11px;height:11px;stroke:currentColor;fill:none;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}",
    "  .step-body{flex:1;min-width:0}",
    "  .step-row{display:flex;align-items:center;gap:var(--sp-4);flex-wrap:wrap}",
    "  .step-title{font-size:var(--fs-md);font-weight:600;line-height:1.35}",
    "  .step-opt{color:var(--muted);font-size:var(--fs-sm)}",
    "  .step-right{margin-left:auto;display:flex;flex-wrap:wrap;align-items:center;gap:var(--sp-3);flex:0 0 auto}",
    "  .step-note{color:var(--muted);font-size:var(--fs-sm);line-height:1.42}",
    "  .step-note .linkbtn{font-size:var(--fs-sm);margin-left:var(--sp-2)}",
    "  .step-pick{display:flex;margin:var(--sp-1) 0}",
    "  .step-switch{display:inline-flex;align-items:center;gap:var(--sp-4);font-size:var(--fs-sm);white-space:nowrap;cursor:pointer}",
    "  .step-ask{display:flex;align-items:center;gap:var(--sp-3) var(--sp-5);flex-wrap:wrap;margin-top:var(--sp-1);font-size:var(--fs-sm);line-height:1.42}",
    "  .gs-later{border-top:1px solid var(--line);background:var(--subtle);padding:var(--sp-2) var(--sp-5) var(--sp-3);color:var(--muted);font-size:var(--fs-sm);line-height:1.42}",
    "  .gs-later h3{font-size:var(--fs-sm);line-height:1.42;font-weight:600;margin:0 0 var(--sp-1);color:var(--muted)}",
    "  .gs-later b{font-weight:600}",
    "  /* The one line the panel shrinks to once steps 1, 3 and 4 are ticked. */",
    "  .gs-line{display:flex;align-items:center;gap:var(--sp-5);padding:var(--sp-4) var(--sp-5)}",
    "  .gs-line span{flex:1;font-size:var(--fs-md);line-height:1.42}",
    "",
  ].join('\n'));
});
