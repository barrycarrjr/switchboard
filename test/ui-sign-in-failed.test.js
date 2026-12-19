import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lift } from '../test-support/fake-page.js';

// The two helpers are lifted from the window's scripts and run here with a stand-in for the
// note that stays on screen, so what a refused Sign in says is read as the person reads it.
function load() {
  const notes = [];
  const make = new Function('actionNote', `${lift('ipcErrorText')}\n${lift('signInFailed')}\nreturn { ipcErrorText, signInFailed };`);
  return { notes, ...make((text) => notes.push(text)) };
}

test('a refused Sign in stays on screen in the main process\'s own words, without Electron\'s prefix', () => {
  const { notes, signInFailed } = load();
  signInFailed(new Error("Error invoking remote method 'sb:signin': Error: Codex is not installed on this computer, so there is nothing to sign in with yet. Install it first on the Tools page, then sign in."));
  assert.deepEqual(notes, ['Could not open sign-in. Codex is not installed on this computer, so there is nothing to sign in with yet. Install it first on the Tools page, then sign in.']);
});

test('a message without the prefix is left as it is', () => {
  const { ipcErrorText } = load();
  assert.equal(ipcErrorText(new Error('no such account: x')), 'no such account: x');
  assert.equal(ipcErrorText('plain text'), 'plain text');
});

test('every Sign in in the window reports a refusal through the one helper', async () => {
  const fs = await import('node:fs');
  for (const file of ['accounts.js', 'switching-list.js']) {
    const text = fs.readFileSync(new URL(`../src/ui/${file}`, import.meta.url), 'utf8');
    assert.equal(text.includes("toast('Could not open sign-in: '"), false, `${file} has no fading sign-in error left`);
  }
});
