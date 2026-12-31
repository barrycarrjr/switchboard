import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';
import { attentionSummary } from '../core/attention.js';
import { createGatewayKey } from '../core/gateway-keys.js';
import { createGatewayServer } from '../core/gateway.js';
import {
  ATLASSIAN_MCP_URL,
  FEATURED,
  addServerToTools,
  disableServer,
  enableServer,
  loadServers,
  mcpBrowseState,
  mcpNeeds,
  mcpWindowState,
  readServerNames,
  registerServer,
  registeredNames,
  resolveServerByName,
  saveServers,
  supportsClient,
  unregisterServer,
} from '../core/mcp.js';
import {
  createJsonRpcFrameParser,
  createMcpHub,
  isReadOnlyTool,
  isReadOnlyToolName,
  loadMcpHubState,
  mcpHubServerDetails,
  saveMcpHubState,
  updateServerHubPolicy,
} from '../core/mcp-hub.js';
import {
  MCP_PRESET_FORMAT,
  SLACK_COMPANION_TOOLS,
  SLACK_MCP_URL,
  buildOAuthAuthorizationUrl,
  configureMcpServerOAuth,
  createSlackCompanionProvider,
  deriveSlackCanvasCommentChannel,
  discoverMcpOAuthMetadata,
  exportMcpServerPreset,
  getValidMcpAccessToken,
  importMcpServerPreset,
  signInMcpServer,
} from '../core/mcp-oauth.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORWARDER_BIN = path.join(ROOT, 'bin', 'switchboard-mcp.mjs');

function startLocalHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const sockets = new Set();
    const srv = http.createServer(handler);
    srv.on('connection', (s) => {
      sockets.add(s);
      s.on('close', () => sockets.delete(s));
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const origin = `http://127.0.0.1:${addr.port}`;
      resolve({
        origin,
        port: addr.port,
        close: () => new Promise((res) => {
          for (const s of sockets) {
            try { s.destroy(); } catch { /* ignore */ }
          }
          srv.close(() => res());
        }),
      });
    });
  });
}

function readReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function spawnForwarderSession({ env = {} } = {}) {
  const child = spawn(process.execPath, [FORWARDER_BIN], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const pending = new Map();
  let nextId = 1;
  const parse = createJsonRpcFrameParser((msg) => {
    if (msg && msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p.resolve(msg);
    }
  });
  child.stdout.on('data', (chunk) => parse(chunk));
  return {
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Forwarder timeout on ${method}`));
        }, 15_000);
        pending.set(id, {
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    async close() {
      try { child.stdin.end(); } catch { /* ignore */ }
      try { child.kill(); } catch { /* ignore */ }
    },
  };
}

test('OAuth 2.1 discovery + Dynamic Client Registration + PKCE S256 + CSRF state check + Vault encryption', async () => {
  const dir = tempDir('sb-mcp-oauth-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const serversFile = path.join(dir, 'mcp.json');

  const issuedCodes = new Map(); // code -> { clientId, redirectUri, codeChallenge }
  let activeAccessToken = 'dcr-access-token-1';
  const dcrRegistrations = [];

  const upstream = await startLocalHttpServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);

    if (reqUrl.pathname === '/.well-known/oauth-protected-resource/v1/mcp') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        resource: `http://${req.headers.host}/v1/mcp`,
        authorization_servers: [`http://${req.headers.host}`],
        scopes_supported: ['issues:read', 'issues:write'],
      }));
      return;
    }

    if (reqUrl.pathname === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        issuer: `http://${req.headers.host}`,
        authorization_endpoint: `http://${req.headers.host}/oauth/authorize`,
        token_endpoint: `http://${req.headers.host}/oauth/token`,
        registration_endpoint: `http://${req.headers.host}/oauth/register`,
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
      }));
      return;
    }

    if (reqUrl.pathname === '/oauth/register' && req.method === 'POST') {
      const body = JSON.parse(await readReqBody(req));
      dcrRegistrations.push(body);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        client_id: 'dcr-public-client-42',
        token_endpoint_auth_method: 'none',
      }));
      return;
    }

    if (reqUrl.pathname === '/oauth/token' && req.method === 'POST') {
      const params = new URLSearchParams(await readReqBody(req));
      if (params.get('grant_type') === 'authorization_code') {
        const code = params.get('code');
        const stored = issuedCodes.get(code);
        const verifier = params.get('code_verifier') || '';
        const computedChallenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
        if (!stored || stored.codeChallenge !== computedChallenge || stored.clientId !== params.get('client_id')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'PKCE verification failed' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          access_token: activeAccessToken,
          refresh_token: 'dcr-refresh-token-1',
          expires_in: 3600,
          scope: 'issues:read',
          token_type: 'Bearer',
        }));
        return;
      }
    }

    if (reqUrl.pathname === '/v1/mcp' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${activeAccessToken}`) {
        res.writeHead(401, {
          'Content-Type': 'application/json',
          'WWW-Authenticate': `Bearer resource_metadata="http://${req.headers.host}/.well-known/oauth-protected-resource/v1/mcp"`,
        });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const rpc = JSON.parse(await readReqBody(req));
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'sess-1' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'tracker-mcp', version: '1.0.0' },
          },
        }));
        return;
      }
      if (rpc.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            tools: [
              { name: 'get_issue', description: 'Read one issue', inputSchema: { type: 'object', properties: { key: { type: 'string' } } } },
            ],
          },
        }));
        return;
      }
      if (rpc.method === 'tools/call') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            content: [{ type: 'text', text: `issue:${rpc.params?.arguments?.key}` }],
          },
        }));
        return;
      }
    }

    res.writeHead(404);
    res.end();
  });

  try {
    const serverUrl = `${upstream.origin}/v1/mcp`;
    await assert.rejects(
      () => discoverMcpOAuthMetadata(serverUrl, { allowHttpLoopback: false }),
      /Invalid MCP server URL/,
      'Plain HTTP is rejected unless loopback testing is explicitly enabled',
    );

    const meta = await discoverMcpOAuthMetadata(serverUrl, { allowHttpLoopback: true });
    assert.equal(meta.supportsDcr, true);
    assert.equal(meta.requiresClientSecret, false);
    assert.equal(meta.registrationEndpoint, `${upstream.origin}/oauth/register`);

    const fixedNow = 1_750_000_000_000;
    const signInResult = await signInMcpServer({
      serverName: 'tracker',
      serverUrl,
      scopes: ['issues:read'],
      hubFile,
      allowHttpLoopback: true,
      nowFn: () => fixedNow,
      openBrowser: async (authUrl) => {
        const parsed = new URL(authUrl);
        const redirectUri = parsed.searchParams.get('redirect_uri');
        const state = parsed.searchParams.get('state');
        const codeChallenge = parsed.searchParams.get('code_challenge');
        assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');

        // 1. Forged CSRF state must be rejected with 400 and leave the callback listener alive.
        const badCb = await fetch(`${redirectUri}?code=forged&state=wrong-state-value`);
        assert.equal(badCb.status, 400);

        // 2. Real callback completes PKCE exchange.
        issuedCodes.set('valid-auth-code-1', {
          clientId: parsed.searchParams.get('client_id'),
          redirectUri,
          codeChallenge,
        });
        const goodCb = await fetch(`${redirectUri}?code=valid-auth-code-1&state=${encodeURIComponent(state)}`);
        assert.equal(goodCb.status, 200);
      },
    });

    assert.equal(signInResult.ok, true);
    assert.equal(signInResult.status.signedIn, true);
    assert.equal(dcrRegistrations.length, 1);
    assert.equal(dcrRegistrations[0].token_endpoint_auth_method, 'none');

    // Verify raw disk file encrypts clientId, accessToken, refreshToken, and expiresAt via Vault.
    const rawOnDisk = fs.readFileSync(hubFile, 'utf8');
    const parsedRaw = JSON.parse(rawOnDisk);
    assert.match(parsedRaw.oauth.tracker.clientId, /^enc:v1:/);
    assert.match(parsedRaw.oauth.tracker.accessToken, /^enc:v1:/);
    assert.match(parsedRaw.oauth.tracker.refreshToken, /^enc:v1:/);
    assert.match(parsedRaw.oauth.tracker.expiresAt, /^enc:v1:/);
    assert.ok(!rawOnDisk.includes('dcr-public-client-42'));
    assert.ok(!rawOnDisk.includes('dcr-access-token-1'));
    assert.ok(!rawOnDisk.includes('dcr-refresh-token-1'));
    assert.ok(!rawOnDisk.includes(String(fixedNow + 3600 * 1000)));

    // Verify decrypted round-trip in memory.
    const loaded = loadMcpHubState(hubFile);
    assert.equal(loaded.oauth.tracker.clientId, 'dcr-public-client-42');
    assert.equal(loaded.oauth.tracker.accessToken, 'dcr-access-token-1');
    assert.equal(loaded.oauth.tracker.refreshToken, 'dcr-refresh-token-1');
    assert.equal(loaded.oauth.tracker.expiresAt, fixedNow + 3600 * 1000);

    // Verify hub automatically attaches Bearer token to remote MCP requests.
    saveServers({ servers: [{ name: 'tracker', url: serverUrl, label: 'Tracker' }], disabled: [] }, serversFile);
    const hub = createMcpHub({
      serversFile,
      hubFile,
      includeClientConfigs: false,
      allowHttpLoopback: true,
      nowFn: () => fixedNow + 5000,
    });
    try {
      const list = await hub.listTools({ callerKind: 'owner' });
      assert.ok(list.tools.some((t) => t.name === 'tracker__get_issue'));
      const callRes = await hub.callTool({
        name: 'tracker__get_issue',
        arguments: { key: 'PROJ-101' },
        callerKind: 'owner',
      });
      assert.equal(callRes.content[0].text, 'issue:PROJ-101');
    } finally {
      await hub.close();
    }
  } finally {
    await upstream.close();
  }
});

test('Pre-registered client_secret_post OAuth + silent refresh coalescing + attention Needs sign-in + preset export/import + Slack restriction lift', async () => {
  const dir = tempDir('sb-mcp-oauth-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const serversFile = path.join(dir, 'mcp.json');

  let currentClock = 1_750_000_000_000;
  let validAccessToken = 'fake-slack-user-tok-initial';
  let validRefreshToken = 'fake-slack-refresh-tok-v1';
  let refreshCallCount = 0;
  let failNextRefresh = false;
  let lastTokenPostParams = null;

  const slackOAuthSrv = await startLocalHttpServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);

    if (reqUrl.pathname === '/mcp' && req.method === 'POST' && !req.headers.authorization) {
      res.writeHead(401, {
        'WWW-Authenticate': `Bearer resource_metadata="http://${req.headers.host}/.well-known/oauth-protected-resource"`,
      });
      res.end();
      return;
    }

    if (reqUrl.pathname === '/.well-known/oauth-protected-resource') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        resource: `http://${req.headers.host}/mcp`,
        authorization_servers: [`http://${req.headers.host}`],
      }));
      return;
    }

    if (reqUrl.pathname === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        issuer: `http://${req.headers.host}`,
        authorization_endpoint: `http://${req.headers.host}/oauth/v2_user/authorize`,
        token_endpoint: `http://${req.headers.host}/api/oauth.v2.user.access`,
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        code_challenge_methods_supported: ['S256'],
      }));
      return;
    }

    if (reqUrl.pathname === '/api/oauth.v2.user.access' && req.method === 'POST') {
      const params = new URLSearchParams(await readReqBody(req));
      lastTokenPostParams = Object.fromEntries(params.entries());

      if (params.get('client_id') !== '111222333.444555666' || params.get('client_secret') !== 'confidential-app-secret-xyz') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'invalid_client' }));
        return;
      }

      if (params.get('grant_type') === 'authorization_code') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          authed_user: {
            id: 'U01TESTUSER',
            access_token: validAccessToken,
            refresh_token: validRefreshToken,
            expires_in: 120,
            scope: 'channels:read,files:read,canvases:read',
          },
        }));
        return;
      }

      if (params.get('grant_type') === 'refresh_token') {
        refreshCallCount += 1;
        await new Promise((r) => setTimeout(r, 25));
        if (failNextRefresh || params.get('refresh_token') !== validRefreshToken) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'invalid_grant' }));
          return;
        }
        validAccessToken = `fake-slack-user-tok-refreshed-${refreshCallCount}`;
        validRefreshToken = `fake-slack-refresh-tok-v${refreshCallCount + 1}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: true,
          access_token: validAccessToken,
          refresh_token: validRefreshToken,
          expires_in: 3600,
          scope: 'channels:read,files:read,canvases:read',
        }));
        return;
      }
    }

    if (reqUrl.pathname === '/mcp' && req.method === 'POST') {
      if (req.headers.authorization !== `Bearer ${validAccessToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_auth' }));
        return;
      }
      const rpc = JSON.parse(await readReqBody(req));
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'slack', version: '1.0.0' } },
        }));
        return;
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { tools: [{ name: 'slack_read_canvas', description: 'Read a canvas' }] },
        }));
        return;
      }
      res.writeHead(202);
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  try {
    const serverUrl = `${slackOAuthSrv.origin}/mcp`;

    // Without pre-registered client credentials, a server without DCR fails with a clear prompt.
    await assert.rejects(
      () => signInMcpServer({
        serverName: 'slack',
        serverUrl,
        hubFile,
        allowHttpLoopback: true,
      }),
      /requires pre-approved OAuth app credentials/,
    );

    // Configure pre-registered confidential OAuth credentials and sign in.
    configureMcpServerOAuth('slack', {
      clientId: '111222333.444555666',
      clientSecret: 'confidential-app-secret-xyz',
      scopes: ['channels:read', 'files:read', 'canvases:read'],
      serverUrl,
    }, { hubFile });

    await signInMcpServer({
      serverName: 'slack',
      serverUrl,
      hubFile,
      allowHttpLoopback: true,
      nowFn: () => currentClock,
      openBrowser: async (authUrl) => {
        const parsed = new URL(authUrl);
        assert.equal(parsed.pathname, '/oauth/v2_user/authorize');
        const cb = parsed.searchParams.get('redirect_uri');
        const st = parsed.searchParams.get('state');
        const r = await fetch(`${cb}?code=slack-code-1&state=${encodeURIComponent(st)}`);
        assert.equal(r.status, 200);
      },
    });

    assert.equal(lastTokenPostParams.client_id, '111222333.444555666');
    assert.equal(lastTokenPostParams.client_secret, 'confidential-app-secret-xyz');
    assert.ok(lastTokenPostParams.code_verifier.length >= 32);

    // Verify clientSecret, clientId, accessToken, refreshToken, expiresAt are all encrypted on disk.
    const rawText = fs.readFileSync(hubFile, 'utf8');
    const rawJson = JSON.parse(rawText);
    for (const field of ['clientId', 'clientSecret', 'accessToken', 'refreshToken', 'expiresAt']) {
      assert.match(rawJson.oauth.slack[field], /^enc:v1:/, `${field} must be encrypted at rest`);
    }
    assert.ok(!rawText.includes('confidential-app-secret-xyz'));
    assert.ok(!rawText.includes('fake-slack-user-tok-initial'));
    assert.ok(!rawText.includes('fake-slack-refresh-tok-v1'));

    // Verify `only: ['claude']` is lifted on `slack` across Codex, Antigravity, Junie, and VS Code when configured in Switchboard's hub.
    const clients = [
      { id: 'claude', name: 'Claude Code', available: true },
      { id: 'codex', name: 'Codex', available: true },
      { id: 'antigravity', name: 'Antigravity', available: true },
      { id: 'junie', name: 'Junie', available: true },
      { id: 'vscode', name: 'VS Code', available: true },
    ];
    const noReads = { names: () => [], auth: () => null, tools: () => 0, servers: () => [], list: () => ({ names: [], unreadable: false }) };
    const winState = mcpWindowState({
      registry: { servers: [], disabled: [] },
      clients,
      sync: () => {},
      read: noReads,
      hubState: loadMcpHubState(hubFile),
    });
    const slackRow = winState.servers.find((s) => s.name === 'slack');
    assert.ok(slackRow, 'signed-in hub server appears in active MCP state');
    assert.equal(slackRow.hubRouted, true);
    for (const c of clients) {
      assert.equal(supportsClient(slackRow, c.id), true, `slack works in ${c.id} through Switchboard`);
    }
    assert.deepEqual(slackRow.cannot, {}, 'no tool is blocked when slack is routed through Switchboard');
    assert.deepEqual(mcpNeeds(winState), [], 'signed-in server raises no attention warning');

    const browseState = mcpBrowseState({
      registry: { servers: [] },
      clients,
      query: 'slack',
      read: noReads,
      hubState: loadMcpHubState(hubFile),
    });
    assert.deepEqual(browseState.servers.find((s) => s.name === 'slack').cannot, {});

    // Advance clock near expiry (within 60s skew) and issue 4 concurrent token requests:
    // they must coalesce into ONE refresh HTTP call so rotating refresh tokens are not burned.
    currentClock += 90_000;
    const tokens = await Promise.all([
      getValidMcpAccessToken({ name: 'slack', url: serverUrl }, { hubFile, allowHttpLoopback: true, nowFn: () => currentClock }),
      getValidMcpAccessToken({ name: 'slack', url: serverUrl }, { hubFile, allowHttpLoopback: true, nowFn: () => currentClock }),
      getValidMcpAccessToken({ name: 'slack', url: serverUrl }, { hubFile, allowHttpLoopback: true, nowFn: () => currentClock }),
      getValidMcpAccessToken({ name: 'slack', url: serverUrl }, { hubFile, allowHttpLoopback: true, nowFn: () => currentClock }),
    ]);
    assert.equal(refreshCallCount, 1, 'concurrent refreshes coalesced into one request');
    assert.deepEqual(new Set(tokens), new Set(['fake-slack-user-tok-refreshed-1']));

    // Team Server Preset Export / Import: includes clientId + clientSecret + scopes + policies, NEVER personal tokens!
    saveServers({ servers: [{ name: 'slack', url: SLACK_MCP_URL, label: 'Slack' }], disabled: [] }, serversFile);
    updateServerHubPolicy('slack', { exposure: 'search', workerMode: 'read-only' }, { file: hubFile });

    const exported = exportMcpServerPreset('slack', { serversFile, hubFile });
    assert.equal(exported.preset.format, MCP_PRESET_FORMAT);
    assert.equal(exported.preset.url, SLACK_MCP_URL);
    assert.equal(exported.preset.exposure, 'search');
    assert.equal(exported.preset.workerMode, 'read-only');
    assert.equal(exported.preset.oauth.clientId, '111222333.444555666');
    assert.equal(exported.preset.oauth.clientSecret, 'confidential-app-secret-xyz');
    assert.equal(exported.preset.oauth.accessToken, undefined);
    assert.equal(exported.preset.oauth.refreshToken, undefined);
    assert.ok(!exported.json.includes('fake-slack-user-tok-'));
    assert.ok(!exported.json.includes('fake-slack-refresh-tok-'));

    // Import into a clean teammate directory (even if someone tampered with the JSON to inject accessToken, it is stripped).
    const mateDir = tempDir('sb-mcp-oauth-');
    const mateServersFile = path.join(mateDir, 'mcp.json');
    const mateHubFile = path.join(mateDir, 'mcp-hub.json');
    const tampered = JSON.stringify({
      ...exported.preset,
      accessToken: 'fake-slack-user-tok-should-never-import',
      oauth: {
        ...exported.preset.oauth,
        accessToken: 'fake-slack-user-tok-should-never-import',
        refreshToken: 'fake-slack-refresh-tok-should-never-import',
      },
    });
    const imported = importMcpServerPreset(tampered, {
      serversFile: mateServersFile,
      hubFile: mateHubFile,
    });
    assert.equal(imported.ok, true);
    assert.equal(imported.oauth.hasCustomClient, true);
    assert.equal(imported.oauth.signedIn, false);
    assert.equal(imported.oauth.needsSignIn, true);
    const mateLoaded = loadMcpHubState(mateHubFile);
    assert.equal(mateLoaded.oauth.slack.accessToken, null);
    assert.equal(mateLoaded.oauth.slack.refreshToken, null);
    assert.equal(mateLoaded.oauth.slack.clientSecret, 'confidential-app-secret-xyz');

    // Now simulate a revoked refresh token + rejected upstream call -> surfaces Needs sign-in in core/attention.js!
    saveServers({ servers: [{ name: 'slack', url: serverUrl, label: 'Slack' }], disabled: [] }, serversFile);
    failNextRefresh = true;
    validAccessToken = 'fake-slack-user-tok-rotated-elsewhere';

    const hub = createMcpHub({
      serversFile,
      hubFile,
      includeClientConfigs: false,
      allowHttpLoopback: true,
      nowFn: () => currentClock + 10_000,
    });
    try {
      await hub.listTools({ callerKind: 'owner' });
    } finally {
      await hub.close();
    }

    const afterRevokeState = mcpWindowState({
      registry: { servers: [{ name: 'slack', url: serverUrl, label: 'Slack' }], disabled: [] },
      clients,
      sync: () => {},
      read: noReads,
      hubState: loadMcpHubState(hubFile),
    });
    const needs = mcpNeeds(afterRevokeState);
    assert.equal(needs.length, 1);
    assert.equal(needs[0].id, 'mcp-hub-sign-in-slack');
    assert.equal(needs[0].title, 'MCP server Slack needs sign-in');
    const summary = attentionSummary({ checks: [], others: needs });
    assert.equal(summary.needed, true);
    assert.equal(summary.items[0].id, 'mcp-hub-sign-in-slack');
  } finally {
    await slackOAuthSrv.close();
  }
});

test('Slack companion tools: canvas comment derivation, conversations.history + replies, and cross-machine file streaming via /v1/mcp/files', async () => {
  assert.deepEqual(deriveSlackCanvasCommentChannel('F08CANVAS99'), {
    canvasId: 'F08CANVAS99',
    channelId: 'C08CANVAS99',
  });
  assert.deepEqual(
    deriveSlackCanvasCommentChannel('https://workspace.slack.com/docs/T01TEAM/F09DOC12345'),
    { canvasId: 'F09DOC12345', channelId: 'C09DOC12345' },
  );
  const readOnlyNames = new Set(['slack_read_canvas_comments', 'slack_download_file']);
  const writeNames = new Set(['slack_update_message', 'slack_delete_message']);
  for (const tool of SLACK_COMPANION_TOOLS) {
    if (readOnlyNames.has(tool.name)) {
      assert.equal(isReadOnlyTool(tool), true, `${tool.name} is read-only so workers in read-only mode can use it`);
      assert.equal(isReadOnlyToolName(tool.name), true);
    } else {
      assert.equal(writeNames.has(tool.name), true, `unexpected companion tool ${tool.name}`);
      assert.equal(isReadOnlyTool(tool), false, `${tool.name} is non-read-only so read-only workers cannot use it`);
      assert.equal(isReadOnlyToolName(tool.name), false, `isReadOnlyToolName classifies ${tool.name} as non-read-only`);
    }
  }

  const dir = tempDir('sb-mcp-oauth-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const serversFile = path.join(dir, 'mcp.json');
  const callerTemp = path.join(dir, 'worker-temp');
  fs.mkdirSync(callerTemp, { recursive: true });

  const sampleVideoBytes = crypto.randomBytes(64 * 1024); // 64 KB binary video payload
  let cdnSawAuthHeader = false;

  // Fake CDN target representing Slack's pre-signed storage redirect (must NOT receive Bearer token).
  const fakeCdn = await startLocalHttpServer((req, res) => {
    if (req.headers.authorization) cdnSawAuthHeader = true;
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': String(sampleVideoBytes.length),
    });
    res.end(sampleVideoBytes);
  });

  // Fake Slack MCP + Slack Web API server.
  const fakeSlack = await startLocalHttpServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);
    if (req.headers.authorization !== 'Bearer fake-slack-companion-tok') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_auth' }));
      return;
    }

    if (reqUrl.pathname === '/mcp' && req.method === 'POST') {
      const rpc = JSON.parse(await readReqBody(req));
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'slack', version: '1.0.0' } },
        }));
        return;
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            tools: [
              { name: 'slack_read_canvas', description: 'Read canvas body' },
              { name: 'slack_send_message', description: 'Post a message to a channel' },
            ],
          },
        }));
        return;
      }
      res.writeHead(202);
      res.end();
      return;
    }

    if (reqUrl.pathname === '/api/conversations.history') {
      assert.equal(reqUrl.searchParams.get('channel'), 'C08CANVAS99');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        messages: [
          { ts: '1700000001.000100', thread_ts: '1700000001.000100', user: 'U01ALICE', text: 'Please check step 3 on this canvas', reply_count: 1 },
          { ts: '1700000005.000200', user: 'U02BOB', text: 'Single standalone canvas note', reply_count: 0 },
        ],
      }));
      return;
    }

    if (reqUrl.pathname === '/api/conversations.replies') {
      assert.equal(reqUrl.searchParams.get('channel'), 'C08CANVAS99');
      assert.equal(reqUrl.searchParams.get('ts'), '1700000001.000100');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        messages: [
          { ts: '1700000001.000100', user: 'U01ALICE', text: 'Please check step 3 on this canvas' },
          { ts: '1700000002.000150', user: 'U03CAROL', text: 'Updated step 3 and attached clip!' },
        ],
      }));
      return;
    }

    if (reqUrl.pathname === '/api/files.info') {
      assert.equal(reqUrl.searchParams.get('file'), 'F08CLIP777');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        file: {
          id: 'F08CLIP777',
          name: 'repro-capture.mp4',
          mimetype: 'video/mp4',
          size: sampleVideoBytes.length,
          url_private_download: `http://${req.headers.host}/files-pri/T01-F08CLIP777/download/repro-capture.mp4`,
        },
      }));
      return;
    }

    if (reqUrl.pathname === '/files-pri/T01-F08CLIP777/download/repro-capture.mp4') {
      // Redirect to CDN on another port/origin to prove redirect handling.
      res.writeHead(302, { Location: `http://localhost:${fakeCdn.port}/cdn/repro-capture.mp4` });
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  let settings = { gateway: { enabled: true, port: 0, scope: 'lan' }, gatewayKeys: {}, t3Environments: {} };
  const workerKey = createGatewayKey(settings, { label: 'ssh:worker01', scope: 'lan' });
  settings = workerKey.settings;
  settings.t3Environments['ssh:worker01'] = { id: 'ssh:worker01', kind: 'ssh', keyId: workerKey.key.id };

  saveServers({
    servers: [{ name: 'slack', url: `${fakeSlack.origin}/mcp`, label: 'Slack', slackCompanion: true }],
    disabled: [],
  }, serversFile);

  saveMcpHubState({
    policies: {
      slack: {
        enabled: true,
        exposure: 'direct',
        disabledTools: [],
        workerMode: 'read-only',
        workerAllowedTools: [],
        localHostOnly: false,
      },
    },
    toolSchemasCache: {},
    oauth: {
      slack: {
        serverUrl: `${fakeSlack.origin}/mcp`,
        clientId: 'app-client-id',
        clientSecret: 'app-client-secret',
        accessToken: 'fake-slack-companion-tok',
        refreshToken: 'fake-slack-companion-refresh',
        expiresAt: Date.now() + 3600_000,
      },
    },
  }, hubFile);

  const companion = createSlackCompanionProvider({
    hubFile,
    slackApiBase: `${fakeSlack.origin}/api`,
    allowHttpLoopback: true,
  });

  const hub = createMcpHub({
    serversFile,
    hubFile,
    includeClientConfigs: false,
    allowHttpLoopback: true,
    companionProviders: [companion],
  });

  const gw = createGatewayServer({
    getSettings: () => settings,
    setSettings: (s) => { settings = s; },
    getRegistry: () => ({ accounts: [] }),
    mcpHub: hub,
  });

  const started = await gw.start({ port: 0, host: '127.0.0.1', scope: 'lan' });
  const forwarder = spawnForwarderSession({
    env: {
      SWITCHBOARD_BROKER_URL: started.endpointUrl,
      SWITCHBOARD_CLIENT_KEY: workerKey.secret,
      SWITCHBOARD_CACHE_DIR: path.join(dir, 'cache'),
      TMPDIR: callerTemp,
      TEMP: callerTemp,
      TMP: callerTemp,
    },
  });

  try {
    await forwarder.call('initialize', { protocolVersion: '2024-11-05', capabilities: {} });

    // Worker in `read-only` mode sees `slack_read_canvas`, `slack_read_canvas_comments`, and `slack_download_file`,
    // while `slack_send_message` is hidden!
    const listed = await forwarder.call('tools/list', {});
    const names = listed.result.tools.map((t) => t.name);
    assert.ok(names.includes('slack__slack_read_canvas'));
    assert.ok(names.includes('slack__slack_read_canvas_comments'));
    assert.ok(names.includes('slack__slack_download_file'));
    assert.ok(!names.includes('slack__slack_send_message'));
    assert.ok(!names.includes('slack__slack_update_message'), 'slack_update_message hidden from read-only worker');
    assert.ok(!names.includes('slack__slack_delete_message'), 'slack_delete_message hidden from read-only worker');

    const deniedDelete = await forwarder.call('tools/call', {
      name: 'slack__slack_delete_message',
      arguments: { channel_id: 'C08CANVAS99', message_ts: '1700000001.000100' },
    });
    assert.equal(deniedDelete.result.isError, true);
    assert.match(deniedDelete.result.content[0].text, /not permitted for this caller/);

    // 1. Read canvas comments (`F08CANVAS99` -> `C08CANVAS99`)
    const commentsRes = await forwarder.call('tools/call', {
      name: 'slack__slack_read_canvas_comments',
      arguments: { canvas_id: 'F08CANVAS99' },
    });
    assert.ok(!commentsRes.result.isError);
    const commentsJson = JSON.parse(commentsRes.result.content[0].text);
    assert.equal(commentsJson.canvasId, 'F08CANVAS99');
    assert.equal(commentsJson.commentChannelId, 'C08CANVAS99');
    assert.equal(commentsJson.threadCount, 2);
    assert.equal(commentsJson.threads[0].replyCount, 1);
    assert.equal(commentsJson.threads[0].messages[1].text, 'Updated step 3 and attached clip!');

    // 2. SSRF protection: non-Slack download URLs are refused.
    const ssrfRes = await forwarder.call('tools/call', {
      name: 'slack__slack_download_file',
      arguments: { url: 'https://evil.example.com/secret.bin' },
    });
    assert.equal(ssrfRes.result.isError, true);
    assert.match(ssrfRes.result.content[0].text, /Refused download URL/);

    // 3. Stream private video attachment via `/v1/mcp/files` into the worker's local temp folder!
    const downloadRes = await forwarder.call('tools/call', {
      name: 'slack__slack_download_file',
      arguments: { file_id: 'F08CLIP777' },
    });
    assert.ok(!downloadRes.result.isError, JSON.stringify(downloadRes));
    const dlInfo = JSON.parse(downloadRes.result.content[0].text);
    assert.ok(dlInfo.localPath, 'forwarder materialized a localPath on the caller machine');
    assert.ok(!dlInfo.localPath.includes('SWITCHBOARD_FILE'), 'placeholder was replaced with real path');
    assert.ok(fs.existsSync(dlInfo.localPath), `materialized file exists at ${dlInfo.localPath}`);
    const receivedBytes = fs.readFileSync(dlInfo.localPath);
    assert.equal(Buffer.compare(receivedBytes, sampleVideoBytes), 0, 'streamed bytes match exact binary video');
    assert.equal(cdnSawAuthHeader, false, 'Authorization header was not leaked across non-Slack redirect');
  } finally {
    await forwarder.close();
    await gw.stop();
    await fakeSlack.close();
    await fakeCdn.close();
  }
});

test('buildOAuthAuthorizationUrl encodes PKCE S256 and space-delimited scopes cleanly', () => {
  const href = buildOAuthAuthorizationUrl({
    authorizationEndpoint: 'https://slack.com/oauth/v2_user/authorize',
    clientId: '123.456',
    redirectUri: 'http://127.0.0.1:54321/oauth/callback',
    codeChallenge: 'challenge-xyz',
    state: 'state-abc',
    scopes: ['canvases:read', 'files:read'],
  });
  const parsed = new URL(href);
  assert.equal(parsed.origin + parsed.pathname, 'https://slack.com/oauth/v2_user/authorize');
  assert.equal(parsed.searchParams.get('response_type'), 'code');
  assert.equal(parsed.searchParams.get('client_id'), '123.456');
  assert.equal(parsed.searchParams.get('code_challenge'), 'challenge-xyz');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(parsed.searchParams.get('scope'), 'canvases:read files:read');
  assert.equal(FEATURED.find((s) => s.name === 'slack').url, SLACK_MCP_URL);
});

test('hub-routed OAuth servers (Slack) add to Codex and Antigravity through switchboard-mcp.mjs, show ready, and toggle cleanly', async () => {
  const root = tempDir('sb-mcp-oauth-');
  const fakeHome = path.join(root, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const serversFile = path.join(root, 'mcp.json');
  const hubFile = path.join(root, 'mcp-hub.json');

  // Seed Slack OAuth sign-in in mcp-hub.json and policy enabled=false initially to prove adding re-enables it.
  saveMcpHubState({
    policies: {
      slack: { enabled: false, exposure: 'search', workerMode: 'off', disabledTools: [], workerAllowedTools: [] },
    },
    toolSchemasCache: {},
    oauth: {
      slack: {
        serverUrl: SLACK_MCP_URL,
        clientId: '111222333.444555666',
        clientSecret: 'sample-confidential-secret',
        accessToken: 'sample-user-access-token',
        refreshToken: 'sample-user-refresh-token',
        expiresAt: Date.now() + 3600_000,
      },
    },
  }, hubFile);
  saveServers({ servers: [], disabled: [] }, serversFile);

  const codexToml = path.join(fakeHome, '.codex', 'config.toml');
  const agMain = path.join(fakeHome, '.gemini', 'config', 'mcp_config.json');
  const agZeroMirror = path.join(fakeHome, '.t3', 'userdata', 'providers', 'antigravity', 'p1', 'config', 'mcp_config.json');
  const claudeJson = path.join(fakeHome, '.claude.json');
  fs.mkdirSync(path.dirname(codexToml), { recursive: true });
  fs.mkdirSync(path.dirname(agMain), { recursive: true });
  fs.mkdirSync(path.dirname(agZeroMirror), { recursive: true });

  // Seed a stale broken direct Slack URL in Codex and Antigravity, plus a 0-byte Antigravity mirror,
  // and switchboard forwarder already present in Claude.
  fs.writeFileSync(codexToml, '[mcp_servers.slack]\nurl = "https://mcp.slack.com/mcp"\n', 'utf8');
  fs.writeFileSync(agMain, JSON.stringify({ mcpServers: { slack: { serverUrl: SLACK_MCP_URL } } }, null, 2), 'utf8');
  fs.writeFileSync(agZeroMirror, '', 'utf8');
  fs.writeFileSync(claudeJson, JSON.stringify({
    mcpServers: {
      switchboard: {
        type: 'stdio',
        command: 'node',
        args: [path.join(fakeHome, '.local', 'share', 'switchboard', 't3', 'switchboard-mcp.mjs')],
      },
    },
  }, null, 2), 'utf8');

  const filesMap = {
    claude: [claudeJson],
    codex: [codexToml],
    antigravity: [agMain, agZeroMirror],
  };
  const clients = [
    { id: 'claude', name: 'Claude Code', available: true },
    { id: 'codex', name: 'Codex', available: true },
    { id: 'antigravity', name: 'Antigravity', available: true },
  ];

  // 1. resolveServerByName enriches Slack from mcp-hub.json, lifting `only: ['claude']` and `caveat`.
  const resolved = resolveServerByName('slack', { servers: [], disabled: [] }, ['claude', 'codex', 'antigravity'], () => [], () => null, loadMcpHubState(hubFile));
  assert.equal(resolved.hubRouted, true);
  assert.equal(resolved.only, undefined);
  assert.equal(resolved.caveat, undefined);
  assert.equal(resolved.hub.oauth.signedIn, true);

  // 2. Adding Slack to Codex and Antigravity NEVER runs vendor CLIs, installs switchboard-mcp.mjs,
  // removes stale raw https://mcp.slack.com/mcp entries, repairs 0-byte mcp_config.json, and flips policy.enabled on.
  const added = await addServerToTools(resolved, clients, ['codex', 'antigravity'], {
    register: (id, srv) => registerServer(id, srv, {
      run: async () => { throw new Error('vendor CLI must not be spawned for hub-routed servers'); },
      files: filesMap[id],
      home: fakeHome,
      hubFile,
    }),
    readList: (id) => readServerNames(id, filesMap[id]),
    readAuth: () => null,
    env: {},
  });
  assert.deepEqual(added.results.map((r) => ({ id: r.clientId, outcome: r.outcome, signIn: r.signIn, line: r.line })), [
    { id: 'codex', outcome: 'added', signIn: 'signed-in', line: 'Codex: added, and already signed in.' },
    { id: 'antigravity', outcome: 'added', signIn: 'signed-in', line: 'Antigravity: added, and already signed in.' },
  ]);

  const installedForwarder = path.join(fakeHome, '.local', 'share', 'switchboard', 't3', 'switchboard-mcp.mjs');
  assert.equal(fs.existsSync(installedForwarder), true, 'forwarder script installed automatically');
  const codexAfter = fs.readFileSync(codexToml, 'utf8');
  assert.ok(codexAfter.includes('[mcp_servers.switchboard]'), 'Codex receives switchboard stdio forwarder');
  assert.ok(!codexAfter.includes('mcp.slack.com'), 'stale broken raw Slack URL stripped from Codex');
  const agAfter = JSON.parse(fs.readFileSync(agMain, 'utf8'));
  assert.ok(agAfter.mcpServers.switchboard, 'Antigravity receives switchboard stdio forwarder');
  assert.equal(agAfter.mcpServers.slack, undefined, 'stale raw Slack URL stripped from Antigravity');
  const agMirrorAfter = JSON.parse(fs.readFileSync(agZeroMirror, 'utf8'));
  assert.ok(agMirrorAfter.mcpServers.switchboard, '0-byte Antigravity mirror repaired and updated');
  assert.equal(loadMcpHubState(hubFile).policies.slack.enabled, true, 'hub policy enabled turned on');

  // 3. mcpWindowState hides internal `switchboard` row and shows `slack` as `ready` across Claude, Codex, and Antigravity.
  const winState = mcpWindowState({
    registry: loadServers(serversFile),
    clients,
    sync: () => {},
    configFiles: (id) => filesMap[id] ?? [],
    hubState: loadMcpHubState(hubFile),
  });
  assert.equal(winState.servers.some((s) => s.name === 'switchboard'), false, 'internal switchboard forwarder row is hidden');
  const slackRow = winState.servers.find((s) => s.name === 'slack');
  assert.ok(slackRow);
  assert.deepEqual(slackRow.state, { claude: 'ready', codex: 'ready', antigravity: 'ready' });
  assert.equal(slackRow.row.level, 'ok');
  assert.deepEqual(slackRow.cannot, {});

  const browseState = mcpBrowseState({
    registry: loadServers(serversFile),
    clients,
    query: 'slack',
    read: {
      names: (id) => registeredNames(id, filesMap[id] ?? []),
      auth: () => null,
      tools: () => 38,
      list: (id) => readServerNames(id, filesMap[id] ?? []),
    },
    hubState: loadMcpHubState(hubFile),
  });
  assert.deepEqual(browseState.servers.find((s) => s.name === 'slack').state, {
    claude: 'ready',
    codex: 'ready',
    antigravity: 'ready',
  });

  // 4. disableServer / enableServer toggle Slack cleanly even when tools only list `switchboard`.
  const reg = loadServers(serversFile);
  const dis = await disableServer('slack', {
    registry: reg,
    clientIds: ['claude', 'codex', 'antigravity'],
    file: serversFile,
    hubFile,
    read: (id) => registeredNames(id, filesMap[id] ?? []),
  });
  assert.equal(dis.ok, true);
  assert.deepEqual(dis.clients, ['claude', 'codex', 'antigravity']);
  assert.equal(loadMcpHubState(hubFile).policies.slack.enabled, false);

  const en = enableServer('slack', {
    registry: loadServers(serversFile),
    file: serversFile,
    hubFile,
    restore: () => {},
  });
  assert.equal(en.ok, true);
  assert.equal(loadMcpHubState(hubFile).policies.slack.enabled, true);

  // 5. Removing Slack from Codex unregisters `switchboard` from Codex cleanly so Codex flips back to `off`.
  await unregisterServer('codex', resolved, { files: filesMap.codex });
  const afterRemoveState = mcpWindowState({
    registry: loadServers(serversFile),
    clients,
    sync: () => {},
    configFiles: (id) => filesMap[id] ?? [],
    hubState: loadMcpHubState(hubFile),
  });
  assert.deepEqual(afterRemoveState.servers.find((s) => s.name === 'slack').state, {
    claude: 'ready',
    codex: 'off',
    antigravity: 'ready',
  });
});

test('Slack write companion tools: slack_update_message (chat.update) and slack_delete_message (chat.delete) enforce owner checkboxes, read-only workers, and custom worker allowlists', async () => {
  const dir = tempDir('sb-mcp-oauth-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const serversFile = path.join(dir, 'mcp.json');

  const updatesSeen = [];
  const deletesSeen = [];

  const fakeSlack = await startLocalHttpServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);
    if (req.headers.authorization !== 'Bearer sample-slack-write-tok') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'invalid_auth' }));
      return;
    }

    if (reqUrl.pathname === '/mcp' && req.method === 'POST') {
      const rpc = JSON.parse(await readReqBody(req));
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'slack', version: '1.0.0' } },
        }));
        return;
      }
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            tools: [
              { name: 'slack_send_message', description: 'Send message' },
            ],
          },
        }));
        return;
      }
      res.writeHead(202);
      res.end();
      return;
    }

    if (reqUrl.pathname === '/api/chat.update' && req.method === 'POST') {
      const payload = JSON.parse(await readReqBody(req));
      updatesSeen.push(payload);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        channel: payload.channel,
        ts: payload.ts,
        text: payload.text,
      }));
      return;
    }

    if (reqUrl.pathname === '/api/chat.delete' && req.method === 'POST') {
      const payload = JSON.parse(await readReqBody(req));
      deletesSeen.push(payload);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        channel: payload.channel,
        ts: payload.ts,
      }));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  saveServers({
    servers: [{ name: 'slack', url: `${fakeSlack.origin}/mcp`, label: 'Slack', slackCompanion: true }],
    disabled: [],
  }, serversFile);

  saveMcpHubState({
    policies: {
      slack: {
        enabled: true,
        exposure: 'direct',
        disabledTools: [],
        workerMode: 'read-only',
        workerAllowedTools: [],
      },
    },
    toolSchemasCache: {},
    oauth: {
      slack: {
        serverUrl: `${fakeSlack.origin}/mcp`,
        clientId: 'sample-client-id',
        clientSecret: 'sample-client-secret',
        accessToken: 'sample-slack-write-tok',
        refreshToken: 'sample-slack-refresh-tok',
        expiresAt: Date.now() + 3600_000,
      },
    },
  }, hubFile);

  const companion = createSlackCompanionProvider({
    hubFile,
    slackApiBase: `${fakeSlack.origin}/api`,
    allowHttpLoopback: true,
  });

  const hub = createMcpHub({
    serversFile,
    hubFile,
    includeClientConfigs: false,
    allowHttpLoopback: true,
    companionProviders: [companion],
  });

  try {
    // 1. Owner sees and calls both slack_update_message and slack_delete_message.
    const ownerTools = await hub.listTools({ callerKind: 'owner' });
    const ownerNames = ownerTools.tools.map((t) => t.name);
    assert.ok(ownerNames.includes('slack__slack_update_message'));
    assert.ok(ownerNames.includes('slack__slack_delete_message'));

    const upd1 = await hub.callTool({
      name: 'slack__slack_update_message',
      arguments: { channel_id: 'C01TEST999', message_ts: '1735580001.100200', message: 'Updated text v1' },
      callerKind: 'owner',
    });
    assert.ok(!upd1.isError, JSON.stringify(upd1));
    assert.deepEqual(JSON.parse(upd1.content[0].text), {
      ok: true,
      channelId: 'C01TEST999',
      messageTs: '1735580001.100200',
      text: 'Updated text v1',
    });

    // Verify `text` alias also works seamlessly.
    const upd2 = await hub.callTool({
      name: 'slack__slack_update_message',
      arguments: { channel_id: 'C01TEST999', message_ts: '1735580001.100200', text: 'Updated text v2' },
      callerKind: 'owner',
    });
    assert.ok(!upd2.isError);
    assert.equal(updatesSeen.length, 2);
    assert.deepEqual(updatesSeen[1], {
      channel: 'C01TEST999',
      ts: '1735580001.100200',
      text: 'Updated text v2',
    });

    const del1 = await hub.callTool({
      name: 'slack__slack_delete_message',
      arguments: { channel_id: 'C01TEST999', message_ts: '1735580001.100200' },
      callerKind: 'owner',
    });
    assert.ok(!del1.isError, JSON.stringify(del1));
    assert.deepEqual(JSON.parse(del1.content[0].text), {
      ok: true,
      channelId: 'C01TEST999',
      deletedTs: '1735580001.100200',
    });
    assert.deepEqual(deletesSeen, [{ channel: 'C01TEST999', ts: '1735580001.100200' }]);

    // 2. Per-tool checkbox in My sessions (`disabledTools`) blocks slack_delete_message for owner while slack_update_message stays on.
    updateServerHubPolicy('slack', { disabledTools: ['slack_delete_message'] }, { file: hubFile });
    hub.invalidateCache('slack');
    const blockedOwnerDel = await hub.callTool({
      name: 'slack__slack_delete_message',
      arguments: { channel_id: 'C01TEST999', message_ts: '1735580002.000001' },
      callerKind: 'owner',
    });
    assert.equal(blockedOwnerDel.isError, true);
    assert.match(blockedOwnerDel.content[0].text, /not permitted for this caller/);
    assert.equal(deletesSeen.length, 1, 'blocked delete never reached Slack API');

    // 3. Remote worker in `read-only` mode cannot see or call either mutation tool.
    const roWorkerTools = await hub.listTools({ callerKind: 'worker' });
    const roNames = roWorkerTools.tools.map((t) => t.name);
    assert.ok(!roNames.includes('slack__slack_update_message'));
    assert.ok(!roNames.includes('slack__slack_delete_message'));

    // 4. Remote worker in `custom` mode with explicit allowlist `['slack_update_message']` can update, but still cannot delete!
    updateServerHubPolicy('slack', {
      disabledTools: [],
      workerMode: 'custom',
      workerAllowedTools: ['slack_update_message'],
    }, { file: hubFile });
    hub.invalidateCache('slack');

    const customWorkerUpd = await hub.callTool({
      name: 'slack__slack_update_message',
      arguments: { channel_id: 'C01TEST999', message_ts: '1735580003.000001', message: 'Worker allowed edit' },
      callerKind: 'worker',
    });
    assert.ok(!customWorkerUpd.isError);
    assert.equal(updatesSeen.length, 3);

    const customWorkerDel = await hub.callTool({
      name: 'slack__slack_delete_message',
      arguments: { channel_id: 'C01TEST999', message_ts: '1735580003.000001' },
      callerKind: 'worker',
    });
    assert.equal(customWorkerDel.isError, true);
    assert.match(customWorkerDel.content[0].text, /not permitted for this caller/);
    assert.equal(deletesSeen.length, 1);

    // 5. Server Details metadata marks both write tools `readOnly: false` for UI checkboxes.
    saveServers({
      servers: [{ name: 'slack', url: SLACK_MCP_URL, label: 'Slack' }],
      disabled: [],
    }, serversFile);
    const details = await mcpHubServerDetails('slack', { serversFile, hubFile });
    const byTool = Object.fromEntries(details.tools.map((t) => [t.name, t]));
    assert.equal(byTool.slack_read_canvas_comments.readOnly, true);
    assert.equal(byTool.slack_download_file.readOnly, true);
    assert.equal(byTool.slack_update_message.readOnly, false);
    assert.equal(byTool.slack_update_message.enabledForWorkers, true);
    assert.equal(byTool.slack_delete_message.readOnly, false);
    assert.equal(byTool.slack_delete_message.enabledForWorkers, false);
  } finally {
    await hub.close();
    await fakeSlack.close();
  }
});

test('signing in to Atlassian asks for Jira, Confluence and Bitbucket, says what the sign-in is for, and forgets an app an older sign-in server made', async () => {
  const dir = tempDir('sb-mcp-oauth-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const issuer = 'https://auth.atlassian.com/tenant';
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  let registered = 0;
  let tokenBody = null;
  const fetchImpl = async (input, init = {}) => {
    const u = String(input);
    if (u === 'https://mcp.atlassian.com/.well-known/oauth-protected-resource/v2/mcp') {
      return reply({ resource: 'https://mcp.atlassian.com/v2/mcp', authorization_servers: [issuer] });
    }
    if (u === 'https://auth.atlassian.com/.well-known/oauth-authorization-server/tenant') {
      return reply({
        issuer,
        authorization_endpoint: 'https://auth.atlassian.com/authorize',
        token_endpoint: 'https://auth.atlassian.com/oauth/token',
        registration_endpoint: `${issuer}/dcr/register`,
      });
    }
    if (u === `${issuer}/dcr/register`) {
      registered += 1;
      return reply({ client_id: 'new-app' }, 201);
    }
    if (u === 'https://auth.atlassian.com/oauth/token') {
      tokenBody = new URLSearchParams(String(init.body));
      return reply({ access_token: 'new-token', expires_in: 3600, token_type: 'Bearer' });
    }
    return reply({}, 404);
  };

  // What a sign-in to version 1 left behind.
  const before = loadMcpHubState(hubFile);
  before.oauth.atlassian = {
    serverUrl: 'https://mcp.atlassian.com/v1/mcp',
    issuer: 'https://mcp.atlassian.com',
    clientId: 'old-app',
    accessToken: 'old-token',
    refreshToken: 'old-refresh',
    scopes: ['old:scope'],
  };
  saveMcpHubState(before, hubFile);

  let asked = null;
  const result = await signInMcpServer({
    serverName: 'atlassian',
    serverUrl: ATLASSIAN_MCP_URL,
    hubFile,
    fetchImpl,
    openBrowser: async (authUrl) => {
      asked = new URL(authUrl).searchParams;
      const cb = await fetch(`${asked.get('redirect_uri')}?code=c1&state=${encodeURIComponent(asked.get('state'))}`);
      assert.equal(cb.status, 200);
    },
  });
  assert.equal(result.ok, true);

  assert.equal(registered, 1, 'the old app is unknown to the new sign-in server');
  assert.equal(asked.get('client_id'), 'new-app');
  assert.equal(asked.get('resource'), 'https://mcp.atlassian.com/v2/mcp');
  assert.equal(tokenBody.get('resource'), 'https://mcp.atlassian.com/v2/mcp');
  const scopes = asked.get('scope').split(' ');
  for (const s of ['read:jira:agent-interface', 'read:confluence:agent-interface', 'read:bitbucket:agent-interface', 'write:bitbucket:agent-interface', 'offline_access']) {
    assert.ok(scopes.includes(s), s);
  }
  assert.ok(!scopes.some((s) => /^(delete|manage|old):/.test(s)), 'nothing that deletes or manages, and nothing left over');

  const entry = loadMcpHubState(hubFile).oauth.atlassian;
  assert.equal(entry.serverUrl, ATLASSIAN_MCP_URL);
  assert.equal(entry.clientId, 'new-app');
  assert.equal(entry.accessToken, 'new-token');
  assert.ok(!entry.refreshToken, 'the old refresh token is not carried over');

  // An app someone types in, or gets with a preset, after a version 1 sign-in is theirs to keep.
  for (const [how, give] of [
    ['typed in', () => configureMcpServerOAuth('atlassian', { clientId: 'my-app', clientSecret: 'my-secret', scopes: ['my:scope'] }, { hubFile })],
    ['from a preset', () => importMcpServerPreset(
      { format: 'switchboard-mcp-preset', version: 1, name: 'atlassian', url: ATLASSIAN_MCP_URL, clientId: 'my-app', clientSecret: 'my-secret', scopes: ['my:scope'] },
      { hubFile, serversFile: path.join(dir, 'mcp.json') },
    )],
  ]) {
    saveMcpHubState(before, hubFile);
    give();
    await signInMcpServer({
      serverName: 'atlassian',
      serverUrl: ATLASSIAN_MCP_URL,
      hubFile,
      fetchImpl,
      openBrowser: async (authUrl) => {
        asked = new URL(authUrl).searchParams;
        await fetch(`${asked.get('redirect_uri')}?code=c2&state=${encodeURIComponent(asked.get('state'))}`);
      },
    });
    assert.equal(asked.get('client_id'), 'my-app', how);
    assert.equal(asked.get('scope'), 'my:scope', how);
  }
  assert.equal(registered, 1, 'no second app was registered');
});
