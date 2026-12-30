#!/usr/bin/env node
// Universal local stdio MCP forwarder for Switchboard's :8318 MCP Tool Hub.
//
// Runs as a standard stdio MCP server (`node <path>/switchboard-mcp.mjs`) across Claude Code,
// Codex, Antigravity, T3 Code, Junie, and VS Code on Windows, WSL, and remote SSH workers.
// Pure Node (>=20), zero external dependencies.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const BOT_ISOLATION_MARKERS = Object.freeze([
  'SWITCHBOARD_MCP_DISABLED',
  'BRIDGE_RESELLER_CHANNELS',
  'SLACK_RUN_CHANNEL',
  'SLACK_RUN_THREAD_TS',
  'BRIDGE_WSL_PROBE',
]);

export const DEFAULT_CONNECT_TIMEOUT_MS = 2000;
export const DEFAULT_RESPONSE_TIMEOUT_MS = 35_000;
export const CALL_RETRY_DELAYS_MS = Object.freeze([500, 1500]);

function firstLineOf(files) {
  for (const f of files) {
    try {
      const v = fs.readFileSync(f, 'utf8').split(/\r?\n/)[0].trim();
      if (v) return v;
    } catch { /* missing or unreadable */ }
  }
  return '';
}

function markerSetInMap(envMap) {
  if (!envMap || typeof envMap !== 'object') return null;
  for (const [k, rawVal] of Object.entries(envMap)) {
    const upper = k.toUpperCase();
    if (!BOT_ISOLATION_MARKERS.includes(upper)) continue;
    const val = String(rawVal ?? '').trim().toLowerCase();
    if (!val) continue;
    if (upper === 'SWITCHBOARD_MCP_DISABLED' && (val === '0' || val === 'false' || val === 'no' || val === 'off')) {
      continue;
    }
    return upper;
  }
  const wslEnvKey = Object.keys(envMap).find((k) => k.toUpperCase() === 'WSLENV');
  if (wslEnvKey && envMap[wslEnvKey]) {
    const entries = String(envMap[wslEnvKey])
      .split(':')
      .map((part) => part.split('/')[0].trim().toUpperCase())
      .filter(Boolean);
    for (const marker of BOT_ISOLATION_MARKERS) {
      if (entries.includes(marker)) return `WSLENV:${marker}`;
    }
  }
  return null;
}

function parseProcEnviron(buf) {
  const map = {};
  for (const entry of Buffer.from(buf).toString('utf8').split('\0')) {
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq > 0) {
      map[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  }
  return map;
}

function readProcParentPid(procRoot, pid) {
  try {
    const statText = fs.readFileSync(path.join(procRoot, String(pid), 'stat'), 'utf8');
    // Format: `<pid> (<comm>) <state> <ppid> ...`; comm may contain spaces or parentheses.
    const closeParen = statText.lastIndexOf(')');
    if (closeParen === -1) return 0;
    const rest = statText.slice(closeParen + 1).trim().split(/\s+/);
    const ppid = Number(rest[1]);
    return Number.isInteger(ppid) && ppid > 0 ? ppid : 0;
  } catch {
    return 0;
  }
}

/**
 * Check whether this MCP forwarder was spawned inside an unattended repo-bot run:
 * 1. Current `env` and `WSLENV`
 * 2. On Linux (or when `procRoot` is supplied), walk `/proc/<pid>/environ` ancestors up to PID 1.
 */
export function detectBotIsolation({
  env = process.env,
  platform = process.platform,
  pid = process.ppid,
  procRoot = '/proc',
  maxAncestors = 32,
} = {}) {
  const direct = markerSetInMap(env);
  if (direct) return { isolated: true, reason: direct };

  if (platform !== 'linux' && procRoot === '/proc') {
    return { isolated: false, reason: null };
  }

  let cur = Number(pid) || 0;
  const visited = new Set();
  for (let hop = 0; hop < maxAncestors && cur > 1 && !visited.has(cur); hop += 1) {
    visited.add(cur);
    try {
      const envBuf = fs.readFileSync(path.join(procRoot, String(cur), 'environ'));
      const found = markerSetInMap(parseProcEnviron(envBuf));
      if (found) return { isolated: true, reason: `pid:${cur}:${found}` };
    } catch {
      // Cannot read ancestor environ (different uid or exited); stop walking safely.
      break;
    }
    cur = readProcParentPid(procRoot, cur);
  }

  return { isolated: false, reason: null };
}

/**
 * Parse the default-route IPv4 gateway from Linux `/proc/net/route` (little-endian hex)
 * without spawning `ip route`, so WSL2 NAT sessions locate the Windows host `:8318` directly.
 */
export function parseLinuxDefaultGateway(routeText) {
  for (const line of String(routeText ?? '').split(/\r?\n/).slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 3) continue;
    const dest = cols[1];
    const gwHex = cols[2];
    if (dest !== '00000000' || !/^[0-9A-Fa-f]{8}$/.test(gwHex) || gwHex === '00000000') continue;
    const b0 = parseInt(gwHex.slice(6, 8), 16);
    const b1 = parseInt(gwHex.slice(4, 6), 16);
    const b2 = parseInt(gwHex.slice(2, 4), 16);
    const b3 = parseInt(gwHex.slice(0, 2), 16);
    return `${b0}.${b1}.${b2}.${b3}`;
  }
  return null;
}

export function candidateBrokerUrls({
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  routeFile = '/proc/net/route',
} = {}) {
  const conf = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'switchboard');
  const explicit = (
    env.SWITCHBOARD_BROKER_URL
    || env.SWITCHBOARD_URL
    || firstLineOf([path.join(conf, 'broker-url'), path.join(home, '.switchboard-url')])
  ).trim();
  if (explicit) return [explicit.replace(/\/+$/, '')];

  let port = firstLineOf([path.join(conf, 'broker-port')]);
  if (!/^\d+$/.test(port)) port = '8318';

  const urls = [`http://127.0.0.1:${port}`];
  if (platform === 'linux') {
    try {
      const gw = parseLinuxDefaultGateway(fs.readFileSync(routeFile, 'utf8'));
      if (gw && gw !== '127.0.0.1') urls.push(`http://${gw}:${port}`);
    } catch { /* no /proc/net/route */ }
  }
  return urls;
}

export function resolveClientKey({ env = process.env, home = os.homedir() } = {}) {
  const conf = path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'switchboard');
  return (
    env.SWITCHBOARD_CLIENT_KEY
    || firstLineOf([path.join(conf, 'client-key'), path.join(home, '.switchboard-key')])
  ).trim();
}

export function toolsCachePath({ env = process.env, home = os.homedir() } = {}) {
  const cacheRoot = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(cacheRoot, 'switchboard', 'mcp-tools.json');
}

export function readCachedTools(cacheFile) {
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (Array.isArray(parsed?.tools)) return parsed.tools;
  } catch { /* no cache yet */ }
  return null;
}

export function writeCachedTools(cacheFile, tools) {
  if (!Array.isArray(tools)) return;
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({ updatedAt: Date.now(), tools }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, cacheFile);
  } catch { /* best-effort cache save */ }
}

/**
 * Perform an HTTP POST with a strict fast TCP connect timeout (~2s) separate from the
 * full tool execution response timeout (~35s).
 */
export function httpJsonPost(urlStr, key, payload, {
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  responseTimeoutMs = DEFAULT_RESPONSE_TIMEOUT_MS,
} = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(urlStr);
    const isHttps = target.protocol === 'https:';
    const transport = isHttps ? https : http;
    const bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');

    let settled = false;
    let connected = false;
    let connectTimer = null;
    let responseTimer = null;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (connectTimer) clearTimeout(connectTimer);
      if (responseTimer) clearTimeout(responseTimer);
      if (err) reject(err);
      else resolve(val);
    };

    const req = transport.request(
      target,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'Content-Length': String(bodyBuf.length),
        },
      },
      (res) => {
        connected = true;
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = null; }
          finish(null, { status: res.statusCode ?? 0, json, text });
        });
        res.on('error', (err) => finish(err));
      },
    );

    req.on('socket', (socket) => {
      if (socket.connecting) {
        socket.once('connect', () => {
          connected = true;
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
        });
      } else {
        connected = true;
      }
    });

    connectTimer = setTimeout(() => {
      if (!connected) {
        const err = new Error(`Connect timeout after ${connectTimeoutMs}ms reaching ${target.origin}`);
        err.code = 'ETIMEDOUT';
        req.destroy(err);
        finish(err);
      }
    }, connectTimeoutMs);
    connectTimer.unref?.();

    responseTimer = setTimeout(() => {
      const err = new Error(`Response timeout after ${responseTimeoutMs}ms from ${target.origin}`);
      err.code = 'ERESPONSETIMEOUT';
      req.destroy(err);
      finish(err);
    }, responseTimeoutMs);
    responseTimer.unref?.();

    req.on('error', (err) => finish(err));
    req.write(bodyBuf);
    req.end();
  });
}

/**
 * Stream a file from `GET /v1/mcp/files/<fileId>` on Switchboard directly into the caller
 * machine's own temp directory, returning `{ localPath, bytes }`.
 */
export function downloadStreamedFile(fileUrl, key, {
  fileName = 'attachment.bin',
  tempRoot = os.tmpdir(),
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  responseTimeoutMs = 120_000,
} = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(fileUrl);
    const transport = target.protocol === 'https:' ? https : http;
    const safeBase = path.basename(String(fileName || 'attachment.bin')).replace(/[^A-Za-z0-9._-]/g, '_') || 'attachment.bin';
    const destDir = path.join(tempRoot, 'switchboard-mcp-files');
    fs.mkdirSync(destDir, { recursive: true });
    const localPath = path.join(destDir, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safeBase}`);

    let settled = false;
    let connectTimer = null;
    let responseTimer = null;

    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (connectTimer) clearTimeout(connectTimer);
      if (responseTimer) clearTimeout(responseTimer);
      if (err) {
        try { fs.rmSync(localPath, { force: true }); } catch { /* ignore */ }
        reject(err);
      } else {
        resolve(val);
      }
    };

    const req = transport.request(
      target,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
      },
      (res) => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        if ((res.statusCode ?? 0) !== 200) {
          res.resume();
          finish(new Error(`File stream download returned HTTP ${res.statusCode}`));
          return;
        }
        let bytes = 0;
        const out = fs.createWriteStream(localPath, { mode: 0o600 });
        res.on('data', (chunk) => { bytes += chunk.length; });
        res.pipe(out);
        out.on('finish', () => finish(null, { localPath, bytes }));
        out.on('error', (err) => finish(err));
        res.on('error', (err) => finish(err));
      },
    );

    req.on('socket', (socket) => {
      if (socket.connecting) {
        socket.once('connect', () => {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
        });
      }
    });

    connectTimer = setTimeout(() => {
      const err = new Error(`Connect timeout downloading ${target.pathname}`);
      err.code = 'ETIMEDOUT';
      req.destroy(err);
      finish(err);
    }, connectTimeoutMs);
    connectTimer.unref?.();

    responseTimer = setTimeout(() => {
      const err = new Error(`Download timeout for ${target.pathname}`);
      err.code = 'ERESPONSETIMEOUT';
      req.destroy(err);
      finish(err);
    }, responseTimeoutMs);
    responseTimer.unref?.();

    req.on('error', (err) => finish(err));
    req.end();
  });
}

function isRetryableConnectionError(err) {
  const code = String(err?.code ?? '');
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EPIPE';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Materialize any `_switchboardFiles` entries attached to a tool result into the caller
 * machine's local temp directory so WSL and remote SSH workers get a readable local path.
 */
async function materializeResultFiles(result, brokerBaseUrl, key, { tempRoot = os.tmpdir(), connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS } = {}) {
  if (!result || typeof result !== 'object' || !Array.isArray(result._switchboardFiles) || !result._switchboardFiles.length) {
    return result;
  }
  const downloaded = [];
  for (const item of result._switchboardFiles) {
    if (!item?.fileId) continue;
    const url = item.url
      ? new URL(item.url, brokerBaseUrl).href
      : `${brokerBaseUrl.replace(/\/+$/, '')}/v1/mcp/files/${encodeURIComponent(item.fileId)}`;
    const saved = await downloadStreamedFile(url, key, {
      fileName: item.fileName || 'attachment.bin',
      tempRoot,
      connectTimeoutMs,
    });
    downloaded.push({
      fileId: item.fileId,
      fileName: item.fileName || path.basename(saved.localPath),
      mimeType: item.mimeType || 'application/octet-stream',
      bytes: saved.bytes,
      localPath: saved.localPath,
    });
  }

  const { _switchboardFiles: _stripped, ...cleanResult } = result;
  const content = Array.isArray(cleanResult.content) ? [...cleanResult.content] : [];

  // Replace placeholder tokens or append local path summary in text blocks.
  const updatedContent = content.map((block) => {
    if (block?.type !== 'text' || typeof block.text !== 'string') return block;
    let nextText = block.text;
    let isJsonText = false;
    try {
      JSON.parse(nextText);
      isJsonText = true;
    } catch {
      isJsonText = false;
    }
    for (const d of downloaded) {
      const token = `{{SWITCHBOARD_FILE:${d.fileId}}}`;
      const replacement = isJsonText ? JSON.stringify(d.localPath).slice(1, -1) : d.localPath;
      nextText = nextText.split(token).join(replacement);
    }
    return { ...block, text: nextText };
  });

  const anyReplaced = updatedContent.some((b, i) => b?.text !== content[i]?.text);
  if (!anyReplaced && downloaded.length > 0) {
    updatedContent.push({
      type: 'text',
      text: JSON.stringify({
        downloadedFiles: downloaded.map(({ fileName, mimeType, bytes, localPath }) => ({
          fileName,
          mimeType,
          bytes,
          localPath,
        })),
      }, null, 2),
    });
  }

  return { ...cleanResult, content: updatedContent };
}

/**
 * Create a forwarder engine processing JSON-RPC messages over any input/output streams.
 */
export function createMcpForwarder({
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  pid = process.ppid,
  procRoot = '/proc',
  routeFile = '/proc/net/route',
  tempRoot = os.tmpdir(),
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  responseTimeoutMs = DEFAULT_RESPONSE_TIMEOUT_MS,
  retryDelaysMs = CALL_RETRY_DELAYS_MS,
  postImpl = httpJsonPost,
  sleepImpl = sleep,
} = {}) {
  const isolation = detectBotIsolation({ env, platform, pid, procRoot });
  const cacheFile = toolsCachePath({ env, home });
  let stickyBrokerUrl = null;

  async function postToBroker(payload, { retryOnRefused = false } = {}) {
    const key = resolveClientKey({ env, home });
    if (!key) {
      const err = new Error('Missing Switchboard access key (~/.config/switchboard/client-key)');
      err.code = 'ENOKEY';
      throw err;
    }

    const candidates = candidateBrokerUrls({ env, home, platform, routeFile });
    const ordered = stickyBrokerUrl && candidates.includes(stickyBrokerUrl)
      ? [stickyBrokerUrl, ...candidates.filter((u) => u !== stickyBrokerUrl)]
      : candidates;

    const attempts = retryOnRefused ? [0, ...retryDelaysMs] : [0];
    let lastErr = null;

    for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx += 1) {
      if (attempts[attemptIdx] > 0) {
        await sleepImpl(attempts[attemptIdx]);
      }
      let allRefused = true;
      for (const baseUrl of ordered) {
        try {
          const res = await postImpl(`${baseUrl}/v1/mcp`, key, payload, {
            connectTimeoutMs,
            responseTimeoutMs,
          });
          stickyBrokerUrl = baseUrl;
          return { ...res, baseUrl, key };
        } catch (err) {
          lastErr = err;
          if (!isRetryableConnectionError(err)) {
            allRefused = false;
          }
        }
      }
      if (!retryOnRefused || !allRefused) break;
    }

    throw lastErr || new Error('Switchboard MCP endpoint is unreachable');
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params } = msg;
    if (id === undefined || String(method ?? '').startsWith('notifications/')) {
      return null;
    }

    if (method === 'initialize') {
      const requestedVersion = typeof params?.protocolVersion === 'string' && params.protocolVersion
        ? params.protocolVersion
        : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: requestedVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'switchboard', version: '1.0.0' },
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: [] } };
    }

    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: [] } };
    }

    // Unattended bot isolation guard: serve zero tools and touch neither key, cache, nor network.
    if (isolation.isolated) {
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: [] } };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: 'Switchboard MCP tools are disabled in unattended bot runs.' }],
        },
      };
    }

    if (method === 'tools/list') {
      try {
        const res = await postToBroker(msg, { retryOnRefused: false });
        if (res.status === 200 && Array.isArray(res.json?.result?.tools)) {
          writeCachedTools(cacheFile, res.json.result.tools);
          return { jsonrpc: '2.0', id, result: res.json.result };
        }
      } catch {
        // Fall back to cached tools/list when Switchboard is restarting or offline.
      }
      const cached = readCachedTools(cacheFile);
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: cached ?? [] },
      };
    }

    if (method === 'tools/call') {
      try {
        const res = await postToBroker(msg, { retryOnRefused: true });
        if (res.status === 200 && res.json) {
          if (res.json.error) {
            return { jsonrpc: '2.0', id, error: res.json.error };
          }
          const materialized = await materializeResultFiles(
            res.json.result,
            res.baseUrl,
            res.key,
            { tempRoot, connectTimeoutMs },
          );
          return { jsonrpc: '2.0', id, result: materialized };
        }
        const detail = res.json?.error?.message || `HTTP ${res.status}`;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Switchboard refused MCP call: ${detail}` }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Switchboard MCP is unreachable: ${String(err?.message || err)}` }],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unsupported MCP method "${method}"` },
    };
  }

  return {
    isolated: isolation.isolated,
    isolationReason: isolation.reason,
    handleMessage,
  };
}

/**
 * Attach the MCP forwarder to `stdin` and `stdout`, supporting both standard newline-delimited
 * JSON-RPC and `Content-Length` framed JSON-RPC.
 */
export function serveStdio({
  stdin = process.stdin,
  stdout = process.stdout,
  forwarderOptions = {},
} = {}) {
  const forwarder = createMcpForwarder(forwarderOptions);
  let buf = Buffer.alloc(0);
  let replyWithContentLength = false;

  const writeResponse = (obj) => {
    if (!obj) return;
    const json = JSON.stringify(obj);
    if (replyWithContentLength) {
      const byteLen = Buffer.byteLength(json, 'utf8');
      stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
    } else {
      stdout.write(`${json}\n`);
    }
  };

  const dispatchParsed = (parsed) => {
    if (Array.isArray(parsed)) {
      Promise.all(parsed.map((item) => forwarder.handleMessage(item)))
        .then((replies) => {
          const filtered = replies.filter(Boolean);
          if (filtered.length) writeResponse(filtered);
        })
        .catch(() => {});
      return;
    }
    forwarder.handleMessage(parsed)
      .then((reply) => {
        if (reply) writeResponse(reply);
      })
      .catch(() => {});
  };

  const drain = () => {
    for (;;) {
      if (buf.length === 0) return;
      let start = 0;
      while (start < buf.length && (buf[start] === 0x0a || buf[start] === 0x0d || buf[start] === 0x20 || buf[start] === 0x09)) {
        start += 1;
      }
      if (start > 0) buf = buf.subarray(start);
      if (buf.length === 0) return;

      if (buf.length >= 15 && buf.subarray(0, 15).toString('ascii').toLowerCase() === 'content-length:') {
        replyWithContentLength = true;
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
        try { dispatchParsed(JSON.parse(rawJson)); } catch { /* ignore */ }
        continue;
      }

      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = buf.subarray(0, nlIdx).toString('utf8').trim();
      buf = buf.subarray(nlIdx + 1);
      if (!line) continue;
      try { dispatchParsed(JSON.parse(line)); } catch { /* ignore */ }
    }
  };

  stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drain();
  });

  return forwarder;
}

const selfPath = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === selfPath.toLowerCase()) {
  if (process.argv.includes('--version') || process.argv.includes('-v')) {
    process.stdout.write('switchboard-mcp 1.0.0\n');
  } else {
    serveStdio();
  }
}
