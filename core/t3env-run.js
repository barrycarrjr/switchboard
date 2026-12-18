import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSettings, saveSettings } from './settings.js';
import { distributePi, rememberOllamaHandover } from './ollama.js';
import { loadRegistry } from './accounts.js';
import { t3SettingsFile } from './t3colors.js';
import { detectGatewayHostIp, gatewayEnabledSettings, LENDING_SCOPE_WORDS } from './gateway-keys.js';
import { readWslDistros, inspectLaneLeaseCredential } from './gateway.js';
import {
  parseT3Target, setupT3Environment, rememberT3Environment, forgetT3Environment, keyForEnvironment, runScript,
  t3EnvironmentStatus, lendableClaudeAccounts, sha256, codexAccountsFor, inspectScript, parseInspect, signInsFor,
  codexSignInCommand, enabledAntigravityIds, rememberSignIns, rememberAttempt, LOCAL_TARGET,
} from './t3env.js';
import {
  setupLocalT3Environment, readLocalLeaseClient, currentLocalLeaseSha, inspectLocal, localCodexAccounts,
  localCodexSignInCommand, localWrapperFolders,
} from './t3local.js';

/**
 * The real-machine wiring for core/t3env.js, shared by the CLI (`switchboard t3 ...`) and the
 * tray's Gateway tab so the two cannot disagree.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
export const LEASE_SCRIPT_PATH = path.join(here, '..', 'bin', 'switchboard-lease');

export function readLeaseScript(file = LEASE_SCRIPT_PATH) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

/** The hash of the lease wrapper this Switchboard ships, or null when it cannot be read. */
export function currentLeaseSha() {
  try { return sha256(readLeaseScript()); } catch { return null; }
}

/**
 * Whether Antigravity is in use here, so other machines get it too: this machine's T3 has an
 * enabled Antigravity entry, or Switchboard has an Antigravity lane. Someone who never uses it
 * gets no Antigravity entry and no reminder to sign in.
 */
export function usesAntigravity({ t3File = t3SettingsFile(), settings = loadSettings() } = {}) {
  try {
    if (enabledAntigravityIds(JSON.parse(fs.readFileSync(t3File, 'utf8'))).length) return true;
  } catch { /* no T3 settings here */ }
  return (settings.lanes ?? []).some((l) => l?.harness === 'antigravity');
}

/** The broker's own lending rule, so setup offers exactly the accounts the broker will lend. */
function brokerCanLend(settings) {
  return (lane, account) => inspectLaneLeaseCredential(lane, account, settings).ready === true;
}

/**
 * Where targets reach the broker. A machine on the LAN needs the gateway on scope `lan`; the
 * scope is never widened from here (a scope a person chose stays as chosen, decided
 * 2026-11-01), so a narrower scope is reported as the reason instead.
 */
export function brokerAddresses(settings, { hostIp = null } = {}) {
  const gw = settings.gateway;
  const lanIp = hostIp ?? detectGatewayHostIp('lan');
  const lan = gw.scope === 'lan' && lanIp && lanIp !== '127.0.0.1' ? `http://${lanIp}:${gw.port}` : null;
  return {
    port: gw.port,
    scope: gw.scope,
    lanUrl: lan,
    wslUrls: [`http://127.0.0.1:${gw.port}`],
  };
}

// `wsl.exe --list` takes a moment and the Gateway tab redraws every few seconds, so the answer
// is kept for a minute. A listing that failed is kept as a failure (null), never as an empty
// list, so it is not shown as "no WSL"; it is kept for the same minute because a hung wsl.exe
// would otherwise be asked again, and waited on for five seconds, at every redraw.
let distroCache = { at: 0, list: null, read: false };

/**
 * The WSL distros, kept for a minute: a list, or null when wsl.exe could not be asked
 * (readWslDistros). `read` and `platform` are for tests.
 */
export async function wslDistrosRead({ now = Date.now(), maxAgeMs = 60000, platform = process.platform, read = readWslDistros } = {}) {
  if (platform !== 'win32') return [];
  if (!distroCache.read || now - distroCache.at > maxAgeMs) distroCache = { at: now, list: await read(), read: true };
  return distroCache.list;
}

/** The same, for the readers that need a list: a listing that failed reaches no distro. */
export async function wslDistrosCached(options = {}) {
  return (await wslDistrosRead(options)) ?? [];
}

/** Forget the kept listing (tests). */
export function forgetWslDistros() {
  distroCache = { at: 0, list: null, read: false };
}

/**
 * The two readings the Other places setup box needs that can fail: the T3 Code environments
 * (currentT3Status) and the WSL distros (wslDistrosRead, kept a minute). Either one that
 * failed is handed on as null, which the steps say could not be read, never as an empty list,
 * which they would say as none set up or no WSL. Decided here rather than in the main process
 * so a test holds it. `readT3` and `wsl` (wslDistrosRead's options) are for tests.
 */
export async function lendingReadings({ readT3 = () => currentT3Status(), wsl = {} } = {}) {
  let t3Environments = null;
  try { t3Environments = readT3(); } catch { t3Environments = null; }
  let wslDistros = null;
  try { wslDistros = await wslDistrosRead(wsl); } catch { wslDistros = null; }
  return { t3Environments, wslDistros };
}

/** Turn targets as typed (or `--all`) into parsed targets, with the WSL distros on this machine. */
export async function resolveTargets(specs, { all = false, settings = loadSettings(), wslDistros = null } = {}) {
  const distros = wslDistros ?? await wslDistrosCached();
  // By the remembered id, which is what was typed: this machine's is the bare word `local`, and
  // rebuilding it from kind and name ("local:this computer") names nothing and stopped --all.
  if (all) return Object.values(settings.t3Environments ?? {}).map((e) => parseT3Target(e.id, distros));
  if (!specs.length) return distros.map((d) => parseT3Target(`wsl:${d}`, distros));
  return specs.map((s) => parseT3Target(s, distros));
}

/**
 * Set up each target in turn and remember it. `onProgress(text)` gets a line as each target
 * starts and its steps when it ends. One target failing, even by an unexpected error, never
 * stops the others.
 */
export async function runT3Setup(targets, { ollamaOnly = false, replaceSymlink = false, prove = true, refreshOnly = false, onProgress = () => {}, run = runScript, hostIp = null, setupLocal = setupLocalT3Environment } = {}) {
  const origin = loadSettings().ollamaEndpoint;
  // Remembered so the window can say when each environment last got the models, and why the
  // last try did not finish. Only a note: a settings file that cannot be written (held by a
  // sync tool, or read-only) costs the note, said on that environment's report, and never the
  // install that already happened or the environments still to come.
  function remember(target, report, outcome) {
    try {
      saveSettings(rememberOllamaHandover(loadSettings(), target.id, { ...outcome, origin }));
    } catch (e) {
      report.notes = [...(report.notes ?? []), `Switchboard could not note this in its settings, so the window may not show it: ${String(e?.message || e)}`];
    }
  }
  async function addPi(target, report) {
    let outcome;
    try {
      if (!origin) throw new Error('Configure Ollama first with t3 ollama <url>.');
      report.ollama = await distributePi(target, origin, run);
      report.steps.push('Pi verified both Qwen models.');
      outcome = { ok: true };
    } catch (e) {
      report.ok = false;
      report.error = 'Ollama: ' + e.message;
      outcome = { ok: false, error: e.message };
    }
    // A run with no address saved changed nothing anywhere, so there is nothing to note.
    if (origin) remember(target, report, outcome);
  }
  if (ollamaOnly) {
    const reports = [];
    for (const target of targets) {
      onProgress('Setting up Pi on ' + target.id);
      const report = { target: target.id, ok: true, steps: [] };
      await addPi(target, report);
      reports.push(report);
    }
    return reports;
  }
  const leaseScript = readLeaseScript();
  const leaseSha = sha256(leaseScript);
  // This machine's own T3 runs the Node.js lease client; it is read only when it is needed.
  const localClient = targets.some((t) => t.kind === 'local') ? readLocalLeaseClient() : null;
  // The broker must be on for anything to borrow; turning it on keeps the chosen scope and port.
  if (!refreshOnly) {
    const enabled = gatewayEnabledSettings(loadSettings());
    if (!enabled.wasEnabled) {
      saveSettings(enabled.settings);
      onProgress(`Turned lending on (switchboard gateway enable). Who may connect: ${LENDING_SCOPE_WORDS[enabled.scope] ?? enabled.scope}; port ${enabled.port}.`);
    }
  }
  const addresses = brokerAddresses(loadSettings(), { hostIp });
  const registry = loadRegistry();
  const reports = [];
  for (const target of targets) {
    onProgress(`Setting up ${target.id} ...`);
    const blank = { target: target.id, ok: false, reached: false, steps: [], accounts: [], skipped: [], leftovers: [], proof: [], signIns: [] };
    let report;
    if (target.kind === 'ssh' && !addresses.lanUrl) {
      report = { ...blank, error: `Who may connect is set to ${LENDING_SCOPE_WORDS[addresses.scope] ?? addresses.scope}, so other computers on your network cannot reach Switchboard. Choose "${LENDING_SCOPE_WORDS.lan}" under Who may connect on Other places (switchboard gateway scope lan)` };
    } else if (target.kind === 'local') {
      try {
        report = await setupLocal({
          registry,
          loadSettings,
          saveSettings,
          canLend: brokerCanLend(loadSettings()),
          leaseClient: localClient,
          port: addresses.port,
          // The quota hub this machine's T3 already shows is usually the LAN address; without a
          // LAN scope it is the loopback one.
          hubUrl: addresses.lanUrl ?? `http://127.0.0.1:${addresses.port}`,
          codexAccounts: localCodexAccounts(registry),
          antigravity: usesAntigravity(),
          createKey: (s, label) => keyForEnvironment(s, label),
        }, { prove, refreshOnly });
      } catch (e) {
        report = { ...blank, error: `setup stopped on an unexpected error: ${String(e?.message || e)}` };
      }
    } else {
      try {
        report = await setupT3Environment(target, {
          registry,
          loadSettings,
          saveSettings,
          canLend: brokerCanLend(loadSettings()),
          leaseScript,
          port: addresses.port,
          brokerUrl: addresses.lanUrl,
          wslBrokerUrls: addresses.wslUrls,
          hubUrl: addresses.lanUrl,
          codexAccounts: codexAccountsFor(registry),
          antigravity: usesAntigravity(),
          createKey: (s, label) => keyForEnvironment(s, label),
          run: (t, script, opts) => run(t, script, opts),
        }, { replaceSymlink, prove, refreshOnly });
      } catch (e) {
        report = { ...blank, error: `setup stopped on an unexpected error: ${String(e?.message || e)}` };
      }
    }
    if (origin && !refreshOnly && report.ok) await addPi(target, report);
    for (const line of report.steps) onProgress(`  ${line}`);
    if (report.error) onProgress(`  Setup stopped: ${report.error}`);
    saveSettings(rememberT3Environment(loadSettings(), target, report, { leaseSha: target.kind === 'local' ? sha256(localClient) : leaseSha }));
    reports.push(report);
  }
  return reports;
}

/**
 * One setup at a time, shared by the CLI-free paths in the tray (the Gateway tab's buttons and
 * the start-up refresh), so two cannot write the same machine's files at once.
 */
let busy = false;
export async function withT3Lock(fn) {
  if (busy) return { busy: true };
  busy = true;
  try { return { busy: false, value: await fn() }; } finally { busy = false; }
}

/**
 * Give both models to the T3 Code environments named (`local`, `wsl:<distro>`, `ssh:<host>`),
 * leaving account lending alone: the window's Add the models to T3 Code, and the same run as
 * `switchboard t3 setup <targets> --ollama-only`. One T3 setup runs at a time, so a setup
 * already running is said rather than waited for.
 */
export async function handOverModels(specs, { resolve = resolveTargets, setup = runT3Setup, lock = withT3Lock } = {}) {
  // Refused before the names are resolved, because resolveTargets reads no names as "every
  // WSL distro" (the command line's rule for `t3 setup` with no target).
  if (!Array.isArray(specs) || !specs.length || specs.some((s) => typeof s !== 'string' || !s.trim())) {
    return { ok: false, error: 'No T3 Code environment was chosen.' };
  }
  try {
    const res = await lock(async () => {
      const targets = await resolve(specs.map((s) => s.trim()));
      if (!targets.length) return { ok: false, error: 'No T3 Code environment was chosen.' };
      const reports = await setup(targets, { ollamaOnly: true });
      return { ok: reports.every((r) => r.ok), reports };
    });
    if (res.busy) return { ok: false, error: 'A T3 Code setup is already running. Try again when it has finished.' };
    return res.value;
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

/**
 * The environments the start-up refresh acts on, from the status list: one whose lease wrapper
 * is older than this Switchboard, and this machine when its wrapper folders hold something
 * Switchboard does not write. The second matters most: a real Claude in such a folder is
 * started by T3 in the wrapper's place, on this machine's own sign-in, for as long as it lies
 * there, and no one is told.
 */
export function environmentsToRefresh(rows) {
  return rows.filter((e) => e.wrapperOld || e.foldersDirty);
}

/**
 * The tray's start-up refresh: every environment environmentsToRefresh names gets the current
 * wrappers and has its wrapper folders cleared, nothing more (see setupT3Environment's
 * refreshOnly: no key is made, T3's settings are not written, nothing is proved).
 * `status`, `setup` and `resolve` exist for tests.
 */
export async function refreshStaleT3Environments({ status = currentT3Status, setup = runT3Setup, resolve = resolveTargets } = {}) {
  const stale = environmentsToRefresh(status());
  if (!stale.length) return [];
  const res = await withT3Lock(async () => setup(await resolve(stale.map((e) => e.id)), { refreshOnly: true }));
  return res.value ?? [];
}

/** Stop listing and checking an environment. Nothing on the machine itself is touched. */
export function forgetT3(targetId) {
  saveSettings(forgetT3Environment(loadSettings(), targetId));
}

/**
 * What is in this machine's wrapper folders, for the status list and Health, or null when this
 * machine's own T3 was never set up (there is then nothing to look at, and nothing is read).
 * `home` exists for tests.
 */
export function currentLocalWrapperFolders(settings = loadSettings(), home = undefined) {
  return settings?.t3Environments?.[LOCAL_TARGET.id] ? localWrapperFolders(home) : null;
}

/**
 * What Health is told about T3 environments from this machine, under runChecks' own names. It
 * is gathered here so the CLI and the tray cannot hand Health different facts. `home` exists
 * for tests.
 */
// export function t3HealthInputs({ settings = loadSettings(), home = undefined } = {}) {
//   return { t3LeaseSha: currentLeaseSha(), t3LocalFolders: currentLocalWrapperFolders(settings, home) };
// }
// The environments are judged here exactly as Other places judges them (currentT3Status), so
// Health's check and the page's "Out of date" read the same facts: the Codex accounts,
// Antigravity, lending's port and address and this computer's own lease command too.
export function t3HealthInputs({ settings = loadSettings(), registry = loadRegistry(), home = undefined } = {}) {
  const localFolders = currentLocalWrapperFolders(settings, home);
  // A list that cannot be worked out (settings without lending's part) leaves the check to
  // judge the environments itself, as it did before, rather than failing every check.
  let t3Environments = null;
  try { t3Environments = currentT3Status({ settings, registry, home, localFolders }); } catch { t3Environments = null; }
  return { t3LeaseSha: currentLeaseSha(), t3LocalFolders: localFolders, t3Environments };
}

/**
 * The status list with the facts it is judged against filled in from this machine. `home`
 * exists for tests.
 */
export function currentT3Status({ hostIp = null, settings = loadSettings(), registry = loadRegistry(), antigravity = null, home = undefined, localFolders = currentLocalWrapperFolders(settings, home) } = {}) {
  const addresses = brokerAddresses(settings, { hostIp });
  const lendableIds = lendableClaudeAccounts(registry, settings, { canLend: brokerCanLend(settings) }).lendable.map((a) => a.id);
  const codexIds = codexAccountsFor(registry).map((a) => a.id);
  return t3EnvironmentStatus(settings, {
    leaseSha: currentLeaseSha(), localLeaseSha: currentLocalLeaseSha(), localFolders, lendableIds, codexIds, antigravity: antigravity ?? usesAntigravity({ settings }),
    port: addresses.port, brokerUrl: addresses.lanUrl,
  });
}

// One allowance for asking a machine, shared by status, sign-in and setup's inspection: up to
// 60 s to connect and answer, plus up to 15 s for each Codex account's own status check.
const askTimeoutMs = (codexAccounts) => 60000 + 20000 * codexAccounts.length;

/**
 * Ask one machine which of its Codex and Antigravity sign-ins are done. Read-only: nothing is
 * written there and nothing is borrowed. Returns { inspected, signIns, askedAt }, or
 * { error } when the machine did not answer or its T3 settings could not be read (a reading
 * then would drop the Antigravity line, so none is taken).
 */
export async function checkT3SignIns(target, { run = runScript, codexAccounts, antigravity, inspectHere = inspectLocal }) {
  const askedAt = Date.now();
  if (target.kind === 'local') {
    // This machine's accounts are asked in their own folders, not under ~/.codex-t3.
    const ids = new Set(codexAccounts.map((a) => a.id));
    const here = localCodexAccounts(loadRegistry()).filter((a) => ids.has(a.id));
    const inspected = await inspectHere({ codexAccounts: here });
    if (antigravity && (!inspected.t3 || inspected.settingsError)) return { error: `its T3 settings could not be read${inspected.settingsError ? ` (${inspected.settingsError})` : ''}` };
    const signIns = signInsFor(target, inspected, here, { antigravityIds: antigravity ? enabledAntigravityIds(inspected.settings) : null });
    return { inspected, signIns, askedAt, codexAccounts: here };
  }
  const res = await run(target, inspectScript({ codexHomes: codexAccounts.map((a) => a.relHome), antigravity: Boolean(antigravity), wsl: target.kind === 'wsl' }), { timeoutMs: askTimeoutMs(codexAccounts) });
  const inspected = parseInspect(res.stdout);
  if (!inspected) return { error: (res.stderr || '').trim().split(/\r?\n/).filter(Boolean).pop() || 'no answer' };
  if (antigravity && (!inspected.t3 || inspected.settingsError)) return { error: `its T3 settings could not be read${inspected.settingsError ? ` (${inspected.settingsError})` : ''}` };
  const signIns = signInsFor(target, inspected, codexAccounts, { antigravityIds: antigravity ? enabledAntigravityIds(inspected.settings) : null });
  return { inspected, signIns, askedAt };
}

/**
 * Save a reading or a failed attempt for one remembered environment, re-reading the settings
 * file first and writing only when that environment is in it, so a file that could not be read
 * at that moment is never replaced by defaults.
 */
function saveReading(targetId, outcome) {
  const settings = loadSettings();
  if (!settings.t3Environments?.[targetId]) return;
  const next = outcome.signIns
    ? rememberSignIns(settings, targetId, outcome.signIns, { now: outcome.askedAt })
    : rememberAttempt(settings, targetId, outcome.error);
  if (next !== settings) saveSettings(next);
}

/**
 * `switchboard t3 sign-in <target>`: Codex's one-time device-code sign-in for every Codex
 * account that is not signed in on that machine yet, each attached to this terminal so the code
 * and link show. Antigravity's sign-in lives inside T3 and is only reported. Every reading it
 * takes is saved, so the remembered list is current; if the machine cannot be asked afterwards,
 * the list is left as it was and that is said. Returns the Codex rows (what this command acts
 * on) and the Antigravity row separately. `spawnImpl`, `run` and `resolve` exist for tests.
 */
export async function runT3SignIn(targetSpec, { onProgress = () => {}, spawnImpl = spawn, run = runScript, resolve = resolveTargets, antigravity = null } = {}) {
  const [target] = await resolve([targetSpec]);
  const codexAccounts = codexAccountsFor(loadRegistry());
  const wantAntigravity = antigravity ?? usesAntigravity();
  if (!codexAccounts.length) onProgress('Switchboard knows no Codex account, so there is nothing to sign in.');
  const ask = () => checkT3SignIns(target, { run, codexAccounts, antigravity: wantAntigravity });
  let reading = await ask();
  if (reading.error) throw new Error(`could not read ${target.id}: ${reading.error}`);
  saveReading(target.id, reading);
  const todo = reading.signIns.filter((x) => x.provider === 'codex' && x.state === 'needs-sign-in');
  if (codexAccounts.length && !reading.inspected.codexBin) onProgress(target.kind === 'local' ? 'Codex is not installed on this computer; install it first (npm install -g @openai/codex).' : `Codex is not installed on ${target.id}; install it there first (sudo npm install -g @openai/codex, or without sudo where npm installs into your home folder).`);
  else if (codexAccounts.length && !todo.length) onProgress(`Every Codex account is already signed in on ${target.id}.`);
  for (const item of todo) {
    const acc = (reading.codexAccounts ?? codexAccounts).find((a) => a.id === item.account);
    // Codex refuses a CODEX_HOME that does not exist yet.
    if (target.kind === 'local') fs.mkdirSync(acc.absHome, { recursive: true });
    else await run(target, `set -u\nmkdir -p "$HOME/${acc.relHome}"\n`, { timeoutMs: 30000 });
    onProgress(`Signing in ${item.what} on ${target.id}. Codex shows a link and a code: open the link in your browser and enter the code. (Device code sign-in must be on in ChatGPT: Settings, Security.)`);
    const launch = target.kind === 'local'
      ? localCodexSignInCommand(reading.inspected.codexBin, acc)
      : codexSignInCommand(target, { codexBin: reading.inspected.codexBin, home: reading.inspected.home, relHome: acc.relHome });
    const { file, args } = launch;
    const code = await new Promise((done) => {
      const child = spawnImpl(file, args, { stdio: 'inherit', ...(launch.env ? { env: launch.env } : {}), ...(launch.shell ? { shell: true } : {}) });
      child.on('error', () => done(null));
      child.on('close', (c) => done(c));
    });
    onProgress(code === 0 ? `  ${item.what}: done.` : `  ${item.what}: the sign-in did not finish (exit ${code ?? 'unknown'}).`);
  }
  if (todo.length) {
    const again = await ask();
    if (again.error) onProgress(`Could not ask ${target.id} again (${again.error}), so its saved list of missing sign-ins was left as it was.`);
    else {
      reading = again;
      saveReading(target.id, again);
    }
  }
  for (const x of reading.signIns.filter((y) => y.state !== 'signed-in')) onProgress(`${x.state === 'unknown' ? 'Could not tell' : 'Still to sign in'}: ${x.what} (${x.how})`);
  return { codex: reading.signIns.filter((x) => x.provider === 'codex'), antigravity: reading.signIns.find((x) => x.provider === 'antigravity') ?? null };
}

/**
 * `switchboard t3 status`: every remembered environment, with its sign-ins asked of the
 * machine itself, all machines at once. Each answer is saved (so `--saved` and the Gateway tab
 * show it afterwards, with its age); a machine that does not answer keeps its saved reading,
 * gets the failed attempt and its reason recorded, and is marked as not reached. When there is
 * nothing to ask (no Codex account and Antigravity not in use) no machine is contacted.
 * `run` exists for tests.
 */
export async function liveT3Status({ run = runScript, antigravity = null } = {}) {
  const settings = loadSettings();
  const envs = Object.entries(settings.t3Environments ?? {});
  if (!envs.length) return [];
  const registry = loadRegistry();
  const codexAccounts = codexAccountsFor(registry);
  const useAg = antigravity ?? usesAntigravity({ settings });
  const reached = new Map();
  if (codexAccounts.length || useAg) {
    // Targets come from what was remembered, keyed by the remembered id, so a reading always
    // lands on the record it belongs to.
    const outcomes = await Promise.all(envs.map(([, e]) => checkT3SignIns({ id: e.id, kind: e.kind, name: e.name }, { run, codexAccounts, antigravity: useAg })
      .catch((err) => ({ error: String(err?.message || err) }))));
    envs.forEach(([id], i) => {
      saveReading(id, outcomes[i]);
      reached.set(id, outcomes[i].error ? outcomes[i].error : true);
    });
  } else {
    envs.forEach(([id]) => {
      saveReading(id, { signIns: [], askedAt: Date.now() });
      reached.set(id, true);
    });
  }
  return currentT3Status({ registry, antigravity: useAg }).map((e) => {
    const r = reached.get(e.id);
    // The failed attempt and its reason are already in the detail, from the saved record.
    return { ...e, reached: r === true };
  });
}
