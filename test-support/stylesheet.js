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

/**
 * Parses an HTML start tag's attribute string into [{ name, value }] entries, supporting
 * double-quoted, single-quoted, unquoted and boolean attributes. Throws on unparsed text
 * or repeated attribute names.
 */
function parseAttrs(raw) {
  const entries = [];
  const seen = new Set();
  const token = /\s*([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?\s*/gy;
  let pos = 0;
  const trimmedEnd = raw.replace(/(^|[\s"'])\/\s*$/, '$1');
  while (pos < trimmedEnd.length) {
    token.lastIndex = pos;
    const m = token.exec(trimmedEnd);
    if (!m) throw new Error(`unrecognised attribute syntax in <...${raw}>`);
    const name = m[1].toLowerCase();
    if (seen.has(name)) throw new Error(`duplicate attribute "${name}" in <...${raw}>`);
    seen.add(name);
    entries.push({ name, value: m[2] ?? m[3] ?? m[4] ?? '' });
    pos = token.lastIndex;
  }
  return entries;
}

function attrMap(raw) {
  const map = new Map();
  for (const { name, value } of parseAttrs(raw)) map.set(name, value);
  return map;
}

function isLocalAsset(ref) {
  return Boolean(ref) && !/^(?:https?:|data:|blob:|about:)/i.test(ref);
}

/**
 * Only plain `<link rel="stylesheet" href="...">` and `<script src="..."></script>` tags
 * behave like the <style> and classic <script> blocks that pageText() inlines. Extra
 * attributes (quoted or unquoted), a path ending in a slash, or a `<base>` tag are refused.
 */
function checkPlainAssetPath(ref, rawTag) {
  if (/[\\/]$/.test(ref)) {
    throw new Error(`${rawTag} path "${ref}" ends in a slash, which the browser cannot load as a file`);
  }
}

function checkNoBaseTag(activeHtml) {
  if (/<base\b/i.test(activeHtml)) {
    throw new Error('<base> changes relative asset resolution, which pageText cannot inline');
  }
}

function localStylesheetHref(rawAttrs) {
  const attrs = attrMap(rawAttrs);
  const rel = attrs.get('rel');
  if (!rel) return null;
  const tokens = rel.trim().toLowerCase().split(/\s+/);
  if (!tokens.includes('stylesheet')) return null;
  if (rel.trim().toLowerCase() !== 'stylesheet') {
    throw new Error(`<link${rawAttrs}> uses rel="${rel}", which pageText cannot inline`);
  }
  const href = attrs.get('href') ?? null;
  if (!isLocalAsset(href)) return null;
  checkPlainAssetPath(href, `<link${rawAttrs}>`);
  const extra = [...attrs.keys()].filter((k) => k !== 'rel' && k !== 'href');
  if (extra.length) {
    throw new Error(`<link${rawAttrs}> carries extra attribute (${extra.join(', ')}), which pageText cannot inline`);
  }
  return href;
}

function localScriptSrc(rawAttrs) {
  const attrs = attrMap(rawAttrs);
  if (!attrs.has('src')) return null;
  const src = attrs.get('src');
  if (!isLocalAsset(src)) return null;
  checkPlainAssetPath(src, `<script${rawAttrs}>`);
  const extra = [...attrs.keys()].filter((k) => k !== 'src');
  if (extra.length) {
    throw new Error(`<script${rawAttrs}> carries extra attribute (${extra.join(', ')}), which changes classic script loading`);
  }
  return src;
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
  checkNoBaseTag(active);
  const toRel = (ref) => path.relative(ROOT, path.resolve(dir, ref)).split(path.sep).join('/');
  const styles = [];
  for (const m of active.matchAll(/<link\b([^>]*)>/gi)) {
    const href = localStylesheetHref(m[1]);
    if (href) styles.push(toRel(href));
  }
  const scripts = [];
  for (const m of active.matchAll(/<script\b([^>]*)>\s*<\/script>/gi)) {
    const src = localScriptSrc(m[1]);
    if (src) scripts.push(toRel(src));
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
  checkNoBaseTag(raw.replace(/<!--[\s\S]*?-->/g, ''));
  return raw.replace(
    /(<!--[\s\S]*?-->)|(<link\b([^>]*)>)|((?:[ \t]*<script\b[^>]*\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)[^>]*>\s*<\/script>[ \t]*\r?\n?)+)/gi,
    (whole, comment, linkTag, linkAttrs, scriptBlock) => {
      if (comment) return comment;
      if (linkTag) {
        const href = localStylesheetHref(linkAttrs);
        if (!href) return whole;
        const css = fs.readFileSync(path.resolve(dir, href), 'utf8').replace(/\n$/, '');
        return `<style>\n${css}\n</style>`;
      }
      if (scriptBlock) {
        const parts = [];
        for (const sm of scriptBlock.matchAll(/<script\b([^>]*)>\s*<\/script>/gi)) {
          const src = localScriptSrc(sm[1]);
          if (!src) return whole;
          parts.push(fs.readFileSync(path.resolve(dir, src), 'utf8').replace(/\n$/, ''));
        }
        const trailingNewline = /\n$/.test(scriptBlock) ? '\n' : '';
        return `<script>\n${parts.join('\n\n')}\n</script>${trailingNewline}`;
      }
      return whole;
    },
  );
}

/** The text of the page's <style> blocks, with CSS comments taken out. */
export function styleOf(html) {
  const blocks = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  if (!blocks.length) throw new Error('no <style> block');
  return blocks.join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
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
