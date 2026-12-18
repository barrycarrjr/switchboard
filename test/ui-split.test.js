import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { pageAssets, PAGES } from '../test-support/stylesheet.js';
import { makeNode } from '../test-support/fake-page.js';
import { withoutComments } from '../test-support/code-only.js';

/**
 * The main window is split across separate files under src/ui/ with no build step: markup
 * in index.html, styles in window.css, and plain scripts loaded in order. These tests keep
 * the split honest: index.html holds no inline style or script body, its Content Security
 * Policy allows its own stylesheets and scripts, every file in src/ui/ is loaded by a page
 * (no orphan file left behind), and running the scripts one by one in one shared global
 * scope hits no missing earlier declaration or duplicate top-level binding.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('index.html loads separate stylesheet and script files under a Content Security Policy that allows them', () => {
  const active = read('src/ui/index.html').replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(active, /<style\b/i, 'styles live in their own .css file, not inline in index.html');
  for (const m of active.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    assert.match(m[1], /\bsrc\s*=/i, 'every script tag in index.html loads an external file');
    assert.equal(m[2].trim(), '', 'no inline script body in index.html');
  }
  const assets = pageAssets('window');
  assert.ok(assets.styles.length >= 1, 'at least one stylesheet is linked');
  assert.ok(assets.scripts.length >= 2, 'the window script is split across separate files');
  assert.equal(assets.scripts.at(-1), 'src/ui/startup.js', 'startup.js runs last after every declaration exists');
  const csp = active.match(/<meta\s+http-equiv=(["'])Content-Security-Policy\1\s+content=(["'])(.*?)\2/i)?.[3] ?? '';
  assert.match(csp, /style-src\s+[^;]*'self'/, 'Content Security Policy allows external stylesheets from self');
  assert.match(csp, /script-src\s+[^;]*'self'/, 'Content Security Policy allows external scripts from self');

  // Only plain `src` on <script> and `rel="stylesheet"` + `href` on <link> are accepted,
  // whether extra attributes are quoted or unquoted, while file names containing words
  // such as `async` or `disabled` remain allowed.
  for (const bad of [
    '<script type="module" src="accounts.js"></script>',
    '<script type=module src="accounts.js"></script>',
    '<script async src="shell.js"></script>',
    '<script defer src="shell.js"></script>',
    '<script nomodule src="shell.js"></script>',
    '<script integrity="sha256-AAAA" src="shell.js"></script>',
    '<script language="vbscript" src="shell.js"></script>',
    '<script for="window" event="onload" src="shell.js"></script>',
    '<link rel="stylesheet" href="window.css" media="print">',
    '<link rel="stylesheet" href="window.css" media=print>',
    '<link rel="stylesheet" href="window.css" disabled>',
    '<link rel="stylesheet" href="window.css" title="Alt">',
    '<link rel="stylesheet" href="window.css" type="text/plain">',
    '<link rel="alternate stylesheet" href="window.css">',
    '<link rel=stylesheet href=window.css/>',
    '<script src="shell.js/"></script>',
    '<script src=shell.js/></script>',
    '<base href="elsewhere/"><script src="shell.js"></script>',
  ]) {
    assert.throws(() => pageAssets('window', bad), /extra attribute|cannot inline|changes classic script|ends in a slash/, bad);
  }
  assert.deepEqual(
    pageAssets('window', '<link rel="stylesheet" href="disabled-look.css"><script src="async-helpers.js"></script>'),
    { html: 'src/ui/index.html', styles: ['src/ui/disabled-look.css'], scripts: ['src/ui/async-helpers.js'] },
  );
});

test('every file in src/ui is loaded by a page, every linked file exists, and commented-out tags do not count', () => {
  const onDisk = fs.readdirSync(path.join(ROOT, 'src', 'ui')).sort().map((f) => `src/ui/${f}`);
  const entryPages = Object.values(PAGES).map((p) => path.relative(ROOT, p).split(path.sep).join('/'));
  const loaded = new Set(entryPages);
  for (const page of Object.keys(PAGES)) {
    const { styles, scripts } = pageAssets(page);
    for (const rel of [...styles, ...scripts]) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `${rel} linked by ${page} exists`);
      assert.ok(read(rel).trim().length > 0, `${rel} is not empty`);
      loaded.add(rel);
    }
  }
  assert.deepEqual([...loaded].sort(), onDisk, 'no unlinked stylesheet or script sits in src/ui');

  const sample = [
    '<!-- <link rel="stylesheet" href="old.css"> -->',
    '<link href="window.css" rel="stylesheet">',
    '<!-- <script src="old.js"></script> -->',
    '<script src="shell.js"></script>',
  ].join('\n');
  assert.deepEqual(pageAssets('window', sample), {
    html: 'src/ui/index.html',
    styles: ['src/ui/window.css'],
    scripts: ['src/ui/shell.js'],
  });
});

/** Every top-level name a classic script declares at column 0 (functions, classes, const, let, var). */
function topLevelBindings(source) {
  const names = [];
  const code = withoutComments(source);
  for (const line of code.split('\n')) {
    const fn = line.match(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/);
    if (fn) { names.push(fn[1]); continue; }
    const cls = line.match(/^class\s+([A-Za-z_$][\w$]*)\b/);
    if (cls) { names.push(cls[1]); continue; }
    const simple = line.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[=;]/);
    if (simple) { names.push(simple[1]); continue; }
    const destructured = line.match(/^(?:const|let|var)\s+[{[]([^=]+)[}\]]\s*=/);
    if (destructured) {
      for (const part of destructured[1].split(',')) {
        const name = part.split(':').pop().split('=')[0].replace(/[.\s{}[\]]/g, '');
        if (name) names.push(name);
      }
    }
  }
  return names;
}

function duplicateTopLevelBindings(entries) {
  const where = new Map();
  const dupes = [];
  for (const [file, code] of entries) {
    for (const name of topLevelBindings(code)) {
      if (where.has(name)) dupes.push(`${name} (${where.get(name)} and ${file})`);
      else where.set(name, file);
    }
  }
  return { count: where.size, dupes };
}

test('no top-level function, constant or variable name is declared in more than one window script', () => {
  const { scripts } = pageAssets('window');
  const entries = scripts.map((rel) => [rel, read(rel)]);
  for (const [rel, code] of entries) {
    assert.ok(topLevelBindings(code).length > 0, `${rel} yields top-level declarations`);
  }
  const { dupes } = duplicateTopLevelBindings(entries);
  assert.deepEqual(dupes, [], 'a second function of the same name would shadow the copy lift() tests');

  // Prove a duplicate classic `function` declaration across two files is caught here even
  // though V8 classic scripts allow redeclaring `function` names without a SyntaxError,
  // while a column-0 declaration inside a block comment is ignored.
  const sample = duplicateTopLevelBindings([
    ['a.js', 'function toast(msg) { return msg; }\nconst ONE = 1;\nasync function loadIt() {}\nlet count = 0;\nclass Box {}\nconst { a, b: two } = obj;'],
    ['b.js', '/*\nfunction ONE() {}\n*/\nfunction toast(other) { return other; }'],
  ]);
  assert.deepEqual(sample.dupes, ['toast (a.js and b.js)']);
  assert.deepEqual(
    topLevelBindings('function f() {}\nasync function g() {}\nclass C {}\nlet x = 1;\nconst y = 2;\nconst { a, b: z } = o;'),
    ['f', 'g', 'C', 'x', 'y', 'a', 'z'],
  );
});

test('the window scripts execute one by one in page order in a shared global scope without missing or duplicate bindings', () => {
  const { scripts } = pageAssets('window');
  assert.ok(scripts.length >= 2, 'split scripts are present to load');

  // Build the real element ids and tab buttons from index.html so startup listeners attach
  // to real nodes, and missing markup ids fail here as they would in Electron.
  const activeHtml = read('src/ui/index.html').replace(/<!--[\s\S]*?-->/g, '');
  const body = makeNode('body');
  const htmlEl = makeNode('html');
  for (const m of activeHtml.matchAll(/<([a-zA-Z0-9-]+)\b([^>]*)>/g)) {
    const tag = m[1].toLowerCase();
    if (['!doctype', 'html', 'head', 'meta', 'title', 'link', 'body', 'script', 'svg', 'path'].includes(tag)) continue;
    const node = makeNode(tag);
    const id = m[2].match(/\bid=["']([^"']+)["']/)?.[1];
    const cls = m[2].match(/\bclass=["']([^"']+)["']/)?.[1];
    const dataTab = m[2].match(/\bdata-tab=["']([^"']+)["']/)?.[1];
    if (id) node.id = id;
    if (cls) node.className = cls;
    if (dataTab) node.dataset.tab = dataTab;
    body.appendChild(node);
  }
  const document = {
    hidden: false,
    activeElement: null,
    documentElement: htmlEl,
    body,
    createElement: makeNode,
    createTextNode: (t) => { const n = makeNode('#text'); n.textContent = String(t); return n; },
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener: () => {},
  };
  body.ownerDocument = document;

  // Every bridge method from src/preload.cjs returns a quiet promise so initial renders settle.
  let api = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'sb') api = value; } },
    ipcRenderer: {
      invoke: () => new Promise(() => {}),
      on: () => {},
    },
  };
  new Function('require', withoutComments(read('src/preload.cjs')))(() => electron);

  const context = vm.createContext({
    document,
    sb: api,
    CSS: { escape: (s) => String(s) },
    Option: function Option(text, value) { const o = makeNode('option'); o.text = text; o.value = value; return o; },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    confirm: () => false,
    console,
  });
  context.window = context;
  context.globalThis = context;

  for (const rel of scripts) {
    vm.runInContext(read(rel), context, { filename: rel });
  }
});
