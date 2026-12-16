import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionSummary } from '../core/attention.js';

test('nothing needs the person when every check is green or only a note', () => {
  const r = attentionSummary({ checks: [
    { id: 'billing-override', level: 'ok', title: 'No API key overriding subscription billing' },
    { id: 'ollama', level: 'info', title: 'Ollama service not running' },
    { id: 'stray-account-gemini', level: 'info', title: 'Gemini CLI is not installed' },
  ] });
  assert.deepEqual(r, { needed: false, count: 0, items: [] });
});

test('a warning or a failure needs the person, and each one is counted', () => {
  const r = attentionSummary({ checks: [
    { id: 'cred-claude-work', level: 'warn', title: 'Claude Code "Work" is not signed in' },
    { id: 'ollama', level: 'info', title: 'Ollama service not running' },
    { id: 'billing-override-ANTHROPIC_API_KEY', level: 'bad', title: 'ANTHROPIC_API_KEY would override subscription billing' },
    { id: 'lane-token-missing-lane-1', level: 'warn', title: 'Work has no approval (setup token) yet' },
  ] });
  assert.equal(r.needed, true);
  assert.equal(r.count, 3);
  assert.equal(r.items[0].level, 'bad', 'the worst comes first');
  assert.deepEqual(r.items.map((i) => i.id).sort(), ['billing-override-ANTHROPIC_API_KEY', 'cred-claude-work', 'lane-token-missing-lane-1']);
});

test('no checks, or an answer that is not a list, reads as nothing to do rather than failing', () => {
  assert.deepEqual(attentionSummary(), { needed: false, count: 0, items: [] });
  assert.deepEqual(attentionSummary({ checks: null }), { needed: false, count: 0, items: [] });
  assert.deepEqual(attentionSummary({ checks: [null, { level: 'warn' }] }).count, 1);
});

test('the answer carries only the check id, level and title, never its detail text', () => {
  const r = attentionSummary({ checks: [{ id: 'x', level: 'warn', title: 'T', detail: 'D', fix: { action: 'a' } }] });
  assert.deepEqual(r.items, [{ id: 'x', level: 'warn', title: 'T' }]);
});
