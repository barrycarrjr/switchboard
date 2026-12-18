import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lendingSetup, LENDING_PLACES, connectLine, connectLineFor, keyConnectViews, KEY_IN_WSL, KEY_NOT_IN_WSL, KEY_WAITING, KEY_WHERE_UNKNOWN, KEY_FOR_ANOTHER, KEY_ALSO_IN_WSL, KEY_THIS_COMPUTER, KEY_THIS_COMPUTER_IN_WSL, WSL_KEY_UNKNOWN, WSL_FIRST, WSL_NOT_CHECKED, WSL_NONE, T3_NOT_READ } from '../core/lending-steps.js';
import { fileURLToPath } from 'node:url';
import { inspectLaneLeaseCredential, makeAccessKeyForWindow, provisionLocalAndWslClient } from '../core/gateway.js';
import { approvalFix, laneApproval } from '../core/lane-tokens.js';
import { addLane } from '../core/lane-admin.js';
import { putAccountsOnList } from '../core/switching-list.js';
import { chooseProvisionKey, classifyRemoteAddress, createGatewayKey, readWslKeyPut, recordGatewayKeyUse, recordWslKeyPut, revokeGatewayKey } from '../core/gateway-keys.js';
import { loadSettings, saveSettings } from '../core/settings.js';
import { forgetWslDistros, lendingReadings } from '../core/t3env-run.js';
import { withoutComments } from '../test-support/code-only.js';
import { tempDir } from '../test-support/tempdir.js';

/**
 * The setup box on Other places: five steps that tick from real state, one control each.
 * Everything here runs core's own function on settings shaped as loadSettings reads them,
 * so a state the plan names is checked without a window.
 */

const ME = { organizationUuid: 'org-1', accountUuid: 'acct-1' };
const main = { id: 'claude-main', provider: 'claude', label: 'Main', home: '' };
const work = { id: 'claude-work', provider: 'claude', label: 'Work', home: '' };
const codex = { id: 'codex-home', provider: 'codex', label: 'Home', home: '' };
const row = (id, accountId, extra = {}) => ({ id, accountId, harness: 'claude', provider: 'anthropic', billing: 'subscription', ...extra });
// An approval as the approve window stores it: alive, and stamped with who gave it.
const approval = (accountId, extra = {}) => ({ accountId, token: 'stored-value', mintedAt: 1, organizationUuid: ME.organizationUuid, accountUuid: ME.accountUuid, ...extra });
const key = (id, scope, extra = {}) => ({ id, label: id, token: 'stored-key', hint: 'sb-key-...', scope, createdAt: 1, ...extra });
const off = { supported: true, on: false, disabledByWindows: false };
const on = { supported: true, on: true, disabledByWindows: false };

function setup(input = {}) {
  return lendingSetup({ accounts: [main, codex], startWithWindows: off, identityOf: () => ME, ...input });
}
const stepOf = (view, id) => view.steps.find((s) => s.id === id);
const primaries = (view) => view.steps.filter((s) => s.action?.primary).map((s) => s.id);

test('a new person sees no step ticked, and Add Main is the one filled button', () => {
  const { places, views } = setup();
  assert.deepEqual(places.map((p) => p.label), ['WSL on this computer', 'T3 Code', 'Another computer']);
  const v = views.wsl;
  assert.equal(v.countText, '0 of 5 done');
  assert.deepEqual(v.steps.map((s) => s.title), [
    '1. Put the accounts to lend on the switching list',
    '2. Approve each Claude Code account',
    '3. Turn lending on',
    '4. Keep Switchboard running',
    '5. Connect WSL',
  ]);
  assert.ok(v.steps.every((s) => s.done === false));
  assert.equal(stepOf(v, 'list').note, 'Main (Claude Code) is not on the list yet. The list is also used for automatic switching and for switchboard run.');
  assert.deepEqual(stepOf(v, 'list').action, { kind: 'add-to-list', accountId: 'claude-main', accountLabel: 'Main', label: 'Add Main', primary: true });
  assert.deepEqual(stepOf(v, 'approve').action, { kind: 'approve', label: 'Approve', disabled: true, after: 'after step 1' });
  assert.equal(stepOf(v, 'approve').note, 'About once a year. Your browser asks you to approve (this makes a setup token).');
  assert.equal(stepOf(v, 'lending').action.label, 'Turn lending on');
  assert.notEqual(stepOf(v, 'lending').action.disabled, true, 'Turn lending on is never greyed out');
  assert.equal(stepOf(v, 'lending').note, 'Lending is off.');
  assert.deepEqual(stepOf(v, 'running').switch, { label: 'Start with Windows', on: false, disabled: false });
  assert.equal(stepOf(v, 'running').note, 'Lending stops when Switchboard is not running.');
  assert.equal(stepOf(v, 'connect').action.label, 'Make access key');
  assert.deepEqual(primaries(v), ['list']);
});

test('Codex accounts are never offered for lending, and with no Claude Code account step 1 sends to Accounts', () => {
  const v = setup({ accounts: [codex] }).views.wsl;
  const s = stepOf(v, 'list');
  assert.equal(s.done, false);
  assert.match(s.note, /^No Claude Code account is on Switchboard yet/);
  assert.deepEqual(s.action, { kind: 'open-tab', tab: 'accounts', label: 'Accounts', primary: true });
});

test('step 1 ticks once a Claude Code account is on the list, and still offers the next one', () => {
  const v = setup({ accounts: [main, work, codex], settings: { lanes: [row('lane-1', 'claude-main')] } }).views.wsl;
  const s = stepOf(v, 'list');
  assert.equal(s.done, true);
  assert.equal(s.note, 'Main is on the list. Work (Claude Code) is not on the list yet.');
  assert.equal(s.action.label, 'Add Work');
  assert.notEqual(s.action.primary, true, 'a ticked step never holds the filled button');
});

test('a row whose account is no longer on Switchboard counts for nothing', () => {
  const v = setup({ settings: { lanes: [row('lane-9', 'claude-gone')] } }).views.wsl;
  assert.equal(stepOf(v, 'list').done, false);
  assert.equal(stepOf(v, 'approve').action.disabled, true);
});

test('step 2 ticks only for an approval lending would use, and names what is wrong with the rest', () => {
  const lanes = [row('lane-1', 'claude-main')];
  const waiting = setup({ settings: { lanes } }).views.wsl;
  const s = stepOf(waiting, 'approve');
  assert.equal(s.done, false);
  assert.equal(s.note, 'About once a year. Your browser asks you to approve (this makes a setup token). Main is not approved yet.');
  assert.equal(s.help, 'A window opens and your browser asks you to approve. Copy the code it shows and paste it back into that window.');
  // assert.deepEqual(s.action, { kind: 'approve', laneId: 'lane-1', accountLabel: 'Main', label: 'Approve', primary: true });
  // The same Approve, window and question as the Switching list row for this account.
  assert.deepEqual(s.action, { kind: 'approve', laneId: 'lane-1', accountLabel: 'Main', ...approvalFix('lane-1', 'Main', false), primary: true });

  const good = stepOf(setup({ settings: { lanes, laneTokens: { 'lane-1': approval('claude-main') } } }).views.wsl, 'approve');
  assert.equal(good.done, true);
  assert.equal(good.note, 'Main is approved. An approval lasts about a year.');
  assert.equal(good.action, null);

  const other = stepOf(setup({ settings: { lanes, laneTokens: { 'lane-1': approval('claude-main') } }, identityOf: () => ({ organizationUuid: 'org-2' }) }).views.wsl, 'approve');
  assert.equal(other.done, false, 'an approval given under another sign-in does not count');
  assert.match(other.note, /The approval for Main no longer matches its sign-in\./);
  assert.equal(other.action.label, 'Approve again');

  const dead = stepOf(setup({ settings: { lanes, laneTokens: { 'lane-1': approval('claude-main', { dead: true }) } } }).views.wsl, 'approve');
  assert.match(dead.note, /The approval for Main was cancelled or has run out\./);
  assert.equal(dead.action.label, 'Approve again');
});

test('with several waiting, Approve starts with the first and the line says so', () => {
  const v = setup({ accounts: [main, work], settings: { lanes: [row('lane-1', 'claude-main'), row('lane-2', 'claude-work')] } }).views.wsl;
  const s = stepOf(v, 'approve');
  assert.match(s.note, /Main is not approved yet\. Work is not approved yet\. Approve starts with Main\.$/);
  assert.equal(s.action.laneId, 'lane-1');
});

test('a pay per use row needs no approval, so a list of only those ticks step 2', () => {
  const v = setup({ settings: { lanes: [row('lane-1', 'claude-main', { billing: 'metered' })] } }).views.wsl;
  const s = stepOf(v, 'approve');
  assert.equal(s.done, true);
  assert.equal(s.note, 'Pay per use rows need no approval.');
  assert.equal(stepOf(v, 'lending').warn, undefined, 'and lending is not warned about');
});

test('Turn lending on stays pressable with nothing approved, and warns instead', () => {
  const v = setup({ settings: { lanes: [row('lane-1', 'claude-main')] } }).views.wsl;
  const s = stepOf(v, 'lending');
  assert.equal(s.action.kind, 'lending');
  assert.notEqual(s.action.disabled, true);
  assert.equal(s.warn, 'No Claude Code account is approved yet, so WSL and other computers get nothing. You can still turn lending on: a pay per use row, or a place on this same computer, needs no approval.');
  const approved = stepOf(setup({ settings: { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') } } }).views.wsl, 'lending');
  assert.equal(approved.warn, undefined);
});

test('step 3 ticks only while lending answers with a Who may connect wide enough for the place', () => {
  const lanes = [row('lane-1', 'claude-main')];
  const wslOnly = (running, scope) => stepOf(setup({ running, settings: { lanes, gateway: { enabled: true, scope } } }).views.wsl, 'lending');
  assert.equal(wslOnly(true, 'localhost-wsl').done, true);
  assert.equal(wslOnly(true, 'localhost-wsl').note, 'Lending is on.');
  assert.equal(wslOnly(true, 'localhost-wsl').action.label, 'Turn lending off');
  assert.equal(wslOnly(false, 'localhost-wsl').done, false, 'set to on but not answering is not done');
  const narrow = wslOnly(true, 'localhost');
  assert.equal(narrow.done, false);
  assert.equal(narrow.note, 'Lending is on. WSL can connect only with This computer and WSL under Who may connect.');
  assert.equal(wslOnly(true, 'lan').done, true, 'a wider setting serves WSL too');
  assert.deepEqual(wslOnly(true, 'lan').choose.choices.map((c) => c.label), ['Only this computer', 'This computer and WSL', 'This computer, WSL and my network']);
  assert.equal(wslOnly(true, 'lan').choose.value, 'lan');
});

test('another computer needs my network and the firewall, and Switchboard only asks to widen it', () => {
  const settings = { lanes: [row('lane-1', 'claude-main')], gateway: { scope: 'localhost-wsl' } };
  const before = JSON.stringify(settings);
  const s = stepOf(setup({ settings }).views.another, 'lending');
  assert.equal(s.done, false);
  assert.equal(s.note, 'Lending is off. Another computer can connect only with This computer, WSL and my network under Who may connect. Windows Firewall must also allow Switchboard, or that computer cannot reach it.');
  assert.equal(s.action.label, 'Turn lending on');
  assert.equal(s.action.widen.to, 'lan');
  assert.match(s.action.widen.ask, /Change it to that now\? Windows Firewall must also allow Switchboard\. If you say no, lending is turned on as it is\.$/);
  assert.equal(JSON.stringify(settings), before, 'deciding the steps changes nothing');
  const open = stepOf(setup({ running: true, settings: { ...settings, gateway: { enabled: true, scope: 'lan' } } }).views.another, 'lending');
  assert.equal(open.done, true);
  assert.equal(open.action.widen, null);
  assert.equal(stepOf(setup({ settings }).views.wsl, 'lending').action.widen, null, 'WSL fits This computer and WSL, so nothing is asked');
});

test('step 4 follows the start-up reading, unknown included', () => {
  assert.equal(stepOf(setup({ startWithWindows: on }).views.wsl, 'running').done, true);
  assert.equal(stepOf(setup({ startWithWindows: on }).views.wsl, 'running').switch.on, true);
  const unknown = stepOf(setup({ startWithWindows: { supported: true, on: null } }).views.wsl, 'running');
  assert.equal(unknown.done, false);
  assert.equal(unknown.note, 'Lending stops when Switchboard is not running. Switchboard could not read whether it starts with Windows.');
  assert.equal(stepOf(setup({ startWithWindows: { supported: false, on: null } }).views.wsl, 'running').switch.disabled, true);
});

// Each key carries its own value here, as stored keys do.
const wslKey = (id, scope = 'localhost-wsl', extra = {}) => key(id, scope, { token: `stored-${id}`, ...extra });

// The record saveWslKeyPut keeps of the last key Switchboard put into WSL.
const put = (keyId, distros = ['Ubuntu']) => ({ keyId, distros, at: 5 });

test('step 5 for WSL ticks only while the key Switchboard last put into WSL is still there, lets WSL in and a distro took it', () => {
  const v = (gatewayKeys, wslKeyPut, input = {}) => stepOf(setup({ settings: { gatewayKeys, wslKeyPut }, wslDistros: ['Ubuntu'], ...input }).views.wsl, 'connect');
  const make = { kind: 'make-key', label: 'Make access key', keyLabel: 'WSL on this computer', keyScope: 'localhost-wsl' };
  const how = 'Make access key puts a new key into WSL for you; then in WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.';
  const ok = v({ wsl: wslKey('wsl', 'localhost-wsl', { label: 'WSL Ubuntu' }) }, put('wsl', ['Ubuntu', 'Debian']), { wslDistros: ['Ubuntu', 'Debian'] });
  assert.equal(ok.done, true);
  assert.equal(ok.note, 'Switchboard put the access key WSL Ubuntu into WSL (Ubuntu and Debian). In WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.');
  assert.equal(ok.action, null);
  // A key for another computer lets WSL in too, and a stored key with no valid Who may connect is checked as This computer and WSL.
  assert.equal(v({ far: wslKey('far', 'lan') }, put('far')).done, true);
  assert.equal(v({ odd: wslKey('odd', 'nonsense') }, put('odd')).done, true);
  // Where requests came from is not read: no use at all still ticks, and a use from WSL on another key does not.
  assert.equal(v({ wsl: wslKey('wsl', 'localhost-wsl', { lastUsedAt: 9, lastUsedFrom: { localhost: 9 } }) }, put('wsl')).done, true);
  const other = v({ old: wslKey('old', 'localhost-wsl', { lastUsedAt: 9, lastUsedFrom: { wsl: 9 } }), here: wslKey('here', 'localhost') }, put('here'));
  assert.equal(other.done, false, 'an older key WSL borrowed with says nothing once another key was put there');
  // Each way the recorded key stops working says what happened, with Make access key.
  const cases = [
    [{}, put('gone'), 'The access key Switchboard last put into WSL has been cancelled, so WSL is refused with it.'],
    [{}, put(null), 'The access key Switchboard last put into WSL has been cancelled, so WSL is refused with it.'],
    [{ x: wslKey('x', 'localhost-wsl', { unreadable: true }) }, put('x'), 'The access key Switchboard last put into WSL, x, cannot be read on this computer.'],
    [{ here: wslKey('here', 'localhost', { label: 'Tool here' }) }, put('here'), 'The access key Switchboard last put into WSL, Tool here, was made with Only this computer: it is meant for this computer only, so WSL may be refused with it.'],
    [{ wsl: wslKey('wsl') }, put('wsl', []), 'No WSL distro took the access key Switchboard last put in, wsl.'],
  ];
  for (const [keys, rec, why] of cases) {
    const step = v(keys, rec);
    assert.equal(step.done, false, why);
    assert.equal(step.note, `${why} ${how}`);
    assert.deepEqual(step.action, make);
  }
  assert.doesNotMatch(JSON.stringify(cases.map(([k, r]) => v(k, r).note)), /Waiting for the first request/);
  // A key for Only this computer: what the key is for, and WSL only maybe refused (WSL 1 and
  // mirrored networking reach Switchboard from this computer's own address).
  assert.doesNotMatch(v({ here: wslKey('here', 'localhost', { label: 'Tool here' }) }, put('here')).note, /WSL is refused/);
});

test('step 5 for WSL counts only the distros that took the key and are still on this computer, and claims neither way when the list was not read', () => {
  const v = (wslDistros, distros = ['Ubuntu', 'Debian']) => stepOf(setup({ settings: { gatewayKeys: { wsl: wslKey('wsl', 'localhost-wsl', { label: 'WSL key' }) }, wslKeyPut: put('wsl', distros) }, wslDistros }).views.wsl, 'connect');
  const start = 'In WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.';
  // One of the two was removed since: only the one still there is named.
  const one = v(['Debian', 'Ubuntu-24.04']);
  assert.equal(one.done, true);
  assert.equal(one.note, `Switchboard put the access key WSL key into WSL (Debian). ${start}`);
  // WSL's names are not case-sensitive, so a listing in other letters is the same distro.
  assert.equal(v(['ubuntu']).note, `Switchboard put the access key WSL key into WSL (Ubuntu). ${start}`);
  // None that took it is there now: not ticked, it says so, and Make access key puts a key into the ones there.
  const gone = v(['Ubuntu-24.04'], ['Ubuntu']);
  assert.equal(gone.done, false);
  assert.equal(gone.note, 'No WSL distro that took the access key Switchboard last put in, WSL key (Ubuntu), is on this computer now. Make access key puts a new key into WSL for you; then in WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.');
  assert.equal(gone.action.kind, 'make-key');
  // The list could not be read: the record stands as it is, and the line says the list was not checked rather than that the distros are there or gone.
  const unread = v(null);
  assert.equal(unread.done, true);
  assert.equal(unread.note, `${WSL_NOT_CHECKED} Switchboard put the access key WSL key into WSL (Ubuntu and Debian). ${start}`);
  assert.doesNotMatch(unread.note, /is on this computer now/);
});

test('with no record of a key put into WSL, step 5 says Switchboard cannot tell which key WSL holds, and offers to put one there', () => {
  const v = (gatewayKeys, input = {}) => stepOf(setup({ settings: { gatewayKeys }, wslDistros: ['Ubuntu'], ...input }).views.wsl, 'connect');
  // Someone upgrading whose WSL already borrows: their keys are there, the record is not.
  const old = v({
    far: wslKey('far', 'lan', { label: 'Build server', createdAt: 3 }),
    a: wslKey('a', 'localhost-wsl', { label: 'WSL old', createdAt: 1, lastUsedAt: 9, lastUsedFrom: { wsl: 9 } }),
    b: wslKey('b', 'localhost-wsl', { label: 'WSL new', createdAt: 2 }),
    t3: wslKey('t3', 'localhost-wsl', { createdAt: 4, purpose: 't3-environment' }),
  });
  assert.equal(old.done, false, 'a borrow from WSL does not tick it any more');
  assert.equal(WSL_KEY_UNKNOWN, 'Switchboard cannot tell which access key WSL holds.');
  assert.equal(old.note, `${WSL_KEY_UNKNOWN} Put a key into WSL puts the access key WSL new there for you; then in WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.`);
  assert.deepEqual(old.action, { kind: 'put-key', keyId: 'b', keyLabel: 'WSL new', label: 'Put a key into WSL' });
  // With only a key for another computer, that one is offered; with no key at all that lets WSL in, the first line is the plain one.
  assert.equal(v({ far: wslKey('far', 'lan') }).action.keyId, 'far');
  // A key T3 Code's setup made is never offered, but an earlier T3 Code setup may have put it into WSL
  // with no record: the step says it cannot tell which key WSL holds, never the first-time line.
  for (const keys of [{ t3: wslKey('t3', 'localhost-wsl', { label: 'T3 Ubuntu', purpose: 't3-environment' }) }, { t3: wslKey('t3', 'lan', { label: 'T3 worker', purpose: 't3-environment' }) }]) {
    const step = v(keys);
    assert.equal(step.done, false);
    assert.equal(step.note, `${WSL_KEY_UNKNOWN} Make access key puts a new key into WSL for you; then in WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.`);
    assert.deepEqual([step.action.kind, step.action.label], ['make-key', 'Make access key']);
  }
  assert.equal(v({ t3: wslKey('t3', 'localhost-wsl', { purpose: 't3-environment' }) }, { wslDistros: null }).note.startsWith(`${WSL_NOT_CHECKED} ${WSL_KEY_UNKNOWN} `), true);
  for (const keys of [{}, { here: wslKey('here', 'localhost') }, { t3: wslKey('t3', 'localhost', { purpose: 't3-environment' }) }, { t3: wslKey('t3', 'localhost-wsl', { purpose: 't3-environment', unreadable: true }) }]) {
    const step = v(keys);
    assert.equal(step.done, false);
    assert.equal(step.note, WSL_FIRST);
    assert.equal(WSL_FIRST, 'Make a key and Switchboard puts it into WSL for you. Then start Claude Code there with ~/.local/bin/switchboard-lease');
    assert.equal(step.action.label, 'Make access key');
  }
  // The filled button is the one step 5 offers when it is the next step.
  const ready = { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') }, gateway: { enabled: true, scope: 'localhost-wsl' }, gatewayKeys: { b: wslKey('b') } };
  const view = setup({ running: true, startWithWindows: on, settings: ready, wslDistros: ['Ubuntu'] }).views.wsl;
  assert.equal(view.next, 'connect');
  assert.equal(stepOf(view, 'connect').action.primary, true);
});

test('step 5 for WSL says no WSL only when wsl.exe said so, and that it could not check when the list was not read', () => {
  const v = (wslDistros, settings = {}) => stepOf(setup({ settings, wslDistros }).views.wsl, 'connect');
  const none = v([]);
  assert.equal(none.done, false);
  assert.equal(none.note, WSL_NONE);
  assert.equal(WSL_NONE, 'No WSL was found on this computer. Install WSL first; then Make access key puts the key into it.');
  assert.equal(none.action.kind, 'make-key');
  const unread = v(null);
  assert.equal(unread.done, false);
  assert.equal(unread.note, `${WSL_NOT_CHECKED} ${WSL_FIRST}`);
  assert.doesNotMatch(unread.note, /No WSL was found/);
  // A record of a key WSL took decides while the list could not be read; wsl.exe saying there is no WSL does not tick it.
  const took = { gatewayKeys: { wsl: wslKey('wsl') }, wslKeyPut: put('wsl') };
  assert.equal(v(null, took).done, true);
  assert.equal(v(['Ubuntu'], took).done, true);
  assert.equal(v([], took).done, false);
});

test('a settings file from before the record loads with none, and a record that is not shaped as written counts as none', () => {
  assert.equal(readWslKeyPut({}), null);
  assert.equal(readWslKeyPut({ wslKeyPut: 'x' }), null);
  assert.equal(readWslKeyPut({ wslKeyPut: { keyId: 'a' } }), null);
  assert.deepEqual(readWslKeyPut({ wslKeyPut: { keyId: 7, distros: ['Ubuntu', 3, ''], at: 'x' } }), { keyId: null, distros: ['Ubuntu'], at: 0 });
  const file = path.join(tempDir('sb-lending-steps-'), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ gatewayKeys: {} }));
  assert.equal(readWslKeyPut(loadSettings(file)), null, 'an older file still loads');
  saveSettings(recordWslKeyPut(loadSettings(file), 'sb-key-x', ['Ubuntu'], 12), file);
  assert.deepEqual(readWslKeyPut(loadSettings(file)), { keyId: null, distros: ['Ubuntu'], at: 12 }, 'kept with the rest of the settings');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sb-key-x'), 'the key itself is never kept in the record');
});

/**
 * A fake wsl.exe with one distro, Ubuntu, that keeps the key it is given (or refuses the key
 * file when `refuse` is set), for running the real provisioning.
 */
function fakeWsl({ refuse = false } = {}) {
  const held = { key: null };
  const spawnImpl = (_file, args) => {
    const input = [];
    const handlers = {};
    const outs = [];
    return {
      stdin: {
        write: (c) => input.push(Buffer.from(c)),
        end: () => setImmediate(() => {
          const script = String(args[args.length - 1]);
          if (args.includes('--list')) {
            for (const fn of outs) fn(Buffer.from('Ubuntu\r\n', 'utf16le'));
            return handlers.close?.(0);
          }
          if (script.includes('client-key') && !script.includes('switchboard-lease')) {
            if (refuse) return handlers.close?.(1);
            held.key = Buffer.concat(input).toString('utf8').trim();
          }
          return handlers.close?.(0);
        }),
      },
      stdout: { on: (ev, fn) => { if (ev === 'data') outs.push(fn); } },
      stderr: { on: () => {} },
      on: (ev, fn) => { handlers[ev] = fn; },
      kill: () => {},
    };
  };
  return { spawnImpl, held };
}

test('a key made or put after WSL works replaces the record, so step 5 follows what WSL now holds, from the window and the command line alike', async () => {
  const home = tempDir('sb-lending-steps-');
  let store = {};
  const wsl = fakeWsl();
  const provision = (opts, extra = {}) => provisionLocalAndWslClient({ ...opts, homeDir: home, platform: 'win32', spawnImpl: wsl.spawnImpl, getSettings: () => store, setSettings: (s) => { store = s; }, now: () => 7, ...extra });
  const step = () => stepOf(setup({ settings: store, wslDistros: ['Ubuntu'] }).views.wsl, 'connect');
  const make = (label, scope) => makeAccessKeyForWindow(store, { label, scope }, { save: (s) => { store = s; }, provision });
  // The window's Make access key for WSL: WSL took it, and step 5 is ticked.
  const first = await make('WSL on this computer', 'localhost-wsl');
  assert.deepEqual(store.wslKeyPut, { keyId: first.key.id, distros: ['Ubuntu'], at: 7 });
  assert.equal(step().done, true);
  // (a) A key made with Only this computer goes into WSL too, in its place: step 5 is no longer ticked.
  const here = await make('Tool here', 'localhost');
  assert.equal(wsl.held.key, store.gatewayKeys[here.key.id].token, 'WSL now holds the key for this computer only');
  assert.equal(step().done, false);
  assert.match(step().note, /^The access key Switchboard last put into WSL, Tool here, was made with Only this computer/);
  // Put this key into WSL again on the WSL key (what sb:gatewayInstallClient does) ticks it again.
  await provision({ token: store.gatewayKeys[first.key.id].token });
  assert.equal(step().done, true);
  // (b) A key for another computer, put into WSL when it was made, then cancelled: WSL holds a cancelled key.
  const far = await make('Build server', 'lan');
  assert.equal(step().done, true, 'WSL may use a key for another computer');
  store = revokeGatewayKey(store, far.key.id);
  assert.equal(step().done, false);
  assert.match(step().note, /has been cancelled, so WSL is refused with it/);
  // switchboard gateway provision-client picks a key and puts it in place the same way.
  const chosen = chooseProvisionKey(store, { scope: 'localhost-wsl' });
  store = chosen.settings;
  await provision({ token: chosen.secret });
  assert.equal(step().done, true);
  // (c) A put no distro took replaces the record too.
  await provision({ token: chosen.secret }, { spawnImpl: fakeWsl({ refuse: true }).spawnImpl });
  assert.deepEqual(store.wslKeyPut.distros, []);
  assert.equal(step().done, false);
  assert.match(step().note, /^No WSL distro took the access key Switchboard last put in/);
  // A settings file that cannot be written costs only the record, never the key put in place.
  const failed = await provision({ token: chosen.secret }, { setSettings: () => { throw new Error('locked'); } });
  assert.equal(failed.ok, true);
  assert.equal(failed.wslRecorded, false);
  assert.deepEqual(failed.wslDistros, ['Ubuntu']);
  // Off Windows nothing is recorded.
  const before = store;
  await provision({ token: chosen.secret }, { platform: 'linux' });
  assert.equal(store, before);
});

test('step 5 for another computer ticks only once a request with its key came from my network', () => {
  const v = (gatewayKeys) => stepOf(setup({ settings: { gatewayKeys } }).views.another, 'connect');
  assert.equal(v({}).title, '5. Connect another computer');
  assert.equal(v({}).action.keyScope, 'lan');
  assert.equal(v({ wsl: key('wsl', 'localhost-wsl') }).done, false, 'a WSL key does not reach another computer');
  const made = v({ far: key('Build server', 'lan') });
  assert.equal(made.done, false);
  // Copy hands the whole line to the clipboard; until that computer asks, the step waits.
  assert.deepEqual(made.action, { kind: 'copy-line', keyId: 'Build server', keyLabel: 'Build server', label: 'Copy' });
  assert.equal(made.note, `Access key made: Build server. ${KEY_FOR_ANOTHER} ${KEY_WAITING}`);
  // Switchboard puts the same key into WSL, so a use from there says nothing about that computer.
  const fromWsl = v({ far: key('Build server', 'lan', { lastUsedAt: 5, lastUsedFrom: { wsl: 5, localhost: 4 } }) });
  assert.equal(fromWsl.done, false);
  assert.ok(fromWsl.note.endsWith(KEY_WAITING), fromWsl.note);
  assert.equal(v({ far: key('Build server', 'lan', { lastUsedAt: 5, lastUsedFrom: { lan: 5 } }) }).done, true);
  assert.equal(v({ far: key('Build server', 'lan', { lastUsedAt: 5, lastUsedFrom: { lan: 5 } }) }).note, 'That computer has borrowed with the access key Build server.');
  // A record from before Switchboard kept where: it says what it does not know.
  const old = v({ far: key('Build server', 'lan', { lastUsedAt: 5 }) });
  assert.equal(old.done, false);
  assert.ok(old.note.endsWith(KEY_WHERE_UNKNOWN), old.note);
});

test('a use of the key for another computer is kept under the place it came from, as lending records it', () => {
  // The key step 5 makes for another computer, then a borrow from a WSL address, as the server
  // records it (recordGatewayKeyUse with the address classified).
  let settings = createGatewayKey({}, { label: 'Another computer', scope: 'lan', now: 1 }).settings;
  const id = Object.keys(settings.gatewayKeys)[0];
  settings = recordGatewayKeyUse(settings, id, { from: classifyRemoteAddress('172.24.208.5'), now: 10 });
  const far = (s) => stepOf(setup({ settings: s }).views.another, 'connect');
  assert.equal(far(settings).done, false, 'a borrow from WSL does not tick it');
  const keys = Object.values(settings.gatewayKeys).map((e) => ({ ...e, token: undefined }));
  assert.equal(keyConnectViews(keys, 'x', settings)[id].waiting, KEY_WAITING, 'and the box still waits');
  settings = recordGatewayKeyUse(settings, id, { from: classifyRemoteAddress('192.168.1.20'), now: 20 });
  assert.deepEqual(settings.gatewayKeys[id].lastUsedFrom, { wsl: 10, lan: 20 });
  assert.equal(far(settings).done, true, 'a borrow from my network does');
  assert.equal(keyConnectViews(keys, 'x', settings)[id].waiting, null);
  // A use with no address known keeps what was recorded.
  assert.deepEqual(recordGatewayKeyUse(settings, id, { now: 30 }).gatewayKeys[id].lastUsedFrom, { wsl: 10, lan: 20 });
});

test('while lending is on but Who may connect shuts the place out, the next step asks to widen it, never Turn lending off', () => {
  const ready = { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') } };
  const lending = (place, scope) => setup({ running: true, startWithWindows: on, settings: { ...ready, gateway: { enabled: true, scope } } }).views[place];
  const far = lending('another', 'localhost-wsl');
  const s = stepOf(far, 'lending');
  assert.equal(s.done, false);
  assert.deepEqual(s.action, {
    kind: 'widen',
    to: 'lan',
    toLabel: 'This computer, WSL and my network',
    ask: 'Another computer can connect only with This computer, WSL and my network under Who may connect. Change it to that now? Windows Firewall must also allow Switchboard.',
    label: 'Let my network connect',
    primary: true,
  });
  assert.equal(far.next, 'lending');
  const wsl = stepOf(lending('wsl', 'localhost'), 'lending');
  assert.deepEqual([wsl.action.kind, wsl.action.to, wsl.action.label, wsl.action.primary], ['widen', 'localhost-wsl', 'Let WSL connect', true]);
  assert.equal(wsl.action.ask, 'WSL can connect only with This computer and WSL under Who may connect. Change it to that now?');
  // In no state is Turn lending off the filled button.
  for (const running of [true, false]) {
    for (const scope of ['localhost', 'localhost-wsl', 'lan']) {
      for (const place of ['wsl', 't3', 'another']) {
        const v = setup({ running, settings: { ...ready, gateway: { enabled: running, scope } } }).views[place];
        const off = v.steps.filter((x) => x.action?.kind === 'lending' && x.action.on === false && x.action.primary);
        assert.deepEqual(off, [], `${place}, ${scope}, running ${running}`);
      }
    }
  }
});

test('for T3 Code, its own Set up is the next step while lending is off and T3 Code is not set up, because it turns lending on', () => {
  const ready = { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') } };
  const v = setup({ startWithWindows: on, settings: ready }).views.t3;
  assert.equal(stepOf(v, 'lending').done, false, 'step 3 is still not ticked');
  assert.equal(stepOf(v, 'lending').action.primary, undefined, 'but Turn lending on is not the filled button');
  assert.equal(v.next, 'connect');
  assert.deepEqual(primaries(v), ['connect']);
  assert.equal(stepOf(v, 'connect').action.label, 'Set up');
  // Before steps 1 and 2 they come first, and the Start with Windows switch is its own step.
  assert.deepEqual(primaries(setup().views.t3), ['list']);
  assert.equal(setup({ settings: ready }).views.t3.next, 'running');
  // For WSL, Turn lending on stays the next step.
  assert.deepEqual(primaries(setup({ startWithWindows: on, settings: ready }).views.wsl), ['lending']);
});

test('step 5 for T3 Code goes to its own Set up and ticks once an environment works', () => {
  const v = (t3Environments) => stepOf(setup({ t3Environments }).views.t3, 'connect');
  assert.equal(v([]).title, '5. Connect T3 Code');
  assert.deepEqual(v([]).action, { kind: 't3-setup', label: 'Set up' });
  assert.equal(v([{ id: 'wsl:Ubuntu', state: 'failed' }]).done, false);
  assert.match(v([{ id: 'wsl:Ubuntu', state: 'failed' }]).note, /wsl:Ubuntu needs Set up again under Connect T3 Code\./);
  assert.equal(v([{ id: 'wsl:Ubuntu', state: 'ok' }]).done, true);
  assert.equal(stepOf(setup().views.t3, 'lending').note, 'Lending is off. Set up in step 5 turns it on for you.');
});

test('a T3 Code reading that failed is said as not read, never as no environment', () => {
  const out = setup({ t3Environments: null });
  const step = stepOf(out.views.t3, 'connect');
  assert.equal(step.done, false);
  assert.equal(step.note, T3_NOT_READ);
  assert.equal(T3_NOT_READ, 'Switchboard could not read the T3 Code environments just now.');
  assert.deepEqual(step.action, { kind: 't3-setup', label: 'Set up' });
  assert.equal(out.cards.t3, T3_NOT_READ);
  // A reading of none is still none.
  assert.equal(setup({ t3Environments: [] }).cards.t3, 'No T3 Code environment set up yet.');
});

test('the readings behind the setup box hand a failure on as null, never as none, and the main process takes them from there', async () => {
  const wsl = (read) => ({ platform: 'win32', read, now: 1, maxAgeMs: 0 });
  forgetWslDistros();
  const failed = await lendingReadings({ readT3: () => { throw new Error('unreadable'); }, wsl: wsl(async () => null) });
  assert.deepEqual(failed, { t3Environments: null, wslDistros: null }, 'a wsl.exe that could not be asked is not "no WSL"');
  forgetWslDistros();
  assert.equal((await lendingReadings({ readT3: () => [], wsl: wsl(async () => { throw new Error('no'); }) })).wslDistros, null);
  forgetWslDistros();
  assert.deepEqual(await lendingReadings({ readT3: () => [{ id: 'local', state: 'ok' }], wsl: wsl(async () => []) }), { t3Environments: [{ id: 'local', state: 'ok' }], wslDistros: [] });
  forgetWslDistros();
  // What the steps then say for each failure.
  const out = setup(failed);
  assert.equal(stepOf(out.views.t3, 'connect').note, T3_NOT_READ);
  assert.ok(stepOf(out.views.wsl, 'connect').note.startsWith(WSL_NOT_CHECKED));
  // sb:gatewayState takes both readings from lendingReadings and reads neither itself.
  const mainJs = withoutComments(fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8'));
  const handler = mainJs.slice(mainJs.indexOf("ipcMain.handle('sb:gatewayState'"), mainJs.indexOf("ipcMain.handle('sb:gatewayCopyConnectLine'"));
  assert.ok(handler.includes('const { t3Environments, wslDistros } = await lendingReadings();'), 'the handler uses core\'s readings');
  for (const own of ['currentT3Status(', 'wslDistrosCached(', 'wslDistrosRead(', 'listWslDistros(']) assert.ok(!handler.includes(own), `the handler does not read ${own} itself`);
  assert.ok(handler.includes('t3Environments,') && handler.includes('wslDistros,'), 'and hands both to lendingSetup');
});

test('with T3 Code already set up and lending off, Turn lending on is the filled next step and step 3 points at no Set up', () => {
  const ready = { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') } };
  const v = setup({ startWithWindows: on, settings: ready, t3Environments: [{ id: 'wsl:Ubuntu', state: 'ok' }] }).views.t3;
  assert.equal(stepOf(v, 'connect').done, true);
  assert.equal(stepOf(v, 'connect').action, null);
  assert.equal(v.countText, '4 of 5 done');
  assert.equal(v.next, 'lending');
  assert.deepEqual(primaries(v), ['lending']);
  assert.equal(stepOf(v, 'lending').action.label, 'Turn lending on');
  assert.equal(stepOf(v, 'lending').note, 'Lending is off.');
  // An environment that needs Set up again still offers step 5's Set up, so step 3 still points at it.
  const broken = setup({ startWithWindows: on, settings: ready, t3Environments: [{ id: 'wsl:Ubuntu', state: 'failed' }] }).views.t3;
  assert.equal(broken.next, 'connect');
  assert.equal(stepOf(broken, 'lending').note, 'Lending is off. Set up in step 5 turns it on for you.');
});

test('everything done counts five of five and leaves no filled button', () => {
  const v = setup({
    running: true,
    startWithWindows: on,
    settings: { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') }, gateway: { enabled: true, scope: 'localhost-wsl' }, gatewayKeys: { wsl: key('WSL', 'localhost-wsl') }, wslKeyPut: { keyId: 'wsl', distros: ['Ubuntu'], at: 1 } },
    wslDistros: ['Ubuntu'],
  }).views.wsl;
  assert.equal(v.countText, '5 of 5 done');
  assert.deepEqual(primaries(v), []);
});

test('when the next step is the Start with Windows switch, no button is filled', () => {
  const v = setup({ running: true, settings: { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') }, gateway: { enabled: true, scope: 'localhost-wsl' } } }).views.wsl;
  assert.equal(v.countText, '3 of 5 done');
  assert.deepEqual(primaries(v), []);
});

test('every place has its own five steps, worked out at once', () => {
  const { views } = setup();
  assert.deepEqual(Object.keys(views), LENDING_PLACES.map((p) => p.id));
  for (const v of Object.values(views)) assert.equal(v.steps.length, 5);
});

test('step 1 is ticked by the Switching list\'s Put my accounts on the list, and its Add makes the row that button makes', () => {
  const accounts = [main, work, codex];
  const { settings } = putAccountsOnList({}, { accounts, now: 1000 });
  const listed = stepOf(setup({ accounts, settings }).views.wsl, 'list');
  assert.equal(listed.done, true);
  assert.equal(listed.action, null, 'nothing is left to add');
  // Add Main sends this to sb:addLane, which hands it to addLane as the button's core function does.
  const fresh = stepOf(setup({ accounts }).views.wsl, 'list').action;
  assert.equal(fresh.accountId, 'claude-main');
  const ours = addLane({}, { accountId: fresh.accountId, billing: 'subscription' }, accounts, 1000).settings.lanes;
  assert.deepEqual(ours, putAccountsOnList({}, { accounts: [main], now: 1000 }).settings.lanes);
});

// Step 2's line for each word laneApproval can give a row that does not count yet.
const WAITING_LINE = { none: /is not approved yet\./, mismatch: /no longer matches its sign-in\./, dead: /was cancelled or has run out\./, unreadable: /cannot be read on this computer\./ };

test('step 2 judges an approval by laneApproval, the Switching list\'s rule, which agrees with what lending would hand out, for every state', () => {
  // A real folder with a sign-in, read by lending's own credential check.
  const home = tempDir('sb-lending-steps-');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: ME }));
  const account = { ...main, home };
  const lane = row('lane-1', 'claude-main');
  const cases = {
    none: {},
    approved: { 'lane-1': approval('claude-main') },
    mismatch: { 'lane-1': approval('claude-main', { organizationUuid: 'org-2' }) },
    unstamped: { 'lane-1': approval('claude-main', { organizationUuid: undefined }) },
    dead: { 'lane-1': approval('claude-main', { dead: true }) },
    unreadable: { 'lane-1': { accountId: 'claude-main', unreadable: true } },
  };
  for (const [name, laneTokens] of Object.entries(cases)) {
    const settings = { lanes: [lane], laneTokens };
    const lent = inspectLaneLeaseCredential(lane, account, settings).ready;
    // The Switching list rows and Health word an approval from laneApproval.
    const state = laneApproval(settings, 'lane-1', ME);
    assert.equal(state === 'approved', lent, `${name}: the Switching list's rule and lending agree`);
    const step = stepOf(lendingSetup({ settings, accounts: [account], startWithWindows: off }).views.wsl, 'approve');
    assert.equal(step.done, lent, `${name}: step 2 reads the folder the way lending does`);
    // Not only the tick: the line for a row that still waits is the one for laneApproval's word.
    if (state !== 'approved') assert.match(step.note, WAITING_LINE[state], `${name}: step 2 follows laneApproval`);
  }
});

// ---- The status line and the folded cards under the setup box, and the line for another computer.

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Lending's own reading of what it would lend first, shaped as resolveGatewayRoutes makes it.
const route = (primary, extra = {}) => ({ vendor: 'claude', label: 'Claude Code', primary, standbyCount: 0, needsSetupTokenLanes: [], ...extra });

test('the status line is never ready while no row is on the switching list', () => {
  const fresh = setup().status;
  assert.deepEqual(fresh, { ready: false, title: 'Claude Code: not ready to lend.', note: '0 of 1 accounts on the switching list.', action: { kind: 'next-step', label: 'Set up' } });
  // Even with lending on and lending's reading naming the account new terminals use.
  const claimed = setup({ running: true, route: route({ accountLabel: 'Main', laneId: null, signedIn: true, tokenStatus: 'no-lane' }) }).status;
  assert.equal(claimed.ready, false);
  assert.equal(claimed.note, '0 of 1 accounts on the switching list.');
  assert.equal(setup({ accounts: [main, work] }).status.note, '0 of 2 accounts on the switching list.');
  const none = setup({ accounts: [codex] }).status;
  assert.equal(none.ready, false);
  assert.equal(none.note, 'No Claude Code account is on Switchboard yet.');
});

test('the status line waits for an approval, then for lending, and only then says ready', () => {
  const lanes = [row('lane-1', 'claude-main')];
  const waits = setup({ settings: { lanes }, running: true }).status;
  assert.deepEqual([waits.ready, waits.note, waits.action.label], [false, '1 account needs approval.', 'Set up']);
  const two = setup({ accounts: [main, work], settings: { lanes: [...lanes, row('lane-2', 'claude-work')] }, running: true }).status;
  assert.equal(two.note, '2 accounts need approval.');
  const approved = { lanes, laneTokens: { 'lane-1': approval('claude-main') } };
  const off = setup({ settings: approved }).status;
  assert.deepEqual([off.ready, off.note], [false, 'Lending is off.']);
  const on = setup({ settings: approved, running: true }).status;
  assert.deepEqual(on, { ready: true, title: 'Claude Code: ready to lend.', note: '1 of 1 accounts on the switching list can be lent.', action: { kind: 'open-tab', tab: 'lanes', label: 'Switching list' } });
  // A pay per use row needs no approval, so it can be lent as it is.
  const paid = setup({ settings: { lanes: [row('lane-1', 'claude-main', { billing: 'metered' })] }, running: true }).status;
  assert.equal(paid.ready, true);
});

test('when lending has read what it would lend, that reading decides too', () => {
  const settings = { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') } };
  const out = setup({ settings, running: true, route: route({ accountLabel: 'Main', laneId: 'lane-1', leaseable: false, signedIn: false }) }).status;
  assert.deepEqual([out.ready, out.note, out.action.label], [false, 'No account on the switching list can be lent right now. Main is signed out.', 'Switching list']);
  const ready = setup({ settings, running: true, route: route({ accountLabel: 'Main', laneId: 'lane-1', leaseable: true, sessionPct: 12 }, { standbyCount: 2 }) }).status;
  assert.deepEqual([ready.ready, ready.note], [true, 'Main is lent first (12% of the five-hour limit). 2 more ready on the switching list.']);
  // Ready, but Who may connect lets in only this computer: the line says so.
  const narrow = setup({ settings: { ...settings, gateway: { scope: 'localhost' } }, running: true }).status;
  assert.equal(narrow.note, '1 of 1 accounts on the switching list can be lent. Who may connect lets in only this computer.');
});

test('who a folder is signed in as is read once per account, however many places ask', () => {
  let reads = 0;
  // lendingSetup({ accounts: [main], settings: { lanes: [row('lane-1', 'claude-main')] }, startWithWindows: off, identityOf: () => { reads += 1; return ME; } });
  lendingSetup({ accounts: [main], settings: { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') } }, startWithWindows: off, identityOf: () => { reads += 1; return ME; } });
  assert.equal(reads, 1);
  // laneApproval asks who the folder is signed in as only when an approval is stored and alive.
  reads = 0;
  lendingSetup({ accounts: [main], settings: { lanes: [row('lane-1', 'claude-main')] }, startWithWindows: off, identityOf: () => { reads += 1; return ME; } });
  assert.equal(reads, 0);
});

test('each folded card says what its own reading holds', () => {
  assert.deepEqual(setup().cards, { t3: 'No T3 Code environment set up yet.', keys: 'No keys yet.', activity: 'Nothing yet.' });
  const busy = setup({
    t3Environments: [{ id: 'wsl:Ubuntu', state: 'ok' }, { id: 'ssh:build', state: 'stale' }],
    settings: { gatewayKeys: { a: key('a', 'localhost-wsl', { lastUsedAt: 5 }), b: key('b', 'lan') } },
    events: [{ status: 200 }, { status: 401 }, { status: 200 }],
  }).cards;
  assert.deepEqual(busy, { t3: 'Ready in wsl:Ubuntu. ssh:build needs Set up again.', keys: '2 keys, 1 used so far.', activity: '3 requests since Switchboard started, 1 refused.' });
  const one = setup({ settings: { gatewayKeys: { a: key('a', 'lan') } }, events: Array.from({ length: 50 }, () => ({ status: 200 })) }).cards;
  assert.deepEqual([one.keys, one.activity], ['1 key, not used yet.', 'The last 50 requests.']);
});

test('an environment where T3 Code still needs a sign-in says so on the fold line and in step 5, as its row does', () => {
  const t3Environments = [{ id: 'wsl:Ubuntu', state: 'ok', signInsMissing: ['Codex'] }, { id: 'local', state: 'ok', signInsMissing: ['Codex', 'Antigravity'] }, { id: 'ssh:build', state: 'ok' }];
  assert.equal(setup({ t3Environments }).cards.t3, 'Ready in wsl:Ubuntu (1 sign-in left), local (2 sign-ins left) and ssh:build.');
  assert.equal(stepOf(setup({ t3Environments }).views.t3, 'connect').note, 'T3 Code is set up in wsl:Ubuntu (1 sign-in left), local (2 sign-ins left) and ssh:build.');
});

test('Recent activity counts as refused only what Switchboard refused, not what the AI service answered with an error', () => {
  // A request handed on to the AI service with a pay per use row lent, answered 429, beside a
  // request Switchboard turned away for a wrong key, and one it refused for want of a row.
  const events = [
    { status: 429, path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Team API', outcome: '429 Upstream' },
    { status: 401, path: '/v1/lease', outcome: 'invalid-key' },
    { status: 409, path: '/v1/messages', vendor: 'claude', outcome: 'Use /v1/lease for subscription accounts' },
  ];
  assert.equal(setup({ events }).cards.activity, '3 requests since Switchboard started, 2 refused, 1 with an error from the AI service.');
  assert.equal(setup({ events: [events[0]] }).cards.activity, '1 request since Switchboard started, 1 with an error from the AI service.');
  // One that never reached the AI service, recorded with the account as the server records it,
  // is counted as its row words it, not as an answer from the AI service.
  const unreached = { status: 502, path: '/v1/messages', vendor: 'claude', accountId: 'claude-main', accountLabel: 'Team API', outcome: 'Upstream error' };
  assert.equal(setup({ events: [unreached, ...events] }).cards.activity, '4 requests since Switchboard started, 2 refused, 1 with an error from the AI service, 1 that could not reach the AI service.');
});

test('the line for another computer carries the key only when Copy asks for it', () => {
  const keys = [{ id: 'far', label: 'Build server', hint: 'sb-key-ab...yz', scope: 'lan', lastUsedAt: null }, { id: 'wsl', label: 'WSL', hint: 'sb-key-cd...wx', scope: 'localhost-wsl', lastUsedAt: null }];
  const views = keyConnectViews(keys, 'http://192.168.1.5:8318');
  assert.equal(views.far.line, 'export SWITCHBOARD_URL="http://192.168.1.5:8318" SWITCHBOARD_CLIENT_KEY="sb-key-ab...yz"');
  assert.equal(views.far.waiting, KEY_WAITING);
  assert.equal(views.wsl.waiting, null, 'only a key for my network waits for another computer');
  // Where each key was used from is read from the stored record, which the listed keys leave out.
  const stored = (lastUsedFrom) => ({ gatewayKeys: { far: key('far', 'lan', { lastUsedAt: 9, lastUsedFrom }) } });
  assert.equal(keyConnectViews([{ ...keys[0], lastUsedAt: 9 }], 'x', stored({ lan: 9 })).far.waiting, null, 'a key used from my network waits for nothing');
  assert.equal(keyConnectViews([{ ...keys[0], lastUsedAt: 9 }], 'x', stored({ wsl: 9 })).far.waiting, KEY_WAITING, 'a use from WSL is not that computer');
  assert.equal(keyConnectViews([{ ...keys[0], lastUsedAt: 9 }], 'x').far.waiting, KEY_WHERE_UNKNOWN, 'an older record says what it does not know');
  const settings = { gatewayKeys: { far: key('far', 'lan', { token: 'the-real-key', label: 'Build server' }), bad: key('bad', 'lan', { unreadable: true }) } };
  assert.deepEqual(connectLineFor(settings, 'far', 'http://h:1'), { ok: true, line: connectLine('http://h:1', 'the-real-key'), keyLabel: 'Build server' });
  assert.equal(connectLineFor(settings, 'bad', 'http://h:1').ok, false);
  assert.equal(connectLineFor(settings, 'gone', 'http://h:1').ok, false);
  assert.equal(connectLineFor(settings, '__proto__', 'http://h:1').ok, false);
  // The line names no retired word, and the switchboard-lease command really reads that name.
  assert.doesNotMatch(connectLine('u', 't'), /BROKER/i);
  assert.match(fs.readFileSync(path.join(ROOT, 'bin', 'switchboard-lease'), 'utf8'), /\$\{SWITCHBOARD_BROKER_URL:-\$\{SWITCHBOARD_URL:-\}\}/);
});

test('a key put into WSL says what to type there, word for word', () => {
  assert.equal(KEY_IN_WSL, 'The key was put into WSL for you. In WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.');
  const views = keyConnectViews([{ id: 'w', scope: 'localhost-wsl', hint: 'h' }], 'x');
  assert.deepEqual(views.w.made, { tookWsl: [KEY_IN_WSL], noWsl: [KEY_NOT_IN_WSL] });
  assert.equal(views.w.refused, null);
});

test('a key for this computer only is said to be refused by other computers and maybe by WSL, never to work there, and a key for another computer leads with that computer', () => {
  const views = keyConnectViews([{ id: 'here', scope: 'localhost', hint: 'h' }, { id: 'far', scope: 'lan', hint: 'h' }, { id: 'odd', scope: 'nonsense', hint: 'h' }], 'x');
  assert.equal(KEY_THIS_COMPUTER, 'This key is meant for this computer only: other computers are refused with it, and WSL may be refused with it too. A key made with This computer and WSL works in WSL.');
  assert.equal(KEY_THIS_COMPUTER_IN_WSL, 'It was also put into WSL on this computer, in place of any key there, so WSL may be refused until it has a key that lets it in.');
  // It went into WSL as every key does, so the box says what that did there.
  assert.deepEqual(views.here.made, { tookWsl: [KEY_THIS_COMPUTER, KEY_THIS_COMPUTER_IN_WSL], noWsl: [KEY_THIS_COMPUTER] });
  assert.equal(views.here.refused, KEY_THIS_COMPUTER, 'How to connect begins with the same line');
  for (const line of [...views.here.made.tookWsl, ...views.here.made.noWsl]) {
    assert.doesNotMatch(line, /switchboard-lease|start Claude Code/, 'nothing tells the person to use it in WSL');
    // With WSL 1 or mirrored networking WSL comes from this computer's own address, which such a
    // key lets in, so no line says as a fact that WSL is refused with it.
    assert.doesNotMatch(line, /WSL (is|are) refused|WSL and other computers are refused/, line);
  }
  assert.deepEqual(views.far.made, { tookWsl: [KEY_FOR_ANOTHER, KEY_ALSO_IN_WSL], noWsl: [KEY_FOR_ANOTHER] });
  assert.equal(views.far.refused, null);
  assert.deepEqual(views.odd.made, { tookWsl: [KEY_IN_WSL], noWsl: [KEY_NOT_IN_WSL] }, 'a stored key with no valid Who may connect is checked as This computer and WSL');
  // Where a key goes is not decided here any more: no answer says whether to keep it out of WSL.
  assert.ok(Object.values(views).every((view) => !('wsl' in view)));
});
