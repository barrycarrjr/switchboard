import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDir, samePath, writeJsonAtomic } from './paths.js';
import { loadSettings, saveSettings } from './settings.js';
import { t3SettingsFile } from './t3colors.js';
import { stateTone } from './state-tones.js';
import { commandError } from './command-text.js';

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

// The npm package setup installs in that folder, under the name T3 Code looks for it by.
const PI_PACKAGE = '@earendil-works/pi-coding-agent';

/**
 * The file T3 Code starts for Ollama VM, as setup writes it into T3 Code's settings (installPi
 * writes the same, and a test holds the two together): pi.js in the Pi folder, or on Windows a
 * pi.cmd in a folder of its own under it. The .cmd is kept away from the Pi folder itself
 * because of what T3 Code does with a program that has an npm package beside it
 * (t3TakesForNpmInstall).
 */
export function piStartFile(home = os.homedir(), platform = process.platform) {
  const base = piFolder(home);
  return platform === 'win32' ? path.join(base, 't3', 'pi.cmd') : path.join(base, 'pi.js');
}

/**
 * Whether T3 Code would take the folder this start file is in for an npm install of Pi, and so
 * update it when its own Update button is pressed. Read from T3 Code 0.1.16
 * (resolveNpmGlobalPrefix): on Windows, when node_modules/<package>/package.json lies beside
 * the file a provider starts, the button runs `npm install -g --prefix <that folder>
 * <package>@latest`. In Switchboard's Pi folder that replaces the one version of Pi setup
 * installs and checks for, and npm writes its own pi.cmd over the start file, so Ollama VM
 * starts a Pi that no longer reads the model list Switchboard wrote. T3 Code looks beside the
 * program on Windows only; its other test, on every system, is whether the program itself
 * lies inside <folder>/lib/node_modules/<package>, which no start file of Switchboard's does.
 * Earlier versions kept the Windows start file in the Pi folder itself, which is the first
 * case. `exists` is for tests.
 */
export function t3TakesForNpmInstall(startFile, { platform = process.platform, exists = fs.existsSync } = {}) {
  if (platform !== 'win32' || typeof startFile !== 'string' || !startFile) return false;
  return exists(path.join(path.dirname(startFile), 'node_modules', ...PI_PACKAGE.split('/'), 'package.json'));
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
  let text = null;
  try {
    text = fs.readFileSync(piModelsFile(home), 'utf8');
  } catch {}
  return piStateOf(origin, text);
}

/** Where this computer's Pi keeps its model list. */
function piModelsFile(home) {
  return path.join(piFolder(home), 'agent', 'models.json');
}

/**
 * localPiState's judgement of the model list's text, `null` when none could be read, so the
 * reading that blocks (the command line, the window's page) and the one that does not (a
 * status run, localPiStateWithoutBlocking) can never judge the same file differently.
 */
function piStateOf(origin, text) {
  let models = null;
  try {
    if (text === null) throw new Error('no model list');
    models = JSON.parse(text);
  } catch {
    return { ready: false, reason: 'missing', message: 'This computer does not have the models yet. ' + LOCAL_PI_FIX };
  }
  if (models?.providers?.['ollama-vm']?.baseUrl !== origin + '/v1') {
    return { ready: false, reason: 'older', message: 'This computer has the models for another server address. ' + LOCAL_PI_FIX };
  }
  return { ready: true, reason: null, message: null };
}

/**
 * localPiState read without holding the main process: the status answer reads it on every
 * run of the checks, which must never wait on a file (core/attention.js). `readFile` exists
 * for tests.
 */
async function localPiStateWithoutBlocking(value, { home = os.homedir(), readFile = fs.promises.readFile } = {}) {
  let origin;
  try {
    origin = endpoint(value);
  } catch (e) {
    return { ready: false, reason: 'not-set', message: e.message };
  }
  let text = null;
  try {
    text = await readFile(piModelsFile(home), 'utf8');
  } catch {}
  return piStateOf(origin, text);
}

/**
 * Whether T3 Code's own settings on this computer carry the Ollama VM entry setup writes, the
 * second fact an add here leaves behind (Pi's model list is the first, and is written before
 * this one). Read the way the installer reads them (installPi: `.t3/userdata/settings.json` in
 * the home folder, an object) and the entry taken as the installer takes one already there
 * (mergePi: driver pi, started through this computer's own Pi). A file read only, never a
 * write. `t3` is listed, replaceable (listed, but through a start file whose folder T3 Code
 * takes for an npm install, so its own Update button replaces the Pi Switchboard installed:
 * t3TakesForNpmInstall; adding the models again moves the start file. Whether that button was
 * already pressed is not read here, so nothing is said about the models working), not-listed
 * (a settings file without that entry) or not-found (no settings file T3 Code could have
 * written, so T3 Code may not be installed here). `platform` and `exists` are for tests.
 */
export function localT3State({ home = os.homedir(), platform = process.platform, exists = fs.existsSync } = {}) {
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(t3SettingsFile(home), 'utf8'));
  } catch {
    return { t3: 'not-found' };
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { t3: 'not-found' };
  const entry = settings.providerInstances?.pi_sb_ollama;
  const binary = entry?.config?.binaryPath;
  // Where setup points the entry now, and the two places earlier versions pointed it.
  const base = piFolder(home);
  const ours = [piStartFile(home, platform), path.join(base, 'pi.cmd'), path.join(base, 'pi.js')].some(file => samePath(binary, file));
  if (entry?.driver !== 'pi' || !ours) return { t3: 'not-listed' };
  return { t3: t3TakesForNpmInstall(binary, { platform, exists }) ? 'replaceable' : 'listed' };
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
  if (!settings?.ollamaEndpoint) return NO_SERVER_FOR_FALLBACK;
  return availabilityOf(localPiState(settings.ollamaEndpoint, { home }));
}

const NO_SERVER_FOR_FALLBACK = Object.freeze({ can: false, reason: 'not-set', message: 'Configure Ollama first with t3 ollama <url>.' });

/** fallbackAvailability's answer from this computer's Pi, as localPiState read it. */
function availabilityOf(pi) {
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
  return fallbackNowOf(settings, fallbackAvailability(settings, { home }));
}

/**
 * savedFallbackNow for the status answer, read without holding the main process, with the
 * saved address it was judged for (`endpoint`), so an answer kept from an earlier run is
 * never read as one about another address (localModelsNeeds). With no fallback chosen there
 * is nothing to judge, so nothing is read. `readFile` exists for tests.
 */
export async function savedFallbackNowWithoutBlocking(settings, { home = os.homedir(), readFile = fs.promises.readFile } = {}) {
  const endpointNow = settings?.ollamaEndpoint || null;
  if (!savedFallback(settings)) return { ...fallbackNowOf(settings, { can: null, reason: null, message: null }), endpoint: endpointNow };
  const can = endpointNow ? availabilityOf(await localPiStateWithoutBlocking(endpointNow, { home, readFile })) : NO_SERVER_FOR_FALLBACK;
  return { ...fallbackNowOf(settings, can), endpoint: endpointNow };
}

/** The saved fallback with whether it can run, as savedFallbackNow answers it. */
function fallbackNowOf(settings, can) {
  const id = savedFallback(settings);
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

// The window's words for a model refused as the fallback because this computer cannot run it.
const FALLBACK_REFUSED_WINDOW = 'Not saved: this computer cannot run that model now. Local models says why and how to fix it, under When no account can take a job.';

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
    // The command line's words hold its own command; the window has its own steps for the
    // same fix on the page, so it is given words without one (core/command-text.js).
    if (!can.can) throw commandError(can.message, { windowText: FALLBACK_REFUSED_WINDOW });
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
 * between them, or a T3 Code set up again since, leaves Pi ready and T3 Code without them. An
 * entry T3 Code's own Update button replaces Pi through (`t3` replaceable) is not ready
 * either: the models work there only until that button is pressed, and adding them again is
 * what moves the start file out of its reach.
 *
 * `suggested` marks the ones known to lack both models for the saved address where T3 Code is
 * known to be there: for this computer `here` says so and it was set up, given the models
 * before, holds them for an older address, or has Pi ready while T3 Code's settings here lack
 * the entry or carry the replaceable one; elsewhere the record says the models were added for
 * another address. Never one with no record, and never one whose last try failed, whatever
 * kind of row it is: a failed try says nothing about T3 Code being there (a computer without it
 * would be tried again on every add), so it is offered again but never ticked for the person.
 * `onlyRecord` marks one listed for no reason but Switchboard's record. `dropRecord` says what
 * the window may do with that record alone (dropOllamaHandover): `remove` for a row listed only
 * because of it, `clear` for any other row whose last try failed, else null. `home` and
 * `platform` exist for tests.
 */
export function localModelsState({ settings, distros = [], local = false, home = os.homedir(), platform = process.platform }) {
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
  const { t3 } = localT3State({ home, platform });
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
        suggested = !here.ready && (t.setUp || Boolean(handover) || here.reason === 'older' || (here.pi && (here.t3 === 'not-listed' || here.t3 === 'replaceable')));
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
    tones: LOCAL_MODELS_TONES,
  };
}

/**
 * The tone of each state the Local models page draws, by its name in core/state-tones.js, so
 * the page draws core's colour (the page decides only which state applies, with the age it
 * knows) and test/ui-amber-counted.test.js can hold every amber one to localModelsNeeds, or
 * to the uncounted answer of a check just done.
 */
const LOCAL_MODELS_TONES = Object.freeze(Object.fromEntries([
  'ollama-server-reachable', 'ollama-server-not-working', 'ollama-server-not-checked', 'ollama-model-loaded',
  'ollama-model-on-server', 'ollama-model-missing', 'ollama-model-unknown', 'ollama-handover-failed', 'ollama-fallback-cannot-run',
].map(state => [state, stateTone(state)])));

// The status answer no longer keeps the page's check of the server. A status run never asks
// the server, so it cannot know whether the server answers or a model is missing; a check
// kept from the window was filed under whatever address was saved when it landed (so two
// checks that overlapped could be kept for the wrong address), and the command line could
// never clear it. The answer of a check is shown on Local models as the result of something
// just done, and is not counted.
// /**
//  * What the status answer keeps of a check of the server (checkOllama's answer): the saved
//  * address it is about, whether the server answered as Ollama does, and the models it lacks.
//  * Only a check of the saved address counts: one of a typed address that was not saved says
//  * nothing about the saved server, so the earlier answer (`kept`) stands. `settings` are read
//  * after the check, so an address the check just saved is the one it is about.
//  */
// export function keptOllamaCheck(kept, answer, settings) {
//   if (!answer || (answer.typed && !answer.saved)) return kept ?? null;
//   return {
//     endpoint: settings?.ollamaEndpoint || null,
//     ok: answer.ok === true,
//     missing: answer.ok === true ? (answer.lanes ?? []).filter(l => !l.available).map(l => l.id) : [],
//     at: answer.checkedAt ?? null,
//   };
// }

/**
 * What Local models draws in amber from saved state, as things that need the person, for the
 * status answer (core/attention.js): the settings, and whether this computer can run the
 * chosen fallback (savedFallbackNowWithoutBlocking, read by the last status run). It asks the
 * server nothing and reads no file, so a status run never waits on it. Each one is amber on
 * the page (LOCAL_MODELS_TONES): a try at adding the models to a T3 Code environment did not
 * finish (the row it is listed on, until a later add finishes or Clear or Remove drops the
 * record); the chosen fallback cannot run on this computer now. A reading about another saved
 * address or another fallback is not used, so a change is never counted from a stale reading.
 * What a check of the server found (not reachable, a model missing) is not here: only the
 * page asks the server, so its answer is the result of something just done, shown where it
 * was done and not counted.
 */
export function localModelsNeeds({ settings = {}, fallbackNow = null } = {}) {
  const saved = settings?.ollamaEndpoint || null;
  const needs = [];
  const item = (id, title) => needs.push({ id, level: 'warn', title, place: 'local-models' });
  // if (saved && check && check.endpoint === saved) {
  //   if (!check.ok) item('ollama-server', 'The Ollama server did not pass its last check');
  //   for (const id of check.missing ?? []) {
  //     const lane = ollamaLanes.find(l => l.id === id);
  //     if (lane) item(`ollama-model-${id}`, `${lane.name} is not on the Ollama server`);
  //   }
  // }
  const handovers = settings?.ollamaHandovers && typeof settings.ollamaHandovers === 'object' && !Array.isArray(settings.ollamaHandovers)
    ? settings.ollamaHandovers : {};
  for (const [id, h] of Object.entries(handovers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Listed on the page by its id (localModelsState), so a record it cannot list is not counted.
    const target = targetFromId(id);
    if (target && h && typeof h === 'object' && h.ok !== true) item(`ollama-handover-${id}`, `Adding the models to T3 Code did not finish (${targetLabel(target)})`);
  }
  const chosen = savedFallback(settings);
  if (chosen && fallbackNow && fallbackNow.fallback === chosen && (fallbackNow.endpoint ?? null) === saved && fallbackNow.can === false) {
    item('ollama-fallback', `${fallbackNow.lane?.name ?? chosen} is chosen for a job no account can take, but cannot run on this computer now`);
  }
  return needs;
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

/**
 * T3 Code's settings with the Ollama VM entry pointed at `binaryPath`. An entry already there
 * is taken over only when it starts Pi through `binaryPath` or through one of the places
 * setup pointed it before (`previousPath`, one path or a list of them); any other is left for
 * a person to look at. The paths are compared as localT3State compares them (samePath), so
 * the row that sends a person to add the models again and the add itself never disagree about
 * whose entry it is.
 */
export function mergePi(settings, binaryPath, previousPath = binaryPath) {
  const key = 'pi_sb_ollama';
  const providers = settings.providerInstances ?? {};
  const prefs = settings.providerModelPreferences ?? {};
  const old = providers[key];
  const known = [binaryPath].concat(previousPath);
  if (providers.pi_ollama_vm || (old && (old.driver !== 'pi' || !known.some(p => samePath(old.config?.binaryPath, p)))) ||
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
  // What T3 Code starts (piStartFile). On Windows that is a .cmd in a folder of its own: T3
  // Code there takes the folder a provider's program is in for an npm install when
  // node_modules/<package>/package.json lies beside the program, and its Update button then
  // runs npm on that folder, which replaces this Pi and writes npm's own pi.cmd over the
  // start file. An entry an earlier version pointed into the Pi folder is pointed here.
  const binary = process.platform === 'win32' ? path.join(base, 't3', 'pi.cmd') : launcher;
  const next = mergePi(settings, binary, [launcher, path.join(base, 'pi.cmd')]);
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
  // Another version here means something replaced the Pi this setup installed, which is what
  // the Update button of a T3 Code still pointed into this folder does. It is not put back
  // from here: a Pi may be running from those files. The person is told how instead.
  const found = JSON.parse(read(manifest)).version;
  if (found !== '1.10.0') {
    throw new Error('Unexpected Pi version: ' + base + ' holds Pi ' + found + ', not the 1.10.0 that Switchboard installs there, so something replaced it (the Update button that T3 Code has for Ollama VM does). Close the Ollama VM chats in T3 Code, delete the node_modules folder in ' + base + ', then add the models again.');
  }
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
  // Pi's "update" is answered here and never reaches Pi: that is what T3 Code runs when its
  // Update button finds no package manager to ask ("update --self"), and setup installs one
  // version of Pi and checks for it. Pi takes its command from the first word once any
  // "--agent-dir <folder>" is taken out, so the same word is looked at here.
  put(launcher, [
    '#!/usr/bin/env node',
    '// Written by Switchboard (t3 setup). Starts the Pi that Switchboard installed beside this file,',
    '// with the settings folder beside it. Running the setup again rewrites it.',
    'process.env.PI_CODING_AGENT_DIR = require("node:path").join(__dirname, "agent");',
    'process.env.PI_OFFLINE = "1";',
    'const words = process.argv.slice(2);',
    'while (words[0] === "--agent-dir") words.splice(0, 2);',
    'if (words[0] === "update") {',
    '  process.stderr.write("Switchboard installed this Pi for the Ollama VM models and keeps it at the version it was set up with, so it is not updated from here. Nothing was changed.\\n");',
    '  process.exitCode = 1;',
    '} else {',
    '  import("./node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");',
    '}',
    '',
  ].join('\n'));
  if (binary !== launcher) {
    ensureDir(path.dirname(binary));
    // The pi.cmd an earlier version wrote in the Pi folder is left where it is: a Pi that T3
    // Code started through it may still be running, and cmd.exe reads its file again when
    // that Pi ends. Nothing starts it once the entry points here.
    put(binary, [
      '@echo off',
      'rem Written by Switchboard (t3 setup). T3 Code starts Pi for Ollama VM through this file.',
      'rem It is alone in this folder so that T3 Code does not take the folder for an npm install of Pi.',
      'node "%~dp0..\\pi.js" %*',
      '',
    ].join('\r\n'));
  }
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
    ...[ensureDir, writeJsonAtomic, samePath, checkModels, mergePi, installPi].map(fn => fn.toString()),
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
