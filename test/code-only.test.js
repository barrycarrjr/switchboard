import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssWithoutComments, installerScriptWithoutComments, pageWithoutComments, withoutComments } from '../test-support/code-only.js';
import { pageAssets, pageText } from '../test-support/stylesheet.js';
import { tempDir } from '../test-support/tempdir.js';

/**
 * The tests that read src/main.js and the pages by text read them through
 * test-support/code-only.js, so a pinned line that is commented out (the way this project
 * switches code off) no longer counts as there. These check that the comments go and
 * that nothing else does.
 */
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

test('a pinned line that is commented out, alone or in a block, is not found any more', () => {
  const main = read('src', 'main.js');
  for (const line of [
    "ipcMain.handle('sb:setStartWithWindows', (_e, on) => startWithWindows.fromWindow(on));",
    "...row.modes.map((m) => ({ label: m.label, type: 'radio', checked: m.checked, click: () => watchMode.fromTray(m.id) })),",
  ]) {
    assert.ok(withoutComments(main).includes(line), `pinned as it stands: ${line}`);
    const at = main.indexOf(line);
    const lineStart = main.lastIndexOf('\n', at) + 1;
    const indent = main.slice(lineStart, at);
    const commented = `${main.slice(0, lineStart)}${indent}// ${main.slice(at)}`;
    assert.equal(withoutComments(commented).includes(line), false, `commented out with //: ${line}`);
    const blocked = `${main.slice(0, at)}/* ${line} */${main.slice(at + line.length)}`;
    assert.equal(withoutComments(blocked).includes(line), false, `commented out with /* */: ${line}`);
  }
});

test('text inside strings, templates and regular expressions is kept, a URL included', () => {
  const code = [
    "const url = 'https://example.com/a'; // the address",
    'const q = "say // this"; /* gone */ const r = /\\/\\/[\'"]/g;',
    'const t = `a // ${b ? \'//\' : `c /* ${d} */`} e`; const half = n / 2; // half',
    'const re = x.replace(/[/]/g, \'\'); return /a/.test(y) / 1;',
  ].join('\n');
  assert.equal(withoutComments(code), [
    "const url = 'https://example.com/a';",
    'const q = "say // this";   const r = /\\/\\/[\'"]/g;',
    'const t = `a // ${b ? \'//\' : `c /* ${d} */`} e`; const half = n / 2;',
    'const re = x.replace(/[/]/g, \'\'); return /a/.test(y) / 1;',
  ].join('\n'));
});

test('every line keeps its number, so the page helpers are still found by their first and last lines', () => {
  const code = 'function a() {\n  /* one\n     two */\n  return 1; // why\n}\n// gone\n';
  assert.equal(withoutComments(code), 'function a() {\n  \n\n  return 1;\n}\n\n');
  const windowAssets = pageAssets('window');
  const files = [
    ['src', 'main.js'],
    ['src', 'ui', 'index.html'],
    ['src', 'ui', 'usage-monitor.html'],
    ...windowAssets.styles.map((rel) => rel.split('/')),
    ...windowAssets.scripts.map((rel) => rel.split('/')),
  ];
  for (const file of files) {
    const text = read(...file);
    const ext = path.extname(file.at(-1));
    const code = ext === '.html' ? pageWithoutComments(text) : (ext === '.css' ? cssWithoutComments(text) : withoutComments(text));
    assert.equal(code.split('\n').length, text.split('\n').length, file.join('/'));
  }
});

test('a page loses the comments in its markup, its styles and its script, and keeps the rest', () => {
  const page = [
    '<style>',
    '  .a { color: red; /* why */ }',
    '</style>',
    '<!-- <button id="old">Old</button> -->',
    '<a href="https://example.com">Link</a>',
    '<script>',
    "  // run('old');",
    "  run('https://example.com'); /* why */",
    '</script>',
  ].join('\n');
  assert.equal(pageWithoutComments(page), [
    '<style>',
    '  .a { color: red;   }',
    '</style>',
    '',
    '<a href="https://example.com">Link</a>',
    '<script>',
    '',
    "  run('https://example.com');  ",
    '</script>',
  ].join('\n'));
});

test('the installer script loses its ; and # comments, and keeps a ; inside quotes', () => {
  const script = [
    '  ; why the file is written',
    '  ; FileOpen $1 "$INSTDIR\\old" w',
    '  WriteRegExpandStr HKCU "Environment" "PATH" "$0;$INSTDIR\\bin" ; joined with ;',
    '  # DetailPrint "gone"',
    '  DetailPrint "say $\\"hi;\\" now"',
  ].join('\n');
  assert.equal(installerScriptWithoutComments(script), [
    '',
    '',
    '  WriteRegExpandStr HKCU "Environment" "PATH" "$0;$INSTDIR\\bin"',
    '',
    '  DetailPrint "say $\\"hi;\\" now"',
  ].join('\n'));
});

test('the files the source pins read still parse with their comments taken out', () => {
  const folder = tempDir('sb-code-only-');
  const jsFiles = [
    [['src', 'main.js'], 'main.mjs'],
    [['src', 'preload.cjs'], 'preload.cjs'],
    [['core', 'startup.js'], 'startup.mjs'],
    [['bin', 'cli.js'], 'cli.mjs'],
    ...pageAssets('window').scripts.map((rel) => [rel.split('/'), path.basename(rel)]),
  ];
  for (const [file, as] of jsFiles) {
    const copy = path.join(folder, as);
    fs.writeFileSync(copy, withoutComments(read(...file)));
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', copy], { stdio: 'pipe' }), file.join('/'));
  }
  for (const page of ['window', 'monitor']) {
    const scripts = [...pageWithoutComments(pageText(page)).matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0, page);
    for (const m of scripts) assert.doesNotThrow(() => new Function(m[1]), page);
  }
});
