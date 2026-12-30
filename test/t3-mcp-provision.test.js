import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import {
  codexAllConfigFiles,
  deleteCodexServer,
  formatCodexServerBlock,
  parseCodexServerEntries,
  parseCodexServerNames,
  provisionSwitchboardMcpClients,
  registerServer,
  registeredNames,
  repairEmptyMcpConfigFile,
  syncClientAccountMirrors,
  unregisterServer,
  upsertCodexServer,
} from '../core/mcp.js';
import {
  antigravityProfileName,
  applyScript,
  codexAccountsFor,
  inspectScript,
  keyForEnvironment,
  parseInspect,
  setupT3Environment,
  sha256,
} from '../core/t3env.js';
import {
  localCodexAccounts,
  localPaths,
  readLocalLeaseClient,
  readLocalMcpForwarder,
  setupLocalT3Environment,
} from '../core/t3local.js';

const B64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');
const mark = (name, value) => `@@${name}=${B64(value)}`;

test('codexAllConfigFiles fans out across CODEX_HOME, default ~/.codex, registered accounts, and ~/.codex-t3/* shadow homes', () => {
  const home = tempDir('sb-t3local-');
  const activeCodex = path.join(home, '.codex-active');
  const workCodex = path.join(home, '.codex-work');
  const t3Shadow = path.join(home, '.codex-t3', 'team');
  fs.mkdirSync(activeCodex, { recursive: true });
  fs.mkdirSync(workCodex, { recursive: true });
  fs.mkdirSync(t3Shadow, { recursive: true });

  const accounts = path.join(home, 'accounts.json');
  fs.writeFileSync(accounts, JSON.stringify({
    accounts: [
      { id: 'codex-default', provider: 'codex', home: path.join(home, '.codex') },
      { id: 'codex-work', provider: 'codex', home: workCodex },
      { id: 'codex-missing', provider: 'codex', home: path.join(home, '.codex-gone') },
      { id: 'claude-main', provider: 'claude', home: path.join(home, '.claude') },
    ],
  }));

  const files = codexAllConfigFiles({
    envReader: (k) => (k === 'CODEX_HOME' ? activeCodex : null),
    home,
    accounts,
  });

  assert.deepEqual(files, [
    path.join(activeCodex, 'config.toml'),
    path.join(home, '.codex', 'config.toml'),
    path.join(workCodex, 'config.toml'),
    path.join(t3Shadow, 'config.toml'),
  ]);
});

test('multi-home Codex TOML upsert, delete, CLI register/unregister, and syncClientAccountMirrors keep all homes in sync', async () => {
  const dir = tempDir('sb-t3local-');
  const c1 = path.join(dir, 'c1', 'config.toml');
  const c2 = path.join(dir, 'c2', 'config.toml');
  const c3 = path.join(dir, 'c3', 'config.toml');
  fs.mkdirSync(path.dirname(c1), { recursive: true });
  fs.mkdirSync(path.dirname(c2), { recursive: true });
  fs.mkdirSync(path.dirname(c3), { recursive: true });

  fs.writeFileSync(c1, 'model = "gpt-5"\n\n[mcp_servers.sentry]\nurl = "https://mcp.sentry.dev/mcp"\n');
  fs.writeFileSync(c2, formatCodexServerBlock('local-tool', {
    command: 'node',
    args: ['tool.mjs'],
    env: { MODE: 'fast' },
  }));
  fs.writeFileSync(c3, 'approval_policy = "never"\n');

  const summary = syncClientAccountMirrors(
    { servers: [], disabled: [{ name: 'quiet-srv', clients: {} }] },
    { codexFiles: [c1, c2, c3] },
  );
  assert.equal(summary.codex.length, 3);
  for (const file of [c1, c2, c3]) {
    assert.deepEqual(parseCodexServerNames(fs.readFileSync(file, 'utf8')).sort(), ['local-tool', 'sentry']);
  }
  assert.ok(fs.readFileSync(c1, 'utf8').includes('MODE = "fast"'), 'env sub-table is mirrored across Codex homes');
  assert.ok(fs.readFileSync(c3, 'utf8').includes('approval_policy = "never"'), 'existing TOML settings stay intact');

  // Registering via Codex CLI writes to c1 and automatically mirrors into c2 and c3.
  const newSrv = { name: 'linear', url: 'https://mcp.linear.app/mcp' };
  await registerServer('codex', newSrv, {
    files: [c1, c2, c3],
    run: async () => {
      fs.writeFileSync(c1, upsertCodexServer(fs.readFileSync(c1, 'utf8'), newSrv.name, newSrv));
      return { stdout: 'Added', stderr: '' };
    },
  });
  for (const file of [c1, c2, c3]) {
    assert.ok(parseCodexServerNames(fs.readFileSync(file, 'utf8')).includes('linear'), `${file} received linear`);
  }

  // Unregistering removes from all three Codex homes even when the CLI only knows about c1.
  await unregisterServer('codex', { name: 'linear' }, {
    files: [c1, c2, c3],
    run: async () => {
      const { out } = deleteCodexServer(fs.readFileSync(c1, 'utf8'), 'linear');
      fs.writeFileSync(c1, out);
      return { stdout: 'Removed', stderr: '' };
    },
  });
  assert.equal(registeredNames('codex', [c1, c2, c3]).includes('linear'), false);
});

test('0-byte mcp_config.json is backed up and repaired cleanly, while non-empty corrupt JSON is never clobbered', () => {
  const dir = tempDir('sb-t3local-');
  const zeroFile = path.join(dir, 'gemini', 'config', 'mcp_config.json');
  const t3File = path.join(dir, 't3', 'p1', 'config', 'mcp_config.json');
  const corruptFile = path.join(dir, 'corrupt', 'mcp_config.json');

  fs.mkdirSync(path.dirname(zeroFile), { recursive: true });
  fs.mkdirSync(path.dirname(t3File), { recursive: true });
  fs.mkdirSync(path.dirname(corruptFile), { recursive: true });

  fs.writeFileSync(zeroFile, '');
  fs.writeFileSync(t3File, JSON.stringify({ mcpServers: { sentry: { url: 'https://mcp.sentry.dev/mcp' } } }, null, 2));
  fs.writeFileSync(corruptFile, '{"mcpServers": {broken');

  const rep = repairEmptyMcpConfigFile(zeroFile);
  assert.equal(rep.repaired, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(zeroFile, 'utf8')), { mcpServers: {} });
  const backups = fs.readdirSync(path.dirname(zeroFile)).filter((n) => n.startsWith('mcp_config.json.bak-'));
  assert.equal(backups.length, 1, '0-byte file was backed up before repair');
  assert.equal(fs.statSync(path.join(path.dirname(zeroFile), backups[0])).size, 0);

  // Also test automatic repair during syncClientAccountMirrors when starting from 0 bytes again.
  fs.writeFileSync(zeroFile, '');
  const syncRes = syncClientAccountMirrors({ servers: [], disabled: [] }, { antigravityFiles: [zeroFile, t3File, corruptFile] });
  assert.ok(JSON.parse(fs.readFileSync(zeroFile, 'utf8')).mcpServers.sentry, 'repaired 0-byte mcp_config.json received mirrored servers');
  assert.equal(fs.readFileSync(corruptFile, 'utf8'), '{"mcpServers": {broken', 'non-empty corrupt JSON is left untouched');
  assert.equal(syncRes.skipped.some((s) => s.file === corruptFile), true);
});

test('setupLocalT3Environment installs switchboard-mcp.mjs next to switchboard-lease.mjs and provisions all local AI client homes', async () => {
  const key = 'sb-key-local-mcp';
  const broker = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${key}`) {
      res.writeHead(401);
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, contract: 1 }));
  });
  await new Promise((r) => broker.listen(0, '127.0.0.1', r));

  try {
    const port = broker.address().port;
    const home = tempDir('sb-t3local-');
    const p = localPaths(home);
    fs.mkdirSync(p.userdata, { recursive: true });
    fs.writeFileSync(p.settings, JSON.stringify({ providerInstances: {} }, null, 2) + '\n');
    fs.mkdirSync(path.join(home, '.local', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(home, '.local', 'bin', 'claude.exe'), '');
    const nodeDir = path.join(home, 'nodejs');
    fs.mkdirSync(nodeDir, { recursive: true });
    fs.writeFileSync(path.join(nodeDir, 'node.exe'), '');
    fs.mkdirSync(p.conf, { recursive: true });
    fs.writeFileSync(path.join(p.conf, 'client-key'), `${key}\n`);

    // Create 2 Claude homes, 2 Codex homes (+ 1 T3 shadow Codex home), a 0-byte Antigravity mcp_config.json, Junie, and VS Code.
    const claudeHome1 = path.join(home, '.claude');
    const claudeHome2 = path.join(home, '.claude-work');
    const codexHome1 = path.join(home, '.codex');
    const codexHome2 = path.join(home, '.codex-work');
    const codexT3Shadow = path.join(home, '.codex-t3', 'extra');
    fs.mkdirSync(claudeHome1, { recursive: true });
    fs.mkdirSync(claudeHome2, { recursive: true });
    fs.mkdirSync(codexHome1, { recursive: true });
    fs.mkdirSync(codexHome2, { recursive: true });
    fs.mkdirSync(codexT3Shadow, { recursive: true });

    const geminiCfg = path.join(home, '.gemini', 'config', 'mcp_config.json');
    fs.mkdirSync(path.dirname(geminiCfg), { recursive: true });
    fs.writeFileSync(geminiCfg, ''); // 0-byte broken Antigravity file!

    fs.mkdirSync(path.join(home, '.junie'), { recursive: true });
    const appData = path.join(home, 'AppData', 'Roaming');
    fs.mkdirSync(path.join(appData, 'Code', 'User'), { recursive: true });

    const registry = {
      accounts: [
        { id: 'claude-default', provider: 'claude', label: 'Main', home: claudeHome1 },
        { id: 'claude-work', provider: 'claude', label: 'Work', home: claudeHome2 },
        { id: 'codex-default', provider: 'codex', label: 'Main', home: codexHome1 },
        { id: 'codex-work', provider: 'codex', label: 'Work', home: codexHome2 },
      ],
    };
    let sbSettings = {
      gateway: { enabled: true, port, scope: 'lan' },
      lanes: [
        { id: 'lane-1', accountId: 'claude-default', harness: 'claude' },
        { id: 'lane-2', accountId: 'claude-work', harness: 'claude' },
      ],
    };

    const runDeps = {
      home,
      env: { PATH: nodeDir, APPDATA: appData },
      platform: 'win32',
      registry,
      canLend: () => true,
      loadSettings: () => sbSettings,
      saveSettings: (s) => { sbSettings = s; },
      leaseClient: readLocalLeaseClient(),
      mcpForwarder: readLocalMcpForwarder(),
      port,
      hubUrl: `http://127.0.0.1:${port}`,
      codexAccounts: localCodexAccounts(registry, home),
      antigravity: true,
      createKey: () => { throw new Error('unexpected key creation'); },
      prove: async (files) => files.map((file) => ({ file, ok: true, cooling: false, code: 0, detail: 'ok' })),
    };

    const r1 = await setupLocalT3Environment(runDeps);
    assert.equal(r1.ok, true, r1.error ?? r1.steps.join('\n'));
    assert.equal(fs.existsSync(p.mcp), true, 'switchboard-mcp.mjs installed next to switchboard-lease.mjs');
    assert.equal(fs.readFileSync(p.mcp, 'utf8'), readLocalMcpForwarder());

    // Verify all Claude homes have `switchboard`
    for (const f of [path.join(home, '.claude.json'), path.join(claudeHome1, '.claude.json'), path.join(claudeHome2, '.claude.json')]) {
      const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
      assert.deepEqual(parsed.mcpServers.switchboard, {
        type: 'stdio',
        command: 'node',
        args: [p.mcp],
      }, f);
    }

    // Verify all Codex homes (`~/.codex`, `~/.codex-work`, `~/.codex-t3/extra`) have `[mcp_servers.switchboard]`
    for (const dirPath of [codexHome1, codexHome2, codexT3Shadow]) {
      const toml = fs.readFileSync(path.join(dirPath, 'config.toml'), 'utf8');
      const entries = parseCodexServerEntries(toml);
      const sw = entries.find((e) => e.name === 'switchboard');
      assert.ok(sw, `switchboard missing in ${dirPath}/config.toml`);
      assert.equal(sw.command, 'node');
      assert.ok(toml.includes(JSON.stringify(p.mcp)));
    }

    // Verify 0-byte Antigravity `~/.gemini/config/mcp_config.json` was backed up & repaired, AND T3's Antigravity profile received `mcp_config.json`!
    assert.equal(r1.mcpClients.repaired.includes(geminiCfg), true);
    const agMain = JSON.parse(fs.readFileSync(geminiCfg, 'utf8'));
    assert.deepEqual(agMain.mcpServers.switchboard, {
      command: 'node',
      args: [p.mcp],
      disabled: false,
    });
    const t3AgProfileCfg = path.join(p.providers, antigravityProfileName('antigravity_1'), 'config', 'mcp_config.json');
    const agT3 = JSON.parse(fs.readFileSync(t3AgProfileCfg, 'utf8'));
    assert.deepEqual(agT3.mcpServers.switchboard, {
      command: 'node',
      args: [p.mcp],
      disabled: false,
    });

    // Verify Junie & VS Code received `switchboard`
    const junieJson = JSON.parse(fs.readFileSync(path.join(home, '.junie', 'mcp', 'mcp.json'), 'utf8'));
    assert.deepEqual(junieJson.mcpServers.switchboard, { command: 'node', args: [p.mcp] });
    const vscodeJson = JSON.parse(fs.readFileSync(path.join(appData, 'Code', 'User', 'mcp.json'), 'utf8'));
    assert.deepEqual(vscodeJson.servers.switchboard, { type: 'stdio', command: 'node', args: [p.mcp] });

    // Second run is completely idempotent (0 updated, 0 repaired).
    const r2 = await setupLocalT3Environment(runDeps);
    assert.equal(r2.ok, true);
    assert.equal(r2.mcpClients.updated.length, 0);
    assert.equal(r2.mcpClients.repaired.length, 0);
    assert.ok(r2.steps.includes('The switchboard-mcp.mjs file here is already this version.'));
    assert.ok(r2.steps.includes('Every tool config here already had the switchboard MCP entry.'));
  } finally {
    broker.close();
  }
});

test('setupT3Environment on wsl and ssh installs ~/.local/bin/switchboard-mcp.mjs and registers switchboard across all remote client configs', async () => {
  const forwarderText = readLocalMcpForwarder();
  const registry = {
    accounts: [
      { id: 'claude-default', provider: 'claude', label: 'Main', home: '/x/.claude' },
      { id: 'codex-default', provider: 'codex', label: 'Main', home: '/x/.codex' },
      { id: 'codex-work', provider: 'codex', label: 'Work', home: '/x/.codex-work' },
    ],
  };
  let settings = {
    gateway: { enabled: true, port: 8318, scope: 'lan' },
    lanes: [{ id: 'lane-a', accountId: 'claude-default', harness: 'claude' }],
    laneTokens: { 'lane-a': { token: 'tok-a' } },
    gatewayKeys: {},
  };

  // Verify inspectScript checks `~/.local/bin/switchboard-mcp.mjs`
  const inspText = inspectScript({ brokerUrls: ['http://192.0.2.10:8318'] });
  assert.match(inspText, /mp="\$HOME\/\.local\/bin\/switchboard-mcp\.mjs"/);
  const parsedInsp = parseInspect([
    mark('home', '/home/u'),
    mark('claude', '/home/u/.local/bin/claude'),
    mark('json', 'node'),
    mark('curl', 'yes'),
    mark('lease', 'missing'),
    mark('mcpforwarder', `file:${sha256(forwarderText)}`),
    mark('key', 'missing'),
    mark('probe', 'http://192.0.2.10:8318 401'),
    mark('t3', 'yes'),
    mark('settingssha', 'none'),
    mark('done', '1'),
  ].join('\n'));
  assert.equal(parsedInsp.mcpForwarder, `file:${sha256(forwarderText)}`);

  // Fake target simulating WSL and SSH environments
  for (const target of [
    { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' },
    { id: 'ssh:worker01', kind: 'ssh', name: 'worker01' },
  ]) {
    let capturedApplyScript = null;
    const run = async (_t, script) => {
      if (script.includes('emit claude')) {
        return {
          code: 0,
          stdout: [
            mark('home', '/home/u'),
            mark('claude', '/home/u/.local/bin/claude'),
            mark('json', 'node'),
            mark('curl', 'yes'),
            mark('lease', 'missing'),
            mark('mcpforwarder', 'missing'),
            mark('key', 'missing'),
            mark('probe', 'http://192.0.2.10:8318 401'),
            mark('t3', 'yes'),
            mark('settingssha', 'none'),
            mark('done', '1'),
          ].join('\n'),
          stderr: '',
        };
      }
      if (script.includes('put()')) {
        capturedApplyScript = script;
        const out = [
          mark('key', 'written'),
          mark('lease', 'written'),
          mark('mcpforwarder', 'written'),
          mark('mcpsync', '7 1'),
          mark('wrapper', 't3-claude-default'),
          mark('settings', 'written'),
          mark('done', '1'),
        ];
        if (target.kind === 'ssh') out.unshift(mark('brokerurl', 'written'));
        return { code: 0, stdout: out.join('\n'), stderr: '' };
      }
      return { code: 1, stdout: '', stderr: 'unexpected' };
    };

    const report = await setupT3Environment(target, {
      registry,
      loadSettings: () => structuredClone(settings),
      saveSettings: (s) => { settings = structuredClone(s); },
      canLend: () => true,
      leaseScript: '#!/usr/bin/env bash\necho lease\n',
      mcpForwarderScript: forwarderText,
      port: 8318,
      brokerUrl: 'http://192.0.2.10:8318',
      wslBrokerUrls: ['http://192.0.2.10:8318'],
      hubUrl: 'http://192.0.2.10:8318',
      codexAccounts: codexAccountsFor(registry),
      antigravity: true,
      createKey: (s, label) => keyForEnvironment(s, label),
      run,
    }, { prove: false });

    assert.equal(report.ok, true, `${target.id}: ${report.error ?? report.steps.join('\n')}`);
    assert.ok(capturedApplyScript.includes('mp="$bin/switchboard-mcp.mjs"'));
    assert.ok(capturedApplyScript.includes(B64(forwarderText)));
    assert.ok(report.steps.includes('Installed switchboard-mcp.mjs (~/.local/bin/switchboard-mcp.mjs).'));
    assert.ok(report.steps.includes('Added the switchboard MCP entry to 7 tool configs (repaired 1 empty config).'));
  }

  // Extract the embedded POSIX Node client-sync payload from `applyScript` and execute it for real
  // against a throwaway POSIX-shaped `$HOME` folder!
  const remoteHome = tempDir('sb-t3env-');
  fs.mkdirSync(path.join(remoteHome, '.claude-second'), { recursive: true });
  fs.mkdirSync(path.join(remoteHome, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(remoteHome, '.gemini', 'config'), { recursive: true });
  fs.writeFileSync(path.join(remoteHome, '.gemini', 'config', 'mcp_config.json'), ''); // 0-byte!
  fs.mkdirSync(path.join(remoteHome, '.junie'), { recursive: true });
  fs.mkdirSync(path.join(remoteHome, '.config', 'Code'), { recursive: true });

  const agProfile = antigravityProfileName('antigravity_1');
  const generatedApply = applyScript({
    mcpForwarderScript: forwarderText,
    mcpClientSync: {
      codexHomes: ['.codex', '.codex-t3/work'],
      antigravityProfiles: [agProfile],
      antigravityEnabled: true,
      backupSuffix: 'bak-2026-12-30T00-00-00Z',
    },
  });

  assert.doesNotMatch(generatedApply, /\| (?:node|python3[^\n]*) - <\/dev\/null/, 'stdin pipe is never overridden by </dev/null');
  const b64Match = /printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d \| node -/.exec(generatedApply);
  assert.ok(b64Match, 'applyScript embeds base64 Node MCP sync payload');
  const syncJs = Buffer.from(b64Match[1], 'base64').toString('utf8');

  const execRes = spawnSync(process.execPath, ['-e', syncJs], {
    env: { ...process.env, HOME: remoteHome },
    encoding: 'utf8',
  });
  assert.equal(execRes.status, 0, execRes.stderr);
  assert.equal(execRes.stdout.trim(), '8 1', 'updated 8 client config files and repaired 1 zero-byte mcp_config.json');

  const expectedForwarder = path.join(remoteHome, '.local', 'bin', 'switchboard-mcp.mjs');
  for (const cf of [path.join(remoteHome, '.claude.json'), path.join(remoteHome, '.claude-second', '.claude.json')]) {
    assert.deepEqual(JSON.parse(fs.readFileSync(cf, 'utf8')).mcpServers.switchboard, {
      type: 'stdio',
      command: 'node',
      args: [expectedForwarder],
    });
  }
  for (const tf of [path.join(remoteHome, '.codex', 'config.toml'), path.join(remoteHome, '.codex-t3', 'work', 'config.toml')]) {
    const entries = parseCodexServerEntries(fs.readFileSync(tf, 'utf8'));
    assert.equal(entries.find((e) => e.name === 'switchboard')?.command, 'node', tf);
  }
  for (const af of [
    path.join(remoteHome, '.gemini', 'config', 'mcp_config.json'),
    path.join(remoteHome, '.t3', 'userdata', 'providers', 'antigravity', agProfile, 'config', 'mcp_config.json'),
  ]) {
    assert.deepEqual(JSON.parse(fs.readFileSync(af, 'utf8')).mcpServers.switchboard, {
      command: 'node',
      args: [expectedForwarder],
      disabled: false,
    });
  }
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(remoteHome, '.junie', 'mcp', 'mcp.json'), 'utf8')).mcpServers.switchboard,
    { command: 'node', args: [expectedForwarder] },
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(remoteHome, '.config', 'Code', 'User', 'mcp.json'), 'utf8')).servers.switchboard,
    { type: 'stdio', command: 'node', args: [expectedForwarder] },
  );

  // Re-running the POSIX sync payload is completely idempotent (`0 0`).
  const execAgain = spawnSync(process.execPath, ['-e', syncJs], {
    env: { ...process.env, HOME: remoteHome },
    encoding: 'utf8',
  });
  assert.equal(execAgain.status, 0);
  assert.equal(execAgain.stdout.trim(), '0 0');
});
