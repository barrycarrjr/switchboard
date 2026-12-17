import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lendingSetup, keyConnectViews } from '../core/lending-steps.js';
import { loadPage, all, textOf, buttonsOf, buttonNamed } from '../test-support/fake-page.js';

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
const state = (keys, input = {}) => ({ endpointUrl: ADDRESS, keys, connect: keyConnectViews(keys, ADDRESS), setup: coreSetup(input) });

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

test('the status line draws core\'s words, and Set up goes to the first step still to do', async () => {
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
  assert.ok(text.includes('The key was put into WSL for you. In WSL, start Claude Code with <code>~/.local/bin/switchboard-lease</code> where you would type claude.'));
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
  // Once that computer has asked, the box stops waiting.
  const used = textOf(p.newAccessKeyBox({ id: 'k2', label: 'Another computer', scope: 'lan', wslDistros: [] }, state([{ ...farKey, lastUsedAt: 5 }])));
  assert.ok(!used.includes('Waiting for the first request'));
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
