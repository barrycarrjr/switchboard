const $ = (s, el = document) => el.querySelector(s);
const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer = null;
/**
 * A short note that fades by itself. `tone` says what it reports: 'ok' for something done,
 * drawn with the OK edge, 'bad' for something that failed, drawn with the Not working edge,
 * and nothing for a note that is neither (a field to fill in first), drawn with a plain
 * edge. A failure that carries a step to take is an actionNote instead, which stays.
 */
function toast(msg, tone = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (tone === 'ok' || tone === 'bad' ? ` ${tone}` : '');
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

const THEME_ICONS = { light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>', dark: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>', system: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>' };

function applyThemeInfo(info) {
  if (!info || typeof info !== 'object') return;
  const effective = info.effectiveTheme === 'dark' ? 'dark' : 'light';
  const mode = ['light', 'dark', 'system'].includes(info.theme) ? info.theme : 'system';
  document.documentElement.setAttribute('data-theme', effective);
  document.documentElement.setAttribute('data-theme-mode', mode);
  const topBtn = $('#themeBtn');
  if (topBtn) {
    const label = mode === 'light' ? 'Light' : mode === 'dark' ? 'Dark' : 'Match Windows';
    const title = info.title || info.themeTitle || `Appearance: ${label}`;
    topBtn.dataset.themeMode = mode;
    topBtn.title = title;
    topBtn.setAttribute('aria-label', title);
    topBtn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${THEME_ICONS[mode]}</svg>`;
  }
  // The Appearance row on Settings, General, when it is on the page.
  document.querySelectorAll('.choice[data-theme-mode]').forEach((btn) => {
    const on = btn.dataset.themeMode === mode;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
  });
}

/** How far an arrow key moves the Appearance choice: forward, back, or not at all. */
function themeChoiceStep(key) {
  if (key === 'ArrowRight' || key === 'ArrowDown') return 1;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return -1;
  return 0;
}

async function chooseTheme(mode) {
  if (typeof sb !== 'undefined' && sb.setTheme) {
    const res = await sb.setTheme(mode);
    applyThemeInfo(res);
  }
}

async function cycleThemeChoice() {
  if (typeof sb !== 'undefined' && sb.cycleTheme) {
    const res = await sb.cycleTheme();
    applyThemeInfo(res);
  }
}

if (typeof sb !== 'undefined') {
  if (sb.getTheme) sb.getTheme().then(applyThemeInfo).catch(() => {});
  if (sb.onThemeChanged) sb.onThemeChanged(applyThemeInfo);
}

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => openTab(t.dataset.tab)));
let gatewayTimer = null;
// let lastCreatedGatewaySecret = null;
// The key the page made last ({ id, label, scope, wslDistros }), for the box that says what to
// do with it. It never holds the key itself.
let lastMadeAccessKey = null;

// The six top tabs, in the order the strip shows them. `id` is the panel the tab opens
// first (today's internal names, kept so nothing that opens a page by name breaks),
// `purpose` is the one line under the strip, and `pages` are the sub-page buttons, each
// naming what openTab takes for it. The strip's buttons in the markup follow this list.
const TOP_TABS = [
  {
    id: 'accounts',
    label: 'Accounts',
    purpose: 'Your AI subscriptions. See how much each has left and choose which one new terminals use.',
    pages: [['accounts', 'Accounts'], ['lanes', 'Switching list']],
  },
  {
    id: 'providers',
    label: 'Tools',
    purpose: 'Install, update and open the AI coding tools on this computer.',
    pages: [['providers', 'Command-line tools'], ['apps', 'Desktop apps'], ['local-models', 'Local models']],
  },
  {
    id: 'mcp',
    label: 'Add-ons',
    purpose: 'Rules, skills and MCP servers. Set them up once here and switch them on for the tools you choose.',
    pages: [['mcp:rules', 'Rules'], ['mcp:skills', 'Skills & plugins'], ['mcp:mcp', 'MCP servers'], ['mcp:browse', 'Browse'], ['mcp:automations', 'Scheduled']],
  },
  {
    id: 'gateway',
    label: 'Other places',
    purpose: 'Lend the Claude Code accounts signed in here to your own WSL, T3 Code or another computer. Skip this unless you use one of those.',
    pages: [],
  },
  {
    id: 'health',
    label: 'Health',
    purpose: 'Checks for sign-in and billing problems on this computer, and whether each AI service is up.',
    pages: [['health', 'Checks'], ['provider-status', 'Service status']],
  },
  {
    id: 'settings',
    label: 'Settings',
    purpose: 'How Switchboard starts, alerts you and backs up its own records.',
    pages: [['settings', 'General'], ['alerts', 'Alerts'], ['backup', 'Backup'], ['about', 'About']],
  },
];

/**
 * Where a name asks to go: the top tab to light, the panel to show and, on Add-ons, the
 * sub-page. Every name a page has been opened by lands somewhere real: today's panel names
 * (the tray sends 'health', 'about', 'lanes'), the sub-page names from before the tabs were
 * regrouped (Installed, Marketplace, MCP Catalog), and the new words. A name this does not
 * know opens Accounts, never a blank page.
 */
function resolveTab(name) {
  const raw = String(name ?? '').trim().replace(/^#/, '').toLowerCase();
  const cut = raw.indexOf(':');
  const head = cut < 0 ? raw : raw.slice(0, cut);
  const sub = cut < 0 ? '' : raw.slice(cut + 1);
  const ALIASES = {
    tools: 'providers', 'command-line-tools': 'providers', 'cli-providers': 'providers', 'desktop-apps': 'apps',
    ollama: 'local-models',
    'add-ons': 'mcp', addons: 'mcp', customizations: 'mcp', 'other-places': 'gateway',
    doctor: 'health', checks: 'health', 'service-status': 'provider-status',
    general: 'settings', 'notification-hooks': 'alerts', 'switching-list': 'lanes',
  };
  const TOP = {
    accounts: 'accounts', lanes: 'accounts', providers: 'providers', apps: 'providers', 'local-models': 'providers', mcp: 'mcp', gateway: 'gateway',
    health: 'health', 'provider-status': 'health', settings: 'settings', alerts: 'settings', backup: 'settings', about: 'settings',
  };
  // Own keys only, so a name such as "constructor" or "__proto__" is simply unknown.
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
  const panel = own(ALIASES, head) || head;
  if (!own(TOP, panel)) return { top: 'accounts', panel: 'accounts', view: null, browse: null };
  if (panel !== 'mcp') return { top: TOP[panel], panel, view: null, browse: null };
  // Add-ons sub-pages. With none named, the tab shows whichever was last open. The old
  // "Installed" opened on everything installed; its first part, rules, is now first.
  const VIEWS = {
    rules: ['rules', null], skills: ['skills', null], mcp: ['mcp', null], browse: ['browse', null],
    automations: ['automations', null], scheduled: ['automations', null],
    active: ['rules', null], installed: ['rules', null],
    marketplace: ['browse', 'market'], catalog: ['browse', 'catalog'], 'browse-mcp': ['browse', 'catalog'],
    'browse-plugins': ['browse', 'plugin'], 'browse-skills': ['browse', 'skill'],
  };
  const [view, browse] = own(VIEWS, sub) || [null, null];
  return { top: 'mcp', panel: 'mcp', view, browse };
}

function openTab(name) {
  const dest = resolveTab(name);
  // Background programs on Health, Checks share the running poll with the Desktop apps.
  if (dest.panel !== 'apps' && dest.panel !== 'health' && runningTimer) {
    clearInterval(runningTimer);
    runningTimer = null;
  }
  if (dest.panel !== 'gateway' && gatewayTimer) {
    clearInterval(gatewayTimer);
    gatewayTimer = null;
  }
  if (dest.panel !== 'lanes' && switchingWatch.timer) {
    clearInterval(switchingWatch.timer);
    switchingWatch.timer = null;
  }
  if (dest.view) mcpView = dest.view;
  if (dest.browse) browseType = browseTypeFor(dest.browse);
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x.dataset.tab === dest.top));
  // Every page scrolls in one box (#page), so a page opened in place of another starts at
  // its top rather than wherever the last one was left. A redraw of the same page keeps its place.
  const wasOn = document.querySelector('.panel.on');
  document.querySelectorAll('.panel').forEach((x) => x.classList.toggle('on', x.id === 'tab-' + dest.panel));
  const page = $('#page');
  if (page && (!wasOn || wasOn.id !== 'tab-' + dest.panel)) page.scrollTop = 0;
  const top = TOP_TABS.find((t) => t.id === dest.top);
  const purpose = $('#purpose');
  if (purpose && top) purpose.textContent = top.purpose;
  if (purpose) purpose.hidden = !purposeShown(dest.panel, gettingStartedShow);
  const panel = dest.panel;
  // Accounts is the one panel that is not rebuilt on return, so its figures are the
  // one thing that could still be from whenever the tab was last left.
  if (panel === 'accounts') refreshVisibleUsage();
  if (panel === 'providers') renderProviders();
  if (panel === 'lanes') renderLanes();
  if (panel === 'gateway') renderGateway();
  if (panel === 'apps') renderApps();
  if (panel === 'local-models') renderLocalModels();
  if (panel === 'mcp') renderMcp();
  if (panel === 'health') renderHealth();
  if (panel === 'provider-status') renderProviderStatus();
  if (panel === 'settings') renderSettings();
  if (panel === 'alerts') renderAlerts();
  if (panel === 'backup') renderBackup();
  if (panel === 'about') renderAbout();
}

/**
 * How the Getting started panel was last drawn on Accounts ('full', 'line' or 'hidden', as
 * core decided), or null before Accounts has drawn. The purpose line under the tab strip
 * reads it.
 */
let gettingStartedShow = null;

/**
 * Whether the purpose line under the tab strip shows. On the Accounts sub-page, while the
 * Getting started panel shows in full, the panel says what the tab is for, so the line
 * would only repeat it; it comes back when the panel is hidden or shrunk to its one line.
 */
function purposeShown(panel, show) {
  return !(panel === 'accounts' && show === 'full');
}

/** The sub-page buttons of one top tab, with one of them lit. */
function tabSubtabs(topId, activeId) {
  const top = TOP_TABS.find((t) => t.id === topId);
  return sectionSubtabs(top ? top.pages : [], activeId);
}

/**
 * The amber dot on the Health tab. Whether anything needs the person is decided in
 * core/attention.js from the health checks; the page only shows the answer.
 */
async function refreshHealthDot() {
  const dot = $('#healthDot');
  if (!dot || typeof sb === 'undefined' || !sb.attention) return;
  let r = null;
  try { r = await sb.attention(); } catch { return; }
  // // The same answer carries the status sentence, so the dot and the sentence never differ.
  // drawStatusLine(r);
  // const view = healthDotView(r);
  // dot.hidden = !view.show;
  // const tab = dot.closest('.tab');
  // if (tab) {
  //   if (view.label) tab.setAttribute('aria-label', view.label);
  //   else tab.removeAttribute('aria-label');
  //   tab.title = view.label;
  // }
  drawStatus(r);
}

/**
 * Draws the status sentence and the Health tab's dot from one answer, together, so the two
 * never differ: every redraw of either (the window shown, a refresh, Health drawn) comes
 * through here.
 */
function drawStatus(r) {
  drawStatusLine(r);
  drawHealthDot(r);
}

/** The Health tab's dot and its label for one answer. */
function drawHealthDot(r) {
  const dot = $('#healthDot');
  if (!dot) return;
  const view = healthDotView(r);
  dot.hidden = !view.show;
  const tab = dot.closest('.tab');
  if (tab) {
    if (view.label) tab.setAttribute('aria-label', view.label);
    else tab.removeAttribute('aria-label');
    tab.title = view.label;
  }
}

/**
 * The Health dot's check at start-up. Switchboard usually starts hidden in the tray (with
 * Windows), and the checks behind the dot are not free, so they run now only when the main
 * process says the window is shown; otherwise its "shown" message fills the dot in when the
 * window is first opened. A bridge that cannot answer counts as hidden. Returns whether the
 * check ran.
 */
async function healthDotAtStart(bridge, refresh) {
  let shown = false;
  try {
    shown = Boolean(bridge && typeof bridge.isWindowShown === 'function') && (await bridge.isWindowShown()) === true;
  } catch {
    shown = false;
  }
  if (shown) refresh();
  return shown;
}

/**
 * What the Health tab says for one answer from core/attention.js. Pure for tests. Only the
 * things on Health count: lending being off needs the person too, but it is fixed on Other
 * places, and the status sentence names it.
 */
function healthDotView(r) {
  const items = r && Array.isArray(r.items) ? r.items : null;
  // const count = r && r.needed ? Number(r.count) || 0 : 0;
  // const count = !r || !r.needed ? 0 : items ? items.filter((i) => !i.place || i.place === 'health').length : Number(r.count) || 0;
  // Core counts the health checks among the things (healthCount); an older answer is counted here.
  const count = !r || !r.needed ? 0 : Number.isFinite(r.healthCount) ? r.healthCount : items ? items.filter((i) => !i.place || i.place === 'health').length : Number(r.count) || 0;
  if (!count) return { show: false, label: '' };
  return { show: true, label: count === 1 ? 'Health: 1 check needs you' : `Health: ${count} checks need you` };
}

/**
 * How the status sentence under the tab strip is drawn for one answer from core
 * (core/attention.js, statusView). Pure for tests: amber while something needs the person,
 * with "Show" taking them to the first thing; green when nothing does; grey before the
 * checks have run once. An answer with no sentence (an older main process) hides the line.
 */
function statusLineView(r) {
  if (!r || typeof r.text !== 'string' || !r.text.trim()) return { show: false, text: '', tone: 'off', target: null };
  // const tone = r.needed ? 'warn' : r.known === false ? 'off' : 'ok';
  // The colour is core's (statusView's tone, core/state-tones.js); the page only draws it.
  const tone = statusTone(r.tone);
  const target = r.needed && r.show && r.show.place ? { place: String(r.show.place), id: String(r.show.id ?? '') } : null;
  return { show: true, text: r.text, tone, target };
}

/** Draws the status sentence under the tab strip from one answer. */
function drawStatusLine(r) {
  const box = $('#statusLine');
  if (!box) return;
  const view = statusLineView(r);
  // An answer drawn the same as the one on screen is left alone, so a screen reader does
  // not read the sentence again on every refresh (the line is a status region).
  const key = JSON.stringify(view);
  if (box.dataset.drawn === key) return;
  box.dataset.drawn = key;
  box.hidden = !view.show;
  if (!view.show) {
    box.replaceChildren();
    return;
  }
  box.className = 'status-line ' + statusTone(view.tone);
  const text = el('span', 'status-text', esc(view.text));
  if (view.target) {
    const show = el('button', 'linkbtn', 'Show');
    show.type = 'button';
    show.addEventListener('click', () => showAttention(view.target));
    text.append(' ', show);
  }
  box.replaceChildren(el('i'), text);
}

/**
 * The sentence again from the checks already run, for a redraw (sb:refresh) that must not
 * start them: lending turned on or off, the "When an account runs out" setting changed.
 */
async function refreshStatusLine() {
  if (typeof sb === 'undefined' || !sb.status) return;
  let r = null;
  try { r = await sb.status(); } catch { return; }
  // drawStatusLine(r);
  drawStatus(r);
}

/**
 * Where a name the main process sends asks to go. The Usage Monitor's Show sends the tab and
 * the check to bring into view ("health?check=<id>", core/attention.js), the rest only a tab.
 */
function navigationTarget(hash) {
  const raw = String(hash ?? '');
  const cut = raw.indexOf('?check=');
  if (cut < 0) return { place: raw, id: '' };
  let id = raw.slice(cut + '?check='.length);
  try { id = decodeURIComponent(id); } catch {}
  return { place: raw.slice(0, cut), id };
}

/** Opens what the main process asked for, bringing a check into view when it names one. */
function navigateTo(hash) {
  const target = navigationTarget(hash);
  if (target.id) showAttention(target);
  else openTab(target.place);
}

/** The health check "Show" asked for, brought into view once Health has drawn. */
let pendingCheck = null;

/** "Show" on the status sentence: the tab of the first thing that needs the person. */
function showAttention(target) {
  if (!target || !target.place) return;
  pendingCheck = target.place === 'health' && target.id ? target.id : null;
  openTab(target.place);
}

/** Brings the check "Show" asked for into view and marks it; returns its row, or null. */
function revealPendingCheck(panel) {
  const id = pendingCheck;
  pendingCheck = null;
  if (!id || !panel) return null;
  const row = [...panel.querySelectorAll('.hc')].find((r) => r.dataset.check === id) || null;
  if (row) {
    row.classList.add('hc-shown');
    if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' });
  }
  return row;
}

function sectionSubtabs(items, activeId) {
  const bar = el('div', 'subtabs');
  for (const item of items) {
    const [id, label] = Array.isArray(item) ? item : [item.id, item.label];
    const b = el('button', 'subtab' + (activeId === id ? ' on' : ''), label);
    b.type = 'button';
    b.addEventListener('click', () => openTab(id));
    bar.appendChild(b);
  }
  return bar;
}

// Panels render into a detached box and swap in atomically; the sequence guard
// makes the newest render the only one that lands, so overlapping async renders
// can never interleave their sections into the page (the duplicated-accounts bug).
const renderSeqs = {};
function beginRender(key) {
  renderSeqs[key] = (renderSeqs[key] || 0) + 1;
  return renderSeqs[key];
}
function isCurrentRender(key, seq) { return renderSeqs[key] === seq; }

// function meterTone(pct) {
//   const n = Number(pct);
//   if (n >= 100) return 'hot';
//   if (n >= 80) return 'warn';
//   return 'good';
// }
/**
 * The colour of a usage meter, as core sent it with the reading (core/hooks.js meterTone):
 * green below the person's own warning level for that window, amber from it, red from 90%
 * (or at 100% when the warning level itself is 90% or above). The Usage Monitor draws the
 * same tone from the same function. A meter that came with no tone is drawn grey rather than
 * given a colour the page guessed.
 */
function meterTone(win) {
  const tone = win?.tone;
  return tone === 'ok' || tone === 'warn' || tone === 'bad' ? tone : 'off';
}

function barClass(win) { return 'bar quota-bar ' + meterTone(win); }
function fmtAccountTime(ms) {
  return ms ? new Date(ms).toLocaleString([], {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) : 'time unavailable';
}

function setUsageSummary(node, text, tone = '') {
  node.className = 'usage-summary' + (tone ? ` ${tone}` : '');
  node.textContent = text;
}

function showUsageState(host, summary, { title, detail, tone = '', loading = false, actions = [], summaryText = null }) {
  // The box already carries the title, so a card with nothing to measure passes an
  // empty summary rather than printing the same sentence twice.
  setUsageSummary(summary, summaryText ?? title, tone === 'bad' ? 'hot' : tone);
  if (loading) host.setAttribute('aria-busy', 'true');
  const box = el('div', 'usage-state' + (tone ? ` ${tone}` : ''));
  box.appendChild(el('strong', null, esc(title)));
  if (detail) box.appendChild(document.createTextNode(detail));
  if (actions.length) {
    const actionRow = el('div', 'usage-state-actions');
    for (const action of actions) {
      const button = el('button', 'btn' + (action.primary ? ' primary' : ''), esc(action.label));
      button.type = 'button';
      button.addEventListener('click', action.onClick);
      actionRow.appendChild(button);
    }
    box.appendChild(actionRow);
  }
  host.replaceChildren(box);
  if (!loading) host.setAttribute('aria-busy', 'false');
}

/**
 * The meters an account card's strip shows, at most two: the five-hour one and the weekly
 * one first, never extra usage. The card's open Usage area leaves these out (they are
 * already in the strip), so a card says each reading once. Each is { window, pct }.
 */
function stripMeters(windows) {
  const measured = (Array.isArray(windows) ? windows : [])
    .filter((w) => w.key !== 'extra' && !/extra\s*usage/i.test(w.label || '') && w.usedPercent != null && Number.isFinite(Number(w.usedPercent)))
    .map((w) => ({ window: w, pct: Number(w.usedPercent) }));
  if (!measured.length) return [];
  // Prioritize primary 5h session and primary weekly windows, excluding extra usage.
  const session = measured.find((m) => m.window.key === 'session' || /session|5h|five-hour/i.test(m.window.label || ''));
  const week = measured.find((m) => m.window.key === 'week' || /week.*all/i.test(m.window.label || ''))
    || measured.find((m) => m !== session && /week/i.test(m.window.label || ''));
  if (session && week) return [session, week];
  if (session) {
    const next = measured.find((m) => m !== session);
    return next ? [session, next] : [session];
  }
  if (week) {
    const next = measured.find((m) => m !== week);
    return next ? [week, next] : [week];
  }
  return measured.slice(0, 2);
}

function updateAccountBar(barEl, q, now = Date.now()) {
  if (!barEl) return;
  const windows = Array.isArray(q?.windows) ? q.windows : [];
  const selected = stripMeters(windows);

  if (!selected.length) {
    barEl.style.display = 'none';
    return;
  }

  // The choice of meters moved to stripMeters, which the Usage area shares:
  // const session = measured.find((m) => m.window.key === 'session' || /session|5h|five-hour/i.test(m.window.label || ''));
  // const week = measured.find((m) => m.window.key === 'week' || /week.*all/i.test(m.window.label || ''))
  //   || measured.find((m) => m !== session && /week/i.test(m.window.label || ''));
  //
  // if (session && week) {
  //   selected = [session, week];
  // } else if (session) {
  //   const next = measured.find((m) => m !== session);
  //   selected = next ? [session, next] : [session];
  // } else if (week) {
  //   const next = measured.find((m) => m !== week);
  //   selected = next ? [week, next] : [week];
  // } else {
  //   selected = measured.slice(0, 2);
  // }

  barEl.replaceChildren();
  const titles = [];

  for (const m of selected) {
    const pct = m.pct;
    const usedPct = Math.min(100, Math.max(0, pct));
    const leftPct = Math.max(0, 100 - pct);
    const tone = meterTone(m.window);
    const row = el('div', 'account-meter-row');

    const head = el('div', 'account-meter-head');
    const usedSpan = el('span', 'account-meter-left ' + tone);
    const nameSpan = el('span', 'account-meter-name', esc(m.window.label) + ':');
    usedSpan.appendChild(nameSpan);
    usedSpan.appendChild(el('strong', null, ' ' + usedPct + '%'));
    usedSpan.appendChild(document.createTextNode(' used'));

    const reached = pct >= 100 ? ' · limit reached' : '';
    let resetInfo = '';
    if (m.window.resetsAt) {
      const resetMs = Number(m.window.resetsAt);
      if (resetMs < now) {
        resetInfo = ' · Reset passed';
      } else {
        const d = new Date(resetMs);
        const isToday = d.toDateString() === new Date(now).toDateString();
        const timeStr = isToday
          ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
          : d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        resetInfo = ' · Resets ' + timeStr;
      }
    }

    const rightSpan = el('span', 'account-meter-used', leftPct + '% left' + reached + resetInfo);
    head.appendChild(usedSpan);
    head.appendChild(rightSpan);

    const bar = el('div', ('bar quota-bar ' + tone).trim());
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuenow', String(usedPct));
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-label', m.window.label + ': ' + usedPct + '% used');
    const fill = el('i');
    fill.style.width = usedPct + '%';
    bar.appendChild(fill);

    row.appendChild(head);
    row.appendChild(bar);
    barEl.appendChild(row);

    titles.push(m.window.label + ': ' + usedPct + '% used (' + leftPct + '% left' + reached + resetInfo + ')');
  }

  barEl.title = titles.join(' · ');
  barEl.style.display = 'block';
}

function quotaProblemLabel(code) {
  return ({
    auth: 'was skipped: the sign-in needs a refresh (run this account once, or Sign in again)',
    'rate-limited': 'was rate-limited',
    unavailable: 'was unavailable',
    'no-credentials': 'had no readable usage credential',
    'no-usage-data': 'found no newer usage sample',
  })[code] || 'failed';
}

function quotaSourceRow(q, onRefresh = null) {
  const observedAt = Number(q.observedAt) || null;
  const sampledAt = Number(q.sampledAt) || null;
  const cached = q.cached === true;
  const refreshError = q.refreshError || null;
  const fallbackReason = q.fallbackReason || null;
  // Each vendor names its own endpoint, so the row says who was asked rather than
  // assuming the reading came from the one provider that had an endpoint first.
  const endpoint = q.vendor ? `${q.vendor} usage` : 'AI service usage';
  let kind = 'Current';
  let detail = 'Usage source not identified';
  let warn = false;

  if (q.source === 'token') {
    if (refreshError) {
      kind = 'Last known';
      detail = `${endpoint} · checked ${fmtAccountTime(observedAt)} · refresh ${quotaProblemLabel(refreshError)}`;
      warn = true;
    } else if (cached) {
      kind = 'Cached';
      detail = `${endpoint} · checked ${fmtAccountTime(observedAt)}`;
    } else {
      kind = 'Live';
      detail = `${endpoint} · checked ${observedAt ? fmtAccountTime(observedAt) : 'just now'}`;
    }
  } else if (q.source === 'desktop') {
    if (refreshError) kind = 'Last known snapshot';
    else if (q.stale) kind = 'Stale snapshot';
    else if (fallbackReason) kind = 'Snapshot fallback';
    else if (cached) kind = 'Cached snapshot';
    else kind = 'Snapshot';
    detail = `Claude Desktop · sampled ${fmtAccountTime(sampledAt)}`;
    if (q.stale) detail += ' · open Claude Desktop to refresh';
    if (cached && observedAt) detail += ` · checked ${fmtAccountTime(observedAt)}`;
    if (fallbackReason) detail += ` · live check ${quotaProblemLabel(fallbackReason)}`;
    if (refreshError) detail += ` · refresh ${quotaProblemLabel(refreshError)}`;
    warn = Boolean(q.stale || fallbackReason || refreshError);
  } else if (q.source === 'session-log') {
    if (refreshError) kind = 'Last known snapshot';
    else if (q.stale) kind = 'Stale snapshot';
    else if (fallbackReason) kind = 'Snapshot fallback';
    else if (cached) kind = 'Cached snapshot';
    else kind = 'Snapshot';
    detail = `Last run of this account · sampled ${fmtAccountTime(sampledAt)}`;
    // A snapshot only moves when the tool itself runs, so say that outright rather
    // than leaving "stale" as a fact with no remedy attached to it.
    if (q.stale || fallbackReason || refreshError) detail += ' · run Codex once to refresh';
    if (cached && observedAt) detail += ` · checked ${fmtAccountTime(observedAt)}`;
    if (fallbackReason) detail += ` · live check ${quotaProblemLabel(fallbackReason)}`;
    if (refreshError) detail += ` · refresh ${quotaProblemLabel(refreshError)}`;
    warn = Boolean(q.stale || fallbackReason || refreshError);
  } else if (cached) {
    kind = 'Cached';
    detail = `Checked ${fmtAccountTime(observedAt)}`;
  }
  if (q.plan) detail += ` · ${q.plan} plan`;

  const source = el('div', 'quota-source' + (warn ? ' warn' : ''));
  source.appendChild(el('strong', null, esc(kind)));
  source.appendChild(document.createTextNode(detail));
  // Offered only where the number on show might not be current. A live reading that
  // just arrived needs no button, and one there would imply the figures are in doubt.
  if (onRefresh && (warn || q.source !== 'token')) {
    const again = el('button', 'btn', 'Check again');
    again.type = 'button';
    again.title = 'Ask the AI service for a fresh reading now';
    again.addEventListener('click', onRefresh);
    source.appendChild(again);
  }
  return source;
}

/**
 * Draw one reading. `now` is a parameter rather than a call inside, because whether a
 * window has already turned over is a judgement about the moment of drawing, and the
 * only way to test that judgement is to be able to state the moment.
 */
function renderUsageWindows(host, summary, q, onRefresh = null, now = Date.now()) {
  const windows = Array.isArray(q.windows) ? q.windows : [];
  if (!windows.length) {
    showUsageState(host, summary, {
      title: 'Usage format unavailable',
      detail: 'The AI service returned no usage limits Switchboard recognizes. This is unknown, not 0% used.',
      tone: 'warn',
    });
    return false;
  }

  const measured = windows
    .filter((w) => w.usedPercent != null && Number.isFinite(Number(w.usedPercent)))
    .map((w) => ({ window: w, pct: Number(w.usedPercent) }));
  // A window whose turnover has passed describes usage that has since reset, so it may
  // not headline the card. Its own row still shows the figure and says it may be stale;
  // only the headline, which reads as "where this account stands now", leaves it out.
  const running = measured.filter((m) => !(m.window.resetsAt && Number(m.window.resetsAt) < now));
  const highest = running.sort((a, b) => b.pct - a.pct)[0];
  // The strip under the card's head already shows its meters (stripMeters), so the Usage
  // area neither headlines one of them again nor lists them again below.
  const inStrip = new Set(stripMeters(windows).map((m) => m.window));
  if (highest && inStrip.size) {
    setUsageSummary(summary, '');
  } else if (highest) {
    const reached = highest.pct >= 100 ? ' · limit reached' : '';
    setUsageSummary(
      summary,
      `${highest.window.label}: ${highest.pct}% used${reached}`,
      ['warn', 'bad'].includes(meterTone(highest.window)) ? meterTone(highest.window) : '',
    );
  } else if (measured.length) {
    setUsageSummary(summary, 'Reset since this reading', 'warn');
  } else {
    setUsageSummary(summary, 'No percentage reported');
  }

  const grid = el('div', 'usage-grid');
  for (const w of windows) {
    if (inStrip.has(w)) continue;
    const metric = el('div', 'usage-metric');
    const pct = Number(w.usedPercent);
    const hasPercent = w.usedPercent != null && Number.isFinite(pct);
    const head = el('div', 'quota-head');
    head.appendChild(el('span', null, esc(w.label)));

    if (hasPercent) {
      head.appendChild(el('strong', null, `${pct}% used`));
      metric.appendChild(head);
      if (w.valueLabel) metric.appendChild(el('div', 'quota-detail', esc(w.valueLabel)));
    } else {
      metric.appendChild(head);
      const value = el('div', 'quota-value');
      value.appendChild(el('strong', null, esc(w.valueLabel ?? 'Not reported')));
      if (!w.valueLabel || w.valueLabel !== 'Not enabled') {
        value.appendChild(el('div', 'quota-value-note', 'No percentage reported, not 0% used'));
      }
      metric.appendChild(value);
    }

    if (w.resetsAt) {
      const resetPassed = Number(w.resetsAt) < now;
      const reset = el('div', 'quota-reset' + (resetPassed ? ' past' : ''));
      reset.textContent = `${resetPassed ? 'Reset time passed' : 'Resets'} ${fmtAccountTime(w.resetsAt)}${resetPassed ? ' · reading may be stale' : ''}`;
      metric.appendChild(reset);
    }
    grid.appendChild(metric);
  }
  host.replaceChildren(...(grid.children.length ? [grid] : []), quotaSourceRow(q, onRefresh));
  host.setAttribute('aria-busy', 'false');
  return true;
}

/**
 * Every entry on this page is the same card: who it is, what its usage is, and what
 * its sign-in is. A tool that cannot report usage says so inside the usage area
 * rather than getting a card shape of its own, so the page reads as one system.
 */
/** The chevron every fold uses: Details, a card's own fold and a long note's fold. */
const CARD_CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

// function cardShell({ titleId, title, badge = null, person = null, wrapPerson = false, folder = null, actions = [], accent = false, handle = false, compact = null, color = null, onColor = null, details = false, titleExtra = null, lines = null }) {
function cardShell({ titleId, title, badge = null, person = null, wrapPerson = false, folder = null, actions = [], accent = false, handle = false, compact = null, color = null, onColor = null, keepDotSpace = false, details = false, titleExtra = null, lines = null }) {
  const shade = safeColor(color);
  const card = el('article', 'acct account-card' + (accent ? ' is-default' : '') + (shade ? ' has-color' : ''));
  if (shade) card.style.setProperty('--acct-color', shade);
  card.setAttribute('aria-labelledby', titleId);
  let isCompact = false;
  const storage = typeof localStorage !== 'undefined' ? localStorage : null;
  // if (details) return detailsCardShell(card, { titleId, title, badge, person, folder, actions, color: shade, onColor, compact, titleExtra, lines, storage });
  if (details) return detailsCardShell(card, { titleId, title, badge, person, folder, actions, color: shade, onColor, keepDotSpace, compact, titleExtra, lines, storage });
  if (titleId && storage) {
    try {
      const saved = storage.getItem(`sb-card-compact:${titleId}`);
      if (saved === 'true') isCompact = true;
      else if (saved === 'false') isCompact = false;
      else if (compact !== null) isCompact = Boolean(compact);
    } catch {}
  } else if (compact !== null) {
    isCompact = Boolean(compact);
  }
  if (isCompact) card.classList.add('compact');
  const header = el('header', 'account-head');
  const identity = el('div', 'account-identity');
  const titleRow = el('div', 'account-title');
  const name = el('h3', 'account-name', esc(title));
  name.id = titleId;
  // const dot = accountDot(title, shade, onColor);
  const dot = accountDot(title, shade, onColor, keepDotSpace);
  if (dot) titleRow.appendChild(dot);
  titleRow.appendChild(name);
  if (badge) titleRow.appendChild(accountBadgeMark(badge));
  // Details and its chevron at the right end of the title row, as on every account card:
  // the one fold control (see the stylesheet), whose chevron turns when the card opens.
  const tog = el('button', 'account-head-toggle', 'Details' + CARD_CHEVRON);
  tog.type = 'button';
  tog.setAttribute('aria-label', `Details for ${title}`);
  tog.setAttribute('aria-expanded', isCompact ? 'false' : 'true');
  const toggleCompact = () => {
    const isNowCompact = card.classList.toggle('compact');
    tog.setAttribute('aria-expanded', isNowCompact ? 'false' : 'true');
    if (titleId && storage) {
      try { storage.setItem(`sb-card-compact:${titleId}`, isNowCompact ? 'true' : 'false'); } catch {}
    }
    const parentGrid = card.parentElement;
    if (parentGrid && typeof parentGrid.querySelectorAll === 'function' && parentGrid.classList && parentGrid.classList.contains('account-grid') && !parentGrid.classList.contains('one-column')) {
      for (const sib of parentGrid.querySelectorAll('.account-card')) {
        if (sib === card) continue;
        sib.classList.toggle('compact', isNowCompact);
        const sibTog = sib.querySelector('.account-head-toggle');
        if (sibTog) {
          sibTog.setAttribute('aria-expanded', isNowCompact ? 'false' : 'true');
        }
        const sibTitleId = sib.querySelector('.account-name')?.id;
        if (sibTitleId && storage) {
          try { storage.setItem(`sb-card-compact:${sibTitleId}`, isNowCompact ? 'true' : 'false'); } catch {}
        }
      }
    }
  };
  tog.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleCompact();
  });
  titleRow.appendChild(tog);
  identity.appendChild(titleRow);
  if (person) {
    // A sign-in or a path is cut to one line, with the whole of it in the hover text. An
    // explanation is wrapped instead, because the plan wants every one-line explanation
    // readable in full in the narrowest window, never in hover text alone.
    const personLine = el('div', 'account-person' + (wrapPerson ? ' wrap' : ''), esc(person));
    if (!wrapPerson) personLine.title = person;
    identity.appendChild(personLine);
  }
  if (folder) {
    const open = el('button', 'account-path', esc(folder));
    open.type = 'button';
    open.title = `Open folder: ${folder}`;
    open.setAttribute('aria-label', `Open ${title} folder: ${folder}`);
    open.addEventListener('click', () => sb.openPath(folder));
    identity.appendChild(open);
  }
  if (handle) header.appendChild(dragHandle());
  header.appendChild(identity);
  const actionRow = el('div', 'account-actions');
  for (const action of actions) actionRow.appendChild(action);
  header.appendChild(actionRow);
  header.addEventListener('click', (ev) => {
    if (ev.target.closest && ev.target.closest('button, a, input, select, .drag-handle')) return;
    toggleCompact();
  });
  card.appendChild(header);
  return { card, name };
}

/**
 * Whether a card on Accounts starts folded. A card that needs the person (core says so with
 * compact false) is always open; any other starts folded unless the cards were left open
 * last time (the saved state, the page's since every card folds together, is 'false').
 */
function cardStartsFolded(compact, saved) {
  if (compact === false) return false;
  return saved !== 'false';
}

/**
 * Fold or open one card and say so on its Details button. Given storage, it is remembered for
 * that card alone; cards on Accounts fold together and are remembered for the page instead
 * (setAllCardsFolded), so they pass none.
 */
function setCardFolded(card, button, folded, storage) {
  card.classList.toggle('compact', folded);
  if (button) button.setAttribute('aria-expanded', folded ? 'false' : 'true');
  const titleId = card.getAttribute('aria-labelledby');
  if (titleId && storage) {
    try { storage.setItem(`sb-card-compact:${titleId}`, folded ? 'true' : 'false'); } catch {}
  }
}

/**
 * Fold or open every card on the page `from` is on, all at once: what a click on any card's
 * Details (or its head) does, and what "Show details" at the top does. One card folding while
 * the others stayed open lost the way to fold them all from a card (asked back 2026-12-19). The
 * choice is the page's, remembered as sb-compact-cards, so the next drawing draws every card
 * the same way, and the button at the top is reworded to say what its next click does. Outside
 * a page (a card not drawn yet) only that card changes.
 */
function setAllCardsFolded(from, folded, storage) {
  const page = from.closest ? from.closest('.panel') : null;
  const cards = page ? page.querySelectorAll('.account-card') : [from];
  for (const c of cards) setCardFolded(c, c.querySelector('.details-btn'), folded, null);
  if (storage) {
    try { storage.setItem('sb-compact-cards', folded ? 'true' : 'false'); } catch {}
  }
  const all = page ? page.querySelector('.cards-fold-all') : null;
  if (all) {
    all.textContent = folded ? 'Show details' : 'Hide details';
    all.dataset.folded = folded ? 'true' : 'false';
  }
}

/**
 * The card head on Accounts: the name and its buttons share one row, ending in "..." and
 * "Details" with an arrow; the lines under it say who it is and what state it is in. The
 * word Details replaced a small triangle after the name that few people found. It folds or
 * opens every card on the page with its own (setAllCardsFolded), and each card starts as the
 * page was left (sb-compact-cards) unless it needs the person. See cardShell for the parts
 * this shares with every other card.
 */
// function detailsCardShell(card, { titleId, title, badge, person, folder, actions, color, onColor, compact, titleExtra, lines, storage }) {
function detailsCardShell(card, { titleId, title, badge, person, folder, actions, color, onColor, keepDotSpace = false, compact, titleExtra, lines, storage }) {
  let saved = null;
  // if (titleId && storage) {
  //   try { saved = storage.getItem(`sb-card-compact:${titleId}`); } catch {}
  // }
  if (storage) {
    try { saved = storage.getItem('sb-compact-cards'); } catch {}
  }
  const folded = cardStartsFolded(compact, saved);
  if (folded) card.classList.add('compact');
  const header = el('header', 'account-head stacked');
  const row = el('div', 'head-row');
  const titleRow = el('div', 'account-title');
  const name = el('h3', 'account-name', esc(title));
  name.id = titleId;
  // const dot = accountDot(title, color, onColor);
  const dot = accountDot(title, color, onColor, keepDotSpace);
  if (dot) titleRow.appendChild(dot);
  titleRow.appendChild(name);
  if (badge) titleRow.appendChild(accountBadgeMark(badge));
  if (titleExtra) titleRow.appendChild(titleExtra);
  row.appendChild(titleRow);
  const actionRow = el('div', 'account-actions');
  for (const action of actions) actionRow.appendChild(action);
  const more = el('button', 'details-btn', 'Details' + CARD_CHEVRON);
  more.type = 'button';
  more.setAttribute('aria-label', `Details for ${title}`);
  more.setAttribute('aria-expanded', folded ? 'false' : 'true');
  // const toggle = () => setCardFolded(card, more, !card.classList.contains('compact'), storage);
  // const toggle = () => setAllCardsFolded(card, !card.classList.contains('compact'), storage);
  // The cards above this one grow or shrink with it, so the page is scrolled by as much as
  // this card moved: it stays where it was clicked, not pushed off the bottom of the window.
  const toggle = () => {
    const scroller = card.closest ? card.closest('.page') : null;
    const before = scroller ? card.getBoundingClientRect().top : 0;
    setAllCardsFolded(card, !card.classList.contains('compact'), storage);
    if (scroller) scroller.scrollTop += card.getBoundingClientRect().top - before;
  };
  more.addEventListener('click', (ev) => {
    ev.stopPropagation();
    toggle();
  });
  actionRow.appendChild(more);
  row.appendChild(actionRow);
  header.appendChild(row);
  for (const line of lines ?? (person ? [el('div', 'head-line', `<div class="account-person">${esc(person)}</div>`)] : [])) header.appendChild(line);
  if (folder) {
    const open = el('button', 'account-path', esc(folder));
    open.type = 'button';
    open.title = `Open folder: ${folder}`;
    open.setAttribute('aria-label', `Open ${title} folder: ${folder}`);
    open.addEventListener('click', () => sb.openPath(folder));
    header.appendChild(open);
  }
  header.addEventListener('click', (ev) => {
    if (ev.target.closest && ev.target.closest('button, a, input, select, .menu')) return;
    toggle();
  });
  card.appendChild(header);
  return { card, name };
}

/** A hex color the page may put in a style, or null. accounts.json can be edited by hand. */
function safeColor(value) {
  return /^#[0-9a-f]{6}$/i.test(String(value ?? '')) ? String(value).toLowerCase() : null;
}

/**
 * A small round swatch as markup, for places that build their content as a string. With
 * keepSpace an account with no color still takes the swatch's width, so a list where only
 * some accounts are colored keeps every name in one column.
 */
function colorDot(color, keepSpace = false) {
  const shade = safeColor(color);
  if (shade) return `<i class="color-dot" style="background:${shade}"></i>`;
  return keepSpace ? '<i class="color-dot" style="visibility:hidden"></i>' : '';
}

/**
 * The square before an account's name: its color, drawn once. It is a button wherever the
 * color can be changed. An account with no color shows no mark. It keeps the square's empty
 * space only when another account in the same list has a color (`keepSpace`), so the names
 * of a tool's accounts line up with each other then, and otherwise start flush with the
 * lines under them, as the Desktop apps menus do (withDots). A card that is not an
 * account's (no way to choose a color) keeps no space.
 */
function accountDot(title, color, onColor, keepSpace = false) {
  // No colour, no mark: an empty outline after the name read as an unticked tick box. The
  // colour is chosen from the card's "..." menu (Color), which every account has.
  // if (!color && !onColor) return null;
  if (!color) {
    // if (!onColor) return null;
    if (!onColor || !keepSpace) return null;
    const space = el('span', 'account-dot no-color');
    space.setAttribute('aria-hidden', 'true');
    return space;
  }
  const dot = el(onColor ? 'button' : 'span', 'account-dot');
  dot.style.setProperty('--acct-color', color);
  if (onColor) {
    dot.type = 'button';
    dot.title = `Shown in ${color}. Click to change it`;
    dot.setAttribute('aria-label', `Color for ${title}`);
    dot.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onColor(dot);
    });
  }
  return dot;
}

const COLOR_CHOICES = ['#2563eb', '#0ea5e9', '#16a34a', '#eab308', '#f97316', '#dc2626', '#db2777', '#9333ea'];

/**
 * The chooser that opens from an account's dot: a row of ready colors, a hex box for an
 * exact match with another app, the system color dialog for anything else, and a way to
 * take the color off again. It hangs off the page rather than the card, because a card
 * clips anything that spills past its rounded corners.
 */
function openColorPicker(anchor, account, { t3Color = null, onSaved = null } = {}) {
  closeColorPicker();
  const current = safeColor(account.color);
  const picker = el('div', 'color-picker');
  picker.setAttribute('role', 'dialog');
  picker.setAttribute('aria-label', `Color for ${account.label}`);
  const save = async (value) => {
    closeColorPicker();
    try {
      await sb.setColor(account.id, value);
      if (onSaved) onSaved();
    } catch (e) {
      toast('Could not set the color: ' + (e.message || e), 'bad');
    }
  };
  const swatches = el('div', 'color-swatches');
  for (const choice of COLOR_CHOICES) {
    const b = el('button', choice === current ? 'on' : '');
    b.type = 'button';
    b.style.background = choice;
    b.title = choice;
    b.setAttribute('aria-label', choice);
    b.addEventListener('click', () => save(choice));
    swatches.appendChild(b);
  }
  picker.appendChild(swatches);
  const hexRow = el('div', 'color-hex');
  const hex = el('input');
  hex.type = 'text';
  hex.value = current ?? '';
  hex.placeholder = '#2563eb';
  hex.setAttribute('aria-label', 'Hex color, then Enter');
  hex.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return;
    // Checked here as well as in core, so a typo keeps the chooser open to fix it.
    if (/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex.value.trim())) save(hex.value.trim());
    else toast('Type a hex color such as #2563eb.');
  });
  const wheel = el('input');
  wheel.type = 'color';
  wheel.value = current ?? COLOR_CHOICES[0];
  wheel.title = 'More colors';
  wheel.setAttribute('aria-label', 'More colors');
  wheel.addEventListener('change', () => save(wheel.value));
  hexRow.append(hex, wheel);
  picker.appendChild(hexRow);
  const foot = el('div', 'color-foot');
  foot.appendChild(cardButton('Clear color', () => save(null), { link: true, disabled: !current }));
  const t3 = safeColor(t3Color);
  if (t3 && t3 !== current) {
    foot.appendChild(cardButton("Use T3's color", () => save(t3), { link: true, title: `T3 Code shows this account in ${t3}` }));
  }
  picker.appendChild(foot);
  picker.addEventListener('click', (ev) => ev.stopPropagation());
  document.body.appendChild(picker);
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.left - 10, window.innerWidth - picker.offsetWidth - 8));
  const below = r.bottom + 6;
  const top = below + picker.offsetHeight > window.innerHeight - 8 ? Math.max(8, r.top - picker.offsetHeight - 6) : below;
  picker.style.left = `${left}px`;
  picker.style.top = `${top}px`;
  hex.focus();
}
function closeColorPicker() {
  for (const p of document.querySelectorAll('.color-picker')) p.remove();
}
document.addEventListener('click', closeColorPicker);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeColorPicker(); });

// What T3 Code colors each account, from the last state read; see openColorPicker.
let t3Colors = {};

function cardButton(label, onClick, { primary = false, ghost = false, link = false, danger = false, title = null, disabled = false } = {}) {
  // const button = el('button', 'btn' + (primary ? ' primary' : '') + (ghost ? ' ghost' : '') + (link ? ' link' : '') + (danger ? ' danger' : ''), esc(label));
  // A link-like action is the one link look every other link in the window has (.linkbtn).
  const button = el('button', link ? 'linkbtn' : 'btn' + (primary ? ' primary' : '') + (ghost ? ' ghost' : '') + (danger ? ' danger' : ''), esc(label));
  button.type = 'button';
  // A disabled button keeps its title, so hovering it still says why it cannot be used.
  // The handler is left off rather than trusting the browser to swallow the click, so
  // the action cannot run even if something else on the page triggers the button.
  if (title) button.title = title;
  if (disabled) button.disabled = true;
  else button.addEventListener('click', onClick);
  return button;
}

/**
 * One labelled block inside a card. A card is a header plus as many of these as the
 * thing it describes actually has, which is what lets an account, a lane and a settings
 * panel share a shape without any of them inventing sections they cannot fill.
 */
function cardArea(card, title, cls = '') {
  const area = el('section', 'account-area' + (cls ? ` ${cls}` : ''));
  const head = el('div', 'area-head');
  head.appendChild(el('h4', 'area-title', esc(title)));
  area.appendChild(head);
  card.appendChild(area);
  return { area, head };
}

/**
 * The four states, used the same way on every page and in the Usage Monitor: green OK, amber
 * Needs you, red Not working, grey Off. Core and older page code name tones in a few other
 * ways (good, hot, err, failed, info, unknown); each one lands on one of the four, and a
 * name nobody knows is grey rather than a colour it was never meant to have.
 */
const STATUS_TONES = { ok: 'ok', good: 'ok', warn: 'warn', bad: 'bad', err: 'bad', hot: 'bad', failed: 'bad', off: 'off', info: 'off', unknown: 'off' };
function statusTone(tone) {
  return Object.prototype.hasOwnProperty.call(STATUS_TONES, tone) ? STATUS_TONES[tone] : 'off';
}

/**
 * The one status mark every page uses: always a colour with words, never a colour alone.
 * The plain look is a round dot and the words; `badge` is the rounded pill beside a name,
 * as the Usage Monitor draws it. An account's own colour is a square (colorDot,
 * accountDot), so it cannot be read as one of these.
 */
function statusMark(tone, text, { badge = false } = {}) {
  const t = statusTone(tone);
  if (badge) return el('span', `badge default-badge ${t}`, esc(text));
  const mark = el('span', `state ${t}`);
  mark.appendChild(el('i'));
  mark.appendChild(document.createTextNode(text));
  return mark;
}

/**
 * The pill beside an account's name. NEW TERMINALS is a label, drawn in the accent; a limit
 * is a state, amber while nearly reached and red once reached, as in the Usage Monitor.
 */
// const ACCOUNT_BADGE_TONES = { 'LIMIT REACHED': 'bad', 'NEARLY AT LIMIT': 'warn' };
// function accountBadgeMark(text) {
//   const tone = ACCOUNT_BADGE_TONES[text];
//   return tone ? statusMark(tone, text, { badge: true }) : el('span', 'badge default-badge', esc(text));
// }
// The words and the colour both come from core (core/state-tones.js accountBadge, the same
// badge the Usage Monitor draws). A badge with no tone, or plain words (FOUND), is a label.
function accountBadgeMark(badge) {
  const text = typeof badge === 'string' ? badge : String(badge?.text ?? '');
  const tone = typeof badge === 'object' && badge ? badge.tone : null;
  return tone ? statusMark(tone, text, { badge: true }) : el('span', 'badge default-badge', esc(text));
}

/**
 * A table that fits the window. `columns` names each column's head and, for the cells that
 * are not plain details, its part: `lead` (the name), `state` and `actions`. Wide, it is an
 * ordinary table; below about 700 px of room the stylesheet stacks each row, and fitRow has
 * given every detail cell the short label from its head to show above it.
 */
function fitTable(cls, columns) {
  const table = el('table', cls);
  const head = el('thead');
  const headRow = el('tr');
  for (const c of columns) headRow.appendChild(el('th', '', esc(c.head ?? '')));
  head.appendChild(headRow);
  table.appendChild(head);
  const body = el('tbody');
  table.appendChild(body);
  return { table, body };
}

/** One row of a fitTable: each cell takes its column's part, or its head as its label. */
function fitRow(columns, cells, cls = '') {
  const row = el('tr', cls);
  cells.forEach((cell, i) => {
    const c = columns[i] ?? {};
    if (c.part) cell.classList.add(`cell-${c.part}`);
    else if (c.head) cell.setAttribute('data-label', c.head);
    row.appendChild(cell);
  });
  return row;
}

/**
 * A text box or list with a short label above it. The label is what the box is for; the
 * box itself holds only a short example, because a long hint inside it was cut off at the
 * window's real size.
 */
function fieldBox(label, control, { cls = '', flex = '' } = {}) {
  const field = el('label', 'field' + (cls ? ` ${cls}` : ''));
  if (flex) field.style.flex = flex;
  field.appendChild(el('span', 'field-label', esc(label)));
  field.appendChild(control);
  return field;
}

// The room a list needs beside its words: its padding on both sides, its arrow and its edge.
const LIST_ROOM_PX = 44;

/**
 * A list is never narrower than its longest choice. The list's box (the list itself, or the
 * labelled field it sits in) gets that choice's length as its flex basis, in `ch` (a little
 * wider than an average letter, so the estimate errs on the side of room), plus the list's
 * own padding and arrow. In a row that wraps, the list then takes a line of its own when that
 * choice does not fit beside what comes before it, rather than showing it cut under its arrow.
 * Every list in a row the window shares out goes through this one rule.
 */
/**
 * A sentence, escaped, with every command a person could type set in code type (code.cmd),
 * so a command is drawn one way wherever the window names it: in a lending step, on the
 * Switching list, on Local models and on Health. A command in brackets after the window's
 * own words is found by its brackets; the others are named here, longest first.
 */
function commandHtml(text) {
  const commands = /\((switchboard [^()]+)\)|~\/\.local\/bin\/switchboard-lease|switchboard t3 ollama fallback|switchboard t3 ollama|switchboard t3 setup --ollama-only|switchboard run\b/g;
  return esc(text).replace(commands, (m, inBrackets) => (inBrackets ? `(<code class="cmd">${inBrackets}</code>)` : `<code class="cmd">${m}</code>`));
}

function fitsChoices(select, box = select) {
  const longest = Math.max(0, ...Array.from(select.options ?? select.children ?? [], (o) => String(o.text ?? o.textContent ?? '').length));
  box.style.flex = `1 1 calc(${longest}ch + ${LIST_ROOM_PX}px)`;
  return box;
}

/**
 * What the main process said when a call failed, in its own words. Electron puts "Error
 * invoking remote method 'sb:x': Error: " in front of every message a handler throws, which
 * buried the one sentence that says what to do.
 */
function ipcErrorText(e) {
  return String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

/**
 * A Sign in that could not open. It stays on screen, because what it says is a step to take
 * first (install the tool, or put it on PATH), and a toast faded before it could be read.
 */
function signInFailed(e) {
  actionNote(`Could not open sign-in. ${ipcErrorText(e)}`);
}

/**
 * A message that carries something to act on: a command to type, text that could not be
 * put on the clipboard, a next step only the person can take. It shows under the tab strip
 * and the status sentence, outside the part that scrolls, so it is in view wherever the
 * person was on the page, and stays until Dismiss, where a toast would vanish after
 * a few seconds. A command sits on its own line, selectable, with Copy beside it. `button`
 * ({ label, run }) is a step Switchboard can take for the person, such as signing in the
 * account just added; pressing it takes the step and closes the message. The same message
 * again replaces the first rather than stacking a copy under it.
 */
function actionNote(text, { command = '', button = null } = {}) {
  const box = $('#notices');
  if (!box) return null;
  const key = `${text}\n${command}`;
  for (const old of [...box.children]) if (old.dataset.key === key) old.remove();
  const note = el('div', 'notice');
  note.dataset.key = key;
  note.setAttribute('role', 'status');
  const words = el('div', 'notice-text', esc(text));
  if (command) words.appendChild(el('code', '', esc(command)));
  note.appendChild(words);
  const actions = el('div', 'notice-actions');
  if (button && button.label && typeof button.run === 'function') {
    actions.appendChild(cardButton(button.label, () => { note.remove(); button.run(); }, { primary: true }));
  }
  if (command) actions.appendChild(cardButton('Copy', () => copyNoteText(command)));
  actions.appendChild(cardButton('Dismiss', () => note.remove()));
  note.appendChild(actions);
  box.appendChild(note);
  return note;
}

/**
 * Shows a failure the main process marked as a next step (core/command-text.js, an answer
 * with `ok: false` and the window's words in `error`, and any command apart in `command`) in
 * a message that stays until Dismiss. Returns whether it was one; anything else is left to
 * the caller.
 */
function failureNote(r) {
  if (!r || r.ok !== false || typeof r.error !== 'string' || !r.error) return false;
  actionNote(r.error, { command: typeof r.command === 'string' ? r.command : '' });
  return true;
}

// What a sync could not write, in its own words: one name and many, and where each failed
// target says its place. Rules targets name their file, skill copies their folder.
const RULES_FILES = { one: 'rules file', many: 'rules files', where: (t) => t.file };
const SKILL_COPIES = { one: 'skill copy', many: 'skill copies', where: (t) => t.path };

/**
 * What a sync's answer (or an answer that carries one, as Restore's does) says went wrong,
 * or null when nothing did: the error that stopped it, else the targets it could not write.
 * The words and the toast's tone are decided from this one answer, so a failure is never
 * drawn with the green edge of something done.
 */
function syncFailure(r, words) {
  if (r && typeof r.error === 'string' && r.error) return r.error;
  const failed = r && Array.isArray(r.targets) ? r.targets.filter((t) => t && t.action === 'failed') : [];
  if (!failed.length) return null;
  return 'Could not write ' + failed.length + ' ' + (failed.length === 1 ? words.one : words.many) + ': ' + failed.map(words.where).join(', ');
}

/** Copy from a message under the tabs. On failure the line stays there to copy by hand. */
async function copyNoteText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied.', 'ok');
  } catch {
    toast('Could not copy it. Select the line in the message and copy it by hand.', 'bad');
  }
}

/** A block that is only explanatory text: nothing to measure, nothing to press. */
function cardNote(card, title, html) {
  // A long note folds under its own title, so the card opens on what it is for.
  if (String(html ?? '').length > NOTE_FOLD_AT) {
    const area = el('section', 'account-area note-area');
    area.appendChild(noteFold(html, { title, cls: 'card-note', textCls: 'qnote' }));
    card.appendChild(area);
    return area;
  }
  const { area } = cardArea(card, title, 'note-area');
  area.appendChild(el('div', 'qnote', html));
  return area;
}

/**
 * Explanations longer than about two lines at the window's width fold under a short line
 * that opens them, so a page starts with what it is for and the long words are one click
 * away. A short one stays in plain sight, as the plan wants for one-line explanations.
 */
const NOTE_FOLD_AT = 170;

/**
 * One explanation through the rule above: a plain line when it is short, otherwise a fold
 * drawn like Details (a word and a chevron). `html` is already safe to draw.
 */
function noteFold(html, { title = 'How this works', cls = 'panelnote', textCls = 'note-fold-text' } = {}) {
  if (String(html ?? '').length <= NOTE_FOLD_AT) return el('p', cls, html);
  const box = el('details', 'note-fold ' + cls);
  box.appendChild(el('summary', 'note-fold-head', esc(title) + CARD_CHEVRON));
  box.appendChild(el('div', textCls, html));
  return box;
}

/**
 * The one way the pages that moved their explanation draw it (Accounts, Command-line tools,
 * Local models' server section, Rules, MCP servers and the Switching list; other sections keep
 * theirs above): whole and in plain sight (each
 * is a one line the words reference promises, so it never folds), but under the section's
 * content, at its end, before the next heading or the row of what is not set up yet. Above
 * the content it pushed the first card or row a third of the way down the window, under the
 * status sentence, the purpose line and the sub-page buttons. `html` is already safe to draw.
 */
function noteUnderContent(html) {
  return el('p', 'panelnote under-content', html);
}

/**
 * The one way the window says a list is empty: grey words that say what the list is for,
 * no mark and no box, and at most one button after them. `html` is already safe to draw.
 */
function emptyState(html, button = null) {
  const box = el('div', 'empty-state');
  box.appendChild(el('span', null, html));
  if (button) box.appendChild(button);
  return box;
}

/** The usage half of a card. The caller fills the content in, live or static. */
function cardUsage(card) {
  const { area, head } = cardArea(card, 'Usage', 'usage-area');
  const summary = el('span', 'usage-summary', 'Checking&hellip;');
  head.appendChild(summary);
  const content = el('div', 'usage-content');
  content.setAttribute('role', 'status');
  content.setAttribute('aria-live', 'polite');
  content.tabIndex = -1;
  area.appendChild(content);
  return { summary, content };
}

/** The sign-in half of a card. The buttons are the caller's own nodes, so it keeps them. */
function cardSignIn(card, { signedIn, detail, level = 'ok', note = null, button = null, buttons = null, signInTone = null }) {
  const unknown = signedIn == null;
  const needsSignIn = signedIn === false || level === 'warn';
  // const tone = needsSignIn ? ' warn' : unknown ? ' unknown' : '';
  // A card that brings core's tone for its sign-in (a tool whose accounts Switchboard does not
  // switch, core/state-tones.js otherToolSignIn) is drawn in that tone: grey when it is not
  // signed in, because nothing counts it as needing the person.
  const given = signInTone == null ? null : statusTone(signInTone);
  const tone = given !== null ? (given === 'ok' ? '' : ` ${given}`) : needsSignIn ? ' warn' : unknown ? ' unknown' : '';
  const { area } = cardArea(card, 'Sign-in', 'signin-area' + tone);
  const status = el('div', 'signin-status' + tone);
  // The dot and the sentence travel together. A sentence long enough to wrap (a refused
  // renewal names the time and the likely cause) would otherwise be bumped to the next line
  // whole, leaving the dot stranded on a line of its own.
  const headline = el('div', 'signin-headline');
  const dot = el('span', 'status-dot');
  dot.setAttribute('aria-hidden', 'true');
  headline.appendChild(dot);
  headline.appendChild(el('strong', null, esc(detail)));
  status.appendChild(headline);
  if (note) status.appendChild(el('span', 'signin-verified', esc(note)));
  const row = (buttons ?? [button]).filter(Boolean);
  if (row.length) {
    const actions = el('div', 'signin-actions');
    for (const item of row) actions.appendChild(item);
    status.appendChild(actions);
  }
  area.appendChild(status);
  return area;
}

/** A card that stands alone still sits in the grid, so its width matches every other. */
function oneColumn(card) {
  const grid = el('div', 'account-grid one-column');
  grid.appendChild(card);
  return grid;
}

/** A titled group of cards, with the one-line summary that belongs to the group. */
function toolSection(id, title, summary, { headed = true } = {}) {
  const section = el('section', 'provider-section');
  const titleId = `provider-${id}`;
  // A section that holds one card of the same name draws no heading of its own: "ALERTS"
  // over a card called Alerts said the name twice. Its line stays, as a plain line.
  if (!headed) {
    section.setAttribute('aria-label', title);
    if (summary) section.appendChild(el('p', 'panelnote', esc(summary)));
    return section;
  }
  section.setAttribute('aria-labelledby', titleId);
  const head = el('div', 'provider-head');
  const heading = el('h2', 'grouphead', esc(title));
  heading.id = titleId;
  head.appendChild(heading);
  const summaryLine = el('div', 'provider-summary');
  summaryLine.textContent = summary ?? '';
  head.appendChild(summaryLine);
  section.appendChild(head);
  return section;
}
