import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutComments, pageWithoutComments } from '../test-support/code-only.js';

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
  const code = pageWithoutComments(read(rel));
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
        assert.ok(main.includes(`.send('${channel}'`), `sb.${name} listens for '${channel}', which src/main.js never sends`);
      }
    }
  }
});
