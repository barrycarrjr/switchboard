import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments, pageWithoutComments } from '../test-support/code-only.js';
import { pageText } from '../test-support/stylesheet.js';

/**
 * Every page test hands the page a fake `sb` of its own, so a method missing from
 * src/preload.cjs, the only bridge between the page and the main process, passed every
 * suite: with "Add to my tools" taken out of the bridge, nothing could be added from the
 * window and no test noticed. A handler the bridge calls but src/main.js never registers
 * fails the same way, at the first press.
 *
 * So this collects every `sb.<name>` each page uses, with comments taken out first (a
 * commented-out line uses nothing), runs src/preload.cjs as the window runs it with a
 * stand-in for Electron, and checks for each name that the bridge has it, that it reaches
 * the main process on a channel, and that src/main.js answers that channel: an
 * `ipcMain.handle` for a call, a `webContents.send` for something the page listens for. It
 * knows no names, so a method added later is checked the same way.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = ['src/ui/index.html', 'src/ui/usage-monitor.html'];

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/** The bridge as the window gets it, and every channel each call reaches. */
function runBridge() {
  let api = null;
  const calls = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'sb') api = value; } },
    ipcRenderer: {
      invoke: (channel) => { calls.push({ kind: 'invoke', channel }); return Promise.resolve(); },
      on: (channel) => { calls.push({ kind: 'on', channel }); },
    },
  };
  new Function('require', withoutComments(read('src/preload.cjs')))(() => electron);
  return { api, calls };
}

/** Every method name a page uses on `sb` (or `sb?.`), comments taken out. */
function pageMethods(rel) {
  const code = pageWithoutComments(pageText(path.join(ROOT, rel)));
  return [...new Set([...code.matchAll(/(?<![\w$.])sb\s*(?:\?\.|\.)\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))].sort();
}

test('the pages use the bridge by name, so this test has something to check', () => {
  assert.ok(pageMethods('src/ui/index.html').length > 50, 'the main window uses dozens of bridge methods');
  assert.ok(pageMethods('src/ui/usage-monitor.html').length > 3, 'the Usage Monitor uses a few');
  assert.ok(pageMethods('src/ui/index.html').includes('mcpAddToTools'));
});

test('every bridge method a page uses is in src/preload.cjs and reaches a channel src/main.js answers', () => {
  const { api, calls } = runBridge();
  assert.ok(api && typeof api === 'object', 'src/preload.cjs exposes `sb`');
  const main = withoutComments(read('src/main.js'));
  for (const page of PAGES) {
    for (const name of pageMethods(page)) {
      assert.equal(typeof api[name], 'function', `${page} uses sb.${name}, which src/preload.cjs does not have`);
      const before = calls.length;
      api[name](() => {});
      const made = calls.slice(before);
      assert.equal(made.length, 1, `sb.${name} reaches the main process on one channel`);
      const { kind, channel } = made[0];
      if (kind === 'invoke') {
        assert.ok(main.includes(`ipcMain.handle('${channel}'`), `sb.${name} calls '${channel}', which src/main.js does not handle`);
      } else {
        assert.ok(sendsToWindow(main, channel), `sb.${name} listens for '${channel}', which src/main.js never sends`);
      }
    }
  }
});

/**
 * Whether src/main.js sends `channel` to a page. It may say the channel itself
 * (`.send('<channel>'`), or leave the words to a core function it imports: some of what
 * main.js does lives in core so a test can run it, and such a function is handed a `send`
 * and says the channel there (core/app-actions.js tells the window that an everyday setting
 * changed that way). That counts only when main.js calls the function with a `send` that
 * passes the channel it is given on to `webContents.send`, so a function that is imported
 * but never called, or called with a `send` that goes nowhere, still fails.
 */
function sendsToWindow(main, channel, readCore = (file) => withoutComments(read(`core/${file}`))) {
  if (main.includes(`.send('${channel}'`)) return true;
  for (const m of main.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/core\/([\w-]+\.js)'/g)) {
    const code = readCore(m[2]);
    const at = code.indexOf(`send('${channel}')`);
    if (at < 0) continue;
    const owners = [...code.slice(0, at).matchAll(/export (?:async )?function ([\w$]+)\s*\(/g)];
    if (!owners.length) continue;
    const owner = owners[owners.length - 1][1];
    const local = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)).find((parts) => parts[0] === owner);
    if (!local) continue;
    const name = local[local.length - 1];
    const call = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$')}\\(\\{[^\\n]*\\bsend:\\s*\\(([\\w$]+)\\)\\s*=>[^\\n]*webContents\\.send\\(\\1\\)`);
    if (call.test(main)) return true;
  }
  return false;
}

test('a channel a core function sends counts only when src/main.js passes that send on to the window', () => {
  const core = { 'tell.js': "export function other() {}\nexport function tell({ refresh, send }) {\n  refresh();\n  send('sb:x');\n}\n" };
  const readCore = (file) => core[file] ?? '';
  const imports = "import { tell } from '../core/tell.js';\n";
  assert.equal(sendsToWindow("win.webContents.send('sb:x');", 'sb:x', readCore), true, 'said by main.js itself');
  assert.equal(sendsToWindow(`${imports}tell({ refresh, send: (channel) => { if (win) win.webContents.send(channel); } });`, 'sb:x', readCore), true, 'passed on to the window');
  assert.equal(sendsToWindow(`${imports}tell({ refresh, send: (channel) => {} });`, 'sb:x', readCore), false, 'a send that goes nowhere');
  assert.equal(sendsToWindow(imports, 'sb:x', readCore), false, 'imported but never called');
  assert.equal(sendsToWindow(`${imports}tell({ refresh, send: (channel) => win.webContents.send(channel) });`, 'sb:y', readCore), false, 'a channel the function never says');
  assert.equal(sendsToWindow("import { tell as tellIt } from '../core/tell.js';\ntellIt({ send: (c) => win.webContents.send(c) });", 'sb:x', readCore), true, 'imported under another name');
  assert.equal(sendsToWindow("import { other } from '../core/tell.js';\nother({ send: (c) => win.webContents.send(c) });", 'sb:x', readCore), false, 'the wrong function of that file');
});
