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

// test('the window\'s usage answer for an account carries each meter\'s colour from the saved warning levels', async () => {
test('the window\'s usage answer for an account carries each meter\'s colour, the same whatever warning levels are saved', async () => {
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
  // assert.deepEqual(answer.windows.map((w) => w.tone), ['warn', 'ok'], 'a five-hour meter at 82% with a level of 80 arrives amber');
  assert.deepEqual(answer.windows.map((w) => w.tone), ['warn', 'ok'], 'a five-hour meter at 82% arrives amber, a week at 40% green');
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
  // assert.deepEqual((await lower(null, 'claude-work')).windows.map((w) => w.tone), ['ok', 'warn'], 'from the levels saved now, not fixed ones');
  assert.deepEqual((await lower(null, 'claude-work')).windows.map((w) => w.tone), ['warn', 'ok'], 'the same under other saved levels: they decide alerts, not colours');
});

// test('Antigravity\'s usage answer carries the same colours, from the same levels', async () => {
test('Antigravity\'s usage answer carries the same colours, by the same rule', async () => {
  const trayFacts = {};
  const handler = handlerOf('sb:antigravityQuota', {
    // getAntigravityQuota: async () => ({ source: 'live', windows: [{ key: 'gemini-5h', label: 'Gemini (five-hour)', usedPercent: 82 }, { key: 'gemini-week', label: 'Gemini (week)', usedPercent: 100 }] }),
    // 75% is under the saved five-hour level of 80%, so only the fixed rule draws it amber.
    getAntigravityQuota: async () => ({ source: 'live', windows: [{ key: 'gemini-5h', label: 'Gemini (five-hour)', usedPercent: 75 }, { key: 'gemini-week', label: 'Gemini (week)', usedPercent: 100 }] }),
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

test('moving, restarting, maximising, restoring or closing the compact Usage Monitor keeps its fitted height and keeps userSized false until a real resize', async () => {
  const flyoutSrc = mainSlice('const DEFAULT_FLYOUT_WIDTH = 480;', '\nfunction showFlyout(');
  let persisted = { flyoutBounds: null, flyoutPinned: true };

  const startSession = () => {
    const timers = [];
    const fakeSetTimeout = (fn) => { timers.push(fn); return timers.length; };
    const fakeClearTimeout = () => {};
    const flushTimers = () => { while (timers.length) timers.shift()(); };

    let refreshes = 0;
    let lastWin = null;
    class FakeBrowserWindow {
      constructor(opts) {
        this.opts = opts;
        this.destroyed = false;
        this.maximized = false;
        this.bounds = { x: opts.x ?? 800, y: opts.y ?? 380, width: opts.width, height: opts.height };
        this.preMaxBounds = { ...this.bounds };
        this.listeners = {};
        this.webContents = { send: (ch) => { if (ch === 'sb:refresh') refreshes += 1; } };
        lastWin = this;
      }
      loadFile() {}
      isDestroyed() { return this.destroyed; }
      isMaximized() { return this.maximized; }
      isMinimized() { return false; }
      getBounds() { return { ...this.bounds }; }
      setBounds(b) { this.bounds = { ...b }; }
      setSize(w, h) { this.bounds = { ...this.bounds, width: w, height: h }; }
      on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
      emit(ev) { for (const fn of (this.listeners[ev] || [])) fn(); }
      maximize() {
        this.preMaxBounds = { ...this.bounds };
        // Simulate a transitional resize before maximize is reported, covered by toggle-maximize's flag.
        this.bounds = { x: 0, y: 0, width: 1920, height: 1040 };
        this.emit('resize');
        this.maximized = true;
        this.emit('maximize');
      }
      unmaximize() {
        // Electron clears isMaximized() first and can emit a resize while bounds still reflect
        // the maximised frame before restoring pre-maximise bounds and emitting unmaximize.
        this.maximized = false;
        this.emit('resize');
        this.bounds = { ...this.preMaxBounds };
        this.emit('resize');
        this.emit('move');
        this.emit('unmaximize');
      }
      closeForReal() {
        this.destroyed = true;
        this.emit('closed');
      }
    }

    const screen = {
      getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
    };
    const tray = { getBounds: () => ({ x: 1700, y: 1040, width: 24, height: 24 }) };
    const loadSettings = () => ({ ...persisted });
    const saveSettings = (next) => { persisted = { ...next }; };

    // eslint-disable-next-line no-new-func
    const env = new Function(
      'BrowserWindow', 'path', 'here', 'screen', 'tray', 'loadSettings', 'saveSettings', 'hideFlyout', 'setTimeout', 'clearTimeout', 'windowIconImage',
      `let flyoutWin = null;
      ${flyoutSrc}
      const scope = {
        get flyoutWin() { return flyoutWin; },
        set flyoutWin(v) { flyoutWin = v; },
        get liveFlyoutBounds() { return liveFlyoutBounds; },
        set liveFlyoutBounds(v) { liveFlyoutBounds = v; },
        get flyoutWasMaximized() { return flyoutWasMaximized; },
        set flyoutWasMaximized(v) { flyoutWasMaximized = v; },
        get flyoutProgrammaticResize() { return flyoutProgrammaticResize; },
        set flyoutProgrammaticResize(v) { flyoutProgrammaticResize = v; },
        get flyoutBoundsTimer() { return flyoutBoundsTimer; },
        get autoFlyoutBounds() { return autoFlyoutBounds; },
        set autoFlyoutBounds(v) { autoFlyoutBounds = v; },
        DEFAULT_FLYOUT_WIDTH, DEFAULT_FLYOUT_HEIGHT,
        createFlyoutWindow, positionFlyoutWindow, restorableFlyoutBounds, isFlyoutUserSized,
        screen, loadSettings, saveSettings, hideFlyout,
        runQuotaWatch: async () => {}, showWindow: () => {},
        setTimeout, clearTimeout,
      };
      return scope;`,
    )(FakeBrowserWindow, path, path.join(root, 'src'), screen, tray, loadSettings, saveSettings, () => {}, fakeSetTimeout, fakeClearTimeout, () => 'patch-cord-s-icon');

    const proxyScope = new Proxy(env, {
      has: (target, prop) => prop in target,
      get: (target, prop) => target[prop],
      set: (target, prop, val) => { target[prop] = val; return true; },
    });
    const flyoutResizeSrc = MAIN.slice(
      MAIN.indexOf("\nipcMain.handle('sb:flyoutResize',") + 1,
      MAIN.indexOf('\n});\n', MAIN.indexOf("\nipcMain.handle('sb:flyoutResize',")) + 4,
    );
    const flyoutActionSrc = MAIN.slice(
      MAIN.indexOf("\nipcMain.handle('sb:flyoutAction',") + 1,
      MAIN.indexOf('\n});\n', MAIN.indexOf("\nipcMain.handle('sb:flyoutAction',")) + 4,
    );
    const handlers = {};
    // eslint-disable-next-line no-new-func
    new Function('ipcMain', 'scope', `with (scope) {\n${flyoutResizeSrc}\n${flyoutActionSrc}\n}`)(
      { handle: (c, fn) => { handlers[c] = fn; } },
      proxyScope,
    );

    return {
      env,
      flyoutResize: (h) => handlers['sb:flyoutResize'](null, h),
      flyoutAction: (a) => handlers['sb:flyoutAction'](null, a),
      getWin: () => lastWin,
      getRefreshes: () => refreshes,
      flushTimers,
    };
  };

  // 1. Session 1: auto-fit docked panel to 480x800, then drag by title bar to (300, 100).
  const s1 = startSession();
  s1.env.createFlyoutWindow();
  s1.env.positionFlyoutWindow();
  s1.flushTimers();
  s1.flyoutResize(800);
  s1.flushTimers();
  assert.deepEqual(s1.getWin().getBounds().height, 800);

  s1.getWin().bounds = { x: 300, y: 100, width: 480, height: 800 };
  s1.getWin().emit('move');
  s1.flushTimers();
  assert.deepEqual(
    { moved: s1.env.restorableFlyoutBounds().userMoved, sized: s1.env.restorableFlyoutBounds().userSized, height: persisted.flyoutBounds.height },
    { moved: true, sized: false, height: 800 },
    'moving a fitted 800 px compact panel saves height 800 with userSized false',
  );

  // 2. Session 2 (restart): reopens at 480x800 (not 650!) with userSized false, and another move keeps both.
  const s2 = startSession();
  s2.env.createFlyoutWindow();
  s2.env.positionFlyoutWindow();
  s2.flushTimers();
  assert.equal(s2.getWin().opts.height, 800, 'restarted moved panel opens at its saved 800 px height');
  assert.equal(s2.env.restorableFlyoutBounds().userSized, false);
  s2.getWin().bounds = { x: 340, y: 120, width: 480, height: 800 };
  s2.getWin().emit('move');
  s2.flushTimers();
  assert.equal(s2.env.restorableFlyoutBounds().userSized, false, 'moving again after restart still keeps userSized false');
  assert.equal(persisted.flyoutBounds.height, 800);

  // Legacy settings entry without userSized property at default 480x650 reads false; custom size reads true.
  assert.equal(s2.env.isFlyoutUserSized({ x: 220, y: 140, width: 480, height: 650 }), false);
  assert.equal(s2.env.isFlyoutUserSized({ x: 220, y: 140, width: 540, height: 780 }), true);

  // 3. Maximise and restore via toggle-maximize AND via native OS Win+Up / Win+Down: userSized stays false.
  await s2.flyoutAction('toggle-maximize');
  s2.flushTimers();
  assert.equal(s2.getWin().isMaximized(), true);
  await s2.flyoutAction('toggle-maximize');
  s2.flushTimers();
  assert.equal(s2.env.restorableFlyoutBounds().userSized, false, 'button maximise then restore keeps userSized false');

  // Native OS maximize/unmaximize (bypassing toggle-maximize):
  s2.getWin().maximized = true;
  s2.getWin().preMaxBounds = { x: 340, y: 120, width: 480, height: 800 };
  s2.getWin().bounds = { x: 0, y: 0, width: 1920, height: 1040 };
  s2.getWin().emit('maximize');
  s2.getWin().unmaximize();
  assert.equal(s2.env.restorableFlyoutBounds().userSized, false, 'OS restore resize burst does not mark userSized');
  s2.flushTimers();

  // 4. After the 100 ms unmaximize clear, a real manual resize IS recorded and refreshes the panel.
  const beforeResizeRefreshes = s2.getRefreshes();
  s2.getWin().bounds = { x: 340, y: 120, width: 620, height: 860 };
  s2.getWin().emit('resize');
  s2.flushTimers();
  assert.equal(s2.env.restorableFlyoutBounds().userSized, true, 'manual resize after restore is recorded');
  assert.equal(s2.getRefreshes(), beforeResizeRefreshes + 1);

  // 5. dock-tray resets saved bounds and userSized back to false.
  await s2.flyoutAction('dock-tray');
  s2.flushTimers();
  assert.equal(s2.env.restorableFlyoutBounds().userSized, false);
  assert.equal(s2.env.restorableFlyoutBounds().userMoved, false);

  // 6. Closing the window for real (Alt+F4) while maximised resets flyoutWasMaximized so the next
  //    window records moves and resizes normally.
  await s2.flyoutAction('toggle-maximize');
  s2.flushTimers();
  assert.equal(s2.env.flyoutWasMaximized, true);
  s2.getWin().closeForReal();
  s2.env.createFlyoutWindow();
  s2.getWin().bounds = { x: 200, y: 120, width: 700, height: 900 };
  s2.getWin().emit('move');
  s2.getWin().emit('resize');
  s2.flushTimers();
  assert.equal(s2.env.restorableFlyoutBounds().userMoved, true, 'reopened window after Alt+F4 records moves');
  assert.equal(s2.env.restorableFlyoutBounds().userSized, true, 'reopened window after Alt+F4 records resizes');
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
