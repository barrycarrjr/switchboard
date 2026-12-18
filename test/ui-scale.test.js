import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageText, styleOf, scriptOf, markupOf, rulesOf } from '../test-support/stylesheet.js';

// The window and the Usage Monitor draw every size from one short design scale, set once in
// each page's :root: five type sizes (--fs-*), seven spacing steps (--sp-*) and two button
// heights (--btn-h, --btn-h-sm). Sizes picked rule by rule had grown to 29 font sizes and six
// button heights, which is most of why the window looked unfinished. No test can draw the
// pages, so these read every rule, inline style and style the script sets, and fail on a size
// that is not on the scale, so a new rule cannot drift back.

const PAGES = { window: pageText('window'), monitor: pageText('monitor') };
const TYPE = '(?:xs|sm|md|lg|xl)';
const SPACING_PROPS = /^(margin|padding)(-(top|right|bottom|left))?$|^(row-|column-)?gap$/;

/**
 * A font size on the scale: a type step, or in the Usage Monitor one multiplied by a row or
 * heading scale factor so stretched or maximised tool rows scale cleanly on larger screens.
 */
// function fontSizeOnScale(value) {
//   const v = value.trim();
//   return v === 'inherit' || new RegExp(`^var\\(--fs-${TYPE}\\)$`).test(v);
// }
function fontSizeOnScale(value, pageName = 'window') {
  const v = value.trim();
  if (v === 'inherit' || new RegExp(`^var\\(--fs-${TYPE}\\)$`).test(v)) return true;
  if (pageName === 'monitor') {
    return new RegExp(`^calc\\(\\s*var\\(--fs-${TYPE}\\)\\s*\\*\\s*var\\(--(?:row|head)-scale,\\s*1\\)\\s*\\)$`).test(v);
  }
  return false;
}

/** The `font` shorthand: inherit, or a type step (after an optional weight) and a line height. */
function fontShorthandOnScale(value) {
  const v = value.trim();
  return v === 'inherit' || new RegExp(`^(\\d{3}\\s+)?var\\(--fs-${TYPE}\\)(/[\\d.]+)?\\s`).test(v);
}

/**
 * A margin, padding or gap on the scale: each part is 0, auto, a spacing step (or its
 * negative), or an em offset that lines a mark up with the first line of its text. The tab
 * strip's side space shrinks between two steps.
 */
function spacingOnScale(value, pageName = 'window') {
  let rest = value
    .replace(/clamp\(var\(--sp-[1-7]\),calc\(\(100vw - \d+px\) \/ \d+\),var\(--sp-[1-7]\)\)/g, '')
    .replace(/calc\(\s*-1\s*\*\s*var\(--sp-[1-7]\)\s*\)/g, '');
  if (pageName === 'monitor') {
    rest = rest.replace(/calc\(\s*var\(--sp-[1-7]\)\s*\*\s*var\(--(?:pad|row)-scale,\s*1\)\s*\)/g, '');
  }
  rest = rest.replace(/var\(--sp-[1-7]\)/g, '').trim();
  return rest.split(/\s+/).filter(Boolean).every((part) => part === '0' || part === 'auto' || /^-?\d*\.?\d+em$/.test(part));
}

/** Every declaration in a page: its stylesheet, the inline styles in its markup and the styles its script sets. */
function declarationsOf(html) {
  const out = [];
  for (const r of rulesOf(styleOf(html))) {
    for (const part of r.body.split(';')) {
      const at = part.indexOf(':');
      if (at < 0) continue;
      out.push({ where: r.head, prop: part.slice(0, at).trim().toLowerCase(), value: part.slice(at + 1).trim() });
    }
  }
  const inline = markupOf(html) + '\n' + scriptOf(html);
  for (const m of inline.matchAll(/(?<![\w-])(font-size|font|margin(?:-(?:top|right|bottom|left))?|padding(?:-(?:top|right|bottom|left))?|gap|row-gap|column-gap)\s*:\s*([^;"'`]+)/g)) {
    out.push({ where: 'inline style', prop: m[1], value: m[2].trim() });
  }
  const STYLE_PROP = { fontSize: 'font-size', font: 'font', gap: 'gap', margin: 'margin', padding: 'padding', marginTop: 'margin-top', marginRight: 'margin-right', marginBottom: 'margin-bottom', marginLeft: 'margin-left', paddingTop: 'padding-top', paddingRight: 'padding-right', paddingBottom: 'padding-bottom', paddingLeft: 'padding-left' };
  for (const m of scriptOf(html).matchAll(/\.style\.(fontSize|font|gap|margin\w*|padding\w*)\s*=\s*'([^']*)'/g)) {
    out.push({ where: `.style.${m[1]}`, prop: STYLE_PROP[m[1]] ?? m[1], value: m[2] });
  }
  return out;
}

/** The scale variables a page's first :root sets, by name. */
function scaleOf(html) {
  const root = rulesOf(styleOf(html)).find((r) => r.selectors.includes(':root'));
  return Object.fromEntries(Object.entries(root.decls).filter(([k]) => /^--(fs|sp|btn-h)/.test(k)));
}

test('the scale is five type sizes, seven spacing steps and two button heights, the same in the window and the Usage Monitor', () => {
  const win = scaleOf(PAGES.window);
  assert.deepEqual(scaleOf(PAGES.monitor), win);
  assert.equal(Object.keys(win).filter((k) => k.startsWith('--fs-')).length, 5);
  assert.equal(Object.keys(win).filter((k) => k.startsWith('--sp-')).length, 7);
  assert.deepEqual(Object.keys(win).filter((k) => k.startsWith('--btn-h')), ['--btn-h', '--btn-h-sm']);
  // Grey secondary text is never smaller than 12 px: only the capital-letter labels and chips use the smallest size.
  assert.equal(win['--fs-sm'], '12px');
  for (const [name, html] of Object.entries(PAGES)) {
    for (const r of rulesOf(styleOf(html))) {
      if (r.selectors.includes(':root')) continue;
      const extra = Object.keys(r.decls).filter((k) => /^--(fs|sp|btn-h)/.test(k));
      assert.deepEqual(extra, [], `${name}: ${r.head} sets a scale variable of its own`);
    }
  }
});

test('every font size in the window and the Usage Monitor is one of the scale\'s five', () => {
  const off = [];
  for (const [name, html] of Object.entries(PAGES)) {
    for (const d of declarationsOf(html)) {
      if (d.prop === 'font-size' && !fontSizeOnScale(d.value, name)) off.push(`${name}: ${d.where} {font-size:${d.value}}`);
      if (d.prop === 'font' && !fontShorthandOnScale(d.value)) off.push(`${name}: ${d.where} {font:${d.value}}`);
    }
  }
  assert.deepEqual(off, []);
});

test('the smallest size is only for capital labels, chips and marks: grey words a person reads are never under 12 px', () => {
  // A chip, a pill or a badge is a few words in a box; a mark draws no words (its letter is
  // transparent); a glyph inside a button is an icon. Everything else at --fs-xs was grey
  // secondary text left at 11 px, which the scale meant to end.
  const SMALL_THINGS = /\.(badge|chip|src-pill|gw-scope-badge|caret|hi|tick)(?![\w-])|\.btn\.term i$/;
  const off = [];
  for (const [name, html] of Object.entries(PAGES)) {
    for (const r of rulesOf(styleOf(html))) {
      if (r.selectors.includes(':root')) continue;
      if (!/var\(--fs-xs\)/.test(r.decls['font-size'] ?? '')) continue;
      const capitals = r.decls['text-transform'] === 'uppercase';
      const noWords = r.decls.color === 'transparent';
      const small = r.selectors.every((sel) => SMALL_THINGS.test(sel.trim()));
      if (!capitals && !noWords && !small) off.push(`${name}: ${r.head}`);
    }
  }
  assert.deepEqual(off, []);
  // And every capital label is that one size, in both pages, so a section heading and a
  // label inside a card are not two sizes of the same kind of word.
  const capitalSizes = new Set();
  for (const [name, html] of Object.entries(PAGES)) {
    for (const r of rulesOf(styleOf(html))) {
      if (r.decls['text-transform'] === 'uppercase' && r.decls['font-size']) {
        const fs = name === 'monitor'
          ? r.decls['font-size'].replace(/^calc\(\s*(var\(--fs-[a-z]+\))\s*\*\s*var\(--head-scale,\s*1\)\s*\)$/, '$1')
          : r.decls['font-size'];
        capitalSizes.add(fs);
      }
    }
  }
  assert.deepEqual([...capitalSizes], ['var(--fs-xs)']);
});

test('every margin, padding and gap in the window and the Usage Monitor is a step of the spacing scale', () => {
  const off = [];
  for (const [name, html] of Object.entries(PAGES)) {
    for (const d of declarationsOf(html)) {
      if (SPACING_PROPS.test(d.prop) && !spacingOnScale(d.value, name)) off.push(`${name}: ${d.where} {${d.prop}:${d.value}}`);
    }
  }
  assert.deepEqual(off, []);
});

test('a button is one of two heights: its own height comes from the scale and no rule pads it taller', () => {
  // A rule for the button itself: the last part of its selector names one (not an icon inside it).
  const isButtonRule = (r) => r.selectors.some((s) => /\.(btn|details-btn|caret)(?![\w-])[^\s>+~]*$/.test(s));
  const off = [];
  for (const [name, html] of Object.entries(PAGES)) {
    const rules = rulesOf(styleOf(html));
    const base = rules.find((r) => r.head === '.btn');
    assert.ok(base, `${name} has a .btn rule`);
    assert.equal(base.decls['min-height'], 'var(--btn-h)', `${name}: every button starts at the one height`);
    assert.equal(base.decls.display, 'inline-flex', `${name}: and centres its words in it`);
    for (const r of rules.filter(isButtonRule)) {
      for (const prop of ['height', 'min-height']) {
        const v = r.decls[prop];
        if (v !== undefined && !['var(--btn-h)', 'var(--btn-h-sm)', '0', 'auto', 'unset'].includes(v)) off.push(`${name}: ${r.head} {${prop}:${v}}`);
      }
      // Padding above and below would make a button taller than its height on a long line.
      const pad = r.decls.padding;
      if (pad !== undefined && pad.split(/\s+/)[0] !== '0') off.push(`${name}: ${r.head} {padding:${pad}}`);
      for (const prop of ['padding-top', 'padding-bottom']) if (r.decls[prop] !== undefined) off.push(`${name}: ${r.head} {${prop}:${r.decls[prop]}}`);
    }
  }
  assert.deepEqual(off, []);
});

test('the Usage Monitor draws its buttons with the window\'s own button rules', () => {
  const norm = (decls) => Object.fromEntries(Object.entries(decls).map(([k, v]) => [k, v.replace(/\s+/g, ' ')]));
  for (const head of ['.btn', '.btn:hover', '.btn.primary', '.btn.primary:hover']) {
    const pick = (html) => norm(rulesOf(styleOf(html)).find((r) => r.head === head)?.decls ?? {});
    assert.deepEqual(pick(PAGES.monitor), pick(PAGES.window), head);
  }
});

test('the scale checks catch a size that is off the scale, in a rule, an inline style or the script', () => {
  const bad = '<html><head><style>:root{--fs-sm:12px}.a{font-size:.76rem;margin:5px 0}.btn{min-height:28px;padding:3px 9px}</style></head><body><div style="padding:10px"></div><script>x.style.fontSize = \'12.5px\';</script></body></html>';
  const found = declarationsOf(bad);
  assert.equal(found.filter((d) => d.prop === 'font-size' && !fontSizeOnScale(d.value)).length, 2);
  assert.equal(found.filter((d) => SPACING_PROPS.test(d.prop) && !spacingOnScale(d.value)).length, 3);
  assert.equal(spacingOnScale('var(--sp-4) calc(-1 * var(--sp-2)) 0 auto'), true);
  assert.equal(spacingOnScale('.42em var(--sp-1) 0 0'), true);
  assert.equal(spacingOnScale('var(--sp-4) 10px'), false);
  assert.equal(fontShorthandOnScale('var(--fs-lg)/1.5 "Segoe UI",system-ui,sans-serif'), true);
  assert.equal(fontShorthandOnScale('14px/1.5 "Segoe UI"'), false);
  assert.equal(fontSizeOnScale('calc(var(--fs-sm) * var(--row-scale, 1))'), false, 'a size scaled while the main window runs');
  assert.equal(spacingOnScale('calc(var(--sp-4) * var(--pad-scale, 1))'), false);
  assert.equal(fontSizeOnScale('calc(var(--fs-sm) * var(--row-scale, 1))', 'monitor'), true, 'a scale step grown with a Usage Monitor row');
  assert.equal(fontSizeOnScale('calc(0.78rem * var(--row-scale, 1))', 'monitor'), false, 'an off-scale base in the Usage Monitor still fails');
  assert.equal(spacingOnScale('calc(var(--sp-4) * var(--pad-scale, 1))', 'monitor'), true);
  assert.equal(spacingOnScale('calc(10px * var(--pad-scale, 1))', 'monitor'), false);
});

test('typed text is the body size in every box: no box sets its own font in the script, which beat the labelled box\'s size', () => {
  const code = scriptOf(PAGES.window).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(code, /\.style\.font\s*=|style\.cssText\s*=\s*'[^']*font:inherit/, 'a box gets the .input class instead');
  const input = rulesOf(styleOf(PAGES.window)).find((r) => r.head === '.input');
  assert.equal(input?.decls['font-size'], 'var(--fs-md)');
});

test('a button that cannot be pressed yet looks it on both themes: faint, dashed, and unchanged under the pointer', () => {
  // Pinned whole: Run now on Scheduled prompts once passed for a live button on the dark
  // theme, at the old opacity and with a solid edge.
  const rule = (head) => rulesOf(styleOf(PAGES.window)).find((r) => r.head === head)?.decls;
  assert.deepEqual(rule('.btn[disabled]'), { opacity: '.45', 'border-style': 'dashed', cursor: 'default', filter: 'none' });
  assert.deepEqual(rule('.btn[disabled]:hover'), { 'border-color': 'var(--btn-border)', color: 'var(--ink)' });
  assert.deepEqual(rule('.btn.primary[disabled]:hover'), { color: 'var(--on-accent)', 'border-color': 'var(--accent-fill)' }, 'a filled one keeps its own edge, not a grey one');
});
