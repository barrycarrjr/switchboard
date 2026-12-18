const TOOL_COLORS = { claude: '#c96f4a', codex: '#10a37f', gemini: '#4285f4', copilot: '#24292f', junie: '#087cfa', qwen: '#615ced', amp: '#f34e3f', opencode: '#5b6675', grok: '#1c1c1c', cursor: '#3b3b3b', muse: '#0866ff', aider: '#0a7d36', antigravity: '#2e6ff2', ollama: '#222222', lmstudio: '#6d28d9' };

// The one line for "tool" (docs/references/window-words.md), shown under the sub-page buttons
// of Command-line tools, the first page that lists tools by that name, followed by the
// page's own advice: nobody needs all fourteen.
const TOOL_NOTE = 'A tool is an AI coding program on this computer, such as Claude Code or Codex. You only need the ones you already use.';

/**
 * Which tools Command-line tools shows as cards and which wait in the folded row. The
 * page used to list all fourteen with equal weight, so a new person met a wall of
 * Install buttons for tools they had never heard of. Installed tools keep the tool
 * table's order. In the folded row the tools that can hold several accounts come first,
 * because those are the ones Switchboard does the most for; the rest keep the table's
 * order behind them.
 */
function splitToolsForPage(tools) {
  const list = Array.isArray(tools) ? tools : [];
  const installed = list.filter((t) => t && t.installed === true);
  const absent = list.filter((t) => t && t.installed !== true);
  absent.sort((a, b) => Number(b.severalAccounts === true) - Number(a.severalAccounts === true));
  return { installed, absent };
}

/** The words on the folded row: "12 more tools you can add", or without "more" when none is installed. */
function toolShelfTitle(count, anyInstalled) {
  const n = Number(count) || 0;
  const noun = n === 1 ? 'tool' : 'tools';
  return anyInstalled ? `${n} more ${noun} you can add` : `${n} ${noun} you can add`;
}

/** The taste of what is inside the folded row: "Gemini CLI, Qwen Code, Copilot CLI and 9 more". */
function toolShelfHint(names) {
  const list = (Array.isArray(names) ? names : []).filter(Boolean).map(String);
  if (list.length > 3) return `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`;
  if (list.length < 2) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/**
 * The second line of an installed tool's card. `update` is that tool's answer from the
 * update check: undefined while the check is still running, null when it gave no answer
 * for this tool, otherwise `{ updateAvailable, latest }`. Only a real "no newer version"
 * turns the line green: a check that could not answer (Grok Build, Muse Code and Aider are
 * never asked, and a vendor can be unreachable) stays grey and says it does not know,
 * rather than looking like a clean bill. The version and, for a tool that can hold
 * several accounts, how many it has follow in every state.
 */
function toolStatusView(tool, update, accountCount) {
  const extra = [];
  // Some tools print their own name after the number ("2.1.335 (Claude Code)"); the card
  // already says the name, so only the number is repeated.
  const tail = tool && tool.name ? ` (${tool.name})` : null;
  let version = tool && tool.version ? String(tool.version).trim() : '';
  if (tail && version.endsWith(tail)) version = version.slice(0, -tail.length).trim();
  if (version) extra.push(version);
  const n = Number(accountCount) || 0;
  if (tool && tool.severalAccounts === true && n > 0) extra.push(n === 1 ? '1 account' : `${n} accounts`);
  if (update === undefined) return { state: 'checking', tone: 'muted', lead: 'Installed', parts: ['checking for updates…', ...extra] };
  if (update && update.updateAvailable === true) {
    // return { state: 'update', tone: 'warn', lead: update.latest ? `Installed, update available: ${update.latest}` : 'Installed, update available', parts: extra };
    // An update is a step on offer (its Update button), drawn in the accent like every
    // step, not amber: amber means something needs you, and the status sentence does not
    // count a tool's update (vendors ship them every few days).
    // return { state: 'update', tone: 'step', lead: update.latest ? `Installed, update available: ${update.latest}` : 'Installed, update available', parts: extra };
    // Its tone is core's (toolUpdateTone): grey, because blue is for buttons and the lit tab,
    // and the Update button beside it already carries the blue.
    return { state: 'update', tone: update.tone ?? 'off', lead: update.latest ? `Installed, update available: ${update.latest}` : 'Installed, update available', parts: extra };
  }
  if (update && update.updateAvailable === false) return { state: 'current', tone: 'ok', lead: 'Installed, up to date', parts: extra };
  return { state: 'unknown', tone: 'muted', lead: 'Installed', parts: ['update status unknown', ...extra] };
}

/**
 * "Add account" on a tool card opens the form "+ Add <tool> account" opens on the Accounts
 * tab, there, so adding an account has one form and not a second copy of it. The Accounts
 * page is drawn once and kept, so it is drawn first only when the tool is not on it yet.
 *
 * A tool with no account and no folder found yet has no section of its own: it is a row
 * inside the "Add another tool" fold. That is exactly the first-account case this button
 * is for, so the fold is opened and the same form opens in that row. `tool` is the card's
 * tool ({ id, name }), which is all the form needs.
 */
async function openAddAccount(tool) {
  openTab('accounts');
  let target = addAccountTarget(tool.id);
  if (!target) {
    await renderAccounts();
    target = addAccountTarget(tool.id);
  }
  if (!target) {
    actionNote(`${tool.name} is not on the Accounts tab yet. Reopen Tools once it has finished installing.`);
    return;
  }
  if (target.fold && target.fold.getAttribute('aria-expanded') !== 'true') target.fold.click();
  target.node.scrollIntoView({ block: 'center' });
  if (target.node.classList.contains('add-account-form')) target.node.querySelector('input')?.focus();
  else if (target.inSection) target.node.click();
  else addAccountForm(tool, target.node);
}

/**
 * Where "Add account" lands on the Accounts page for one tool: the "+ Add <tool> account"
 * button of its section (or the form already open there), or, for a tool with no section,
 * its row's button inside the "Add another tool" fold, with the fold's own button so it
 * can be opened first. Null when the tool is on neither.
 */
function addAccountTarget(toolId) {
  const id = CSS.escape(String(toolId));
  const section = document.querySelector(`#tab-accounts section[aria-labelledby="provider-${id}"]`);
  if (section) {
    const node = [...section.children].find((c) => c.classList.contains('addbtn') || c.classList.contains('add-account-form')) || null;
    return node ? { node, inSection: true, fold: null } : null;
  }
  const row = document.querySelector(`#tab-accounts .tool-row[data-tool="${id}"]`);
  if (!row) return null;
  const node = row.querySelector('.add-account-form') || row.querySelector('button');
  if (!node) return null;
  const shelf = row.closest('.provider-section');
  const fold = shelf ? [...shelf.children].find((c) => c.classList.contains('fold')) || null : null;
  return { node, inSection: false, fold };
}

/**
 * The hover on a tool card's Open terminal. It names the account new terminals use only
 * when that is really the one opened: with none of the tool's accounts marked as the
 * default (new terminals use a folder that is not one of them), core opens the first
 * account instead, and the hover says that.
 */
function openTerminalTitle(t, chip) {
  if (!chip || !chip.openLabel) return `Opens ${t.name} on this computer's own sign-in`;
  const opened = (chip.accounts || []).find((a) => a.id === chip.openAccountId);
  if (opened && opened.isDefault === true) return `Opens ${t.name} on ${chip.openLabel}, the account new terminals use`;
  return `Opens ${t.name} on ${chip.openLabel}, its first account`;
}

/**
 * One installed tool, the full width of the page: its name, "Several accounts" where
 * Switchboard can keep more than one, a status line, and the buttons Open terminal and
 * Add account. Everything else a tool can do sits behind the "..." button. `chip` is the
 * tool's entry from the Open terminal list (core/terminals.js), which names the account
 * new terminals use. Returns the card and a function that fills in the status line once
 * the update check answers.
 */
function installedToolCard(t, chip) {
  const card = el('div', 'prov tool-card');
  card.appendChild(el('div', 'pi', esc(t.name[0])));
  card.lastChild.style.background = TOOL_COLORS[t.id] || '#5b6675';
  const pm = el('div', 'pm', `<b>${esc(t.name)}</b>`);
  if (t.severalAccounts === true) pm.appendChild(el('span', 'src-pill', 'Several accounts'));
  // if (t.bin && !t.onPath) pm.appendChild(el('span', 'chip', 'not on PATH'));
  // Amber, because Open terminal and Sign in cannot start the tool; its health check counts
  // it, and the line under the card (core's pathNote, offPathNote) says what to do.
  if (t.pathNote) pm.appendChild(el('span', 'chip warn', 'not on PATH'));
  card.appendChild(pm);

  const actions = el('div', 'tool-actions');
  const open = el('button', 'btn', 'Open terminal');
  open.type = 'button';
  open.title = openTerminalTitle(t, chip);
  open.addEventListener('click', async () => {
    try {
      await sb.openTerminal(t.bin, chip ? chip.openAccountId : null);
    } catch (e) {
      toast(`Could not open ${t.name}: ${e.message || e}`, 'bad');
    }
  });
  actions.appendChild(open);
  if (t.severalAccounts === true) {
    const add = el('button', 'btn', 'Add account');
    add.type = 'button';
    add.title = `Opens the Accounts tab at "+ Add ${t.name} account"`;
    add.addEventListener('click', () => openAddAccount({ id: t.id, name: t.name }));
    actions.appendChild(add);
  }

  const menu = [];
  // The accounts the Terminals strip offers behind its arrow, so a terminal on any of
  // them stays one click away from the tool's own card.
  if (chip && chip.accounts && chip.accounts.length > 1) {
    for (const a of chip.accounts) {
      if (a.id === chip.openAccountId) continue;
      menu.push({ label: `Open terminal on ${a.label}`, color: a.color, sub: a.home, onClick: () => sb.openTerminal(t.bin, a.id) });
    }
  }
  if (t.install.via !== 'manual') {
    menu.push({
      label: 'Reinstall',
      onClick: async () => {
        if (!confirm(`Reinstall ${t.name}? This re-runs the vendor install in a visible terminal, useful when the tool is misbehaving. Accounts and their folders are not touched.`)) return;
        const r = await sb.install(t.id, 'reinstall');
        toast(`Reinstalling in the terminal: ${r.cmd}`, 'ok');
      },
    });
  }
  if (t.uninstallCmd) {
    menu.push({
      label: 'Uninstall',
      danger: true,
      onClick: async () => {
        if (!confirm(`Uninstall ${t.name}? This runs "${t.uninstallCmd}" in a visible terminal. Your accounts and their folders are not touched.`)) return;
        const r = await sb.install(t.id, 'uninstall');
        toast(`Opened a terminal running: ${r.cmd}`, 'ok');
        watchTool(t, null, false);
      },
    });
  }
  if (t.url) menu.push({ label: 'Vendor site', onClick: () => sb.openExternal(t.url) });
  if (menu.length) attachMenu(actions, menu);
  card.appendChild(actions);

  const status = el('div', 'tool-status');
  const text = el('span', 'tool-status-text');
  status.appendChild(text);
  card.appendChild(status);
  if (t.pathNote) card.appendChild(el('div', 'tool-path-note', esc(t.pathNote)));
  const count = chip && chip.accounts ? chip.accounts.length : 0;
  const setStatus = (update) => {
    const view = toolStatusView(t, update, count);
    // const lead = view.tone === 'ok'
    //   ? `<span class="tick">&#10003;</span><span class="good">${esc(view.lead)}</span>`
    //   : view.tone === 'step' ? `<b class="step">${esc(view.lead)}</b>` : esc(view.lead);
    // An update on offer is bold in the plain text colour; its Update button is the step.
    const lead = view.tone === 'ok'
      ? `<span class="tick">&#10003;</span><span class="good">${esc(view.lead)}</span>`
      : view.state === 'update' ? `<b>${esc(view.lead)}</b>` : esc(view.lead);
    text.innerHTML = [lead, ...view.parts.map(esc)].join(' &middot; ');
    status.querySelector('.btn')?.remove();
    if (view.state === 'update') {
      const btn = el('button', 'btn', 'Update');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const r = await sb.install(t.id, 'update');
        toast(`Opened a terminal running: ${r.cmd}`, 'ok');
        btn.textContent = 'Terminal opened';
      });
      status.appendChild(btn);
    }
  };
  setStatus(undefined);
  return { card, setStatus };
}

/** One tool that is not installed, inside the folded row: what it is and how to get it. */
function absentToolCard(t) {
  const card = el('div', 'prov tool-card');
  card.appendChild(el('div', 'pi', esc(t.name[0])));
  card.lastChild.style.background = TOOL_COLORS[t.id] || '#5b6675';
  const pm = el('div', 'pm', `<b>${esc(t.name)}</b>`);
  if (t.url) {
    const ext = el('a', 'ext', '&#8599;');
    ext.title = 'Vendor site';
    ext.addEventListener('click', () => sb.openExternal(t.url));
    pm.appendChild(ext);
  }
  if (t.severalAccounts === true) pm.appendChild(el('span', 'src-pill', 'Several accounts'));
  card.appendChild(pm);
  const actions = el('div', 'tool-actions');
  if (t.install.via !== 'manual') {
    const btn = el('button', 'btn', 'Install');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const r = await sb.install(t.id, 'install');
      toast(`Opened a terminal running: ${r.cmd}`, 'ok');
      watchTool(t, btn, true);
    });
    actions.appendChild(btn);
  }
  card.appendChild(actions);
  card.appendChild(el('div', 'tool-status', `<span class="tool-status-text">Not installed${t.note ? ' &middot; ' + esc(t.note) : ''}</span>`));
  return card;
}

/**
 * How installs, updates and the "Update available" answer work. It sits inside the folded
 * row, because it is about installing; with every tool installed there is no folded row,
 * so it follows the cards instead of going missing. The sentence about the arrow icon is
 * said only when a card on the page shows one: only the cards of tools that are not
 * installed carry it (an installed tool's vendor site is in its "..." menu).
 */
function toolsInstallNote(arrowShown) {
  return 'Install, update, and uninstall run in a visible terminal through the vendor\'s own mechanism (winget, npm, pip). "Update available" comes from asking that same mechanism; Switchboard never guesses, and it never wires a button to an unverified package.'
    + (arrowShown ? ' The &#8599; icon opens the vendor site.' : '')
    + ' Re-detect by reopening this tab.';
}

// Whether the folded row of tools you can add is open. Kept while the window is open, so
// a redraw (an install finishing, a return to the tab) does not fold it again. Null until
// the person chooses, and then the row starts open only when nothing is installed.
let toolShelfOpen = null;

/**
 * The folded row under the installed tools, the one fold control (foldRow) that Add
 * another tool on Accounts uses too, with a taste of what is inside at its right. The note about how installs run lives inside,
 * because it is about installing.
 */
function toolShelf(absent, anyInstalled) {
  const wrap = el('div', 'tool-shelf-wrap');
  const open = toolShelfOpen ?? !anyInstalled;
  const { toggle, list } = foldRow(open, {
    label: toolShelfTitle(absent.length, anyInstalled),
    hint: toolShelfHint(absent.map((t) => t.name)),
    onToggle: (nowOpen) => { toolShelfOpen = nowOpen; },
  });
  for (const t of absent) list.appendChild(absentToolCard(t));
  list.appendChild(noteFold(toolsInstallNote(absent.some((t) => t.url))));
  wrap.append(toggle, list);
  return wrap;
}

async function renderProviders() {
  const seq = beginRender('providers');
  const realPanel = $('#tab-providers');
  let tools;
  let chips = [];
  try {
    // The Open terminal list names the account new terminals use for each tool and how
    // many accounts it has. Without it the cards still draw, opening on this computer's
    // own sign-in.
    [tools, chips] = await Promise.all([sb.providers(), sb.terminals().catch(() => [])]);
  } catch (e) {
    if (isCurrentRender('providers', seq)) realPanel.innerHTML = `<div class="empty">Detection failed: ${esc(e.message || e)}</div>`;
    return;
  }
  if (!isCurrentRender('providers', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('providers', 'providers'));
  // panel.appendChild(el('p', 'panelnote lead', TOOL_NOTE));
  const { installed, absent } = splitToolsForPage(tools);
  panel.appendChild(el('div', 'grouphead', `On this computer (${installed.length})`));
  if (!installed.length) panel.appendChild(el('div', 'empty', 'No AI tool is installed yet. Install the ones you use from the list below.'));
  const setStatus = {};
  for (const t of installed) {
    const chip = (Array.isArray(chips) ? chips : []).find((c) => c.toolId === t.id) || null;
    const built = installedToolCard(t, chip);
    setStatus[t.id] = built.setStatus;
    panel.appendChild(built.card);
  }
  // What a tool is, under the installed tools rather than above them (noteUnderContent).
  panel.appendChild(noteUnderContent(TOOL_NOTE));
  if (absent.length) panel.appendChild(toolShelf(absent, installed.length > 0));
  else panel.appendChild(noteFold(toolsInstallNote(false)));
  realPanel.replaceChildren(...panel.childNodes);

  // Second pass: only claim an update when the vendor mechanism reports one. A check that
  // fails as a whole leaves every card saying it does not know.
  if (!installed.length) return;
  let updates = {};
  try {
    updates = (await sb.updates()) || {};
  } catch {
    updates = {};
  }
  if (!isCurrentRender('providers', seq)) return;
  for (const t of installed) setStatus[t.id](updates[t.id] ?? null);
}
