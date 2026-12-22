import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { tempDir } from '../test-support/tempdir.js';
import {
  ADD_ACCOUNT_NOTE,
  SIGN_IN_OPENED,
  SIGN_IN_WAIT_MS,
  accountCardView,
  accountCardViews,
  antigravityForWindow,
  antigravitySync,
  antigravityOnAccounts,
  createSignInWaits,
  keepsGivenName,
  openTerminalTitle,
  readClaudeEmail,
  registerFoundAccounts,
  signInWaitViews,
  startSignIn,
  notInstalledSignInText,
  suggestedAccountName,
} from '../core/account-cards.js';
import { ANTIGRAVITY_NO_CLI_NOTE, antigravityUsage } from '../core/usage-reading.js';

// Sample addresses built from parts, so no literal address sits in the source.
const EMAIL = ['you', 'example.com'].join('@');
const OTHER_EMAIL = ['someone', 'example.com'].join('@');
const signedIn = (extra = {}) => ({ signedIn: true, level: 'ok', detail: 'Signed in', ...extra });
const signedOut = (extra = {}) => ({ signedIn: false, level: 'warn', detail: 'Not signed in', ...extra });
const CLAUDE = { id: 'claude', name: 'Claude Code', installed: true, hasQuota: true, canSignOut: true, followsLanes: false, activeAccountId: 'claude-work' };
const CODEX = { id: 'codex', name: 'Codex', installed: true, hasQuota: true, canSignOut: true, followsLanes: false, activeAccountId: 'codex-work' };
const acct = (id, provider, label, login, home = `/accounts/${id}`) => ({ id, provider, label, home, login });
const kinds = (list) => list.map((b) => b.kind);
const labels = (list) => list.map((b) => b.label);

test('a signed-in card says so in green at the end of the email line, with no filled button', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-work', 'claude', 'Work'), login: signedIn({ email: EMAIL, plan: 'Max' }), isDefault: true });
  assert.equal(card.state, 'signed-in');
  assert.equal(card.stateText, 'Signed in');
  assert.equal(card.tone, 'ok');
  assert.equal(card.stateAt, 'line');
  assert.equal(card.person, `${EMAIL} · Max plan`);
  assert.equal(card.quiet, null);
  assert.equal(card.open, false);
  assert.deepEqual(labels(card.buttons), ['Open terminal']);
  assert.equal(card.buttons.some((b) => b.primary), false);
});

test('the account new terminals use offers no switch to itself and no Remove', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-work', 'claude', 'Work'), login: signedIn(), isDefault: true });
  assert.equal(kinds(card.buttons).includes('use'), false);
  assert.equal(kinds(card.menu).includes('remove'), false);
});

test('another signed-in account offers Use for new terminals and Open terminal, in that order', () => {
  const card = accountCardView({ tool: CODEX, account: acct('codex-personal', 'codex', 'Personal'), login: signedIn() });
  assert.deepEqual(labels(card.buttons), ['Use for new terminals', 'Open terminal']);
  assert.equal(card.buttons[0].title, 'Use Personal for new Codex terminals');
});

test('Open terminal names the account in its hover text and the tool program it runs', () => {
  assert.equal(openTerminalTitle('Work'), 'Only that window uses Work. Everything else stays as it is.');
  const card = accountCardView({ tool: CODEX, account: acct('codex-work', 'codex', 'Work'), login: signedIn(), isDefault: true });
  const terminal = card.buttons.find((b) => b.kind === 'terminal');
  assert.equal(terminal.title, openTerminalTitle('Work'));
  assert.equal(terminal.bin, 'codex');
});

test('a tool whose program is not installed offers no Open terminal anywhere', () => {
  const card = accountCardView({ tool: { ...CODEX, installed: false }, account: acct('codex-work', 'codex', 'Work'), login: signedIn(), isDefault: true });
  assert.equal([...card.buttons, ...card.menu].some((b) => b.kind === 'terminal'), false);
});

test('a signed-out card says Not signed in beside the name, with Sign in as its one filled button, and starts folded as the mockup draws it', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: signedOut() });
  assert.equal(card.state, 'signed-out');
  assert.equal(card.stateText, 'Not signed in');
  assert.equal(card.tone, 'warn');
  assert.equal(card.stateAt, 'name');
  assert.equal(card.quiet, 'Sign in to see usage.');
  // Folded: the head already holds the state, Sign in and the line under it.
  assert.equal(card.open, false);
  assert.deepEqual(labels(card.buttons), ['Sign in']);
  assert.equal(card.buttons[0].primary, true);
  // Open terminal is not lost: it moves to the "..." menu, first.
  assert.equal(card.menu[0].kind, 'terminal');
});

test('a signed-out card is never offered for new terminals, so no terminal is handed a folder that cannot run', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: signedOut() });
  assert.equal([...card.buttons, ...card.menu].some((b) => b.kind === 'use'), false);
});

test('a signed-out card puts the reason the tool gave before "Sign in to see usage."', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: signedOut({ detail: 'The sign-in was refused at 9:00 AM.' }) });
  assert.equal(card.quiet, 'The sign-in was refused at 9:00 AM. Sign in to see usage.');
});

test('a signed-out card of a tool with no usage reading does not promise usage', () => {
  const card = accountCardView({ tool: { ...CLAUDE, hasQuota: false }, account: acct('claude-personal', 'claude', 'Personal'), login: signedOut() });
  assert.equal(card.quiet, null);
});

test('a sign-in that has ended or ends within the week asks for a new sign-in beside the name and opens by itself', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-work', 'claude', 'Work'), login: signedIn({ level: 'warn', detail: 'Login expires in 2 days, on 1/1/2027. Sign in again before then.' }), isDefault: true });
  assert.equal(card.state, 'renew');
  assert.equal(card.stateText, 'Needs a new sign-in');
  assert.equal(card.tone, 'warn');
  assert.equal(card.stateAt, 'name');
  assert.equal(card.quiet, 'Login expires in 2 days, on 1/1/2027. Sign in again before then.');
  assert.equal(card.open, true);
  assert.equal(card.buttons[0].label, 'Sign in again');
  assert.equal(card.buttons[0].primary, true);
  // It still works until then, so Open terminal stays in view.
  assert.equal(kinds(card.buttons).includes('terminal'), true);
});

test('a sign-in that could not be read is called unknown with when it was checked, never signed out', () => {
  const card = accountCardView({ tool: CODEX, account: acct('codex-personal', 'codex', 'Personal'), login: null, checkedAt: 1234 });
  assert.equal(card.state, 'unknown');
  assert.equal(card.stateText, 'Sign-in not known');
  assert.equal(card.tone, 'off', 'grey, from the one table of state colours');
  assert.equal(card.stateAt, 'line');
  assert.equal(card.checkedAt, 1234);
  assert.equal(card.quiet, 'Switchboard could not check this sign-in.');
  assert.equal(card.open, false);
  // An unread state is not a refusal, so it can still be used.
  assert.equal(kinds(card.buttons).includes('use'), true);
  assert.equal(kinds(card.menu).includes('signin'), true);
});

test('checkedAt is only carried on an unknown card', () => {
  const card = accountCardView({ tool: CODEX, account: acct('codex-work', 'codex', 'Work'), login: signedIn(), checkedAt: 1234 });
  assert.equal(card.checkedAt, null);
});

test('while the switching list picks the account, no card offers a switch that would be put back', () => {
  const card = accountCardView({ tool: { ...CLAUDE, followsLanes: true }, account: acct('claude-personal', 'claude', 'Personal'), login: signedIn() });
  assert.equal([...card.buttons, ...card.menu].some((b) => b.kind === 'use'), false);
});

test('the "..." menu holds Rename, Color, Sign in again, Sign out and Remove, Remove last and marked', () => {
  const card = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: signedIn() });
  assert.deepEqual(labels(card.menu), ['Rename', 'Color', 'Sign in again', 'Sign out', 'Remove']);
  assert.equal(card.menu.at(-1).danger, true);
});

test('Sign out is offered only when the tool has its own sign-out and there is a sign-in to remove', () => {
  const noVendor = accountCardView({ tool: { ...CLAUDE, canSignOut: false }, account: acct('claude-personal', 'claude', 'Personal'), login: signedIn() });
  assert.equal(kinds(noVendor.menu).includes('signout'), false);
  const out = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: signedOut() });
  assert.equal(kinds(out.menu).includes('signout'), false);
  // The promises the window's old sign-out helper kept, now kept here, where the menu is decided.
  const unread = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: null });
  assert.equal(kinds(unread.menu).includes('signout'), false, 'a sign-in that cannot be read is not a login to remove');
  const signed = accountCardView({ tool: CLAUDE, account: acct('claude-personal', 'claude', 'Personal'), login: signedIn() });
  assert.equal(kinds(signed.menu).includes('signout'), true);
});

test('Rename stays in view while an account has the name Switchboard gave it, and goes into the menu once named', () => {
  const given = accountCardView({ tool: CLAUDE, account: acct('claude-default', 'claude', 'Main'), login: signedIn() });
  assert.equal(kinds(given.buttons).includes('rename'), true);
  assert.equal(kinds(given.menu).includes('rename'), false);
  const named = accountCardView({ tool: CLAUDE, account: acct('claude-default', 'claude', 'Work'), login: signedIn() });
  assert.equal(kinds(named.buttons).includes('rename'), false);
  assert.equal(kinds(named.menu).includes('rename'), true);
});

test('an account keeps its given name only under the short name made from Default, with Default, Main or the suggested name', () => {
  assert.equal(keepsGivenName({ id: 'claude-default', provider: 'claude', label: 'Default' }), true);
  assert.equal(keepsGivenName({ id: 'codex-default', provider: 'codex', label: 'Main' }), true);
  assert.equal(keepsGivenName({ id: 'claude-default', provider: 'claude', label: 'you' }, { email: EMAIL }), true);
  assert.equal(keepsGivenName({ id: 'claude-default', provider: 'claude', label: 'you' }, { email: OTHER_EMAIL }), false);
  assert.equal(keepsGivenName({ id: 'claude-main', provider: 'claude', label: 'Main' }), false);
});

test('the suggested name is the part of a Claude Code email before the @, otherwise Main, never Default', () => {
  assert.equal(suggestedAccountName({ provider: 'claude', email: EMAIL }), 'you');
  assert.equal(suggestedAccountName({ provider: 'claude', email: null }), 'Main');
  assert.equal(suggestedAccountName({ provider: 'claude', email: '@example.com' }), 'Main');
  assert.equal(suggestedAccountName({ provider: 'codex', email: EMAIL }), 'Main');
});

test('the Claude Code email is read from the folder, or from the file beside the vendor folder, and nothing else', () => {
  const files = {
    [path.join('/a', '.claude-work', '.claude.json')]: JSON.stringify({ oauthAccount: { emailAddress: EMAIL, accessToken: 'never-read' } }),
    [path.join('/h', '.claude.json')]: JSON.stringify({ oauthAccount: { emailAddress: OTHER_EMAIL } }),
  };
  const read = (file) => {
    if (!(file in files)) throw new Error('missing');
    return files[file];
  };
  assert.equal(readClaudeEmail(path.join('/a', '.claude-work'), read), EMAIL);
  assert.equal(readClaudeEmail(path.join('/h', '.claude'), read), OTHER_EMAIL);
  // The file beside a folder is only tried for the vendor's own folder name.
  assert.equal(readClaudeEmail(path.join('/h', '.claude-other'), read), null);
  assert.equal(readClaudeEmail(path.join('/x', '.claude'), () => '{not json'), null);
});

test('without a stand-in the Claude Code email is read from the real file in the folder', () => {
  const dir = tempDir('sb-acct-email-');
  try {
    const home = path.join(dir, '.claude-work');
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: EMAIL } }));
    assert.equal(readClaudeEmail(home), EMAIL);
    assert.equal(readClaudeEmail(path.join(dir, 'missing')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('on a new install a found sign-in keeps its short name but gets the suggested label and an open name box', () => {
  const reg = { accounts: [] };
  const found = [{ provider: 'claude', label: 'Default', home: '/h/.claude' }, { provider: 'codex', label: 'Default', home: '/h/.codex' }];
  const r = registerFoundAccounts(reg, found, { newInstall: true, readEmail: () => EMAIL });
  assert.deepEqual(reg.accounts.map((a) => [a.id, a.label]), [['claude-default', 'you'], ['codex-default', 'Main']]);
  assert.deepEqual(r.offerNames, ['claude-default', 'codex-default']);
});

test('on a computer set up before, a found sign-in is registered as it always was and is not offered for naming', () => {
  const reg = { accounts: [] };
  const r = registerFoundAccounts(reg, [{ provider: 'claude', label: 'Default', home: '/h/.claude' }], { newInstall: false, readEmail: () => EMAIL });
  assert.deepEqual(reg.accounts.map((a) => [a.id, a.label]), [['claude-default', 'Default']]);
  assert.deepEqual(r.offerNames, []);
});

test('a card offered for naming says so, and the cards are keyed by account id', () => {
  const cards = accountCardViews({
    providers: { claude: { ...CLAUDE, activeAccountId: 'claude-default' } },
    accounts: [acct('claude-default', 'claude', 'Main', signedIn()), acct('gemini-x', 'gemini', 'X', signedIn())],
    nameOffers: new Set(['claude-default']),
  });
  assert.deepEqual(Object.keys(cards), ['claude-default']);
  assert.equal(cards['claude-default'].offerName, true);
  assert.equal(kinds(cards['claude-default'].buttons).includes('use'), false);
});

test('each unknown card carries the time its own sign-in was read', () => {
  const cards = accountCardViews({
    providers: { codex: CODEX },
    accounts: [acct('codex-work', 'codex', 'Work', null), acct('codex-personal', 'codex', 'Personal', null)],
    checkedAt: (a) => (a.id === 'codex-work' ? 10 : 20),
  });
  assert.equal(cards['codex-work'].checkedAt, 10);
  assert.equal(cards['codex-personal'].checkedAt, 20);
  assert.equal(accountCardViews({ providers: { codex: CODEX }, accounts: [acct('codex-work', 'codex', 'Work', null)], checkedAt: 5 })['codex-work'].checkedAt, 5);
});

test('the add form note says a folder and a terminal are coming and nothing else is touched', () => {
  assert.equal(ADD_ACCOUNT_NOTE, 'Switchboard makes a new folder for this account and opens a terminal where you sign in with your browser. Your other accounts are not touched.');
  assert.match(SIGN_IN_OPENED, /terminal has opened/);
});

// ---- the waiting card

const CLOCK = 1_000_000;
const waitsAt = (time) => createSignInWaits({ now: () => time });

test('starting a sign-in opens the terminal and remembers what was known of the sign-in before', async () => {
  const waits = waitsAt(CLOCK);
  const opened = [];
  const accounts = [acct('claude-work', 'claude', 'Work', signedIn())];
  const r = await startSignIn('claude-work', { added: true }, { accounts: () => accounts, open: (a) => opened.push(a.id), waits, before: () => ({ signedIn: false, stamp: null }), tool: async () => ({ id: 'claude', name: 'Claude Code', bin: 'claude', installed: true, onPath: true, path: 'C:\\bin\\claude.exe' }) });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(opened, ['claude-work']);
  assert.deepEqual(waits.list(), [{ accountId: 'claude-work', provider: 'claude', startedAt: CLOCK, added: true, before: { signedIn: false, stamp: null } }]);
});

test('a sign-in for an account that is not listed opens nothing and waits for nothing', async () => {
  const waits = waitsAt(CLOCK);
  let opened = false;
  await assert.rejects(() => startSignIn('nope', {}, { accounts: () => [], open: () => { opened = true; }, waits, before: () => null }), /no such account/);
  assert.equal(opened, false);
  assert.deepEqual(waits.list(), []);
});

test('Sign in for a tool that is not installed opens no terminal, waits for nothing, and says to install it first, for every tool', async () => {
  for (const [provider, name] of [['claude', 'Claude Code'], ['codex', 'Codex'], ['gemini', 'Gemini CLI'], ['qwen', 'Qwen Code']]) {
    const waits = waitsAt(CLOCK);
    let opened = false;
    const asked = [];
    const accounts = [acct(`${provider}-main`, provider, 'Main', signedOut())];
    await assert.rejects(
      () => startSignIn(`${provider}-main`, {}, { accounts: () => accounts, open: () => { opened = true; }, waits, before: () => ({ signedIn: false, stamp: null }), tool: async (p) => { asked.push(p); return { id: p, name, bin: p, installed: false, onPath: false, path: null }; } }),
      (e) => e.message === notInstalledSignInText(name),
    );
    assert.deepEqual(asked, [provider]);
    assert.equal(opened, false, provider);
    assert.deepEqual(waits.list(), [], provider);
  }
  assert.equal(notInstalledSignInText('Codex'), 'Codex is not installed on this computer, so there is nothing to sign in with yet. Install it first on the Tools page, then sign in.');
});

test('Sign in for a tool that is installed but not on PATH opens no terminal and says what to add to PATH', async () => {
  const waits = waitsAt(CLOCK);
  let opened = false;
  const accounts = [acct('claude-main', 'claude', 'Main', signedOut())];
  const tool = { id: 'claude', name: 'Claude Code', bin: 'claude', installed: true, onPath: false, path: 'D:\\apps\\claude\\claude.exe' };
  await assert.rejects(
    () => startSignIn('claude-main', {}, { accounts: () => accounts, open: () => { opened = true; }, waits, before: () => null, tool: async () => tool }),
    /Sign in cannot start Claude Code, because it is not on PATH/,
  );
  assert.equal(opened, false);
  assert.deepEqual(waits.list(), []);
});

test('a sign-in whose tool cannot be checked still opens, because unknown is not missing', async () => {
  const waits = waitsAt(CLOCK);
  const opened = [];
  const accounts = [acct('codex-main', 'codex', 'Main', signedOut())];
  await startSignIn('codex-main', {}, { accounts: () => accounts, open: (a) => opened.push(a.id), waits, before: () => ({ signedIn: false, stamp: null }), tool: async () => null });
  assert.deepEqual(opened, ['codex-main']);
  assert.equal(waits.list().length, 1);
});

test('Open the terminal again restarts the five minutes but keeps what the first terminal knew', () => {
  let time = CLOCK;
  const waits = createSignInWaits({ now: () => time });
  waits.start({ id: 'claude-work', provider: 'claude' }, { added: true, before: { signedIn: false, stamp: null } });
  time += 1000;
  waits.start({ id: 'claude-work', provider: 'claude' }, { before: { signedIn: true, stamp: 'new' } });
  assert.deepEqual(waits.list(), [{ accountId: 'claude-work', provider: 'claude', startedAt: CLOCK + 1000, added: true, before: { signedIn: false, stamp: null } }]);
});

test('Stop waiting forgets the wait and leaves the account where it was', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-work', provider: 'claude' });
  assert.equal(waits.stop('claude-work'), true);
  assert.deepEqual(waits.list(), []);
  assert.equal(waits.stop('claude-work'), false);
});

test('the waiting card names the account and the terminal, with Open the terminal again and Stop waiting', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-work', provider: 'claude' }, { added: true, before: { signedIn: false, stamp: null } });
  const [view] = signInWaitViews({ waits: waits.list(), accounts: [acct('claude-work', 'claude', 'Work', signedOut())], providers: { claude: CLAUDE }, now: CLOCK + 1000 });
  assert.equal(view.kind, 'waiting');
  assert.equal(view.text, 'Waiting for you to sign in to Work in the terminal that just opened.');
  assert.deepEqual(view.buttons, [{ id: 'reopen', label: 'Open the terminal again' }, { id: 'stop', label: 'Stop waiting' }]);
  // The whole view, and only one view per wait: a card still waiting asks nothing yet.
  const all = signInWaitViews({ waits: waits.list(), accounts: [acct('claude-work', 'claude', 'Work', signedOut())], providers: { claude: CLAUDE }, now: CLOCK + 1000 });
  assert.deepEqual(all, [{ accountId: 'claude-work', provider: 'claude', kind: 'waiting', text: view.text, buttons: view.buttons, ask: null, list: null, sameEmail: null }]);
});

test('after five minutes the waiting card says Not signed in yet and keeps both buttons', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-work', provider: 'claude' });
  const [view] = signInWaitViews({ waits: waits.list(), accounts: [acct('claude-work', 'claude', 'Work', signedOut())], providers: { claude: CLAUDE }, now: CLOCK + SIGN_IN_WAIT_MS });
  assert.equal(view.kind, 'late');
  assert.equal(view.text, 'Not signed in to Work yet.');
  assert.deepEqual(view.buttons.map((b) => b.id), ['reopen', 'stop']);
  assert.equal(SIGN_IN_WAIT_MS, 5 * 60 * 1000);
});

test('after five minutes of Sign in again on an account that is still signed in, the waiting card never says it is not signed in', () => {
  const late = (before, login) => {
    const waits = waitsAt(CLOCK);
    waits.start({ id: 'claude-work', provider: 'claude' }, { before });
    const account = acct('claude-work', 'claude', 'Work', login);
    const [view] = signInWaitViews({ waits: waits.list(), accounts: [account], providers: { claude: CLAUDE }, stampOf: () => 'old', now: CLOCK + SIGN_IN_WAIT_MS });
    return { view, card: accountCardView({ tool: CLAUDE, account, login }) };
  };
  // Beside a card that says Signed in, and one that says Needs a new sign-in.
  for (const login of [signedIn(), signedIn({ level: 'warn', detail: 'Login expires 1/1/2027. Sign in again' })]) {
    const { view, card } = late({ signedIn: true, stamp: 'old' }, login);
    assert.equal(view.kind, 'late');
    assert.equal(view.text, 'Switchboard has not seen a new sign-in to Work yet.', card.stateText);
    assert.notEqual(card.stateText, 'Not signed in');
  }
  // Signed in before and signed out since: still true, and the card says Not signed in.
  assert.equal(late({ signedIn: true, stamp: 'old' }, signedOut()).view.text, 'Switchboard has not seen a new sign-in to Work yet.');
  // A sign-in that cannot be read is not said to be signed out.
  const unknown = late({ signedIn: null, stamp: null }, { signedIn: null, level: 'info', detail: 'Sign-in status unavailable' });
  assert.equal(unknown.view.text, 'Switchboard has not seen a sign-in to Work yet.');
  assert.equal(unknown.card.stateText, 'Sign-in not known');
});

test('when the sign-in lands the card offers the new account for new terminals or keeping the one in use', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-personal', provider: 'claude' }, { before: { signedIn: false, stamp: null } });
  const accounts = [acct('claude-work', 'claude', 'Main', signedIn()), acct('claude-personal', 'claude', 'Personal', signedIn())];
  const [view] = signInWaitViews({ waits: waits.list(), accounts, providers: { claude: { ...CLAUDE, activeAccountId: 'claude-work' } }, now: CLOCK + 1000 });
  assert.equal(view.kind, 'landed');
  assert.equal(view.text, 'Personal is signed in.');
  assert.deepEqual(view.buttons, [{ id: 'use', label: 'Use Personal for new terminals now' }, { id: 'keep', label: 'Keep using Main' }]);
  assert.deepEqual(view, { accountId: 'claude-personal', provider: 'claude', kind: 'landed', text: view.text, buttons: view.buttons, ask: null, list: null, sameEmail: null });
});

test('signing in again an account that was already signed in lands only once its credential file changes', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-work', provider: 'claude' }, { before: { signedIn: true, stamp: 'old' } });
  const args = { waits: waits.list(), accounts: [acct('claude-work', 'claude', 'Work', signedIn())], providers: { claude: CLAUDE }, now: CLOCK + 1000 };
  assert.equal(signInWaitViews({ ...args, stampOf: () => 'old' })[0].kind, 'waiting');
  const landed = signInWaitViews({ ...args, stampOf: () => 'new' })[0];
  assert.equal(landed.kind, 'landed');
  // The account is already the one in use, so there is nothing to choose.
  assert.deepEqual(landed.buttons, [{ id: 'done', label: 'Got it' }]);
});

test('a landed card offers no switch while the switching list picks the account', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-personal', provider: 'claude' });
  const accounts = [acct('claude-work', 'claude', 'Work', signedIn()), acct('claude-personal', 'claude', 'Personal', signedIn())];
  const [view] = signInWaitViews({ waits: waits.list(), accounts, providers: { claude: { ...CLAUDE, followsLanes: true } }, now: CLOCK });
  assert.deepEqual(view.buttons, [{ id: 'done', label: 'Got it' }]);
});

test('after a second Claude Code account is added the landed card asks what should happen when one runs out', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-personal', provider: 'claude' }, { added: true });
  const accounts = [acct('claude-work', 'claude', 'Work', signedIn({ email: EMAIL })), acct('claude-personal', 'claude', 'Personal', signedIn({ email: OTHER_EMAIL }))];
  const [view] = signInWaitViews({ waits: waits.list(), accounts, providers: { claude: CLAUDE }, now: CLOCK });
  assert.deepEqual(view.ask, { text: 'What should happen when one runs out?' });
  assert.equal(view.list, null);
  assert.equal(view.sameEmail, null);
});

test('the run-out question is not asked for a sign-in again, a third account, or another tool', () => {
  const accounts2 = [acct('claude-work', 'claude', 'Work', signedIn()), acct('claude-personal', 'claude', 'Personal', signedIn())];
  const again = waitsAt(CLOCK);
  again.start({ id: 'claude-personal', provider: 'claude' }, { added: false });
  assert.equal(signInWaitViews({ waits: again.list(), accounts: accounts2, providers: { claude: CLAUDE }, now: CLOCK })[0].ask, null);
  const third = waitsAt(CLOCK);
  third.start({ id: 'claude-personal', provider: 'claude' }, { added: true });
  const accounts3 = [...accounts2, acct('claude-spare', 'claude', 'Spare', signedIn())];
  assert.equal(signInWaitViews({ waits: third.list(), accounts: accounts3, providers: { claude: CLAUDE }, now: CLOCK })[0].ask, null);
  const gemini = waitsAt(CLOCK);
  gemini.start({ id: 'gemini-b', provider: 'gemini' }, { added: true });
  const geminiAccounts = [acct('gemini-a', 'gemini', 'A', signedIn()), acct('gemini-b', 'gemini', 'B', signedIn())];
  assert.equal(signInWaitViews({ waits: gemini.list(), accounts: geminiAccounts, providers: { gemini: { id: 'gemini', name: 'Gemini CLI', activeAccountId: 'gemini-a' } }, now: CLOCK })[0].ask, null);
});

test('after a second Codex account the landed card also offers both for the switching list, worded by core', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'codex-personal', provider: 'codex' }, { added: true });
  const accounts = [acct('codex-work', 'codex', 'Work', signedIn()), acct('codex-personal', 'codex', 'Personal', signedIn())];
  const [view] = signInWaitViews({ waits: waits.list(), accounts, providers: { codex: CODEX }, settings: { quotaWatch: 'auto', lanes: [] }, installed: new Set(['codex']), now: CLOCK });
  assert.deepEqual(view.ask, { text: 'What should happen when one runs out?' });
  assert.equal(view.list.toolId, 'codex');
  assert.equal(view.list.text, 'Put both Codex accounts on the switching list? Codex only switches by itself from that list.');
});

test('the switching list offer follows core: not asked unless the choice is Switch automatically, and not asked twice', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'codex-personal', provider: 'codex' }, { added: true });
  const accounts = [acct('codex-work', 'codex', 'Work', signedIn()), acct('codex-personal', 'codex', 'Personal', signedIn())];
  const base = { waits: waits.list(), accounts, providers: { codex: CODEX }, installed: new Set(['codex']), now: CLOCK };
  assert.equal(signInWaitViews({ ...base, settings: { quotaWatch: 'notify' } })[0].list, null);
  assert.equal(signInWaitViews({ ...base, settings: { quotaWatch: 'auto', gettingStarted: { listAnswered: ['codex'] } } })[0].list, null);
});

test('a new Claude Code sign-in with an email another account already has is warned about by name', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-personal', provider: 'claude' }, { added: true });
  const upper = EMAIL.toUpperCase();
  const accounts = [acct('claude-work', 'claude', 'Work', signedIn({ email: upper })), acct('claude-personal', 'claude', 'Personal', signedIn({ email: EMAIL }))];
  const [view] = signInWaitViews({ waits: waits.list(), accounts, providers: { claude: CLAUDE }, now: CLOCK });
  assert.equal(view.sameEmail, 'Personal signed in with the same email as Work, so they may be one subscription. Check that you used the account you meant.');
});

test('the same-email warning is for Claude Code only', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'codex-personal', provider: 'codex' }, { added: true });
  const accounts = [acct('codex-work', 'codex', 'Work', signedIn({ email: EMAIL })), acct('codex-personal', 'codex', 'Personal', signedIn({ email: EMAIL }))];
  assert.equal(signInWaitViews({ waits: waits.list(), accounts, providers: { codex: CODEX }, now: CLOCK })[0].sameEmail, null);
});

test('a wait for an account that has since been removed draws nothing', () => {
  const waits = waitsAt(CLOCK);
  waits.start({ id: 'claude-gone', provider: 'claude' });
  assert.deepEqual(signInWaitViews({ waits: waits.list(), accounts: [], providers: { claude: CLAUDE }, now: CLOCK }), []);
});

// ---- Antigravity

test('Antigravity has a card on Accounts only when its app or program is installed or it is signed in', () => {
  assert.equal(antigravityOnAccounts({ appInstalled: false, cliInstalled: false, signedIn: false }), false);
  assert.equal(antigravityOnAccounts({ appInstalled: true }), true);
  assert.equal(antigravityOnAccounts({ cliInstalled: true }), true);
  assert.equal(antigravityOnAccounts({ signedIn: true }), true);
  // assert.deepEqual(antigravityForWindow({ cliInstalled: false, appInstalled: false, signedIn: false, who: null }), { cliInstalled: false, appInstalled: false, signedIn: false, who: null, onAccounts: false });
  // assert.deepEqual(antigravityForWindow({ cliInstalled: false, appInstalled: false, signedIn: false, who: null }), { cliInstalled: false, appInstalled: false, signedIn: false, who: null, onAccounts: false, usage: antigravityUsage({}) });
  // With its sign-in's words and tone from core: grey, since Switchboard does not switch it.
  // assert.deepEqual(antigravityForWindow({ cliInstalled: false, appInstalled: false, signedIn: false, who: null }), { cliInstalled: false, appInstalled: false, signedIn: false, who: null, onAccounts: false, usage: antigravityUsage({}), signIn: { text: 'Not signed in', tone: 'off' } });
  assert.deepEqual(antigravityForWindow({ cliInstalled: false, appInstalled: false, signedIn: false, who: null }), { cliInstalled: false, appInstalled: false, signedIn: false, who: null, onAccounts: false, usage: antigravityUsage({}), signIn: { text: 'Not signed in', tone: 'off' }, sync: antigravitySync({}) });
  // Whether its usage is reported is the answer its switching list row takes.
  assert.deepEqual(antigravityForWindow({ appInstalled: true, cliInstalled: false, signedIn: true }).usage, { reported: false, title: 'Usage not reported', note: ANTIGRAVITY_NO_CLI_NOTE });
  assert.equal(antigravityForWindow({ cliInstalled: true, signedIn: true }).usage.reported, true);
});

// The owner, 2026-12-22: the plan name is extra information that only the desktop app records,
// so a computer with the agy CLI and no desktop app must sync usage with no error.
test('Antigravity sync words say where the plan comes from, and never what is tried', () => {
  const withApp = antigravitySync({ appInstalled: true, cliInstalled: true });
  assert.equal(withApp.label, 'Sync plan');
  const cliOnly = antigravitySync({ appInstalled: false, cliInstalled: true, signedIn: true });
  assert.equal(cliOnly.label, 'Refresh usage');
  assert.match(cliOnly.title, /desktop app/, 'the hover says where the plan name would come from');
  assert.deepEqual(Object.keys(cliOnly).sort(), ['label', 'title'], 'words only: the app is tried either way');
  assert.equal(antigravitySync().label, 'Refresh usage');
  assert.deepEqual(antigravityForWindow({ appInstalled: false, cliInstalled: true }).sync, cliOnly, 'the window gets the same words');
});
