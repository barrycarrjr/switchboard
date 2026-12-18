import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';
import { loadPage } from '../test-support/fake-page.js';
import { pageText } from '../test-support/stylesheet.js';

/**
 * The window's six tabs: their order and names, the line under the strip that says what
 * each is for, the sub-pages each holds, and where every name a page is opened by lands.
 * The tab table and the two decisions are lifted out of index.html by text and run here.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = pageText('window');

function lift(name) {
  const lines = HTML.split('\n');
  const fn = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  if (fn >= 0) {
    const end = lines.findIndex((l, i) => i > fn && l === '}');
    assert.ok(end > fn, `found the end of ${name}`);
    return lines.slice(fn, end + 1).join('\n');
  }
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `));
  assert.ok(start >= 0, `found ${name} in index.html`);
  const end = lines.findIndex((l, i) => i > start && l === '];');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

const TOP_TABS = new Function(`${lift('TOP_TABS')}\nreturn TOP_TABS;`)();
const resolveTab = new Function(`${lift('resolveTab')}\nreturn resolveTab;`)();
const healthDotView = new Function(`${lift('healthDotView')}\nreturn healthDotView;`)();

const PANELS = new Set([...HTML.matchAll(/<div class="panel[^"]*" id="tab-([a-z-]+)"/g)].map((m) => m[1]));

test('the strip shows six tabs, in this order, with these names', () => {
  assert.deepEqual(TOP_TABS.map((t) => t.label), ['Accounts', 'Tools', 'Add-ons', 'Other places', 'Health', 'Settings']);
  const buttons = [...HTML.matchAll(/<button class="tab[^"]*" data-tab="([a-z-]+)">([^<]+)/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(buttons, TOP_TABS.map((t) => [t.id, t.label]), 'the markup follows the tab table');
});

test('every tab has its one line under the strip, word for word', () => {
  assert.deepEqual(Object.fromEntries(TOP_TABS.map((t) => [t.label, t.purpose])), {
    Accounts: 'Your AI subscriptions. See how much each has left and choose which one new terminals use.',
    Tools: 'Install, update and open the AI coding tools on this computer.',
    'Add-ons': 'Rules, skills and MCP servers. Set them up once here and switch them on for the tools you choose.',
    'Other places': 'Lend the Claude Code accounts signed in here to your own WSL, T3 Code or another computer. Skip this unless you use one of those.',
    Health: 'Checks for sign-in and billing problems on this computer, and whether each AI service is up.',
    Settings: 'How Switchboard starts, alerts you and backs up its own records.',
  });
  // The first paint, before any script runs, already says what Accounts is for.
  assert.match(HTML, new RegExp(`<p class="purpose" id="purpose">${TOP_TABS[0].purpose.replace(/\./g, '\\.')}</p>`));
});

test('each tab holds these sub-pages, in this order', () => {
  assert.deepEqual(Object.fromEntries(TOP_TABS.map((t) => [t.label, t.pages.map(([, label]) => label)])), {
    Accounts: ['Accounts', 'Switching list'],
    Tools: ['Command-line tools', 'Desktop apps', 'Local models'],
    'Add-ons': ['Rules', 'Skills & plugins', 'MCP servers', 'Browse', 'Scheduled'],
    'Other places': [],
    Health: ['Checks', 'Service status'],
    Settings: ['General', 'Alerts', 'Backup', 'About'],
  });
});

test('every sub-page button opens a page of its own tab that exists in the window', () => {
  for (const tab of TOP_TABS) {
    assert.ok(PANELS.has(tab.id), `${tab.label} opens a real panel`);
    for (const [id, label] of tab.pages) {
      const dest = resolveTab(id);
      assert.equal(dest.top, tab.id, `${label} lights ${tab.label}`);
      assert.ok(PANELS.has(dest.panel), `${label} shows a real panel`);
    }
  }
  const addOns = TOP_TABS.find((t) => t.label === 'Add-ons');
  assert.deepEqual(addOns.pages.map(([id]) => resolveTab(id).view), ['rules', 'skills', 'mcp', 'browse', 'automations']);
});

test('Health opens on Checks and Settings opens on General', () => {
  assert.deepEqual(resolveTab('health'), { top: 'health', panel: 'health', view: null, browse: null });
  assert.equal(TOP_TABS.find((t) => t.label === 'Health').pages[0][1], 'Checks');
  assert.deepEqual(resolveTab('settings'), { top: 'settings', panel: 'settings', view: null, browse: null });
});

test('the old names of moved and renamed pages land on their new homes', () => {
  const where = (name) => { const d = resolveTab(name); return [d.top, d.panel]; };
  assert.deepEqual(where('lanes'), ['accounts', 'lanes'], 'Failover Lanes is the Switching list');
  assert.deepEqual(where('providers'), ['providers', 'providers'], 'CLI Providers is Command-line tools');
  assert.deepEqual(where('apps'), ['providers', 'apps'], 'Apps & Bridges is Desktop apps');
  assert.deepEqual(where('gateway'), ['gateway', 'gateway'], 'Gateway is Other places');
  assert.deepEqual(where('mcp'), ['mcp', 'mcp'], 'Customizations is Add-ons');
  assert.deepEqual(where('doctor'), ['health', 'health'], 'Doctor is Checks');
  assert.deepEqual(where('provider-status'), ['health', 'provider-status'], 'Provider Status is Service status');
  assert.deepEqual(where('settings'), ['settings', 'settings'], 'Settings left Health & Settings for its own tab');
  assert.deepEqual(where('about'), ['settings', 'about'], 'About moved with Settings');
  assert.deepEqual(where('#health'), ['health', 'health'], 'a hash in front changes nothing');
  assert.equal(resolveTab('mcp:active').view, 'rules', 'Installed opens on the first of its parts');
  assert.deepEqual([resolveTab('mcp:marketplace').view, resolveTab('mcp:marketplace').browse], ['browse', 'market']);
  assert.deepEqual([resolveTab('mcp:catalog').view, resolveTab('mcp:catalog').browse], ['browse', 'catalog']);
  assert.deepEqual([resolveTab('mcp:browse-plugins').view, resolveTab('mcp:browse-plugins').browse], ['browse', 'plugin'], 'an empty plugin list opens Browse on plugins');
  assert.equal(resolveTab('mcp').view, null, 'with no sub-page named, Add-ons keeps the last one open');
});

test('a name nobody knows opens Accounts, never a blank page', () => {
  for (const name of ['', null, undefined, 'nowhere', 'health & settings', 'tab-health', 'constructor', '__proto__', 'tostring']) {
    const d = resolveTab(name);
    assert.deepEqual([d.top, d.panel], ['accounts', 'accounts'], String(name));
  }
  assert.equal(resolveTab('mcp:nowhere').view, null, 'an unknown Add-ons sub-page keeps the current one');
  assert.equal(resolveTab('mcp:constructor').view, null, 'a name every object has is still unknown');
  assert.equal(resolveTab('mcp:__proto__').view, null);
});

test('every page the tray, the notices, the Usage Monitor and the window ask for exists', () => {
  const tray = withoutComments(fs.readFileSync(path.join(root, 'core', 'tray.js'), 'utf8'));
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  const monitor = fs.readFileSync(path.join(root, 'src', 'ui', 'usage-monitor.html'), 'utf8');
  const asked = new Set([
    ...[...tray.matchAll(/action: 'open:([a-z-]+)'/g)].map((m) => m[1]),
    ...[...monitor.matchAll(/'open:([a-z-]+)'/g)].map((m) => m[1]),
    ...[...main.matchAll(/showWindow\('([a-z-]+)'\)/g)].map((m) => m[1]),
    ...[...HTML.matchAll(/openTab\('([a-z:-]+)'\)/g)].map((m) => m[1]),
  ]);
  // The Usage Monitor is its own window, opened by main.js rather than by a tab.
  asked.delete('flyout');
  assert.ok(asked.has('health') && asked.has('about') && asked.has('lanes'), 'the tray and notices were read');
  for (const name of asked) {
    const d = resolveTab(name);
    assert.ok(PANELS.has(d.panel), `${name} shows a real panel`);
    if (name !== 'accounts') assert.notEqual(d.panel, 'accounts', `${name} is not sent to Accounts by default`);
  }
});

test('the strip wraps rather than scrolls, and the title bar no longer holds the theme switch', () => {
  // Every rule for the strip is read, so a later one (a media query, a dark-mode block) that
  // turns scrolling back on is seen too.
  const rules = [...HTML.matchAll(/(?:^|[\s,}])\.tabs\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(rules.length >= 1, 'found the strip rule');
  assert.match(rules[0], /flex-wrap:wrap/);
  assert.match(rules[0], /overflow:hidden/);
  for (const rule of rules) assert.doesNotMatch(rule, /overflow-x:\s*(auto|scroll)|flex-wrap:\s*nowrap/);
  const titlebar = HTML.slice(HTML.indexOf('<div class="titlebar">'), HTML.indexOf('<div class="tabs">'));
  assert.doesNotMatch(titlebar, /data-theme-mode|Light|Dark/);
});

test('the Health tab shows its dot only while something needs the person, and says how many', () => {
  assert.deepEqual(healthDotView(null), { show: false, label: '' });
  assert.deepEqual(healthDotView({ needed: false, count: 0, items: [] }), { show: false, label: '' });
  assert.deepEqual(healthDotView({ needed: true, count: 1 }), { show: true, label: 'Health: 1 check needs you' });
  assert.deepEqual(healthDotView({ needed: true, count: 3 }), { show: true, label: 'Health: 3 checks need you' });
  assert.match(HTML, /data-tab="health">Health<span class="tab-dot" id="healthDot" hidden><\/span>/);
});

test('the window asks core whether anything needs the person, over the bridge', () => {
  const preload = fs.readFileSync(path.join(root, 'src', 'preload.cjs'), 'utf8');
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  assert.match(preload, /attention: \(\) => ipcRenderer\.invoke\('sb:attention'\)/);
  // The answer is core's status sentence, which carries the count and the list as well.
  const handler = main.slice(main.indexOf("ipcMain.handle('sb:attention'"));
  // assert.match(handler.slice(0, 400), /await doctorRuns\.recent\(DOCTOR_REUSE_MS\);\n\s+return statusNow\(\);/);
  assert.match(handler.slice(0, 400), /await doctorRuns\.whenShown\(\);\n\s+return statusNow\(\);/);
  // The answer is built in core (statusKeeper) from the last run and the facts of the moment.
  const statusNow = main.slice(main.indexOf('function statusNow('));
  assert.match(statusNow.slice(0, 200), /return attention\.answer\(statusFacts\(inputs\)\);/);
  // assert.match(main, /import \{ statusKeeper, trayIconFile \} from '\.\.\/core\/attention\.js';/);
  // assert.match(main, /import \{ keptAnswers, statusKeeper, trayIconFile \} from '\.\.\/core\/attention\.js';/);
  // assert.match(main, /import \{ keptAnswers, oneRunAtATime, passOneAtATime, statusKeeper, trayIconFile, TRAY_PASS_MS \} from '\.\.\/core\/attention\.js';/);
  assert.match(main, /import \{ keptAnswers, oneRunAtATime, passOneAtATime, sharedUntilWritten, statusKeeper, trayIconFile, TRAY_PASS_MS \} from '\.\.\/core\/attention\.js';/);
});

test('the checks run one at a time: Run checks again and the dot share a run that is still working', () => {
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  // The keeper runs the checks one at a time (oneRunAtATime inside statusKeeper).
  assert.match(main, /const attention = statusKeeper\(\{ check: runDoctorChecks, extras: statusExtras, facts: \(\) => statusFacts\(\), redraw: \(\) => refresh\(\) \}\);\nconst doctorRuns = attention;/);
  // assert.match(main, /ipcMain\.handle\('sb:doctor', \(_e, opts\) => \(opts\?\.fresh \? doctorRuns\.fresh\(\) : doctorRuns\.run\(\)\)\);/);
  // A fresh run also looks at PATH again (forgetInstalledTools) before it starts.
  assert.match(main, /ipcMain\.handle\('sb:doctor', \(_e, opts\) => \{\n\s+if \(!opts\?\.fresh\) return doctorRuns\.run\(\);\n\s+forgetInstalledTools\(\);\n\s+return doctorRuns\.fresh\(\);\n\}\);/);
  // Run checks again and the redraw after a fix ask for a run that starts after any in progress.
  assert.match(HTML, /run\.addEventListener\('click', \(\) => renderHealth\(\{ fresh: true \}\)\);/);
  assert.match(HTML, /toast\(r\.did \|\| 'Done\.', 'ok'\);\n\s+renderHealth\(\{ fresh: true \}\);/);
  // assert.match(main, /ipcMain\.handle\('sb:attention', async \(\) => \{\n\s+await doctorRuns\.recent\(DOCTOR_REUSE_MS\);/);
  assert.match(main, /ipcMain\.handle\('sb:attention', async \(\) => \{\n\s+await doctorRuns\.whenShown\(\);/);
  assert.equal(main.split('runDoctorChecks(').length - 1, 1, 'nothing but its own definition calls the checks; the shared run is handed the function');
  assert.equal(main.split('runDoctorChecks').length - 1, 2, 'its definition and the one keeper that runs it');
});

test('starting Switchboard hidden in the tray runs no checks for the dot; a shown window does', async () => {
  const healthDotAtStart = new Function(`${lift('healthDotAtStart')}\nreturn healthDotAtStart;`)();
  const runs = async (bridge) => {
    let ran = 0;
    const said = await healthDotAtStart(bridge, () => { ran += 1; });
    assert.equal(said, ran === 1, 'it reports what it did');
    return ran;
  };
  assert.equal(await runs({ isWindowShown: async () => false }), 0, 'hidden in the tray: no checks');
  assert.equal(await runs({ isWindowShown: async () => true }), 1, 'opened at start: the dot is filled in');
  assert.equal(await runs({ isWindowShown: async () => { throw new Error('gone'); } }), 0, 'no answer counts as hidden');
  assert.equal(await runs({}), 0, 'a bridge without the question counts as hidden');
  assert.equal(await runs({ isWindowShown: async () => 'yes' }), 0, 'only a real yes counts');
  // The page's own visibility is never asked: it says "visible" while the window is hidden.
  assert.doesNotMatch(lift('healthDotAtStart'), /document\.(hidden|visibilityState)/);
});

test('the main process tells the page when the window is shown, and answers whether it is', () => {
  // The preload script run as the window runs it, with a stand-in for Electron.
  const preload = fs.readFileSync(path.join(root, 'src', 'preload.cjs'), 'utf8');
  let api = null;
  const invoked = [];
  const listeners = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: {
      invoke: (channel, ...args) => { invoked.push(channel); return Promise.resolve(args); },
      on: (channel, fn) => { listeners[channel] = fn; },
    },
  };
  new Function('require', preload)(() => electron);
  api.isWindowShown();
  assert.deepEqual(invoked, ['sb:isWindowShown']);
  let shown = 0;
  api.onWindowShown(() => { shown += 1; });
  listeners['sb:windowShown']({});
  assert.equal(shown, 1, 'the message reaches the page');
  // The other end, in the main process. It needs Electron, so it is read rather than run.
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  assert.match(main, /win\.on\('show', \(\) => \{ if \(win && !win\.isDestroyed\(\)\) win\.webContents\.send\('sb:windowShown'\); \}\);/);
  assert.match(main, /ipcMain\.handle\('sb:isWindowShown', \(\) => Boolean\(win && !win\.isDestroyed\(\) && win\.isVisible\(\)\)\);/);
  assert.doesNotMatch(main, /paintWhenInitiallyHidden/, 'the window is made as before');
  // And the page listens for the message and asks before its start-up check.
  assert.match(HTML, /if \(sb\.onWindowShown\) sb\.onWindowShown\(\(\) => refreshHealthDot\(\)\);/);
  assert.match(HTML, /setTimeout\(\(\) => healthDotAtStart\(sb, refreshHealthDot\), 1500\);/);
});

test('Checks asks for the process list only while it lists a background program', async () => {
  let asked = 0;
  let programRow = null;
  const fakeDocument = {
    querySelector: (sel) => (sel === '#tab-health .prov[data-bridge-id]' ? programRow : null),
    querySelectorAll: () => [],
  };
  const make = new Function('document', '$', 'sb', 'isCurrentRender', 'setInterval', 'clearInterval', 'bridgeStateView',
    `let runningTimer = null;
${lift('watchRunning')}
return watchRunning;`);
  const watchRunning = make(
    fakeDocument,
    () => ({ classList: { contains: () => true } }),
    { running: async () => { asked += 1; return { apps: {}, bridges: [], known: true }; } },
    () => true, () => 1, () => {}, () => ({ text: '', cls: '' }),
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  watchRunning('health', 1);
  await settle();
  assert.equal(asked, 0, 'no background program, so nothing is asked');
  programRow = {};
  watchRunning('health', 1);
  await settle();
  assert.equal(asked, 1, 'one background program, so its state is asked for');
  programRow = null;
  watchRunning('apps', 1);
  await settle();
  assert.equal(asked, 2, 'Desktop apps always asks: its rows are the apps themselves');
});

test('background programs are watched from Health, Checks, and the desktop apps page no longer lists them', () => {
  const health = lift('renderHealth');
  const apps = lift('renderApps');
  assert.match(lift('appendBackgroundPrograms'), /'Background programs'/);
  assert.match(lift('appendBackgroundPrograms'), /fillBackgroundPrograms\(/);
  // Drawn after the checks and also when they fail, because the list does not depend on them.
  assert.equal(health.split('appendBackgroundPrograms(').length - 1, 2, 'in both paths');
  assert.equal(health.split("watchRunning('health', seq)").length - 1, 2, 'and watched in both');
  assert.doesNotMatch(apps, /Bridges|sb\.bridges\(/);
  assert.match(lift('fillBackgroundPrograms'), /\+ Add a background program/);
  assert.match(lift('fillBackgroundPrograms'), /openRenameBridgeModal\(b\)/);
});

test('the shared AI folder is chosen on Add-ons, Rules, and Backup links there for its ticks', () => {
  const backup = lift('backupFoldersSection');
  assert.match(backup, /openTab\('mcp:rules'\)/);
  assert.match(backup, /sharedFolderSetBackups/);
  assert.doesNotMatch(backup, /sharedFolderChoose|sharedFolderSet\(/);
  const rules = lift('sharedFolderSection');
  assert.match(rules, /sharedFolderChoose/);
  assert.doesNotMatch(rules, /sharedFolderSetBackups/);
  assert.match(lift('renderMcp'), /sharedFolderSection\(sharedState\)/);
  assert.match(lift('renderBackup'), /backupFoldersSection\(sharedState\)/);
});

test('an Appearance choice saves the setting through the bridge, and the arrow keys move the choice', async () => {
  const saved = [];
  let applied = null;
  const chooseTheme = new Function('sb', 'applyThemeInfo', `${lift('chooseTheme')}\nreturn chooseTheme;`)(
    { setTheme: async (mode) => { saved.push(mode); return { mode, effective: mode }; } },
    (info) => { applied = info; },
  );
  await chooseTheme('dark');
  assert.deepEqual(saved, ['dark']);
  assert.deepEqual(applied, { mode: 'dark', effective: 'dark' }, 'the page shows what was saved');
  assert.match(lift('appearanceCard'), /btn\.addEventListener\('click', \(\) => chooseTheme\(mode\)\);/);
  const step = new Function(`${lift('themeChoiceStep')}\nreturn themeChoiceStep;`)();
  assert.deepEqual(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Tab', 'Enter'].map(step), [1, 1, -1, -1, 0, 0]);
});

test('a Health group\'s head says how many of its checks need the person, and nothing when all is fine', () => {
  const { healthGroupPill } = loadPage(['healthGroupPill'], ['healthGroupPill']);
  assert.equal(healthGroupPill([{ level: 'ok' }, { level: 'info' }]), null, 'no "All clear": each row already says it is fine');
  assert.deepEqual(healthGroupPill([{ level: 'warn' }, { level: 'ok' }]), { text: '1 needs you', tone: 'warn' });
  assert.deepEqual(healthGroupPill([{ level: 'warn' }, { level: 'warn' }]), { text: '2 need you', tone: 'warn' }, 'not "warning(s)"');
  assert.deepEqual(healthGroupPill([{ level: 'warn' }, { level: 'bad' }]), { text: 'Action needed', tone: 'bad' });
});

test('Service status says how long ago it checked in minutes, then hours, then days', () => {
  const realNow = Date.now;
  const now = Date.UTC(2026, 11, 18, 12, 0);
  Date.now = () => now;
  try {
    const { phRelTime } = loadPage(['phRelTime'], ['phRelTime']);
    assert.equal(phRelTime(null), 'Not checked yet');
    assert.equal(phRelTime(now - 20 * 1000), 'Updated just now');
    assert.equal(phRelTime(now - 5 * 60000), 'Updated 5 min ago');
    assert.equal(phRelTime(now - 60 * 60000), 'Updated 1 hour ago');
    assert.equal(phRelTime(now - 5 * 3600000), 'Updated 5 hours ago', 'not "300 min ago"');
    assert.equal(phRelTime(now - 3 * 86400000), 'Updated 3 days ago');
  } finally {
    Date.now = realNow;
  }
});

test('a page opened in place of another starts at its top, and the same page redrawn keeps its place', () => {
  const open = lift('openTab');
  assert.ok(open.includes("  if (page && (!wasOn || wasOn.id !== 'tab-' + dest.panel)) page.scrollTop = 0;\n"));
});
