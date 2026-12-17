import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS } from '../core/accounts.js';
import { USAGE_NOT_REPORTED, reportsUsage, usageReadings, usageReporting } from '../core/usage-reading.js';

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
