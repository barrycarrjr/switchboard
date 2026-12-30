// Generates the app icons from code so the repo ships no binary assets:
// assets/tray.png (32px), assets/tray-attention.png (the same with a small amber dot, shown
// while something needs the person; core/attention.js, trayIconFile), assets/icon-256.png,
// build/icon.ico (PNG-compressed entry).
//
// Also wired as electron-builder's `beforeBuild` hook in package.json so running
// `electron-builder` directly on a fresh checkout or git archive always generates the
// icons before packaging `app.asar` and embedding `build/icon.ico` into the Windows binary.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { drawIcon, encodeIco, encodePng } from '../core/app-icons.js';

export { drawIcon, encodeIco, encodePng };

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function generate(rootDir = root) {
  fs.mkdirSync(path.join(rootDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'build'), { recursive: true });
  const png256 = encodePng(256, drawIcon(256));
  const png32 = encodePng(32, drawIcon(32));
  fs.writeFileSync(path.join(rootDir, 'assets', 'icon-256.png'), png256);
  fs.writeFileSync(path.join(rootDir, 'assets', 'tray.png'), png32);
  fs.writeFileSync(path.join(rootDir, 'assets', 'tray-attention.png'), encodePng(32, drawIcon(32, { attention: true })));
  fs.writeFileSync(path.join(rootDir, 'build', 'icon.ico'), encodeIco(png256, 256));
  return true;
}

export default async function beforeBuild(context = {}) {
  generate(context?.appDir || root);
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  generate();
  console.log('icons written: assets/tray.png, assets/tray-attention.png, assets/icon-256.png, build/icon.ico');
}
