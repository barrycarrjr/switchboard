import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { tempDir } from '../test-support/tempdir.js';

const execFileAsync = promisify(execFile);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(ROOT, 'bin', 'cli.js');

function isolatedEnv(rootDir) {
  const appData = path.join(rootDir, 'appdata');
  const home = path.join(rootDir, 'home');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  return {
    appData,
    home,
    hubFile: path.join(appData, 'Switchboard', 'mcp-hub.json'),
    mcpFile: path.join(appData, 'Switchboard', 'mcp.json'),
    env: {
      ...process.env,
      APPDATA: appData,
      LOCALAPPDATA: path.join(rootDir, 'localappdata'),
      USERPROFILE: home,
      HOME: home,
    },
  };
}

async function runCli(args, env) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    env,
    timeout: 15_000,
  });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

test('switchboard mcp oauth, policy, and preset export/import manage encrypted app credentials and policies without leaking personal tokens', async () => {
  const dirA = tempDir('sb-mcp-hub-');
  const boxA = isolatedEnv(dirA);

  await runCli(['mcp', 'add', 'team-tracker', 'https://mcp.example.com/mcp'], boxA.env);

  const oauthOut = await runCli([
    'mcp', 'oauth', 'team-tracker',
    '--client-id', 'tracker-app-id-1',
    '--client-secret', 'tracker-app-secret-999',
    '--scopes', 'issues:read,issues:write',
    '--json',
  ], boxA.env);
  assert.ok(!oauthOut.stdout.includes('tracker-app-secret-999'), 'CLI status output never prints clientSecret');
  const oauthParsed = JSON.parse(oauthOut.stdout);
  assert.equal(oauthParsed.oauth.hasCustomClient, true);
  assert.deepEqual(oauthParsed.oauth.scopes, ['issues:read', 'issues:write']);

  // Seed a personal accessToken and refreshToken under boxA's own vault environment to prove preset export strips them.
  await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    [
      'import { loadMcpHubState, saveMcpHubState } from "./core/mcp-hub.js";',
      'const st = loadMcpHubState(process.argv[1]);',
      'st.oauth["team-tracker"] = {',
      '  ...st.oauth["team-tracker"],',
      '  accessToken: "personal-access-tok-do-not-share",',
      '  refreshToken: "personal-refresh-tok-do-not-share",',
      '  expiresAt: Date.now() + 3600000,',
      '  needsSignIn: false,',
      '};',
      'saveMcpHubState(st, process.argv[1]);',
    ].join('\n'),
    boxA.hubFile,
  ], { cwd: ROOT, env: boxA.env, timeout: 10_000 });

  const rawDiskA = fs.readFileSync(boxA.hubFile, 'utf8');
  assert.ok(!rawDiskA.includes('tracker-app-secret-999'), 'clientSecret encrypted on disk');
  assert.ok(!rawDiskA.includes('personal-access-tok-do-not-share'), 'accessToken encrypted on disk');

  const policyOut = await runCli([
    'mcp', 'policy', 'team-tracker',
    '--my-sessions', 'on',
    '--exposure', 'search',
    '--workers', 'custom',
    '--disable-tool', 'delete_issue',
    '--allow-worker-tool', 'list_issues',
    '--json',
  ], boxA.env);
  const policyParsed = JSON.parse(policyOut.stdout);
  assert.equal(policyParsed.policy.enabled, true);
  assert.equal(policyParsed.policy.exposure, 'search');
  assert.equal(policyParsed.policy.workerMode, 'custom');
  assert.deepEqual(policyParsed.policy.disabledTools, ['delete_issue']);
  assert.deepEqual(policyParsed.policy.workerAllowedTools, ['list_issues']);

  const exported = await runCli(['mcp', 'preset', 'export', 'team-tracker'], boxA.env);
  assert.ok(!exported.stdout.includes('personal-access-tok-do-not-share'), 'exported preset never includes personal accessToken');
  assert.ok(!exported.stdout.includes('personal-refresh-tok-do-not-share'), 'exported preset never includes personal refreshToken');
  const presetObj = JSON.parse(exported.stdout);
  assert.equal(presetObj.name, 'team-tracker');
  assert.equal(presetObj.url, 'https://mcp.example.com/mcp');
  assert.equal(presetObj.exposure, 'search');
  assert.equal(presetObj.workerMode, 'custom');
  assert.equal(presetObj.oauth.clientId, 'tracker-app-id-1');
  assert.equal(presetObj.oauth.clientSecret, 'tracker-app-secret-999');

  // Import from a file into a second clean workstation directory.
  const dirB = tempDir('sb-mcp-hub-');
  const boxB = isolatedEnv(dirB);
  const presetFile = path.join(dirB, 'tracker-preset.json');
  fs.writeFileSync(presetFile, exported.stdout, 'utf8');

  const importedOut = await runCli(['mcp', 'preset', 'import', presetFile, '--json'], boxB.env);
  const importedParsed = JSON.parse(importedOut.stdout);
  assert.equal(importedParsed.name, 'team-tracker');
  assert.equal(importedParsed.oauth.hasCustomClient, true);
  assert.equal(importedParsed.oauth.signedIn, false);
  assert.equal(importedParsed.oauth.needsSignIn, true, 'teammate only needs to sign in');
  assert.equal(importedParsed.policy.workerMode, 'custom');
  assert.deepEqual(importedParsed.policy.workerAllowedTools, ['list_issues']);

  const rawDiskB = fs.readFileSync(boxB.hubFile, 'utf8');
  assert.ok(!rawDiskB.includes('tracker-app-secret-999'), 'imported clientSecret is encrypted at rest');
});

test('switchboard mcp tools lists and filters live stdio MCP server tools for owner and worker callers', async () => {
  const dir = tempDir('sb-mcp-hub-');
  const box = isolatedEnv(dir);
  const serverScript = path.join(dir, 'mini-stdio-mcp.mjs');
  fs.writeFileSync(serverScript, [
    'import readline from "node:readline";',
    'const rl = readline.createInterface({ input: process.stdin });',
    'rl.on("line", (line) => {',
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.id === undefined) return;',
    '  if (msg.method === "initialize") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "mini", version: "1.0.0" } } }) + "\\n");',
    '  } else if (msg.method === "tools/list") {',
    '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [',
    '      { name: "list_tickets", description: "Read open tickets" },',
    '      { name: "delete_ticket", description: "Delete a ticket permanently" }',
    '    ] } }) + "\\n");',
    '  }',
    '});',
  ].join('\n'), 'utf8');

  await runCli(['mcp', 'add', 'mini', '--stdio', process.execPath, serverScript], box.env);
  await runCli(['mcp', 'policy', 'mini', '--workers', 'read-only', '--exposure', 'direct'], box.env);

  const serverDetailOut = await runCli(['mcp', 'tools', 'mini', '--json'], box.env);
  const serverDetail = JSON.parse(serverDetailOut.stdout);
  assert.equal(serverDetail.name, 'mini');
  assert.equal(serverDetail.tools.length, 2);
  const listTool = serverDetail.tools.find((t) => t.name === 'list_tickets');
  const delTool = serverDetail.tools.find((t) => t.name === 'delete_ticket');
  assert.equal(listTool.readOnly, true);
  assert.equal(listTool.enabledForWorkers, true);
  assert.equal(delTool.readOnly, false);
  assert.equal(delTool.enabledForWorkers, false);

  const ownerList = JSON.parse((await runCli(['mcp', 'tools', '--json'], box.env)).stdout);
  const ownerNames = ownerList.tools.map((t) => t.name);
  assert.ok(ownerNames.includes('mini__list_tickets'));
  assert.ok(ownerNames.includes('mini__delete_ticket'));
  assert.ok(ownerNames.includes('switchboard_tool_search'));
  assert.ok(ownerNames.includes('switchboard_tool_call'));

  const workerList = JSON.parse((await runCli(['mcp', 'tools', '--worker', '--json'], box.env)).stdout);
  const workerNames = workerList.tools.map((t) => t.name);
  assert.ok(workerNames.includes('mini__list_tickets'), 'read-only tool exposed to workers');
  assert.ok(!workerNames.includes('mini__delete_ticket'), 'write/delete tool hidden from workers');

  const searched = JSON.parse((await runCli(['mcp', 'tools', '--search', 'tickets', '--worker', '--json'], box.env)).stdout);
  assert.equal(searched.totalMatches, 1);
  assert.equal(searched.tools[0].namespacedName, 'mini__list_tickets');

  // Local loopback servers default to localHostOnly: true and workerMode: 'off', and signed-in Slack includes companion tools.
  await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    [
      'import { getServerHubPolicy, mcpHubServerDetails, saveMcpHubState } from "./core/mcp-hub.js";',
      'const hubFile = process.argv[1];',
      'const localPol = getServerHubPolicy({}, { name: "local-ide", url: "http://127.0.0.1:64410/mcp" });',
      'if (!localPol.localHostOnly || localPol.workerMode !== "off") throw new Error("expected localHostOnly default workerMode off");',
      'saveMcpHubState({',
      '  policies: { slack: { enabled: true } },',
      '  toolSchemasCache: {},',
      '  oauth: { slack: { serverUrl: "https://mcp.slack.com/mcp", accessToken: "fake-tok-1", needsSignIn: false } },',
      '}, hubFile);',
      'const slackDetails = await mcpHubServerDetails("slack", { hubFile, serversFile: process.argv[2] });',
      'const names = slackDetails.tools.map((t) => t.name);',
      'if (!names.includes("slack_read_canvas_comments") || !names.includes("slack_download_file")) {',
      '  throw new Error("missing Slack companion tools in details: " + names.join(","));',
      '}',
    ].join('\n'),
    box.hubFile,
    box.mcpFile,
  ], { cwd: ROOT, env: box.env, timeout: 10_000 });
});
