import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { withoutComments } from '../test-support/code-only.js';

// How src/main.js and src/preload.cjs use core/account-cards.js. main.js needs Electron to
// run, so these lines are read at source, with comments taken out, so that a pinned line
// that is commented out fails here. Blocks are compared whole: a line such as
// `detached: true,` appears in several handlers, so only the whole block proves it is still
// in the one that opens a sign-in.
const MAIN = withoutComments(fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8'));
const PRELOAD = withoutComments(fs.readFileSync(new URL('../src/preload.cjs', import.meta.url), 'utf8'));
const START = MAIN.slice(MAIN.indexOf('app.whenReady().then(async () => {'));
const has = (text, line, why) => assert.ok(text.includes(line), `${why}: ${line}`);

/** The text from a line starting `head` to the first line after it that is exactly `end`. */
function block(text, head, end) {
  const at = text.indexOf(head);
  assert.ok(at >= 0, `found: ${head}`);
  const stop = text.indexOf(`\n${end}\n`, at);
  assert.ok(stop > at, `found the end of: ${head}`);
  return text.slice(at, stop + end.length + 1);
}

test('main.js imports the account card decisions from core', () => {
  has(MAIN, "import { accountCardViews, antigravityForWindow, createSignInWaits, registerFoundAccounts, signInWaitViews, startSignIn, SIGN_IN_OPENED } from '../core/account-cards.js';", 'the import');
});

test('the waits and the names offered are held once, in the main process', () => {
  has(MAIN, '\nconst signInWaits = createSignInWaits();\n', 'the sign-ins being waited for');
  has(MAIN, '\nconst nameOffers = new Set();\n', 'the accounts whose name box opens');
});

test('the state the window draws carries every card and every waiting card, worded by core', () => {
  has(MAIN, '    cards: accountCardViews({ providers, accounts, checkedAt, nameOffers }),\n', 'the cards');
  has(MAIN, '  const checkedAt = (a) => authCache.get(a.id)?.at ?? Date.now();\n', 'when each sign-in was read');
  has(MAIN, '    signInWaits: signInWaitViews({ waits: signInWaits.list(), accounts, providers, settings, installed, stampOf: credentialStamp }),\n', 'the waiting cards');
});

test('a start registers the sign-ins it found through core, which names them on a new install only', () => {
  has(START, '    for (const id of registerFoundAccounts(reg, found, { newInstall: !setUpBefore }).offerNames) nameOffers.add(id);\n', 'registered and offered');
});

test('a rename closes the name box the new install opened', () => {
  assert.equal(block(MAIN, "ipcMain.handle('sb:rename', (_e, id, label) => {", '});'), [
    "ipcMain.handle('sb:rename', (_e, id, label) => {",
    '  const reg = registry();',
    '  const account = renameAccount(reg, id, label);',
    '  saveRegistry(reg);',
    '',
    '  nameOffers.delete(id);',
    '  refresh();',
    '  return { ok: true, account };',
    '});',
  ].join('\n'));
});

test('Sign in on a Health line goes through the same start as the card, and says what happened', () => {
  const fix = MAIN.slice(MAIN.indexOf("ipcMain.handle('sb:fix', async (_e, action, args) => {"));
  assert.ok(fix.startsWith([
    "ipcMain.handle('sb:fix', async (_e, action, args) => {",
    '',
    '',
    "  if (action === 'signin') {",
    "    await startSignIn(String(args?.id ?? ''), {}, signInDeps);",
    '    return { ok: true, did: SIGN_IN_OPENED };',
    '  }',
  ].join('\n')), 'the signin fix is handled first');
});

test('the sign-in terminal opens on the account folder, carried in the environment, with an old request dropped', () => {
  assert.equal(block(MAIN, 'async function openSigninTerminal(account) {', '}'), [
    'async function openSigninTerminal(account) {',
    '',
    '',
    '  quotaInflight.delete(account.id);',
    '  const { command, env: signinEnv } = signinTerminal(account);',
    '',
    '',
    '  const env = await withLaunchPath({ ...accountScopedEnv(account, process.env), ...signinEnv });',
    "  spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', command], {",
    '    detached: true,',
    "    stdio: 'ignore',",
    '    windowsHide: false,',
    '    env,',
    '  }).unref();',
    '}',
  ].join('\n'));
});

test('the window\'s sign-in is core\'s startSignIn, with the registry, the terminal, the waits and what was known before', () => {
  assert.equal(block(MAIN, 'const signInDeps = {', '};'), [
    'const signInDeps = {',
    '  accounts: () => registry().accounts,',
    '  open: openSigninTerminal,',
    '  waits: signInWaits,',
    '  before: (account) => ({ signedIn: authCache.get(account.id)?.result?.signedIn ?? accountLoginState(account).signedIn ?? null, stamp: credentialStamp(account) }),',
    '',
    '',
    '  tool: async (provider) => {',
    '    forgetInstalledTools();',
    '    return (await detectInstalled()).find((t) => t.id === provider) ?? null;',
    '  },',
    '};',
  ].join('\n'));
  has(MAIN, "\nipcMain.handle('sb:signin', (_e, accountId, opts) => startSignIn(accountId, { added: opts?.added === true }, signInDeps));\n", 'the handler');
  has(MAIN, "\nipcMain.handle('sb:stopWaiting', (_e, accountId) => ({ ok: signInWaits.stop(String(accountId)) }));\n", 'Stop waiting');
});

test('Antigravity reaches the window with where Accounts shows it', () => {
  // has(MAIN, "\nipcMain.handle('sb:antigravity', async () => antigravityForWindow(await antigravityPresence()));\n", 'the handler');
  // `fresh` comes from the Install CLI wait only (test/window-speed-wiring.test.js).
  // has(MAIN, "\nipcMain.handle('sb:antigravity', async (_e, opts) => antigravityForWindow(await antigravityPresence({ fresh: opts?.fresh === true })));\n", 'the handler');
  has(MAIN, "\nipcMain.handle('sb:antigravity', async (_e, opts) => {\n  const presence = await antigravityPresence({ fresh: opts?.fresh === true });\n  stateDrawings.drop();\n  return antigravityForWindow(presence);\n});\n", 'the handler');
});

test('the bridge passes the sign-in options and Stop waiting through', () => {
  has(PRELOAD, "  signin: (accountId, opts) => ipcRenderer.invoke('sb:signin', accountId, opts),\n", 'signin');
  has(PRELOAD, "  stopWaiting: (accountId) => ipcRenderer.invoke('sb:stopWaiting', accountId),\n", 'stopWaiting');
});

// src/ui/accounts.js runs in the window, so it is read at source like main.js above.
const ACCOUNTS_UI = withoutComments(fs.readFileSync(new URL('../src/ui/accounts.js', import.meta.url), 'utf8'));

test('the Antigravity sync button: a failed usage read is an error, a missing desktop app is not', () => {
  has(ACCOUNTS_UI, '  const syncBtn = cardButton(sync.label, async () => {', 'the button is worded by core');
  has(ACCOUNTS_UI, '  }, { title: sync.title });', 'the hover is worded by core');
  const handler = ACCOUNTS_UI.slice(ACCOUNTS_UI.indexOf('  const syncBtn = cardButton(sync.label'), ACCOUNTS_UI.indexOf('  }, { title: sync.title });'));
  has(handler, '    if (res?.error) {', 'the read answers { error } instead of throwing, so the answer is checked');
  const launchTry = handler.indexOf("    try {\n      await sb.appLaunch('antigravity');\n    } catch {\n");
  assert.ok(launchTry > handler.indexOf('    if (res?.error) {'), 'the app is tried after the usage check');
  const noApp = handler.slice(launchTry, handler.indexOf('      return;', launchTry));
  assert.ok(!noApp.includes("'bad'"), 'a missing or unopened desktop app is not shown as a failure');
  assert.equal(handler.split("sb.appLaunch('antigravity')").length - 1, 1, 'the app is opened in one place only');
  assert.ok(!handler.includes('Could not sync Antigravity plan'), 'the old failure message is gone');
});
