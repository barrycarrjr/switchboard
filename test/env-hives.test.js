import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRegValues, readEnvironmentHives, readUserEnv, readMachineEnv } from '../core/env.js';
import { runChecksWithoutBlocking } from '../core/doctor.js';

/**
 * The health checks read many registry variables. Read one by one, each started a `reg` and
 * waited for it, holding the main process on every pass of the tray's timer. These tests pin
 * the reading that replaces it: both hives at once, in processes that do not block, then
 * every single reading answered from memory. No real `reg` is run: the process is a stand-in.
 */

const HKCU_OUT = [
  '',
  'HKEY_CURRENT_USER\\Environment',
  '    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\tools',
  '    ANTHROPIC_API_KEY    REG_SZ    placeholder',
  '    Empty Value    REG_SZ    ',
  '    Count    REG_DWORD    0x1',
  '    (Default)    REG_SZ    ignored',
  'HKEY_CURRENT_USER\\Environment\\Sub',
  '',
].join('\r\n');

test('every string value of a hive is read from one listing, by name in any case', () => {
  const values = parseRegValues(HKCU_OUT);
  assert.equal(values.get('path'), '%USERPROFILE%\\bin;C:\\tools');
  assert.equal(values.get('anthropic_api_key'), 'placeholder');
  assert.equal(values.get('empty value'), '');
  assert.equal(values.has('count'), false, 'a number is not a string value, as a single reading leaves it out');
  assert.equal(values.has('(default)'), false);
  assert.equal(values.size, 3);
});

test('both hives are read at once without blocking, and single readings are then answered from memory', async () => {
  const runs = [];
  const run = async (file, args, options) => {
    runs.push([file, ...args]);
    assert.equal(options.windowsHide, true);
    return { stdout: args[1].startsWith('HKCU') ? HKCU_OUT : '\r\nHKEY_LOCAL_MACHINE\\x\r\n    ComSpec    REG_EXPAND_SZ    cmd.exe\r\n' };
  };
  const env = await readEnvironmentHives({ run, platform: 'win32' });
  assert.deepEqual(runs.map((r) => r.slice(0, 2)), [['reg', 'query'], ['reg', 'query']], 'two processes, one per hive');
  assert.equal(env.user('anthropic_api_key'), 'placeholder');
  assert.equal(env.machine('COMSPEC'), 'cmd.exe');
  assert.equal(env.user('NOT_SET'), null);
  if (process.platform === 'win32') {
    // The real `reg` here is a stand-in that answers nothing, so a value only comes back if
    // it was answered from the reading just taken, not from a process of its own.
    assert.equal(readUserEnv('ANTHROPIC_API_KEY'), 'placeholder');
    assert.equal(readMachineEnv('ComSpec'), 'cmd.exe');
  }
  // A second step of the same pass takes the reading as it is.
  await readEnvironmentHives({ run, platform: 'win32', freshFor: 10_000 });
  assert.equal(runs.length, 2, 'no new process within freshFor');
});

test('a hive that cannot be read counts as holding nothing', async () => {
  const env = await readEnvironmentHives({ run: async () => { throw new Error('no reg'); }, platform: 'win32' });
  assert.equal(env.user('Path'), null);
  assert.equal(env.machine('Path'), null);
});

test('the checks take the registry from that reading, read before anything else in the pass', async () => {
  const order = [];
  const checks = await runChecksWithoutBlocking({
    accounts: [{ id: 'claude-work', provider: 'claude', label: 'Work', home: 'x' }],
    loginStateOf: async () => { order.push('sign-in'); return { signedIn: true, level: 'ok' }; },
    settings: {},
    detect: async () => { order.push('detect'); return [{ id: 'claude', installed: true }]; },
    readHives: async () => { order.push('registry'); return { user: (n) => (n === 'ANTHROPIC_API_KEY' ? 'placeholder' : null), machine: () => null }; },
    extra: { t3LeaseSha: null, t3LocalFolders: null },
  });
  assert.equal(order[0], 'registry');
  assert.ok(checks.some((c) => c.id === 'billing-override-ANTHROPIC_API_KEY' && c.level === 'bad'), 'the key found in the reading is reported');
});
