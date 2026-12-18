import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import { encodePng, drawIcon, encodeIco, generate } from '../scripts/make-icons.js';

test('encodePng produces a valid PNG signature and IHDR dimensions', () => {
  const png = encodePng(32, drawIcon(32));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 32); // width
  assert.equal(png.readUInt32BE(20), 32); // height
});

test('encodeIco wraps the PNG with a single 256px entry', () => {
  const png = encodePng(256, drawIcon(256));
  const ico = encodeIco(png, 256);
  assert.equal(ico.readUInt16LE(2), 1);  // type: icon
  assert.equal(ico.readUInt16LE(4), 1);  // one image
  assert.equal(ico[6], 0);               // 0 means 256
  assert.equal(ico.readUInt32LE(14), png.length);
  assert.deepEqual([...ico.subarray(22, 30)], [...png.subarray(0, 8)]);
});

test('generate writes the icon files, the tray icon with the amber dot among them', () => {
  const dir = tempDir('sb-i-');
  generate(dir);
  for (const f of ['assets/tray.png', 'assets/tray-attention.png', 'assets/icon-256.png', 'build/icon.ico']) {
    assert.ok(fs.existsSync(path.join(dir, f)), f);
  }
  // core/attention.js (trayIconFile) names these two files; the main process loads them by name.
  assert.notDeepEqual(fs.readFileSync(path.join(dir, 'assets/tray-attention.png')), fs.readFileSync(path.join(dir, 'assets/tray.png')));
});

test('the attention icon is the plain icon with something added in its lower right corner only', () => {
  const plain = drawIcon(32);
  const dot = drawIcon(32, { attention: true });
  const at = (x, y) => (y * 32 + x) * 4;
  assert.deepEqual([...dot.subarray(at(4, 4), at(4, 4) + 4)], [...plain.subarray(at(4, 4), at(4, 4) + 4)], 'the top left is untouched');
  assert.deepEqual([...dot.subarray(at(26, 26), at(26, 26) + 3)], [0xf5, 0x9e, 0x0b], 'the corner is amber');
});
