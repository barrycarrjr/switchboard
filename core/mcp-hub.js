import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { mcpFile, mcpHubFile, writeJsonAtomic } from './paths.js';
import { classifyRemoteAddress } from './gateway-keys.js';
import {
  FEATURED,
  activeServers,
  catalogServers,
  isValidStdioArgs,
  isValidStdioCommand,
  listServerTools,
  loadServers,
  quoteWinShellArgs,
  resolveServerByName,
  sameEndpoint,
} from './mcp.js';
import { isEncrypted, protectSecret, unprotectSecret } from './vault.js';
import {
  SLACK_MCP_URL,
  createSlackCompanionProvider,
  getValidMcpAccessToken,
  markMcpServerNeedsSignIn,
  publicMcpOAuthStatus,
} from './mcp-oauth.js';

export const SWITCHBOARD_MCP_SERVER_NAME = 'switchboard';
export const DEFAULT_STDIO_CALL_TIMEOUT_MS = 30_000;
export const DEFAULT_STDIO_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_TOOL_LIST_PAGES = 50;
export const DEFAULT_SEARCH_TOOL_THRESHOLD = 30;
export const DEFAULT_TOOLS_CACHE_TTL_MS = 30_000;

export const WORKER_MODES = Object.freeze(['off', 'read-only', 'custom']);
export const EXPOSURE_MODES = Object.freeze(['auto', 'direct', 'search']);

export const TOOL_SEARCH_NAME = 'switchboard_tool_search';
export const TOOL_CALL_NAME = 'switchboard_tool_call';

const OAUTH_SECRET_FIELDS = ['clientSecret', 'accessToken', 'refreshToken'];

export const BUILTIN_HUB_TOOLS = Object.freeze([
  {
    name: TOOL_SEARCH_NAME,
    description: 'Search live MCP tools and servers in Switchboard (including servers turned on after this thread started). Omit query to list available servers and tool counts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keywords matching server name, tool name, or description.',
        },
        server: {
          type: 'string',
          description: 'Filter to one MCP server name.',
        },
        limit: {
          type: 'integer',
          description: 'Maximum matching tools to return with input schemas (default 15).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: TOOL_CALL_NAME,
    description: 'Run any permitted MCP tool in Switchboard by server and tool name (or written as server__tool).',
    inputSchema: {
      type: 'object',
      properties: {
        server: {
          type: 'string',
          description: 'MCP server name (optional when tool is written as server__tool).',
        },
        tool: {
          type: 'string',
          description: 'Tool name on that server, or written as server__tool.',
        },
        arguments: {
          type: 'object',
          description: 'Arguments object matching the tool inputSchema.',
        },
      },
      required: ['tool'],
      additionalProperties: false,
    },
  },
]);

/**
 * Return true when a server points to a loopback address on the host machine (for example,
 * an IDE MCP endpoint on 127.0.0.1) or explicitly marks itself localHostOnly.
 */
export function isLocalHostOnlyServer(server) {
  if (server?.localHostOnly === true) return true;
  if (!server?.url) return false;
  try {
    const host = new URL(server.url).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1';
  } catch {
    return false;
  }
}

/**
 * Return true when an MCP entry is Switchboard's own stdio forwarder, so the relay never
 * treats itself as an upstream server and loops.
 */
export function isSwitchboardSelfServer(server) {
  if (!server || typeof server !== 'object') return false;
  if (String(server.name ?? '').trim().toLowerCase() === SWITCHBOARD_MCP_SERVER_NAME) return true;
  const cmd = String(server.command ?? '');
  const args = Array.isArray(server.args) ? server.args.map(String) : [];
  if (cmd.includes('switchboard-mcp')) return true;
  if (args.some((a) => a.includes('switchboard-mcp'))) return true;
  return false;
}

export function normalizeServerHubPolicy(raw = {}, server = null) {
  const enabled = raw?.enabled !== false;
  const exposure = EXPOSURE_MODES.includes(raw?.exposure) ? raw.exposure : 'auto';
  const disabledTools = Array.isArray(raw?.disabledTools)
    ? [...new Set(raw.disabledTools.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()))]
    : [];
  const localHostOnly = raw?.localHostOnly === true || isLocalHostOnlyServer(server);
  const workerMode = WORKER_MODES.includes(raw?.workerMode) ? raw.workerMode : 'off';
  const workerAllowedTools = Array.isArray(raw?.workerAllowedTools)
    ? [...new Set(raw.workerAllowedTools.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim()))]
    : [];
  return {
    enabled,
    exposure,
    disabledTools,
    workerMode,
    workerAllowedTools,
    localHostOnly,
  };
}

function protectOAuthEntry(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const { unreadable: _u, sealed, ...out } = entry;
  if (typeof out.clientId === 'string' && out.clientId && !isEncrypted(out.clientId)) {
    out.clientId = protectSecret(out.clientId);
  }
  for (const field of OAUTH_SECRET_FIELDS) {
    if (typeof out[field] === 'string' && out[field] && !isEncrypted(out[field])) {
      out[field] = protectSecret(out[field]);
    }
  }
  if (typeof out.expiresAt === 'number' && Number.isFinite(out.expiresAt)) {
    out.expiresAt = protectSecret(String(out.expiresAt));
  } else if (typeof out.expiresAt === 'string' && out.expiresAt && !isEncrypted(out.expiresAt)) {
    out.expiresAt = protectSecret(out.expiresAt);
  }
  if (sealed && typeof sealed === 'object') {
    for (const [k, v] of Object.entries(sealed)) {
      if (out[k] == null) out[k] = v;
    }
  }
  return out;
}

function unprotectOAuthEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const out = { ...entry };
  const sealed = {};
  let unreadable = false;
  for (const field of ['clientId', ...OAUTH_SECRET_FIELDS]) {
    if (typeof out[field] === 'string' && isEncrypted(out[field])) {
      const plain = unprotectSecret(out[field]);
      if (plain == null) {
        sealed[field] = out[field];
        out[field] = null;
        unreadable = true;
      } else {
        out[field] = plain;
      }
    }
  }
  if (typeof out.expiresAt === 'string' && isEncrypted(out.expiresAt)) {
    const plain = unprotectSecret(out.expiresAt);
    if (plain == null) {
      sealed.expiresAt = out.expiresAt;
      out.expiresAt = null;
      unreadable = true;
    } else {
      const num = Number(plain);
      out.expiresAt = Number.isFinite(num) ? num : null;
    }
  } else if (typeof out.expiresAt === 'string' && out.expiresAt.trim()) {
    const num = Number(out.expiresAt);
    out.expiresAt = Number.isFinite(num) ? num : null;
  }
  if (unreadable) {
    out.unreadable = true;
    out.sealed = sealed;
  }
  return out;
}

/**
 * Load per-server MCP policies, cached tool schemas, and encrypted OAuth credentials.
 */
export function loadMcpHubState(file = mcpHubFile()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rawPolicies = parsed?.policies && typeof parsed.policies === 'object' && !Array.isArray(parsed.policies)
      ? parsed.policies
      : {};
    const policies = {};
    for (const [name, p] of Object.entries(rawPolicies)) {
      if (p && typeof p === 'object') policies[name] = normalizeServerHubPolicy(p);
    }
    const rawSchemas = parsed?.toolSchemasCache && typeof parsed.toolSchemasCache === 'object' && !Array.isArray(parsed.toolSchemasCache)
      ? parsed.toolSchemasCache
      : {};
    const toolSchemasCache = {};
    for (const [name, entry] of Object.entries(rawSchemas)) {
      if (entry && Array.isArray(entry.tools)) {
        toolSchemasCache[name] = {
          updatedAt: Number(entry.updatedAt) || 0,
          tools: entry.tools,
        };
      }
    }
    const rawOAuth = parsed?.oauth && typeof parsed.oauth === 'object' && !Array.isArray(parsed.oauth)
      ? parsed.oauth
      : {};
    const oauth = {};
    for (const [name, entry] of Object.entries(rawOAuth)) {
      const dec = unprotectOAuthEntry(entry);
      if (dec) oauth[name] = dec;
    }
    return { policies, toolSchemasCache, oauth };
  } catch {
    return { policies: {}, toolSchemasCache: {}, oauth: {} };
  }
}

/**
 * Save per-server MCP policies, cached tool schemas, and encrypted OAuth credentials.
 */
export function saveMcpHubState(state, file = mcpHubFile()) {
  const policies = {};
  for (const [name, p] of Object.entries(state?.policies ?? {})) {
    if (p && typeof p === 'object') policies[name] = normalizeServerHubPolicy(p);
  }
  const toolSchemasCache = {};
  for (const [name, entry] of Object.entries(state?.toolSchemasCache ?? {})) {
    if (entry && Array.isArray(entry.tools)) {
      toolSchemasCache[name] = {
        updatedAt: Number(entry.updatedAt) || 0,
        tools: entry.tools,
      };
    }
  }
  const oauth = {};
  for (const [name, entry] of Object.entries(state?.oauth ?? {})) {
    if (entry && typeof entry === 'object') oauth[name] = protectOAuthEntry(entry);
  }
  writeJsonAtomic(file, { policies, toolSchemasCache, oauth });
}

export function getServerHubPolicy(hubState, server) {
  const name = typeof server === 'string' ? server : server?.name;
  const raw = (hubState?.policies ?? {})[name] ?? {};
  return normalizeServerHubPolicy(raw, typeof server === 'object' ? server : null);
}

export function updateServerHubPolicy(serverName, patch, { file = mcpHubFile(), server = null } = {}) {
  const cleanName = String(serverName ?? '').trim();
  if (!cleanName) throw new Error('server name is required');
  const state = loadMcpHubState(file);
  const current = getServerHubPolicy(state, server ?? cleanName);
  const nextPolicy = normalizeServerHubPolicy({ ...current, ...patch }, server);
  state.policies[cleanName] = nextPolicy;
  saveMcpHubState(state, file);
  return nextPolicy;
}

/**
 * Differentiate caller keys into 'owner' (interactive sessions on this computer or WSL)
 * versus 'worker' (remote SSH / network workers). Fails closed to 'worker'.
 */
export function classifyMcpCaller({ key, remoteAddress, settings = {} } = {}) {
  const keyId = key?.id ?? null;
  const rawEntry = keyId ? settings?.gatewayKeys?.[keyId] : null;
  if (rawEntry?.role === 'worker' || rawEntry?.targetKind === 'ssh') {
    return 'worker';
  }
  if (keyId && settings?.t3Environments && typeof settings.t3Environments === 'object') {
    const matchingEnvs = Object.values(settings.t3Environments).filter((e) => e && e.keyId === keyId);
    if (matchingEnvs.length > 0) {
      const hasOwnerEnv = matchingEnvs.some((e) => e.kind === 'local' || e.kind === 'wsl');
      const hasSshEnv = matchingEnvs.some((e) => e.kind === 'ssh');
      if (hasSshEnv && !hasOwnerEnv) return 'worker';
    }
  }
  const addrKind = classifyRemoteAddress(remoteAddress);
  if (addrKind === 'lan') return 'worker';
  if (addrKind === 'localhost' || addrKind === 'wsl') return 'owner';
  return 'worker';
}

function tokenizeToolName(name) {
  const spaced = String(name ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase();
  return spaced.split(/[^a-z0-9]+/).filter(Boolean);
}

const PRIVATE_DM_TOKENS = new Set(['dm', 'dms', 'im', 'ims', 'mpim', 'mpims']);

const HARD_WRITE_TOKENS = new Set([
  'create', 'update', 'edit', 'modify', 'patch', 'put', 'write', 'save', 'set',
  'add', 'insert', 'append', 'upload', 'delete', 'remove', 'destroy', 'drop',
  'purge', 'clear', 'archive', 'close', 'reopen', 'merge', 'push', 'revert',
  'reset', 'send', 'reply', 'react', 'schedule', 'publish', 'broadcast', 'notify',
  'invite', 'kick', 'assign', 'transition', 'approve', 'reject', 'cancel',
  'trigger', 'deploy', 'install', 'uninstall', 'revoke', 'rotate', 'grant',
  'destructive',
]);

const LEADING_WRITE_TOKENS = new Set([
  'post', 'commit', 'run', 'start', 'stop', 'restart', 'draft', 'share',
  'move', 'rename', 'copy', 'enable', 'disable', 'toggle', 'join', 'leave',
]);

const READ_TOKENS = new Set([
  'get', 'read', 'list', 'search', 'find', 'query', 'fetch', 'lookup',
  'inspect', 'describe', 'view', 'show', 'count', 'check', 'status', 'whoami',
  'info', 'ping', 'health', 'history', 'replies', 'comments', 'download',
  'browse', 'discover',
]);

/**
 * Default-deny read-only classifier for `workerMode: 'read-only'`.
 * Hides write, send, delete, destructive, and private direct-message tools.
 */
export function isReadOnlyTool(tool) {
  if (!tool || typeof tool.name !== 'string') return false;
  const lower = tool.name.toLowerCase();
  const tokens = tokenizeToolName(tool.name);
  if (!tokens.length) return false;

  if (tokens.some((t) => PRIVATE_DM_TOKENS.has(t))) return false;
  if (/(^|[_-])(direct|private)[_-]messages?($|[_-])/.test(lower)) return false;

  const annotations = tool.annotations && typeof tool.annotations === 'object' ? tool.annotations : null;
  if (annotations?.destructiveHint === true) return false;
  if (annotations?.readOnlyHint === false) return false;

  if (tokens.some((t) => HARD_WRITE_TOKENS.has(t))) return false;
  if (LEADING_WRITE_TOKENS.has(tokens[0])) return false;

  // Allow `executeRead`, while rejecting `execute`, `executeWrite`, or `executeCommand`.
  if (tokens.includes('execute') && !tokens.includes('read')) return false;

  if (annotations?.readOnlyHint === true) return true;

  return tokens.some((t) => READ_TOKENS.has(t));
}

export function isReadOnlyToolName(toolName) {
  return isReadOnlyTool({ name: String(toolName ?? '') });
}

/**
 * Determine whether a tool on a server is visible and callable by `callerKind` ('owner' | 'worker').
 */
export function isToolPermitted(tool, server, policy, callerKind = 'worker') {
  if (!tool || typeof tool.name !== 'string' || !server || server.disabled) return false;
  const norm = normalizeServerHubPolicy(policy, server);
  if (callerKind === 'owner') {
    if (!norm.enabled) return false;
    if (norm.disabledTools.includes(tool.name)) return false;
    return true;
  }
  // Remote worker access
  if (norm.workerMode === 'off') return false;
  if (norm.workerMode === 'read-only') {
    return isReadOnlyTool(tool);
  }
  if (norm.workerMode === 'custom') {
    return norm.workerAllowedTools.includes(tool.name);
  }
  return false;
}

export function effectiveServerExposure(policy, toolCount, threshold = DEFAULT_SEARCH_TOOL_THRESHOLD) {
  const mode = policy?.exposure ?? 'auto';
  if (mode === 'direct') return 'direct';
  if (mode === 'search') return 'search';
  return toolCount > threshold ? 'search' : 'direct';
}

/**
 * Build the namespaced tool identifier `<server>__<tool>`. If longer than 64 characters,
 * compress deterministically so strict clients (such as OpenAI/Codex) accept `tools/list`.
 */
export function formatNamespacedToolName(serverName, toolName) {
  const raw = `${serverName}__${toolName}`;
  if (raw.length <= 64) return raw;
  const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 8);
  const safePrefix = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 55);
  return `${safePrefix}_${hash}`;
}

/**
 * Split `<server>__<tool>` back into `{ serverName, toolName }`, matching known server
 * names longest-first so a server name containing an underscore still resolves cleanly.
 */
export function parseNamespacedToolName(fullName, knownServerNames = [], aliasMap = null) {
  const clean = String(fullName ?? '').trim();
  if (!clean) return null;
  if (aliasMap && aliasMap.has(clean)) return aliasMap.get(clean);

  const ordered = [...knownServerNames].sort((a, b) => b.length - a.length);
  for (const sName of ordered) {
    const prefix = `${sName}__`;
    if (clean.startsWith(prefix) && clean.length > prefix.length) {
      return { serverName: sName, toolName: clean.slice(prefix.length) };
    }
  }
  const idx = clean.indexOf('__');
  if (idx <= 0 || idx + 2 >= clean.length) return null;
  return { serverName: clean.slice(0, idx), toolName: clean.slice(idx + 2) };
}

function withoutSwitchboardSecrets(env) {
  return Object.fromEntries(
    Object.entries(env ?? {}).filter(([k]) => k.toUpperCase() !== 'SWITCHBOARD_CLIENT_KEY'),
  );
}

function spawnStdioServerProcess(server, { spawnImpl = spawn, platform = process.platform, env = process.env } = {}) {
  const cmd = String(server.command ?? '').trim();
  const args = Array.isArray(server.args) ? server.args.map(String) : [];
  if (!isValidStdioCommand(cmd) || !isValidStdioArgs(args)) {
    throw new Error(`Unsafe stdio command or arguments for MCP server "${server.name}"`);
  }
  const childEnv = {
    ...withoutSwitchboardSecrets(env),
    ...(server.env && typeof server.env === 'object' ? server.env : {}),
  };

  const needsWinCmd = platform === 'win32'
    && (/\.(cmd|bat)$/i.test(cmd) || (!path.isAbsolute(cmd) && !/\.(exe|com)$/i.test(cmd) && cmd.toLowerCase() !== 'node'));
  if (needsWinCmd) {
    const quoted = quoteWinShellArgs([cmd, ...args], 'win32').join(' ');
    return spawnImpl('cmd.exe', ['/d', '/s', '/v:off', '/c', `"${quoted}"`], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
      windowsVerbatimArguments: true,
    });
  }

  return spawnImpl(cmd, args, {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false,
  });
}

function serverSignature(server) {
  return JSON.stringify([
    server?.command ?? '',
    Array.isArray(server?.args) ? server.args : [],
    server?.env ?? {},
  ]);
}

/**
 * Streaming parser for MCP stdio stdout: supports standard newline-delimited JSON-RPC
 * as well as LSP-style `Content-Length` frames.
 */
export function createJsonRpcFrameParser(onMessage) {
  let buf = Buffer.alloc(0);

  return function push(chunk) {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    for (;;) {
      if (buf.length === 0) return;

      // Skip leading whitespace / blank lines between frames.
      let start = 0;
      while (start < buf.length && (buf[start] === 0x0a || buf[start] === 0x0d || buf[start] === 0x20 || buf[start] === 0x09)) {
        start += 1;
      }
      if (start > 0) buf = buf.subarray(start);
      if (buf.length === 0) return;

      // Content-Length header framing
      if (buf.length >= 15 && buf.subarray(0, 15).toString('ascii').toLowerCase() === 'content-length:') {
        const sepIdx = buf.indexOf('\r\n\r\n');
        const lfSepIdx = sepIdx === -1 ? buf.indexOf('\n\n') : -1;
        const headerEnd = sepIdx !== -1 ? sepIdx : lfSepIdx;
        const sepLen = sepIdx !== -1 ? 4 : 2;
        if (headerEnd === -1) return;
        const headerText = buf.subarray(0, headerEnd).toString('ascii');
        const match = /content-length:\s*(\d+)/i.exec(headerText);
        const bodyLen = match ? Number(match[1]) : NaN;
        if (!Number.isFinite(bodyLen) || bodyLen < 0) {
          buf = buf.subarray(headerEnd + sepLen);
          continue;
        }
        if (buf.length < headerEnd + sepLen + bodyLen) return;
        const rawJson = buf.subarray(headerEnd + sepLen, headerEnd + sepLen + bodyLen).toString('utf8');
        buf = buf.subarray(headerEnd + sepLen + bodyLen);
        try {
          onMessage(JSON.parse(rawJson));
        } catch { /* ignore malformed line */ }
        continue;
      }

      // Standard MCP newline-delimited JSON
      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = buf.subarray(0, nlIdx).toString('utf8').trim();
      buf = buf.subarray(nlIdx + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line));
      } catch { /* ignore non-JSON diagnostic line on stdout */ }
    }
  };
}

/**
 * Shared warm child-process manager for local stdio MCP servers:
 * - At most one child process per server name
 * - Lazy start on first request (single-flight)
 * - Serialized JSON-RPC requests per server with 30s per-call timeout
 * - Automatic eviction & clean respawn on crash or timeout
 * - Automatic idle shutdown after 15 minutes
 */
export function createStdioPool({
  spawnImpl = spawn,
  platform = process.platform,
  env = process.env,
  callTimeoutMs = DEFAULT_STDIO_CALL_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STDIO_IDLE_TIMEOUT_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const entries = new Map();

  function evictEntry(name, entry, reason) {
    if (entries.get(name) === entry) {
      entries.delete(name);
    }
    if (entry.idleTimer) {
      clearTimer(entry.idleTimer);
      entry.idleTimer = null;
    }
    entry.closed = true;
    for (const [, pending] of entry.pending) {
      clearTimer(pending.timer);
      pending.reject(reason instanceof Error ? reason : new Error(String(reason)));
    }
    entry.pending.clear();
    try { entry.child?.stdin?.end(); } catch { /* ignore */ }
    try { entry.child?.kill(); } catch { /* ignore */ }
  }

  function touchIdle(name, entry) {
    if (entry.idleTimer) {
      clearTimer(entry.idleTimer);
      entry.idleTimer = null;
    }
    if (entry.closed || idleTimeoutMs <= 0) return;
    entry.idleTimer = setTimer(() => {
      entry.idleTimer = null;
      if (entry.inFlight === 0 && !entry.closed) {
        evictEntry(name, entry, new Error(`MCP stdio server "${name}" idle shutdown`));
      }
    }, idleTimeoutMs);
    entry.idleTimer?.unref?.();
  }

  function sendRawRpc(name, entry, method, params, timeoutMs = callTimeoutMs) {
    return new Promise((resolve, reject) => {
      if (entry.closed || !entry.child || !entry.child.stdin || entry.child.stdin.destroyed) {
        reject(new Error(`MCP stdio server "${name}" is not running`));
        return;
      }
      const id = entry.nextId;
      entry.nextId += 1;
      const timer = setTimer(() => {
        entry.pending.delete(id);
        const err = new Error(`MCP stdio server "${name}" timed out after ${timeoutMs}ms on ${method}`);
        evictEntry(name, entry, err);
        reject(err);
      }, timeoutMs);
      timer?.unref?.();

      entry.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      }) + '\n';

      try {
        entry.child.stdin.write(payload, 'utf8', (writeErr) => {
          if (writeErr && entry.pending.has(id)) {
            entry.pending.delete(id);
            clearTimer(timer);
            evictEntry(name, entry, writeErr);
            reject(writeErr);
          }
        });
      } catch (err) {
        entry.pending.delete(id);
        clearTimer(timer);
        evictEntry(name, entry, err);
        reject(err);
      }
    });
  }

  function spawnAndInitialize(server) {
    const name = server.name;
    const sig = serverSignature(server);
    const child = spawnStdioServerProcess(server, { spawnImpl, platform, env });

    const entry = {
      name,
      sig,
      child,
      closed: false,
      nextId: 1,
      inFlight: 0,
      pending: new Map(),
      stderrTail: '',
      idleTimer: null,
      readyPromise: null,
      queue: Promise.resolve(),
    };

    const parseStdout = createJsonRpcFrameParser((msg) => {
      if (!msg || typeof msg !== 'object' || msg.id === undefined || msg.id === null) return;
      const pending = entry.pending.get(msg.id);
      if (!pending) return;
      entry.pending.delete(msg.id);
      clearTimer(pending.timer);
      if (msg.error) {
        const errMsg = typeof msg.error?.message === 'string'
          ? msg.error.message
          : JSON.stringify(msg.error);
        const rpcErr = new Error(errMsg);
        rpcErr.code = msg.error?.code;
        rpcErr.data = msg.error?.data;
        pending.reject(rpcErr);
      } else {
        pending.resolve(msg.result);
      }
    });

    child.stdout?.on('data', (chunk) => parseStdout(chunk));
    child.stderr?.on('data', (chunk) => {
      entry.stderrTail = (entry.stderrTail + chunk.toString('utf8')).slice(-2048);
    });
    child.on('error', (err) => {
      evictEntry(name, entry, new Error(`MCP stdio server "${name}" failed to start: ${err.message}`));
    });
    child.on('close', (code, signal) => {
      const detail = entry.stderrTail.trim() ? `: ${entry.stderrTail.trim().split(/\r?\n/).pop()}` : '';
      evictEntry(
        name,
        entry,
        new Error(`MCP stdio server "${name}" exited (${signal || `code ${code ?? 'unknown'}`})${detail}`),
      );
    });

    entries.set(name, entry);

    entry.readyPromise = (async () => {
      await sendRawRpc(name, entry, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'switchboard', version: '1.0.0' },
      }, callTimeoutMs);
      if (!entry.closed && entry.child?.stdin && !entry.child.stdin.destroyed) {
        entry.child.stdin.write(JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }) + '\n');
      }
      touchIdle(name, entry);
      return entry;
    })();

    // Prevent unhandled rejection warnings if startup fails before a second waiter attaches.
    entry.readyPromise.catch(() => {});
    return entry;
  }

  async function ensureWarm(server) {
    const name = server.name;
    const sig = serverSignature(server);
    const existing = entries.get(name);
    if (existing && !existing.closed && existing.sig === sig) {
      await existing.readyPromise;
      return existing;
    }
    if (existing && !existing.closed) {
      evictEntry(name, existing, new Error(`MCP stdio server "${name}" configuration changed`));
    }
    const fresh = spawnAndInitialize(server);
    await fresh.readyPromise;
    return fresh;
  }

  async function request(server, method, params, { timeoutMs = callTimeoutMs } = {}) {
    const entry = await ensureWarm(server);
    const run = async () => {
      if (entry.closed) {
        const respawned = await ensureWarm(server);
        return runOnEntry(respawned);
      }
      return runOnEntry(entry);
    };

    const runOnEntry = async (target) => {
      target.inFlight += 1;
      if (target.idleTimer) {
        clearTimer(target.idleTimer);
        target.idleTimer = null;
      }
      try {
        return await sendRawRpc(server.name, target, method, params, timeoutMs);
      } finally {
        target.inFlight = Math.max(0, target.inFlight - 1);
        if (!target.closed && target.inFlight === 0) {
          touchIdle(server.name, target);
        }
      }
    };

    const task = entry.queue.then(run, run);
    entry.queue = task.catch(() => {});
    return task;
  }

  async function closeServer(name) {
    const existing = entries.get(name);
    if (existing) {
      evictEntry(name, existing, new Error(`MCP stdio server "${name}" stopped`));
    }
  }

  async function closeAll() {
    for (const [name, entry] of [...entries.entries()]) {
      evictEntry(name, entry, new Error('Switchboard MCP relay stopped'));
    }
  }

  function stats() {
    const warm = [];
    for (const [name, entry] of entries.entries()) {
      if (!entry.closed) {
        warm.push({
          name,
          pid: entry.child?.pid ?? null,
          inFlight: entry.inFlight,
        });
      }
    }
    return warm;
  }

  return {
    request,
    closeServer,
    closeAll,
    stats,
  };
}

function parseSseJsonRpcMessage(sseText, expectedId) {
  let fallback = null;
  for (const line of String(sseText ?? '').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (parsed.id === expectedId) return parsed;
        if (parsed.result !== undefined || parsed.error !== undefined) fallback = parsed;
      }
    } catch { /* ignore non-JSON SSE data */ }
  }
  return fallback;
}

/**
 * Send one Streamable HTTP MCP JSON-RPC call to a remote `https://` (or `http://`) server.
 * Supports JSON responses, `text/event-stream` SSE responses, `Mcp-Session-Id` tracking,
 * and an async `getAuthHeaders(server, { forceRefresh })` hook for Slice 2 OAuth 2.1.
 */
export function createRemoteMcpTransport({
  fetchImpl = fetch,
  callTimeoutMs = DEFAULT_STDIO_CALL_TIMEOUT_MS,
  getAuthHeaders = null,
  onUnauthorized = null,
} = {}) {
  const sessions = new Map(); // serverName -> { url, sessionId, initialized }
  let nextRpcId = 1;

  async function postJsonRpc(server, payload, authHeaders = {}, sessionId = null) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(server.headers && typeof server.headers === 'object' ? server.headers : {}),
      ...authHeaders,
    };
    if (sessionId) headers['mcp-session-id'] = sessionId;

    const res = await fetchImpl(server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(callTimeoutMs),
    });
    const newSessionId = res.headers?.get?.('mcp-session-id') || sessionId || null;
    return { res, sessionId: newSessionId };
  }

  async function sendOnce(server, method, params, { forceRefresh = false } = {}) {
    const authHeaders = getAuthHeaders ? (await getAuthHeaders(server, { forceRefresh })) ?? {} : {};
    let sess = sessions.get(server.name);
    if (sess && sess.url !== server.url) {
      sessions.delete(server.name);
      sess = null;
    }

    if (!sess?.initialized) {
      const initId = nextRpcId++;
      const { res: initRes, sessionId } = await postJsonRpc(server, {
        jsonrpc: '2.0',
        id: initId,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'switchboard', version: '1.0.0' },
        },
      }, authHeaders, null);

      if (initRes.status === 401 || initRes.status === 403) {
        const err = new Error(`MCP server "${server.name}" refused authorization (HTTP ${initRes.status})`);
        err.status = initRes.status;
        err.wwwAuthenticate = initRes.headers?.get?.('www-authenticate') || null;
        throw err;
      }
      if (!initRes.ok) {
        throw new Error(`MCP server "${server.name}" initialize failed (HTTP ${initRes.status})`);
      }
      // Best-effort initialized notification
      try {
        await postJsonRpc(server, {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }, authHeaders, sessionId);
      } catch { /* some stateless HTTP MCP servers ignore notifications */ }

      sess = { url: server.url, sessionId, initialized: true };
      sessions.set(server.name, sess);
    }

    const id = nextRpcId++;
    const { res, sessionId } = await postJsonRpc(server, {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    }, authHeaders, sess.sessionId);

    if (sessionId && sess) sess.sessionId = sessionId;

    if (res.status === 401 || res.status === 403) {
      sessions.delete(server.name);
      const err = new Error(`MCP server "${server.name}" refused authorization (HTTP ${res.status})`);
      err.status = res.status;
      err.wwwAuthenticate = res.headers?.get?.('www-authenticate') || null;
      throw err;
    }

    // If a stateful Streamable HTTP server expired its Mcp-Session-Id (404 with session header), clear and retry once.
    if (res.status === 404 && sess?.sessionId && !forceRefresh) {
      sessions.delete(server.name);
      return sendOnce(server, method, params, { forceRefresh: true });
    }

    const contentType = String(res.headers?.get?.('content-type') ?? '').toLowerCase();
    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(`MCP server "${server.name}" returned HTTP ${res.status}: ${rawText.slice(0, 240)}`);
    }

    const msg = contentType.includes('text/event-stream')
      ? parseSseJsonRpcMessage(rawText, id)
      : JSON.parse(rawText);

    if (!msg || typeof msg !== 'object') {
      throw new Error(`MCP server "${server.name}" returned an invalid JSON-RPC response`);
    }
    if (msg.error) {
      const rpcErr = new Error(typeof msg.error?.message === 'string' ? msg.error.message : JSON.stringify(msg.error));
      rpcErr.code = msg.error?.code;
      throw rpcErr;
    }
    return msg.result;
  }

  async function request(server, method, params) {
    try {
      return await sendOnce(server, method, params, { forceRefresh: false });
    } catch (err) {
      if ((err?.status === 401 || err?.status === 403) && getAuthHeaders) {
        try {
          return await sendOnce(server, method, params, { forceRefresh: true });
        } catch (retryErr) {
          if ((retryErr?.status === 401 || retryErr?.status === 403) && onUnauthorized) {
            await onUnauthorized(server, retryErr);
          }
          throw retryErr;
        }
      }
      if ((err?.status === 401 || err?.status === 403) && onUnauthorized) {
        await onUnauthorized(server, err);
      }
      throw err;
    }
  }

  function clearSession(serverName) {
    sessions.delete(serverName);
  }

  return { request, clearSession };
}

/**
 * Discover upstream MCP servers known to Switchboard:
 * - Servers added to `mcp.json` or active in local tool configs
 * - Catalogue / featured servers that have an explicit policy or OAuth session in `mcp-hub.json`
 * - Never includes Switchboard's own `switchboard-mcp.mjs` forwarder entry.
 */
export function resolveHubServers({
  serversFile = mcpFile(),
  hubFile = mcpHubFile(),
  includeClientConfigs = true,
} = {}) {
  const reg = loadServers(serversFile);
  const hubState = loadMcpHubState(hubFile);
  const knownCatalog = [...FEATURED, ...catalogServers()];

  const baseList = includeClientConfigs
    ? activeServers(reg)
    : [...(reg.servers ?? [])];

  const byName = new Map();
  for (const srv of baseList) {
    if (!srv?.name || isSwitchboardSelfServer(srv)) continue;
    byName.set(srv.name, { ...srv });
  }

  const configuredNames = new Set([
    ...Object.keys(hubState.policies ?? {}),
    ...Object.keys(hubState.oauth ?? {}),
  ]);
  for (const name of configuredNames) {
    if (byName.has(name) || name === SWITCHBOARD_MCP_SERVER_NAME) continue;
    const fromCatalog = knownCatalog.find((s) => s.name === name);
    if (fromCatalog && !isSwitchboardSelfServer(fromCatalog)) {
      byName.set(name, { ...fromCatalog });
    } else if (hubState.oauth?.[name]?.serverUrl) {
      byName.set(name, { name, url: hubState.oauth[name].serverUrl, label: name });
    }
  }

  return [...byName.values()];
}

function scoreToolMatch(server, tool, queryTokens, fullQuery) {
  if (!queryTokens.length) return 1;
  const serverHay = `${server.name} ${server.label || ''} ${server.title || ''}`.toLowerCase();
  const toolNameLower = String(tool.name ?? '').toLowerCase();
  const descLower = String(tool.description ?? '').toLowerCase();
  const combined = `${serverHay} ${toolNameLower} ${descLower}`;

  if (!queryTokens.every((tok) => combined.includes(tok))) {
    // Allow partial match if at least one token matches strongly, else 0
    const matchedCount = queryTokens.filter((tok) => combined.includes(tok)).length;
    if (matchedCount === 0) return 0;
    return matchedCount * 2;
  }

  let score = 20;
  if (toolNameLower === fullQuery || `${server.name}__${toolNameLower}` === fullQuery) score += 50;
  else if (toolNameLower.includes(fullQuery)) score += 25;
  for (const tok of queryTokens) {
    if (toolNameLower.includes(tok)) score += 10;
    if (server.name.toLowerCase().includes(tok)) score += 6;
    if (descLower.includes(tok)) score += 3;
  }
  return score;
}

export const DEFAULT_FILE_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_MAX_FILE_BYTES = 256 * 1024 * 1024;

/**
 * Ephemeral streaming file transfer store backing `GET/POST /v1/mcp/files`.
 * Supports both zero-buffer live upstream streams (such as Slack `url_private_download`)
 * and staged binary uploads between caller machines and the host.
 */
export function createMcpFileStore({
  tempRoot = os.tmpdir(),
  ttlMs = DEFAULT_FILE_TTL_MS,
  maxBytes = DEFAULT_MAX_FILE_BYTES,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const entries = new Map();
  const stageDir = path.join(tempRoot, `switchboard-mcp-stage-${process.pid}`);

  function removeEntry(fileId) {
    const entry = entries.get(fileId);
    if (!entry) return;
    entries.delete(fileId);
    if (entry.timer) clearTimer(entry.timer);
    if (entry.filePath) {
      try { fs.rmSync(entry.filePath, { force: true }); } catch { /* ignore */ }
    }
  }

  function scheduleExpiry(fileId) {
    const timer = setTimer(() => removeEntry(fileId), ttlMs);
    timer?.unref?.();
    return timer;
  }

  function sanitizeFileName(raw) {
    return path.basename(String(raw || 'attachment.bin')).replace(/[^A-Za-z0-9._-]/g, '_') || 'attachment.bin';
  }

  /**
   * Register a lazy readable stream factory (for example, streaming an authenticated HTTPS download)
   * without buffering the file on the host.
   */
  function registerStream({
    fileName = 'attachment.bin',
    mimeType = 'application/octet-stream',
    keyId = null,
    oneTime = true,
    openStream,
  }) {
    if (typeof openStream !== 'function') {
      throw new Error('openStream callback is required');
    }
    const fileId = crypto.randomBytes(16).toString('hex');
    const cleanName = sanitizeFileName(fileName);
    const timer = scheduleExpiry(fileId);
    entries.set(fileId, {
      fileId,
      fileName: cleanName,
      mimeType: String(mimeType || 'application/octet-stream'),
      keyId,
      oneTime: Boolean(oneTime),
      openStream,
      filePath: null,
      bytes: null,
      timer,
    });
    return {
      fileId,
      fileName: cleanName,
      mimeType: String(mimeType || 'application/octet-stream'),
      url: `/v1/mcp/files/${fileId}`,
    };
  }

  /**
   * Register an existing host file path for streaming to a remote caller.
   */
  function registerLocalFile(hostPath, {
    fileName = path.basename(hostPath),
    mimeType = 'application/octet-stream',
    keyId = null,
    oneTime = false,
  } = {}) {
    const stat = fs.statSync(hostPath);
    return registerStream({
      fileName,
      mimeType,
      keyId,
      oneTime,
      openStream: async () => ({
        stream: fs.createReadStream(hostPath),
        contentLength: stat.size,
      }),
    });
  }

  /**
   * Stream an incoming `POST /v1/mcp/files` request body to disk in temp space.
   */
  function stageUpload(req, {
    fileName = 'upload.bin',
    mimeType = 'application/octet-stream',
    keyId = null,
  } = {}) {
    return new Promise((resolve, reject) => {
      fs.mkdirSync(stageDir, { recursive: true });
      const fileId = crypto.randomBytes(16).toString('hex');
      const cleanName = sanitizeFileName(fileName);
      const filePath = path.join(stageDir, `${fileId}-${cleanName}`);
      const out = fs.createWriteStream(filePath, { mode: 0o600 });
      let bytes = 0;
      let failed = false;

      const fail = (err) => {
        if (failed) return;
        failed = true;
        try { out.destroy(); } catch { /* ignore */ }
        try { fs.rmSync(filePath, { force: true }); } catch { /* ignore */ }
        reject(err);
      };

      req.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          req.destroy();
          fail(Object.assign(new Error('Uploaded file exceeds maximum transfer size'), { status: 413 }));
        }
      });
      req.on('error', fail);
      out.on('error', fail);
      req.pipe(out);

      out.on('finish', () => {
        if (failed) return;
        const timer = scheduleExpiry(fileId);
        entries.set(fileId, {
          fileId,
          fileName: cleanName,
          mimeType: String(mimeType || 'application/octet-stream'),
          keyId: null,
          uploadedByKeyId: keyId,
          oneTime: false,
          openStream: null,
          filePath,
          bytes,
          timer,
        });
        resolve({
          fileId,
          fileName: cleanName,
          mimeType: String(mimeType || 'application/octet-stream'),
          bytes,
          filePath,
          url: `/v1/mcp/files/${fileId}`,
        });
      });
    });
  }

  async function openForRead(fileId, callerKeyId = null) {
    const entry = entries.get(String(fileId ?? '').trim());
    if (!entry) return null;
    if (entry.keyId && callerKeyId && entry.keyId !== callerKeyId) {
      return { forbidden: true };
    }
    if (entry.filePath) {
      return {
        fileName: entry.fileName,
        mimeType: entry.mimeType,
        contentLength: entry.bytes,
        stream: fs.createReadStream(entry.filePath),
        cleanup: () => { if (entry.oneTime) removeEntry(entry.fileId); },
      };
    }
    const opened = await entry.openStream();
    let nodeStream = opened?.stream ?? opened;
    if (nodeStream && typeof nodeStream.pipe !== 'function' && typeof Readable.fromWeb === 'function') {
      nodeStream = Readable.fromWeb(nodeStream);
    }
    return {
      fileName: opened?.fileName || entry.fileName,
      mimeType: opened?.mimeType || entry.mimeType,
      contentLength: opened?.contentLength ?? null,
      stream: nodeStream,
      cleanup: () => { if (entry.oneTime) removeEntry(entry.fileId); },
    };
  }

  function close() {
    for (const id of [...entries.keys()]) removeEntry(id);
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  return {
    registerStream,
    registerLocalFile,
    stageUpload,
    openForRead,
    removeEntry,
    close,
  };
}

/**
 * Create Switchboard's central MCP Relay & Tool Hub.
 */
export function createMcpHub({
  serversFile = undefined,
  hubFile = undefined,
  includeClientConfigs = true,
  getServers = undefined,
  getHubState = undefined,
  saveHubState = undefined,
  stdioPool = null,
  remoteTransport = null,
  spawnImpl = spawn,
  fetchImpl = fetch,
  callTimeoutMs = DEFAULT_STDIO_CALL_TIMEOUT_MS,
  idleTimeoutMs = DEFAULT_STDIO_IDLE_TIMEOUT_MS,
  searchThreshold = DEFAULT_SEARCH_TOOL_THRESHOLD,
  toolsCacheTtlMs = DEFAULT_TOOLS_CACHE_TTL_MS,
  allowHttpLoopback = false,
  getAuthHeaders = undefined,
  onUnauthorized = undefined,
  companionProviders = undefined,
  fileStore = null,
  nowFn = () => Date.now(),
} = {}) {
  const effectiveHubFile = hubFile ?? mcpHubFile();
  const effectiveServersFile = serversFile ?? mcpFile();
  const readServers = getServers ?? (() => resolveHubServers({
    serversFile: effectiveServersFile,
    hubFile: effectiveHubFile,
    includeClientConfigs,
  }));
  const readHubState = getHubState ?? (() => loadMcpHubState(effectiveHubFile));
  const writeHubState = saveHubState !== undefined
    ? saveHubState
    : ((st) => saveMcpHubState(st, effectiveHubFile));

  const effectiveGetAuthHeaders = getAuthHeaders !== undefined
    ? getAuthHeaders
    : async (server, { forceRefresh = false } = {}) => {
      const token = await getValidMcpAccessToken(server, {
        hubFile: effectiveHubFile,
        fetchImpl,
        allowHttpLoopback,
        forceRefresh,
        nowFn,
      });
      return token ? { Authorization: `Bearer ${token}` } : {};
    };

  const effectiveOnUnauthorized = onUnauthorized !== undefined
    ? onUnauthorized
    : async (server, err) => {
      const reason = err?.wwwAuthenticate
        ? `${err.message} (${err.wwwAuthenticate})`
        : String(err?.message || 'HTTP 401');
      markMcpServerNeedsSignIn(server, reason, { hubFile: effectiveHubFile, nowFn });
    };

  const effectiveCompanionProviders = companionProviders !== undefined
    ? companionProviders
    : [createSlackCompanionProvider({
      hubFile: effectiveHubFile,
      fetchImpl,
      allowHttpLoopback,
      nowFn,
    })];

  const files = fileStore ?? createMcpFileStore();
  const pool = stdioPool ?? createStdioPool({
    spawnImpl,
    callTimeoutMs,
    idleTimeoutMs,
  });

  const remote = remoteTransport ?? createRemoteMcpTransport({
    fetchImpl,
    callTimeoutMs,
    getAuthHeaders: effectiveGetAuthHeaders,
    onUnauthorized: effectiveOnUnauthorized,
  });

  const liveToolsCache = new Map(); // serverName -> { at, sig, tools }
  const aliasToTarget = new Map();  // shortenedName -> { serverName, toolName }

  function serverCacheSig(server) {
    return JSON.stringify([server.url ?? '', server.command ?? '', server.args ?? [], Boolean(server.disabled)]);
  }

  function companionToolsFor(server, hubState) {
    const extra = [];
    for (const provider of effectiveCompanionProviders) {
      if (provider && typeof provider.matches === 'function' && provider.matches(server, hubState)) {
        const list = typeof provider.tools === 'function' ? provider.tools(server, hubState) : (provider.tools ?? []);
        for (const t of list) extra.push(t);
      }
    }
    return extra;
  }

  async function fetchUpstreamTools(server, hubState, { force = false } = {}) {
    const now = nowFn();
    const sig = serverCacheSig(server);
    const cached = liveToolsCache.get(server.name);
    if (!force && cached && cached.sig === sig && (now - cached.at) < toolsCacheTtlMs) {
      return [...cached.tools, ...companionToolsFor(server, hubState)];
    }

    let upstream;
    if (server.url) {
      upstream = remote;
    } else if (server.command) {
      upstream = pool;
    } else {
      return [];
    }

    // A long list arrives in pages, each naming the next with a cursor. Reading only the
    // first would hide the rest without a word. A server that repeats a cursor, or never
    // stops handing out new ones, must not keep this going for ever.
    const rawTools = [];
    const seenCursors = new Set();
    let cursor = null;
    for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
      const result = await upstream.request(server, 'tools/list', cursor === null ? {} : { cursor });
      if (Array.isArray(result?.tools)) rawTools.push(...result.tools.filter((t) => t && typeof t.name === 'string'));
      const next = result?.nextCursor;
      if (typeof next !== 'string' || !next || seenCursors.has(next)) break;
      seenCursors.add(next);
      cursor = next;
    }
    liveToolsCache.set(server.name, { at: now, sig, tools: rawTools });

    // Best-effort persist tool summaries so UI per-tool checkboxes work without respawning idle servers.
    try {
      const prev = hubState?.toolSchemasCache?.[server.name];
      const prevNames = Array.isArray(prev?.tools) ? prev.tools.map((t) => t.name).join(',') : '';
      const nextNames = rawTools.map((t) => t.name).join(',');
      if (prevNames !== nextNames && writeHubState) {
        const latest = readHubState();
        latest.toolSchemasCache = {
          ...(latest.toolSchemasCache ?? {}),
          [server.name]: {
            updatedAt: now,
            tools: rawTools.map((t) => ({
              name: t.name,
              description: typeof t.description === 'string' ? t.description.slice(0, 240) : '',
              ...(t.annotations ? { annotations: t.annotations } : {}),
            })),
          },
        };
        writeHubState(latest);
      }
    } catch { /* non-fatal cache update */ }

    return [...rawTools, ...companionToolsFor(server, hubState)];
  }

  function eligibleServersForCaller(servers, hubState, callerKind) {
    return servers.filter((s) => {
      if (!s || s.disabled || isSwitchboardSelfServer(s)) return false;
      const policy = getServerHubPolicy(hubState, s);
      if (callerKind === 'owner') return policy.enabled;
      return policy.workerMode !== 'off';
    });
  }

  async function gatherPermittedCatalog(callerKind, { filterServer = null, force = false } = {}) {
    const servers = readServers();
    const hubState = readHubState();
    const candidates = eligibleServersForCaller(servers, hubState, callerKind)
      .filter((s) => !filterServer || s.name === filterServer);

    const settled = await Promise.all(candidates.map(async (server) => {
      const policy = getServerHubPolicy(hubState, server);
      try {
        const allTools = await fetchUpstreamTools(server, hubState, { force });
        const permitted = allTools.filter((t) => isToolPermitted(t, server, policy, callerKind));
        const exposure = effectiveServerExposure(policy, allTools.length, searchThreshold);
        return { server, policy, exposure, totalServerTools: allTools.length, permitted, error: null };
      } catch (err) {
        return { server, policy, exposure: 'search', totalServerTools: 0, permitted: [], error: String(err?.message || err) };
      }
    }));

    return { servers, hubState, entries: settled };
  }

  /**
   * Build the `tools/list` response for `callerKind` ('owner' | 'worker').
   * Direct servers expose `<server>__<tool>` eagerly; large or search-tier servers stay behind
   * `switchboard_tool_search` and `switchboard_tool_call`, which are always included.
   */
  async function listTools({ callerKind = 'worker' } = {}) {
    const { entries } = await gatherPermittedCatalog(callerKind);
    const tools = [...BUILTIN_HUB_TOOLS];

    for (const entry of entries) {
      if (entry.exposure !== 'direct') continue;
      const serverLabel = entry.server.label || entry.server.title || entry.server.name;
      for (const tool of entry.permitted) {
        const namespaced = formatNamespacedToolName(entry.server.name, tool.name);
        if (namespaced !== `${entry.server.name}__${tool.name}`) {
          aliasToTarget.set(namespaced, { serverName: entry.server.name, toolName: tool.name });
        }
        const rawDesc = typeof tool.description === 'string' ? tool.description.trim() : '';
        const prefix = `[${serverLabel}] `;
        const description = rawDesc.startsWith(`[${serverLabel}]`) || rawDesc.startsWith(`[${entry.server.name}]`)
          ? rawDesc
          : `${prefix}${rawDesc}`.trim();
        tools.push({
          name: namespaced,
          description,
          inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object'
            ? tool.inputSchema
            : { type: 'object', properties: {} },
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        });
      }
    }

    return { tools };
  }

  /**
   * Live search across all enabled & permitted tools for `callerKind` (both `search` and `direct`
   * exposure tiers, so servers toggled on mid-thread are immediately discoverable).
   */
  async function searchTools({ query = '', server = '', limit = 15, callerKind = 'worker' } = {}) {
    const cleanServer = String(server ?? '').trim();
    const cleanQuery = String(query ?? '').trim().toLowerCase();
    const maxItems = Math.max(1, Math.min(50, Number(limit) || 15));

    const { entries } = await gatherPermittedCatalog(callerKind, {
      filterServer: cleanServer || null,
    });

    const serverSummaries = entries.map((e) => ({
      server: e.server.name,
      label: e.server.label || e.server.title || e.server.name,
      exposure: e.exposure,
      availableToolCount: e.permitted.length,
      ...(e.error ? { status: 'unavailable', detail: e.error } : { status: 'ready' }),
    }));

    if (!cleanQuery && !cleanServer) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              servers: serverSummaries,
              hint: `Pass query or server to ${TOOL_SEARCH_NAME} to inspect tool input schemas, then invoke with ${TOOL_CALL_NAME}.`,
            }, null, 2),
          },
        ],
      };
    }

    const queryTokens = cleanQuery.split(/\s+/).filter(Boolean);
    const matches = [];

    for (const entry of entries) {
      for (const tool of entry.permitted) {
        const score = scoreToolMatch(entry.server, tool, queryTokens, cleanQuery);
        if (score <= 0) continue;
        const namespaced = formatNamespacedToolName(entry.server.name, tool.name);
        if (namespaced !== `${entry.server.name}__${tool.name}`) {
          aliasToTarget.set(namespaced, { serverName: entry.server.name, toolName: tool.name });
        }
        matches.push({
          score,
          server: entry.server.name,
          tool: tool.name,
          namespacedName: namespaced,
          exposure: entry.exposure,
          description: tool.description || '',
          inputSchema: tool.inputSchema || { type: 'object', properties: {} },
        });
      }
    }

    matches.sort((a, b) => b.score - a.score || a.namespacedName.localeCompare(b.namespacedName));
    const top = matches.slice(0, maxItems).map(({ score: _score, ...rest }) => rest);

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            servers: serverSummaries,
            totalMatches: matches.length,
            tools: top,
          }, null, 2),
        },
      ],
    };
  }

  function resolveTargetTool(callName, rawArgs, knownServerNames) {
    if (callName === TOOL_CALL_NAME) {
      const explicitServer = typeof rawArgs?.server === 'string' ? rawArgs.server.trim() : '';
      const rawTool = typeof rawArgs?.tool === 'string'
        ? rawArgs.tool.trim()
        : (typeof rawArgs?.name === 'string' ? rawArgs.name.trim() : '');
      if (!rawTool) {
        throw new Error(`${TOOL_CALL_NAME} requires a "tool" name`);
      }
      const toolArgs = rawArgs?.arguments && typeof rawArgs.arguments === 'object' && !Array.isArray(rawArgs.arguments)
        ? rawArgs.arguments
        : {};
      if (explicitServer) {
        const stripped = rawTool.startsWith(`${explicitServer}__`)
          ? rawTool.slice(explicitServer.length + 2)
          : rawTool;
        return { serverName: explicitServer, toolName: stripped, toolArgs };
      }
      const split = parseNamespacedToolName(rawTool, knownServerNames, aliasToTarget);
      if (!split) {
        throw new Error(`Pass both "server" and "tool" to ${TOOL_CALL_NAME}, or write "tool" as "<server>__<tool>"`);
      }
      return { ...split, toolArgs };
    }

    const split = parseNamespacedToolName(callName, knownServerNames, aliasToTarget);
    if (!split) {
      throw new Error(`Unknown MCP tool "${callName}"`);
    }
    const toolArgs = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    return { ...split, toolArgs };
  }

  /**
   * Execute a tool call (`switchboard_tool_search`, `switchboard_tool_call`, or `<server>__<tool>`),
   * enforcing caller permissions before touching any upstream process or endpoint.
   */
  async function callTool({ name, arguments: rawArgs = {}, callerKind = 'worker', keyId = null, baseUrl = '' } = {}) {
    const cleanName = String(name ?? '').trim();
    if (!cleanName) {
      throw new Error('Tool name is required');
    }

    if (cleanName === TOOL_SEARCH_NAME) {
      return searchTools({
        query: rawArgs?.query ?? '',
        server: rawArgs?.server ?? '',
        limit: rawArgs?.limit ?? 15,
        callerKind,
      });
    }

    const servers = readServers();
    const hubState = readHubState();
    const knownNames = servers.map((s) => s.name);
    const { serverName, toolName, toolArgs } = resolveTargetTool(cleanName, rawArgs, knownNames);

    const server = servers.find((s) => s.name === serverName && !isSwitchboardSelfServer(s));
    if (!server || server.disabled) {
      return {
        isError: true,
        content: [{ type: 'text', text: `MCP server "${serverName}" is not available or is turned off.` }],
      };
    }

    const policy = getServerHubPolicy(hubState, server);
    if (callerKind === 'owner' && !policy.enabled) {
      return {
        isError: true,
        content: [{ type: 'text', text: `MCP server "${serverName}" is turned off.` }],
      };
    }
    if (callerKind === 'worker' && policy.workerMode === 'off') {
      return {
        isError: true,
        content: [{ type: 'text', text: `MCP server "${serverName}" is not lent to remote workers.` }],
      };
    }

    // Look up the tool metadata so read-only / allowlist / disabledTools checks use real annotations too.
    const availableTools = await fetchUpstreamTools(server, hubState);
    const toolMeta = availableTools.find((t) => t.name === toolName) ?? { name: toolName };
    if (!isToolPermitted(toolMeta, server, policy, callerKind)) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Tool "${toolName}" on "${serverName}" is not permitted for this caller.` }],
      };
    }

    // Check companion tools first (for example, Slack canvas comments and file downloads).
    for (const provider of effectiveCompanionProviders) {
      if (
        provider
        && typeof provider.matches === 'function'
        && provider.matches(server, hubState)
        && typeof provider.canHandleTool === 'function'
        && provider.canHandleTool(toolName)
      ) {
        return provider.callTool({
          server,
          toolName,
          args: toolArgs,
          hubState,
          callerKind,
          keyId,
          baseUrl,
          fileStore: files,
        });
      }
    }

    if (server.url) {
      return remote.request(server, 'tools/call', { name: toolName, arguments: toolArgs });
    }
    if (server.command) {
      return pool.request(server, 'tools/call', { name: toolName, arguments: toolArgs });
    }
    return {
      isError: true,
      content: [{ type: 'text', text: `MCP server "${serverName}" has no URL or command configured.` }],
    };
  }

  /**
   * Handle one JSON-RPC 2.0 request object arriving at `POST /v1/mcp`.
   * Returns `{ response, summary }` where `response` is null for notifications.
   */
  async function handleJsonRpc(message, { callerKind = 'worker', keyId = null, baseUrl = '' } = {}) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return {
        response: {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid JSON-RPC request' },
        },
        summary: 'MCP invalid',
      };
    }

    const { id, method, params } = message;
    const isNotification = id === undefined;

    if (isNotification || String(method ?? '').startsWith('notifications/')) {
      return { response: null, summary: null };
    }

    try {
      if (method === 'initialize') {
        const requestedVersion = typeof params?.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : '2024-11-05';
        return {
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: requestedVersion,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: SWITCHBOARD_MCP_SERVER_NAME, version: '1.0.0' },
            },
          },
          summary: 'MCP initialize',
        };
      }

      if (method === 'ping') {
        return {
          response: { jsonrpc: '2.0', id, result: {} },
          summary: null,
        };
      }

      if (method === 'resources/list') {
        return {
          response: { jsonrpc: '2.0', id, result: { resources: [] } },
          summary: null,
        };
      }

      if (method === 'prompts/list') {
        return {
          response: { jsonrpc: '2.0', id, result: { prompts: [] } },
          summary: null,
        };
      }

      if (method === 'tools/list') {
        const result = await listTools({ callerKind });
        return {
          response: { jsonrpc: '2.0', id, result },
          summary: `MCP list (${result.tools.length})`,
        };
      }

      if (method === 'tools/call') {
        const callName = String(params?.name ?? '').trim();
        const result = await callTool({
          name: callName,
          arguments: params?.arguments ?? {},
          callerKind,
          keyId,
          baseUrl,
        });
        const label = callName === TOOL_SEARCH_NAME
          ? 'MCP search'
          : `MCP call: ${callName === TOOL_CALL_NAME ? (params?.arguments?.tool || TOOL_CALL_NAME) : callName}`;
        return {
          response: { jsonrpc: '2.0', id, result },
          summary: label.slice(0, 80),
        };
      }

      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Unsupported MCP method "${method}"` },
        },
        summary: 'MCP unsupported',
      };
    } catch (err) {
      return {
        response: {
          jsonrpc: '2.0',
          id,
          error: {
            code: Number.isInteger(err?.code) ? err.code : -32603,
            message: String(err?.message || err),
          },
        },
        summary: 'MCP error',
      };
    }
  }

  function invalidateCache(serverName = null) {
    if (serverName) {
      liveToolsCache.delete(serverName);
      remote.clearSession(serverName);
    } else {
      liveToolsCache.clear();
    }
  }

  async function inspectServerTools(serverName, { force = false } = {}) {
    const servers = readServers();
    const hubState = readHubState();
    const server = servers.find((s) => s.name === serverName);
    if (!server) throw new Error(`no such server: ${serverName}`);
    const tools = await fetchUpstreamTools(server, hubState, { force });
    return { count: tools.length, tools };
  }

  async function close() {
    liveToolsCache.clear();
    files.close();
    await pool.closeAll();
  }

  return {
    listTools,
    searchTools,
    callTool,
    handleJsonRpc,
    inspectServerTools,
    invalidateCache,
    close,
    fileStore: files,
    stdioStats: () => pool.stats(),
    stopServer: (name) => pool.closeServer(name),
    sameEndpoint,
  };
}

/**
 * Assemble policy, secret-free OAuth status, and per-tool read-only / permission flags
 * for an MCP server's detail view or CLI inspection.
 */
export async function mcpHubServerDetails(serverName, {
  mcpHub = null,
  live = false,
  serversFile = mcpFile(),
  hubFile = mcpHubFile(),
} = {}) {
  const cleanName = String(serverName ?? '').trim();
  if (!cleanName) throw new Error('server name is required');
  const reg = loadServers(serversFile);
  const hubState = loadMcpHubState(hubFile);
  const known = [
    ...resolveHubServers({ serversFile, hubFile }),
    ...(reg.servers ?? []),
    ...FEATURED,
    ...catalogServers(),
  ];
  let server = known.find((s) => s && s.name === cleanName) ?? null;
  if (!server) {
    try {
      server = resolveServerByName(cleanName, reg);
    } catch {
      server = null;
    }
  }
  if (!server) {
    const oauthEntry = hubState.oauth?.[cleanName];
    if (oauthEntry?.serverUrl) {
      server = { name: cleanName, url: oauthEntry.serverUrl, label: cleanName };
    }
  }
  if (!server) throw new Error(`no such server: ${cleanName}`);

  const policy = getServerHubPolicy(hubState, server);
  const oauth = publicMcpOAuthStatus(hubState.oauth?.[server.name]);

  let rawTools = [];
  if (live && mcpHub && typeof mcpHub.inspectServerTools === 'function') {
    try {
      const inspected = await mcpHub.inspectServerTools(server.name, { force: false });
      if (Array.isArray(inspected?.tools)) rawTools = inspected.tools;
    } catch {
      rawTools = [];
    }
  }
  if (!rawTools.length) {
    const cached = listServerTools(server.name, { hubFile });
    if (Array.isArray(cached?.tools)) rawTools = cached.tools;
  }
  if (server.url && sameEndpoint(server.url, SLACK_MCP_URL) && oauth.signedIn) {
    const slackCompanion = createSlackCompanionProvider();
    const extra = slackCompanion.tools();
    const seen = new Set(rawTools.map((t) => t.name));
    for (const t of extra) {
      if (!seen.has(t.name)) {
        rawTools = [...rawTools, t];
        seen.add(t.name);
      }
    }
  }

  const tools = rawTools.map((t) => ({
    name: String(t.name ?? ''),
    description: typeof t.description === 'string' ? t.description : '',
    readOnly: isReadOnlyTool(t),
    enabledForOwner: !policy.disabledTools.includes(t.name),
    enabledForWorkers: isToolPermitted(t, server, policy, 'worker'),
  })).filter((t) => t.name);

  return {
    ok: true,
    name: server.name,
    url: server.url ?? null,
    command: server.command ?? null,
    policy,
    oauth,
    tools,
  };
}
