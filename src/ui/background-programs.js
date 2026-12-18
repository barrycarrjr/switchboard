/**
 * Background programs: bots and scripts with no window, watched by a piece of their
 * command line. They live on Health, Checks, because "is it still running" is a health
 * question; they were once a list on the desktop apps page. Draws into `host`, so adding,
 * renaming or removing one redraws only this list, not every health check.
 */
async function fillBackgroundPrograms(host) {
  let bridges = [];
  try { bridges = await sb.bridges(); } catch { /* drawn empty; the poll fills states in */ }
  const rows = [];
  if (!bridges.length) {
    rows.push(el('div', 'empty', 'None yet.'));
  }
  for (const b of bridges) {
    const row = el('div', 'prov');
    row.dataset.bridgeId = b.id;
    row.appendChild(el('div', 'pi', esc(b.label[0].toUpperCase())));
    row.lastChild.style.background = '#33404f';
    row.title = `Marked running while a process command line contains: ${b.match}`;
    row.appendChild(el('div', 'pm', `<b>${esc(b.label)}</b><span class="runstate">Checking&hellip;</span>`));
    attachMenu(row, [
      { label: 'Rename…', onClick: () => openRenameBridgeModal(b) },
      { label: 'Remove', danger: true, onClick: async () => { await sb.removeBridge(b.id); refreshBackgroundPrograms(); } },
    ]);
    rows.push(row);
  }
  const addBridge = el('button', 'addbtn', '+ Add a background program');
  addBridge.addEventListener('click', openBridgeModal);
  rows.push(addBridge);
  host.replaceChildren(...rows);
}

/** Redraw the background programs list, then ask straight away whether each is running. */
async function refreshBackgroundPrograms() {
  const host = document.querySelector('#tab-health .bg-programs');
  if (!host) return;
  await fillBackgroundPrograms(host);
  if ($('#tab-health').classList.contains('on')) watchRunning('health', renderSeqs['health'] || 0);
}

/** What a bridge row says for each answer the poll can give. Pure for tests. */
function bridgeStateView(running) {
  if (running === true) return { text: 'Running', cls: 'runstate' };
  if (running === false) return { text: 'Not running', cls: 'runstate off' };
  return { text: 'State unknown', cls: 'runstate off' };
}

/**
 * Keep the running dots honest while the panel is on screen. One timer at a time;
 * it stops itself as soon as another render begins or the person leaves the tab.
 * `key` is the panel being watched: the desktop apps, or Health, Checks for the
 * background programs. One poll answers both, so each page reads only its own rows.
 */
let runningTimer = null;
function watchRunning(key, seq) {
  clearInterval(runningTimer);
  const tick = async () => {
    if (!isCurrentRender(key, seq) || !$('#tab-' + key).classList.contains('on')) { clearInterval(runningTimer); return; }
    // Each answer costs a PowerShell process list. On Checks the answer only matters for
    // background programs, so with none on the list nothing is asked; the next tick looks
    // again, which covers the first one being added.
    if (key === 'health' && !document.querySelector('#tab-health .prov[data-bridge-id]')) return;
    let r;
    try { r = await sb.running(); } catch { return; }
    if (!isCurrentRender(key, seq)) return;
    for (const row of document.querySelectorAll('#tab-apps .prov[data-app-id]')) {
      const on = r.apps[row.dataset.appId] === true;
      row.classList.toggle('running', on);
      const state = row.querySelector('.runstate');
      if (state) state.textContent = on ? ' · Running' : '';
      if (on) row.title = 'Running';
      else if (row.title === 'Running') row.title = '';
    }
    for (const b of r.bridges) {
      const state = document.querySelector(`#tab-health .prov[data-bridge-id="${CSS.escape(String(b.id))}"] .runstate`);
      if (!state) continue;
      const view = bridgeStateView(r.known ? b.running : null);
      state.textContent = view.text;
      state.className = view.cls;
      state.closest('.prov').classList.toggle('running', b.running === true);
    }
  };
  tick();
  runningTimer = setInterval(tick, 6000);
}

function openBridgeModal() {
  const overlay = $('#bridgeModal');
  const name = $('#bridgeName');
  const match = $('#bridgeMatch');
  const toggle = $('#bridgeMatchToggle');
  const list = $('#bridgeProcessList');

  overlay.style.display = 'block';
  name.value = '';
  match.value = '';
  name.dataset.autofilled = 'false';
  list.style.display = 'none';
  list.innerHTML = '';
  name.focus();

  let candidates = [];
  let loaded = false;
  let activeIdx = -1;

  name.oninput = () => {
    name.dataset.autofilled = 'false';
  };

  const loadProcesses = async () => {
    if (loaded) return;
    list.innerHTML = '<div style="padding:var(--sp-4) var(--sp-5);font-size:var(--fs-sm);color:var(--muted)">Loading running processes&hellip;</div>';
    list.style.display = 'block';
    try {
      candidates = await sb.bridgeProcessCandidates() || [];
    } catch {
      candidates = [];
    }
    loaded = true;
  };

  const selectCandidate = (c) => {
    match.value = c.match;
    if (!name.value.trim() || name.dataset.autofilled === 'true') {
      name.value = c.label;
      name.dataset.autofilled = 'true';
    }
    list.style.display = 'none';
    activeIdx = -1;
  };

  const renderDropdown = (query = '') => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? candidates.filter((c) =>
          c.label.toLowerCase().includes(q) ||
          c.match.toLowerCase().includes(q) ||
          (c.name && c.name.toLowerCase().includes(q)) ||
          (c.commandLine && c.commandLine.toLowerCase().includes(q)))
      : candidates;

    activeIdx = -1;
    list.innerHTML = '';

    if (!filtered.length) {
      list.innerHTML = `<div style="padding:var(--sp-4) var(--sp-5);font-size:var(--fs-sm);color:var(--muted)">${q ? 'No running processes match &ldquo;' + esc(q) + '&rdquo;' : 'No programs running in the background were found'}</div>`;
      list.style.display = 'block';
      return;
    }

    filtered.slice(0, 30).forEach((c, idx) => {
      const item = el('div', 'bridge-candidate-item');
      item.style.padding = 'var(--sp-3) var(--sp-4)';
      item.style.cursor = 'pointer';
      item.style.borderBottom = '1px solid var(--line)';
      item.dataset.index = String(idx);
      item.innerHTML = `
        <div style="font-weight:600;font-size:var(--fs-md);color:var(--ink);display:flex;flex-wrap:wrap;justify-content:space-between">
          <span>${esc(c.label)}</span>
          <span style="font-weight:400;font-size:var(--fs-sm);color:var(--muted)">${esc(c.name)}</span>
        </div>
        <div style="font-size:var(--fs-sm);color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(c.match)}">${esc(c.match)}</div>
      `;
      item.addEventListener('mouseenter', () => {
        list.querySelectorAll('.bridge-candidate-item').forEach((it) => { it.style.background = 'none'; });
        item.style.background = 'var(--hover-soft)';
        activeIdx = idx;
      });
      item.addEventListener('mouseleave', () => {
        item.style.background = 'none';
      });
      item.addEventListener('click', () => {
        selectCandidate(c);
      });
      list.appendChild(item);
    });
    list.style.display = 'block';
  };

  match.oninput = async () => {
    if (!loaded) await loadProcesses();
    renderDropdown(match.value);
  };

  match.onfocus = async () => {
    if (!loaded) await loadProcesses();
    renderDropdown(match.value);
  };

  match.onkeydown = (e) => {
    if (list.style.display !== 'block') return;
    const items = list.querySelectorAll('.bridge-candidate-item');
    if (!items.length) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % items.length;
      items.forEach((it, i) => { it.style.background = i === activeIdx ? 'var(--hover-soft)' : 'none'; });
      items[activeIdx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + items.length) % items.length;
      items.forEach((it, i) => { it.style.background = i === activeIdx ? 'var(--hover-soft)' : 'none'; });
      items[activeIdx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && activeIdx >= 0 && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      list.style.display = 'none';
    }
  };

  toggle.onclick = async (e) => {
    e.stopPropagation();
    if (list.style.display === 'block') {
      list.style.display = 'none';
      return;
    }
    if (!loaded) await loadProcesses();
    renderDropdown(match.value);
    match.focus();
  };

  const closeDropdown = (e) => {
    if (list.style.display === 'block' && e.target !== match && e.target !== toggle && !list.contains(e.target)) {
      list.style.display = 'none';
    }
  };
  document.addEventListener('click', closeDropdown);

  $('#bridgeCancel').onclick = () => {
    overlay.style.display = 'none';
    list.style.display = 'none';
    document.removeEventListener('click', closeDropdown);
  };

  $('#bridgeSave').onclick = async () => {
    const r = await sb.addBridge({ label: name.value, match: match.value });
    if (!r.ok) { toast(r.error, 'bad'); return; }
    overlay.style.display = 'none';
    list.style.display = 'none';
    document.removeEventListener('click', closeDropdown);
    refreshBackgroundPrograms();
  };
}

function openRenameBridgeModal(bridge) {
  const overlay = $('#bridgeRenameModal');
  const name = $('#bridgeRenameName');
  overlay.style.display = 'block';
  name.value = bridge.label || '';
  name.focus();
  name.select();
  $('#bridgeRenameCancel').onclick = () => { overlay.style.display = 'none'; };
  $('#bridgeRenameSave').onclick = async () => {
    const r = await sb.renameBridge(bridge.id, name.value);
    if (!r.ok) { toast(r.error, 'bad'); return; }
    overlay.style.display = 'none';
    refreshBackgroundPrograms();
  };
}

/**
 * Second pass for the Open terminal group. Detecting every CLI takes a moment, so the
 * rest of the panel draws first. One row per installed CLI, and for the CLIs that
 * keep their sign-in in a config folder, one row per registered account.
 */
// Nothing calls this since Open terminal moved onto each account card; kept as the undo path.
// async function fillTerminals(host, seq) {
//   let chips;
//   try {
//     chips = await sb.terminals();
//   } catch (e) {
//     host.replaceChildren(el('div', 'empty', `Could not detect terminals: ${esc(e.message || e)}`));
//     return;
//   }
//   if (!isCurrentRender('apps', seq)) return;
//   if (!chips.length) {
//     host.replaceChildren(el('div', 'empty', 'No AI tool installed yet. Install one under Tools, Command-line tools.'));
//     return;
//   }
//   const wrap = el('div', 'chips');
//   for (const c of chips) {
//     const on = c.openLabel ? `<em>${colorDot(c.openColor)}${esc(c.openLabel)}</em>` : '';
//     const open = el('button', 'btn term', `<i>&gt;_</i>${esc(c.name)}${on}`);
//     const home = c.accounts.find((a) => a.id === c.openAccountId)?.home;
//     open.title = c.openAccountId
//       ? `Opens ${c.name} on ${c.openLabel}\n${home}`
//       : `Runs ${c.bin} on this computer's own sign-in`;
//     open.addEventListener('click', () => sb.openTerminal(c.bin, c.openAccountId));
//     // The arrow only appears when there is genuinely another account to open on.
//     if (c.accounts.length > 1) {
//       attachMenu(wrap, c.accounts.map((a) => ({
//         label: a.label,
//         color: a.color,
//         sub: a.home,
//         onClick: () => sb.openTerminal(c.bin, a.id),
//       })), open);
//     } else {
//       wrap.appendChild(open);
//     }
//   }
//   host.replaceChildren(wrap);
// }
