import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { lendingSetup } from '../core/lending-steps.js';
import { approvalFix } from '../core/lane-tokens.js';
import { loadPage, makeNode, all, textOf, buttonsOf, buttonNamed } from '../test-support/fake-page.js';

/**
 * The setup box at the top of Other places, drawn by the page's own code from what core
 * worked out (core/lending-steps.js), and each button pressed against a fake bridge that
 * records what it was asked to do.
 */

const main = { id: 'claude-main', provider: 'claude', label: 'Main', home: '' };
const off = { supported: true, on: false, disabledByWindows: false };
const coreSetup = (input = {}) => lendingSetup({ accounts: [main], startWithWindows: off, identityOf: () => null, ...input });

function page({ place = 'wsl', confirmAnswer = true, answers = {}, roots = [], last = null } = {}) {
  const calls = [];
  const toasts = [];
  let redraws = 0;
  const sb = new Proxy({}, {
    get: (_t, name) => async (...args) => {
      calls.push([name, ...args]);
      return answers[name] ?? { ok: true, status: { running: true } };
    },
  });
  const opened = [];
  const asked = [];
  const p = loadPage(
    ['DETAILS_ARROW', 'LENDING_SETUP_WORDS', 'STATUS_TONES', 'statusTone', 'lendingNoteHtml', 'stepMark', 'cardButton', 'themeChoiceStep', 'chooseLendingPlace', 'madeKeyFrom', 'copyConnectLine', 'putKeyIntoWsl', 'runLendingAction', 'lendingStepRow', 'lendingSetupBox', 'lendingFoldCard', 'lendingStatusRow', 'goToNextLendingStep'],
    ['lendingSetupBox', 'chooseLendingPlace', 'lendingFoldCard', 'lendingStatusRow'],
    {
      lets: { lendingPlace: place, lastLendingSetup: last, lastMadeAccessKey: null, openGatewayQuickConnectKeyId: null },
      roots,
      globals: {
        sb,
        localStorage: { getItem: () => null, setItem: () => {} },
        toast: (t) => toasts.push(t),
        renderGateway: () => { redraws += 1; },
        openTab: (t) => opened.push(t),
        confirm: (q) => { asked.push(q); return confirmAnswer; },
      },
    },
  );
  return { ...p, calls, toasts, opened, asked, redraws: () => redraws };
}

const stepRow = (box, id) => all(box).find((n) => n.dataset?.step === id);
const settle = () => new Promise((r) => setTimeout(r, 0));

test('the box says who it is for, asks where, and draws the five steps for the chosen place', () => {
  const p = page();
  const box = p.lendingSetupBox(coreSetup());
  const text = textOf(box);
  for (const words of [
    'Use your Claude Code accounts in other places',
    '0 of 5 done',
    'Tools in WSL, in T3 Code or on another computer can borrow the Claude Code accounts signed in here, so you do not sign in again there.',
    'Codex and Antigravity cannot be lent. The other place uses its own sign-in for those.',
    'Where do you want to use them?',
  ]) assert.ok(text.includes(words), `shows: ${words}`);
  const choices = all(box).filter((n) => n.dataset?.lendPlace);
  assert.deepEqual(choices.map((c) => c.innerHTML), ['WSL on this computer', 'T3 Code', 'Another computer']);
  assert.deepEqual(choices.map((c) => c.getAttribute('aria-checked')), ['true', 'false', 'false']);
  assert.deepEqual(all(box).filter((n) => n.dataset?.step).map((n) => n.dataset.step), ['list', 'approve', 'lending', 'running', 'connect']);
  assert.ok(text.includes('5. Connect WSL'));
  // The only filled button is Add Main.
  assert.deepEqual(buttonsOf(box).filter((b) => b.className.split(' ').includes('primary')).map((b) => b.innerHTML), ['Add Main']);
});

test('the commands in a step are set in code type, and a name from a record is escaped', () => {
  const p = page();
  const box = p.lendingSetupBox(coreSetup({ accounts: [{ ...main, label: '<b>x</b>' }] }));
  const note = all(stepRow(box, 'list')).find((n) => n.className === 'step-note');
  assert.ok(note.innerHTML.startsWith('&lt;b&gt;x&lt;/b&gt; (Claude Code)'), 'the name is escaped');
  assert.ok(note.innerHTML.endsWith('for <code class="cmd">switchboard run</code>.'));
  const connect = all(stepRow(box, 'connect')).find((n) => n.className === 'step-note');
  assert.ok(connect.innerHTML.includes('<code class="cmd">~/.local/bin/switchboard-lease</code>'));
});

test('choosing another place draws that place\'s steps without a new reading, and keeps the keyboard on the choice', () => {
  const setup = coreSetup();
  const p = page({ last: setup });
  const box = p.lendingSetupBox(setup);
  p.document.body.appendChild(box);
  const another = all(box).find((n) => n.dataset?.lendPlace === 'another');
  another.click();
  assert.equal(p.vars().lendingPlace, 'another');
  assert.equal(p.redraws(), 0, 'the tab is not read and drawn again');
  const again = p.document.body.querySelector('.lend-setup');
  assert.notEqual(again, box, 'the box was drawn again in its place');
  assert.ok(textOf(again).includes('5. Connect another computer'));
  const chosen = all(again).find((n) => n.dataset?.lendPlace === 'another');
  assert.equal(chosen.getAttribute('aria-checked'), 'true');
  assert.equal(chosen.focused, true, 'the arrow keys can go on from here');
  // With nothing drawn yet, the whole tab is drawn.
  const bare = page();
  bare.chooseLendingPlace('t3');
  assert.equal(bare.redraws(), 1);
});

test('Add Main puts the account on the switching list as a subscription row', async () => {
  const p = page();
  const box = p.lendingSetupBox(coreSetup());
  await buttonNamed(stepRow(box, 'list'), 'Add Main').click();
  assert.deepEqual(p.calls, [['addLane', { accountId: 'claude-main', billing: 'subscription' }]]);
  assert.deepEqual(p.toasts, ['Put Main on the switching list.']);
  assert.equal(p.redraws(), 1);
});

test('Approve is greyed out before step 1 with the reason under it, and opens the approval window after', async () => {
  const p = page({ answers: { fix: { ok: true, did: 'A window has opened.' } } });
  const before = stepRow(p.lendingSetupBox(coreSetup()), 'approve');
  const greyed = buttonNamed(before, 'Approve');
  assert.equal(greyed.disabled, true);
  assert.ok(textOf(before).includes('after step 1'));
  const after = stepRow(p.lendingSetupBox(coreSetup({ settings: { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'subscription' }] } })), 'approve');
  assert.ok(textOf(after).includes('A window opens and your browser asks you to approve. Copy the code it shows and paste it back into that window.'));
  await buttonNamed(after, 'Approve').click();
  // The same question as the Approve on a Switching list row, then the same window.
  assert.deepEqual(p.asked, [approvalFix('lane-1', 'Main', false).confirm]);
  assert.deepEqual(p.calls, [['fix', 'mint-lane-token', { laneId: 'lane-1', label: 'Main' }]]);
  assert.deepEqual(p.toasts, ['A window has opened.']);
  // A no opens nothing.
  const no = page({ confirmAnswer: false });
  await buttonNamed(stepRow(no.lendingSetupBox(coreSetup({ settings: { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'subscription' }] } })), 'approve'), 'Approve').click();
  assert.deepEqual(no.calls, []);
});

test('Turn lending on is never greyed out, and shows the warning instead', () => {
  const p = page();
  const row = stepRow(p.lendingSetupBox(coreSetup({ settings: { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'subscription' }] } })), 'lending');
  assert.equal(buttonNamed(row, 'Turn lending on').disabled, false);
  assert.ok(textOf(row).includes('No Claude Code account is approved yet'));
  const pick = all(row).find((n) => n.tag === 'select');
  assert.deepEqual(pick.options.map((o) => o.text), ['Only this computer', 'This computer and WSL', 'This computer, WSL and my network']);
  assert.equal(pick.value, 'localhost-wsl');
});

test('for another computer, Turn lending on asks before it widens Who may connect, and a no leaves it as it is', async () => {
  const yes = page({ place: 'another', confirmAnswer: true });
  await buttonNamed(stepRow(yes.lendingSetupBox(coreSetup()), 'lending'), 'Turn lending on').click();
  assert.deepEqual(yes.calls, [['gatewaySetScope', 'lan'], ['gatewayToggle', true]]);
  const no = page({ place: 'another', confirmAnswer: false });
  await buttonNamed(stepRow(no.lendingSetupBox(coreSetup()), 'lending'), 'Turn lending on').click();
  assert.deepEqual(no.calls, [['gatewayToggle', true]], 'only turned on, never widened');
  const wsl = page({ place: 'wsl', confirmAnswer: true });
  await buttonNamed(stepRow(wsl.lendingSetupBox(coreSetup()), 'lending'), 'Turn lending on').click();
  assert.deepEqual(wsl.calls, [['gatewayToggle', true]], 'nothing is asked when the setting already fits');
});

test('changing Who may connect in step 3 saves it through the bridge', async () => {
  const p = page();
  const pick = all(stepRow(p.lendingSetupBox(coreSetup()), 'lending')).find((n) => n.tag === 'select');
  pick.value = 'localhost';
  for (const fn of pick.handlers.change) await fn();
  assert.deepEqual(p.calls, [['gatewaySetScope', 'localhost']]);
  assert.deepEqual(p.toasts, ['Who may connect: Only this computer.']);
});

test('the Start with Windows switch in step 4 uses the same setting as Settings', async () => {
  const p = page({ answers: { setStartWithWindows: { ok: true, on: true } } });
  const sw = all(stepRow(p.lendingSetupBox(coreSetup()), 'running')).find((n) => n.tag === 'input');
  assert.equal(sw.getAttribute('role'), 'switch');
  assert.equal(sw.checked, false);
  sw.checked = true;
  for (const fn of sw.handlers.change) await fn();
  assert.deepEqual(p.calls, [['setStartWithWindows', true]]);
  assert.deepEqual(p.toasts, ['Switchboard now starts with Windows.']);
});

test('Make access key makes a WSL key and keeps what to say about it, never the key itself', async () => {
  const p = page({ answers: { gatewayCreateKey: { ok: true, key: { id: 'k1', label: 'WSL on this computer' }, secret: 'shown-once', provisioned: { wslDistros: ['Ubuntu'] } } } });
  await buttonNamed(stepRow(p.lendingSetupBox(coreSetup()), 'connect'), 'Make access key').click();
  assert.deepEqual(p.calls, [['gatewayCreateKey', { label: 'WSL on this computer', scope: 'localhost-wsl' }]]);
  assert.deepEqual(p.vars().lastMadeAccessKey, { id: 'k1', label: 'WSL on this computer', scope: 'localhost-wsl', wslDistros: ['Ubuntu'] });
  assert.ok(!JSON.stringify(p.vars()).includes('shown-once'), 'the key is not kept in the page');
  assert.equal(p.vars().openGatewayQuickConnectKeyId, 'k1');
  assert.deepEqual(p.toasts, ['Made a key for "WSL on this computer" and put it into WSL (Ubuntu).']);
});

test('with no record of a key put into WSL, Put a key into WSL puts the key core named into WSL and draws the steps again', async () => {
  const p = page({ answers: { gatewayInstallClient: { ok: true, keyLabel: 'WSL new', wslDistros: ['Ubuntu'] } } });
  const setup = coreSetup({ settings: { gatewayKeys: { b: { id: 'b', label: 'WSL new', token: 'stored', scope: 'localhost-wsl', createdAt: 2 } } }, wslDistros: ['Ubuntu'] });
  const row = stepRow(p.lendingSetupBox(setup), 'connect');
  assert.ok(textOf(row).includes('Switchboard cannot tell which access key WSL holds.'));
  await buttonNamed(row, 'Put a key into WSL').click();
  assert.deepEqual(p.calls, [['gatewayInstallClient', 'b']]);
  assert.deepEqual(p.toasts, ['Put the key ("WSL new") and the switchboard-lease command into Windows and WSL (Ubuntu).']);
  assert.equal(p.redraws(), 1);
});

test('T3 Code\'s Set up goes to the Connect T3 Code card, opening it when it is folded', async () => {
  const p = page({ place: 't3' });
  // The card as the page builds it: folded, with Details, and the Set up form inside.
  const { card } = p.lendingFoldCard({ titleId: 'gw-t3', title: 'Connect T3 Code', status: 'No T3 Code environment set up yet.' });
  const form = makeNode('section');
  form.className = 'account-area';
  const select = makeNode('select');
  form.appendChild(select);
  card.appendChild(form);
  p.document.body.appendChild(card);
  assert.ok(card.classList.contains('compact'), 'folded to start with');
  await buttonNamed(stepRow(p.lendingSetupBox(coreSetup()), 'connect'), 'Set up').click();
  await settle();
  assert.equal(card.classList.contains('compact'), false, 'the folded card is opened');
  assert.equal(all(card).find((n) => n.className === 'details-btn').getAttribute('aria-expanded'), 'true');
  assert.equal(select.scrolled, true);
  assert.equal(select.focused, true);
  assert.deepEqual(p.calls, [], 'nothing is set up until a place is picked there');
});

test('for T3 Code with steps 1 and 2 done, Set up is the filled button, and the status line goes to it', async () => {
  const on = { supported: true, on: true, disabledByWindows: false };
  const settings = { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'metered' }] };
  const setup = coreSetup({ settings, startWithWindows: on });
  const p = page({ place: 't3' });
  const box = p.lendingSetupBox(setup);
  p.document.body.appendChild(box);
  const filled = buttonsOf(box).filter((b) => b.className.split(' ').includes('primary'));
  assert.deepEqual(filled.map((b) => b.innerHTML), ['Set up']);
  assert.equal(filled[0].dataset.lendAction, 't3-setup');
  assert.equal(buttonNamed(stepRow(box, 'lending'), 'Turn lending on').className.split(' ').includes('primary'), false);
  const status = p.lendingStatusRow(setup.status);
  await buttonNamed(status, 'Set up').click();
  assert.equal(buttonNamed(stepRow(box, 'connect'), 'Set up').focused, true, 'the status line\'s Set up goes to step 5, not to Turn lending on');
  assert.equal(buttonNamed(stepRow(box, 'lending'), 'Turn lending on').focused, false);
});

test('for T3 Code already set up with lending off, Turn lending on is the filled button and the status line goes to it', async () => {
  const on = { supported: true, on: true, disabledByWindows: false };
  const settings = { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'metered' }] };
  const setup = coreSetup({ settings, startWithWindows: on, t3Environments: [{ id: 'wsl:Ubuntu', state: 'ok' }] });
  const p = page({ place: 't3' });
  const box = p.lendingSetupBox(setup);
  p.document.body.appendChild(box);
  const filled = buttonsOf(box).filter((b) => b.className.split(' ').includes('primary'));
  assert.deepEqual(filled.map((b) => b.innerHTML), ['Turn lending on']);
  assert.equal(buttonNamed(stepRow(box, 'connect'), 'Set up'), null, 'step 5 is ticked and offers no Set up');
  assert.ok(!textOf(stepRow(box, 'lending')).includes('Set up in step 5'), 'so step 3 does not point at it');
  const status = p.lendingStatusRow(setup.status);
  await buttonNamed(status, 'Set up').click();
  assert.equal(buttonNamed(stepRow(box, 'lending'), 'Turn lending on').focused, true);
  await filled[0].click();
  assert.deepEqual(p.calls, [['gatewayToggle', true]]);
});

test('with lending on but Who may connect too narrow, the filled button asks to widen it and never turns lending off', async () => {
  const on = { supported: true, on: true, disabledByWindows: false };
  const settings = { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'metered' }], gateway: { enabled: true, scope: 'localhost-wsl' } };
  const setup = coreSetup({ settings, running: true, startWithWindows: on });
  const yes = page({ place: 'another', answers: { gatewaySetScope: { ok: true } } });
  const box = yes.lendingSetupBox(setup);
  const filled = buttonsOf(box).filter((b) => b.className.split(' ').includes('primary'));
  assert.deepEqual(filled.map((b) => b.innerHTML), ['Let my network connect']);
  assert.equal(buttonNamed(box, 'Turn lending off'), null, 'Turn lending off is not offered in that state');
  await filled[0].click();
  assert.deepEqual(yes.asked, ['Another computer can connect only with This computer, WSL and my network under Who may connect. Change it to that now? Windows Firewall must also allow Switchboard.']);
  assert.deepEqual(yes.calls, [['gatewaySetScope', 'lan']], 'only widened, after asking; lending stays on');
  assert.deepEqual(yes.toasts, ['Who may connect: This computer, WSL and my network.']);
  // A no changes nothing at all.
  const no = page({ place: 'another', confirmAnswer: false });
  await buttonsOf(no.lendingSetupBox(setup)).find((b) => b.innerHTML === 'Let my network connect').click();
  assert.deepEqual(no.calls, []);
  // WSL with Only this computer: the same, for WSL.
  const narrow = coreSetup({ settings: { ...settings, gateway: { enabled: true, scope: 'localhost' } }, running: true, startWithWindows: on });
  const wsl = page({ place: 'wsl' });
  const wslFilled = buttonsOf(wsl.lendingSetupBox(narrow)).filter((b) => b.className.split(' ').includes('primary'));
  assert.deepEqual(wslFilled.map((b) => b.innerHTML), ['Let WSL connect']);
  await wslFilled[0].click();
  assert.deepEqual(wsl.calls, [['gatewaySetScope', 'localhost-wsl']]);
});

test('with no Claude Code account, step 1 opens Accounts', async () => {
  const p = page();
  await buttonNamed(stepRow(p.lendingSetupBox(coreSetup({ accounts: [] })), 'list'), 'Accounts').click();
  assert.deepEqual(p.opened, ['accounts']);
});

test('the five second redraw never waits for the place choice, and puts the keyboard back on the chosen place without scrolling', () => {
  const pageWith = (place) => loadPage(['DETAILS_ARROW', 'LENDING_SETUP_WORDS', 'STATUS_TONES', 'statusTone', 'lendingNoteHtml', 'stepMark', 'cardButton', 'themeChoiceStep', 'chooseLendingPlace', 'runLendingAction', 'lendingStepRow', 'lendingSetupBox', 'gatewayRedrawWaits', 'focusedLendingPlace', 'refocusLendingPlace'], ['gatewayRedrawWaits', 'lendingSetupBox', 'focusedLendingPlace', 'refocusLendingPlace'], {
    lets: { lendingPlace: place, lastLendingSetup: null, lastMadeAccessKey: null, openGatewayQuickConnectKeyId: null },
    globals: { sb: {}, toast: () => {}, renderGateway: () => {}, openTab: () => {}, confirm: () => true },
  });
  const { gatewayRedrawWaits, lendingSetupBox, focusedLendingPlace, refocusLendingPlace } = pageWith('t3');
  const tab = makeNode('section');
  tab.id = 'tab-gateway';
  const box = lendingSetupBox(coreSetup());
  tab.appendChild(box);
  const input = makeNode('input');
  tab.appendChild(input);
  const choice = buttonsOf(box).find((b) => b.dataset.lendPlace === 't3');
  assert.equal(gatewayRedrawWaits(choice), false, 'the steps keep following real state while the keyboard rests on the choice');
  assert.equal(gatewayRedrawWaits(input), true, 'a box being typed in still holds it back');
  assert.equal(gatewayRedrawWaits(buttonNamed(stepRow(box, 'list'), 'Add Main')), false, 'a step\'s button does not hold the tab back');
  assert.equal(gatewayRedrawWaits(makeNode('input')), false, 'a box on another tab does not either');
  assert.equal(gatewayRedrawWaits(null), false);
  // Before the redraw: the keyboard is on the chosen place. After it: back on that place in the new box.
  assert.equal(focusedLendingPlace(choice), 't3');
  const redrawn = makeNode('section');
  redrawn.id = 'tab-gateway';
  redrawn.appendChild(lendingSetupBox(coreSetup()));
  refocusLendingPlace(redrawn, focusedLendingPlace(choice));
  const focused = buttonsOf(redrawn).filter((b) => b.focused);
  assert.deepEqual(focused.map((b) => b.dataset.lendPlace), ['t3'], 'only the chosen place has the focus again');
  // The person did not ask for the redraw and may have scrolled away, so the tab must not jump back.
  assert.deepEqual(focused[0].focusOptions, { preventScroll: true });
  // Only when the match is certain: a place that is not the chosen one, a button elsewhere, nothing focused.
  assert.equal(focusedLendingPlace(buttonsOf(box).find((b) => b.dataset.lendPlace === 'wsl')), null);
  assert.equal(focusedLendingPlace(buttonNamed(stepRow(box, 'list'), 'Add Main')), null);
  assert.equal(focusedLendingPlace(null), null);
  const untouched = makeNode('section');
  untouched.appendChild(lendingSetupBox(coreSetup()));
  refocusLendingPlace(untouched, null);
  refocusLendingPlace(untouched, 'wsl');
  assert.deepEqual(buttonsOf(untouched).filter((b) => b.focused), [], 'no focus is put anywhere it was not');
  // renderGateway notes the focus before it replaces the tab and puts it back after.
  const html = fs.readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const render = html.slice(html.indexOf('async function renderGateway() {'), html.indexOf('\nfunction gatewayRedrawWaits('));
  const noted = render.indexOf('const placeFocus = focusedLendingPlace(document.activeElement);');
  const replaced = render.indexOf('realPanel.replaceChildren(...panel.childNodes);');
  const back = render.indexOf('refocusLendingPlace(realPanel, placeFocus);');
  assert.ok(noted > 0 && noted < replaced && replaced < back, 'noted, replaced, put back, in that order');
  assert.ok(render.includes('if (gatewayRedrawWaits(document.activeElement)) return;'), 'the timer waits only by gatewayRedrawWaits');
});

test('step 3\'s Who may connect never holds the redraw, and gets the keyboard back without scrolling when the tab had to be drawn whole', () => {
  const p = loadPage(['DETAILS_ARROW', 'LENDING_SETUP_WORDS', 'STATUS_TONES', 'statusTone', 'lendingNoteHtml', 'stepMark', 'cardButton', 'themeChoiceStep', 'chooseLendingPlace', 'runLendingAction', 'lendingStepRow', 'lendingSetupBox', 'gatewayRedrawWaits', 'focusedLendingWho', 'refocusLendingWho'], ['gatewayRedrawWaits', 'lendingSetupBox', 'focusedLendingWho', 'refocusLendingWho'], {
    lets: { lendingPlace: 'wsl', lastLendingSetup: null, lastMadeAccessKey: null, openGatewayQuickConnectKeyId: null },
    globals: { sb: {}, toast: () => {}, renderGateway: () => {}, openTab: () => {}, confirm: () => true },
  });
  const tabWith = (setup) => {
    const tab = makeNode('section');
    tab.id = 'tab-gateway';
    tab.appendChild(p.lendingSetupBox(setup));
    return tab;
  };
  const whoIn = (tab) => all(tab).filter((n) => n.tag === 'select' && n.className === 'lend-who');
  const tab = tabWith(coreSetup());
  const [who] = whoIn(tab);
  assert.equal(who.value, 'localhost-wsl');
  assert.equal(who.dataset.drawn, 'localhost-wsl', 'the saved choice is noted on the list');
  assert.equal(p.gatewayRedrawWaits(who), false, 'the steps keep following real state while the keyboard rests on it');
  // Another list on the tab, as in a form being filled, still holds it.
  const other = makeNode('select');
  tab.appendChild(other);
  assert.equal(p.gatewayRedrawWaits(other), true);
  // The list itself is what the redraw leaves in place; when it cannot, the keyboard goes back on the new one, without scrolling.
  assert.ok(p.focusedLendingWho(who) === who, 'the list itself is noted');
  const again = tabWith(coreSetup());
  p.refocusLendingWho(again, p.focusedLendingWho(who));
  const [back] = whoIn(again);
  assert.equal(back.focused, true);
  assert.deepEqual(back.focusOptions, { preventScroll: true });
  assert.equal(back.value, 'localhost-wsl');
  // Only when the match is certain: nothing noted, or no such list drawn.
  assert.equal(p.focusedLendingWho(other), null);
  assert.equal(p.focusedLendingWho(null), null);
  const untouched = tabWith(coreSetup());
  p.refocusLendingWho(untouched, null);
  assert.deepEqual(all(untouched).filter((n) => n.focused), []);
  // renderGateway notes it, tries to leave it in place, and only otherwise replaces the tab and puts the keyboard back.
  const html = fs.readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const render = html.slice(html.indexOf('async function renderGateway() {'), html.indexOf('\nfunction gatewayRedrawWaits('));
  const noted = render.indexOf('const whoFocus = focusedLendingWho(document.activeElement);');
  const kept = render.indexOf('if (!keepLendingWhoInPlace(realPanel, panel, whoFocus)) {');
  const replaced = render.indexOf('realPanel.replaceChildren(...panel.childNodes);');
  const putBack = render.indexOf('refocusLendingWho(realPanel, whoFocus);');
  assert.ok(noted > 0 && noted < kept && kept < replaced && replaced < putBack, 'noted, left in place or else replaced and put back, in that order');
});
