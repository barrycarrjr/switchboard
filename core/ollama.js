import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDir, samePath, writeJsonAtomic } from './paths.js';
import { loadSettings, saveSettings } from './settings.js';
import { t3SettingsFile } from './t3colors.js';

// These lanes require an explicit choice. They never enter the account failover pool.
export const ollamaLanes = ['14b', '7b'].map(size => ({
  id: 'qwen-' + size, harness: 'pi', provider: 'ollama-vm',
  model: 'qwen2.5-coder:' + size + '-t3', name: 'Qwen2.5-Coder ' + size.toUpperCase(),
}));

export function endpoint(value) {
  if (!value) throw new Error('Configure Ollama first with t3 ollama <url>.');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.search || url.hash || !/^\/(v1\/?)?$/.test(url.pathname)) {
    throw new Error('Use an HTTP or HTTPS Ollama address without credentials or parameters.');
  }
  return url.origin;
}

/**
 * How `switchboard run` reads the words after `--` for a Pi model, the one judge for both
 * --fallback-lane and the saved fallback. `prompt` is what --fallback-lane has always taken:
 * the words joined, as long as the first is not a flag. --fallback-lane hands that same joined
 * prompt to an account lane too, so a tool's name or a flag inside it means nothing to either.
 *
 * `plain` is the narrower shape the saved fallback needs, because a run without
 * --fallback-lane hands its words to the account's tool one by one: `run -- mcp list` is
 * Claude Code's `mcp list` command on an account, and it must not become a prompt on Pi when
 * no account is free. Only one argument that holds more than one word, and does not start
 * with a dash, reads the same to every tool and to Pi: the tool gets it as one prompt, never
 * as its own command name or flag.
 */
export function promptAfterDashes(rest) {
  const words = Array.isArray(rest) ? rest.map(String) : [];
  const prompt = words[0] && !words[0].startsWith('-') ? words.join(' ') : null;
  const only = words.length === 1 ? words[0].trim() : '';
  return { prompt, plain: Boolean(only) && !only.startsWith('-') && /\s/.test(only) };
}

export function qwenChoice(args) {
  if (!['--lane', '--fallback-lane'].includes(args[0])) return null;
  const id = args[1];
  const lane = ollamaLanes.find(l => l.id === id);
  const { prompt } = promptAfterDashes(args.slice(3));
  if (!lane || args[2] !== '--' || prompt === null) {
    throw new Error('Usage: run [--lane|--fallback-lane] <qwen-7b|qwen-14b> -- <prompt>');
  }
  return { lane, fallback: args[0] === '--fallback-lane', prompt };
}

/** Where setup puts this computer's own Pi and its model list (installPi writes the same). */
export function piFolder(home = os.homedir()) {
  return path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
}

// The command line's words for a Pi on this computer that is missing or set up for another
// address; runQwen has always said the second.
const LOCAL_PI_FIX = 'Run t3 setup local --ollama-only first.';

/**
 * Whether this computer's own Pi has both models for this server address, the test runQwen
 * makes before it starts Pi: its model list exists and points at that address. A local file
 * read, never the network. `reason` is not-set (no address), missing (no model list here) or
 * older (set up for another address); `message` is what the command line prints for it.
 */
export function localPiState(value, { home = os.homedir() } = {}) {
  let origin;
  try {
    origin = endpoint(value);
  } catch (e) {
    return { ready: false, reason: 'not-set', message: e.message };
  }
  let models = null;
  try {
    models = JSON.parse(fs.readFileSync(path.join(piFolder(home), 'agent', 'models.json'), 'utf8'));
  } catch {
    return { ready: false, reason: 'missing', message: 'This computer does not have the models yet. ' + LOCAL_PI_FIX };
  }
  if (models?.providers?.['ollama-vm']?.baseUrl !== origin + '/v1') {
    return { ready: false, reason: 'older', message: 'This computer has the models for another server address. ' + LOCAL_PI_FIX };
  }
  return { ready: true, reason: null, message: null };
}

/**
 * Whether T3 Code's own settings on this computer carry the Ollama VM entry setup writes, the
 * second fact an add here leaves behind (Pi's model list is the first, and is written before
 * this one). Read the way the installer reads them (installPi: `.t3/userdata/settings.json` in
 * the home folder, an object) and the entry taken as the installer takes one already there
 * (mergePi: driver pi, started through this computer's own Pi). A file read only, never a
 * write. `t3` is listed, not-listed (a settings file without that entry) or not-found (no
 * settings file T3 Code could have written, so T3 Code may not be installed here).
 */
export function localT3State({ home = os.homedir() } = {}) {
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(t3SettingsFile(home), 'utf8'));
  } catch {
    return { t3: 'not-found' };
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { t3: 'not-found' };
  const entry = settings.providerInstances?.pi_sb_ollama;
  const binary = entry?.config?.binaryPath;
  const ours = ['pi.cmd', 'pi.js'].some(name => samePath(binary, path.join(piFolder(home), name)));
  return { t3: entry?.driver === 'pi' && ours ? 'listed' : 'not-listed' };
}

export async function runQwen(value, { lane, prompt }, { execute = spawnSync, request = fetch, home = os.homedir() } = {}) {
  const origin = endpoint(value);
  const base = piFolder(home);
  // A missing model list was a raw "ENOENT ... models.json"; both cases now say what to run.
  if (!localPiState(origin, { home }).ready) throw new Error(LOCAL_PI_FIX);
  const [status] = await checkModels(origin, [lane], request);
  if (!status.available) throw new Error('Missing model: ' + lane.model);
  const result = execute('node', [path.join(base, 'pi.js'), '--offline', '--no-session', '--model',
    lane.provider + '/' + lane.model, '-p', prompt], { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export async function checkModels(origin, lanes, request = fetch) {
  async function models(route) {
    const response = await request(origin + route, { redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error(route + ' returned HTTP ' + response.status);
    return (await response.json()).models.map(m => m.name);
  }
  const installed = await models('/api/tags');
  const warm = await models('/api/ps').catch(() => null);
  return lanes.map(l => ({ ...l, available: installed.includes(l.model), warm: warm?.includes(l.model) ?? null }));
}

/**
 * One word for what a check found about one model: missing (not on the server), warm (the
 * server has it loaded), available (on the server, not loaded) or unknown (on the server, and
 * the server did not say whether it is loaded). The command line and the window word these
 * four themselves; the four are decided here once.
 */
export function modelState(lane) {
  if (!lane.available) return 'missing';
  if (lane.warm == null) return 'unknown';
  return lane.warm ? 'warm' : 'available';
}

// Node's codes for a connection that nothing at that address took.
const NOTHING_ANSWERED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN',
  'EADDRNOTAVAIL', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);
// What OpenSSL says when https is spoken to a server that answers in plain http, as Ollama
// does unless someone put https in front of it.
const PLAIN_HTTP_ANSWER = new Set(['ERR_SSL_PACKET_LENGTH_TOO_LONG', 'ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_HTTP_REQUEST']);
const CERTIFICATE_REFUSED = new Set(['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID']);

/**
 * Why a check of the server failed, as one kind the window can word: timeout (no answer in
 * time), refused (it answered with an HTTP error), unreachable (nothing answered), redirect (it
 * answered by sending the request elsewhere), plain-http (https was typed for a server that
 * answers in plain http), certificate (an https server whose certificate was not accepted),
 * failed (the connection failed some other way) or unexpected (it answered, but not with
 * Ollama's model list). fetch reports every connection failure as "fetch failed", so the kind
 * is read from its cause: Node's error code, or undici's exact words for a redirect.
 */
export function problemKind(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (/^\/api\/(tags|ps) returned HTTP \d{3}$/.test(String(error?.message ?? ''))) return 'refused';
  if (error instanceof TypeError && error.message === 'fetch failed') {
    const cause = error.cause;
    if (!cause) return 'unreachable';
    if (cause.message === 'unexpected redirect') return 'redirect';
    const code = String(cause.code ?? '');
    if (NOTHING_ANSWERED.has(code)) return 'unreachable';
    if (PLAIN_HTTP_ANSWER.has(code)) return 'plain-http';
    if (CERTIFICATE_REFUSED.has(code)) return 'certificate';
    return 'failed';
  }
  return 'unexpected';
}

/**
 * Check the Ollama server, and save a typed address once both models are on it: the one rule
 * for `switchboard t3 ollama [url]` and the window's Check and Check and save. With no address
 * typed it checks the saved one and saves nothing. It never throws: a failure comes back as
 * `problem` ({ kind, message }), where kind is not-set, address, save (the server has both
 * models, but the address could not be written to Switchboard's settings) or one of
 * problemKind's, and message is the text the command line has always printed for it.
 */
export async function checkOllama(value, { load = loadSettings, save = saveSettings, request = fetch, now = () => Date.now() } = {}) {
  // Any string is a typed address, handed to endpoint() as given: a blank one has always been
  // refused ("Configure Ollama first", or "Invalid URL"), never read as "check the saved one",
  // so a script whose address variable came out empty still stops.
  const typed = typeof value === 'string' ? value : null;
  const saved = load().ollamaEndpoint ?? null;
  const base = { typed: typed !== null, origin: null, lanes: [], states: {}, complete: false, saved: false };
  let origin;
  try {
    origin = endpoint(typed ?? saved);
  } catch (e) {
    return { ...base, ok: false, checkedAt: now(), problem: { kind: typed !== null || saved ? 'address' : 'not-set', message: e.message } };
  }
  let lanes;
  try {
    lanes = await checkModels(origin, ollamaLanes, request);
  } catch (e) {
    const status = /HTTP (\d{3})$/.exec(String(e?.message ?? ''))?.[1];
    return { ...base, ok: false, origin, checkedAt: now(), problem: { kind: problemKind(e), message: String(e?.message ?? e), status: status ? Number(status) : null } };
  }
  const complete = lanes.every(l => l.available);
  const states = Object.fromEntries(lanes.map(l => [l.id, modelState(l)]));
  if (typed === null || !complete) return { ...base, ok: true, origin, lanes, states, complete, saved: false, checkedAt: now() };
  // Saved outside the check, so a settings file that cannot be written (held by a sync tool,
  // or read-only) is said as that, kind `save`, and never read as something the server did.
  // The message stays the one the command line has always printed for it.
  try {
    save({ ...load(), ollamaEndpoint: origin });
  } catch (e) {
    return { ...base, ok: false, origin, lanes, states, complete, checkedAt: now(), problem: { kind: 'save', message: String(e?.message ?? e), status: null } };
  }
  return { ...base, ok: true, origin, lanes, states, complete, saved: true, checkedAt: now() };
}

/** The model `switchboard run` turns to when no account can start a run savedFallbackChoice takes, or null: off. */
export function savedFallback(settings) {
  const id = settings?.ollamaFallback;
  return ollamaLanes.some(l => l.id === id) ? id : null;
}

/**
 * Whether a fallback model can be chosen on this computer, and why not. The fallback runs Pi
 * here, against the saved server, so it needs a saved address and this computer's own Pi set
 * up for it (localPiState); a choice that could never run would only look set. Off can always
 * be chosen. `reason` is not-set, missing or older; `message` is the command line's words.
 */
export function fallbackAvailability(settings, { home = os.homedir() } = {}) {
  if (!settings?.ollamaEndpoint) return { can: false, reason: 'not-set', message: 'Configure Ollama first with t3 ollama <url>.' };
  const pi = localPiState(settings.ollamaEndpoint, { home });
  return pi.ready ? { can: true, reason: null, message: null } : { can: false, reason: pi.reason, message: pi.message };
}

/**
 * The saved fallback and whether it can run on this computer now: the one answer every
 * description of it reads (the Local models page, the Switching list, dry-run, `t3 ollama
 * fallback`, `t3 ollama <url>`) and the one `switchboard run` obeys, so a choice that cannot
 * run is said the same way everywhere. `can`, `reason` and `message` are fallbackAvailability's,
 * also when the fallback is off (then they say whether a model could be chosen).
 */
export function savedFallbackNow(settings, { home = os.homedir() } = {}) {
  const id = savedFallback(settings);
  const can = fallbackAvailability(settings, { home });
  return { fallback: id, lane: id ? ollamaLanes.find(l => l.id === id) : null, ...can };
}

/**
 * The command line's line for a chosen fallback that cannot run here now, or null when none is
 * chosen or it can run: printed by dry-run, run, `t3 ollama fallback` and `t3 ollama <url>`.
 */
export function fallbackCannotRunLine(now) {
  if (!now?.fallback || now.can) return null;
  return 'Fallback: ' + now.fallback + ' is chosen, but cannot run on this computer now: ' + now.message;
}

/**
 * Choose that model, or switch it off ('off'), for the window and `t3 ollama fallback` alike.
 * Only the exact words are taken: a blank or unknown choice is refused rather than read as
 * off. A model is refused, with fallbackAvailability's words, until this computer can run it.
 */
export function setOllamaFallback(choice, { load = loadSettings, save = saveSettings, home = os.homedir() } = {}) {
  const known = ['off', ...ollamaLanes.map(l => l.id)];
  if (typeof choice !== 'string' || !known.includes(choice)) {
    throw new Error('Choose ' + ollamaLanes.map(l => l.id).join(', ') + ' or off.');
  }
  const id = choice === 'off' ? null : choice;
  const settings = load();
  if (id !== null) {
    const can = fallbackAvailability(settings, { home });
    if (!can.can) throw new Error(can.message);
  }
  save({ ...settings, ollamaFallback: id });
  return { fallback: id };
}

/**
 * What `switchboard run` hands to the saved model when no account can start it: only a run
 * that is nothing but `-- "<prompt of more than one word>"` (promptAfterDashes's plain
 * shape), because any other run option (a spec, an account, --quiet) or any word a tool reads
 * as its own command or flag means something else on an account. Null when it is off or the
 * run is not that shape; an explicit --lane or --fallback-lane is read by qwenChoice before
 * this and always wins.
 */
export function savedFallbackChoice(settings, args) {
  const id = savedFallback(settings);
  if (!id || args[0] !== '--' || !promptAfterDashes(args.slice(1)).plain) return null;
  return { lane: ollamaLanes.find(l => l.id === id), fallback: true, prompt: args[1] };
}

/**
 * The run arguments `switchboard dry-run` was given, without its own flags (--json,
 * --with-token), so savedFallbackChoice judges them exactly as `switchboard run` would.
 */
export function runArgsOfDryRun(args) {
  const cut = args.indexOf('--');
  const head = (cut < 0 ? args : args.slice(0, cut)).filter(a => a !== '--json' && a !== '--with-token');
  return cut < 0 ? head : [...head, ...args.slice(cut)];
}

/**
 * Remember what giving the models to one T3 Code environment did: when, whether it finished,
 * for which server address, and why it did not. It says what Switchboard did, not what is
 * there now, so the window words it as "added", with its age.
 */
export function rememberOllamaHandover(settings, targetId, { ok, error = null, origin = null }, now = Date.now()) {
  const all = settings?.ollamaHandovers && typeof settings.ollamaHandovers === 'object' && !Array.isArray(settings.ollamaHandovers)
    ? settings.ollamaHandovers : {};
  return { ...settings, ollamaHandovers: { ...all, [targetId]: { at: now, ok: Boolean(ok), origin, error: ok ? null : String(error ?? 'did not finish') } } };
}

const TARGET_ORDER = { local: 0, wsl: 1, ssh: 2 };

/** The words for one T3 Code environment, as the Other places tab offers them. */
function targetLabel(target) {
  if (target.kind === 'local') return 'This computer';
  if (target.kind === 'wsl') return 'WSL: ' + target.name;
  return 'Another computer: ' + target.name;
}

/**
 * An environment id as setup remembers it (`local`, `wsl:<distro>`, `ssh:<host>`, the ids
 * parseT3Target makes), as kind and name, or null for anything else.
 */
function targetFromId(id) {
  if (id === 'local') return { id, kind: 'local', name: 'this computer' };
  const m = /^(wsl|ssh):(.+)$/.exec(String(id));
  return m ? { id, kind: m[1], name: m[2] } : null;
}

/**
 * Everything the window's Local models page shows that needs no network: the saved server
 * address, the chosen fallback and whether one can be chosen here, the two models, and each
 * T3 Code environment it can give them to. Those are the environments set up before (as
 * `t3 setup --all` takes them), every environment Switchboard has given the models to (also
 * from `t3 setup <target> --ollama-only`, which sets nothing else up), and this computer and
 * each WSL distro found, which T3 Code may or may not be in.
 *
 * `handover` is Switchboard's own record of the last time it gave that environment the
 * models, or null when it has none: then whether they are there is not known (0.36.11 gave
 * them out and kept no record). This computer is the exception: `here` is core's own reading
 * of the two facts an add here leaves, the ones the installer itself checks. `pi` says whether
 * its Pi has both models for the saved address (with `reason` not-set, missing or older when
 * not), the very fact that decides whether the fallback can run (fallbackAvailable), so the two
 * can never disagree; the fallback runs Pi alone and needs nothing more. `t3` says whether T3
 * Code's own settings here carry the Ollama VM entry (localT3State). `ready`, both models here
 * for T3 Code, needs both: Pi's list is written before T3 Code's entry, so an add that stopped
 * between them, or a T3 Code set up again since, leaves Pi ready and T3 Code without them.
 *
 * `suggested` marks the ones known to lack both models for the saved address where T3 Code is
 * known to be there: for this computer `here` says so and it was set up, given the models
 * before, holds them for an older address, or has Pi ready while T3 Code's settings here lack
 * the entry; elsewhere the record says the models were added for another address. Never one
 * with no record, and never one whose last try failed, whatever
 * kind of row it is: a failed try says nothing about T3 Code being there (a computer without it
 * would be tried again on every add), so it is offered again but never ticked for the person.
 * `onlyRecord` marks one listed for no reason but Switchboard's record. `dropRecord` says what
 * the window may do with that record alone (dropOllamaHandover): `remove` for a row listed only
 * because of it, `clear` for any other row whose last try failed, else null. `home` exists for
 * tests.
 */
export function localModelsState({ settings, distros = [], local = false, home = os.homedir() }) {
  const endpointNow = settings?.ollamaEndpoint || null;
  const handovers = settings?.ollamaHandovers && typeof settings.ollamaHandovers === 'object' && !Array.isArray(settings.ollamaHandovers)
    ? settings.ollamaHandovers : {};
  const known = Object.values(settings?.t3Environments ?? {}).filter(e => e && typeof e.id === 'string')
    .map(e => ({ id: e.id, kind: e.kind, name: e.name, setUp: true }));
  const ids = new Set(known.map(t => t.id));
  const found = [
    ...(local ? [{ id: 'local', kind: 'local', name: 'this computer' }] : []),
    ...distros.map(d => ({ id: 'wsl:' + d, kind: 'wsl', name: d })),
  ].filter(t => !ids.has(t.id));
  for (const t of found) ids.add(t.id);
  // Listed for no reason but the record: neither set up nor found on this computer.
  const recorded = Object.keys(handovers).map(targetFromId).filter(t => t && !ids.has(t.id));
  // One reading of this computer's Pi, for its row and for the fallback alike, and of T3
  // Code's settings here for the row only.
  const now = savedFallbackNow(settings, { home });
  const { t3 } = localT3State({ home });
  const here = { ready: now.can && t3 === 'listed', pi: now.can, reason: now.reason, t3 };
  const targets = [
    ...known,
    ...recorded.map(t => ({ ...t, setUp: false, onlyRecord: true })),
    ...found.map(t => ({ ...t, setUp: false })),
  ]
    .sort((a, b) => (TARGET_ORDER[a.kind] ?? 3) - (TARGET_ORDER[b.kind] ?? 3) || String(a.name).localeCompare(String(b.name)))
    .map(t => {
      const h = handovers[t.id];
      const handover = h && typeof h === 'object'
        ? { at: Number(h.at) || null, ok: h.ok === true, error: h.error ?? null, current: Boolean(endpointNow) && h.origin === endpointNow }
        : null;
      const onlyRecord = t.onlyRecord === true;
      const failed = Boolean(handover) && !handover.ok;
      let suggested;
      if (!endpointNow || failed) {
        suggested = false;
      } else if (t.kind === 'local') {
        suggested = !here.ready && (t.setUp || Boolean(handover) || here.reason === 'older' || (here.pi && here.t3 === 'not-listed'));
      } else {
        suggested = Boolean(handover) && !handover.current;
      }
      const dropRecord = onlyRecord ? 'remove' : failed ? 'clear' : null;
      return { ...t, onlyRecord, label: targetLabel(t), handover, ...(t.kind === 'local' ? { here } : {}), suggested, dropRecord };
    });
  return {
    endpoint: endpointNow,
    fallback: now.fallback,
    fallbackAvailable: { can: now.can, reason: now.reason },
    models: ollamaLanes.map(({ id, name, model }) => ({ id, name, model })),
    targets,
  };
}

/**
 * Drop Switchboard's own record of giving the models to one environment, and nothing else: no
 * T3 Code environment, no lending setup, nothing on that computer. The window's Remove (`how`
 * `remove`, a row listed only because of that record) and Clear (`clear`, a row whose last try
 * failed). The settings are read again here, at the press, and the row is judged again by
 * localModelsState, so a page drawn before a change cannot reach further than its button says:
 * a row set up on Other places since then is not removed, and a try that has since finished is
 * not cleared. A record already gone (pressed twice) is not an error. `distros` and `local` are
 * what the page is drawn with; the rest exist for tests.
 */
export function dropOllamaHandover(targetId, how, { distros = [], local = false, load = loadSettings, save = saveSettings, home = os.homedir() } = {}) {
  if (how !== 'remove' && how !== 'clear') throw new Error('Say remove or clear.');
  const settings = load();
  const target = localModelsState({ settings, distros, local, home }).targets.find(t => t.id === targetId);
  if (!target?.handover) return { ok: true, dropped: false };
  if (how === 'remove' && !target.onlyRecord) {
    const why = target.setUp ? 'is now set up on Other places' : 'was found on this computer';
    return { ok: false, error: `${target.label} ${why}, so it stays on this list. Nothing was removed.` };
  }
  if (how === 'clear' && target.handover.ok) {
    return { ok: false, error: `The last try on ${target.label} has since finished, so there is no failed try to clear.` };
  }
  const notes = { ...settings.ollamaHandovers };
  delete notes[targetId];
  save({ ...settings, ollamaHandovers: notes });
  return { ok: true, dropped: true };
}

export function mergePi(settings, binaryPath, previousPath = binaryPath) {
  const key = 'pi_sb_ollama';
  const providers = settings.providerInstances ?? {};
  const prefs = settings.providerModelPreferences ?? {};
  const old = providers[key];
  if (providers.pi_ollama_vm || (old && (old.driver !== 'pi' || ![binaryPath, previousPath].includes(old.config?.binaryPath))) ||
      (!old && prefs[key])) throw new Error('Existing Ollama settings need manual review.');
  const hidden = new Set([...(prefs[key]?.hiddenModels ?? []), 'default']);
  return {
    ...settings,
    providerInstances: { ...providers, [key]: {
      ...old, driver: 'pi', displayName: 'Ollama VM', enabled: old?.enabled ?? true, usageAccess: 'allowed',
      config: { ...old?.config, binaryPath, launchArgs: '--offline --exclude-tools mcp__t3-code__*', customModels: [] },
    } },
    providerModelPreferences: { ...prefs, [key]: { ...prefs[key], hiddenModels: [...hidden] } },
  };
}

// This runs on the target so a machine without a route to the VM stays untouched.
async function installPi(origin, lanes, extension) {
  const status = await checkModels(origin, lanes);
  const missing = status.filter(l => !l.available);
  if (missing.length) throw new Error('Missing models: ' + missing.map(l => l.model).join(', '));
  const home = os.homedir();
  const base = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
  const agent = path.join(base, 'agent');
  const launcher = path.join(base, 'pi.js');
  const file = path.join(home, '.t3', 'userdata', 'settings.json');
  const read = f => fs.readFileSync(f, 'utf8');
  const raw = read(file);
  const settings = JSON.parse(raw);
  for (const item of [settings, settings?.providerInstances, settings?.providerModelPreferences]) {
    if (item !== undefined && (!item || typeof item !== 'object' || Array.isArray(item))) throw new Error('Invalid T3 settings.');
  }
  const binary = process.platform === 'win32' ? path.join(base, 'pi.cmd') : launcher;
  const next = mergePi(settings, binary, launcher);
  const marker = path.join(base, '.switchboard');
  if (!fs.existsSync(base)) {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    fs.writeFileSync(marker, 'pi-1.10.0', { flag: 'wx' });
  }
  if (read(marker) !== 'pi-1.10.0') throw new Error('Unrecognized Pi installation.');
  const pkg = '@earendil-works/pi-coding-agent';
  const manifest = path.join(base, 'node_modules', pkg, 'package.json');
  if (!fs.existsSync(manifest)) {
    writeJsonAtomic(path.join(base, 'package.json'), { private: true, dependencies: { [pkg]: '1.10.0' } });
    const windows = process.platform === 'win32';
    const args = ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--fetch-retries=1'];
    const result = spawnSync(windows ? 'cmd.exe' : 'npm', windows ? ['/d', '/c', 'npm.cmd', ...args] : args,
      { cwd: base, windowsHide: true, timeout: 150000 });
    if (result.status !== 0) throw new Error('Private Pi install failed. Check npm and registry access.');
  }
  if (JSON.parse(read(manifest)).version !== '1.10.0') throw new Error('Unexpected Pi version.');
  const ids = lanes.map(l => l.provider + '/' + l.model);
  const provider = {
    baseUrl: origin + '/v1', api: 'openai-completions', apiKey: 'ollama',
    models: lanes.map(l => ({ id: l.model, name: l.name, reasoning: false, input: ['text'],
      contextWindow: 24576, maxTokens: 2048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })),
    compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false,
      maxTokensField: 'max_tokens', supportsStrictMode: false },
  };
  function put(f, data, json = false) {
    if (fs.existsSync(f) && read(f) === (json ? JSON.stringify(data, null, 2) + '\n' : data)) return;
    if (json) return writeJsonAtomic(f, data);
    const tmp = f + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, data, { mode: 0o700, flag: 'wx' });
    fs.renameSync(tmp, f);
  }
  ensureDir(path.join(agent, 'extensions'));
  put(path.join(agent, 'models.json'), { providers: { 'ollama-vm': provider } }, true);
  put(path.join(agent, 'settings.json'), {
    defaultProvider: 'ollama-vm', defaultModel: lanes[0].model, defaultThinkingLevel: 'off',
    compaction: { reserveTokens: 5120, keepRecentTokens: 2048 }, branchSummary: { reserveTokens: 5120 },
    enabledModels: ids, httpIdleTimeoutMs: 720000,
  }, true);
  put(path.join(agent, 'extensions', 'qwen-tools.ts'), extension);
  put(launcher, [
    '#!/usr/bin/env node',
    'process.env.PI_CODING_AGENT_DIR = require("node:path").join(__dirname, "agent");',
    'process.env.PI_OFFLINE = "1";',
    'import("./node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");',
    '',
  ].join('\n'));
  if (binary !== launcher) put(binary, '@echo off\r\nnode "%~dp0pi.js" %*\r\n');
  const probe = spawnSync('node', [launcher, '--offline', '--list-models', 'qwen2.5-coder'], {
    cwd: base, encoding: 'utf8', timeout: 20000, windowsHide: true,
  });
  if (probe.status !== 0 || lanes.some(l => !probe.stdout.includes(l.model))) throw new Error('Pi could not list both models.');
  if (read(file) !== raw) throw new Error('T3 settings changed during setup. Run setup again.');
  if (JSON.stringify(settings) !== JSON.stringify(next)) {
    const backup = fs.mkdtempSync(file + '.sb-');
    fs.writeFileSync(path.join(backup, 'settings.json'), raw, { mode: 0o600 });
    writeJsonAtomic(file, next);
    if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
  }
  return status;
}

// What a person reads when this computer has no Node to start the installer with.
const NO_NODE = 'Node.js was not found on this computer, and adding the models here needs it.';

/**
 * Run a Node module given as text in a Node of its own on this computer, and answer its exit
 * code and output once it ends. Started without waiting on it, so the process that asks (the
 * window's main process, which also draws the tray menu) keeps answering for the minutes an
 * npm install can take. Stopped after `timeoutMs`.
 */
export function runNodeModule(source, { timeoutMs = 200000, spawnChild = spawn } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: stderr + extra });
    };
    let child;
    try {
      child = spawnChild('node', ['--input-type=module'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: 1, stdout: '', stderr: String(e?.message || e) });
      return;
    }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } finish(1, 'Pi setup took too long and was stopped.'); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    // Without Node on PATH the raw "spawn node ENOENT" would be all a person reads.
    child.on('error', (e) => finish(1, e?.code === 'ENOENT' ? NO_NODE : String(e?.message || e)));
    child.on('close', (code) => finish(code ?? 1));
    child.stdin.on('error', () => { /* a child that ends early closes its input; its exit says why */ });
    child.stdin.end(source);
  });
}

/** The installer as one Node module: installPi with what it needs, run on the given address. */
function installerModule(origin, extension) {
  // Send only the installer and public model configuration. The remote needs no Switchboard checkout.
  return [
    "import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';",
    "import { spawnSync } from 'node:child_process';",
    ...[ensureDir, writeJsonAtomic, checkModels, mergePi, installPi].map(fn => fn.toString()),
    'try { console.log(JSON.stringify(await installPi(...' + JSON.stringify([origin, ollamaLanes, extension]) + '))); }',
    'catch (e) { console.error(e.message); process.exitCode = 1; }',
  ].join('\n');
}

/**
 * Give one environment both models. Every environment runs the same installer module: another
 * computer or a WSL distro through `run` (ssh or wsl.exe), this computer in a Node of its own
 * (`runLocal`), never inside the asking process, whose npm install and Pi check wait on child
 * programs for minutes.
 */
export async function distributePi(target, value, run, { runLocal = runNodeModule } = {}) {
  const origin = endpoint(value);
  const extension = fs.readFileSync(new URL('./qwen-tools.ts', import.meta.url), 'utf8');
  const source = installerModule(origin, extension);
  const res = target.kind === 'local'
    ? await runLocal(source, { timeoutMs: 200000 })
    : await run(target, ['umask 077', "node --input-type=module <<'SB_PI'", source, 'SB_PI', ''].join('\n'), { timeoutMs: 200000 });
  if (res.code !== 0) throw new Error(String(res.stderr ?? '').trim() || 'Pi setup failed.');
  return JSON.parse(String(res.stdout).trim().split('\n').at(-1));
}
