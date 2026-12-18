import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';
import { sharedUntilWritten } from '../core/attention.js';
import { withMeterTones } from '../core/hooks.js';
import { antigravityForWindow } from '../core/account-cards.js';
import { nextThemeMode, themeToggleInfo } from '../core/settings.js';

/**
 * A few handlers of src/main.js run here as they are written, each lifted out of the file
 * (comments taken out) and given stand-ins for what it calls. No test can start the main
 * process (it needs Electron), and a pin of the source text would still pass with a line that
 * no longer does its job; running the handler's own code tests what it answers.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));

/** The handler registered for `channel`, run with `scope` as everything it refers to. */
function handlerOf(channel, scope) {
  const from = MAIN.indexOf(`\nipcMain.handle('${channel}',`);
  assert.ok(from >= 0, `found ${channel}`);
  // Each handler lifted here spans several lines and closes with `});` at column 0.
  const end = MAIN.indexOf('\n});\n', from);
  const text = MAIN.slice(from + 1, end + 4);
  const handlers = {};
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  new Function('ipcMain', ...names, text)({ handle: (c, fn) => { handlers[c] = fn; } }, ...names.map((n) => scope[n]));
  assert.equal(typeof handlers[channel], 'function', `${channel} registered`);
  return handlers[channel];
}

// ---- the meters' colours reach the window

const LEVELS = { session: 80, week: 85 };
const READING = () => ({ source: 'api', windows: [{ key: 'session', label: 'Five-hour', usedPercent: 82 }, { key: 'week', label: 'Week (all models)', usedPercent: 40 }] });

test('the window\'s usage answer for an account carries each meter\'s colour from the saved warning levels', async () => {
  const trayFacts = { quotas: {} };
  const cached = READING();
  const handler = handlerOf('sb:quota', {
    registry: () => ({ accounts: [{ id: 'claude-work', provider: 'claude' }] }),
    PROVIDERS: { claude: { quota: true } },
    cachedQuota: async () => cached,
    trayFacts,
    refreshTray: () => {},
    withMeterTones,
    loadSettings: () => ({ thresholds: LEVELS }),
  });
  const answer = await handler(null, 'claude-work');
  assert.deepEqual(answer.windows.map((w) => w.tone), ['warn', 'ok'], 'a five-hour meter at 82% with a level of 80 arrives amber');
  assert.equal(trayFacts.quotas['claude-work'].windows[0].tone, undefined, 'the reading kept for the tray is the one without colours');
  const lower = handlerOf('sb:quota', {
    registry: () => ({ accounts: [{ id: 'claude-work', provider: 'claude' }] }),
    PROVIDERS: { claude: { quota: true } },
    cachedQuota: async () => READING(),
    trayFacts: { quotas: {} },
    refreshTray: () => {},
    withMeterTones,
    loadSettings: () => ({ thresholds: { session: 90, week: 30 } }),
  });
  assert.deepEqual((await lower(null, 'claude-work')).windows.map((w) => w.tone), ['ok', 'warn'], 'from the levels saved now, not fixed ones');
});

test('Antigravity\'s usage answer carries the same colours, from the same levels', async () => {
  const trayFacts = {};
  const handler = handlerOf('sb:antigravityQuota', {
    getAntigravityQuota: async () => ({ source: 'live', windows: [{ key: 'gemini-5h', label: 'Gemini (five-hour)', usedPercent: 82 }, { key: 'gemini-week', label: 'Gemini (week)', usedPercent: 100 }] }),
    trayFacts,
    withMeterTones,
    loadSettings: () => ({ thresholds: LEVELS }),
  });
  const answer = await handler(null, true);
  assert.deepEqual(answer.windows.map((w) => w.tone), ['warn', 'bad']);
  assert.equal(trayFacts.antigravityQuota.windows[0].tone, undefined, 'the Switching list\'s copy is the reading as it came');
});

test('sb:cycleTheme steps through all three appearance modes and flips the visible theme on the first click from Match Windows', () => {
  assert.deepEqual(
    ['system', 'dark', 'light'].map((m) => nextThemeMode(m, 'light')),
    ['dark', 'light', 'system'],
    'on Light Windows: Match Windows flips straight to Dark, then Light, then Match Windows',
  );
  assert.deepEqual(
    ['system', 'light', 'dark'].map((m) => nextThemeMode(m, 'dark')),
    ['light', 'dark', 'system'],
    'on Dark Windows: Match Windows flips straight to Light, then Dark, then Match Windows',
  );
  let saved = { theme: 'system' };
  let systemTheme = 'dark';
  let broadcasts = 0;
  const currentThemeInfo = (mode = saved.theme) => themeToggleInfo({ theme: mode, systemTheme });
  const handler = handlerOf('sb:cycleTheme', {
    loadSettings: () => ({ ...saved }),
    saveSettings: (next) => { saved = { ...next }; },
    currentThemeInfo,
    applyThemeSetting: (mode) => currentThemeInfo(mode),
    broadcastTheme: () => { broadcasts += 1; },
  });
  const first = handler();
  assert.equal(first.theme, 'light');
  assert.equal(first.effectiveTheme, 'light');
  assert.equal(first.title, 'Appearance: Light (click for Dark)');
  assert.equal(saved.theme, 'light');
  const second = handler();
  assert.equal(second.theme, 'dark');
  assert.equal(second.title, 'Appearance: Dark (click for Match Windows)');
  const third = handler();
  assert.equal(third.theme, 'system');
  assert.equal(third.effectiveTheme, 'dark');
  assert.equal(third.title, 'Appearance: Match Windows (click for Light)');
  assert.equal(broadcasts, 3);
  systemTheme = 'light';
  const fourth = handler();
  assert.equal(fourth.theme, 'dark', 'when Windows is light, Match Windows flips to Dark on the first click');
});

// ---- a redraw after a change Switchboard did not make itself

/**
 * The machine as the two reproduced cases had it: Antigravity's keyring entry and its CLI on
 * PATH change while a drawing of Accounts is being worked out. The drawing reads them first
 * and then waits, as stateSnapshot does on a Claude Code sign-in check.
 */
function machine() {
  const outside = { signedIn: false, cliInstalled: false, tools: [{ id: 'kiro', signedIn: false }] };
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const presence = async () => ({ appInstalled: true, cliInstalled: outside.cliInstalled, signedIn: outside.signedIn });
  const tools = async () => outside.tools.map((t) => ({ ...t }));
  // Writes counted by core never change here: none of these is a write of Switchboard's.
  const stateDrawings = sharedUntilWritten(async () => {
    const ag = antigravityForWindow(await presence());
    const others = await tools();
    await gate;
    return { antigravityCard: ag, presence: others };
  }, { version: () => 'no writes' });
  const scope = { stateDrawings, antigravityPresence: presence, antigravityForWindow, detectPresence: tools };
  return { outside, open, stateDrawings, antigravity: handlerOf('sb:antigravity', scope), presenceAnswer: handlerOf('sb:presence', scope) };
}

test('Antigravity\'s Sign in wait: the redraw after it sees the sign-in is never handed the drawing begun before it', async () => {
  const m = machine();
  const minuteCheck = m.stateDrawings.ask();
  m.outside.signedIn = true;
  assert.equal((await m.antigravity(null)).signedIn, true, 'the wait\'s own read sees the sign-in');
  const redraw = m.stateDrawings.ask();
  m.open();
  assert.equal((await minuteCheck).antigravityCard.signedIn, false, 'the drawing begun before read the keyring before the sign-in');
  assert.notEqual(redraw, minuteCheck);
  assert.equal((await redraw).antigravityCard.signedIn, true, 'not "Not signed in" under "Antigravity signed in."');
});

test('Antigravity\'s Install CLI wait: the redraw after it finds the CLI draws the card, not the Install CLI row', async () => {
  const m = machine();
  const minuteCheck = m.stateDrawings.ask();
  m.outside.cliInstalled = true;
  assert.equal((await m.antigravity(null, { fresh: true })).cliInstalled, true);
  const redraw = m.stateDrawings.ask();
  m.open();
  assert.equal((await minuteCheck).antigravityCard.cliInstalled, false);
  assert.equal((await redraw).antigravityCard.cliInstalled, true);
});

test('the single sign-in tools\' Sign in wait, and Sync plan\'s, get a drawing of their own after their read', async () => {
  const m = machine();
  const minuteCheck = m.stateDrawings.ask();
  m.outside.tools = [{ id: 'kiro', signedIn: true }];
  assert.equal((await m.presenceAnswer(null)).find((t) => t.id === 'kiro').signedIn, true);
  const redraw = m.stateDrawings.ask();
  assert.notEqual(redraw, minuteCheck);
  // Sync plan waits on the same Antigravity read, for a plan the desktop app wrote.
  const next = m.stateDrawings.ask();
  assert.equal(next, redraw, 'pages asking with no read between still share one');
  await m.antigravity(null);
  assert.notEqual(m.stateDrawings.ask(), redraw);
  m.open();
  assert.equal((await redraw).presence.find((t) => t.id === 'kiro').signedIn, true);
});
