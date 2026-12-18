import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';
import { sharedUntilWritten } from '../core/attention.js';
import { withMeterTones } from '../core/hooks.js';
import { antigravityForWindow } from '../core/account-cards.js';
import { nextThemeMode, readSystemTheme, THEME_MODES, themeToggleInfo } from '../core/settings.js';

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

function mainSlice(fromText, toText) {
  const from = MAIN.indexOf(fromText);
  assert.ok(from >= 0, `found ${fromText}`);
  const end = MAIN.indexOf(toText, from);
  assert.ok(end > from, `found ${toText}`);
  return MAIN.slice(from, end);
}

test('sb:cycleTheme steps through all three appearance modes even though Electron flips shouldUseDarkColors when themeSource is forced', () => {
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

  // Real Electron reports the forced theme on nativeTheme.shouldUseDarkColors once themeSource
  // leaves 'system'. Lift main.js's real applyThemeSetting and currentThemeInfo to prove all
  // three choices are still reached on both dark and light Windows.
  const themeFnsSrc = mainSlice('let rememberedSystemTheme = null;', '\nfunction broadcastTheme()');
  const buildHarness = ({ initialSaved = 'system', osDark = true } = {}) => {
    let saved = { theme: initialSaved };
    let broadcasts = 0;
    const nativeTheme = {
      osDark,
      themeSource: 'system',
      get shouldUseDarkColors() {
        if (this.themeSource === 'dark') return true;
        if (this.themeSource === 'light') return false;
        return this.osDark;
      },
    };
    const loadSettings = () => ({ ...saved });
    const saveSettings = (next) => { saved = { ...next }; };
    // eslint-disable-next-line no-new-func
    const { applyThemeSetting, currentThemeInfo } = new Function(
      'THEME_MODES', 'nativeTheme', 'loadSettings', 'readSystemTheme', 'themeToggleInfo',
      `${themeFnsSrc}\nreturn { applyThemeSetting, currentThemeInfo };`,
    )(THEME_MODES, nativeTheme, loadSettings, readSystemTheme, themeToggleInfo);
    // Startup applies whatever theme was saved while nativeTheme.themeSource starts at 'system'.
    applyThemeSetting(saved.theme);
    const handler = handlerOf('sb:cycleTheme', {
      loadSettings,
      saveSettings,
      currentThemeInfo,
      applyThemeSetting,
      broadcastTheme: () => { broadcasts += 1; },
    });
    return { handler, nativeTheme, getSaved: () => saved, getBroadcasts: () => broadcasts };
  };

  // Dark Windows, starting from Match Windows: Light -> Dark -> Match Windows.
  const darkWin = buildHarness({ initialSaved: 'system', osDark: true });
  const first = darkWin.handler();
  assert.equal(first.theme, 'light');
  assert.equal(first.effectiveTheme, 'light');
  assert.equal(darkWin.nativeTheme.shouldUseDarkColors, false, 'Electron now reports false because themeSource is forced light');
  assert.equal(first.title, 'Appearance: Light (click for Dark)');
  assert.equal(darkWin.getSaved().theme, 'light');
  const second = darkWin.handler();
  assert.equal(second.theme, 'dark', 'second click reaches Dark instead of bouncing back to Match Windows');
  assert.equal(second.title, 'Appearance: Dark (click for Match Windows)');
  const third = darkWin.handler();
  assert.equal(third.theme, 'system');
  assert.equal(third.effectiveTheme, 'dark');
  assert.equal(third.title, 'Appearance: Match Windows (click for Light)');
  assert.equal(darkWin.getBroadcasts(), 3);

  // If Windows switches to Light while Switchboard is in Match Windows, the next cycle adapts.
  darkWin.nativeTheme.osDark = false;
  const fourth = darkWin.handler();
  assert.equal(fourth.theme, 'dark', 'when Windows is light, Match Windows flips to Dark on the first click');
  const fifth = darkWin.handler();
  assert.equal(fifth.theme, 'light', 'second click on Light Windows reaches fixed Light');
  const sixth = darkWin.handler();
  assert.equal(sixth.theme, 'system');
  assert.equal(sixth.effectiveTheme, 'light');

  // Dark Windows starting from a saved fixed 'light' setting at app launch still remembers dark OS.
  const savedFixed = buildHarness({ initialSaved: 'light', osDark: true });
  assert.equal(savedFixed.handler().theme, 'dark');
  assert.equal(savedFixed.handler().theme, 'system');
});

test('moving the compact Usage Monitor or maximising then restoring it keeps userSized false until a real resize', async () => {
  const flyoutSrc = mainSlice('const DEFAULT_FLYOUT_WIDTH = 480;', '\nfunction createFlyoutWindow()');
  let saved = { flyoutBounds: null, flyoutPinned: true };
  const timers = [];
  const fakeSetTimeout = (fn) => { timers.push(fn); return timers.length; };
  const fakeClearTimeout = () => {};
  const flushTimers = () => { while (timers.length) timers.shift()(); };

  let bounds = { x: 800, y: 380, width: 480, height: 650 };
  let maximized = false;
  let refreshes = 0;
  const listeners = {};
  const flyoutWin = {
    isDestroyed: () => false,
    isMaximized: () => maximized,
    isMinimized: () => false,
    getBounds: () => ({ ...bounds }),
    on: (ev, fn) => { listeners[ev] = fn; },
    maximize() {
      maximized = true;
      bounds = { x: 0, y: 0, width: 1920, height: 1080 };
      listeners.resize?.();
      listeners.maximize?.();
    },
    unmaximize() {
      // Electron sets isMaximized() to false and restores bounds BEFORE firing resize and unmaximize.
      maximized = false;
      bounds = { x: 220, y: 140, width: 480, height: 650 };
      listeners.resize?.();
      listeners.move?.();
      listeners.unmaximize?.();
    },
    webContents: { send: (ch) => { if (ch === 'sb:refresh') refreshes += 1; } },
  };
  const screen = { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] };
  const loadSettings = () => ({ ...saved });
  const saveSettings = (next) => { saved = { ...next }; };

  // eslint-disable-next-line no-new-func
  const api = new Function(
    'flyoutWin', 'screen', 'loadSettings', 'saveSettings', 'setTimeout', 'clearTimeout',
    `${flyoutSrc}
    flyoutWin.on('resize', rememberFlyoutBounds);
    flyoutWin.on('move', rememberFlyoutBounds);
    flyoutWin.on('maximize', () => { flyoutWasMaximized = true; });
    flyoutWin.on('unmaximize', () => { setTimeout(() => { if (!flyoutWin.isMaximized()) flyoutWasMaximized = false; }, 100); });
    return {
      restorableFlyoutBounds,
      isFlyoutUserSized,
      getState: () => ({ liveFlyoutBounds }),
      setFlags: (f) => {
        if ('flyoutProgrammaticResize' in f) flyoutProgrammaticResize = f.flyoutProgrammaticResize;
        if ('flyoutWasMaximized' in f) flyoutWasMaximized = f.flyoutWasMaximized;
        if ('liveFlyoutBounds' in f) liveFlyoutBounds = f.liveFlyoutBounds;
      },
    };`,
  )(flyoutWin, screen, loadSettings, saveSettings, fakeSetTimeout, fakeClearTimeout);

  // 1. Plain move of the 480x650 compact panel: userMoved becomes true, userSized stays false.
  bounds = { x: 220, y: 140, width: 480, height: 650 };
  listeners.move();
  flushTimers();
  assert.deepEqual(
    { moved: api.restorableFlyoutBounds().userMoved, sized: api.restorableFlyoutBounds().userSized },
    { moved: true, sized: false },
    'dragging the panel by its title bar never turns on userSized',
  );
  assert.equal(saved.flyoutBounds.userSized, false, 'persisted settings record userSized: false');
  assert.equal(refreshes, 1, 'notified renderer so the Dock button shows');

  // Legacy settings entry without userSized property at default 480x650 also reads userSized: false.
  assert.equal(api.isFlyoutUserSized({ x: 220, y: 140, width: 480, height: 650 }), false);
  assert.equal(api.isFlyoutUserSized({ x: 220, y: 140, width: 540, height: 780 }), true);

  // 2. Maximise and restore (both via toggle-maximize and via OS Win+Down where resize fires with
  //    isMaximized() already false): userSized stays false.
  flyoutWin.maximize();
  flyoutWin.unmaximize();
  flushTimers();
  assert.equal(api.restorableFlyoutBounds().userSized, false, 'maximise then restore keeps userSized false');

  // 3. Real manual resize by the user on the already-moved panel: userSized flips to true and notifies renderer.
  const beforeResizeRefreshes = refreshes;
  bounds = { x: 220, y: 140, width: 560, height: 820 };
  listeners.resize();
  flushTimers();
  assert.equal(api.restorableFlyoutBounds().userSized, true, 'manual resize turns on userSized');
  assert.equal(saved.flyoutBounds.userSized, true);
  assert.equal(refreshes, beforeResizeRefreshes + 1, 'renderer refreshed when userSized turns on');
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
