import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageText, styleOf, scriptOf, markupOf, rulesOf, varsIn } from '../test-support/stylesheet.js';
import { loadPage } from '../test-support/fake-page.js';
import { environmentStateView } from '../core/t3env.js';
import { accountBadge } from '../core/state-tones.js';

// Four states, used the same way in the window and the Usage Monitor, always a colour with
// words: green OK, amber Needs you, red Not working, grey Off. Blue is for buttons and the
// lit tab only, and an account's own colour is a square so it is never read as a state.

const WINDOW = pageText('window');
const MONITOR = pageText('monitor');
const PAGES = { window: WINDOW, monitor: MONITOR };

const STATE_VARS = ['--ok', '--ok-bg', '--ok-fill', '--warn', '--warn-bg', '--warn-fill', '--bad', '--bad-bg', '--bad-fill', '--off', '--off-bg', '--off-fill'];
const TONE_VARS = ['--tone', '--tone-bg', '--tone-fill'];

/** The light and dark colour blocks of one page, as variable maps. */
function themeBlocks(html) {
  const rules = rulesOf(styleOf(html));
  const light = rules.filter((r) => r.head === ':root' && !r.media);
  const dark = rules.filter((r) => r.head === 'html[data-theme="dark"]' || (/prefers-color-scheme:\s*dark/.test(r.media) && /^html/.test(r.head)));
  return { light: light.map((r) => varsIn(r.body)), dark: dark.map((r) => varsIn(r.body)) };
}

test('the window and the Usage Monitor share one set of state colours, in light and in dark', () => {
  const w = themeBlocks(WINDOW);
  const m = themeBlocks(MONITOR);
  assert.equal(w.light.length, 1);
  assert.equal(w.dark.length, 1);
  assert.equal(m.light.length, 1);
  assert.equal(m.dark.length, 2, 'the Usage Monitor follows Windows when no theme is set, and the theme when one is');
  const pick = (vars) => Object.fromEntries(STATE_VARS.map((n) => [n, vars[n]]));
  for (const n of STATE_VARS) assert.ok(w.light[0][n] && w.dark[0][n], `the window defines ${n} for both themes`);
  assert.deepEqual(pick(m.light[0]), pick(w.light[0]), 'light: the same values in both');
  for (const block of m.dark) assert.deepEqual(pick(block), pick(w.dark[0]), 'dark: the same values in both');
});

test('no other colour variable names a state, so a page cannot pick a state colour of its own', () => {
  const stateLike = /^--(ok|good|warn|bad|err|error|hot|off|info|success|danger|fail|status|state)\b|^--bar-(good|warn|hot)\b/;
  for (const [name, html] of Object.entries(PAGES)) {
    const defined = new Set([...styleOf(html).matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    const extra = [...defined].filter((v) => stateLike.test(v) && !STATE_VARS.includes(v) && !TONE_VARS.includes(v));
    assert.deepEqual(extra, [], name);
    const used = new Set([...(styleOf(html) + markupOf(html) + scriptOf(html)).matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
    const missing = [...used].filter((v) => !defined.has(v) && !/^--(acct-color|prov-weight|base-group-h|row-scale|bar-scale|pad-scale|head-scale)$/.test(v));
    assert.deepEqual(missing, [], `${name}: every variable it uses is defined`);
  }
});

const TONES = { ok: 'ok', good: 'ok', warn: 'warn', bad: 'bad', err: 'bad', hot: 'bad', failed: 'bad', off: 'off', info: 'off', unknown: 'off' };

/** Which state each tone class lands on in one stylesheet, from the rules that set --tone. */
function toneClasses(html) {
  const out = {};
  for (const r of rulesOf(styleOf(html))) {
    const m = (r.decls['--tone'] ?? '').match(/^var\(--(ok|warn|bad|off)\)$/);
    if (!m) continue;
    assert.equal(r.decls['--tone-bg'], `var(--${m[1]}-bg)`, `${r.head} sets the background of the same state`);
    assert.equal(r.decls['--tone-fill'], `var(--${m[1]}-fill)`, `${r.head} sets the fill of the same state`);
    for (const s of r.selectors) out[s.replace(/^\./, '')] = m[1];
  }
  return out;
}

test('every tone name lands on one of the four states, the same way in the window, the Usage Monitor and the page script', () => {
  assert.deepEqual(toneClasses(WINDOW), TONES);
  assert.deepEqual(toneClasses(MONITOR), TONES);
  const { statusTone } = loadPage(['STATUS_TONES', 'statusTone'], ['statusTone']);
  for (const [tone, state] of Object.entries(TONES)) assert.equal(statusTone(tone), state, tone);
  assert.equal(statusTone('purple'), 'off', 'a tone nobody knows is grey, not a colour it was never meant to have');
  assert.equal(statusTone(undefined), 'off');
});

/** HSL saturation and lightness of a #hex or rgb()/rgba() colour, or null for anything else. */
function colourOf(text) {
  let r; let g; let b;
  const hex = text.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  const rgb = text.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else if (rgb) {
    [r, g, b] = rgb.slice(1, 4).map(Number);
  } else return null;
  const [mx, mn] = [Math.max(r, g, b) / 255, Math.min(r, g, b) / 255];
  const l = (mx + mn) / 2;
  const s = mx === mn ? 0 : (l > 0.5 ? (mx - mn) / (2 - mx - mn) : (mx - mn) / (mx + mn));
  return { s, l };
}

// Literal colours that are allowed outside the colour blocks, each for its reason. None of
// them stands for a state.
const OWN_COLOURS = [
  [/^\s*\.appicon\{/, 'the app\'s own icon, the same blue as the tray icon and the installer'],
  [/^\s*\.win-btn\.close-btn:hover|^\s*background: #e81123;/, 'Windows\' own red for a close button under the pointer'],
  [/^\s*\.mkt-card:hover\{/, 'the faint accent shadow of a card that opens when pressed'],
  [/^const (TOOL_COLORS|APP_COLORS) = /, 'each tool\'s and app\'s brand colour, on its icon tile only'],
  [/^const COLOR_CHOICES = /, 'the colours a person can give an account, to match T3 Code'],
  [/hex\.placeholder = '#2563eb'|Type a hex color such as #2563eb/, 'an example of a colour typed by hand'],
];

test('no state is drawn in a colour of its own: every coloured literal outside the colour blocks is one listed with its reason', () => {
  const offenders = [];
  for (const [name, html] of Object.entries(PAGES)) {
    const style = styleOf(html);
    // The colour blocks themselves are where the literals belong.
    const blocks = rulesOf(style).filter((r) => r.head === ':root' || /^html/.test(r.head)).map((r) => r.body);
    let rest = style;
    for (const b of blocks) rest = rest.replace(b, '');
    const lines = [...rest.split('\n'), ...markupOf(html).split('\n'), ...scriptOf(html).split('\n')];
    for (const line of lines) {
      for (const m of line.matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\([^)]*\)/g)) {
        const c = colourOf(m[0]);
        if (!c || c.s < 0.35 || c.l < 0.15 || c.l > 0.9) continue;
        if (OWN_COLOURS.some(([re]) => re.test(line))) continue;
        offenders.push(`${name}: ${m[0]} in ${line.trim().slice(0, 120)}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});

// The parts of a page that show a state. None of them may be blue, the colour of buttons.
const STATE_PARTS = /\.(state|status-dot|meter-left|account-meter-left|usage-summary|usage-state|phc-pill|phc-issue|phc \.dot|gw-feed-outcome|tab-dot|signin-status|quota-source|badge\.(ok|warn|bad|off|err)|default-badge\.(ok|warn|bad|off))\b|\.(ok|good|warn|bad|err|hot|failed|off|info|unknown)\b/;

test('the accent blue is never a state: it is for buttons and the lit tab', () => {
  const offenders = [];
  for (const [name, html] of Object.entries(PAGES)) {
    for (const r of rulesOf(styleOf(html))) {
      if (!r.selectors.some((s) => STATE_PARTS.test(s))) continue;
      if (/var\(--accent/.test(r.body)) offenders.push(`${name}: ${r.head}`);
    }
  }
  assert.deepEqual(offenders, []);
});

// ---- the shared mark

const markPage = () => loadPage(['STATUS_TONES', 'statusTone', 'statusMark', 'accountBadgeMark'], ['statusMark', 'accountBadgeMark']);

function withText(p) {
  // statusMark adds its words as a text node, as the real page does.
  p.document.createTextNode = (t) => { const n = p.document.createElement('#text'); n.textContent = t; return n; };
  return p;
}

test('the status mark is always a colour with words: a dot in one of the four states, then the words', () => {
  const p = withText(markPage());
  {
    const mark = p.statusMark('unknown', 'Sign-in not known');
    assert.equal(mark.className, 'state off');
    assert.deepEqual(mark.children.map((n) => n.tag), ['i', '#text']);
    assert.equal(mark.children[1].textContent, 'Sign-in not known');
    assert.equal(p.statusMark('good', 'Installed').className, 'state ok');
    assert.equal(p.statusMark('err', 'Refused').className, 'state bad');
    const badge = p.statusMark('warn', 'NEARLY AT LIMIT', { badge: true });
    assert.equal(badge.className, 'badge default-badge warn');
    assert.equal(badge.innerHTML, 'NEARLY AT LIMIT');
    assert.equal(p.statusMark('ok', '<b>', { badge: true }).innerHTML, '&lt;b&gt;', 'the words are escaped');
  }
});

test('NEARLY AT LIMIT is amber and LIMIT REACHED red, as in the Usage Monitor; NEW TERMINALS stays a label', () => {
  const p = markPage();
  // The window draws the badge core gives (core/state-tones.js accountBadge), words and tone.
  assert.equal(p.accountBadgeMark(accountBadge({ nearlyOut: true })).className, 'badge default-badge warn');
  assert.equal(p.accountBadgeMark(accountBadge({ out: true })).className, 'badge default-badge bad');
  assert.equal(p.accountBadgeMark(accountBadge({ current: true })).className, 'badge default-badge');
  assert.equal(p.accountBadgeMark('FOUND').className, 'badge default-badge', 'plain words are a label');
  // The window's amber badge and the Usage Monitor's are drawn from the same tone.
  const windowRule = rulesOf(styleOf(WINDOW)).find((r) => r.selectors.includes('.default-badge.warn'));
  const monitorRule = rulesOf(styleOf(MONITOR)).find((r) => r.selectors.includes('.badge.warn'));
  for (const r of [windowRule, monitorRule]) {
    assert.equal(r.decls.background, 'var(--tone-bg)');
    assert.equal(r.decls.color, 'var(--tone)');
  }
  assert.match(scriptOf(MONITOR), /b\.className = 'badge ' \+ \(a\.badgeTone === 'current' \? 'current' : toneClass\(a\.badgeTone\)\);/, 'the Usage Monitor draws core\'s badge tones');
});

test('a T3 Code environment with a sign-in left reads Ready with an amber "1 sign-in left"', () => {
  const view = environmentStateView({ state: 'ok', signInsMissing: ['Codex'] });
  assert.deepEqual(view, { state: 'environment-ready', tone: 'ok', text: 'Ready', signInsLeft: { state: 'sign-ins-left', tone: 'warn', text: '1 sign-in left' } });
  assert.deepEqual(environmentStateView({ state: 'ok', signInsMissing: ['Codex', 'Antigravity'] }).signInsLeft, { state: 'sign-ins-left', tone: 'warn', text: '2 sign-ins left' });
  assert.equal(environmentStateView({ state: 'ok', signInsMissing: [] }).signInsLeft, null);
  assert.deepEqual(environmentStateView({ state: 'stale' }), { state: 'environment-out-of-date', tone: 'warn', text: 'Out of date', signInsLeft: null });
  assert.deepEqual(environmentStateView({ state: 'failed' }), { state: 'environment-not-working', tone: 'bad', text: 'Not working', signInsLeft: null });
  assert.deepEqual(environmentStateView({}), { state: 'environment-unknown', tone: 'off', text: 'Unknown', signInsLeft: null });
  const { t3EnvStateMarks } = loadPage(['t3EnvStateText', 't3EnvStateMarks'], ['t3EnvStateMarks']);
  assert.deepEqual(t3EnvStateMarks({ state: 'ok', view }), [{ tone: 'ok', text: 'Ready' }, { state: 'sign-ins-left', tone: 'warn', text: '1 sign-in left' }]);
  assert.deepEqual(t3EnvStateMarks({ state: 'failed' }), [{ tone: 'bad', text: 'Not working' }], 'an older answer without the view still draws its state');
});

// ---- the account mark

/** The largest corner a rule gives, in px, or null when it sets none. */
const corner = (r) => {
  const v = r.decls['border-radius'];
  if (!v) return null;
  if (/%/.test(v)) return Infinity;
  return Math.max(...v.split(/\s+/).map((x) => parseFloat(x) || 0));
};

test('an account\'s own colour is a small square everywhere it appears, and a state\'s dot is round', () => {
  const marks = {
    window: ['.account-dot', '.color-dot', '.btn.term i.color-dot', '.color-swatches button', '.gw-route-dot'],
    monitor: ['.dot'],
  };
  for (const [name, selectors] of Object.entries(marks)) {
    const rules = rulesOf(styleOf(PAGES[name]));
    for (const s of selectors) {
      const set = rules.filter((r) => r.selectors.includes(s) && corner(r) !== null);
      assert.ok(set.length, `${name}: ${s} sets its corners`);
      for (const r of set) assert.ok(corner(r) <= 3, `${name}: ${s} is square (${r.decls['border-radius']})`);
    }
  }
  const dot = rulesOf(styleOf(WINDOW)).find((r) => r.selectors.includes('.state i'));
  assert.equal(dot.decls['border-radius'], '50%', 'the status mark keeps its round dot');
  const { colorDot } = loadPage(['safeColor', 'colorDot'], ['colorDot']);
  assert.match(colorDot('#123456'), /^<i class="color-dot" /, 'the account mark drawn in text uses the square class');
});
