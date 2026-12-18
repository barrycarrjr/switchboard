import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';
import { withoutComments } from '../test-support/code-only.js';
import { loadPage, all } from '../test-support/fake-page.js';
import { commandError, isMarked, windowFailure } from '../core/command-text.js';
import { signOutAccount } from '../core/signout.js';
import { saveRulesSources } from '../core/rules-sync.js';
import { restoreRuleVersion } from '../core/rules-history.js';
import { TOOLS } from '../core/providers.js';

/**
 * A command to type never reaches the window in a toast, which fades before it can be typed.
 * Words from core that hold one are marked where they are made (core/command-text.js): the
 * command apart from the words, and the window's own words. These tests read every core file
 * for an error or a result that holds a command and is neither marked nor explained, run the
 * ones that reach the window, and run the page's side of the mark.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROGRAMS = [...new Set([...TOOLS.map((t) => t.bin).filter(Boolean), 'switchboard', 'gh', 'git', 'npm', 'npx', 'wsl', 'winget', 'setx', 'powershell'])];
const COMMAND = new RegExp(`(^|[^\\w-])(${PROGRAMS.join('|')}) (-{1,2})?[a-z][a-z-]*`);

// Lines in core that hold a command in an error or a result and are not marked, each with
// why it never puts a command in front of the window in a toast.
const EXPLAINED = [
  // The window's own words for a health check are `windowDetail`, which holds no command;
  // `detail` is what `switchboard doctor` prints (test/doctor.test.js checks both).
  { file: 'doctor.js', line: /^\s+detail: `/, why: 'the window shows windowDetail' },
  // "codex usage endpoint" names the vendor's usage service in a log line, not a command.
  { file: 'quota.js', line: /(codex|copilot) usage endpoint/, why: 'words about a service, not a command' },
  // A sign-out that could not finish: the window shows windowDetail in a message that stays,
  // with Open terminal on that account, never a command to copy (test below).
  { file: 'signout.js', line: /^\s+detail: `\$\{def\.name\} could not complete its sign-out/, why: 'the window shows windowDetail with Open terminal on that account' },
  // "Check npm and registry access" names npm, the program, in words; there is no command.
  { file: 'ollama.js', line: /Private Pi install failed\. Check npm and registry access\./, why: 'words about npm, not a command' },
];

/** The command in a line, outside the brackets the window keeps for the command line's name for a thing. */
function commandOutsideBrackets(line) {
  // "(switchboard keys rename)": the command line's name for what the window just named,
  // given once in brackets as every page does (README, "Names in the window").
  const bare = line.replace(/\((switchboard|gh) [^()]*\)/g, '');
  return COMMAND.test(bare);
}

test('every error or result in core that holds a command is marked for the window, or explained', () => {
  const offenders = [];
  for (const file of fs.readdirSync(path.join(root, 'core')).filter((f) => f.endsWith('.js'))) {
    const lines = withoutComments(fs.readFileSync(path.join(root, 'core', file), 'utf8')).split('\n');
    lines.forEach((line, i) => {
      if (!/(new Error\(|commandError\(|\bdetail: |\berror: |\breason: )/.test(line)) return;
      if (!commandOutsideBrackets(line)) return;
      // Marked: the error is made by commandError, or the result carries the command apart
      // and the window's words, within the same few lines.
      const near = lines.slice(Math.max(0, i - 2), i + 6).join('\n');
      if (/commandError\(/.test(near) && /windowText: /.test(near)) return;
      if (/\bcommand: /.test(near) && /windowDetail: /.test(near)) return;
      if (EXPLAINED.some((e) => e.file === file && e.line.test(line))) return;
      offenders.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('a marked error crosses to the window as its own words, with the command apart', () => {
  const e = commandError('no saved version 4 of x.md; list them with: switchboard rules history <file>', { windowText: 'That saved copy of x.md is no longer there.' });
  assert.equal(isMarked(e), true);
  assert.equal(isMarked(new Error('plain')), false);
  assert.deepEqual(windowFailure(e), { ok: false, error: 'That saved copy of x.md is no longer there.', command: null });
  assert.deepEqual(windowFailure(commandError('x', { command: 'claude auth logout', windowText: 'Run this:' })), { ok: false, error: 'Run this:', command: 'claude auth logout' });
});

// test('a sign-out that could not finish gives its command apart from the window\'s words', async () => {
test('a sign-out that could not finish offers a terminal on that same account, and no command to copy', async () => {
  const home = tempDir('sb-ct-');
  fs.writeFileSync(path.join(home, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r' } }));
  const account = { id: 'acct-1', provider: 'claude', label: 'Work', home };
  const r = await signOutAccount(account, { runImpl: async () => { throw new Error('could not start'); }, executable: 'claude' });
  assert.equal(r.ok, false);
  // assert.equal(r.command, 'claude auth logout');
  // assert.doesNotMatch(r.windowDetail, COMMAND, 'the window\'s words hold no command');
  // Copied into an ordinary terminal, a bare logout would sign out whichever account that
  // terminal uses; the window offers Open terminal on this account instead.
  assert.equal(r.command, undefined, 'nothing to copy');
  assert.deepEqual(r.openTerminal, { bin: 'claude', accountId: 'acct-1' });
  assert.equal(r.windowDetail, 'Claude Code could not finish signing out Work. Open a terminal on Work and type claude auth logout there: that terminal uses Work\'s folder.');
  assert.match(r.detail, /claude auth logout/, 'the command line still prints it in its line');
});

test('the window\'s message for a sign-out that could not finish opens a terminal on that account', async () => {
  const notes = [];
  const toasts = [];
  const terminals = [];
  const result = { ok: false, detail: 'x', windowDetail: 'Claude Code could not finish signing out Work.', openTerminal: { bin: 'claude', accountId: 'acct-1' } };
  // The card's own sign-out, lifted from the page as it runs inside accountCard.
  const page = withoutComments(fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8'));
  const from = page.indexOf('  const signOutAccount = async () => {');
  const body = page.slice(from, page.indexOf('\n  };\n', from) + 5);
  const signOut = new Function('confirm', 'sb', 'actionNote', 'toast', 'renderAccounts', 'isDefault', 'a', 'p', `${body}\nreturn signOutAccount;`)(
    () => true,
    { signout: async () => result, openTerminal: async (...args) => { terminals.push(args); } },
    (text, opts) => notes.push([text, opts]),
    (t) => toasts.push(t),
    () => {},
    false,
    { id: 'acct-1', label: 'Work' },
    { name: 'Claude Code' },
  );
  await signOut();
  assert.equal(notes.length, 1);
  assert.equal(notes[0][0], 'Claude Code could not finish signing out Work.');
  assert.equal(notes[0][1].command, undefined, 'no command to copy');
  assert.equal(notes[0][1].button.label, 'Open terminal');
  await notes[0][1].button.run();
  assert.deepEqual(terminals, [['claude', 'acct-1']], 'the terminal opens on that account, not on the one new terminals use');
  assert.deepEqual(toasts, []);
});

test('a rule file outside the shared AI folder, and a saved copy that is gone, are worded for the window without a command', () => {
  const shared = tempDir('sb-ct-');
  const outside = path.join(tempDir('sb-ct-'), 'rules.md');
  fs.writeFileSync(outside, '# rules\n');
  let err = null;
  try {
    saveRulesSources([outside], path.join(tempDir('sb-ct-'), 'customizations.json'), { sharedFolder: shared, home: shared });
  } catch (e) { err = e; }
  assert.ok(err, 'refused');
  assert.equal(isMarked(err), true);
  assert.match(err.message, /switchboard settings shared-folder/, 'the command line keeps its command');
  assert.doesNotMatch(err.windowText, COMMAND);
  assert.match(err.windowText, /choose another shared AI folder above/);
  let gone = null;
  try { restoreRuleVersion(path.join(shared, 'rules.md'), '99', { dir: tempDir('sb-ct-') }); } catch (e) { gone = e; }
  assert.ok(gone && isMarked(gone), 'a missing saved copy is marked');
  assert.doesNotMatch(gone.windowText, COMMAND);
});

test('the page shows a marked failure in a message that stays, with the command on its own line, and no toast', async () => {
  const notes = [];
  const toasts = [];
  const page = loadPage(['failureNote', 'sharedFolderAction'], ['failureNote', 'sharedFolderAction'], { globals: { actionNote: (text, opts) => notes.push([text, opts]), toast: (t) => toasts.push(t) } });
  assert.equal(page.failureNote({ ok: true }), false);
  assert.equal(page.failureNote({ ok: false }), false, 'a cancelled pick says nothing');
  let redrawn = 0;
  const run = page.sharedFolderAction(() => { redrawn += 1; });
  await run(null, async () => ({ ok: false, error: 'This rule file is outside the shared AI folder.', command: null }), () => 'Rule file added.');
  await run(null, async () => ({ ok: false, error: 'Run this:', command: 'switchboard settings shared-folder ~/.ai' }), () => 'Rule file added.');
  assert.deepEqual(notes, [['This rule file is outside the shared AI folder.', { command: '' }], ['Run this:', { command: 'switchboard settings shared-folder ~/.ai' }]]);
  assert.deepEqual(toasts, []);
  assert.equal(redrawn, 2);
});

test('Restore, and every shared-folder action, says a sync that failed after it with the not-working edge, never as done', async () => {
  const said = [];
  const page = loadPage(['failureNote', 'sharedFolderAction'], ['sharedFolderAction'], { globals: { actionNote: () => {}, toast: (t, tone) => said.push([t, tone]) } });
  const run = page.sharedFolderAction(() => {});
  const restored = () => 'Restored and synced to every tool.';
  // sb:rulesRestore answers the sync's own result: an error with no `ok: false` when it failed.
  await run(null, async () => ({ restored: true, error: 'A rule file is missing: X:/rules/global.md', targets: [] }), restored);
  await run(null, async () => ({ restored: true, targets: [{ action: 'failed', file: 'X:/one/AGENTS.md' }, { action: 'written', file: 'X:/two/CLAUDE.md' }] }), restored);
  await run(null, async () => ({ restored: true, targets: [{ action: 'written', file: 'X:/two/CLAUDE.md' }] }), restored);
  assert.deepEqual(said, [
    ['A rule file is missing: X:/rules/global.md', 'bad'],
    ['Could not write 1 rules file: X:/one/AGENTS.md', 'bad'],
    ['Restored and synced to every tool.', 'ok'],
  ]);
});

test('the window sends every result and failure core marks through the message that stays', () => {
  const page = withoutComments(fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8'));
  // assert.match(page, /if \(result && result\.command\) actionNote\(result\.windowDetail \|\| result\.detail, \{ command: result\.command \}\);\n\s+else toast\(result\.detail\);/, 'sign-out');
  // assert.match(page, /if \(result && result\.openTerminal\) \{\n\s+actionNote\(result\.windowDetail \|\| result\.detail, \{ button: \{ label: 'Open terminal', run: \(\) => sb\.openTerminal\(result\.openTerminal\.bin, a\.id\) \} \}\);\n\s+\} else toast\(result\.detail\);/, 'sign-out');
  assert.match(page, /if \(result && result\.openTerminal\) \{\n\s+actionNote\(result\.windowDetail \|\| result\.detail, \{ button: \{ label: 'Open terminal', run: \(\) => sb\.openTerminal\(result\.openTerminal\.bin, a\.id\) \} \}\);\n\s+\} else toast\(result\.detail, result && result\.ok === false \? 'bad' : 'ok'\);/, 'sign-out');
  assert.match(page, /toast\('Rule file added and synced to every tool\.', 'ok'\);\n\s+\} else failureNote\(r\);/, 'Set up\'s Choose a rule file');
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  for (const channel of ['sb:rulesAddSource', 'sb:rulesSetSources', 'sb:rulesRestore']) {
    const from = main.indexOf(`ipcMain.handle('${channel}'`);
    const handler = main.slice(from, main.indexOf('\n});', from));
    assert.match(handler, /if \(isMarked\(e\)\) return (\{ \.\.\.sharedFolderSnapshot\(\), \.\.\.windowFailure\(e\) \}|windowFailure\(e\));\n\s+throw e;/, channel);
  }
  // Nothing is left for the page to guess: it never looks for a command in words itself.
  assert.doesNotMatch(page, /COMMAND_IN_WORDS|looksLikeCommand/);
  assert.equal(typeof all, 'function');
});
