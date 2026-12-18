// ---- Self-update surface: the version number is the button. ----
const UPDATE_ERRORS = {
  'no-gh': 'This update source is private; updates need the GitHub CLI (gh) signed in.',
  'no-auth': 'gh is not signed in; run: gh auth login',
  'no-release': 'No releases published yet.',
  'api': 'Update check failed; try again later.',
};

/**
 * What a check that did not finish says. A rate limit gets its own sentence: it is GitHub's
 * limit on requests made without signing in, shared by everything on the network, so nothing
 * here is broken and when it lifts is the useful part. Signing in to gh is suggested only
 * when gh is what was missing; a signed-in gh that failed too is not helped by being told to
 * sign in.
 */
/**
 * What a check that did not finish says, and the command in it when there is one, so the
 * message can stay until it is dismissed with the command on its own line (actionNote). A
 * toast is used only for words with nothing to type.
 */
function updateErrorNote(r) {
  const text = updateErrorText(r);
  const command = r.error === 'no-auth' || (r.error === 'rate-limited' && (r.ghError === 'no-gh' || r.ghError === 'no-auth')) ? 'gh auth login' : '';
  // A private source with no GitHub CLI has no command to give, but it is still a next step
  // only the person can take (install it and sign in), so it stays until Dismiss too.
  return { text, command, stays: Boolean(command) || r.error === 'no-gh' };
}

function updateErrorText(r) {
  if (r.error !== 'rate-limited') return UPDATE_ERRORS[r.error] || r.error;
  const time = r.resetAt ? new Date(r.resetAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
  const when = time ? ` until ${time}. Try again after that.` : ' for now. Try again later.';
  const signIn = r.ghError === 'no-gh' || r.ghError === 'no-auth'
    ? ' Signing in to the GitHub CLI (gh auth login) lets the check go around that limit.'
    : '';
  return `GitHub is limiting update checks from this network${when}${signIn}`;
}

let updateBusy = false;
let updatingTag = null;
sb.onUpdateProgress(({ received, total }) => {
  if (!updateBusy) return;
  const pct = total ? Math.round((received / total) * 100) : null;
  const done = total && received >= total;
  $('#updBar').style.width = (pct ?? 30) + '%';
  $('#updStatus').textContent = done
    ? 'Restarting to finish the update…'
    : `Downloading ${updatingTag ?? ''}${pct != null ? ` (${pct}%)` : '…'}`;
});

async function runUpdate(info, button) {
  if (updateBusy) return;
  updateBusy = true;
  updatingTag = info.tag;
  button.disabled = true;
  $('#updStatus').textContent = 'Starting download…';
  $('#updBar').style.width = '0%';
  $('#updateOverlay').style.display = 'block';
  try {
    await sb.updateRun(info.tag, info.assetUrl ?? null);
    $('#updStatus').textContent = 'Restarting to finish the update…';
    $('#updBar').style.width = '100%';
  } catch (e) {
    updateBusy = false;
    $('#updateOverlay').style.display = 'none';
    button.disabled = false;
    button.textContent = `Update to ${info.tag}`;
    toast('Update failed: ' + (e.message || e), 'bad');
  }
}

function showUpdateButton(info) {
  const v = $('#ver');
  v.innerHTML = '';
  const b = el('button', 'btn primary', `Update to ${esc(info.tag)}`);
  b.style.fontSize = 'var(--fs-sm)';
  b.addEventListener('click', () => runUpdate(info, b));
  v.appendChild(b);
}

async function manualUpdateCheck() {
  const v = $('#ver');
  const original = v.textContent;
  v.textContent = 'checking…';
  const r = await sb.updateCheck();
  if (r.available) { showUpdateButton(r); return; }
  v.textContent = original;
  if (r.error === 'no-repo') { openRepoModal(); return; }
  // if (r.error) { toast(updateErrorText(r)); return; }
  if (r.error) {
    const note = updateErrorNote(r);
    // if (note.command) actionNote(note.text, { command: note.command });
    if (note.stays) actionNote(note.text, { command: note.command });
    else toast(note.text, 'bad');
    return;
  }
  toast('Switchboard is up to date.', 'ok');
}

function openRepoModal() {
  const overlay = $('#repoModal');
  overlay.style.display = 'block';
  const input = $('#repoInput');
  sb.getUpdateRepo().then((slug) => { input.value = slug ?? ''; input.focus(); });
  $('#repoCancel').onclick = () => { overlay.style.display = 'none'; };
  $('#repoSave').onclick = async () => {
    try {
      await sb.setUpdateRepo(input.value.trim() || null);
      overlay.style.display = 'none';
      if (input.value.trim()) manualUpdateCheck();
    } catch (e) {
      toast(e.message || String(e), 'bad');
    }
  };
}

$('#ver').addEventListener('click', manualUpdateCheck);
$('#themeBtn').addEventListener('click', cycleThemeChoice);
$('#gsHelp').addEventListener('click', showGettingStarted);
sb.onUpdateAvailable((info) => showUpdateButton(info));

// The window lives in the tray, so it is usually reopened rather than started. What
// it was left showing is exactly what must not greet whoever opens it.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (runningTimer) {
      clearInterval(runningTimer);
      runningTimer = null;
    }
  } else {
    if ($('#tab-accounts').classList.contains('on')) refreshVisibleUsage();
    refreshLanesIfChanged();
    if ($('#tab-apps').classList.contains('on') && !runningTimer) {
      watchRunning('apps', renderSeqs['apps'] || 0);
    }
    if ($('#tab-health').classList.contains('on') && !runningTimer) {
      watchRunning('health', renderSeqs['health'] || 0);
    }
    // Something may have been fixed, or broken, while the window was hidden.
    refreshHealthDot();
    localModelsWindowShown();
  }
});

// sb.onRefresh(() => renderAccounts());
// The Switching list shows the same sign-ins, accounts and settings, so a refresh reaches it
// too, while it is on screen (refreshLanesIfChanged).
sb.onRefresh(() => {
  renderAccounts();
  refreshLanesIfChanged();
});
// The status sentence follows every refresh too (lending turned on or off, the "When an
// account runs out" setting changed, a run of the checks), from what core already knows.
sb.onRefresh(() => refreshStatusLine());
// A "..." menu on the Switching list closes on any click or Escape anywhere in the window
// (closeMenus), so either one may end the hold the menu put on drawing the page. Captured,
// because a menu's own buttons stop the click on its way up.
document.addEventListener('click', () => switchingHoldOver(), true);
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') switchingHoldOver(); });
// "When an account runs out" or "Start with Windows" changed somewhere (the tray menu, the
// Accounts row, the command line). Accounts redraws on the refresh that comes with it.
if (sb.onEverydayChanged) sb.onEverydayChanged(() => refreshEverydayCard());
// sb.onNavigate((hash) => openTab(hash));
sb.onNavigate((hash) => navigateTo(hash));
// The main process says when the window is shown. The first show fires no visibility event,
// so this is what fills the dot in when the window is opened from the tray.
if (sb.onWindowShown) sb.onWindowShown(() => refreshHealthDot());
// Whenever the tray and the Usage Monitor are redrawn from a new answer, the main process
// hands the window that answer too, so the sentence and the Health dot never lag behind them.
if (sb.onStatus) sb.onStatus((r) => drawStatus(r));
// Local models reads again when the window is shown with it on screen (localModelsWindowShown).
if (sb.onWindowShown) sb.onWindowShown(() => localModelsWindowShown());
// And a page left on screen keeps its ages true (localModelsMinuteTick): a redraw, no request.
setInterval(localModelsMinuteTick, 60000);
renderAccounts();
// The status sentence from what is already known, at once and without running the checks;
// the Health dot's check below brings it up to date.
refreshStatusLine();
// After the first page has drawn, so the checks behind the dot never hold it up. Only if the
// window is really shown: the page reports itself visible even while the window waits hidden
// in the tray, so it asks the main process (healthDotAtStart).
setTimeout(() => healthDotAtStart(sb, refreshHealthDot), 1500);
