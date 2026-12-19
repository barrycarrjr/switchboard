// Pointing a T3 Code environment at the broker's Claude accounts (core/t3env.js).
//
// The scripts that run on the target are checked two ways: here, by what they contain and by
// feeding the planner the output they would print; and in t3env-scripts.test.js, by running
// them under bash against a throwaway home (POSIX only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import {
  parseT3Target, lendableClaudeAccounts, accountWrapperName, accountWrapperScript, wrapperAccountId,
  t3HubSourceId, t3HubSecretFileName, mergeT3EnvironmentSettings, inspectScript, applyScript, proveScript,
  parseInspect, parseProve, parseMarkedOutput, targetCommand, setupT3Environment, rememberT3Environment, WSL_XDG_OPEN_SCRIPT,
  t3EnvironmentStatus, keyForEnvironment, ANY_ACCOUNT_INSTANCE_ID, sha256,
  forgetT3Environment, T3_KEY_PURPOSE, lendScriptLines, codexLendScript, rememberCodexLend, antigravityProfileName,
  LENT_CODEX_REFRESH_TOKEN,
} from '../core/t3env.js';
import { laneTokenState } from '../core/lane-tokens.js';
import { chooseProvisionKey, createGatewayKey, revokeGatewayKey } from '../core/gateway-keys.js';
import { lendingSetup } from '../core/lending-steps.js';

const B64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const mark = (name, value) => `@@${name}=${B64(value)}`;

const registry = {
  accounts: [
    { id: 'claude-default', provider: 'claude', label: 'first', color: '#2563eb', home: '/x/.claude' },
    { id: 'claude-account-2', provider: 'claude', label: 'second', color: '#e7eb25', home: '/x/.claude-account-2' },
    { id: 'claude-third', provider: 'claude', label: 'third', color: null, home: '/x/.claude-third' },
    { id: 'codex-default', provider: 'codex', label: 'Default', home: '/x/.codex' },
  ],
};
const settingsWithTokens = {
  gateway: { enabled: true, port: 8318, scope: 'lan' },
  lanes: [
    { id: 'lane-a', accountId: 'claude-default', harness: 'claude' },
    { id: 'lane-b', accountId: 'claude-account-2', harness: 'claude' },
    { id: 'lane-c', accountId: 'claude-third', harness: 'claude' },
    { id: 'lane-x', accountId: 'codex-default', harness: 'codex' },
  ],
  laneTokens: {
    'lane-a': { token: 'tok-a' },
    'lane-b': { token: 'tok-b' },
    'lane-c': { token: 'tok-c' },
  },
  gatewayKeys: {},
};
// The broker's own rule needs real sign-in folders; these tests stand in a live-token check.
const liveIn = (getSettings) => (lane) => laneTokenState(getSettings(), lane.id) === 'live';
const lendable = lendableClaudeAccounts(registry, settingsWithTokens, { canLend: liveIn(() => settingsWithTokens) }).lendable;

test('a target is read as wsl or ssh, and a bare name is a WSL distro only when one exists', () => {
  assert.deepEqual(parseT3Target('wsl:Ubuntu'), { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' });
  assert.deepEqual(parseT3Target('ssh:worker01'), { id: 'ssh:worker01', kind: 'ssh', name: 'worker01' });
  assert.equal(parseT3Target('ubuntu', ['Ubuntu']).id, 'wsl:Ubuntu');
  assert.equal(parseT3Target('worker01', ['Ubuntu']).id, 'ssh:worker01');
  assert.equal(parseT3Target('me@10.0.0.5').id, 'ssh:me@10.0.0.5');
});

test('a target name that could change the ssh or wsl command is refused', () => {
  for (const bad of ['ssh:-oProxyCommand=x', 'ssh:a b', 'wsl:x;rm', 'ssh:', '']) {
    assert.throws(() => parseT3Target(bad), /not a usable environment name/, bad);
  }
});

test('only Claude accounts with a lane holding a live token can be lent, and the rest say why', () => {
  const s = structuredClone(settingsWithTokens);
  s.laneTokens['lane-b'] = { token: 'tok-b', dead: true };
  s.lanes = s.lanes.filter((l) => l.id !== 'lane-c');
  const { lendable: ok, skipped } = lendableClaudeAccounts(registry, s, { canLend: liveIn(() => s) });
  assert.deepEqual(ok.map((a) => a.id), ['claude-default']);
  assert.match(skipped.find((x) => x.id === 'claude-account-2').reason, /cancelled or expired/);
  assert.match(skipped.find((x) => x.id === 'claude-third').reason, /not on the switching list/);
  assert.ok(!skipped.some((x) => x.id === 'codex-default'), 'other providers are not Claude accounts at all');
});

test('with no rule passed in, an account is lent only when its approval was given for the sign-in its folder holds now', () => {
  const home = tempDir('sb-t3env-identity-');
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { organizationUuid: 'org-1', accountUuid: 'acct-1' } }));
  const reg = { accounts: [{ id: 'claude-default', provider: 'claude', label: 'first', home }] };
  const withEntry = (entry) => ({ lanes: [{ id: 'lane-a', accountId: 'claude-default', harness: 'claude' }], laneTokens: { 'lane-a': entry } });
  const lent = (entry) => lendableClaudeAccounts(reg, withEntry(entry)).lendable.map((a) => a.id);
  assert.deepEqual(lent({ token: 'tok-a', organizationUuid: 'org-1', accountUuid: 'acct-1' }), ['claude-default']);
  assert.deepEqual(lent({ token: 'tok-a' }), [], 'an approval with no stamp is refused');
  assert.deepEqual(lent({ token: 'tok-a', organizationUuid: 'org-2' }), [], 'an approval for another sign-in is refused');
  const { skipped } = lendableClaudeAccounts(reg, withEntry({ token: 'tok-a', organizationUuid: 'org-2' }));
  assert.match(skipped[0].reason, /different sign-in/);
});

test('wrapper names drop the claude- prefix, and the wrapper sets the account and runs the lease wrapper', () => {
  assert.equal(accountWrapperName('claude-default'), 't3-claude-default');
  assert.equal(accountWrapperName('work'), 't3-claude-work');
  assert.throws(() => accountWrapperName('a b'));
  const text = accountWrapperScript({ id: 'claude-default', label: 'first' });
  assert.match(text, /^#!\/usr\/bin\/env bash\n/);
  assert.match(text, /^export SWITCHBOARD_ACCOUNT=claude-default$/m);
  assert.match(text, /^exec "\$HOME\/\.local\/bin\/switchboard-lease" "\$@"$/m);
  assert.equal(wrapperAccountId(text), 'claude-default');
});

test('the account a hand-written wrapper names is read whatever its quoting', () => {
  assert.equal(wrapperAccountId('#!/bin/bash\nexport SWITCHBOARD_ACCOUNT=claude-account-2\nexec x'), 'claude-account-2');
  assert.equal(wrapperAccountId('SWITCHBOARD_ACCOUNT="claude-x"'), 'claude-x');
  assert.equal(wrapperAccountId("  export SWITCHBOARD_ACCOUNT='a.b'"), 'a.b');
  assert.equal(wrapperAccountId('exec switchboard-lease'), null);
});

test('the quota hub id and key file name are the ones T3 Code itself would use', () => {
  assert.equal(t3HubSourceId('http://192.0.2.10:8318', {}), 'cliproxy-192.0.2.10-8318');
  assert.equal(t3HubSourceId('http://192.0.2.10:8318', { 'cliproxy-192.0.2.10-8318': { url: 'http://other' } }), 'cliproxy-192.0.2.10-8318-2');
  assert.equal(t3HubSourceId('http://192.0.2.10:8318', { mine: { url: 'http://192.0.2.10:8318' } }), 'mine');
  assert.equal(t3HubSecretFileName('cliproxy-192.0.2.10-8318'), `usage-limit-source-${Buffer.from('cliproxy-192.0.2.10-8318').toString('base64url')}.bin`);
});

test('a fresh T3 settings file gets one provider per account, an any-account provider and the hub', () => {
  const r = mergeT3EnvironmentSettings({ favorites: [1] }, { home: '/home/u', accounts: lendable, hubUrl: 'http://192.0.2.10:8318' });
  const inst = r.settings.providerInstances;
  assert.deepEqual(r.settings.favorites, [1], 'other settings are kept');
  assert.equal(inst.claudeAgent_sb_default.config.binaryPath, '/home/u/.local/bin/t3-claude-default');
  assert.equal(inst.claudeAgent_sb_default.config.homePath, '', 'claude there uses its own config, as the plain command does');
  assert.equal(inst.claudeAgent_sb_default.accentColor, '#2563eb');
  assert.equal(inst.claudeAgent_sb_default.displayName, 'Claude - first (Switchboard)');
  assert.equal(inst.claudeAgent_sb_third.accentColor, undefined, 'no color is invented');
  assert.equal(inst[ANY_ACCOUNT_INSTANCE_ID].config.binaryPath, '/home/u/.local/bin/switchboard-lease');
  assert.deepEqual(r.settings.usageLimitSources['cliproxy-192.0.2.10-8318'], {
    kind: 'cliproxy', label: 'Switchboard', url: 'http://192.0.2.10:8318', managementKey: '\u2022'.repeat(6), enabled: true,
  });
  assert.equal(r.hubId, 'cliproxy-192.0.2.10-8318');
  assert.deepEqual(r.leftovers, []);
});

test('entries made by hand are adopted with their ids, names and colors, so conversations on them keep working', () => {
  const current = {
    providerInstances: {
      claudeAgent_sb_first: {
        driver: 'claudeAgent', displayName: 'My first', accentColor: '#111111', enabled: false,
        config: { binaryPath: '/home/u/.local/bin/t3-claude-handmade', homePath: '/home/u/.claude', customModels: [], launchArgs: '' },
      },
      claudeAgent: { driver: 'claudeAgent', config: { binaryPath: '/home/u/.local/bin/switchboard-lease' } },
      codex: { driver: 'codex', config: { binaryPath: 'codex' } },
    },
  };
  const r = mergeT3EnvironmentSettings(current, { home: '/home/u', accounts: lendable, wrappers: { 't3-claude-handmade': 'claude-default' } });
  const inst = r.settings.providerInstances;
  assert.equal(inst.claudeAgent_sb_first.displayName, 'My first');
  assert.equal(inst.claudeAgent_sb_first.accentColor, '#111111');
  assert.equal(inst.claudeAgent_sb_first.enabled, false, 'a person who turned it off keeps it off');
  assert.equal(r.wrapperFiles['claude-default'], 't3-claude-handmade', 'the hand-made wrapper file is rewritten in place');
  assert.ok(!Object.keys(inst).some((k) => k.startsWith('claudeAgent_sb_default')), 'no duplicate for the adopted account');
  assert.ok(!(ANY_ACCOUNT_INSTANCE_ID in inst), 'the existing switchboard-lease entry already is the any-account entry');
  assert.deepEqual(inst.codex, current.providerInstances.codex);
  assert.equal(current.providerInstances.claudeAgent_sb_first.config.binaryPath, '/home/u/.local/bin/t3-claude-handmade', 'the input is not mutated');
});

test('running the merge again on its own result changes nothing', () => {
  const first = mergeT3EnvironmentSettings({}, { home: '/home/u', accounts: lendable, hubUrl: 'http://192.0.2.10:8318' });
  const wrappers = Object.fromEntries(Object.entries(first.wrapperFiles).map(([id, f]) => [f, id]));
  const again = mergeT3EnvironmentSettings(first.settings, { home: '/home/u', accounts: lendable, wrappers, hubUrl: 'http://192.0.2.10:8318' });
  assert.deepEqual(again.changes, []);
  assert.deepEqual(again.settings, first.settings);
});

test('a Claude entry on the machine\'s own sign-in is reported and left exactly as it was', () => {
  const own = { driver: 'claudeAgent', displayName: 'Claude', enabled: true, config: { binaryPath: 'claude' } };
  const r = mergeT3EnvironmentSettings({ providerInstances: { claudeAgent: own } }, { home: '/home/u', accounts: lendable });
  assert.deepEqual(r.settings.providerInstances.claudeAgent, own);
  assert.equal(r.leftovers.length, 1);
  assert.match(r.leftovers[0].note, /own Claude sign-in/);
});

test('a switched-off entry that is not Switchboard\'s is kept as it is and not reported, since it runs nothing', () => {
  const off = { driver: 'claudeAgent', displayName: 'Claude', enabled: false, config: { binaryPath: 'claude' } };
  const codexOff = { driver: 'codex', enabled: false, config: { homePath: '/home/u/.codex-other' } };
  const r = mergeT3EnvironmentSettings({ providerInstances: { claudeAgent: off, codex_mine: codexOff } }, { home: '/home/u', accounts: lendable, codexAccounts: [] });
  assert.deepEqual(r.settings.providerInstances.claudeAgent, off, 'kept for the conversations bound to it');
  assert.deepEqual(r.leftovers, []);
});

test('a target home that is not an absolute Linux path is refused', () => {
  assert.throws(() => mergeT3EnvironmentSettings({}, { home: 'C:\\x', accounts: lendable }), /home folder/);
});

test('the client key never appears in the command line used to reach a target', () => {
  const key = 'sb-key-0123456789abcdef0123456789abcdef01234567';
  assert.deepEqual(targetCommand({ kind: 'wsl', name: 'Ubuntu' }), { file: 'wsl.exe', args: ['-d', 'Ubuntu', '--exec', 'bash', '-s'] });
  const ssh = targetCommand({ kind: 'ssh', name: 'worker01' });
  assert.ok(ssh.args.includes('BatchMode=yes'), 'never a password prompt on a pipe');
  assert.ok(ssh.args.indexOf('--') < ssh.args.indexOf('worker01'), 'the host cannot be read as an option');
  const script = applyScript({ key });
  assert.ok(!script.includes(key), 'the key travels base64-encoded inside the script on stdin');
  assert.ok(script.includes(B64(`${key}\n`)));
});

test('only the WSL inspection tries the default-route host, so a LAN machine never sends its key to its router', () => {
  assert.match(inspectScript({ brokerUrls: ['http://127.0.0.1:8318'], defaultRoutePort: 8318 }), /\$\{gw:\+"http:\/\/\$gw:8318"\}/);
  assert.doesNotMatch(inspectScript({ brokerUrls: ['http://192.0.2.10:8318'] }), /\$gw:/);
});

test('every borrowed proof run reads /dev/null, so it cannot swallow the rest of the script from stdin', () => {
  const s = proveScript(['t3-claude-default', 't3-claude-account-2']);
  assert.equal(s.match(/<\/dev\/null/g).length, 2);
  assert.throws(() => proveScript(['../evil']));
  assert.throws(() => applyScript({ wrappers: [{ file: 'x; rm', text: '' }] }));
});

test('the settings file is written last and only if T3 has not saved it since it was read', () => {
  const s = applyScript({ key: 'k', wrappers: [{ file: 't3-claude-default', text: 'x' }], settingsText: '{}', expectSha: 'abc' });
  assert.ok(s.indexOf('settings.json') > s.indexOf('t3-claude-default'));
  assert.match(s, /if \[ "\$now" != 'abc' \]; then emit conflict 1; exit 3; fi/);
  assert.match(s, /cp -p "\$s" "\$b"/, 'the old settings are kept');
});

test('marked output ignores banner lines and decodes each value', () => {
  const out = parseMarkedOutput(['Welcome to Ubuntu', mark('home', '/home/u'), 'noise @@x=1 here', mark('w', 'a'), mark('w', 'b')].join('\n'), ['w']);
  assert.deepEqual(out, { w: ['a', 'b'], home: '/home/u' });
});

test('a proof run counts only when it exited 0 and the model said ok', () => {
  const text = [
    mark('prove.t3-claude-default', '0 claude-leased: lane x\nok'),
    mark('prove.t3-claude-account-2', '0 something else'),
    mark('prove.t3-claude-third', '78 claude-leased: the broker rejected the key'),
  ].join('\n');
  const r = parseProve(text, ['t3-claude-default', 't3-claude-account-2', 't3-claude-third', 't3-claude-missing']);
  assert.deepEqual(r.map((x) => x.ok), [true, false, false, false]);
  assert.equal(r[2].code, 78);
  assert.match(r[3].detail, /no answer/);
});

// A stand-in target: answers inspect, apply and prove scripts from a small state object.
function fakeTarget(state) {
  const calls = [];
  const run = async (_target, script) => {
    calls.push(script);
    if (script.includes('emit claude')) {
      if (state.unreachable) return { code: 255, stdout: '', stderr: 'ssh: connect to host worker01 port 22: Connection refused' };
      const lines = [
        mark('home', '/home/u'), mark('claude', state.claude ?? '/home/u/.local/bin/claude'), mark('json', state.json ?? 'python3'),
        mark('curl', 'yes'), mark('lease', state.lease ?? 'missing'), mark('key', state.key ?? 'missing'),
        mark('probe', `http://192.0.2.10:8318 ${state.probe ?? 401}`), mark('brokerfile', ''), mark('t3', state.t3 === false ? 'no' : 'yes'),
      ];
      // The hash of the key in the target's key file, as the inspect script reports it.
      if (state.keyToken) lines.push(mark('keysha', sha256(state.keyToken)));
      if (state.settings) lines.push(mark('settings', JSON.stringify(state.settings)), mark('settingssha', state.sha ?? 'sha1'));
      else lines.push(mark('settingssha', 'none'));
      for (const [file, body] of Object.entries(state.wrappers ?? {})) lines.push(mark('wrapper', `${file}\n${body}`));
      if (state.xdgopen) lines.push(mark('xdgopen', state.xdgopen));
      for (const t of state.agtoken ?? []) lines.push(mark('agtoken', t));
      if (state.agactive) lines.push(mark('agactive', state.agactive));
      lines.push(mark('missing', state.missing ?? ''), mark('codex', state.codex ?? 'not-installed'), mark('done', '1'));
      return { code: 0, stdout: lines.join('\n'), stderr: '' };
    }
    if (script.includes('put()')) {
      if (state.conflicts > 0) { state.conflicts -= 1; return { code: 3, stdout: mark('conflict', '1'), stderr: '' }; }
      const out = [];
      if (/client-key" 600/.test(script)) out.push(mark('key', 'written'));
      if (/broker-url" 644/.test(script)) out.push(mark('brokerurl', 'written'));
      if (/switchboard-lease" 755/.test(script)) out.push(mark('lease', 'written'));
      for (const m of script.matchAll(/emit wrapper '([^']+)'/g)) out.push(mark('wrapper', m[1]));
      if (script.includes('emit xdgopen written')) out.push(mark('xdgopen', 'written'));
      // A lent sign-in: what the target would say for each folder or profile (written unless told).
      for (const m of script.matchAll(/emit codexlend '(\S+) written'/g)) out.push(mark('codexlend', `${m[1]} ${state.codexLend?.[m[1]] ?? 'written'}`));
      for (const m of script.matchAll(/emit aglend '([0-9a-f]+) written'/g)) out.push(mark('aglend', `${m[1]} written`));
      if (script.includes('settings.json"') && script.includes('emit settings written')) {
        out.push(mark('backup', '/home/u/.t3/userdata/settings.json.before-switchboard-x'), mark('settings', 'written'));
        state.written = script;
      }
      out.push(mark('done', '1'));
      return { code: 0, stdout: out.join('\n'), stderr: '' };
    }
    if (script.includes('prove.')) {
      const out = [...script.matchAll(/emit 'prove\.([^']+)'/g)].map((m) => mark(`prove.${m[1]}`, state.proveFails?.includes(m[1]) ? '1 Invalid API key' : '0 ok'));
      out.push(mark('done', '1'));
      return { code: 0, stdout: out.join('\n'), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'unexpected script' };
  };
  return { run, calls };
}

function deps(state, extra = {}) {
  let settings = structuredClone(settingsWithTokens);
  const fake = fakeTarget(state);
  const this_ = {
    fake,
    get settings() { return settings; },
    deps: {
      registry, loadSettings: () => structuredClone(settings), saveSettings: (s) => { settings = structuredClone(s); },
      leaseScript: '#!/usr/bin/env bash\necho lease\n', port: 8318, brokerUrl: 'http://192.0.2.10:8318', hubUrl: 'http://192.0.2.10:8318',
      createKey: (s, label) => keyForEnvironment(s, label), run: fake.run, sleep: async () => {},
      canLend: (lane) => laneTokenState(this_.deps.loadSettings(), lane.id) === 'live', ...extra,
    },
  };
  return this_;
}

test('a full setup on a new machine gives it its own key, every wrapper, the T3 entries and a passing proof', async () => {
  const state = { settings: { providerInstances: {} } };
  const d = deps(state);
  const r = await setupT3Environment({ id: 'ssh:worker01', kind: 'ssh', name: 'worker01' }, d.deps, { now: 0 });
  assert.equal(r.ok, true, r.error ?? r.steps.join('\n'));
  assert.equal(r.keyCreated, true);
  assert.equal(Object.values(d.settings.gatewayKeys)[0].label, 'T3 worker01');
  assert.equal(Object.values(d.settings.gatewayKeys)[0].scope, 'lan', 'the key carries the gateway scope');
  assert.deepEqual(r.proof.map((p) => [p.account, p.ok]), [['claude-default', true], ['claude-account-2', true], ['claude-third', true]]);
  const written = JSON.parse(Buffer.from(/put "\$s" 600 '([^']+)'/.exec(state.written)[1], 'base64').toString('utf8'));
  assert.deepEqual(Object.keys(written.providerInstances).sort(), ['claudeAgent_sb_account_2', 'claudeAgent_sb_any', 'claudeAgent_sb_default', 'claudeAgent_sb_third']);
  assert.ok(written.usageLimitSources['cliproxy-192.0.2.10-8318']);
  assert.ok(r.steps.some((s) => /Saved Switchboard's lending address/.test(s)), 'a LAN machine is told where Switchboard is');
  assert.deepEqual(r.signIns, [], 'no Codex account and no Antigravity in this setup, so nothing to sign in');
  assert.ok(r.notes.some((n) => /Grok and Junie/.test(n)), 'the Grok and Junie note comes from core, for the CLI and the tray alike');
});

test('a key the broker already accepts on the target is kept, and a second setup reuses the key it made', async () => {
  const kept = deps({ key: 'present', probe: 200, settings: {} });
  const r1 = await setupT3Environment({ id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' }, kept.deps);
  assert.equal(r1.keyCreated, false);
  assert.deepEqual(kept.settings.gatewayKeys, {});
  assert.ok(!kept.fake.calls.some((c) => /client-key" 600/.test(c)), 'the key file on the target is not rewritten');

  const again = deps({ key: 'present', probe: 401, settings: {} });
  await setupT3Environment({ id: 'ssh:w', kind: 'ssh', name: 'w' }, again.deps);
  await setupT3Environment({ id: 'ssh:w', kind: 'ssh', name: 'w' }, again.deps);
  assert.equal(Object.keys(again.settings.gatewayKeys).length, 1, 'no pile of keys after reruns');
});

test('T3 Code\'s setup of a WSL distro saves the record of the key it wrote there, so step 5 for WSL follows it; a kept key that matches no stored key, or another machine, leaves the record alone', async () => {
  const wslStep = (settings, wslDistros = ['Ubuntu']) => lendingSetup({ accounts: registry.accounts, settings, startWithWindows: { supported: true, on: false }, identityOf: () => null, wslDistros })
    .views.wsl.steps.find((st) => st.id === 'connect');
  // The key Switchboard last put into WSL was cancelled, so WSL's key file is refused: the setup
  // gives the distro T3 Code's own key, and the record now names that key and that distro.
  const d = deps({ key: 'present', probe: 401, settings: {} });
  const earlier = createGatewayKey(d.deps.loadSettings(), { label: 'WSL on this computer', scope: 'localhost-wsl' });
  d.deps.saveSettings({ ...revokeGatewayKey(earlier.settings, earlier.key.id), wslKeyPut: { keyId: earlier.key.id, distros: ['Ubuntu'], at: 1 } });
  assert.match(wslStep(d.settings).note, /has been cancelled/);
  const r = await setupT3Environment({ id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' }, d.deps, { now: 42 });
  assert.equal(r.ok, true, r.error);
  assert.ok(d.fake.calls.some((c) => /client-key" 600/.test(c)), 'the key file in the distro was written');
  assert.deepEqual(d.settings.wslKeyPut, { keyId: r.keyId, distros: ['Ubuntu'], at: 42 });
  assert.ok(!JSON.stringify(d.settings.wslKeyPut).includes('sb-key-'), 'the record keeps the key\'s id, never the key');
  const step = wslStep(d.settings);
  assert.equal(step.done, true, step.note);
  assert.ok(step.note.startsWith('Switchboard put the access key T3 Ubuntu into WSL (Ubuntu).'), step.note);
  // T3 Code set up in WSL before anything else, with no record at all: the record is made.
  const first = deps({ settings: {} });
  await setupT3Environment({ id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' }, first.deps, { now: 5 });
  assert.equal(wslStep(first.settings).done, true);
  // A key the target already has and Switchboard accepts is not rewritten; when it matches no stored
  // key (no hash reported here), no record names it, so the record stays as it was.
  const kept = deps({ key: 'present', probe: 200, settings: {} });
  kept.deps.saveSettings({ ...kept.deps.loadSettings(), wslKeyPut: { keyId: 'older', distros: ['Ubuntu'], at: 1 } });
  await setupT3Environment({ id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' }, kept.deps);
  assert.deepEqual(kept.settings.wslKeyPut, { keyId: 'older', distros: ['Ubuntu'], at: 1 });
  // Another machine's key file is not WSL's: no record.
  const ssh = deps({ settings: {} });
  await setupT3Environment({ id: 'ssh:w', kind: 'ssh', name: 'w' }, ssh.deps);
  assert.equal(ssh.settings.wslKeyPut, undefined);
});

test('T3 Code\'s Set up run again in a WSL distro that already holds its key saves the record for that kept key, so an upgrade stops saying Switchboard cannot tell', async () => {
  const wslStep = (settings) => lendingSetup({ accounts: registry.accounts, settings, startWithWindows: { supported: true, on: false }, identityOf: () => null, wslDistros: ['Ubuntu', 'Debian'] })
    .views.wsl.steps.find((st) => st.id === 'connect');
  const target = { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' };
  // An earlier version set T3 Code up in Ubuntu: its key is stored and in the distro, with no record.
  const upgraded = () => {
    const made = keyForEnvironment(structuredClone(settingsWithTokens), 'T3 Ubuntu');
    const d = deps({ key: 'present', probe: 200, keyToken: made.secret, settings: {} });
    d.deps.saveSettings(made.settings);
    return { d, made };
  };
  const { d, made } = upgraded();
  assert.equal(d.settings.wslKeyPut, undefined);
  assert.ok(wslStep(d.settings).note.startsWith('Switchboard cannot tell which access key WSL holds.'), wslStep(d.settings).note);
  const r = await setupT3Environment(target, d.deps, { now: 77 });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.keyCreated, false);
  assert.ok(r.steps.includes('Kept the access key already on the target (Switchboard accepts it).'));
  assert.ok(!d.fake.calls.some((c) => /client-key" 600/.test(c)), 'the key file is not rewritten');
  assert.deepEqual(d.settings.wslKeyPut, { keyId: made.key.id, distros: ['Ubuntu'], at: 77 });
  assert.ok(!JSON.stringify(d.settings.wslKeyPut).includes(made.secret), 'the record keeps the key\'s id, never the key');
  const step = wslStep(d.settings);
  assert.equal(step.done, true, step.note);
  assert.ok(step.note.startsWith('Switchboard put the access key T3 Ubuntu into WSL (Ubuntu).'), step.note);
  // A record that already names the kept key keeps the distros it lists and adds this one.
  const both = upgraded();
  both.d.deps.saveSettings({ ...both.d.deps.loadSettings(), wslKeyPut: { keyId: both.made.key.id, distros: ['Debian'], at: 1 } });
  await setupT3Environment(target, both.d.deps, { now: 78 });
  assert.deepEqual(both.d.settings.wslKeyPut, { keyId: both.made.key.id, distros: ['Debian', 'Ubuntu'], at: 78 });
  // The start-up refresh keeps the key too, but saves nothing, so the settings are not rewritten at every start.
  const refresh = upgraded();
  await setupT3Environment(target, refresh.d.deps, { refreshOnly: true, now: 79 });
  assert.equal(refresh.d.settings.wslKeyPut, undefined);
  // Another machine's key file is not WSL's.
  const ssh = upgraded();
  await setupT3Environment({ id: 'ssh:w', kind: 'ssh', name: 'w' }, ssh.d.deps, { now: 80 });
  assert.equal(ssh.d.settings.wslKeyPut, undefined);
});

test('every place in core that writes WSL\'s key file saves the record through saveWslKeyPut', () => {
  // A writer that skipped it would leave step 5 for WSL describing a key WSL no longer holds.
  // The writers are found by what they write (the key file under ~/.config/switchboard in a
  // shell script for WSL or another machine); t3local.js writes this computer's own file with
  // Node, not WSL's.
  const dir = new URL('../core/', import.meta.url);
  const writers = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
    .filter((f) => /cat > "\$HOME\/\.config\/switchboard\/client-key"|put "\$conf\/client-key"/.test(fs.readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(writers.sort(), ['gateway.js', 't3env.js']);
  for (const f of writers) assert.match(fs.readFileSync(new URL(f, dir), 'utf8'), /saveWslKeyPut\(\{/, f);
});

test('a wrapper or lease file that already says exactly this is not rewritten', async () => {
  const lease = '#!/usr/bin/env bash\necho lease\n';
  const current = Object.fromEntries(lendable.map((a) => [accountWrapperName(a.id), accountWrapperScript(a).trimEnd()]));
  const d = deps({ settings: {}, lease: `file:${sha256(lease)}`, wrappers: current });
  const r = await setupT3Environment({ id: 'wsl:U', kind: 'wsl', name: 'U' }, d.deps);
  assert.equal(r.ok, true, r.error);
  const apply = d.fake.calls.find((c) => c.includes('emit done 1') && c.includes('put()'));
  assert.ok(!/switchboard-lease" 755/.test(apply), 'the lease wrapper is left as it is');
  assert.ok(!/t3-claude-[a-z0-9-]+" 755/.test(apply), 'no account wrapper is rewritten');
  assert.ok(r.steps.includes('The account start scripts there are already up to date.'));
});

test('when T3 saves its settings mid-setup the plan is made again instead of overwriting T3', async () => {
  const state = { settings: {}, conflicts: 1 };
  const d = deps(state);
  const r = await setupT3Environment({ id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' }, d.deps);
  assert.equal(r.ok, true, r.error);
  assert.ok(r.steps.some((s) => /planning again/.test(s)));
  assert.equal(d.fake.calls.filter((c) => c.includes('emit claude')).length, 2, 'inspected again before the second try');
});

test('each thing a target lacks stops the setup with what to do about it', async () => {
  const t = { id: 'ssh:w', kind: 'ssh', name: 'w' };
  const cases = [
    [{ unreachable: true }, /could not reach ssh:w: ssh: connect to host/],
    [{ t3: false }, /T3 Code has never run/],
    [{ json: 'none' }, /neither node nor python3/],
    [{ claude: '' }, /Claude Code is not installed/],
    [{ probe: 0 }, /cannot reach Switchboard's lending address/],
  ];
  for (const [state, rx] of cases) {
    const d = deps(state);
    const r = await setupT3Environment(t, d.deps);
    assert.equal(r.ok, false);
    assert.match(r.error, rx);
    assert.deepEqual(d.settings.gatewayKeys, {}, 'no key is made for a target that cannot be set up');
  }
});

test('an unreadable T3 settings file on the target is refused, not overwritten', async () => {
  const d = deps({});
  d.deps.run = async (target, script, o) => {
    const r = await fakeTarget({}).run(target, script, o);
    if (script.includes('emit claude')) r.stdout = r.stdout.replace(mark('settingssha', 'none'), `${mark('settings', '{nope')}\n${mark('settingssha', 'abc')}`);
    return r;
  };
  const r = await setupT3Environment({ id: 'wsl:U', kind: 'wsl', name: 'U' }, d.deps);
  assert.match(r.error, /cannot be read safely/);
});

test('an account that fails its proof run makes the environment not ready and is named', async () => {
  const d = deps({ settings: {}, proveFails: ['t3-claude-account-2'] });
  const r = await setupT3Environment({ id: 'wsl:U', kind: 'wsl', name: 'U' }, d.deps);
  assert.equal(r.ok, false);
  assert.deepEqual(r.proof.filter((p) => !p.ok).map((p) => p.label), ['second']);
});

test('with no lendable account nothing is touched on the target', async () => {
  const d = deps({});
  d.deps.loadSettings = () => ({ ...structuredClone(settingsWithTokens), laneTokens: {} });
  const r = await setupT3Environment({ id: 'wsl:U', kind: 'wsl', name: 'U' }, d.deps);
  assert.match(r.error, /no Claude account it can lend/);
  assert.equal(d.fake.calls.length, 0);
});

const U = { id: 'wsl:U', kind: 'wsl', name: 'U' };
const W = { id: 'ssh:w', kind: 'ssh', name: 'w' };
const good = { ok: true, reached: true, accounts: [{ id: 'claude-default' }], proof: [], port: 8318 };

test('a remembered environment reads as stale when the wrapper changed or an account was added, and failed when it failed', () => {
  let s = rememberT3Environment({}, U, good, { leaseSha: 'v1', now: 5 });
  s = rememberT3Environment(s, W, good, { leaseSha: 'v1' });
  s = rememberT3Environment(s, W, { ok: false, reached: true, error: 'boom', accounts: [], proof: [] }, { leaseSha: 'v1' });
  const st = t3EnvironmentStatus(s, { leaseSha: 'v2', lendableIds: ['claude-default', 'claude-account-2'] });
  const u = st.find((e) => e.id === 'wsl:U');
  assert.equal(u.state, 'stale');
  assert.equal(u.wrapperOld, true, 'the start-up refresh acts on this flag, not on the wording');
  assert.match(u.detail, /out of date.*claude-account-2.*set up/);
  assert.equal(st.find((e) => e.id === 'ssh:w').state, 'failed');
  assert.match(st.find((e) => e.id === 'ssh:w').detail, /^boom; set up/);
  assert.equal(t3EnvironmentStatus(s, { leaseSha: 'v1', lendableIds: ['claude-default'] })[0].state, 'ok');
});

test('the start-up refresh proves nothing and adds no account, so it leaves the result of the last full setup as it was', () => {
  const refresh = { ...good, refreshOnly: true, accounts: [{ id: 'claude-default' }, { id: 'claude-account-2' }] };
  const lendableIds = ['claude-default', 'claude-account-2'];

  // A setup whose proof failed stays failed: the refresh sent no message that could have passed.
  let s = rememberT3Environment({}, U, { ...good, ok: false, proof: [{ label: 'second', ok: false, cooling: false }] }, { leaseSha: 'v1', now: 5 });
  s = rememberT3Environment(s, U, refresh, { leaseSha: 'v2', now: 9 });
  const failed = s.t3Environments['wsl:U'];
  assert.deepEqual([failed.lastOk, failed.proofFailed, failed.lastSetupAt, failed.refreshError], [false, ['second'], 5, null]);
  assert.equal(failed.leaseSha, 'v2', 'what the refresh did do is recorded: the wrapper is this version\'s now');
  assert.match(t3EnvironmentStatus(s, { leaseSha: 'v2' })[0].detail, /^no answer from second/);

  // An environment set up before an account was added is still missing it afterwards.
  s = rememberT3Environment({}, U, good, { leaseSha: 'v1', now: 5 });
  s = rememberT3Environment(s, U, refresh, { leaseSha: 'v2', now: 9 });
  assert.deepEqual(s.t3Environments['wsl:U'].accounts, ['claude-default']);
  const stale = t3EnvironmentStatus(s, { leaseSha: 'v2', lendableIds })[0];
  assert.deepEqual([stale.state, stale.wrapperOld], ['stale', false]);
  assert.match(stale.detail, /^not yet set up for claude-account-2/);

  // A refresh that itself failed shows as failed with its reason, and neither sticks after the
  // next good run nor wipes what the last setup found.
  s = rememberT3Environment(s, U, { ...refresh, ok: false, error: 'the broker refuses the key' }, { leaseSha: 'v2', now: 12 });
  assert.equal(s.t3Environments['wsl:U'].lastOk, true);
  assert.equal(s.t3Environments['wsl:U'].leaseSha, 'v2', 'a failed run changes nothing it is sure of');
  const refused = t3EnvironmentStatus(s, { leaseSha: 'v2', lendableIds: ['claude-default'] })[0];
  assert.equal(refused.state, 'failed');
  assert.match(refused.detail, /^the broker refuses the key/);
  s = rememberT3Environment(s, U, refresh, { leaseSha: 'v2', now: 15 });
  assert.equal(s.t3Environments['wsl:U'].refreshError, null);
  assert.equal(t3EnvironmentStatus(s, { leaseSha: 'v2', lendableIds: ['claude-default'] })[0].state, 'ok');

  // A full setup is recorded as before, and clears a refresh failure.
  s = rememberT3Environment(s, U, { ...refresh, ok: false, error: 'boom' }, { leaseSha: 'v2', now: 16 });
  s = rememberT3Environment(s, U, { ...good, accounts: refresh.accounts }, { leaseSha: 'v2', now: 20 });
  const full = s.t3Environments['wsl:U'];
  assert.deepEqual([full.lastOk, full.accounts, full.lastSetupAt, full.refreshError], [true, lendableIds, 20, null]);
});

test('a machine that does not answer keeps its last record, and one never set up is not remembered at all', () => {
  const s = rememberT3Environment({}, U, good, { leaseSha: 'v1', now: 5 });
  const asleep = rememberT3Environment(s, U, { ok: false, reached: false, error: 'could not reach wsl:U' }, { now: 10 });
  assert.equal(asleep.t3Environments['wsl:U'].lastOk, true);
  assert.match(t3EnvironmentStatus(asleep, { now: 10 })[0].detail, /could not reach it/);
  assert.deepEqual(rememberT3Environment({}, W, { ok: false, reached: false, error: 'typo' }), {}, 'a mistyped host leaves no trace');
  assert.deepEqual(rememberT3Environment({}, W, { ok: false, reached: true, error: 'no T3 there' }), {}, 'nor does a machine refused before anything was written');
});

test('an environment whose key was revoked reads as failed, and one whose broker moved reads as stale', () => {
  const s = rememberT3Environment({ gatewayKeys: {} }, W, { ...good, keyId: 't3-w', brokerUrl: 'http://192.0.2.10:8318' }, { leaseSha: 'v1' });
  assert.match(t3EnvironmentStatus(s, { leaseSha: 'v1' })[0].detail, /access key it was given has been cancelled/);
  const kept = { ...s, gatewayKeys: { 't3-w': { id: 't3-w' } } };
  const moved = t3EnvironmentStatus(kept, { leaseSha: 'v1', port: 9000, brokerUrl: 'http://192.0.2.20:9000' })[0];
  assert.equal(moved.state, 'stale');
  assert.match(moved.detail, /port changed to 9000.*address changed/);
});

test('an environment can be forgotten, and forgetting one that is not there says so', () => {
  const s = rememberT3Environment({}, U, good, { leaseSha: 'v1' });
  assert.deepEqual(forgetT3Environment(s, 'wsl:U').t3Environments, {});
  assert.throws(() => forgetT3Environment(s, 'wsl:X'), /no T3 environment/);
});

test('the start-up refresh never issues a key, never writes T3 settings and never proves', async () => {
  const d = deps({ key: 'present', probe: 401, settings: {} });
  const r = await setupT3Environment(W, d.deps, { refreshOnly: true });
  assert.equal(r.ok, false);
  assert.match(r.error, /refuses .* access key \(cancelled\?\)/);
  assert.deepEqual(d.settings.gatewayKeys, {}, 'a revoked key stays revoked');

  const d2 = deps({ key: 'present', probe: 200, settings: {}, wrappers: { 't3-claude-default': 'old text\nexport SWITCHBOARD_ACCOUNT=claude-default' } });
  const r2 = await setupT3Environment(W, d2.deps, { refreshOnly: true });
  assert.equal(r2.ok, true, r2.error);
  const apply = d2.fake.calls.find((c) => c.includes('put()'));
  assert.ok(!apply.includes('emit settings written'), 'T3 settings untouched, so a removed provider stays removed');
  assert.ok(/t3-claude-default" 755/.test(apply), 'a wrapper T3 already uses is refreshed');
  assert.ok(!/t3-claude-account-2" 755/.test(apply), 'no new wrapper appears');
  assert.ok(!d2.fake.calls.some((c) => c.includes('prove.')));
});

test('an account that is out of allowance during the proof is reported as such, not as a broken setup', async () => {
  const d = deps({ settings: {} });
  const run = d.deps.run;
  d.deps.run = async (t, script, o) => {
    const r = await run(t, script, o);
    if (script.includes('prove.')) r.stdout = r.stdout.replace(mark('prove.t3-claude-account-2', '0 ok'), mark('prove.t3-claude-account-2', '75 claude-leased: no lane leased (HTTP 503, no-healthy-lane)'));
    return r;
  };
  const r = await setupT3Environment(U, d.deps);
  assert.equal(r.ok, true);
  assert.equal(r.proof.find((p) => p.account === 'claude-account-2').cooling, true);
  assert.ok(r.steps.some((s) => /had no account ready to lend right now/.test(s)));
});

test('a second conflict in a row gives up with a clear reason instead of "no answer"', async () => {
  const d = deps({ settings: {}, conflicts: 2 });
  const r = await setupT3Environment(U, d.deps);
  assert.match(r.error, /kept changing its settings/);
});

test('a hand-written wrapper that differs is copied aside before it is replaced, and the copy is named', async () => {
  const d = deps({ settings: { providerInstances: { mine: { driver: 'claudeAgent', config: { binaryPath: '/home/u/.local/bin/t3-claude-handmade' } } } }, wrappers: { 't3-claude-handmade': '#!/bin/bash\nexport SWITCHBOARD_ACCOUNT=claude-default\nexport CLAUDE_BIN=/opt/claude\nexec x' } });
  const run = d.deps.run;
  d.deps.run = async (t, script, o) => {
    const r = await run(t, script, o);
    const m = /emit wrapperbackup '([^']+)'/.exec(script);
    if (m) r.stdout += `\n${mark('wrapperbackup', m[1])}`;
    return r;
  };
  const r = await setupT3Environment(U, d.deps);
  assert.ok(r.steps.some((s) => /Kept a copy of the hand-written start script it replaced: ~\/\.local\/bin\/t3-claude-handmade\.before-switchboard-/.test(s)), r.steps.join('\n'));
});

test('a provider id never passes the 64 characters T3 accepts', () => {
  const long = [{ id: `claude-${'x'.repeat(80)}`, label: 'long', color: null }];
  const r = mergeT3EnvironmentSettings({}, { home: '/home/u', accounts: long });
  for (const id of Object.keys(r.settings.providerInstances)) assert.ok(id.length <= 64, id);
});

test('when the broker moves, the Switchboard hub entry follows it instead of a second one being added', () => {
  const current = { usageLimitSources: { 'cliproxy-192.0.2.10-8318': { kind: 'cliproxy', label: 'Switchboard', url: 'http://192.0.2.10:8318', enabled: true } } };
  const r = mergeT3EnvironmentSettings(current, { home: '/home/u', accounts: lendable, hubUrl: 'http://192.0.2.20:8318' });
  assert.deepEqual(Object.keys(r.settings.usageLimitSources), ['cliproxy-192.0.2.10-8318']);
  assert.equal(r.settings.usageLimitSources['cliproxy-192.0.2.10-8318'].url, 'http://192.0.2.20:8318');
  assert.equal(r.hubId, 'cliproxy-192.0.2.10-8318', 'the key file keeps its name, so it is kept too');
});

test('a settings file that turned unreadable between two attempts is still refused', async () => {
  let n = 0;
  const d = deps({ settings: {}, conflicts: 1 });
  const run = d.deps.run;
  d.deps.run = async (t, script, o) => {
    const r = await run(t, script, o);
    if (script.includes('emit claude') && (n += 1) === 2) r.stdout = r.stdout.replace(/@@settingssha=[^\n]*/, `${mark('settingssha', 'x')}\n${mark('settings', '{broken')}`);
    return r;
  };
  const r = await setupT3Environment(U, d.deps);
  assert.match(r.error, /cannot be read safely/);
});

test('a machine missing the GNU tools the setup relies on is refused before anything is written', async () => {
  const d = deps({ settings: {}, missing: ' sha256sum timeout' });
  const r = await setupT3Environment(W, d.deps);
  assert.match(r.error, /lacks sha256sum, timeout/);
  assert.equal(d.fake.calls.length, 1, 'only the inspection ran');
});

test('a key made for a T3 environment is never picked as this machine\'s own key by provision-client', () => {
  const made = keyForEnvironment({ gateway: { scope: 'lan' }, gatewayKeys: {} }, 'T3 w');
  assert.equal(Object.values(made.settings.gatewayKeys)[0].purpose, T3_KEY_PURPOSE);
  const chosen = chooseProvisionKey(made.settings, { scope: 'lan' });
  assert.equal(chosen.created, true, 'a fresh local key is made rather than reusing the environment\'s');
});

test('marks are found even when a login script printed something with no newline before them', () => {
  assert.deepEqual(parseMarkedOutput(`\u001b]0;title\u0007${mark('home', '/home/u')}`), { home: '/home/u' });
});

test('inspection output is parsed into the facts the plan needs', () => {
  const text = [
    mark('home', '/home/u'), mark('claude', '/home/u/.local/bin/claude'), mark('json', 'node'), mark('curl', 'yes'),
    mark('lease', 'symlink:/mnt/c/x/switchboard-lease'), mark('key', 'present'),
    mark('probe', 'http://127.0.0.1:8318 000'), mark('probe', 'http://172.20.0.1:8318 200'), mark('brokerfile', ''),
    mark('t3', 'yes'), mark('settings', '{"a":1}'), mark('settingssha', 'f00'),
    mark('wrapper', 't3-claude-old\nexport SWITCHBOARD_ACCOUNT=claude-default\n'), mark('hubsecret', 'usage-limit-source-x.bin'),
    mark('codex', 'signed-in'), mark('done', '1'),
  ].join('\n');
  const r = parseInspect(text);
  assert.deepEqual(r.broker, { url: 'http://172.20.0.1:8318', code: 200 });
  assert.deepEqual(r.wrappers, { 't3-claude-old': 'claude-default' });
  assert.deepEqual(r.settings, { a: 1 });
  assert.deepEqual(r.hubSecrets, ['usage-limit-source-x.bin']);
  assert.equal(parseInspect('nothing marked'), null, 'output without the done mark is no answer');
});

const writtenOpener = (calls) => {
  const apply = calls.find((c) => c.includes('emit xdgopen written'));
  if (!apply) return null;
  return Buffer.from(/put "\$xo" 755 '([^']+)'/.exec(apply)[1], 'base64').toString('utf8');
};

test('on WSL with Antigravity in use, the setup adds a browser opener where there is none, so its sign-in page can open', async () => {
  const d = deps({ settings: {}, xdgopen: 'none' }, { antigravity: true });
  const r = await setupT3Environment(U, d.deps, { prove: false });
  assert.equal(r.ok, true, r.error);
  assert.ok(r.steps.some((x) => /Installed a browser opener/.test(x)), r.steps.join('\n'));
  const text = writtenOpener(d.fake.calls);
  assert.equal(text, WSL_XDG_OPEN_SCRIPT);
  assert.match(text, /rundll32\.exe/, 'it hands the link to Windows');
});

test('the browser opener is never written over someone else\'s, nor where Antigravity is not used, nor off WSL', async () => {
  const theirs = deps({ settings: {}, xdgopen: 'other /usr/bin/xdg-open' }, { antigravity: true });
  const r = await setupT3Environment(U, theirs.deps, { prove: false });
  assert.equal(writtenOpener(theirs.fake.calls), null);
  assert.ok(r.steps.some((x) => x.includes('Left the browser opener there alone (/usr/bin/xdg-open)')), r.steps.join('\n'));
  const unused = deps({ settings: {}, xdgopen: 'none' }, { antigravity: false });
  await setupT3Environment(U, unused.deps, { prove: false });
  assert.equal(writtenOpener(unused.fake.calls), null);
  const ssh = deps({ settings: {}, xdgopen: 'none' }, { antigravity: true });
  await setupT3Environment(W, ssh.deps, { prove: false });
  assert.equal(writtenOpener(ssh.fake.calls), null, 'an ssh machine is not WSL, so rundll32 means nothing there');
});

test('Switchboard\'s own browser opener is brought up to date, by the start-up refresh too, and left alone when current', async () => {
  const old = deps({ key: 'present', probe: 200, settings: {}, xdgopen: 'ours 0000' });
  await setupT3Environment(U, old.deps, { refreshOnly: true });
  assert.equal(writtenOpener(old.fake.calls), WSL_XDG_OPEN_SCRIPT);
  const current = deps({ key: 'present', probe: 200, settings: {}, xdgopen: `ours ${sha256(WSL_XDG_OPEN_SCRIPT)}` }, { antigravity: true });
  await setupT3Environment(U, current.deps, { prove: false });
  assert.equal(writtenOpener(current.fake.calls), null);
});

// Lending Codex and Antigravity sign-ins (core/sign-in-lend.js) as part of a setup.

const codexMain = { id: 'codex-main', label: 'Main', relHome: '.codex', shadow: false };
const lentText = `{"tokens":{"refresh_token":"${LENT_CODEX_REFRESH_TOKEN}","account_id":"acct-1"}}\n`;

test('a setup lends this computer\'s Codex sign-in into the account\'s folder there, and counts it as signed in', async () => {
  const d = deps({ settings: { providerInstances: {} } }, { codexAccounts: [codexMain], codexLend: { 'codex-main': { accountId: 'acct-1', text: lentText } } });
  const target = { id: 'ssh:worker01', kind: 'ssh', name: 'worker01' };
  const r = await setupT3Environment(target, d.deps, { now: 0 });
  assert.equal(r.ok, true, r.error ?? r.steps.join('\n'));
  const apply = d.fake.calls.find((c) => c.includes('put()'));
  assert.ok(apply.includes('f="$HOME/.codex/auth.json"'));
  assert.ok(apply.includes(Buffer.from(lentText).toString('base64')), 'the copy goes over as base64, in the script on stdin');
  assert.ok(apply.indexOf('.codex/auth.json') < apply.indexOf('settings.json"'), 'before T3\'s settings, like every file its entries rely on');
  assert.deepEqual(r.codexLent, ['codex-main']);
  assert.deepEqual(r.signIns.map((x) => [x.provider, x.state, x.lent ?? false]), [['codex', 'signed-in', true]]);
  assert.ok(r.steps.some((x) => /Lent the Codex sign-in \(~\/\.codex\/auth\.json\); this computer keeps it renewed/.test(x)), r.steps.join('\n'));
  const remembered = rememberT3Environment({}, target, r, { now: 5 }).t3Environments['ssh:worker01'];
  assert.deepEqual(remembered.codexLent, ['codex-main'], 'the regular round knows to keep it current');
  assert.equal(remembered.codexLendAt, 5, 'the setup was the first send');
  assert.deepEqual(remembered.signInsMissing, []);
});

test('a Codex sign-in made there by hand is left alone, with how to switch it, and still listed as a sign-in to do', async () => {
  const d = deps({ settings: { providerInstances: {} }, codexLend: { '.codex': 'kept-own' } }, { codexAccounts: [codexMain], codexLend: { 'codex-main': { accountId: 'acct-1', text: lentText } } });
  const r = await setupT3Environment({ id: 'ssh:worker01', kind: 'ssh', name: 'worker01' }, d.deps, { now: 0 });
  assert.deepEqual(r.codexLent, []);
  assert.ok(r.steps.some((x) => /signed in there by hand, so it keeps working on its own\. To use the lent one instead, run "codex logout" there/.test(x)), r.steps.join('\n'));
  assert.notEqual(r.signIns.find((x) => x.provider === 'codex').state, 'signed-in');
});

test('Antigravity\'s sign-in is lent only into a machine with none, and not to the older program that keeps it elsewhere', async () => {
  const lend = { antigravity: true, antigravitySignIn: '{"token":{"refresh_token":"r"}}' };
  const target = { id: 'ssh:worker01', kind: 'ssh', name: 'worker01' };
  const fresh = deps({ settings: { providerInstances: {} } }, lend);
  const r = await setupT3Environment(target, fresh.deps, { now: 0 });
  const apply = fresh.fake.calls.find((c) => c.includes('put()'));
  assert.ok(apply.includes(`providers/antigravity/${antigravityProfileName('antigravity_1')}/antigravity-acp/antigravity-oauth-token`), 'the entry the setup added');
  assert.equal(r.antigravityLent, true);
  assert.deepEqual(r.signIns.map((x) => [x.provider, x.state]), [['antigravity', 'signed-in']]);

  const signedIn = deps({ settings: { providerInstances: {} }, agtoken: [`${antigravityProfileName('antigravity_1')}/antigravity-oauth-token`] }, lend);
  await setupT3Environment(target, signedIn.deps, { now: 0 });
  assert.ok(!signedIn.fake.calls.some((c) => c.includes('emit aglend')), 'a machine signed in already keeps its own sign-in');

  const old = deps({ settings: { providerInstances: {} }, agactive: 'agy_acp_server' }, lend);
  const r3 = await setupT3Environment(target, old.deps, { now: 0 });
  assert.ok(!old.fake.calls.some((c) => c.includes('emit aglend')));
  assert.ok(r3.steps.some((x) => /older Antigravity program/.test(x)), r3.steps.join('\n'));
});

test('the start-up refresh lends nothing: it only brings Switchboard\'s own files up to date', async () => {
  const d = deps({ settings: { providerInstances: {} }, lease: 'file:old' }, { codexAccounts: [codexMain], codexLend: { 'codex-main': { accountId: 'acct-1', text: lentText } }, antigravity: true, antigravitySignIn: '{}' });
  await setupT3Environment({ id: 'ssh:worker01', kind: 'ssh', name: 'worker01' }, d.deps, { refreshOnly: true });
  assert.ok(!d.fake.calls.some((c) => c.includes('codexlend') || c.includes('aglend')));
});

test('the lend script refuses a folder, account or profile that could change what it runs, and never carries a copy in plain text', () => {
  assert.throws(() => lendScriptLines({ codex: [{ relHome: '.codex; rm -rf ~', accountId: 'a', text: 'x' }] }), /unexpected Codex folder/);
  assert.throws(() => lendScriptLines({ codex: [{ relHome: '.codex', accountId: 'a"; x', text: 'x' }] }), /account id/);
  assert.throws(() => lendScriptLines({ antigravity: { profiles: ['../x'], text: 'x' } }), /folder name/);
  const script = codexLendScript([{ relHome: '.codex-t3/second', accountId: 'acct-2', text: 'secret-copy-text' }]);
  assert.ok(!script.includes('secret-copy-text'));
  assert.ok(!script.includes('account_id'), 'never matched by account: a Team workspace shares one id, so that would replace a colleague\'s sign-in');
  assert.match(script, /case "\$r" in \/mnt\/\*\) true/, 'never written into a Windows folder through a link');
});

test('a lent Codex sign-in that could not be sent, or that this computer can no longer renew, needs attention on the status line', () => {
  const env = { id: 'ssh:w', kind: 'ssh', name: 'w', lastOk: true, accounts: [], lastSetupAt: 1, codexLent: ['codex-main'], codexLendAt: 1 };
  const [ok] = t3EnvironmentStatus({ t3Environments: { 'ssh:w': env } }, { now: 60 * 60000 });
  assert.equal(ok.state, 'ok');
  assert.match(ok.detail, /lent Codex sign-in sent 1 h ago/);
  const failed = rememberCodexLend({ t3Environments: { 'ssh:w': env } }, 'ssh:w', { error: 'no answer', now: 1 });
  const [s1] = t3EnvironmentStatus(failed, { now: 2 * 60 * 60000 });
  assert.equal(s1.state, 'stale');
  assert.match(s1.detail, /the lent Codex sign-in could not be sent: no answer \(last sent 2 h ago\)/);
  const [s2] = t3EnvironmentStatus({ t3Environments: { 'ssh:w': env }, codexRenewals: { 'codex-main': { state: 'refused' } } }, { now: 60000 });
  assert.equal(s2.state, 'stale');
  assert.match(s2.detail, /Codex on this computer must be signed in again \(codex login\)/);
});
