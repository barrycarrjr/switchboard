import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS } from '../core/accounts.js';
import { ANTIGRAVITY_NO_CLI_NOTE, ANTIGRAVITY_SIGNED_OUT_NOTE, USAGE_NOT_REPORTED, antigravityUsage, reportsUsage, usageReadings, usageReporting } from '../core/usage-reading.js';

/**
 * The one answer to "does Switchboard read this tool's usage, and what does it hold": the
 * account cards, the Switching list and the tray menu all take it from core/usage-reading.js.
 */

test('a tool reports usage exactly when Switchboard has a reader for it, Antigravity included', () => {
  assert.equal(reportsUsage('claude'), true);
  assert.equal(reportsUsage('codex'), true);
  assert.equal(reportsUsage('antigravity'), true, 'read from its own command-line tool');
  assert.equal(reportsUsage('gemini'), false);
  assert.equal(reportsUsage('qwen'), false);
  assert.equal(reportsUsage('nonsense'), false);
  for (const p of Object.values(PROVIDERS)) assert.equal(reportsUsage(p.id), Boolean(p.quota), p.id);
});

test('a tool that reports no usage says so with the vendor\'s own reason, and one that does says nothing', () => {
  assert.deepEqual(usageReporting('claude'), { reported: true, title: null, note: null });
  assert.deepEqual(usageReporting('antigravity'), { reported: true, title: null, note: null });
  assert.deepEqual(usageReporting('gemini'), { reported: false, title: USAGE_NOT_REPORTED, note: PROVIDERS.gemini.quotaNote });
  assert.deepEqual(usageReporting('qwen'), { reported: false, title: 'Usage not reported', note: PROVIDERS.qwen.quotaNote });
  assert.deepEqual(usageReporting('nonsense'), { reported: false, title: 'Usage not reported', note: 'This tool has no usage reading Switchboard can read.' }, 'no reason known, so a plain one');
});

test('the readings are the accounts\' with Antigravity\'s one reading filed under its account', () => {
  const quotas = { 'claude-work': { windows: [] } };
  const ag = { windows: [{ key: 'week', usedPercent: 4 }] };
  assert.deepEqual(usageReadings({ quotas, antigravityQuota: ag }), { 'claude-work': { windows: [] }, antigravity: ag });
  assert.equal(usageReadings({ quotas }), quotas, 'no Antigravity reading, nothing added');
  assert.deepEqual(quotas, { 'claude-work': { windows: [] } }, 'the tray\'s own readings are left as they were');
  assert.deepEqual(usageReadings(), {});
});

test('Antigravity\'s usage is read only through its command-line tool, signed in, and both its card and its row say why when it is not', () => {
  assert.deepEqual(antigravityUsage({ cliInstalled: true, signedIn: true }), { reported: true, title: null, note: null });
  // The desktop app alone, signed in: nothing Switchboard can read the usage with.
  assert.deepEqual(antigravityUsage({ appInstalled: true, cliInstalled: false, signedIn: true }), { reported: false, title: USAGE_NOT_REPORTED, note: ANTIGRAVITY_NO_CLI_NOTE });
  assert.deepEqual(antigravityUsage({ cliInstalled: true, signedIn: false }), { reported: false, title: USAGE_NOT_REPORTED, note: ANTIGRAVITY_SIGNED_OUT_NOTE });
  assert.deepEqual(antigravityUsage(), { reported: false, title: USAGE_NOT_REPORTED, note: ANTIGRAVITY_NO_CLI_NOTE });
  // The answer for the tool takes what was found on this computer when the caller has it.
  assert.deepEqual(usageReporting('antigravity', { antigravity: { cliInstalled: false, signedIn: true } }), antigravityUsage({ cliInstalled: false, signedIn: true }));
  assert.deepEqual(usageReporting('antigravity', { antigravity: null }), { reported: true, title: null, note: null }, 'nothing found yet');
  assert.deepEqual(usageReporting('gemini', { antigravity: { cliInstalled: true, signedIn: true } }).reported, false, 'another tool is not changed by it');
});
