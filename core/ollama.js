import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureDir, writeJsonAtomic } from './paths.js';
import { loadSettings, saveSettings } from './settings.js';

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

export function qwenChoice(args) {
  if (!['--lane', '--fallback-lane'].includes(args[0])) return null;
  const id = args[1];
  const lane = ollamaLanes.find(l => l.id === id);
  if (!lane || args[2] !== '--' || !args[3] || args[3].startsWith('-')) {
    throw new Error('Usage: run [--lane|--fallback-lane] <qwen-7b|qwen-14b> -- <prompt>');
  }
  return { lane, fallback: args[0] === '--fallback-lane', prompt: args.slice(3).join(' ') };
}

export async function runQwen(value, { lane, prompt }, { execute = spawnSync, request = fetch, home = os.homedir() } = {}) {
  const origin = endpoint(value);
  const base = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
  const models = JSON.parse(fs.readFileSync(path.join(base, 'agent', 'models.json'), 'utf8'));
  if (models.providers[lane.provider]?.baseUrl !== origin + '/v1') throw new Error('Run t3 setup local --ollama-only first.');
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

/**
 * Why a check of the server failed, as one kind the window can word: timeout (no answer in
 * time), refused (it answered with an HTTP error), unreachable (nothing answered, or the
 * connection was turned away), or unexpected (it answered, but not with Ollama's model list).
 * Matched on the error's name and on the exact message checkModels writes, never on a word.
 */
export function problemKind(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (/^\/api\/(tags|ps) returned HTTP \d{3}$/.test(String(error?.message ?? ''))) return 'refused';
  if (error instanceof TypeError && error.message === 'fetch failed') return 'unreachable';
  return 'unexpected';
}

/**
 * Check the Ollama server, and save a typed address once both models are on it: the one rule
 * for `switchboard t3 ollama [url]` and the window's Check and Check and save. With no address
 * typed it checks the saved one and saves nothing. It never throws: a failure comes back as
 * `problem` ({ kind, message }), where kind is not-set, address, or one of problemKind's, and
 * message is the text the command line has always printed for it.
 */
export async function checkOllama(value, { load = loadSettings, save = saveSettings, request = fetch, now = () => Date.now() } = {}) {
  const typed = typeof value === 'string' && value.trim() ? value.trim() : null;
  const saved = load().ollamaEndpoint ?? null;
  const base = { typed: typed !== null, origin: null, lanes: [], states: {}, complete: false, saved: false };
  let origin;
  try {
    origin = endpoint(typed ?? saved);
  } catch (e) {
    return { ...base, ok: false, checkedAt: now(), problem: { kind: typed || saved ? 'address' : 'not-set', message: e.message } };
  }
  try {
    const lanes = await checkModels(origin, ollamaLanes, request);
    const complete = lanes.every(l => l.available);
    const states = Object.fromEntries(lanes.map(l => [l.id, modelState(l)]));
    let wrote = false;
    if (typed !== null && complete) {
      save({ ...load(), ollamaEndpoint: origin });
      wrote = true;
    }
    return { ...base, ok: true, origin, lanes, states, complete, saved: wrote, checkedAt: now() };
  } catch (e) {
    const status = /HTTP (\d{3})$/.exec(String(e?.message ?? ''))?.[1];
    return { ...base, ok: false, origin, checkedAt: now(), problem: { kind: problemKind(e), message: String(e?.message ?? e), status: status ? Number(status) : null } };
  }
}

/** The model `switchboard run` turns to when no account can start a plain prompt, or null: off. */
export function savedFallback(settings) {
  const id = settings?.ollamaFallback;
  return ollamaLanes.some(l => l.id === id) ? id : null;
}

/**
 * Choose that model, or switch it off ('off'). It is off until someone chooses one, and it
 * needs a saved server first, because a choice that could never run would only look set.
 */
export function setOllamaFallback(choice, { load = loadSettings, save = saveSettings } = {}) {
  const raw = choice == null ? 'off' : String(choice).trim();
  const id = raw === 'off' || raw === '' ? null : raw;
  if (id !== null && !ollamaLanes.some(l => l.id === id)) {
    throw new Error('Choose ' + ollamaLanes.map(l => l.id).join(', ') + ' or off.');
  }
  const settings = load();
  if (id !== null && !settings.ollamaEndpoint) throw new Error('Configure Ollama first with t3 ollama <url>.');
  save({ ...settings, ollamaFallback: id });
  return { fallback: id };
}

/**
 * What `switchboard run` hands to the saved model when no account can start it: only a plain
 * prompt (`-- <prompt>`), the one shape --fallback-lane takes, because the other run options
 * (a spec, a tool's own flags, an account) mean nothing to that model. Null when it is off or
 * the run is not a plain prompt; an explicit --lane or --fallback-lane is read by qwenChoice
 * before this and always wins.
 */
export function savedFallbackChoice(settings, args) {
  const id = savedFallback(settings);
  if (!id || args[0] !== '--' || !args[1] || args[1].startsWith('-')) return null;
  return { lane: ollamaLanes.find(l => l.id === id), fallback: true, prompt: args.slice(1).join(' ') };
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
 * Everything the window's Local models page shows that needs no network: the saved server
 * address, the chosen fallback, the two models, and each T3 Code environment it can give
 * them to. Those are the environments set up before (as `t3 setup --all` takes them), plus
 * this computer and each WSL distro found, which T3 Code may or may not be in. `suggested`
 * marks the ones that were set up before and have not had both models for the saved address.
 */
export function localModelsState({ settings, distros = [], local = false }) {
  const endpointNow = settings?.ollamaEndpoint || null;
  const handovers = settings?.ollamaHandovers && typeof settings.ollamaHandovers === 'object' ? settings.ollamaHandovers : {};
  const known = Object.values(settings?.t3Environments ?? {}).filter(e => e && typeof e.id === 'string')
    .map(e => ({ id: e.id, kind: e.kind, name: e.name, setUp: true }));
  const ids = new Set(known.map(t => t.id));
  const found = [
    ...(local ? [{ id: 'local', kind: 'local', name: 'this computer' }] : []),
    ...distros.map(d => ({ id: 'wsl:' + d, kind: 'wsl', name: d })),
  ].filter(t => !ids.has(t.id)).map(t => ({ ...t, setUp: false }));
  const targets = [...known, ...found]
    .sort((a, b) => (TARGET_ORDER[a.kind] ?? 3) - (TARGET_ORDER[b.kind] ?? 3) || String(a.name).localeCompare(String(b.name)))
    .map(t => {
      const h = handovers[t.id];
      const handover = h && typeof h === 'object'
        ? { at: Number(h.at) || null, ok: h.ok === true, error: h.error ?? null, current: Boolean(endpointNow) && h.origin === endpointNow }
        : null;
      return { ...t, label: targetLabel(t), handover, suggested: t.setUp && Boolean(endpointNow) && !(handover?.ok && handover.current) };
    });
  return {
    endpoint: endpointNow,
    fallback: savedFallback(settings),
    models: ollamaLanes.map(({ id, name, model }) => ({ id, name, model })),
    targets,
  };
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

export async function distributePi(target, value, run) {
  const origin = endpoint(value);
  const extension = fs.readFileSync(new URL('./qwen-tools.ts', import.meta.url), 'utf8');
  if (target.kind === 'local') return installPi(origin, ollamaLanes, extension);
  // Send only the installer and public model configuration. The remote needs no Switchboard checkout.
  const script = [
    "umask 077", "node --input-type=module <<'SB_PI'",
    "import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';",
    "import { spawnSync } from 'node:child_process';",
    ...[ensureDir, writeJsonAtomic, checkModels, mergePi, installPi].map(fn => fn.toString()),
    'try { console.log(JSON.stringify(await installPi(...' + JSON.stringify([origin, ollamaLanes, extension]) + '))); }',
    'catch (e) { console.error(e.message); process.exitCode = 1; }', 'SB_PI', '',
  ].join('\n');
  const res = await run(target, script, { timeoutMs: 200000 });
  if (res.code !== 0) throw new Error(res.stderr.trim() || 'Pi setup failed.');
  return JSON.parse(res.stdout.trim().split('\n').at(-1));
}
