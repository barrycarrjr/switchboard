/**
 * Which tools get a section of their own, so the page shows your machine rather than a
 * catalogue of everything Switchboard could manage. The rest belong behind "Add another
 * tool".
 *
 * A tool that is not installed never takes a section, whatever is registered for it.
 * Every button on such a section is inert: the account cannot be switched to, cannot be
 * signed in and cannot run. This was tried the other way first, showing the section with
 * a note that the tool was missing, and it read as a working account with a caption
 * nobody connected to the dead buttons beneath it.
 *
 * Nothing is deleted by hiding it. The registration stays in accounts.json, the section
 * returns the moment the tool is back, `switchboard accounts` still lists it, and the
 * shelf below says how many registrations a missing tool still holds, so none of it is
 * invisible.
 *
 * Registrations arrive on their own, which is what makes this matter: Switchboard
 * registers a vendor folder it finds at startup, so merely installing a tool creates an
 * account, and uninstalling it leaves that account behind to keep an empty section alive.
 */
function splitToolsByPresence(providers, accounts, candidates) {
  const mine = (p) => p.installed !== false
    && (accounts.some((a) => a.provider === p.id) || candidates.some((c) => c.provider === p.id));
  return { present: providers.filter(mine), absent: providers.filter((p) => !mine(p)) };
}

/** What the shelf says about a tool you do not have, so a hidden registration is still
 * accounted for rather than silently dropped. */
function shelfNote(provider, accounts) {
  const mine = accounts.filter((a) => a.provider === provider.id).length;
  if (!mine) return provider.note ?? null;
  const held = `not installed · ${mine} account${mine === 1 ? '' : 's'} kept for when it is back`;
  return provider.note ? `${held} · ${provider.note}` : held;
}

/**
 * The line under a tool's heading on the Accounts page. Pure, because it is the one
 * place that has to say something true in three different situations at once.
 *
 * It says nothing about the tool being installed, because a section is only built for a
 * tool that is. That was tried: a section with a "not installed" caption above buttons
 * that all quietly did nothing read as a working account, so the section is hidden now
 * and the shelf accounts for it instead. See `splitToolsByPresence`.
 */
function accountsSectionSummary(accountCount, candidateCount, active, followsLanes = false, byReset = true) {
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (active) return `New terminals use: ${active.label}${followsLanes ? (byReset ? ', picked by soonest weekly reset' : ', set by the switching list') : ''} · ${plural(accountCount, 'account')}`;
  if (accountCount) return `${plural(accountCount, 'account')} · the folder in use is not one of them`;
  return `${plural(candidateCount, 'folder')} found, none added yet`;
}

/**
 * The order a tool's account cards are shown in. When the watch picks the account, the
 * order they would be used in, worked out in core (`accountOrder`) so the page lists them
 * exactly as the tray menu does; the heading says how that order is decided, and a list in
 * any other order beside it read as though the rule was not being followed. Otherwise the
 * account in use first, then the rest as registered. Pure, so it can be tested.
 */
function accountsInListOrder(accounts, p) {
  const order = Array.isArray(p?.accountOrder) ? p.accountOrder : null;
  if (order) {
    const place = (a) => (order.includes(a.id) ? order.indexOf(a.id) : order.length);
    return [...accounts].sort((a, b) => place(a) - place(b));
  }
  return [...accounts].sort((a, b) => Number(b.id === p?.activeAccountId) - Number(a.id === p?.activeAccountId));
}

/**
 * The badge beside an account's name. An account the watch passes over for being too close
 * to a limit is marked, because it is listed after accounts that reset later, beside a
 * summary saying the account in use was picked by soonest weekly reset; unmarked, the list
 * read as out of order. The tray menu says the same thing with its own words.
 */
function accountBadge(p, a) {
  // if (a.id === p?.activeAccountId) return 'NEW TERMINALS';
  // if (Array.isArray(p?.outIds) && p.outIds.includes(a.id)) return 'LIMIT REACHED';
  // return Array.isArray(p?.nearlyOutIds) && p.nearlyOutIds.includes(a.id) ? 'NEARLY AT LIMIT' : null;
  // Decided in core with the account data (accountBadge in core/state-tones.js): the words
  // and the colour, the same the Usage Monitor's card is given.
  return p && p.badges && p.badges[a.id] ? p.badges[a.id] : null;
}

/** Sign in from the message after an account was added: the card's own scoped sign-in. */
async function signInAdded(accountId) {
  try {
    // await sb.signin(accountId);
    // The same sign-in "+ Add account" starts, so a second account of a tool is asked what
    // should happen when one runs out once it lands.
    await sb.signin(accountId, { added: true });
  } catch (e) {
    signInFailed(e);
  }
  renderAccounts();
}

async function addToolAccount(p) {
  try {
    const r = await sb.addAccount(p.id);
    // if (r.ok) toast(`Added "${r.account.label}". Sign it in from a terminal: ${r.loginHint}`);
    // The sign-in command stays under the tabs until dismissed: a toast was gone before it
    // could be typed.
    // if (r.ok) actionNote(`Added "${r.account.label}". Sign it in from a terminal:`, { command: r.loginHint });
    // The tool's own sign-in line (loginHint) signs in the folder new terminals use, not the
    // account just added, and for some tools it is not even a command. So the message offers
    // the sign-in the card uses, scoped to this account's folder, instead of a line to copy.
    // if (r.ok) actionNote(`Added "${r.account.label}". If its folder is not signed in yet, sign it in now or later from its card.`, { button: { label: 'Sign in', run: () => signInAdded(r.account.id) } });
    // A folder that is already signed in needs nothing more, so it is only told.
    if (r.ok && r.signedIn === true) toast(`Added "${r.account.label}". Its folder is already signed in.`, 'ok');
    else if (r.ok) actionNote(r.signedIn === false ? `Added "${r.account.label}". Its folder is not signed in yet: sign it in now, or later from its card.` : `Added "${r.account.label}". If its folder is not signed in yet, sign it in now or later from its card.`, { button: { label: 'Sign in', run: () => signInAdded(r.account.id) } });
  } catch (e) {
    toast('Could not add that account: ' + (e.message || e), 'bad');
  }
}

/**
 * Add a brand-new account: ask only for a name, let Switchboard make the folder, then
 * open the vendor's sign-in pointed at it.
 *
 * The button used to open a folder picker straight away, which only suits a login that
 * already exists on this machine. Someone who has just bought another subscription has
 * nothing to pick, so a name is the question and picking a folder is the side door.
 */
function addAccountForm(p, button, { name = '', focus = true } = {}) {
  const form = el('div', 'add-account-form');
  const input = el('input', 'account-name-input');
  input.placeholder = 'Name, for example Work';
  input.setAttribute('aria-label', `Name for the new ${p.name} account`);
  // The form and the name typed in it are remembered on the page, so any drawing of Accounts
  // draws them again (renderAccounts) instead of throwing them away; `name` and `focus` are
  // how a drawing hands them back without taking the keyboard from wherever it is.
  input.value = name;
  // accountsOpen.forms.set(p.id, { tool: { id: p.id, name: p.name }, name });
  // Where it was opened is kept too: a tool with no section of its own has a button both in
  // Getting started and in its row under "Add another tool", and the form stays at the one used.
  accountsOpen.forms.set(p.id, { tool: { id: p.id, name: p.name }, name, inShelf: Boolean(button.closest?.('.tool-shelf')) });
  input.addEventListener('input', () => {
    const open = accountsOpen.forms.get(p.id);
    if (open) open.name = input.value;
  });
  // const close = () => form.replaceWith(button);
  // // Closing the form ends the hold it put on drawing the page (refreshAccountsIfChanged).
  // const close = () => {
  //   form.replaceWith(button);
  //   accountsHoldOver();
  // };
  const close = () => {
    form.replaceWith(button);
    accountsOpen.forms.delete(p.id);
  };
  const create = async () => {
    const label = input.value.trim();
    if (!label) { input.focus(); return; }
    createButton.disabled = true;
    try {
      const r = await sb.createAccount(p.id, label);
      // The waiting card core now holds for it takes over from here, and stays on screen.
      await sb.signin(r.account.id, { added: true });
      accountsOpen.forms.delete(p.id);
      renderAccounts();
    } catch (e) {
      createButton.disabled = false;
      toast('Could not add that account: ' + ipcErrorText(e), 'bad');
    }
  };
  const createButton = cardButton('Add and sign in', create, { primary: true });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') create();
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
  });
  form.appendChild(input);
  form.appendChild(createButton);
  // Cancel is a plain button everywhere, as in every dialog and the other forms.
  form.appendChild(cardButton('Cancel', close));
  // form.appendChild(cardButton('Use a folder that already has a login', () => { close(); addToolAccount(p); }, { link: true }));
  form.appendChild(cardButton('I already have a signed-in folder for this account', () => { close(); addToolAccount(p); }, { link: true }));
  form.appendChild(el('p', 'add-account-note', esc(ADD_ACCOUNT_NOTE)));
  button.replaceWith(form);
  if (focus) input.focus();
}

/**
 * What the person has open on Accounts that a drawing would otherwise close: whether they
 * opened or closed "Add another tool" (null until they touch it), and each tool's open
 * "+ Add ... account" form with the name typed in it. Every drawing reads it, so the minute
 * check, a refresh from the main process and a finished sign-in wait can all draw the page
 * without holding back and without losing either.
 */
const accountsOpen = { shelf: null, forms: new Map() };

// What happens next, under the name box. The words are core's (core/account-cards.js,
// ADD_ACCOUNT_NOTE); test/ui-account-cards.test.js keeps the two the same.
const ADD_ACCOUNT_NOTE = 'Switchboard makes a new folder for this account and opens a terminal where you sign in with your browser. Your other accounts are not touched.';

/**
 * The card that waits for a sign-in, from state.signInWaits (core's signInWaitViews). It is
 * held by the main process, so it stays on screen however often the page is drawn, until
 * the person answers it or presses Stop waiting.
 */
function signInWaitCard(w, runOutChoices) {
  const box = el('div', 'signin-wait ' + w.kind);
  box.dataset.waitFor = w.accountId;
  box.setAttribute('role', 'status');
  const textId = `wait-${w.accountId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  const text = el('div', 'signin-wait-text', esc(w.text));
  text.id = textId;
  box.appendChild(text);
  if (w.sameEmail) box.appendChild(el('div', 'signin-wait-warn', esc(w.sameEmail)));
  const row = el('div', 'signin-wait-actions');
  for (const b of w.buttons) row.appendChild(cardButton(b.label, () => answerSignInWait(w, b.id), { primary: b.id === 'use' }));
  box.appendChild(row);
  if (w.ask) {
    const ask = el('div', 'signin-wait-ask');
    const label = el('span', null, esc(w.ask.text));
    label.id = `${textId}-ask`;
    ask.appendChild(label);
    ask.appendChild(runOutChoiceGroup(runOutChoices, label.id));
    box.appendChild(ask);
  }
  if (w.list) {
    const ask = el('div', 'signin-wait-ask');
    ask.appendChild(el('span', null, esc(w.list.text)));
    const answer = async (yes) => {
      try {
        const r = await sb.answerListQuestion(w.list.toolId, yes);
        if (r && r.ok === false) toast(r.error || 'That question no longer applies.', 'bad');
        else if (yes) toast('Added to the switching list.', 'ok');
      } catch (e) {
        toast('Could not change the switching list: ' + (e.message || e), 'bad');
      }
      renderAccounts();
    };
    ask.appendChild(cardButton('Yes', () => answer(true)));
    ask.appendChild(cardButton('No', () => answer(false), { ghost: true }));
    box.appendChild(ask);
  }
  return box;
}

/** What each button on the waiting card does. Every answer but Open the terminal again ends the wait. */
async function answerSignInWait(w, id) {
  try {
    if (id === 'reopen') {
      await sb.signin(w.accountId);
    } else {
      if (id === 'use') {
        await sb.setActive(w.accountId);
        toast('New terminals and apps will use it now. Running processes are unchanged.', 'ok');
      }
      await sb.stopWaiting(w.accountId);
    }
  } catch (e) {
    if (id === 'reopen') signInFailed(e);
    else toast('Could not do that: ' + ipcErrorText(e), 'bad');
  }
  renderAccounts();
}

// The waiting cards being watched, so a drawing of the page starts no second watch.
const signInWatches = new Set();

/**
 * Watch a waiting card until core says something else about it (the sign-in landed, or
 * five minutes passed), then draw the page again. A card that says "Not signed in yet" is
 * not watched every few seconds: the minute check (refreshAccountsIfChanged) notices a
 * sign-in that lands later.
 */
function watchSignInWait(w) {
  if (w.kind !== 'waiting' || signInWatches.has(w.accountId)) return;
  signInWatches.add(w.accountId);
  const over = () => {
    signInWatches.delete(w.accountId);
    renderAccounts();
  };
  pollUntil(async () => (await sb.state()).signInWaits?.find((x) => x.accountId === w.accountId)?.kind !== 'waiting', over, over);
}

/**
 * Why "Use for new terminals" is refused, or null when the switch may go ahead.
 *
 * An account with no usable login gives every new terminal a folder that cannot run
 * anything, and the usage watch already refuses to make such an account the default on
 * its own. Offering the same switch by hand contradicted that, and with the watch on
 * "auto" the switch was undone within the minute anyway.
 *
 * A status that could not be read is not a refusal. Only a confirmed signed-out account
 * is blocked, so a check that fails to run never strands anyone on one account.
 */
// Nothing calls this since the account cards take their buttons from core (accountCardView); kept as the undo path.
// function switchBlockedReason(label, login) {
//   if (login?.signedIn !== false) return null;
//   const detail = String(login.detail || 'Not signed in').replace(/\.+$/, '');
//   return `${detail}. Sign ${label} in before using it for new terminals.`;
// }

/**
 * What a card offers for making its account the one new sessions use.
 *
 * Normally the switch. When the watch picks the tool's account from its lanes, it would
 * switch a choice made here straight back within five minutes, so the card says the
 * choice is made automatically, explains how on hover, and takes you to the lanes. The
 * decision and its wording both come from core (defaultFollowsLanes), so this cannot
 * offer what the tray refuses. A tool with no usage reading is never moved between
 * subscription accounts (see core's followsLanesNote), so its label does not claim the
 * lanes set it.
 */
// Nothing calls this since the account cards take their buttons from core (accountCardView); kept as the undo path.
// function switchControl(p, a, login) {
//   if (p.followsLanes) {
//     const label = p.hasQuota === false ? 'No usage reading' : (p.ranksByReset === false ? 'Set by the switching list' : 'Picked automatically');
//     return cardButton(label, () => openTab('lanes'), {
//       link: true,
//       title: p.followsLanesNote || 'New terminals use the ready account whose weekly limit resets soonest.',
//     });
//   }
//   const blocked = switchBlockedReason(a.label, login);
//   return cardButton('Use for new terminals', async () => {
//     try {
//       await sb.setActive(a.id);
//       toast(`New terminals and apps will use ${p.name}: ${a.label}. Running processes are unchanged.`);
//     } catch (e) {
//       toast('Switch failed: ' + (e.message || e));
//     }
//   }, {
//     primary: true,
//     disabled: Boolean(blocked),
//     title: blocked ?? `Use ${a.label} for new ${p.name} terminals`,
//   });
// }

/**
 * Whether a card offers to sign this account out.
 *
 * Two things have to be true. The vendor must publish a sign-out command of its own,
 * because Switchboard never deletes a credential file itself, and there has to be a
 * login there to remove: on a signed-out or unreadable folder the button would either
 * do nothing or claim to have removed something nobody could see.
 */
// Nothing calls this since the account cards take their "..." menu from core (accountCardView); kept as the undo path.
// function offersSignOut(provider, login) {
//   return Boolean(provider?.canSignOut) && login?.signedIn === true;
// }

/**
 * The dot and its few words for an account's sign-in (core's accountCardView): green
 * "Signed in", amber "Not signed in" or "Needs a new sign-in", grey "Sign-in not known" with
 * when it was checked.
 */
function cardStateMark(view) {
  const checked = view.checkedAt ? ` · checked ${new Date(view.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
  return statusMark(view.tone, view.stateText + checked);
}

/**
 * The lines under an account's name: who it is with its state at the end, or, when the
 * state sits beside the name, who it is alone; then the quiet line core gave, if any.
 */
function cardLines(view) {
  const lines = [];
  const person = view.person ? el('div', 'account-person', esc(view.person)) : null;
  if (person) person.title = view.person;
  if (view.stateAt === 'line' || person) {
    const line = el('div', 'head-line');
    if (person) line.appendChild(person);
    if (view.stateAt === 'line') line.appendChild(cardStateMark(view));
    lines.push(line);
  }
  if (view.quiet) lines.push(el('div', 'head-line quiet', esc(view.quiet)));
  return lines;
}

/**
 * Open a "..." menu below its button, kept on screen. It is fixed to the window rather
 * than the card, because a card clips anything that spills past its rounded corners, and
 * it closes when the page scrolls away from it.
 */
function placeMenu(toggle, menu) {
  if (!menu.classList.contains('open')) return;
  menu.classList.add('floating');
  const r = toggle.getBoundingClientRect();
  const below = r.bottom + 4;
  const high = menu.offsetHeight;
  menu.style.top = `${below + high > window.innerHeight - 8 ? Math.max(8, r.top - high - 4) : below}px`;
  menu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  const close = () => {
    closeMenus();
    window.removeEventListener('scroll', close, true);
  };
  window.addEventListener('scroll', close, true);
}

/**
 * One registered account, drawn from what core said about it (state.cards, see
 * core/account-cards.js): its state at a glance, the buttons in view and the "..." menu.
 * The only card here that can switch, rename and report usage.
 */
/**
 * One account's card. `keepDotSpace`: another account of the same tool has a color, so this
 * one keeps the color square's empty space and the names line up (accountDot).
 */
// function accountCard(p, account, view) {
function accountCard(p, account, view, { keepDotSpace = false } = {}) {
  const a = account;
  const v = view;
  const isDefault = a.id === p.activeAccountId;
  const login = a.login || {
    signedIn: null, level: 'info', detail: 'Sign-in status unavailable', verified: false,
  };
  // The sign-in terminal opens and the page draws the waiting card core now holds for it.
  const openAccountSignin = async () => {
    try {
      await sb.signin(a.id);
    } catch (e) {
      signInFailed(e);
      return;
    }
    renderAccounts();
  };

  /**
   * Sign this account out through the vendor's own logout command.
   *
   * The default account is warned about by name: everything new on this machine picks it
   * up, so signing it out is the one case where the next terminal opened stops working
   * rather than simply this card going grey.
   */
  const signOutAccount = async () => {
    const consequence = isDefault
      ? `\n\n${a.label} is the account new ${p.name} terminals use, so they will have no sign-in until it is signed in again.`
      : '';
    if (!confirm(`Sign "${a.label}" out of ${p.name}? The account stays on Switchboard's list and its folder is never deleted.${consequence}`)) return;
    try {
      const result = await sb.signout(a.id);
      // toast(result.detail);
      // A result core marked as holding a command (core/command-text.js) shows it on its own
      // line with Copy, in a message that stays; anything else is a passing toast.
      // if (result && result.command) actionNote(result.windowDetail || result.detail, { command: result.command });
      // else toast(result.detail);
      // A sign-out that could not finish stays as a message with Open terminal on this same
      // account (core/signout.js): a command copied into any other terminal would sign out
      // the account that terminal uses.
      if (result && result.openTerminal) {
        actionNote(result.windowDetail || result.detail, { button: { label: 'Open terminal', run: () => sb.openTerminal(result.openTerminal.bin, a.id) } });
      // } else toast(result.detail);
      // A sign-out that ran but left the credential readable is a failure (ok: false).
      } else toast(result.detail, result && result.ok === false ? 'bad' : 'ok');
    } catch (e) {
      toast('Sign-out failed: ' + (e.message || e), 'bad');
    }
    renderAccounts();
  };

  const removeFromList = async () => {
    if (!confirm(`Remove "${a.label}" from Switchboard's list? Its folder and sign-in stay on this computer. A switching list row for it stops working until that row is removed too.`)) return;
    try {
      await sb.removeAccount(a.id);
    } catch (e) {
      toast('Remove failed: ' + (e.message || e), 'bad');
    }
  };

  const useForNewTerminals = async () => {
    try {
      await sb.setActive(a.id);
      toast(`New terminals and apps will use ${p.name}: ${a.label}. Running processes are unchanged.`, 'ok');
    } catch (e) {
      toast('Switch failed: ' + (e.message || e), 'bad');
    }
  };

  const titleId = `account-${p.id}-${a.id}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  const menuHolder = el('span', 'menu-holder');
  const run = (item) => ({
    signin: openAccountSignin,
    use: useForNewTerminals,
    terminal: () => sb.openTerminal(item.bin, a.id),
    rename: () => startRename(true),
    color: () => openColorPicker(menuHolder.children[0], a, { t3Color: t3Colors[a.id] }),
    signout: signOutAccount,
    remove: removeFromList,
  })[item.kind]();
  const actions = v.buttons.map((b) => {
    const button = cardButton(b.label, () => run(b), { primary: b.primary === true, title: b.title ?? null });
    if (b.kind === 'rename') button.setAttribute('aria-label', `Rename ${a.label}`);
    return button;
  });
  const renameButton = actions[v.buttons.findIndex((b) => b.kind === 'rename')] ?? null;
  attachMenu(menuHolder, v.menu.map((item) => ({ label: item.label, danger: item.danger === true, onClick: () => run(item) })));
  menuHolder.children[0].setAttribute('aria-label', `More for ${a.label}`);
  menuHolder.children[0].addEventListener('click', () => placeMenu(menuHolder.children[0], menuHolder.children[1]));
  actions.push(menuHolder);

  const { card, name } = cardShell({
    titleId,
    title: a.label,
    badge: accountBadge(p, a),
    folder: a.home,
    actions,
    accent: isDefault,
    color: a.color,
    onColor: (anchor) => openColorPicker(anchor, a, { t3Color: t3Colors[a.id] }),
    keepDotSpace,
    details: true,
    compact: !v.open,
    titleExtra: v.stateAt === 'name' ? cardStateMark(v) : null,
    lines: cardLines(v),
  });

  // A name box that a new install opened (v.offerName) closes with any answer, even the
  // name it offered, so it is saved unchanged too; Escape keeps that name.
  function startRename(focus) {
    const input = el('input', 'account-name-input');
    input.id = titleId;
    input.value = a.label;
    input.setAttribute('aria-label', `New name for ${a.label}`);
    name.replaceWith(input);
    if (renameButton) renameButton.disabled = true;
    if (focus) {
      input.focus();
      input.select();
    }
    let done = false;
    const commit = async (typed) => {
      if (done) return;
      done = true;
      const value = typed.trim();
      let refreshExpected = false;
      if (value && (value !== a.label || v.offerName)) {
        try {
          await sb.rename(a.id, value);
          refreshExpected = true;
        } catch (e) {
          toast('Rename failed: ' + (e.message || e), 'bad');
        }
      }
      if (!refreshExpected) renderAccounts();
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') commit(input.value);
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (v.offerName) commit(a.label);
        else {
          done = true;
          renderAccounts();
        }
      }
    });
    input.addEventListener('blur', () => commit(input.value));
  }
  if (v.offerName) startRename(false);

  const accountBar = el('div', 'account-meter');
  accountBar.style.display = 'none';
  card.appendChild(accountBar);

  const usage = cardUsage(card);
  if (p.hasQuota) {
    const showLoading = () => showUsageState(usage.content, usage.summary, {
      title: 'Checking usage…',
      detail: 'Requesting the latest available reading.',
      loading: true,
    });
    const fillQuota = async (attempt = 0, force = false) => {
      let q;
      try {
        q = await sb.quota(a.id, force);
      } catch {
        q = { error: 'unavailable' };
      }
      // One silent retry absorbs transient endpoint blips before anything is shown.
      if (q.error === 'unavailable' && attempt === 0) {
        // The main process backs transient errors off for normal renders. This
        // one deliberate retry must bypass that negative cache.
        setTimeout(() => fillQuota(1, true), 2500);
        return;
      }
      const retry = {
        label: 'Retry',
        onClick: () => {
          showLoading();
          usage.content.focus();
          fillQuota(1, true);
        },
      };
      if (q.error === 'no-credentials') {
        const stateActions = [];
        if (p.id === 'claude') {
          stateActions.push({
            label: 'Choose Claude Desktop data…',
            onClick: async () => {
              try {
                const result = await sb.setUsageSource(a.id);
                if (result.ok) renderAccounts();
                else if (result.error) toast(result.error, 'bad');
              } catch (e) {
                toast('Could not select usage data: ' + (e.message || e), 'bad');
              }
            },
          });
        }
        stateActions.push(retry);
        showUsageState(usage.content, usage.summary, {
          title: 'Usage unavailable',
          detail: login.signedIn === true
            ? 'This account is signed in, but Switchboard cannot read its usage.'
            : login.signedIn === false
              ? 'Sign in to this account before checking usage. This is unknown, not 0% used.'
              : 'Switchboard could not verify sign-in or retrieve usage. This is unknown, not 0% used.',
          actions: stateActions,
        });
        return;
      }
      if (q.error === 'no-usage-data') {
        const stateActions = [];
        if (p.usageUrl) stateActions.push({ label: 'View official usage', onClick: () => sb.openExternal(p.usageUrl) });
        stateActions.push(retry);
        showUsageState(usage.content, usage.summary, {
          title: 'No usage sample yet',
          detail: 'Run this account once and the figures will appear. This is unknown, not 0% used.',
          actions: stateActions,
        });
        return;
      }
      if (q.error === 'auth') {
        showUsageState(usage.content, usage.summary, {
          title: 'Usage authorization failed',
          detail: 'Sign in again on this account, run one prompt in that terminal, then retry the usage check.',
          tone: 'warn',
          actions: [
            { label: 'Sign in again', primary: true, onClick: openAccountSignin },
            retry,
          ],
        });
        return;
      }
      if (q.error === 'rate-limited') {
        showUsageState(usage.content, usage.summary, {
          title: 'Usage check rate-limited',
          detail: 'No new reading is available yet. The AI service should allow another check shortly.',
          tone: 'warn',
          actions: [retry],
        });
        return;
      }
      if (q.error) {
        showUsageState(usage.content, usage.summary, {
          title: 'Usage temporarily unavailable',
          detail: 'Switchboard could not retrieve a current reading. This is unknown, not 0% used.',
          actions: [retry],
        });
        return;
      }
      if (renderUsageWindows(usage.content, usage.summary, q, retry.onClick)) {
        updateAccountBar(accountBar, q);
      } else {
        updateAccountBar(accountBar, null);
        const box = usage.content.querySelector('.usage-state');
        const actionRow = el('div', 'usage-state-actions');
        const retryButton = el('button', 'btn', 'Retry');
        retryButton.type = 'button';
        retryButton.addEventListener('click', retry.onClick);
        actionRow.appendChild(retryButton);
        box.appendChild(actionRow);
      }
    };
    // How the panel's poll re-reads this card. Registered on the node itself, so only
    // cards actually on screen are ever refreshed, and never forced: a tick rides the
    // main process's cache instead of spending a request at the vendor.
    usage.content.refreshUsage = () => fillQuota(1, false);
    showLoading();
    fillQuota();
  } else {
    // showUsageState(usage.content, usage.summary, {
    //   title: 'Usage not reported',
    //   summaryText: '',
    //   detail: p.quotaNote || 'This tool has no usage reading Switchboard can read.',
    // });
    // The title and the reason are core's (usageReporting), the words the Switching list
    // row of the same tool says.
    showUsageState(usage.content, usage.summary, {
      title: p.usageTitle,
      summaryText: '',
      detail: p.quotaNote,
    });
  }

  // The sign-in in full. Its buttons are on the card head and in the "..." menu.
  cardSignIn(card, {
    signedIn: login.signedIn,
    level: login.level,
    detail: login.detail,
    note: login.verified ? 'Status checked by Claude Code' : null,
  });
  return card;
}

/** A config folder that looks like a signed-in account nobody has registered yet. */
function candidateCard(c) {
  const titleId = `candidate-${c.provider}-${c.label}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  const { card } = cardShell({
    titleId,
    title: c.label,
    badge: 'FOUND',
    folder: c.home,
    details: true,
    actions: [cardButton('Add', async () => {
      try {
        await sb.register(c);
        toast(`Added "${c.label}".`, 'ok');
      } catch (e) {
        toast('Could not add that folder: ' + (e.message || e), 'bad');
      }
    }, { primary: true })],
  });
  const usage = cardUsage(card);
  showUsageState(usage.content, usage.summary, {
    title: 'Not added yet',
    summaryText: '',
    detail: 'This folder looks like a signed-in account. Add it to use it for new terminals and read its usage.',
  });
  return card;
}

/**
 * Google's Antigravity. One login per machine by the vendor's design, so it can be
 * shown and opened but never switched, and it is a different tool from Gemini CLI.
 */
function antigravitySection(ag) {
  // const ag = await sb.antigravity();
  const section = toolSection('antigravity', 'Antigravity (Google)', 'One Google login per machine');
  const who = [ag.who, ag.plan ? `Google AI ${ag.plan}` : null].filter(Boolean).join(' · ');
  const { card } = cardShell({
    titleId: 'account-antigravity',
    title: 'Antigravity',
    person: ag.signedIn ? (who || 'Signed in with Google') : null,
    details: true,
  });
  const agBar = el('div', 'account-meter');
  agBar.style.display = 'none';
  card.appendChild(agBar);

  const usage = cardUsage(card);
  // if (ag.signedIn && ag.cliInstalled) {
  // Whether its usage is read is core's answer (antigravityUsage), the one its switching
  // list row takes, so the two say the same thing on a computer with only the desktop app.
  if (ag.usage?.reported) {
    const retry = { label: 'Check now', onClick: () => fillQuota(1, true) };
    const showLoading = () => {
      showUsageState(usage.content, usage.summary, {
        title: 'Checking usage…',
        detail: 'Reading rate limits from Antigravity CLI.',
      });
    };
    const fillQuota = async (attempt = 1, force = false) => {
      let q;
      try {
        q = await sb.antigravityQuota(force);
      } catch (e) {
        q = { error: 'unavailable', message: e.message || String(e) };
      }
      if (q.error === 'no-usage-data') {
        showUsageState(usage.content, usage.summary, {
          title: 'No usage sample yet',
          detail: 'Run Antigravity CLI once and the figures will appear.',
          actions: [retry],
        });
        return;
      }
      if (q.error) {
        showUsageState(usage.content, usage.summary, {
          title: 'Usage temporarily unavailable',
          detail: 'Switchboard could not retrieve rate limits from agy.',
          actions: [retry],
        });
        return;
      }
      if (renderUsageWindows(usage.content, usage.summary, q, retry.onClick)) {
        updateAccountBar(agBar, q);
      } else {
        updateAccountBar(agBar, null);
        const box = usage.content.querySelector('.usage-state');
        if (box) {
          const actionRow = el('div', 'usage-state-actions');
          const retryButton = el('button', 'btn', 'Retry');
          retryButton.type = 'button';
          retryButton.addEventListener('click', retry.onClick);
          actionRow.appendChild(retryButton);
          box.appendChild(actionRow);
        }
      }
    };
    usage.content.refreshUsage = () => fillQuota(1, false);
    showLoading();
    fillQuota();
  } else {
    // showUsageState(usage.content, usage.summary, {
    //   title: 'Usage not reported',
    //   summaryText: '',
    //   detail: 'Sign in to Google Antigravity to view usage rate limits.',
    // });
    showUsageState(usage.content, usage.summary, {
      title: ag.usage?.title ?? '',
      summaryText: '',
      detail: ag.usage?.note ?? '',
    });
  }

  let button = null;
  if (ag.cliInstalled) {
    button = cardButton(ag.signedIn ? 'Open agy terminal' : 'Sign in', () => {
      sb.openTerminal('agy');
      if (!ag.signedIn) {
        pollUntil(async () => (await sb.antigravity()).signedIn === true, () => {
          toast('Antigravity signed in.', 'ok');
          renderAccounts();
        }, null);
      }
    });
  } else {
    button = antigravityInstallButton();
  }
  // const syncBtn = cardButton('Sync plan', async () => {
  //   syncBtn.disabled = true;
  //   try {
  //     if (sb.antigravityQuota) await sb.antigravityQuota(true);
  //     await sb.appLaunch('antigravity');
  //     toast('Opened Antigravity to sync Google AI plan...', 'ok');
  //     const startPlan = ag.plan;
  //     pollUntil(
  //       async () => {
  //         const latest = await sb.antigravity();
  //         return Boolean(latest && latest.plan && latest.plan !== startPlan);
  //       },
  //       (latest) => {
  //         toast(`Google AI plan updated: ${latest?.plan || 'Ultra'}!`, 'ok');
  //         renderAccounts();
  //       },
  //       async () => {
  //         const check = await sb.antigravity();
  //         actionNote(`Google AI plan checked: ${check?.plan || 'Pro'}. Complete any Google login prompt in Antigravity.`);
  //         syncBtn.disabled = false;
  //       }
  //     );
  //   } catch (e) {
  //     syncBtn.disabled = false;
  //     toast('Could not sync Antigravity plan: ' + (e.message || e), 'bad');
  //   }
  // }, { title: 'Launch Google Antigravity desktop app to refresh Google AI Ultra subscription status' });
  // Usage comes from the agy CLI. The plan name is extra information that only the desktop
  // app records, so the app is tried for it, and a missing app ends the sync quietly
  // (core/account-cards.js antigravitySync, the owner's rule of 2026-12-22).
  const sync = ag.sync ?? { label: 'Sync plan', title: '' };
  const syncBtn = cardButton(sync.label, async () => {
    syncBtn.disabled = true;
    // The read answers { error } instead of throwing when agy cannot be read.
    let res = null;
    try {
      if (sb.antigravityQuota) res = await sb.antigravityQuota(true);
    } catch (e) {
      res = { error: ipcErrorText(e) };
    }
    if (res?.error) {
      syncBtn.disabled = false;
      toast('Could not refresh Antigravity usage: ' + res.error, 'bad');
      renderAccounts();
      return;
    }
    try {
      await sb.appLaunch('antigravity');
    } catch {
      // No desktop app (or one that would not open): the usage refresh was the whole sync.
      toast('Antigravity usage refreshed.', 'ok');
      syncBtn.disabled = false;
      renderAccounts();
      return;
    }
    toast('Opened Antigravity to sync Google AI plan...', 'ok');
    const startPlan = ag.plan;
    pollUntil(
      async () => {
        const latest = await sb.antigravity();
        return Boolean(latest && latest.plan && latest.plan !== startPlan);
      },
      (latest) => {
        toast(`Google AI plan updated: ${latest?.plan || 'Ultra'}!`, 'ok');
        renderAccounts();
      },
      async () => {
        const check = await sb.antigravity();
        actionNote(`Google AI plan checked: ${check?.plan || 'Pro'}. Complete any Google login prompt in Antigravity.`);
        syncBtn.disabled = false;
      }
    );
  }, { title: sync.title });

  // cardSignIn(card, {
  //   signedIn: ag.signedIn,
  //   detail: ag.signedIn ? 'Signed in' : 'Not signed in',
  cardSignIn(card, {
    signedIn: ag.signedIn,
    detail: ag.signIn?.text ?? (ag.signedIn ? 'Signed in' : 'Not signed in'),
    signInTone: ag.signIn?.tone ?? (ag.signedIn ? 'ok' : 'off'),
    note: [ag.appInstalled ? 'app installed' : 'app not installed', ag.cliInstalled ? 'agy CLI installed' : 'agy CLI not installed'].join(' · '),
    buttons: [button, syncBtn].filter(Boolean),
  });
  const grid = el('div', 'account-grid');
  grid.appendChild(card);
  section.appendChild(grid);
  return section;
}

/**
 * "Install CLI" for Antigravity: on its card, and on its row under "Add another tool"
 * when it has no card because nothing of it is on this computer.
 */
function antigravityInstallButton() {
  const button = cardButton('Install CLI', async () => {
    button.disabled = true;
    const r = await sb.install('antigravity', 'install');
    toast(`Opened a terminal running: ${r.cmd}`, 'ok');
    button.textContent = 'Waiting for install…';
    // pollUntil(async () => (await sb.antigravity()).cliInstalled, () => {
    // Each poll looks at PATH again (fresh), as the install watch for the other tools does: the
    // kept lookup was read when the terminal opened, before the install had done anything.
    pollUntil(async () => (await sb.antigravity({ fresh: true })).cliInstalled, () => {
      actionNote('Antigravity CLI installed. Sign in once from its terminal.');
      renderAccounts();
    }, () => {
      actionNote('Still not seeing agy. Check the terminal output.');
      renderAccounts();
    });
  }, { primary: true });
  return button;
}

/** Antigravity's row under "Add another tool", for a computer that has none of it. */
function antigravityShelfRow() {
  const row = el('div', 'tool-row');
  row.dataset.tool = 'antigravity';
  const text = el('div', 'tool-row-text');
  text.appendChild(el('b', null, 'Antigravity (Google)'));
  text.appendChild(el('span', null, 'One Google login per machine'));
  row.appendChild(text);
  row.appendChild(antigravityInstallButton());
  return row;
}

/** Tools with one vendor sign-in and no usage to read: shown honestly, never switched. */
function presenceSection(tools) {
  const section = toolSection('other-tools', 'Other tool accounts', 'One sign-in each, held by the vendor');
  const grid = el('div', 'account-grid');
  for (const t of tools) {
    const { card } = cardShell({
      titleId: `account-tool-${t.id}`,
      title: t.name,
      person: [t.account, t.who].filter(Boolean).join(' · '),
      details: true,
    });
    const usage = cardUsage(card);
    showUsageState(usage.content, usage.summary, {
      title: 'Usage not reported',
      summaryText: '',
      detail: t.note,
    });
    const button = t.cliInstalled
      ? cardButton(t.signedIn ? 'Open terminal' : 'Sign in', () => {
        sb.openTerminal(t.bin);
        if (!t.signedIn) {
          pollUntil(async () => (await sb.presence()).find((x) => x.id === t.id)?.signedIn === true, () => {
            toast(`${t.name} signed in.`, 'ok');
            renderAccounts();
          }, null);
        }
      })
      : null;
    // cardSignIn(card, {
    //   signedIn: t.signedIn,
    //   detail: t.signedIn ? 'Signed in' : 'Not signed in',
    cardSignIn(card, {
      signedIn: t.signedIn,
      detail: t.signIn?.text ?? (t.signedIn ? 'Signed in' : 'Not signed in'),
      signInTone: t.signIn?.tone ?? (t.signedIn ? 'ok' : 'off'),
      note: t.cliInstalled ? 'CLI installed' : 'CLI not installed',
      button,
    });
    grid.appendChild(card);
  }
  section.appendChild(grid);
  return section;
}

// /**
//  * A row that shows or hides what is under it: a dashed button whose words say what a click
//  * does, over a list that is hidden until it is opened. Used by "Add another tool" on
//  * Accounts and by Send to Slack and Run a command on Alerts.
//  */
// function foldRow(open, { closedLabel, openLabel }) {
//   const list = el('div', 'tool-shelf' + (open ? ' open' : ''));
//   const toggle = el('button', 'addbtn', esc(open ? openLabel : closedLabel));
//   toggle.type = 'button';
//   toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
//   toggle.addEventListener('click', () => {
//     const nowOpen = !list.classList.contains('open');
//     list.classList.toggle('open', nowOpen);
//     toggle.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
//     toggle.textContent = nowOpen ? openLabel : closedLabel;
//   });
//   return { toggle, list };
// }

/**
 * The one fold control as a button: the label, the chevron after it, and an optional taste
 * of what is inside at the right (`hint`). The label never changes; the chevron turns when it
 * is open (aria-expanded). `row` draws it as a row of its own, for a list under it.
 */
function foldToggle(label, { open = false, hint = '', row = true } = {}) {
  const toggle = el('button', 'fold' + (row ? ' fold-row' : ''));
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  toggle.appendChild(el('span', 'fold-label', esc(label)));
  toggle.appendChild(el('span', 'fold-chevron', CARD_CHEVRON));
  if (hint) toggle.appendChild(el('span', 'fold-hint', esc(hint)));
  return toggle;
}

/**
 * A row that shows or hides the list under it, through the one fold control: Add another
 * tool on Accounts, the tools you can add on Command-line tools, the tools that take MCP
 * servers, Send to Slack or run a command on Alerts, and the services of tools not on this
 * computer. The opened list is set apart (fold-body). `onToggle(open)` lets a caller keep
 * the choice across redraws.
 */
function foldRow(open, { label, hint = '', onToggle = null }) {
  const list = el('div', 'tool-shelf fold-body' + (open ? ' open' : ''));
  const toggle = foldToggle(label, { open, hint });
  toggle.addEventListener('click', () => {
    const nowOpen = !list.classList.contains('open');
    list.classList.toggle('open', nowOpen);
    toggle.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
    if (onToggle) onToggle(nowOpen);
  });
  return { toggle, list };
}

/** The tools you do not have, one line each, out of the way until you want one. */
function shelfSection(absent, open, accounts = []) {
  const section = el('section', 'provider-section');
  const { toggle, list } = foldRow(open, { label: 'Add another tool' });
  // // A list the person opened holds the page back from drawing, which would close it again
  // // (refreshAccountsIfChanged); closing it ends the hold.
  // list.dataset.drawnOpen = open ? 'true' : 'false';
  // toggle.addEventListener('click', () => {
  //   if (!list.classList.contains('open')) accountsHoldOver();
  // });
  // Whether the person opened or closed it is remembered on the page, and the next drawing
  // draws it the same way (renderAccounts), so no drawing has to wait for it to close.
  toggle.addEventListener('click', () => {
    accountsOpen.shelf = list.classList.contains('open');
  });
  for (const p of absent) {
    const row = el('div', 'tool-row');
    // So "Add account" on the Tools tab can find this tool's row when it has no section.
    row.setAttribute('data-tool', p.id);
    const text = el('div', 'tool-row-text');
    text.appendChild(el('b', null, esc(p.name)));
    const note = shelfNote(p, accounts);
    if (note) text.appendChild(el('span', null, esc(note)));
    row.appendChild(text);
    // row.appendChild(cardButton('Add account', () => addToolAccount(p), { title: `Add a ${p.name} account from a folder you choose` }));
    const add = cardButton('Add account', () => addToolAccount(p), { title: `Add a ${p.name} account from a folder you choose` });
    // "Add account" on the Tools tab opens the add form in place of this button (openAddAccount),
    // so a drawing that puts open forms back (reopenAddForms) must be able to find it again.
    add.dataset.addTool = p.id;
    row.appendChild(add);
    list.appendChild(row);
  }
  section.appendChild(toggle);
  section.appendChild(list);
  return section;
}

/**
 * Offered on a tool's heading only while T3 Code has a color for one of its accounts that
 * Switchboard does not show yet, so it disappears once the two apps agree.
 */
function copyT3ColorsLink(accounts) {
  const differs = accounts.filter((a) => safeColor(t3Colors[a.id]) && safeColor(t3Colors[a.id]) !== safeColor(a.color));
  if (!differs.length) return null;
  const link = el('button', 'linkbtn', 'Copy colors from T3 Code');
  link.type = 'button';
  link.title = `T3 Code colors ${differs.map((a) => a.label).join(', ')} differently. Matched by each account's folder.`;
  link.addEventListener('click', async () => {
    try {
      const r = await sb.copyT3Colors();
      toast(r.changed ? `Copied ${r.changed} color${r.changed === 1 ? '' : 's'} from T3 Code.` : 'Already the same as T3 Code.', 'ok');
    } catch (e) {
      toast('Could not copy the colors: ' + (e.message || e), 'bad');
    }
  });
  return link;
}

/**
 * "When an account runs out" as one row at the top of Accounts: the same three choices as
 * Settings, General, named by core (state.runOutChoices), and the same setting, so a change
 * here shows there and in the tray menu at once.
 */
function runOutRow(choices) {
  const row = el('div', 'runout-row');
  const label = el('span', 'runout-label', 'When an account runs out');
  label.id = 'accounts-runout';
  row.appendChild(label);
  row.appendChild(runOutChoiceGroup(choices, 'accounts-runout'));
  row.appendChild(el('span', 'runout-hint', 'One setting for all tools'));
  return row;
}

/**
 * The three choices for "When an account runs out" side by side, saved through
 * chooseWatchMode. The Accounts row and step 3 of Getting started both use it, so the two
 * cannot behave differently.
 */
function runOutChoiceGroup(choices, labelledBy) {
  const group = el('div', 'choices');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', labelledBy);
  for (const c of choices ?? []) {
    const btn = el('button', 'choice' + (c.on ? ' on' : ''), esc(c.label));
    btn.type = 'button';
    btn.dataset.watchMode = c.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', c.on ? 'true' : 'false');
    btn.tabIndex = c.on ? 0 : -1;
    btn.addEventListener('click', () => { if (!btn.classList.contains('on')) chooseWatchMode(c.id, c.label); });
    group.appendChild(btn);
  }
  // One stop for Tab, and the arrow keys move the choice, as on the Appearance row.
  group.addEventListener('keydown', (e) => {
    const step = themeChoiceStep(e.key);
    if (!step) return;
    e.preventDefault();
    const items = [...group.querySelectorAll('.choice')];
    const next = items[(items.indexOf(document.activeElement) + step + items.length) % items.length];
    next.focus();
    next.click();
  });
  return group;
}

// The panel's fixed words. What changes with the state (each step's line, the ticks, the
// count, whether the panel shows) comes from core, in state.gettingStarted.
const GETTING_STARTED_LEAD = 'Every AI subscription has a usage limit. Switchboard is like an old telephone switchboard operator: when you open a terminal, it plugs you into whichever of your accounts has room, then steps out of the way. The AI tool talks straight to its maker, exactly as if you had signed in yourself. You can let it choose, or choose yourself.';
const GETTING_STARTED_LATER = [['Switching list:', 'the accounts Switchboard may move work between or lend.'], ['Other places:', 'lends your Claude Code accounts to WSL, T3 Code or another computer.'], ['Add-ons:', 'rules, skills and MCP servers for the tools you choose.']];
const GETTING_STARTED_DONE = 'You are set up. Switchboard keeps working from the icon by the clock: click it to see your usage, double-click it to open this window.';

/** Save what the person did with the panel (Hide, Got it, the ? button), then draw Accounts again. */
async function setGettingStartedPanel(panel) {
  try {
    await sb.setGettingStarted({ panel });
  } catch (e) {
    toast('Could not save that: ' + (e.message || e), 'bad');
  }
  renderAccounts();
}

/** The ? button and Settings, About: open Accounts with the Getting started panel in full. */
async function showGettingStarted() {
  try {
    await sb.setGettingStarted({ panel: 'open' });
  } catch (e) {
    toast('Could not save that: ' + (e.message || e), 'bad');
  }
  openTab('accounts');
  renderAccounts();
}

/**
 * Step 2's "+ Claude Code" and "+ Codex": the same name form as the tool's own
 * "+ Add ... account" button. It opens down there, by the tool's cards, when the tool has a
 * section on the page, and in place of the small button when it has none yet.
 */
function addFromGettingStarted(tool, button) {
  const below = [...document.querySelectorAll('#tab-accounts .addbtn')].find((b) => b.dataset.addTool === tool.id);
  if (below) {
    below.scrollIntoView({ block: 'center' });
    addAccountForm(tool, below);
    return;
  }
  addAccountForm(tool, button);
}

/** The ring, the tick, or nothing at the left of a step. */
function stepMark(step) {
  if (step.done) {
    const mark = el('span', 'step-mark done', '<svg viewBox="0 0 16 16"><path d="M3.4 8.6l3 3 6.2-6.8"/></svg>');
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', 'Done');
    return mark;
  }
  // Step 2 is optional, so it carries no ring that could read as something left undone.
  if (step.optional) {
    const none = el('span', 'step-mark');
    none.setAttribute('aria-hidden', 'true');
    return none;
  }
  const mark = el('span', 'step-mark todo');
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', 'Not done yet');
  return mark;
}

/** One step of the panel, drawn from what core said about it. */
function gettingStartedStep(step) {
  const row = el('div', 'step');
  row.dataset.step = step.id;
  row.appendChild(stepMark(step));
  const body = el('div', 'step-body');
  const head = el('div', 'step-row');
  const title = el('b', 'step-title', esc(step.title));
  title.id = `gs-step-${step.id}`;
  head.appendChild(title);
  if (step.optional) head.appendChild(el('span', 'step-opt', 'optional'));
  if (step.add?.length) {
    const right = el('span', 'step-right');
    for (const tool of step.add) {
      const b = cardButton(tool.label, () => addFromGettingStarted(tool, b));
      b.setAttribute('aria-label', `Add a ${tool.name} account`);
      // Where a drawing puts this tool's open add form back when it has no section yet (reopenAddForms).
      b.dataset.addTool = tool.id;
      right.appendChild(b);
    }
    head.appendChild(right);
  }
  if (step.switch) {
    const right = el('span', 'step-right');
    const label = el('label', 'step-switch');
    label.appendChild(el('span', null, esc(step.switch.label)));
    const sw = el('input', 'sw');
    sw.type = 'checkbox';
    sw.setAttribute('role', 'switch');
    sw.checked = step.switch.on === true;
    sw.disabled = step.switch.disabled === true;
    sw.addEventListener('change', async () => {
      sw.disabled = true;
      try {
        const r = await sb.setStartWithWindows(sw.checked);
        toast(r.on ? 'Switchboard now starts with Windows.' : 'Switchboard no longer starts with Windows.', 'ok');
      } catch (e) {
        toast('Could not change Start with Windows: ' + (e.message || e), 'bad');
      }
      renderAccounts();
    });
    label.appendChild(sw);
    right.appendChild(label);
    head.appendChild(right);
  }
  body.appendChild(head);
  if (step.choices) {
    const pick = el('div', 'step-pick');
    pick.appendChild(runOutChoiceGroup(step.choices, title.id));
    body.appendChild(pick);
  }
  if (step.line) {
    const note = el('div', 'step-note', esc(step.line));
    if (step.link) {
      const link = el('button', 'linkbtn', esc(step.link.label));
      link.type = 'button';
      link.addEventListener('click', () => openTab(step.link.tab));
      note.appendChild(link);
    }
    body.appendChild(note);
  }
  if (step.note) body.appendChild(el('div', 'step-note', esc(step.note)));
  if (step.question) {
    const ask = el('div', 'step-ask');
    ask.appendChild(el('span', null, esc(step.question.text)));
    const answer = async (yes) => {
      try {
        const r = await sb.answerListQuestion(step.question.toolId, yes);
        if (r && r.ok === false) toast(r.error || 'That question no longer applies.', 'bad');
        else if (yes) toast('Added to the switching list.', 'ok');
      } catch (e) {
        toast('Could not change the switching list: ' + (e.message || e), 'bad');
      }
      renderAccounts();
    };
    ask.appendChild(cardButton('Yes', () => answer(true)));
    ask.appendChild(cardButton('No', () => answer(false), { ghost: true }));
    body.appendChild(ask);
  }
  row.appendChild(body);
  return row;
}

/**
 * The Getting started panel at the top of Accounts, from state.gettingStarted. In full: the
 * heading, the count and Hide, the paragraph, the four steps and what can wait. As one line
 * once steps 1, 3 and 4 are ticked. Nothing when hidden.
 */
function gettingStartedPanel(view) {
  if (!view || view.show === 'hidden') return null;
  if (view.show === 'line') {
    const box = el('section', 'gs gs-line');
    box.setAttribute('aria-label', 'Getting started');
    box.appendChild(el('span', null, GETTING_STARTED_DONE));
    box.appendChild(cardButton('Got it', () => setGettingStartedPanel('hidden')));
    return box;
  }
  const box = el('section', 'gs');
  box.setAttribute('aria-labelledby', 'gs-title');
  const top = el('div', 'gs-top');
  const h = el('h2', null, 'Getting started');
  h.id = 'gs-title';
  top.appendChild(h);
  top.appendChild(el('span', 'gs-count', esc(view.countText)));
  const hide = el('button', 'linkbtn', 'Hide');
  hide.type = 'button';
  hide.addEventListener('click', () => setGettingStartedPanel('hidden'));
  top.appendChild(hide);
  box.appendChild(top);
  box.appendChild(el('p', 'gs-lead', GETTING_STARTED_LEAD));
  for (const step of view.steps ?? []) box.appendChild(gettingStartedStep(step));
  const later = el('div', 'gs-later');
  later.appendChild(el('h3', null, 'You can ignore these for now'));
  for (const [name, line] of GETTING_STARTED_LATER) later.appendChild(el('div', null, `<b>${name}</b> ${line}`));
  box.appendChild(later);
  return box;
}

/**
 * What the top of Accounts shows around the Getting started panel. While the panel shows in
 * full, its step 3 is the run-out setting with the same three choices, so the row would say
 * it twice on one screen, and the note about accounts (under the cards) gives way to the
 * panel, which explains the page in its place. Both come back once the panel is shrunk to its
 * one line or hidden.
 */
function accountsPageTop(show) {
  const full = show === 'full';
  return { runOutRow: !full, accountsNote: !full };
}

/**
 * What goes at the top of Accounts under the sub-page buttons, from the state core sent:
 * the Getting started panel (when it shows) and the "When an account runs out" row (when
 * accountsPageTop says so), in that order.
 */
function accountsPageHead(state) {
  const gs = state?.gettingStarted ?? null;
  const nodes = [];
  const gsBox = gettingStartedPanel(gs);
  if (gsBox) nodes.push(gsBox);
  if (accountsPageTop(gs?.show).runOutRow) nodes.push(runOutRow(state?.runOutChoices));
  return nodes;
}

/** The line under a tool's heading on Accounts: what "When an account runs out" does for it, worded in core (runOutView). */
function runOutLineFor(p) {
  return p?.runOutLine ? el('p', 'runout-line', esc(p.runOutLine)) : null;
}

const ACCOUNTS_NOTE = 'Each account is one sign-in, kept in its own folder. Switchboard remembers only its name, folder and color. New terminals and newly opened apps use the account marked NEW TERMINALS. Anything already open keeps the account it started on.';

async function renderAccounts() {
  const seq = beginRender('accounts');
  const state = await sb.state();
  state.candidates = await sb.candidates();
  t3Colors = state.t3Colors ?? {};
  const realPanel = $('#tab-accounts');
  const panel = el('div');

  const subrow = el('div', 'subrow');
  subrow.appendChild(tabSubtabs('accounts', 'accounts'));
  panel.appendChild(subrow);
  const gs = state.gettingStarted ?? null;
  const top = accountsPageTop(gs?.show);
  for (const node of accountsPageHead(state)) panel.appendChild(node);

  let isCompact = localStorage.getItem('sb-compact-cards') !== 'false';
  const toolbar = el('div', 'accounts-toolbar');
  // const toggleBtn = el('button', 'btn', isCompact ? 'Show details' : 'Hide details');
  const toggleBtn = el('button', 'btn cards-fold-all', isCompact ? 'Show details' : 'Hide details');
  toggleBtn.type = 'button';
  toggleBtn.dataset.folded = isCompact ? 'true' : 'false';
  // toggleBtn.style.fontSize = '.74rem';
  // toggleBtn.addEventListener('click', () => {
  //   isCompact = !isCompact;
  //   localStorage.setItem('sb-compact-cards', isCompact ? 'true' : 'false');
  //   toggleBtn.textContent = isCompact ? 'Show details' : 'Hide details';
  //   for (const c of realPanel.querySelectorAll('.account-card')) setCardFolded(c, c.querySelector('.details-btn'), isCompact, localStorage);
  // });
  // A card's own Details folds or opens every card too (setAllCardsFolded), which rewords this
  // button and keeps what it says in data-folded, so a click does what the button says.
  toggleBtn.addEventListener('click', () => {
    setAllCardsFolded(realPanel, toggleBtn.dataset.folded !== 'true', localStorage);
  });
  toolbar.appendChild(toggleBtn);
  subrow.appendChild(toolbar);
  // The two words this page is built on: what an account is, and what the NEW TERMINALS label
  // on one of them means. Both are one lines the words reference promises in plain sight, so
  // the note never folds; it is drawn under the cards (below), so the page opens on them.
  // if (top.accountsNote) panel.appendChild(noteFold(ACCOUNTS_NOTE));
  // if (top.accountsNote) panel.appendChild(el('p', 'panelnote', ACCOUNTS_NOTE));
  const { present, absent } = splitToolsByPresence(Object.values(state.providers), state.accounts, state.candidates || []);

  for (const p of present) {
    const mine = accountsInListOrder(state.accounts.filter((a) => a.provider === p.id), p);
    const found = (state.candidates || []).filter((x) => x.provider === p.id);
    const active = mine.find((a) => a.id === p.activeAccountId);
    // const section = toolSection(p.id, p.name, accountsSectionSummary(mine.length, found.length, active, p.followsLanes === true && p.hasQuota !== false, p.ranksByReset !== false && p.activeOnMetered !== true));
    // Who new terminals use and why there is or is not something to switch to, worded in
    // core (toolSummary). Only a tool none of whose accounts new terminals use keeps the
    // count of accounts or folders, which needs the folders found on this page.
    const summary = state.toolSummaries?.[p.id] ?? null;
    const section = toolSection(p.id, p.name, summary ? summary.text : accountsSectionSummary(mine.length, found.length, active, p.followsLanes === true && p.hasQuota !== false, p.ranksByReset !== false && p.activeOnMetered !== true));
    if (summary?.link) section.querySelector('.provider-summary').append(' ', putOnListButton(summary.link.label, summary.link.toolId, 'linkbtn in-sentence', renderAccounts));
    const t3Link = copyT3ColorsLink(mine);
    if (t3Link) section.querySelector('.provider-summary').append(' \u00b7 ', t3Link);
    // What "When an account runs out" does for this tool, worded in core (runOutView). The
    // summary above says it now, so the line is kept only where there is no summary.
    // const runOutLine = runOutLineFor(p);
    // if (runOutLine) section.appendChild(runOutLine);
    const runOutLine = summary ? null : runOutLineFor(p);
    if (runOutLine) section.appendChild(runOutLine);

    if (mine.length) {
      const accountGrid = el('div', 'account-grid');
      // for (const a of mine) accountGrid.appendChild(accountCard(p, a, state.cards[a.id]));
      const keepDotSpace = mine.some((a) => safeColor(a.color));
      for (const a of mine) accountGrid.appendChild(accountCard(p, a, state.cards[a.id], { keepDotSpace }));
      section.appendChild(accountGrid);
    }

    if (found.length) {
      const foundGrid = el('div', 'account-grid');
      for (const c of found) foundGrid.appendChild(candidateCard(c));
      section.appendChild(foundGrid);
    }

    // A sign-in being waited for, just above the button that started it.
    for (const w of (state.signInWaits ?? []).filter((x) => x.provider === p.id)) {
      section.appendChild(signInWaitCard(w, state.runOutChoices));
      watchSignInWait(w);
    }

    const add = el('button', 'addbtn', `+ Add ${esc(p.name)} account`);
    add.type = 'button';
    add.dataset.addTool = p.id;
    add.addEventListener('click', () => addAccountForm(p, add));
    section.appendChild(add);
    panel.appendChild(section);
  }

  // panel.appendChild(await antigravitySection());
  // Antigravity has a card only where some of it is on this computer (core decides,
  // onAccounts); otherwise it is a row under "Add another tool", with Install CLI.
  // const ag = await sb.antigravity();
  // Both come with the drawing's state, read once for it; asked for again only from a main
  // process that does not send them.
  const ag = state.antigravityCard ?? await sb.antigravity();
  if (ag.onAccounts) panel.appendChild(antigravitySection(ag));

  // const presence = await sb.presence();
  const presence = Array.isArray(state.presence) ? state.presence : await sb.presence();
  if (presence.length) panel.appendChild(presenceSection(presence));

  // What an account is and what NEW TERMINALS means, in plain sight under the cards rather
  // than above them, before the tools that are not set up yet.
  // if (top.accountsNote) panel.appendChild(el('p', 'panelnote accounts-note', ACCOUNTS_NOTE));
  if (top.accountsNote) panel.appendChild(noteUnderContent(ACCOUNTS_NOTE));

  // Nothing registered yet is the one case where the catalogue IS the page.
  // if (absent.length) panel.appendChild(shelfSection(absent, present.length === 0, state.accounts));
  if (absent.length || !ag.onAccounts) {
    // const shelf = shelfSection(absent, present.length === 0, state.accounts);
    // Drawn as the person last left it; until they touch it, open only while nothing is registered.
    const shelf = shelfSection(absent, accountsOpen.shelf ?? present.length === 0, state.accounts);
    if (!ag.onAccounts) shelf.querySelector('.tool-shelf').appendChild(antigravityShelfRow());
    panel.appendChild(shelf);
  }

  // if (isCompact) {
  //   for (const c of panel.querySelectorAll('.account-card')) {
  //     c.classList.add('compact');
  //     const tog = c.querySelector('.account-head-toggle');
  //     if (tog) {
  //       tog.innerHTML = '&#9656;';
  //       tog.setAttribute('aria-expanded', 'false');
  //     }
  //   }
  // }
  // Each card starts as the page was left (cardStartsFolded), open where it needs the person;
  // "Hide details" (all cards open) opens every one.
  if (!isCompact) {
    for (const c of panel.querySelectorAll('.account-card')) setCardFolded(c, c.querySelector('.details-btn'), false, null);
  }

  if (!isCurrentRender('accounts', seq)) return;
  if (!$('#ver').querySelector('button')) $('#ver').textContent = 'v' + state.version;
  reopenAddForms(panel);
  const putFocusBack = keepFocus(realPanel);
  realPanel.replaceChildren(...panel.childNodes);
  putFocusBack();
  gettingStartedShow = gs?.show ?? null;
  if (realPanel.classList.contains('on')) $('#purpose').hidden = !purposeShown('accounts', gettingStartedShow);
  drawnSignIns = signInSignature(state.accounts);
  drawnOrder = listOrderSignature(state.providers);
  watchAccountUsage(seq);
}

/**
 * Draw every "+ Add ... account" form the person had open (accountsOpen) into a new drawing of
 * Accounts, with the name typed in it, in place of its tool's button: the one by the tool's
 * cards, else the one it was opened at (Getting started's, as addFromGettingStarted chooses, or
 * the tool's row under "Add another tool", where openAddAccount opens it). A form whose tool has no
 * button left in the drawing is forgotten. The keyboard is not moved here: keepFocus puts it
 * back in the name box if it was there.
 */
function reopenAddForms(panel) {
  for (const [toolId, open] of [...accountsOpen.forms]) {
    const buttons = [...panel.querySelectorAll('*')].filter((node) => node.dataset?.addTool === toolId);
    // const at = buttons.find((node) => node.classList.contains('addbtn')) ?? buttons[0];
    const at = buttons.find((node) => node.classList.contains('addbtn'))
      ?? buttons.find((node) => Boolean(node.closest?.('.tool-shelf')) === Boolean(open.inShelf))
      ?? buttons[0];
    if (at) addAccountForm(open.tool, at, { name: open.name, focus: false });
    else accountsOpen.forms.delete(toolId);
  }
}

/**
 * What the sign-in lines on the Accounts page currently say, as one comparable string.
 *
 * The usage figures were re-read every minute, but the sign-in line was drawn once and
 * never again. On 2026-09-17 all three Claude logins died that morning while the panel
 * sat open, and it went on saying "Signed in, login valid until 10/13/2026" beside a
 * usage box that already could not read a credential. The poll compares this string
 * against a fresh reading and redraws the panel when they differ.
 */
let drawnSignIns = null;
function signInSignature(accounts) {
  return JSON.stringify((accounts || [])
    .map((a) => [a.id, a.login?.signedIn ?? null, a.login?.level ?? null, a.login?.detail ?? null])
    .sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
}

/**
 * The order each tool's accounts are listed in when the watch picks them, as one
 * comparable string. The order moves when a reading does (a week turns over, an account
 * fills up or signs out) and the tray menu re-sorts on its next pass, so a page drawn
 * once kept the old order beside a heading saying how the order is decided.
 */
let drawnOrder = null;
function listOrderSignature(providers) {
  return JSON.stringify(Object.values(providers || {})
    .map((p) => [p.id, p.accountOrder ?? null, p.nearlyOutIds ?? null, p.outIds ?? null])
    .sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
}

/**
 * Whether the person is typing or choosing in `host`: the focus is on a text box or a list
 * to choose from inside it. A focused button, check box or switch never counts. A mouse
 * click leaves the focus on whatever it clicked, so holding a redraw for any focus kept a
 * switching list row offering a Sign in or Approve that was already done, for as long as
 * the clicked button kept it.
 */
function editingIn(host) {
  const focused = document.activeElement;
  if (!focused || focused === host || !host.contains(focused)) return false;
  const tag = String(focused.tagName ?? '').toLowerCase();
  if (tag === 'select' || tag === 'textarea') return true;
  return tag === 'input' && ['', 'text', 'search', 'number', 'email', 'url', 'tel', 'password'].includes(String(focused.type ?? '').toLowerCase());
}

/**
 * Keep the keyboard's place through a drawing of `area`: call it just before the drawing
 * replaces what is in `area`, and call what it gives back just after. When the focus was on a
 * control inside `area` that the drawing replaced, it goes to the control in the new drawing
 * with the same key, without scrolling. The key is the control's kind and label (its
 * aria-label, else its words) inside the nearest card, row or section around it, named by
 * that one's aria-labelledby, which each builds from its account's, row's or tool's id.
 * Some controls still share a key (every "Add account" under "Add another tool", the
 * buttons of two waiting cards of one tool), so the control's place among those that share
 * it is part of the key too, and the focus is put back only when the new drawing has the
 * same number of them: otherwise it cannot be told which one is the same, and a wrong row's
 * button is worse than none. A control that is gone, or a focus the person has already moved
 * elsewhere, is left alone. This never holds a drawing back: a focused button must not stop
 * one (editingIn).
 */
function keepFocus(area) {
  const before = document.activeElement;
  if (!before || before === document.body || before === area || !area.contains(before)) return () => {};
  const keyOf = (node) => {
    let scope = '';
    for (let at = node.parentElement; at && at !== area; at = at.parentElement) {
      const id = at.getAttribute?.('aria-labelledby');
      if (id) {
        scope = id;
        break;
      }
    }
    return `${scope}|${node.getAttribute?.('aria-label') || String(node.textContent ?? '').trim()}`;
  };
  const key = keyOf(before);
  const sharing = () => [...area.querySelectorAll('*')].filter((node) => node.tagName === before.tagName && keyOf(node) === key);
  const was = sharing();
  const place = was.indexOf(before);
  return () => {
    if (area.contains(before)) return;
    const now = document.activeElement;
    if (now && now !== document.body && now !== before) return;
    // const match = [...area.querySelectorAll('*')].find((node) => node.tagName === before.tagName && keyOf(node) === key);
    // if (match) match.focus({ preventScroll: true });
    const found = sharing();
    if (place >= 0 && found.length === was.length) found[place].focus({ preventScroll: true });
  };
}

/**
 * Redraw the Accounts page when any sign-in, or the order accounts are listed in, has
 * changed since it was drawn. The main process caches each check and drops the cache the
 * moment a credential file changes, so a tick costs nothing at the vendor. An open
 * "+ Add ... account" form (with the name typed in it) and an opened "Add another tool"
 * list are drawn again as they were (accountsOpen), so neither stops the drawing. The page
 * is left alone only for this tick while a "..." menu is open or someone is typing in a box
 * (editingIn), and the next tick looks again.
 */
async function refreshAccountsIfChanged(seq) {
  let state;
  try {
    state = await sb.state();
  } catch {
    return false;
  }
  if (!isCurrentRender('accounts', seq)) return false;
  if (signInSignature(state.accounts) === drawnSignIns && listOrderSignature(state.providers) === drawnOrder) return false;
  const panel = $('#tab-accounts');
  // const focused = document.activeElement;
  // if (focused && focused !== document.body && panel.contains(focused)) return false;
  // if (editingIn(panel) || [...panel.querySelectorAll('.menu')].some((m) => m.classList.contains('open'))) return false;
  // // A tool list drawn open (nothing registered yet) is drawn open again, so only one the
  // // person opened is lost to a drawing.
  // const opened = panel.querySelectorAll('.add-account-form').length > 0
  //   || [...panel.querySelectorAll('.tool-shelf')].some((list) => list.classList.contains('open') && list.dataset.drawnOpen === 'false');
  // if (opened || editingIn(panel) || [...panel.querySelectorAll('.menu')].some((m) => m.classList.contains('open'))) {
  //   accountsWatch.held = true;
  //   return false;
  // }
  if (editingIn(panel) || [...panel.querySelectorAll('.menu')].some((m) => m.classList.contains('open'))) return false;
  renderAccounts();
  return true;
}

// /** Whether a change to Accounts was held back while something was open (refreshAccountsIfChanged). */
// const accountsWatch = { held: false };
//
// /**
//  * An add form or a tool list on Accounts has closed: draw the change held back while it was
//  * open, if there was one and nothing else still holds it, rather than leave it until the
//  * minute check.
//  */
// function accountsHoldOver() {
//   if (!accountsWatch.held) return;
//   accountsWatch.held = false;
//   refreshAccountsIfChanged(renderSeqs['accounts']);
// }

/**
 * How often the usage figures are re-read while their panel is on screen. The main
 * process holds a reading for ninety seconds, so most ticks cost nothing at the
 * vendor: this interval decides how soon a turnover is noticed, not how often the
 * vendor is asked.
 */
const USAGE_POLL_MS = 60 * 1000;

/** Whether a poll tick should read anything, or quietly do nothing this time. */
function shouldPollUsage({ current, tabOn, hidden }) {
  return current === true && tabOn === true && hidden !== true;
}

/**
 * Keep the usage figures honest while the panel is on screen.
 *
 * Every card read its usage once as it was drawn and then never again, so a five-hour
 * window turning over left the panel describing a window that no longer existed, next
 * to a reset time that had already passed, with nothing on screen admitting it. The
 * background watch held the right figures the whole time; only this side was frozen.
 *
 * One timer at a time, replaced by the next render rather than cleared by it, because
 * the tab can be left and returned to without the panel being rebuilt. A tick does
 * nothing while the panel is off screen or the window is away in the tray, so a panel
 * nobody is looking at asks for nothing.
 */
let usageTimer = null;
function watchAccountUsage(seq) {
  clearInterval(usageTimer);
  usageTimer = setInterval(() => {
    if (!shouldPollUsage({
      current: isCurrentRender('accounts', seq),
      tabOn: $('#tab-accounts').classList.contains('on'),
      hidden: document.hidden,
    })) return;
    refreshVisibleUsage();
    refreshAccountsIfChanged(seq);
  }, USAGE_POLL_MS);
}

/**
 * Re-read every usage card now drawn. A card is skipped only while someone types or
 * chooses in it (editingIn). Any focus used to count, and a click on a card's usage area
 * or its Retry button leaves the focus there, so that card's figures stopped being read
 * until the person clicked somewhere else.
 */
function refreshVisibleUsage() {
  for (const host of document.querySelectorAll('#tab-accounts .usage-content')) {
    if (typeof host.refreshUsage !== 'function') continue;
    // if (host.contains(document.activeElement)) continue;
    if (editingIn(host)) continue;
    // host.refreshUsage();
    // A card read again is drawn again; the keyboard keeps its place on it (keepFocus).
    const putFocusBack = keepFocus(host);
    Promise.resolve(host.refreshUsage()).then(putFocusBack, putFocusBack);
  }
}
