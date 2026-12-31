import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { mcpFile, mcpHubFile } from './paths.js';
import {
  ATLASSIAN_MCP_URL,
  FEATURED,
  catalogServers,
  isValidHttpUrl,
  isValidServerName,
  loadServers,
  sameEndpoint,
  saveServers,
} from './mcp.js';
import {
  getServerHubPolicy,
  loadMcpHubState,
  normalizeServerHubPolicy,
  saveMcpHubState,
} from './mcp-hub.js';

export const MCP_PRESET_FORMAT = 'switchboard-mcp-preset';
export const MCP_PRESET_VERSION = 1;
export const SLACK_MCP_URL = 'https://mcp.slack.com/mcp';
export const SLACK_API_BASE = 'https://slack.com/api';

const DEFAULT_DISCOVERY_TIMEOUT_MS = 10_000;
const DEFAULT_CALLBACK_TIMEOUT_MS = 180_000;
const TOKEN_EXPIRY_SKEW_MS = 60_000;

export const DEFAULT_SLACK_MCP_SCOPES = Object.freeze([
  'canvases:read',
  'canvases:write',
  'channels:history',
  'channels:read',
  'chat:write',
  'files:read',
  'groups:history',
  'groups:read',
  'im:history',
  'im:read',
  'mpim:history',
  'mpim:read',
  'reactions:read',
  'search:read.files',
  'search:read.private',
  'search:read.public',
  'search:read.users',
  'users:read',
]);

// What Atlassian is asked for when nobody chose scopes: reading, searching and writing in
// Jira, Confluence and Bitbucket. Its delete and manage scopes are left out on purpose.
// `offline_access` is what makes it hand over a refresh token at all.
export const DEFAULT_ATLASSIAN_MCP_SCOPES = Object.freeze([
  'read:me',
  'read:account',
  'offline_access',
  'read:jira:agent-interface',
  'write:jira:agent-interface',
  'search:jira:agent-interface',
  'read:confluence:agent-interface',
  'write:confluence:agent-interface',
  'search:confluence:agent-interface',
  'read:bitbucket:agent-interface',
  'write:bitbucket:agent-interface',
  'search:rovo:agent-interface',
]);

/** The scopes to ask for when the person chose none, for the services that need naming them. */
function defaultScopesFor(serverUrl) {
  if (sameEndpoint(serverUrl, SLACK_MCP_URL)) return [...DEFAULT_SLACK_MCP_SCOPES];
  // Only version 2 knows these names; an entry someone keeps on version 1 asks for none.
  if (sameEndpoint(serverUrl, ATLASSIAN_MCP_URL) && new URL(serverUrl).pathname.startsWith('/v2/')) {
    return [...DEFAULT_ATLASSIAN_MCP_SCOPES];
  }
  return [];
}

function isAllowedOAuthEndpointUrl(urlStr, { allowHttpLoopback = false } = {}) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) return false;
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol === 'https:') return true;
    if (allowHttpLoopback && parsed.protocol === 'http:') {
      const host = parsed.hostname.toLowerCase();
      return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

export function normalizeOAuthScopes(scopes) {
  if (Array.isArray(scopes)) {
    return [...new Set(scopes.flatMap((s) => String(s ?? '').split(/[\s,]+/)).map((s) => s.trim()).filter(Boolean))];
  }
  if (typeof scopes === 'string') {
    return [...new Set(scopes.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
  }
  return [];
}

/**
 * Extract `resource_metadata="<url>"` from an RFC 9728 `WWW-Authenticate` header.
 */
export function parseWwwAuthenticateResourceMetadata(headerValue) {
  if (typeof headerValue !== 'string' || !headerValue) return null;
  const match = /resource_metadata\s*=\s*"([^"]+)"/i.exec(headerValue)
    ?? /resource_metadata\s*=\s*([^\s,]+)/i.exec(headerValue);
  return match ? match[1].trim() : null;
}

async function fetchJsonSafe(url, { fetchImpl = fetch, timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS } = {}) {
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const text = await res.text();
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Perform standard MCP OAuth 2.1 metadata discovery:
 * 1. RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource`, path-scoped & root,
 *    plus `WWW-Authenticate: Bearer resource_metadata="..."` fallback)
 * 2. RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server` and OIDC fallback)
 */
export async function discoverMcpOAuthMetadata(serverUrl, {
  fetchImpl = fetch,
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
  wwwAuthenticate = null,
  allowHttpLoopback = false,
} = {}) {
  if (!isAllowedOAuthEndpointUrl(serverUrl, { allowHttpLoopback })) {
    throw new Error(`Invalid MCP server URL for OAuth discovery: ${serverUrl}`);
  }

  const target = new URL(serverUrl);
  const cleanPathname = target.pathname.replace(/\/+$/, '');
  const resourceCandidates = [];

  const hintedMeta = parseWwwAuthenticateResourceMetadata(wwwAuthenticate);
  if (hintedMeta && isAllowedOAuthEndpointUrl(hintedMeta, { allowHttpLoopback })) {
    resourceCandidates.push(hintedMeta);
  }
  if (cleanPathname && cleanPathname !== '') {
    resourceCandidates.push(`${target.origin}/.well-known/oauth-protected-resource${cleanPathname}`);
  }
  resourceCandidates.push(`${target.origin}/.well-known/oauth-protected-resource`);

  let protectedResource = null;
  let resourceMetadataUrl = null;
  for (const candidate of [...new Set(resourceCandidates)]) {
    const found = await fetchJsonSafe(candidate, { fetchImpl, timeoutMs });
    if (found && (Array.isArray(found.authorization_servers) || typeof found.resource === 'string')) {
      protectedResource = found;
      resourceMetadataUrl = candidate;
      break;
    }
  }

  // If well-known probing did not find protected resource metadata, probe the MCP endpoint for 401 WWW-Authenticate.
  if (!protectedResource && !hintedMeta) {
    try {
      const probeRes = await fetchImpl(serverUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'switchboard', version: '1.0.0' },
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const probeHint = parseWwwAuthenticateResourceMetadata(probeRes.headers?.get?.('www-authenticate'));
      if (probeHint && isAllowedOAuthEndpointUrl(probeHint, { allowHttpLoopback })) {
        const found = await fetchJsonSafe(probeHint, { fetchImpl, timeoutMs });
        if (found) {
          protectedResource = found;
          resourceMetadataUrl = probeHint;
        }
      }
    } catch { /* ignore probe failure */ }
  }

  const rawAuthServer = Array.isArray(protectedResource?.authorization_servers) && protectedResource.authorization_servers.length > 0
    ? String(protectedResource.authorization_servers[0]).trim()
    : target.origin;

  if (!isAllowedOAuthEndpointUrl(rawAuthServer, { allowHttpLoopback })) {
    throw new Error(`Invalid authorization server URL "${rawAuthServer}" discovered for ${serverUrl}`);
  }

  const authUrl = new URL(rawAuthServer);
  const authPath = authUrl.pathname.replace(/\/+$/, '');
  const authMetaCandidates = [];
  if (authPath && authPath !== '') {
    authMetaCandidates.push(`${authUrl.origin}/.well-known/oauth-authorization-server${authPath}`);
    authMetaCandidates.push(`${authUrl.origin}${authPath}/.well-known/openid-configuration`);
  }
  authMetaCandidates.push(`${authUrl.origin}/.well-known/oauth-authorization-server`);
  authMetaCandidates.push(`${authUrl.origin}/.well-known/openid-configuration`);

  let authMetadata = null;
  let authMetadataUrl = null;
  for (const candidate of [...new Set(authMetaCandidates)]) {
    const found = await fetchJsonSafe(candidate, { fetchImpl, timeoutMs });
    if (found && typeof found.authorization_endpoint === 'string' && typeof found.token_endpoint === 'string') {
      authMetadata = found;
      authMetadataUrl = candidate;
      break;
    }
  }

  // RFC 8414 default endpoint fallback when an authorization server omits well-known metadata.
  const authorizationEndpoint = authMetadata?.authorization_endpoint || `${authUrl.origin}/authorize`;
  const tokenEndpoint = authMetadata?.token_endpoint || `${authUrl.origin}/token`;
  const registrationEndpoint = typeof authMetadata?.registration_endpoint === 'string'
    ? authMetadata.registration_endpoint
    : null;

  if (
    !isAllowedOAuthEndpointUrl(authorizationEndpoint, { allowHttpLoopback })
    || !isAllowedOAuthEndpointUrl(tokenEndpoint, { allowHttpLoopback })
  ) {
    throw new Error(`Discovered OAuth endpoints for ${serverUrl} do not use a permitted HTTPS address`);
  }
  if (registrationEndpoint && !isAllowedOAuthEndpointUrl(registrationEndpoint, { allowHttpLoopback })) {
    throw new Error(`Discovered OAuth sign-up endpoint for ${serverUrl} does not use HTTPS`);
  }

  const scopesSupported = Array.isArray(authMetadata?.scopes_supported)
    ? authMetadata.scopes_supported.map(String)
    : (Array.isArray(protectedResource?.scopes_supported) ? protectedResource.scopes_supported.map(String) : []);
  const tokenEndpointAuthMethods = Array.isArray(authMetadata?.token_endpoint_auth_methods_supported)
    ? authMetadata.token_endpoint_auth_methods_supported.map(String)
    : [];
  const codeChallengeMethods = Array.isArray(authMetadata?.code_challenge_methods_supported)
    ? authMetadata.code_challenge_methods_supported.map(String)
    : ['S256'];

  const supportsDcr = Boolean(registrationEndpoint);
  const requiresClientSecret = !supportsDcr
    && tokenEndpointAuthMethods.includes('client_secret_post')
    && !tokenEndpointAuthMethods.includes('none');

  return {
    resource: typeof protectedResource?.resource === 'string' ? protectedResource.resource : serverUrl,
    resourceMetadataUrl,
    authorizationServer: rawAuthServer,
    authorizationMetadataUrl: authMetadataUrl,
    issuer: typeof authMetadata?.issuer === 'string' ? authMetadata.issuer : rawAuthServer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
    scopesSupported,
    tokenEndpointAuthMethods,
    codeChallengeMethods,
    supportsDcr,
    requiresClientSecret,
  };
}

/**
 * Generate PKCE S256 verifier, challenge, and CSRF state parameter.
 */
export function generatePkceChallenge() {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  const state = crypto.randomBytes(24).toString('base64url');
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: 'S256',
    state,
  };
}

/**
 * Perform OAuth 2.0 Dynamic Client Registration (RFC 7591) for public PKCE apps (`token_endpoint_auth_method: 'none'`).
 */
export async function registerDynamicOAuthClient({
  registrationEndpoint,
  redirectUri,
  clientName = 'Switchboard',
  fetchImpl = fetch,
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
} = {}) {
  const res = await fetchImpl(registrationEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  if (!res.ok || !parsed?.client_id) {
    const detail = parsed?.error_description || parsed?.error || `HTTP ${res.status}`;
    throw new Error(`Automatic OAuth app setup failed (${detail})`);
  }

  return {
    clientId: String(parsed.client_id),
    clientSecret: typeof parsed.client_secret === 'string' && parsed.client_secret ? parsed.client_secret : null,
  };
}

/**
 * Construct the OAuth 2.1 authorization code + PKCE S256 redirect URL.
 */
export function buildOAuthAuthorizationUrl({
  authorizationEndpoint,
  clientId,
  redirectUri,
  codeChallenge,
  state,
  scopes = [],
  resource = null,
} = {}) {
  const url = new URL(authorizationEndpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', String(clientId));
  url.searchParams.set('redirect_uri', String(redirectUri));
  url.searchParams.set('code_challenge', String(codeChallenge));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', String(state));

  const cleanScopes = normalizeOAuthScopes(scopes);
  if (cleanScopes.length > 0) {
    url.searchParams.set('scope', cleanScopes.join(' '));
  }
  if (resource) url.searchParams.set('resource', String(resource));
  return url.href;
}

function timingSafeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function callbackHtmlPage(title, message, ok = true) {
  const accent = ok ? '#15803d' : '#b91c1c';
  const safeTitle = escHtml(title);
  const safeMsg = escHtml(message);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, sans-serif; background: #f8fafc; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 90vh; margin: 0; }
  .card { background: #ffffff; border: 1px solid #e2e8f0; border-top: 4px solid ${accent}; border-radius: 10px; padding: 28px 32px; max-width: 420px; box-shadow: 0 4px 14px rgba(15, 23, 42, 0.06); }
  h1 { font-size: 1.15rem; margin: 0 0 10px; color: #0f172a; }
  p { font-size: 0.95rem; line-height: 1.5; color: #475569; margin: 0; }
</style>
</head>
<body>
  <div class="card">
    <h1>${safeTitle}</h1>
    <p>${safeMsg}</p>
  </div>
</body>
</html>`;
}

/**
 * Start an ephemeral loopback HTTP listener on `http://127.0.0.1:<port>/oauth/callback`
 * (or the port/path specified by a custom loopback `redirectUri`).
 */
export async function startOAuthCallbackListener({
  expectedState,
  redirectUri = null,
  timeoutMs = DEFAULT_CALLBACK_TIMEOUT_MS,
} = {}) {
  let listenHost = '127.0.0.1';
  let listenPort = 0;
  let callbackPath = '/oauth/callback';
  let displayHost = '127.0.0.1';

  if (redirectUri) {
    const parsed = new URL(redirectUri);
    const hostLower = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'http:' || (hostLower !== '127.0.0.1' && hostLower !== 'localhost')) {
      throw new Error('Custom OAuth redirect URI must use http://127.0.0.1');
    }
    displayHost = hostLower;
    listenHost = '127.0.0.1';
    listenPort = parsed.port ? Number(parsed.port) : 0;
    callbackPath = parsed.pathname || '/oauth/callback';
  }

  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });
  codePromise.catch(() => {});

  let closed = false;
  let timer = null;
  const sockets = new Set();

  const srv = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${displayHost}`);
    if (reqUrl.pathname !== callbackPath) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }

    const returnedState = reqUrl.searchParams.get('state') || '';
    const oauthErr = reqUrl.searchParams.get('error');
    const oauthErrDesc = reqUrl.searchParams.get('error_description') || oauthErr;
    const code = reqUrl.searchParams.get('code') || '';

    if (!timingSafeEquals(returnedState, String(expectedState ?? ''))) {
      const body = callbackHtmlPage('Sign-in refused', 'The OAuth state parameter did not match this sign-in attempt.', false);
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
      return;
    }

    if (oauthErr) {
      const body = callbackHtmlPage('Sign-in cancelled', 'The service did not grant access. Return to Switchboard to try again.', false);
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
      close();
      rejectCode(new Error(`OAuth sign-in failed: ${oauthErrDesc}`));
      return;
    }

    if (!code) {
      const body = callbackHtmlPage('Missing code', 'No authorization code was returned in the callback.', false);
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
      return;
    }

    const body = callbackHtmlPage('Signed in to Switchboard', 'You can close this browser tab and return to Switchboard.', true);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
    close();
    resolveCode({ code, state: returnedState });
  });

  srv.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });

  function close() {
    if (closed) return;
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    for (const sock of sockets) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    sockets.clear();
    try { srv.close(); } catch { /* ignore */ }
  }

  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(listenPort, listenHost, () => {
      srv.removeListener('error', reject);
      resolve();
    });
  });

  const addr = srv.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
  const actualRedirectUri = `http://${displayHost}:${actualPort}${callbackPath}`;

  timer = setTimeout(() => {
    close();
    rejectCode(new Error('Timed out waiting for OAuth sign-in in the browser'));
  }, timeoutMs);
  timer.unref?.();

  return {
    port: actualPort,
    redirectUri: actualRedirectUri,
    waitForCode: () => codePromise,
    close,
  };
}

/**
 * Normalize both standard OAuth 2.1 token responses and Slack `oauth.v2.user.access` responses.
 */
export function parseOAuthTokenResponse(payload, status = 200, now = Date.now()) {
  if (!payload || typeof payload !== 'object') {
    throw new Error(`OAuth token endpoint returned an unreadable response (HTTP ${status})`);
  }
  if (payload.ok === false || payload.error) {
    const reason = payload.error_description || payload.error || `HTTP ${status}`;
    const err = new Error(`OAuth token request was rejected (${reason})`);
    err.oauthError = String(payload.error || 'oauth_error');
    throw err;
  }

  const authedUser = payload.authed_user && typeof payload.authed_user === 'object'
    ? payload.authed_user
    : null;

  const accessToken = (typeof payload.access_token === 'string' && payload.access_token.trim())
    || (typeof authedUser?.access_token === 'string' && authedUser.access_token.trim())
    || null;

  if (!accessToken) {
    throw new Error('OAuth token endpoint returned no access_token');
  }

  const refreshToken = (typeof payload.refresh_token === 'string' && payload.refresh_token.trim())
    || (typeof authedUser?.refresh_token === 'string' && authedUser.refresh_token.trim())
    || null;

  const rawExpiresIn = payload.expires_in ?? authedUser?.expires_in ?? null;
  const expiresInSec = rawExpiresIn != null ? Number(rawExpiresIn) : NaN;
  const expiresAt = Number.isFinite(expiresInSec) && expiresInSec > 0
    ? now + Math.round(expiresInSec * 1000)
    : null;

  const rawScope = payload.scope ?? authedUser?.scope ?? '';
  const scopes = normalizeOAuthScopes(rawScope);

  return {
    accessToken,
    refreshToken,
    expiresAt,
    scopes,
    tokenType: typeof payload.token_type === 'string' ? payload.token_type : 'Bearer',
  };
}

/**
 * Exchange an authorization code + PKCE verifier at `tokenEndpoint` (supporting both public
 * `none` clients and confidential `client_secret_post` clients).
 */
export async function exchangeOAuthCode({
  tokenEndpoint,
  code,
  redirectUri,
  clientId,
  clientSecret = null,
  codeVerifier,
  resource = null,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
  now = Date.now(),
} = {}) {
  const params = new URLSearchParams();
  params.set('grant_type', 'authorization_code');
  if (resource) params.set('resource', String(resource));
  params.set('code', String(code));
  params.set('redirect_uri', String(redirectUri));
  params.set('client_id', String(clientId));
  params.set('code_verifier', String(codeVerifier));
  if (typeof clientSecret === 'string' && clientSecret.trim()) {
    params.set('client_secret', clientSecret.trim());
  }

  const res = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: params.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  if (!res.ok && !parsed) {
    throw new Error(`OAuth token exchange failed (HTTP ${res.status})`);
  }
  return parseOAuthTokenResponse(parsed, res.status, now);
}

/**
 * Exchange a `refresh_token` for a fresh `access_token` (supporting `client_secret_post`).
 */
export async function requestTokenRefresh({
  tokenEndpoint,
  refreshToken,
  clientId,
  clientSecret = null,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_DISCOVERY_TIMEOUT_MS,
  now = Date.now(),
} = {}) {
  const params = new URLSearchParams();
  params.set('grant_type', 'refresh_token');
  params.set('refresh_token', String(refreshToken));
  if (typeof clientId === 'string' && clientId.trim()) {
    params.set('client_id', clientId.trim());
  }
  if (typeof clientSecret === 'string' && clientSecret.trim()) {
    params.set('client_secret', clientSecret.trim());
  }

  const res = await fetchImpl(tokenEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: params.toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  if (!res.ok && !parsed) {
    const err = new Error(`OAuth token refresh failed (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return parseOAuthTokenResponse(parsed, res.status, now);
}

/**
 * Save pre-registered OAuth app credentials (`clientId`, `clientSecret`, optional `scopes` and `redirectUri`)
 * for an MCP server in `mcp-hub.json` (encrypted via `core/vault.js`).
 */
export function configureMcpServerOAuth(serverName, {
  clientId = null,
  clientSecret = null,
  scopes = null,
  redirectUri = null,
  serverUrl = null,
} = {}, { hubFile = mcpHubFile() } = {}) {
  const cleanName = String(serverName ?? '').trim();
  if (!cleanName) throw new Error('server name is required');
  const state = loadMcpHubState(hubFile);
  const prev = state.oauth[cleanName] ?? {};
  const nextClientId = clientId !== undefined ? (clientId ? String(clientId).trim() : null) : (prev.clientId ?? null);
  const nextClientSecret = clientSecret !== undefined
    ? (clientSecret ? String(clientSecret).trim() : null)
    : (prev.clientSecret ?? null);
  const credentialsChanged = (clientId !== undefined && nextClientId !== prev.clientId)
    || (clientSecret !== undefined && nextClientSecret !== prev.clientSecret);

  state.oauth[cleanName] = {
    ...prev,
    ...(serverUrl ? { serverUrl: String(serverUrl).trim() } : {}),
    clientId: nextClientId,
    clientSecret: nextClientSecret,
    ...(scopes !== null && scopes !== undefined ? { scopes: normalizeOAuthScopes(scopes) } : {}),
    ...(redirectUri !== undefined ? { redirectUri: redirectUri ? String(redirectUri).trim() : null } : {}),
    // The issuer goes too: it named the server that knew the app before this one.
    ...(credentialsChanged ? { accessToken: null, refreshToken: null, expiresAt: null, issuer: null, needsSignIn: true } : {}),
  };
  saveMcpHubState(state, hubFile);
  return publicMcpOAuthStatus(state.oauth[cleanName]);
}

/**
 * Public, secret-free summary of a server's OAuth state for GUI and CLI status output.
 */
export function publicMcpOAuthStatus(entry, now = Date.now()) {
  if (!entry || typeof entry !== 'object') {
    return {
      configured: false,
      signedIn: false,
      needsSignIn: false,
      hasCustomClient: false,
      hasRefreshToken: false,
      expiresAt: null,
      scopes: [],
      redirectUri: null,
      lastError: null,
    };
  }
  const hasToken = typeof entry.accessToken === 'string' && entry.accessToken.length > 0 && !entry.unreadable;
  const expired = typeof entry.expiresAt === 'number' && entry.expiresAt <= now && !entry.refreshToken;
  const needsSignIn = Boolean(entry.needsSignIn || entry.unreadable || (expired && hasToken));
  const signedIn = hasToken && !needsSignIn;
  return {
    configured: Boolean(hasToken || entry.clientId || entry.needsSignIn),
    signedIn,
    needsSignIn,
    hasCustomClient: Boolean(entry.clientId && entry.clientSecret),
    hasClientId: Boolean(entry.clientId),
    hasRefreshToken: Boolean(entry.refreshToken),
    expiresAt: typeof entry.expiresAt === 'number' ? entry.expiresAt : null,
    scopes: Array.isArray(entry.scopes) ? entry.scopes : [],
    redirectUri: entry.redirectUri ?? null,
    lastError: entry.lastError ?? null,
  };
}

/**
 * Run a full interactive MCP OAuth 2.1 Authorization Code + PKCE S256 sign-in flow:
 * - Discovers endpoints from `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`
 * - Uses pre-registered `clientId` + `clientSecret` (`client_secret_post`) when configured, else DCR (`none`)
 * - Listens on ephemeral `http://127.0.0.1:<port>/oauth/callback`
 * - Encrypts tokens and client credentials at rest in `mcp-hub.json` via `core/vault.js`
 */
export async function signInMcpServer({
  serverName,
  serverUrl,
  clientId = undefined,
  clientSecret = undefined,
  scopes = undefined,
  redirectUri = undefined,
  openBrowser = null,
  hubFile = mcpHubFile(),
  fetchImpl = fetch,
  callbackTimeoutMs = DEFAULT_CALLBACK_TIMEOUT_MS,
  allowHttpLoopback = false,
  nowFn = () => Date.now(),
} = {}) {
  const cleanName = String(serverName ?? '').trim();
  if (!cleanName) throw new Error('server name is required');
  if (!serverUrl) throw new Error(`MCP server "${cleanName}" has no URL to sign in to`);

  if (clientId !== undefined || clientSecret !== undefined || scopes !== undefined || redirectUri !== undefined) {
    configureMcpServerOAuth(cleanName, {
      clientId,
      clientSecret,
      scopes,
      redirectUri,
      serverUrl,
    }, { hubFile });
  }

  const stateBefore = loadMcpHubState(hubFile);
  const metadata = await discoverMcpOAuthMetadata(serverUrl, {
    fetchImpl,
    allowHttpLoopback,
  });
  let existing = stateBefore.oauth[cleanName] ?? {};
  // A service that moved to another sign-in server does not know the app the old one
  // registered, nor its tokens or scopes. An app that was typed in or came with a preset
  // carries no issuer until its first sign-in, so it is never dropped here.
  if (metadata.supportsDcr && existing.issuer && metadata.issuer && existing.issuer !== metadata.issuer
    && clientId === undefined) {
    existing = { redirectUri: existing.redirectUri, ...(scopes !== undefined ? { scopes: existing.scopes } : {}) };
  }
  // Slack registers no apps by itself and takes no `resource`; the services that do
  // register one follow the MCP sign-in rules, which want to be told what it is for.
  const resource = metadata.supportsDcr ? metadata.resource : null;

  const pkce = generatePkceChallenge();
  const listener = await startOAuthCallbackListener({
    expectedState: pkce.state,
    redirectUri: existing.redirectUri || null,
    timeoutMs: callbackTimeoutMs,
  });

  try {
    let activeClientId = existing.clientId || null;
    let activeClientSecret = existing.clientSecret || null;

    if (!activeClientId) {
      if (!metadata.supportsDcr || !metadata.registrationEndpoint) {
        throw new Error(
          `${cleanName} requires pre-approved OAuth app credentials (enter an app ID and secret or import a team preset first).`,
        );
      }
      const dcr = await registerDynamicOAuthClient({
        registrationEndpoint: metadata.registrationEndpoint,
        redirectUri: listener.redirectUri,
        fetchImpl,
      });
      activeClientId = dcr.clientId;
      activeClientSecret = dcr.clientSecret;
    }

    let wantedScopes = normalizeOAuthScopes(existing.scopes);
    if (!wantedScopes.length) wantedScopes = defaultScopesFor(serverUrl);

    const authorizationUrl = buildOAuthAuthorizationUrl({
      authorizationEndpoint: metadata.authorizationEndpoint,
      clientId: activeClientId,
      redirectUri: listener.redirectUri,
      codeChallenge: pkce.codeChallenge,
      state: pkce.state,
      scopes: wantedScopes,
      resource,
    });

    if (typeof openBrowser === 'function') {
      await openBrowser(authorizationUrl);
    }

    const { code } = await listener.waitForCode();
    const exchanged = await exchangeOAuthCode({
      tokenEndpoint: metadata.tokenEndpoint,
      code,
      redirectUri: listener.redirectUri,
      clientId: activeClientId,
      clientSecret: activeClientSecret,
      codeVerifier: pkce.codeVerifier,
      resource,
      fetchImpl,
      now: nowFn(),
    });

    const latest = loadMcpHubState(hubFile);
    latest.oauth[cleanName] = {
      ...(latest.oauth[cleanName] ?? {}),
      serverUrl,
      issuer: metadata.issuer,
      authorizationEndpoint: metadata.authorizationEndpoint,
      tokenEndpoint: metadata.tokenEndpoint,
      clientId: activeClientId,
      clientSecret: activeClientSecret,
      accessToken: exchanged.accessToken,
      refreshToken: exchanged.refreshToken ?? existing.refreshToken ?? null,
      expiresAt: exchanged.expiresAt,
      scopes: exchanged.scopes.length ? exchanged.scopes : wantedScopes,
      redirectUri: existing.redirectUri || null,
      needsSignIn: false,
      lastError: null,
      updatedAt: nowFn(),
    };
    if (!latest.policies[cleanName]) {
      latest.policies[cleanName] = normalizeServerHubPolicy({ enabled: true });
    }
    saveMcpHubState(latest, hubFile);

    return {
      ok: true,
      serverName: cleanName,
      authorizationUrl,
      status: publicMcpOAuthStatus(latest.oauth[cleanName], nowFn()),
    };
  } finally {
    listener.close();
  }
}

const refreshLocks = new Map(); // `${hubFile}:${serverName}` -> Promise

/**
 * Silently refresh an expiring or rejected OAuth token via `grant_type=refresh_token`.
 * Coalesces concurrent refreshes per server so rotating refresh tokens are never spent twice.
 */
export async function refreshMcpServerToken(serverName, {
  serverUrl = null,
  hubFile = mcpHubFile(),
  fetchImpl = fetch,
  allowHttpLoopback = false,
  nowFn = () => Date.now(),
} = {}) {
  const lockKey = `${hubFile}:${serverName}`;
  if (refreshLocks.has(lockKey)) {
    return refreshLocks.get(lockKey);
  }

  const job = (async () => {
    const state = loadMcpHubState(hubFile);
    const entry = state.oauth[serverName];
    if (!entry) return null;

    if (!entry.refreshToken || entry.unreadable) {
      return null;
    }

    let tokenEndpoint = entry.tokenEndpoint || null;
    if (!tokenEndpoint && (serverUrl || entry.serverUrl)) {
      try {
        const meta = await discoverMcpOAuthMetadata(serverUrl || entry.serverUrl, {
          fetchImpl,
          allowHttpLoopback,
        });
        tokenEndpoint = meta.tokenEndpoint;
      } catch {
        tokenEndpoint = null;
      }
    }
    if (!tokenEndpoint) return null;

    try {
      const refreshed = await requestTokenRefresh({
        tokenEndpoint,
        refreshToken: entry.refreshToken,
        clientId: entry.clientId,
        clientSecret: entry.clientSecret,
        fetchImpl,
        now: nowFn(),
      });
      const latest = loadMcpHubState(hubFile);
      const cur = latest.oauth[serverName] ?? entry;
      latest.oauth[serverName] = {
        ...cur,
        tokenEndpoint,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? cur.refreshToken,
        expiresAt: refreshed.expiresAt,
        ...(refreshed.scopes.length ? { scopes: refreshed.scopes } : {}),
        needsSignIn: false,
        lastError: null,
        updatedAt: nowFn(),
      };
      saveMcpHubState(latest, hubFile);
      return latest.oauth[serverName].accessToken;
    } catch (err) {
      const latest = loadMcpHubState(hubFile);
      const cur = latest.oauth[serverName] ?? entry;
      latest.oauth[serverName] = {
        ...cur,
        accessToken: null,
        needsSignIn: true,
        lastError: String(err?.message || err),
        updatedAt: nowFn(),
      };
      saveMcpHubState(latest, hubFile);
      return null;
    }
  })();

  refreshLocks.set(lockKey, job);
  try {
    return await job;
  } finally {
    if (refreshLocks.get(lockKey) === job) {
      refreshLocks.delete(lockKey);
    }
  }
}

/**
 * Return a valid OAuth access token for `server`, silently refreshing beforehand when
 * within 60 seconds of expiry or when `forceRefresh` is requested.
 */
export async function getValidMcpAccessToken(server, {
  hubFile = mcpHubFile(),
  fetchImpl = fetch,
  allowHttpLoopback = false,
  forceRefresh = false,
  nowFn = () => Date.now(),
} = {}) {
  const name = typeof server === 'string' ? server : server?.name;
  const serverUrl = typeof server === 'object' ? server?.url : null;
  if (!name) return null;

  const state = loadMcpHubState(hubFile);
  const entry = state.oauth[name];
  if (!entry || entry.unreadable) return null;

  const now = nowFn();
  const expiringSoon = typeof entry.expiresAt === 'number' && (now + TOKEN_EXPIRY_SKEW_MS) >= entry.expiresAt;

  if (forceRefresh || expiringSoon || (!entry.accessToken && entry.refreshToken)) {
    if (entry.refreshToken) {
      const refreshed = await refreshMcpServerToken(name, {
        serverUrl,
        hubFile,
        fetchImpl,
        allowHttpLoopback,
        nowFn,
      });
      if (refreshed) return refreshed;
      if (forceRefresh) return null;
    } else if (forceRefresh) {
      return null;
    }
  }

  return typeof entry.accessToken === 'string' && entry.accessToken ? entry.accessToken : null;
}

/**
 * Mark an OAuth server as `needsSignIn: true` only when an upstream call rejected the token
 * (HTTP 401/403) and no working refresh token could recover it.
 */
export function markMcpServerNeedsSignIn(server, reason = 'Token rejected', {
  hubFile = mcpHubFile(),
  nowFn = () => Date.now(),
} = {}) {
  const name = typeof server === 'string' ? server : server?.name;
  if (!name) return;
  const state = loadMcpHubState(hubFile);
  const existing = state.oauth[name];
  if (!existing) return;

  state.oauth[name] = {
    ...existing,
    ...(typeof server === 'object' && server?.url ? { serverUrl: server.url } : {}),
    accessToken: null,
    needsSignIn: true,
    lastError: String(reason ?? 'Needs sign-in'),
    updatedAt: nowFn(),
  };
  saveMcpHubState(state, hubFile);
}

/**
 * Export a server's configuration (`name`, `label`, `url`, `scopes`, exposure/worker defaults,
 * and custom OAuth `clientId` + `clientSecret`, NEVER personal `accessToken`/`refreshToken`)
 * as a compact shareable JSON preset string.
 */
export function exportMcpServerPreset(serverName, {
  serversFile = mcpFile(),
  hubFile = mcpHubFile(),
} = {}) {
  const cleanName = String(serverName ?? '').trim();
  const reg = loadServers(serversFile);
  const known = [...(reg.servers ?? []), ...FEATURED, ...catalogServers()];
  const server = known.find((s) => s.name === cleanName);
  const hubState = loadMcpHubState(hubFile);
  const oauth = hubState.oauth[cleanName] ?? {};
  const url = server?.url || oauth.serverUrl;

  if (!url || !isValidHttpUrl(url)) {
    throw new Error(`MCP server "${cleanName}" does not have an https URL to export as a preset`);
  }

  const policy = getServerHubPolicy(hubState, server ?? cleanName);
  const scopes = normalizeOAuthScopes(oauth.scopes);

  const preset = {
    format: MCP_PRESET_FORMAT,
    version: MCP_PRESET_VERSION,
    name: cleanName,
    label: server?.label || server?.title || cleanName,
    url,
    ...(scopes.length ? { scopes } : {}),
    exposure: policy.exposure,
    workerMode: policy.workerMode,
    ...(policy.workerAllowedTools.length ? { workerAllowedTools: policy.workerAllowedTools } : {}),
    ...(policy.disabledTools.length ? { disabledTools: policy.disabledTools } : {}),
    ...(oauth.clientId && oauth.clientSecret
      ? {
        oauth: {
          clientId: oauth.clientId,
          clientSecret: oauth.clientSecret,
          ...(oauth.redirectUri ? { redirectUri: oauth.redirectUri } : {}),
        },
      }
      : {}),
  };

  return {
    preset,
    json: JSON.stringify(preset),
  };
}

/**
 * Import a shareable team MCP server preset (compact JSON string, base64url string, or object),
 * storing custom OAuth app credentials encrypted in Vault without any personal tokens.
 */
export function importMcpServerPreset(presetInput, {
  serversFile = mcpFile(),
  hubFile = mcpHubFile(),
} = {}) {
  let raw = presetInput;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('Preset string is empty');
    try {
      raw = JSON.parse(trimmed);
    } catch {
      try {
        const decoded = Buffer.from(trimmed.replace(/^sb-mcp-preset:/i, ''), 'base64url').toString('utf8');
        raw = JSON.parse(decoded);
      } catch {
        throw new Error('Preset is not valid JSON');
      }
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Preset must be a JSON object');
  }
  if (raw.format && raw.format !== MCP_PRESET_FORMAT) {
    throw new Error(`Unsupported preset format "${raw.format}"`);
  }

  const name = String(raw.name ?? '').trim();
  const url = String(raw.url ?? '').trim();
  if (!isValidServerName(name)) {
    throw new Error(`Invalid preset server name "${name}"`);
  }
  if (!isValidHttpUrl(url)) {
    throw new Error(`Invalid preset server URL "${url}"`);
  }

  // Never trust personal tokens even if someone hand-crafted a JSON snippet with them.
  const reg = loadServers(serversFile);
  const label = typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : name;
  const idx = reg.servers.findIndex((s) => s.name === name);
  const serverEntry = { name, url, label };
  if (idx >= 0) {
    reg.servers[idx] = { ...reg.servers[idx], ...serverEntry };
  } else {
    reg.servers.push(serverEntry);
  }
  saveServers(reg, serversFile);

  const hubState = loadMcpHubState(hubFile);
  const prevPolicy = getServerHubPolicy(hubState, serverEntry);
  hubState.policies[name] = normalizeServerHubPolicy({
    ...prevPolicy,
    enabled: true,
    ...(raw.exposure ? { exposure: raw.exposure } : {}),
    ...(raw.workerMode ? { workerMode: raw.workerMode } : {}),
    ...(Array.isArray(raw.workerAllowedTools) ? { workerAllowedTools: raw.workerAllowedTools } : {}),
    ...(Array.isArray(raw.disabledTools) ? { disabledTools: raw.disabledTools } : {}),
  }, serverEntry);

  const prevOAuth = hubState.oauth[name] ?? {};
  const incomingOAuth = raw.oauth && typeof raw.oauth === 'object' ? raw.oauth : {};
  const clientId = typeof (incomingOAuth.clientId ?? raw.clientId) === 'string'
    ? String(incomingOAuth.clientId ?? raw.clientId).trim()
    : null;
  const clientSecret = typeof (incomingOAuth.clientSecret ?? raw.clientSecret) === 'string'
    ? String(incomingOAuth.clientSecret ?? raw.clientSecret).trim()
    : null;
  const redirectUri = typeof (incomingOAuth.redirectUri ?? raw.redirectUri) === 'string'
    ? String(incomingOAuth.redirectUri ?? raw.redirectUri).trim()
    : null;
  const scopes = normalizeOAuthScopes(raw.scopes ?? incomingOAuth.scopes);

  const keepExistingTokens = Boolean(
    prevOAuth.accessToken
    && (!clientId || prevOAuth.clientId === clientId),
  );

  hubState.oauth[name] = {
    ...prevOAuth,
    serverUrl: url,
    ...(clientId ? { clientId } : {}),
    ...(clientId && clientId !== prevOAuth.clientId ? { issuer: null } : {}),
    ...(clientSecret ? { clientSecret } : {}),
    ...(redirectUri ? { redirectUri } : {}),
    ...(scopes.length ? { scopes } : {}),
    accessToken: keepExistingTokens ? prevOAuth.accessToken : null,
    refreshToken: keepExistingTokens ? prevOAuth.refreshToken : null,
    expiresAt: keepExistingTokens ? prevOAuth.expiresAt : null,
    needsSignIn: !keepExistingTokens,
    lastError: null,
  };
  saveMcpHubState(hubState, hubFile);

  return {
    ok: true,
    name,
    label,
    url,
    policy: hubState.policies[name],
    oauth: publicMcpOAuthStatus(hubState.oauth[name]),
  };
}

// ---- Slack Companion Tools (`slack_read_canvas_comments`, `slack_download_file`, `slack_update_message`, `slack_delete_message`) ----

/**
 * Derive Slack's synthetic canvas comment conversation (`F...` -> `C...`), also accepting
 * full Slack canvas URLs (`https://.../docs/T.../F...` or `/canvas/F...`).
 */
export function deriveSlackCanvasCommentChannel(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('canvas_id is required');

  const urlMatch = /\/(?:docs\/[A-Z0-9]+\/|canvas\/|files\/[A-Z0-9]+\/)(F[A-Z0-9]{6,})/i.exec(raw);
  const token = urlMatch ? urlMatch[1].toUpperCase() : raw.toUpperCase();

  if (/^F[A-Z0-9]{6,}$/.test(token)) {
    return { canvasId: token, channelId: `C${token.slice(1)}` };
  }
  if (/^C[A-Z0-9]{6,}$/.test(token)) {
    return { canvasId: `F${token.slice(1)}`, channelId: token };
  }
  throw new Error(`Invalid Slack canvas ID "${raw}" (expected an F... canvas ID or Slack canvas link)`);
}

function isGenuineSlackHost(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    return host === 'slack.com'
      || host.endsWith('.slack.com')
      || host === 'slack-files.com'
      || host.endsWith('.slack-files.com');
  } catch {
    return false;
  }
}

export function isAllowedSlackFileHost(urlStr, { allowHttpLoopback = false } = {}) {
  try {
    const u = new URL(urlStr);
    const host = u.hostname.toLowerCase();
    if (allowHttpLoopback && u.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
      return true;
    }
    return isGenuineSlackHost(urlStr);
  } catch {
    return false;
  }
}

export const SLACK_COMPANION_TOOLS = Object.freeze([
  {
    name: 'slack_read_canvas_comments',
    description: 'Read comment threads on a Slack canvas (derives the synthetic F... to C... comment conversation and reads conversations.history + conversations.replies).',
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        canvas_id: {
          type: 'string',
          description: 'Slack canvas ID starting with F (or a Slack canvas link containing F...).',
        },
        limit: {
          type: 'integer',
          description: 'Maximum comment threads to retrieve (default 50).',
        },
      },
      required: ['canvas_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'slack_download_file',
    description: 'Stream a Slack private file attachment (screenshot, PDF, or video) to a local temp file on the caller machine and return its local path.',
    annotations: { readOnlyHint: true, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        file_id: {
          type: 'string',
          description: 'Slack file ID starting with F (provide file_id or url).',
        },
        url: {
          type: 'string',
          description: 'Slack url_private_download or url_private address.',
        },
        filename: {
          type: 'string',
          description: 'Optional local filename override.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'slack_update_message',
    description: 'Edit an existing Slack message sent by the signed-in user (calls Slack chat.update).',
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        channel_id: {
          type: 'string',
          description: 'Slack channel or conversation ID (for example C0123456789).',
        },
        message_ts: {
          type: 'string',
          description: 'Timestamp (ts) of the message to edit (for example 1735580000.123456).',
        },
        message: {
          type: 'string',
          description: 'Updated Slack mrkdwn message text (or pass text).',
        },
        text: {
          type: 'string',
          description: 'Alias for message: updated Slack mrkdwn message text.',
        },
      },
      required: ['channel_id', 'message_ts'],
      additionalProperties: false,
    },
  },
  {
    name: 'slack_delete_message',
    description: 'Delete a Slack message sent by the signed-in user (calls Slack chat.delete).',
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        channel_id: {
          type: 'string',
          description: 'Slack channel or conversation ID (for example C0123456789).',
        },
        message_ts: {
          type: 'string',
          description: 'Timestamp (ts) of the message to delete (for example 1735580000.123456).',
        },
      },
      required: ['channel_id', 'message_ts'],
      additionalProperties: false,
    },
  },
]);

const SLACK_COMPANION_TOOL_NAMES = new Set(SLACK_COMPANION_TOOLS.map((t) => t.name));

/**
 * Build the Slack companion tool provider powered by Switchboard's stored `xoxp` OAuth token.
 */
export function createSlackCompanionProvider({
  hubFile = mcpHubFile(),
  fetchImpl = fetch,
  slackApiBase = SLACK_API_BASE,
  allowHttpLoopback = false,
  nowFn = () => Date.now(),
} = {}) {
  async function slackApiGet(methodName, queryParams, token) {
    const base = slackApiBase.replace(/\/+$/, '');
    const url = new URL(`${base}/${methodName}`);
    for (const [k, v] of Object.entries(queryParams ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const res = await fetchImpl(url.href, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
    const json = await res.json();
    return json;
  }

  async function slackApiPost(methodName, bodyParams, token) {
    const base = slackApiBase.replace(/\/+$/, '');
    const url = `${base}/${methodName}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
      },
      body: JSON.stringify(bodyParams ?? {}),
      signal: AbortSignal.timeout(20_000),
    });
    return res.json();
  }

  async function openAuthenticatedSlackFileStream(downloadUrl, token) {
    let currentUrl = downloadUrl;
    let sendAuth = true;

    for (let hop = 0; hop < 5; hop += 1) {
      const headers = sendAuth ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetchImpl(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      });

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers?.get?.('location');
        if (!loc) throw new Error('Slack file redirect carried no Location header');
        const nextParsed = new URL(loc, currentUrl);
        const nextHost = nextParsed.hostname.toLowerCase();
        const loopbackAllowed = allowHttpLoopback
          && nextParsed.protocol === 'http:'
          && (nextHost === '127.0.0.1' || nextHost === 'localhost');
        if (!loopbackAllowed) {
          if (nextParsed.protocol !== 'https:') {
            throw new Error('Refused non-HTTPS redirect while downloading Slack file');
          }
          if (
            nextHost === 'localhost'
            || nextHost === '::1'
            || nextHost === '[::1]'
            || /^127\./.test(nextHost)
            || /^169\.254\./.test(nextHost)
            || /^10\./.test(nextHost)
            || /^192\.168\./.test(nextHost)
            || /^172\.(1[6-9]|2\d|3[01])\./.test(nextHost)
          ) {
            throw new Error('Refused redirect to a private or local address while downloading Slack file');
          }
        }
        const nextUrl = nextParsed.href;
        // Keep Authorization only across Slack domains (or identical origin); pre-signed CDN/S3 redirects must not receive Bearer header.
        const sameOrigin = nextParsed.origin === new URL(downloadUrl).origin;
        sendAuth = isGenuineSlackHost(nextUrl) || sameOrigin;
        currentUrl = nextUrl;
        continue;
      }

      if (!res.ok) {
        throw new Error(`Slack file download failed (HTTP ${res.status})`);
      }
      const ct = String(res.headers?.get?.('content-type') ?? 'application/octet-stream');
      if (ct.includes('text/html')) {
        throw new Error('Slack returned an HTML sign-in page instead of file bytes (check files:read permission)');
      }
      const lenHeader = res.headers?.get?.('content-length');
      const contentLength = lenHeader && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;
      const bodyStream = res.body
        ? (typeof res.body.pipe === 'function' ? res.body : Readable.fromWeb(res.body))
        : Readable.from([Buffer.from(await res.arrayBuffer())]);

      return {
        stream: bodyStream,
        mimeType: ct,
        contentLength,
      };
    }
    throw new Error('Too many redirects while downloading Slack file');
  }

  return {
    matches(server) {
      return sameEndpoint(server?.url, SLACK_MCP_URL) || server?.slackCompanion === true;
    },
    tools() {
      return [...SLACK_COMPANION_TOOLS];
    },
    canHandleTool(toolName) {
      return SLACK_COMPANION_TOOL_NAMES.has(toolName);
    },
    async callTool({ server, toolName, args, keyId, fileStore }) {
      let token = await getValidMcpAccessToken(server, {
        hubFile,
        fetchImpl,
        allowHttpLoopback,
        nowFn,
      });
      if (!token) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Slack MCP is not signed in inside Switchboard yet. Sign in to Slack in Switchboard first.' }],
        };
      }

      const isSlackAuthFailure = (errCode) => (
        errCode === 'invalid_auth' || errCode === 'token_revoked' || errCode === 'token_expired'
      );

      async function slackApiGetWithRefresh(methodName, queryParams) {
        let resp = await slackApiGet(methodName, queryParams, token);
        if (!resp?.ok && isSlackAuthFailure(resp?.error)) {
          const refreshed = await getValidMcpAccessToken(server, {
            hubFile,
            fetchImpl,
            allowHttpLoopback,
            forceRefresh: true,
            nowFn,
          });
          if (refreshed && refreshed !== token) {
            token = refreshed;
            resp = await slackApiGet(methodName, queryParams, token);
          }
          if (!resp?.ok && isSlackAuthFailure(resp?.error)) {
            markMcpServerNeedsSignIn(server, `Slack API refused token (${resp.error})`, { hubFile, nowFn });
          }
        }
        return resp;
      }

      async function slackApiPostWithRefresh(methodName, bodyParams) {
        let resp = await slackApiPost(methodName, bodyParams, token);
        if (!resp?.ok && isSlackAuthFailure(resp?.error)) {
          const refreshed = await getValidMcpAccessToken(server, {
            hubFile,
            fetchImpl,
            allowHttpLoopback,
            forceRefresh: true,
            nowFn,
          });
          if (refreshed && refreshed !== token) {
            token = refreshed;
            resp = await slackApiPost(methodName, bodyParams, token);
          }
          if (!resp?.ok && isSlackAuthFailure(resp?.error)) {
            markMcpServerNeedsSignIn(server, `Slack API refused token (${resp.error})`, { hubFile, nowFn });
          }
        }
        return resp;
      }

      if (toolName === 'slack_read_canvas_comments') {
        const { canvasId, channelId } = deriveSlackCanvasCommentChannel(args?.canvas_id);
        const limit = Math.max(1, Math.min(100, Number(args?.limit) || 50));
        const history = await slackApiGetWithRefresh('conversations.history', { channel: channelId, limit });

        if (!history?.ok) {
          if (history?.error === 'channel_not_found') {
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({
                  canvasId,
                  commentChannelId: channelId,
                  threadCount: 0,
                  threads: [],
                }, null, 2),
              }],
            };
          }
          return {
            isError: true,
            content: [{ type: 'text', text: `Slack conversations.history failed for ${channelId}: ${history?.error || 'unknown_error'}` }],
          };
        }

        const topMessages = Array.isArray(history.messages) ? history.messages : [];
        const threads = [];

        for (const msg of topMessages) {
          const threadTs = msg.thread_ts || msg.ts;
          if (Number(msg.reply_count) > 0 && threadTs) {
            const replies = await slackApiGetWithRefresh('conversations.replies', { channel: channelId, ts: threadTs, limit: 100 });
            const list = replies?.ok && Array.isArray(replies.messages) ? replies.messages : [msg];
            threads.push({
              threadTs,
              replyCount: Math.max(0, list.length - 1),
              messages: list.map((m) => ({
                ts: m.ts,
                user: m.user || m.username || null,
                text: m.text || '',
              })),
            });
          } else {
            threads.push({
              threadTs: msg.ts,
              replyCount: 0,
              messages: [{
                ts: msg.ts,
                user: msg.user || msg.username || null,
                text: msg.text || '',
              }],
            });
          }
        }

        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              canvasId,
              commentChannelId: channelId,
              threadCount: threads.length,
              threads,
            }, null, 2),
          }],
        };
      }

      if (toolName === 'slack_download_file') {
        const rawFileId = typeof args?.file_id === 'string' ? args.file_id.trim() : '';
        const rawUrl = typeof args?.url === 'string' ? args.url.trim() : '';
        if (!rawFileId && !rawUrl) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'slack_download_file requires either "file_id" (F...) or "url".' }],
          };
        }

        let downloadUrl = rawUrl;
        let fileName = typeof args?.filename === 'string' && args.filename.trim() ? args.filename.trim() : '';
        let mimeType = 'application/octet-stream';
        let sizeBytes = null;

        if (rawFileId) {
          const info = await slackApiGetWithRefresh('files.info', { file: rawFileId });
          if (!info?.ok || !info.file) {
            return {
              isError: true,
              content: [{ type: 'text', text: `Slack files.info failed for ${rawFileId}: ${info?.error || 'unknown_error'}` }],
            };
          }
          downloadUrl = info.file.url_private_download || info.file.url_private || '';
          if (!fileName) fileName = info.file.name || `${rawFileId}.bin`;
          mimeType = info.file.mimetype || 'application/octet-stream';
          sizeBytes = info.file.size ?? null;
        }

        if (!downloadUrl || !isAllowedSlackFileHost(downloadUrl, { allowHttpLoopback })) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'Refused download URL: must be an https://*.slack.com or https://*.slack-files.com private file address.' }],
          };
        }
        if (!fileName) {
          try {
            fileName = decodeURIComponent(new URL(downloadUrl).pathname.split('/').pop() || '') || 'slack-attachment.bin';
          } catch {
            fileName = 'slack-attachment.bin';
          }
        }

        const registered = fileStore.registerStream({
          fileName,
          mimeType,
          keyId: keyId || null,
          oneTime: true,
          openStream: () => openAuthenticatedSlackFileStream(downloadUrl, token),
        });

        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              ...(rawFileId ? { fileId: rawFileId } : {}),
              fileName: registered.fileName,
              mimeType: registered.mimeType,
              ...(sizeBytes != null ? { sizeBytes } : {}),
              streamUrl: registered.url,
              localPath: `{{SWITCHBOARD_FILE:${registered.fileId}}}`,
            }, null, 2),
          }],
          _switchboardFiles: [registered],
        };
      }

      if (toolName === 'slack_update_message') {
        const channelId = String(args?.channel_id ?? args?.channel ?? '').trim();
        const messageTs = String(args?.message_ts ?? args?.ts ?? '').trim();
        const nextText = typeof args?.message === 'string' && args.message.length > 0
          ? args.message
          : (typeof args?.text === 'string' ? args.text : '');
        if (!channelId || !messageTs || !nextText.trim()) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'slack_update_message requires "channel_id", "message_ts", and non-empty "message" (or "text").' }],
          };
        }
        const updated = await slackApiPostWithRefresh('chat.update', {
          channel: channelId,
          ts: messageTs,
          text: nextText,
        });
        if (!updated?.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Slack chat.update failed for ${channelId} (${messageTs}): ${updated?.error || 'unknown_error'}` }],
          };
        }
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              channelId: updated.channel || channelId,
              messageTs: updated.ts || messageTs,
              text: updated.text ?? nextText,
            }, null, 2),
          }],
        };
      }

      if (toolName === 'slack_delete_message') {
        const channelId = String(args?.channel_id ?? args?.channel ?? '').trim();
        const messageTs = String(args?.message_ts ?? args?.ts ?? '').trim();
        if (!channelId || !messageTs) {
          return {
            isError: true,
            content: [{ type: 'text', text: 'slack_delete_message requires both "channel_id" and "message_ts".' }],
          };
        }
        const deleted = await slackApiPostWithRefresh('chat.delete', {
          channel: channelId,
          ts: messageTs,
        });
        if (!deleted?.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Slack chat.delete failed for ${channelId} (${messageTs}): ${deleted?.error || 'unknown_error'}` }],
          };
        }
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              channelId: deleted.channel || channelId,
              deletedTs: deleted.ts || messageTs,
            }, null, 2),
          }],
        };
      }

      throw new Error(`Unsupported Slack companion tool "${toolName}"`);
    },
  };
}
