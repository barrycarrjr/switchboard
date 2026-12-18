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

function attrValue(attrs, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2]) : null;
}

function isLocalAsset(ref) {
  return Boolean(ref) && !/^(?:https?:|data:|blob:|about:)/i.test(ref);
}

/**
 * The local stylesheets and scripts an HTML page loads, in the order its active markup
 * names them. Commented-out tags are ignored, as the browser ignores them.
 */
export function pageAssets(page, htmlOverride = null) {
  const htmlFile = PAGES[page] ?? page;
  const dir = path.dirname(htmlFile);
  const raw = htmlOverride ?? fs.readFileSync(htmlFile, 'utf8');
  const active = raw.replace(/<!--[\s\S]*?-->/g, '');
  const toRel = (ref) => path.relative(ROOT, path.resolve(dir, ref)).split(path.sep).join('/');
  const styles = [];
  for (const m of active.matchAll(/<link\b([^>]*)>/gi)) {
    const rel = attrValue(m[1], 'rel');
    const href = attrValue(m[1], 'href');
    if (rel && rel.toLowerCase() === 'stylesheet' && isLocalAsset(href)) styles.push(toRel(href));
  }
  const scripts = [];
  for (const m of active.matchAll(/<script\b([^>]*)>\s*<\/script>/gi)) {
    const src = attrValue(m[1], 'src');
    if (isLocalAsset(src)) scripts.push(toRel(src));
  }
  return {
    html: path.relative(ROOT, htmlFile).split(path.sep).join('/'),
    styles,
    scripts,
  };
}

/**
 * The whole page as the browser assembles it: active local <link rel="stylesheet"> tags
 * expanded to <style> blocks and consecutive active local <script src> tags combined into
 * one <script> block, with all comments inside the files preserved.
 */
export function pageText(page) {
  const htmlFile = PAGES[page] ?? page;
  const dir = path.dirname(htmlFile);
  const raw = fs.readFileSync(htmlFile, 'utf8');
  return raw.replace(
    /(<!--[\s\S]*?-->)|(<link\b([^>]*)>)|((?:[ \t]*<script\b[^>]*\bsrc\s*=\s*(?:"[^"]*"|'[^']*')[^>]*>\s*<\/script>[ \t]*\r?\n?)+)/gi,
    (whole, comment, linkTag, linkAttrs, scriptBlock) => {
      if (comment) return comment;
      if (linkTag) {
        const rel = attrValue(linkAttrs, 'rel');
        const href = attrValue(linkAttrs, 'href');
        if (!rel || rel.toLowerCase() !== 'stylesheet' || !isLocalAsset(href)) return whole;
        const css = fs.readFileSync(path.resolve(dir, href), 'utf8').replace(/\n$/, '');
        return `<style>\n${css}\n</style>`;
      }
      if (scriptBlock) {
        const parts = [];
        for (const sm of scriptBlock.matchAll(/<script\b([^>]*)>\s*<\/script>/gi)) {
          const src = attrValue(sm[1], 'src');
          if (!isLocalAsset(src)) return whole;
          parts.push(fs.readFileSync(path.resolve(dir, src), 'utf8').replace(/\n$/, ''));
        }
        const trailingNewline = /\n$/.test(scriptBlock) ? '\n' : '';
        return `<script>\n${parts.join('\n\n')}\n</script>${trailingNewline}`;
      }
      return whole;
    },
  );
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
