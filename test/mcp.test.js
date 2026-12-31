import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tempDir } from '../test-support/tempdir.js';
import { ATLASSIAN_MCP_URL, currentEndpoint,
  mcpFilesStamp,
  readsOnce,
  FEATURED,
  CLIENTS,
  isValidServerName,
  isRemovableServerName,
  isValidHttpUrl,
  assertValidServer,
  loadServers,
  saveServers,
  addServer,
  removeServer,
  allServers,
  browseServers,
  sameEndpoint,
  signInState,
  supportsClient,
  cleanCliError,
  registerServer,
  unregisterServer,
  dedupeServers,
  activeServers,
  registeredServers,
  registeredNames,
  resolveServerByName,
  canRegister,
  SUGGESTED,
  parseCodexServerNames,
  parseCodexServerEntries,
  parseJsonServerEntries,
  parseJsonServerNames,
  upsertJsonServer,
  deleteJsonServer,
  pruneBackups,
  parseClaudeAuthorizedUrls,
  authorizedUrls,
  claudeUserConfigFile,
  registrationMatrix,
  cannotAddReason,
  addServerToClients,
  withCannotReasons,
  readServerNames,
  registerAndConfirm,
  codexConfigFile,
  commandConfigFiles,
  addFailureReason,
  addServerToTools,
  mcpWindowState,
  mcpRowState,
  mcpNeeds,
  mcpBrowseState,
  unreadableConfigLines,
  withUnknownTools,
  searchCatalog,
  categoriesOf,
  catalogServers,
  captureClientEntry,
  restoreClientEntry,
  extractCodexServerBlock,
  appendCodexServerBlock,
  describeStash,
  disableServer,
  enableServer,
  disabledServers,
  syncClientAccountMirrors,
  claudeAllConfigFiles,
  antigravityAllConfigFiles,
  isValidStdioCommand,
  isValidStdioArgs,
  isValidStdioEnv,
  quoteWinShellArgs,
  parseMcpAddArgs,
} from '../core/mcp.js';
import { withoutComments } from '../test-support/code-only.js';

function tmp() {
  return tempDir('sb-mcp-test-');
}

test('server registry roundtrip through a file', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  const reg = loadServers(file);
  assert.deepEqual(reg.servers, []);
  addServer(reg, { name: 'example', url: 'https://mcp.example.com/mcp', label: 'Example' });
  saveServers(reg, file);
  const back = loadServers(file);
  assert.equal(back.servers.length, 1);
  assert.equal(back.servers[0].name, 'example');
  assert.equal(back.servers[0].label, 'Example');
});

test('a corrupt registry file loads as empty, never throws', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(loadServers(file).servers, []);
});

test('saveServers writes atomically: no temp files left behind', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  const reg = { servers: [] };
  addServer(reg, { name: 'example', url: 'https://mcp.example.com/mcp' });
  saveServers(reg, file);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), []);
});

test('duplicate server names are rejected', () => {
  const reg = { servers: [] };
  addServer(reg, { name: 'example', url: 'https://mcp.example.com/mcp' });
  assert.throws(() => addServer(reg, { name: 'example', url: 'https://other.example.com/mcp' }), /an MCP server named example is already on the list/);
});

test('removing an unknown server throws rather than silently doing nothing', () => {
  const reg = { servers: [] };
  assert.throws(() => removeServer(reg, 'nope'), /no such server/);
});

test('names are restricted to lowercase, digits and hyphens', () => {
  assert.ok(isValidServerName('atlassian'));
  assert.ok(isValidServerName('slack-second-workspace'));
  assert.ok(isValidServerName('a1'));
  assert.ok(!isValidServerName('Atlassian'), 'uppercase rejected');
  assert.ok(!isValidServerName('two words'), 'spaces rejected');
  assert.ok(!isValidServerName('-leading'), 'leading hyphen rejected');
  assert.ok(!isValidServerName(''), 'empty rejected');
  assert.ok(!isValidServerName('a'.repeat(65)), 'over-long rejected');
  assert.ok(!isValidServerName(undefined), 'missing rejected');
});

// A url is passed to a shell on Windows, so the guard matters beyond tidiness.
test('only plain https urls are accepted', () => {
  assert.ok(isValidHttpUrl('https://mcp.example.com/mcp'));
  assert.ok(!isValidHttpUrl('http://mcp.example.com/mcp'), 'plain http rejected');
  assert.ok(!isValidHttpUrl('file:///etc/passwd'), 'file scheme rejected');
  assert.ok(!isValidHttpUrl('not a url'), 'nonsense rejected');
  assert.ok(!isValidHttpUrl(''), 'empty rejected');
  assert.ok(!isValidHttpUrl(undefined), 'missing rejected');
});

test('shell metacharacters in a url are refused', () => {
  for (const bad of [
    'https://example.com/mcp && calc',
    'https://example.com/mcp; whoami',
    'https://example.com/mcp | more',
    'https://example.com/$(whoami)',
    'https://example.com/`whoami`',
    'https://example.com/mcp with space',
    'https://example.com/"quoted"',
  ]) {
    assert.ok(!isValidHttpUrl(bad), `should reject: ${bad}`);
  }
});

test('assertValidServer explains what is wrong', () => {
  assert.throws(() => assertValidServer({ name: 'Bad Name', url: 'https://example.com/mcp' }), /invalid server name/);
  assert.throws(() => assertValidServer({ name: 'ok', url: 'http://example.com/mcp' }), /invalid server url/);
  assert.throws(() => assertValidServer(null), /needs a name and a url/);
});

test('every catalogue entry is valid and would be accepted by the same guard', () => {
  for (const entry of FEATURED) {
    assert.doesNotThrow(() => assertValidServer(entry), `catalogue entry ${entry.name} is invalid`);
    assert.ok(entry.label, `catalogue entry ${entry.name} needs a label`);
  }
  const names = FEATURED.map((e) => e.name);
  assert.equal(new Set(names).size, names.length, 'catalogue names must be unique');
});

test('a locally added server overrides a catalogue entry of the same name', () => {
  const reg = { servers: [{ name: 'atlassian', url: 'https://mcp.example.com/private', label: 'Mine' }] };
  const all = allServers(reg);
  const hits = all.filter((s) => s.name === 'atlassian');
  assert.equal(hits.length, 1, 'no duplicate entries');
  assert.equal(hits[0].url, 'https://mcp.example.com/private');
});

test('allServers is the featured list when nothing is added locally', () => {
  const all = allServers({ servers: [] });
  assert.equal(all.length, FEATURED.length);
});

// ---- The two views ----

test('the featured list stays short; the catalogue is the long tail', () => {
  const cat = catalogServers();
  assert.ok(cat.length > 20, `catalogue should be substantial, got ${cat.length}`);
  assert.ok(FEATURED.length < 12, 'featured is a starting point, not a directory');
  for (const e of cat) {
    assert.ok(e.name && e.title && e.url, `catalogue entry is incomplete: ${JSON.stringify(e).slice(0, 80)}`);
    assert.ok(/^https:\/\//.test(e.url), `catalogue url must be https: ${e.url}`);
  }
});

test('browse shows featured and catalogue together with no duplicates', () => {
  const rows = browseServers({ servers: [] });
  const names = rows.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, 'no duplicate names across the two sources');
  assert.ok(rows.length >= catalogServers().length, 'the catalogue is included');
});

test('a locally added server wins over both featured and catalogue in browse', () => {
  const rows = browseServers({ servers: [{ name: 'atlassian', url: 'https://mine.example.com/mcp' }] });
  const hits = rows.filter((r) => r.name === 'atlassian');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, 'https://mine.example.com/mcp');
});

// The featured list calls it `atlassian`, the catalogue calls it `atlassian-remote`, and
// both are the same endpoint. Showing it twice meant the copy someone found by searching
// was the one their clients were not registered against.
test('the same endpoint under two names appears once', () => {
  const rows = browseServers({ servers: [] });
  const atlassians = rows.filter((r) => sameEndpoint(r.url, ATLASSIAN_MCP_URL));
  assert.equal(atlassians.length, 1, 'one Atlassian, not two');
  assert.equal(atlassians[0].name, 'atlassian', 'the featured entry is the one kept');
});

test('no two browse rows share an endpoint', () => {
  const rows = browseServers({ servers: [] });
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      assert.ok(!sameEndpoint(rows[i].url, rows[j].url), `duplicate endpoint: ${rows[i].name} and ${rows[j].name}`);
    }
  }
});

// Deduping must not lose the catalogue's description: it is what makes a featured entry
// findable. Searching "jira" returned nothing once, because the kept entry had no text.
test('the kept entry gains the duplicate\'s description, category and tags', () => {
  const merged = dedupeServers([
    { name: 'atlassian', label: 'Atlassian (Jira, Confluence)', url: 'https://mcp.atlassian.com/v1/mcp', note: 'Needs no secret.' },
    { name: 'atlassian-remote', title: 'Atlassian', description: 'Work with Jira and Confluence', category: 'productivity', tags: ['docs'], url: 'https://mcp.atlassian.com/v1/mcp' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'atlassian', 'identity comes from the curated entry');
  assert.equal(merged[0].label, 'Atlassian (Jira, Confluence)', 'curated wording is kept');
  assert.equal(merged[0].note, 'Needs no secret.', 'curated note is kept');
  assert.equal(merged[0].description, 'Work with Jira and Confluence', 'description is gained');
  assert.equal(merged[0].category, 'productivity');
  assert.deepEqual(merged[0].tags, ['docs']);
});

test('merging does not mutate the source lists', () => {
  const featured = [{ name: 'a', url: 'https://x.example.com/mcp' }];
  dedupeServers([...featured, { name: 'a-remote', url: 'https://x.example.com/mcp', description: 'added' }]);
  assert.equal(featured[0].description, undefined, 'FEATURED must not be polluted between calls');
});

test('a featured server is findable by text that only the catalogue carries', () => {
  const rows = searchCatalog(browseServers({ servers: [] }), { query: 'jira' });
  assert.ok(rows.length >= 1, 'searching "jira" must find something');
  assert.ok(rows.some((r) => sameEndpoint(r.url, ATLASSIAN_MCP_URL)), 'and it must be Atlassian');
});

// Atlassian moved to version 2, where Bitbucket is. Client configs and the public catalogue
// go on naming the old address, and each has to be read as the same service.
test('an address Atlassian has moved away from is still Atlassian, and the new one is what gets used', () => {
  for (const old of [
    'https://mcp.atlassian.com/v1/mcp',
    'https://mcp.atlassian.com/v1/mcp/',
    'https://mcp.atlassian.com/v1/mcp/authv2',
    'https://mcp.atlassian.com/v1/sse',
    'https://mcp.atlassian.com/v2/mcp',
  ]) {
    assert.equal(currentEndpoint(old), ATLASSIAN_MCP_URL, old);
    assert.ok(sameEndpoint(old, ATLASSIAN_MCP_URL), old);
  }
  assert.equal(currentEndpoint('https://mcp.example.com/v1/mcp'), 'https://mcp.example.com/v1/mcp', 'nothing else moves');
  assert.ok(browseServers({ servers: [] }).every((r) => !/atlassian\.com\/v1\//.test(r.url ?? '')), 'no row offers the old address');
  const rows = activeServers({ servers: [] }, ['codex'], () => [{ name: 'my-jira', url: 'https://mcp.atlassian.com/v1/mcp' }]);
  assert.deepEqual(rows.map((r) => [r.name, r.url]), [['atlassian', ATLASSIAN_MCP_URL]]);
});

test('endpoint comparison ignores trailing slashes and case', () => {
  assert.ok(sameEndpoint('https://mcp.example.com/mcp', 'https://MCP.example.com/mcp/'));
  assert.ok(!sameEndpoint('https://a.example.com/mcp', 'https://b.example.com/mcp'));
  assert.ok(!sameEndpoint('', ''), 'two blanks are not a match');
  assert.ok(!sameEndpoint(undefined, undefined));
});

test('search matches title, description and tags, not just the name', () => {
  const servers = [
    { name: 'atlassian', title: 'Atlassian', description: 'Work with Jira and Confluence', tags: ['project-management'], category: 'productivity' },
    { name: 'sentry', title: 'Sentry', description: 'Error tracking', tags: ['monitoring'], category: 'monitoring' },
  ];
  assert.deepEqual(searchCatalog(servers, { query: 'jira' }).map((s) => s.name), ['atlassian'], 'found via description');
  assert.deepEqual(searchCatalog(servers, { query: 'project-management' }).map((s) => s.name), ['atlassian'], 'found via tag');
  assert.deepEqual(searchCatalog(servers, { query: 'SENTRY' }).map((s) => s.name), ['sentry'], 'case-insensitive');
  assert.equal(searchCatalog(servers, { query: '' }).length, 2, 'empty query matches everything');
  assert.equal(searchCatalog(servers, { query: 'nothing-here' }).length, 0);
});

test('category filter and query combine', () => {
  const servers = [
    { name: 'a', title: 'Alpha', category: 'productivity', tags: [] },
    { name: 'b', title: 'Beta', category: 'monitoring', tags: [] },
    { name: 'c', title: 'Alpha Two', category: 'monitoring', tags: [] },
  ];
  assert.deepEqual(searchCatalog(servers, { category: 'monitoring' }).map((s) => s.name), ['b', 'c']);
  assert.deepEqual(searchCatalog(servers, { category: 'monitoring', query: 'alpha' }).map((s) => s.name), ['c']);
});

test('categories are counted and ordered by size', () => {
  const cats = categoriesOf([
    { category: 'devops' }, { category: 'devops' }, { category: 'ai' }, { category: undefined },
  ]);
  assert.deepEqual(cats[0], { name: 'devops', count: 2 });
  assert.ok(cats.some((c) => c.name === 'other'), 'a missing category is bucketed, not dropped');
});

// ---- Suggestions: a filter on the browse screen, not a list of what you have ----

test('suggestions sort to the top of the browse list', () => {
  const rows = browseServers({ servers: [] });
  const firstOrdinary = rows.findIndex((r) => !r.featured);
  assert.ok(firstOrdinary > 0, 'something is suggested');
  assert.ok(
    rows.slice(0, firstOrdinary).every((r) => r.featured),
    'every suggestion comes before the first ordinary catalogue entry',
  );
  assert.ok(rows.slice(firstOrdinary).every((r) => !r.featured), 'and none appear below it');
});

test('the suggested filter is a category of its own, listed first', () => {
  const cats = categoriesOf(browseServers({ servers: [] }));
  assert.equal(cats[0].name, SUGGESTED, 'suggestions are the first thing offered');
  assert.equal(cats[0].count, FEATURED.length);
  assert.equal(cats.filter((c) => c.name === SUGGESTED).length, 1, 'and appear once');
});

test('filtering by suggested returns the hand-checked list and nothing else', () => {
  const rows = searchCatalog(browseServers({ servers: [] }), { category: SUGGESTED });
  assert.equal(rows.length, FEATURED.length);
  assert.ok(rows.every((r) => r.featured));
});

test('a locally overridden suggestion is still suggested', () => {
  const rows = browseServers({ servers: [{ name: 'atlassian', url: 'https://mine.example.com/mcp' }] });
  const mine = rows.find((r) => r.name === 'atlassian');
  assert.equal(mine.url, 'https://mine.example.com/mcp', 'the local address wins');
  assert.ok(mine.featured, 'and it keeps its place among the suggestions');
});

// ---- The active list: what is switched on, and only that ----

const nothingRegistered = () => [];
const registeredIn = (map) => (id) => map[id] ?? [];

test('nothing registered means an empty active list, suggestions included', () => {
  const rows = activeServers({ servers: [] }, ['claude', 'codex'], nothingRegistered);
  assert.deepEqual(rows, [], 'a suggestion is not something you have');
});

test('a server added by hand is listed before it is registered anywhere', () => {
  const mine = { name: 'my-tracker', url: 'https://mcp.example.com/mcp' };
  const rows = activeServers({ servers: [mine] }, ['claude'], nothingRegistered);
  assert.deepEqual(rows.map((r) => r.name), ['my-tracker']);
});

test('a registered suggestion is described in the curated wording', () => {
  const rows = activeServers({ servers: [] }, ['codex'], registeredIn({
    codex: [{ name: 'atlassian', url: 'https://mcp.atlassian.com/v1/mcp' }],
  }));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, 'Atlassian (Jira, Confluence, Bitbucket)', 'not the bare name from the config');
  assert.equal(rows[0].note, 'Signs in by itself, with no secret to set up first.');
});

// Every client on this machine had servers Switchboard has never heard of. Dropping them
// was survivable while the tab was a shortlist; a tab called "Active servers" that hides
// five of the six things actually running is just wrong.
test('a server only the client knows about is still listed', () => {
  const rows = activeServers({ servers: [] }, ['junie'], registeredIn({
    junie: [{ name: 'unifi-home', command: 'C:\\bin\\unifi-mcp-server.exe' }],
  }), () => null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, 'unifi-home');
  assert.equal(rows[0].command, 'C:\\bin\\unifi-mcp-server.exe', 'so the row can say what it runs');
  assert.ok(rows[0].discovered, 'and be marked as found in a client, not chosen here');
});

test('one server registered in two clients is one row', () => {
  const entry = { name: 'phpstorm', url: 'http://127.0.0.1:64410/stream' };
  const rows = activeServers({ servers: [] }, ['codex', 'junie'], registeredIn({ codex: [entry], junie: [entry] }));
  assert.deepEqual(rows.map((r) => r.name), ['phpstorm']);
});

test('the active list is ordered by name, not by which client was read first', () => {
  const rows = activeServers({ servers: [] }, ['codex', 'junie'], registeredIn({
    codex: [{ name: 'zed-tool', url: 'https://z.example.com/mcp' }, { name: 'atlassian', url: 'https://mcp.atlassian.com/v1/mcp' }],
    junie: [{ name: 'middle', url: 'https://m.example.com/mcp' }],
  }));
  assert.deepEqual(
    rows.map((r) => r.label ?? r.name),
    ['Atlassian (Jira, Confluence, Bitbucket)', 'middle', 'zed-tool'],
    'sorted by the name shown on screen, ignoring case',
  );
});

// ---- Turning a name back into an address ----

// Every browse row outside the six suggestions failed with "no such server" when clicked,
// because resolution looked at the suggestions and the local file but never the catalogue.
test('any catalogue server resolves by name, not just the suggestions', () => {
  const rows = browseServers({ servers: [] });
  for (const row of rows) {
    const found = resolveServerByName(row.name, { servers: [] }, [], nothingRegistered);
    assert.equal(found.url, row.url, `${row.name} must resolve to its own address`);
  }
});

test('a server found in a client config resolves too, so it can be removed again', () => {
  const found = resolveServerByName('unifi-home', { servers: [] }, ['junie'], registeredIn({
    junie: [{ name: 'unifi-home', command: 'C:\\bin\\unifi-mcp-server.exe' }],
  }), () => null);
  assert.equal(found.name, 'unifi-home');
});

test('an invented name still resolves to nothing', () => {
  assert.throws(
    () => resolveServerByName('not-a-real-server', { servers: [] }, [], nothingRegistered),
    /no such server/,
  );
});

// ---- What Switchboard can and cannot write ----

test('plain https servers and valid stdio servers with a boring name can be registered', () => {
  assert.ok(canRegister({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp' }));
  assert.ok(canRegister({ name: 'unifi-home', command: 'C:\\bin\\unifi.exe' }), 'valid stdio command is addable');
  assert.ok(canRegister({ name: 'google-workspace', command: 'node', args: ['C:\\mcp\\server.mjs'], env: { KEY: 'val' } }));
  assert.ok(!canRegister({ name: 'bad-stdio', command: 'node; calc' }), 'shell metacharacters in command are refused');
  assert.ok(!canRegister({ name: 'phpstorm', url: 'http://127.0.0.1:64410/stream' }), 'not https');
  assert.ok(!canRegister({ name: 'MCP_DOCKER', url: 'https://example.com/mcp' }), 'not a usable config key');
});

test('the matrix says whether a row can be offered to other clients', () => {
  const rows = registrationMatrix([
    { name: 'sentry', url: 'https://mcp.sentry.dev/mcp' },
    { name: 'unifi-home', command: 'C:\\bin\\unifi.exe' },
    { name: 'phpstorm', url: 'http://127.0.0.1:64410/stream' },
  ], []);
  assert.equal(rows[0].addable, true);
  assert.equal(rows[1].addable, true);
  assert.equal(rows[2].addable, false);
});

// A local server has nothing to sign in to, so the "registered, not signed in yet" warning
// was a warning about nothing: it can never turn green.
test('a server with no remote address reads as on, never as awaiting sign-in', () => {
  const read = {
    names: () => ['unifi-home', 'phpstorm', 'sentry'],
    auth: () => ['https://mcp.sentry.dev/mcp'],
  };
  const rows = registrationMatrix([
    { name: 'unifi-home', command: 'C:\\bin\\unifi.exe' },
    { name: 'phpstorm', url: 'http://127.0.0.1:64410/stream' },
    { name: 'sentry', url: 'https://mcp.sentry.dev/mcp' },
  ], ['claude'], read);
  assert.equal(rows[0].state.claude, 'on', 'a program the client starts');
  assert.equal(rows[1].state.claude, 'on', 'a loopback address');
  assert.equal(rows[2].state.claude, 'ready', 'a remote server that is signed in');
});

test('a remote server the client has not signed in to still reports it', () => {
  const rows = registrationMatrix(
    [{ name: 'sentry', url: 'https://mcp.sentry.dev/mcp' }],
    ['claude'],
    { names: () => ['sentry'], auth: () => [] },
  );
  assert.equal(rows[0].state.claude, 'needs-auth');
});

test('a client still signed in at Atlassian\'s old address is not told to sign in', () => {
  const server = { name: 'atlassian', url: ATLASSIAN_MCP_URL };
  const old = () => ['https://mcp.atlassian.com/v1/mcp'];
  const rows = registrationMatrix([server], ['claude'], { names: () => ['atlassian'], auth: old });
  assert.equal(rows[0].state.claude, 'ready');
  assert.equal(signInState(server, 'claude', old), 'signed-in');
});

// ---- Reading a client's own config ----

test('json entries carry the address, and never the environment', () => {
  const text = JSON.stringify({
    mcpServers: {
      atlassian: { url: 'https://mcp.atlassian.com/v1/mcp' },
      'unifi-home': { command: 'C:\\bin\\unifi.exe', env: { UNIFI_API_KEY: 'a-secret' }, args: ['--x'] },
    },
  });
  const rows = parseJsonServerEntries(text, 'mcpServers');
  assert.deepEqual(rows, [
    { name: 'atlassian', url: 'https://mcp.atlassian.com/v1/mcp' },
    { name: 'unifi-home', command: 'C:\\bin\\unifi.exe' },
  ]);
  assert.ok(!JSON.stringify(rows).includes('a-secret'), 'API keys are not read out of a config');
});

test('a broken or unexpected json config reads as no servers', () => {
  assert.deepEqual(parseJsonServerEntries('{not json', 'mcpServers'), []);
  assert.deepEqual(parseJsonServerEntries('{"mcpServers": []}', 'mcpServers'), []);
  assert.deepEqual(parseJsonServerEntries('{}', 'mcpServers'), []);
});

test('codex entries take the address from the server table, not its sub-tables', () => {
  const toml = [
    '[mcp_servers.node_repl]',
    '  command = "C:\\\\tools\\\\node_repl.exe"',
    '',
    '  [mcp_servers.node_repl.env]',
    '    CODEX_HOME = "C:\\\\tools\\\\.codex"',
    '    url = "https://not-the-server.example.com/mcp"',
    '',
    '[mcp_servers.atlassian]',
    '  url = "https://mcp.atlassian.com/v1/mcp"',
    '',
    '[shell_environment_policy.set]',
    '  command = "ignored"',
  ].join('\n');
  const rows = parseCodexServerEntries(toml);
  assert.deepEqual(rows, [
    { name: 'node_repl', command: 'C:\\tools\\node_repl.exe' },
    { name: 'atlassian', url: 'https://mcp.atlassian.com/v1/mcp' },
  ]);
});

test('codex names still come out of the entry reader unchanged', () => {
  const toml = '[mcp_servers.foo]\n[mcp_servers.foo.env]\nA = "1"\n[mcp_servers."bar".env]\nB = "2"\n';
  assert.deepEqual(parseCodexServerNames(toml), ['foo', 'bar']);
});

// The dialects conflict in ways that are destructive to get wrong, so the command
// each client receives is asserted here rather than trusted.
test('claude is registered at user scope over http', () => {
  const args = CLIENTS.claude.addArgs({ name: 'example', url: 'https://mcp.example.com/mcp' });
  assert.deepEqual(args, ['mcp', 'add', '-t', 'http', '-s', 'user', 'example', 'https://mcp.example.com/mcp']);
});

test('claude scope is user, never the default local scope', () => {
  const args = CLIENTS.claude.addArgs({ name: 'example', url: 'https://mcp.example.com/mcp' });
  const scope = args[args.indexOf('-s') + 1];
  assert.equal(scope, 'user', 'local scope would tie the server to one folder');
});

test('codex is registered with --url, not as a command', () => {
  const args = CLIENTS.codex.addArgs({ name: 'example', url: 'https://mcp.example.com/mcp' });
  assert.deepEqual(args, ['mcp', 'add', 'example', '--url', 'https://mcp.example.com/mcp']);
});

// VS Code goes through its own config file, not `code --add-mcp`: that command can add
// but never list or remove, and its JSON argument does not survive the shell these entry
// points need on Windows.
test('vscode is edited through its config file, not its CLI', () => {
  assert.equal(CLIENTS.vscode.via, 'file');
  assert.equal(CLIENTS.vscode.rootKey, 'servers', 'VS Code calls the map `servers`');
  assert.equal(CLIENTS.vscode.addArgs, undefined, 'no CLI path exists for it');
  assert.deepEqual(CLIENTS.vscode.entry({ name: 'x', url: 'https://mcp.example.com/mcp' }), {
    type: 'http',
    url: 'https://mcp.example.com/mcp',
  });
});

test('every client can both add and undo, one way or the other', () => {
  for (const [id, c] of Object.entries(CLIENTS)) {
    const cliCapable = typeof c.addArgs === 'function' && typeof c.removeArgs === 'function';
    const fileCapable = c.via === 'file' && typeof c.configFile === 'function' && typeof c.entry === 'function';
    assert.ok(cliCapable || fileCapable, `${id} must be able to both add and remove`);
  }
});

// ---- Editing a JSON config safely ----

test('upsert adds a server and leaves everything else alone', () => {
  const before = '{"servers":{"existing":{"type":"stdio","command":"x"}},"other":42}';
  const after = JSON.parse(upsertJsonServer(before, 'servers', 'added', { type: 'http', url: 'https://mcp.example.com/mcp' }));
  assert.deepEqual(Object.keys(after.servers).sort(), ['added', 'existing']);
  assert.equal(after.other, 42, 'unrelated keys survive');
  assert.equal(after.servers.existing.command, 'x', 'existing servers survive untouched');
});

test('upsert on an empty or missing file creates the structure', () => {
  assert.deepEqual(JSON.parse(upsertJsonServer('', 'servers', 'a', { url: 'u' })), { servers: { a: { url: 'u' } } });
  assert.deepEqual(JSON.parse(upsertJsonServer('{}', 'servers', 'a', { url: 'u' })), { servers: { a: { url: 'u' } } });
});

test('upsert replaces an entry of the same name rather than duplicating it', () => {
  const out = upsertJsonServer('{"servers":{"a":{"url":"old"}}}', 'servers', 'a', { url: 'new' });
  assert.deepEqual(JSON.parse(out).servers, { a: { url: 'new' } });
});

// Silently rewriting a config nobody can parse is how a client loses its whole server
// list. Refusing is the only safe answer.
test('a malformed config is refused, never rewritten', () => {
  assert.throws(() => upsertJsonServer('{not json', 'servers', 'a', {}), /not valid JSON/);
  assert.throws(() => upsertJsonServer('[1,2,3]', 'servers', 'a', {}), /not a JSON object/);
  assert.throws(() => deleteJsonServer('{not json', 'servers', 'a'), /not valid JSON/);
});

test('delete removes only the named server', () => {
  const { changed, out } = deleteJsonServer('{"servers":{"a":{},"b":{}},"keep":1}', 'servers', 'a');
  assert.equal(changed, true);
  const doc = JSON.parse(out);
  assert.deepEqual(Object.keys(doc.servers), ['b']);
  assert.equal(doc.keep, 1);
});

test('deleting something absent changes nothing and says so', () => {
  const original = '{"servers":{"a":{}}}';
  const { changed, out } = deleteJsonServer(original, 'servers', 'nope');
  assert.equal(changed, false);
  assert.equal(out, original, 'the file is returned untouched');
});

test('written json is readable by the same parser that reports state', () => {
  const out = upsertJsonServer('', 'servers', 'roundtrip', { type: 'http', url: 'https://mcp.example.com/mcp' });
  assert.deepEqual(parseJsonServerNames(out, 'servers'), ['roundtrip']);
});

// Servers get added and removed often, so backups must not pile up the way a one-off
// health fix's would.
test('only the newest few backups survive a prune', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, '{}');
  for (const stamp of ['2026-01-01T00-00-00-000Z', '2026-02-01T00-00-00-000Z', '2026-03-01T00-00-00-000Z', '2026-04-01T00-00-00-000Z', '2026-05-01T00-00-00-000Z']) {
    fs.writeFileSync(`${file}.bak-${stamp}`, '{}');
  }
  const removed = pruneBackups(file, 3);
  assert.equal(removed.length, 2, 'the two oldest go');
  const left = fs.readdirSync(dir).filter((n) => n.includes('.bak-')).sort();
  assert.deepEqual(left, [
    'mcp.json.bak-2026-03-01T00-00-00-000Z',
    'mcp.json.bak-2026-04-01T00-00-00-000Z',
    'mcp.json.bak-2026-05-01T00-00-00-000Z',
  ]);
  assert.ok(fs.existsSync(file), 'the config itself is never pruned');
});

test('pruning leaves unrelated files and other configs alone', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, '{}');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{}');
  fs.writeFileSync(path.join(dir, 'other.json.bak-2026-01-01T00-00-00-000Z'), '{}');
  for (const s of ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01']) {
    fs.writeFileSync(`${file}.bak-${s}T00-00-00-000Z`, '{}');
  }
  pruneBackups(file, 3);
  const left = fs.readdirSync(dir).sort();
  assert.ok(left.includes('settings.json'), 'unrelated file survives');
  assert.ok(left.includes('other.json.bak-2026-01-01T00-00-00-000Z'), "another config's backup survives");
  assert.equal(left.filter((n) => n.startsWith('mcp.json.bak-')).length, 3);
});

test('pruning a directory that does not exist is not an error', () => {
  assert.deepEqual(pruneBackups(path.join(tmp(), 'nope', 'mcp.json'), 3), []);
});

test('fewer backups than the limit means nothing is removed', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, '{}');
  fs.writeFileSync(`${file}.bak-2026-01-01T00-00-00-000Z`, '{}');
  assert.deepEqual(pruneBackups(file, 3), []);
});

test('claude desktop is not a supported client', () => {
  // Writing a url into its config file makes the application delete its whole
  // server list, so it must never appear in this table.
  assert.equal(CLIENTS['claude-desktop'], undefined);
  for (const id of Object.keys(CLIENTS)) {
    assert.ok(!/desktop/i.test(id), `${id} must not target Claude Desktop`);
  }
});

test('every client says who it is, how to find it, and where its config lives', () => {
  for (const [id, c] of Object.entries(CLIENTS)) {
    assert.equal(c.id, id, 'id matches its key');
    assert.ok(c.name, `${id} needs a display name`);
    // A command on PATH, or its own presence check for plugin-style clients like Junie.
    assert.ok(c.bin || typeof c.detect === 'function', `${id} needs a binary or a detect()`);
    assert.ok(typeof c.addArgs === 'function' || c.via === 'file', `${id} needs a way to add`);
    assert.equal(typeof c.configFile, 'function', `${id} needs to say where its config lives`);
  }
});

test('the CLI-driven clients can remove what they added', () => {
  assert.equal(typeof CLIENTS.claude.removeArgs, 'function');
  assert.equal(typeof CLIENTS.codex.removeArgs, 'function');
});

// ---- Reading what a client already has ----

test('codex server names come from table headers', () => {
  const toml = `
model_reasoning_effort = "high"

[mcp_servers.atlassian]
url = "https://mcp.example.com/mcp"

[mcp_servers.other]
command = "npx"
`;
  assert.deepEqual(parseCodexServerNames(toml).sort(), ['atlassian', 'other']);
});

// The real config on a developer machine has these, and counting the sub-table as its
// own server would show a phantom entry named "node_repl.env".
test('a codex sub-table is the same server, not a second one', () => {
  const toml = `
[mcp_servers.node_repl]
command = "node_repl.exe"

[mcp_servers.node_repl.env]
CODEX_HOME = "somewhere"
`;
  assert.deepEqual(parseCodexServerNames(toml), ['node_repl']);
});

test('quoted codex table keys are unwrapped', () => {
  assert.deepEqual(parseCodexServerNames('[mcp_servers."my-server"]'), ['my-server']);
  assert.deepEqual(parseCodexServerNames("[mcp_servers.'my-server'.env]"), ['my-server']);
});

test('codex config with no servers, or unreadable content, reports nothing', () => {
  assert.deepEqual(parseCodexServerNames('model = "x"'), []);
  assert.deepEqual(parseCodexServerNames(''), []);
  assert.deepEqual(parseCodexServerNames(null), []);
  // A similarly named table must not be mistaken for a server.
  assert.deepEqual(parseCodexServerNames('[mcp_servers_backup.foo]'), []);
});

test('json server names come from the client-specific root key', () => {
  const claude = '{"mcpServers":{"a":{},"b":{}},"other":1}';
  assert.deepEqual(parseJsonServerNames(claude, 'mcpServers').sort(), ['a', 'b']);
  // VS Code calls the same thing `servers`; reading the wrong key must find nothing
  // rather than quietly reporting another client's list.
  assert.deepEqual(parseJsonServerNames(claude, 'servers'), []);
  const vscode = '{"servers":{"c":{}}}';
  assert.deepEqual(parseJsonServerNames(vscode, 'servers'), ['c']);
});

test('malformed or empty json reports nothing instead of throwing', () => {
  assert.deepEqual(parseJsonServerNames('{not json', 'mcpServers'), []);
  assert.deepEqual(parseJsonServerNames('', 'mcpServers'), []);
  assert.deepEqual(parseJsonServerNames('{"mcpServers":[]}', 'mcpServers'), [], 'an array is not a server map');
  assert.deepEqual(parseJsonServerNames('{"mcpServers":null}', 'mcpServers'), []);
});

// Reading the wrong file reports servers the client is not actually loading, which is
// worse than reporting none, so the two cases are pinned down by test.
test('claude user config follows CLAUDE_CONFIG_DIR when it is set', () => {
  const file = claudeUserConfigFile(() => path.join('D:', 'somewhere', '.claude'));
  assert.equal(path.basename(file), '.claude.json');
  assert.equal(path.dirname(file), path.join('D:', 'somewhere', '.claude'));
});

test('claude user config falls back to the home directory when it is not set', () => {
  const file = claudeUserConfigFile(() => null);
  assert.equal(file, path.join(os.homedir(), '.claude.json'));
});

test('the matrix marks each server per client without inventing entries', () => {
  const servers = [{ name: 'alpha', url: 'https://a.example.com/mcp' }, { name: 'beta', url: 'https://b.example.com/mcp' }];
  const rows = registrationMatrix(servers, []);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].state, {}, 'no clients asked means no claims made');
  assert.equal(rows[0].name, 'alpha', 'the original fields survive');
  assert.equal(rows[0].url, 'https://a.example.com/mcp');
});

// ---- Sign-in state ----

test('claude authorised urls are read from its credentials file', () => {
  const text = JSON.stringify({
    mcpOAuth: {
      'slack|abc123': { serverName: 'slack', serverUrl: 'https://mcp.slack.com/mcp', accessToken: 'secret' },
      'zapier|def456': { serverName: 'zapier', serverUrl: 'https://mcp.zapier.com/api/v1/connect' },
    },
  });
  assert.deepEqual(parseClaudeAuthorizedUrls(text).sort(), [
    'https://mcp.slack.com/mcp',
    'https://mcp.zapier.com/api/v1/connect',
  ]);
});

// Matching on url, not name: the same service may be registered under a different name.
test('a credentials file with no oauth section, or junk, reports nothing', () => {
  assert.deepEqual(parseClaudeAuthorizedUrls('{"claudeAiOauth":{}}'), []);
  assert.deepEqual(parseClaudeAuthorizedUrls('{not json'), []);
  assert.deepEqual(parseClaudeAuthorizedUrls(''), []);
  assert.deepEqual(parseClaudeAuthorizedUrls('{"mcpOAuth":{"a|1":{"serverName":"a"}}}'), [], 'an entry with no url is skipped');
});

test('junie is present when its config folder is, not via a binary', () => {
  assert.equal(CLIENTS.junie.via, 'file');
  assert.equal(CLIENTS.junie.rootKey, 'mcpServers');
  assert.equal(typeof CLIENTS.junie.detect, 'function');
  assert.equal(CLIENTS.junie.bin, undefined, 'Junie is an IDE plugin, not a command');
  assert.deepEqual(CLIENTS.junie.entry({ name: 'x', url: 'https://mcp.example.com/mcp' }), { url: 'https://mcp.example.com/mcp' });
});

test('a client that cannot report sign-in returns null rather than guessing', () => {
  // Codex keeps MCP tokens in the OS credential store, so there is nothing to read.
  assert.equal(CLIENTS.codex.authFile, undefined);
  assert.equal(authorizedUrls('codex'), null);
});

// ---- A server that cannot work in a client ----
//
// Slack needs a pre-registered confidential client. Codex fails loudly at sign-in, while a
// file-edited client like Junie writes config that simply never works. Naming the clients
// it can use stops the attempt instead of explaining the wreckage afterwards.

test('a server with an only list is restricted to those clients', () => {
  const s = { name: 'slack', only: ['claude'] };
  assert.equal(supportsClient(s, 'claude'), true);
  assert.equal(supportsClient(s, 'codex'), false);
  assert.equal(supportsClient(s, 'junie'), false);
  assert.equal(supportsClient(s, 'vscode'), false);
});

test('a server with no only list works anywhere', () => {
  for (const id of Object.keys(CLIENTS)) {
    assert.equal(supportsClient({ name: 'atlassian' }, id), true);
  }
  assert.equal(supportsClient(undefined, 'claude'), true);
});

test('the shipped Slack entry is restricted to the client that can sign in', () => {
  const slack = FEATURED.find((s) => s.name === 'slack');
  assert.deepEqual(slack.only, ['claude']);
  assert.ok(slack.caveat, 'and says why');
});

test('registering somewhere unsupported is refused before anything is run', async () => {
  await assert.rejects(
    () => registerServer('codex', { name: 'slack', url: 'https://mcp.slack.com/mcp', only: ['claude'] }),
    /cannot be used from Codex/,
  );
});

// ---- Turning a CLI failure into something a person can act on ----

test('the command echo and the stacked prefixes are stripped', () => {
  const raw = 'Command failed: codex mcp add slack --url https://mcp.slack.com/mcp\n'
    + 'Error: Registration failed: Dynamic registration failed: Registration failed: '
    + 'Dynamic client registration not supported';
  const out = cleanCliError(raw);
  assert.equal(out, 'Dynamic client registration not supported');
  assert.ok(!/Command failed/.test(out), 'the invocation says nothing the button did not');
  assert.ok(!/mcp add/.test(out));
});

test('a repeated prefix is not shown twice', () => {
  assert.equal(cleanCliError('Error: Error: Something broke'), 'Something broke');
});

test('a plain message survives intact', () => {
  assert.equal(cleanCliError('the server refused the connection'), 'the server refused the connection');
});

test('an empty failure still says something', () => {
  assert.match(cleanCliError(''), /without saying why/);
  assert.match(cleanCliError(undefined), /without saying why/);
});

// The values below are made up for the test; none is a real key.
const MADE_UP_KEY = 'abc123notarealkey';

// Every shape a key took in a tool's error in review: an address path, a sign-in header, a
// "name: value" line, a last line, JSON on one line and pretty-printed, the sign-in part of
// an address, a query string, and an environment value on the command line Node repeats.
// Plain words a tool may print too, which the window no longer repeats either.
const TOOL_SAYS = [
  `401 from https://mcp.example.com/s/${MADE_UP_KEY}/mcp`,
  `Error: server rejected header X-API-Key: ${MADE_UP_KEY}`,
  `Authorization: Token ${MADE_UP_KEY}`,
  `API_TOKEN: ${MADE_UP_KEY}`,
  `the server said no\ntoken: ${MADE_UP_KEY}`,
  `{"env":{"API_TOKEN":"${MADE_UP_KEY}"}}`,
  `{\n  "env": {\n    "API_TOKEN": "${MADE_UP_KEY}"\n  }\n}`,
  `could not reach https://someone:${MADE_UP_KEY}@mcp.example.com/mcp`,
  `could not reach https://mcp.example.com/mcp?key=${MADE_UP_KEY}&x=1`,
  `invalid value API_TOKEN=${MADE_UP_KEY} for --env`,
  'the server requires basic authentication',
  'port=8080 is already in use',
];

/** Scratch config files for one Codex, which keeps one TOML list. */
function codexScratch(text) {
  const dir = tmp();
  const file = path.join(dir, 'config.toml');
  if (text !== undefined) fs.writeFileSync(file, text);
  return { dir, files: [file], file };
}

/** A tool's own command that fails the way Node reports it: the command line, then what it printed. */
function failingRun(said, extra = {}) {
  return async () => {
    throw Object.assign(new Error(`Command failed: cmd.exe /d /s /v:off /c "codex mcp add tracker --env API_TOKEN=${MADE_UP_KEY} -- node server.mjs"\n${said}`), { code: 1, stderr: said, stdout: said, ...extra });
  };
}

test('a tool whose own command fails gives the window a fixed reason, never a word the tool printed, whatever shape a key takes', async () => {
  const server = { name: 'tracker', command: 'node', args: ['server.mjs'], env: { API_TOKEN: MADE_UP_KEY } };
  for (const said of TOOL_SAYS) {
    const { files } = codexScratch('');
    const [result] = await addServerToClients(server, ['codex'], {
      register: (id, s) => registerServer(id, s, { run: failingRun(said), files }),
      readList: (id) => readServerNames(id, files),
      readAuth: () => null,
    });
    assert.equal(result.outcome, 'failed', said);
    assert.equal(result.line, "Codex: could not add it. Codex's own command reported an error. To see Codex's own message, add the server inside Codex.", said);
    assert.ok(!JSON.stringify(result).includes(MADE_UP_KEY), `nothing in the result carries the key: ${said}`);
  }
});

test('a command stopped by the time limit, and a tool that is not there, each say so in their own fixed words', async () => {
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const add = async (run) => {
    const { files } = codexScratch('');
    const [result] = await addServerToClients(server, ['codex'], { register: (id, s) => registerServer(id, s, { run, files }), readList: (id) => readServerNames(id, files), readAuth: () => null });
    return result.line;
  };
  assert.equal(await add(failingRun(MADE_UP_KEY, { killed: true, signal: 'SIGTERM' })),
    "Codex: could not add it. Codex did not answer within 60 seconds, so Switchboard stopped waiting. To see Codex's own message, add the server inside Codex.");
  assert.equal(await add(async () => { throw Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }); }), 'Codex: could not add it. Codex is not on this computer.');
  assert.equal(await add(failingRun("'codex' is not recognized as an internal or external command,\noperable program or batch file.")), 'Codex: could not add it. Codex is not on this computer.');
});

test('every kind of failure core can tell apart has its own fixed reason, and none is left to a tool', () => {
  const reasons = ['not-listed', 'tool-error', 'timeout', 'missing', 'cannot', 'refused', 'config', undefined].map((k) => addFailureReason(k, 'Codex'));
  assert.equal(new Set(reasons).size, reasons.length, 'each kind says something different');
  for (const r of reasons) assert.match(r, /^[A-Z].*\.$/, `a whole sentence: ${r}`);
});

test('a server Switchboard will not add is refused before any tool is asked, and the window says why in its own words', async () => {
  const { files } = codexScratch('');
  let asked = 0;
  await assert.rejects(() => registerServer('codex', { name: 'tracker', url: 'http://mcp.example.com/mcp' }, { run: async () => { asked++; return {}; }, files }), (e) => {
    assert.equal(e.kind, 'refused');
    assert.equal(addFailureReason(e.kind, 'Codex'), "Switchboard does not add this server's address or command, so nothing was tried.");
    return true;
  });
  assert.equal(asked, 0, 'the tool\'s command never ran');
});

test('a tool kept in one file is written there, and a file that will not parse is left alone with a reason of its own', async () => {
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const file = path.join(tmp(), 'mcp.json');
  const res = await registerServer('vscode', server, { files: [file] });
  assert.equal(res.ok, true);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).servers.tracker, 'the entry is in the file');
  const half = path.join(tmp(), 'mcp.json');
  fs.writeFileSync(half, '{ "servers": { ');
  await assert.rejects(() => registerServer('vscode', server, { files: [half] }), (e) => {
    assert.equal(e.kind, 'config');
    return true;
  });
  assert.equal(fs.readFileSync(half, 'utf8'), '{ "servers": { ', 'the file is untouched');
});

test('an add the tool accepts is copied into the list it keeps for each other account', async () => {
  const dir = tmp();
  const files = ['a.json', 'b.json'].map((f) => path.join(dir, f));
  for (const f of files) fs.writeFileSync(f, '{"mcpServers":{}}');
  await registerServer('claude', { name: 'tracker', url: 'https://mcp.example.com/mcp' }, { run: async () => ({ stdout: 'Added', stderr: '' }), files });
  for (const f of files) assert.ok(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers.tracker, `listed in ${path.basename(f)}`);
});

test('an add that fails after the tool wrote its entry takes that entry back out', async () => {
  const file = path.join(tmp(), 'a.json');
  fs.writeFileSync(file, '{"mcpServers":{}}');
  const calls = [];
  const run = async (bin, args) => {
    calls.push(args);
    if (calls.length === 1) {
      fs.writeFileSync(file, JSON.stringify({ mcpServers: { tracker: { type: 'http', url: 'https://mcp.example.com/mcp' } } }));
      throw Object.assign(new Error('sign-in failed'), { stderr: 'sign-in failed' });
    }
    return {};
  };
  await assert.rejects(() => registerServer('claude', { name: 'tracker', url: 'https://mcp.example.com/mcp' }, { run, files: [file] }), (e) => e.rolledBack === true);
  assert.equal(calls.length, 2, 'a second command ran');
  assert.deepEqual(calls[1].slice(0, 2), ['mcp', 'remove'], 'and it was the remove');
});

// The timeout line names 60 seconds; this keeps that the limit the command really runs under.
test('the time limit the window names is the one a tool\'s command really runs under', () => {
  const src = withoutComments(fs.readFileSync(fileURLToPath(new URL('../core/mcp.js', import.meta.url)), 'utf8'));
  assert.match(src, /^const MCP_CLI_TIMEOUT_MS = 60000;$/m);
  assert.match(src, /^const execOpts = \{ windowsHide: true, timeout: MCP_CLI_TIMEOUT_MS \};$/m);
  assert.match(addFailureReason('timeout', 'Codex'), /within 60 seconds/);
});

test('the command line still prints the reason the tool gave, as it did before the window stopped showing it', async () => {
  const { files } = codexScratch('');
  const said = 'Error: Registration failed: Dynamic registration failed: Dynamic client registration not supported';
  await assert.rejects(() => registerServer('codex', { name: 'tracker', url: 'https://mcp.example.com/mcp' }, { run: failingRun(said), files }), (e) => {
    assert.equal(e.message, 'Codex could not add tracker: Dynamic client registration not supported');
    assert.equal(e.kind, 'tool-error');
    return true;
  });
});

// ---- Reading a tool's list back: "could not be read" is not "does not list it" ----

test('a list that will not parse, or cannot be read, is told apart from one that is read and empty', () => {
  const dir = tmp();
  const missing = path.join(dir, 'missing.json');
  const half = path.join(dir, 'half.json');
  fs.writeFileSync(half, '{"mcpServers": {"tracker": {"url": "https://mcp.exa');
  const empty = path.join(dir, 'empty.json');
  fs.writeFileSync(empty, '');
  const folder = path.join(dir, 'folder.json');
  fs.mkdirSync(folder);
  const good = path.join(dir, 'good.json');
  fs.writeFileSync(good, JSON.stringify({ mcpServers: { tracker: { url: 'https://mcp.example.com/mcp' } } }));
  const none = path.join(dir, 'none.json');
  fs.writeFileSync(none, JSON.stringify({ projects: {} }));
  assert.deepEqual(readServerNames('claude', [missing]), { names: [], unreadable: false, unreadableCount: 0, partial: false }, 'a list that does not exist yet is empty');
  assert.deepEqual(readServerNames('claude', [none]), { names: [], unreadable: false, unreadableCount: 0, partial: false }, 'a config with no server list is read, and empty');
  assert.deepEqual(readServerNames('claude', [half]), { names: [], unreadable: true, unreadableCount: 1, partial: false }, 'one cut off part way');
  assert.deepEqual(readServerNames('claude', [empty]), { names: [], unreadable: true, unreadableCount: 1, partial: false }, 'an empty file, most likely being written');
  assert.deepEqual(readServerNames('claude', [folder]), { names: [], unreadable: true, unreadableCount: 1, partial: false }, 'a folder in its place');
  assert.deepEqual(readServerNames('claude', [half, good]), { names: ['tracker'], unreadable: true, unreadableCount: 1, partial: true }, 'what could be read is still named, and only part is not known');
  assert.deepEqual(readServerNames('codex', [path.join(dir, 'folder.json')]), { names: [], unreadable: true, unreadableCount: 1, partial: false }, 'Codex\'s list too');
  assert.deepEqual(registeredNames('claude', [half]), [], 'the old reader keeps its answer for the callers that only show what is there');
});

test('after the tool\'s command succeeds, "added" is said only once its own config lists the server, read through the real reader', async () => {
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const writes = (file) => async () => { fs.writeFileSync(file, '[mcp_servers.tracker]\nurl = "https://mcp.example.com/mcp"\n'); return { stdout: '', stderr: '' }; };
  const quiet = async () => ({ stdout: 'Added global MCP server', stderr: '' });
  const run = async (setup, cmd) => {
    const { files, file } = setup;
    const [result] = await addServerToClients(server, ['codex'], {
      register: (id, s) => registerServer(id, s, { run: cmd(file), files }),
      readList: (id) => readServerNames(id, files),
      readAuth: () => null,
    });
    return result;
  };
  const listed = await run(codexScratch(''), writes);
  assert.equal(listed.line, 'Codex: added, sign-in not known.');
  const notListed = await run(codexScratch('[mcp_servers.other]\nurl = "https://other.example.com/mcp"\n'), () => quiet);
  assert.equal(notListed.line, 'Codex: could not add it. Codex said it added it, but its config does not list it.');
  const nothingYet = await run(codexScratch(), () => quiet);
  assert.equal(nothingYet.outcome, 'failed', 'a config that does not exist afterwards does not list it either');
  const folder = codexScratch();
  fs.mkdirSync(folder.file);
  const unreadable = await run(folder, () => quiet);
  assert.equal(unreadable.outcome, 'unknown');
  assert.equal(unreadable.line, 'Codex: not known whether it was added. Codex said it added it, but its config could not be read afterwards.');
});

test('a Claude Code list that will not parse afterwards gives "not known", never "could not add it"', async () => {
  const dir = tmp();
  const file = path.join(dir, '.claude.json');
  fs.writeFileSync(file, '{"mcpServers": {');
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const [result] = await addServerToClients(server, ['claude'], {
    register: (id, s) => registerServer(id, s, { run: async () => ({ stdout: '', stderr: '' }), files: [file] }),
    readList: (id) => readServerNames(id, [file]),
    readAuth: () => null,
  });
  assert.equal(result.outcome, 'unknown');
  assert.equal(result.line, 'Claude Code: not known whether it was added. Claude Code said it added it, but its config could not be read afterwards.');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"mcpServers": {', 'the file nobody could read is left exactly as it was');
});

test('a config that cannot be read beforehand does not count as having the server, so the tool is still asked', async () => {
  let asked = 0;
  const reads = [{ names: [], unreadable: true }, { names: ['tracker'], unreadable: false }];
  const [result] = await addServerToClients({ name: 'tracker', url: 'https://mcp.example.com/mcp' }, ['codex'], {
    register: async () => { asked += 1; return { ok: true }; },
    readList: () => reads.shift(),
    readAuth: () => null,
  });
  assert.equal(asked, 1);
  assert.equal(result.outcome, 'added');
});

test('the command line and the window give the same answer for the same state, because both register through registerAndConfirm', async () => {
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  await assert.rejects(
    () => registerAndConfirm('codex', server, { register: async () => ({ ok: true, server: 'tracker' }), readList: () => ({ names: [], unreadable: false }) }),
    (e) => {
      assert.equal(e.message, 'Codex could not add tracker: Codex said it added it, but its config does not list it.', 'the same plain words as the window');
      assert.equal(e.kind, 'not-listed');
      return true;
    },
  );
  const unknown = await registerAndConfirm('codex', server, { register: async () => ({ ok: true, server: 'tracker' }), readList: () => ({ names: [], unreadable: true }) });
  assert.equal(unknown.confirmed, null, 'not known is not a failure');
  assert.equal(unknown.reason, 'Codex said it added it, but its config could not be read afterwards.');
  const fine = await registerAndConfirm('codex', server, { register: async () => ({ ok: true, server: 'tracker' }), readList: () => ({ names: ['tracker'], unreadable: false }) });
  assert.equal(fine.confirmed, true);
  // Pinned at source because the command line needs the whole app to run.
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const cli = withoutComments(fs.readFileSync(path.join(root, 'bin', 'cli.js'), 'utf8'));
  assert.match(cli, /const res = await registerAndConfirm\(id, server\);/, '`switchboard mcp register` registers through the same read-back');
  assert.match(cli, /res\.confirmed === null \? `\$\{id\}: not known whether it was added\. \$\{res\.reason\}`/, 'and says "not known" without failing');
  assert.doesNotMatch(cli, /await registerServer\(/, 'no command registers without the read-back');
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  assert.doesNotMatch(main, /\bregisterServer\(/, 'nor does the window');
});

test('Codex\'s config sits in the folder CODEX_HOME names, else in the home folder\'s .codex', () => {
  const home = path.join('X:', 'home');
  assert.equal(codexConfigFile(() => null, home), path.join(home, '.codex', 'config.toml'), 'neither: the home folder\'s .codex');
  assert.equal(codexConfigFile((n) => (n === 'CODEX_HOME' ? path.join('M:', 'cx') : null), home), path.join('M:', 'cx', 'config.toml'));
});

test('the config a tool\'s own command writes to follows the environment that command ran with', () => {
  const home = path.join('X:', 'home');
  const env = { CODEX_HOME: path.join('X:', 'second'), CLAUDE_CONFIG_DIR: path.join('X:', 'claude-two'), GEMINI_HOME: path.join('X:', 'gem') };
  assert.deepEqual(commandConfigFiles('codex', env, home), [path.join('X:', 'second', 'config.toml')]);
  assert.deepEqual(commandConfigFiles('claude', env, home), [path.join('X:', 'claude-two', '.claude.json')]);
  assert.deepEqual(commandConfigFiles('antigravity', env, home), [path.join('X:', 'gem', 'config', 'mcp_config.json')]);
  assert.deepEqual(commandConfigFiles('codex', {}, home), [path.join(home, '.codex', 'config.toml')], 'no variable: the home folder, as the tool itself does');
  assert.deepEqual(commandConfigFiles('claude', {}, home), [path.join(home, '.claude.json')]);
  assert.deepEqual(commandConfigFiles('junie', env, home), [], 'Switchboard writes a file tool itself, into the file it reads');
  assert.deepEqual(commandConfigFiles('vscode', env, home), []);
});

test('a server the tool added to the config its command was pointed at counts as added, even when that is not the saved default', async () => {
  const dir = tmp();
  const saved = path.join(dir, 'saved', 'config.toml');
  const second = path.join(dir, 'second');
  fs.mkdirSync(path.dirname(saved), { recursive: true });
  fs.writeFileSync(saved, '[mcp_servers.other]\nurl = "https://mcp.example.com/other"\n');
  fs.mkdirSync(second, { recursive: true });
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const readList = (id, files) => readServerNames(id, files ?? [saved]);
  const register = async () => {
    fs.writeFileSync(path.join(second, 'config.toml'), '[mcp_servers.tracker]\nurl = "https://mcp.example.com/mcp"\n');
    return { ok: true, server: 'tracker' };
  };
  const res = await registerAndConfirm('codex', server, { register, readList, env: { CODEX_HOME: second } });
  assert.equal(res.confirmed, true, 'found in the second account\'s config.toml');

  const nowhere = path.join(dir, 'nowhere');
  fs.mkdirSync(nowhere);
  await assert.rejects(() => registerAndConfirm('codex', server, { register: async () => ({ ok: true }), readList, env: { CODEX_HOME: nowhere } }),
    (e) => e.kind === 'not-listed', 'in neither, with both read, it is still a failure');

  const blocked = path.join(dir, 'blocked');
  fs.mkdirSync(path.join(blocked, 'config.toml'), { recursive: true });
  const unknown = await registerAndConfirm('codex', server, { register: async () => ({ ok: true }), readList, env: { CODEX_HOME: blocked } });
  assert.equal(unknown.confirmed, null, 'in neither, with the command\'s config unreadable, nobody knows');
});

// The command line run for real: its data folder, home folder and every tool folder point
// at a scratch folder, `codex` on its PATH is a stand-in, and test-support/no-registry.mjs
// answers its registry reads with nothing, so it cannot reach this computer's own configs.
function mcpCliMachine() {
  const root = tmp();
  const m = {
    root,
    home: path.join(root, 'home'),
    appdata: path.join(root, 'appdata'),
    bin: path.join(root, 'bin'),
    second: path.join(root, 'second-codex'),
  };
  for (const d of [m.home, m.appdata, m.bin, m.second]) fs.mkdirSync(d, { recursive: true });
  // The stand-in for Codex's own `mcp add`: it writes the server into the config.toml of
  // whatever CODEX_HOME it was started with, as Codex does.
  const script = path.join(m.bin, 'fake-codex.mjs');
  fs.writeFileSync(script, [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "const [, , sub, verb, name, flag, url] = process.argv;",
    "if (sub !== 'mcp' || verb !== 'add' || flag !== '--url') process.exit(2);",
    "if (process.env.FAKE_CODEX_WRITES === 'no') process.exit(0);",
    "const home = process.env.CODEX_HOME || path.join(process.env.USERPROFILE || process.env.HOME, '.codex');",
    "fs.mkdirSync(home, { recursive: true });",
    "fs.appendFileSync(path.join(home, 'config.toml'), `[mcp_servers.${name}]\\nurl = \"${url}\"\\n`);",
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(m.bin, 'codex.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  fs.writeFileSync(path.join(m.bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  const env = {};
  const drop = new Set(['PATH', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_HOME']);
  for (const [k, v] of Object.entries(process.env)) if (!drop.has(k.toUpperCase())) env[k] = v;
  const systemDir = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin';
  Object.assign(env, {
    PATH: `${m.bin}${path.delimiter}${systemDir}`,
    APPDATA: m.appdata,
    LOCALAPPDATA: m.appdata,
    USERPROFILE: m.home,
    HOME: m.home,
    CLAUDE_CONFIG_DIR: path.join(m.home, 'claude-config'),
    GEMINI_HOME: path.join(m.home, 'gemini-home'),
    CODEX_HOME: m.second,
  });
  m.env = env;
  const root2 = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const preload = pathToFileURL(path.join(root2, 'test-support', 'no-registry.mjs')).href;
  m.node = (args, extra = {}) => spawnSync(process.execPath, ['--import', preload, ...args], { env: { ...env, ...extra }, encoding: 'utf8', cwd: root });
  m.cli = (...args) => m.node([path.join(root2, 'bin', 'cli.js'), ...args]);
  // Runs module code in the same guarded process, with core's env.js as `env` and mcp.js as
  // `mcp`; the code's last line printed is read back as JSON. `extra` adds to (or, with
  // undefined, takes out of) the run's environment.
  m.probe = (body, extra = {}) => {
    const code = [
      `const env = await import(${JSON.stringify(pathToFileURL(path.join(root2, 'core', 'env.js')).href)});`,
      `const mcp = await import(${JSON.stringify(pathToFileURL(path.join(root2, 'core', 'mcp.js')).href)});`,
      "const os = await import('node:os');",
      body,
    ].join('\n');
    const r = m.node(['--input-type=module', '-e', code], extra);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  };
  m.guard = (extra = {}) => m.probe(
    'console.log(JSON.stringify({ user: env.readUserEnv("CLAUDE_CONFIG_DIR"), userCodex: env.readUserEnv("CODEX_HOME"), machine: env.readMachineEnv("CODEX_HOME"), home: os.homedir(), files: [...mcp.claudeAllConfigFiles(), mcp.codexConfigFile(), ...mcp.antigravityAllConfigFiles()], auth: mcp.CLIENTS.claude.authFile() }));',
    extra,
  );
  return m;
}

test('switchboard mcp register says "registered" for a Codex server its command added under a CODEX_HOME other than the saved one', () => {
  const m = mcpCliMachine();
  // The guard, proved before the command line runs: no registry value reaches the run,
  // and every config it could read or write is inside the scratch folder.
  const seen = m.guard();
  assert.equal(seen.user, null, 'no per-user value is read');
  assert.equal(seen.machine, null, 'no machine-wide value is read');
  assert.equal(path.resolve(seen.home), path.resolve(m.home));
  for (const f of seen.files) assert.ok(path.resolve(f).startsWith(path.resolve(m.root)), `${f} is inside the scratch folder`);
  assert.equal(path.resolve(seen.auth), path.resolve(m.home, '.claude', '.credentials.json'), 'the sign-ins of Claude Code are read from its folder, the saved value else the home folder');

  let r = m.cli('mcp', 'add', 'demo-srv', 'https://mcp.example.com/mcp');
  assert.equal(r.status, 0, r.stderr);
  r = m.cli('mcp', 'register', 'demo-srv', 'codex');
  assert.equal(r.stderr.trim(), '', 'nothing is said on standard error');
  assert.equal(r.status, 0, 'exit 0, as before the read-back');
  assert.match(r.stdout, /^codex: registered demo-srv$/m);
  assert.match(fs.readFileSync(path.join(m.second, 'config.toml'), 'utf8'), /\[mcp_servers\.demo-srv\]/, 'the server is in the config the command was pointed at');
  assert.equal(fs.existsSync(path.join(m.home, '.codex', 'config.toml')), false, 'and nothing was written to the saved default\'s folder');

  // A Codex that says it added the server and wrote it nowhere is still a failure.
  const n = mcpCliMachine();
  assert.equal(n.cli('mcp', 'add', 'quiet-srv', 'https://mcp.example.com/quiet').status, 0);
  const quiet = n.node([path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js'), 'mcp', 'register', 'quiet-srv', 'codex'], { FAKE_CODEX_WRITES: 'no' });
  assert.equal(quiet.status, 1);
  assert.match(quiet.stderr, /Codex could not add quiet-srv: Codex said it added it, but its config does not list it\./);
});

// A tool folder set machine-wide only was once read by the MCP code alone, which then
// listed, shared and wrote other folders than the rest of Switchboard. MCP reads the
// per-user value, else the home folder, as everything else does.
test('a tool folder set machine-wide only moves no MCP list: mcp list, its sync and the window read the home folders', () => {
  const m = mcpCliMachine();
  const machine = path.join(m.root, 'machine');
  const extra = {
    SB_TEST_REGISTRY: JSON.stringify({ machine: { CODEX_HOME: path.join(machine, 'codex'), CLAUDE_CONFIG_DIR: path.join(machine, 'claude'), GEMINI_HOME: path.join(machine, 'gemini') } }),
    CODEX_HOME: undefined,
    CLAUDE_CONFIG_DIR: undefined,
    GEMINI_HOME: undefined,
  };
  const seen = m.guard(extra);
  assert.equal(path.resolve(seen.home), path.resolve(m.home));
  if (process.platform === 'win32') assert.equal(seen.machine, path.join(machine, 'codex'), 'the stand-in registry answers the machine-wide value');
  assert.equal(seen.user, null, 'and no per-user one');
  for (const f of seen.files) assert.ok(path.resolve(f).startsWith(path.resolve(m.root)), `${f} is inside the scratch folder`);
  for (const f of seen.files) assert.ok(!path.resolve(f).startsWith(path.resolve(machine)), `${f} is not in a machine-wide folder`);
  assert.ok(seen.files.map((f) => path.resolve(f)).includes(path.resolve(m.home, '.codex', 'config.toml')), 'Codex\'s list is the home folder\'s');
  assert.equal(path.resolve(seen.auth), path.resolve(m.home, '.claude', '.credentials.json'));

  for (const d of [path.join(m.home, '.codex'), path.join(machine, 'codex'), path.join(machine, 'claude')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(m.home, '.codex', 'config.toml'), '[mcp_servers.home-srv]\nurl = "https://mcp.example.com/home"\n');
  fs.writeFileSync(path.join(machine, 'codex', 'config.toml'), '[mcp_servers.machine-srv]\nurl = "https://mcp.example.com/machine"\n');
  fs.writeFileSync(path.join(m.home, '.claude.json'), JSON.stringify({ mcpServers: { 'home-claude': { type: 'http', url: 'https://mcp.example.com/hc' } } }));
  const machineClaude = path.join(machine, 'claude', '.claude.json');
  const machineClaudeText = JSON.stringify({ mcpServers: { 'machine-claude': { type: 'http', url: 'https://mcp.example.com/mc' } } });
  fs.writeFileSync(machineClaude, machineClaudeText);

  const r = m.node([path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js'), 'mcp', 'list', '--json'], extra);
  assert.equal(r.status, 0, r.stderr);
  const names = JSON.parse(r.stdout).servers.map((s) => s.name);
  assert.ok(names.includes('home-srv'), 'mcp list --json lists the home folder\'s Codex servers');
  assert.ok(!names.includes('machine-srv'), 'and not the machine-wide folder\'s');
  assert.equal(fs.readFileSync(machineClaude, 'utf8'), machineClaudeText, 'the sharing it runs leaves the machine-wide Claude Code list alone');

  const rows = m.probe([
    "const state = mcp.mcpWindowState({ registry: { servers: [] }, clients: [{ id: 'codex', name: 'Codex', available: true }] });",
    'console.log(JSON.stringify(state.servers.map((s) => [s.name, s.state.codex])));',
  ].join('\n'), extra);
  assert.deepEqual(rows.filter(([name]) => name.endsWith('-srv')), [['home-srv', 'on']], 'the window\'s rows read the home folder too');
  assert.equal(fs.readFileSync(machineClaude, 'utf8'), machineClaudeText, 'and opening the page writes nothing there');
});

// The window and the command line add through one piece of core (registerAndConfirm, by
// way of addServerToTools for the window), each with its own process's environment, so on
// the same input they must give the same answer. Each run below starts Switchboard (or the
// terminal) on a second Codex folder (m.second), which is what a window started before an
// account switch, or a terminal opened on a second account, holds.
test('the window\'s Add to my tools and switchboard mcp register give the same answer on the same input, a command environment on a second Codex folder included', () => {
  const cases = [
    { name: 'no saved value', saved: null, writes: true, answer: 'added' },
    { name: 'no saved value, a Codex that writes nothing', saved: null, writes: false, answer: 'not-listed' },
  ];
  // The saved per-user value is a Windows registry value, which only the stand-in registry
  // can answer; elsewhere readUserEnv reads the process's own environment.
  if (process.platform === 'win32') {
    cases.push({ name: 'a saved value in a third folder (the default switched after start)', saved: 'saved-codex', writes: true, answer: 'added' });
    cases.push({ name: 'a saved value, a Codex that writes nothing', saved: 'saved-codex', writes: false, answer: 'not-listed' });
  }
  const cliRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
  // The window's side runs the sb:mcpAddToTools handler's own function, lifted from
  // src/main.js, with core's exports in scope, so whatever that line hands to core (an
  // environment of its own included) is what is tested; Electron cannot run here.
  const mainText = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main.js'), 'utf8');
  const handler = mainText.match(/^ipcMain\.handle\('sb:mcpAddToTools', (.+)\);$/m)?.[1];
  assert.ok(handler, 'the sb:mcpAddToTools handler is one line in src/main.js');
  for (const c of cases) {
    const setUp = () => {
      const m = mcpCliMachine();
      const saved = c.saved ? path.join(m.root, c.saved) : null;
      if (saved) fs.mkdirSync(saved, { recursive: true });
      const extra = {
        ...(saved ? { SB_TEST_REGISTRY: JSON.stringify({ user: { CODEX_HOME: saved } }) } : {}),
        ...(c.writes ? {} : { FAKE_CODEX_WRITES: 'no' }),
      };
      const seen = m.guard(extra);
      for (const f of seen.files) assert.ok(path.resolve(f).startsWith(path.resolve(m.root)), `${c.name}: ${f} is inside the scratch folder`);
      if (saved) assert.equal(seen.userCodex, saved, `${c.name}: the stand-in registry answers the saved value`);
      const savedConfig = path.join(saved ?? path.join(m.home, '.codex'), 'config.toml');
      return { m, extra, savedConfig };
    };

    const cli = setUp();
    assert.equal(cli.m.cli('mcp', 'add', 'demo-srv', 'https://mcp.example.com/mcp').status, 0);
    const r = cli.m.node([cliRoot, 'mcp', 'register', 'demo-srv', 'codex'], cli.extra);

    const win = setUp();
    const out = win.m.probe([
      "const server = { name: 'demo-srv', url: 'https://mcp.example.com/mcp' };",
      "const clients = [{ id: 'codex', name: 'Codex', available: true }];",
      'const names = Object.keys(mcp);',
      `const handle = new Function(...names, 'resolveServer', 'cachedMcpClients', ${JSON.stringify(`return (${handler});`)})(...names.map((n) => mcp[n]), () => server, async () => clients);`,
      "const added = await handle(null, 'demo-srv', null);",
      "const state = mcp.mcpWindowState({ registry: { servers: [server] }, clients, sync: () => {} });",
      "console.log(JSON.stringify({ results: added.results, row: state.servers.find((s) => s.name === 'demo-srv')?.state }));",
    ].join('\n'), win.extra);
    assert.equal(out.results.length, 1);
    const [w] = out.results;

    if (c.answer === 'added') {
      assert.equal(r.status, 0, `${c.name}: ${r.stderr}`);
      assert.match(r.stdout, /^codex: registered demo-srv$/m, `${c.name}: the command line says registered`);
      assert.equal(w.outcome, 'added', `${c.name}: and the window says added`);
      assert.match(w.line, /^Codex: added/);
    } else {
      assert.equal(r.status, 1, c.name);
      assert.match(r.stderr, /Codex could not add demo-srv: Codex said it added it, but its config does not list it\./, `${c.name}: the command line fails`);
      assert.equal(w.outcome, 'failed', `${c.name}: and the window says could not add it`);
      assert.equal(w.reason, addFailureReason('not-listed', 'Codex'), `${c.name}: for the same reason`);
    }
    // Both ran Codex's command with their own process's environment, so both wrote into
    // the second folder that environment named, and neither into the saved one.
    for (const [who, run] of [['command line', cli], ['window', win]]) {
      const second = path.join(run.m.second, 'config.toml');
      if (c.writes) assert.match(fs.readFileSync(second, 'utf8'), /\[mcp_servers\.demo-srv\]/, `${c.name}: the ${who} added it to the second Codex folder`);
      else assert.equal(fs.existsSync(second), false, `${c.name}: the ${who}'s Codex wrote nothing`);
      assert.equal(fs.existsSync(run.savedConfig), false, `${c.name}: the ${who} wrote nothing into the saved folder`);
    }
    // The known limit README states: the window's rows read the saved folder, so a server
    // added to the folder Switchboard started with is not shown as on there.
    assert.deepEqual(out.row, { codex: 'off' }, `${c.name}: the row reads the saved folder`);
  }
});

test('the window\'s add and the command line\'s register read back the same two places and agree in every state', async () => {
  const dir = tmp();
  const saved = path.join(dir, 'saved', 'config.toml');
  const second = path.join(dir, 'second');
  fs.mkdirSync(path.dirname(saved), { recursive: true });
  fs.mkdirSync(second, { recursive: true });
  const env = { CODEX_HOME: second };
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const entry = '[mcp_servers.tracker]\nurl = "https://mcp.example.com/mcp"\n';
  const states = [
    { name: 'listed in the saved config afterwards', write: () => fs.writeFileSync(saved, entry), cli: 'confirmed', win: 'added' },
    { name: 'listed only in the second folder the command was pointed at', write: () => fs.writeFileSync(path.join(second, 'config.toml'), entry), cli: 'confirmed', win: 'added' },
    { name: 'listed in neither', write: () => {}, cli: 'not-listed', win: 'failed' },
    { name: 'the second folder\'s config cannot be read', write: () => fs.mkdirSync(path.join(second, 'config.toml')), cli: 'unknown', win: 'unknown' },
  ];
  const reset = () => {
    fs.writeFileSync(saved, '[mcp_servers.other]\nurl = "https://mcp.example.com/other"\n');
    fs.rmSync(path.join(second, 'config.toml'), { recursive: true, force: true });
  };
  for (const s of states) {
    const readList = (id, files) => readServerNames(id, files ?? [saved]);
    const register = async () => { s.write(); return { ok: true, client: 'codex', server: 'tracker', output: '' }; };

    reset();
    let cli;
    try {
      const res = await registerAndConfirm('codex', server, { register, readList, env });
      cli = res.confirmed === null ? 'unknown' : 'confirmed';
    } catch (e) {
      cli = e.kind;
    }
    reset();
    const win = await addServerToTools(server, [{ id: 'codex', available: true }], null, { register, readList, env, readAuth: () => null });
    assert.equal(cli, s.cli, `${s.name}: the command line`);
    assert.equal(win.results[0].outcome, s.win, `${s.name}: the window`);
  }
});

test('switchboard mcp list prints a tool whose config cannot be read as unknown, and its --json keeps off', () => {
  const m = mcpCliMachine();
  // Codex's saved config (the home folder's, as no saved value is set) cannot be read.
  fs.mkdirSync(path.join(m.home, '.codex', 'config.toml'), { recursive: true });
  assert.equal(m.cli('mcp', 'add', 'demo-srv', 'https://mcp.example.com/mcp').status, 0);
  const r = m.cli('mcp', 'list');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ {2}demo-srv\s+codex:unknown {2}https:\/\/mcp\.example\.com\/mcp$/m, 'the same state the window shows');
  assert.doesNotMatch(r.stdout, /codex:off/);
  const j = m.cli('mcp', 'list', '--json');
  assert.equal(j.status, 0, j.stderr);
  const row = JSON.parse(j.stdout).servers.find((s) => s.name === 'demo-srv');
  assert.deepEqual(row.state, { codex: 'off' }, '--json keeps the shape and values it always had');
  assert.equal(row.unknown, undefined);
});

test('the line for a tool with several configs says how many could not be read', () => {
  const dir = tmp();
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{"mcpServers": ');
  const folder = path.join(dir, 'folder.json');
  fs.mkdirSync(folder);
  const good = path.join(dir, 'good.json');
  fs.writeFileSync(good, JSON.stringify({ mcpServers: { sentry: { url: 'https://mcp.sentry.dev/mcp' } } }));
  const lineFor = (files) => unreadableConfigLines(['claude'], (id) => readServerNames(id, files)).map((l) => l.line);
  assert.deepEqual(readServerNames('claude', [broken, folder, good]), { names: ['sentry'], unreadable: true, unreadableCount: 2, partial: true });
  assert.deepEqual(lineFor([broken, folder, good]), ['Not known which other MCP servers Claude Code has: Switchboard could not read 2 of its configs.']);
  assert.deepEqual(lineFor([broken, good]), ['Not known which other MCP servers Claude Code has: Switchboard could not read one of its configs.']);
  assert.deepEqual(lineFor([broken, folder]), ['Not known which MCP servers Claude Code has: Switchboard could not read 2 of its configs.']);
  assert.deepEqual(lineFor([broken]), ['Not known which MCP servers Claude Code has: Switchboard could not read its config.']);
});

// ---- Taking a server back out ----

// Removing was held to the rule for CREATING a server, which demands a plain https url.
// A server the client starts itself has no url at all, so the panel listed servers it
// then refused to remove: unchecking Junie on unifi-home answered "invalid server url:
// undefined". Removing needs a name and nothing else.
test('removing needs a name, not a url or command', () => {
  const discovered = { name: 'unifi-home' };
  assert.throws(() => assertValidServer(discovered), /invalid server url/, 'the rule that used to gate removal');
  assert.ok(isRemovableServerName(discovered.name), 'the rule that gates it now');
});

test('a name a client already holds can be removed, even one we would never create', () => {
  for (const name of ['unifi-home', 'MCP_DOCKER', 'node_repl', 'phpstorm', 'atlassian', 'a.b-c_1']) {
    assert.ok(isRemovableServerName(name), `must be removable: ${name}`);
  }
  assert.ok(!isValidServerName('MCP_DOCKER'), 'and still not one we would create');
  assert.ok(!isValidServerName('node_repl'));
});

// The name reaches a command line, and on Windows that goes through a shell, so widening
// the rule must not widen it to anything a shell would act on.
test('a name that a shell would act on is still refused', async () => {
  for (const bad of ['x; calc', 'a$(whoami)', 'a b', '`x`', 'a|b', 'a&b', 'a>b', "a'b", 'a"b', '', '-leading', 'a'.repeat(70)]) {
    assert.ok(!isRemovableServerName(bad), `must stay refused: ${JSON.stringify(bad)}`);
    await assert.rejects(
      () => unregisterServer('junie', { name: bad }),
      /invalid server name/,
      `unregister must refuse before doing anything: ${JSON.stringify(bad)}`,
    );
  }
  await assert.rejects(() => unregisterServer('junie', {}), /invalid server name/);
  await assert.rejects(() => unregisterServer('junie', null), /invalid server name/);
});

test('adding is still held to the stricter rule', () => {
  assert.throws(() => assertValidServer({ name: 'MCP_DOCKER', url: 'https://example.com/mcp' }), /invalid server name/);
  assert.throws(() => assertValidServer({ name: 'ok' }), /invalid server url/);
  assert.throws(() => assertValidServer({ name: 'ok', command: 'bad;cmd' }), /invalid server command/);
});

test('antigravity is a supported client for both http and stdio servers', () => {
  assert.ok(CLIENTS.antigravity, 'antigravity is in CLIENTS');
  assert.equal(CLIENTS.antigravity.bin, 'agy');
  const httpSrv = { name: 'sentry', url: 'https://mcp.sentry.dev/mcp' };
  assert.deepEqual(CLIENTS.antigravity.addArgs(httpSrv), ['mcp', 'add', '-t', 'http', 'sentry', 'https://mcp.sentry.dev/mcp']);
  assert.deepEqual(CLIENTS.antigravity.entry(httpSrv), { url: 'https://mcp.sentry.dev/mcp', serverUrl: 'https://mcp.sentry.dev/mcp', disabled: false });

  const stdioSrv = { name: 'google-workspace', command: 'node', args: ['C:\\server.mjs'], env: { FOO: 'bar' } };
  assert.deepEqual(CLIENTS.antigravity.addArgs(stdioSrv), ['mcp', 'add', '-t', 'stdio', '-e', 'FOO=bar', 'google-workspace', '--', 'node', 'C:\\server.mjs']);
  assert.deepEqual(CLIENTS.antigravity.entry(stdioSrv), { command: 'node', args: ['C:\\server.mjs'], env: { FOO: 'bar' }, disabled: false });
  assert.deepEqual(CLIENTS.claude.addArgs(stdioSrv), ['mcp', 'add', '-t', 'stdio', '-s', 'user', 'google-workspace', '-e', 'FOO=bar', '--', 'node', 'C:\\server.mjs']);
  assert.deepEqual(CLIENTS.codex.addArgs(stdioSrv), ['mcp', 'add', 'google-workspace', '--env', 'FOO=bar', '--', 'node', 'C:\\server.mjs']);
});

// ---- Switching a whole server off, and back on ----
//
// The promise these keep: switching off is a move, not a delete. Whatever the client had
// is copied out first, exactly as it was written, so the same button puts it back, even
// for a server Switchboard could never have added in the first place.

const DOCKER_ENTRY = {
  command: 'docker',
  args: ['mcp', 'gateway', 'run'],
  env: { LOCALAPPDATA: '%LOCALAPPDATA%', API_KEY: 'copied as written, or it could not go back' },
  type: 'stdio',
};

function vscodeConfig(dir, servers) {
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, JSON.stringify({ servers, inputs: [] }, null, 2));
  return file;
}

test('a client entry is copied out exactly as it was written', () => {
  const file = vscodeConfig(tmp(), { MCP_DOCKER: DOCKER_ENTRY, other: { type: 'http', url: 'https://mcp.example.com/mcp' } });
  const stash = captureClientEntry('vscode', 'MCP_DOCKER', file);
  assert.equal(stash.format, 'json');
  assert.deepEqual(stash.entry, DOCKER_ENTRY, 'arguments and environment travel with it, or it could not go back');
  assert.equal(captureClientEntry('vscode', 'absent', file), null);
});

test('a config that will not parse is refused rather than half-copied', () => {
  const dir = tmp();
  const file = path.join(dir, 'mcp.json');
  fs.writeFileSync(file, '{not json');
  assert.throws(() => captureClientEntry('vscode', 'MCP_DOCKER', file), /not valid JSON/);
});

test('a copied entry goes back where it came from, unchanged', () => {
  const dir = tmp();
  const file = vscodeConfig(dir, { MCP_DOCKER: DOCKER_ENTRY, keep: { type: 'http', url: 'https://mcp.example.com/mcp' } });
  const stash = captureClientEntry('vscode', 'MCP_DOCKER', file);
  fs.writeFileSync(file, deleteJsonServer(fs.readFileSync(file, 'utf8'), 'servers', 'MCP_DOCKER').out);
  restoreClientEntry('vscode', 'MCP_DOCKER', stash, file);
  const back = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(back.servers.MCP_DOCKER, DOCKER_ENTRY);
  assert.ok(back.servers.keep, 'the servers that were never switched off are untouched');
});

// Between the two clicks someone may have put the server back by hand. Theirs is the
// newer entry, and overwriting it with a copy taken earlier would be the wrong answer.
test('putting a server back leaves an entry that is already there alone', () => {
  const file = vscodeConfig(tmp(), { MCP_DOCKER: { type: 'stdio', command: 'newer' } });
  const result = restoreClientEntry('vscode', 'MCP_DOCKER', { format: 'json', entry: DOCKER_ENTRY }, file);
  assert.match(result.output, /already in/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).servers.MCP_DOCKER, { type: 'stdio', command: 'newer' });
});

test('nothing kept for a client is said plainly, not written as an empty entry', () => {
  const file = vscodeConfig(tmp(), {});
  assert.throws(() => restoreClientEntry('vscode', 'MCP_DOCKER', null, file), /nothing was kept/);
  assert.throws(() => restoreClientEntry('vscode', 'MCP_DOCKER', { format: 'json' }, file), /nothing was kept/);
});

const CODEX_TOML = `model_reasoning_effort = "high"

[mcp_servers.node_repl]
command = "node_repl.exe"
args = ["--stdio"]

[mcp_servers.node_repl.env]
CODEX_HOME = "somewhere"

[mcp_servers.phpstorm]
url = "http://127.0.0.1:64410/stream"
`;

test('a codex server is lifted out with its sub-tables and nothing else', () => {
  const block = extractCodexServerBlock(CODEX_TOML, 'node_repl');
  assert.ok(block.includes('[mcp_servers.node_repl]'));
  assert.ok(block.includes('CODEX_HOME = "somewhere"'), 'its environment table goes with it');
  assert.ok(!block.includes('phpstorm'), 'and the next server stays where it is');
  assert.ok(!block.includes('model_reasoning_effort'), 'as does everything above it');
  assert.equal(extractCodexServerBlock(CODEX_TOML, 'absent'), null);
});

test('a codex block goes back at the end, where it cannot swallow what came before', () => {
  const block = extractCodexServerBlock(CODEX_TOML, 'node_repl');
  const without = 'model_reasoning_effort = "high"\n\n[mcp_servers.phpstorm]\nurl = "http://127.0.0.1:64410/stream"\n';
  const back = appendCodexServerBlock(without, block);
  assert.deepEqual(parseCodexServerNames(back).sort(), ['node_repl', 'phpstorm']);
  const [restored] = parseCodexServerEntries(back).filter((s) => s.name === 'node_repl');
  assert.equal(restored.command, 'node_repl.exe');
  assert.ok(back.includes('CODEX_HOME = "somewhere"'), 'the environment table survives the trip');
  assert.ok(back.startsWith('model_reasoning_effort'), 'nothing that was already there moved');
});

test('an empty codex config takes a block without a leading blank line', () => {
  assert.equal(appendCodexServerBlock('', '[mcp_servers.a]\ncommand = "a"\n'), '[mcp_servers.a]\ncommand = "a"\n');
  assert.equal(appendCodexServerBlock('x = 1\n', ''), 'x = 1\n', 'an empty block changes nothing');
});

// Codex indents the tables it writes itself, and a block that comes back a column to the
// left is not quite the entry that was taken away, even though TOML reads it the same.
test('a codex block keeps its own indentation when it goes back', () => {
  const indented = '  [mcp_servers.node_repl]\n    command = "node_repl.exe"\n\n    [mcp_servers.node_repl.env]\n      CODEX_HOME = "somewhere"\n';
  const back = appendCodexServerBlock('x = 1\n', indented);
  assert.equal(extractCodexServerBlock(back, 'node_repl'), indented, 'byte for byte, indentation included');
});

test('a copy describes itself well enough for a row to show it', () => {
  assert.deepEqual(describeStash({ format: 'json', entry: DOCKER_ENTRY }), { command: 'docker' });
  assert.deepEqual(describeStash({ format: 'json', entry: { url: 'https://mcp.example.com/mcp' } }), { url: 'https://mcp.example.com/mcp' });
  assert.deepEqual(describeStash({ format: 'toml', block: '[mcp_servers.a]\nurl = "https://mcp.example.com/mcp"\n' }), { url: 'https://mcp.example.com/mcp' });
  assert.deepEqual(describeStash(null), {});
});

/** A disable run against fakes: which clients have it, and what each removal does. */
function fakeDisable({ has = {}, refuse = [] } = {}) {
  const removed = [];
  return {
    removed,
    opts: {
      clientIds: Object.keys(has),
      read: (id) => (has[id] ? [has[id].name] : []),
      capture: (id) => ({ format: 'json', entry: has[id].entry }),
      remove: async (id, server) => {
        if (refuse.includes(id)) throw new Error(`${id} said no`);
        removed.push(`${id}:${server.name}`);
      },
    },
  };
}

test('switching a server off keeps every client copy before anything is removed', async () => {
  const file = path.join(tmp(), 'mcp.json');
  const fake = fakeDisable({ has: { junie: { name: 'MCP_DOCKER', entry: DOCKER_ENTRY }, vscode: { name: 'MCP_DOCKER', entry: DOCKER_ENTRY } } });
  const registry = { servers: [], disabled: [] };
  const result = await disableServer('MCP_DOCKER', { ...fake.opts, registry, file });
  assert.deepEqual(result.clients.sort(), ['junie', 'vscode']);
  assert.deepEqual(fake.removed.sort(), ['junie:MCP_DOCKER', 'vscode:MCP_DOCKER']);
  const held = loadServers(file).disabled;
  assert.equal(held.length, 1);
  assert.deepEqual(Object.keys(held[0].clients).sort(), ['junie', 'vscode']);
  assert.deepEqual(held[0].clients.junie.entry, DOCKER_ENTRY, 'the copy is the client entry, whole');
});

test('a client that refuses is reported, and the ones that worked still count', async () => {
  const file = path.join(tmp(), 'mcp.json');
  const fake = fakeDisable({
    has: { junie: { name: 'MCP_DOCKER', entry: DOCKER_ENTRY }, vscode: { name: 'MCP_DOCKER', entry: DOCKER_ENTRY } },
    refuse: ['vscode'],
  });
  const registry = { servers: [], disabled: [] };
  const result = await disableServer('MCP_DOCKER', { ...fake.opts, registry, file });
  assert.deepEqual(result.clients, ['junie']);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0], /VS Code/, 'named by the button it is on, not its id');
  assert.deepEqual(Object.keys(loadServers(file).disabled[0].clients), ['junie'], 'no copy is kept for a client that still has it');
});

test('switching off a server no client has says so rather than writing an empty record', async () => {
  const file = path.join(tmp(), 'mcp.json');
  const registry = { servers: [], disabled: [] };
  await assert.rejects(
    () => disableServer('MCP_DOCKER', { ...fakeDisable({ has: {} }).opts, clientIds: ['junie'], registry, file }),
    /is not turned on for any tool/,
  );
  assert.equal(fs.existsSync(file), false, 'and nothing is saved');
});

test('switching off twice in a row cannot strand the first half', async () => {
  const file = path.join(tmp(), 'mcp.json');
  const registry = { servers: [], disabled: [] };
  const first = fakeDisable({ has: { junie: { name: 'MCP_DOCKER', entry: DOCKER_ENTRY } } });
  await disableServer('MCP_DOCKER', { ...first.opts, registry, file });
  const second = fakeDisable({ has: { vscode: { name: 'MCP_DOCKER', entry: DOCKER_ENTRY } } });
  await disableServer('MCP_DOCKER', { ...second.opts, registry, file });
  assert.deepEqual(Object.keys(loadServers(file).disabled[0].clients).sort(), ['junie', 'vscode']);
});

test('switching a server back on puts every copy back and forgets it was ever off', () => {
  const file = path.join(tmp(), 'mcp.json');
  const registry = {
    servers: [],
    disabled: [{ name: 'MCP_DOCKER', at: '2026-01-01T00:00:00.000Z', clients: { junie: { format: 'json', entry: DOCKER_ENTRY } } }],
  };
  const put = [];
  const result = enableServer('MCP_DOCKER', { registry, file, restore: (id, name, stash) => put.push(`${id}:${name}:${stash.entry.command}`) });
  assert.deepEqual(result.clients, ['junie']);
  assert.deepEqual(put, ['junie:MCP_DOCKER:docker']);
  assert.deepEqual(loadServers(file).disabled, [], 'nothing is held for a server that is running again');
});

// Throwing away the only copy of an entry because one write failed is not a trade worth
// making: the button has to stay pressable.
test('a client that cannot be written keeps its copy for another try', () => {
  const file = path.join(tmp(), 'mcp.json');
  const registry = {
    servers: [],
    disabled: [{
      name: 'MCP_DOCKER',
      at: '2026-01-01T00:00:00.000Z',
      clients: { junie: { format: 'json', entry: DOCKER_ENTRY }, vscode: { format: 'json', entry: DOCKER_ENTRY } },
    }],
  };
  const result = enableServer('MCP_DOCKER', {
    registry,
    file,
    restore: (id) => { if (id === 'vscode') throw new Error('the file is read only'); },
  });
  assert.deepEqual(result.clients, ['junie']);
  assert.equal(result.failed.length, 1);
  const held = loadServers(file).disabled;
  assert.deepEqual(Object.keys(held[0].clients), ['vscode'], 'only the client that refused is still held');
});

test('switching on a server that was never switched off says so', () => {
  const file = path.join(tmp(), 'mcp.json');
  assert.throws(() => enableServer('MCP_DOCKER', { registry: { servers: [], disabled: [] }, file }), /not switched off/);
});

// A switched-off server is in no client config, so this list is the only thing that can
// put it back on screen, and a row nobody can see is a server nobody can switch back on.
test('a switched-off server stays on the active list, marked as off', () => {
  const registry = {
    servers: [],
    disabled: [{ name: 'MCP_DOCKER', at: '2026-01-01T00:00:00.000Z', clients: { junie: { format: 'json', entry: DOCKER_ENTRY } } }],
  };
  const listed = activeServers(registry, ['junie'], () => []);
  const row = listed.find((s) => s.name === 'MCP_DOCKER');
  assert.ok(row, 'it is still listed');
  assert.equal(row.disabled, true);
  assert.equal(row.command, 'docker', 'described from the copy, since no client config has it now');
  assert.deepEqual(row.disabledClients, ['junie']);
});

test('a switched-off server keeps the catalogue description of what it is', () => {
  const registry = {
    servers: [],
    disabled: [{ name: 'atlassian', at: '2026-01-01T00:00:00.000Z', clients: { claude: { format: 'json', entry: { url: 'https://mcp.atlassian.com/v1/mcp' } } } }],
  };
  const [row] = disabledServers(registry);
  assert.equal(row.label, 'Atlassian (Jira, Confluence, Bitbucket)');
  assert.equal(row.disabled, true);
});

test('the copies survive a save and a load', () => {
  const file = path.join(tmp(), 'mcp.json');
  const reg = loadServers(file);
  assert.deepEqual(reg.disabled, [], 'a registry that has never held one reads as none');
  reg.disabled = [{ name: 'MCP_DOCKER', at: '2026-01-01T00:00:00.000Z', clients: { junie: { format: 'json', entry: DOCKER_ENTRY } } }];
  saveServers(reg, file);
  assert.deepEqual(loadServers(file).disabled[0].clients.junie.entry, DOCKER_ENTRY);
});

// ---- Local (stdio) servers: what may reach a command line ----

// On Windows every client CLI runs through cmd.exe, and a client installed as a .cmd file
// hands its arguments through cmd a second time. A value that can end the line early, or
// expand into something that can, is a second command waiting to run.
test('a local server is refused anything a shell could act on', () => {
  for (const ch of ['&', '|', '<', '>', '(', ')', '^', '%', '"', "'", '`', ';', '$', '\n', '\r', '\0']) {
    assert.ok(!isValidStdioCommand(`node${ch}calc`), `command with ${JSON.stringify(ch)}`);
    assert.ok(!isValidStdioArgs(['ok', `a${ch}b`]), `argument with ${JSON.stringify(ch)}`);
    assert.ok(!isValidStdioEnv({ KEY: `a${ch}b` }), `environment value with ${JSON.stringify(ch)}`);
  }
  assert.ok(!isValidStdioEnv({ 'NOT A NAME': 'x' }), 'a key must be a variable name');
  assert.ok(!isValidStdioEnv({ KEY: 3 }), 'a value must be text');
  assert.ok(!isValidStdioArgs(['']), 'an empty argument would vanish on the command line');
  assert.ok(!isValidStdioArgs('node server.mjs'), 'arguments are a list, never one string to split');
});

test('ordinary commands, paths and arguments are accepted', () => {
  assert.ok(isValidStdioCommand('node'));
  assert.ok(isValidStdioCommand('C:\\Program Files\\nodejs\\node.exe'));
  assert.ok(isValidStdioArgs(['-y', '@modelcontextprotocol/server-filesystem', 'D:\\work dir\\', '--port=3000']));
  assert.ok(isValidStdioEnv({ API_KEY: 'abc123-XYZ_=+/.', EMPTY: '' }));
  assert.ok(isValidStdioArgs(undefined) && isValidStdioEnv(undefined), 'both are optional');
});

test('a value with a space stays one argument on a Windows command line', () => {
  assert.deepEqual(
    quoteWinShellArgs(['mcp', 'add', 'x', '--', 'C:\\Program Files\\node.exe', 'D:\\my dir\\', 'KEY=two words'], 'win32'),
    ['mcp', 'add', 'x', '--', '"C:\\Program Files\\node.exe"', '"D:\\my dir\\\\"', '"KEY=two words"'],
    'and a trailing backslash is doubled so it cannot escape the closing quote',
  );
  const plain = ['mcp', 'add', 'x', 'https://mcp.example.com/mcp'];
  assert.deepEqual(quoteWinShellArgs(plain, 'win32'), plain, 'nothing to quote');
  assert.equal(quoteWinShellArgs(plain, 'linux'), plain, 'no shell elsewhere, so nothing is touched');
});

test('every accepted local server builds a command line whose quotes all pair up', () => {
  const server = { name: 'workspace', command: 'C:\\Program Files\\node.exe', args: ['D:\\a b\\server.mjs', 'x y\\'], env: { TOKEN: 'two words' } };
  assertValidServer(server);
  for (const id of ['claude', 'codex', 'antigravity']) {
    const line = quoteWinShellArgs(CLIENTS[id].addArgs(server), 'win32').join(' ');
    assert.equal((line.match(/"/g) ?? []).length % 2, 0, `${id}: ${line}`);
    assert.ok(!/[&|<>^%()]/.test(line), `${id}: nothing cmd would act on`);
  }
});

test('adding a local server stores it as one, trimmed', () => {
  const reg = { servers: [] };
  const server = addServer(reg, { name: 'workspace', command: '  node  ', args: ['server.mjs'], env: { KEY: 'v' } });
  assert.deepEqual(server, { name: 'workspace', command: 'node', transport: 'stdio', args: ['server.mjs'], env: { KEY: 'v' }, label: 'workspace' });
  assert.throws(() => addServer(reg, { name: 'bad', command: 'node', args: ['a&b'] }), /invalid server args/);
  assert.throws(() => addServer(reg, { name: 'bad2', command: 'node', env: { KEY: '^' } }), /invalid server env/);
});

test('an address wins over a command when both arrive, as it does when registering', () => {
  const server = addServer({ servers: [] }, { name: 'both', url: 'https://mcp.example.com/mcp', command: 'node', args: ['x'] });
  assert.equal(server.url, 'https://mcp.example.com/mcp');
  assert.equal(server.command, undefined);
  assert.equal(server.args, undefined);
});

test('Claude, VS Code and Junie are given a local server in their own shapes', () => {
  const s = { name: 'workspace', command: 'node', args: ['server.mjs'], env: { KEY: 'v' } };
  assert.deepEqual(CLIENTS.claude.entry(s), { type: 'stdio', command: 'node', args: ['server.mjs'], env: { KEY: 'v' } });
  assert.deepEqual(CLIENTS.vscode.entry(s), { type: 'stdio', command: 'node', args: ['server.mjs'], env: { KEY: 'v' } });
  assert.deepEqual(CLIENTS.junie.entry(s), { command: 'node', args: ['server.mjs'], env: { KEY: 'v' } });
  assert.deepEqual(CLIENTS.junie.entry({ name: 'bare', command: 'node' }), { command: 'node' }, 'no empty args or env');
});

test('a local server in Antigravity keeps its flags ahead of the name', () => {
  const s = { name: 'workspace', command: 'node', args: ['--flag'], env: { A: '1', B: '2' } };
  const args = CLIENTS.antigravity.addArgs(s);
  assert.ok(args.lastIndexOf('-e') < args.indexOf('workspace'), 'agy rejects a flag placed after the name');
  assert.deepEqual(args.slice(args.indexOf('--')), ['--', 'node', '--flag'], 'and a command argument starting with a dash still reaches the command');
});

// ---- `switchboard mcp add` ----

test('the terminal add takes a name and an https address', () => {
  assert.deepEqual(parseMcpAddArgs(['sentry', 'https://mcp.sentry.dev/mcp']), { name: 'sentry', url: 'https://mcp.sentry.dev/mcp' });
});

test('the terminal add takes a local command with environment values and its own flags', () => {
  assert.deepEqual(
    parseMcpAddArgs(['workspace', '-e', 'KEY=a=b', '--env', 'OTHER=', '--stdio', 'node', 'server.mjs', '--port', '3000', '-e', 'x']),
    { name: 'workspace', command: 'node', args: ['server.mjs', '--port', '3000', '-e', 'x'], env: { KEY: 'a=b', OTHER: '' } },
  );
  assert.deepEqual(parseMcpAddArgs(['bare', '--stdio', 'node']), { name: 'bare', command: 'node', args: [] });
});

test('the terminal add refuses words it would otherwise drop', () => {
  assert.throws(() => parseMcpAddArgs([]), /usage/);
  assert.throws(() => parseMcpAddArgs(['--stdio', 'node']), /usage/, 'a name comes first');
  assert.throws(() => parseMcpAddArgs(['sentry']), /usage/, 'no address');
  assert.throws(() => parseMcpAddArgs(['sentry', 'https://a.example', 'extra']), /usage/);
  assert.throws(() => parseMcpAddArgs(['workspace', '--stdio']), /needs the command/);
  assert.throws(() => parseMcpAddArgs(['workspace', '-e', 'NOEQUALS', '--stdio', 'node']), /KEY=VALUE/);
  assert.throws(() => parseMcpAddArgs(['workspace', '-e', '--stdio', 'node']), /KEY=VALUE/);
  assert.throws(() => parseMcpAddArgs(['workspace', 'stray', '--stdio', 'node']), /unexpected stray/);
});

// ---- Sharing servers across accounts and homes ----
//
// Every file here is in a scratch folder handed to the sync, so nothing a test does can
// reach a real `.claude.json` or Antigravity list.

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const backupsOf = (file) => fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(path.basename(file) + '.bak-'));

function claudeHomes() {
  const dir = tmp();
  return ['active', 'home', 'second'].map((n) => path.join(dir, n, '.claude.json'));
}

test('a server in one Claude account is copied into every other account', () => {
  const [a, b, c] = claudeHomes();
  writeJson(a, { numStartups: 4, mcpServers: { sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' } } });
  writeJson(b, { mcpServers: { workspace: { type: 'stdio', command: 'node', args: ['s.mjs'], env: { KEY: 'v' } } } });
  writeJson(c, { theme: 'dark' });
  const summary = syncClientAccountMirrors({ servers: [], disabled: [] }, { claudeFiles: [a, b, c], antigravityFiles: [] });
  for (const file of [a, b, c]) {
    assert.deepEqual(Object.keys(readJson(file).mcpServers).sort(), ['sentry', 'workspace'], file);
  }
  assert.deepEqual(readJson(b).mcpServers.sentry, { type: 'http', url: 'https://mcp.sentry.dev/mcp' });
  assert.deepEqual(readJson(a).mcpServers.workspace, { type: 'stdio', command: 'node', args: ['s.mjs'], env: { KEY: 'v' } });
  assert.equal(readJson(a).numStartups, 4, 'everything else in the file is kept');
  assert.equal(readJson(c).theme, 'dark');
  assert.deepEqual(summary.claude.sort(), [a, b, c].sort());
});

test('an entry already in a list is never replaced by another list\'s version', () => {
  const [a, b] = claudeHomes();
  writeJson(a, { mcpServers: { tracker: { type: 'http', url: 'https://one.example/mcp' } } });
  writeJson(b, { mcpServers: { tracker: { type: 'http', url: 'https://two.example/mcp', headers: { X: '1' } } } });
  const before = fs.readFileSync(b, 'utf8');
  const summary = syncClientAccountMirrors({ servers: [] }, { claudeFiles: [a, b], antigravityFiles: [] });
  assert.equal(fs.readFileSync(b, 'utf8'), before);
  assert.equal(readJson(a).mcpServers.tracker.url, 'https://one.example/mcp');
  assert.deepEqual(summary.claude, [], 'nothing needed writing');
  assert.deepEqual(backupsOf(a), [], 'and a file left as it was gets no backup either');
});

test('a server switched off in Switchboard is not copied back in from another list', () => {
  const [a, b] = claudeHomes();
  writeJson(a, { mcpServers: { quiet: { type: 'http', url: 'https://q.example/mcp' }, loud: { type: 'http', url: 'https://l.example/mcp' } } });
  writeJson(b, { mcpServers: {} });
  syncClientAccountMirrors({ servers: [], disabled: [{ name: 'quiet', clients: {} }] }, { claudeFiles: [a, b], antigravityFiles: [] });
  assert.deepEqual(Object.keys(readJson(b).mcpServers), ['loud']);
});

test('a list that will not parse is reported and never written, and the others still are', () => {
  const [a, b, c] = claudeHomes();
  writeJson(a, { mcpServers: { sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' } } });
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.writeFileSync(b, '{"mcpServers": {broken');
  writeJson(c, {});
  const summary = syncClientAccountMirrors({ servers: [] }, { claudeFiles: [a, b, c], antigravityFiles: [] });
  assert.equal(fs.readFileSync(b, 'utf8'), '{"mcpServers": {broken');
  assert.deepEqual(backupsOf(b), []);
  assert.deepEqual(summary.skipped.map((s) => s.file), [b]);
  assert.match(summary.skipped[0].reason, /not valid JSON/);
  assert.ok(readJson(c).mcpServers.sentry, 'one bad file does not stop the rest');
});

test('an empty list, or one whose server map is not a map, is left alone', () => {
  const [a, b, c] = claudeHomes();
  writeJson(a, { mcpServers: { sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' } } });
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.writeFileSync(b, '');
  writeJson(c, { mcpServers: ['not', 'a', 'map'] });
  const summary = syncClientAccountMirrors({ servers: [] }, { claudeFiles: [a, b, c], antigravityFiles: [] });
  assert.equal(fs.readFileSync(b, 'utf8'), '', 'most likely its own client is part way through writing it');
  assert.deepEqual(readJson(c).mcpServers, ['not', 'a', 'map']);
  assert.deepEqual(summary.skipped.map((s) => s.file).sort(), [b, c].sort());
});

test('a list that does not exist yet is not created', () => {
  const [a, b] = claudeHomes();
  writeJson(a, { mcpServers: { sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' } } });
  const summary = syncClientAccountMirrors({ servers: [] }, { claudeFiles: [a, b], antigravityFiles: [] });
  assert.equal(fs.existsSync(b), false);
  assert.deepEqual(summary.skipped, [], 'and a missing file is not a problem worth reporting');
});

test('a list is backed up exactly as it was before a server is added to it', () => {
  const [a, b] = claudeHomes();
  writeJson(a, { mcpServers: { sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp' } } });
  writeJson(b, { keep: true, mcpServers: {} });
  const original = fs.readFileSync(b, 'utf8');
  syncClientAccountMirrors({ servers: [] }, { claudeFiles: [a, b], antigravityFiles: [] });
  const [backup] = backupsOf(b);
  assert.ok(backup, 'a backup sits beside the file');
  assert.equal(fs.readFileSync(path.join(path.dirname(b), backup), 'utf8'), original);
  assert.ok(readJson(b).mcpServers.sentry);
  assert.deepEqual(fs.readdirSync(path.dirname(b)).filter((n) => n.includes('.tmp-')), [], 'no temp file left behind');
});

test('repeated sharing keeps only the newest few backups of a list', () => {
  const [a, b] = claudeHomes();
  writeJson(b, { mcpServers: {} });
  for (let i = 0; i < 6; i++) {
    writeJson(a, { mcpServers: { [`s${i}`]: { type: 'http', url: `https://s${i}.example/mcp` } } });
    syncClientAccountMirrors({ servers: [] }, { claudeFiles: [a, b], antigravityFiles: [] });
  }
  assert.equal(Object.keys(readJson(b).mcpServers).length, 6);
  assert.ok(backupsOf(b).length <= 3, `kept ${backupsOf(b).length}`);
});

test('Antigravity homes share servers too, and each address carries both keys its readers use', () => {
  const dir = tmp();
  const own = path.join(dir, 'gemini', 'config', 'mcp_config.json');
  const t3 = path.join(dir, 't3', 'one', 'config', 'mcp_config.json');
  writeJson(own, { mcpServers: { remote: { serverUrl: 'https://r.example/mcp' } } });
  writeJson(t3, { mcpServers: { local: { command: 'node', args: ['s.mjs'] }, other: { url: 'https://o.example/mcp', disabled: false } } });
  syncClientAccountMirrors({ servers: [] }, { claudeFiles: [], antigravityFiles: [own, t3] });
  assert.deepEqual(readJson(t3).mcpServers.remote, { serverUrl: 'https://r.example/mcp', url: 'https://r.example/mcp' });
  assert.deepEqual(readJson(own).mcpServers.remote, { serverUrl: 'https://r.example/mcp', url: 'https://r.example/mcp' }, 'the missing key is added with the entry\'s own address');
  assert.deepEqual(readJson(own).mcpServers.local, { command: 'node', args: ['s.mjs'] });
  assert.deepEqual(readJson(t3).mcpServers.other, { url: 'https://o.example/mcp', disabled: false, serverUrl: 'https://o.example/mcp' });
});

test('every Claude list is found: the active one, the home one and each registered account', () => {
  const home = tmp();
  const active = path.join(home, '.claude-active');
  const second = path.join(home, '.claude-second');
  fs.mkdirSync(active);
  fs.mkdirSync(second);
  const accounts = path.join(home, 'accounts.json');
  writeJson(accounts, { accounts: [
    { provider: 'claude', home: active },
    { provider: 'claude', home: second },
    { provider: 'claude', home: path.join(home, 'gone') },
    { provider: 'codex', home: path.join(home, '.codex') },
  ] });
  const files = claudeAllConfigFiles({ envReader: (k) => (k === 'CLAUDE_CONFIG_DIR' ? active : null), home, accounts });
  assert.deepEqual(files, [
    path.join(active, '.claude.json'),
    path.join(home, '.claude.json'),
    path.join(second, '.claude.json'),
  ], 'the active account once, a folder that is gone not at all, and no other tool');
  assert.deepEqual(
    claudeAllConfigFiles({ envReader: () => null, home, accounts: path.join(home, 'missing.json') }),
    [path.join(home, '.claude.json')],
  );
});

test('every Antigravity list is found: its own, the IDE\'s and each T3 Code profile', () => {
  const home = tmp();
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity-ide'), { recursive: true });
  fs.mkdirSync(path.join(home, '.t3', 'userdata', 'providers', 'antigravity', 'p1'), { recursive: true });
  fs.writeFileSync(path.join(home, '.t3', 'userdata', 'providers', 'antigravity', 'stray.txt'), '');
  const files = antigravityAllConfigFiles({ envReader: () => null, home });
  assert.deepEqual(files, [
    path.join(home, '.gemini', 'config', 'mcp_config.json'),
    path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json'),
    path.join(home, '.t3', 'userdata', 'providers', 'antigravity', 'p1', 'config', 'mcp_config.json'),
  ]);
  const moved = path.join(home, 'elsewhere');
  assert.equal(antigravityAllConfigFiles({ envReader: (k) => (k === 'GEMINI_HOME' ? moved : null), home })[0],
    path.join(moved, 'config', 'mcp_config.json'), 'GEMINI_HOME moves its own list');
});

// ---- A server switched off here that is still, or again, in a client ----

// A server switched off here can come back into a client by another route: someone adds
// it by hand, or another tool writes it. The record that it is off then no longer matches
// what the client runs, and a plain "on" next to a row marked off hides exactly that.
test('a server switched off here but still in a client is never reported as plainly on', () => {
  const registry = {
    servers: [],
    disabled: [{ name: 'home-assistant', at: '2026-01-01T00:00:00.000Z', clients: { claude: { format: 'json', entry: { type: 'stdio', command: 'uvx', args: ['ha-mcp'] } } } }],
  };
  const read = (id) => (id === 'claude' ? [{ name: 'home-assistant', command: 'uvx' }] : []);
  const servers = activeServers(registry, ['claude', 'codex'], read);
  const [row] = registrationMatrix(servers, ['claude', 'codex'], {
    names: (id) => read(id).map((s) => s.name),
    auth: () => null,
    tools: () => 0,
  });
  assert.equal(row.disabled, true);
  assert.equal(row.state.claude, 'on-despite-disabled', 'the client that still has it says so distinctly');
  assert.equal(row.state.codex, 'off', 'and a client without it is simply off');
});

test('a server that is not switched off reads as on exactly as before', () => {
  const [row] = registrationMatrix([{ name: 'workspace', command: 'node' }], ['claude'], {
    names: () => ['workspace'],
    auth: () => null,
    tools: () => 0,
  });
  assert.equal(row.state.claude, 'on');
});

// The case found on a real machine: switched off, then put back by hand into some of
// Claude's lists but not all of them. Switching it on must leave every list with it, and
// with the entry the client is already running, not the older copy taken when it went off.
test('switching back on fills every list of a multi-account tool, preferring the entry already running', () => {
  const [active, home, second] = claudeHomes();
  const stale = { type: 'stdio', command: 'uvx', args: ['ha-mcp'] };
  const newer = { type: 'stdio', command: 'uvx', args: ['ha-mcp@latest'], env: { HA_URL: 'http://ha.example' } };
  writeJson(active, { mcpServers: { 'home-assistant': newer } });
  writeJson(home, { mcpServers: { 'home-assistant': newer } });
  writeJson(second, { mcpServers: { other: { type: 'http', url: 'https://o.example/mcp' } } });
  const file = path.join(tmp(), 'mcp.json');
  const registry = {
    servers: [],
    disabled: [{ name: 'home-assistant', at: '2026-01-01T00:00:00.000Z', clients: { claude: { format: 'json', entry: stale } } }],
  };
  const lists = [active, home, second];
  const result = enableServer('home-assistant', {
    registry,
    file,
    restore: (id, name, stash) => restoreClientEntry(id, name, stash, lists[0], lists),
  });
  assert.deepEqual(result.clients, ['claude']);
  for (const f of lists) assert.deepEqual(readJson(f).mcpServers['home-assistant'], newer, f);
  assert.ok(readJson(second).mcpServers.other, 'what the list already had is kept');
  assert.deepEqual(loadServers(file).disabled, [], 'and it is no longer held as switched off');
});

/**
 * Scratch copies of every list each client keeps, holding one local server, and a stand-in
 * for the clients' CLIs. The Claude CLI edits only the active account's list, Antigravity's
 * refuses outright, and Codex's takes the server's tables out of its file, which is how
 * the real ones behave. No real CLI or config is reached.
 */
function everyClientHolding(name) {
  const dir = tmp();
  const entry = { type: 'stdio', command: 'uvx', args: ['ha-mcp'], env: { HA_URL: 'http://ha.example' } };
  const agy = { command: 'uvx', args: ['ha-mcp'], env: { HA_URL: 'http://ha.example' }, disabled: false };
  const files = {
    claude: ['active', 'home', 'second'].map((n) => path.join(dir, 'claude', n, '.claude.json')),
    antigravity: ['own', 'ide', 't3'].map((n) => path.join(dir, 'agy', n, 'mcp_config.json')),
    codex: [path.join(dir, 'codex', 'config.toml')],
    junie: [path.join(dir, 'junie', 'mcp.json')],
    vscode: [path.join(dir, 'vscode', 'mcp.json')],
  };
  for (const f of files.claude) writeJson(f, { mcpServers: { [name]: entry, keep: { type: 'http', url: 'https://k.example/mcp' } } });
  for (const f of files.antigravity) writeJson(f, { mcpServers: { [name]: agy } });
  writeJson(files.junie[0], { mcpServers: { [name]: { command: 'uvx', args: ['ha-mcp'] } } });
  writeJson(files.vscode[0], { servers: { [name]: entry }, inputs: [] });
  fs.mkdirSync(path.dirname(files.codex[0]), { recursive: true });
  fs.writeFileSync(files.codex[0], `model = "x"\n\n[mcp_servers.${name}]\ncommand = "uvx"\nargs = ["ha-mcp"]\n\n[mcp_servers.${name}.env]\nHA_URL = "http://ha.example"\n`);
  const run = async (bin, args) => {
    const server = args[args.length - 1];
    if (bin === 'claude') {
      const { changed, out } = deleteJsonServer(fs.readFileSync(files.claude[0], 'utf8'), 'mcpServers', server);
      if (!changed) throw new Error(`No user-scoped MCP server found with name: ${server}`);
      fs.writeFileSync(files.claude[0], out);
    } else if (bin === 'codex') {
      const text = fs.readFileSync(files.codex[0], 'utf8');
      fs.writeFileSync(files.codex[0], text.replace(extractCodexServerBlock(text, server), ''));
    } else {
      throw new Error(`${bin}: server not found`);
    }
    return { stdout: '', stderr: '' };
  };
  const has = (id) => registeredNames(id, files[id]).includes(name);
  const options = {
    clientIds: Object.keys(files),
    read: (id) => registeredNames(id, files[id]),
    capture: (id, n) => {
      for (const f of files[id]) {
        const stash = captureClientEntry(id, n, f);
        if (stash) return stash;
      }
      return null;
    },
    remove: (id, server) => unregisterServer(id, server, { run, files: files[id] }),
  };
  return { files, has, options };
}

test('switching a server off takes it out of every list of every client, all accounts included', async () => {
  const { files, has, options } = everyClientHolding('home-assistant');
  const file = path.join(tmp(), 'mcp.json');
  const registry = { servers: [], disabled: [] };
  const result = await disableServer('home-assistant', { ...options, registry, file });
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.clients.sort(), ['antigravity', 'claude', 'codex', 'junie', 'vscode']);
  for (const id of Object.keys(files)) assert.equal(has(id), false, `${id} no longer has it in any list`);
  for (const f of files.claude) assert.ok(readJson(f).mcpServers.keep, `${f} keeps the servers that were not switched off`);
  assert.ok(fs.readFileSync(files.codex[0], 'utf8').includes('model = "x"'), 'and the rest of the codex config');
  assert.deepEqual(Object.keys(loadServers(file).disabled[0].clients).sort(), ['antigravity', 'claude', 'codex', 'junie', 'vscode']);
});

test('sharing never puts a switched-off server back, in Claude or in Antigravity', async () => {
  const { files, options } = everyClientHolding('home-assistant');
  const file = path.join(tmp(), 'mcp.json');
  const registry = { servers: [], disabled: [] };
  await disableServer('home-assistant', { ...options, registry, file });
  // A copy put back by hand into one list of each tool is the server coming back by
  // another route. The sharing pass must not spread it from there.
  writeJson(files.claude[1], { mcpServers: { 'home-assistant': { type: 'stdio', command: 'uvx' } } });
  writeJson(files.antigravity[2], { mcpServers: { 'home-assistant': { command: 'uvx' } } });
  syncClientAccountMirrors(loadServers(file), { claudeFiles: files.claude, antigravityFiles: files.antigravity });
  for (const f of [files.claude[0], files.claude[2], files.antigravity[0], files.antigravity[1]]) {
    assert.equal(Object.hasOwn(readJson(f).mcpServers, 'home-assistant'), false, f);
  }
});

test('switching back on puts the server into every list it was taken out of, then sharing has nothing to do', async () => {
  const { files, has, options } = everyClientHolding('home-assistant');
  const before = Object.fromEntries(Object.entries(files).map(([id, list]) => [id, list.map((f) => fs.readFileSync(f, 'utf8'))]));
  const file = path.join(tmp(), 'mcp.json');
  const registry = { servers: [], disabled: [] };
  await disableServer('home-assistant', { ...options, registry, file });
  const result = enableServer('home-assistant', {
    registry: loadServers(file),
    file,
    restore: (id, name, stash) => restoreClientEntry(id, name, stash, files[id][0], files[id]),
  });
  assert.deepEqual(result.failed, []);
  for (const id of Object.keys(files)) assert.equal(has(id), true, `${id} has it again`);
  for (const f of files.claude) assert.deepEqual(readJson(f).mcpServers['home-assistant'], { type: 'stdio', command: 'uvx', args: ['ha-mcp'], env: { HA_URL: 'http://ha.example' } }, f);
  for (const f of files.antigravity) assert.deepEqual(readJson(f).mcpServers['home-assistant'], { command: 'uvx', args: ['ha-mcp'], env: { HA_URL: 'http://ha.example' }, disabled: false }, f);
  assert.equal(extractCodexServerBlock(fs.readFileSync(files.codex[0], 'utf8'), 'home-assistant'), extractCodexServerBlock(before.codex[0], 'home-assistant'), 'the codex tables come back as they were');
  assert.deepEqual(loadServers(file).disabled, []);
  const summary = syncClientAccountMirrors(loadServers(file), { claudeFiles: files.claude, antigravityFiles: files.antigravity });
  assert.deepEqual([...summary.claude, ...summary.antigravity], [], 'every list already agrees');
  for (const f of [...files.claude, ...files.antigravity, ...files.junie, ...files.vscode]) {
    assert.ok(backupsOf(f).length >= 1, `${f} was backed up before it was changed`);
  }
});

// ---- Why a server cannot go into a tool, and what "Add to my tools" says per tool ----

test('a server that cannot go into a tool says why, naming the part that is the problem', () => {
  assert.equal(cannotAddReason({ name: 'sentry', url: 'https://mcp.sentry.dev/mcp' }, 'claude'), null, 'one that can go in has no reason');
  assert.equal(
    cannotAddReason({ name: 'unifi-home', command: 'D:\\tools\\unifi.exe & more' }, 'claude'),
    'unifi-home starts a program with characters Switchboard will not put on a command line, so it has to be set up inside Claude Code.',
  );
  assert.equal(
    cannotAddReason({ name: 'MCP_DOCKER', command: 'docker' }, 'claude'),
    'MCP_DOCKER has a name Switchboard does not copy between tools (lowercase letters, digits and hyphens only), so it has to be set up inside Claude Code.',
    'blaming the command would send someone to fix the wrong thing',
  );
  assert.equal(
    cannotAddReason({ name: 'phpstorm', url: 'http://127.0.0.1:64410/stream' }, 'codex'),
    'Switchboard adds remote https servers only, so phpstorm has to be set up inside Codex.',
  );
  const slack = FEATURED.find((s) => s.name === 'slack');
  assert.equal(cannotAddReason(slack, 'codex'), slack.caveat, 'a server that cannot work there at all says so in its own words');
  assert.equal(cannotAddReason(slack, 'claude'), null);
});

test('each server the window shows carries the reason for every tool that cannot take it', () => {
  const rows = registrationMatrix([FEATURED.find((s) => s.name === 'slack')], ['claude', 'codex'], { names: () => [], auth: () => null, tools: () => 0 });
  const [row] = withCannotReasons(rows, ['claude', 'codex']);
  assert.deepEqual(Object.keys(row.cannot), ['codex'], 'only the tools that cannot');
  assert.match(row.cannot.codex, /approved in advance/);
});

// `switchboard mcp list --json` prints registrationMatrix rows as they are (bin/cli.js),
// so these keys are that command's `--json` shape for each server. A key the window needs
// goes on the window's own copy (withCannotReasons), never here.
test('the rows `switchboard mcp list --json` prints keep exactly the keys they had', () => {
  const server = { name: 'sentry', url: 'https://mcp.sentry.dev/mcp', label: 'Sentry' };
  const [row] = registrationMatrix([server], ['claude', 'codex'], { names: () => [], auth: () => null, tools: () => 0 });
  assert.deepEqual(Object.keys(row).sort(), [...Object.keys(server), 'runtime', 'toolCount', 'addable', 'state'].sort());
  assert.deepEqual(Object.keys(row.state), ['claude', 'codex']);
});

// ---- What the window's MCP pages are sent (sb:mcpState, sb:mcpBrowse, sb:mcpAddToTools) ----

const HERE = [{ id: 'claude', name: 'Claude Code', available: true }, { id: 'codex', name: 'Codex', available: true }, { id: 'junie', name: 'Junie', available: false }];
const noReads = { names: () => [], auth: () => null, tools: () => 0, servers: () => [], list: () => ({ names: [], unreadable: false }) };

test('the MCP servers page is sent each server with the reasons its tools cannot take it, after every account\'s lists are shared', () => {
  const slack = FEATURED.find((s) => s.name === 'slack');
  let shared = 0;
  const state = mcpWindowState({
    registry: { servers: [], disabled: [] },
    clients: HERE,
    sync: () => { shared += 1; },
    read: { ...noReads, servers: (id) => (id === 'claude' ? [{ name: 'slack', url: slack.url }] : []), names: (id) => (id === 'claude' ? ['slack'] : []) },
  });
  assert.equal(shared, 1, 'the lists are shared first');
  const row = state.servers.find((s) => s.name === 'slack');
  assert.ok(row, 'a server a tool has is listed');
  assert.match(row.cannot.codex, /approved in advance/, 'with why Codex cannot take it, for the greyed tick');
  assert.deepEqual(Object.keys(row.state), ['claude', 'codex'], 'only the tools that are here are asked about');
  assert.deepEqual(state.clients, HERE);
  assert.deepEqual(state.unreadable, []);
  const failing = mcpWindowState({ registry: { servers: [] }, clients: HERE, sync: () => { throw new Error('a list is locked'); }, read: noReads });
  assert.deepEqual(failing.servers, [], 'a share that fails does not stop the page');
  // Each row carries its colour from core (mcpRowState), the one the status sentence counts;
  // a catalogue caveat does not make it amber.
  assert.deepEqual(row.row, mcpRowState(row, HERE.filter((c) => c.available).map((c) => c.id)));
  assert.notEqual(row.row.level, 'warn', 'a server with only a caveat is not amber');
  assert.deepEqual(mcpNeeds(state), []);
});

test('a tool whose list could not be read shows as not known on each row of both MCP pages, and the command line\'s rows are as before', () => {
  const sentry = { name: 'sentry', url: 'https://mcp.sentry.dev/mcp' };
  const registry = { servers: [{ name: 'tracker', url: 'https://mcp.example.com/mcp', label: 'Tracker' }], disabled: [] };
  const lists = {
    claude: { names: ['sentry'], unreadable: false, partial: false },
    codex: { names: [], unreadable: true, partial: false },
  };
  const read = {
    ...noReads,
    servers: (id) => (id === 'claude' ? [sentry] : []),
    names: (id) => lists[id]?.names ?? [],
    list: (id) => lists[id] ?? { names: [], unreadable: false, partial: false },
  };
  const line = 'Not known which MCP servers Codex has: Switchboard could not read its config.';
  const state = mcpWindowState({ registry, clients: HERE, sync: () => {}, read });
  assert.deepEqual(Object.keys(state), ['servers', 'local', 'clients', 'unreadable'], 'the whole answer, and nothing else');
  assert.deepEqual(state.local, registry.servers, 'the servers on Switchboard\'s own list, for their Remove buttons');
  assert.deepEqual(state.clients, HERE);
  assert.deepEqual(state.unreadable, [{ clientId: 'codex', clientName: 'Codex', line }]);
  const row = state.servers.find((s) => s.name === 'sentry');
  assert.deepEqual(row.state, { claude: 'on', codex: 'unknown' }, 'Codex is not known, never off');
  assert.deepEqual(row.unknown, { codex: 'Not known whether Codex has it.' }, 'with core\'s words for the row');
  const own = state.servers.find((s) => s.name === 'tracker');
  assert.deepEqual(own.state, { claude: 'off', codex: 'unknown' }, 'a list that was read still says off');
  assert.deepEqual(own.unknown, { codex: 'Not known whether Codex has it.' });

  const browse = mcpBrowseState({ registry, clients: HERE, query: 'sentry', read });
  assert.deepEqual(Object.keys(browse), ['total', 'matched', 'categories', 'servers', 'unreadable']);
  assert.deepEqual(browse.unreadable.map((u) => u.line), [line]);
  for (const s of browse.servers) assert.equal(s.state.codex, 'unknown', `${s.name} on Browse too`);

  // `switchboard mcp list --json` prints registrationMatrix's rows as they are, so there an
  // unreadable list still reads as off, as it always did; its text lines say unknown.
  const cliRows = registrationMatrix([sentry], ['claude', 'codex'], read);
  assert.deepEqual(cliRows[0].state, { claude: 'on', codex: 'off' });
  assert.equal(cliRows[0].unknown, undefined);
});

test('a tool with one list that could not be read and one that could says only the rest is not known', () => {
  const lists = { claude: { names: ['sentry'], unreadable: true, partial: true } };
  const read = { ...noReads, servers: () => [{ name: 'sentry', url: 'https://mcp.sentry.dev/mcp' }], names: (id) => lists[id]?.names ?? [], list: (id) => lists[id] ?? { names: [], unreadable: false, partial: false } };
  const state = mcpWindowState({ registry: { servers: [{ name: 'tracker', url: 'https://mcp.example.com/mcp' }] }, clients: HERE, sync: () => {}, read });
  assert.deepEqual(state.unreadable.map((u) => u.line), ['Not known which other MCP servers Claude Code has: Switchboard could not read one of its configs.']);
  assert.deepEqual(state.servers.find((s) => s.name === 'sentry').state, { claude: 'on', codex: 'off' }, 'what was read is known');
  assert.deepEqual(state.servers.find((s) => s.name === 'tracker').state, { claude: 'unknown', codex: 'off' }, 'and what was not read is not');
  assert.deepEqual(unreadableConfigLines(['junie'], () => { throw new Error('no'); }).map((u) => u.clientId), ['junie'], 'a reader that fails counts as not read');
  assert.deepEqual(withUnknownTools([{ name: 'x', state: { claude: 'ready' } }], ['claude']), [{ name: 'x', state: { claude: 'ready' }, unknown: {} }], 'a server read to be there keeps its state');
});

test('Browse is sent the whole catalogue, filtered, with every row carrying its reasons', () => {
  const browse = mcpBrowseState({ registry: { servers: [] }, clients: HERE, query: 'slack', read: noReads });
  assert.ok(browse.total > browse.matched, 'the whole count and the matched count');
  assert.ok(browse.categories.length > 0);
  const slack = browse.servers.find((s) => s.name === 'slack');
  assert.match(slack.cannot.codex, /approved in advance/);
  assert.equal(mcpBrowseState({ registry: { servers: [] }, clients: HERE, read: noReads }).servers.length, browse.total, 'with no search, every server is sent');
});

test('a read-back that throws is not known, never added, and the answer keeps what the tool\'s command said', async () => {
  const server = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  const res = await registerAndConfirm('codex', server, { register: async () => ({ ok: true, client: 'codex', server: 'tracker', output: 'done' }), readList: () => { throw new Error('locked'); }, env: {} });
  assert.deepEqual(res, { ok: true, client: 'codex', server: 'tracker', output: 'done', confirmed: null, reason: 'Codex said it added it, but its config could not be read afterwards.' });
});

test('Add to my tools reads back the config its tool commands were pointed at, as the command line does', async () => {
  const dir = tmp();
  const saved = path.join(dir, 'saved.toml');
  const second = path.join(dir, 'second');
  fs.mkdirSync(second);
  // A name no other config could hold, so only the second account's config can vouch for it,
  // whatever this process's own CODEX_HOME points at.
  const name = `tracker-${path.basename(dir).replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
  const [result] = await addServerToClients({ name, url: 'https://mcp.example.com/mcp' }, ['codex'], {
    register: async () => { fs.writeFileSync(path.join(second, 'config.toml'), `[mcp_servers.${name}]\nurl = "https://mcp.example.com/mcp"\n`); return { ok: true }; },
    readList: (id, files) => readServerNames(id, files ?? [saved]),
    readAuth: () => null,
    env: { CODEX_HOME: second },
  });
  assert.equal(result.outcome, 'added');
});

test('Browse filters by the category chosen', () => {
  const all = mcpBrowseState({ registry: { servers: [] }, clients: HERE, read: noReads });
  const category = all.categories.find((c) => c.name !== 'suggested').name;
  const one = mcpBrowseState({ registry: { servers: [] }, clients: HERE, category, read: noReads });
  assert.ok(one.matched > 0 && one.matched < all.matched, 'fewer servers');
  assert.ok(one.servers.every((s) => String(s.category).toLowerCase() === category), `only ${category}`);
});

test('Add to my tools tries only the tools here, and a chosen id that is not one of them is ignored', async () => {
  const asked = [];
  const opts = { register: async (id) => { asked.push(id); return { ok: true }; }, readList: () => ({ names: asked.length ? ['tracker'] : [], unreadable: false }), readAuth: () => null };
  const server = { name: 'tracker', label: 'Tracker', url: 'https://mcp.example.com/mcp' };
  const res = await addServerToTools(server, HERE, ['codex', 'junie', 'made-up'], opts);
  assert.deepEqual(asked, ['codex'], 'Junie is not here and made-up is no tool');
  assert.equal(res.title, 'Tracker');
  assert.equal(res.server, 'tracker');
  assert.deepEqual(res.results.map((r) => r.clientId), ['codex']);
  asked.length = 0;
  const every = await addServerToTools(server, HERE, null, { ...opts, readList: () => ({ names: [], unreadable: false }) });
  assert.deepEqual(every.results.map((r) => r.clientId), ['claude', 'codex'], 'no choice means every tool here');
});

test('each MCP bridge handler is one line that hands its work to core', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = withoutComments(fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8'));
  // The state is core's; the handler also notes which servers need the person, so the status
  // sentence follows what the page shows (core/attention.js).
  // assert.match(main, /ipcMain\.handle\('sb:mcpState', async \(\) => \{\n\s+const state = mcpWindowState\(\{ registry: loadServers\(\), clients: await cachedMcpClients\(\) \}\);\n\s+attention\.notice\('mcp', JSON\.stringify\(mcpNeeds\(state\)\)\);\n\s+return state;\n\}\);/);
  // It also keeps the answer for the status run, with the fingerprint of the files taken first.
  assert.match(main, /ipcMain\.handle\('sb:mcpState', async \(\) => \{\n\s+const clients = await cachedMcpClients\(\);\n\s+const key = await mcpKey\(clients\);\n\s+const state = mcpWindowState\(\{ registry: loadServers\(\), clients \}\);\n\s+const needs = mcpNeeds\(state\);\n\s+sharedNeeds\.set\('mcp', key, needs\);\n\s+attention\.notice\('mcp', JSON\.stringify\(needs\)\);\n\s+return state;\n\}\);/);
  assert.match(main, /ipcMain\.handle\('sb:mcpBrowse', async \(_e, \{ query = '', category = '' \} = \{\}\) => mcpBrowseState\(\{ registry: loadServers\(\), clients: await cachedMcpClients\(\), query, category \}\)\);/);
  assert.match(main, /ipcMain\.handle\('sb:mcpAddToTools', async \(_e, name, clientIds = null\) => addServerToTools\(resolveServer\(name\), await cachedMcpClients\(\), clientIds\)\);/, 'the window adds with Switchboard\'s own environment, as the command line does');
  assert.match(main, /ipcMain\.handle\('sb:mcpRegister', \(_e, clientId, name\) => registerAndConfirm\(clientId, resolveServer\(name\)\)\);/);
});

test('Add to my tools reports one honest line per tool, from what happened and what can be read afterwards', async () => {
  const url = 'https://mcp.example.com/mcp';
  const server = { name: 'tracker', label: 'Tracker', url, only: ['claude', 'codex', 'vscode', 'antigravity'], caveat: 'Only some tools can sign in to Tracker.' };
  const registered = [];
  const register = async (id, s) => {
    if (id === 'vscode') throw Object.assign(new Error(`VS Code could not add ${s.name}: the settings file will not parse`), { kind: 'config' });
    registered.push(id);
  };
  // A tool lists the server once its command has added it, as a real config would.
  const readList = (id) => ({ names: id === 'antigravity' || registered.includes(id) ? ['tracker'] : [], unreadable: false });
  // Claude Code records its sign-ins where Switchboard can read them; the rest do not.
  const readAuth = (id) => (id === 'claude' ? ['https://other.example.com/mcp'] : null);
  const results = await addServerToClients(server, ['claude', 'codex', 'junie', 'vscode', 'antigravity'], { register, readList, readAuth });
  assert.deepEqual(results.map((r) => r.line), [
    'Claude Code: added. Sign in to it inside Claude Code the first time it connects.',
    'Codex: added, sign-in not known.',
    'Junie: cannot use it. Only some tools can sign in to Tracker.',
    "VS Code: could not add it. VS Code's config file could not be written, or it will not parse, so Switchboard left it alone.",
    'Antigravity: already had it, sign-in not known.',
  ]);
  assert.deepEqual(registered, ['claude', 'codex'], 'a tool that cannot take it, or already has it, is never asked');
  assert.deepEqual(results.map((r) => r.outcome), ['added', 'added', 'cannot', 'failed', 'already']);
});

test('a tool already signed in, and a server with nothing to sign in to, are said as they are', async () => {
  const remote = { name: 'tracker', url: 'https://mcp.example.com/mcp' };
  // A config that lists whatever the fake command added.
  const fakeTool = () => {
    const names = [];
    return { register: async (_id, s) => { names.push(s.name); }, readList: () => ({ names: [...names], unreadable: false }) };
  };
  const [signedIn] = await addServerToClients(remote, ['claude'], { ...fakeTool(), readAuth: () => [remote.url] });
  assert.equal(signedIn.line, 'Claude Code: added, and already signed in.');
  const local = { name: 'workspace', command: 'node', args: ['server.mjs'] };
  const [started] = await addServerToClients(local, ['claude'], { ...fakeTool(), readAuth: () => [] });
  assert.equal(started.line, 'Claude Code: added.', 'a program the tool starts itself has no sign-in to mention');
});


test('one pass over the MCP lists reads and parses each config file once; a single question reads it afresh', () => {
  const dir = tempDir('sb-mcp-test-');
  const a = path.join(dir, 'a.json');
  const b = path.join(dir, 'b.json');
  fs.writeFileSync(a, JSON.stringify({ mcpServers: { one: { url: 'https://one.example.com/mcp' } }, history: 'x'.repeat(1000) }));
  fs.writeFileSync(b, JSON.stringify({ mcpServers: { two: { command: 'npx' } } }));
  const counted = (fn) => {
    const reads = new Map();
    const real = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => { reads.set(file, (reads.get(file) ?? 0) + 1); return real(file, ...rest); };
    try { fn(); } finally { fs.readFileSync = real; }
    return reads;
  };
  const pass = readsOnce();
  let servers;
  let names;
  const once = counted(() => {
    servers = registeredServers('claude', [a, b], pass);
    registeredServers('claude', [a, b], pass);
    names = readServerNames('claude', [a, b], pass);
  });
  assert.deepEqual(servers.map((x) => x.name), ['one', 'two']);
  assert.deepEqual(names, { names: ['one', 'two'], unreadable: false, unreadableCount: 0, partial: false });
  assert.deepEqual([once.get(a), once.get(b)], [1, 1], 'three questions, one read of each file');
  const fresh = counted(() => {
    registeredServers('claude', [a, b]);
    readServerNames('claude', [a, b]);
  });
  assert.deepEqual([fresh.get(a), fresh.get(b)], [2, 2], 'without a pass, each question reads the file now');
  // The window's whole pass (mcpWindowState) asks all three questions of each file and reads it once.
  let drawn = null;
  const whole = counted(() => { drawn = mcpWindowState({ registry: { servers: [], disabled: [] }, clients: [{ id: 'claude', name: 'Claude Code', available: true }], sync: () => {}, configFiles: () => [a, b], read: { auth: () => null, tools: () => 0 } }); });
  assert.deepEqual(drawn.servers.filter((x) => x.state.claude !== 'off').map((x) => x.name).sort(), ['one', 'two']);
  assert.deepEqual(drawn.unreadable, []);
  assert.deepEqual([whole.get(a), whole.get(b)], [1, 1], 'one read of each file for the whole pass');
  // A file that will not parse is still told apart from one that is not there.
  fs.writeFileSync(b, '{ not json');
  assert.deepEqual(readServerNames('claude', [a, b, path.join(dir, 'missing.json')], readsOnce()), { names: ['one'], unreadable: true, unreadableCount: 1, partial: true });
});

test('the fingerprint of the MCP files changes when one of them does, and only then', async () => {
  const dir = tempDir('sb-mcp-test-');
  const servers = path.join(dir, 'mcp.json');
  fs.writeFileSync(servers, '{"servers":[]}');
  const first = await mcpFilesStamp([], { serversFile: servers });
  assert.equal(await mcpFilesStamp([], { serversFile: servers }), first);
  fs.writeFileSync(servers, '{"servers":[{"name":"x","url":"https://x.example.com/mcp"}]}');
  assert.notEqual(await mcpFilesStamp([], { serversFile: servers }), first);
  assert.match(await mcpFilesStamp([], { serversFile: path.join(dir, 'gone.json') }), /\|-$/, 'a file that is not there is part of it too');
});
