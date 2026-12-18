function watchApp(a, btn, expectInstalled) {
  let ticks = 0;
  if (btn) btn.textContent = expectInstalled ? 'Waiting for install…' : 'Waiting for removal…';
  const timer = setInterval(async () => {
    ticks += 1;
    let apps;
    try { apps = await sb.apps(); } catch { return; }
    const now = apps.find((x) => x.id === a.id);
    if (now && now.installed === expectInstalled) {
      clearInterval(timer);
      toast(expectInstalled ? `${a.name} installed.` : `${a.name} removed.`, 'ok');
      renderApps();
      return;
    }
    if (ticks >= 50) { // ~5 minutes
      clearInterval(timer);
      actionNote(`Still not seeing ${a.name} ${expectInstalled ? 'appear' : 'go away'}. Check the terminal output.`);
      renderApps();
    }
  }, 6000);
}

async function openPicker() {
  const overlay = $('#picker');
  const list = $('#picker-list');
  const filter = $('#picker-filter');
  overlay.style.display = 'block';
  list.innerHTML = '<div class="empty">Loading Start menu entries&hellip;</div>';
  const entries = await sb.startAppsList();
  const render = () => {
    const q = filter.value.toLowerCase();
    list.innerHTML = '';
    for (const e of entries.filter((x) => x.name.toLowerCase().includes(q))) {
      const item = el('div', 'hc', `<div class="hm">${esc(e.name)}</div>`);
      item.style.cursor = 'pointer';
      item.addEventListener('click', async () => {
        await sb.addCustomApp({ label: e.name, appId: e.appId });
        overlay.style.display = 'none';
        renderApps();
      });
      list.appendChild(item);
    }
  };
  filter.value = '';
  filter.oninput = render;
  render();
  filter.focus();
  $('#picker-close').onclick = () => { overlay.style.display = 'none'; };
}

/**
 * Secondary actions for a row. Given the row's main button, the two become one
 * split control: the left half still does the main thing on a single click, and
 * the caret next to it opens the rest. Rows with no main action (an installed
 * provider, say) keep a "..." button in the same place. One menu open at a time;
 * an outside click or Escape closes it.
 */
function attachMenu(row, items, primary) {
  const menu = el('div', 'menu');
  // Once any entry is an account with a color, every entry keeps a swatch's width, so
  // the names stay in one column whether or not each has a color of its own.
  const withDots = items.some((item) => safeColor(item.color));
  for (const item of items) {
    // An optional second line carries the detail the label leaves out, a config folder
    // being the case that needs it.
    const body = item.sub ? `${esc(item.label)}<span>${esc(item.sub)}</span>` : esc(item.label);
    const cls = [item.danger ? 'danger' : '', withDots ? 'has-dot' : ''].filter(Boolean).join(' ');
    const b = el('button', cls, withDots ? `${colorDot(item.color, true)}<div>${body}</div>` : body);
    b.addEventListener('click', (ev) => { ev.stopPropagation(); closeMenus(); item.onClick(); });
    menu.appendChild(b);
  }
  const toggle = el('button', primary ? 'caret' : 'kebab', primary ? '&#9662;' : '&#8943;');
  toggle.title = 'More';
  toggle.setAttribute('aria-haspopup', 'true');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const wasOpen = menu.classList.contains('open');
    closeMenus();
    if (!wasOpen) {
      menu.classList.add('open');
      toggle.setAttribute('aria-expanded', 'true');
    }
  });
  if (primary) {
    const split = el('div', 'split');
    split.append(primary, toggle, menu);
    row.appendChild(split);
  } else {
    row.append(toggle, menu);
  }
}
function closeMenus() {
  for (const m of document.querySelectorAll('.menu.open')) {
    m.classList.remove('open');
    m.parentElement?.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
  }
}
document.addEventListener('click', closeMenus);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeMenus(); });

/** Poll a condition every 4s for ~5 minutes; onDone when true, onTimeout (optional) after the cap. */
function pollUntil(condition, onDone, onTimeout) {
  let ticks = 0;
  let busy = false;
  let finished = false;
  const timer = setInterval(async () => {
    if (busy || finished) return;
    busy = true;
    ticks += 1;
    let hit = false;
    try { hit = await condition(); } catch { /* try again next tick */ }
    if (hit) {
      finished = true;
      clearInterval(timer);
      onDone();
    } else if (ticks >= 75) {
      finished = true;
      clearInterval(timer);
      if (onTimeout) onTimeout();
    }
    busy = false;
  }, 4000);
}

/**
 * After opening an install/uninstall terminal, watch for the tool's state to
 * actually flip, and only then declare success. Five-minute cap with an honest
 * timeout message; the panel re-renders itself either way.
 */
function watchTool(t, btn, expectInstalled) {
  let ticks = 0;
  if (btn) btn.textContent = expectInstalled ? 'Waiting for install…' : 'Waiting for removal…';
  const timer = setInterval(async () => {
    ticks += 1;
    let d;
    try { d = await sb.detectOne(t.id); } catch { return; }
    if (d.installed === expectInstalled) {
      clearInterval(timer);
      toast(expectInstalled ? `${t.name} installed${d.version ? ` (${d.version})` : ''}.` : `${t.name} removed.`, 'ok');
      renderProviders();
      return;
    }
    if (ticks >= 75) { // ~5 minutes
      clearInterval(timer);
      actionNote(`Still not seeing ${t.name} ${expectInstalled ? 'appear' : 'go away'}. Check the terminal output; if it succeeded and added a new PATH entry, restart Switchboard to pick it up.`);
      renderProviders();
    }
  }, 4000);
}
