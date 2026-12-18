import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments } from '../test-support/code-only.js';
import { lifter, makeDocument } from '../test-support/fake-card-page.js';
import { loadPage } from '../test-support/fake-page.js';
import { tempDir } from '../test-support/tempdir.js';
import { accountCardView, antigravityForWindow } from '../core/account-cards.js';
import { accountBadge, otherToolSignIn } from '../core/state-tones.js';
import { runChecks } from '../core/doctor.js';
import { statusView } from '../core/attention.js';
import { switchingListNeeds, switchingListView } from '../core/switching-list.js';
import { environmentStateView, t3EnvironmentStatus, t3SignInNeeds } from '../core/t3env.js';
import { offPathNote } from '../core/providers.js';

/**
 * "Nothing needs you" must never sit beside a mark drawn in amber or red that the status
 * answer does not count. Each card and row kind below is drawn with the page's own code
 * (lifted out of index.html) from the data core gives it, every element drawn in an amber or
 * red tone is collected, and the status answer is built by core from the same data, the way
 * the main process builds it (the health checks, and the switching list rows from accounts
 * that carry no sign-in, as statusExtras passes them). A drawing with an amber or red mark
 * must be counted; one with none must add nothing. Usage marks are left out by design
 * (core/attention.js says why), so these cards are drawn with no usage reading.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = pageWithoutComments(fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8'));
const lift = lifter(HTML);

const AMBER_OR_RED = ['warn', 'bad', 'err', 'hot', 'failed'];
const walkAll = (node) => [node, ...(node.children ?? []).flatMap(walkAll)];
/** Every element of a drawing in an amber or red tone, by its classes. */
const ambers = (node) => walkAll(node).filter((n) => String(n.className ?? '').split(/\s+/).some((c) => AMBER_OR_RED.includes(c)));

const NO_ENV = { user: () => null, machine: () => null, process: () => null };
const noFetch = async () => { throw new Error('no network in tests'); };

/** The status answer core builds for the same data, as the main process builds it. */
async function statusFor({ accounts = [], loginStates = {}, settings = {}, laneAccounts = [], t3Environments = null, offPath = [] } = {}) {
  const checks = await runChecks({ accounts, loginStates, settings, env: NO_ENV, fetchImpl: noFetch, t3Environments, offPath });
  const others = [
    // statusExtras passes the accounts resolveAllAccounts gives, whose own accounts carry no sign-in.
    ...switchingListNeeds({ settings, accounts: laneAccounts, registered: accounts }),
    ...t3SignInNeeds(t3Environments ?? []),
  ];
  return statusView({ checks, others });
}

// ---- Account cards, the Antigravity card and the "Other tool accounts" cards

const CARD_HELPERS = ['el', 'esc', 'STATUS_TONES', 'statusTone', 'statusMark', 'accountBadgeMark', 'fieldBox', 'safeColor', 'colorDot', 'accountDot', 'cardStartsFolded', 'setCardFolded', 'detailsCardShell', 'cardShell',
  'cardButton', 'cardArea', 'cardUsage', 'cardSignIn', 'setUsageSummary', 'showUsageState', 'accountBadge', 'attachMenu', 'closeMenus',
  'cardStateMark', 'cardLines', 'placeMenu', 'accountCard', 'antigravityInstallButton', 'toolSection', 'antigravitySection', 'presenceSection',
  'switchingRuleLine', 'switchingSettingLink', 'switchingUses', 'switchingRow', 'switchingAction', 'switchingDrag', 'dragHandle', 't3EnvStateText', 't3EnvStateMarks'];

function cardPage() {
  const document = makeDocument();
  const stored = new Map();
  const sb = new Proxy({}, { get: () => async () => ({ ok: true }) });
  const page = {
    toast: () => {}, actionNote: () => {}, renderAccounts: () => {}, renderHealth: () => {}, openColorPicker: () => {}, pollUntil: () => {},
    confirm: () => true, t3Colors: {}, renderLanes: () => {}, openTab: () => {}, prompt: () => null,
    localStorage: { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) },
    window: { innerHeight: 761, innerWidth: 544, addEventListener() {}, removeEventListener() {} },
  };
  const src = `${CARD_HELPERS.map((n) => lift(n)).join('\n')}\nreturn { ${CARD_HELPERS.join(', ')} };`;
  return new Function('document', 'sb', ...Object.keys(page), src)(document, sb, ...Object.values(page));
}

const CLAUDE = { id: 'claude', name: 'Claude Code', installed: true, hasQuota: false, quotaNote: 'No reading here.', usageTitle: 'Usage not reported', canSignOut: true, followsLanes: false, activeAccountId: 'claude-other', badges: { 'claude-other': accountBadge({ current: true }) } };
const LOGINS = {
  'signed out': { signedIn: false, level: 'warn', detail: 'Not signed in' },
  'needs a new sign-in': { signedIn: true, level: 'warn', detail: 'Login ends in 3 days' },
  'signed in': { signedIn: true, level: 'ok', detail: 'Signed in' },
};

test('an account card drawn in amber is counted by the status answer, and one that is fine adds nothing', async () => {
  const page = cardPage();
  for (const [name, login] of Object.entries(LOGINS)) {
    const account = { id: 'claude-work', provider: 'claude', label: 'Work', home: tempDir('sb-amber-'), login };
    const drawn = page.accountCard(CLAUDE, account, accountCardView({ tool: CLAUDE, account, login, isDefault: false }));
    const status = await statusFor({ accounts: [account], loginStates: { [account.id]: login } });
    const amber = ambers(drawn);
    assert.equal(amber.length > 0, name !== 'signed in', `${name}: drawn in amber`);
    assert.equal(status.items.some((i) => i.id === 'cred-claude-work'), amber.length > 0, `${name}: counted exactly when amber`);
    assert.equal(status.needed, amber.length > 0, `${name}: ${status.text}`);
  }
});

test('the Antigravity card and the "Other tool accounts" cards are grey when not signed in, so nothing is left uncounted', async () => {
  const page = cardPage();
  const sections = [
    page.antigravitySection(antigravityForWindow({ cliInstalled: true, appInstalled: true, signedIn: false })),
    page.antigravitySection(antigravityForWindow({ appInstalled: true, cliInstalled: false, signedIn: false })),
    // The record as core/presence.js detectPresence makes it, with its sign-in from core.
    page.presenceSection([{ id: 'copilot', name: 'Copilot CLI', account: 'GitHub', url: 'https://example.com', bin: 'copilot', note: 'One sign-in.', cliInstalled: true, signedIn: false, who: null, signIn: otherToolSignIn(false) }]),
  ];
  // Nothing on this computer's own list and no switching list row: the answer counts nothing.
  const status = await statusFor({});
  assert.equal(status.needed, false, status.text);
  for (const section of sections) {
    assert.deepEqual(ambers(section).map((n) => n.className), [], 'no amber or red mark beside "Nothing needs you"');
    const words = walkAll(section).filter((n) => String(n.className).split(' ').includes('signin-status'));
    assert.equal(words.length, 1);
    assert.equal(words[0].className, 'signin-status off', 'drawn in core\'s grey');
    assert.match(words[0].textContent, /Not signed in/);
  }
  assert.deepEqual(otherToolSignIn(false), { text: 'Not signed in', tone: 'off' });
  assert.deepEqual(otherToolSignIn(true), { text: 'Signed in', tone: 'ok' });
});

// ---- Switching list rows

test('every switching list row drawn in amber is counted, each account once', async () => {
  const page = cardPage();
  const lane = (id, accountId, billing = 'subscription', harness = 'claude') => ({ id, harness, provider: harness === 'antigravity' ? 'google' : 'anthropic', accountId, billing, capabilities: ['chat'] });
  const own = (id, label) => ({ id, provider: 'claude', label, home: tempDir('sb-amber-') });
  const cases = [
    { name: 'a tool Switchboard does not keep on its list, not signed in', lanes: [lane('l-ag', 'antigravity', 'subscription', 'antigravity')], accounts: [], extra: [{ id: 'antigravity', provider: 'antigravity', label: 'Antigravity', singleSignIn: true, login: { signedIn: false } }], login: null },
    { name: 'pay per use with no spending limit, and not signed in', lanes: [lane('l-pay', 'claude-pay', 'metered')], accounts: [own('claude-pay', 'Pay')], login: LOGINS['signed out'] },
    { name: 'pay per use with no spending limit, and needing a new sign-in', lanes: [lane('l-pay', 'claude-pay', 'metered')], accounts: [own('claude-pay', 'Pay')], login: LOGINS['needs a new sign-in'] },
    { name: 'pay per use with no spending limit, signed in', lanes: [lane('l-pay', 'claude-pay', 'metered')], accounts: [own('claude-pay', 'Pay')], login: LOGINS['signed in'] },
    { name: 'an account no longer on the list', lanes: [lane('l-gone', 'claude-gone')], accounts: [], login: null },
    { name: 'a subscription row that is fine', lanes: [lane('l-ok', 'claude-ok')], accounts: [own('claude-ok', 'Fine')], login: LOGINS['signed in'] },
  ];
  for (const c of cases) {
    const settings = { lanes: c.lanes, quotaWatch: 'auto' };
    const withLogin = c.accounts.map((a) => ({ ...a, login: c.login }));
    // The window's rows are built with each account's sign-in (stateSnapshot); the count from
    // the same accounts without it, as statusExtras builds it.
    const view = switchingListView({ settings, accounts: withLogin, laneAccounts: [...withLogin, ...(c.extra ?? [])], quotas: {}, now: Date.UTC(2026, 11, 17), identityOf: () => null });
    const drawn = view.rows.map((row) => page.switchingRow(row, {}));
    const amber = drawn.flatMap(ambers);
    const loginStates = Object.fromEntries(c.accounts.map((a) => [a.id, c.login]));
    const status = await statusFor({ accounts: c.accounts, loginStates, settings, laneAccounts: [...c.accounts, ...(c.extra ?? [])] });
    assert.equal(status.needed, amber.length > 0, `${c.name}: amber ${amber.length}, "${status.text}"`);
    if (amber.length) {
      const laneId = c.lanes[0].id;
      const accountId = c.lanes[0].accountId;
      const about = status.items.filter((i) => i.id.endsWith(laneId) || i.id === `cred-${accountId}`);
      assert.equal(about.length, 1, `${c.name}: counted once, not ${about.map((i) => i.id).join(', ')}`);
    }
  }
});

// ---- T3 Code environments on Other places

test('a T3 Code environment drawn as out of date for any reason Other places reads is counted by its health check', async () => {
  const page = cardPage();
  const env = { id: 'wsl-ubuntu', kind: 'wsl', lastOk: true, accounts: ['claude-work'], codexAccounts: [], port: 8789, leaseSha: null };
  const settings = { t3Environments: { 'wsl-ubuntu': env }, gatewayKeys: {} };
  const reasons = {
    'a Codex account added since': { codexIds: ['codex-main'] },
    'lending\'s port moved': { port: 8790 },
    'nothing changed': {},
  };
  for (const [name, facts] of Object.entries(reasons)) {
    // What Other places draws: the list currentT3Status judges with these facts.
    const list = t3EnvironmentStatus(settings, { lendableIds: ['claude-work'], ...facts });
    const marks = page.t3EnvStateMarks({ ...list[0], view: environmentStateView(list[0]) });
    const holder = makeDocument().createElement('td');
    for (const m of marks) holder.appendChild(page.statusMark(m.tone, m.text));
    const amber = ambers(holder);
    const status = await statusFor({ accounts: [{ id: 'claude-work', provider: 'claude', label: 'Work', home: tempDir('sb-amber-') }], loginStates: { 'claude-work': LOGINS['signed in'] }, settings, t3Environments: list });
    assert.equal(amber.length > 0, name !== 'nothing changed', `${name}: drawn as out of date`);
    assert.equal(status.items.some((i) => i.id === 't3-env-wsl-ubuntu'), amber.length > 0, `${name}: counted exactly when drawn in amber`);
  }
});

// ---- A tool on Command-line tools

test('a tool that is not on PATH is drawn in amber and counted; one on PATH is neither', async () => {
  const page = loadPage(['TOOL_COLORS', 'toolStatusView', 'openTerminalTitle', 'installedToolCard'], ['installedToolCard'], {
    globals: { sb: {}, attachMenu: () => {}, toast: () => {}, watchTool: () => {}, confirm: () => true, openAddAccount: () => {} },
  });
  const base = { id: 'claude', name: 'Claude Code', bin: 'claude', installed: true, version: null, severalAccounts: true, url: null, uninstallCmd: null, install: { via: 'winget' } };
  for (const t of [{ ...base, onPath: false, path: 'C:\\tools\\claude.exe' }, { ...base, onPath: true, path: 'C:\\tools\\claude.exe' }]) {
    const tool = { ...t, pathNote: offPathNote(t) };
    const { card } = page.installedToolCard(tool, null);
    const amber = ambers(card);
    const status = await statusFor({ offPath: [tool].filter((x) => offPathNote(x)) });
    assert.equal(amber.length > 0, t.onPath === false, `onPath ${t.onPath}: drawn in amber`);
    assert.equal(status.items.some((i) => i.id === 'off-path-claude'), amber.length > 0, `onPath ${t.onPath}: counted exactly when amber`);
    if (amber.length) assert.equal(status.items.find((i) => i.id === 'off-path-claude').title, 'Claude Code is not on PATH');
  }
});
