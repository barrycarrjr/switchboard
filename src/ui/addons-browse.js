// Browse: one search for both catalogues, and the Type it shows ('all', 'skill', 'plugin'
// or 'mcp'). Kept while the window is open.
let browseType = 'all';
let browseQuery = '';
let browseSearchTimer = null;

/** The Type an old page name asks for: the Marketplace opened on everything, the MCP Catalog on servers. */
function browseTypeFor(kind) {
  const TYPES = { market: 'all', catalog: 'mcp', plugin: 'plugin', skill: 'skill', mcp: 'mcp', all: 'all' };
  return Object.hasOwn(TYPES, kind) ? TYPES[kind] : 'all';
}

/**
 * Which lists Browse shows for a Type. Skills and plugins come from the trusted catalogue;
 * MCP servers come from the MCP catalogue, which holds every server the trusted catalogue
 * has as well and says which of your tools has each, so they are listed there only once.
 */
function browseSections(type) {
  return {
    market: type !== 'mcp',
    catalog: type === 'all' || type === 'mcp',
    marketKind: type === 'skill' || type === 'plugin' ? type : 'skills-and-plugins',
  };
}

/**
 * Add-ons, Browse: one page over both catalogues, with one Type list (All, Skills,
 * Plugins, MCP servers) and one search box. Skills and plugins keep their source filter,
 * MCP servers their category filter, each beside its own heading.
 */
async function renderAddonsBrowse(panel, mcpClients, custClients) {
  panel.appendChild(el('p', 'panelnote', 'Ready-made skills, plugins and MCP servers you can add.'));
  const bar = el('div', 'mcpfilters browse-type');
  const q = el('input');
  // q.placeholder = 'Search skills, plugins and MCP servers...';
  q.placeholder = 'Search by name or word...';
  q.setAttribute('aria-label', 'Search skills, plugins and MCP servers');
  q.value = browseQuery;
  // const label = el('label', null, 'Type');
  const label = el('label', 'field-label', 'Type');
  label.htmlFor = 'browseType';
  // label.style.cssText = 'align-self:center;font-size:var(--fs-md);color:var(--muted)';
  label.style.alignSelf = 'center';
  const type = el('select');
  type.id = 'browseType';
  for (const [val, text] of [['all', 'All'], ['skill', 'Skills'], ['plugin', 'Plugins'], ['mcp', 'MCP servers']]) {
    type.appendChild(new Option(text, val));
  }
  type.value = browseType;
  type.addEventListener('change', () => { browseType = type.value; renderMcp(); });
  bar.append(q, label, type);
  panel.appendChild(bar);

  const show = browseSections(browseType);
  const painters = [];
  if (show.market) painters.push(await renderCustomizationsMarketplace(panel, mcpClients, custClients, show.marketKind));
  if (show.catalog) painters.push(await renderMcpBrowse(panel, mcpClients));
  q.addEventListener('input', () => {
    browseQuery = q.value;
    clearTimeout(browseSearchTimer);
    browseSearchTimer = setTimeout(() => { for (const paint of painters) paint(); }, 120);
  });
}

/** Skills and plugins on Browse. Returns its painter, so the shared search box can redraw it. */
async function renderCustomizationsMarketplace(panel, mcpClients, custClients, kind) {
  const head = el('div', 'browse-head');
  const heading = el('h2', 'grouphead', 'Skills and plugins');
  const srcSelect = el('select');
  srcSelect.setAttribute('aria-label', 'Where from');
  for (const [val, text] of [
    ['all', 'All trusted sources'],
    ['google', 'Google Antigravity'],
    ['anthropic', 'Anthropic Claude'],
    ['openai', 'OpenAI Codex'],
    ['mcp-registry', 'Official MCP Registry'],
  ]) {
    srcSelect.appendChild(new Option(text, val));
  }
  srcSelect.value = mktSource;
  head.append(heading, srcSelect);
  panel.appendChild(head);

  const ghBar = el('div', 'healthfoot');
  ghBar.style.flexWrap = 'wrap';
  ghBar.style.gap = 'var(--sp-3)';
  ghBar.style.marginTop = '0';
  ghBar.style.marginBottom = 'var(--sp-4)';
  const ghInput = addonsInput('GitHub owner/repo or link', '1 1 240px');
  ghInput.style.background = 'var(--card)';
  ghInput.style.color = 'var(--ink)';
  // Outlined: Browse has no single next step, and every card's Install is outlined too.
  const ghBtn = el('button', 'btn', 'Install from GitHub');
  ghBtn.addEventListener('click', async () => {
    const spec = ghInput.value.trim();
    if (!spec) { toast('Enter a GitHub owner/repo or URL first.'); return; }
    ghBtn.disabled = true;
    ghBtn.textContent = 'Installing...';
    try {
      const res = await sb.customizationsInstall({
        target: spec,
        clients: custClients.map((c) => c.id),
      });
      toast('Installed ' + res.name + ' into ' + (res.clients || []).length + ' tools.', 'ok');
      openTab('mcp:skills');
    } catch (e) {
      toast(mcpError(e), 'bad');
      ghBtn.disabled = false;
      ghBtn.textContent = 'Install from GitHub';
    }
  });
  ghBar.appendChild(ghInput);
  ghBar.appendChild(ghBtn);
  panel.appendChild(ghBar);

  const count = el('div', 'mcpcount', 'Loading&hellip;');
  panel.appendChild(count);
  const grid = el('div', 'mkt-grid');
  panel.appendChild(grid);

  const paint = async () => {
    const seq = beginRender('custmkt');
    const data = await sb.customizationsMarketplace({
      query: browseQuery,
      source: mktSource,
      kind,
    });
    if (!isCurrentRender('custmkt', seq)) return;
    const filtered = Boolean(browseQuery.trim()) || mktSource !== 'all';
    const total = data.kindTotal ?? data.total;
    // The noun follows the total and the verb follows what matched: "1 of 1 skill matches".
    const nouns = kind === 'skill' ? ['skill', 'skills'] : kind === 'plugin' ? ['plugin', 'plugins'] : ['skill or plugin', 'skills and plugins'];
    const what = nouns[total === 1 ? 0 : 1];
    count.textContent = filtered ? data.matched + ' of ' + total + ' ' + what + (data.matched === 1 ? ' matches' : ' match') : total + ' ' + what;
    const items = data.items || [];
    if (!items.length) {
      grid.replaceChildren(addonsEmptyRow('market', filtered ? (browseQuery.trim() || true) : ''));
      return;
    }
    grid.replaceChildren(...items.map((item) => customizationMarketplaceRow(
      item,
      async (picked, btn) => {
        btn.disabled = true;
        btn.textContent = 'Installing...';
        try {
          const res = await sb.customizationsInstall({
            target: picked.name,
            clients: custClients.map((c) => c.id),
          });
          toast('Installed ' + (picked.title || res.name) + ' into ' + (res.clients || []).length + ' tools.', 'ok');
          openTab('mcp:skills');
        } catch (e) {
          toast(mcpError(e), 'bad');
          btn.disabled = false;
          btn.textContent = 'Install';
        }
      },
      (picked) => openMarketplaceOverviewModal(picked, mcpClients, custClients, () => {
        openTab(String(picked.kind || '').startsWith('mcp') ? 'mcp:mcp' : 'mcp:skills');
      }),
    )));
  };

  srcSelect.addEventListener('change', () => { mktSource = srcSelect.value; paint(); });
  await paint();
  return paint;
}

/** MCP servers on Browse. Returns its painter, so the shared search box can redraw it. */
async function renderMcpBrowse(panel, clients) {
  const head = el('div', 'browse-head');
  head.appendChild(el('h2', 'grouphead', 'MCP servers'));
  const cat = el('select');
  cat.setAttribute('aria-label', 'Category');
  head.appendChild(cat);
  panel.appendChild(head);
  const count = el('div', 'mcpcount', 'Loading&hellip;');
  panel.appendChild(count);
  const list = el('div');
  panel.appendChild(list);

  const paint = async () => {
    const seq = beginRender('mcpbrowse');
    const data = await sb.mcpBrowse({ query: browseQuery, category: mcpCategory });
    if (!isCurrentRender('mcpbrowse', seq)) return;
    if (!cat.options.length) {
      cat.appendChild(new Option('All categories', ''));
      for (const c of data.categories) cat.appendChild(new Option(c.name + ' (' + c.count + ')', c.name));
      cat.value = mcpCategory;
    }
    const filtered = Boolean(browseQuery.trim() || mcpCategory);
    count.textContent = filtered
      ? data.matched + ' of ' + data.total + ' servers match'
      : data.total + ' servers';
    const unknown = mcpUnreadableRows(data.unreadable);
    if (!data.servers.length) {
      list.replaceChildren(...unknown, addonsEmptyRow('catalog', filtered ? (browseQuery.trim() || true) : ''));
      return;
    }
    list.replaceChildren(...unknown, ...data.servers.map((s) => mcpRow(s, clients, paint, { showCategory: true })));
  };

  cat.addEventListener('change', () => { mcpCategory = cat.value; paint(); });
  await paint();
  return paint;
}

/**
 * The line under a scheduled prompt after Run now. Built from when it was noted, not from
 * its stored summary: older versions saved "Launched via ..." there, which promised a run
 * that never happened, and those records are kept as they are.
 */
function automationRunNote(a) {
  if (!a?.lastRunAt) return '';
  const when = new Date(a.lastRunAt).toLocaleTimeString();
  return `Run noted at ${when}; nothing runs saved prompts yet`;
}

/** "Daily (24h)" for a timer core has a name for, "every 90 minutes" for one it has not. */
function automationIntervalLabel(minutes, presets) {
  const known = (presets || []).find((p) => Number(p.minutes) === Number(minutes));
  if (known) return known.label;
  return 'every ' + minutes + ' minute' + (Number(minutes) === 1 ? '' : 's');
}

// Why Run now cannot be pressed, shown under the heading where it can be read, not only on hover.
const RUN_NOW_OFF = 'Run now is switched off until Switchboard can really start a saved prompt.';

async function renderCustomizationsAutomations(panel) {
  const note = el('div', 'hc info');
  note.appendChild(el('div', 'hi', 'i'));
  note.appendChild(el('div', 'hm', 'Scheduled prompts.<span>Not working yet: nothing runs a saved prompt today. A scheduled prompt is a prompt saved to run on a timer.</span>'));
  panel.appendChild(note);

  let data = { automations: [], presets: [] };
  if (sb.automationsState) {
    try { data = await sb.automationsState(); } catch { /* ignore */ }
  }
  const list = data.automations || [];
  panel.appendChild(el('div', 'grouphead', 'Scheduled prompts (' + list.length + ')'));
  if (!list.length) panel.appendChild(addonsEmptyRow('scheduled', ''));
  else panel.appendChild(el('p', 'panelnote', RUN_NOW_OFF));
  for (const a of list) {
    // Not green when switched on: green reads as "this is working", and nothing runs a
    // saved prompt yet. The tick still says it is switched on.
    const row = el('div', 'hc ' + (a.enabled ? 'info' : 'off'));
    // const tog = el('button', 'hi', a.enabled ? MARK.ok : '&ndash;');
    // The window's one on/off switch, not a round mark that reads as a state.
    const tog = el('input', 'sw');
    tog.type = 'checkbox';
    tog.setAttribute('role', 'switch');
    tog.checked = a.enabled === true;
    tog.setAttribute('aria-label', `${a.name}, on`);
    tog.title = a.enabled ? 'Enabled. Click to pause.' : 'Paused. Click to enable.';
    tog.addEventListener('change', async () => {
      try {
        await sb.automationsToggle(a.id, !a.enabled);
        renderMcp();
      } catch (e) {
        toast(mcpError(e), 'bad');
      }
    });
    row.appendChild(tog);
    const bits = [esc(automationIntervalLabel(a.intervalMinutes, data.presets))];
    if (a.cwd) bits.push(esc(a.cwd));
    bits.push(esc(a.prompt.slice(0, 110)));
    const runNote = automationRunNote(a);
    if (runNote) bits.push(esc(runNote));
    row.appendChild(el('div', 'hm', esc(a.name) + '<span>' + bits.join(' &middot; ') + '</span>'));
    // Shown, so the place it will live is known, but not clickable: pressing it used to
    // only write a note, which read as a run that never happened. The reason is in plain
    // sight above the list; the hover says it again.
    const runBtn = el('button', 'btn btn-off', 'Run now');
    runBtn.type = 'button';
    runBtn.disabled = true;
    runBtn.title = RUN_NOW_OFF;
    row.appendChild(runBtn);
    const delBtn = el('button', 'btn ghost danger', 'Remove');
    delBtn.addEventListener('click', async () => {
      if (!confirm('Remove the scheduled prompt "' + a.name + '"? Its name, prompt and timer are deleted.')) return;
      try {
        await sb.automationsRemove(a.id);
        renderMcp();
      } catch (e) {
        toast(mcpError(e), 'bad');
      }
    });
    row.appendChild(delBtn);
    panel.appendChild(row);
  }

  const foot = el('div', 'healthfoot');
  foot.style.flexWrap = 'wrap';
  foot.style.gap = 'var(--sp-3)';
  // const nameIn = addonsInput('Name, such as Daily check', '1 1 180px');
  // const promptIn = addonsInput('The prompt to run', '2 1 220px');
  const nameIn = addonsInput('For example Daily check', '');
  const promptIn = addonsInput('What to ask', '');
  const intSelect = el('select');
  intSelect.className = 'input';
  for (const p of (data.presets && data.presets.length ? data.presets : [
    { minutes: 60, label: 'Every hour' },
    { minutes: 360, label: 'Every 6 hours' },
    { minutes: 1440, label: 'Daily (24h)' },
    { minutes: 10080, label: 'Weekly (7d)' },
  ])) {
    intSelect.appendChild(new Option(p.label, String(p.minutes)));
  }
  intSelect.value = '1440';
  // Outlined: saving a prompt that nothing will run is not the page's next step.
  const addBtn = el('button', 'btn', '+ Add scheduled prompt');
  addBtn.addEventListener('click', async () => {
    try {
      await sb.automationsAdd({
        name: nameIn.value,
        prompt: promptIn.value,
        intervalMinutes: Number(intSelect.value) || 1440,
      });
      toast('Added the scheduled prompt "' + nameIn.value.trim() + '".', 'ok');
      renderMcp();
    } catch (e) {
      toast(mcpError(e), 'bad');
    }
  });
  // foot.appendChild(nameIn);
  // foot.appendChild(promptIn);
  // foot.appendChild(intSelect);
  foot.appendChild(fieldBox('Name', nameIn, { flex: '1 1 180px' }));
  foot.appendChild(fieldBox('Prompt to run', promptIn, { flex: '2 1 220px' }));
  foot.appendChild(fieldBox('How often', intSelect, { cls: 'narrow' }));
  foot.appendChild(addBtn);
  panel.appendChild(foot);
}
