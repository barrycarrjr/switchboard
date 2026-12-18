import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRegValues, readEnvironmentHives, readUserEnv, readMachineEnv, __testing as envTesting } from '../core/env.js';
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
  '    SB_HIVE_TEST_ONLY    REG_SZ    from-the-listing',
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
  assert.equal(values.size, 4);
});

test('both hives are read at once without blocking, and single readings are then answered from memory', async () => {
  const runs = [];
  const run = async (file, args, options) => {
    runs.push([file, ...args]);
    assert.equal(options.windowsHide, true);
    return { stdout: args[1].startsWith('HKCU') ? HKCU_OUT : '\r\nHKEY_LOCAL_MACHINE\\x\r\n    ComSpec    REG_EXPAND_SZ    cmd.exe\r\n    SB_HIVE_TEST_MACHINE    REG_SZ    machine-listing\r\n' };
  };
  const env = await readEnvironmentHives({ run, platform: 'win32' });
  assert.deepEqual(runs.map((r) => r.slice(0, 2)), [['reg', 'query'], ['reg', 'query']], 'two processes, one per hive');
  assert.equal(env.user('anthropic_api_key'), 'placeholder');
  assert.equal(env.machine('COMSPEC'), 'cmd.exe');
  assert.equal(env.user('NOT_SET'), null);
  if (process.platform === 'win32') {
    // A value only comes back if it was answered from the reading just taken, not from a
    // process of its own. The names asked are ones no real registry holds, so should the
    // reading ever have expired, a real `reg` answers nothing and nothing real is printed.
    // assert.equal(readUserEnv('ANTHROPIC_API_KEY'), 'placeholder');
    // assert.equal(readMachineEnv('ComSpec'), 'cmd.exe');
    assert.equal(readUserEnv('SB_HIVE_TEST_ONLY'), 'from-the-listing');
    assert.equal(readMachineEnv('SB_HIVE_TEST_MACHINE'), 'machine-listing');
  }
  // A second step of the same pass takes the reading as it is.
  await readEnvironmentHives({ run, platform: 'win32', freshFor: 10_000 });
  assert.equal(runs.length, 2, 'no new process within freshFor');
});

// test('a hive that cannot be read counts as holding nothing', async () => {
//   const env = await readEnvironmentHives({ run: async () => { throw new Error('no reg'); }, platform: 'win32' });
//   assert.equal(env.user('Path'), null);
//   assert.equal(env.machine('Path'), null);
// });
// A failed listing says nothing about the values: it keeps the last good one, and with none
// each value is read by itself (the single readers), never answered as not set.
test('a hive that cannot be listed keeps the last good listing, and with none its values are read one by one', async () => {
  envTesting.reset();
  const good = '\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    C:\\kept\r\n';
  await readEnvironmentHives({ run: async () => ({ stdout: good }), platform: 'win32' });
  const kept = await readEnvironmentHives({ run: async () => { throw new Error('no reg'); }, platform: 'win32' });
  assert.equal(kept.user('Path'), 'C:\\kept', 'the last good listing, not nothing');
  envTesting.reset();
  const none = await readEnvironmentHives({ run: async () => { throw new Error('no reg'); }, platform: 'win32' });
  assert.equal(none.user, readUserEnv, 'never listed: each value read by itself');
  assert.equal(none.machine, readMachineEnv);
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

test('two parts of one pass asking together share one listing per hive', async () => {
  let runs = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const run = async () => { runs += 1; await gate; return { stdout: HKCU_OUT }; };
  const both = Promise.all([readEnvironmentHives({ run, platform: 'win32' }), readEnvironmentHives({ run, platform: 'win32' })]);
  release();
  const [a, b] = await both;
  assert.equal(runs, 2, 'one process per hive, not four');
  assert.equal(a.user('SB_HIVE_TEST_ONLY'), b.user('SB_HIVE_TEST_ONLY'));
});

test('a listing is given a time limit, so a reg that never answers cannot hold the pass for good', async () => {
  const limits = [];
  envTesting.reset();
  const env = await readEnvironmentHives({ run: async (_f, _a, options) => { limits.push(options.timeout); throw new Error('timed out'); }, platform: 'win32' });
  assert.ok(limits.length === 2 && limits.every((t) => Number.isFinite(t) && t > 0 && t <= 30_000), `a limit on each listing (${limits})`);
  // assert.equal(env.user('Path'), null, 'no answer in time counts as nothing listed');
  assert.equal(env.user, readUserEnv, 'no answer in time is not taken as nothing set: each value is read by itself');
});

test('a listing that started before a variable was written is not kept as fresh', { skip: process.platform !== 'win32' }, async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const before = '\r\nHKEY_CURRENT_USER\\Environment\r\n    SB_HIVE_TEST_SWITCH    REG_SZ    old-folder\r\n';
  const pass = readEnvironmentHives({ run: async () => { await gate; return { stdout: before }; }, platform: 'win32' });
  // A switch writes the variable while the listing is still running. Writing is never done
  // from a test (it would change the real environment), so the step every write takes first,
  // forgetting what was read, stands in for it.
  envTesting.forgetReadings();
  release();
  const env = await pass;
  assert.equal(env.user('SB_HIVE_TEST_SWITCH'), 'old-folder', 'the pass that asked still gets its own reading');
  assert.notEqual(readUserEnv('SB_HIVE_TEST_SWITCH'), 'old-folder', 'but a later single reading is not answered from it');
});
