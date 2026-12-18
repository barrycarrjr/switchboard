const APP_COLORS = { 'claude-desktop': '#c96f4a', t3code: '#7c3aed', chatgpt: '#10a37f', antigravity: '#2e6ff2', lmstudio: '#6d28d9' };

/**
 * What one app's Launch control offers.
 *
 * An app that keeps each account in its own data folder opens the way a terminal does:
 * the button opens the account that is the machine default right now, and the arrow
 * holds the others. An app with one login per machine keeps the plain button it has
 * always had, and names no folder at all.
 */
function appLaunchPlan(a) {
  const profiles = a.supported ? (a.profiles ?? []) : [];
  const open = profiles.find((p) => p.isOpen) ?? null;
  const items = [];
  // With one folder there is nothing to choose between, so no list is offered.
  if (profiles.length > 1) {
    // The folder is named only where the entry could not be named after an account,
    // because then it is the only thing identifying it. Where the account is named,
    // the folder is noise: an app's data folder shown under an account name reads as
    // that account's own config folder, which is a different folder entirely. The
    // button's tooltip still carries the full path for anyone who wants it.
    for (const p of profiles) items.push({ kind: 'open', label: p.label, color: p.color ?? null, sub: p.accountId ? null : p.dir, dir: p.dir });
  }
  if (a.supported) {
    items.push({ kind: 'add', label: 'Add another account\u2026' });
    // This one names the folder whatever happens: the action is about the folder
    // itself, not about whichever account is signed in to it.
    for (const p of profiles) {
      if (p.added) items.push({ kind: 'forget', label: `Remove ${p.label} from this list`, sub: p.dir, dir: p.dir });
    }
  }
  return { openLabel: open?.label ?? null, openColor: open?.color ?? null, openDir: open?.dir ?? null, items };
}

/** Launch, and say so when the app refuses rather than leaving a click with no result. */
async function openApp(a, profileDir) {
  try {
    await sb.appLaunch(a.id, profileDir ?? null);
  } catch (e) {
    toast(`Could not open ${a.name}: ${e.message || e}`, 'bad');
  }
}

// The line at the foot of Desktop apps. It used to explain the terminal buttons too, which
// are now on the account cards; a tool with no account card (most of the command-line tools
// Switchboard installs) still opens from the tray menu, so the line says so.
// const APPS_NOTE = 'An app that keeps each account in its own data folder can open on any of them from the arrow beside Launch, which can also add another folder. Switchboard only names the folder on the command line: signing in is still done in the app itself, and a running application is never touched. A green dot on an app means a process of it is running right now. To open a tool in a terminal, use Open terminal on its account card on Accounts: it opens that tool on that account in a new terminal. Only that window uses it.';
// const APPS_NOTE = 'An app that keeps each account in its own data folder can open on any of them from the arrow beside Launch, which can also add another folder. Switchboard only names the folder on the command line: signing in is still done in the app itself, and a running application is never touched. A green dot on an app means a process of it is running right now. To open a tool in a terminal, use Open terminal on its account card on Accounts: it opens that tool on that account in a new terminal. Only that window uses it. A tool with no account card opens from Open a terminal in the tray menu.';
// const APPS_NOTE = 'An app that keeps each account in its own data folder can open on any of them from the arrow beside Launch, which can also add another folder. Switchboard only names the folder on the command line: signing in is still done in the app itself, and a running application is never touched. A green dot on an app means a process of it is running right now. To open a tool in a terminal, use Open terminal on its account card on Accounts: it opens that tool on that account in a new terminal. Only that window uses it. A tool with no account card opens from Open terminal on its card on Command-line tools, or from Open a terminal in the tray menu.';
// The one line for Open terminal stays in plain sight (the words reference promises it);
// the rest of the page's explanation is long, so it folds under How this works.
const APPS_TERMINAL_NOTE = 'To open a tool in a terminal, use Open terminal on its account card on Accounts: it opens that tool on that account in a new terminal. Only that window uses it.';
const APPS_NOTE = 'An app that keeps each account in its own data folder can open on any of them from the arrow beside Launch, which can also add another folder. Switchboard only names the folder on the command line: signing in is still done in the app itself, and a running application is never touched. A green dot on an app means a process of it is running right now. A tool with no account card opens from Open terminal on its card on Command-line tools, or from Open a terminal in the tray menu.';

async function renderApps() {
  const seq = beginRender('apps');
  const realPanel = $('#tab-apps');
  let apps;
  try {
    apps = await sb.apps();
  } catch (e) {
    if (isCurrentRender('apps', seq)) realPanel.innerHTML = `<div class="empty">Detection failed: ${esc(e.message || e)}</div>`;
    return;
  }
  if (!isCurrentRender('apps', seq)) return;
  const panel = el('div');

  panel.appendChild(tabSubtabs('providers', 'apps'));

  // The Terminals strip is gone from here: Open terminal is on each account card on
  // Accounts, and Open a terminal in the tray menu covers every tool, with or without a card.
  // panel.appendChild(el('div', 'grouphead', 'Open terminal'));
  // panel.appendChild(el('p', 'panelnote', 'Opens that tool on that account in a new terminal. Only that window uses it.'));
  // const terminals = el('div');
  // terminals.appendChild(el('div', 'empty', 'Looking for installed tools&hellip;'));
  // panel.appendChild(terminals);

  panel.appendChild(el('div', 'grouphead', 'Applications'));
  const appIds = apps.map((x) => x.id);
  let draggedId = null;
  // The same grip the lanes have, and for the same reason: only a grab cursor on hover
  // said this list could be reordered.
  const reorderable = apps.length > 1;
  for (const a of apps) {
    const row = el('div', 'prov');
    row.draggable = reorderable;
    row.dataset.appId = a.id;
    if (reorderable) row.appendChild(dragHandle());
    row.addEventListener('dragstart', () => { draggedId = a.id; row.classList.add('dragging'); });
    row.addEventListener('dragend', () => { draggedId = null; row.classList.remove('dragging'); });
    row.addEventListener('dragover', (ev) => { if (draggedId && draggedId !== a.id) { ev.preventDefault(); row.classList.add('dragover'); } });
    row.addEventListener('dragleave', () => row.classList.remove('dragover'));
    row.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      row.classList.remove('dragover');
      if (!draggedId || draggedId === a.id) return;
      const order = appIds.filter((id) => id !== draggedId);
      order.splice(order.indexOf(a.id), 0, draggedId);
      await sb.setAppOrder(order);
      renderApps();
    });
    row.appendChild(el('div', 'pi', esc(a.name[0])));
    row.lastChild.style.background = APP_COLORS[a.id] || '#5b6675';
    const apm = el('div', 'pm', `<b>${esc(a.name)}${a.url ? ` <a class="ext" title="Vendor site">&#8599;</a>` : ''}</b><span>${a.installed ? 'Installed' : 'Not installed'}${a.custom ? ' &middot; custom launcher' : ''}<span class="runstate"></span></span>`);
    if (a.url) apm.querySelector('.ext').addEventListener('click', () => sb.openExternal(a.url));
    row.appendChild(apm);
    if (a.installed) {
      const plan = appLaunchPlan(a);
      // Outlined, like every button repeated on each card: the page has no one next step.
      const launch = el('button', 'btn', plan.openLabel ? `Launch<em>${colorDot(plan.openColor)}${esc(plan.openLabel)}</em>` : 'Launch');
      if (plan.openLabel) launch.title = `Opens ${a.name} on ${plan.openLabel}\n${plan.openDir}`;
      launch.addEventListener('click', () => openApp(a, plan.openDir));
      const appMenu = plan.items.map((item) => ({
        label: item.label,
        color: item.color,
        sub: item.sub,
        onClick: async () => {
          if (item.kind === 'open') return openApp(a, item.dir);
          if (item.kind === 'forget') {
            await sb.removeAppProfile(a.id, item.dir);
            return renderApps();
          }
          const r = await sb.addAppProfile(a.id);
          if (!r.ok) {
            if (r.error) toast(r.error, 'bad');
            return undefined;
          }
          renderApps();
          toast(r.alreadyListed
            ? `${a.name} was already offered on that folder. Opening it.`
            : `Opening ${a.name} on that folder. Sign in there as the account you want it to use.`, 'ok');
          return openApp(a, r.dir);
        },
      }));
      if (a.custom) {
        appMenu.push({ label: 'Remove', danger: true, onClick: async () => { await sb.removeCustomApp(a.appId); renderApps(); } });
      } else {
        if (a.install?.via === 'winget') {
          appMenu.push({
            label: 'Reinstall',
            onClick: async () => {
              if (!confirm(`Reinstall ${a.name}? This re-runs the vendor install in a visible terminal, useful when the app is misbehaving.`)) return;
              const r = await sb.appInstall(a.id, 'reinstall');
              toast(`Reinstalling in the terminal: ${r.cmd}`, 'ok');
            },
          });
          appMenu.push({
            label: 'Uninstall',
            danger: true,
            onClick: async () => {
              if (!confirm(`Uninstall ${a.name}? This runs winget uninstall in a visible terminal. Your data and logins for that app are handled by its own uninstaller.`)) return;
              const r = await sb.appInstall(a.id, 'uninstall');
              toast(`Opened a terminal running: ${r.cmd}`, 'ok');
              watchApp(a, null, false);
            },
          });
        }
      }
      if (appMenu.length) attachMenu(row, appMenu, launch);
      else row.appendChild(launch);
    } else if (a.install?.via === 'manual') {
      const btn = el('button', 'btn', 'Get');
      btn.addEventListener('click', () => sb.openExternal(a.install.url));
      row.appendChild(btn);
    } else if (a.install) {
      const btn = el('button', 'btn', 'Install');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const r = await sb.appInstall(a.id, 'install');
        toast(`Opened a terminal running: ${r.cmd}`, 'ok');
        watchApp(a, btn, true);
      });
      row.appendChild(btn);
    }
    panel.appendChild(row);
  }

  const add = el('button', 'addbtn', '+ Add a launcher from the Start menu');
  add.addEventListener('click', openPicker);
  panel.appendChild(add);

  // panel.appendChild(el('p', 'panelnote', 'A terminal button opens that tool on the account named on it, for that window only: new terminals and every other running terminal stay as they are. Where a tool has more than one account, the arrow opens on one of the others. An app that keeps each account in its own data folder works the same way, and its arrow can add another folder. Switchboard only names the folder on the command line: signing in is still done in the app itself, and a running application is never touched. A green dot on an app means a process of it is running right now.'));
  panel.appendChild(el('p', 'panelnote', APPS_TERMINAL_NOTE));
  panel.appendChild(noteFold(APPS_NOTE));
  realPanel.replaceChildren(...panel.childNodes);
  // fillTerminals(terminals, seq);
  watchRunning('apps', seq);
}
