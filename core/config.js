import path from 'node:path';
import { PROVIDERS, normalizeColor } from './accounts.js';
import { WATCH_MODES } from './settings.js';
import { assertValidServer } from './mcp.js';
import { filesSummary, normalizeFilesSection } from './shared-backup.js';

export const CONFIG_FORMAT = 'switchboard-config';
export const CONFIG_VERSION = 1;

const MAX_ACCOUNTS = 500;
const MAX_CUSTOM_APPS = 500;
const MAX_MCP_SERVERS = 500;

function object(value, message) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value;
}

function text(value, field, max = 1024) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  if (value.length > max || /[\0\r\n]/.test(value)) throw new Error(`${field} is invalid`);
  return value;
}

function absolutePath(value, field) {
  const clean = text(value, field, 32767);
  if (!path.win32.isAbsolute(clean) && !path.posix.isAbsolute(clean)) {
    throw new Error(`${field} must be an absolute path`);
  }
  return clean;
}

function uniqueStrings(value, field, max = 1000) {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${field} must be a list`);
  const result = value.map((item, i) => text(item, `${field}[${i}]`));
  if (new Set(result).size !== result.length) throw new Error(`${field} contains duplicates`);
  return result;
}

function normalizeAccounts(value) {
  if (!Array.isArray(value) || value.length > MAX_ACCOUNTS) throw new Error('accounts must be a list');
  const ids = new Set();
  const homes = new Set();
  return value.map((raw, i) => {
    const account = object(raw, `accounts[${i}] must be an object`);
    const id = text(account.id, `accounts[${i}].id`, 128);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`accounts[${i}].id is invalid`);
    if (ids.has(id)) throw new Error(`duplicate account id: ${id}`);
    ids.add(id);
    const provider = text(account.provider, `accounts[${i}].provider`, 64);
    if (!PROVIDERS[provider]) throw new Error(`an account in the file is for a tool Switchboard does not know: ${provider}`);
    const label = text(account.label, `accounts[${i}].label`, 200).trim();
    const home = absolutePath(account.home, `accounts[${i}].home`);
    const homeKey = `${provider}:${path.win32.normalize(home).toLowerCase()}`;
    if (homes.has(homeKey)) throw new Error(`two ${PROVIDERS[provider].name} accounts in the file use the same folder: ${home}`);
    homes.add(homeKey);
    // A color is optional, and one that does not parse refuses the import like any other
    // bad field, rather than arriving as a value the page would draw as nothing. A number
    // is refused too, rather than read as digits of a color nobody chose.
    let color = null;
    try {
      if (account.color != null && typeof account.color !== 'string') throw new Error('not text');
      color = normalizeColor(account.color);
    } catch {
      throw new Error(`accounts[${i}].color is not a hex color`);
    }
    return color ? { id, provider, label, home, color } : { id, provider, label, home };
  });
}

function normalizeActiveAccounts(value, accounts) {
  const raw = value == null ? {} : object(value, 'activeAccounts must be an object');
  const result = {};
  for (const [provider, id] of Object.entries(raw)) {
    if (!PROVIDERS[provider]) throw new Error(`the file names the account new terminals use for a tool Switchboard does not know: ${provider}`);
    const cleanId = text(id, `activeAccounts.${provider}`, 128);
    if (!accounts.some((a) => a.id === cleanId && a.provider === provider)) {
      throw new Error(`activeAccounts.${provider} does not name a ${PROVIDERS[provider].name} account in the file`);
    }
    result[provider] = cleanId;
  }
  return result;
}

function normalizePreferences(value, accounts) {
  const raw = object(value, 'preferences must be an object');
  const quotaWatch = WATCH_MODES.includes(raw.quotaWatch) ? raw.quotaWatch : null;
  if (!quotaWatch) throw new Error('preferences.quotaWatch is invalid');

  const sources = object(raw.usageSources, 'preferences.usageSources must be an object');
  const usageSources = {};
  for (const [id, folder] of Object.entries(sources)) {
    if (!accounts.some((a) => a.id === id && a.provider === 'claude')) {
      throw new Error(`usage source refers to an unknown Claude account: ${id}`);
    }
    usageSources[id] = absolutePath(folder, `preferences.usageSources.${id}`);
  }

  if (!Array.isArray(raw.customApps) || raw.customApps.length > MAX_CUSTOM_APPS) {
    throw new Error('preferences.customApps must be a list');
  }
  const customApps = raw.customApps.map((entry, i) => {
    const app = object(entry, `preferences.customApps[${i}] must be an object`);
    return {
      label: text(app.label, `preferences.customApps[${i}].label`, 200).trim(),
      appId: text(app.appId, `preferences.customApps[${i}].appId`, 1024),
    };
  });
  if (new Set(customApps.map((app) => app.appId)).size !== customApps.length) {
    throw new Error('preferences.customApps contains duplicate app ids');
  }

  const appOrder = uniqueStrings(raw.appOrder, 'preferences.appOrder', 1000);

  // Folders added by hand for an app to open on. The app id is checked for shape but
  // not for membership: a file exported by a later version may name an app this one
  // has never heard of, and refusing the whole import over that would be unhelpful.
  const rawProfileDirs = raw.appProfileDirs == null
    ? {}
    : object(raw.appProfileDirs, 'preferences.appProfileDirs must be an object');
  const appProfileDirs = {};
  for (const [appId, dirs] of Object.entries(rawProfileDirs)) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(appId)) throw new Error(`preferences.appProfileDirs has an invalid app id: ${appId}`);
    appProfileDirs[appId] = uniqueStrings(dirs, `preferences.appProfileDirs.${appId}`, MAX_CUSTOM_APPS)
      .map((dir, i) => absolutePath(dir, `preferences.appProfileDirs.${appId}[${i}]`));
  }

  const updateRepo = raw.updateRepo == null ? null : text(raw.updateRepo, 'preferences.updateRepo', 200);
  if (updateRepo !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(updateRepo)) {
    throw new Error('preferences.updateRepo must use the owner/name form');
  }
  return { quotaWatch, usageSources, customApps, appOrder, appProfileDirs, updateRepo };
}

function normalizeServers(value) {
  if (!Array.isArray(value) || value.length > MAX_MCP_SERVERS) throw new Error('mcpServers must be a list');
  const names = new Set();
  return value.map((raw, i) => {
    const server = object(raw, `mcpServers[${i}] must be an object`);
    const clean = {
      name: text(server.name, `mcpServers[${i}].name`, 64),
      ...(server.url != null ? { url: text(server.url, `mcpServers[${i}].url`, 2048) } : {}),
      ...(server.command != null ? { command: text(server.command, `mcpServers[${i}].command`, 512).trim(), transport: 'stdio' } : {}),
      ...(Array.isArray(server.args) ? { args: server.args.map((a, j) => text(a, `mcpServers[${i}].args[${j}]`, 512)) } : {}),
      ...(server.env != null ? { env: object(server.env, `mcpServers[${i}].env must be an object`) } : {}),
      ...(server.note != null ? { note: text(server.note, `mcpServers[${i}].note`, 512).trim() } : {}),
      label: text(server.label ?? server.name, `mcpServers[${i}].label`, 200).trim(),
    };
    assertValidServer(clean);
    if (names.has(clean.name)) throw new Error(`duplicate MCP server name: ${clean.name}`);
    names.add(clean.name);
    return clean;
  });
}

/**
 * Validate and copy an imported config, discarding fields Switchboard does not own.
 *
 * A top-level key this version does not know is ignored, never refused: a file written
 * by a later version must still import here, minus what this version cannot use. That is
 * also how 0.34.0 and older treat the `files` section added after them.
 */
export function normalizeSwitchboardConfig(value) {
  const raw = object(value, 'the selected file is not a Switchboard config');
  if (raw.format !== CONFIG_FORMAT) throw new Error('the selected file is not a Switchboard config');
  if (raw.version !== CONFIG_VERSION) {
    throw new Error(`unsupported Switchboard config version: ${raw.version ?? 'missing'}`);
  }
  const accounts = normalizeAccounts(raw.accounts);
  const exportedAt = text(raw.exportedAt, 'exportedAt', 64);
  if (!Number.isFinite(Date.parse(exportedAt))) throw new Error('exportedAt is not a valid date');
  return {
    format: CONFIG_FORMAT,
    version: CONFIG_VERSION,
    exportedAt,
    accounts,
    activeAccounts: normalizeActiveAccounts(raw.activeAccounts, accounts),
    preferences: normalizePreferences(raw.preferences, accounts),
    mcpServers: normalizeServers(raw.mcpServers),
    // The shared AI folder and Switchboard's skills as text (core/shared-backup.js). Absent
    // in a backup made by 0.34.0 or older, which then imports exactly as it always did.
    ...(raw.files != null ? { files: normalizeFilesSection(raw.files) } : {}),
  };
}

export function parseSwitchboardConfig(source) {
  let value;
  try {
    value = JSON.parse(String(source).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('the selected file is not valid JSON');
  }
  return normalizeSwitchboardConfig(value);
}

/**
 * An account as an export carries it. accounts.json can be edited by hand, and a color the
 * window would simply not draw must not stop an export, or the safety copy taken before an
 * import or an update, so one that does not parse is left out rather than refused.
 */
function exportableAccount(account) {
  let color = null;
  try {
    color = typeof account.color === 'string' ? normalizeColor(account.color) : null;
  } catch { /* left out, see above */ }
  const { color: _stored, ...rest } = account;
  return color ? { ...rest, color } : rest;
}

export function createSwitchboardConfig({ registry, settings, mcp, activeAccounts = {}, files = null, now = new Date() }) {
  // An account can be removed after a Desktop usage source was selected. The stale
  // preference is harmless in normal use and should not make a later export fail.
  const accountIds = new Set(registry.accounts.filter((a) => a.provider === 'claude').map((a) => a.id));
  const usageSources = Object.fromEntries(
    Object.entries(settings.usageSources).filter(([id]) => accountIds.has(id)),
  );
  return normalizeSwitchboardConfig({
    format: CONFIG_FORMAT,
    version: CONFIG_VERSION,
    exportedAt: now.toISOString(),
    accounts: registry.accounts.map(exportableAccount),
    activeAccounts,
    preferences: {
      quotaWatch: settings.quotaWatch,
      usageSources,
      customApps: settings.customApps,
      appOrder: settings.appOrder,
      appProfileDirs: settings.appProfileDirs ?? {},
      updateRepo: settings.updateRepo,
    },
    mcpServers: mcp.servers.map(withoutEnv),
    ...(files ? { files } : {}),
  });
}

/**
 * The largest config file an import reads. It leaves room above the 15 MB the files
 * section may hold (core/shared-backup.js) for the records and for the left-out list.
 */
export const CONFIG_SIZE_LIMIT = 20 * 1024 * 1024;

/** A config as it is written to disk, by an export and by writeJsonAtomic alike. */
export function serializeConfig(config) {
  return `${JSON.stringify(config, null, 2)}\n`;
}

/**
 * The config an export or a recovery copy writes, with its files section when that can
 * be carried. The files section is the only part that can grow large or fail, and a
 * recovery copy that fails stops an import or an upgrade, so when the files cannot be
 * gathered, or would make the file larger than an import accepts, the config is written
 * without them and `filesLeftOut` says why. The accounts and other records always
 * travel.
 *
 * @returns {{ config: object, text: string, filesLeftOut: string|null }}
 */
export function buildBackupConfig({ registry, settings, mcp, activeAccounts = {}, collectFiles = null, now = new Date(), sizeLimit = CONFIG_SIZE_LIMIT }) {
  const base = { registry, settings, mcp, activeAccounts, now };
  let filesLeftOut = null;
  if (collectFiles) {
    try {
      const config = createSwitchboardConfig({ ...base, files: collectFiles() });
      const text = serializeConfig(config);
      if (Buffer.byteLength(text, 'utf8') <= sizeLimit) return { config, text, filesLeftOut };
      filesLeftOut = `the shared AI folder and skill files were left out, because with them the backup would be too large to import (over ${Math.round(sizeLimit / (1024 * 1024))} MB)`;
    } catch (error) {
      filesLeftOut = `the shared AI folder and skill files were left out, because they could not be gathered: ${error.message || error}`;
    }
  }
  const config = createSwitchboardConfig(base);
  return { config, text: serializeConfig(config), filesLeftOut };
}

/**
 * A local MCP server's environment values are left out of an export. They are where such
 * a server keeps its API keys, and an export is a file people copy, attach and keep, which
 * is why it promises to carry no tokens. The server itself still travels, so a new machine
 * shows it and only the values need typing in again.
 */
function withoutEnv(server) {
  if (!server || typeof server !== 'object' || server.env === undefined) return server;
  const { env: _secret, ...rest } = server;
  return rest;
}

/**
 * The server list an import should leave in place. An export carries no environment
 * values (see withoutEnv), so importing one on the machine it came from, or restoring the
 * backup taken before an upgrade, would otherwise wipe the values every local server here
 * was set up with. A server keeps the values held for it here when it is still the same
 * server: same name, same command.
 */
export function keepLocalEnv(imported, current = []) {
  return imported.map((server) => {
    if (!server?.command || server.env !== undefined) return server;
    const here = (current ?? []).find((s) => s?.name === server.name && s?.command === server.command);
    return here?.env && typeof here.env === 'object' ? { ...server, env: { ...here.env } } : server;
  });
}

/** Preserve local window placement; imported files contain only portable preferences. */
export function settingsFromConfig(config, current = {}) {
  const clean = normalizeSwitchboardConfig(config);
  return {
    ...current,
    ...clean.preferences,
    lastAutoSwitchAt: 0,
  };
}

export function configSummary(config) {
  const clean = normalizeSwitchboardConfig(config);
  return {
    accounts: clean.accounts.length,
    customApps: clean.preferences.customApps.length,
    mcpServers: clean.mcpServers.length,
    ...(clean.files ? { files: filesSummary(clean.files) } : {}),
  };
}
