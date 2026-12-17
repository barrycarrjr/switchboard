import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureDir, writeJsonAtomic } from './paths.js';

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
