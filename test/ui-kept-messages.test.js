import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments, withoutComments } from '../test-support/code-only.js';
import { lifter, makeDocument } from '../test-support/fake-card-page.js';
import { lift } from '../test-support/fake-page.js';

/**
 * Four small promises of the window and the Usage Monitor, each run through the page's own
 * code: the Usage Monitor keeps its status line when the answer has not changed, a private
 * update source with no GitHub CLI stays as a message until Dismiss, the Sign in offered
 * after adding an account is the add-account sign-in, and a folder that is already signed in
 * is only told so.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
// The window's helpers by the page's column-0 rule, a several-line const included.
const WINDOW = lift;
const MONITOR = lifter(pageWithoutComments(read('src', 'ui', 'usage-monitor.html')));
const tick = () => new Promise((r) => setImmediate(r));

test('the Usage Monitor keeps its status line when the answer is the same, and draws a new one when it changes', () => {
  const document = makeDocument();
  const sb = { flyoutAction: () => {} };
  const names = ['toneClass', 'statusShown', 'keptStatusLine', 'statusLineNode'];
  const page = new Function('document', 'sb', `${names.map(MONITOR).join('\n')}\nreturn { keptStatusLine };`)(document, sb);
  const answer = { text: 'Nothing needs you. Switching: off. Lending: off.', tone: 'ok', needed: false, show: null };
  const first = page.keptStatusLine(answer);
  assert.ok(first, 'a line is drawn');
  assert.equal(page.keptStatusLine({ ...answer }), first, 'the same answer keeps the very line, so a screen reader does not read it again');
  const changed = page.keptStatusLine({ text: '1 thing needs you: Claude Code Work is not signed in.', tone: 'warn', needed: true, show: { action: 'open:health?check=cred-claude-work' } });
  assert.notEqual(changed, first, 'a changed answer draws a new line');
  assert.equal(page.keptStatusLine({ text: '1 thing needs you: Claude Code Work is not signed in.', tone: 'warn', needed: true, show: { action: 'open:health?check=cred-claude-work' } }), changed);
  // And each paint of the panel takes its line from here.
  const monitor = withoutComments(read('src', 'ui', 'usage-monitor.html'));
  assert.match(monitor, /const statusLine = keptStatusLine\(model\.status\);\n\s+if \(statusLine\) body\.appendChild\(statusLine\);/);
  assert.doesNotMatch(monitor, /= statusLineNode\(model\.status\)/);
});

function updatePage(answer) {
  const notes = [];
  const toasts = [];
  const ver = { textContent: 'v1.0.0' };
  const globals = {
    $: (sel) => (sel === '#ver' ? ver : null),
    sb: { updateCheck: async () => answer },
    actionNote: (text, opts) => notes.push([text, opts]),
    toast: (t) => toasts.push(t),
    openRepoModal: () => notes.push(['repo']),
    showUpdateButton: () => notes.push(['button']),
  };
  const names = ['UPDATE_ERRORS', 'updateErrorNote', 'updateErrorText', 'manualUpdateCheck'];
  const page = new Function(...Object.keys(globals), `${names.map(WINDOW).join('\n')}\nreturn { manualUpdateCheck };`)(...Object.values(globals));
  return { ...page, notes, toasts };
}

test('a private update source with no GitHub CLI stays as a message until Dismiss, with nothing to copy', async () => {
  const page = updatePage({ error: 'no-gh' });
  await page.manualUpdateCheck();
  assert.deepEqual(page.toasts, [], 'not a toast that fades');
  assert.deepEqual(page.notes, [['This update source is private; updates need the GitHub CLI (gh) signed in.', { command: '' }]]);
  // A sign-in that is missing keeps its command on its own line.
  const auth = updatePage({ error: 'no-auth' });
  await auth.manualUpdateCheck();
  assert.equal(auth.notes[0][1].command, 'gh auth login');
  // And a plain answer is a toast.
  const fine = updatePage({ available: false });
  await fine.manualUpdateCheck();
  assert.deepEqual(fine.toasts, ['Switchboard is up to date.']);
});

function addPage(answer) {
  const calls = [];
  const notes = [];
  const toasts = [];
  const globals = {
    sb: {
      addAccount: async (id) => { calls.push(['addAccount', id]); return answer; },
      signin: async (...args) => { calls.push(['signin', ...args]); return { ok: true }; },
    },
    actionNote: (text, opts) => notes.push([text, opts]),
    toast: (t) => toasts.push(t),
    renderAccounts: () => calls.push(['renderAccounts']),
  };
  const page = new Function(...Object.keys(globals), `${['signInAdded', 'addToolAccount'].map(WINDOW).join('\n')}\nreturn { signInAdded, addToolAccount };`)(...Object.values(globals));
  return { ...page, calls, notes, toasts };
}

test('a folder already signed in is only told so; one that is not gets Sign in, the add-account sign-in', async () => {
  const account = { id: 'claude-home', label: 'Home' };
  const done = addPage({ ok: true, account, signedIn: true });
  await done.addToolAccount({ id: 'claude' });
  assert.deepEqual(done.toasts, ['Added "Home". Its folder is already signed in.']);
  assert.deepEqual(done.notes, [], 'no Sign in for a folder that needs none');

  const notYet = addPage({ ok: true, account, signedIn: false });
  await notYet.addToolAccount({ id: 'claude' });
  assert.deepEqual(notYet.toasts, []);
  assert.equal(notYet.notes.length, 1);
  assert.equal(notYet.notes[0][0], 'Added "Home". Its folder is not signed in yet: sign it in now, or later from its card.');
  assert.equal(notYet.notes[0][1].button.label, 'Sign in');
  await notYet.notes[0][1].button.run();
  await tick();
  // The same sign-in "+ Add account" starts, which asks what should happen when one runs out.
  assert.deepEqual(notYet.calls.filter((c) => c[0] === 'signin'), [['signin', 'claude-home', { added: true }]]);

  const unknown = addPage({ ok: true, account, signedIn: null });
  await unknown.addToolAccount({ id: 'claude' });
  assert.equal(unknown.notes[0][0], 'Added "Home". If its folder is not signed in yet, sign it in now or later from its card.');
});

test('the sign-in after adding an account is the add-account sign-in, and the main process says whether the folder is signed in', async () => {
  const page = addPage({ ok: true });
  await page.signInAdded('claude-home');
  assert.deepEqual(page.calls, [['signin', 'claude-home', { added: true }], ['renderAccounts']]);
  const main = withoutComments(read('src', 'main.js'));
  const from = main.indexOf("ipcMain.handle('sb:addAccount'");
  const handler = main.slice(from, main.indexOf('\n});', from));
  assert.match(handler, /return \{ ok: true, account, loginHint: def\.loginHint, signedIn: accountLoginState\(account\)\.signedIn \?\? null \};/, 'read from the folder itself');
});
