/**
 * MCP servers. A server is a name and an https address; the client it is registered with
 * does its own sign-in afterwards. Switchboard stores no token and proxies nothing.
 *
 * Two views. "Active servers" is what is switched on right now, with a chip per client,
 * and "Browse" is the whole catalogue, suggestions first, one action a row.
 *
 * They were once "Your servers" and "Browse", and the first list mixed six suggestions in
 * with the servers actually in use. It read as a list of what you had, so the suggestions
 * looked like things already running, and there was no plain way to see what was really
 * on. Suggestions moved to Browse, under their own filter.
 */
// The Add-ons sub-page on show: rules, skills (and plugins), mcp, browse or automations
// (shown as Scheduled). Kept between visits in one session, so the tab returns to it.
let mcpView = 'rules';
// Browse's two secondary filters: the MCP servers' category and the skills and plugins'
// source. Its Type and search live with renderAddonsBrowse.
let mcpCategory = '';
let mktSource = 'all';
let custSkillFilter = 'all';
// Each sub-page keeps its own search text, so a filter typed on one never thins the other.
const custInstalledQuery = { skills: '', mcp: '' };

// A tick that means "signed out and broken" is worse than no tick, so registered and
// working are shown differently wherever the client can tell us which it is.
const MCP_CHIP = {
  off: { cls: 'btn', mark: '+', verb: 'Add' },
  on: { cls: 'btn primary', mark: '&#10003;', verb: 'On' },
  ready: { cls: 'btn primary', mark: '&#10003;', verb: 'On and signed in' },
  'needs-auth': { cls: 'btn pending', mark: '!', verb: 'On, not signed in yet' },
  // Switched off here, yet the client has it, so it is running whatever the row says.
  'on-despite-disabled': { cls: 'btn pending', mark: '!', verb: 'Still on there, though switched off in Switchboard' },
};

/** Clients that have a server Switchboard holds as switched off, as ids. */
function mcpStillOn(server, clients) {
  return clients.filter((c) => server.state && server.state[c.id] === 'on-despite-disabled').map((c) => c.id);
}

/**
 * Why a server cannot go into one tool, in one sentence. Core words it (core/mcp.js
 * cannotAddReason) and sends it with each server as `cannot`, so the greyed entries here
 * and the lines after "Add to my tools" say the same thing. A record without it (none
 * should reach the page) gets a plain sentence rather than a blank hover.
 */
function mcpWhyNotAddable(server, client) {
  return (server.cannot && server.cannot[client.id]) || (server.label || server.name) + ' cannot be added to ' + client.name + ' from here.';
}

/**
 * What the add form sends. An https address is a remote server; anything else typed in
 * the address box is the command a local server runs, with the arguments box split on
 * spaces. A path with a space in it therefore needs the terminal (`switchboard mcp add`),
 * which takes each argument as typed.
 */
function mcpAddPayload(name, target, rawArgs) {
  const n = String(name || '').trim();
  const t = String(target || '').trim();
  const a = String(rawArgs || '').trim();
  if (/^https?:\/\//i.test(t) || (!t && !a)) return { name: n, url: t, label: n };
  return { name: n, command: t, args: a ? a.split(/\s+/) : [], label: n };
}

/**
 * What to ask before taking a server out of a client.
 *
 * A server Switchboard could not have added is one it cannot put back: it has no plain
 * https address to register, so it only exists because the client itself was set up with
 * it. Removing it here is a one-way door, and the question should say so.
 */
function mcpRemoveQuestion(server, client) {
  const question = 'Remove "' + server.name + '" from ' + client.name + '?';
  if (server && server.hubRouted) {
    return question + '\n\n' + client.name + ' reaches it through Switchboard, so this disconnects Switchboard\'s MCP servers from ' + client.name + ' until you add one back.';
  }
  if (server.addable !== false) return question;
  return question + '\n\nSwitchboard cannot put it back: it was set up inside ' + client.name + ' itself.';
}

/**
 * What to ask before switching a whole server off.
 *
 * It says where the entries go, because the one thing someone needs to know at that
 * moment is that this is reversible even for a server Switchboard could never add.
 */
function mcpDisableQuestion(server) {
  return 'Switch "' + server.name + '" off in every tool?\n\n'
    + 'Switchboard copies each tool\'s own entry out first, so this can be switched back on from here.';
}

/** Client ids as the names on their buttons: "Junie and VS Code". */
function mcpClientNames(ids, clients) {
  const names = (ids || []).map((id) => (clients.find((c) => c.id === id) || {}).name || id);
  if (names.length < 2) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/**
 * The sentence out of a failed call.
 *
 * Electron wraps a handler failure with its own plumbing; the useful sentence is the one
 * core/mcp.js composed, so strip the wrapper before showing it.
 */
function mcpError(e) {
  return String(e && e.message ? e.message : e)
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '');
}

/**
 * The mark at the left of a row, as a switch for the whole server.
 *
 * Switching a server off one client at a time is a click per client, and for the servers
 * most likely to need it (the ones a client starts itself) it cannot be undone at all,
 * so those buttons are greyed and the row cannot be switched off from here. This button
 * copies every client's own entry out before removing it, which is what lets the same
 * button put them all back.
 */
function mcpToggle(server, clients, onDone) {
  const off = Boolean(server.disabled);
  const name = server.label || server.title || server.name;
  // const btn = el('button', 'hi', off ? '&ndash;' : MARK.ok);
  // btn.setAttribute('aria-pressed', off ? 'false' : 'true');
  // The window's one on/off switch (.sw), as on Settings: the round mark it used to be is
  // how a row's state is drawn, so a switch drawn the same way read as a status.
  const btn = el('input', 'sw');
  btn.type = 'checkbox';
  btn.setAttribute('role', 'switch');
  btn.checked = !off;
  btn.setAttribute('aria-checked', off ? 'false' : 'true');
  btn.setAttribute('aria-label', `${name}, on in every tool`);
  const still = off ? mcpStillOn(server, clients) : [];
  btn.title = still.length
    ? 'Switched off here, but still on in ' + mcpClientNames(still, clients) + '. Click to switch ' + name + ' back on in every tool.'
    : off
      ? 'Switched off. Click to switch ' + name + ' back on.'
      : 'Switched on. Click to switch ' + name + ' off in every tool.';
  btn.addEventListener('change', async () => {
    if (!off && !confirm(mcpDisableQuestion(server))) { btn.checked = true; return; }
    btn.disabled = true;
    try {
      const res = (off ? await sb.mcpEnable(server.name) : await sb.mcpDisable(server.name)) || {};
      const where = mcpClientNames(res.clients, clients);
      toast(name + (off ? ' switched back on' : ' switched off') + (where ? ' in ' + where : '') + '.', 'ok');
      // A client that refused is the half of the job that did not happen, and saying so
      // matters more than the tidy sentence above it.
      if (res.failed && res.failed.length) toast(res.failed.join(' '), 'bad');
    } catch (e) {
      toast(mcpError(e), 'bad');
    } finally {
      onDone();
    }
  });
  return btn;
}

/** One client chip. Clicking toggles registration, then re-reads the client afterwards. */
function mcpChip(server, client, onDone) {
  const state = (server.state && server.state[client.id]) || 'off';
  // A server that cannot work in this client is shown greyed rather than hidden, so the
  // limitation is visible instead of looking like an oversight. The same goes for one
  // Switchboard has no way to write: offering a button that can only fail is worse.
  const usable = !Array.isArray(server.only) || server.only.includes(client.id);
  const writable = server.addable !== false;
  if ((!usable || !writable) && state === 'off') {
    const dead = el('button', 'btn', '&ndash; ' + esc(client.name));
    dead.disabled = true;
    dead.title = mcpWhyNotAddable(server, client);
    return dead;
  }
  // Its config could not be read, so whether it has the server is not known: neither on
  // nor something to add, and core's sentence says so.
  if (state === 'unknown') {
    const unsure = el('button', 'btn', '? ' + esc(client.name));
    unsure.disabled = true;
    unsure.title = (server.unknown && server.unknown[client.id]) || '';
    return unsure;
  }
  const look = MCP_CHIP[state] || MCP_CHIP.off;
  const btn = el('button', look.cls, look.mark + ' ' + esc(client.name));
  const on = state !== 'off';
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on
    ? look.verb + '. ' + (client.canRemove ? 'Click to remove.' : 'Remove it from inside ' + client.name + '.')
    : 'Add ' + server.name + ' to ' + client.name;
  btn.addEventListener('click', async () => {
    if (on && !client.canRemove) {
      actionNote(client.name + ' has no remove command. Take it out from inside ' + client.name + '.');
      return;
    }
    if (on && !confirm(mcpRemoveQuestion(server, client))) return;
    btn.disabled = true;
    btn.textContent = on ? 'Removing...' : 'Adding...';
    try {
      if (on) {
        await sb.mcpUnregister(client.id, server.name);
        toast((server.label || server.title || server.name) + ' removed from ' + client.name + '.', 'ok');
      } else {
        await mcpAddToOneTool(server, client);
      }
    } catch (e) {
      toast(mcpError(e), 'bad');
    } finally {
      onDone();
    }
  });
  return btn;
}

function mcpProviderControl(server, clients, onDone) {
  const wrap = el('div', 'cust-targets');
  // A tool whose config could not be read ('unknown') is not counted as having it.
  const activeClients = clients.filter((c) => !['off', 'unknown'].includes((server.state && server.state[c.id]) || 'off'));
  const visibleActive = activeClients.slice(0, 3);

  for (const c of visibleActive) {
    const state = (server.state && server.state[c.id]) || 'on';
    const look = MCP_CHIP[state] || MCP_CHIP.on;
    const badge = el('button', 'cust-badge', look.mark + ' ' + esc(c.name));
    badge.type = 'button';
    badge.title = look.verb + ' in ' + c.name + '. ' + (c.canRemove ? 'Click to remove.' : 'Remove it from inside ' + c.name + '.');
    badge.addEventListener('click', async () => {
      if (!c.canRemove) {
        actionNote(c.name + ' has no remove command. Take it out from inside ' + c.name + '.');
        return;
      }
      if (!confirm(mcpRemoveQuestion(server, c))) return;
      badge.disabled = true;
      try {
        await sb.mcpUnregister(c.id, server.name);
        toast((server.label || server.title || server.name) + ' removed from ' + c.name + '.', 'ok');
      } catch (e) {
        toast(mcpError(e), 'bad');
      } finally {
        onDone();
      }
    });
    wrap.appendChild(badge);
  }

  if (activeClients.length > 3) {
    wrap.appendChild(el('span', 'cust-badge muted', '+' + (activeClients.length - 3) + ' more'));
  }

  const popWrap = el('div', 'cust-pop-wrap');
  const triggerLabel = 'On in ' + activeClients.length + ' of ' + clients.length + ' &#9662;';
  // Outlined on every row: a button repeated down a list is never the one next step.
  const trigger = el('button', 'btn', triggerLabel);
  trigger.type = 'button';
  trigger.title = 'Choose which tools have ' + (server.label || server.title || server.name) + ' turned on';

  const pop = el('div', 'cust-pop');
  const head = el('div', 'cust-pop-head');
  head.appendChild(el('span', null, 'Turn on for (the ' + clients.length + ' program' + (clients.length === 1 ? ' that takes' : 's that take') + ' MCP servers)'));

  const writableClients = clients.filter((c) => {
    const usable = !Array.isArray(server.only) || server.only.includes(c.id);
    return usable && server.addable !== false;
  });

  if (writableClients.length > 0) {
    const actions = el('div', 'cust-pop-actions');
    const allBtn = el('button', 'linkbtn', 'Turn on for all');
    allBtn.type = 'button';
    // Another way of adding, so it goes through the same core function as "Add to my
    // tools" and shows the same line per tool. It used to drop every error and say the
    // server was on everywhere.
    allBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      pop.classList.remove('open');
      const missingIds = writableClients.filter((c) => ((server.state && server.state[c.id]) || 'off') === 'off').map((c) => c.id);
      if (!missingIds.length) {
        const unsure = writableClients.some((c) => server.state && server.state[c.id] === 'unknown');
        toast((server.label || server.title || server.name) + (unsure ? ' is on in every tool whose config Switchboard could read.' : ' is already on in every tool that can use it.'), 'ok');
        return;
      }
      allBtn.disabled = true;
      if (!(await mcpAddToMyTools(server.name, missingIds, null))) allBtn.disabled = false;
    });
    actions.appendChild(allBtn);
    head.appendChild(actions);
  }
  pop.appendChild(head);

  for (const c of clients) {
    const state = (server.state && server.state[c.id]) || 'off';
    // Not known: its config could not be read. Neither on nor offered, with core's sentence
    // in plain sight under the tool's name.
    const unsure = state === 'unknown' ? ((server.unknown && server.unknown[c.id]) || '') : null;
    const on = state !== 'off' && unsure === null;
    const usable = !Array.isArray(server.only) || server.only.includes(c.id);
    const writable = server.addable !== false;
    const look = MCP_CHIP[state] || MCP_CHIP.off;

    const itemBtn = el('button', 'cust-pop-item' + (on ? ' on' : ''));
    itemBtn.type = 'button';
    itemBtn.setAttribute('aria-pressed', on ? 'true' : 'false');

    if (unsure !== null) {
      itemBtn.disabled = true;
      itemBtn.title = unsure;
    } else if ((!usable || !writable) && !on) {
      itemBtn.disabled = true;
      itemBtn.title = mcpWhyNotAddable(server, c);
    } else {
      itemBtn.title = on
        ? look.verb + '. ' + (c.canRemove ? 'Click to remove.' : 'Remove it from inside ' + c.name + '.')
        : 'Add ' + server.name + ' to ' + c.name;
    }

    const left = el('span', null, esc(c.name) + (unsure ? '<small>' + esc(unsure) + '</small>' : ''));
    const chk = el('span', 'cust-pop-check', on ? look.mark : ((!usable || !writable) ? '&ndash;' : ''));
    itemBtn.appendChild(left);
    itemBtn.appendChild(chk);

    itemBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (itemBtn.disabled) return;
      if (on && !c.canRemove) {
        actionNote(c.name + ' has no remove command. Take it out from inside ' + c.name + '.');
        return;
      }
      if (on && !confirm(mcpRemoveQuestion(server, c))) return;
      itemBtn.disabled = true;
      pop.classList.remove('open');
      try {
        if (on) {
          await sb.mcpUnregister(c.id, server.name);
          toast((server.label || server.title || server.name) + ' removed from ' + c.name + '.', 'ok');
        } else {
          await mcpAddToOneTool(server, c);
        }
      } catch (e) {
        toast(mcpError(e), 'bad');
      } finally {
        onDone();
      }
    });
    pop.appendChild(itemBtn);
  }

  trigger.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const wasOpen = pop.classList.contains('open');
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.cust-pop.open').forEach((n) => n.classList.remove('open'));
    }
    if (!wasOpen) pop.classList.add('open');
  });

  popWrap.appendChild(trigger);
  popWrap.appendChild(pop);
  wrap.appendChild(popWrap);
  return wrap;
}

// The last "Add to my tools": its one line per tool shows at the top of MCP servers until
// it is hidden or another server is added. It lasts while the window is open.
let mcpLastAdd = null;

/**
 * How one line after "Add to my tools" is marked: a tick where the tool has the server and
 * nothing more is known to be needed, "!" where the tool says it still needs a sign-in,
 * "i" where the sign-in is not known or the tool cannot use the server, a cross where the
 * tool's own command failed or the server did not read back from its config, and "!"
 * where its config could not be read afterwards, so nobody knows.
 */
function mcpAddLineLevel(result) {
  if (!result || result.outcome === 'failed') return 'bad';
  if (result.outcome === 'unknown') return 'warn';
  if (result.outcome === 'cannot') return 'info';
  if (result.signIn === 'needed') return 'warn';
  if (result.signIn === 'unknown') return 'info';
  return 'ok';
}

/** The box at the top of MCP servers after "Add to my tools": core's line for each tool. */
function mcpAddResultBox(last, onHide) {
  const box = el('div', 'mcp-added');
  box.setAttribute('role', 'status');
  const head = el('div', 'mcp-added-head');
  head.appendChild(el('b', null, esc(last.title) + ': what happened in each tool'));
  // const hide = el('button', 'btn ghost', 'Hide');
  // Hide is the same link as Getting started's Hide, so one word does not look two ways.
  const hide = el('button', 'linkbtn', 'Hide');
  hide.type = 'button';
  hide.addEventListener('click', onHide);
  head.appendChild(hide);
  box.appendChild(head);
  const results = Array.isArray(last.results) ? last.results : [];
  // No lines means no tool was tried: none was chosen, or none here takes MCP servers.
  if (!results.length) box.appendChild(el('div', 'mcp-added-line info', '<span class="hi">i</span><span>Nothing was added: no tool was chosen, or none of your tools takes MCP servers.</span>'));
  for (const r of results) {
    const level = mcpAddLineLevel(r);
    const line = el('div', 'mcp-added-line ' + level);
    line.appendChild(el('span', 'hi', MARK[level] || 'i'));
    line.appendChild(el('span', null, esc(r.line)));
    box.appendChild(line);
  }
  return box;
}

/**
 * The ticks "Choose tools" opens: one per tool on this computer that takes MCP servers,
 * all ticked to start. A tool that cannot take this server is greyed and unticked, with
 * core's reason beside it in plain sight. With no server yet (the add form), every tool
 * is offered and core says afterwards which could not take it.
 */
function mcpToolTicks(server, clients) {
  const box = el('div', 'mcp-choose');
  const ticks = [];
  for (const c of clients) {
    const why = server && server.cannot ? server.cannot[c.id] || '' : '';
    // A tool whose config could not be read stays ticked (core asks it and says what it
    // found), with core's sentence that whether it has the server is not known.
    const unsure = !why && server && server.unknown ? server.unknown[c.id] || '' : '';
    const label = el('label', 'mcp-choose-item' + (why ? ' cannot' : ''));
    const tick = el('input');
    tick.type = 'checkbox';
    tick.value = c.id;
    tick.checked = !why;
    tick.disabled = Boolean(why);
    label.appendChild(tick);
    label.appendChild(el('span', null, esc(c.name) + (why || unsure ? '<small>' + esc(why || unsure) + '</small>' : '')));
    box.appendChild(label);
    ticks.push(tick);
  }
  return { box, chosen: () => ticks.filter((t) => t.checked && !t.disabled).map((t) => t.value) };
}

/**
 * Put one server into the person's tools (all of them, or the ticked ones), keep core's
 * line per tool, and show them on MCP servers, where the server now is.
 */
async function mcpAddToMyTools(name, clientIds, button) {
  if (Array.isArray(clientIds) && !clientIds.length) {
    toast('Tick at least one tool first.');
    return false;
  }
  const label = button ? button.textContent : '';
  if (button) { button.disabled = true; button.textContent = 'Adding...'; }
  try {
    const res = await sb.mcpAddToTools(name, clientIds);
    mcpLastAdd = { title: (res && res.title) || name, results: (res && res.results) || [] };
  } catch (e) {
    toast(mcpError(e), 'bad');
    if (button) { button.disabled = false; button.textContent = label; }
    return false;
  }
  openTab('mcp:mcp');
  return true;
}

/**
 * Turn a server on in one more tool, from a row's list of tools, through the same core
 * function as "Add to my tools", and say core's line for it. It used to call the tool's
 * register directly and say "Added" without reading the tool's config back.
 */
async function mcpAddToOneTool(server, client) {
  const res = await sb.mcpAddToTools(server.name, [client.id]);
  const results = res && Array.isArray(res.results) ? res.results : [];
  const lines = results.map((r) => r.line);
  // toast(lines.length ? lines.join(' ') : client.name + ' is not on this computer, so nothing was added.');
  // Core's outcome decides the edge: could not add it or cannot use it is a failure, added or
  // already there is done, and "not known whether it was added" stays plain.
  const tone = results.some((r) => r.outcome === 'failed' || r.outcome === 'cannot') ? 'bad'
    : results.length && results.every((r) => r.outcome === 'added' || r.outcome === 'already') ? 'ok' : '';
  toast(lines.length ? lines.join(' ') : client.name + ' is not on this computer, so nothing was added.', tone);
}

/**
 * The "Add your own" form's first step: put the typed server on Switchboard's list, and
 * hand its name on. A server this form already put on the list is not saved a second
 * time, so a press that failed after saving (a tool's command, the window's own call) can
 * be pressed again rather than stopping at "already on the list". `read` returns what is
 * typed now; the payload is built from it the way mcpAddPayload builds it.
 */
function mcpOwnServerStart(read) {
  let saved = null;
  return async () => {
    const payload = mcpAddPayload(...read());
    if (saved && JSON.stringify(saved) === JSON.stringify(payload)) return payload.name;
    try {
      await sb.mcpAdd(payload);
      saved = payload;
      return payload.name;
    } catch (e) {
      toast(mcpError(e), 'bad');
      return null;
    }
  };
}

/**
 * The one way in for adding an MCP server: "Add to my tools", with a small "Choose tools"
 * beside it that opens a tick per tool. `start` runs on the press and returns the server's
 * name, or nothing to stop (the add form puts the server on Switchboard's list first). The
 * ticks are checked before `start` runs, so a press with none ticked changes nothing.
 * Outlined, because on Browse it is repeated on every row.
 */
function mcpAddControl(server, clients, start) {
  const wrap = el('div', 'mcp-add');
  const buttons = el('div', 'mcp-add-buttons');
  const add = el('button', 'btn', 'Add to my tools');
  add.type = 'button';
  // const choose = el('button', 'linkbtn', 'Choose tools');
  // choose.type = 'button';
  // Choose tools shows and hides the ticks, so it is the one fold control: its label stays
  // and its chevron turns. Closing it again goes back to every tool, which Add then says.
  const choose = foldToggle('Choose tools', { row: false });
  const ticks = mcpToolTicks(server, clients);
  ticks.box.hidden = true;
  ticks.box.className += ' fold-body';
  choose.addEventListener('click', () => {
    ticks.box.hidden = !ticks.box.hidden;
    choose.setAttribute('aria-expanded', ticks.box.hidden ? 'false' : 'true');
    add.textContent = ticks.box.hidden ? 'Add to my tools' : 'Add to the chosen tools';
    // choose.textContent = ticks.box.hidden ? 'Choose tools' : 'Use all my tools';
  });
  add.addEventListener('click', async () => {
    const chosen = ticks.box.hidden ? null : ticks.chosen();
    if (Array.isArray(chosen) && !chosen.length) {
      toast('Tick at least one tool first.');
      return;
    }
    const name = start ? await start() : server.name;
    if (!name) return;
    await mcpAddToMyTools(name, chosen, add);
  });
  buttons.append(add, choose);
  wrap.append(buttons, ticks.box);
  return wrap;
}

/** Where a server points, in a row's words: its address, or the program the tool starts. */
function mcpWhere(server) {
  if (server && server.url) return String(server.url);
  if (server && server.command) return 'Started by the tool: ' + server.command;
  return '';
}

/**
 * What the Details window shows for an MCP server. The catalogue's entry is what Details
 * showed when Browse listed MCP servers among skills and plugins (its full description and
 * the catalogue that lists it); the row's own address and command win over it, because
 * those are what the tools use. A server no catalogue lists still opens, from the row.
 */
function mcpDetailsItem(server, catalogItem) {
  const kind = server.runtime === 'docker' ? 'mcp-docker'
    : (server.runtime === 'stdio' || (!server.url && server.command)) ? 'mcp-stdio' : 'mcp-remote';
  const own = { ...server, title: server.label || server.title || server.name, kind, sources: [] };
  if (!catalogItem) return own;
  return { ...own, ...catalogItem, title: own.title, kind: catalogItem.kind || kind, url: server.url || catalogItem.url, command: server.command || catalogItem.command };
}

/** Open Details for one MCP server row, with the catalogue's entry for it when there is one. */
async function mcpOpenDetails(server, clients) {
  let entry = null;
  try {
    const found = await sb.customizationsMarketplace({ query: server.name, kind: 'mcp' });
    entry = (found && Array.isArray(found.items) ? found.items : []).find((i) => i.name === server.name) || null;
  } catch {
    entry = null;
  }
  openMarketplaceOverviewModal(mcpDetailsItem(server, entry), clients, [], null);
}

/** "26 actions": what an MCP server lets a tool do, counted. */
function mcpActionsLabel(count) {
  return count + (count === 1 ? ' action' : ' actions');
}

/**
 * The colour of one MCP server's row, as core decided it (core/mcp.js, mcpRowState), the
 * same answer the status sentence counts: amber only for a server still on where it was
 * switched off or waiting for a sign-in. A row that came without core's answer is grey.
 */
function mcpRowLevel(server) {
  const level = server && server.row ? server.row.level : null;
  return ['ok', 'warn', 'off', 'info'].includes(level) ? level : 'info';
}

function mcpRow(server, clients, onDone, opts) {
  opts = opts || {};
  const off = Boolean(server.disabled);
  const anyOn = clients.some((c) => !['off', 'unknown'].includes((server.state && server.state[c.id]) || 'off'));
  // const pending = clients.some((c) => server.state && server.state[c.id] === 'needs-auth');
  const still = off ? mcpStillOn(server, clients) : [];
  // Switched off but running somewhere is a warning, not "off": greying it out would tell
  // someone it is quiet when a client is still loading it.
  // const level = still.length ? 'warn' : off ? 'off' : (server.caveat || pending) ? 'warn' : anyOn ? 'ok' : 'info';
  const level = mcpRowLevel(server);
  const row = el('div', 'hc ' + level);
  // The mark is a switch on the active list, where there is something to switch. On the
  // browse list, and on a row no client has yet, it is what it has always been: a mark.
  const togglable = opts.togglable && (off || anyOn);
  row.appendChild(togglable ? mcpToggle(server, clients, onDone) : el('div', 'hi', off ? '&ndash;' : (MARK[level] || 'i')));
  const bits = [];
  // Said first, because a row that is off looks otherwise exactly like a row that was
  // never switched on, and the difference is a copy Switchboard is holding for it.
  if (still.length) {
    bits.push('Switched off here, but still on in ' + esc(mcpClientNames(still, clients))
      + '. Click the mark to switch it back on everywhere');
  } else if (off) {
    bits.push('Switched off' + (server.disabledClients && server.disabledClients.length
      ? ', kept so it can go back to ' + mcpClientNames(server.disabledClients, clients)
      : ', kept so it can be switched back on'));
  }
  // A tool whose config could not be read, in core's words: not known, rather than off.
  for (const c of clients) if (server.unknown && server.unknown[c.id]) bits.push(esc(server.unknown[c.id]));
  // What it is, then where it points. The address used to give way to a description, and
  // once Browse listed MCP servers only here, nothing on screen said which address a tool
  // would connect to.
  if (server.description) bits.push(esc(server.description.slice(0, 150)));
  const where = mcpWhere(server);
  if (where) bits.push(esc(where));
  // "Actions", because "tools" already means the AI programs on this computer.
  if (server.toolCount > 0) bits.push(mcpActionsLabel(server.toolCount));
  if (server.hub) {
    const hPolicy = server.hub.policy;
    const hOAuth = server.hub.oauth;
    if (hPolicy && hPolicy.enabled === false) bits.push('Off in My sessions');
    if (hOAuth && hOAuth.needsSignIn) bits.push('Needs sign-in');
    else if (hOAuth && hOAuth.signedIn) bits.push('Signed in');
    if (hPolicy && !hPolicy.localHostOnly && hPolicy.workerMode && hPolicy.workerMode !== 'off') {
      bits.push('Workers: ' + esc(hPolicy.workerMode));
    }
  }
  if (server.note) bits.push(esc(server.note));
  if (server.caveat) bits.push(esc(server.caveat));
  // Browse sorts the suggestions to the top, and saying so is what makes that visible as
  // a group rather than an unexplained order.
  if (opts.showCategory && server.featured) bits.push('suggested');
  if (opts.showCategory && server.category) bits.push(esc(server.category));
  const title = esc(server.label || server.title || server.name);
  const hm = el('div', 'hm', title + '<span>' + bits.join(' &middot; ') + '</span>');
  // Details, as every row on Browse had before MCP servers moved to this list: the full
  // description, the catalogue that lists it, and its address or command.
  const details = el('button', 'linkbtn mcp-details', 'Details');
  details.type = 'button';
  details.title = 'Everything about ' + (server.label || server.title || server.name) + ', with where it points';
  details.addEventListener('click', () => mcpOpenDetails(server, clients));
  hm.appendChild(details);
  row.appendChild(hm);
  // The row's buttons go on a line of their own under its words, lined up with them, so a
  // description has the card's whole width instead of the part two buttons left it (it ran
  // to five or more lines at the window's width).
  const acts = el('div', 'mcp-row-actions');
  if (server.toolCount > 0 && typeof sb !== 'undefined' && sb.mcpServerTools) {
    const toolsBtn = el('button', 'btn', mcpActionsLabel(server.toolCount));
    toolsBtn.title = 'See the actions ' + (server.label || server.name) + ' offers';
    toolsBtn.addEventListener('click', async () => {
      const existing = hm.querySelector('.mcp-tools-drawer');
      if (existing) { existing.remove(); return; }
      try {
        // Core answers { count, tools }; an older answer was the list itself.
        const answer = await sb.mcpServerTools(server.name);
        const tools = Array.isArray(answer) ? answer : (answer && Array.isArray(answer.tools) ? answer.tools : []);
        const drawer = el('div', 'mcp-tools-drawer');
        drawer.style.cssText = 'margin-top:var(--sp-3);padding:var(--sp-3) var(--sp-4);background:var(--subtle);border:1px solid var(--line);border-radius:6px;font-size:var(--fs-sm);max-height:160px;overflow-y:auto;overflow-x:hidden;overflow-wrap:anywhere';
        drawer.innerHTML = tools.map((t) => '<div><b>' + esc(t.name) + '</b>' + (t.description ? ' &middot; ' + esc(t.description.slice(0, 95)) : '') + '</div>').join('');
        hm.appendChild(drawer);
      } catch (e) {
        toast(mcpError(e), 'bad');
      }
    });
    acts.appendChild(toolsBtn);
  }
  if (server.hub && server.hub.oauth && server.hub.oauth.needsSignIn && typeof sb !== 'undefined' && sb.mcpOAuthSignIn) {
    const resignBtn = el('button', 'btn', 'Re-sign in');
    resignBtn.type = 'button';
    resignBtn.title = 'Sign in to ' + (server.label || server.name) + ' again in Switchboard';
    resignBtn.addEventListener('click', async () => {
      resignBtn.disabled = true;
      try {
        await sb.mcpOAuthSignIn(server.name);
        toast('Signed in to ' + (server.label || server.name) + '.', 'ok');
        onDone();
      } catch (e) {
        toast(mcpError(e), 'bad');
        resignBtn.disabled = false;
      }
    });
    acts.appendChild(resignBtn);
  }
  // A server no tool has yet gets the one way in, "Add to my tools"; once a tool has it,
  // the list of tools is where it is turned on for more of them or taken out of one.
  acts.appendChild(anyOn || off ? mcpProviderControl(server, clients, onDone) : mcpAddControl(server, clients));
  row.appendChild(acts);
  if (opts.forgettable) {
    const del = el('button', 'btn ghost danger', 'Remove');
    del.title = "Take it off Switchboard's list. Tools that already have it keep their own entry.";
    del.addEventListener('click', async () => {
      if (!confirm('Remove "' + server.name + '" from Switchboard\'s list? Tools that already have it keep their own entry; switch it off first to take it out of them too.')) return;
      try { await sb.mcpRemove(server.name); onDone(); } catch (e) { toast(e.message || String(e), 'bad'); }
    });
    acts.appendChild(del);
  }
  return row;
}

/**
 * " (4 accounts)" after a tool's name when it has more than one account, so the count reads
 * as words. It was "*4", a star nothing on screen explained.
 */
function toolAccountsSuffix(client) {
  return client && client.accountCount > 1 ? ' (' + client.accountCount + ' accounts)' : '';
}

/** One provider toggle chip for a Skill or Custom Agent row. */
function customizationClientChip(item, client, onToggle) {
  const st = (item.state && item.state[client.id]) || 'off';
  const on = st === 'on';
  const suffix = toolAccountsSuffix(client);
  const label = (on ? MARK.ok + ' ' : '+ ') + esc(client.name + suffix);
  const btn = el('button', on ? 'btn primary' : 'btn', label);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.title = on
    ? 'On in ' + client.name + (client.accountCount > 1 ? ' (' + client.accountCount + ' accounts)' : '') + '. Click to turn off.'
    : 'Turn ' + item.name + ' on in ' + client.name + (client.accountCount > 1 ? ' (' + client.accountCount + ' accounts)' : '');
  btn.addEventListener('click', () => onToggle(client, !on, btn));
  return btn;
}

/**
 * Compact tool selector: shows the tools an item is on in (up to 3 inline, plus "+N
 * more") and a single "On in N of M tools" popover menu with checkboxes and Turn on for
 * all / Turn off for all, so 11+ tools never form a giant wall of buttons.
 */
function customizationProviderControl(item, clients, onToggle, onDone) {
  const wrap = el('div', 'cust-targets');
  const activeClients = clients.filter((c) => item.state && item.state[c.id] === 'on');
  const visibleActive = activeClients.slice(0, 3);

  for (const c of visibleActive) {
    const suffix = toolAccountsSuffix(c);
    const badge = el('button', 'cust-badge', MARK.ok + ' ' + esc(c.name + suffix));
    badge.type = 'button';
    badge.title = 'On in ' + c.name + (c.accountCount > 1 ? ' (' + c.accountCount + ' accounts)' : '') + '. Click to turn off.';
    badge.addEventListener('click', async () => {
      badge.disabled = true;
      await onToggle(c, false, badge);
    });
    wrap.appendChild(badge);
  }

  if (activeClients.length > 3) {
    wrap.appendChild(el('span', 'cust-badge muted', '+' + (activeClients.length - 3) + ' more'));
  }

  const popWrap = el('div', 'cust-pop-wrap');
  const triggerLabel = 'On in ' + activeClients.length + ' of ' + clients.length + ' tool' + (clients.length === 1 ? '' : 's') + ' &#9662;';
  // Outlined on every row: a button repeated down a list is never the one next step.
  const trigger = el('button', 'btn', triggerLabel);
  trigger.type = 'button';
  trigger.title = 'Choose which tools have ' + (item.title || item.name) + ' turned on';

  const pop = el('div', 'cust-pop');
  const head = el('div', 'cust-pop-head');
  head.appendChild(el('span', null, 'Turn on for (the ' + clients.length + ' tool' + (clients.length === 1 ? ' that takes' : 's that take') + ' skills)'));

  const actions = el('div', 'cust-pop-actions');
  const allBtn = el('button', 'linkbtn', 'Turn on for all');
  allBtn.type = 'button';
  allBtn.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    allBtn.disabled = true;
    for (const c of clients) {
      if (!item.state || item.state[c.id] !== 'on') {
        await onToggle(c, true, allBtn, { silent: true });
      }
    }
    pop.classList.remove('open');
    if (onDone) onDone();
  });
  const noneBtn = el('button', 'linkbtn', 'Turn off for all');
  noneBtn.type = 'button';
  noneBtn.addEventListener('click', async (ev) => {
    ev.stopPropagation();
    noneBtn.disabled = true;
    for (const c of clients) {
      if (item.state && item.state[c.id] === 'on') {
        await onToggle(c, false, noneBtn, { silent: true });
      }
    }
    pop.classList.remove('open');
    if (onDone) onDone();
  });
  actions.appendChild(allBtn);
  actions.appendChild(noneBtn);
  head.appendChild(actions);
  pop.appendChild(head);

  for (const c of clients) {
    const on = Boolean(item.state && item.state[c.id] === 'on');
    const suffix = toolAccountsSuffix(c);
    const itemBtn = el('button', 'cust-pop-item' + (on ? ' on' : ''));
    itemBtn.type = 'button';
    itemBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const left = el('span', null, esc(c.name + suffix));
    const chk = el('span', 'cust-pop-check', on ? MARK.ok : '');
    itemBtn.appendChild(left);
    itemBtn.appendChild(chk);
    itemBtn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      itemBtn.disabled = true;
      pop.classList.remove('open');
      await onToggle(c, !on, itemBtn);
    });
    pop.appendChild(itemBtn);
  }

  trigger.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const wasOpen = pop.classList.contains('open');
    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.cust-pop.open').forEach((n) => n.classList.remove('open'));
    }
    if (!wasOpen) pop.classList.add('open');
  });

  popWrap.appendChild(trigger);
  popWrap.appendChild(pop);
  wrap.appendChild(popWrap);
  return wrap;
}

/** One row for an installed Skill (`SKILL.md`). */
function customizationSkillRow(skill, clients, onDone) {
  const anyOn = clients.some((c) => skill.state && skill.state[c.id] === 'on');
  const level = anyOn ? 'ok' : 'info';
  const row = el('div', 'hc ' + level);
  row.appendChild(el('div', 'hi', anyOn ? MARK.ok : 'i'));
  const bits = [];
  bits.push('/' + esc(skill.name));
  if (skill.builtin) bits.push('built-in');
  if (skill.description) bits.push(esc(skill.description.slice(0, 140)));
  row.appendChild(el('div', 'hm', esc(skill.title || skill.name) + '<span>' + bits.join(' &middot; ') + '</span>'));
  row.appendChild(customizationProviderControl(skill, clients, async (client, nextEnabled, btn, opts) => {
    btn.disabled = true;
    try {
      await sb.customizationsSetSkill(skill.name, client.id, nextEnabled);
      if (!opts || !opts.silent) {
        toast('Turned /' + skill.name + (nextEnabled ? ' on' : ' off') + ' in ' + client.name + '.', 'ok');
      }
    } catch (e) {
      toast(mcpError(e), 'bad');
    } finally {
      if (!opts || !opts.silent) onDone();
    }
  }, onDone));
  return row;
}

/** Source badge label helper for Browse cards. */
function marketplaceSourceLabel(src) {
  if (src === 'google') return 'Google Antigravity';
  if (src === 'anthropic') return 'Anthropic Claude';
  if (src === 'openai') return 'OpenAI Codex';
  if (src === 'mcp-registry') return 'MCP Registry';
  return src;
}

/** One polished card for a Marketplace catalog item (Plugin, Skill, or MCP Server). */
function customizationMarketplaceRow(item, onInstall, onDetails) {
  const isMcp = String(item.kind || '').startsWith('mcp');
  const isSkill = item.kind === 'skill';
  const card = el('div', 'mkt-card' + (item.featured ? ' featured' : ''));

  const head = el('div', 'mkt-card-head');
  const iconCls = isMcp ? 'mkt-icon mcp' : isSkill ? 'mkt-icon skill' : 'mkt-icon';
  const initials = String(item.title || item.label || item.name || 'P').trim().slice(0, 2).toUpperCase();
  head.appendChild(el('div', iconCls, esc(initials)));

  const titleWrap = el('div', 'mkt-title-wrap');
  const titleText = esc(item.title || item.label || item.name);
  const titleLine = el('div', 'mkt-title', titleText);
  if (item.featured) {
    // titleLine.appendChild(el('span', 'badge', 'Featured'));
    // A label, not a state, so it is drawn plain like the source pill: a coloured badge is green OK.
    titleLine.appendChild(el('span', 'src-pill', 'Featured'));
  }
  titleWrap.appendChild(titleLine);

  const subBits = [esc(item.kind || 'plugin')];
  if (item.category) subBits.push(esc(item.category));
  if (item.author) subBits.push('by ' + esc(item.author));
  // The sources are the pills under the description; the line under the title named them
  // as well, so each card said its sources twice.
  // if (item.sources && item.sources.length) subBits.push('trusted: ' + esc(item.sources.map(marketplaceSourceLabel).join(' + ')));
  titleWrap.appendChild(el('div', 'mkt-sub', subBits.join(' &middot; ')));
  head.appendChild(titleWrap);
  card.appendChild(head);

  if (item.description) {
    card.appendChild(el('p', 'mkt-desc', esc(item.description.slice(0, 180))));
  }

  const badges = el('div', 'mkt-badges');
  for (const src of (item.sources || [])) {
    badges.appendChild(el('span', 'src-pill ' + esc(src), esc(marketplaceSourceLabel(src))));
  }
  if (item.skills && item.skills.length) {
    badges.appendChild(el('span', 'src-pill', item.skills.length + (item.skills.length === 1 ? ' skill' : ' skills')));
  }
  card.appendChild(badges);

  const foot = el('div', 'mkt-foot');
  const detailsBtn = el('button', 'btn', 'Details');
  detailsBtn.type = 'button';
  detailsBtn.title = 'See what ' + (item.title || item.name) + ' holds and which tools it can go into';
  detailsBtn.addEventListener('click', () => {
    if (onDetails) onDetails(item);
  });

  // Outlined: it is repeated on every card, so it is never the page's one next step.
  const btn = el('button', 'btn', isMcp ? 'Add to my tools' : 'Install');
  btn.type = 'button';
  btn.title = isMcp
    ? 'Add ' + item.name + ' to MCP servers'
    : 'Install ' + item.name + ' and copy its skills into your AI tools';
  btn.addEventListener('click', () => (isMcp ? mcpAddToMyTools(item.name, null, btn) : onInstall(item, btn)));

  foot.appendChild(btn);
  foot.appendChild(detailsBtn);
  card.appendChild(foot);
  return card;
}

/**
 * Controls inside an MCP server's Details view: OAuth 2.1 sign-in, optional Client ID and
 * Client Secret, Copy Preset, My sessions toggle, Lend to workers (Off | Read-only | Custom),
 * direct vs on-demand search tool loading, and per-action checkboxes.
 */
function mcpHubControlsSection(server, detail, onChanged) {
  const policy = (detail && detail.policy) || (server && server.hub && server.hub.policy) || {
    enabled: true,
    exposure: 'auto',
    disabledTools: [],
    workerMode: 'off',
    workerAllowedTools: [],
    localHostOnly: false,
  };
  const oauth = (detail && detail.oauth) || (server && server.hub && server.hub.oauth) || {
    configured: false,
    signedIn: false,
    needsSignIn: false,
    hasCustomClient: false,
  };
  const tools = (detail && Array.isArray(detail.tools)) ? detail.tools : [];
  const isRemoteHttps = Boolean(server && /^https:\/\//i.test(String(server.url || '')) && !policy.localHostOnly);
  const section = el('div', 'mcp-detail-controls');

  if (isRemoteHttps) {
    section.appendChild(el('div', 'grouphead', 'Sign-in and team preset'));
    const authTone = oauth.needsSignIn ? 'warn' : oauth.signedIn ? 'ok' : 'info';
    const authRow = el('div', 'hc ' + authTone);
    authRow.appendChild(el('div', 'hi', oauth.needsSignIn ? MARK.warn : oauth.signedIn ? MARK.ok : 'i'));
    const authLabel = oauth.needsSignIn ? 'Needs sign-in' : oauth.signedIn ? 'Signed in' : 'Not signed in yet';
    const customBit = oauth.hasCustomClient ? ' &middot; Custom OAuth app saved' : '';
    authRow.appendChild(el('div', 'hm', esc(authLabel) + '<span>One sign-in in Switchboard serves every AI tool and connected machine' + customBit + '</span>'));

    const clientIdIn = addonsInput(oauth.hasCustomClient ? 'Saved (type to replace)' : 'Optional app ID', '');
    const clientSecretIn = addonsInput(oauth.hasCustomClient ? 'Saved (type to replace)' : 'Optional app secret', '');
    clientSecretIn.type = 'password';

    const signInLabel = (oauth.signedIn || oauth.needsSignIn) ? 'Re-sign in' : 'Sign in';
    const signInBtn = el('button', 'btn', signInLabel);
    signInBtn.type = 'button';
    signInBtn.addEventListener('click', async () => {
      signInBtn.disabled = true;
      signInBtn.textContent = 'Signing in...';
      try {
        const opts = {};
        if (clientIdIn.value.trim()) opts.clientId = clientIdIn.value.trim();
        if (clientSecretIn.value.trim()) opts.clientSecret = clientSecretIn.value.trim();
        await sb.mcpOAuthSignIn(server.name, opts);
        toast('Signed in to ' + (server.label || server.title || server.name) + '.', 'ok');
        if (onChanged) onChanged();
      } catch (e) {
        toast(mcpError(e), 'bad');
        signInBtn.disabled = false;
        signInBtn.textContent = signInLabel;
      }
    });

    const copyBtn = el('button', 'btn', 'Copy Preset');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      copyBtn.disabled = true;
      try {
        await sb.mcpPresetCopy(server.name);
        toast('Preset copied to the clipboard (without your personal sign-in).', 'ok');
      } catch (e) {
        toast(mcpError(e), 'bad');
      } finally {
        copyBtn.disabled = false;
      }
    });

    authRow.append(signInBtn, copyBtn);
    section.appendChild(authRow);

    const credsFoot = el('div', 'healthfoot');
    credsFoot.style.flexWrap = 'wrap';
    credsFoot.style.gap = 'var(--sp-3)';
    const saveCredsBtn = el('button', 'btn', 'Save credentials');
    saveCredsBtn.type = 'button';
    saveCredsBtn.addEventListener('click', async () => {
      saveCredsBtn.disabled = true;
      try {
        await sb.mcpOAuthSave(server.name, {
          clientId: clientIdIn.value.trim() || null,
          clientSecret: clientSecretIn.value.trim() || null,
        });
        clientIdIn.value = '';
        clientSecretIn.value = '';
        toast('Saved OAuth app credentials for ' + (server.label || server.title || server.name) + '.', 'ok');
        if (onChanged) onChanged();
      } catch (e) {
        toast(mcpError(e), 'bad');
      } finally {
        saveCredsBtn.disabled = false;
      }
    });
    credsFoot.append(
      fieldBox('Client ID (optional)', clientIdIn, { flex: '1 1 180px' }),
      fieldBox('Client Secret (optional)', clientSecretIn, { flex: '1 1 180px' }),
      saveCredsBtn,
    );
    section.appendChild(credsFoot);
  }

  section.appendChild(el('div', 'grouphead', 'Access and tool loading'));
  const myOn = policy.enabled !== false;
  const myRow = el('div', 'hc ' + (myOn ? 'ok' : 'off'));
  const sw = el('input', 'sw');
  sw.type = 'checkbox';
  sw.setAttribute('role', 'switch');
  sw.checked = myOn;
  sw.setAttribute('aria-checked', myOn ? 'true' : 'false');
  sw.setAttribute('aria-label', 'My sessions');
  sw.addEventListener('change', async () => {
    sw.disabled = true;
    try {
      await sb.mcpHubSetPolicy(server.name, { enabled: sw.checked });
      if (onChanged) onChanged();
    } catch (e) {
      toast(mcpError(e), 'bad');
      sw.disabled = false;
    }
  });
  myRow.appendChild(sw);
  myRow.appendChild(el('div', 'hm', 'My sessions<span>Allow this server in your interactive terminals and T3 Code threads on this computer and WSL.</span>'));
  section.appendChild(myRow);

  const workerBox = el('div');
  workerBox.appendChild(el('div', 'grouphead', 'Lend to workers'));
  const workerPills = el('div', 'cust-pills');
  const curWorkerMode = policy.localHostOnly ? 'off' : (policy.workerMode || 'off');
  for (const [modeId, modeLabel] of [['off', 'Off'], ['read-only', 'Read-only'], ['custom', 'Custom']]) {
    const active = curWorkerMode === modeId;
    const btn = el('button', 'cust-pill' + (active ? ' on' : ''), modeLabel);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (policy.localHostOnly && modeId !== 'off') {
      btn.disabled = true;
    } else {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await sb.mcpHubSetPolicy(server.name, { workerMode: modeId });
          if (onChanged) onChanged();
        } catch (e) {
          toast(mcpError(e), 'bad');
          btn.disabled = false;
        }
      });
    }
    workerPills.appendChild(btn);
  }
  workerBox.appendChild(workerPills);
  if (policy.localHostOnly) {
    workerBox.appendChild(el('div', 'qnote', 'Runs only on this computer, so remote workers cannot reach it.'));
  }
  section.appendChild(workerBox);

  const expBox = el('div');
  expBox.appendChild(el('div', 'grouphead', 'Tool loading'));
  const expPills = el('div', 'cust-pills');
  const curExp = policy.exposure || 'auto';
  for (const [expId, expLabel] of [['auto', 'Automatic'], ['direct', 'Direct'], ['search', 'On-demand search']]) {
    const active = curExp === expId;
    const btn = el('button', 'cust-pill' + (active ? ' on' : ''), expLabel);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await sb.mcpHubSetPolicy(server.name, { exposure: expId });
        if (onChanged) onChanged();
      } catch (e) {
        toast(mcpError(e), 'bad');
        btn.disabled = false;
      }
    });
    expPills.appendChild(btn);
  }
  expBox.appendChild(expPills);
  section.appendChild(expBox);

  if (tools.length) {
    const disabledSet = new Set(Array.isArray(policy.disabledTools) ? policy.disabledTools : []);
    const workerAllowedSet = new Set(Array.isArray(policy.workerAllowedTools) ? policy.workerAllowedTools : []);

    const ownerBox = el('div');
    ownerBox.appendChild(el('div', 'grouphead', 'Actions in My sessions (' + tools.length + ')'));
    const ownerList = el('div', 'mcp-choose');
    for (const t of tools) {
      const item = el('label', 'mcp-choose-item');
      const tick = el('input');
      tick.type = 'checkbox';
      tick.value = t.name;
      tick.checked = !disabledSet.has(t.name);
      tick.addEventListener('change', async () => {
        const next = new Set(disabledSet);
        if (tick.checked) next.delete(t.name);
        else next.add(t.name);
        tick.disabled = true;
        try {
          await sb.mcpHubSetPolicy(server.name, { disabledTools: [...next] });
          if (onChanged) onChanged();
        } catch (e) {
          toast(mcpError(e), 'bad');
          tick.disabled = false;
        }
      });
      item.appendChild(tick);
      const tag = t.readOnly ? ' (read-only)' : '';
      const desc = t.description ? '<small>' + esc(t.description.slice(0, 110)) + '</small>' : '';
      item.appendChild(el('span', null, esc(t.name + tag) + desc));
      ownerList.appendChild(item);
    }
    ownerBox.appendChild(ownerList);
    section.appendChild(ownerBox);

    if (curWorkerMode === 'custom') {
      const workerToolsBox = el('div');
      workerToolsBox.appendChild(el('div', 'grouphead', 'Allowed on workers (' + workerAllowedSet.size + ' of ' + tools.length + ')'));
      const workerList = el('div', 'mcp-choose');
      for (const t of tools) {
        const item = el('label', 'mcp-choose-item');
        const tick = el('input');
        tick.type = 'checkbox';
        tick.value = t.name;
        tick.checked = workerAllowedSet.has(t.name);
        tick.addEventListener('change', async () => {
          const next = new Set(workerAllowedSet);
          if (tick.checked) next.add(t.name);
          else next.delete(t.name);
          tick.disabled = true;
          try {
            await sb.mcpHubSetPolicy(server.name, { workerAllowedTools: [...next] });
            if (onChanged) onChanged();
          } catch (e) {
            toast(mcpError(e), 'bad');
            tick.disabled = false;
          }
        });
        item.appendChild(tick);
        item.appendChild(el('span', null, esc(t.name + (t.readOnly ? ' (read-only)' : ''))));
        workerList.appendChild(item);
      }
      workerToolsBox.appendChild(workerList);
      section.appendChild(workerToolsBox);
    }
  }

  return section;
}

/**
 * Folded "Import Preset" form on the MCP servers page so teammates can paste a shared
 * preset JSON string and click Sign in in one step without committing secrets.
 */
function mcpPresetImportBox(onImported) {
  const wrap = el('div', 'mcp-preset-import');
  const toggle = foldToggle('Import Preset', { row: false });
  const body = el('div', 'healthfoot fold-body');
  body.hidden = true;
  body.style.flexWrap = 'wrap';
  body.style.gap = 'var(--sp-3)';
  const presetIn = addonsInput('Paste a team preset JSON', '');
  const importBtn = el('button', 'btn', 'Import');
  importBtn.type = 'button';
  toggle.addEventListener('click', () => {
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', body.hidden ? 'false' : 'true');
  });
  importBtn.addEventListener('click', async () => {
    const raw = String(presetIn.value || '').trim();
    if (!raw) {
      toast('Paste a preset JSON string first.');
      return;
    }
    importBtn.disabled = true;
    try {
      const res = await sb.mcpPresetImport(raw);
      const label = (res && (res.label || res.name)) || 'MCP server';
      presetIn.value = '';
      body.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      toast('Imported preset for ' + label + '. Open Details to sign in.', 'ok');
      if (onImported) onImported();
    } catch (e) {
      toast(mcpError(e), 'bad');
    } finally {
      importBtn.disabled = false;
    }
  });
  body.append(fieldBox('Team preset JSON', presetIn, { flex: '2 1 280px' }), importBtn);
  wrap.append(toggle, body);
  return wrap;
}

/** Overview for any Browse item, with a tick per tool it can be installed into. */
function openMarketplaceOverviewModal(item, mcpClients, custClients, onInstalled) {
  const existing = $('#custOverviewModal');
  if (existing) existing.remove();

  const isMcp = String(item.kind || '').startsWith('mcp');
  const targetPool = isMcp ? mcpClients.filter((c) => c.available) : custClients;
  const selectedIds = new Set(targetPool.map((c) => c.id));

  const backdrop = el('div', 'cust-modal-backdrop');
  backdrop.id = 'custOverviewModal';
  const modal = el('div', 'cust-modal');

  const head = el('div', 'cust-modal-head');
  const initials = String(item.title || item.label || item.name || 'P').trim().slice(0, 2).toUpperCase();
  head.appendChild(el('div', isMcp ? 'mkt-icon mcp' : 'mkt-icon', esc(initials)));
  const headText = el('div', 'mkt-title-wrap');
  headText.appendChild(el('div', 'mkt-title', esc(item.title || item.label || item.name) + (item.version ? ' <span class="mkt-sub">v' + esc(item.version) + '</span>' : '')));
  const metaBits = [esc(item.kind || 'plugin')];
  if (item.author) metaBits.push('Author: ' + esc(item.author));
  if (item.category) metaBits.push('Category: ' + esc(item.category));
  headText.appendChild(el('div', 'mkt-sub', metaBits.join(' &middot; ')));
  head.appendChild(headText);
  const closeBtn = el('button', 'btn ghost', '&#10005;');
  closeBtn.addEventListener('click', () => backdrop.remove());
  head.appendChild(closeBtn);
  modal.appendChild(head);

  const body = el('div', 'cust-modal-body');
  if (item.sources && item.sources.length) {
    const srcRow = el('div', 'mkt-badges');
    for (const src of item.sources) {
      srcRow.appendChild(el('span', 'src-pill ' + esc(src), 'Verified: ' + esc(marketplaceSourceLabel(src))));
    }
    body.appendChild(srcRow);
  }

  body.appendChild(el('div', null, esc(item.description || 'No additional description provided.')));

  if (item.skills && item.skills.length) {
    const skBox = el('div');
    skBox.appendChild(el('div', 'grouphead', 'Included Skills (' + item.skills.length + ')'));
    const skChips = el('div', 'cust-pills');
    for (const s of item.skills) {
      skChips.appendChild(el('span', 'cust-badge muted', '/' + esc(s)));
    }
    skBox.appendChild(skChips);
    body.appendChild(skBox);
  }

  if (item.suggestedPrompts && item.suggestedPrompts.length) {
    const prBox = el('div');
    prBox.appendChild(el('div', 'grouphead', 'Suggested Workflows'));
    for (const p of item.suggestedPrompts) {
      prBox.appendChild(el('div', 'qnote', '&bull; ' + esc(p)));
    }
    body.appendChild(prBox);
  }

  if (item.url || item.command || item.repository) {
    const techBox = el('div', 'qnote');
    if (item.url) techBox.innerHTML += '<div><b>Endpoint:</b> ' + esc(item.url) + '</div>';
    if (item.command) techBox.innerHTML += '<div><b>Command:</b> ' + esc(item.command) + '</div>';
    if (item.repository) {
      const repoBtn = el('button', 'linkbtn', 'Open repository (' + esc(item.repository) + ')');
      repoBtn.addEventListener('click', () => sb.openExternal(item.repository));
      techBox.appendChild(repoBtn);
    }
    body.appendChild(techBox);
  }

  if (isMcp && typeof mcpHubControlsSection === 'function') {
    const hubHolder = el('div');
    const reloadHub = async () => {
      let detail = null;
      if (typeof sb !== 'undefined' && sb.mcpHubDetails) {
        try {
          detail = await sb.mcpHubDetails(item.name, { live: true });
        } catch {
          detail = null;
        }
      }
      hubHolder.replaceChildren(mcpHubControlsSection(item, detail, () => {
        reloadHub();
        if (typeof renderMcp === 'function') renderMcp();
      }));
    };
    hubHolder.appendChild(mcpHubControlsSection(item, null, () => {
      reloadHub();
      if (typeof renderMcp === 'function') renderMcp();
    }));
    body.appendChild(hubHolder);
    if (typeof sb !== 'undefined' && sb.mcpHubDetails) reloadHub();
  }

  const targetBox = el('div');
  targetBox.appendChild(el('div', 'grouphead', 'Install into these tools (' + targetPool.length + ' can take it)'));
  const targetPills = el('div', 'cust-pills');
  for (const c of targetPool) {
    const suffix = c.accountCount > 1 ? ' (' + c.accountCount + ' accounts)' : '';
    const pill = el('button', 'cust-pill on', MARK.ok + ' ' + esc(c.name + suffix));
    pill.type = 'button';
    pill.addEventListener('click', () => {
      if (selectedIds.has(c.id)) {
        selectedIds.delete(c.id);
        pill.className = 'cust-pill';
        pill.innerHTML = '+ ' + esc(c.name + suffix);
      } else {
        selectedIds.add(c.id);
        pill.className = 'cust-pill on';
        pill.innerHTML = MARK.ok + ' ' + esc(c.name + suffix);
      }
    });
    targetPills.appendChild(pill);
  }
  targetBox.appendChild(targetPills);
  body.appendChild(targetBox);
  modal.appendChild(body);

  const foot = el('div', 'cust-modal-foot');
  const cancelBtn = el('button', 'btn', 'Cancel');
  cancelBtn.addEventListener('click', () => backdrop.remove());
  const installBtn = el('button', 'btn primary', isMcp ? 'Add to the chosen tools' : 'Install into the chosen tools');
  installBtn.addEventListener('click', async () => {
    const chosen = [...selectedIds];
    if (!chosen.length) {
      toast('Choose at least one tool first.');
      return;
    }
    installBtn.disabled = true;
    installBtn.textContent = 'Installing...';
    try {
      if (isMcp) {
        // The same way in as everywhere else, with its one line per tool on MCP servers.
        backdrop.remove();
        await mcpAddToMyTools(item.name, chosen, null);
        return;
      } else {
        const res = await sb.customizationsInstall({
          target: item.name,
          clients: chosen,
        });
        toast('Installed ' + (item.title || res.name) + ' into ' + (res.clients || []).length + ' tools.', 'ok');
      }
      backdrop.remove();
      if (onInstalled) onInstalled();
    } catch (e) {
      toast(mcpError(e), 'bad');
      installBtn.disabled = false;
      installBtn.textContent = isMcp ? 'Add to the chosen tools' : 'Install into the chosen tools';
    }
  });
  foot.appendChild(cancelBtn);
  foot.appendChild(installBtn);
  modal.appendChild(foot);
  backdrop.appendChild(modal);
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) backdrop.remove();
  });
  document.body.appendChild(backdrop);
}

// Close any open tool popovers when clicking elsewhere in the window.
document.addEventListener('click', () => {
  document.querySelectorAll('.cust-pop.open').forEach((n) => n.classList.remove('open'));
});

// One line saying whether every tool's rules file matches the rule sources.
// "in step" counts only files Switchboard writes; a Claude account that reads the
// sources straight from its rules folder is counted separately. With no sources the
// answer is marked `off`, and the page shows "Set up" in place of a command to type.
function rulesSourceSummary(st) {
  if (!st) return { tone: 'info', text: 'Could not read the rules state.' };
  if (st.error) return { tone: 'bad', text: st.error };
  const sources = st.sources || [];
  if (!sources.length) return { tone: 'info', off: true, title: 'Shared rules: off.', text: 'Each tool reads its own rules file (CLAUDE.md, AGENTS.md).' };
  const targets = st.targets || [];
  const written = targets.filter((t) => t.action !== 'skip');
  const behind = written.filter((t) => t.action !== 'same').length;
  const direct = targets.length - written.length;
  const parts = [sources.length + ' source file' + (sources.length === 1 ? '' : 's')];
  parts.push(behind ? behind + ' of ' + written.length + ' rules files out of step' : 'all ' + written.length + ' rules files in step');
  if (direct) parts.push(direct + ' Claude account' + (direct === 1 ? ' reads' : 's read') + ' the sources directly');
  // Still synced, but outside the folder a backup carries, so worth a warning.
  const outside = (st.outsideSharedFolder || []).length;
  if (outside) parts.push(outside + ' outside the shared AI folder');
  return { tone: behind || outside ? 'warn' : 'ok', text: parts.join(' · ') };
}

// One line saying whether every tool's skills folder holds the shared AI folder's
// skills. Skipped folders (the shared folder itself, a link to a skill) are not
// counted as out of step, because nothing needs writing there.
function skillsSyncSummary(st) {
  if (!st) return { tone: 'info', text: 'Could not read the skills state.' };
  if (st.error) return { tone: 'bad', text: st.error };
  if (st.off) return { tone: 'info', text: 'Off: ' + st.off + '. Put a folder per skill in the shared AI folder\'s skills folder to copy it to every tool.' };
  const skills = st.skills || [];
  const targets = st.targets || [];
  const pending = targets.filter((t) => t.action !== 'same' && t.action !== 'skip');
  const failed = targets.filter((t) => t.action === 'failed').length;
  const kept = targets.filter((t) => t.keepAs).length;
  const parts = [skills.length + ' shared skill' + (skills.length === 1 ? '' : 's')];
  parts.push(pending.length ? pending.length + ' cop' + (pending.length === 1 ? 'y' : 'ies') + ' to update' : 'every copy in step');
  if (kept) parts.push(kept + ' hand-kept cop' + (kept === 1 ? 'y' : 'ies') + ' to set aside first');
  const central = (st.overridesCentral || []).length;
  if (central) parts.push(central + ' also in Switchboard\'s own store, where the shared copy wins');
  if (failed) parts.push(failed + ' could not be written');
  return { tone: failed ? 'bad' : pending.length || central ? 'warn' : 'ok', text: parts.join(' · ') };
}

/**
 * What an empty list on Add-ons says. A list with nothing in it at all says what it is for
 * (and offers its one button); a list a filter emptied says only that nothing matches, so
 * nobody reads a search miss as "you have none" or the other way round.
 */
function addonsEmptyText(kind, filter) {
  const typed = String(filter || '').trim();
  const NONE = {
    plugins: ['No plugins yet.', 'Plugins add ready-made skills to your tools.'],
    skills: ['No skills yet.', 'Make one with the boxes below, or add one from Browse.'],
    mcp: ['No MCP servers yet.', 'An MCP server lets your AI tools use another service, such as Jira.'],
    agents: ['No custom agents yet.', 'A custom agent is a helper with its own instructions that a tool can hand part of a job to. Switchboard lists the ones it finds in each tool\'s agents folder.'],
    rules: ['No rules file to show yet.', 'None of your AI tools that read a rules file is on this computer. Install one under Tools, Command-line tools.'],
    scheduled: ['No scheduled prompts yet.', 'Adding one below only saves it, ready for when Switchboard can run it.'],
    market: ['No ready-made skills or plugins to show.', 'Switchboard reads them from the catalogues your AI tools keep on this computer, and from its own short list.'],
    catalog: ['No MCP servers to show.', 'Switchboard\'s list of MCP servers could not be read.'],
  };
  const MATCH = {
    plugins: 'No plugins match',
    skills: 'No skills match',
    mcp: 'No MCP servers match',
    agents: 'No custom agents match',
    rules: 'No rules files match',
    scheduled: 'No scheduled prompts match',
    market: 'No skills or plugins match',
    catalog: 'No MCP servers match',
  };
  if (filter === true || typed) {
    return { title: MATCH[kind] || 'Nothing matches', text: typed && filter !== true ? 'Nothing matches "' + typed + '".' : 'Nothing matches what you typed or chose.' };
  }
  const [title, text] = NONE[kind] || ['Nothing here yet.', ''];
  return { title, text };
}

/** One empty-state row: what the list is for, or that nothing matches, and at most one button. */
function addonsEmptyRow(kind, filter, button) {
  const t = addonsEmptyText(kind, filter);
  // A filter emptied the list, so the button for an empty one would be beside the point.
  const useButton = button && !(filter === true || String(filter || '').trim()) ? button : null;
  return emptyState(esc(t.title) + (t.text ? ' ' + esc(t.text) : ''), useButton);
}

// Whether the Set up box under "Shared rules: off." is open. It closes after a rule file
// is chosen or on Cancel, and lasts while the window is open.
let rulesSetupOpen = false;

/**
 * What the Set up box says, from core's plan (core/rules-sync.js planRulesSetup), which
 * carries its own words: a heading, one line per rules file the first sync would write,
 * and, only when a file really is replaced, the sentence saying so. Nothing has changed
 * when this is shown. A plan that could not be read says so, rather than claiming that no
 * file would change.
 */
function rulesSetupView(plan) {
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.items)) {
    return { title: 'Turning on shared rules', items: [], empty: 'Switchboard could not work out which rules files would change. Cancel and try Set up again.', warning: null, note: '', failed: true };
  }
  return { title: plan.title, items: plan.items, empty: plan.empty || null, warning: plan.warning || null, note: plan.note || '', failed: false };
}

/** Open the Set up box and bring it into view. "Add..." on an empty rule file list comes here too. */
function openRulesSetup() {
  rulesSetupOpen = true;
  renderMcp().then(() => {
    const box = document.querySelector('#tab-mcp .rules-setup');
    if (box && box.scrollIntoView) box.scrollIntoView({ block: 'nearest' });
  });
}

/**
 * Shared rules with no rule file yet: say that each tool reads its own file, and offer
 * "Set up". Set up lists what will change before anything does, then hands over to the
 * same way of adding a rule file the Shared AI folder card has (sb.rulesAddSource).
 */
function rulesSetupRow() {
  const t = rulesSourceSummary({ sources: [] });
  const row = el('div', 'hc info');
  row.appendChild(el('div', 'hi', 'i'));
  row.appendChild(el('div', 'hm', esc(t.title) + '<span>' + esc(t.text) + '</span>'));
  if (!rulesSetupOpen) {
    const setUp = el('button', 'btn primary', 'Set up');
    setUp.type = 'button';
    setUp.addEventListener('click', openRulesSetup);
    row.appendChild(setUp);
  }
  return row;
}

function rulesSetupBox(plan) {
  const view = rulesSetupView(plan);
  const box = el('div', 'rules-setup');
  box.appendChild(el('b', null, esc(view.title)));
  if (view.empty) {
    box.appendChild(el('div', 'qnote', esc(view.empty)));
  } else {
    const list = el('ul');
    for (const item of view.items) list.appendChild(el('li', null, esc(item)));
    box.appendChild(list);
  }
  if (view.warning) box.appendChild(el('div', 'rules-setup-warn', esc(view.warning)));
  if (view.note) box.appendChild(el('div', 'qnote', esc(view.note)));
  const actions = el('div', 'rules-setup-actions');
  const choose = el('button', 'btn primary', 'Choose a rule file...');
  choose.type = 'button';
  // With no plan, nothing says what would change, so nothing may be changed yet.
  if (view.failed) choose.disabled = true;
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    try {
      const r = await sb.rulesAddSource();
      if (r && r.ok) {
        rulesSetupOpen = false;
        toast('Rule file added and synced to every tool.', 'ok');
      } else failureNote(r);
    } catch (e) {
      toast(mcpError(e), 'bad');
    } finally {
      renderMcp();
    }
  });
  const cancel = el('button', 'btn', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => { rulesSetupOpen = false; renderMcp(); });
  actions.append(choose, cancel);
  box.appendChild(actions);
  return box;
}

/**
 * A warning row for each tool whose MCP list could not be read (core's line), above the
 * rows, which show that tool as not known for each server it was not read to have.
 */
function mcpUnreadableRows(list) {
  return (Array.isArray(list) ? list : []).map((u) => {
    const row = el('div', 'hc warn');
    row.appendChild(el('div', 'hi', MARK.warn));
    row.appendChild(el('div', 'hm', esc(u.line)));
    return row;
  });
}

// Whether the folded row of MCP tools that are not on this computer is open.
let mcpMissingOpen = false;

/**
 * The tools that take MCP servers but are not on this computer, folded under one row so
 * the page opens on what the person has. Each keeps its "Get it" inside.
 */
function mcpMissingShelf(missing) {
  const wrap = el('div', 'tool-shelf-wrap');
  const count = missing.length;
  const { toggle, list } = foldRow(mcpMissingOpen, {
    label: count + (count === 1 ? ' more tool that takes' : ' more tools that take') + ' MCP servers',
    hint: missing.map((c) => c.name).join(', '),
    onToggle: (nowOpen) => { mcpMissingOpen = nowOpen; },
  });
  for (const c of missing) {
    const row = el('div', 'hc info');
    row.appendChild(el('div', 'hi', 'i'));
    row.appendChild(el('div', 'hm', esc(c.name) + '<span>Not installed on this computer.</span>'));
    if (c.site) {
      const get = el('button', 'btn', 'Get it');
      get.addEventListener('click', () => sb.openExternal(c.site));
      row.appendChild(get);
    }
    list.appendChild(row);
  }
  wrap.append(toggle, list);
  return wrap;
}

/** A text box for an Add-ons form, with the look every form box on these pages shares. */
function addonsInput(placeholder, flex) {
  const input = el('input');
  input.placeholder = placeholder;
  // input.style.cssText = 'font:inherit;padding:var(--sp-3) var(--sp-4);border:1px solid var(--line);border-radius:6px;min-width:120px;max-width:100%' + (flex ? ';flex:' + flex : '');
  // The window's one text box (.input). An inline font:inherit beat the labelled box's own
  // size and left typed text at the label's small size.
  input.className = 'input';
  if (flex) input.style.flex = flex;
  return input;
}

async function renderMcp() {
  const seq = beginRender('mcp');
  const realPanel = $('#tab-mcp');
  if (!realPanel.children.length) {
    realPanel.innerHTML = '<div class="empty">Loading add-ons&hellip;</div>';
  }
  const [state, cust, sharedState, setupPlan] = await Promise.all([
    sb.mcpState(),
    sb.customizationsState ? sb.customizationsState().catch(() => null) : Promise.resolve(null),
    mcpView === 'rules' && sb.sharedFolderState ? sb.sharedFolderState().catch(() => null) : Promise.resolve(null),
    // Asked for only while the Set up box is open: it reads every tool's rules file.
    // A plan that cannot be read is null, and the box says so rather than "nothing changes".
    mcpView === 'rules' && rulesSetupOpen && sb.rulesSetupPlan ? sb.rulesSetupPlan().catch(() => null) : Promise.resolve(null),
  ]);
  if (!isCurrentRender('mcp', seq)) return;
  const servers = state.servers;
  const clients = state.clients;
  const local = state.local || [];

  const panel = el('div');
  panel.appendChild(tabSubtabs('mcp', 'mcp:' + mcpView));
  const usable = clients.filter((c) => c.available);
  const missing = clients.filter((c) => !c.available);
  const custClients = (cust && Array.isArray(cust.clients) ? cust.clients : usable).filter((c) => c.available);

  if (mcpView === 'browse') {
    realPanel.replaceChildren(...panel.childNodes);
    await renderAddonsBrowse(realPanel, usable, custClients);
    return;
  }

  if (mcpView === 'automations') {
    realPanel.replaceChildren(...panel.childNodes);
    await renderCustomizationsAutomations(realPanel);
    return;
  }

  // The tools a skill or plugin can go into, as one strip. Its Browse button went: the
  // plugins list offers Browse when it is empty, and one button is enough.
  if (mcpView === 'skills' && custClients.length) {
    const strip = el('div', 'hc info');
    strip.appendChild(el('div', 'hi', MARK.ok));
    const names = custClients.map((c) => esc(c.name) + esc(toolAccountsSuffix(c))).join(' &middot; ');
    strip.appendChild(el('div', 'hm', 'Your AI tools (' + custClients.length + ')<span>' + names + ' &middot; A tool or account you add to Switchboard appears here by itself.</span>'));
    panel.appendChild(strip);
  }

  const pluginsList = (cust && Array.isArray(cust.plugins)) ? cust.plugins : [];
  const skillsList = (cust && Array.isArray(cust.skills)) ? cust.skills : [];
  const rulesList = (cust && cust.rules && Array.isArray(cust.rules.instructionFiles)) ? cust.rules.instructionFiles : [];
  const agentsList = (cust && Array.isArray(cust.agents)) ? cust.agents : [];

  const query = String(custInstalledQuery[mcpView] ?? '');
  const qLower = query.trim().toLowerCase();
  const matchesQuery = (text) => !qLower || String(text || '').toLowerCase().includes(qLower);

  // The search box filters the long lists. Each kind of add-on has its own sub-page now,
  // so the old filter buttons (All Installed, Plugins, Skills, Rules & Agents, MCP Servers)
  // are gone; the rules page is short enough to need no search. A list with nothing in it
  // has nothing to filter, so the box waits until there is something (or a search typed).
  const hasItems = mcpView === 'mcp' ? servers.length > 0 : (pluginsList.length + skillsList.length) > 0;
  if (mcpView !== 'rules' && (hasItems || qLower)) {
    const toolbar = el('div', 'cust-toolbar');
    const searchIn = el('input', 'cust-search');
    searchIn.placeholder = mcpView === 'mcp' ? 'Filter MCP servers...' : 'Filter skills and plugins...';
    searchIn.value = query;
    searchIn.addEventListener('input', () => {
      custInstalledQuery[mcpView] = searchIn.value;
      renderMcp();
    });
    toolbar.appendChild(searchIn);
    panel.appendChild(toolbar);
  }

  // 1. Installed Plugins section
  if (mcpView === 'skills') {
    const filteredPlugins = pluginsList.filter((p) => matchesQuery([p.name, p.title, p.description, ...(p.skills || [])].join(' ')));
    panel.appendChild(el('div', 'grouphead', 'Plugins (' + filteredPlugins.length + ')'));
    if (!filteredPlugins.length) {
      const browse = el('button', 'btn primary', 'Browse');
      browse.type = 'button';
      browse.addEventListener('click', () => openTab('mcp:browse-plugins'));
      panel.appendChild(addonsEmptyRow('plugins', pluginsList.length ? query : '', browse));
    }
    for (const p of filteredPlugins) {
      const row = el('div', 'hc ok');
      row.appendChild(el('div', 'hi', MARK.ok));
      const bits = ['v' + esc(p.version || '1.0.0')];
      if (p.skills && p.skills.length) bits.push('skills: ' + esc(p.skills.join(', ')));
      if (p.description) bits.push(esc(p.description.slice(0, 140)));
      row.appendChild(el('div', 'hm', esc(p.title || p.name) + '<span>' + bits.join(' &middot; ') + '</span>'));
      row.appendChild(customizationProviderControl(p, custClients, async (client, nextEnabled, btn, opts) => {
        btn.disabled = true;
        try {
          for (const sk of (p.skills || [])) {
            await sb.customizationsSetSkill(sk, client.id, nextEnabled);
          }
          if (!opts || !opts.silent) {
            toast('Turned ' + (p.title || p.name) + (nextEnabled ? ' on' : ' off') + ' in ' + client.name + '.', 'ok');
          }
        } catch (e) {
          toast(mcpError(e), 'bad');
        } finally {
          if (!opts || !opts.silent) renderMcp();
        }
      }, renderMcp));
      panel.appendChild(row);
    }
  }

  // 2. Installed skills section
  if (mcpView === 'skills') {
    const filteredSkills = skillsList.filter((s) => {
      if (custSkillFilter === 'custom' && s.builtin) return false;
      if (custSkillFilter === 'builtin' && !s.builtin) return false;
      return matchesQuery([s.name, s.title, s.description].join(' '));
    });

    const skHead = el('div', 'cust-sec-head');
    skHead.appendChild(el('div', 'grouphead', 'Skills (' + filteredSkills.length + ')'));
    // The kind buttons sort a list; with no skills at all there is nothing to sort.
    if (skillsList.length) {
      const skSubPills = el('div', 'cust-pills');
      for (const [fId, fLabel] of [
        ['all', 'All (' + skillsList.length + ')'],
        ['custom', 'Custom / Global (' + skillsList.filter((s) => !s.builtin).length + ')'],
        ['builtin', 'Built-in (' + skillsList.filter((s) => s.builtin).length + ')'],
      ]) {
        const b = el('button', 'cust-pill' + (custSkillFilter === fId ? ' on' : ''), fLabel);
        b.type = 'button';
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          custSkillFilter = fId;
          renderMcp();
        });
        skSubPills.appendChild(b);
      }
      skHead.appendChild(skSubPills);
    }
    panel.appendChild(skHead);
    panel.appendChild(el('p', 'panelnote', 'Saved instructions an AI tool runs when you type a slash and the name.'));

    // Skills from the shared AI folder: filled in once the dry run answers.
    const skSyncRow = el('div', 'hc info');
    skSyncRow.appendChild(el('div', 'hi', 'i'));
    const skSyncText = el('div', 'hm', 'Skills from the shared AI folder<span>Checking...</span>');
    skSyncRow.appendChild(skSyncText);
    panel.appendChild(skSyncRow);
    sb.skillsSyncState().then((st) => {
      const t = skillsSyncSummary(st);
      skSyncRow.className = 'hc ' + t.tone;
      skSyncRow.firstChild.innerHTML = t.tone === 'ok' ? MARK.ok : 'i';
      skSyncText.innerHTML = 'Skills from the shared AI folder<span>' + esc(t.text) + '</span>';
      if (st && !st.off && !st.error) {
        const syncBtn = el('button', 'btn', 'Sync now');
        syncBtn.addEventListener('click', async () => {
          syncBtn.disabled = true;
          try {
            const r = await sb.skillsSync();
            // const failed = r && Array.isArray(r.targets) ? r.targets.filter((x) => x.action === 'failed') : [];
            // toast(r && r.error ? r.error
            //   : failed.length ? 'Could not write ' + failed.length + ' skill cop' + (failed.length === 1 ? 'y' : 'ies') + ': ' + failed.map((x) => x.path).join(', ')
            //   : 'Skills synced to every tool.', r && r.error ? 'bad' : 'ok');
            const failure = syncFailure(r, SKILL_COPIES);
            toast(failure ?? 'Skills synced to every tool.', failure ? 'bad' : 'ok');
          } catch (e) {
            toast(mcpError(e), 'bad');
          } finally {
            renderMcp();
          }
        });
        skSyncRow.appendChild(syncBtn);
      }
    }).catch(() => { skSyncText.innerHTML = 'Skills from the shared AI folder<span>Could not read the skills state.</span>'; });

    if (!filteredSkills.length) {
      // The kind buttons are a filter too: "Built-in" with none built in is a miss, not "no skills".
      const narrowed = skillsList.length ? (query.trim() || custSkillFilter !== 'all' ? (query.trim() || true) : '') : '';
      panel.appendChild(addonsEmptyRow('skills', narrowed));
    }
    for (const s of filteredSkills) {
      panel.appendChild(customizationSkillRow(s, custClients, renderMcp));
    }

    const skillFoot = el('div', 'healthfoot');
    skillFoot.style.flexWrap = 'wrap';
    skillFoot.style.gap = 'var(--sp-3)';
    // const sName = addonsInput('Short name, such as code-audit', '1 1 200px');
    // const sDesc = addonsInput('What it does, in one line', '2 1 240px');
    const sName = addonsInput('For example code-audit', '');
    const sDesc = addonsInput('One line', '');
    const sAdd = el('button', 'btn', '+ Create skill in every tool');
    sAdd.addEventListener('click', async () => {
      try {
        await sb.customizationsSaveSkill({
          name: sName.value,
          description: sDesc.value,
          body: '# ' + sName.value + '\n\n' + sDesc.value + '\n',
          clients: custClients.map((c) => c.id),
        });
        toast('Created the skill /' + sName.value.trim() + ' in ' + custClients.length + ' tools.', 'ok');
        renderMcp();
      } catch (e) {
        toast(mcpError(e), 'bad');
      }
    });
    // skillFoot.appendChild(sName);
    // skillFoot.appendChild(sDesc);
    skillFoot.appendChild(fieldBox('Short name', sName, { flex: '1 1 200px' }));
    skillFoot.appendChild(fieldBox('What it does', sDesc, { flex: '2 1 240px' }));
    skillFoot.appendChild(sAdd);
    panel.appendChild(skillFoot);
  }

  // 3. Rules: shared rules, the shared AI folder and its rule file list, each tool's
  // rules file, and custom agents.
  if (mcpView === 'rules') {
    panel.appendChild(el('div', 'grouphead', 'Shared rules'));
    // panel.appendChild(el('p', 'panelnote', 'The instructions each AI tool reads when it starts (CLAUDE.md, AGENTS.md), built from one set of files you choose.'));
    // The shared folder answer already carries the rule file list, so a computer with
    // none gets "Set up" at once instead of a line that says "Checking..." first.
    const knownOff = Boolean(sharedState && Array.isArray(sharedState.rulesSources) && !sharedState.rulesSources.length);
    if (knownOff) {
      panel.appendChild(rulesSetupRow());
      if (rulesSetupOpen) panel.appendChild(rulesSetupBox(setupPlan));
    } else {
      // Whether every tool's rules file matches the rule files: filled in once the dry run
      // answers, so the tab never waits on it.
      const srcRow = el('div', 'hc info');
      srcRow.appendChild(el('div', 'hi', 'i'));
      const srcText = el('div', 'hm', 'Built from your rule files<span>Checking...</span>');
      srcRow.appendChild(srcText);
      panel.appendChild(srcRow);
      sb.rulesState().then((st) => {
        const t = rulesSourceSummary(st);
        if (t.off) {
          // The shared folder answer did not arrive, so Set up was not drawn above: with
          // it open, the box is drawn here, or pressing Set up would only hide its button.
          const setupRow = rulesSetupRow();
          srcRow.replaceWith(setupRow);
          if (rulesSetupOpen) setupRow.after(rulesSetupBox(setupPlan));
          return;
        }
        srcRow.className = 'hc ' + t.tone;
        srcRow.firstChild.innerHTML = t.tone === 'ok' ? MARK.ok : 'i';
        srcText.innerHTML = 'Built from your rule files<span>' + esc(t.text) + '</span>';
        if (st && st.sources && st.sources.length) {
          const syncBtn = el('button', 'btn', 'Sync now');
          syncBtn.addEventListener('click', async () => {
            syncBtn.disabled = true;
            try {
              const r = await sb.rulesSync();
              // const failed = r && Array.isArray(r.targets) ? r.targets.filter((t) => t.action === 'failed') : [];
              // toast(r && r.error ? r.error
              //   : failed.length ? 'Could not write ' + failed.length + ' rules file' + (failed.length === 1 ? '' : 's') + ': ' + failed.map((t) => t.file).join(', ')
              //   : 'Rules synced to every tool.', r && r.error ? 'bad' : 'ok');
              const failure = syncFailure(r, RULES_FILES);
              toast(failure ?? 'Rules synced to every tool.', failure ? 'bad' : 'ok');
            } catch (e) {
              toast(mcpError(e), 'bad');
            } finally {
              renderMcp();
            }
          });
          srcRow.appendChild(syncBtn);
        }
      }).catch(() => { srcText.innerHTML = 'Built from your rule files<span>Could not read the rules state.</span>'; });
    }
    // The shared AI folder is chosen here and nowhere else; Settings, Backup links here.
    if (sharedState) panel.appendChild(sharedFolderSection(sharedState));
    // What shared rules are, at the end of their section rather than above it (noteUnderContent).
    panel.appendChild(noteUnderContent('The instructions each AI tool reads when it starts (CLAUDE.md, AGENTS.md), built from one set of files you choose.'));
    panel.appendChild(el('div', 'grouphead', 'Each tool\'s rules file (' + rulesList.length + ')'));
    if (!rulesList.length) {
      const tools = el('button', 'btn', 'Open Tools');
      tools.type = 'button';
      tools.addEventListener('click', () => openTab('providers'));
      panel.appendChild(addonsEmptyRow('rules', '', tools));
    }
    for (const rf of rulesList) {
      const row = el('div', 'hc ' + (rf.exists ? 'ok' : 'info'));
      row.appendChild(el('div', 'hi', rf.exists ? MARK.ok : 'i'));
      const summary = rf.exists
        ? rf.sizeBytes + ' bytes' + (rf.preview ? ' &middot; ' + esc(rf.preview.slice(0, 110)) : '')
        : 'Not created yet in ' + esc(rf.path);
      row.appendChild(el('div', 'hm', esc(rf.clientName) + ' (' + esc(rf.fileName) + ')<span>' + summary + '</span>'));
      // It opens the file itself, so it says so, and a file that is not there yet has
      // nothing to open.
      if (rf.exists) {
        const openBtn = el('button', 'btn', 'Open file');
        openBtn.addEventListener('click', () => sb.openPath(rf.path));
        row.appendChild(openBtn);
      }
      panel.appendChild(row);
    }

    panel.appendChild(el('div', 'grouphead', 'Custom agents (' + agentsList.length + ')'));
    if (!agentsList.length) panel.appendChild(addonsEmptyRow('agents', ''));
    for (const a of agentsList) {
      const row = el('div', 'hc ok');
      row.appendChild(el('div', 'hi', MARK.ok));
      row.appendChild(el('div', 'hm', esc(a.title || a.name) + '<span>model: ' + esc(a.model || 'inherit') + (a.description ? ' &middot; ' + esc(a.description) : '') + '</span>'));
      row.appendChild(customizationProviderControl(a, custClients, async (client, nextEnabled, btn, opts) => {
        btn.disabled = true;
        try {
          await sb.customizationsSetAgent(a.name, client.id, nextEnabled);
          if (!opts || !opts.silent) {
            toast('Turned the agent ' + a.name + (nextEnabled ? ' on' : ' off') + ' in ' + client.name + '.', 'ok');
          }
        } catch (e) {
          toast(mcpError(e), 'bad');
        } finally {
          if (!opts || !opts.silent) renderMcp();
        }
      }, renderMcp));
      panel.appendChild(row);
    }
  }

  // 4. MCP servers section
  if (mcpView === 'mcp') {
    if (mcpLastAdd) {
      panel.insertBefore(mcpAddResultBox(mcpLastAdd, () => { mcpLastAdd = null; renderMcp(); }), panel.children[1] || null);
    }
    const filteredServers = servers.filter((s) => matchesQuery([s.name, s.label, s.title, s.description, s.url, s.command].join(' ')));
    panel.appendChild(el('div', 'grouphead', 'MCP servers (' + filteredServers.length + ')'));
    // // "Add one here" only where the page can: with no tool that takes MCP servers there is
    // // no way to add one, and the line under it says why.
    // panel.appendChild(el('p', 'panelnote', usable.length
    //   ? 'Connections that let an AI tool use another service, such as Jira. Add one here and switch it on for the tools you choose.'
    //   : 'Connections that let an AI tool use another service, such as Jira.'));
    if (!usable.length) panel.appendChild(el('div', 'empty', 'No tool that takes MCP servers was found on this computer.'));
    for (const row of mcpUnreadableRows(state.unreadable)) panel.appendChild(row);

    if (!filteredServers.length && usable.length) {
      const go = el('button', 'btn primary', 'Browse');
      go.type = 'button';
      go.addEventListener('click', () => openTab('mcp:browse-mcp'));
      panel.appendChild(addonsEmptyRow('mcp', servers.length ? query : '', go));
    }

    const localNames = new Set(local.map((s) => s.name));
    for (const s of filteredServers) {
      panel.appendChild(mcpRow(s, usable, renderMcp, { forgettable: localNames.has(s.name), togglable: true }));
    }
    // What an MCP server is, under the list rather than above it (noteUnderContent). "Add one
    // here" only where the page can: with no tool that takes MCP servers there is no way to
    // add one, and the line above it says why.
    panel.appendChild(noteUnderContent(usable.length
      ? 'Connections that let an AI tool use another service, such as Jira. Add one here and switch it on for the tools you choose.'
      : 'Connections that let an AI tool use another service, such as Jira.'));

    // With a tool here, the ones that are not wait in a folded row; with none, they are the
    // way forward, so they stay open.
    if (missing.length && usable.length) panel.appendChild(mcpMissingShelf(missing));
    else {
      for (const c of missing) {
        const row = el('div', 'hc info');
        row.appendChild(el('div', 'hi', 'i'));
        row.appendChild(el('div', 'hm', esc(c.name) + '<span>Not installed on this computer.</span>'));
        if (c.site) {
          const get = el('button', 'btn', 'Get it');
          get.addEventListener('click', () => sb.openExternal(c.site));
          row.appendChild(get);
        }
        panel.appendChild(row);
      }
    }

    // Your own server: put on Switchboard's list, then into your tools in the same press.
    if (usable.length) {
      panel.appendChild(el('div', 'grouphead', 'Add your own'));
      const foot = el('div', 'healthfoot mcp-add-form');
      // Bases wide enough that no hint is cut off in the narrow window: name and address
      // share the first line, arguments and the buttons the second.
      // const nameIn = addonsInput('Name, such as my-tracker', '1 1 180px');
      // const urlIn = addonsInput('https://.../mcp, or a command', '2 1 280px');
      // const argsIn = addonsInput('Arguments for a command (optional)', '1 1 240px');
      // foot.append(nameIn, urlIn, argsIn);
      const nameIn = addonsInput('For example my-tracker', '');
      const urlIn = addonsInput('https://.../mcp or a command', '');
      const argsIn = addonsInput('For a command', '');
      foot.append(fieldBox('Name', nameIn, { flex: '1 1 180px' }), fieldBox('Address or command', urlIn, { flex: '2 1 280px' }), fieldBox('Extra arguments (optional)', argsIn, { flex: '1 1 240px' }));
      foot.appendChild(mcpAddControl(null, usable, mcpOwnServerStart(() => [nameIn.value, urlIn.value, argsIn.value])));
      panel.appendChild(foot);
      if (typeof mcpPresetImportBox === 'function') {
        panel.appendChild(mcpPresetImportBox(renderMcp));
      }
    }
  }

  realPanel.replaceChildren(...panel.childNodes);
  if (qLower) {
    const nextSearch = realPanel.querySelector('.cust-search');
    if (nextSearch) {
      nextSearch.focus();
      nextSearch.setSelectionRange(nextSearch.value.length, nextSearch.value.length);
    }
  }
}
