import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lendingSetup, keyConnectViews, KEY_FOR_ANOTHER, KEY_ALSO_IN_WSL, KEY_THIS_COMPUTER, KEY_THIS_COMPUTER_IN_WSL, KEY_WAITING } from '../core/lending-steps.js';
import { LENDING_SCOPE_WORDS } from '../core/gateway-keys.js';
import { environmentStateView } from '../core/t3env.js';
import { loadPage, makeNode, all, textOf, buttonsOf, buttonNamed, buttonName } from '../test-support/fake-page.js';

/**
 * What Other places draws under its setup box, by the page's own code, from what core worked
 * out: the status line, the three folded cards, the box after a key is made and How to
 * connect on an older key. Every button is pressed against a fake bridge that records what
 * it was asked to do.
 */

const main = { id: 'claude-main', provider: 'claude', label: 'Main', home: '' };
const off = { supported: true, on: false, disabledByWindows: false };
const coreSetup = (input = {}) => lendingSetup({ accounts: [main], startWithWindows: off, identityOf: () => null, ...input });
const ADDRESS = 'http://192.168.1.5:8318';
const wslKey = { id: 'k1', label: 'WSL on this computer', hint: 'sb-key-ab...yz', scope: 'localhost-wsl', lastUsedAt: null };
const farKey = { id: 'k2', label: 'Another computer', hint: 'sb-key-cd...wx', scope: 'lan', lastUsedAt: null };
// The lending state as the main process hands it over: the keys, their lines from core, and
// the setup box with its words. The real key is never in it.
const state = (keys, input = {}, settings = {}) => ({ endpointUrl: ADDRESS, keys, connect: keyConnectViews(keys, ADDRESS, settings), setup: coreSetup(input) });
const localKey = { id: 'k3', label: 'Here only', hint: 'sb-key-ef...uv', scope: 'localhost', lastUsedAt: null };

function page({ answers = {}, stored = {} } = {}) {
  const calls = [];
  const toasts = [];
  const opened = [];
  let redraws = 0;
  const sb = new Proxy({}, {
    get: (_t, name) => async (...args) => {
      calls.push([name, ...args]);
      return answers[name] ?? { ok: true };
    },
  });
  const saved = { ...stored };
  const localStorage = { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = String(v); } };
  const p = loadPage(
    ['DETAILS_ARROW', 'LENDING_SETUP_WORDS', 'lendingNoteHtml', 'stepMark', 'cardButton', 'themeChoiceStep', 'chooseLendingPlace', 'madeKeyFrom', 'copyConnectLine', 'putKeyIntoWsl', 'copyAddress', 'runLendingAction', 'lendingStepRow', 'lendingSetupBox', 'lendingFoldCard', 'lendingStatusRow', 'goToNextLendingStep', 'newAccessKeyBox', 'keyConnectDrawer'],
    ['lendingSetupBox', 'lendingFoldCard', 'lendingStatusRow', 'newAccessKeyBox', 'keyConnectDrawer'],
    {
      lets: { lendingPlace: 'wsl', lastMadeAccessKey: null, openGatewayQuickConnectKeyId: null },
      globals: {
        sb,
        localStorage,
        navigator: { clipboard: { writeText: async () => {} } },
        toast: (t) => toasts.push(t),
        // A message with something to act on (actionNote) is read beside the toasts.
        actionNote: (t, o) => toasts.push(o?.command ? `${t} ${o.command}` : t),
        renderGateway: () => { redraws += 1; },
        openTab: (t) => opened.push(t),
        confirm: () => true,
      },
    },
  );
  return { ...p, calls, toasts, opened, saved, redraws: () => redraws };
}

test('each card under the setup box is folded to one row: a bold title, one grey status and Details', async () => {
  const p = page();
  const { card } = p.lendingFoldCard({ titleId: 'gw-keys', title: 'Access keys', status: 'No keys yet.', person: 'A password for one other place.' });
  assert.ok(card.classList.contains('compact'), 'folded the first time');
  const head = card.children[0];
  assert.deepEqual(head.children.map((n) => n.tag), ['h3', 'span', 'button']);
  assert.equal(head.children[0].innerHTML, 'Access keys');
  assert.equal(head.children[1].innerHTML, 'No keys yet.');
  const details = head.children[2];
  assert.ok(details.innerHTML.startsWith('Details<svg'), 'Details with its small arrow');
  assert.equal(details.getAttribute('aria-expanded'), 'false');
  await details.click();
  assert.equal(card.classList.contains('compact'), false, 'Details opens it');
  assert.equal(details.getAttribute('aria-expanded'), 'true');
  assert.equal(p.saved['sb-fold:gw-keys'], 'open', 'and it is remembered');
  assert.ok(textOf(card).includes('A password for one other place.'), 'the explanation is inside, shown while open');
  const again = p.lendingFoldCard({ titleId: 'gw-keys', title: 'Access keys', status: 'x' }).card;
  assert.equal(again.classList.contains('compact'), false, 'drawn open the next time');
  // A status from a record is escaped.
  assert.equal(p.lendingFoldCard({ titleId: 't', title: 'T', status: '<b>' }).card.children[0].children[1].innerHTML, '&lt;b&gt;');
});

test('the status line draws core\'s words, and Set up goes to the next step core names', async () => {
  const p = page();
  const setup = coreSetup();
  const box = p.lendingSetupBox(setup);
  p.document.body.appendChild(box);
  const row = p.lendingStatusRow(setup.status);
  assert.ok(textOf(row).includes('<b>Claude Code: not ready to lend.</b> <span>0 of 1 accounts on the switching list.</span>'));
  assert.equal(row.dataset.ready, 'false');
  await buttonNamed(row, 'Set up').click();
  const first = all(box).find((n) => n.dataset?.step === 'list');
  assert.equal(first.scrolled, true, 'step 1 is brought into view');
  assert.equal(buttonNamed(first, 'Add Main').focused, true, 'with its button focused');
  assert.deepEqual(p.calls, [], 'Set up itself changes nothing');
  // Once ready, the line offers the switching list instead.
  const settings = { lanes: [{ id: 'lane-1', accountId: 'claude-main', harness: 'claude', billing: 'metered' }] };
  const ready = p.lendingStatusRow(coreSetup({ settings, running: true }).status);
  assert.ok(textOf(ready).includes('Claude Code: ready to lend.'));
  await buttonNamed(ready, 'Switching list').click();
  assert.deepEqual(p.opened, ['lanes']);
});

test('after a key is put into WSL, the box says what to type there and keeps Put this key into WSL again', async () => {
  const p = page({ answers: { gatewayInstallClient: { ok: true, keyLabel: 'WSL on this computer', wslDistros: ['Ubuntu'] } } });
  const box = p.newAccessKeyBox({ id: 'k1', label: 'WSL on this computer', scope: 'localhost-wsl', wslDistros: ['Ubuntu'] }, state([wslKey]));
  const text = textOf(box);
  assert.ok(text.includes('New access key: WSL on this computer'));
  assert.ok(text.includes('The key was put into WSL for you. In WSL, start Claude Code with <code class="cmd">~/.local/bin/switchboard-lease</code> where you would type claude.'));
  assert.deepEqual(buttonsOf(box).map((b) => b.innerHTML), ['Put this key into WSL again', 'Dismiss']);
  await buttonNamed(box, 'Put this key into WSL again').click();
  assert.deepEqual(p.calls, [['gatewayInstallClient', 'k1']]);
  await buttonNamed(box, 'Dismiss').click();
  assert.equal(p.vars().lastMadeAccessKey, null);
  // No WSL took it: it says so rather than claim it went in.
  const none = textOf(p.newAccessKeyBox({ id: 'k1', label: 'WSL on this computer', wslDistros: [] }, state([wslKey])));
  assert.ok(none.includes('No WSL took the key'));
  assert.ok(!none.includes('was put into WSL'));
});

test('a key for another computer shows the line without the key, waits for that computer, and Copy goes through the main process', async () => {
  const p = page({ answers: { gatewayCopyConnectLine: { ok: true, keyLabel: 'Another computer' } } });
  const box = p.newAccessKeyBox({ id: 'k2', label: 'Another computer', scope: 'lan', wslDistros: ['Ubuntu'] }, state([wslKey, farKey]));
  const text = textOf(box);
  assert.ok(text.includes('export SWITCHBOARD_URL=&quot;http://192.168.1.5:8318&quot; SWITCHBOARD_CLIENT_KEY=&quot;sb-key-cd...wx&quot;'), 'the masked key, escaped');
  assert.ok(text.includes('Waiting for the first request from that computer.'));
  await buttonNamed(box, 'Copy').click();
  assert.deepEqual(p.calls, [['gatewayCopyConnectLine', 'k2']]);
  assert.deepEqual(p.toasts, ['Copied the line for "Another computer". The key is in it, so paste it only into that computer.']);
  // Once that computer has asked, the box stops waiting; a use from WSL is not that computer.
  const usedKey = { ...farKey, lastUsedAt: 5 };
  const stored = (lastUsedFrom) => ({ gatewayKeys: { k2: { ...usedKey, token: 'stored', lastUsedFrom } } });
  const used = textOf(p.newAccessKeyBox({ id: 'k2', label: 'Another computer', scope: 'lan', wslDistros: [] }, state([usedKey], {}, stored({ lan: 5 }))));
  assert.ok(!used.includes('Waiting for the first request'));
  const fromWsl = textOf(p.newAccessKeyBox({ id: 'k2', label: 'Another computer', scope: 'lan', wslDistros: [] }, state([usedKey], {}, stored({ wsl: 5 }))));
  assert.ok(fromWsl.includes('Waiting for the first request from that computer.'));
  // A key cancelled meanwhile draws no box.
  assert.equal(p.newAccessKeyBox({ id: 'gone', label: 'x', wslDistros: [] }, state([farKey])), null);
});

test('How to connect on an older key copies the whole line without drawing the key', async () => {
  const p = page({ answers: { gatewayCopyConnectLine: { ok: false, error: 'That access key cannot be read on this computer. Make a new one.' } } });
  const st = state([farKey]);
  const drawer = p.keyConnectDrawer(farKey, st);
  const text = textOf(drawer);
  assert.ok(text.includes('SWITCHBOARD_CLIENT_KEY=&quot;sb-key-cd...wx&quot;'));
  assert.ok(text.includes('Waiting for the first request from that computer.'));
  assert.deepEqual(buttonsOf(drawer).map((b) => b.innerHTML), ['Put this key into WSL again', 'Copy the switchboard-lease command', 'Copy address', 'Copy']);
  await buttonNamed(drawer, 'Copy').click();
  assert.deepEqual(p.calls, [['gatewayCopyConnectLine', 'k2']]);
  assert.deepEqual(p.toasts, ['Could not copy it: That access key cannot be read on this computer. Make a new one.']);
});

test('step 5 for another computer copies the line for the key already made', async () => {
  const p = page({ answers: { gatewayCopyConnectLine: { ok: true, keyLabel: 'Another computer' } } });
  const settings = { gatewayKeys: { k2: { ...farKey, token: 'stored-key', createdAt: 1 } } };
  const setup = coreSetup({ settings });
  const box = p.lendingSetupBox({ ...setup, views: { wsl: setup.views.another } });
  const step = all(box).find((n) => n.dataset?.step === 'connect');
  assert.ok(textOf(step).includes('Waiting for the first request from that computer.'));
  await buttonNamed(step, 'Copy').click();
  assert.deepEqual(p.calls, [['gatewayCopyConnectLine', 'k2']]);
});

test('a key for another computer leads with that computer, and says it also went into WSL only when it did', () => {
  const p = page();
  const box = p.newAccessKeyBox({ id: 'k2', label: 'Another computer', scope: 'lan', wslDistros: ['Ubuntu'] }, state([farKey]));
  const lines = all(box).filter((n) => n.className === 'lend-made-line' || n.className === 'gw-code').map((n) => n.innerHTML);
  assert.deepEqual(lines, [KEY_FOR_ANOTHER, state([farKey]).connect.k2.line.replace(/"/g, '&quot;'), KEY_WAITING, KEY_ALSO_IN_WSL]);
  assert.ok(!textOf(box).includes('start Claude Code with'), 'no WSL instructions for a key meant for another computer');
  // No WSL took it: nothing about WSL, and nothing that reads as if it cannot be used elsewhere.
  const none = textOf(p.newAccessKeyBox({ id: 'k2', label: 'Another computer', scope: 'lan', wslDistros: [] }, state([farKey])));
  assert.ok(none.startsWith('New access key: Another computer ' + KEY_FOR_ANOTHER));
  assert.ok(!none.includes('No WSL took the key'), none);
  assert.ok(!none.includes(KEY_ALSO_IN_WSL), none);
});

test('a key for this computer only is said to be refused in WSL, and nothing tells the person to use it there', async () => {
  const p = page({ answers: { gatewayInstallClient: { ok: true, keyLabel: 'Here only', wslDistros: ['Ubuntu'] } } });
  // It went into WSL as every key does (as switchboard gateway provision-client puts it), so the
  // box says that and what it means for WSL, and which key WSL needs.
  const box = p.newAccessKeyBox({ id: 'k3', label: 'Here only', scope: 'localhost', wslDistros: ['Ubuntu'] }, state([localKey]));
  const lines = all(box).filter((n) => n.className === 'lend-made-line').map((n) => n.innerHTML);
  assert.deepEqual(lines, [KEY_THIS_COMPUTER, KEY_THIS_COMPUTER_IN_WSL]);
  const text = textOf(box);
  assert.ok(!text.includes('The key was put into WSL for you'));
  assert.ok(!text.includes('start Claude Code'), 'never the steps for using it in WSL');
  assert.ok(!text.includes('switchboard-lease'));
  assert.deepEqual(buttonsOf(box).map((b) => b.innerHTML), ['Put this key into WSL again', 'Dismiss'], 'the same buttons as any key, as before this page was rebuilt');
  await buttonNamed(box, 'Put this key into WSL again').click();
  assert.deepEqual(p.calls, [['gatewayInstallClient', 'k3']]);
  // No WSL took it: only that it is refused there.
  const none = all(p.newAccessKeyBox({ id: 'k3', label: 'Here only', scope: 'localhost', wslDistros: [] }, state([localKey]))).filter((n) => n.className === 'lend-made-line').map((n) => n.innerHTML);
  assert.deepEqual(none, [KEY_THIS_COMPUTER]);
  // How to connect begins with core's line instead of the steps for the other place.
  const drawer = p.keyConnectDrawer(localKey, state([localKey]));
  assert.ok(textOf(drawer).startsWith(KEY_THIS_COMPUTER), textOf(drawer));
  assert.ok(!textOf(drawer).includes('The steps for putting this key into the other place.'));
  // A key WSL may use keeps the steps for the other place.
  const wslDrawer = p.keyConnectDrawer(wslKey, state([wslKey]));
  assert.ok(textOf(wslDrawer).startsWith('The steps for putting this key into the other place.'));
  assert.ok(buttonNamed(wslDrawer, 'Put this key into WSL again'));
});

// ---- The whole section, drawn by renderGateway with its real helpers against a fake bridge.

const PAGE_NAMES = [
  'renderSeqs', 'beginRender', 'isCurrentRender', 'safeColor', 'colorDot', 'cardButton', 'cardArea', 'stepMark', 'themeChoiceStep',
  'STATUS_TONES', 'statusTone', 'statusMark', 'fitTable', 'fitRow', 'fieldBox', 'LIST_ROOM_PX', 'fitsChoices', 't3EnvStateMarks',
  'gatewayScopeLabel', 'formatGatewayTimeAgo', 'GATEWAY_REFUSALS', 'GATEWAY_ASKED', 'GATEWAY_REPORTS', 'ownWords', 'gatewayEventView', 'passThroughResult',
  't3EnvStateText', 't3SetupSummary', 'LENDING_SETUP_WORDS', 'lendingNoteHtml', 'chooseLendingPlace', 'runLendingAction', 'lendingStepRow', 'lendingSetupBox',
  'DETAILS_ARROW', 'lendingFoldCard', 'lendingStatusRow', 'goToNextLendingStep', 'copyConnectLine', 'putKeyIntoWsl', 'madeKeyFrom', 'newAccessKeyBox',
  'keyConnectDrawer', 'copyAddress', 'gatewayRedrawWaits', 'focusedLendingPlace', 'refocusLendingPlace', 'focusedLendingWho', 'keepLendingWhoInPlace', 'refocusLendingWho', 'renderGateway',
];

function wholePage(states, { answers = {}, globals = {} } = {}) {
  const calls = [];
  const toasts = [];
  const clipboard = [];
  let reads = 0;
  const sb = new Proxy({}, {
    get: (_t, name) => async (...args) => {
      calls.push([name, ...args]);
      if (name === 'gatewayState') return states[Math.min(reads++, states.length - 1)];
      if (name === 't3EnvState') return answers.t3EnvState ?? { ok: true, environments: [], distros: ['Ubuntu'], local: true };
      return answers[name] ?? { ok: true };
    },
  });
  const body = makeNode('body');
  const tab = makeNode('section');
  tab.id = 'tab-gateway';
  body.appendChild(tab);
  const document = {
    body,
    createElement: makeNode,
    createDocumentFragment: () => makeNode('#fragment'),
    createTextNode: (t) => { const n = makeNode('#text'); n.textContent = t; return n; },
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
  };
  const p = loadPage(PAGE_NAMES, ['renderGateway'], {
    lets: { gatewayTimer: null, lendingPlace: 'wsl', lastLendingSetup: null, lastMadeAccessKey: null, openGatewayQuickConnectKeyId: null, lastT3SetupLines: null, t3SetupBusy: false },
    globals: {
      document,
      sb,
      localStorage: { getItem: () => null, setItem: () => {} },
      navigator: { clipboard: { writeText: async (t) => { clipboard.push(t); } } },
      toast: (t) => toasts.push(t),
      actionNote: (t, o) => toasts.push(o?.command ? `${t} ${o.command}` : t),
      openTab: () => {},
      confirm: () => true,
      ...globals,
    },
  });
  return { ...p, document, tab, calls, toasts, clipboard };
}

const pageState = (keys = [], input = {}) => {
  const settings = { gatewayKeys: Object.fromEntries(keys.map((k) => [k.id, { ...k, token: 'stored' }])), ...(input.settings ?? {}) };
  return {
    running: false,
    scope: 'localhost-wsl',
    scopeWords: LENDING_SCOPE_WORDS,
    endpointUrl: ADDRESS,
    keys,
    events: [],
    connect: keyConnectViews(keys, ADDRESS, settings),
    setup: lendingSetup({ accounts: [main], startWithWindows: off, identityOf: () => null, ...input, settings }),
  };
};

test('the page opens with the setup box, then the status line, then Connect T3 Code, Access keys and Recent activity, each folded with its status', async () => {
  const st = pageState();
  const p = wholePage([st]);
  await p.renderGateway();
  const grid = p.tab.children[0];
  assert.ok(grid, 'the section is drawn');
  const kinds = grid.children.map((c) => {
    if (c.className.split(' ').includes('lend-setup')) return 'setup';
    if (c.className.split(' ').includes('lend-status')) return 'status';
    return c.querySelector('h3')?.id ?? c.className;
  });
  assert.deepEqual(kinds, ['setup', 'status', 'gw-t3', 'gw-keys', 'gw-feed']);
  // The status line says core's words, with Set up.
  const status = grid.children[1];
  assert.ok(textOf(status).includes('<b>Claude Code: not ready to lend.</b> <span>0 of 1 accounts on the switching list.</span>'));
  assert.ok(buttonNamed(status, 'Set up'));
  // Each card is folded to one row, with core's grey status.
  const cards = grid.children.slice(2);
  assert.deepEqual(cards.map((c) => c.classList.contains('compact')), [true, true, true]);
  assert.deepEqual(cards.map((c) => c.querySelector('.fold-status').innerHTML), [st.setup.cards.t3, st.setup.cards.keys, st.setup.cards.activity]);
  assert.deepEqual(cards.map((c) => c.querySelector('.fold-status').innerHTML), ['No T3 Code environment set up yet.', 'No keys yet.', 'Nothing yet.']);
  // One Turn lending on and one Who may connect for lending, both in step 3.
  const everything = all(p.tab);
  assert.equal(everything.filter((n) => n.tag === 'button' && n.innerHTML === 'Turn lending on').length, 1);
  assert.equal(everything.filter((n) => n.className === 'lend-who').length, 1);
  assert.ok(everything.find((n) => n.className === 'lend-who').closest('.lend-step').dataset.step === 'lending');
  // The address is inside Access keys, as its first area.
  const keysCard = cards[1];
  const areas = keysCard.children.filter((c) => c.className.split(' ').includes('account-area'));
  assert.equal(areas[1].querySelector('.area-title').innerHTML, 'Address');
  assert.ok(textOf(areas[1]).includes(ADDRESS));
  assert.equal(everything.filter((n) => n.className === 'gw-url').length, 1, 'the address is drawn once');
  // Only the one next step is filled.
  assert.deepEqual(everything.filter((n) => n.tag === 'button' && n.className.split(' ').includes('primary')).map((b) => b.innerHTML), ['Add Main']);
});

test('the five second redraw goes on while the keyboard is on the chosen place, and puts the keyboard back there', async () => {
  let tick = null;
  const p = wholePage([pageState()], { globals: { setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => {} } });
  p.tab.classList.add('on');
  await p.renderGateway();
  assert.equal(typeof tick, 'function', 'the tab started its redraw');
  const choiceOf = (id) => all(p.tab).find((n) => n.dataset?.lendPlace === id);
  const before = choiceOf('wsl');
  p.document.activeElement = before;
  const reads = p.calls.filter((c) => c[0] === 'gatewayState').length;
  await tick();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(p.calls.filter((c) => c[0] === 'gatewayState').length, reads + 1, 'the tab was read and drawn again');
  const after = choiceOf('wsl');
  assert.notEqual(after, before, 'the place choice was drawn new');
  assert.equal(after.focused, true, 'and the keyboard is back on the chosen place');
  assert.deepEqual(after.focusOptions, { preventScroll: true }, 'without scrolling the tab back up to it');
  assert.deepEqual(all(p.tab).filter((n) => n.focused).map((n) => n.dataset?.lendPlace), ['wsl']);
  // A box being typed in still holds the redraw back.
  const input = all(p.tab).find((n) => n.tag === 'input');
  p.document.activeElement = input;
  await tick();
  assert.equal(p.calls.filter((c) => c[0] === 'gatewayState').length, reads + 1);
});

test('the five second redraw leaves step 3\'s Who may connect itself in place while it has the keyboard, with what it shows untouched, and draws the rest of the tab new', async () => {
  let tick = null;
  // Lending turned on and Who may connect widened from the tray before the third redraw.
  const later = pageState([], { running: true, settings: { gateway: { enabled: true, scope: 'lan' } } });
  const p = wholePage([pageState(), pageState(), pageState(), later], { globals: { setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => {} } });
  p.tab.classList.add('on');
  await p.renderGateway();
  const who = () => all(p.tab).filter((n) => n.className === 'lend-who');
  const readings = () => p.calls.filter((c) => c[0] === 'gatewayState').length;
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const first = who()[0];
  assert.equal(first.value, 'localhost-wsl');
  // The list and everything above it on the tab: on the real page, taking any of them out of
  // the page shuts the list if it is open and saves the entry the arrow keys rest on.
  const chain = [];
  for (let n = first; n && n !== p.tab; n = n.parent) chain.push(n);
  const detachedBefore = chain.map((n) => n.detached);
  // Everything else on the tab, the list's own choices left out.
  const beside = () => all(p.tab).filter((n) => n !== p.tab && !chain.includes(n) && n.parent !== first);
  const besideBefore = beside();
  p.document.activeElement = first;
  // The arrow keys moved the list to Only this computer, and nothing has been saved.
  first.value = 'localhost';
  const reads = readings();
  await tick();
  await settle();
  assert.equal(readings(), reads + 1, 'the tab was read and drawn again');
  assert.equal(who().length, 1);
  assert.ok(who()[0] === first, 'the same list, not a new one');
  assert.deepEqual(chain.map((n) => n.detached), detachedBefore, 'neither the list nor anything above it left the page');
  assert.ok(chain[chain.length - 1].parent === p.tab, 'and it is still on the tab');
  assert.equal(first.value, 'localhost', 'what it shows is untouched');
  assert.deepEqual(p.calls.filter((c) => c[0] === 'gatewaySetScope'), [], 'the redraw saved nothing');
  const besideAfter = beside();
  assert.ok(besideAfter.length > 20, 'the rest of the tab is drawn');
  assert.equal(besideAfter.filter((n) => besideBefore.includes(n)).length, 0, 'all of it new');
  const kinds = p.tab.children[0].children.map((c) => (['lend-setup', 'lend-status'].find((k) => c.classList.contains(k)) ?? c.querySelector('h3')?.id));
  assert.deepEqual(kinds, ['lend-setup', 'lend-status', 'gw-t3', 'gw-keys', 'gw-feed'], 'in its usual order');
  // Back on the saved choice; then a change made in the tray shows, on the same list, and the step around it follows.
  first.value = 'localhost-wsl';
  await tick();
  await settle();
  await tick();
  await settle();
  assert.equal(readings(), reads + 3);
  assert.ok(who().length === 1 && who()[0] === first);
  assert.equal(first.value, 'lan', 'what the tray set is shown');
  assert.equal(first.dataset.drawn, 'lan');
  const lendingDone = later.setup.views.wsl.steps.find((st) => st.id === 'lending').done;
  assert.equal(first.closest('.lend-step').dataset.done, String(lendingDone), 'the step around the list is drawn from the new reading');
});

test('when saving step 3\'s Who may connect fails, the list forgets the pick and shows the saved choice, and the toast says it was not saved', async () => {
  let tick = null;
  const p = wholePage([pageState()], {
    answers: { gatewaySetScope: { ok: false, error: 'the settings file could not be written' } },
    globals: { setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => {} },
  });
  p.tab.classList.add('on');
  await p.renderGateway();
  const who = () => all(p.tab).filter((n) => n.className === 'lend-who');
  const settle = async () => { for (let i = 0; i < 3; i += 1) await new Promise((r) => setTimeout(r, 0)); };
  const list = who()[0];
  p.document.activeElement = list;
  list.value = 'lan';
  for (const fn of list.handlers.change) await fn();
  await settle();
  assert.deepEqual(p.calls.filter((c) => c[0] === 'gatewaySetScope'), [['gatewaySetScope', 'lan']]);
  assert.equal(who()[0].value, 'localhost-wsl', 'the saved choice, not the one that failed');
  assert.deepEqual(p.toasts, [`Could not change who may connect, so it stays ${LENDING_SCOPE_WORDS['localhost-wsl']}: the settings file could not be written`]);
  // And the next redraws, keyboard still on it, go on showing the saved choice.
  p.document.activeElement = who()[0];
  await tick();
  await settle();
  await tick();
  await settle();
  assert.equal(who()[0].value, 'localhost-wsl');
});

test('the Connect T3 Code card says none only when the list was read, and that it could not read it otherwise', async () => {
  const t3Card = (p) => p.tab.children[0].children.find((c) => c.querySelector('h3')?.id === 'gw-t3');
  const read = wholePage([pageState()]);
  await read.renderGateway();
  assert.ok(textOf(t3Card(read)).includes('None yet. Pick a WSL distro'));
  const failed = wholePage([pageState()], { answers: { t3EnvState: { ok: false, error: 'timed out' } } });
  await failed.renderGateway();
  const text = textOf(t3Card(failed));
  assert.ok(text.includes('Could not read the environment list: timed out'));
  assert.ok(!text.includes('None yet.'), 'a failed reading is not said as none');
});

test('a T3 Code environment row leads with its name and core\'s state, Ready with an amber "1 sign-in left", then its detail under its label, then its buttons', async () => {
  const line = { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu', state: 'ok', detail: '2 accounts; still to sign in: Codex (checked 1 h ago)', signInsMissing: ['Codex'], signInsTodo: [] };
  const p = wholePage([pageState()], { answers: { t3EnvState: { ok: true, environments: [{ ...line, view: environmentStateView(line) }], distros: ['Ubuntu'], local: true } } });
  await p.renderGateway();
  const t3Card = p.tab.children[0].children.find((c) => c.querySelector('h3')?.id === 'gw-t3');
  const row = all(t3Card).find((n) => n.tag === 'tr' && n.parent?.tag === 'tbody');
  assert.deepEqual(row.children.map((td) => td.className), ['cell-lead', 'cell-state', '', 'cell-actions']);
  assert.equal(row.children[0].innerHTML, 'wsl:Ubuntu');
  const marks = row.children[1].children;
  assert.deepEqual(marks.map((m) => m.className), ['state ok', 'state warn']);
  assert.deepEqual(marks.map((m) => m.children[1].textContent), ['Ready', '1 sign-in left']);
  assert.equal(row.children[2].getAttribute('data-label'), 'Detail', 'the detail shows its label above it when the rows stack');
  assert.deepEqual(buttonsOf(row.children[3]).map((b) => b.innerHTML), ['Set up again', 'Remove']);
});

test('an access key row leads with who it is for, then Who may connect and Last lent under their labels, then its two buttons', async () => {
  const key = { id: 'k1', label: 'Laptop', hint: 'sb-key-ab...cd', scope: 'localhost-wsl', lastUsedAt: null, requestsToday: 0 };
  const p = wholePage([pageState([key])]);
  await p.renderGateway();
  const keysCard = p.tab.children[0].children.find((c) => c.querySelector('h3')?.id === 'gw-keys');
  const row = all(keysCard).find((n) => n.tag === 'tr' && n.parent?.tag === 'tbody');
  assert.deepEqual(row.children.map((td) => td.className), ['cell-lead', '', '', 'gw-key-actions cell-actions']);
  assert.deepEqual(row.children.map((td) => td.getAttribute('data-label')), [null, 'Who may connect', 'Last lent', null]);
  assert.deepEqual(buttonsOf(row.children[3]).map(buttonName), ['How to connect', 'Cancel key']);
  const fold = buttonNamed(row.children[3], 'How to connect');
  assert.equal(fold.className, 'fold', 'the one fold control, with its chevron, not a button with an arrow in its words');
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
});

test('the Access keys card\'s Make access key puts nothing on the clipboard and keeps no key in the page', async () => {
  const made = { id: 'k9', label: 'Laptop', hint: 'sb-key-zz...zz', scope: 'localhost-wsl', lastUsedAt: null };
  const p = wholePage([pageState(), pageState([made])], {
    answers: { gatewayCreateKey: { ok: true, key: made, provisioned: { ok: true, wslDistros: ['Ubuntu'] } } },
  });
  await p.renderGateway();
  const keysCard = p.tab.children[0].children.find((c) => c.querySelector('h3')?.id === 'gw-keys');
  // The question is the box's label now, with only a short example inside the box.
  const field = all(keysCard).find((n) => n.tag === 'label' && n.className === 'field' && n.children[0]?.innerHTML === 'Who is it for?');
  const input = field.children.find((n) => n.tag === 'input');
  assert.equal(input.placeholder, 'For example WSL Ubuntu');
  input.value = 'Laptop';
  await buttonNamed(keysCard, '+ Make access key').click();
  assert.deepEqual(p.calls.filter((c) => c[0] === 'gatewayCreateKey'), [['gatewayCreateKey', { label: 'Laptop', scope: 'localhost-wsl' }]]);
  assert.deepEqual(p.clipboard, [], 'nothing reaches the clipboard without a press on Copy');
  assert.deepEqual(p.toasts, ['Made a key for "Laptop" and put it into WSL (Ubuntu).']);
  assert.deepEqual(p.vars().lastMadeAccessKey, { id: 'k9', label: 'Laptop', scope: 'localhost-wsl', wslDistros: ['Ubuntu'] });
  // The page is drawn again with the box that says what to do with the key, under the steps.
  await new Promise((r) => setTimeout(r, 0));
  const grid = p.tab.children[0];
  assert.ok(grid.children[1].className.split(' ').includes('lend-made'), 'the new key box sits under the setup box');
  assert.ok(textOf(grid.children[1]).includes('The key was put into WSL for you.'));
});

test('Recent activity draws each request as one row: who asked and what was lent in one sentence, its result, and when', async () => {
  const events = [
    { time: Date.now() - 60000, keyId: 'k1', keyLabel: 'Laptop <x>', scope: 'wsl', kind: 'lease', path: '/v1/lease', status: 200, outcome: 'leased', accountLabel: 'Work', toolName: 'Claude Code', resultTone: 'ok' },
    { time: Date.now() - 120000, keyId: null, keyLabel: 'unverified', scope: 'lan', kind: 'lease', path: '/v1/lease', status: 401, outcome: 'bad-key', resultTone: 'bad' },
  ];
  const st = { ...pageState(), events };
  const p = wholePage([st]);
  await p.renderGateway();
  const feedCard = p.tab.children[0].children.find((c) => c.querySelector('h3')?.id === 'gw-feed');
  const rows = all(feedCard).filter((n) => n.className === 'gw-feed-row');
  assert.equal(rows.length, 2, 'one row a request');
  assert.deepEqual(rows[0].children.map((c) => c.className), ['gw-feed-what', 'gw-feed-end']);
  assert.deepEqual(rows[0].children[1].children.map((c) => c.className), ['gw-feed-outcome ok', 'gw-feed-when'], 'the result and when it was, kept together');
  const what = rows[0].children[0].innerHTML;
  assert.match(what, /^<b>Laptop &lt;x&gt;<\/b> <span class="gw-feed-place wsl">WSL<\/span> · /, 'who asked, escaped, and from where');
  assert.ok(what.includes('<b>Claude Code · Work</b>'), 'and the account lent, in the same sentence');
  assert.equal(rows[1].children[1].children[0].className, 'gw-feed-outcome bad', 'a refused request in core\'s red');
  assert.equal(all(feedCard).filter((n) => n.tag === 'table').length, 0, 'no stacked table of five labelled lines');
});

test('How to connect opens set apart like every opened fold, not as a tinted box around the command\'s own box', async () => {
  const fs = await import('node:fs');
  const html = fs.readFileSync(new URL('../src/ui/index.html', import.meta.url), 'utf8');
  const rule = html.match(/\n  \.gw-drawer-row td\{([^}]*)\}/)[1];
  assert.match(rule, /background:none/);
  assert.match(rule, /box-shadow:inset 2px 0 0 var\(--line\)/, 'the line at its left');
  assert.match(html, /\n  \.gw-snippet\{background:var\(--subtle\);/, 'the command keeps the one box');
});
