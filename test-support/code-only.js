// Source with its comments taken out, for the tests that read a file by text.
//
// src/main.js needs Electron and the page needs a browser, so some wiring can only be
// checked by reading the source. A plain text match is satisfied by a commented-out line
// too, and commenting code out (rather than deleting it) is how this project switches
// code off, so a handler switched off that way passed every suite. Every source pin reads
// the code through these functions first, so a pinned line that is commented out is gone.
//
// Comments are found the way JavaScript finds them: text inside a string, a template or a
// regular expression is never taken for one, so a URL such as 'https://example.com' stays.
// Line breaks are kept (a block comment leaves its line breaks behind), so a line keeps
// its number and the page helpers can still be lifted by their first and last lines.

// After one of these, a slash starts a regular expression rather than a division.
const REGEX_AFTER = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_AFTER_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);
const WORD = /[A-Za-z0-9_$]/;

/** JavaScript with every line comment and block comment taken out. */
export function withoutComments(source) {
  const s = String(source);
  const out = [];
  // The brace depth at which each open `${` began, so its `}` goes back into the template.
  const templates = [];
  let depth = 0;
  // The last character of code that was not white space, and the word it ended, if any.
  let prev = '';
  let word = '';
  let i = 0;
  const take = () => { if (i < s.length) out.push(s[i++]); };
  // From a backtick, or the `}` that closes a `${`, to the closing backtick or the next `${`.
  const template = () => {
    take();
    while (i < s.length) {
      if (s[i] === '\\') { take(); take(); continue; }
      if (s[i] === '`') { take(); return false; }
      if (s[i] === '$' && s[i + 1] === '{') { take(); take(); return true; }
      take();
    }
    return false;
  };
  const enterTemplate = () => {
    if (template()) {
      templates.push(depth);
      depth += 1;
    }
    prev = '`';
    word = '';
  };
  while (i < s.length) {
    const c = s[i];
    const next = s[i + 1];
    if (c === '/' && next === '/') {
      while (out.length && (out[out.length - 1] === ' ' || out[out.length - 1] === '\t')) out.pop();
      while (i < s.length && s[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = s.indexOf('*/', i + 2);
      const body = end < 0 ? s.slice(i) : s.slice(i, end + 2);
      const breaks = body.match(/\n/g);
      // A space where the comment sat on one line, so the words either side stay apart.
      out.push(breaks ? breaks.join('') : ' ');
      i += body.length;
      continue;
    }
    if (c === '\'' || c === '"') {
      take();
      while (i < s.length && s[i] !== c && s[i] !== '\n') {
        if (s[i] === '\\') take();
        take();
      }
      if (s[i] === c) take();
      prev = c;
      word = '';
      continue;
    }
    if (c === '`') {
      enterTemplate();
      continue;
    }
    if (c === '/' && (REGEX_AFTER.has(prev) || REGEX_AFTER_WORDS.has(word))) {
      take();
      let inClass = false;
      while (i < s.length && s[i] !== '\n') {
        if (s[i] === '\\') { take(); take(); continue; }
        if (s[i] === '[') inClass = true;
        else if (s[i] === ']') inClass = false;
        else if (s[i] === '/' && !inClass) { take(); break; }
        take();
      }
      // What follows a regular expression is read as what follows a value.
      prev = 'a';
      word = '';
      continue;
    }
    if (WORD.test(c)) {
      let w = '';
      while (i < s.length && WORD.test(s[i])) { w += s[i]; take(); }
      prev = w[w.length - 1];
      word = w;
      continue;
    }
    if (/\s/.test(c)) {
      take();
      continue;
    }
    if (c === '{') depth += 1;
    if (c === '}') {
      depth -= 1;
      if (templates.length && templates[templates.length - 1] === depth) {
        templates.pop();
        enterTemplate();
        continue;
      }
    }
    take();
    prev = c;
    word = '';
  }
  return out.join('');
}

/** CSS with its comments taken out, line breaks kept. */
export function cssWithoutComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => (m.match(/\n/g) ?? []).join('') || ' ');
}

/**
 * An HTML page with its comments taken out: HTML comments in the markup, CSS comments in
 * each <style> and JavaScript comments in each <script>. Line breaks are kept.
 */
export function pageWithoutComments(html) {
  const s = String(html);
  const parts = [];
  const open = /<(script|style)\b[^>]*>/gi;
  let at = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const bodyStart = m.index + m[0].length;
    const close = s.toLowerCase().indexOf(`</${m[1].toLowerCase()}>`, bodyStart);
    const bodyEnd = close < 0 ? s.length : close;
    parts.push(markupWithoutComments(s.slice(at, bodyStart)));
    const body = s.slice(bodyStart, bodyEnd);
    parts.push(m[1].toLowerCase() === 'script' ? withoutComments(body) : cssWithoutComments(body));
    at = bodyEnd;
    open.lastIndex = bodyEnd;
  }
  parts.push(markupWithoutComments(s.slice(at)));
  return parts.join('');
}

function markupWithoutComments(markup) {
  return markup.replace(/<!--[\s\S]*?-->/g, (m) => (m.match(/\n/g) ?? []).join(''));
}

/**
 * An NSIS installer script (build/installer.nsh) with its comments taken out: a ; or a #
 * outside quotes to the end of its line, and each block comment. Line breaks are kept.
 */
export function installerScriptWithoutComments(script) {
  const lines = cssWithoutComments(String(script)).split('\n');
  return lines.map((line) => {
    let quote = null;
    for (let k = 0; k < line.length; k += 1) {
      const c = line[k];
      if (quote) {
        // $\" is a quote written inside a string.
        if (c === '$' && line[k + 1] === '\\') k += 2;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === '\'' || c === '`') {
        quote = c;
      } else if (c === ';' || c === '#') {
        return line.slice(0, k).replace(/[ \t]+$/, '');
      }
    }
    return line;
  }).join('\n');
}
