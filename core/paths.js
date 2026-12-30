import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

export const APP_NAME = 'Switchboard';

/** App data directory, shared by the CLI and the Electron shell. */
export function dataDir() {
  const base = process.env.APPDATA || path.join(os.homedir(), '.config');
  return path.join(base, APP_NAME);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function accountsFile() {
  return path.join(dataDir(), 'accounts.json');
}

/** Servers a person added by hand. The built-in catalogue lives in code, not here. */
export function mcpFile() {
  return path.join(dataDir(), 'mcp.json');
}

/** Per-server MCP relay policies, cached tool lists, and encrypted MCP OAuth tokens. */
export function mcpHubFile() {
  return path.join(dataDir(), 'mcp-hub.json');
}

/** Root directory for Switchboard-managed plugins, skills, rules, and custom agents. */
export function customizationsDir() {
  return path.join(dataDir(), 'customizations');
}

/** Registry file for Switchboard-managed customizations state and stashed items. */
export function customizationsFile() {
  return path.join(dataDir(), 'customizations.json');
}

/** Registry file for low-level provider-agnostic scheduled automations. */
export function automationsFile() {
  return path.join(dataDir(), 'automations.json');
}

/**
 * How many config files this process has written so far (every settings, accounts and MCP write
 * goes through writeJsonAtomic). A shared answer worked out from those files is handed only to
 * a caller that asked before the next write (core/attention.js, sharedUntilWritten).
 */
export function configWrites() {
  return writeJsonAtomic.writes ?? 0;
}

/**
 * Write-then-rename so a process killed mid-write (the installer force-closes the
 * running app during an upgrade) can never leave a torn file behind: either the old
 * content survives or the new content lands whole.
 */
export function writeJsonAtomic(file, value) {
  // Counted on the function itself, not in a variable beside it: core/ollama.js sends this
  // function's own text to another Node process, where only what is inside it exists.
  writeJsonAtomic.writes = (writeJsonAtomic.writes ?? 0) + 1;
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // A target that cannot be replaced (read-only, or held by a sync tool) would otherwise
    // leave the temp file beside it on every try.
    try { fs.rmSync(tmp, { force: true }); } catch { /* the rename's error is the one to report */ }
    throw e;
  }
}

/** Case-insensitive path equality with separators and trailing slashes normalized. */
export function samePath(a, b) {
  if (!a || !b) return false;
  const norm = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
  return norm(a) === norm(b);
}
