async function renderAbout() {
  const seq = beginRender('about');
  const realPanel = $('#tab-about');
  const [repo, state] = await Promise.all([
    sb.getUpdateRepo(),
    sb.state(),
  ]);
  if (!isCurrentRender('about', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('settings', 'about'));

  const install = toolSection('about-install', 'This Install', repo ? `Updates come from ${repo}` : 'No update source configured');
  const verNote = el('div', 'qnote', 'Not checked yet since Switchboard started.');
  const checkBtn = cardButton('Check for updates', async () => {
    checkBtn.disabled = true;
    checkBtn.textContent = 'Checking\u2026';
    const r = await sb.updateCheck();
    checkBtn.disabled = false;
    checkBtn.textContent = 'Check for updates';
    if (r.available) {
      verNote.innerHTML = `A newer version is available: <b>${esc(r.tag)}</b>. `;
      const go = el('button', 'btn primary', `Update to ${esc(r.tag)}`);
      go.addEventListener('click', () => runUpdate(r, go));
      verNote.appendChild(go);
      showUpdateButton(r);
    } else if (r.error === 'no-repo') {
      verNote.textContent = 'No update source configured yet.';
      openRepoModal();
    } else if (r.error) {
      verNote.textContent = updateErrorText(r);
    } else {
      verNote.textContent = 'You are on the latest version.';
    }
  });
  const { card: verCard } = cardShell({
    titleId: 'about-version',
    title: `Version ${state.version}`,
    person: 'MIT licensed \u00b7 Multi-account manager for AI developer tools',
    wrapPerson: true,
    actions: [checkBtn],
  });
  const { area: verArea } = cardArea(verCard, 'Updates', 'note-area');
  verArea.appendChild(verNote);

  if (repo) {
    const { area: linkArea } = cardArea(verCard, 'Project', 'note-area');
    const links = el('div', 'card-links');
    const mkLink = (label, url) => {
      const link = el('button', 'linkbtn', esc(label));
      link.type = 'button';
      link.addEventListener('click', () => sb.openExternal(url));
      return link;
    };
    links.appendChild(mkLink('Open the project on GitHub', `https://github.com/${repo}`));
    links.appendChild(mkLink('Report an issue or request a feature', `https://github.com/${repo}/issues/new`));
    links.appendChild(mkLink('All releases', `https://github.com/${repo}/releases`));
    linkArea.appendChild(links);
  }
  // Getting started can be hidden from Accounts; this is the second way back, after the
  // ? button beside the version.
  const { area: startArea } = cardArea(verCard, 'Getting started', 'note-area');
  startArea.appendChild(cardButton('Show Getting started again', showGettingStarted));
  install.appendChild(oneColumn(verCard));
  panel.appendChild(install);

  realPanel.replaceChildren(...panel.childNodes);
}

/**
 * Settings, General: the Everyday settings card first (the two settings that used to be
 * only in the tray menu, and the warning levels), then the tray icon and Appearance, then
 * the way to quit, which the tray menu used to keep to itself too.
 */
async function renderSettings() {
  const seq = beginRender('settings');
  const realPanel = $('#tab-settings');
  const [flyoutSettings, everyday] = await Promise.all([
    sb.trayFlyoutSettings ? sb.trayFlyoutSettings() : Promise.resolve({ trayHoverFlyout: false }),
    sb.everydaySettings(),
  ]);
  if (!isCurrentRender('settings', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('settings', 'settings'));

  const cards = el('div', 'account-grid one-column');
  cards.appendChild(everydayCard(everyday));
  cards.appendChild(trayIconCard(flyoutSettings));
  cards.appendChild(appearanceCard());
  panel.appendChild(cards);

  const quit = el('div', 'quit-row');
  quit.appendChild(el('span', null, 'Closing this window keeps Switchboard running by the clock.'));
  quit.appendChild(cardButton('Quit Switchboard', () => {
    if (!confirm('Quit Switchboard? Usage, alerts, switching and lending stop until it is started again.')) return;
    sb.quit();
  }));
  panel.appendChild(quit);

  realPanel.replaceChildren(...panel.childNodes);
}

/**
 * Draw the Everyday settings card again in place, after either setting changed anywhere
 * (the tray menu, the Accounts row, the command line). Someone typing a warning level is
 * left alone, because a redraw would throw away what they typed.
 */
async function refreshEverydayCard() {
  const card = $('#tab-settings .everyday-card');
  if (!card || !$('#tab-settings').classList.contains('on')) return;
  if (card.contains(document.activeElement) && document.activeElement.matches('input[type=text]')) return;
  const seq = renderSeqs['settings'];
  const everyday = await sb.everydaySettings();
  if (!isCurrentRender('settings', seq) || !card.isConnected) return;
  card.replaceWith(everydayCard(everyday));
}

/** The Everyday settings card, from sb.everydaySettings(): core words every choice and the note. */
function everydayCard(data) {
  const card = el('article', 'acct account-card everyday-card');
  card.setAttribute('aria-labelledby', 'settings-everyday');
  const head = el('header', 'account-head');
  const identity = el('div', 'account-identity');
  const titleRow = el('div', 'account-title');
  const title = el('h3', 'account-name', 'Everyday settings');
  title.id = 'settings-everyday';
  titleRow.appendChild(title);
  identity.appendChild(titleRow);
  head.appendChild(identity);
  card.appendChild(head);

  // Start with Windows.
  const st = data?.startWithWindows ?? {};
  const startArea = el('section', 'account-area');
  const startRow = el('label', 'opt lead' + (st.supported === false ? ' off' : ''));
  const sw = el('input', 'sw');
  sw.type = 'checkbox';
  sw.setAttribute('role', 'switch');
  sw.checked = st.on === true;
  sw.disabled = st.supported === false;
  sw.addEventListener('change', async () => {
    sw.disabled = true;
    try {
      const r = await sb.setStartWithWindows(sw.checked);
      toast(r.on ? 'Switchboard now starts with Windows.' : 'Switchboard no longer starts with Windows.', 'ok');
    } catch (e) {
      toast('Could not change Start with Windows: ' + (e.message || e), 'bad');
      refreshEverydayCard();
    } finally {
      sw.disabled = false;
    }
  });
  startRow.appendChild(sw);
  const startText = el('span', 'opt-text');
  startText.appendChild(el('b', null, 'Start with Windows'));
  startText.appendChild(el('span', null, 'Keeps usage, alerts, switching and lending working after a restart.'));
  // The second line for a state the switch cannot show, worded in core (startWithWindowsNote).
  if (st.note) startText.appendChild(el('span', null, esc(st.note)));
  startRow.appendChild(startText);
  startArea.appendChild(startRow);
  card.appendChild(startArea);

  // When an account runs out: one setting for all tools.
  const runOut = data?.runOut ?? { choices: [], note: null };
  const runArea = el('section', 'account-area');
  const runHead = el('div', 'runout-head');
  const runTitle = el('h4', null, 'When an account runs out');
  runTitle.id = 'settings-runout';
  runHead.appendChild(runTitle);
  runHead.appendChild(el('span', null, 'One setting for all tools'));
  runArea.appendChild(runHead);
  const group = el('div');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', 'settings-runout');
  for (const c of runOut.choices ?? []) {
    const opt = el('label', 'opt');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'runout';
    radio.value = c.id;
    radio.checked = Boolean(c.on);
    radio.addEventListener('change', () => chooseWatchMode(c.id, c.label));
    opt.appendChild(radio);
    const text = el('span', 'opt-text');
    text.appendChild(el('b', null, esc(c.label)));
    text.appendChild(el('span', null, esc(c.line)));
    opt.appendChild(text);
    group.appendChild(opt);
  }
  runArea.appendChild(group);
  if (runOut.note) runArea.appendChild(el('div', 'usage-state runout-note', esc(runOut.note)));
  card.appendChild(runArea);

  // The two warning levels, moved here from Alerts. Saved as each box is left.
  const levels = el('section', 'account-area warn-levels');
  const levelBox = (key, value, label) => {
    const input = el('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.value = String(value);
    input.setAttribute('aria-label', label);
    input.dataset.saved = String(value);
    const save = async () => {
      const next = warningLevel(input.value);
      if (next === null) {
        toast('A warning level is a whole number from 1 to 100.');
        input.value = input.dataset.saved;
        return;
      }
      input.value = String(next);
      if (String(next) === input.dataset.saved) return;
      try {
        await sb.setNotifySettings({ thresholds: { [key]: next } });
        input.dataset.saved = String(next);
        toast('Warning level saved.', 'ok');
      } catch (e) {
        toast('Could not save the warning level: ' + (e.message || e), 'bad');
        input.value = input.dataset.saved;
      }
    };
    input.addEventListener('change', save);
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') input.blur(); });
    return input;
  };
  const th = data?.thresholds ?? {};
  levels.appendChild(el('span', null, 'Warn me at'));
  levels.appendChild(levelBox('session', th.session ?? 80, 'Five-hour limit warning level'));
  levels.appendChild(el('span', null, '% of the five-hour limit and'));
  levels.appendChild(levelBox('week', th.week ?? 85, 'Weekly limit warning level'));
  levels.appendChild(el('span', null, '% of the weekly limit.'));
  card.appendChild(levels);
  return card;
}

/** A warning level typed into a box, as a whole number from 1 to 100, or null when it is not one. */
function warningLevel(text) {
  const t = String(text ?? '').trim().replace(/%$/, '').trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 100 ? n : null;
}

/** Change "When an account runs out", from the Settings card or the Accounts row. */
async function chooseWatchMode(id, label) {
  try {
    await sb.setWatchMode(id);
    toast(`When an account runs out: ${label}. One setting for all tools.`, 'ok');
  } catch (e) {
    toast('Could not change the setting: ' + (e.message || e), 'bad');
    refreshEverydayCard();
    renderAccounts();
  }
}

/** The tray icon card: what each click does, and the hover choice. */
function trayIconCard(flyoutSettings) {
  const { card } = cardShell({
    titleId: 'settings-tray',
    title: 'Tray icon',
    person: 'Click: Usage Monitor. Double-click: this window. Right-click: menu.',
    wrapPerson: true,
  });
  const area = el('section', 'account-area note-area');
  // const hoverLabel = el('label', 'tick');
  // const hoverCheck = el('input');
  // An on/off setting is the window's one switch, as Start with Windows is on General: a
  // tick box for one setting and a switch for the next drew on and off two ways.
  const hoverLabel = el('label', 'opt lead');
  const hoverCheck = el('input', 'sw');
  hoverCheck.type = 'checkbox';
  hoverCheck.setAttribute('role', 'switch');
  hoverCheck.checked = Boolean(flyoutSettings?.trayHoverFlyout);
  hoverCheck.addEventListener('change', async () => {
    hoverCheck.disabled = true;
    try {
      if (sb.setTrayFlyoutSettings) {
        await sb.setTrayFlyoutSettings({ trayHoverFlyout: hoverCheck.checked });
      }
      toast(hoverCheck.checked ? 'The Usage Monitor now opens when the pointer rests on the tray icon.' : 'The Usage Monitor now opens on a click only.', 'ok');
    } catch (e) {
      toast('Could not update setting: ' + (e.message || e), 'bad');
    } finally {
      hoverCheck.disabled = false;
    }
  });
  hoverLabel.appendChild(hoverCheck);
  // hoverLabel.appendChild(el('span', null, 'Open the Usage Monitor when the pointer rests on the tray icon'));
  // area.appendChild(hoverLabel);
  // // The one line for Usage Monitor (docs/references/window-words.md), where the window
  // // first names it.
  // area.appendChild(el('div', 'qnote', 'The small panel that one click on the tray icon opens. It shows usage and changes nothing.'));
  // The one line for Usage Monitor (docs/references/window-words.md), where the window
  // first names it, under the switch's words as Start with Windows has its line.
  const hoverText = el('span', 'opt-text');
  hoverText.appendChild(el('b', null, 'Open the Usage Monitor when the pointer rests on the tray icon'));
  hoverText.appendChild(el('span', null, 'The small panel that one click on the tray icon opens. It shows usage and changes nothing.'));
  hoverLabel.appendChild(hoverText);
  area.appendChild(hoverLabel);
  card.appendChild(area);
  return card;
}

/**
 * Light, Dark or Match Windows. It was a switch in the title bar; the saved setting and
 * its three values (light, dark, system) are the same as before.
 */
function appearanceCard() {
  const card = el('article', 'acct account-card');
  card.setAttribute('aria-labelledby', 'settings-appearance');
  const row = el('div', 'setting-row');
  const title = el('h3', 'account-name', 'Appearance');
  title.id = 'settings-appearance';
  row.appendChild(title);
  const group = el('div', 'choices');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', 'settings-appearance');
  const current = document.documentElement.getAttribute('data-theme-mode') || 'system';
  for (const [mode, label, icon] of [
    ['light', 'Light', '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>'],
    ['dark', 'Dark', '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'],
    ['system', 'Match Windows', '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>'],
  ]) {
    const on = mode === current;
    const btn = el('button', 'choice' + (on ? ' on' : ''), `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>${label}`);
    btn.type = 'button';
    btn.dataset.themeMode = mode;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
    btn.addEventListener('click', () => chooseTheme(mode));
    group.appendChild(btn);
  }
  // A radio group is one stop for Tab, and the arrow keys move the choice, as a person
  // using the keyboard expects from any radio group.
  group.addEventListener('keydown', (e) => {
    const step = themeChoiceStep(e.key);
    if (!step) return;
    e.preventDefault();
    const items = [...group.querySelectorAll('.choice')];
    const next = items[(items.indexOf(document.activeElement) + step + items.length) % items.length];
    next.focus();
    next.click();
  });
  row.appendChild(group);
  card.appendChild(row);
  return card;
}

/** Settings, Backup: export, import, and which shared folders travel with a backup. */
async function renderBackup() {
  const seq = beginRender('backup');
  const realPanel = $('#tab-backup');
  const sharedState = await (sb.sharedFolderState ? sb.sharedFolderState().catch(() => null) : Promise.resolve(null));
  if (!isCurrentRender('backup', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('settings', 'backup'));

  const backup = toolSection('about-backup', 'Backup and restore', 'Records only, never credentials');
  const exportBtn = cardButton('Export...', async () => {
    exportBtn.disabled = true;
    try {
      const r = await sb.configExport();
      if (r.ok) toast(`Exported ${r.summary.accounts} account(s)${configFilesNote(r.summary.files)} to ${r.filePath.split(/[\\/]/).pop()}.`, 'ok');
    } catch (e) {
      toast('Export failed: ' + (e.message || e), 'bad');
    } finally {
      exportBtn.disabled = false;
    }
  });
  const importBtn = cardButton('Import...', async () => {
    importBtn.disabled = true;
    try {
      const r = await sb.configImport();
      if (r.ok) {
        const warning = r.warnings?.length ? ` ${r.warnings.join(' ')}` : '';
        const files = r.files ? ` Files: ${r.files.created} created, ${r.files.replaced} replaced, ${r.files.same} already the same.` : '';
        toast(`Imported ${r.summary.accounts} account(s). A pre-import backup was saved.${files}${warning}`, 'ok');
        renderBackup();
      }
    } catch (e) {
      toast('Import failed: ' + (e.message || e), 'bad');
    } finally {
      importBtn.disabled = false;
    }
  });
  const { card: configCard } = cardShell({
    titleId: 'about-config',
    title: 'Switchboard configuration',
    person: 'Accounts, preferences, custom launchers, custom MCP servers, and the shared AI folder\'s files',
    wrapPerson: true,
    actions: [exportBtn, importBtn],
  });
  cardNote(configCard, 'What is included', 'Exports contain folder paths, but no tokens or vendor credential files. On another machine, those folders and sign-ins must be set up separately. Import replaces Switchboard\'s current records after validation and saves a recovery backup first. The files of the ticked shared folders and Switchboard\'s own skills travel as text; a file here with different text is kept beside it before it is replaced.');
  backup.appendChild(oneColumn(configCard));
  panel.appendChild(backup);

  if (sharedState) panel.appendChild(backupFoldersSection(sharedState));

  realPanel.replaceChildren(...panel.childNodes);
}

/**
 * What Send test alert says, and its tone: a webhook or a command that failed makes the
 * whole line a failure, drawn with the not-working edge, not the green one of something done.
 */
function testAlertResult(res) {
  let text = 'Test alert dispatched.';
  if (res && res.webhook) text += ' Webhook: ' + (res.webhook.ok ? 'sent' : res.webhook.error) + '.';
  if (res && res.command) text += ' Command: ' + (res.command.ok ? 'executed' : res.command.error) + '.';
  const failed = Boolean((res && res.webhook && !res.webhook.ok) || (res && res.command && !res.command.ok));
  return { text, tone: failed ? 'bad' : 'ok' };
}

/**
 * Settings, Alerts: the Slack and command alerts. The levels they fire at moved to the
 * Everyday settings card on General, beside the setting they belong with.
 */
async function renderAlerts() {
  const seq = beginRender('alerts');
  const realPanel = $('#tab-alerts');
  const notifyState = await sb.notifySettings();
  if (!isCurrentRender('alerts', seq)) return;
  const panel = el('div');
  panel.appendChild(tabSubtabs('settings', 'alerts'));

  const notif = toolSection('about-notifications', 'Alerts', 'Send a Slack message or run a command when an account nears its limit.', { headed: false });

  const testBtn = cardButton('Send test alert', async () => {
    testBtn.disabled = true;
    testBtn.textContent = 'Sending...';
    try {
      const res = await sb.testNotify();
      // let msg = 'Test alert dispatched.';
      // if (res && res.webhook) msg += ' Webhook: ' + (res.webhook.ok ? 'sent' : res.webhook.error) + '.';
      // if (res && res.command) msg += ' Command: ' + (res.command.ok ? 'executed' : res.command.error) + '.';
      // toast(msg);
      const said = testAlertResult(res);
      toast(said.text, said.tone);
    } catch (e) {
      toast('Test failed: ' + (e.message || e), 'bad');
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = 'Send test alert';
    }
  });

  const saveHooksBtn = cardButton('Save', async () => {
    saveHooksBtn.disabled = true;
    try {
      const webhookVal = webhookInput.value.trim();
      const commandVal = commandInput.value.trim();
      // Only the two boxes on this page: the warning levels are saved on General.
      await sb.setNotifySettings({
        webhookUrl: webhookVal || 'none',
        command: commandVal || 'none',
      });
      toast('Alerts saved.', 'ok');
      renderAlerts();
    } catch (e) {
      toast('Save failed: ' + (e.message || e), 'bad');
    } finally {
      saveHooksBtn.disabled = false;
    }
  }, { primary: true });

  const { card: notifCard } = cardShell({
    titleId: 'about-notif',
    title: 'Alerts',
    person: 'Sent when an account reaches the warning levels set on General',
    wrapPerson: true,
    actions: [testBtn, saveHooksBtn],
  });

  const { area: notifConfigArea } = cardArea(notifCard, 'Configuration', 'note-area');
  // The two boxes sit behind one row, the same fold as Add another tool on Accounts.
  // It starts open when either already holds something, so a saved alert is never hidden.
  const { toggle: alertsToggle, list: formBox } = foldRow(alertsFoldOpen(notifyState), { label: 'Send to Slack or run a command' });
  formBox.id = 'alerts-hooks';
  alertsToggle.setAttribute('aria-controls', 'alerts-hooks');
  notifConfigArea.appendChild(alertsToggle);

  // Each box has its short label above it (fieldBox), as every other form in the window
  // does; they were a bold word with a grey bracket after it, a fourth way of labelling.
  const webhookInput = el('input', 'input');
  webhookInput.type = 'text';
  webhookInput.placeholder = 'https://hooks.slack.com/...';
  webhookInput.value = notifyState?.webhookUrl || '';
  formBox.appendChild(fieldBox('Send to Slack: a Slack or Discord incoming webhook address (optional)', webhookInput));

  const commandInput = el('input', 'input');
  commandInput.type = 'text';
  commandInput.placeholder = 'node scripts/alert.js';
  commandInput.value = notifyState?.command || '';
  formBox.appendChild(fieldBox('Run a command: it receives the alert as JSON on standard input (optional)', commandInput));

  notifConfigArea.appendChild(formBox);

  cardNote(notifCard, 'How alerts work', 'An alert is sent when usage reaches or crosses the warning level for the five-hour limit or the weekly limit, which you set on General under Everyday settings. Each level alerts once until that limit resets. Slack receives the message text; a command receives the alert as JSON on standard input.');

  notif.appendChild(oneColumn(notifCard));
  panel.appendChild(notif);

  realPanel.replaceChildren(...panel.childNodes);
}

// Whether Send to Slack and Run a command start unfolded: when either already holds something.
function alertsFoldOpen(notifyState) {
  return Boolean(notifyState?.webhookUrl || notifyState?.command);
}

// The part of the export message about files, from the export summary.
function configFilesNote(files) {
  if (!files || !files.files) return '';
  const left = files.skipped ? ', ' + files.skipped + ' left out' : '';
  return ' and ' + files.files + ' file' + (files.files === 1 ? '' : 's') + left;
}

// The rule file list with one entry moved up (delta -1) or down (+1). A move past
// either end leaves the list as it was, so a double click cannot wrap it around.
function moveRuleSource(list, index, delta) {
  const next = (list || []).slice();
  const to = index + delta;
  if (index < 0 || index >= next.length || to < 0 || to >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(to, 0, item);
  return next;
}

// What the shared AI folder card (Add-ons, Rules) says about the folder, in one line.
function sharedFolderLine(st) {
  if (!st || !st.path) return 'Off. Rule files can live anywhere, and a backup carries no shared files.';
  if (st.problem) return st.path + ' cannot be used: ' + st.problem + '. Nothing reads from it or writes to it. Choose another folder.';
  if (!st.exists) return st.path + ' does not exist yet, so nothing uses it. Switchboard does not create it.';
  return st.path;
}

// One saved version of a rule file, as the History list shows it: when, then how big.
function formatRuleVersion(v) {
  const when = v && v.at ? new Date(v.at).toLocaleString() : (v && v.version) || 'unknown time';
  const size = v && typeof v.size === 'number'
    ? (v.size < 1024 ? v.size + ' bytes' : (v.size / 1024).toFixed(1) + ' KB')
    : 'size unknown';
  return when + ' · ' + size;
}

// The stored ticks after one folder is ticked or unticked. Names ticked earlier for a
// folder that is not there right now are kept, so they come back when it does.
function toggledBackupFolders(stored, name, on) {
  const rest = (stored || []).filter((n) => n.toLowerCase() !== name.toLowerCase());
  return on ? rest.concat([name]) : rest;
}

/**
 * Run one shared-folder action, say how it went, then redraw the page it was on. The
 * folder is chosen on Add-ons, Rules and its backup ticks are on Settings, Backup, so
 * each caller passes its own redraw.
 */
function sharedFolderAction(redraw) {
  return async (button, work, done) => {
    if (button) button.disabled = true;
    try {
      const r = await work();
      // A failure the main process marked as a next step stays on screen (failureNote).
      if (failureNote(r)) return;
      // Any other failure in the answer, such as the sync after a Restore or a save that
      // could not run or could not write a tool's rules file, is said as one.
      const failure = syncFailure(r, RULES_FILES);
      if (failure) {
        toast(failure, 'bad');
        return;
      }
      const message = done ? done(r) : null;
      if (message) toast(message, 'ok');
    } catch (e) {
      toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'bad');
    } finally {
      redraw();
    }
  };
}

/**
 * Settings, Backup: which folders of the shared AI folder travel with a backup. The
 * folder itself is chosen in one place, Add-ons, Rules, and this links there.
 */
function backupFoldersSection(st) {
  const section = toolSection('settings-backup-folders', 'Shared AI folder', 'Which of its folders travel with a backup');
  const run = sharedFolderAction(() => renderBackup());
  const where = cardButton('Choose the folder in Add-ons, Rules', () => openTab('mcp:rules'), { link: true });
  const { card } = cardShell({
    titleId: 'settings-backup-folders-card',
    title: 'Back up these folders',
    person: sharedFolderLine(st),
    actions: [where],
  });
  const ticks = el('section', 'account-area note-area');
  card.appendChild(ticks);
  if (!st.exists) {
    ticks.appendChild(el('div', 'qnote', 'Once the folder exists, its folders are listed here to tick.'));
  } else if (!st.subfolders.length) {
    ticks.appendChild(el('div', 'qnote', 'The folder has no folders inside it yet.'));
  }
  for (const f of st.subfolders || []) {
    const label = el('label');
    label.style.display = 'flex';
    label.style.alignItems = 'center';
    label.style.gap = 'var(--sp-4)';
    label.style.fontSize = 'var(--fs-md)';
    const box = el('input');
    box.type = 'checkbox';
    box.checked = Boolean(f.ticked);
    box.addEventListener('change', () => run(box, () => sb.sharedFolderSetBackups(toggledBackupFolders(st.backupFolders, f.name, box.checked))));
    label.appendChild(box);
    label.appendChild(el('span', null, esc(f.name)));
    ticks.appendChild(label);
  }
  section.appendChild(oneColumn(card));
  return section;
}

/**
 * What the Shared AI folder card on Add-ons, Rules says: the line under its title, the
 * words on its two buttons, and the summary beside its heading. On a computer where the
 * folder it names does not exist yet, the card says the folder is optional and that
 * Switchboard picks it up once it exists (core treats a missing folder as absent and
 * never makes it), with the summary left out because the line already says it. Every
 * other case keeps the line Settings, Backup also shows (sharedFolderLine).
 */
function sharedFolderCardView(st) {
  const summary = 'One folder for the rules and skills that all your AI tools share.';
  if (st && st.path && !st.problem && !st.exists) {
    return {
      summary: '',
      line: 'Optional. ' + summary + ' Switchboard will use ' + (st.setting || st.path) + ' once it exists.',
      choose: 'Choose another folder',
      off: 'Do not use a shared folder',
    };
  }
  return { summary, line: sharedFolderLine(st), choose: 'Choose...', off: st && st.path ? 'Turn off' : 'Use ~/.ai' };
}

/** Add-ons, Rules: the shared AI folder and the rule files every tool's rules are built from. */
function sharedFolderSection(st) {
  const view = sharedFolderCardView(st);
  const section = toolSection('settings-shared', 'Shared AI folder', view.summary, { headed: false });
  const run = sharedFolderAction(() => renderMcp());
  const choose = cardButton(view.choose, () => run(choose, () => sb.sharedFolderChoose()));
  const off = st.path
    ? cardButton(view.off, () => run(off, () => sb.sharedFolderSet(''), () => 'Shared AI folder turned off.'), { ghost: true })
    : cardButton(view.off, () => run(off, () => sb.sharedFolderSet('~/.ai')), { ghost: true });
  const { card } = cardShell({
    titleId: 'settings-shared-card',
    title: 'Shared AI folder',
    person: view.line,
    // The line is a whole sentence about what the folder is for; cut off with dots it
    // lost the part saying which folder will be used.
    wrapPerson: true,
    actions: [choose, off],
  });

  const sources = st.rulesSources || [];
  const outside = st.outsideSharedFolder || [];
  const { area: rules, head: rulesHead } = cardArea(card, 'Rule files, in the order every tool reads them', 'note-area');
  // The first file turns shared rules on and replaces every tool's rules file, so with
  // none yet it goes through Set up, which says what will change before anything does.
  const add = cardButton('Add...', () => (sources.length
    ? run(add, () => sb.rulesAddSource(), (r) => (r && r.ok ? 'Rule file added and synced to every tool.' : null))
    : openRulesSetup()));
  rulesHead.appendChild(add);
  if (!sources.length) rules.appendChild(el('div', 'qnote', 'None yet. Shared rules are off until a file is added.'));
  const save = (button, list) => run(button, () => sb.rulesSetSources(list), () => 'Rule files saved and synced.');
  sources.forEach((src, i) => {
    const row = el('div');
    row.style.display = 'flex';
    row.style.flexWrap = 'wrap';
    row.style.alignItems = 'center';
    row.style.gap = 'var(--sp-3)';
    row.style.fontSize = 'var(--fs-md)';
    row.style.margin = 'var(--sp-1) 0';
    const isOut = outside.some((o) => o.toLowerCase() === src.toLowerCase());
    const name = el('span', null, (i + 1) + '. ' + esc(src) + (isOut ? ' <b>(outside the shared folder, so not in its backups)</b>' : ''));
    name.style.flex = '1';
    name.style.wordBreak = 'break-all';
    row.appendChild(name);
    const up = cardButton('Up', () => save(up, moveRuleSource(sources, i, -1)), { ghost: true, disabled: i === 0 });
    const down = cardButton('Down', () => save(down, moveRuleSource(sources, i, 1)), { ghost: true, disabled: i === sources.length - 1 });
    const remove = cardButton('Remove', () => {
      if (!confirm(`Remove ${src} from the rule files? The rules file of every tool is rebuilt without it. The file itself stays.`)) return;
      save(remove, sources.filter((_s, j) => j !== i));
    }, { ghost: true, danger: true });
    // The saved copies of this file, fetched only when asked for.
    const versions = el('div');
    versions.style.margin = '0 0 var(--sp-3) var(--sp-6)';
    versions.hidden = true;
    const history = cardButton('History', async () => {
      if (!versions.hidden) { versions.hidden = true; return; }
      versions.hidden = false;
      versions.innerHTML = '<div class="qnote">Loading&hellip;</div>';
      try {
        const list = await sb.rulesHistory(src);
        versions.replaceChildren();
        if (!list.length) versions.appendChild(el('div', 'qnote', 'No saved versions yet. One is kept each time a sync sees this file change.'));
        list.forEach((v, n) => {
          const line = el('div');
          line.style.display = 'flex';
          line.style.flexWrap = 'wrap';
          line.style.alignItems = 'center';
          line.style.gap = 'var(--sp-3)';
          line.style.fontSize = 'var(--fs-md)';
          const label = el('span', null, esc((n + 1) + '. ' + formatRuleVersion(v)));
          label.style.flex = '1';
          const restore = cardButton('Restore', () => {
            if (!confirm('Put this version of ' + src + ' back and sync it to every tool? Its current text is kept in the history, so this can be undone.')) return;
            // run(restore, () => sb.rulesRestore(src, v.version), (r) => (r && r.error ? r.error : 'Restored and synced to every tool.'));
            run(restore, () => sb.rulesRestore(src, v.version), () => 'Restored and synced to every tool.');
          }, { ghost: true });
          line.append(label, restore);
          versions.appendChild(line);
        });
      } catch (e) {
        versions.replaceChildren(el('div', 'qnote', esc(String(e.message || e))));
      }
    }, { ghost: true });
    row.append(up, down, history, remove);
    rules.appendChild(row);
    rules.appendChild(versions);
  });
  cardNote(card, 'Why one folder', 'A rule file added here must live inside the shared folder, which is what a configuration export backs up. Files listed before the folder was set keep working and are marked.');
  section.appendChild(oneColumn(card));
  return section;
}
