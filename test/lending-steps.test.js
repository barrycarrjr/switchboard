import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { lendingSetup, lendingApproval, LENDING_PLACES, connectLine, connectLineFor, keyConnectViews, KEY_IN_WSL, KEY_NOT_IN_WSL, KEY_WAITING, KEY_WHERE_UNKNOWN, KEY_FOR_ANOTHER, KEY_ALSO_IN_WSL, KEY_THIS_COMPUTER } from '../core/lending-steps.js';
import { fileURLToPath } from 'node:url';
import { inspectLaneLeaseCredential, readLocalClientKey } from '../core/gateway.js';
import { classifyRemoteAddress, createGatewayKey, recordGatewayKeyUse } from '../core/gateway-keys.js';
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
  assert.deepEqual(s.action, { kind: 'approve', laneId: 'lane-1', accountLabel: 'Main', label: 'Approve', primary: true });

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

// Each key carries its own value here, so the one in this computer's key file can be told apart.
const wslKey = (id, scope = 'localhost-wsl', extra = {}) => key(id, scope, { token: `stored-${id}`, ...extra });

test('step 5 for WSL ticks once the key Switchboard put into WSL is still there and lets WSL in', () => {
  const v = (gatewayKeys, input = {}) => stepOf(setup({ settings: { gatewayKeys }, wslDistros: ['Ubuntu'], ...input }).views.wsl, 'connect');
  assert.equal(v({}).done, false);
  assert.deepEqual(v({}).action, { kind: 'make-key', label: 'Make access key', keyLabel: 'WSL on this computer', keyScope: 'localhost-wsl' });
  const done = v({ wsl: wslKey('WSL Ubuntu') }, { clientKey: 'stored-WSL Ubuntu' });
  assert.equal(done.done, true);
  assert.equal(done.note, 'Access key put into WSL: WSL Ubuntu. In WSL, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.');
  assert.equal(done.action, null);
  // A key made with switchboard keys create is never put into WSL, so it alone ticks nothing.
  assert.equal(v({ wsl: wslKey('WSL Ubuntu') }).done, false, 'a key that was never put into WSL');
  // The distros as the main process lists them; null means not read, which decides nothing.
  assert.equal(v({ wsl: wslKey('WSL Ubuntu') }, { clientKey: 'stored-WSL Ubuntu', wslDistros: null }).done, true);
});

test('step 5 for WSL is not ticked when no WSL is there, when WSL\'s key was cancelled, or when that key shuts WSL out', () => {
  const v = (gatewayKeys, input = {}) => stepOf(setup({ settings: { gatewayKeys }, wslDistros: ['Ubuntu'], ...input }).views.wsl, 'connect');
  const keys = { old: wslKey('Old WSL', 'localhost-wsl', { createdAt: 1 }), now: wslKey('New WSL', 'localhost-wsl', { createdAt: 2 }) };
  // No WSL took the key: the step says so rather than tick beside the box that says the same.
  const none = v(keys, { clientKey: 'stored-New WSL', wslDistros: [] });
  assert.equal(none.done, false);
  assert.equal(none.note, 'No WSL was found on this computer. Install WSL first; then Make access key puts the key into it.');
  assert.equal(none.action.kind, 'make-key');
  // WSL holds the newest key; with it cancelled, an older key does not tick the step.
  const cancelled = v({ old: keys.old }, { clientKey: 'stored-New WSL' });
  assert.equal(cancelled.done, false);
  assert.equal(cancelled.note, 'The key Switchboard last put into WSL was cancelled, so WSL is refused. Make a new key and Switchboard puts it into WSL for you.');
  // A key for this computer only is refused to WSL, wherever it was written.
  const local = v({ local: wslKey('Local', 'localhost') }, { clientKey: 'stored-Local' });
  assert.equal(local.done, false);
  assert.match(local.note, /^The key Switchboard last put into WSL, Local, lets in only this computer, so WSL is refused\./);
  // T3 Code on this computer wrote its own key in the same file: which key WSL holds is not known.
  const t3 = v({ t3: wslKey('T3 local', 'localhost-wsl', { purpose: 't3-environment' }) }, { clientKey: 'stored-T3 local' });
  assert.equal(t3.done, false);
  assert.match(t3.note, /^Switchboard cannot tell which key WSL holds/);
  // One this computer cannot read cannot be what WSL presents.
  assert.equal(v({ old: wslKey('x', 'localhost-wsl', { unreadable: true }) }, { clientKey: 'stored-x' }).done, false);
});

test('step 5 for WSL ticks once WSL has borrowed with a key it may use, whatever the key file holds', () => {
  const v = (gatewayKeys, input = {}) => stepOf(setup({ settings: { gatewayKeys }, wslDistros: ['Ubuntu'], ...input }).views.wsl, 'connect');
  const used = v({ wsl: wslKey('WSL Ubuntu', 'localhost-wsl', { lastUsedAt: 9, lastUsedFrom: { wsl: 9 } }) });
  assert.equal(used.done, true);
  assert.match(used.note, /^WSL has borrowed with the access key WSL Ubuntu\./);
  // A use from this computer is not WSL.
  assert.equal(v({ wsl: wslKey('WSL Ubuntu', 'localhost-wsl', { lastUsedAt: 9, lastUsedFrom: { localhost: 9 } }) }).done, false);
  // A stored key with no valid Who may connect is checked by lending as This computer and WSL, so it counts.
  assert.equal(v({ odd: wslKey('Odd', 'nonsense', { lastUsedAt: 9, lastUsedFrom: { wsl: 9 } }) }).done, true);
});

test('what this computer\'s key file holds never leaves core', () => {
  const out = setup({ settings: { gatewayKeys: { wsl: wslKey('WSL', 'localhost-wsl', { token: 'sb-key-the-real-one' }) } }, clientKey: 'sb-key-the-real-one', wslDistros: ['Ubuntu'] });
  assert.equal(stepOf(out.views.wsl, 'connect').done, true);
  assert.ok(!JSON.stringify(out).includes('sb-key-the-real-one'));
  // The reader takes the first line of the file, and reads nothing when there is none.
  const home = tempDir('sb-lending-steps-');
  assert.equal(readLocalClientKey(home), null);
  fs.mkdirSync(path.join(home, '.config', 'switchboard'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config', 'switchboard', 'client-key'), 'sb-key-abc\r\n');
  assert.equal(readLocalClientKey(home), 'sb-key-abc');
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

test('for T3 Code, its own Set up is the next step while lending is off, because it turns lending on', () => {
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

test('everything done counts five of five and leaves no filled button', () => {
  const v = setup({
    running: true,
    startWithWindows: on,
    settings: { lanes: [row('lane-1', 'claude-main')], laneTokens: { 'lane-1': approval('claude-main') }, gateway: { enabled: true, scope: 'localhost-wsl' }, gatewayKeys: { wsl: key('WSL', 'localhost-wsl') } },
    wslDistros: ['Ubuntu'],
    clientKey: 'stored-key',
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

test('the approval rule agrees with what lending itself would hand out, for every state', () => {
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
    const ours = lendingApproval(settings, 'lane-1', ME) === 'approved';
    assert.equal(ours, lent, `${name}: the step and lending agree`);
    const ticked = stepOf(lendingSetup({ settings, accounts: [account], startWithWindows: off }).views.wsl, 'approve').done;
    assert.equal(ticked, lent, `${name}: step 2 reads the folder the way lending does`);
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
  lendingSetup({ accounts: [main], settings: { lanes: [row('lane-1', 'claude-main')] }, startWithWindows: off, identityOf: () => { reads += 1; return ME; } });
  assert.equal(reads, 1);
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
  assert.equal(views.w.wsl, true);
});

test('only a key WSL may use is said to work in WSL, and a key for another computer leads with that computer', () => {
  const views = keyConnectViews([{ id: 'here', scope: 'localhost', hint: 'h' }, { id: 'far', scope: 'lan', hint: 'h' }, { id: 'odd', scope: 'nonsense', hint: 'h' }], 'x');
  assert.equal(views.here.wsl, false, 'WSL is refused with a key for this computer only');
  assert.deepEqual(views.here.made, { tookWsl: [KEY_THIS_COMPUTER], noWsl: [KEY_THIS_COMPUTER] });
  assert.doesNotMatch(KEY_THIS_COMPUTER, /switchboard-lease/);
  assert.equal(views.far.wsl, true);
  assert.deepEqual(views.far.made, { tookWsl: [KEY_FOR_ANOTHER, KEY_ALSO_IN_WSL], noWsl: [KEY_FOR_ANOTHER] });
  assert.equal(views.odd.wsl, true, 'a stored key with no valid Who may connect is checked as This computer and WSL');
});
