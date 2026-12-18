const MARK = { ok: '&#10003;', warn: '!', bad: '&#10007;', info: 'i' };

/** The pill word for one service status card. Live cards read off their own level;
 * the other tiers each get their own word, because all four share the same "info"
 * color and the color alone cannot say which of four different situations this is. */
function phLabel(entry) {
  if (entry.tier === 'live') return { ok: 'Operational', warn: 'Degraded', bad: 'Outage' }[entry.level] || 'Unknown';
  return { limited: 'Limited info', 'no-feed': 'Not tracked', 'not-applicable': 'Not applicable', local: 'Local check' }[entry.tier] || 'Unknown';
}

/**
 * The words at the right of a Health group's head: "Action needed" when a check in it fails,
 * "1 needs you" or "2 need you" for its warnings, and nothing when every check in it is fine
 * or only a note, because each row already says it is.
 */
function healthGroupPill(items) {
  const warns = items.filter((i) => i.level === 'warn').length;
  if (items.some((i) => i.level === 'bad')) return { text: 'Action needed', tone: 'bad' };
  if (warns) return { text: `${warns} ${warns === 1 ? 'needs' : 'need'} you`, tone: 'warn' };
  return null;
}

function phRelTime(ms) {
  if (!ms) return 'Not checked yet';
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return 'Updated just now';
  if (mins < 60) return `Updated ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `Updated ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  return `Updated ${Math.round(hours / 24)} days ago`;
}

/** [left, right] footer text for a service status card. */
function phFoot(entry) {
  if (entry.tier === 'live') {
    if (entry.error) return ['Could not reach the status page', 'Retries next check'];
    return [phRelTime(entry.checkedAt), 'Checks every 5 min'];
  }
  const TEXT = {
    limited: ['No live check', 'Not component-specific'],
    'no-feed': ['No live check', 'Manual link only'],
    'not-applicable': ['Not applicable', 'See the AI service you connected'],
    // The Ollama check is on Health, Checks, and only once Ollama is installed.
    local: ['Local check', entry.installed === false ? 'Not installed' : 'See Health, Checks'],
  };
  return TEXT[entry.tier] || ['', ''];
}

function providerHealthCard(entry) {
  const card = el('article', 'phc');
  const head = el('div', 'phc-head');
  const avatar = el('div', 'pi', esc(entry.name[0]));
  avatar.style.background = TOOL_COLORS[entry.id] || '#5b6675';
  head.appendChild(avatar);
  head.appendChild(el('div', 'phc-title', esc(entry.name)));
  head.appendChild(el('span', 'phc-pill ' + entry.level, esc(phLabel(entry))));
  card.appendChild(head);
  if (entry.components?.length) {
    const list = el('div', 'phc-components');
    // for (const c of entry.components) {
    //   list.appendChild(el('div', 'phc-row', `<span class="dot ${c.level}"></span><span class="phc-name">${esc(c.name)}</span><b>${esc(c.status)}</b>`));
    // }
    // The card's head already says the service's state once. A part in that same state is
    // only named; a part that differs (one degraded part of a working service) gets its own
    // dot and words, so the card says each fact once and the odd one out stands out.
    for (const c of entry.components) {
      const differs = c.level !== entry.level;
      list.appendChild(el('div', 'phc-row', differs
        ? `<span class="dot ${c.level}"></span><span class="phc-name">${esc(c.name)}</span><b>${esc(c.status)}</b>`
        : `<span class="phc-name">${esc(c.name)}</span>`));
    }
    card.appendChild(list);
  }
  // A fully healthy live card needs no explanation; every other case gets one,
  // including the static tiers, whose level is always "info" but never "ok".
  if (entry.summary && (entry.tier !== 'live' || entry.level !== 'ok')) {
    const box = el('div', 'phc-issue ' + entry.level, esc(entry.summary));
    if (entry.pageUrl) {
      const link = el('a', '', 'View status page &#8599;');
      link.href = '#';
      link.addEventListener('click', (e) => { e.preventDefault(); sb.openExternal(entry.pageUrl); });
      // A space, so the link does not run into the last word of the sentence before it.
      box.append(' ', link);
    }
    card.appendChild(box);
  }
  const [left, right] = phFoot(entry);
  card.appendChild(el('div', 'phc-foot', `<span>${esc(left)}</span><span>${esc(right)}</span>`));
  return card;
}

/**
 * The counts strip doubles as a filter: click "3 degraded" to show only degraded
 * cards, click it again to go back to all of them. It tracks which one word is
 * active itself and only tells the caller what changed, so a card grid built around
 * this never has to know how the toggling works.
 */
function providerHealthSummary(list, onFilter) {
  const counts = { ok: 0, warn: 0, bad: 0, info: 0 };
  for (const entry of list) counts[entry.level] = (counts[entry.level] || 0) + 1;
  const words = [['ok', 'operational'], ['warn', 'degraded'], ['bad', 'outage'], ['info', 'no live signal']];
  const strip = el('div', 'phc-summary');
  const chips = words.map(([level, word]) => {
    const chip = el('button', 'phc-filter', `<span class="dot ${level}"></span><b>${counts[level]}</b> ${word}`);
    chip.type = 'button';
    chip.level = level;
    strip.appendChild(chip);
    return chip;
  });
  let active = null;
  for (const chip of chips) {
    chip.addEventListener('click', () => {
      active = active === chip.level ? null : chip.level;
      for (const c of chips) c.classList.toggle('on', c.level === active);
      onFilter?.(active);
    });
  }
  return strip;
}

// Whether Service status lists every AI service or only those of the tools installed here.
// Kept while the window is open, so Check now and a return to the page keep the choice.
let serviceStatusShowAll = false;

/**
 * What Service status shows. Every tool used to get a card whether it was installed or
 * not, so the counts mixed in services the person never uses. The installed tools come
 * first; the rest wait in a fold under them ("12 more, for tools not on this computer"),
 * the one fold control, whose label is the same open or closed. A tool whose install state
 * could not be read (core sends null) is shown, because hiding it would be a guess.
 */
function serviceStatusView(list, showAll) {
  const all = Array.isArray(list) ? list : [];
  const mine = all.filter((e) => e && e.installed !== false);
  const rest = all.filter((e) => e && e.installed === false);
  return {
    mine,
    rest,
    shown: showAll ? [...mine, ...rest] : mine,
    noneInstalled: mine.length === 0,
    more: rest.length === 0 ? null : `${rest.length} more, for tools not on this computer`,
  };
}

function providerHealthSection(list, onRefresh) {
  const section = el('div');
  const draw = () => {
    const view = serviceStatusView(list, serviceStatusShowAll);
    const parts = [];
    const head = el('div', 'provider-head');
    head.appendChild(el('div', 'grouphead', 'Service status'));
    const refresh = el('button', 'btn', 'Check now');
    refresh.addEventListener('click', onRefresh);
    head.appendChild(refresh);
    parts.push(head);
    parts.push(el('p', 'panelnote', 'Whether each maker\'s online service is up right now, from its public status page.'));
    const cards = [];
    const gridOf = (entries) => {
      const grid = el('div', 'phc-grid');
      for (const entry of entries) {
        const card = providerHealthCard(entry);
        card.level = entry.level;
        grid.appendChild(card);
        cards.push(card);
      }
      return grid;
    };
    const grid = gridOf(view.mine);
    // The counts are of what is drawn: the services of the tools here, and the rest too
    // while their fold is open.
    if (view.shown.length) {
      parts.push(providerHealthSummary(view.shown, (level) => {
        for (const card of cards) card.hidden = Boolean(level) && card.level !== level;
      }));
    }
    if (view.mine.length) parts.push(grid);
    else parts.push(el('div', 'empty', 'No AI tool is installed on this computer yet, so there is no service of yours to show.'));
    if (view.more) {
      const { toggle, list: restBox } = foldRow(serviceStatusShowAll, { label: view.more, onToggle: (open) => { serviceStatusShowAll = open; draw(); } });
      if (serviceStatusShowAll) restBox.appendChild(gridOf(view.rest));
      parts.push(toggle, restBox);
    }
    section.replaceChildren(...parts);
  };
  draw();
  return section;
}

function classifyDoctorCheck(c) {
  const id = String(c.id || '');
  if (id.startsWith('billing-override') || id.startsWith('routing-override') || id === 'token-pin' || id.startsWith('codex-baseurl-')) {
    return 'billing';
  }
  if (id.startsWith('lane-token')) {
    return 'lanes';
  }
  if (id.startsWith('cred-') || id.startsWith('stray-account-')) {
    return 'accounts';
  }
  return 'env';
}

/**
 * Draws Health, Checks. `fresh` is for Run checks again and the redraw after a fix: those
 * wait for a run already working to finish and then run the checks again, so the page
 * never shows a state from before the change that was just made.
 */
/**
 * The Background programs list at the foot of Health, Checks. It does not depend on the
 * checks, so it is drawn whether they ran or failed. False when a newer render took over
 * while the list was being read.
 */
async function appendBackgroundPrograms(panel, seq) {
  panel.appendChild(el('div', 'grouphead', 'Background programs'));
  panel.appendChild(el('p', 'panelnote', 'A bot or script with no window. Switchboard shows whether it is running.'));
  const programs = el('div', 'bg-programs');
  await fillBackgroundPrograms(programs);
  if (!isCurrentRender('health', seq)) return false;
  panel.appendChild(programs);
  return true;
}

/**
 * One health check as a row, with the button that fixes it on the same line. The window
 * shows the check's windowDetail where core gave one: the same words without the terminal
 * command, which stays in what `switchboard doctor` prints. A fix with nothing to confirm
 * (opening a sign-in terminal) runs at once.
 */
function healthCheckRow(c) {
  const row = el('div', 'hc ' + c.level);
  row.dataset.check = String(c.id ?? '');
  row.appendChild(el('div', 'hi', MARK[c.level] || 'i'));
  // row.appendChild(el('div', 'hm', `${esc(c.title)}<span>${esc(c.windowDetail ?? c.detail)}</span>`));
  row.appendChild(el('div', 'hm', `${esc(c.title)}<span>${commandHtml(c.windowDetail ?? c.detail)}</span>`));
  if (c.fix) {
    const btn = el('button', 'btn', esc(c.fix.label));
    btn.addEventListener('click', async () => {
      if (c.fix.confirm && !confirm(c.fix.confirm)) return;
      btn.disabled = true;
      try {
        const r = await sb.fix(c.fix.action, c.fix.args);
        toast(r.did || 'Done.', 'ok');
        renderHealth({ fresh: true });
      } catch (e) {
        btn.disabled = false;
        toast('Fix failed: ' + (e.message || e), 'bad');
      }
    });
    row.appendChild(btn);
  }
  return row;
}

async function renderHealth({ fresh = false } = {}) {
  const seq = beginRender('health');
  const realPanel = $('#tab-health');
  realPanel.replaceChildren(
    tabSubtabs('health', 'health'),
    el('div', 'empty', 'Running checks&hellip;'),
  );
  let checks;
  try {
    checks = await sb.doctor(fresh ? { fresh: true } : undefined);
  } catch (e) {
    if (!isCurrentRender('health', seq)) return;
    const failed = el('div');
    failed.appendChild(tabSubtabs('health', 'health'));
    failed.appendChild(el('div', 'empty', `Could not run the checks: ${esc(e.message || e)}`));
    if (!await appendBackgroundPrograms(failed, seq)) return;
    realPanel.replaceChildren(...failed.childNodes);
    watchRunning('health', seq);
    return;
  }
  if (!isCurrentRender('health', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('health', 'health'));

  const groups = [
    // { key: 'billing', title: 'Billing & Routing Overrides', items: [] },
    { key: 'billing', title: 'Billing', line: 'Checks that nothing on this computer is forcing your tools to bill a different account.', items: [] },
    { key: 'lanes', title: 'Approval (setup token)', line: 'Your yes, given in the browser about once a year, that lets Switchboard lend one Claude Code account. Needed for lending; switchboard run uses it too. Terminals on this computer do not need it.', items: [] },
    { key: 'accounts', title: 'Account sign-ins', items: [] },
    { key: 'env', title: 'Environment and local runtimes', items: [] },
  ];
  const groupMap = Object.fromEntries(groups.map((g) => [g.key, g]));
  for (const c of checks) {
    groupMap[classifyDoctorCheck(c)].items.push(c);
  }

  const groupsGrid = el('div', 'health-groups-grid');
  for (const g of groups) {
    if (!g.items.length) continue;
    const card = el('div', 'health-group-card');
    // const worst = g.items.some((i) => i.level === 'bad') ? 'bad'
    //   : g.items.some((i) => i.level === 'warn') ? 'warn'
    //   : g.items.some((i) => i.level === 'ok') ? 'ok' : 'info';
    // const pillText = worst === 'bad' ? 'Action needed' : worst === 'warn' ? `${g.items.filter((i) => i.level === 'warn').length} warning(s)` : worst === 'ok' ? 'All clear' : 'Info';
    const pill = healthGroupPill(g.items);
    const head = el('div', 'health-group-head', `<span>${esc(g.title)}</span>` + (pill ? `<span class="phc-pill ${pill.tone}">${esc(pill.text)}</span>` : ''));
    card.appendChild(head);
    const body = el('div', 'health-group-body');
    // if (g.line) body.appendChild(el('div', 'qnote', esc(g.line)));
    if (g.line) body.appendChild(el('div', 'qnote', commandHtml(g.line)));
    for (const c of g.items) body.appendChild(healthCheckRow(c));
    card.appendChild(body);
    groupsGrid.appendChild(card);
  }
  panel.appendChild(groupsGrid);

  const foot = el('div', 'healthfoot');
  const run = el('button', 'btn primary', 'Run checks again');
  run.addEventListener('click', () => renderHealth({ fresh: true }));
  foot.appendChild(run);
  foot.appendChild(el('span', 'last', 'Last run: just now'));
  panel.appendChild(foot);

  if (!await appendBackgroundPrograms(panel, seq)) return;

  realPanel.replaceChildren(...panel.childNodes);
  watchRunning('health', seq);
  revealPendingCheck(realPanel);
  // The checks just ran, so the dot follows them (core reuses this answer).
  refreshHealthDot();
}

async function renderProviderStatus(forceProviders = false) {
  const seq = beginRender('provider-status');
  const realPanel = $('#tab-provider-status');
  realPanel.replaceChildren(
    tabSubtabs('health', 'provider-status'),
    el('div', 'empty', 'Checking each AI service&hellip;'),
  );
  const health = await sb.providerHealth(forceProviders);
  if (!isCurrentRender('provider-status', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('health', 'provider-status'));
  panel.appendChild(providerHealthSection(health, () => renderProviderStatus(true)));
  realPanel.replaceChildren(...panel.childNodes);
}
