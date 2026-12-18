// Pull out the text a person can read from a page or a script, so a test can check its
// wording without tripping over ids, class names, function names, bridge methods or
// settings keys that keep their old words on purpose.
//
// What counts as readable:
// - in markup: text between tags, and the attributes people read (title, placeholder,
//   aria-label, alt);
// - in a script: every string literal (quoted or template) that is either markup itself,
//   in which case the same two rules apply to it, or reads like words (it has a space or
//   starts with a capital letter). A lowercase single word such as 'lanes' or 'click', a
//   selector such as '.lane-row', a path and a camelCase key are taken to be code.
//
// With `drawnOnly` the reader keeps only what the page draws where a person looks: text
// between tags, and strings that are not hover text or a hint. A string is left out when it
// is the value of a title, aria-label, placeholder or alt (in markup, as an object key, by
// assignment or by setAttribute), and when it is a named text (const NAME = '...') that the
// script never uses outside such a place. This is how a test tells "shown in plain sight"
// from "only in hover text" and from "written down but never drawn". It does not follow a
// value through a function call or a condition, so a hover text chosen by `a ? 'x' : 'y'`
// still counts as drawn, and so does a line handed over as data (a card's subtitle, a table
// entry) whatever the code that reads it does with it.
//
// It is a heuristic by design. It is tuned so that a retired word in a sentence is found
// and a retired word in an identifier is not; a test that uses it should fail loudly on a
// miss in either direction rather than trust it blindly.

const VISIBLE_ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const PLACEHOLDER = '…';

function lineCounter(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&middot;/g, '·')
    .replace(/&hellip;/g, '…')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

/**
 * Readable pieces of a run of markup: [{ text, offset }], offset being where the piece
 * starts in `html`. Comments, <script> and <style> bodies are skipped.
 */
function markupText(html, { attrs = true } = {}) {
  const out = [];
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length))
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => ' '.repeat(m.length));
  const tag = /<\/?[a-zA-Z][^>]*>/g;
  let last = 0;
  let m;
  const pushText = (text, offset) => {
    const t = decodeEntities(text).replace(/\s+/g, ' ').trim();
    if (/[A-Za-z]/.test(t)) out.push({ text: t, offset });
  };
  while ((m = tag.exec(cleaned))) {
    pushText(cleaned.slice(last, m.index), last);
    for (const name of attrs ? VISIBLE_ATTRS : []) {
      const attr = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(m[0]);
      if (attr) pushText(attr[2] ?? attr[3], m.index + attr.index);
    }
    last = m.index + m[0].length;
  }
  pushText(cleaned.slice(last), last);
  return out;
}

/**
 * Every string literal in a script: [{ value, offset }]. A template literal's ${...}
 * parts are replaced by an ellipsis so its markup stays whole; strings inside those parts
 * are returned on their own. Comments and regular expression literals are skipped.
 */
function scriptStrings(src) {
  const out = [];
  let i = 0;
  let prev = '';
  const regexCanStart = () => prev === '' || /[(,=:[!&|?{};+\-*%<>~^]$/.test(prev) || /\b(return|typeof|case|in|of)$/.test(prev);

  function readQuoted(q) {
    const start = i;
    let value = '';
    i++;
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') { value += src[i + 1] === 'n' ? '\n' : src[i + 1]; i += 2; continue; }
      if (src[i] === '\n') break;
      value += src[i++];
    }
    i++;
    out.push({ value, offset: start });
  }

  function readTemplate() {
    const start = i;
    let value = '';
    i++;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { value += src[i + 1]; i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        readCode(true);
        value += PLACEHOLDER;
        continue;
      }
      value += src[i++];
    }
    i++;
    out.push({ value, offset: start });
  }

  function readCode(untilBrace) {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
      if (c === "'" || c === '"') { readQuoted(c); prev = 'x'; continue; }
      if (c === '`') { readTemplate(); prev = 'x'; continue; }
      if (c === '/' && regexCanStart()) {
        i++;
        let inClass = false;
        while (i < src.length && src[i] !== '\n') {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '[') inClass = true;
          else if (src[i] === ']') inClass = false;
          else if (src[i] === '/' && !inClass) break;
          i++;
        }
        i++;
        while (/[a-z]/.test(src[i] || '')) i++;
        prev = 'x';
        continue;
      }
      if (untilBrace) {
        if (c === '{') depth++;
        if (c === '}') { if (depth === 0) { i++; return; } depth--; }
      }
      if (!/\s/.test(c)) {
        if (/[A-Za-z0-9_$]/.test(c)) {
          let w = '';
          while (i < src.length && /[A-Za-z0-9_$]/.test(src[i])) w += src[i++];
          prev = w;
          continue;
        }
        prev = c;
      }
      i++;
    }
  }

  readCode(false);
  return out;
}

const looksLikeMarkup = (s) => /<\/?[a-zA-Z][^<>]*>/.test(s);
const looksLikeSelector = (s) => !/[A-Z]/.test(s) && (/^[.#[]/.test(s) || /(^|\s)[.#][a-z]/.test(s));
// An inline style such as 'margin-top: 4px; font-size: .72rem' has spaces, so it would read
// like words without this.
const looksLikeCss = (s) => /^\s*(--)?[a-z-]+\s*:[^:]*(;|$)/.test(s) && /(\dpx|\drem|\dem|var\(--|#[0-9a-f]{3}\b|;)/.test(s);
// A placeholder stands for a value, and a value is usually a word or a name, so it counts as
// a word here: `${group} (5h)` reads "… (5h)", a name and a meter, though its only letter
// comes after the space. Without this the reader skipped that shape and a retired word in it.
const readsLikeWords = (s) => {
  const t = s.replace(/…/g, 'X').trim();
  return /[A-Za-z]/.test(s) && !looksLikeSelector(s) && !looksLikeCss(s) && !/^(https?:|file:|sb:|[./\\~])/.test(s)
    && (/[A-Za-z][^\n]*\s[^\n]*[A-Za-z]/.test(t) || /^[A-Z]/.test(s.trim()));
};

/**
 * The class names a page's own <style> blocks (or a raw stylesheet) define. A string made
 * only of those, such as 'badge current' or 'bar quota-bar hot', is a class list handed to
 * an element, not words, even though it has a space in it.
 */
export function styleClasses(src) {
  const names = new Set();
  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  let matched = false;
  while ((m = style.exec(src))) {
    matched = true;
    for (const c of m[1].matchAll(/\.([a-zA-Z_][\w-]*)/g)) names.add(c[1]);
  }
  if (!matched && !/<[a-zA-Z!]/.test(src)) {
    for (const c of src.matchAll(/\.([a-zA-Z_][\w-]*)/g)) names.add(c[1]);
  }
  return names;
}

// The end of the code just before a string that makes the string hover text or a hint.
const HOVER_SINK = /(?:\.(?:title|ariaLabel|placeholder|alt)\s*=|(?:\b(?:title|ariaLabel|placeholder|alt)|['"]aria-label['"])\s*:|setAttribute\(\s*['"](?:title|aria-label|placeholder|alt)['"]\s*,)\s*$/;
const NAMED_TEXT = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/;

/**
 * Whether the string that starts at `offset` in `code` is drawn on the page, as far as the
 * code around it can say: it is not the value of a hover or hint attribute, and, when it is
 * a named text, the name is used at least once somewhere that is not one.
 */
function isDrawn(code, offset) {
  const before = code.slice(Math.max(0, offset - 200), offset);
  if (HOVER_SINK.test(before)) return false;
  const named = NAMED_TEXT.exec(before);
  if (!named) return true;
  const declaredAt = offset - (before.length - named.index);
  const name = named[1].replace(/\$/g, '\\$&');
  const use = new RegExp(`(?<![\\w$.])${name}(?![\\w$])`, 'g');
  let m;
  while ((m = use.exec(code))) {
    if (m.index >= declaredAt && m.index < offset) continue; // the declaration itself
    if (!HOVER_SINK.test(code.slice(Math.max(0, m.index - 200), m.index))) return true;
  }
  return false;
}

/**
 * Readable text of a whole file: [{ text, line }]. An .html file is read as markup with
 * its <script> blocks read as scripts; any other file is read as a script. `drawnOnly`
 * leaves out hover text, hints and named text the script never draws (see the top of this
 * file).
 */
export function visibleText(src, { html = true, drawnOnly = false, classes: extraClasses = null } = {}) {
  const out = [];
  const lineAt = lineCounter(src);
  const classes = extraClasses ? new Set(extraClasses) : (html ? styleClasses(src) : new Set());
  const isClassList = (value) => {
    const tokens = value.trim().split(/\s+/);
    return tokens[0] !== '' && tokens.every((t) => classes.has(t));
  };
  const fromString = (value, base) => {
    if (looksLikeMarkup(value)) {
      for (const p of markupText(value, { attrs: !drawnOnly })) out.push({ text: p.text, line: lineAt(base) });
    } else if (readsLikeWords(value) && !isClassList(value)) {
      out.push({ text: value.replace(/\s+/g, ' ').trim(), line: lineAt(base) });
    }
  };
  const scriptAt = (code, base) => {
    for (const s of scriptStrings(code)) {
      if (drawnOnly && !isDrawn(code, s.offset)) continue;
      fromString(s.value, base + s.offset);
    }
  };
  if (!html) { scriptAt(src, 0); return out; }
  for (const p of markupText(src, { attrs: !drawnOnly })) out.push({ text: p.text, line: lineAt(p.offset) });
  const script = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = script.exec(src))) scriptAt(m[1], m.index + m[0].indexOf('>') + 1);
  return out;
}
