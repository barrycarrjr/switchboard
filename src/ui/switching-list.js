/**
 * The grip shown on anything that can be dragged into a new order. The lanes and the
 * apps list could always be reordered, but only a grab cursor said so, and only once the
 * pointer happened to be over them, so both read as fixed lists. Hidden from screen
 * readers, because the grip is a picture of what the mouse can do, not a control.
 */
function dragHandle() {
  const grip = el('span', 'drag-handle');
  grip.setAttribute('aria-hidden', 'true');
  grip.title = 'Drag to reorder';
  return grip;
}

/**
 * "Claude Code (Anthropic)": the tool a switching list row runs and who makes it. Both names
 * come from core with the page's state (toolNames, vendorNames), because a lane stores only
 * the ids ('claude', 'anthropic'), which are settings values and keep their spelling. A maker
 * with no name is left out rather than shown as its id.
 */
// Nothing calls this since the Switching list is drawn from core (switchingListView); kept as the undo path.
// function laneToolLabel(lane, toolName = null, vendorName = null) {
//   const tool = toolName || lane.harness;
//   return vendorName && vendorName !== tool ? `${tool} (${vendorName})` : tool;
// }

/**
 * One switching list row (a lane, to the command line): an account, the billing it runs
 * on, and what "switchboard run" may spend there. The same card as an account, because a
 * row IS an account, seen from the switching list rather than from new terminals.
 */
// Nothing calls this since the Switching list is drawn from core (switchingListView); kept as the undo path.
// function laneCard(lane, account, { budget = null, onSetBudget = null, onRemove = null, reorderable = false, compact = null, onColor = null, toolName = null, vendorName = null } = {}) {
//   const billing = lane.billing === 'metered' ? 'Pay per use (API key)' : 'Subscription';
//   const actions = [];
//   if (lane.billing === 'metered' && onSetBudget) {
//     actions.push(cardButton('Set spending limit', onSetBudget, { title: 'The most this row may spend' }));
//   }
//   if (onRemove) actions.push(cardButton('Remove', onRemove, { ghost: true, title: 'Take this row off the switching list' }));
//   const { card } = cardShell({
//     titleId: `lane-${lane.id}`.replace(/[^a-zA-Z0-9_-]/g, '-'),
//     title: account ? account.label : 'Account missing',
//     person: laneToolLabel(lane, toolName, vendorName),
//     actions,
//     handle: reorderable,
//     compact,
//     color: account?.color ?? null,
//     onColor,
//   });
//   // A lane that cannot be chosen is tinted like a signed-out account, so a problem
//   // looks the same wherever it appears.
//   const blocked = !account || (lane.billing === 'metered' && !budget);
//   const { area } = cardArea(card, 'Billing', 'note-area' + (blocked ? ' warn' : ''));
//   const line = el('div', 'lane-billing');
//   line.appendChild(el('strong', null, esc(billing)));
//   if (lane.billing === 'metered') {
//     const chip = el('span', 'chip', budget ? `Spending limit: $${esc(budget)}` : 'No spending limit set, so Switchboard skips this row');
//     if (!budget) chip.classList.add('bad');
//     line.appendChild(chip);
//   }
//   area.appendChild(line);
//   area.appendChild(el('div', 'qnote', account
//     ? (lane.billing === 'metered'
//       ? 'Billed for what you use, not by a monthly plan. Switchboard skips the row until a spending limit above zero is set.'
//       : 'Runs on this account\'s subscription, and is skipped while its usage limit is reached.')
//     : 'This row points at an account that is no longer on Switchboard\'s list, so it can never be picked. Remove it, or add that folder again.'));
//   return card;
// }

/**
 * What the watch setting adds to the lane order, in one sentence, or null when it adds
 * nothing. This page described lanes as the order for "switchboard run" alone, while the
 * watch on "Switch automatically" also keeps new terminals on them. That is how a switch
 * made on the Accounts page came to be undone with nothing on screen saying why.
 *
 * `rankedTools` names the tools whose accounts are taken soonest weekly reset first
 * (core's ranksByReset), because that is only true of a tool Switchboard reads usage for
 * and that has more than one account to rank. Saying it of every tool was false for the
 * rest.
 */
// Nothing calls this since the Switching list is drawn from core (switchingListView); kept as the undo path.
// function lanesWatchNote(watchMode, rankedTools = [], keptTools = []) {
//   if (watchMode === 'auto') {
//     const list = (tools) => (tools.length > 1 ? `${tools.slice(0, -1).join(', ')} and ${tools[tools.length - 1]}` : tools[0]);
//     const kept = keptTools.length ? ` ${list(keptTools)} report no usage, so Switchboard never moves their new terminals between subscription accounts; it moves them only onto the first ready pay-per-use row, and only when the account in use is signed out or has no subscription row of its own.` : '';
//     const base = 'When an account runs out is set to Switch automatically, so new terminals follow this list too: each tool uses its first ready account in it, and the Accounts page does not offer to switch it by hand.' + kept;
//     if (!rankedTools.length) return base;
//     const names = list(rankedTools);
//     return `${base} For ${names}, runs and new terminals take the subscription accounts soonest weekly reset first instead, to use each week's limit before it resets, and the Accounts page lists them with room first in that order; this list still decides which tool comes first and settles accounts that reset at the same time.`;
//   }
//   if (watchMode === 'notify') return 'When an account runs out is set to Tell me, so Switchboard suggests moving each tool\'s new terminals to its first ready account in this list.';
//   return null;
// }

// Nothing draws this since the Switching list is drawn from core (switchingListView); kept as the undo path.
// const SWITCHING_LIST_NOTE = 'The accounts Switchboard may move work between or lend, and how each is billed. On Switch automatically the account whose week resets soonest goes first, and this list decides the rest.';

// The page before the Switching list was drawn from core (switchingListPage below). Kept
// as the undo path.
// async function renderLanes() {
//   const seq = beginRender('lanes');
//   const realPanel = $('#tab-lanes');
//   let data, state;
//   try {
//     data = await sb.getLanes();
//     state = await sb.state();
//   } catch (e) {
//     if (isCurrentRender('lanes', seq)) realPanel.innerHTML = `<div class="empty">Could not load the switching list: ${esc(e.message || e)}</div>`;
//     return;
//   }
//   if (!isCurrentRender('lanes', seq)) return;
//   t3Colors = state.t3Colors ?? {};
//   const panel = el('div');
//
//   panel.appendChild(tabSubtabs('accounts', 'lanes'));
//
//   // Reordering takes two lanes, so a single lane gets neither the grip nor the hint.
//   const reorderable = data.lanes.length > 1;
//   const section = toolSection('lanes', 'Switching list', data.lanes.length
//     ? `${data.lanes.length} row${data.lanes.length === 1 ? '' : 's'}${reorderable ? ' · drag to reorder' : ''}`
//     : 'Nothing on the list yet');
//   let isLanesCompact = localStorage.getItem('sb-compact-lanes') === 'true';
//   const lanesToolbar = el('div', 'accounts-toolbar');
//   const lanesToggleBtn = el('button', 'btn', isLanesCompact ? 'Show details' : 'Hide details');
//   lanesToggleBtn.type = 'button';
//   lanesToggleBtn.style.fontSize = '.74rem';
//   lanesToggleBtn.addEventListener('click', () => {
//     isLanesCompact = !isLanesCompact;
//     try { localStorage.setItem('sb-compact-lanes', isLanesCompact ? 'true' : 'false'); } catch {}
//     lanesToggleBtn.textContent = isLanesCompact ? 'Show details' : 'Hide details';
//     for (const c of realPanel.querySelectorAll('.account-card')) {
//       c.classList.toggle('compact', isLanesCompact);
//       const tog = c.querySelector('.account-head-toggle');
//       if (tog) {
//         tog.innerHTML = isLanesCompact ? '&#9656;' : '&#9662;';
//         tog.setAttribute('aria-expanded', isLanesCompact ? 'false' : 'true');
//       }
//       const titleId = c.querySelector('.account-name')?.id;
//       if (titleId) {
//         try { localStorage.setItem(`sb-card-compact:${titleId}`, isLanesCompact ? 'true' : 'false'); } catch {}
//       }
//     }
//   });
//   lanesToolbar.appendChild(lanesToggleBtn);
//   section.appendChild(lanesToolbar);
//   const rankedTools = Object.values(state.providers || {}).filter((p) => p.ranksByReset).map((p) => p.name);
//   const byReset = data.lanes.length && rankedTools.length ? ', in the order the note below explains' : '';
//   const lanesInfo = el('p', 'panelnote', SWITCHING_LIST_NOTE);
//   lanesInfo.style.marginTop = '4px';
//   section.appendChild(lanesInfo);
//   section.appendChild(el('p', 'panelnote', '"switchboard run" gives a job to the first ready row' + byReset + ', and a job stopped by a usage limit starts again on the next one. Between two Claude accounts the conversation goes with it, so the next account carries on mid-task rather than starting over. For any other move between Claude and Codex, it writes a handoff from what the stopped run said it did.'));
//   const keptTools = Object.values(state.providers || {}).filter((p) => p.followsLanes && p.hasQuota === false).map((p) => p.name);
//   const watchNote = data.lanes.length ? lanesWatchNote(state.watchMode, rankedTools, keptTools) : null;
//   if (watchNote) section.appendChild(el('p', 'panelnote', esc(watchNote)));
//
//   const laneIds = data.lanes.map((l) => l.id);
//   let draggedId = null;
//   const grid = el('div', 'account-grid one-column');
//
//   const laneAccounts = state.laneAccounts || state.accounts;
//   for (const lane of data.lanes) {
//     const account = laneAccounts.find((a) => a.id === lane.accountId);
//     // A lane is an account, so its color is that account's. Only a registered account can
//     // be given one: a lane can point at an account Switchboard found but does not keep.
//     const registered = account && state.accounts.some((a) => a.id === account.id);
//     const card = laneCard(lane, account, {
//       onColor: registered
//         ? (anchor) => openColorPicker(anchor, account, { t3Color: t3Colors[account.id], onSaved: renderLanes })
//         : null,
//       reorderable,
//       compact: isLanesCompact,
//       toolName: state.toolNames?.[lane.harness] ?? state.providers?.[lane.harness]?.name ?? null,
//       vendorName: state.vendorNames?.[lane.provider] ?? null,
//       budget: data.spendPolicies[lane.id]?.budget ?? null,
//       onSetBudget: async () => {
//         const current = data.spendPolicies[lane.id]?.budget || '';
//         const amt = prompt('Spending limit for this row, in dollars (a number only):', current);
//         if (amt === null) return;
//         const num = parseFloat(amt);
//         if (!isNaN(num) && num > 0) {
//           await sb.setLaneBudget(lane.id, num);
//           renderLanes();
//         } else if (amt.trim() === '') {
//           await sb.setLaneBudget(lane.id, null);
//           renderLanes();
//         } else {
//           toast('That is not a spending limit Switchboard can use. Enter a number, or leave it empty to clear it.');
//         }
//       },
//       onRemove: async () => {
//         if (!confirm('Remove this row from the switching list? Its approval and spending limit are discarded. The account and its sign-in stay.')) return;
//         await sb.removeLane(lane.id);
//         renderLanes();
//       },
//     });
//
//     card.draggable = reorderable;
//     card.addEventListener('dragstart', () => { draggedId = lane.id; card.classList.add('dragging'); });
//     card.addEventListener('dragend', () => { draggedId = null; card.classList.remove('dragging'); });
//     card.addEventListener('dragover', (ev) => { if (draggedId && draggedId !== lane.id) { ev.preventDefault(); card.classList.add('dragover'); } });
//     card.addEventListener('dragleave', () => card.classList.remove('dragover'));
//     card.addEventListener('drop', async (ev) => {
//       ev.preventDefault();
//       card.classList.remove('dragover');
//       if (!draggedId || draggedId === lane.id) return;
//       const order = laneIds.filter((id) => id !== draggedId);
//       order.splice(order.indexOf(lane.id), 0, draggedId);
//       await sb.updateLaneOrder(order);
//       renderLanes();
//     });
//     grid.appendChild(card);
//   }
//
//   if (data.lanes.length) section.appendChild(grid);
//
//   const addGrid = el('div', 'account-grid one-column');
//   const { card: addCard } = cardShell({
//     titleId: 'lane-add',
//     title: 'Add an account to the list',
//     person: 'An account and how it is billed',
//   });
//   const { area } = cardArea(addCard, 'New row', 'note-area');
//   const form = el('div', 'card-form');
//
//   const select = el('select');
//   select.appendChild(new Option('Select account...', ''));
//   for (const a of laneAccounts) select.appendChild(new Option(`${a.label} (${state.toolNames?.[a.provider] ?? state.providers?.[a.provider]?.name ?? a.provider})`, a.id));
//   form.appendChild(select);
//
//   const billing = el('select');
//   billing.appendChild(new Option('Subscription', 'subscription'));
//   billing.appendChild(new Option('Pay per use (API key)', 'metered'));
//   form.appendChild(billing);
//
//   form.appendChild(cardButton('Add', async () => {
//     const accountId = select.value;
//     if (!accountId) {
//       toast('Choose an account first.');
//       return;
//     }
//     // Which harness and vendor an account implies is decided in core, so a lane added
//     // here and one added with "switchboard lanes add" come out identical.
//     try {
//       const res = await sb.addLane({ accountId, billing: billing.value });
//       if (!res?.ok) {
//         toast('Could not add that account to the list: ' + (res?.error || 'unknown reason'));
//         return;
//       }
//       renderLanes();
//     } catch (e) {
//       toast('Could not add that account to the list: ' + (e.message || e));
//     }
//   }, { primary: true }));
//   area.appendChild(form);
//   addGrid.appendChild(addCard);
//   section.appendChild(addGrid);
//
//   // The window does not teach the word lane, but the command line keeps it, so the one
//   // place a row is named for the command line is here, once, in small type.
//   const cliWord = el('p', 'panelnote', 'The command line calls each row a lane (switchboard lanes).');
//   cliWord.style.fontSize = '.72rem';
//   section.appendChild(cliWord);
//
//   panel.appendChild(section);
//   realPanel.replaceChildren(...panel.childNodes);
// }

/**
 * The rule line at the top of the Switching list: which choice "When an account runs out"
 * is set to and the order the rows are used in on it, worded in core (switchingListView),
 * with the link to the setting on Settings, General.
 */
function switchingRuleLine(rule) {
  const box = el('div', 'sl-rule');
  for (const part of rule.parts) box.appendChild(part.bold ? el('b', null, esc(part.text)) : document.createTextNode(part.text));
  box.appendChild(document.createTextNode(' '));
  box.appendChild(switchingSettingLink(rule.link));
  return box;
}

/** The link that opens "When an account runs out" on Settings, General. */
function switchingSettingLink(label) {
  const link = el('button', 'linkbtn', esc(label));
  link.type = 'button';
  link.addEventListener('click', () => openTab('settings'));
  return link;
}

/** The three lines that say what the list is used for, each a bold label and core's words. */
function switchingUses(uses) {
  const box = el('div', 'sl-uses');
  for (const use of uses) {
    // box.appendChild(el('b', null, esc(use.label)));
    // const text = el('span', null, esc(use.text));
    // A label that is a command ("switchboard run:") is drawn as every command is.
    box.appendChild(el('b', null, commandHtml(use.label)));
    const text = el('span', null, commandHtml(use.text));
    if (use.link) {
      text.appendChild(document.createTextNode(' '));
      text.appendChild(switchingSettingLink(use.link));
    }
    box.appendChild(text);
  }
  return box;
}

/**
 * One switching list row, on one line: the grip, its number in the order really used, the
 * color, the account, its tool and billing, then its one state with the button that fixes
 * it, whether it is approved for lending, and the "..." menu. Everything comes from core
 * (switchingListView); `onAction(item, anchor)` runs a button or menu item.
 */
function switchingRow(row, { reorderable = false, onAction = () => {} } = {}) {
  const card = el('article', 'acct sl-row');
  const titleId = `lane-${row.id}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  card.setAttribute('aria-labelledby', titleId);
  card.draggable = reorderable;
  if (reorderable) card.appendChild(dragHandle());
  card.appendChild(el('span', 'sl-num', esc(row.number)));
  const main = el('div', 'sl-main');
  const top = el('div', 'sl-line1');
  top.appendChild(el('span', 'sl-dot', colorDot(row.color, true)));
  const name = el('span', 'sl-name', esc(row.name));
  name.id = titleId;
  top.appendChild(name);
  top.appendChild(el('span', 'sl-tool', esc(row.tool)));
  main.appendChild(top);
  const line = el('div', 'sl-line2');
  line.appendChild(statusMark(row.state.tone, row.state.text));
  // const fix = row.state.action;
  // if (fix) line.appendChild(cardButton(fix.label, () => onAction(fix, card)));
  // if (row.lending) {
  //   // The lending words and their Approve button wrap as one, so a row with a fix of its
  //   // own never leaves Approve alone on a line under words it belongs to.
  //   const lend = el('span', 'sl-lending');
  //   lend.appendChild(el('span', 'sl-lend', esc(row.lending.text)));
  //   const approve = row.lending.approve;
  //   if (approve) lend.appendChild(cardButton(approve.label, () => onAction({ kind: 'approve', ...approve }, card)));
  //   line.appendChild(lend);
  // }
  // for (const b of line.querySelectorAll('.btn')) b.classList.add('sl-btn');
  if (row.lending) line.appendChild(el('span', 'sl-lend', esc(row.lending.text)));
  main.appendChild(line);
  card.appendChild(main);
  // A row's buttons (the one that fixes its state, Approve for lending) sit in one column at
  // the right, before "...", at the small button height, so every row is one height and a
  // person finds each row's step in the same place; buttons inside the words had each row's
  // step start somewhere else and made rows with a button taller.
  const actions = el('div', 'sl-actions');
  const fix = row.state.action;
  if (fix) actions.appendChild(cardButton(fix.label, () => onAction(fix, card)));
  const approve = row.lending?.approve;
  if (approve) actions.appendChild(cardButton(approve.label, () => onAction({ kind: 'approve', ...approve }, card)));
  for (const b of actions.children) b.classList.add('sl-btn');
  if (actions.children.length) card.appendChild(actions);
  const holder = el('span', 'menu-holder');
  attachMenu(holder, row.menu.map((item) => ({ label: item.label, danger: item.danger === true, onClick: () => onAction(item, holder.children[0]) })));
  holder.children[0].setAttribute('aria-label', `More for ${row.name}`);
  holder.children[0].addEventListener('click', () => placeMenu(holder.children[0], holder.children[1]));
  card.appendChild(holder);
  return card;
}

/**
 * What a row's buttons and menu items do. Each ends by drawing the page again from what
 * core now says, except Sign in and Approve: they open a terminal or a window and change
 * nothing here until the person finishes there, so they watch that row until core says
 * something else about it (watchSwitchingRow).
 */
async function switchingAction(item, row, anchor) {
  if (item.kind === 'signin') {
    try {
      await sb.signin(row.accountId);
    } catch (e) {
      toast('Could not open sign-in: ' + (e.message || e), 'bad');
      return;
    }
    // renderLanes();
    watchSwitchingRow(row);
  } else if (item.kind === 'approve') {
    if (!confirm(item.confirm)) return;
    try {
      const r = await sb.fix(item.action, item.args);
      toast(r.did || 'Done.', 'ok');
    } catch (e) {
      toast('Could not open the approval: ' + (e.message || e), 'bad');
      return;
    }
    watchSwitchingRow(row);
  } else if (item.kind === 'color') {
    openColorPicker(anchor, row.account, { t3Color: t3Colors[row.account.id], onSaved: renderLanes });
  } else if (item.kind === 'budget') {
    const amt = prompt('Spending limit for this row, in dollars (a number only):', row.budget ?? '');
    if (amt === null) return;
    const num = parseFloat(amt);
    if (!isNaN(num) && num > 0) await sb.setLaneBudget(row.id, num);
    else if (amt.trim() === '') await sb.setLaneBudget(row.id, null);
    else {
      toast('That is not a spending limit Switchboard can use. Enter a number, or leave it empty to clear it.');
      return;
    }
    renderLanes();
  } else if (item.kind === 'remove') {
    if (!confirm(item.confirm)) return;
    const r = await sb.removeLane(row.id);
    if (r && r.ok === false) toast('Could not remove that row: ' + (r.error || 'unknown reason'), 'bad');
    renderLanes();
  }
}

/** Drag one row onto another to put it in that place. The order is saved through core. */
function switchingDrag(card, id, ids, drag) {
  card.addEventListener('dragstart', () => { drag.id = id; card.classList.add('dragging'); });
  // card.addEventListener('dragend', () => { drag.id = null; card.classList.remove('dragging'); });
  card.addEventListener('dragend', () => {
    drag.id = null;
    card.classList.remove('dragging');
    switchingHoldOver();
  });
  card.addEventListener('dragover', (ev) => { if (drag.id && drag.id !== id) { ev.preventDefault(); card.classList.add('dragover'); } });
  card.addEventListener('dragleave', () => card.classList.remove('dragover'));
  card.addEventListener('drop', async (ev) => {
    ev.preventDefault();
    card.classList.remove('dragover');
    if (!drag.id || drag.id === id) return;
    const order = ids.filter((x) => x !== drag.id);
    order.splice(order.indexOf(id), 0, drag.id);
    await sb.updateLaneOrder(order);
    renderLanes();
  });
}

/**
 * A button that puts accounts on the switching list through core (putAccountsOnList): every
 * registered account from the Switching list ("Put my accounts on the list"), or one tool's
 * from the line under its heading on Accounts ("Add both accounts"). `redraw` draws the
 * page it sits on again.
 */
function putOnListButton(label, toolId, cls, redraw) {
  const button = el('button', cls, esc(label));
  button.type = 'button';
  button.addEventListener('click', async () => {
    try {
      const r = await sb.putOnList(toolId);
      if (r && r.ok === false) toast('Could not change the switching list: ' + (r.error || 'unknown reason'), 'bad');
      else toast('Added to the switching list.', 'ok');
    } catch (e) {
      toast('Could not change the switching list: ' + (e.message || e), 'bad');
    }
    redraw();
  });
  return button;
}

/**
 * The form "+ Add an account to the list" opens in its place: an account, how it is billed,
 * Add and Cancel. Which tool and maker an account implies is decided in core, so a row added
 * here and one added with "switchboard lanes add" come out identical.
 */
function switchingAddForm(add, button) {
  const box = el('div', 'sl-add acct');
  const form = el('div', 'card-form');
  const account = el('select');
  // account.setAttribute('aria-label', 'Account');
  const pick = el('option', null, 'Select account...');
  pick.value = '';
  account.appendChild(pick);
  for (const a of add.accounts) {
    const o = el('option', null, esc(a.label));
    o.value = a.id;
    account.appendChild(o);
  }
  // form.appendChild(account);
  // form.appendChild(fieldBox('Account', account));
  form.appendChild(fitsChoices(account, fieldBox('Account', account)));
  const billing = el('select');
  // billing.setAttribute('aria-label', 'Billed as');
  for (const b of add.billing) {
    const o = el('option', null, esc(b.label));
    o.value = b.id;
    billing.appendChild(o);
  }
  // form.appendChild(billing);
  // form.appendChild(fieldBox('Billed as', billing));
  form.appendChild(fitsChoices(billing, fieldBox('Billed as', billing)));
  form.appendChild(cardButton('Add', async () => {
    if (!account.value) {
      toast('Choose an account first.');
      return;
    }
    try {
      const res = await sb.addLane({ accountId: account.value, billing: billing.value });
      if (!res?.ok) {
        toast('Could not add that account to the list: ' + (res?.error || 'unknown reason'), 'bad');
        return;
      }
      renderLanes();
    } catch (e) {
      toast('Could not add that account to the list: ' + (e.message || e), 'bad');
    }
  }, { primary: true }));
  // form.appendChild(cardButton('Cancel', () => box.replaceWith(button), { ghost: true }));
  // Closing the form ends the hold it put on drawing the page (switchingBusy).
  form.appendChild(cardButton('Cancel', () => {
    box.replaceWith(button);
    switchingHoldOver();
  }));
  box.appendChild(form);
  return box;
}

/**
 * The whole Switching list page from core's view (state.switchingList): the heading with
 * its count, the first words, the rule line, what the list is used for, one row per entry,
 * "Put my accounts on the list" while some account is not on it, the add button and, in
 * small type at the foot, the one place the command line's word for a row is named.
 */
function switchingListPage(view) {
  const panel = el('div');
  panel.appendChild(tabSubtabs('accounts', 'lanes'));
  const section = toolSection('lanes', 'Switching list', view.count);
  section.querySelector('.provider-head').classList.add('sl-head');
  // if (view.intro) section.appendChild(el('p', 'sl-lead', esc(view.intro)));
  // section.appendChild(el('p', 'sl-lead', esc(view.lead)));
  if (view.rule) section.appendChild(switchingRuleLine(view.rule));
  section.appendChild(switchingUses(view.uses));
  if (view.rows.length) {
    const list = el('div', 'sl-list');
    const ids = view.rows.map((r) => r.id);
    const drag = { id: null };
    for (const row of view.rows) {
      const card = switchingRow(row, { reorderable: view.reorderable, onAction: (item, anchor) => switchingAction(item, row, anchor) });
      if (view.reorderable) switchingDrag(card, row.id, ids, drag);
      list.appendChild(card);
    }
    section.appendChild(list);
  }
  if (view.putMine) section.appendChild(putOnListButton(view.putMine.label, null, 'btn sl-put', renderLanes));
  const add = el('button', 'addbtn', esc(view.add.label));
  add.type = 'button';
  add.addEventListener('click', () => add.replaceWith(switchingAddForm(view.add, add)));
  section.appendChild(add);
  // The first words of an empty list and what the list is, under the rows and the add button
  // rather than above them (noteUnderContent), before the foot.
  if (view.intro) section.appendChild(noteUnderContent(esc(view.intro)));
  section.appendChild(noteUnderContent(esc(view.lead)));
  // section.appendChild(el('p', 'panelnote sl-foot', esc(view.foot)));
  section.appendChild(el('p', 'panelnote sl-foot', commandHtml(view.foot)));
  // The keyboard leaving the page lets a change held back while it was there be drawn.
  // section.addEventListener('focusout', (ev) => {
  //   if (!section.contains(ev.relatedTarget)) switchingHoldOver();
  // });
  // The focus leaving a box in the add form may end the hold (switchingBusy decides again).
  section.addEventListener('focusout', () => switchingHoldOver());
  panel.appendChild(section);
  return panel;
}

async function renderLanes() {
  const seq = beginRender('lanes');
  const realPanel = $('#tab-lanes');
  // A page that cannot be read or drawn says so in place of a blank panel.
  try {
    const state = await sb.state();
    if (!isCurrentRender('lanes', seq)) return;
    t3Colors = state.t3Colors ?? {};
    const putFocusBack = keepFocus(realPanel);
    realPanel.replaceChildren(...switchingListPage(state.switchingList).childNodes);
    putFocusBack();
    switchingWatch.drawn = JSON.stringify(state.switchingList);
    watchSwitchingList(seq);
  } catch (e) {
    // if (isCurrentRender('lanes', seq)) realPanel.innerHTML = `<div class="empty">Could not load the switching list: ${esc(e.message || e)}</div>`;
    if (!isCurrentRender('lanes', seq)) return;
    realPanel.innerHTML = `<div class="empty">Could not load the switching list: ${esc(e.message || e)}</div>`;
    // Nothing is drawn from core now, so the minute check finds a change at its next tick
    // and tries the page again, rather than leave the error until something else changes.
    switchingWatch.drawn = null;
    watchSwitchingList(seq);
  }
}

/**
 * What keeps the Switching list current, the way the minute check keeps Accounts current:
 * `drawn` is core's view the page was last drawn from, as one comparable string; `timer` the
 * minute check; `rows` the rows being watched after their own Sign in or Approve.
 */
const switchingWatch = { drawn: null, timer: null, rows: new Set(), held: false };

/**
 * Whether the person is in the middle of something on the Switching list that a drawing
 * would throw away: the add form, an open "..." menu, a row being dragged (a new drawing
 * makes new rows, which refuse the drop), or typing or choosing in a box on the page
 * (editingIn). A focused button never counts: Sign in and Approve keep the focus after a
 * click, and holding for it left the row offering the fix after it was done.
 */
function switchingBusy(panel) {
  if (panel.querySelector('.sl-add') || panel.querySelector('.dragging')) return true;
  if ([...panel.querySelectorAll('.menu')].some((m) => m.classList.contains('open'))) return true;
  // return keyboard && panel.contains(document.activeElement);
  return editingIn(panel);
}

/**
 * Draw the Switching list again when what core says about it has changed since it was
 * drawn: a row's sign-in, limit, approval or place in the order, the account new terminals
 * use, or a setting. Only while the page is on screen, and never while the person is in the
 * middle of something (switchingBusy); a change held back that way is drawn once it ends
 * (switchingHoldOver). Called on every refresh the window gets, when the window is shown
 * again and by the minute check, so a change made in the tray, a terminal or a browser shows
 * here too.
 */
async function refreshLanesIfChanged() {
  const panel = $('#tab-lanes');
  if (!panel.classList.contains('on')) return false;
  const seq = renderSeqs['lanes'];
  let state;
  try {
    state = await sb.state();
  } catch {
    return false;
  }
  if (!isCurrentRender('lanes', seq)) return false;
  if (JSON.stringify(state.switchingList) === switchingWatch.drawn) return false;
  // if (panel.querySelector('.sl-add') || [...panel.querySelectorAll('.menu')].some((m) => m.classList.contains('open'))) return false;
  if (switchingBusy(panel)) {
    switchingWatch.held = true;
    return false;
  }
  renderLanes();
  return true;
}

/**
 * Something that may have held the page back has ended (a drag, the add form, a menu, the
 * focus leaving a box): draw the change that was held back meanwhile, if there was one and
 * nothing else still holds it, rather than leave it until the minute check.
 */
function switchingHoldOver() {
  if (!switchingWatch.held) return;
  switchingWatch.held = false;
  refreshLanesIfChanged();
}

/**
 * The minute check, as watchAccountUsage does for Accounts: a limit that resets, or a sign-in
 * or approval finished somewhere else, changes nothing the window is told about. One timer at
 * a time, replaced by the next drawing; a tick does nothing while the page is off screen or
 * the window is away in the tray, and leaving the page stops it (openTab).
 */
function watchSwitchingList(seq) {
  clearInterval(switchingWatch.timer);
  switchingWatch.timer = setInterval(() => {
    if (!shouldPollUsage({
      current: isCurrentRender('lanes', seq),
      tabOn: $('#tab-lanes').classList.contains('on'),
      hidden: document.hidden,
    })) return;
    refreshLanesIfChanged();
  }, USAGE_POLL_MS);
}

/**
 * After a row's own Sign in or Approve, watch that row until core says something else about
 * it (the sign-in or the approval landed), then draw the page again, so the row never goes on
 * offering a fix that is done. Once per row at a time, for about five minutes (pollUntil); a
 * person who takes longer than the watch is caught by the minute check. The window going away
 * to the tray ends the watch without reading anything more, because showing the window again
 * draws the page anyway. Neither waits for the focus to leave the button that was clicked
 * (switchingBusy).
 */
function watchSwitchingRow(row) {
  if (switchingWatch.rows.has(row.id)) return;
  switchingWatch.rows.add(row.id);
  const drawn = JSON.stringify([row.state, row.lending]);
  const over = () => {
    switchingWatch.rows.delete(row.id);
    // refreshLanesIfChanged();
    // if (!document.hidden) refreshLanesIfChanged(false);
    if (!document.hidden) refreshLanesIfChanged();
  };
  pollUntil(async () => {
    if (document.hidden) return true;
    const now = (await sb.state()).switchingList?.rows?.find((r) => r.id === row.id);
    return !now || JSON.stringify([now.state, now.lending]) !== drawn;
  }, over, over);
}
