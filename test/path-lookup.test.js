import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createPathLookup, uniqueDirs, KEEP_MS, withLaunchPath, withPathDirs } from '../core/path-lookup.js';

/**
 * Where a command is on PATH, answered from one listing of the PATH folders that every lookup
 * shares (core/path-lookup.js). The folders here are made up and read through a stand-in, so
 * the tests count every folder read.
 */

const file = (name) => ({ name, isDirectory: () => false });
const folder = (name) => ({ name, isDirectory: () => true });

function machine(contents) {
  const reads = [];
  let clock = 1_000_000;
  const lookup = createPathLookup({
    dirs: async () => Object.keys(contents),
    readdir: async (dir) => {
      reads.push(dir);
      if (!contents[dir]) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return contents[dir];
    },
    now: () => clock,
    platform: 'win32',
  });
  return { lookup, reads, advance: (ms) => { clock += ms; } };
}

test('every tool is answered from one read of each PATH folder', async () => {
  const m = machine({ 'C:\\a': [file('claude.exe'), file('other.txt')], 'C:\\b': [file('codex.cmd')], 'C:\\gone': null });
  const found = await m.lookup.findAll(['claude', 'codex', 'gemini', 'qwen', 'amp']);
  assert.deepEqual(found, { claude: path.join('C:\\a', 'claude.exe'), codex: path.join('C:\\b', 'codex.cmd'), gemini: null, qwen: null, amp: null });
  assert.deepEqual(m.reads.sort(), ['C:\\a', 'C:\\b', 'C:\\gone'], 'one read per folder for all five, a missing folder holding nothing');
});

test('lookups asked together share one listing, kept for a minute, and read again after it or after a forget', async () => {
  const m = machine({ 'C:\\a': [file('claude.exe')] });
  await Promise.all([m.lookup.find('claude'), m.lookup.find('codex'), m.lookup.find('claude')]);
  assert.equal(m.reads.length, 1, 'asked at once, read once');
  m.advance(KEEP_MS - 1);
  await m.lookup.find('codex');
  assert.equal(m.reads.length, 1, 'still kept just under a minute later');
  m.advance(2);
  await m.lookup.find('codex');
  assert.equal(m.reads.length, 2, 'read again once a minute has passed');
  m.lookup.forget();
  await m.lookup.find('codex');
  assert.equal(m.reads.length, 3, 'and at once after a forget');
  assert.equal(KEEP_MS, 60_000);
});

test('a listing that started before a forget answers its caller but is not kept', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let reads = 0;
  const lookup = createPathLookup({ dirs: async () => ['C:\\a'], readdir: async () => { reads += 1; await gate; return [file('claude.exe')]; }, platform: 'win32' });
  const early = lookup.find('claude');
  await new Promise((resolve) => setImmediate(resolve));
  lookup.forget();
  release();
  assert.ok(await early);
  await lookup.find('claude');
  assert.equal(reads, 2, 'the listing from before the forget was not kept');
});

test('on Windows the first launchable copy wins, as where.exe with preferredExecutablePath chose it', async () => {
  const m = machine({
    'C:\\npm': [file('codex'), file('gemini.ps1')],
    'C:\\later': [file('codex.cmd'), file('claude.cmd'), file('claude.exe')],
    'C:\\shims': [file('amp'), folder('qwen.exe')],
  });
  const found = await m.lookup.findAll(['codex', 'claude', 'amp', 'qwen', 'gemini', 'CODEX']);
  assert.equal(found.codex, path.join('C:\\later', 'codex.cmd'), 'an extensionless shim earlier on PATH is passed over for a launchable copy');
  assert.equal(found.claude, path.join('C:\\later', 'claude.exe'), 'within a folder the .exe comes first, as PATHEXT lists it');
  assert.equal(found.amp, path.join('C:\\shims', 'amp'), 'with no launchable copy anywhere, the copy there is');
  assert.equal(found.qwen, null, 'a folder of that name is not a command');
  assert.equal(found.gemini, null, 'a PowerShell script is not something where.exe finds');
  assert.equal(found.CODEX, path.join('C:\\later', 'codex.cmd'), 'names on Windows ignore case');
});

test('PATH folders are taken in order, each once, ignoring case on Windows', () => {
  assert.deepEqual(uniqueDirs(['C:\\a;C:\\B;;"C:\\c"', 'c:\\A;C:\\d'], 'win32'), ['C:\\a', 'C:\\B', 'C:\\c', 'C:\\d']);
  assert.deepEqual(uniqueDirs(['/a:/b', '/A:/b'], 'linux'), ['/a', '/b', '/A']);
});

test("a lookup for a command started by bare name looks only in this process's own PATH; every other lookup also in the persisted one", async () => {
  const contents = { 'C:\\own': [file('codex.cmd')], 'C:\\added-later': [file('claude.cmd'), file('codex.exe')] };
  const lookup = createPathLookup({
    dirs: async () => ({ own: ['C:\\own'], persisted: ['C:\\OWN', 'C:\\added-later'] }),
    readdir: async (dir) => contents[dir] ?? [],
    platform: 'win32',
  });
  assert.equal(await lookup.find('claude'), path.join('C:\\added-later', 'claude.cmd'), 'a folder an installer added after start is searched');
  assert.equal(await lookup.find('claude', { ownPathOnly: true }), null, 'but not for a command run by bare name from this process');
  assert.equal(await lookup.find('codex', { ownPathOnly: true }), path.join('C:\\own', 'codex.cmd'));
  assert.equal((await lookup.listing()).folders.length, 2, 'a folder on both lists is read once');
});

test('the listing keeps its own time, read from the clock when it is read', async () => {
  const realNow = Date.now;
  let reads = 0;
  const lookup = createPathLookup({ dirs: async () => ['C:\\a'], readdir: async () => { reads += 1; return []; }, platform: 'win32' });
  try {
    const first = await lookup.listing();
    assert.equal(await lookup.listing(), first, 'the same listing while it is kept');
    const at = first.at;
    Date.now = () => at + KEEP_MS;
    assert.notEqual(await lookup.listing(), first, 'a minute after it was read, a new one');
    assert.equal(reads, 2);
  } finally {
    Date.now = realNow;
  }
});

test('a terminal gets one PATH, whatever case the variable was spelled in', () => {
  const env = withPathDirs({ Path: 'C:\\old', PATH: 'C:\\older', path: 'C:\\oldest', CODEX_HOME: 'C:\\acct' }, ['C:\\a', 'C:\\b'], 'win32');
  assert.deepEqual(env, { CODEX_HOME: 'C:\\acct', Path: 'C:\\a;C:\\b' });
});

test('a terminal is given the persisted PATH after its own, so a tool installed after Switchboard started is found by name', async () => {
  const env = await withLaunchPath({ Path: 'C:\\Windows', X: '1' }, {
    platform: 'win32',
    dirs: async () => ({ own: ['C:\\Windows'], persisted: ['c:\\windows', 'D:\\tools\\npm'] }),
  });
  assert.deepEqual(env, { X: '1', Path: 'C:\\Windows;D:\\tools\\npm' });
});

test('a PATH the caller already set is kept first, ahead of the persisted one', async () => {
  const env = await withLaunchPath({ PATH: 'E:\\mine;C:\\Windows' }, {
    platform: 'win32',
    dirs: async () => ({ own: ['C:\\Windows'], persisted: ['D:\\tools\\npm'] }),
  });
  assert.deepEqual(env, { Path: 'E:\\mine;C:\\Windows;D:\\tools\\npm' });
});
