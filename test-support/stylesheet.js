// Reads the window's and the Usage Monitor's stylesheets as plain rules, for the tests that
// keep their layout and colour rules (test/ui-fit.test.js, test/ui-status.test.js). No test
// can draw the pages, so these tests read the rules the way a person checking them would:
// selector, declarations, and the media query a rule sits in. It lives here rather than in
// test/ because `node --test` would run anything under test/ as a suite.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export const PAGES = {
  window: path.join(ROOT, 'src', 'ui', 'index.html'),
  monitor: path.join(ROOT, 'src', 'ui', 'usage-monitor.html'),
};

export function pageText(page) {
  return fs.readFileSync(PAGES[page] ?? page, 'utf8');
}

/** The text of the page's one <style> block, with its comments taken out. */
export function styleOf(html) {
  const start = html.indexOf('<style>');
  const end = html.indexOf('</style>');
  if (start < 0 || end < start) throw new Error('no <style> block');
  return html.slice(start + '<style>'.length, end).replace(/\/\*[\s\S]*?\*\//g, '');
}

/** The page's script, with its comments taken out, so a line switched off does not count. */
export function scriptOf(html) {
  const start = html.indexOf('<script>');
  const end = html.lastIndexOf('</script>');
  return html.slice(start + '<script>'.length, end)
    .split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

/** The page's markup between <body> and its script. */
export function markupOf(html) {
  return html.slice(html.indexOf('<body>'), html.indexOf('<script>'));
}

/**
 * Every rule as { selectors, body, decls, media }. `decls` maps a property to its value (the
 * last one wins, as in a browser); `media` is the @media condition a rule sits in, or ''.
 */
export function rulesOf(css) {
  const rules = [];
  let i = 0;
  const media = [];
  const depthOpen = [];
  let buf = '';
  while (i < css.length) {
    const c = css[i];
    if (c === '{') {
      const head = buf.trim();
      buf = '';
      if (head.startsWith('@')) {
        media.push(head);
        depthOpen.push('media');
      } else {
        const close = css.indexOf('}', i);
        const body = css.slice(i + 1, close);
        const decls = {};
        for (const part of body.split(';')) {
          const at = part.indexOf(':');
          if (at < 0) continue;
          decls[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim();
        }
        rules.push({ selectors: head.split(',').map((s) => s.trim()).filter(Boolean), head, body, decls, media: media.join(' ') });
        i = close + 1;
        continue;
      }
    } else if (c === '}') {
      if (depthOpen.length) { depthOpen.pop(); media.pop(); }
      buf = '';
    } else {
      buf += c;
    }
    i += 1;
  }
  return rules;
}

/**
 * Custom properties set in one block, as name to value, written one way: spaces taken out
 * and a leading zero dropped (0.16 and .16 are the same number).
 */
export function varsIn(body) {
  const out = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);?/g)) out[m[1]] = m[2].replace(/\s+/g, '').replace(/(^|[^\d.])0\./g, '$1.');
  return out;
}
