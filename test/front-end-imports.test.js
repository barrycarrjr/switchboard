import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withoutComments } from '../test-support/code-only.js';

/**
 * The two front ends, src/main.js and bin/cli.js, hand nearly every job to a function in
 * core/, often in one line. No test can run src/main.js (it needs Electron), and the tests
 * that run bin/cli.js reach only some of its commands, so a core function a line calls
 * but its file never imports would pass every other suite and fail the first time a
 * person pressed the button or typed the command ("mcpWindowState is not defined"). A
 * test that pins a handler's text cannot see this either: the line is there, the name
 * behind it is not.
 *
 * So this reads each file's import statements and every call in its code, with comments
 * taken out first (a commented-out import imports nothing), and checks two things for
 * every core module: each name imported from it is one it really exports, and each core
 * function the file calls is imported from a module that exports it, or is the file's
 * own. It knows no names: any core function, now or later, is checked the same way.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONT_ENDS = ['src/main.js', 'bin/cli.js'];
const CORE = path.join(ROOT, 'core');

/** Every import statement: where from, and each name as imported and as used here. */
function importsOf(code) {
  const out = [];
  const re = /\bimport\s+([\s\S]*?)\s+from\s+(['"])([^'"]+)\2/g;
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const clause = m[1].trim();
    const names = [];
    const braces = clause.match(/\{([\s\S]*)\}/);
    if (braces) {
      for (const part of braces[1].split(',').map((p) => p.trim()).filter(Boolean)) {
        const [imported, local] = part.split(/\s+as\s+/).map((p) => p.trim());
        names.push({ imported, local: local ?? imported });
      }
    }
    const outside = clause.replace(/\{[\s\S]*\}/, '').split(',').map((p) => p.trim()).filter(Boolean);
    let namespace = null;
    let defaultName = null;
    for (const part of outside) {
      const ns = part.match(/^\*\s+as\s+([\w$]+)$/);
      if (ns) namespace = ns[1];
      else if (/^[\w$]+$/.test(part)) defaultName = part;
    }
    out.push({ from: m[3], names, namespace, defaultName });
  }
  return out;
}

/** Names the file declares itself: functions, classes and plain or destructured bindings. */
function declaredIn(code) {
  const names = new Set();
  for (const m of code.matchAll(/\b(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(/g)) names.add(m[1]);
  for (const m of code.matchAll(/\bclass\s+([\w$]+)/g)) names.add(m[1]);
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=/g)) names.add(m[1]);
  for (const m of code.matchAll(/\b(?:const|let|var)\s+[{[]([^=]*?)[}\]]\s*=/g)) {
    for (const part of m[1].split(',')) {
      const name = part.split(':').pop().split('=')[0].replace(/[.\s{}[\]]/g, '');
      if (name) names.add(name);
    }
  }
  return names;
}

/** Every name called as a plain function: `name(`, not `thing.name(` and not a declaration. */
function callsIn(code) {
  const calls = new Set();
  for (const m of code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) calls.add(m[1]);
  return calls;
}

async function coreExports() {
  const byModule = new Map();
  for (const file of fs.readdirSync(CORE).filter((f) => f.endsWith('.js'))) {
    const mod = await import(pathToFileURL(path.join(CORE, file)).href);
    byModule.set(path.join(CORE, file), new Set(Object.keys(mod)));
  }
  return byModule;
}

const exportsPromise = coreExports();

for (const rel of FRONT_ENDS) {
  test(`every core function ${rel} calls is imported from the core module that exports it`, async () => {
    const byModule = await exportsPromise;
    const anyCore = new Set([...byModule.values()].flatMap((s) => [...s]));
    const code = withoutComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const imports = importsOf(code);
    const imported = new Set();
    const problems = [];
    for (const imp of imports) {
      const target = path.resolve(path.dirname(path.join(ROOT, rel)), imp.from);
      const exported = byModule.get(target);
      for (const n of imp.names) {
        imported.add(n.local);
        if (exported && !exported.has(n.imported)) problems.push(`${n.imported} is imported from ${imp.from}, which does not export it`);
      }
      if (imp.namespace) imported.add(imp.namespace);
      if (imp.defaultName) imported.add(imp.defaultName);
    }
    const own = declaredIn(code);
    for (const name of callsIn(code)) {
      if (!anyCore.has(name) || imported.has(name) || own.has(name)) continue;
      const from = [...byModule].filter(([, names]) => names.has(name)).map(([file]) => path.relative(ROOT, file).split(path.sep).join('/'));
      problems.push(`${name}() is called but not imported (it is exported by ${from.join(', ')})`);
    }
    assert.deepEqual(problems, []);
  });
}

test('the import check reads a commented-out import as no import, and finds a name a module does not export', () => {
  const code = withoutComments([
    "// import { gone } from '../core/mcp.js';",
    "import { kept, other as renamed } from '../core/mcp.js';",
    'gone(); kept(); renamed(); local(); thing.method();',
    'function local() {}',
  ].join('\n'));
  assert.deepEqual(importsOf(code), [{ from: '../core/mcp.js', names: [{ imported: 'kept', local: 'kept' }, { imported: 'other', local: 'renamed' }], namespace: null, defaultName: null }]);
  assert.ok(callsIn(code).has('gone'), 'the call is still seen');
  assert.ok(!callsIn(code).has('method'), 'a method on something else is not a plain call');
  assert.ok(declaredIn(code).has('local'));
});
