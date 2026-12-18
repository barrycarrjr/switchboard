import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// import { KEEP_MS, findOnPath, forgetPathLookup } from './path-lookup.js';
import { forgetPathLookup, pathListing } from './path-lookup.js';
import { agyUpdateClaim, markAgyCheckDone } from './agy-updates.js';
import { cliLaunch } from './cli-launch.js';
import { PROVIDERS } from './accounts.js';
import { toolUpdateTone } from './state-tones.js';

const run = promisify(execFile);

const WIN_EXTS = ['.exe', '.cmd', '.bat', ''];

/** Find a binary inside a list of directories. Pure enough to test. */
export function findBinIn(dirs, bin) {
  for (const dir of dirs) {
    for (const ext of WIN_EXTS) {
      const candidate = path.join(dir, bin + ext);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch { /* unreadable dir */ }
    }
  }
  return null;
}

/**
 * The tool table. Installs always delegate to a vendor mechanism; Switchboard never
 * bundles or downloads binaries itself. Tools without a vendor-verifiable Windows
 * install command are detect-only: `install.via = 'manual'` links to the vendor site.
 */
export const TOOLS = [
  { id: 'claude', name: 'Claude Code', url: 'https://code.claude.com', bin: 'claude', versionArgs: ['--version'], appPaths: () => [path.join(os.homedir(), '.local', 'bin', 'claude.exe')], install: { via: 'winget', cmd: 'winget install --id Anthropic.ClaudeCode -e' } },
  { id: 'codex', name: 'Codex', url: 'https://developers.openai.com/codex', bin: 'codex', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g @openai/codex' } },
  { id: 'gemini', name: 'Gemini CLI', url: 'https://github.com/google-gemini/gemini-cli', bin: 'gemini', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g @google/gemini-cli' } },
  { id: 'copilot', name: 'Copilot CLI', url: 'https://github.com/github/copilot-cli', bin: 'copilot', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g @github/copilot' } },
  { id: 'junie', name: 'Junie CLI', url: 'https://www.jetbrains.com/junie', bin: 'junie', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g @jetbrains/junie' } },
  { id: 'qwen', name: 'Qwen Code', url: 'https://github.com/QwenLM/qwen-code', bin: 'qwen', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g @qwen-code/qwen-code' } },
  { id: 'amp', name: 'Amp', url: 'https://ampcode.com', bin: 'amp', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g @sourcegraph/amp' } },
  { id: 'opencode', name: 'OpenCode', url: 'https://opencode.ai', bin: 'opencode', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g opencode-ai' } },
  { id: 'grok', name: 'Grok Build', url: 'https://x.ai', bin: 'grok', versionArgs: ['--version'], install: { via: 'vendor', cmd: 'irm https://x.ai/cli/install.ps1 | iex' } },
  { id: 'cursor', name: 'Cursor CLI (cursor-agent)', url: 'https://cursor.com', note: 'No automated Windows install from the vendor yet', bin: 'cursor-agent', versionArgs: ['--version'], install: { via: 'manual', url: 'https://cursor.com' } },
  { id: 'muse', name: 'Muse Code (Meta)', url: 'https://dev.meta.ai', bin: 'muse', versionArgs: ['--version'], install: { via: 'vendor', cmd: 'irm https://dev.meta.ai/install.ps1 | iex' } },
  { id: 'aider', name: 'Aider', url: 'https://aider.chat', note: 'Installs with pip (needs Python)', bin: 'aider', versionArgs: ['--version'], install: { via: 'pip', cmd: 'python -m pip install aider-install; aider-install' } },
  { id: 'antigravity', name: 'Antigravity CLI (agy)', url: 'https://antigravity.google', note: 'The desktop app is separate (see Tools, Desktop apps)', bin: 'agy', versionArgs: ['--version'], appPaths: () => [path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'), path.join(os.homedir(), '.local', 'bin', 'agy'), path.join(os.homedir(), '.agy', 'bin', 'agy')], install: { via: 'vendor', cmd: 'irm https://antigravity.google/cli/install.ps1 | iex' } },
  { id: 'ollama', name: 'Ollama', url: 'https://ollama.com', bin: 'ollama', versionArgs: ['--version'], appPaths: () => [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')], install: { via: 'winget', cmd: 'winget install --id Ollama.Ollama -e' } },
];

/**
 * The name a person reads for a tool id: "Claude Code" for 'claude'. The id is a settings
 * value and stays in every machine-read field (an alert's `provider`, a lane's `harness`);
 * text a person reads names the tool. An id this list does not know is returned as it is,
 * because it is the only name there is for it.
 */
export function toolName(id) {
  const key = String(id ?? '');
  return TOOLS.find((t) => t.id === key)?.name ?? key;
}

/**
 * Whether Switchboard can keep several accounts of a tool, each in its own folder. Only
 * the tools in core/accounts.js PROVIDERS can; every other tool has one sign-in per
 * computer. The Tools page labels a card "Several accounts" and offers "Add account"
 * from this answer, so the page never keeps a second list of its own.
 */
export function holdsSeveralAccounts(id) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, String(id ?? ''));
}

/** Every tool's name by its id, for a page that names tools from data core sends. */
export function toolNames() {
  return Object.fromEntries(TOOLS.map((t) => [t.id, t.name]));
}

/** The uninstall command for a tool, when its mechanism supports one. */
export function uninstallCmdFor(tool) {
  // A Store app is installed by product id but listed under its package name, so the
  // id that installs it will not find it again. Those entries state their own command.
  if (tool.install.uninstallCmd) return tool.install.uninstallCmd;
  if (tool.install.via === 'winget') {
    const id = tool.install.cmd.match(/--id\s+(\S+)/)?.[1];
    return id ? `winget uninstall --id ${id}` : null;
  }
  if (tool.install.via === 'npm') {
    const pkg = tool.install.cmd.split(/\s+/).pop();
    return pkg ? `npm uninstall -g ${pkg}` : null;
  }
  return null; // pip and manual installs are removed the way the vendor documents
}

/**
 * The command for a lifecycle action. One place, so the UI can only ever run what
 * the mechanism actually supports; null means the action does not exist for this tool.
 */
export function installCmdFor(tool, mode = 'install') {
  const { via, cmd } = tool.install;
  if (via === 'manual') return null;
  switch (mode) {
    case 'install':
      return cmd;
    case 'update':
      return via === 'winget' ? cmd.replace('winget install', 'winget upgrade') : cmd;
    case 'reinstall':
      // winget refuses to reinstall without --force; npm, pip, and vendor scripts
      // are safely re-runnable as-is.
      return via === 'winget' ? `${cmd} --force` : cmd;
    case 'uninstall':
      return uninstallCmdFor(tool);
    default:
      return null;
  }
}

/** Choose a Windows-launchable result when `where` also reports an extensionless npm shim. */
export function preferredExecutablePath(stdout, platform = process.platform) {
  const paths = String(stdout ?? '').split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  if (platform !== 'win32' || paths.length < 2) return paths[0] ?? null;
  // `where` already expresses PATH precedence. Skip only entries CreateProcess cannot
  // launch; choosing a later .exe over an earlier .cmd would disagree with the bare
  // `claude` command used by the sign-in terminal.
  return paths.find((file) => ['.exe', '.cmd', '.bat'].includes(path.extname(file).toLowerCase()))
    ?? paths[0];
}

// async function whichPath(bin) {
//   const finder = process.platform === 'win32' ? 'where' : 'which';
//   try {
//     const { stdout } = await run(finder, [bin], { windowsHide: true, timeout: 4000 });
//     return preferredExecutablePath(stdout);
//   } catch {
//     return null;
//   }
// }

async function binVersion(bin, args) {
  try {
    const launch = cliLaunch(bin, args);
    const { stdout } = await run(launch.file, launch.args, { windowsHide: true, timeout: 8000, ...launch.options });
    const lines = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    // Some tools print warnings before the version; prefer the line that has one.
    return lines.find((l) => /\d+\.\d+/.test(l)) || lines[0] || null;
  } catch {
    return null;
  }
}

/** Where a tool's binary is, if it is on this machine at all. No version calls. */
async function locate(tool) {
  // if (tool.bin) {
  //   let hit = await whichPath(tool.bin);
  //   // The persisted PATH sees entries added since this process started.
  //   if (!hit && process.platform === 'win32') hit = findBinIn(freshPathDirs(), tool.bin);
  //   if (hit) return { path: hit, onPath: true };
  // }
  // const app = tool.appPaths?.().find((p) => p && fs.existsSync(p));
  // return { path: app ?? null, onPath: false };
  return locateIn(await pathListing(), tool);
}

/**
 * Where a tool is, from one PATH listing (core/path-lookup.js): this process's PATH first,
 * then the persisted PATH, which sees folders added since it started; failing those, its
 * known install folders.
 */
function locateIn(listing, tool) {
  if (tool.bin) {
    const hit = listing.find(tool.bin);
    if (hit) return { path: hit, onPath: true };
  }
  const app = tool.appPaths?.().find((p) => p && fs.existsSync(p));
  return { path: app ?? null, onPath: false };
}

/** Resolve one known tool to an executable without running it. */
export async function toolExecutable(id) {
  const tool = TOOLS.find((entry) => entry.id === id);
  if (!tool) return null;
  return (await locate(tool)).path;
}

export async function detectTool(tool) {
  const out = { id: tool.id, name: tool.name, url: tool.url ?? null, note: tool.note ?? null, bin: tool.bin ?? null, installed: false, onPath: false, version: null, path: null, install: tool.install, uninstallCmd: uninstallCmdFor(tool), severalAccounts: holdsSeveralAccounts(tool.id) };
  const found = await locate(tool);
  out.path = found.path;
  out.onPath = found.onPath;
  out.installed = found.path != null;
  // A version means running the tool, which is the slow part; only the copy found on
  // PATH can answer, and an app-path hit is already proof enough that it is installed.
  //
  // Asking Antigravity its version is one of the moments it would start a version check
  // of its own, in a command window Windows puts on screen. Switchboard runs that update
  // itself instead, so the check is marked done first (see core/agy-updates.js).
  if (tool.id === 'antigravity') markAgyCheckDone();
  if (found.onPath) out.version = await binVersion(out.path, tool.versionArgs || ['--version']);
  out.pathNote = offPathNote(out);
  return out;
}

/**
 * What a tool that was found in a known install folder but not on PATH needs, in words: Open
 * terminal and Sign in start a tool by name, so both fail until its folder is on PATH. Null
 * for a tool that is on PATH, has no command, or is not installed. Its card on Command-line
 * tools and its health check (core/doctor.js) say the same words.
 */
export function offPathNote(t) {
  if (!t || t.installed !== true || !t.bin || t.onPath === true) return null;
  const folder = t.path ? path.dirname(t.path) : null;
  return `Open terminal and Sign in cannot start ${t.name}, because it is not on PATH. ${folder ? `Add ${folder} to PATH` : 'Add its folder to PATH'}, or install it again.`;
}

/**
 * Installed-or-not for every tool. Same lookup as detectTool without asking each one
 * for its version, which is what makes a full detect take seconds: the terminal
 * buttons only need to know what exists.
 */
// export async function detectInstalled() {
//   return Promise.all(TOOLS.map(async (tool) => {
//     const found = await locate(tool);
//     // return { id: tool.id, name: tool.name, bin: tool.bin ?? null, installed: found.path != null };
//     // Where it was found too, so the health checks can say when it is not on PATH.
//     return { id: tool.id, name: tool.name, bin: tool.bin ?? null, installed: found.path != null, onPath: found.onPath, path: found.path ?? null };
//   }));
// }
//
// One answer for the whole process, shared by everything that asks (the Accounts page, the
// Switching list, the health checks and their extras, the tray, Settings, General): a health
// run alone asked three times and an Accounts redraw twice, each a full lookup of every tool.
// let installedAnswer = null;
// export async function detectInstalled() {
//   const now = Date.now();
//   if (!installedAnswer || (!installedAnswer.pending && now - installedAnswer.at >= KEEP_MS)) {
//     const entry = { at: now, pending: null, value: null };
//     entry.pending = Promise.all(TOOLS.map(async (tool) => {
//       const found = await locate(tool);
//       return { id: tool.id, name: tool.name, bin: tool.bin ?? null, installed: found.path != null, onPath: found.onPath, path: found.path ?? null };
//     })).then((value) => {
//       if (installedAnswer === entry) { entry.at = Date.now(); entry.value = value; entry.pending = null; }
//       return value;
//     }, (err) => {
//       if (installedAnswer === entry) installedAnswer = null;
//       throw err;
//     });
//     installedAnswer = entry;
//   }
//   const answer = installedAnswer;
//   const value = answer.value ?? await answer.pending;
//   return value.map((t) => ({ ...t }));
// }
// It is worked out from the shared PATH listing and kept exactly as long as that listing (at
// most a minute from when the listing was read): one kept answer, not a minute of its own on
// top of the listing's, which let a tool installed in a terminal take two minutes to show.
// Dropped with the listing when a tool is installed, updated or removed through Switchboard
// or a person asks to look again (forgetInstalledTools).
let installedAnswer = null;
export async function detectInstalled() {
  const listing = await pathListing();
  if (!installedAnswer || installedAnswer.listing !== listing) {
    installedAnswer = {
      listing,
      value: TOOLS.map((tool) => {
        const found = locateIn(listing, tool);
        // Where it was found too, so the health checks can say when it is not on PATH.
        return { id: tool.id, name: tool.name, bin: tool.bin ?? null, installed: found.path != null, onPath: found.onPath, path: found.path ?? null };
      }),
    };
  }
  // A copy for each caller, so none can change what the next one is given.
  return installedAnswer.value.map((t) => ({ ...t }));
}

/**
 * Drops the shared answer about which tools are installed and the PATH listing behind it, so
 * the next question looks again: after Switchboard installs, updates or removes a tool, and
 * when a person asks to look again (Run checks again, opening Command-line tools, a wait for
 * an install to finish).
 */
export function forgetInstalledTools() {
  installedAnswer = null;
  forgetPathLookup();
}

// export async function detectAll() {
//   return Promise.all(TOOLS.map(detectTool));
// }
/**
 * Every tool with its version. `fresh` looks again rather than taking the kept PATH listing:
 * Command-line tools asks this way when it is opened, because a person opens it to see what is
 * on the machine now.
 */
export async function detectAll({ fresh = false } = {}) {
  if (fresh) forgetInstalledTools();
  return Promise.all(TOOLS.map(detectTool));
}

/** Re-detect one tool, for the after-install watcher. */
export async function detectToolById(id) {
  const tool = TOOLS.find((t) => t.id === id);
  if (!tool) throw new Error(`unknown tool: ${id}`);
  // The watcher asks because an install, update or removal may just have finished, so the
  // kept answer is dropped and everything that asks next sees the same new one.
  forgetInstalledTools();
  return detectTool(tool);
}

/**
 * What winget's own "nothing to do" messages mean, or null when the text is neither.
 *
 * "No applicable upgrade" is an answer: winget knows the package and has nothing newer.
 * "No installed package found" is not: winget does not know this copy at all (it came
 * from the vendor's own installer, or from npm), so it cannot say whether a newer version
 * exists. Reading that as "up to date" showed a green "Installed, up to date" for a tool
 * whose updates nobody had checked.
 */
function wingetNothingToDo(text) {
  if (/No applicable up(grade|date)/i.test(text)) return { updateAvailable: false, latest: null };
  if (/No installed package/i.test(text)) return { updateAvailable: null, latest: null };
  return null;
}

/** Pure parser for `winget upgrade --id X` output. Exported for tests. */
export function parseWingetUpgrade(stdout, id) {
  const settled = wingetNothingToDo(stdout);
  if (settled) return settled;
  const row = stdout.split(/\r?\n/).find((l) => l.includes(id));
  if (!row) return { updateAvailable: null, latest: null }; // unparseable: claim nothing
  const versions = row.match(/\d+[\w.-]*\.\d+[\w.-]*/g) || [];
  return { updateAvailable: true, latest: versions[1] ?? versions[0] ?? null };
}

/** Pure-ish semver-lite comparison. Exported for tests. */
export function isNewerVersion(latest, installedText) {
  const ver = (s) => (String(s ?? '').match(/\d+(?:\.\d+)+/) || [null])[0];
  const a = ver(latest);
  const b = ver(installedText);
  if (!a || !b) return null;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

/**
 * Ask the vendor mechanism whether a newer version exists. This is the ONLY place an
 * "update available" claim may come from; unknown stays unknown.
 */
export async function checkUpdate(tool, installedVersion, state = {}) {
  // Antigravity has no command that reports an available update without installing it,
  // so its answer comes from the update Switchboard itself ran, and only while that
  // answer is recent enough to still be true.
  if (tool.id === 'antigravity') return agyUpdateClaim(state.agyUpdate);
  if (!['winget', 'npm'].includes(tool.install.via)) return { updateAvailable: null, latest: null };
  try {
    if (tool.install.via === 'winget') {
      const id = tool.install.cmd.match(/--id\s+(\S+)/)?.[1];
      const { stdout } = await run('winget', ['upgrade', '--id', id], { windowsHide: true, timeout: 20000 });
      return parseWingetUpgrade(stdout, id);
    }
    if (tool.install.via === 'npm') {
      const pkg = tool.install.cmd.split(/\s+/).pop();
      const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const launch = cliLaunch(npmBin, ['view', pkg, 'version']);
      const { stdout } = await run(launch.file, launch.args, { windowsHide: true, timeout: 15000, ...launch.options });
      const latest = stdout.trim();
      const newer = isNewerVersion(latest, installedVersion);
      return { updateAvailable: newer, latest: newer ? latest : null };
    }
  } catch (e) {
    // winget exits non-zero when no upgrade applies; read its message before giving up
    const text = String(e.stdout || e.message || '');
    const settled = wingetNothingToDo(text);
    if (settled) return settled;
  }
  return { updateAvailable: null, latest: null };
}

export async function checkAllUpdates(detected, state = {}) {
  const out = {};
  await Promise.all(detected.filter((d) => d.installed).map(async (d) => {
    const tool = TOOLS.find((t) => t.id === d.id);
    // out[d.id] = await checkUpdate(tool, d.version, state);
    // Each answer carries the tone its line is drawn in (core/state-tones.js).
    const update = await checkUpdate(tool, d.version, state);
    out[d.id] = { ...update, tone: toolUpdateTone(update) };
  }));
  return out;
}
