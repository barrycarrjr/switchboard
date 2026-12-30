import { app, BrowserWindow, Tray, Menu, ipcMain, dialog, shell, nativeImage, Notification, screen, nativeTheme, clipboard } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, saveRegistry, addAccount, createAccount, removeAccount, renameAccount, setAccountColor, detectDefaults, detectCandidates, activeAccount, activeHome, setActive, normalizeHome, accountScopedEnv, configuredClaudeCredentialOverrides, PROVIDERS } from '../core/accounts.js';
import { detectAll, detectInstalled, detectToolById, forgetInstalledTools, checkAllUpdates, uninstallCmdFor, installCmdFor, toolExecutable, toolName, toolNames, TOOLS } from '../core/providers.js';
import { runChecks, runChecksWithoutBlocking, accountLoginState, verifiedAccountLoginState, claudePlanName, readClaudeRateLimitTier } from '../core/doctor.js';
// import { lendingAttention, oneRunAtATime, statusView, trayIconFile } from '../core/attention.js';
import { keptAnswers, oneRunAtATime, passOneAtATime, sharedUntilWritten, statusKeeper, trayIconFile, TRAY_PASS_MS } from '../core/attention.js';
import { drawIcon, encodePng } from '../core/app-icons.js';
import { isMarked, windowFailure } from '../core/command-text.js';
import { accountBadge } from '../core/state-tones.js';
import { answerFromListings, readEnvironmentHives, READING_KEPT_MS } from '../core/env.js';
import { DESKTOP_STALE_MS, heldReadingIsNewer, inheritResetTimes, providerQuota, readClaudeAccountIdentity, readDesktopUsage, fetchAntigravityQuota } from '../core/quota.js';
import { lastSharedQuota, readSharedQuota, shareAntigravityQuota, sharedQuotaKey, writeSharedQuota } from '../core/quota-cache.js';
import { createLoginRenewer } from '../core/claude-renew.js';
import { fetchAllProviderStatus, loadServiceStatus } from '../core/provider-status.js';
import { applyFix } from '../core/fixes.js';
import { signinTerminal, laneTokenTerminal } from '../core/signin.js';
import { withLaunchPath } from '../core/path-lookup.js';
import { signOutAccount, signoutSupported } from '../core/signout.js';
import { loadSettings, saveSettings, saveSettingsOrSay, settingsFile, THEME_MODES, readSystemTheme, themeToggleInfo } from '../core/settings.js';
// import { registerVaultDriver } from '../core/vault.js';
import { validateLaneTokens, mergeLaneTokenResults } from '../core/lane-tokens.js';
import { maybeUpdateAgy } from '../core/agy-updates.js';
import { detectApps, getStartApps, launchApp, orderApps, antigravityPresence, resolvePackagedExe, APPS } from '../core/apps.js';
import { appProfileDef, chooseOpenProfile, describeProfiles, discoverProfileDirs, profileFolderProblem, profileLaunchArgs } from '../core/appprofiles.js';
import { detectPresence } from '../core/presence.js';
import { appRunning, bridgeProblem, bridgeRunning, candidateBridgeProcesses, listProcesses, renameBridgeProblem } from '../core/running.js';
import { terminalRows, terminalChips } from '../core/terminals.js';
import { matchT3Colors, readT3Instances } from '../core/t3colors.js';
import { checkAppUpdate, downloadUpdate, validRepoSlug } from '../core/updatecheck.js';
import { CLIENTS as MCP_CLIENTS, activeServers, browseServers, resolveServerByName, searchCatalog, categoriesOf, loadServers, saveServers, addServer, removeServer, registerServer, unregisterServer, listRegistered, clientAvailable, registrationMatrix, disableServer, enableServer, syncClientAccountMirrors, listServerTools, registerAndConfirm, addServerToTools, mcpWindowState, mcpBrowseState, mcpNeeds, mcpFilesStamp } from '../core/mcp.js';
import { mcpHubServerDetails, updateServerHubPolicy } from '../core/mcp-hub.js';
import { configureMcpServerOAuth, exportMcpServerPreset, importMcpServerPreset, signInMcpServer } from '../core/mcp-oauth.js';
import {
  MARKETPLACE_SOURCES,
  customizationsSnapshot,
  loadMarketplaceCatalog,
  marketplacePage,
  searchMarketplace,
  installMarketplaceItem,
  installFromGitHub,
  saveCustomSkill,
  setAgentClientState,
  saveCustomAgent,
  syncGlobalInstructionToClients,
} from '../core/customizations.js';
import {
  AUTOMATION_INTERVAL_PRESETS,
  loadAutomations,
  saveAutomations,
  addAutomation,
  removeAutomation,
  toggleAutomation,
  recordAutomationRun,
} from '../core/automations.js';
import { createRequire } from 'node:module';

// CI stamps updateRepo into the packaged package.json (extraMetadata); the committed
// source carries no repository name. Local settings, when set, win over the stamp.
const pkgMeta = createRequire(import.meta.url)('../package.json');
function effectiveUpdateRepo() {
  return loadSettings().updateRepo ?? pkgMeta.updateRepo ?? null;
}
import { freshNotices, planDefaultSwitches } from '../core/watch.js';
import { codexSignInWarnings, freshCodexSignInWarnings } from '../core/sign-in-lend.js';
import { accountUseOrder, defaultFollowsLanes, followsLanesNote, ranksByReset, tooFullForDefault } from '../core/lanes.js';
import { addLane, removeLane, reorderLanes, setLaneBudget, resolveAllAccounts, VENDOR_NAMES } from '../core/lane-admin.js';
import { accountNote, colorDotBitmap, loginStatesFrom, noteSaysOut, trayFlyoutModel, trayModel, trayTooltip, trayWarningNeeds } from '../core/tray.js';
import { readUserEnv, readMachineEnv } from '../core/env.js';
import { dataDir, samePath, writeJsonAtomic } from '../core/paths.js';
import { CONFIG_SIZE_LIMIT, buildBackupConfig, configSummary, keepLocalEnv, parseSwitchboardConfig, settingsFromConfig } from '../core/config.js';
import { checkThresholds, dispatchNotification, buildNotificationPayload, formatNotificationText, loadAlertMemory, saveAlertMemory, withMeterTones } from '../core/hooks.js';
import { createGatewayServer, gatewayRecordFacts, makeAccessKeyForWindow, provisionLocalAndWslClient, createSettingsWatcher, syncWslLeaseWrapper } from '../core/gateway.js';
import { createRulesWatcher, loadRulesSources, planRulesSetup, rulesNeeds, saveRulesSources, sourcesOutsideSharedFolder, stateAfterSync, syncRules } from '../core/rules-sync.js';
import { createSkillsWatcher, setSkillState, skillsNeeds, syncSkills } from '../core/skills-sync.js';
import { activeSharedFolder, activeSharedSkillsFolder, sharedFolderProblem, sharedFolderState, withBackupFolders, withSharedFolder } from '../core/shared-folder.js';
import { listRuleVersions, restoreRuleVersion } from '../core/rules-history.js';
import { collectFilesSection, describeSkipped, formatBytes, planFilesImport, restoreFilesSection, sharedSettingFor } from '../core/shared-backup.js';
import { runT3Setup, resolveTargets as resolveT3Targets, currentT3Status, t3HealthInputs, refreshStaleT3Environments, runCodexLendRound, withT3Lock, forgetT3, wslDistrosCached, handOverModels, lendingReadings } from '../core/t3env-run.js';
import { environmentStateView, t3SignInNeeds } from '../core/t3env.js';
// import { checkOllama, setOllamaFallback, localModelsState, dropOllamaHandover, keptOllamaCheck, localModelsNeeds, savedFallbackNowWithoutBlocking } from '../core/ollama.js';
import { checkOllama, setOllamaFallback, localModelsState, dropOllamaHandover, localModelsNeeds, savedFallbackNowWithoutBlocking } from '../core/ollama.js';
import { updateGatewayKey, revokeGatewayKey, normalizeGatewayPort, normalizeGatewayScope, normalizeGatewaySettings, LENDING_SCOPE_WORDS } from '../core/gateway-keys.js';
import { connectLineFor, keyConnectViews, lendingSetup } from '../core/lending-steps.js';
import { readWatchMode, runOutView, writeWatchMode } from '../core/everyday.js';
import { writeGettingStarted } from '../core/getting-started.js';
import { readStartupEntry, repairStartupEntry, secondStartShowsWindow, startupReader, wasSetUpBefore, writeStartupEntry } from '../core/startup.js';
import { accountCardViews, antigravityForWindow, createSignInWaits, registerFoundAccounts, signInWaitViews, startSignIn, SIGN_IN_OPENED } from '../core/account-cards.js';
import { putOnListFromWindow, switchingListNeeds, switchingListView, toolSummaries } from '../core/switching-list.js';
import { usageReadings, usageReporting } from '../core/usage-reading.js';
import { answerListQuestionFromWindow, everydaySettingsFor, gettingStartedForAccounts, gettingStartedFromWindow, installedToolIds, judgeStart, quitFromWindow, startWithWindowsActions, startupTargetFor, stillRunningNotifier, takeInstallerMarkerFile, tellEverydayChanged, watchModeActions } from '../core/app-actions.js';

const here = path.dirname(fileURLToPath(import.meta.url));
let win = null;
let flyoutWin = null;
// The window's drawing being worked out now, shared by every page that asks meanwhile (sb:state).
// let stateInFlight = null;
// Shared only with pages that asked since the last write of a config file or an environment
// variable: a page that saves something (Getting started, a spending limit) and then redraws
// itself must get a drawing that started after its save (core/attention.js, sharedUntilWritten).
const stateDrawings = sharedUntilWritten(() => stateSnapshot(null));
let trayHoverTimer = null;
let tray = null;
let quitting = false;
const gatewayServer = createGatewayServer();
let settingsWatcher = null;

/**
 * The gateway as settings.json now says, applied to the running tray. Called when the
 * file changes on disk: `switchboard gateway enable|disable|scope|port` and `gateway
 * provision-client` write it from a terminal, and until this existed the listener only
 * read it at tray launch, so a change from the CLI waited for a restart. start() is a
 * no-op when the port and bind address already match, so the tray's own saves cost nothing.
 */
let lastAppliedGatewayKey = null;
function applyGatewaySettings() {
  const gw = normalizeGatewaySettings(loadSettings().gateway);
  const nextKey = `${Boolean(gw.enabled)}:${gw.port}:${gw.scope}`;
  const running = gatewayServer.isRunning();
  if (nextKey === lastAppliedGatewayKey && running === Boolean(gw.enabled)) return;
  lastAppliedGatewayKey = nextKey;
  const change = gw.enabled ? gatewayServer.start() : running ? gatewayServer.stop() : null;
  if (!change) return;
  change.then(() => refresh()).catch((err) => console.error('gateway settings change', err));
}

// One instance only: a second launch fronts the existing window, unless Windows made it
// (see secondStartShowsWindow).
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => { if (secondStartShowsWindow(argv)) showWindow(); });
}

app.setAppUserModelId('io.switchboard.app');

// Lane tokens are deliberately NOT encrypted with Electron's safeStorage (Windows DPAPI).
// The command line is plain Node and cannot decrypt what safeStorage writes, so once the
// tray had saved settings, `dry-run --with-token` would have handed automation the
// encrypted text and `switchboard watch` would have marked a good token dead. The tray
// and the CLI must read the same file the same way, so both use core/vault.js's own
// scheme. This block never actually ran: it sat above app.whenReady, and on Windows
// safeStorage reports itself unavailable until the app is ready. Kept, disabled, as the
// way back if the CLI ever gains a way to read DPAPI.
// try {
//   if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
//     registerVaultDriver({
//       id: 'dpapi',
//       encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
//       decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
//     });
//   }
// } catch {}

function registry() {
  return loadRegistry();
}

function currentConfig() {
  const reg = registry();
  const activeAccounts = {};
  for (const provider of Object.keys(PROVIDERS)) {
    const active = activeAccount(reg, provider);
    if (active) activeAccounts[provider] = active.id;
  }
  const settings = loadSettings();
  return buildBackupConfig({
    registry: reg,
    settings,
    mcp: loadServers(),
    activeAccounts,
    // The shared AI folder's ticked folders and Switchboard's own skills, as text. Built
    // here for the export and for both recovery copies alike, so undoing an import or an
    // upgrade puts the files back too. Core leaves them out, and says so, rather than
    // let them make a copy that fails or that an import would refuse.
    collectFiles: () => collectFilesSection({ settings, rulesSources: loadRulesSources() }),
  });
}

// Claude's own status command is the authority when credential files contain only
// stale metadata. It performs normal CLI bookkeeping, so cache it and invalidate
// immediately when the credential file itself changes.
const AUTH_TTL_MS = 2 * 60 * 1000;
const authCache = new Map(); // accountId -> { at, stamp, result, pending? }
let claudeExecutablePromise = null;

// The sign-ins the Accounts page is waiting for, held here so the waiting card stays on
// screen however often the page is drawn, and the accounts found at a new install's first
// start whose cards open with their name box. See core/account-cards.js.
const signInWaits = createSignInWaits();
const nameOffers = new Set();

function accountCacheKey(account) {
  return `${account?.provider ?? ''}:${path.resolve(account?.home ?? '').toLowerCase()}`;
}

function quotaAccountCacheKey(account) {
  return `${accountCacheKey(account)}:${credentialStamp(account)}`;
}

function credentialStamp(account) {
  const def = PROVIDERS[account.provider];
  if (!def) return 'unknown';
  try {
    const stat = fs.statSync(path.join(account.home, def.credFile));
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

function loginIdentitySignature(login) {
  return JSON.stringify([
    login?.signedIn ?? null,
    login?.authMethod ?? null,
    login?.apiProvider ?? null,
    login?.email ?? null,
    login?.organizationUuid ?? null,
  ]);
}

async function cachedLoginState(account, force = false) {
  if (account.provider !== 'claude') return accountLoginState(account);
  const now = Date.now();
  const stamp = credentialStamp(account);
  const key = accountCacheKey(account);
  let hit = authCache.get(account.id);
  if (hit?.key === key && hit.pending && hit.stamp === stamp) return hit.pending;
  if (!force && hit?.key === key && hit.stamp === stamp && now - hit.at < AUTH_TTL_MS) {
    return hit.result;
  }

  if (!claudeExecutablePromise) claudeExecutablePromise = toolExecutable('claude');
  const executable = await claudeExecutablePromise;
  // Resolving the executable yields to the event loop. Another render/watch may have
  // installed a request while we were waiting, so coalesce again before spawning.
  const latest = authCache.get(account.id);
  if (latest?.key === key && latest.pending && latest.stamp === stamp) return latest.pending;
  if (!force && latest?.key === key && latest.stamp === stamp && Date.now() - latest.at < AUTH_TTL_MS) {
    return latest.result;
  }
  if (latest?.key === key) hit = latest;

  let pending;
  pending = verifiedAccountLoginState(account, { executable: executable ?? 'claude' }).then((result) => {
    const currentStamp = credentialStamp(account);
    const stampedResult = { ...result, credentialRevision: currentStamp };
    const loginChanged = hit?.key === key && hit.result && (
      hit.result.credentialRevision !== currentStamp
      || loginIdentitySignature(hit.result) !== loginIdentitySignature(stampedResult)
    );
    if (stampedResult.signedIn === true && loginChanged) {
      quotaCache.delete(account.id);
      quotaInflight.delete(account.id);
    }
    // A credential change can start a newer probe while this one is finishing. Only
    // the request still registered as current may update the cache.
    const current = authCache.get(account.id);
    if (current?.key === key && current.pending === pending) {
      authCache.set(account.id, { key, at: Date.now(), stamp: currentStamp, result: stampedResult });
    }
    return stampedResult;
  });
  authCache.set(account.id, { key, at: now, stamp, pending });
  return pending;
}

function desktopFallbackIsUnambiguous(account, accounts = registry().accounts) {
  if (account.provider !== 'claude') return true;
  const organizationUuid = readClaudeAccountIdentity(account.home)?.organizationUuid;
  if (!organizationUuid) return false;
  const matches = accounts.filter((candidate) => (
    candidate.provider === 'claude'
    && readClaudeAccountIdentity(candidate.home)?.organizationUuid === organizationUuid
  ));
  return matches.length === 1;
}

/** Write an importable snapshot before an operation that can replace app state/code. */
function saveRecoveryConfig(kind) {
  if (!['before-import', 'before-upgrade'].includes(kind)) throw new Error('unknown recovery backup kind');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(dataDir(), 'backups', `${kind}-${stamp}.json`);
  const built = currentConfig();
  writeJsonAtomic(backupPath, built.config);
  return { backupPath, filesLeftOut: built.filesLeftOut };
}

async function stateSnapshot(forceAuthAccountId = null) {
  const reg = registry();
  const settings = loadSettings();
  // Whether each tool is actually on this machine. Through detectInstalled, which only
  // looks for the executable: asking each tool its version is what makes a full detect
  // take seconds, and the Accounts page has no use for the version.
  // const installed = new Set((await detectInstalled()).filter((t) => t.installed).map((t) => t.id));
  // Kept for the switching list part below (resolveAllAccounts), which asked for the same
  // lookup a second time on every drawing.
  const detected = await detectInstalled();
  const installed = new Set(detected.filter((t) => t.installed).map((t) => t.id));
  // "When an account runs out", for the row at the top of Accounts and the line under each
  // tool's heading. Worded in core, as Settings, General words it.
  const runOut = runOutView({ mode: settings.quotaWatch, accounts: reg.accounts, lanes: settings.lanes, installed });
  const providers = {};
  for (const p of Object.values(PROVIDERS)) {
    // Decided in core and sent with its wording, so the page offers a switch exactly
    // when the tray and the switch itself would allow one. See defaultFollowsLanes.
    const followsLanes = defaultFollowsLanes(settings, p.id);
    const byReset = ranksByReset(settings, p.id, reg.accounts);
    // Whether the tool reports usage, and what its cards say when it does not, from the one
    // answer the Switching list and the tray menu also use.
    const usage = usageReporting(p.id);
    providers[p.id] = {
      id: p.id,
      name: p.name,
      envVar: p.envVar,
      installed: installed.has(p.id),
      activeAccountId: activeAccount(reg, p.id)?.id ?? null,
      followsLanes,
      // Whether "soonest weekly reset first" is true of this tool, so the page words it
      // the way the tray does. See ranksByReset.
      ranksByReset: byReset,
      // followsLanesNote: followsLanes ? followsLanesNote(p.name, byReset, Boolean(p.quota)) : null,
      followsLanesNote: followsLanes ? followsLanesNote(p.name, byReset, usage.reported) : null,
      // Filled in below, once each account's sign-in has been read.
      accountOrder: null,
      activeHome: activeHome(p.id),
      // hasQuota: Boolean(p.quota),
      // quotaNote: p.quotaNote ?? null,
      hasQuota: usage.reported,
      quotaNote: usage.note,
      usageTitle: usage.title,
      // Whether the vendor publishes a sign-out command of its own. A card only offers
      // the button for a tool that does; see core/signout.js.
      canSignOut: Boolean(p.logout),
      note: p.note ?? null,
      usageUrl: p.usageUrl ?? null,
      runOutLine: runOut.toolLines[p.id] ?? null,
    };
  }
  // const allAccounts = await resolveAllAccounts(reg);
  // Antigravity's presence, read once for this drawing: the Antigravity row's sign-in and
  // whether its usage is reported both come from it, as fresh as the read its card is drawn
  // from (sb:antigravity). A copy kept from start-up went stale after the card's own Install
  // CLI or Sign in, and the row then said "Usage not reported" beside a card reading usage.
  const antigravity = await antigravityPresence().catch(() => null);
  // const allAccounts = await resolveAllAccounts(reg, { antigravityImpl: async () => antigravity });
  // The single sign-in tools are read once for this drawing too, and handed to the page with
  // the rest (presence below), which asked for both again as soon as it had this answer.
  const presence = await detectPresence().catch(() => null);
  const allAccounts = await resolveAllAccounts(reg, { antigravityImpl: async () => antigravity, presenceImpl: async () => presence ?? [], installedImpl: async () => detected });
  // Login state travels with each account so the Accounts page can say why its
  // sign-in link is there, rather than offering it identically in every state.
  const accounts = await Promise.all(reg.accounts.map(async (a) => ({
    ...a,
    login: await cachedLoginState(a, a.id === forceAuthAccountId),
  })));
  const laneAccounts = await Promise.all(allAccounts.map(async (a) => {
    const existing = accounts.find((acc) => acc.id === a.id);
    if (existing) return existing;
    return {
      ...a,
      login: a.login || await cachedLoginState(a, a.id === forceAuthAccountId),
    };
  }));
  // A forced or newly refreshed Accounts-page check is newer than the tray's last
  // five-minute pass. Reconcile the one categorical state here so the hover cannot
  // keep saying "signed out" beside a card that Claude has just verified as signed in.
  const notes = { ...trayFacts.notes };
  let notesChanged = false;
  for (const account of accounts) {
    if (!trayFacts.quotas[account.id] && PROVIDERS[account.provider]?.quota) {
      const q = cachedQuotaIfPresent(account);
      if (q) trayFacts.quotas = { ...trayFacts.quotas, [account.id]: q };
    }
    const snap = trayFacts.quotas[account.id] ?? null;
    if (account.login?.signedIn === false) {
      if (notes[account.id] !== 'signed out') {
        notes[account.id] = 'signed out';
        notesChanged = true;
      }
    } else {
      const nextNote = snap ? accountNote(account.login, snap) : (notes[account.id] === 'signed out' ? null : notes[account.id] ?? null);
      if ((notes[account.id] ?? null) !== nextNote) {
        if (nextNote) notes[account.id] = nextNote;
        else delete notes[account.id];
        notesChanged = true;
      }
    }
  }
  const signedIn = Object.fromEntries(accounts.map((account) => [account.id, account.login?.signedIn ?? null]));
  const signedInChanged = JSON.stringify(signedIn) !== JSON.stringify(trayFacts.signedIn);
  trayFacts.notes = notes;
  trayFacts.signedIn = signedIn;
  // A sign-in that landed (or ended) changes what the health checks say, so they run again
  // and the status sentence, the tray dot and the Usage Monitor follow.
  attention.noticeSignIns(signedIn);
  if (notesChanged || signedInChanged) {
    refreshTray();
  }
  // The order the page lists a tool's accounts in when the watch picks them: the order
  // they would be used, from the same readings and sign-ins the tray menu is built from,
  // so the two list them the same way. Null when a person is choosing.
  const listOrderContext = { now: Date.now(), quotas: trayFacts.quotas, loginStates: loginStatesFrom(signedIn), cooldowns: settings.cooldowns, cooldownSince: settings.cooldownSince };
  for (const p of Object.values(providers)) {
    if (!p.followsLanes) continue;
    p.accountOrder = accountUseOrder(reg.accounts, settings.lanes, p.id, listOrderContext, p.activeAccountId).map((a) => a.id);
    // The accounts listed lower for being too close to a limit to take the default, so
    // the page can say why, as the tray menu does. An account the tray already has a note
    // for (out until a time, signed out, usage unknown) is not "nearly out": the tray shows
    // its note instead, and an account at its limit badged "nearly out" contradicted both
    // the tray and its own card.
    p.nearlyOutIds = p.accountOrder.filter((id) => !notes[id] && tooFullForDefault(trayFacts.quotas[id], id === p.activeAccountId));
    p.outIds = p.accountOrder.filter((id) => noteSaysOut(notes[id]));
    // A metered lane is never ranked by reset, so when the default sits on one, lane order
    // put it there and the page summary must not credit a weekly reset for it.
    p.activeOnMetered = Boolean(p.activeAccountId)
      && !(settings.lanes ?? []).some((l) => l?.harness === p.id && l.accountId === p.activeAccountId && l.billing !== 'metered')
      && (settings.lanes ?? []).some((l) => l?.harness === p.id && l.accountId === p.activeAccountId);
  }
  // The badge beside each account's name, with its colour, from the function the Usage
  // Monitor's cards use (core/state-tones.js accountBadge), so the two always agree.
  for (const p of Object.values(providers)) {
    p.badges = Object.fromEntries(accounts.filter((a) => a.provider === p.id)
      .map((a) => [a.id, accountBadge({ current: a.id === p.activeAccountId, out: (p.outIds ?? []).includes(a.id), nearlyOut: (p.nearlyOutIds ?? []).includes(a.id) })])
      .filter(([, badge]) => badge));
  }
  // What T3 Code would color each account, so the page can offer to match it. Read each
  // time because T3 is changed in T3, and the file is a few kilobytes.
  const t3Colors = matchT3Colors(reg, readT3Instances());
  const themeInfo = currentThemeInfo(settings.theme);
  // When each sign-in was read: a Claude Code one when its cached check was made, the others
  // just now. The cards and the Switching list say it beside a sign-in that is not known.
  const checkedAt = (a) => authCache.get(a.id)?.at ?? Date.now();
  return {
    accounts,
    laneAccounts,
    providers,
    // A switching list row names its tool and that tool's maker. Both lists live in core,
    // so a tool or maker added there is named in the window without a second copy here.
    toolNames: toolNames(),
    vendorNames: VENDOR_NAMES,
    t3Colors,
    watchMode: settings.quotaWatch,
    runOutChoices: runOut.choices.map(({ id, label, on }) => ({ id, label, on })),
    // The Getting started panel at the top of Accounts: which steps are ticked, the count,
    // and whether it shows in full, as one line or not at all, all decided in core from
    // the sign-ins read above, the settings and the start-up entry. The entry is read
    // again for a panel that can show, at most once in STARTUP_PAGE_MAX_AGE_MS, because
    // the command line or Windows' own Startup apps page may have changed it.
    gettingStarted: await gettingStartedForAccounts({ settings, installed, accounts, reader: startup, maxAgeMs: STARTUP_PAGE_MAX_AGE_MS, unread: STARTUP_UNREAD }),
    // What each account card says and offers, and the cards waiting for a sign-in, decided
    // in core from the sign-ins read above. A Claude Code sign-in was read when its cached
    // check was made; the others were read just now.
    // cards: accountCardViews({ providers, accounts, checkedAt: (a) => authCache.get(a.id)?.at ?? Date.now(), nameOffers }),
    cards: accountCardViews({ providers, accounts, checkedAt, nameOffers }),
    signInWaits: signInWaitViews({ waits: signInWaits.list(), accounts, providers, settings, installed, stampOf: credentialStamp }),
    // The line under each tool's heading on Accounts, and the whole Switching list page,
    // worded in core from the sign-ins and readings above, the order the rows are really
    // used in and their approvals, so the page draws and decides nothing.
    toolSummaries: toolSummaries({ providers, accounts, mode: settings.quotaWatch, lanes: settings.lanes }),
    // switchingList: switchingListView({ settings, accounts: reg.accounts, laneAccounts, quotas: trayFacts.quotas, activeIds: Object.fromEntries(Object.values(providers).map((p) => [p.id, p.activeAccountId])), toolNames: toolNames(), vendorNames: VENDOR_NAMES }),
    // switchingList: switchingListView({ settings, accounts: reg.accounts, laneAccounts, quotas: trayFacts.quotas, activeIds: Object.fromEntries(Object.values(providers).map((p) => [p.id, p.activeAccountId])), toolNames: toolNames(), vendorNames: VENDOR_NAMES, checkedAt }),
    // The list reads the same readings the tray menu shows, Antigravity's included.
    // switchingList: switchingListView({ settings, accounts: reg.accounts, laneAccounts, quotas: usageReadings({ quotas: trayFacts.quotas, antigravityQuota: trayFacts.antigravityQuota }), activeIds: Object.fromEntries(Object.values(providers).map((p) => [p.id, p.activeAccountId])), toolNames: toolNames(), vendorNames: VENDOR_NAMES, checkedAt }),
    // switchingList: switchingListView({ settings, accounts: reg.accounts, laneAccounts, quotas: usageReadings({ quotas: trayFacts.quotas, antigravityQuota: trayFacts.antigravityQuota }), activeIds: Object.fromEntries(Object.values(providers).map((p) => [p.id, p.activeAccountId])), toolNames: toolNames(), vendorNames: VENDOR_NAMES, checkedAt, antigravity: trayFacts.antigravity }),
    switchingList: switchingListView({ settings, accounts: reg.accounts, laneAccounts, quotas: usageReadings({ quotas: trayFacts.quotas, antigravityQuota: trayFacts.antigravityQuota }), activeIds: Object.fromEntries(Object.values(providers).map((p) => [p.id, p.activeAccountId])), toolNames: toolNames(), vendorNames: VENDOR_NAMES, checkedAt, antigravity }),
    theme: themeInfo.theme,
    effectiveTheme: themeInfo.effectiveTheme,
    version: app.getVersion(),
    // What sb:antigravity and sb:presence answer, from the reads this drawing already made, so
    // the page draws the Antigravity card and the single sign-in tools without asking again.
    antigravityCard: antigravity ? antigravityForWindow(antigravity) : null,
    presence,
  };
}

let rememberedSystemTheme = null;

function applyThemeSetting(mode) {
  const valid = THEME_MODES.includes(mode) ? mode : 'system';
  rememberedSystemTheme = readSystemTheme(nativeTheme, rememberedSystemTheme);
  try {
    if (nativeTheme.themeSource !== valid) {
      nativeTheme.themeSource = valid;
    }
  } catch { /* ignore if called before ready */ }
  rememberedSystemTheme = readSystemTheme(nativeTheme, rememberedSystemTheme);
  return currentThemeInfo(valid);
}

function currentThemeInfo(mode = loadSettings().theme) {
  // const valid = THEME_MODES.includes(mode) ? mode : 'system';
  // const effectiveTheme = valid === 'dark' ? 'dark'
  //   : valid === 'light' ? 'light'
  //   : (nativeTheme?.shouldUseDarkColors ? 'dark' : 'light');
  // return { theme: valid, effectiveTheme };
  rememberedSystemTheme = readSystemTheme(nativeTheme, rememberedSystemTheme);
  return themeToggleInfo({
    theme: mode,
    systemTheme: rememberedSystemTheme,
  });
}

function broadcastTheme() {
  const info = currentThemeInfo();
  if (win && !win.isDestroyed()) win.webContents.send('sb:themeChanged', info);
  if (flyoutWin && !flyoutWin.isDestroyed()) flyoutWin.webContents.send('sb:themeChanged', info);
}

function showWindow(hash = '') {
  if (!win) createWindow();
  if (hash) win.webContents.send('sb:navigate', hash);
  win.show();
  win.focus();
}

function restorableBounds() {
  const saved = loadSettings().windowBounds;
  if (!saved) return {};
  // Restore position only when it still lands on a connected display.
  const visible = typeof saved.x === 'number' && typeof saved.y === 'number'
    && screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return saved.x < a.x + a.width - 40 && saved.x + saved.width > a.x + 40
        && saved.y < a.y + a.height - 40 && saved.y >= a.y - 10;
    });
  return visible ? saved : { width: saved.width, height: saved.height };
}

let boundsTimer = null;
function rememberBounds() {
  if (!win || win.isMaximized() || win.isMinimized()) return;
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win) return;
    const settings = loadSettings();
    settings.windowBounds = win.getBounds();
    saveSettings(settings);
  }, 500);
}

function windowIconImage() {
  const fromDisk = nativeImage.createFromPath(path.join(here, '..', 'assets', 'icon-256.png'));
  if (!fromDisk.isEmpty()) return fromDisk;
  return nativeImage.createFromBuffer(encodePng(256, drawIcon(256)));
}

function createWindow() {
  win = new BrowserWindow({
    width: 560,
    height: 800,
    ...restorableBounds(),
    minWidth: 420,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    icon: windowIconImage(),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: true,
    },
  });
  win.loadFile(path.join(here, 'ui', 'index.html'));
  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);
  // The page cannot tell for itself that the window was opened: it starts hidden in the
  // tray, yet reports itself visible, and the first show fires no visibility event. So the
  // main process says so, and the page fills in the Health dot then (sb:isWindowShown
  // below answers the same question for the page's own start).
  win.on('show', () => { if (win && !win.isDestroyed()) win.webContents.send('sb:windowShown'); });
  // Something may have been fixed, or broken, while the window was hidden, so the checks
  // behind the status sentence run again (debounced, and never beside a run already working).
  // win.on('show', () => { attention.recheckSoon(); });
  // An answer under a minute old is current enough to show; the page's own dot asks the same
  // way when it is shown, and the two share one run rather than running twice back to back.
  // win.on('show', () => { attention.recent(DOCTOR_REUSE_MS).catch(() => {}); });
  // An answer under a minute old is shown at once; only an older one, or none, runs the checks
  // (core/attention.js, whenShown). The page's asks share it.
  win.on('show', () => { attention.whenShown().catch(() => {}); });
  // Start with Windows may have been changed from the command line or in Windows' own
  // Startup apps page; the window reads it again whenever it is shown or brought forward,
  // and every screen is redrawn if it changed (startup's onChange).
  win.on('show', () => { startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }); });
  win.on('focus', () => { startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }); });
  // Close hides to the tray; Quit is in the tray menu and on Settings, General. The first
  // close ever says where Switchboard went (see stillRunningNotifier).
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      stillRunning.onClose({ quitting });
    }
  });
  win.on('closed', () => { win = null; });
}

// The one notice shown the first time the window is closed (core/app-actions.js).
const stillRunning = stillRunningNotifier({ load: loadSettings, save: saveSettingsOrSay, show: (notice) => new Notification(notice).show() });

const DEFAULT_FLYOUT_WIDTH = 480;
const DEFAULT_FLYOUT_HEIGHT = 650;
const MIN_FLYOUT_WIDTH = 360;
const MIN_FLYOUT_HEIGHT = 380;

let flyoutBoundsTimer = null;
let flyoutProgrammaticResize = false;
let flyoutWasMaximized = false;
let liveFlyoutBounds = null;
let autoFlyoutBounds = { x: null, y: null, width: DEFAULT_FLYOUT_WIDTH, height: DEFAULT_FLYOUT_HEIGHT };

function isFlyoutUserSized(saved) {
  if (!saved || typeof saved !== 'object') return false;
  if (typeof saved.userSized === 'boolean') return saved.userSized;
  // Older settings files wrote { x, y, width, height } on both moves and resizes without a
  // userSized flag; treat a saved size that differs from the default compact size as resized.
  return Number.isFinite(Number(saved.width)) && Number.isFinite(Number(saved.height))
    && (Math.round(Number(saved.width)) !== DEFAULT_FLYOUT_WIDTH || Math.round(Number(saved.height)) !== DEFAULT_FLYOUT_HEIGHT);
}

function restorableFlyoutBounds() {
  const saved = liveFlyoutBounds ?? loadSettings().flyoutBounds;
  if (!saved || typeof saved !== 'object') {
    return { width: DEFAULT_FLYOUT_WIDTH, height: DEFAULT_FLYOUT_HEIGHT, x: null, y: null, userSized: false, userMoved: false };
  }
  const userSized = isFlyoutUserSized(saved);
  const width = Number.isFinite(Number(saved.width)) ? Math.max(MIN_FLYOUT_WIDTH, Math.round(Number(saved.width))) : DEFAULT_FLYOUT_WIDTH;
  const height = Number.isFinite(Number(saved.height)) ? Math.max(MIN_FLYOUT_HEIGHT, Math.round(Number(saved.height))) : autoFlyoutBounds.height;
  const hasPos = typeof saved.x === 'number' && typeof saved.y === 'number' && Number.isFinite(saved.x) && Number.isFinite(saved.y);
  const visible = hasPos && screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return saved.x < a.x + a.width - 40 && saved.x + width > a.x + 40
      && saved.y < a.y + a.height - 40 && saved.y >= a.y - 10;
  });
  return {
    width,
    height,
    x: visible ? Math.round(saved.x) : null,
    y: visible ? Math.round(saved.y) : null,
    userSized,
    userMoved: Boolean(visible),
  };
}

function rememberFlyoutBounds() {
  if (!flyoutWin || flyoutWin.isDestroyed() || flyoutProgrammaticResize || flyoutWasMaximized) return;
  if (flyoutWin.isMaximized() || flyoutWin.isMinimized()) return;
  const cur = flyoutWin.getBounds();
  const prev = liveFlyoutBounds ?? loadSettings().flyoutBounds;
  const wasCustom = Boolean(prev);
  const prevUserSized = isFlyoutUserSized(prev);
  const sizeChanged = Math.abs(cur.width - autoFlyoutBounds.width) > 2
    || Math.abs(cur.height - autoFlyoutBounds.height) > 2;
  const posChanged = autoFlyoutBounds.x == null || autoFlyoutBounds.y == null
    || Math.abs(cur.x - autoFlyoutBounds.x) > 2
    || Math.abs(cur.y - autoFlyoutBounds.y) > 2;
  if (!wasCustom && !sizeChanged && !posChanged) return;
  const nextUserSized = prevUserSized || sizeChanged;
  liveFlyoutBounds = { x: cur.x, y: cur.y, width: cur.width, height: cur.height, userSized: nextUserSized };
  if (!wasCustom || (!prevUserSized && nextUserSized)) {
    flyoutWin.webContents.send('sb:refresh');
  }
  clearTimeout(flyoutBoundsTimer);
  flyoutBoundsTimer = setTimeout(() => {
    if (!flyoutWin || flyoutWin.isDestroyed() || flyoutWin.isMaximized() || flyoutWin.isMinimized() || flyoutWasMaximized) return;
    const b = flyoutWin.getBounds();
    const userSized = Boolean(liveFlyoutBounds?.userSized);
    liveFlyoutBounds = { x: b.x, y: b.y, width: b.width, height: b.height, userSized };
    const settings = loadSettings();
    settings.flyoutBounds = { x: b.x, y: b.y, width: b.width, height: b.height, userSized };
    saveSettings(settings);
  }, 250);
}

function createFlyoutWindow() {
  if (flyoutWin && !flyoutWin.isDestroyed()) return flyoutWin;
  flyoutWasMaximized = false;
  flyoutProgrammaticResize = false;
  clearTimeout(flyoutBoundsTimer);
  const initial = restorableFlyoutBounds();
  if (!initial.userSized) {
    autoFlyoutBounds = { x: initial.x, y: initial.y, width: initial.width, height: initial.height };
  }
  flyoutWin = new BrowserWindow({
    title: 'Usage Monitor',
    icon: windowIconImage(),
    width: initial.width,
    height: initial.height,
    ...(initial.userMoved ? { x: initial.x, y: initial.y } : {}),
    minWidth: MIN_FLYOUT_WIDTH,
    minHeight: MIN_FLYOUT_HEIGHT,
    frame: false,
    resizable: true,
    movable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  flyoutWin.loadFile(path.join(here, 'ui', 'usage-monitor.html'));
  flyoutWin.on('resize', rememberFlyoutBounds);
  flyoutWin.on('move', rememberFlyoutBounds);
  flyoutWin.on('maximize', () => {
    flyoutWasMaximized = true;
    clearTimeout(flyoutBoundsTimer);
    if (flyoutWin && !flyoutWin.isDestroyed()) flyoutWin.webContents.send('sb:refresh');
  });
  flyoutWin.on('unmaximize', () => {
    clearTimeout(flyoutBoundsTimer);
    setTimeout(() => {
      if (!flyoutWin || flyoutWin.isDestroyed() || !flyoutWin.isMaximized()) {
        flyoutWasMaximized = false;
      }
    }, 100);
    if (flyoutWin && !flyoutWin.isDestroyed()) flyoutWin.webContents.send('sb:refresh');
  });
  flyoutWin.on('blur', () => {
    if (loadSettings().flyoutPinned) return;
    if (flyoutWin && !flyoutWin.isDestroyed()) hideFlyout({ force: true });
  });
  flyoutWin.on('closed', () => {
    flyoutWin = null;
    flyoutWasMaximized = false;
    flyoutProgrammaticResize = false;
    clearTimeout(flyoutBoundsTimer);
  });
  return flyoutWin;
}

function positionFlyoutWindow() {
  if (!flyoutWin || flyoutWin.isDestroyed()) return;
  if (flyoutWin.isMaximized()) return;
  try {
    const saved = restorableFlyoutBounds();
    const curBounds = flyoutWin.getBounds();
    if (saved.userMoved && saved.x != null && saved.y != null) {
      const targetW = Number.isFinite(Number(saved.width)) ? saved.width : curBounds.width;
      const targetH = Number.isFinite(Number(saved.height)) ? saved.height : curBounds.height;
      flyoutProgrammaticResize = true;
      flyoutWin.setBounds({ x: saved.x, y: saved.y, width: targetW, height: targetH }, false);
      setTimeout(() => { flyoutProgrammaticResize = false; }, 60);
      return;
    }
    if (!tray) return;
    const trayBounds = tray.getBounds();
    const display = screen.getDisplayMatching(trayBounds);
    const workArea = display.workArea;
    const targetW = Math.min(workArea.width - 16, saved.userSized ? saved.width : curBounds.width);
    const targetH = Math.min(workArea.height - 16, saved.userSized ? saved.height : curBounds.height);
    let x = Math.round(trayBounds.x + trayBounds.width / 2 - targetW / 2);
    let y = Math.round(trayBounds.y - targetH - 8);
    if (y < workArea.y) {
      y = Math.round(trayBounds.y + trayBounds.height + 8);
    }
    x = Math.max(workArea.x + 8, Math.min(x, workArea.x + workArea.width - targetW - 8));
    y = Math.max(workArea.y + 8, Math.min(y, workArea.y + workArea.height - targetH - 8));
    autoFlyoutBounds = { x, y, width: targetW, height: targetH };
    flyoutProgrammaticResize = true;
    flyoutWin.setBounds({ x, y, width: targetW, height: targetH }, false);
    setTimeout(() => { flyoutProgrammaticResize = false; }, 60);
  } catch {
    flyoutProgrammaticResize = false;
  }
}

function showFlyout({ focus = true } = {}) {
  const fw = createFlyoutWindow();
  if (fw.isMinimized()) fw.restore();
  positionFlyoutWindow();
  if (tray) tray.setToolTip('');
  fw.webContents.send('sb:refresh');
  if (focus) {
    fw.show();
    fw.focus();
  } else {
    fw.showInactive();
  }
}

function hideFlyout({ force = false } = {}) {
  if (!force && loadSettings().flyoutPinned) return;
  if (flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isVisible()) {
    flyoutWin.hide();
  }
  refreshTray();
}

function toggleFlyout() {
  if (flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isVisible()) {
    if (loadSettings().flyoutPinned) {
      flyoutWin.focus();
    } else {
      hideFlyout({ force: true });
    }
  } else {
    showFlyout({ focus: true });
  }
}

/**
 * What the tray shows that cannot be read without waiting.
 *
 * Building a menu is synchronous, and finding the installed CLIs or reading a sign-in
 * means spawning processes, so the menu reads this and never fetches. It is refreshed at
 * startup and at the end of every quota-watch pass, which is also when the account
 * readings it reports were taken.
 */
let antigravityQuotaCache = { at: 0, result: null };
let antigravityQuotaInflight = null;

async function getAntigravityQuota(force = false) {
  const now = Date.now();
  if (!force && antigravityQuotaCache.result && (now - antigravityQuotaCache.at < 90 * 1000)) {
    return antigravityQuotaCache.result;
  }
  if (antigravityQuotaInflight) return antigravityQuotaInflight;

  antigravityQuotaInflight = (async () => {
    try {
      const res = await fetchAntigravityQuota({ now });
      if (!res.error) {
        const completedAt = Date.now();
        antigravityQuotaCache = { at: completedAt, result: res };
        // Shared the way the Claude and Codex readings are, so `dry-run` and `status`
        // find it instead of starting agy themselves. See shareAntigravityQuota.
        shareAntigravityQuota(res, completedAt);
      }
      return res;
    } finally {
      antigravityQuotaInflight = null;
    }
  })();
  return antigravityQuotaInflight;
}

// installedProviders starts null, meaning "not yet detected": the menu shows every
// provider until the first detect lands, rather than briefly hiding tools that are there.
let trayFacts = {
  terminals: [], alsoSignedIn: [], notes: {}, quotas: {}, signedIn: {}, update: null, installedProviders: null, antigravityQuota: null,
};

async function refreshTrayFacts() {
  if (factsInFlight) return;
  factsInFlight = true;
  try {
    const reg = registry();
    factsSignature = accountSignature();
    const activeHomes = {};
    for (const id of Object.keys(PROVIDERS)) activeHomes[id] = activeHome(id);
    const [tools, presence, antigravity] = await Promise.all([
      detectInstalled(),
      detectPresence(),
      antigravityPresence(),
    ]);
    trayFacts.terminals = terminalChips(terminalRows({ tools, accounts: reg.accounts, activeHomes }));
    // The Switching list's Antigravity row now takes a fresh presence at each drawing
    // (stateSnapshot), as its card does, so no copy is kept here.
    // Kept for the Switching list, whose Antigravity row says whether its usage is reported
    // from the same presence its card is given (antigravityUsage).
    // trayFacts.antigravity = antigravity;
    // Tools that hold one sign-in for the whole machine. There is nothing to pick
    // between, so these are shown as lines to read rather than things to click.
    const rows = presence.map((t) => ({ name: t.name, who: t.who, signedIn: t.signedIn }));
    if (antigravity.cliInstalled || antigravity.appInstalled || antigravity.signedIn) {
      rows.unshift({
        name: 'Antigravity',
        who: antigravity.who && antigravity.plan ? `${antigravity.who}, ${antigravity.plan}` : (antigravity.who ?? antigravity.plan),
        signedIn: antigravity.signedIn,
      });
      if (antigravity.signedIn) {
        try {
          trayFacts.antigravityQuota = await getAntigravityQuota(false);
        } catch (_) {}
      }
    }
    trayFacts.alsoSignedIn = rows;
    // The menu offers accounts to switch between, and an account for a tool this machine
    // does not have cannot be switched to. Same rule the Accounts page uses, from the
    // same detection, so the two can never disagree about what is here.
    trayFacts.installedProviders = new Set(tools.filter((t) => t.installed).map((t) => t.id));
  } catch (e) {
    console.error('refreshTrayFacts error', e);
  } finally {
    factsInFlight = false;
  }
  refresh();
}

/**
 * Everything the tray knows, gathered once. The menu and the hover text are both built
 * from this, so the two can never end up describing different machines.
 */
function trayInputs() {
  const facts = trayFactsNow();
  // The status sentence for the hover text and the Usage Monitor, from the last health
  // checks and these facts; building it runs nothing (statusNow).
  return { ...facts, status: statusNow(facts) };
}

/** What trayInputs gathers apart from the status sentence, which is built from it. */
function trayFactsNow() {
  const reg = registry();
  const settings = loadSettings();
  const activeIds = {};
  const stranded = [];
  for (const p of Object.values(PROVIDERS)) {
    const active = activeAccount(reg, p.id);
    if (active) activeIds[p.id] = active.id;
    // A folder that is active but registered nowhere leaves every radio unticked, which
    // used to read as "nothing is set" rather than "something is set that I do not know".
    else if (reg.accounts.some((a) => a.provider === p.id) && activeHome(p.id)) stranded.push(p.name);
  }
  const installed = trayFacts.installedProviders;
  return {
    providers: Object.values(PROVIDERS).filter((p) => !installed || installed.has(p.id)),
    accounts: reg.accounts,
    activeIds,
    notes: trayFacts.notes,
    quotas: trayFacts.quotas,
    signedIn: trayFacts.signedIn,
    alsoSignedIn: trayFacts.alsoSignedIn,
    antigravityQuota: trayFacts.antigravityQuota,
    terminals: trayFacts.terminals,
    watchMode: settings.quotaWatch,
    lanes: settings.lanes,
    cooldownSince: settings.cooldownSince,
    cooldowns: settings.cooldowns,
    overrideBlocking: configuredClaudeOverrides().length > 0,
    strandedProviders: stranded,
    update: trayFacts.update,
    // true, false, or null when it could not be read, which the menu says in words.
    startWithWindows: startup.last()?.on ?? null,
    // The status sentence for the hover text and the Usage Monitor, from the last health
    // checks; building it runs nothing (statusNow).
    // status: statusNow(),
  };
}

// One swatch image per color, made once: the menu is rebuilt often and the pixels never
// change. keepSpace stands in a clear image for an account with no color; see colorDotBitmap.
const swatches = new Map();
function swatch(color, keepSpace = false) {
  const key = color || (keepSpace ? 'clear' : null);
  if (!key) return undefined;
  if (!swatches.has(key)) {
    const dot = colorDotBitmap(color, 16, { keepSpace });
    swatches.set(key, dot ? nativeImage.createFromBitmap(dot.buffer, { width: dot.width, height: dot.height }) : undefined);
  }
  return swatches.get(key);
}

/**
 * The tray menu: `core/tray.js` decides what it says, this turns each row into a menu
 * item and attaches what it does.
 */
function buildTrayMenu(inputs = trayInputs()) {
  const rows = trayModel(inputs);
  // A tool's accounts line up only if they all have an icon or none do, so once one of
  // them has a color the rest of that tool's rows keep the space for one.
  const coloredTools = new Set(rows.filter((r) => r.kind === 'account' && r.color).map((r) => r.provider));

  const open = (action) => showWindow(action.slice('open:'.length));
  const items = rows.map((row) => {
    switch (row.kind) {
      case 'separator':
        return { type: 'separator' };
      case 'heading':
      case 'status':
        return { label: row.label, enabled: false };
      case 'account':
        return {
          label: row.label,
          type: 'radio',
          checked: row.checked,
          enabled: row.enabled !== false,
          icon: swatch(row.color, coloredTools.has(row.provider)),
          click: () => switchDefaultTo(row.accountId),
        };
      case 'submenu': {
        const keepSpace = row.items.some((item) => item.color);
        return {
          label: row.label,
          submenu: row.items.map((item) => ({
            label: item.label,
            icon: swatch(item.color, keepSpace),
            click: () => openTerminal(item.bin, item.accountId),
          })),
        };
      }
      case 'watch':
        return {
          label: row.label,
          submenu: [
            ...row.modes.map((m) => ({ label: m.label, type: 'radio', checked: m.checked, click: () => watchMode.fromTray(m.id) })),
            { type: 'separator' },
            { label: row.more.label, click: () => open(row.more.action) },
          ],
        };
      case 'checkbox':
        return {
          label: row.label,
          type: 'checkbox',
          checked: row.checked,
          click: (item) => startWithWindows.fromTray(item.checked),
        };
      default:
        return {
          label: row.label,
          click: row.action === 'quit'
            ? () => { quitting = true; app.quit(); }
            : row.action === 'open:flyout'
              ? () => showFlyout({ focus: true })
              : () => open(row.action),
        };
    }
  });
  return Menu.buildFromTemplate(items);
}

/**
 * Why an account may not be made the default by hand right now, or null. The tray rows
 * and the Accounts page stop offering the switch in this state, but a menu or a card
 * drawn before the lanes or the watch setting changed can still ask, and a switch the
 * watch undoes within minutes is worse than a refusal that says where the choice lives.
 */
function manualSwitchRefusal(account) {
  const settings = loadSettings();
  if (!account || !defaultFollowsLanes(settings, account.provider)) return null;
  // return followsLanesNote(PROVIDERS[account.provider]?.name ?? account.provider, ranksByReset(settings, account.provider, registry().accounts), Boolean(PROVIDERS[account.provider]?.quota));
  return followsLanesNote(PROVIDERS[account.provider]?.name ?? account.provider, ranksByReset(settings, account.provider, registry().accounts), usageReporting(account.provider).reported);
}

/**
 * A tray click must never take the app down, so a failure is shown rather than thrown.
 *
 * The registry is read here rather than trusted from when the menu was built: it may have
 * been rebuilt, or changed from the CLI, in between. And Electron moves the tick when the
 * item is clicked, before this runs, so a failure has to put the menu back or it is left
 * asserting a default that was never set.
 */
function switchDefaultTo(accountId) {
  try {
    const reg = registry();
    const refusal = manualSwitchRefusal(reg.accounts.find((a) => a.id === accountId));
    if (refusal) throw new Error(refusal);
    setActive(reg, accountId);
    refresh();
    runQuotaWatch();
  } catch (e) {
    refresh();
    dialog.showErrorBox('Switch failed', String(e.message || e));
  }
}

function openTerminal(bin, accountId) {
  openTerminalOn(bin, accountId).catch((e) => {
    dialog.showErrorBox('Could not open a terminal', String(e.message || e));
  });
}

let factsSignature = null;
let factsInFlight = false;

/** Which accounts exist, cheaply, so a change to them can be noticed. */
function accountSignature() {
  // The label and color are in it because the tray's terminal list shows both, so a
  // rename or a new color has to rebuild that list as surely as an added account does.
  return registry().accounts.map((a) => `${a.id}:${a.home}:${a.label}:${a.color ?? ''}`).sort().join('|');
}

/**
 * The tray icon picture by file name, falling back to the plain icon when the one asked for
 * is missing: a copy whose icons were drawn before the amber dot existed still has a tray
 * icon, only without the dot, until `npm run icons` is run again.
 */
function trayIconImage(file) {
  const image = nativeImage.createFromPath(path.join(here, '..', 'assets', file));
  if (!image.isEmpty()) return image;
  if (file !== 'tray.png') {
    const fallback = nativeImage.createFromPath(path.join(here, '..', 'assets', 'tray.png'));
    if (!fallback.isEmpty()) return fallback;
  }
  return nativeImage.createFromBuffer(encodePng(32, drawIcon(32, { attention: file === 'tray-attention.png' })));
}

/** The plain icon, or the one with the amber dot while something needs the person. */
let trayIconShown = null;
function setTrayIcon(status) {
  const file = trayIconFile(status);
  if (!tray || file === trayIconShown) return;
  trayIconShown = file;
  tray.setImage(trayIconImage(file));
}

let refreshTrayTimer = null;
function refreshTray() {
  if (tray) {
    if (refreshTrayTimer) clearTimeout(refreshTrayTimer);
    refreshTrayTimer = setTimeout(() => {
      refreshTrayTimer = null;
      if (!tray) return;
      const inputs = trayInputs();
      tray.setContextMenu(buildTrayMenu(inputs));
      setTrayIcon(inputs.status);
      // The window's sentence and Health dot are handed this same answer, and the Usage
      // Monitor redraws from it below, so every screen shows what the tray shows; noting it
      // keeps the next comparison (status.changed) honest about what is on screen.
      if (win && !win.isDestroyed()) win.webContents.send('sb:statusChanged', inputs.status);
      attention.drawn(inputs.status);
      const flyoutOpen = Boolean(flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isVisible());
      tray.setToolTip(loadSettings().trayHoverFlyout || flyoutOpen ? '' : trayTooltip(inputs));
      if (flyoutOpen) {
        flyoutWin.webContents.send('sb:refresh');
      }
    }, 40);
  }
}

function refresh() {
  // Something changed, so a drawing of the window already being worked out describes the time
  // before it; the next ask starts a new one (sb:state).
  // stateInFlight = null;
  stateDrawings.drop();
  refreshTray();
  if (win && !win.isDestroyed()) win.webContents.send('sb:refresh');
  if (flyoutWin && !flyoutWin.isDestroyed()) flyoutWin.webContents.send('sb:refresh');
  // The terminal list and the sign-in lines are built from the accounts, so an account
  // added or removed anywhere in the app leaves them wrong. Noticing here covers every
  // path without each one having to remember. refreshTrayFacts ends by calling back into
  // refresh, and by then the signature matches, so this does not loop.
  if (!factsInFlight && accountSignature() !== factsSignature) refreshTrayFacts();
  // An account added, removed or renamed changes the checks (their titles carry the names).
  attention.noticeAccounts(accountSignature());
}

// "When an account runs out", from the tray menu, the window or a change on disk
// (core/app-actions.js, watchModeActions).
const watchMode = watchModeActions({ write: writeWatchMode, read: readWatchMode, changed: () => everydayChanged(), runWatch: () => runQuotaWatch(), refresh: () => refresh(), showError: (title, text) => dialog.showErrorBox(title, text) });

/**
 * Whether Switchboard starts with Windows, as Windows last answered (core/startup.js,
 * startupReader). The tray menu is built synchronously, so it is built from the last
 * reading, and that reading is renewed when it is about to be looked at: when the pointer
 * reaches the tray icon (before the menu can be opened), when the window is shown or
 * brought forward, when Accounts is drawn with the Getting started panel, when Settings,
 * General opens, and on the five-minute pass. A change found redraws every screen.
 */
const startup = startupReader({ onChange: () => everydayChanged() });
// How old a reading may be and still be used. Reads start reg.exe, so events that fire in
// bursts (pointer over the icon, focus) share one, and the Accounts page, which is drawn
// again on many changes, reads at most twice a minute.
const STARTUP_EVENT_MAX_AGE_MS = 3000;
const STARTUP_PAGE_MAX_AGE_MS = 30 * 1000;
// What a screen is given before the first reading (or when it failed): unknown, not off.
const STARTUP_UNREAD = { supported: process.platform === 'win32', on: null, disabledByWindows: false };

/** The program the start-up entry starts: the app, or Electron with this checkout. */
function startupTarget() {
  return startupTargetFor({ packaged: app.isPackaged, exePath: process.execPath, appPath: () => app.getAppPath() });
}

// "Start with Windows", from the tray menu or the window, written by core
// (core/app-actions.js, startWithWindowsActions).
const startWithWindows = startWithWindowsActions({ write: writeStartupEntry, read: () => readStartupEntry(), reader: startup, target: startupTarget, changed: () => everydayChanged(), showError: (title, text) => dialog.showErrorBox(title, text) });

/** One of the two everyday settings changed: every screen that shows them is redrawn (core/app-actions.js). */
function everydayChanged() {
  tellEverydayChanged({ refresh, send: (channel) => { if (win && !win.isDestroyed()) win.webContents.send(channel); } });
}

let pinNotified = false;
// What the Codex sign-in warnings have shown, kept here only while the settings file cannot be written.
let codexNoticedThisRun = null;
// What the watch has already said (an unchanged suggestion, "no account has room", a
// threshold alert) is kept on disk, one record for the desktop and one for the hooks,
// the second shared with `switchboard watch`. See loadAlertMemory and freshNotices.

function configuredClaudeOverrides() {
  return configuredClaudeCredentialOverrides({
    user: readUserEnv,
    machine: readMachineEnv,
    processEnv: process.env,
  });
}

/**
 * The quota watch. Reads every registered Claude account's usage, and when the
 * ACTIVE one is spent, suggests (or performs) a switch of the machine default for
 * new processes. Running processes are never touched; unknown quota is never acted on.
 */
// One pass of the watch at a time: a switch from the tray asks for one while the timer's may
// still be working, and two side by side read every account twice and could both act on the
// same reading. A pass asked for meanwhile runs once after it (oneRunAtATime, fresh).
const quotaWatchRuns = oneRunAtATime(runQuotaWatchOnce);
function runQuotaWatch() {
  return quotaWatchRuns.fresh();
}

async function runQuotaWatchOnce() {
  try {
    // Which account new terminals use is read from the registry listing, which answers from its
    // last reading whatever its age; a pass after a quiet spell takes one at most 15 seconds
    // old first (waiting on nothing), so it never judges from an account switched since.
    await readEnvironmentHives({ freshFor: READING_KEPT_MS }).catch(() => {});
    const settings = loadSettings();

    // Lane tokens are checked on every tray pass, BEFORE the quota-watch mode gate:
    // 'off' is the shipped default, and a machine that never turns the watch on still
    // deserves to learn its token was revoked. Without this, dry-run would keep
    // handing a dead token to automation, which then auth-fails instead of reverting
    // to folder mode. Same merge discipline as the CLI watch: the pass's snapshot is
    // folded into freshly loaded settings one checked lane at a time, so a mint,
    // removal or dead-mark that landed mid-pass wins. Costs nothing for a machine
    // with no tokens stored; with one, the freshness window keeps this to about one
    // small Claude run per token per hour rather than one per pass.
    const tokenCheck = await validateLaneTokens(settings, { now: Date.now(), maxAgeMs: 60 * 60 * 1000 });
    if (tokenCheck.changed) {
      const before = loadSettings();
      const merged = mergeLaneTokenResults(before, tokenCheck);
      saveSettings(merged);
      // A death is actionable the way every other watch decision is, so it gets the
      // same active notification, not just a Health-tab entry someone has to open.
      // Decided from the MERGED truth, not this pass's raw outcomes: a re-mint that
      // landed mid-pass wins the merge, and its death notice would be false; and a
      // death another overlapping pass already saved was already announced. Lane and
      // label only; the value itself never appears. The tray is only rebuilt on a
      // death, since a mere checkedAt stamp changes nothing visible.
      const deaths = tokenCheck.results.filter((r) => r.outcome === 'dead'
        && merged.laneTokens?.[r.laneId]?.dead
        && !before.laneTokens?.[r.laneId]?.dead);
      if (deaths.length) refresh();
      for (const r of deaths) {
        const accountId = merged.laneTokens?.[r.laneId]?.accountId;
        const label = registry().accounts.find((a) => a.id === accountId)?.label ?? r.laneId;
        new Notification({
          title: 'Switchboard: an account needs approval again',
          body: `The approval (setup token) for ${label} was cancelled or has expired. Until it is approved again it cannot be lent, and switchboard run on this computer uses the account's own sign-in. Click here to open the health checks, then click Approve again (or run: switchboard lane-token ${r.laneId}).`,
        }).on('click', () => showWindow('health')).show();
      }
    }

    // A Codex sign-in on this computer ends 30 days after it was made, and the copies lent to
    // other machines end with it, so it is said a few days ahead, and again if it runs out or
    // OpenAI refuses to renew it. Each warning once per sign-in (core/sign-in-lend.js). Only
    // files are read here; the renewal itself is the two-hourly Codex round's.
    // A settings file that cannot be written keeps what was shown in memory for this run, so
    // the notice is neither lost nor repeated every pass.
    try {
      const codexReg = registry();
      const codexWarnings = codexSignInWarnings({ registry: codexReg, settings: loadSettings() });
      const latest = loadSettings();
      const before = codexNoticedThisRun ?? latest.codexSignInNoticed ?? {};
      const { show, memory } = freshCodexSignInWarnings(codexWarnings, before, codexReg.accounts.map((a) => a.id));
      if (JSON.stringify(memory) !== JSON.stringify(latest.codexSignInNoticed ?? {})) {
        codexNoticedThisRun = saveSettingsOrSay({ ...latest, codexSignInNoticed: memory }, 'which Codex sign-in warnings were shown') ? null : memory;
      }
      for (const w of show) new Notification({ title: w.title, body: w.text }).show();
    } catch { /* a warning that cannot be worked out is tried again next pass */ }

    // Antigravity's CLI no longer updates itself while Switchboard is running, because
    // doing so put a command window on screen several times an hour (core/agy-updates.js
    // explains the measurement). Switchboard does that job here instead, at most once a
    // day, quietly. Settings are re-read before the write for the same reason the lane
    // token merge above re-reads them: another pass may have saved in the meantime.
    try {
      const agyBin = await toolExecutable('antigravity');
      const agyState = await maybeUpdateAgy({ bin: agyBin, state: settings.agyUpdate });
      if (agyState) saveSettings({ ...loadSettings(), agyUpdate: agyState });
    } catch { /* an update that cannot run is not worth failing a watch pass over */ }

    const reg = registry();

    // The hover is useful even when automatic switching is off, but it must not create
    // background vendor traffic of its own. Read every sign-in so a stale warning cannot
    // survive a newer Accounts-page check. Reuse only in-memory or shared readings for
    // every account unless the enabled watch already needs a live quota check.
    const snapshots = {};
    const loginStates = {};
    const activeIds = Object.fromEntries(Object.keys(PROVIDERS).map((id) => [id, activeAccount(reg, id)?.id ?? null]));
    const liveQuotaAccountIds = new Set();
    const flyoutOpen = Boolean(flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isVisible());
    if (settings.quotaWatch !== 'off' || settings.notifyWebhookUrl || settings.notifyCommand || settings.flyoutPinned || flyoutOpen) {
      const watchProviders = new Set(['claude']);
      if (settings.flyoutPinned || flyoutOpen) {
        Object.keys(PROVIDERS).forEach((pid) => { if (PROVIDERS[pid]?.quota) watchProviders.add(pid); });
      }
      settings.lanes.forEach((lane) => watchProviders.add(lane.harness));
      for (const account of reg.accounts) {
        if (watchProviders.has(account.provider)) liveQuotaAccountIds.add(account.id);
      }
    }

    await Promise.all(reg.accounts.map(async (a) => {
      const reads = [cachedLoginState(a)];
      if (PROVIDERS[a.provider]?.quota) {
        if (liveQuotaAccountIds.has(a.id)) reads.push(cachedQuota(a));
        else reads.push(Promise.resolve(cachedQuotaIfPresent(a)));
      }
      const [, snapshot] = await Promise.all(reads);
      // The Accounts page may have forced a newer verification while quota was in
      // flight. Re-read the cheap cache so an older result cannot win that race and
      // put "signed out" back into the tray after the page just cleared it.
      loginStates[a.id] = await cachedLoginState(a);
      if (snapshot) snapshots[a.id] = snapshot;
    }));

    // The tray has just read sign-in and usage for these accounts; the menu and hover
    // say what they mean without doing asynchronous work of their own.
    const notes = {};
    for (const a of reg.accounts) {
      const login = loginStates[a.id];
      const snapshot = snapshots[a.id];
      if (login?.signedIn === false || snapshot) {
        const note = accountNote(login, snapshot);
        if (note) notes[a.id] = note;
      }
    }
    trayFacts.notes = notes;
    trayFacts.quotas = snapshots;
    trayFacts.signedIn = Object.fromEntries(reg.accounts.map((a) => [a.id, loginStates[a.id]?.signedIn ?? null]));
    attention.noticeSignIns(trayFacts.signedIn);
    if (trayFacts.alsoSignedIn.some((t) => t.name === 'Antigravity' && t.signedIn)) {
      try {
        trayFacts.antigravityQuota = await getAntigravityQuota(false);
      } catch (_) {}
    }
    refreshTray();

    // Judged twice, once per audience: the desktop and the hooks each hear an alert once,
    // and a terminal watch that already told the hooks does not silence the desktop.
    // See loadAlertMemory.
    const told = loadAlertMemory();
    const thresholdCheck = (memory) => checkThresholds({
      accounts: reg.accounts,
      snapshots,
      thresholds: settings.thresholds,
      memory,
      now: Date.now(),
    });
    const forDesk = thresholdCheck(told.tray.thresholds);
    const forHooks = thresholdCheck(told.hooks.thresholds);
    saveAlertMemory('tray', { ...told.tray, thresholds: forDesk.memory });
    saveAlertMemory('hooks', { ...told.hooks, thresholds: forHooks.memory });

    for (const ev of forDesk.events) {
      new Notification({ title: 'Switchboard usage alert', body: formatNotificationText(ev) }).show();
    }
    for (const ev of forHooks.events) {
      dispatchNotification(settings, buildNotificationPayload(ev));
    }

    if (settings.quotaWatch === 'off') return;

    const pinPresent = configuredClaudeOverrides().length > 0;

    // The decision itself is in core, so `switchboard watch` on a machine with no
    // desktop takes exactly the same one. Only the rendering below is the app's.
    const switchDecisions = planDefaultSwitches({
      settings,
      registry: reg,
      snapshots,
      loginStates,
      pinPresent,
      now: Date.now(),
    });

    const toldNow = loadAlertMemory();
    const { notices, memory } = freshNotices(switchDecisions, toldNow.tray.notices, activeIds);
    const { notices: hookNotices, memory: hookMemory } = freshNotices(switchDecisions, toldNow.hooks.notices, activeIds);
    saveAlertMemory('tray', { ...toldNow.tray, notices: memory });
    saveAlertMemory('hooks', { ...toldNow.hooks, notices: hookMemory });

    // "No account has room" goes to the hooks once for each time it happens, whether or
    // not the desktop already showed it.
    for (const decision of switchDecisions) {
      if (decision.kind === 'exhausted' && hookNotices.includes(decision)) {
        dispatchNotification(settings, buildNotificationPayload({ kind: 'exhausted', event: 'quota_exhausted', provider: decision.provider, resetsAt: decision.resetsAt }));
      }
    }

    for (const decision of switchDecisions) {
      if ((decision.kind === 'exhausted' || decision.kind === 'suggest') && !notices.includes(decision)) continue;
      if (decision.kind === 'pin-blocked') {
        if (!pinNotified) {
          pinNotified = true;
          new Notification({ title: 'Switchboard', body: `The ${toolName(decision.provider)} account new terminals use ${decision.spent ? 'has reached its usage limit' : 'is nearly at its usage limit'}, but a sign-in setting for the whole computer makes switching unreliable. Click to open the health checks.` })
            .on('click', () => showWindow('health')).show();
        }
        continue;
      }
      if (decision.kind === 'exhausted') {
        const when = decision.resetsAt ? ` Earliest reset: ${new Date(decision.resetsAt).toLocaleString()}.` : '';
        new Notification({ title: 'Switchboard', body: `No signed-in ${toolName(decision.provider)} account with a usage reading has room.${when}` }).show();
        continue;
      }
      if (decision.kind === 'switch') {
        const target = reg.accounts.find((a) => a.id === decision.to);
        const login = target ? await cachedLoginState(target, true) : null;
        if (login?.signedIn !== true) {
          new Notification({ title: 'Switchboard did not switch', body: `The suggested ${toolName(decision.provider)} account is no longer signed in.` }).show();
          continue;
        }
        setActive(reg, decision.to);
        // Re-read at the save point: this pass's settings snapshot predates a network
        // window (quota and login fetches above), and saving it back wholesale would
        // silently revert a lane-token mint, removal, or dead-mark that landed in the
        // meantime. The pass writes only the one field it owns.
        saveSettings({ ...loadSettings(), lastAutoSwitchAt: Date.now() });
        refresh();
        new Notification({ title: 'Switchboard switched new terminals', body: `${decision.reason}. New terminals and apps now use it; anything already open keeps its account.` }).show();
        dispatchNotification(settings, buildNotificationPayload({ kind: 'switch', event: 'default_switched', provider: decision.provider, to: decision.to, reason: decision.reason }));
        continue;
      }
      if (decision.kind === 'suggest') {
        const target = reg.accounts.find((a) => a.id === decision.to);
        new Notification({ title: 'Switchboard', body: `${decision.reason}. Click to switch new terminals to ${target?.label}.` })
          .on('click', async () => {
            const fresh = registry();
            const freshTarget = fresh.accounts.find((a) => a.id === decision.to);
            const login = freshTarget ? await cachedLoginState(freshTarget, true) : null;
            if (login?.signedIn !== true) {
              new Notification({ title: 'Switchboard did not switch', body: `That ${toolName(decision.provider)} account is no longer signed in.` }).show();
              return;
            }
            setActive(fresh, decision.to);
            const s = loadSettings();
            s.lastAutoSwitchAt = Date.now();
            saveSettings(s);
            refresh();
          })
          .show();
      }
    }

  } catch (err) {
    /* the watch must never take the app down; it tries again next tick */
    console.error('runQuotaWatch error', err);
  }
}

app.whenReady().then(async () => {
  // Every variable the tray and the windows read (which account new terminals use, the Claude
  // Code sign-in variables, the persisted PATH) is answered from one registry listing that
  // does not block, renewed in the background, instead of a `reg` waited for per value; a
  // listing that changed redraws every screen (core/env.js, answerFromListings). The first
  // listing is taken here, before anything reads.
  // answerFromListings({ onChange: () => refresh() });
  // A changed listing can be a sign-in variable or a PATH folder set outside Switchboard, so the
  // tool lookup is dropped and the checks run again soon, not only the screens redrawn; else the
  // tray menu would warn while the sentence and the dot still said nothing needs you.
  answerFromListings({ onChange: () => { forgetInstalledTools(); refresh(); attention.recheckSoon(); } });
  await readEnvironmentHives().catch(() => {});

  // Read before anything below registers an account: whether this computer used
  // Switchboard before decides whether this start counts as the first (wasSetUpBefore).
  const startSettings = loadSettings();
  const setUpBefore = wasSetUpBefore({ accountCount: registry().accounts.length, windowBounds: startSettings.windowBounds });

  // First run: register vendor folders that already exist, generically labeled. Only for
  // tools this machine actually has: registering a folder for a missing tool produced an
  // account nobody asked for, which then outlived the tool and kept an empty section and
  // a dead tray row alive. Detection is cheap here (no tool is asked its version).
  const reg = registry();
  const installedIds = new Set((await detectInstalled()).filter((t) => t.installed).map((t) => t.id));
  const found = detectDefaults(reg, undefined, { isInstalled: (id) => installedIds.has(id) });
  if (found.length) {
    // for (const f of found) addAccount(reg, f);
    // A new install offers each found sign-in a name instead of "Default" (core/account-cards.js).
    for (const id of registerFoundAccounts(reg, found, { newInstall: !setUpBefore }).offerNames) nameOffers.add(id);
    saveRegistry(reg);
  }

  // An entry written before the start-up marker existed gets it now, written from this
  // program's own path, and the start that finds one stays quiet: Windows may have made it
  // (windowAtStart).
  // A computer set up before the Getting started panel existed starts with it hidden. The
  // marks are saved before the tray exists, so a settings file that cannot be written must
  // cost only the marks (saveSettingsOrSay), never the tray.
  const atStart = await judgeStart({ startSettings, setUpBefore, repair: () => repairStartupEntry({ target: startupTarget() }), reader: startup, argv: process.argv, takeInstallerMarker: () => takeInstallerMarkerFile({ packaged: app.isPackaged, exePath: process.execPath }), load: loadSettings, save: saveSettingsOrSay });
  watchMode.start();

  // const trayIcon = nativeImage.createFromPath(path.join(here, '..', 'assets', 'tray.png'));
  const startupTray = trayInputs();
  trayIconShown = trayIconFile(startupTray.status);
  tray = new Tray(trayIconImage(trayIconShown));
  attention.drawn(startupTray.status);
  tray.setContextMenu(buildTrayMenu(startupTray));
  tray.setToolTip(loadSettings().trayHoverFlyout ? '' : trayTooltip(startupTray));
  // Option C: left-click toggles the read-only Quota Flyout; double-click opens the main
  // Switchboard window; optional 600ms dwell hover opens the flyout when enabled in Settings.
  tray.on('click', () => {
    if (trayHoverTimer) { clearTimeout(trayHoverTimer); trayHoverTimer = null; }
    toggleFlyout();
  });
  tray.on('double-click', () => {
    if (trayHoverTimer) { clearTimeout(trayHoverTimer); trayHoverTimer = null; }
    hideFlyout();
    showWindow();
  });
  tray.on('mouse-enter', () => {
    if (!loadSettings().trayHoverFlyout) return;
    if (tray) tray.setToolTip('');
    if (trayHoverTimer) clearTimeout(trayHoverTimer);
    trayHoverTimer = setTimeout(() => {
      trayHoverTimer = null;
      showFlyout({ focus: false });
    }, 600);
  });
  tray.on('mouse-leave', () => {
    if (trayHoverTimer) { clearTimeout(trayHoverTimer); trayHoverTimer = null; }
  });
  // The menu's Start with Windows tick is read again when the pointer reaches the icon, so
  // a change made from the command line or in Windows' own Startup apps page is in the
  // menu by the time it opens. A right-click (a keyboard or touch opening) reads too, for
  // the next time.
  tray.on('mouse-enter', () => { startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }); });
  tray.on('right-click', () => { startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }); });

  applyThemeSetting(loadSettings().theme);
  nativeTheme.on('updated', () => {
    broadcastTheme();
  });

  createWindow();
  if (atStart.open) showWindow();
  if (loadSettings().flyoutPinned) {
    showFlyout({ focus: false });
  }

  if (loadSettings().gateway?.enabled) {
    // gatewayServer.start().catch((err) => {
    //   console.error('gateway startup error', err);
    // });
    // The tray was drawn before lending started, so until it has, the sentence says lending
    // is off; once the start has finished (or failed) the checks run again and every screen
    // is redrawn from the new answer.
    gatewayServer.start().catch((err) => {
      console.error('gateway startup error', err);
    }).finally(() => { attention.recheckSoon(); });
    // The wrapper inside each WSL distro follows this version of the app; a copy that
    // already matches is left alone, and so is a symlink (a developer's link into a checkout).
    if (process.platform === 'win32') {
      syncWslLeaseWrapper({ leaseScriptPath: path.join(here, '..', 'bin', 'switchboard-lease') }).catch(() => {});
    }
    // A T3 environment on another machine (or a distro) set up by an older Switchboard gets
    // this version's wrapper files the same way, in the background. Only one whose wrapper
    // is out of date is touched, and only its wrapper files: no key is issued (a revoked
    // one stays revoked) and T3's settings there are not written. A machine that is off or
    // would ask for a password (ssh runs with BatchMode) keeps its last record; Health shows
    // the failed attempt beside it. This machine's own T3 is also refreshed when its wrapper
    // folders hold anything Switchboard does not write, which is moved out: T3 starts a real
    // Claude it finds there in the wrapper's place, on this machine's own sign-in.
    refreshStaleT3Environments().catch(() => {});
  }
  // Codex sign-ins lent to other machines (core/sign-in-lend.js): this computer alone renews
  // them, well before they run out, and sends each machine its new copy. A round with nothing
  // lent does nothing; otherwise it costs a request to OpenAI only when a renewal is due, and
  // one ssh or wsl call per machine. One at a time with a setup, which also writes there.
  const codexRound = () => { withT3Lock(() => runCodexLendRound()).catch(() => {}); };
  setTimeout(codexRound, 3 * 60 * 1000);
  setInterval(codexRound, 2 * 60 * 60 * 1000);
  // settingsWatcher = createSettingsWatcher({ file: settingsFile(), onChange: () => { applyGatewaySettings(); watchMode.noticeFileChange(); } });
  // A key made or cancelled, a T3 Code environment, the switching list or lending changed in
  // the file (from the window or `switchboard` in a terminal) runs the checks again; the first
  // reading is only remembered.
  attention.noticeSettings(loadSettings());
  // settingsWatcher = createSettingsWatcher({ file: settingsFile(), onChange: () => { applyGatewaySettings(); watchMode.noticeFileChange(); attention.noticeSettings(loadSettings()); } });
  // A change from another process (the command line) is not one of this process's writes, so the
  // window's shared drawing is dropped here too.
  settingsWatcher = createSettingsWatcher({ file: settingsFile(), onChange: () => { stateDrawings.drop(); applyGatewaySettings(); watchMode.noticeFileChange(); attention.noticeSettings(loadSettings()); } });

  // Rules from one source: build every tool's instruction file now, again the moment a
  // source file is saved, and on a slow timer in case a folder cannot be watched. Files
  // already in step are not rewritten, so the timer costs a few small reads.
  // Skills kept in the shared AI folder follow the same pattern (core/skills-sync.js).
  startRulesSync([...installedIds]);
  runSkillsSync([...installedIds]);
  setInterval(async () => {
    // Asked fresh each time, so a tool installed since startup is included.
    const ids = await installedCustomizationToolIds().catch(() => [...installedIds]);
    runRulesSync(ids);
    runSkillsSync(ids);
  }, 10 * 60 * 1000);

  refreshTrayFacts();

  // Quota watch: first pass shortly after startup, then every five minutes. Each pass
  // ends by refreshing the menu, which is what keeps the account notes current.
  // setTimeout(runQuotaWatch, 20 * 1000);
  // setInterval(runQuotaWatch, 5 * 60 * 1000);
  // The amber dot on the tray icon and the status sentence follow the health checks, which
  // otherwise run only when the window asks. So the tray takes an answer at most five
  // minutes old: shortly after start-up, then on the quota watch's timer. An answer the
  // window caused within the last minute is reused rather than run again.
  // // const checksForTray = () => { doctorRuns.recent(DOCTOR_REUSE_MS).catch(() => {}); };
  // const checksForTray = () => { attention.recent(DOCTOR_REUSE_MS).catch(() => {}); };
  // setTimeout(checksForTray, 25 * 1000);
  // setInterval(checksForTray, 5 * 60 * 1000);
  // The same pass reads Start with Windows again, as the tray did before it moved into the
  // window, so the tick is never more than five minutes behind a change made elsewhere.
  // setInterval(() => { startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }); }, 5 * 60 * 1000);
  // The three as one pass, one step after another and never two passes at once
  // (core/attention.js, passOneAtATime): the two timers fired at the same moment, so the
  // checks started the same sign-in, usage and tool lookups beside the watch instead of
  // finding them made. An answer the window caused within the last minute is reused.
  const trayPass = passOneAtATime([
    () => runQuotaWatch(),
    () => attention.recent(DOCTOR_REUSE_MS),
    () => startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }),
  ]);
  setTimeout(trayPass, 20 * 1000);
  setInterval(trayPass, TRAY_PASS_MS);

  // Update check: shortly after startup, then twice a day. Renderer shows the button.
  const updateCheck = async () => {
    try {
      const r = await checkAppUpdate({ repo: effectiveUpdateRepo(), currentVersion: app.getVersion() });
      trayFacts.update = r.available ? r.tag : null;
      refresh();
      if (r.available) win?.webContents.send('sb:updateAvailable', { tag: r.tag, assetUrl: r.assetUrl ?? null });
    } catch { /* checked again next interval */ }
  };
  setTimeout(updateCheck, 30 * 1000);
  setInterval(updateCheck, 12 * 60 * 60 * 1000);
});

app.on('window-all-closed', () => { /* stay in the tray */ });
app.on('before-quit', () => { quitting = true; settingsWatcher?.close(); rulesWatcher?.close(); skillsWatcher?.close(); gatewayServer.stop().catch(() => {}); });

let skillsWatcher = null;
let skillsWatched = null;
let lastSkillsSync = null;

function runSkillsSync(installedToolIds) {
  // The shared folder can be changed in Settings or from a terminal, and its skills
  // folder can appear after startup; watch whichever folder is current now.
  const dir = activeSharedSkillsFolder(loadSettings());
  if (dir !== skillsWatched) {
    skillsWatcher?.close();
    skillsWatched = dir;
    skillsWatcher = dir ? createSkillsWatcher({ dir, onChange: () => runSkillsSync(installedToolIds) }) : null;
  }
  try {
    lastSkillsSync = { at: new Date().toISOString(), ...syncSkills({ installedToolIds }) };
  } catch (e) {
    // Kept for the Customizations tab rather than thrown out of a timer or a watcher.
    lastSkillsSync = { at: new Date().toISOString(), error: e.message, skills: [], targets: [] };
  }
  // The status answer's skills part is taken from this sync rather than worked out again
  // by a dry run on the next status run (sharedNeeds).
  sharedNeeds.set('skills', skillsKey(installedToolIds), skillsNeeds(stateAfterSync(lastSkillsSync)));
  // A sync that wrote or failed something changes whether skills are out of step, which
  // the status sentence counts; one that found every copy in step changes nothing.
  attention.notice('skills-sync', syncOutcome(lastSkillsSync));
  return lastSkillsSync;
}

let rulesWatcher = null;
let rulesWatched = '';
let lastRulesSync = null;

function runRulesSync(installedToolIds) {
  // The list can also be changed from a terminal (`switchboard rules sources`), which
  // this process never hears about; notice it here and watch the new files instead.
  if (JSON.stringify(loadRulesSources()) !== rulesWatched) watchRuleSources(installedToolIds);
  try {
    lastRulesSync = { at: new Date().toISOString(), ...syncRules({ installedToolIds }) };
  } catch (e) {
    // A missing source refuses the whole sync (see core/rules-sync.js); keep the reason
    // for the Customizations tab rather than throwing out of a timer.
    lastRulesSync = { at: new Date().toISOString(), error: e.message, sources: loadRulesSources(), targets: [] };
  }
  sharedNeeds.set('rules', rulesKey(installedToolIds), rulesNeeds(stateAfterSync(lastRulesSync)));
  attention.notice('rules-sync', syncOutcome(lastRulesSync));
  return lastRulesSync;
}

/**
 * The MCP, rules and skills parts of the status answer, kept between runs with what each was
 * worked out from (core/attention.js keptAnswers), so a status run does no file work of its
 * own on the main process unless something they read has changed. The rules and skills
 * parts are set by every sync (the watched one, the ten-minute one, Sync now) from what it
 * just did, and by Add-ons when it reads the same state; they are worked out again only for
 * another shared AI folder, rules list or set of tools. The MCP part is kept with a
 * fingerprint of the files it reads (mcpFilesStamp, read without blocking) and read again
 * only when one of them changed, each file once (core/mcp.js readsOnce).
 */
const sharedNeeds = keptAnswers();
const sortedIds = (ids) => [...(ids ?? [])].sort();
function rulesKey(installedToolIds) {
  return JSON.stringify([loadSettings().sharedAiFolder ?? null, sortedIds(installedToolIds), loadRulesSources()]);
}
function skillsKey(installedToolIds) {
  return JSON.stringify([loadSettings().sharedAiFolder ?? null, sortedIds(installedToolIds)]);
}
async function mcpKey(clients) {
  const usable = clients.filter((c) => c.available).map((c) => c.id);
  return JSON.stringify([usable, await mcpFilesStamp(usable)]);
}

/** What a rules or skills sync did, file by file, to compare with the one before. */
function syncOutcome(result) {
  return JSON.stringify([result?.error ?? null, (result?.targets ?? []).map((t) => [t.file ?? t.path ?? null, t.action ?? null])]);
}

function watchRuleSources(installedToolIds) {
  const sources = loadRulesSources();
  rulesWatched = JSON.stringify(sources);
  rulesWatcher?.close();
  rulesWatcher = createRulesWatcher({ sources, onChange: () => runRulesSync(installedToolIds) });
}

/** (Re)start watching the current source list, then sync once. */
function startRulesSync(installedToolIds) {
  watchRuleSources(installedToolIds);
  return runRulesSync(installedToolIds);
}

// ---- IPC: the renderer only ever talks to the core through these. ----

ipcMain.handle('sb:getTheme', () => currentThemeInfo());

ipcMain.handle('sb:setTheme', (_e, mode) => {
  const valid = THEME_MODES.includes(mode) ? mode : 'system';
  const s = loadSettings();
  s.theme = valid;
  saveSettings(s);
  const info = applyThemeSetting(valid);
  broadcastTheme();
  return { ok: true, ...info };
});

ipcMain.handle('sb:cycleTheme', () => {
  const s = loadSettings();
  const { nextTheme } = currentThemeInfo(s.theme);
  s.theme = nextTheme;
  saveSettings(s);
  const info = applyThemeSetting(nextTheme);
  broadcastTheme();
  return { ok: true, ...info };
});

function localAccountPerson(account, login) {
  let email = login?.email ?? null;
  let plan = login?.plan ?? null;
  if ((!email || !plan) && account?.provider === 'claude' && account?.home) {
    try {
      const claudeJson = JSON.parse(fs.readFileSync(path.join(account.home, '.claude.json'), 'utf8'));
      const oauthAcct = claudeJson?.oauthAccount;
      if (!email && typeof oauthAcct?.emailAddress === 'string' && oauthAcct.emailAddress) {
        email = oauthAcct.emailAddress;
      }
    } catch { /* ignore */ }
    try {
      const creds = JSON.parse(fs.readFileSync(path.join(account.home, '.credentials.json'), 'utf8'));
      const subType = creds?.claudeAiOauth?.subscriptionType;
      if (!plan && typeof subType === 'string' && subType) {
        plan = claudePlanName(subType, readClaudeRateLimitTier(account.home));
      }
    } catch { /* ignore */ }
  }
  return [email, plan ? `${plan} plan` : null].filter(Boolean).join(' \u00b7 ') || null;
}

ipcMain.handle('sb:trayFlyoutState', () => {
  const inputs = trayInputs();
  const quotas = { ...inputs.quotas };
  const signedIn = { ...inputs.signedIn };
  const notes = { ...inputs.notes };
  const accounts = inputs.accounts.map((a) => {
    if (!quotas[a.id] && PROVIDERS[a.provider]?.quota) {
      const q = cachedQuotaIfPresent(a);
      if (q) quotas[a.id] = q;
    }
    const authEntry = authCache.get(a.id);
    const cachedAuth = authEntry?.result ?? null;
    if (!cachedAuth && !authEntry?.pending && a.provider === 'claude') {
      cachedLoginState(a).then(() => {
        if (flyoutWin && !flyoutWin.isDestroyed()) {
          flyoutWin.webContents.send('sb:refresh');
        }
      }).catch(() => {});
    }
    const login = cachedAuth ?? accountLoginState(a);
    if (signedIn[a.id] == null) {
      if (login?.signedIn != null) signedIn[a.id] = login.signedIn;
      if (!notes[a.id] && (login?.signedIn === false || quotas[a.id])) {
        const n = accountNote(login, quotas[a.id]);
        if (n) notes[a.id] = n;
      }
    }
    const person = localAccountPerson(a, login);
    return { ...a, person };
  });
  const s = loadSettings();
  const themeInfo = currentThemeInfo(s.theme);
  const isMaximized = Boolean(flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isMaximized());
  const savedBounds = restorableFlyoutBounds();
  return {
    ...trayFlyoutModel({ ...inputs, accounts, quotas, signedIn, notes, thresholds: s.thresholds }),
    pinned: Boolean(s.flyoutPinned),
    maximized: isMaximized,
    userMoved: Boolean(savedBounds.userMoved),
    userSized: Boolean(savedBounds.userSized),
    theme: themeInfo.theme,
    effectiveTheme: themeInfo.effectiveTheme,
    themeTitle: themeInfo.title,
  };
});

ipcMain.handle('sb:flyoutResize', (_e, height) => {
  if (!flyoutWin || flyoutWin.isDestroyed()) return { ok: false };
  if (flyoutWin.isMaximized()) return { ok: true, maximized: true };
  const saved = restorableFlyoutBounds();
  if (saved.userSized || saved.userMoved) {
    return { ok: true, width: saved.width, height: saved.height, userSized: saved.userSized };
  }
  const b = flyoutWin.getBounds();
  let maxH = 920;
  try {
    const display = screen.getDisplayMatching(b);
    if (display?.workArea?.height) {
      maxH = Math.max(DEFAULT_FLYOUT_HEIGHT, display.workArea.height - 24);
    }
  } catch {}
  const h = Math.min(maxH, Math.max(DEFAULT_FLYOUT_HEIGHT, Math.ceil(Number(height) || DEFAULT_FLYOUT_HEIGHT)));
  autoFlyoutBounds = { ...autoFlyoutBounds, width: DEFAULT_FLYOUT_WIDTH, height: h };
  if (Math.abs(b.height - h) > 2 || Math.abs(b.width - DEFAULT_FLYOUT_WIDTH) > 2) {
    flyoutProgrammaticResize = true;
    flyoutWin.setSize(DEFAULT_FLYOUT_WIDTH, h, false);
    positionFlyoutWindow();
    setTimeout(() => { flyoutProgrammaticResize = false; }, 100);
  }
  return { ok: true, width: DEFAULT_FLYOUT_WIDTH, height: h, userSized: false };
});

ipcMain.handle('sb:trayFlyoutSettings', () => {
  const s = loadSettings();
  return { trayHoverFlyout: Boolean(s.trayHoverFlyout), flyoutPinned: Boolean(s.flyoutPinned) };
});

ipcMain.handle('sb:setTrayFlyoutSettings', (_e, { trayHoverFlyout, flyoutPinned } = {}) => {
  const s = loadSettings();
  if (trayHoverFlyout !== undefined) {
    s.trayHoverFlyout = Boolean(trayHoverFlyout);
  }
  if (flyoutPinned !== undefined) {
    s.flyoutPinned = Boolean(flyoutPinned);
  }
  saveSettings(s);
  if (tray && s.trayHoverFlyout) tray.setToolTip('');
  refreshTray();
  return { ok: true, trayHoverFlyout: s.trayHoverFlyout, flyoutPinned: s.flyoutPinned };
});

/**
 * The Everyday settings card on Settings, General: both settings that used to be only in
 * the tray menu, worded by core, and the two warning levels. Windows is asked afresh, so
 * the card never shows an older answer than the tray menu.
 */
ipcMain.handle('sb:everydaySettings', () => everydaySettingsFor({ load: loadSettings, installedTools: () => installedToolIds(detectInstalled), accounts: () => registry().accounts, startWithWindows: () => startup.fresh({ maxAgeMs: STARTUP_EVENT_MAX_AGE_MS }), unread: STARTUP_UNREAD }));

ipcMain.handle('sb:setWatchMode', (_e, mode) => watchMode.fromWindow(mode));

ipcMain.handle('sb:setStartWithWindows', (_e, on) => startWithWindows.fromWindow(on));

// The Getting started panel: Hide, Got it, the ? button and Settings, About save what the
// person did through core. Only the Accounts page shows the panel, and it redraws itself
// after the answer, so nothing else is told.
ipcMain.handle('sb:setGettingStarted', (_e, change) => gettingStartedFromWindow(change, { write: writeGettingStarted }));

// The panel's one question when "Switch automatically" is chosen: put a tool's accounts on
// the switching list. The answer is decided in core (applyListAnswer), which asks the
// question again from the records as they are now, so the page never decides what goes
// on the list, and adds each row the way the Switching list page does. The rows and the
// answer are saved together, so the question is asked once.
ipcMain.handle('sb:answerListQuestion', (_e, toolId, yes) => answerListQuestionFromWindow(toolId, yes, { installedTools: () => installedToolIds(detectInstalled), loadSettings, saveSettings, accounts: () => registry().accounts, laneAccounts: () => resolveAllAccounts(registry()), refresh }));

// "Quit Switchboard" on Settings, General: the same as Quit in the tray menu.
ipcMain.handle('sb:quit', () => quitFromWindow({ markQuitting: () => { quitting = true; }, quit: () => app.quit() }));

ipcMain.handle('sb:flyoutAction', async (_e, action) => {
  if (action === 'toggle-pin') {
    const s = loadSettings();
    s.flyoutPinned = !s.flyoutPinned;
    saveSettings(s);
    if (flyoutWin && !flyoutWin.isDestroyed()) {
      flyoutWin.webContents.send('sb:refresh');
    }
    return { ok: true, pinned: s.flyoutPinned };
  }
  if (action === 'minimize') {
    hideFlyout({ force: true });
    return { ok: true };
  }
  if (action === 'toggle-maximize') {
    if (flyoutWin && !flyoutWin.isDestroyed()) {
      flyoutProgrammaticResize = true;
      flyoutWasMaximized = true;
      if (flyoutWin.isMaximized()) {
        flyoutWin.unmaximize();
      } else {
        flyoutWin.maximize();
      }
      setTimeout(() => { flyoutProgrammaticResize = false; }, 100);
      flyoutWin.webContents.send('sb:refresh');
    }
    return { ok: true, maximized: Boolean(flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isMaximized()) };
  }
  if (action === 'close') {
    // Closing hides the Usage Monitor while remembering whether it was pinned,
    // so the next time it is opened it keeps the same pinned behavior.
    hideFlyout({ force: true });
    return { ok: true };
  }
  if (action === 'refresh') {
    await runQuotaWatch();
    if (flyoutWin && !flyoutWin.isDestroyed()) {
      flyoutWin.webContents.send('sb:refresh');
    }
    return { ok: true };
  }
  if (action === 'dock-tray') {
    liveFlyoutBounds = null;
    flyoutWasMaximized = false;
    clearTimeout(flyoutBoundsTimer);
    const s = loadSettings();
    s.flyoutBounds = null;
    saveSettings(s);
    if (flyoutWin && !flyoutWin.isDestroyed() && flyoutWin.isMaximized()) {
      flyoutProgrammaticResize = true;
      flyoutWin.unmaximize();
      setTimeout(() => { flyoutProgrammaticResize = false; }, 100);
    }
    positionFlyoutWindow();
    if (flyoutWin && !flyoutWin.isDestroyed()) {
      flyoutWin.webContents.send('sb:refresh');
    }
    return { ok: true };
  }
  hideFlyout();
  if (typeof action === 'string' && action.startsWith('open:')) {
    showWindow(action.slice('open:'.length));
    return { ok: true };
  }
  showWindow();
  return { ok: true };
});

// A drawing already being worked out is shared (stateDrawings): Accounts, the Switching list
// and About ask together after a refresh, and each used to do the whole lookup again beside
// the others. A request that forces a sign-in check gets its own.
ipcMain.handle('sb:state', (_e, forceAuthAccountId = null) => {
  const force = typeof forceAuthAccountId === 'string'
    && registry().accounts.some((account) => account.id === forceAuthAccountId)
    ? forceAuthAccountId
    : null;
  // return stateSnapshot(force);
  if (force) return stateSnapshot(force);
  // if (!stateInFlight) {
  //   const job = stateSnapshot(null);
  //   stateInFlight = job;
  //   job.finally(() => { if (stateInFlight === job) stateInFlight = null; }).catch(() => {});
  // }
  // return stateInFlight;
  return stateDrawings.ask();
});

ipcMain.handle('sb:configExport', async () => {
  const stamp = new Date().toISOString().slice(0, 10);
  const picked = await dialog.showSaveDialog(win, {
    title: 'Export Switchboard configuration',
    defaultPath: path.join(app.getPath('documents'), `switchboard-config-${stamp}.json`),
    filters: [{ name: 'Switchboard configuration', extensions: ['json'] }],
  });
  if (picked.canceled || !picked.filePath) return { ok: false };
  const { config, text, filesLeftOut } = currentConfig();
  fs.writeFileSync(picked.filePath, text, 'utf8');
  const skipped = config.files?.skipped ?? [];
  const more = config.files?.skippedMore ?? 0;
  if (filesLeftOut) {
    await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Files were left out',
      message: 'The export holds your records, but no files.',
      detail: `${filesLeftOut}.`,
      buttons: ['OK'],
      noLink: true,
    });
  } else if (skipped.length) {
    // Every file left out is also listed inside the export; this says so at the time.
    await dialog.showMessageBox(win, {
      type: 'info',
      title: 'Some files were left out',
      message: `${skipped.length + more} file(s) were left out of the export.`,
      detail: describeSkipped(skipped, 15, more).join('\n'),
      buttons: ['OK'],
      noLink: true,
    });
  }
  return { ok: true, filePath: picked.filePath, summary: configSummary(config) };
});

ipcMain.handle('sb:configImport', async () => {
  const picked = await dialog.showOpenDialog(win, {
    title: 'Import Switchboard configuration',
    defaultPath: app.getPath('documents'),
    properties: ['openFile'],
    filters: [{ name: 'Switchboard configuration', extensions: ['json'] }],
  });
  if (picked.canceled || !picked.filePaths[0]) return { ok: false };
  const filePath = picked.filePaths[0];
  // The same limit every export and recovery copy is held to (core/config.js).
  if (fs.statSync(filePath).size > CONFIG_SIZE_LIMIT) throw new Error('the selected config is too large');
  const imported = parseSwitchboardConfig(fs.readFileSync(filePath, 'utf8'));
  const summary = configSummary(imported);
  const filesPlan = imported.files ? planFilesImport(imported.files) : null;
  let detail = `${summary.accounts} account(s), ${summary.customApps} custom app(s), and ${summary.mcpServers} custom MCP server(s) will be imported.`;
  if (filesPlan) {
    const f = filesPlan.summary;
    detail += `\n\nFiles: ${f.folders} folder(s), ${f.files} file(s), ${formatBytes(f.bytes)}. A file already here with different text is kept beside it as <file>.before-import-<time>.`;
    // Always named, files or not: the import stores this folder as the setting, and it
    // is where every later sync and export reads from.
    detail += `\nShared AI folder on this machine: ${filesPlan.suggested ?? 'off, as in the backup'}`;
    if (filesPlan.refused) detail += `\nThe backup names ${filesPlan.refused.folder} as its shared AI folder. That is not used, because ${filesPlan.refused.reason}.`;
    if (f.skipped) detail += `\n\nLeft out when the backup was made:\n${describeSkipped(imported.files.skipped, 15, imported.files.skippedMore).join('\n')}`;
  }
  detail += '\n\nThis does not copy, delete, or change any tool\'s own sign-in folder. The MCP servers each tool already has, and every sign-in, stay as they are.';
  const buttons = filesPlan ? ['Import', 'Import into another folder...', 'Cancel'] : ['Import', 'Cancel'];
  const answer = await dialog.showMessageBox(win, {
    type: 'warning',
    title: 'Import Switchboard configuration?',
    message: `Replace this machine's Switchboard configuration with ${path.basename(filePath)}?`,
    detail,
    buttons,
    defaultId: buttons.length - 1,
    cancelId: buttons.length - 1,
    noLink: true,
  });
  if (answer.response === buttons.length - 1) return { ok: false };
  let sharedRoot = filesPlan?.suggested ?? null;
  if (filesPlan && answer.response === 1) {
    const chosen = await dialog.showOpenDialog(win, {
      title: 'Where should the shared AI folder go on this machine?',
      defaultPath: sharedRoot ?? app.getPath('home'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (chosen.canceled || !chosen.filePaths[0]) return { ok: false };
    sharedRoot = chosen.filePaths[0];
  }
  // Checked by the same rule as Settings and `switchboard settings`, before anything is
  // written: a folder chosen here must be one those would accept.
  if (sharedRoot) {
    const problem = sharedFolderProblem(sharedRoot);
    if (problem) throw new Error(`${sharedRoot} cannot be the shared AI folder: ${problem}`);
  }

  // Keep a known-good, importable snapshot before changing any of the three data files.
  const { backupPath, filesLeftOut } = saveRecoveryConfig('before-import');

  const oldRegistry = registry();
  const oldSettings = loadSettings();
  const oldMcp = loadServers();
  const nextRegistry = { accounts: imported.accounts };
  const nextSettings = settingsFromConfig(imported, oldSettings);
  if (imported.files) {
    // Saved with the other records, before the rule list below is checked against it.
    // Only the folder the confirmation named (or the one chosen), never the backup's own
    // value unchecked.
    nextSettings.sharedAiFolder = sharedSettingFor(sharedRoot);
  }
  // The copies held for switched-off servers are not part of an exported config and are
  // not something an import should throw away: they are the only way those servers come
  // back, and the machine they came from is this one.
  const nextMcp = { servers: keepLocalEnv(imported.mcpServers, oldMcp.servers), disabled: oldMcp.disabled ?? [] };
  try {
    saveRegistry(nextRegistry);
    saveSettings(nextSettings);
    saveServers(nextMcp);
  } catch (error) {
    // Each file write is atomic; restoring all three puts the set back together if a
    // later write failed (disk full, permissions, or an external lock).
    try {
      saveRegistry(oldRegistry);
      saveSettings(oldSettings);
      saveServers(oldMcp);
    } catch { /* the combined backup above remains available for manual recovery */ }
    throw error;
  }

  const warnings = [];
  if (filesLeftOut) warnings.push(`The pre-import backup holds your records only: ${filesLeftOut}.`);
  let filesResult = null;
  if (imported.files) {
    filesResult = restoreFilesSection(imported.files, { sharedRoot });
    const s = loadSettings();
    s.sharedAiBackupFolders = filesResult.backupFolders;
    saveSettings(s);
    if (imported.files.rulesSources.length) {
      try {
        if (filesResult.rulesSources.length) saveRulesSources(filesResult.rulesSources);
        else warnings.push('None of the rule files the backup lists are on this machine, so the rule file list was left as it was.');
      } catch (error) {
        warnings.push(`Could not restore the rule file list: ${error.message || error}`);
      }
    }
    // One sync, on the restored list and files, and the watcher moved onto them.
    // The restored shared folder can carry skills too, so they go out the same way.
    const restoredIds = await installedCustomizationToolIds().catch(() => []);
    startRulesSync(restoredIds);
    runSkillsSync(restoredIds);
    if (filesResult.skipped.length) {
      warnings.push(`${filesResult.skipped.length} file(s) not restored: ${describeSkipped(filesResult.skipped, 5).join('; ')}.`);
    }
  }
  for (const [provider, id] of Object.entries(imported.activeAccounts)) {
    try {
      setActive(nextRegistry, id);
    } catch (error) {
      warnings.push(`Could not set the ${toolName(provider)} account new terminals use (${id}): ${error.message || error}`);
    }
  }
  authCache.clear();
  quotaCache.clear();
  quotaInflight.clear();
  refresh();
  if (nextSettings.quotaWatch !== 'off') runQuotaWatch();
  const files = filesResult && {
    created: filesResult.created.length,
    replaced: filesResult.replaced.length,
    same: filesResult.same.length,
    skipped: filesResult.skipped,
  };
  return { ok: true, filePath, backupPath, summary, warnings, files };
});

ipcMain.handle('sb:setActive', async (_e, id) => {
  const reg = registry();
  const chosen = reg.accounts.find((a) => a.id === id);
  if (!chosen) throw new Error(`no such account: ${id}`);
  const refusal = manualSwitchRefusal(chosen);
  if (refusal) throw new Error(refusal);
  // The button for a signed-out account is disabled, but a card drawn before the login
  // went stale could still send this. The usage watch refuses the same switch, so the
  // deliberate one is refused too rather than pointing new terminals at a dead folder.
  // The cached reading is keyed to the credential file, so this costs nothing when the
  // sign-in has not moved since the page was drawn.
  const login = await cachedLoginState(chosen);
  if (login?.signedIn === false) {
    throw new Error(`${chosen.label} is not signed in. Sign it in first, then switch.`);
  }
  const account = setActive(reg, id);
  refresh();
  runQuotaWatch();
  return { ok: true, account };
});

// A brand-new account: Switchboard makes the folder, and the page then opens sign-in.
ipcMain.handle('sb:createAccount', (_e, provider, label) => {
  const def = PROVIDERS[provider];
  if (!def) throw new Error(`unknown tool: ${provider}`);
  const reg = registry();
  const account = createAccount(reg, { provider, label });
  saveRegistry(reg);
  quotaCache.clear();
  quotaInflight.clear();
  refresh();
  return { ok: true, account };
});

// An account whose folder already exists somewhere, picked by hand.
ipcMain.handle('sb:addAccount', async (_e, provider) => {
  const def = PROVIDERS[provider];
  if (!def) throw new Error(`unknown tool: ${provider}`);
  const picked = await dialog.showOpenDialog(win, {
    title: `Choose (or create) the folder for a ${def.name} account`,
    defaultPath: path.dirname(def.defaultHome()),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return { ok: false };
  const label = path.basename(picked.filePaths[0]);
  const home = normalizeHome(provider, picked.filePaths[0]);
  fs.mkdirSync(home, { recursive: true });
  const reg = registry();
  const account = addAccount(reg, { provider, label, home });
  saveRegistry(reg);
  // Claude Desktop attribution depends on organization IDs being unique across the
  // whole registry, so membership changes invalidate every cached attribution.
  quotaCache.clear();
  quotaInflight.clear();
  refresh();
  // return { ok: true, account, loginHint: def.loginHint };
  // Whether the folder picked is already signed in, read from the folder itself, so the
  // window offers a sign-in only to a folder that needs one.
  return { ok: true, account, loginHint: def.loginHint, signedIn: accountLoginState(account).signedIn ?? null };
});

ipcMain.handle('sb:rename', (_e, id, label) => {
  const reg = registry();
  const account = renameAccount(reg, id, label);
  saveRegistry(reg);
  // A name given in the box a new install opened, even the one offered, closes that box.
  nameOffers.delete(id);
  refresh();
  return { ok: true, account };
});

ipcMain.handle('sb:setColor', (_e, id, color) => {
  const reg = registry();
  const account = setAccountColor(reg, id, color);
  saveRegistry(reg);
  refresh();
  return { ok: true, account };
});

/** Give every account T3 Code also knows the color T3 shows it in. Nothing else changes. */
ipcMain.handle('sb:copyT3Colors', () => {
  const reg = registry();
  const colors = matchT3Colors(reg, readT3Instances());
  let changed = 0;
  for (const [id, color] of Object.entries(colors)) {
    if (reg.accounts.find((a) => a.id === id)?.color === color) continue;
    setAccountColor(reg, id, color);
    changed++;
  }
  if (changed) {
    saveRegistry(reg);
    refresh();
  }
  return { ok: true, matched: Object.keys(colors).length, changed };
});

ipcMain.handle('sb:removeAccount', (_e, id) => {
  const reg = registry();
  const removed = removeAccount(reg, id);
  saveRegistry(reg);
  authCache.delete(id);
  quotaCache.clear();
  quotaInflight.clear();
  refresh();
  return { ok: true, removed };
});

// ipcMain.handle('sb:providers', () => detectAll());
// Opening Command-line tools looks at PATH again: a person opens it to see what is there now.
ipcMain.handle('sb:providers', () => detectAll({ fresh: true }));

ipcMain.handle('sb:updates', async () => checkAllUpdates(await detectAll(), { agyUpdate: loadSettings().agyUpdate }));

ipcMain.handle('sb:detectOne', (_e, toolId) => detectToolById(toolId));

ipcMain.handle('sb:candidates', () => detectCandidates(registry()));

ipcMain.handle('sb:register', (_e, candidate) => {
  const reg = registry();
  const account = addAccount(reg, candidate);
  saveRegistry(reg);
  quotaCache.clear();
  quotaInflight.clear();
  refresh();
  return { ok: true, account };
});

ipcMain.handle('sb:fix', async (_e, action, args) => {
  // Sign in on a Health line opens the account's sign-in terminal and waits for it, as the
  // card's own button does.
  if (action === 'signin') {
    await startSignIn(String(args?.id ?? ''), {}, signInDeps);
    return { ok: true, did: SIGN_IN_OPENED };
  }
  // Minting a lane token needs a person at a real console (see laneTokenTerminal), so this
  // fix opens one rather than changing anything itself. The window's own lane-token command
  // stores the token, and the settings watcher picks it up.
  if (action === 'mint-lane-token') {
    const laneId = String(args?.laneId ?? '');
    const lane = loadSettings().lanes?.find((l) => l.id === laneId && l.harness === 'claude');
    if (!lane) throw new Error(`that row is no longer on the switching list (${laneId})`);
    const account = registry().accounts.find((a) => a.id === lane.accountId);
    if (!account) throw new Error(`that switching list row names an account that is no longer on Switchboard's list (${lane.accountId})`);
    if (!claudeExecutablePromise) claudeExecutablePromise = toolExecutable('claude');
    const claudePath = await claudeExecutablePromise;
    if (!claudePath) throw new Error('Claude Code is not installed or not on PATH');
    const { command, env: tokenEnv } = laneTokenTerminal({
      laneId,
      label: account.label,
      exePath: process.execPath,
      cliPath: path.join(here, '..', 'bin', 'cli.js'),
      claudePath,
    });
    spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', command], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      // The lane's own folder, with any inherited Claude token stripped, so setup-token
      // mints for this account and no other (the same scoping the sign-in window uses).
      env: { ...accountScopedEnv(account, process.env), ...tokenEnv },
    }).unref();
    return { ok: true, did: 'A window has opened. Approve in the browser, then paste the token back into that window.' };
  }
  const result = applyFix(action, args);
  refresh();
  return result;
});

/**
 * Open an account's sign-in terminal. A visible terminal with the account's folder
 * preselected, so the vendor's own login flow lands in the right home. The folder travels
 * in the child's environment, never in the command text: see core/signin.js for why.
 */
async function openSigninTerminal(account) {
  // Preserve the last known usage while the interactive login runs, but invalidate
  // an old-token request so it cannot repopulate the cache after authentication.
  quotaInflight.delete(account.id);
  const { command, env: signinEnv } = signinTerminal(account);
  // The persisted PATH too, so a tool installed after Switchboard started is found by name
  // (core/path-lookup.js, withLaunchPath).
  const env = await withLaunchPath({ ...accountScopedEnv(account, process.env), ...signinEnv });
  spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', command], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env,
  }).unref();
}

// What a sign-in needs from this process (core's startSignIn). `before` is what was known
// of the sign-in when the terminal opened, so a second sign-in is noticed by its new file.
const signInDeps = {
  accounts: () => registry().accounts,
  open: openSigninTerminal,
  waits: signInWaits,
  before: (account) => ({ signedIn: authCache.get(account.id)?.result?.signedIn ?? accountLoginState(account).signedIn ?? null, stamp: credentialStamp(account) }),
  // Looked up afresh, because a Sign in right after an install must not be refused on a
  // reading from before it.
  tool: async (provider) => {
    forgetInstalledTools();
    return (await detectInstalled()).find((t) => t.id === provider) ?? null;
  },
};

// `added` marks an account that "+ Add <tool> account" has just made.
ipcMain.handle('sb:signin', (_e, accountId, opts) => startSignIn(accountId, { added: opts?.added === true }, signInDeps));

// "Stop waiting" on the waiting card. The account stays listed, as not signed in.
ipcMain.handle('sb:stopWaiting', (_e, accountId) => ({ ok: signInWaits.stop(String(accountId)) }));

ipcMain.handle('sb:signout', async (_e, accountId) => {
  const account = registry().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error(`no such account: ${accountId}`);
  const def = PROVIDERS[account.provider];
  if (!signoutSupported(account.provider)) {
    throw new Error(`${def?.name ?? account.provider} has no sign-out command Switchboard can run`);
  }
  // An in-flight request still holds the credential this is about to remove, so it is
  // dropped before the command runs and the stored reading after it: neither may outlive
  // the sign-in it was taken with.
  quotaInflight.delete(accountId);
  const executable = await toolExecutable(account.provider);
  const result = await signOutAccount(account, { executable });
  authCache.delete(accountId);
  quotaCache.delete(accountId);
  quotaInflight.delete(accountId);
  refresh();
  return result;
});

// let installedToolIdsCache = { at: 0, ids: null, inflight: null };
// let mcpClientAvailCache = { at: 0, map: null, inflight: null };
// const CLI_DETECT_CACHE_TTL_MS = 60_000;

function invalidateCliDetectionCaches() {
  // installedToolIdsCache = { at: 0, ids: null, inflight: null };
  // The one answer about installed tools and the PATH listing behind it (core/providers.js).
  forgetInstalledTools();
  // mcpClientAvailCache = { at: 0, map: null, inflight: null };
}

// async function installedCustomizationToolIds() {
//   const now = Date.now();
//   if (installedToolIdsCache.ids && now - installedToolIdsCache.at < CLI_DETECT_CACHE_TTL_MS) {
//     return installedToolIdsCache.ids;
//   }
//   if (!installedToolIdsCache.inflight) {
//     installedToolIdsCache.inflight = detectInstalled()
//       .then((detected) => {
//         const ids = detected.filter((t) => t.installed).map((t) => t.id);
//         installedToolIdsCache = { at: Date.now(), ids, inflight: null };
//         return ids;
//       })
//       .catch((err) => {
//         installedToolIdsCache.inflight = null;
//         throw err;
//       });
//   }
//   return installedToolIdsCache.inflight;
// }
// detectInstalled itself is now the one kept answer for every caller, for the same minute.
async function installedCustomizationToolIds() {
  return (await detectInstalled()).filter((t) => t.installed).map((t) => t.id);
}

async function cachedMcpClients() {
  // const now = Date.now();
  // if (!mcpClientAvailCache.map || now - mcpClientAvailCache.at >= CLI_DETECT_CACHE_TTL_MS) {
  //   if (!mcpClientAvailCache.inflight) {
  //     mcpClientAvailCache.inflight = Promise.all(
  //       Object.values(MCP_CLIENTS).map(async (c) => [c.id, await clientAvailable(c.id)]),
  //     )
  //       .then((pairs) => {
  //         const map = Object.fromEntries(pairs);
  //         mcpClientAvailCache = { at: Date.now(), map, inflight: null };
  //         return map;
  //       })
  //       .catch((err) => {
  //         mcpClientAvailCache.inflight = null;
  //         throw err;
  //       });
  //   }
  //   await mcpClientAvailCache.inflight;
  // }
  // Asked each time: clientAvailable answers from the shared PATH listing and starts nothing, so
  // a minute kept here on top of the listing's own would only make the two disagree.
  const map = Object.fromEntries(await Promise.all(Object.values(MCP_CLIENTS).map(async (c) => [c.id, await clientAvailable(c.id).catch(() => false)])));
  return Object.values(MCP_CLIENTS).map((c) => ({
    id: c.id,
    name: c.name,
    // available: Boolean(mcpClientAvailCache.map?.[c.id]),
    available: Boolean(map[c.id]),
    // File-edited clients can always undo; CLI-driven ones only if they ship a remove verb.
    canRemove: c.via === 'file' || Boolean(c.removeArgs),
    canList: Boolean(c.listArgs),
    // Whether this client can say if a server is actually signed in, or only registered.
    reportsAuth: Boolean(c.authFile && c.parseAuth),
    site: c.site ?? null,
  }));
}

ipcMain.handle('sb:install', async (_e, toolId, mode = 'install') => {
  const tool = TOOLS.find((t) => t.id === toolId);
  if (!tool) throw new Error(`unknown tool: ${toolId}`);
  const cmd = installCmdFor(tool, mode);
  if (!cmd) throw new Error(`${tool.name} has no automated ${mode}; use the vendor site`);
  invalidateCliDetectionCaches();
  // Vendor installers run in a visible terminal the user can watch and answer. npm or winget
  // may have arrived after Switchboard started, so the terminal gets the persisted PATH too.
  const env = await withLaunchPath(process.env);
  spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', cmd], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env,
  }).unref();
  return { ok: true, cmd };
});

// The Health tab's dot asks whether anything needs the person. When the checks have just
// run, or are running now, that answer is reused rather than running every check a second
// time a moment later (core/attention.js).
const DOCTOR_REUSE_MS = 60 * 1000;

async function runDoctorChecks() {
  // const accounts = registry().accounts;
  // const loginStates = {};
  // await Promise.all(accounts.map(async (account) => {
  //   loginStates[account.id] = await cachedLoginState(account);
  // }));
  // // Settings ride along so a dead lane token surfaces here; the checks only ever name
  // // the lane and account, never the token value.
  // const installedIds = new Set((await detectInstalled()).filter((t) => t.installed).map((t) => t.id));
  // return runChecks({ accounts, loginStates, settings: loadSettings(), isInstalled: (id) => installedIds.has(id), ...t3HealthInputs() });
  // Settings ride along so a dead lane token surfaces here; the checks only ever name the
  // lane and account, never the token value. The registry is read without blocking the main
  // process (runChecksWithoutBlocking), because this also runs on a timer with the window shut.
  return runChecksWithoutBlocking({ accounts: registry().accounts, loginStateOf: (account) => cachedLoginState(account), settings: loadSettings(), extra: t3HealthInputs() });
}

// /**
//  * The other things that need the person that take a run to find, found after the checks:
//  * switching list rows that cannot be used until fixed, and sign-ins T3 Code still needs. The
//  * registry reading the checks just took is reused (readEnvironmentHives), so the PATH
//  * lookups behind the accounts a row can name start no waiting `reg` either.
//  */
// async function statusExtras() {
//   await readEnvironmentHives({ freshFor: 10 * 1000 });
//   const reg = registry();
//   const settings = loadSettings();
//   const antigravity = await antigravityPresence().catch(() => null);
//   const laneAccounts = await resolveAllAccounts(reg, { antigravityImpl: async () => antigravity });
//   return [...switchingListNeeds({ settings, accounts: laneAccounts }), ...t3SignInNeeds(currentT3Status({ settings, registry: reg }))];
// }
/**
 * Local models' part of the status answer (core/ollama.js localModelsNeeds) is built from saved
 * state: each try at adding the models, and whether this computer's Pi can run the chosen
 * fallback, as the last status run read it. What a check of the server found is not kept here:
 * a status run never asks the server, so it cannot know, and the page shows a check's answer as
 * the result of something just done.
 */
// The page's last check of the server is no longer kept: one kept here was filed under the
// address saved when it landed (two overlapping checks could be kept for the wrong address),
// and nothing the command line does could clear it.
// let ollamaChecked = null;
let ollamaFallbackSeen = null;

/**
 * The other things the window draws in amber or red that take a run to find, beside the
 * checks: switching list rows that cannot be used until fixed, sign-ins T3 Code still needs,
 * MCP servers that need the person, shared rules or skills out of step, and whether this
 * computer can run the chosen Local models fallback, each read the way its page reads it,
 * writing nothing. The checks start the registry listing first in the same
 * pass and this joins it (readEnvironmentHives), so the PATH lookups behind the accounts a row
 * can name start no waiting `reg` and no second listing. Each part is found on its own: one
 * that fails keeps its last answer rather than taking the others with it.
 */
const lastExtras = {};
async function statusExtras() {
  await readEnvironmentHives({ freshFor: 10 * 1000 });
  const reg = registry();
  const settings = loadSettings();
  const part = async (name, find) => {
    try {
      lastExtras[name] = await find();
    } catch (e) {
      console.error(`status ${name} could not be read`, e);
    }
    return lastExtras[name] ?? [];
  };
  const parts = await Promise.all([
    part('switching', async () => {
      const antigravity = await antigravityPresence().catch(() => null);
      const laneAccounts = await resolveAllAccounts(reg, { antigravityImpl: async () => antigravity });
      return switchingListNeeds({ settings, accounts: laneAccounts, registered: reg.accounts });
    }),
    part('t3', async () => t3SignInNeeds(currentT3Status({ settings, registry: reg }))),
    // part('mcp', async () => {
    //   const needs = mcpNeeds(mcpWindowState({ registry: loadServers(), clients: await cachedMcpClients(), sync: () => {} }));
    //   attention.notice('mcp', JSON.stringify(needs));
    //   return needs;
    // }),
    // part('shared', async () => {
    //   const installedToolIds = await installedCustomizationToolIds();
    //   const rules = rulesNeeds(rulesState(installedToolIds));
    //   const skills = skillsNeeds(skillsState(installedToolIds));
    //   attention.notice('rules', JSON.stringify(rules));
    //   attention.notice('skills', JSON.stringify(skills));
    //   return [...rules, ...skills];
    // }),
    // Each part is the kept answer while what it reads is unchanged (sharedNeeds), and is
    // remembered under the name its page notices it by (sb:mcpState, sb:rulesState,
    // sb:skillsSyncState) without starting another run: this run already holds it, so a
    // page that later shows the same answer starts nothing, and one showing another does.
    part('mcp', async () => {
      const clients = await cachedMcpClients();
      const needs = sharedNeeds.get('mcp', await mcpKey(clients), () => mcpNeeds(mcpWindowState({ registry: loadServers(), clients, sync: () => {} })));
      attention.remember('mcp', JSON.stringify(needs));
      return needs;
    }),
    part('shared', async () => {
      const installedToolIds = await installedCustomizationToolIds();
      const rules = sharedNeeds.get('rules', rulesKey(installedToolIds), () => rulesNeeds(rulesState(installedToolIds)));
      const skills = sharedNeeds.get('skills', skillsKey(installedToolIds), () => skillsNeeds(skillsState(installedToolIds)));
      attention.remember('rules', JSON.stringify(rules));
      attention.remember('skills', JSON.stringify(skills));
      return [...rules, ...skills];
    }),
    // Whether this computer's Pi can run the chosen Local models fallback, read without
    // blocking (nothing is read when none is chosen). It is kept for statusFacts, which counts
    // it with the rest of Local models; nothing here asks the Ollama server.
    part('local-models', async () => {
      ollamaFallbackSeen = await savedFallbackNowWithoutBlocking(settings);
      return [];
    }),
  ]);
  return parts.flat();
}

// const doctorRuns = oneRunAtATime(runDoctorChecks);
// The one status answer (core/attention.js, statusKeeper): the last run of the checks and the
// extras, and the facts read at the moment of asking. Whenever the answer would be drawn
// differently it redraws everything at once: the tray icon, menu and hover, the window's
// sentence and Health dot, and the Usage Monitor (refresh).
const attention = statusKeeper({ check: runDoctorChecks, extras: statusExtras, facts: () => statusFacts(), redraw: () => refresh() });
const doctorRuns = attention;

/** What the status answer reads at the moment of asking; nothing here starts a run. */
function statusFacts(inputs = trayFactsNow()) {
  // return { settings: loadSettings(), running: gatewayServer.isRunning(), warnings: (opts) => trayWarningNeeds(inputs, opts) };
  const settings = loadSettings();
  return {
    settings,
    running: gatewayServer.isRunning(),
    warnings: (opts) => trayWarningNeeds(inputs, opts),
    // others: localModelsNeeds({ settings, check: ollamaChecked, fallbackNow: ollamaFallbackSeen }),
    others: localModelsNeeds({ settings, fallbackNow: ollamaFallbackSeen }),
  };
}

/**
 * Redraws everything when the status answer has changed: after lending is turned on or off
 * or a key is made or cancelled, which can change whether lending needs the person. A run of
 * the checks does this itself.
 */
function noteStatusChange() {
  attention.changed();
}

/**
 * The status sentence now (core/attention.js, statusView): the last health checks and extras,
 * the "When an account runs out" setting, whether lending is running and the tray's warnings,
 * all read as they are at this moment. Nothing is run to build it, so the tray can ask on
 * every redraw.
 */
function statusNow(inputs) {
  return attention.answer(statusFacts(inputs));
}

// ipcMain.handle('sb:doctor', (_e, opts) => (opts?.fresh ? doctorRuns.fresh() : doctorRuns.run()));
// Run checks again, and the redraw after a fix, look at PATH again rather than taking the kept
// tool lookup: a folder just added to PATH must not be reported missing for another minute.
ipcMain.handle('sb:doctor', (_e, opts) => {
  if (!opts?.fresh) return doctorRuns.run();
  forgetInstalledTools();
  return doctorRuns.fresh();
});

// Whether the window is on screen, asked by the page before its first check at start-up.
ipcMain.handle('sb:isWindowShown', () => Boolean(win && !win.isDestroyed() && win.isVisible()));
// Whether anything needs the person, decided in core/attention.js from the health checks.
// ipcMain.handle('sb:attention', async () => attentionSummary({ checks: await doctorRuns.recent(DOCTOR_REUSE_MS) }));
// The answer is the status sentence too, which carries the same count and list, so the
// Health dot and the sentence under the tab strip are drawn from one answer.
// ipcMain.handle('sb:attention', async () => {
//   await doctorRuns.recent(DOCTOR_REUSE_MS);
//   return statusNow();
// });
// The page asks when the window is shown (and once at start-up when it opens on screen), so it
// takes the same kept answer the window's show does (whenShown), and a run only when that
// answer is over a minute old.
ipcMain.handle('sb:attention', async () => {
  await doctorRuns.whenShown();
  return statusNow();
});
// The same sentence from the checks already run, for a redraw that must not start them.
ipcMain.handle('sb:status', () => statusNow());

// A vendor status page belongs to the tool, not to any one account, so this needs
// none of sb:doctor's account/settings gathering. `force` is what the Health tab's
// "Check now" button sends to skip the shared five-minute cache.
ipcMain.handle('sb:providerHealth', (_e, force = false) => loadServiceStatus(TOOLS, { fetchHealth: () => fetchAllProviderStatus({ force }), readInstalled: installedCustomizationToolIds }));

/**
 * MCP servers. Switchboard keeps the definition (a name and an https url, or a local
 * command) and asks each client's own CLI to register it. No sign-in passes through here
 * and nothing is proxied: every client still signs in for itself and keeps its own
 * credentials.
 */
// What the page draws is decided in core (mcpWindowState), which also shares every
// account's servers first and says why each tool cannot take a server.
// ipcMain.handle('sb:mcpState', async () => mcpWindowState({ registry: loadServers(), clients: await cachedMcpClients() }));
// A page that shows a different set of MCP servers needing the person from the last run's
// has the checks run again, so the status sentence follows what the page shows.
// The answer is also kept for the status run (sharedNeeds), with the fingerprint taken
// before the lists were read, so a file changed in between is read again on the next run.
ipcMain.handle('sb:mcpState', async () => {
  const clients = await cachedMcpClients();
  const key = await mcpKey(clients);
  const state = mcpWindowState({ registry: loadServers(), clients });
  const needs = mcpNeeds(state);
  sharedNeeds.set('mcp', key, needs);
  attention.notice('mcp', JSON.stringify(needs));
  return state;
});

/** The browse screen: the whole catalogue, filtered, with the categories to filter by. */
ipcMain.handle('sb:mcpBrowse', async (_e, { query = '', category = '' } = {}) => mcpBrowseState({ registry: loadServers(), clients: await cachedMcpClients(), query, category }));

ipcMain.handle('sb:mcpAdd', (_e, payload = {}) => {
  const reg = loadServers();
  const server = addServer(reg, payload);
  saveServers(reg);
  return { ok: true, server };
});

ipcMain.handle('sb:mcpRemove', (_e, name) => {
  const reg = loadServers();
  removeServer(reg, name);
  saveServers(reg);
  return { ok: true };
});

// The renderer sends a server name, never a command or a url. The definition is resolved
// from the catalogue, the local registry, or the clients' own configs, so a renderer
// cannot invent one.
const resolveServer = (name) => resolveServerByName(name);

// Through the same read-back as `switchboard mcp register` and "Add to my tools".
ipcMain.handle('sb:mcpRegister', (_e, clientId, name) => registerAndConfirm(clientId, resolveServer(name)));

// "Add to my tools": one server into every tool here that takes MCP servers, or into the
// ones the person chose, with one line per tool saying what happened (core/mcp.js
// addServerToTools).
ipcMain.handle('sb:mcpAddToTools', async (_e, name, clientIds = null) => addServerToTools(resolveServer(name), await cachedMcpClients(), clientIds));

ipcMain.handle('sb:mcpUnregister', (_e, clientId, name) => unregisterServer(clientId, resolveServer(name)));

ipcMain.handle('sb:mcpList', (_e, clientId) => listRegistered(clientId));

/**
 * Switching a whole server off and on again. The renderer sends a name only; which
 * clients hold it, and what each of their entries says, is read here and kept here.
 */
ipcMain.handle('sb:mcpDisable', async (_e, name) => {
  const res = await disableServer(name);
  afterMcpHubChange(name);
  return res;
});

ipcMain.handle('sb:mcpEnable', (_e, name) => {
  const res = enableServer(name);
  afterMcpHubChange(name);
  return res;
});

ipcMain.handle('sb:mcpServerTools', (_e, name) => listServerTools(name));

function afterMcpHubChange(serverName = null) {
  gatewayServer.mcpHub.invalidateCache(serverName);
  attention.recheckSoon();
}

ipcMain.handle('sb:mcpHubDetails', (_e, name, opts = {}) => mcpHubServerDetails(name, {
  mcpHub: gatewayServer.mcpHub,
  live: Boolean(opts?.live),
}));

ipcMain.handle('sb:mcpHubSetPolicy', (_e, name, patch = {}) => {
  const server = resolveServer(name);
  const policy = updateServerHubPolicy(server.name, patch, { server });
  afterMcpHubChange(server.name);
  return { ok: true, policy };
});

ipcMain.handle('sb:mcpOAuthSave', (_e, name, creds = {}) => {
  const server = resolveServer(name);
  const oauth = configureMcpServerOAuth(server.name, {
    ...creds,
    serverUrl: server.url || null,
  });
  afterMcpHubChange(server.name);
  return { ok: true, oauth };
});

ipcMain.handle('sb:mcpOAuthSignIn', async (_e, name, opts = {}) => {
  const server = resolveServer(name);
  const res = await signInMcpServer({
    serverName: server.name,
    serverUrl: server.url,
    clientId: opts?.clientId,
    clientSecret: opts?.clientSecret,
    scopes: opts?.scopes,
    redirectUri: opts?.redirectUri,
    openBrowser: (url) => shell.openExternal(url),
  });
  afterMcpHubChange(server.name);
  return res;
});

ipcMain.handle('sb:mcpPresetCopy', (_e, name) => {
  const exported = exportMcpServerPreset(String(name ?? ''));
  clipboard.writeText(exported.json);
  return {
    ok: true,
    name: exported.preset.name,
    hasCustomClient: Boolean(exported.preset.oauth),
  };
});

ipcMain.handle('sb:mcpPresetImport', (_e, jsonText) => {
  const imported = importMcpServerPreset(String(jsonText ?? ''));
  afterMcpHubChange(imported.name);
  return imported;
});

/**
 * Customizations control plane: Plugins, Skills, Global Rules, Custom Agents, and
 * Trusted Multi-Source Marketplace across all installed or configured providers.
 */
ipcMain.handle('sb:customizationsState', async () => {
  const installedToolIds = await installedCustomizationToolIds();
  const snap = customizationsSnapshot({ installedToolIds });
  const { mcpServerTools, ...serializable } = snap;
  return serializable;
});

ipcMain.handle('sb:customizationsMarketplace', (_e, opts = {}) => marketplacePage(loadMarketplaceCatalog(), opts));

ipcMain.handle('sb:customizationsInstall', async (_e, { target = '', clients = [] } = {}) => {
  const cleanTarget = String(target ?? '').trim();
  if (!cleanTarget) throw new Error('name an item from Browse, or a GitHub owner/repo');
  const installedToolIds = await installedCustomizationToolIds();
  if (cleanTarget.includes('/') || cleanTarget.startsWith('http')) {
    return installFromGitHub(cleanTarget, { clients, installedToolIds });
  }
  return installMarketplaceItem(cleanTarget, { clients, installedToolIds });
});

ipcMain.handle('sb:customizationsSetSkill', async (_e, { skillName, clientId, enabled } = {}) => {
  const installedToolIds = await installedCustomizationToolIds();
  // setSkillState handles a skill kept in the shared AI folder itself (remember the
  // choice, then sync that skill for that tool) and passes any other skill on.
  return setSkillState(skillName, clientId, enabled, { installedToolIds });
});

ipcMain.handle('sb:customizationsSaveSkill', async (_e, payload = {}) => {
  const installedToolIds = await installedCustomizationToolIds();
  return saveCustomSkill(payload, { installedToolIds });
});

ipcMain.handle('sb:customizationsSetAgent', async (_e, { agentName, clientId, enabled } = {}) => {
  const installedToolIds = await installedCustomizationToolIds();
  return setAgentClientState(agentName, clientId, enabled, { installedToolIds });
});

ipcMain.handle('sb:customizationsSaveAgent', async (_e, payload = {}) => {
  const installedToolIds = await installedCustomizationToolIds();
  return saveCustomAgent(payload, { installedToolIds });
});

ipcMain.handle('sb:customizationsSyncRule', async (_e, { text = '', clients = [] } = {}) => {
  const installedToolIds = await installedCustomizationToolIds();
  return syncGlobalInstructionToClients(text, clients, { installedToolIds });
});
// Rules from one source. State is a dry run, so opening the tab never writes anything;
// saving a new list restarts the watcher on the new files and syncs straight away.
// ipcMain.handle('sb:rulesState', async () => {
//   const installedToolIds = await installedCustomizationToolIds();
//   try {
//     return { ...syncRules({ dryRun: true, installedToolIds }), last: lastRulesSync };
//   } catch (e) {
//     return { error: e.message, sources: loadRulesSources(), targets: [], last: lastRulesSync };
//   }
// });
// The page's line and the status sentence read the same state (rulesState); a page that
// shows a different answer from the last run's has the checks run again.
ipcMain.handle('sb:rulesState', async () => {
  const installedToolIds = await installedCustomizationToolIds();
  const state = rulesState(installedToolIds);
  const needs = rulesNeeds(state);
  sharedNeeds.set('rules', rulesKey(installedToolIds), needs);
  attention.notice('rules', JSON.stringify(needs));
  return state;
});

/** The shared rules as they stand, as a dry run that writes nothing. */
function rulesState(installedToolIds) {
  try {
    return { ...syncRules({ dryRun: true, installedToolIds }), last: lastRulesSync };
  } catch (e) {
    return { error: e.message, sources: loadRulesSources(), targets: [], last: lastRulesSync };
  }
}

// ipcMain.handle('sb:rulesSetSources', async (_e, sources = []) => {
//   saveRulesSources(sources);
//   return startRulesSync(await installedCustomizationToolIds());
// });
// An error core marked as holding a next step (core/command-text.js) is answered in the
// window's words, so the window shows it in a message that stays rather than a toast.
ipcMain.handle('sb:rulesSetSources', async (_e, sources = []) => {
  try {
    saveRulesSources(sources);
  } catch (e) {
    if (isMarked(e)) return windowFailure(e);
    throw e;
  }
  return startRulesSync(await installedCustomizationToolIds());
});

ipcMain.handle('sb:rulesSync', async () => runRulesSync(await installedCustomizationToolIds()));

// What "Set up" on Add-ons, Rules lists before anything changes: every rules file the
// first sync would replace or make. Read only.
ipcMain.handle('sb:rulesSetupPlan', async () => planRulesSetup({ installedToolIds: await installedCustomizationToolIds() }));

// Skills from the shared AI folder (core/skills-sync.js). State is a dry run, as for rules.
// ipcMain.handle('sb:skillsSyncState', async () => {
//   const installedToolIds = await installedCustomizationToolIds();
//   try {
//     return { ...syncSkills({ dryRun: true, installedToolIds }), last: lastSkillsSync };
//   } catch (e) {
//     return { error: e.message, skills: [], targets: [], last: lastSkillsSync };
//   }
// });
ipcMain.handle('sb:skillsSyncState', async () => {
  const installedToolIds = await installedCustomizationToolIds();
  const state = skillsState(installedToolIds);
  const needs = skillsNeeds(state);
  sharedNeeds.set('skills', skillsKey(installedToolIds), needs);
  attention.notice('skills', JSON.stringify(needs));
  return state;
});

/** The shared skills as they stand, as a dry run that writes nothing. */
function skillsState(installedToolIds) {
  try {
    return { ...syncSkills({ dryRun: true, installedToolIds }), last: lastSkillsSync };
  } catch (e) {
    return { error: e.message, skills: [], targets: [], last: lastSkillsSync };
  }
}

ipcMain.handle('sb:skillsSync', async () => runSkillsSync(await installedCustomizationToolIds()));

// Rule file history (core/rules-history.js): the copies a sync kept, and putting one
// back. A restore keeps the current text first and then syncs, as `switchboard rules
// restore` does, so the page and the terminal leave the same trail.
ipcMain.handle('sb:rulesHistory', (_e, file) => listRuleVersions(String(file ?? '')));

ipcMain.handle('sb:rulesRestore', async (_e, file, version) => {
  // const restored = restoreRuleVersion(String(file ?? ''), String(version ?? ''));
  let restored;
  try {
    restored = restoreRuleVersion(String(file ?? ''), String(version ?? ''));
  } catch (e) {
    if (isMarked(e)) return windowFailure(e);
    throw e;
  }
  return { restored, ...startRulesSync(await installedCustomizationToolIds()) };
});

// The shared AI folder (core/shared-folder.js) and the rule file list kept inside it.
// Every change goes through the same core functions `switchboard settings` and
// `switchboard rules sources` use, so the page and the terminal cannot disagree.
function sharedFolderSnapshot() {
  const settings = loadSettings();
  const state = sharedFolderState(settings);
  const sources = loadRulesSources();
  const active = state.exists ? state.path : null;
  return { ...state, rulesSources: sources, outsideSharedFolder: sourcesOutsideSharedFolder(sources, active) };
}

ipcMain.handle('sb:sharedFolderState', () => sharedFolderSnapshot());

ipcMain.handle('sb:sharedFolderChoose', async () => {
  const current = sharedFolderState(loadSettings());
  const picked = await dialog.showOpenDialog(win, {
    title: 'Choose the shared AI folder',
    defaultPath: current.exists ? current.path : app.getPath('home'),
    properties: ['openDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return { ok: false, ...sharedFolderSnapshot() };
  saveSettings(withSharedFolder(loadSettings(), picked.filePaths[0]));
  return { ok: true, ...sharedFolderSnapshot() };
});

ipcMain.handle('sb:sharedFolderSet', (_e, value) => {
  saveSettings(withSharedFolder(loadSettings(), typeof value === 'string' ? value : ''));
  return sharedFolderSnapshot();
});

ipcMain.handle('sb:sharedFolderSetBackups', (_e, names = []) => {
  saveSettings(withBackupFolders(loadSettings(), Array.isArray(names) ? names : []));
  return sharedFolderSnapshot();
});

ipcMain.handle('sb:rulesAddSource', async () => {
  const shared = activeSharedFolder(loadSettings());
  const rulesDir = shared ? path.join(shared, 'rules') : null;
  const startIn = rulesDir && fs.existsSync(rulesDir) ? rulesDir : shared ?? app.getPath('home');
  const picked = await dialog.showOpenDialog(win, {
    title: 'Add a rule file',
    defaultPath: startIn,
    properties: ['openFile'],
    filters: [{ name: 'Rule files', extensions: ['md', 'txt'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (picked.canceled || !picked.filePaths[0]) return { ok: false, ...sharedFolderSnapshot() };
  // saveRulesSources([...loadRulesSources(), picked.filePaths[0]]);
  try {
    saveRulesSources([...loadRulesSources(), picked.filePaths[0]]);
  } catch (e) {
    if (isMarked(e)) return { ...sharedFolderSnapshot(), ...windowFailure(e) };
    throw e;
  }
  startRulesSync(await installedCustomizationToolIds());
  return { ok: true, ...sharedFolderSnapshot() };
});

ipcMain.handle('sb:automationsState', () => {
  const state = loadAutomations();
  return {
    automations: state.automations,
    presets: AUTOMATION_INTERVAL_PRESETS,
  };
});

ipcMain.handle('sb:automationsAdd', (_e, payload = {}) => {
  const state = loadAutomations();
  const item = addAutomation(state, payload);
  saveAutomations(state);
  return { ok: true, item };
});

ipcMain.handle('sb:automationsRemove', (_e, id) => {
  const state = loadAutomations();
  removeAutomation(state, id);
  saveAutomations(state);
  return { ok: true };
});

ipcMain.handle('sb:automationsToggle', (_e, { id, enabled } = {}) => {
  const state = loadAutomations();
  const item = toggleAutomation(state, id, enabled);
  saveAutomations(state);
  return { ok: true, item };
});

ipcMain.handle('sb:automationsRun', (_e, id) => {
  const state = loadAutomations();
  const target = state.automations.find((a) => a.id === id);
  if (!target) throw new Error(`that scheduled prompt is no longer on the list (${id})`);
  recordAutomationRun(state, id, {
    status: 'launched',
    summary: `Run noted at ${new Date().toLocaleTimeString()}; nothing runs saved prompts yet`,
  });
  saveAutomations(state);
  return { ok: true, item: target };
});

// What the Apps panel last showed, kept so the running poll can match processes to
// apps without re-running detection (a PowerShell call) every few seconds.
let appRefs = [];

ipcMain.handle('sb:apps', async () => {
  const startApps = await getStartApps();
  const settings = loadSettings();
  // An installed app carries the accounts it can open on, so the panel can name the
  // one its button opens without a second round trip and a visible correction.
  const builtin = detectApps(startApps).map((a) => (a.installed ? { ...a, ...appProfilesFor(a.id) } : a));
  const custom = settings.customApps.map((c) => ({ id: `custom:${c.appId}`, name: c.label, installed: true, appId: c.appId, exePath: null, custom: true }));
  const ordered = orderApps([...builtin, ...custom], settings.appOrder);
  appRefs = ordered.filter((a) => a.installed).map((a) => ({ id: a.id, exePath: a.exePath, appId: a.appId }));
  return ordered;
});

/**
 * One process snapshot answers for every card: which apps are running, and which
 * bridges. `known: false` means the machine could not be asked, which the panel shows
 * as no state at all rather than as everything-stopped.
 */
ipcMain.handle('sb:running', async () => {
  const settings = loadSettings();
  const processes = await listProcesses();
  if (!processes) return { known: false, apps: {}, bridges: settings.bridges.map((b) => ({ ...b, running: null })) };
  const apps = {};
  for (const a of appRefs) apps[a.id] = appRunning(processes, a);
  return { known: true, apps, bridges: settings.bridges.map((b) => ({ ...b, running: bridgeRunning(processes, b.match) })) };
});

// The list alone, so the panel can draw its rows instantly; the snapshot poll
// (sb:running) fills in whether each one is alive.
ipcMain.handle('sb:bridges', () => loadSettings().bridges);

ipcMain.handle('sb:addBridge', (_e, entry) => {
  const problem = bridgeProblem(entry ?? {});
  if (problem) return { ok: false, error: problem };
  const settings = loadSettings();
  const label = entry.label.trim();
  const match = entry.match.trim();
  if (settings.bridges.some((b) => b.match === match)) return { ok: false, error: 'another background program already looks for that command-line text' };
  settings.bridges.push({ id: `bridge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, label, match });
  saveSettings(settings);
  return { ok: true };
});

ipcMain.handle('sb:removeBridge', (_e, id) => {
  const settings = loadSettings();
  settings.bridges = settings.bridges.filter((b) => b.id !== id);
  saveSettings(settings);
  return { ok: true };
});

ipcMain.handle('sb:renameBridge', (_e, { id, label } = {}) => {
  const problem = renameBridgeProblem({ label });
  if (problem) return { ok: false, error: problem };
  const settings = loadSettings();
  const bridge = settings.bridges.find((b) => b.id === id);
  if (!bridge) return { ok: false, error: 'that background program is no longer on the list' };
  bridge.label = label.trim();
  saveSettings(settings);
  return { ok: true };
});

ipcMain.handle('sb:bridgeProcessCandidates', async (_e, query = '') => {
  const processes = await listProcesses();
  if (!processes) return [];
  return candidateBridgeProcesses(processes, { query });
});

ipcMain.handle('sb:setAppOrder', (_e, ids) => {
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) throw new Error('order must be a list of app ids');
  const settings = loadSettings();
  settings.appOrder = ids;
  saveSettings(settings);
  return { ok: true };
});

/**
 * The accounts one app can be opened on, and which of them the button opens.
 *
 * Impure by nature: it reads the account registry, the folders added by hand, and each
 * folder's own record of who it is signed in as. Every decision it makes about those
 * facts lives in core/appprofiles.js, where it can be tested.
 */
function appProfilesFor(appId) {
  const def = appProfileDef(appId);
  if (!def) return { supported: false, profiles: [], openDir: null };
  const settings = loadSettings();
  const dirs = discoverProfileDirs(appId, { extra: settings.appProfileDirs[appId] ?? [] });
  const reg = registry();
  const accounts = reg.accounts
    .filter((a) => a.provider === def.provider)
    .map((a) => ({ id: a.id, label: a.label, color: a.color ?? null, organizationUuid: def.accountOrganization(a.home) }));
  const profiles = describeProfiles(dirs, {
    accounts,
    organizationOf: def.organizationOf,
    defaultDir: def.defaultDir(),
  });
  const active = activeAccount(reg, def.provider);
  const open = chooseOpenProfile(profiles, active?.id ?? null);
  const added = settings.appProfileDirs[appId] ?? [];
  return {
    supported: true,
    profiles: profiles.map((p) => ({
      ...p,
      added: added.some((d) => samePath(d, p.dir)),
      isOpen: open != null && samePath(p.dir, open.dir),
    })),
    openDir: open?.dir ?? null,
  };
}

ipcMain.handle('sb:appProfiles', (_e, appId) => appProfilesFor(appId));

ipcMain.handle('sb:appLaunch', async (_e, id, profileDir = null) => {
  if (id.startsWith('custom:')) {
    return { ok: launchApp({ appId: id.slice('custom:'.length) }) };
  }
  const detected = detectApps(await getStartApps()).find((a) => a.id === id);
  if (!detected?.installed) throw new Error('not installed');
  if (!profileDir) return { ok: launchApp(detected) };
  // The renderer names one of the folders Switchboard itself offered, never a path of
  // its own, so the list is rebuilt here rather than trusted.
  const profile = appProfilesFor(id).profiles.find((p) => samePath(p.dir, profileDir));
  if (!profile) throw new Error('that is not a folder this app was offered on');
  // The standard profile opens the way it always has, through Windows' own activation,
  // so the everyday launch keeps the app's package identity and needs nothing found.
  if (profile.isDefault) return { ok: launchApp(detected) };
  const exePath = detected.exePath ?? await resolvePackagedExe(detected.appId, detected.packagedExe);
  if (!exePath) throw new Error(`Switchboard cannot find ${detected.name}'s program file, so it can only open the standard account.`);
  return { ok: launchApp({ exePath, args: profileLaunchArgs(id, profile.dir) }) };
});

/**
 * Add a folder for an app to open on. Switchboard records the folder and nothing else:
 * the account inside it is created by signing in to the app itself, exactly as a CLI
 * account is created by signing in to the CLI.
 */
ipcMain.handle('sb:addAppProfile', async (_e, appId) => {
  const def = appProfileDef(appId);
  if (!def) throw new Error('that app cannot be opened on a chosen account');
  const named = APPS.find((a) => a.id === appId)?.name ?? appId;
  const picked = await dialog.showOpenDialog(win, {
    title: `Choose (or create) a data folder for another ${named} account`,
    defaultPath: app.getPath('home'),
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return { ok: false };
  const dir = picked.filePaths[0];
  const problem = profileFolderProblem(dir);
  if (problem) return { ok: false, error: problem };
  const settings = loadSettings();
  const known = appProfilesFor(appId).profiles.some((p) => samePath(p.dir, dir));
  if (!known) {
    settings.appProfileDirs[appId] = [...(settings.appProfileDirs[appId] ?? []), dir];
    saveSettings(settings);
  }
  return { ok: true, dir, alreadyListed: known };
});

/** Stop offering a folder that was added by hand. The folder itself is left alone. */
ipcMain.handle('sb:removeAppProfile', (_e, appId, dir) => {
  const settings = loadSettings();
  const kept = (settings.appProfileDirs[appId] ?? []).filter((d) => !samePath(d, dir));
  settings.appProfileDirs[appId] = kept;
  saveSettings(settings);
  return { ok: true };
});

ipcMain.handle('sb:appInstall', async (_e, id, mode = 'install') => {
  const app_ = APPS.find((a) => a.id === id);
  if (!app_) throw new Error(`unknown app: ${id}`);
  const cmd = installCmdFor(app_, mode);
  if (!cmd) throw new Error(`${app_.name} has no automated ${mode}; use the vendor site`);
  const env = await withLaunchPath(process.env);
  spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', cmd], { detached: true, stdio: 'ignore', windowsHide: false, env }).unref();
  return { ok: true, cmd };
});

ipcMain.handle('sb:startAppsList', () => getStartApps());

ipcMain.handle('sb:addCustomApp', (_e, { label, appId }) => {
  if (!label || !appId) throw new Error('label and appId are required');
  const settings = loadSettings();
  if (!settings.customApps.some((c) => c.appId === appId)) {
    settings.customApps.push({ label: String(label), appId: String(appId) });
    saveSettings(settings);
  }
  return { ok: true };
});

ipcMain.handle('sb:removeCustomApp', (_e, appId) => {
  const settings = loadSettings();
  settings.customApps = settings.customApps.filter((c) => c.appId !== appId);
  saveSettings(settings);
  return { ok: true };
});

// ipcMain.handle('sb:antigravityQuota', (_e, force = false) => getAntigravityQuota(force));
// The card's own reading is filed where the tray pass files its, so the Antigravity row on
// the Switching list reads the figures the card has just drawn, not an older pass's.
ipcMain.handle('sb:antigravityQuota', async (_e, force = false) => {
  const reading = await getAntigravityQuota(force);
  trayFacts.antigravityQuota = reading;
  return withMeterTones(reading, loadSettings().thresholds);
});

// ipcMain.handle('sb:antigravity', () => antigravityPresence());
// With where Accounts shows it: a card only when it is installed or signed in.
// ipcMain.handle('sb:antigravity', async () => antigravityForWindow(await antigravityPresence()));
// `fresh` from the Install CLI wait, which must see the CLI the moment the installer is done.
// ipcMain.handle('sb:antigravity', async (_e, opts) => antigravityForWindow(await antigravityPresence({ fresh: opts?.fresh === true })));
// The page asks for these two only while it waits for a change Switchboard does not make
// itself (a sign-in landing in a vendor's keyring, a CLI an installer put on PATH, a plan
// the desktop app read), and draws Accounts again the moment one shows. A drawing begun
// before this read may have read the old state, and no write of Switchboard's ends its
// sharing, so it is dropped here: the redraw that follows gets a drawing of its own.
ipcMain.handle('sb:antigravity', async (_e, opts) => {
  const presence = await antigravityPresence({ fresh: opts?.fresh === true });
  stateDrawings.drop();
  return antigravityForWindow(presence);
});

// ipcMain.handle('sb:presence', () => detectPresence());
ipcMain.handle('sb:presence', async () => {
  const tools = await detectPresence();
  stateDrawings.drop();
  return tools;
});

ipcMain.handle('sb:terminals', async () => {
  const activeHomes = {};
  for (const id of Object.keys(PROVIDERS)) activeHomes[id] = activeHome(id);
  const rows = terminalRows({ tools: await detectInstalled(), accounts: registry().accounts, activeHomes });
  return terminalChips(rows);
});

/**
 * Open a terminal on one CLI, optionally pinned to one account.
 *
 * Only a bin from the tool table can ever be run, and only an account that belongs to
 * that tool: a caller names things, it never supplies a command or a path. With no
 * account named the terminal inherits the machine defaults; named, it is pointed at that
 * account's folder through its own environment, leaving the machine default alone.
 */
async function openTerminalOn(bin, accountId = null) {
  const tool = TOOLS.find((t) => t.bin === bin);
  if (!tool) throw new Error('unknown terminal target');
  let env = { ...process.env };
  if (accountId) {
    const account = registry().accounts.find((a) => a.id === accountId);
    if (!account) throw new Error(`no such account: ${accountId}`);
    if (account.provider !== tool.id) throw new Error(`${account.label} is not a ${tool.name} account`);
    env = accountScopedEnv(account, process.env);
  }
  // The persisted PATH too, so a tool installed after Switchboard started is found by name.
  spawn('cmd.exe', ['/c', 'start', 'powershell', '-NoExit', '-Command', bin], { detached: true, stdio: 'ignore', windowsHide: false, env: await withLaunchPath(env) }).unref();
  return { ok: true };
}

ipcMain.handle('sb:openTerminal', (_e, bin, accountId = null) => openTerminalOn(bin, accountId));

/**
 * Quota cache. The usage endpoint rate-limits per token aggressively, so the app
 * asks at most once per account per interval and otherwise serves the last good
 * answer (marked stale) rather than burning the allowance on every render.
 */
const QUOTA_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 30 * 60 * 1000;
const AUTH_FAILURE_BACKOFF_MS = 60 * 60 * 1000;
const quotaCache = new Map(); // accountId -> { key, at, lastAttemptAt, result }
const quotaInflight = new Map(); // accountId -> { key, pending }
// Renews an idle Claude account's expired sign-in through Claude Code's own `/usage`, so
// its card can show the week turning over instead of the last figure from before it. See
// core/claude-renew.js. The app is the one caller that renews: the CLI answers automation
// within a few seconds and reads the reading this one shares.
const loginRenewer = createLoginRenewer({
  executable: () => {
    if (!claudeExecutablePromise) claudeExecutablePromise = toolExecutable('claude');
    return claudeExecutablePromise;
  },
});

/** A current quota reading already paid for by another surface, without any I/O to a vendor. */
function cachedQuotaIfPresent(account, now = Date.now()) {
  const key = quotaAccountCacheKey(account);
  const hit = quotaCache.get(account.id);
  if (hit?.key === key && hit.result) {
    const liveReadingAged = hit.result.source === 'token'
      && (hit.at == null || now - hit.at > DESKTOP_STALE_MS);
    return {
      ...hit.result,
      observedAt: hit.at,
      cached: true,
      ...(hit.lastError ? { refreshError: hit.lastError } : {}),
      ...(liveReadingAged ? { stale: true } : {}),
    };
  }
  return readSharedQuota(account.id, sharedQuotaKey(account.provider, account.home), now);
}

async function cachedQuota(account, force = false) {
  const key = quotaAccountCacheKey(account);
  const cached = quotaCache.get(account.id);
  const hit = cached?.key === key ? cached : null;
  const now = Date.now();
  const lastAttemptAt = hit?.lastAttemptAt ?? hit?.at ?? 0;
  const retryDelay = hit?.lastError === 'rate-limited'
    ? RATE_LIMIT_BACKOFF_MS
    : hit?.lastError === 'auth' ? AUTH_FAILURE_BACKOFF_MS : QUOTA_TTL_MS;
  if (!force && hit && now - lastAttemptAt < retryDelay) {
    if (!hit.result) return { error: hit.lastError, cached: true, checkedAt: lastAttemptAt };
    return {
      ...hit.result,
      observedAt: hit.at,
      cached: true,
      ...(hit.lastError ? { refreshError: hit.lastError } : {}),
    };
  }
  if (!force && !hit) {
    const shared = readSharedQuota(account.id, sharedQuotaKey(account.provider, account.home), now);
    if (shared) {
      const { observedAt, cached: _cached, ...result } = shared;
      quotaCache.set(account.id, {
        key,
        at: observedAt,
        lastAttemptAt: observedAt,
        lastError: null,
        result,
      });
      return shared;
    }
  }
  const inFlight = quotaInflight.get(account.id);
  if (inFlight?.key === key) return inFlight.pending;

  let flight;
  const pending = (async () => {
    const settings = loadSettings();
    const reg = registry();
    let renewedLogin = false;
    const fetched = await providerQuota(account.provider, account.home, {
      usageSource: settings.usageSources[account.id] ?? null,
      allowDesktopFallback: desktopFallbackIsUnambiguous(account, reg.accounts),
      renewLogin: async () => (renewedLogin = await loginRenewer.renew(account)),
    });
    // A renewal rewrote the credential file, and the cache key is stamped from that file.
    // The reading was taken with the renewed login, so it is filed under the new stamp;
    // under the old one the very next look would miss it and ask the vendor again.
    const settledKey = renewedLogin ? quotaAccountCacheKey(account) : key;
    const completedAt = Date.now();
    // The reading already on show and when it arrived: the one in memory, or the shared
    // file's when the app restarted and the in-memory cache is empty.
    const shared = hit?.result ? null : lastSharedQuota(account.id);
    const held = hit?.result
      ? { result: hit.result, at: hit.at }
      : shared ? { result: shared, at: shared.observedAt ?? null } : null;
    // A reading missing turnover times (the Desktop fallback never has them) inherits
    // any still-future ones the last reading knew, so a rate-limited tick cannot make
    // an account's known week turnover vanish; see inheritResetTimes, which refuses
    // to carry a schedule across a change of account.
    const result = inheritResetTimes(fetched, held?.result ?? null, completedAt);
    const isCurrent = quotaInflight.get(account.id) === flight;
    // A fallback snapshot older than the reading on show is not a refresh, only a failed
    // one, however readable it is. See heldReadingIsNewer.
    const olderSnapshot = heldReadingIsNewer(result, held?.result, held?.at);
    if (!result.error && !olderSnapshot) {
      if (isCurrent) quotaCache.set(account.id, {
        key: settledKey,
        at: completedAt,
        lastAttemptAt: completedAt,
        lastError: result.fallbackReason ?? null,
        result,
      });
      // Shared with the CLI (and through it Paperclip and the Slack bridge), so the
      // app's five-minute watch is the one caller that actually spends requests.
      writeSharedQuota(account.id, sharedQuotaKey(account.provider, account.home), result, completedAt);
      return { ...result, observedAt: completedAt, cached: false };
    }
    // A failed forced refresh must not erase the last known good reading. It is still
    // re-served for display, but past the staleness bound it stops claiming to be a
    // current one: decisions read stale as unreadable, which is the honest answer
    // while the endpoint is failing. Without the bound the tray was the one reader
    // with no age limit at all (the CLI has the shared five-minute window and the
    // Desktop sample carries its own), so an outage could hold a reading current for
    // hours and let the watch move the default on percentages that had moved on.
    // An outright failure keeps only what memory holds, as it always has; an older
    // snapshot also gives way to the shared reading, which heldReadingIsNewer has
    // already matched to the same account.
    const keep = result.error ? (hit?.result ? held : null) : held;
    if (keep) {
      const refreshError = result.error ?? result.fallbackReason ?? 'unavailable';
      if (isCurrent) quotaCache.set(account.id, { key: settledKey, at: keep.at, lastAttemptAt: completedAt, lastError: refreshError, result: keep.result });
      const aged = completedAt - keep.at > DESKTOP_STALE_MS;
      return { ...keep.result, observedAt: keep.at, cached: true, refreshError, ...(aged ? { stale: true } : {}) };
    }
    if (isCurrent) quotaCache.set(account.id, { key: settledKey, at: null, lastAttemptAt: completedAt, lastError: result.error, result: null });
    return result;
  })();
  flight = { key, pending };
  quotaInflight.set(account.id, flight);
  try {
    return await pending;
  } finally {
    if (quotaInflight.get(account.id) === flight) quotaInflight.delete(account.id);
  }
}

ipcMain.handle('sb:quota', async (_e, accountId, force = false) => {
  const account = registry().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error(`no such account: ${accountId}`);
  if (!PROVIDERS[account.provider]?.quota) return { error: 'unsupported' };
  const result = await cachedQuota(account, force === true);
  // The Accounts page already paid for this reading. Hand it to the tooltip immediately
  // rather than waiting for the next cache-only tray pass or asking the provider again.
  trayFacts.quotas = { ...trayFacts.quotas, [account.id]: result };
  refreshTray();
  // Each meter carries its colour from core's one rule (core/hooks.js meterTone). The warning
  // levels are still handed over, though no colour reads them now.
  return withMeterTones(result, loadSettings().thresholds);
});

ipcMain.handle('sb:setUsageSource', async (_e, accountId) => {
  const account = registry().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error(`no such account: ${accountId}`);
  const picked = await dialog.showOpenDialog(win, {
    title: 'Choose the Claude Desktop folder that holds this account\'s usage (it contains plan-usage-history.json)',
    defaultPath: process.env.APPDATA ? path.join(process.env.APPDATA, 'Claude') : undefined,
    properties: ['openDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return { ok: false };
  const identity = readClaudeAccountIdentity(account.home);
  if (!identity?.organizationUuid) {
    return { ok: false, error: 'Switchboard cannot identify this Claude account well enough to match Desktop usage safely.' };
  }
  if (!desktopFallbackIsUnambiguous(account)) {
    return { ok: false, error: 'More than one Claude account on Switchboard\'s list belongs to this organization, so Desktop usage cannot be assigned to one card safely.' };
  }
  const usage = readDesktopUsage(picked.filePaths[0], Date.now(), identity.organizationUuid);
  if (usage.error) {
    return { ok: false, error: 'That folder has no Claude Desktop usage for this account.' };
  }
  const settings = loadSettings();
  settings.usageSources[accountId] = picked.filePaths[0];
  saveSettings(settings);
  quotaCache.delete(accountId);
  quotaInflight.delete(accountId);
  return { ok: true };
});

ipcMain.handle('sb:openExternal', (_e, url) => {
  if (!/^https:\/\//.test(url)) throw new Error('https URLs only');
  return shell.openExternal(url);
});

// ---- Self-update through the user's own gh login; see core/updatecheck.js ----

ipcMain.handle('sb:updateCheck', () => {
  return checkAppUpdate({ repo: effectiveUpdateRepo(), currentVersion: app.getVersion() });
});

ipcMain.handle('sb:updateRun', async (_e, tag, assetUrl) => {
  let lastSent = 0;
  const exe = await downloadUpdate({
    repo: effectiveUpdateRepo(),
    tag,
    assetUrl,
    dir: app.getPath('temp'),
    onProgress: (received, total) => {
      const now = Date.now();
      if (now - lastSent < 200 && received !== total) return; // do not flood the renderer
      lastSent = now;
      win?.webContents.send('sb:updateProgress', { received, total });
    },
  });
  // The installer is not allowed to start unless the current configuration has
  // landed safely on disk in the same importable format as a manual export.
  // A copy without its files still holds every record, so the upgrade goes ahead and the
  // reason is passed back rather than stopping it.
  const { backupPath, filesLeftOut } = saveRecoveryConfig('before-upgrade');
  // A short hold so the "restarting" state is legible even on a connection fast
  // enough to finish the download in a blink; then the installer closes the app,
  // upgrades in place, and relaunches.
  win?.webContents.send('sb:updateProgress', { received: 1, total: 1 });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
  setTimeout(() => {
    quitting = true;
    if (tray) {
      try { tray.destroy(); } catch {}
      tray = null;
    }
    app.quit();
  }, 400);
  return { ok: true, backupPath, filesLeftOut };
});

ipcMain.handle('sb:getUpdateRepo', () => effectiveUpdateRepo());

ipcMain.handle('sb:setUpdateRepo', (_e, slug) => {
  if (slug !== null && !validRepoSlug(slug)) throw new Error('use the owner/name form');
  const settings = loadSettings();
  settings.updateRepo = slug;
  saveSettings(settings);
  return { ok: true };
});

ipcMain.handle('sb:getLanes', () => {
  const settings = loadSettings();
  return { lanes: settings.lanes, spendPolicies: settings.spendPolicies };
});

// The lane rules live in core so a lane added here and a lane added from a terminal are
// the same shape, checked the same way. The renderer sends the account and the billing;
// which harness and vendor that implies is not its decision to make.
// Each lane change ends with refresh(): whether a tool has lanes decides whether the tray
// and the Accounts page offer to switch its account by hand (see defaultFollowsLanes), so
// both are redrawn at once rather than at the next watch pass.
ipcMain.handle('sb:addLane', async (_e, wanted) => {
  try {
    const accounts = await resolveAllAccounts(registry());
    const { settings, lane } = addLane(loadSettings(), wanted, accounts);
    saveSettings(settings);
    refresh();
    return { ok: true, lane };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:removeLane', (_e, laneId) => {
  try {
    saveSettings(removeLane(loadSettings(), laneId));
    refresh();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:updateLaneOrder', (_e, laneIds) => {
  saveSettings(reorderLanes(loadSettings(), laneIds));
  refresh();
  return { ok: true };
});

// "Put my accounts on the list" on the Switching list, and "Add both accounts" under a tool
// on Accounts: core decides which accounts go on and adds each row as the add form does.
ipcMain.handle('sb:putOnList', (_e, toolId) => putOnListFromWindow(toolId, { loadSettings, saveSettings, accounts: () => registry().accounts, laneAccounts: () => resolveAllAccounts(registry()), activeId: (id) => activeAccount(registry(), id)?.id ?? null, refresh }));

ipcMain.handle('sb:setLaneBudget', (_e, laneId, budget) => {
  try {
    saveSettings(setLaneBudget(loadSettings(), laneId, budget));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:notifySettings', () => {
  const s = loadSettings();
  return {
    webhookUrl: s.notifyWebhookUrl,
    command: s.notifyCommand,
    thresholds: s.thresholds,
  };
});

ipcMain.handle('sb:setNotifySettings', (_e, { webhookUrl, command, thresholds } = {}) => {
  const s = loadSettings();
  if (webhookUrl !== undefined) {
    if (!webhookUrl || !webhookUrl.trim() || webhookUrl.trim().toLowerCase() === 'none') {
      s.notifyWebhookUrl = null;
    } else {
      try {
        const u = new URL(webhookUrl.trim());
        if (u.protocol === 'http:' || u.protocol === 'https:') s.notifyWebhookUrl = u.href;
      } catch {}
    }
  }
  if (command !== undefined) {
    if (!command || !command.trim() || command.trim().toLowerCase() === 'none') {
      s.notifyCommand = null;
    } else {
      s.notifyCommand = command.trim();
    }
  }
  if (thresholds && typeof thresholds === 'object') {
    s.thresholds = { ...s.thresholds, ...thresholds };
  }
  saveSettings(s);
  // The Getting started panel on Accounts names the two warning levels, and Accounts is not
  // redrawn when its tab is opened again, so it is told here.
  if (thresholds && typeof thresholds === 'object') refresh();
  return { ok: true };
});

ipcMain.handle('sb:testNotify', async () => {
  const s = loadSettings();
  const payload = buildNotificationPayload({
    kind: 'test',
    event: 'test_notification',
    provider: 'claude',
    accountId: 'test',
    accountLabel: 'Test Account',
    window: 'session',
    windowLabel: 'Five-hour',
    usedPercent: 82,
    threshold: s.thresholds?.session ?? 80,
    resetsAt: Date.now() + 2 * 3600 * 1000,
  });
  return dispatchNotification(s, payload);
});

ipcMain.handle('sb:gatewayState', async () => {
  const status = await gatewayServer.status();
  // Recent activity words each request by what it asked for. Core reads that from the path
  // by the rule that routed it, so a sub-path such as a token count is not mistaken for
  // something Switchboard refused, and names the tool, so the page keeps no list of names.
  // The Who may connect words come from core for the same reason: the T3 Code setup text
  // names one of them, and the choices on the page must read the same.
  // The setup box at the top of the tab ticks its steps from the same settings and readings
  // (core/lending-steps.js). The start-up entry is read at most twice a minute, the rule the
  // Accounts page keeps, because the tab is drawn again every five seconds while it shows.
  // The status line under the box and the folded cards' statuses come from the same call,
  // with lending's own reading of what it would lend first, so "ready" is never said while
  // lending would refuse.
  // Step 5 for WSL also needs the WSL distros (the same kept listing Connect T3 Code reads,
  // so no new wsl.exe call). That reading and the T3 Code one are taken through core's
  // lendingReadings, which hands either one that failed on as null, so the steps say it could
  // not be read rather than no WSL or no environment, and a test holds that.
  const settings = loadSettings();
  // let t3Environments = [];
  // try { t3Environments = currentT3Status(); } catch { t3Environments = null; }
  // let wslDistros = null;
  // try { wslDistros = await wslDistrosRead(); } catch { wslDistros = null; }
  const { t3Environments, wslDistros } = await lendingReadings();
  const setup = lendingSetup({
    settings,
    accounts: registry().accounts,
    running: status.running === true,
    startWithWindows: (await startup.fresh({ maxAgeMs: STARTUP_PAGE_MAX_AGE_MS })) ?? STARTUP_UNREAD,
    t3Environments,
    route: status.routes?.claude ?? null,
    events: status.events ?? [],
    wslDistros,
  });
  // How to connect shows each key's line with its masked hint only; Copy fetches the real
  // line through sb:gatewayCopyConnectLine.
  const connect = keyConnectViews(status.keys, status.endpointUrl, settings);
  return { ...status, scopeWords: LENDING_SCOPE_WORDS, events: (status.events ?? []).map((ev) => ({ ...ev, ...gatewayRecordFacts(ev) })), setup, connect };
});

// Copy on How to connect: the line that connects another computer, with the access key
// itself, goes straight onto the clipboard from here. The key is never sent to the window,
// so it is never drawn there and cannot be read back out of the page.
ipcMain.handle('sb:gatewayCopyConnectLine', async (_e, keyId) => {
  try {
    const { endpointUrl } = await gatewayServer.status();
    const found = connectLineFor(loadSettings(), keyId, endpointUrl);
    if (!found.ok) return found;
    clipboard.writeText(found.line);
    return { ok: true, keyLabel: found.keyLabel };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:gatewayToggle', async (_e, enabled) => {
  try {
    const s = loadSettings();
    const gw = normalizeGatewaySettings(s.gateway);
    gw.enabled = Boolean(enabled);
    s.gateway = gw;
    saveSettings(s);
    const answer = gw.enabled ? await gatewayServer.start() : await gatewayServer.stop();
    return { ok: true, status: answer };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  } finally {
    // Also when the start failed: the sentence then says lending is off, as it is.
    noteStatusChange();
  }
});

ipcMain.handle('sb:gatewaySetScope', async (_e, scope) => {
  try {
    const clean = normalizeGatewayScope(scope);
    const s = loadSettings();
    const gw = normalizeGatewaySettings(s.gateway);
    gw.scope = clean;
    s.gateway = gw;
    saveSettings(s);
    const status = gatewayServer.isRunning() || gw.enabled
      ? await gatewayServer.start({ scope: clean })
      : await gatewayServer.status();
    return { ok: true, status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:gatewaySetPort', async (_e, port) => {
  try {
    const clean = normalizeGatewayPort(port);
    const s = loadSettings();
    const gw = normalizeGatewaySettings(s.gateway);
    gw.port = clean;
    s.gateway = gw;
    saveSettings(s);
    const status = gatewayServer.isRunning() || gw.enabled
      ? await gatewayServer.start({ port: clean })
      : await gatewayServer.status();
    return { ok: true, status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:gatewayCreateKey', async (_e, { label, scope } = {}) => {
  try {
    // const { settings, key, secret } = createGatewayKey(loadSettings(), { label, scope });
    // saveSettings(settings);
    // Every scope, `lan` included: a LAN gateway's own WSL distros and local callers use the
    // same key file and wrapper, and leaving them out made a `lan` key a hand install. Core's
    // makeAccessKeyForWindow puts the key in place exactly as `gateway provision-client` does,
    // so the window and the command line agree; the box after it says when WSL may be
    // refused with the key. The key itself stays in this process (makeAccessKeyForWindow answers
    // without it): Copy on How to connect fetches the line through sb:gatewayCopyConnectLine
    // when a person asks.
    const { key, provisioned } = await makeAccessKeyForWindow(loadSettings(), { label, scope }, {
      save: saveSettings,
      provision: provisionLocalAndWslClient,
      leaseScriptPath: path.join(here, '..', 'bin', 'switchboard-lease'),
    });
    const status = await gatewayServer.status();
    noteStatusChange();
    // return { ok: true, key, secret, provisioned, status };
    return { ok: true, key, provisioned, status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:gatewayInstallClient', async (_e, keyId = null) => {
  try {
    const settings = loadSettings();
    const map = settings?.gatewayKeys ?? {};
    const entries = Object.values(map).filter((e) => e && typeof e.token === 'string' && !e.unreadable);
    const target = keyId ? map[keyId] : entries[0];
    if (!target || typeof target.token !== 'string') {
      return { ok: false, error: 'There is no access key yet. Make an access key first.' };
    }
    const res = await provisionLocalAndWslClient({
      token: target.token,
      leaseScriptPath: path.join(here, '..', 'bin', 'switchboard-lease'),
    });
    return { ...res, keyLabel: target.label };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:gatewayUpdateKey', async (_e, { keyId, label, scope } = {}) => {
  try {
    const { settings, key } = updateGatewayKey(loadSettings(), keyId, { label, scope });
    saveSettings(settings);
    const status = await gatewayServer.status();
    return { ok: true, key, status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});
ipcMain.handle('sb:gatewayRevokeKey', async (_e, keyId) => {
  try {
    const next = revokeGatewayKey(loadSettings(), keyId);
    saveSettings(next);
    const status = await gatewayServer.status();
    noteStatusChange();
    return { ok: true, status };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

// T3 Code environments (Gateway tab). The tray and the `switchboard t3` command share
// core/t3env-run.js; one setup runs at a time, shared with the start-up refresh.
ipcMain.handle('sb:t3EnvState', async () => {
  try {
    // Each line carries core's words for its state (environmentStateView), so the window
    // draws them and decides nothing.
    const environments = currentT3Status().map((e) => ({ ...e, view: environmentStateView(e) }));
    return { ok: true, environments, distros: await wslDistrosCached(), local: process.platform === 'win32' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});
ipcMain.handle('sb:t3EnvSetup', async (_e, { targets = [], replaceSymlink = false } = {}) => {
  const lines = [];
  try {
    const res = await withT3Lock(async () => {
      const resolved = await resolveT3Targets(Array.isArray(targets) ? targets.map(String) : []);
      if (!resolved.length) return { ok: false, error: 'No environment to set up.' };
      const reports = await runT3Setup(resolved, { replaceSymlink: Boolean(replaceSymlink), onProgress: (l) => lines.push(l) });
      return { ok: reports.every((r) => r.ok), reports, lines };
    });
    if (res.busy) return { ok: false, error: 'A setup is already running.' };
    return res.value;
  } catch (e) {
    return { ok: false, error: String(e.message || e), lines };
  } finally {
    // A set-up environment changes whether lending being off needs the person, and what
    // its checks and sign-ins say.
    attention.recheckSoon();
  }
});
ipcMain.handle('sb:t3EnvForget', async (_e, targetId) => {
  try {
    forgetT3(String(targetId));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  } finally {
    attention.recheckSoon();
  }
});

// Local models (Tools tab): the Ollama server, its two models, giving them to T3 Code and the
// fallback. The same core functions as `switchboard t3 ollama` and `switchboard t3 setup
// --ollama-only`. The server is asked only when the page asks (on opening it and on Check),
// never on a timer; reading the page's state asks nothing over the network.
ipcMain.handle('sb:localModels', async () => localModelsState({ settings: loadSettings(), distros: await wslDistrosCached().catch(() => []), local: process.platform === 'win32' }));
// ipcMain.handle('sb:localModelsCheck', (_e, address) => checkOllama(typeof address === 'string' ? address : null));
// ipcMain.handle('sb:localModelsFallback', (_e, choice) => { try { return { ok: true, ...setOllamaFallback(choice) }; } catch (e) { return { ok: false, error: String(e.message || e) }; } });
// // The answer is kept for the status answer (keptOllamaCheck), which is redrawn at once if it
// // now reads differently, so a server the page found not working is counted without a run.
// ipcMain.handle('sb:localModelsCheck', async (_e, address) => {
//   const answer = await checkOllama(typeof address === 'string' ? address : null);
//   ollamaChecked = keptOllamaCheck(ollamaChecked, answer, loadSettings());
//   noteStatusChange();
//   return answer;
// });
// The answer goes to the page only: it is the result of a check just done, which the status
// answer does not count (a status run never asks the server, and a kept answer could be filed
// under the wrong address or outlive a server that is back). A typed address the check saves
// is a settings change, which starts a run of the checks by itself.
ipcMain.handle('sb:localModelsCheck', (_e, address) => checkOllama(typeof address === 'string' ? address : null));
// A model this computer cannot run is refused in the window's own words (a marked error,
// core/command-text.js), which the page shows in a message that stays.
ipcMain.handle('sb:localModelsFallback', (_e, choice) => {
  try {
    return { ok: true, ...setOllamaFallback(choice) };
  } catch (e) {
    if (isMarked(e)) return windowFailure(e);
    return { ok: false, error: String(e.message || e) };
  }
});
ipcMain.handle('sb:localModelsHandOver', (_e, targets) => handOverModels(targets));
// Remove and Clear on Use in T3 Code: only Switchboard's own record of adding the models goes,
// judged again from the settings as they are at the press (never forgetT3, which also drops a
// T3 Code environment set up for lending).
ipcMain.handle('sb:localModelsDrop', async (_e, targetId, how) => {
  try {
    return dropOllamaHandover(String(targetId), how, { distros: await wslDistrosCached().catch(() => []), local: process.platform === 'win32' });
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('sb:openPath', (_e, p) => shell.openPath(p));
