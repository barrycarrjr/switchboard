import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pageWithoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';
import { lifter, makeDocument } from '../test-support/fake-card-page.js';
import { loadPage, makeNode, textOf } from '../test-support/fake-page.js';
import { tempDir } from '../test-support/tempdir.js';
import { accountCardView, antigravityForWindow } from '../core/account-cards.js';
import { accountBadge, otherToolSignIn } from '../core/state-tones.js';
import { runChecks } from '../core/doctor.js';
import { statusView } from '../core/attention.js';
import { switchingListNeeds, switchingListView } from '../core/switching-list.js';
import { environmentStateView, t3EnvironmentStatus, t3SignInNeeds } from '../core/t3env.js';
import { offPathNote } from '../core/providers.js';
// import { checkOllama, keptOllamaCheck, localModelsNeeds, localModelsState, rememberOllamaHandover, savedFallbackNowWithoutBlocking } from '../core/ollama.js';
import { checkOllama, localModelsNeeds, localModelsState, rememberOllamaHandover, savedFallbackNowWithoutBlocking } from '../core/ollama.js';
import { writeJsonAtomic } from '../core/paths.js';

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
const HTML = pageWithoutComments(pageText('window'));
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

const CARD_HELPERS = ['el', 'esc', 'CARD_CHEVRON', 'STATUS_TONES', 'statusTone', 'statusMark', 'accountBadgeMark', 'fieldBox', 'safeColor', 'colorDot', 'accountDot', 'cardStartsFolded', 'setCardFolded', 'setAllCardsFolded', 'detailsCardShell', 'cardShell',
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

// ---- Tools, Local models

const LM_ORIGIN = 'http://model-host:11434';
const LM_MODELS = ['qwen2.5-coder:7b-t3', 'qwen2.5-coder:14b-t3'];
const LM_PAGE = ['renderSeqs', 'beginRender', 'isCurrentRender', 'cardButton', 'LOCAL_MODELS_NOTE', 'LOCAL_MODELS_LOADED_NOTE',
  'LOCAL_MODELS_FALLBACK_NOTE', 'localModelsAge', 'localModelsProblemText', 'localModelsServerView', 'localModelsModelView',
  'localModelsAddView', 'localModelsNextStep', 'localModelsTargetText', 'localModelsResultLines', 'localModelsSaveNote',
  'localModelsForm', 'localModelsServerSection', 'localModelsModelsSection', 'localModelsT3Section', 'localModelsFallbackSection',
  'drawLocalModels', 'localModelsRedraw', 'localModelsAsk', 'localModelsSave', 'localModelsAdd', 'localModelsChooseFallback',
  'renderLocalModels', 'localModelsChosen', 'localModelsFallbackWhy', 'localModelsDrop', 'keepFocus',
  'STATUS_TONES', 'statusTone', 'statusMark', 'fieldBox', 'localModelsTone', 'failureNote'];

/** A home folder whose own Pi was set up for this address (null: none), as the installer leaves it. */
function lmHome(address) {
  const home = tempDir('sb-amber-');
  if (address) writeJsonAtomic(path.join(home, '.local/share/switchboard/pi-ollama/agent/models.json'), { providers: { 'ollama-vm': { baseUrl: address + '/v1' } } });
  return home;
}

/** core's own check of a fake server with these models (null: nothing answers). */
async function lmCheck(tags) {
  const request = async (url) => {
    if (!tags) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: tags.map((name) => ({ name })) }) };
    return { ok: true, status: 200, json: async () => ({ models: [] }) };
  };
  return checkOllama(null, { load: () => ({ ollamaEndpoint: LM_ORIGIN }), save: () => {}, request, now: () => Date.now() });
}

/**
 * The amber and red marks that are the result of something the person just did, shown where it
 * was done and not counted (test/ui-tone-rules.test.js lists their rules as `just-done`): on
 * Local models, the answer of a check of the server (the server and model rows, `.lm-check`;
 * only the page asks the server, so a status run cannot know it), the lines of Last add
 * (`.mcp-added-line`) and the note under the address box after Check and save
 * (`.lm-form-note`). What lasts is counted where it lasts: a try that did not finish stays
 * marked on its row.
 */
const JUST_DONE = ['.lm-check', '.mcp-added-line', '.lm-form-note'];
const justDone = (node) => JUST_DONE.some((sel) => node.closest(sel));

// test('every amber mark Local models draws is counted by the status answer, once, and its grey notes are not', ...
test('every amber mark Local models draws from saved state is counted, once, with its words; a check\'s answer is drawn as just done and not counted', async () => {
  const envs = { 'wsl:Ubuntu': { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' } };
  const failedAdd = rememberOllamaHandover({ ollamaEndpoint: LM_ORIGIN, t3Environments: envs }, 'wsl:Ubuntu', { ok: false, error: 'Pi could not list both models.', origin: LM_ORIGIN }, Date.now() - 60000);
  // `amber`: the counted items, each with the words of its mark. `checked`: the rows a check's
  // answer draws in amber, with their words, which nothing counts.
  const cases = [
    { name: 'no server set up', settings: {}, tags: LM_MODELS, pi: null, amber: [], checked: [] },
    { name: 'everything working, with a fallback that can run', settings: { ollamaEndpoint: LM_ORIGIN, ollamaFallback: 'qwen-7b', t3Environments: envs }, tags: LM_MODELS, pi: LM_ORIGIN, amber: [], checked: [] },
    { name: 'a fallback not chosen, which this computer could not run yet', settings: { ollamaEndpoint: LM_ORIGIN }, tags: LM_MODELS, pi: null, amber: [], checked: [] },
    { name: 'the saved server not answering', settings: { ollamaEndpoint: LM_ORIGIN }, tags: null, pi: null, amber: [], checked: [/^http:\/\/model-host:11434 Nothing answered at that address\./] },
    { name: 'a model missing from the server', settings: { ollamaEndpoint: LM_ORIGIN }, tags: [LM_MODELS[1]], pi: null, amber: [], checked: [/^Qwen2\.5-Coder 7B .*Not on the server\. The server needs a model named exactly qwen2\.5-coder:7b-t3\./] },
    { name: 'a try at adding the models that did not finish', settings: failedAdd, tags: LM_MODELS, pi: null, amber: [['ollama-handover-wsl:Ubuntu', 'Last add did not finish']], checked: [] },
    { name: 'a chosen fallback that cannot run here', settings: { ollamaEndpoint: LM_ORIGIN, ollamaFallback: 'qwen-14b' }, tags: LM_MODELS, pi: 'http://old-host:11434', amber: [['ollama-fallback', 'Cannot run here now']], checked: [] },
  ];
  for (const c of cases) {
    const home = lmHome(c.pi);
    const state = localModelsState({ settings: c.settings, distros: [], local: false, home });
    const check = c.settings.ollamaEndpoint ? await lmCheck(c.tags) : null;
    const panel = makeNode('div');
    panel.id = 'tab-local-models';
    panel.className = 'panel on';
    const page = loadPage(LM_PAGE, ['drawLocalModels'], {
      globals: { sb: {}, tabSubtabs: () => makeNode('nav'), toast: () => {}, actionNote: () => {}, openTab: () => {} },
      lets: { localModelsCheck: check, localModelsShown: state, localModelsEditing: false, localModelsTyped: '', localModelsFormNote: null, localModelsSaving: false, localModelsPicked: null, localModelsBusy: false, localModelsResult: null, localModelsProbeSeq: 0, localModelsHost: '', localModelsShownAt: 0 },
      roots: [panel],
    });
    page.drawLocalModels(panel, state);
    const all = ambers(panel);
    const counted = all.filter((n) => !justDone(n));
    const checked = all.filter((n) => n.closest('.lm-check'));
    // The status answer as the main process builds it: saved state, and the fallback read by
    // the last status run without blocking. No check of the server is handed to it.
    // const others = localModelsNeeds({ settings: c.settings, check: keptOllamaCheck(null, check, c.settings), fallbackNow: await savedFallbackNowWithoutBlocking(c.settings, { home }) });
    const others = localModelsNeeds({ settings: c.settings, fallbackNow: await savedFallbackNowWithoutBlocking(c.settings, { home }) });
    const status = statusView({ checks: [], others });
    assert.equal(counted.length, c.amber.length, `${c.name}: ${counted.map((n) => n.className).join(', ') || 'no amber'}`);
    assert.deepEqual(status.items.map((i) => i.id), c.amber.map(([id]) => id), `${c.name}: counted exactly what is amber, once each`);
    assert.equal(status.needed, c.amber.length > 0, `${c.name}: ${status.text}`);
    if (status.show) assert.equal(status.show.action, 'open:local-models', 'Show opens the page that draws it');
    // Each counted mark is a colour with its words (statusMark), never a dot alone.
    assert.deepEqual(counted.map((n) => textOf(n).trim()), c.amber.map(([, words]) => words), `${c.name}: the words of each mark`);
    // A check's answer in amber is the mark of its row, the row's words saying what was found.
    assert.equal(checked.length, c.checked.length, `${c.name}: ${checked.length} check rows in amber`);
    checked.forEach((n, i) => assert.match(textOf(n.closest('.lm-check')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/^[!✓?…i] /, ''), c.checked[i], c.name));
    assert.ok(checked.every((n) => !String(n.closest('.lm-check').className).split(/\s+/).some((cl) => AMBER_OR_RED.includes(cl))), 'the row itself carries no amber, so no counted rule paints it');
  }
});
