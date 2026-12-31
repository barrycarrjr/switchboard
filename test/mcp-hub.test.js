import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { tempDir } from '../test-support/tempdir.js';
import { createGatewayKey } from '../core/gateway-keys.js';
import { createGatewayServer } from '../core/gateway.js';
import {
  BUILTIN_HUB_TOOLS,
  TOOL_CALL_NAME,
  TOOL_SEARCH_NAME,
  classifyMcpCaller,
  createMcpFileStore,
  createMcpHub,
  createStdioPool,
  isReadOnlyTool,
  isSwitchboardSelfServer,
  loadMcpHubState,
  saveMcpHubState,
  updateServerHubPolicy,
} from '../core/mcp-hub.js';
import {
  createMcpForwarder,
  detectBotIsolation,
  parseLinuxDefaultGateway,
} from '../bin/switchboard-mcp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FORWARDER_BIN = path.join(ROOT, 'bin', 'switchboard-mcp.mjs');

process.env.APPDATA = tempDir('sb-mcp-hub-');

function writeFakeStdioMcpServer(dir, { toolCount = 3, spawnLogFile = null } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const scriptPath = path.join(dir, 'fake-stdio-mcp.mjs');
  const code = `
import fs from 'node:fs';
if (${JSON.stringify(spawnLogFile)}) {
  fs.appendFileSync(${JSON.stringify(spawnLogFile)}, String(process.pid) + '\\n', 'utf8');
}
const tools = [];
for (let i = 1; i <= ${Number(toolCount)}; i += 1) {
  tools.push({
    name: i === 1 ? 'get_item' : (i === 2 ? 'delete_item' : 'tool_' + i),
    description: i === 1 ? 'Read item details safely' : (i === 2 ? 'Delete an item permanently' : 'Action number ' + i),
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
    },
  });
}
tools.push({
  name: 'read_with_extremely_long_enterprise_identifier_exceeding_sixty_four_chars',
  description: 'Read a deeply nested record',
  inputSchema: { type: 'object', properties: { key: { type: 'string' } } },
});

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake-stdio', version: '1.0.0' },
        },
      }) + '\\n');
      continue;
    }
    if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools },
      }) + '\\n');
      continue;
    }
    if (msg.method === 'tools/call') {
      const args = msg.params?.arguments || {};
      if (args.crash === true) {
        process.exit(1);
      }
      if (args.hang === true) {
        // Never reply so timeout handling is exercised.
        continue;
      }
      if (args.delayMs) {
        setTimeout(() => {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, tool: msg.params.name, args }) }],
            },
          }) + '\\n');
        }, Number(args.delayMs));
        continue;
      }
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ pid: process.pid, tool: msg.params.name, args }) }],
        },
      }) + '\\n');
    }
  }
});
`;
  fs.writeFileSync(scriptPath, code, 'utf8');
  return scriptPath;
}

test('warm stdio pool starts lazily, shares one process across concurrent calls, respawns after crash or timeout, and shuts down when idle', async () => {
  const dir = tempDir('sb-mcp-hub-');
  const spawnLog = path.join(dir, 'spawns.log');
  const script = writeFakeStdioMcpServer(dir, { toolCount: 2, spawnLogFile: spawnLog });
  const server = { name: 'local-demo', command: process.execPath, args: [script] };

  const pool = createStdioPool({
    callTimeoutMs: 5000,
    idleTimeoutMs: 220,
  });

  try {
    // 1. Lazy start: nothing spawned before first request.
    assert.equal(fs.existsSync(spawnLog), false);
    assert.deepEqual(pool.stats(), []);

    // 2. Concurrent cold-start calls share a single child process and serialize cleanly.
    const concurrent = await Promise.all([
      pool.request(server, 'tools/call', { name: 'get_item', arguments: { id: 'a', delayMs: 25 } }),
      pool.request(server, 'tools/call', { name: 'get_item', arguments: { id: 'b', delayMs: 15 } }),
      pool.request(server, 'tools/call', { name: 'get_item', arguments: { id: 'c' } }),
      pool.request(server, 'tools/list', {}),
    ]);
    const pids = concurrent
      .slice(0, 3)
      .map((r) => JSON.parse(r.content[0].text).pid);
    assert.equal(new Set(pids).size, 1, 'all concurrent calls shared one warm process');
    const recordedSpawns1 = fs.readFileSync(spawnLog, 'utf8').trim().split(/\r?\n/);
    assert.equal(recordedSpawns1.length, 1);
    assert.equal(pool.stats().length, 1);

    // 3. Crash recovery: process exiting mid-call rejects that call, and the next call spawns a fresh PID.
    await assert.rejects(
      () => pool.request(server, 'tools/call', { name: 'get_item', arguments: { crash: true } }),
      /exited/,
    );
    const afterCrash = await pool.request(server, 'tools/call', { name: 'get_item', arguments: { id: 'recovered' } });
    const recoveredPayload = JSON.parse(afterCrash.content[0].text);
    assert.notEqual(recoveredPayload.pid, pids[0], 'respawned a fresh process after crash');
    assert.equal(recoveredPayload.args.id, 'recovered');

    // 4. Timeout recovery: a wedged call times out and evicts the hung child so subsequent calls succeed.
    await assert.rejects(
      () => pool.request(server, 'tools/call', { name: 'get_item', arguments: { hang: true } }, { timeoutMs: 120 }),
      /timed out/,
    );
    const afterTimeout = await pool.request(server, 'tools/call', { name: 'get_item', arguments: { id: 'after-timeout' } });
    const afterTimeoutPayload = JSON.parse(afterTimeout.content[0].text);
    assert.notEqual(afterTimeoutPayload.pid, recoveredPayload.pid);

    // 5. Idle shutdown: after idleTimeoutMs with no requests, the warm child shuts down cleanly.
    await new Promise((r) => setTimeout(r, 320));
    assert.deepEqual(pool.stats(), []);
  } finally {
    await pool.closeAll();
  }
});

test('read-only tool classifier allows read/search/info tools and blocks write, send, delete, and private-DM tools', () => {
  const allowed = [
    { name: 'getJiraIssue' },
    { name: 'searchJiraIssuesUsingJql' },
    { name: 'listJiraIssueComments' },
    { name: 'getConfluenceContent' },
    { name: 'atlassianUserInfo' },
    { name: 'executeRead' },
    { name: 'discover' },
    { name: 'slack_read_channel' },
    { name: 'slack_read_thread' },
    { name: 'slack_read_canvas' },
    { name: 'slack_read_canvas_comments' },
    { name: 'slack_download_file' },
    { name: 'slack_search_public' },
    { name: 'custom_op', annotations: { readOnlyHint: true } },
  ];
  for (const t of allowed) {
    assert.equal(isReadOnlyTool(t), true, `expected ${t.name} to be read-only`);
  }

  const blocked = [
    { name: 'createJiraIssue' },
    { name: 'editJiraIssue' },
    { name: 'transitionJiraIssue' },
    { name: 'addOrEditJiraIssueComment' },
    { name: 'executeWrite' },
    { name: 'executeDestructive' },
    { name: 'slack_send_message' },
    { name: 'slack_send_message_draft' },
    { name: 'slack_create_canvas' },
    { name: 'slack_schedule_message' },
    { name: 'slack_read_dm' },
    { name: 'slack_list_dms' },
    { name: 'read_direct_messages' },
    { name: 'read_private_message' },
    { name: 'slack_read_im', annotations: { readOnlyHint: true } },
    { name: 'dangerous_read', annotations: { readOnlyHint: true, destructiveHint: true } },
    { name: 'ambiguous_action' },
  ];
  for (const t of blocked) {
    assert.equal(isReadOnlyTool(t), false, `expected ${t.name} to be blocked in read-only mode`);
  }

  // Self-forwarder detection prevents recursive hub loops.
  assert.equal(isSwitchboardSelfServer({ name: 'switchboard', command: 'node' }), true);
  assert.equal(isSwitchboardSelfServer({ name: 'custom', command: 'node', args: ['/home/u/.local/bin/switchboard-mcp.mjs'] }), true);
  assert.equal(isSwitchboardSelfServer({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp' }), false);
});

test('token-bloat protection pins small servers in tools/list, keeps >30-tool packs behind search/call, and discovers newly toggled servers live', async () => {
  const dir = tempDir('sb-mcp-hub-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const smallScript = writeFakeStdioMcpServer(path.join(dir, 'small'), { toolCount: 2 });
  const heavyScript = writeFakeStdioMcpServer(path.join(dir, 'heavy'), { toolCount: 35 });
  const lateScript = writeFakeStdioMcpServer(path.join(dir, 'late'), { toolCount: 2 });

  let servers = [
    { name: 'small-pack', label: 'Small Pack', command: process.execPath, args: [smallScript] },
    { name: 'heavy-pack', label: 'Heavy Pack', command: process.execPath, args: [heavyScript] },
    { name: 'late-pack', label: 'Late Pack', command: process.execPath, args: [lateScript] },
  ];

  // Start with late-pack turned off for owner sessions.
  updateServerHubPolicy('late-pack', { enabled: false }, { file: hubFile });

  const hub = createMcpHub({
    getServers: () => servers,
    getHubState: () => loadMcpHubState(hubFile),
    saveHubState: (st) => saveMcpHubState(st, hubFile),
  });

  try {
    const listed = await hub.listTools({ callerKind: 'owner' });
    const names = listed.tools.map((t) => t.name);

    // Built-in search + call are always present (~300 tokens total).
    assert.ok(names.includes(TOOL_SEARCH_NAME));
    assert.ok(names.includes(TOOL_CALL_NAME));
    assert.ok(JSON.stringify(BUILTIN_HUB_TOOLS).length < 1500, 'meta-tool schemas stay compact');

    // Small pack (3 tools <= 30) is exposed directly as <server>__<tool>, with >64-char names shortened <= 64.
    assert.ok(names.includes('small-pack__get_item'));
    assert.ok(names.includes('small-pack__delete_item'));
    for (const n of names) {
      assert.ok(n.length <= 64, `tool name "${n}" fits strict 64-char limit`);
    }

    // Heavy pack (36 tools > 30) does NOT dump its 36 schemas into tools/list.
    assert.ok(!names.some((n) => n.startsWith('heavy-pack__')));
    // Late pack is currently disabled.
    assert.ok(!names.some((n) => n.startsWith('late-pack__')));

    // Searching heavy-pack finds its tools with input schemas and calls them via switchboard_tool_call.
    const searchRes = await hub.callTool({
      name: TOOL_SEARCH_NAME,
      arguments: { query: 'tool_32' },
      callerKind: 'owner',
    });
    const searchJson = JSON.parse(searchRes.content[0].text);
    assert.equal(searchJson.tools.length, 1);
    assert.equal(searchJson.tools[0].server, 'heavy-pack');
    assert.equal(searchJson.tools[0].tool, 'tool_32');

    const heavyCall = await hub.callTool({
      name: TOOL_CALL_NAME,
      arguments: { server: 'heavy-pack', tool: 'tool_32', arguments: { id: 'h32' } },
      callerKind: 'owner',
    });
    assert.equal(JSON.parse(heavyCall.content[0].text).args.id, 'h32');

    // Shortened >64-char direct tool name resolves back transparently on direct tools/call.
    const shortenedName = names.find((n) => n.startsWith('small-pack__read_with_extremely_long'));
    assert.ok(shortenedName && shortenedName.length <= 64);
    const longCall = await hub.callTool({
      name: shortenedName,
      arguments: { key: 'long-ok' },
      callerKind: 'owner',
    });
    assert.equal(JSON.parse(longCall.content[0].text).args.key, 'long-ok');

    // Live mid-thread toggle: enable late-pack WITHOUT calling listTools again!
    updateServerHubPolicy('late-pack', { enabled: true }, { file: hubFile });
    const liveSearch = await hub.callTool({
      name: TOOL_SEARCH_NAME,
      arguments: { server: 'late-pack', query: 'get_item' },
      callerKind: 'owner',
    });
    const liveJson = JSON.parse(liveSearch.content[0].text);
    assert.equal(liveJson.tools.length, 1);
    assert.equal(liveJson.tools[0].namespacedName, 'late-pack__get_item');

    const liveCall = await hub.callTool({
      name: TOOL_CALL_NAME,
      arguments: { tool: 'late-pack__get_item', arguments: { id: 'hot-loaded' } },
      callerKind: 'owner',
    });
    assert.equal(JSON.parse(liveCall.content[0].text).args.id, 'hot-loaded');
  } finally {
    await hub.close();
  }
});

test('per-server scope and worker filtering enforces owner checkboxes and worker off / read-only / custom modes across list, search, and call', async () => {
  const dir = tempDir('sb-mcp-hub-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const script = writeFakeStdioMcpServer(dir, { toolCount: 2 });
  const servers = [
    { name: 'tracker', label: 'Tracker', command: process.execPath, args: [script] },
    { name: 'ide-local', label: 'IDE Local', url: 'http://127.0.0.1:64410/mcp' },
  ];

  // Caller classification distinguishes local/WSL owner keys from SSH/LAN worker keys.
  const settings = {
    gatewayKeys: {
      'k-local': { id: 'k-local', label: 'Local' },
      'k-ssh': { id: 'k-ssh', label: 'Worker' },
      'k-tagged': { id: 'k-tagged', label: 'Tagged', role: 'worker' },
    },
    t3Environments: {
      local: { id: 'local', kind: 'local', keyId: 'k-local' },
      'ssh:box1': { id: 'ssh:box1', kind: 'ssh', keyId: 'k-ssh' },
    },
  };
  assert.equal(classifyMcpCaller({ key: { id: 'k-local' }, remoteAddress: '127.0.0.1', settings }), 'owner');
  assert.equal(classifyMcpCaller({ key: { id: 'k-local' }, remoteAddress: '172.22.16.1', settings }), 'owner');
  assert.equal(classifyMcpCaller({ key: { id: 'k-local' }, remoteAddress: '192.168.1.50', settings }), 'worker');
  assert.equal(classifyMcpCaller({ key: { id: 'k-ssh' }, remoteAddress: '127.0.0.1', settings }), 'worker');
  assert.equal(classifyMcpCaller({ key: { id: 'k-tagged' }, remoteAddress: '127.0.0.1', settings }), 'worker');

  // Owner disables `delete_item`; workers default to 'off'.
  updateServerHubPolicy('tracker', {
    enabled: true,
    disabledTools: ['delete_item'],
    workerMode: 'off',
  }, { file: hubFile });

  const hub = createMcpHub({
    getServers: () => servers,
    getHubState: () => loadMcpHubState(hubFile),
    saveHubState: (st) => saveMcpHubState(st, hubFile),
  });

  try {
    // 1. Owner sees get_item, does NOT see delete_item, and cannot call delete_item.
    const ownerList = await hub.listTools({ callerKind: 'owner' });
    const ownerNames = ownerList.tools.map((t) => t.name);
    assert.ok(ownerNames.includes('tracker__get_item'));
    assert.ok(!ownerNames.includes('tracker__delete_item'));

    const ownerBlocked = await hub.callTool({
      name: TOOL_CALL_NAME,
      arguments: { server: 'tracker', tool: 'delete_item', arguments: { id: '1' } },
      callerKind: 'owner',
    });
    assert.equal(ownerBlocked.isError, true);

    // 2. Worker with workerMode: 'off' sees zero upstream tools and cannot call get_item.
    const workerOffList = await hub.listTools({ callerKind: 'worker' });
    assert.deepEqual(
      workerOffList.tools.map((t) => t.name),
      [TOOL_SEARCH_NAME, TOOL_CALL_NAME],
    );
    const workerOffCall = await hub.callTool({
      name: 'tracker__get_item',
      arguments: { id: '1' },
      callerKind: 'worker',
    });
    assert.equal(workerOffCall.isError, true);

    // 3. Worker with workerMode: 'read-only' sees get_item, hides delete_item, and refuses delete_item calls.
    updateServerHubPolicy('tracker', { workerMode: 'read-only' }, { file: hubFile });
    const workerRoList = await hub.listTools({ callerKind: 'worker' });
    const workerRoNames = workerRoList.tools.map((t) => t.name);
    assert.ok(workerRoNames.includes('tracker__get_item'));
    assert.ok(!workerRoNames.includes('tracker__delete_item'));

    const workerRoAllowed = await hub.callTool({
      name: 'tracker__get_item',
      arguments: { id: 'ro-ok' },
      callerKind: 'worker',
    });
    assert.equal(JSON.parse(workerRoAllowed.content[0].text).args.id, 'ro-ok');

    const workerRoRefused = await hub.callTool({
      name: TOOL_CALL_NAME,
      arguments: { server: 'tracker', tool: 'delete_item', arguments: { id: 'nope' } },
      callerKind: 'worker',
    });
    assert.equal(workerRoRefused.isError, true);

    // 4. Worker with workerMode: 'custom' sees ONLY explicitly allowlisted tools.
    updateServerHubPolicy('tracker', {
      workerMode: 'custom',
      workerAllowedTools: ['delete_item'],
    }, { file: hubFile });
    const workerCustomList = await hub.listTools({ callerKind: 'worker' });
    const workerCustomNames = workerCustomList.tools.map((t) => t.name);
    assert.ok(!workerCustomNames.includes('tracker__get_item'));
    assert.ok(workerCustomNames.includes('tracker__delete_item'));
  } finally {
    await hub.close();
  }
});

test('bin/switchboard-mcp.mjs relays initialize, tools/list, search, call, streamed files, cache fallback, and restart retries end-to-end', async () => {
  const dir = tempDir('sb-mcp-hub-');
  const clientHome = path.join(dir, 'client-home');
  const clientConf = path.join(clientHome, '.config', 'switchboard');
  const callerTemp = path.join(dir, 'caller-temp');
  const hubFile = path.join(dir, 'mcp-hub.json');
  fs.mkdirSync(clientConf, { recursive: true });
  fs.mkdirSync(callerTemp, { recursive: true });

  const stdioScript = writeFakeStdioMcpServer(dir, { toolCount: 2 });

  let settings = {
    gateway: { enabled: true, port: 0, scope: 'localhost-wsl' },
    gatewayKeys: {},
    lanes: [],
  };
  const created = createGatewayKey(settings, { label: 'Local Forwarder', scope: 'localhost-wsl' });
  settings = created.settings;

  const fileStore = createMcpFileStore({ tempRoot: path.join(dir, 'host-stage') });
  const companion = {
    matches: (s) => s.name === 'filesrv',
    tools: () => [{
      name: 'download_clip',
      description: 'Stream a binary attachment to the caller temp folder',
      inputSchema: { type: 'object', properties: {} },
    }],
    canHandleTool: (name) => name === 'download_clip',
    callTool: async ({ keyId, fileStore: store }) => {
      const payloadBytes = Buffer.from('MP4-BINARY-VIDEO-PAYLOAD-12345', 'utf8');
      const reg = store.registerStream({
        fileName: 'demo-clip.mp4',
        mimeType: 'video/mp4',
        keyId,
        oneTime: true,
        openStream: async () => ({
          stream: Readable.from([payloadBytes]),
          contentLength: payloadBytes.length,
        }),
      });
      return {
        content: [{ type: 'text', text: `Saved video to {{SWITCHBOARD_FILE:${reg.fileId}}}` }],
        _switchboardFiles: [reg],
      };
    },
  };

  const hub = createMcpHub({
    getServers: () => [
      { name: 'filesrv', label: 'File Server', command: process.execPath, args: [stdioScript] },
    ],
    getHubState: () => loadMcpHubState(hubFile),
    saveHubState: (st) => saveMcpHubState(st, hubFile),
    companionProviders: [companion],
    fileStore,
  });

  const gw = createGatewayServer({
    getSettings: () => settings,
    setSettings: (next) => { settings = next; },
    getRegistry: () => ({ accounts: [] }),
    mcpHub: hub,
  });

  const started = await gw.start({ port: 0, scope: 'localhost' });
  const port = started.port;
  const brokerUrl = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(clientConf, 'client-key'), `${created.secret}\n`, 'utf8');
  fs.writeFileSync(path.join(clientConf, 'broker-url'), `${brokerUrl}\n`, 'utf8');

  // 1. Spawn the real bin/switchboard-mcp.mjs binary over stdio and verify full JSON-RPC roundtrip.
  const child = spawn(process.execPath, [FORWARDER_BIN], {
    env: { ...process.env, HOME: clientHome, USERPROFILE: clientHome },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const sendStdioRpc = (() => {
    let buf = '';
    const waiters = new Map();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const parsed = JSON.parse(line);
        const w = waiters.get(parsed.id);
        if (w) {
          waiters.delete(parsed.id);
          w(parsed);
        }
      }
    });
    return (msg) => new Promise((resolve) => {
      waiters.set(msg.id, resolve);
      child.stdin.write(JSON.stringify(msg) + '\n');
    });
  })();

  try {
    const initReply = await sendStdioRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
    assert.equal(initReply.result.serverInfo.name, 'switchboard');

    const listReply = await sendStdioRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const listedNames = listReply.result.tools.map((t) => t.name);
    assert.ok(listedNames.includes('filesrv__get_item'));
    assert.ok(listedNames.includes('filesrv__download_clip'));
    assert.ok(listedNames.includes(TOOL_SEARCH_NAME));

    const callReply = await sendStdioRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'filesrv__get_item', arguments: { id: 'live-42' } },
    });
    assert.equal(JSON.parse(callReply.result.content[0].text).args.id, 'live-42');

    // Recent activity recorded both tools/list and tools/call without leaking the client secret.
    const events = gw.events();
    assert.ok(events.some((e) => e.path === '/v1/mcp' && e.outcome.startsWith('MCP call:')));
    assert.ok(!JSON.stringify(events).includes(created.secret));

    // 2. Cross-machine file streaming materializes bytes into the caller's temp directory.
    const forwarder = createMcpForwarder({
      env: {},
      home: clientHome,
      tempRoot: callerTemp,
    });
    const dlReply = await forwarder.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'filesrv__download_clip', arguments: {} },
    });
    const dlText = dlReply.result.content[0].text;
    assert.ok(!dlText.includes('SWITCHBOARD_FILE'), 'placeholder replaced with local path');
    const savedPath = dlText.replace('Saved video to ', '').trim();
    assert.ok(savedPath.startsWith(callerTemp), `file landed in caller temp: ${savedPath}`);
    assert.equal(fs.readFileSync(savedPath, 'utf8'), 'MP4-BINARY-VIDEO-PAYLOAD-12345');

    // 3. Offline & restart resilience: stop gateway -> tools/list serves cached tools cleanly!
    await gw.stop();
    const offlineList = await forwarder.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/list',
    });
    assert.ok(offlineList.result.tools.some((t) => t.name === 'filesrv__get_item'), 'served cached tools while gateway was stopped');

    // 4. Restart retry: start tools/call while gateway is down, bring gateway back on same port after 200ms -> succeeds!
    setTimeout(() => {
      gw.start({ port, scope: 'localhost' }).catch(() => {});
    }, 200);
    const retriedCall = await forwarder.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'filesrv__get_item', arguments: { id: 'survived-restart' } },
    });
    assert.equal(JSON.parse(retriedCall.result.content[0].text).args.id, 'survived-restart');
  } finally {
    try { child.kill(); } catch { /* ignore */ }
    await gw.stop();
  }
});

test('bot isolation guard detects env markers, WSLENV markers, and Linux /proc/<pid>/environ ancestors and serves zero tools', async () => {
  for (const key of [
    'SWITCHBOARD_MCP_DISABLED',
    'BRIDGE_RESELLER_CHANNELS',
    'SLACK_RUN_CHANNEL',
    'SLACK_RUN_THREAD_TS',
    'BRIDGE_WSL_PROBE',
  ]) {
    assert.equal(detectBotIsolation({ env: { [key]: '1' }, platform: 'win32' }).isolated, true, key);
  }
  assert.equal(detectBotIsolation({ env: { SWITCHBOARD_MCP_DISABLED: '0' }, platform: 'win32' }).isolated, false);
  assert.equal(detectBotIsolation({ env: { WSLENV: 'PATH/l:SLACK_RUN_THREAD_TS/u' }, platform: 'win32' }).isolated, true);

  // Synthetic /proc tree: pid 300 -> ppid 200 -> ppid 100 (holds BRIDGE_RESELLER_CHANNELS) -> ppid 1
  const procRoot = tempDir('sb-mcp-hub-');
  const writeProc = (pid, ppid, comm, envObj) => {
    const pDir = path.join(procRoot, String(pid));
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(pDir, 'stat'), `${pid} (${comm}) S ${ppid} 1 1 0\n`, 'utf8');
    const envBytes = Object.entries(envObj).map(([k, v]) => `${k}=${v}`).join('\0') + '\0';
    fs.writeFileSync(path.join(pDir, 'environ'), envBytes, 'utf8');
  };
  writeProc(100, 1, 'node (bridge worker)', { HOME: '/home/bot', BRIDGE_RESELLER_CHANNELS: 'C123' });
  writeProc(200, 100, 'claude', { HOME: '/home/bot' });
  writeProc(300, 200, 'node', { HOME: '/home/bot' });

  const isolatedAncestor = detectBotIsolation({
    env: { HOME: '/home/bot' },
    platform: 'linux',
    pid: 300,
    procRoot,
  });
  assert.equal(isolatedAncestor.isolated, true);
  assert.equal(isolatedAncestor.reason, 'pid:100:BRIDGE_RESELLER_CHANNELS');

  let networkTouched = false;
  const isolatedForwarder = createMcpForwarder({
    env: { HOME: '/home/bot' },
    platform: 'linux',
    pid: 300,
    procRoot,
    postImpl: async () => {
      networkTouched = true;
      throw new Error('must never touch network when isolated');
    },
  });
  const listRes = await isolatedForwarder.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(listRes.result.tools, []);
  const callRes = await isolatedForwarder.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'anything__here', arguments: {} },
  });
  assert.equal(callRes.result.isError, true);
  assert.equal(networkTouched, false);

  // Also verify Linux /proc/net/route default gateway parser for WSL2 NAT discovery.
  const sampleRoute = [
    'Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT',
    'eth0\t00000000\t011014AC\t0003\t0\t0\t0\t00000000\t0\t0\t0',
    'eth0\t001014AC\t00000000\t0001\t0\t0\t0\t00F0FFFF\t0\t0\t0',
  ].join('\n');
  assert.equal(parseLinuxDefaultGateway(sampleRoute), '172.20.16.1');
});

test('a tool list that arrives in pages is read to the end, and a server that never ends one is stopped', async () => {
  const dir = tempDir('sb-mcp-hub-');
  const hubFile = path.join(dir, 'mcp-hub.json');
  const pages = {
    '': { tools: [{ name: 'get_one' }], nextCursor: 'p2' },
    p2: { tools: [{ name: 'get_two' }], nextCursor: 'p3' },
    p3: { tools: [{ name: 'get_three' }] },
  };
  const asked = { paged: [], looping: [], endless: [] };
  const hub = createMcpHub({
    getServers: () => Object.keys(asked).map((name) => ({ name, url: `https://${name}.example.com/mcp` })),
    getHubState: () => loadMcpHubState(hubFile),
    saveHubState: (st) => saveMcpHubState(st, hubFile),
    remoteTransport: {
      async request(server, method, params) {
        assert.equal(method, 'tools/list');
        asked[server.name].push(params);
        if (server.name === 'paged') return pages[params.cursor ?? ''];
        if (server.name === 'looping') return { tools: [], nextCursor: 'same' };
        return { tools: [], nextCursor: `c${asked.endless.length}` };
      },
      close() {},
    },
  });
  try {
    const names = (await hub.listTools({ callerKind: 'owner' })).tools.map((t) => t.name);
    for (const n of ['paged__get_one', 'paged__get_two', 'paged__get_three']) assert.ok(names.includes(n), n);
    assert.deepEqual(asked.paged, [{}, { cursor: 'p2' }, { cursor: 'p3' }]);
    assert.equal(asked.looping.length, 2, 'a repeated cursor ends it');
    assert.equal(asked.endless.length, 50, 'and there is a limit');
  } finally {
    await hub.close();
  }
});
