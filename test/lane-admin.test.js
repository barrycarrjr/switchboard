import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addLane,
  buildLane,
  holdLane,
  laneProblem,
  markLaneTokenDead,
  nextLaneId,
  releaseLanes,
  removeLane,
  removeLaneToken,
  reorderLanes,
  setLaneBudget,
  setLaneToken,
  unknownLaneIds,
  vendorForHarness,
  BILLING_KINDS,
  resolveAllAccounts,
} from '../core/lane-admin.js';

const accounts = [
  { id: 'claude-work', provider: 'claude', label: 'Work', home: 'X:\\p\\.claude-work' },
  { id: 'codex-main', provider: 'codex', label: 'Main', home: 'X:\\p\\.codex' },
  { id: 'qwen-main', provider: 'qwen', label: 'Qwen', home: 'X:\\p\\.qwen' },
];

const settingsWith = (lanes = [], extra = {}) => ({ lanes, spendPolicies: {}, cooldowns: {}, ...extra });

test('vendorForHarness names the vendor behind each harness', () => {
  assert.equal(vendorForHarness('claude'), 'anthropic');
  assert.equal(vendorForHarness('codex'), 'openai');
  assert.equal(vendorForHarness('gemini'), 'google');
});

test('a harness with no separate vendor name answers to its own', () => {
  assert.equal(vendorForHarness('qwen'), 'qwen');
});

test('laneProblem refuses an account that is not registered', () => {
  const problem = laneProblem({ accountId: 'nope', billing: 'subscription' }, accounts, []);
  assert.match(problem, /no account with the id "nope"/);
});

test('laneProblem refuses billing it does not recognise', () => {
  const problem = laneProblem({ accountId: 'claude-work', billing: 'free' }, accounts, []);
  assert.match(problem, /billing must be one of/);
  for (const kind of BILLING_KINDS) {
    assert.equal(laneProblem({ accountId: 'claude-work', billing: kind }, accounts, []), null);
  }
});

test('laneProblem refuses a second lane that could never be selected', () => {
  const existing = [buildLane(accounts[0], 'subscription', 'lane-1')];
  const problem = laneProblem({ accountId: 'claude-work', billing: 'subscription' }, accounts, existing);
  assert.equal(problem, `"${accounts[0].label}" is already on the switching list as a subscription row (switchboard lanes: lane-1)`);
  const metered = laneProblem({ accountId: 'claude-work', billing: 'metered' }, accounts, [buildLane(accounts[0], 'metered', 'lane-2')]);
  assert.match(metered, /as a pay-per-use row/, 'the window\'s name for the billing');
});

test('the same account on different billing is a real second lane', () => {
  const existing = [buildLane(accounts[0], 'subscription', 'lane-1')];
  assert.equal(laneProblem({ accountId: 'claude-work', billing: 'metered' }, accounts, existing), null);
});

test('addLane appends at the lowest priority and fills in harness and vendor', () => {
  const first = addLane(settingsWith(), { accountId: 'claude-work' }, accounts, 1000);
  const second = addLane(first.settings, { accountId: 'codex-main' }, accounts, 2000);

  assert.deepEqual(second.settings.lanes.map((l) => l.id), ['lane-1000', 'lane-2000']);
  assert.deepEqual(first.lane, {
    id: 'lane-1000',
    harness: 'claude',
    provider: 'anthropic',
    accountId: 'claude-work',
    billing: 'subscription',
    capabilities: ['chat'],
  });
});

test('addLane leaves the settings it was given untouched', () => {
  const before = settingsWith();
  addLane(before, { accountId: 'claude-work' }, accounts, 1000);
  assert.equal(before.lanes.length, 0);
});

test('addLane throws what laneProblem says', () => {
  assert.throws(
    () => addLane(settingsWith(), { accountId: 'nope' }, accounts, 1000),
    /no account with the id/,
  );
});

test('removeLane also drops the budget and cooldown filed under that id', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'metered', 'lane-1'), buildLane(accounts[1], 'subscription', 'lane-2')],
    { spendPolicies: { 'lane-1': { budget: 5 } }, cooldowns: { 'lane-1': 999 } },
  );
  const next = removeLane(settings, 'lane-1');

  assert.deepEqual(next.lanes.map((l) => l.id), ['lane-2']);
  assert.deepEqual(next.spendPolicies, {});
  assert.deepEqual(next.cooldowns, {});
});

// A reused lane id must not inherit the moment an earlier lane was refused: read against
// a new hold, it could let a reading end a cooldown it has nothing to do with.
test('removeLane also drops the time a limit report held that lane', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'subscription', 'lane-1'), buildLane(accounts[1], 'subscription', 'lane-2')],
    { cooldowns: { 'lane-1': 999, 'lane-2': 888 }, cooldownSince: { 'lane-1': 111, 'lane-2': 222 } },
  );
  const next = removeLane(settings, 'lane-1');

  assert.deepEqual(next.cooldowns, { 'lane-2': 888 });
  assert.deepEqual(next.cooldownSince, { 'lane-2': 222 }, 'and the other lane keeps its own');
  assert.deepEqual(settings.cooldownSince, { 'lane-1': 111, 'lane-2': 222 }, 'the settings given are left as they were');
});

// Only a hold that answers a limit with a stated reset can later be matched to a meter
// (see cooldownEnd in core/lanes.js), so only that kind keeps the time it was placed.
test('holdLane keeps the time of a limit report, and a hold for anything else forgets one', () => {
  const settings = settingsWith([buildLane(accounts[0], 'subscription', 'lane-1')]);
  const limited = holdLane(settings, 'lane-1', 5_000, 1_000);
  assert.deepEqual(limited.cooldowns, { 'lane-1': 5_000 });
  assert.deepEqual(limited.cooldownSince, { 'lane-1': 1_000 });

  const other = holdLane(limited, 'lane-1', 2_000);
  assert.deepEqual(other.cooldowns, { 'lane-1': 2_000 });
  assert.deepEqual(other.cooldownSince, {}, 'the earlier limit cannot vouch for a hold placed for something else');
  assert.deepEqual(limited.cooldownSince, { 'lane-1': 1_000 }, 'and the settings given are left as they were');

  const fromOlder = holdLane({ lanes: settings.lanes }, 'lane-1', 5_000, 1_000);
  assert.deepEqual(fromOlder.cooldownSince, { 'lane-1': 1_000 }, 'settings that never carried either map still work');
});

test('releaseLanes clears a cooldown together with the time it was placed, and counts only lanes that were held', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'subscription', 'lane-1'), buildLane(accounts[1], 'subscription', 'lane-2')],
    { cooldowns: { 'lane-1': 999, 'lane-2': 888 }, cooldownSince: { 'lane-1': 111 } },
  );
  const { settings: next, cleared } = releaseLanes(settings, ['lane-1', 'lane-3']);

  assert.equal(cleared, 1, 'a lane that was not on cooldown is not counted');
  assert.deepEqual(next.cooldowns, { 'lane-2': 888 });
  assert.deepEqual(next.cooldownSince, {});
  assert.equal(releaseLanes(settings, []).cleared, 0);
  assert.deepEqual(settings.cooldowns, { 'lane-1': 999, 'lane-2': 888 }, 'the settings given are left as they were');
});

test('removeLane refuses an id that names no lane', () => {
  assert.throws(() => removeLane(settingsWith(), 'lane-nope'), /no longer on the switching list/);
});

test('removeLane also drops the lane token, so a reused id cannot inherit it', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'subscription', 'lane-1')],
    { laneTokens: { 'lane-1': { token: 'tok-x', accountId: 'claude-work', mintedAt: 1 } } },
  );
  const next = removeLane(settings, 'lane-1');
  assert.deepEqual(next.laneTokens, {});
});

test('setLaneToken stores token, account and mint time, and drops a previous dead mark', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'subscription', 'lane-1')],
    { laneTokens: { 'lane-1': { token: 'tok-old', accountId: 'claude-work', mintedAt: 1, dead: true, deadReason: 'revoked or expired', checkedAt: 2 } } },
  );
  const next = setLaneToken(settings, 'lane-1', { token: 'tok-new', accountId: 'claude-work', mintedAt: 3 });
  assert.deepEqual(next.laneTokens['lane-1'], { token: 'tok-new', accountId: 'claude-work', mintedAt: 3 });
  // Pure: the settings passed in keep the old entry.
  assert.equal(settings.laneTokens['lane-1'].dead, true);
});

test('setLaneToken refuses an unknown lane and an entry it could not stand behind', () => {
  const settings = settingsWith([buildLane(accounts[0], 'subscription', 'lane-1')]);
  const entry = { token: 'tok-x', accountId: 'claude-work', mintedAt: 1 };
  assert.throws(() => setLaneToken(settings, 'lane-nope', entry), /no lane with id/);
  assert.throws(() => setLaneToken(settings, 'lane-1', { ...entry, token: '' }), /non-empty string/);
  assert.throws(() => setLaneToken(settings, 'lane-1', { ...entry, accountId: '' }), /account id/);
  assert.throws(() => setLaneToken(settings, 'lane-1', { ...entry, mintedAt: 'yesterday' }), /time it was minted/);
});

test('setLaneToken carries the identity stamp, and a stamp present must be usable', () => {
  const settings = settingsWith([buildLane(accounts[0], 'subscription', 'lane-1')]);
  const entry = { token: 'tok-x', accountId: 'claude-work', mintedAt: 1 };
  const stamped = setLaneToken(settings, 'lane-1', { ...entry, organizationUuid: 'org-1', accountUuid: 'acct-1' });
  assert.deepEqual(stamped.laneTokens['lane-1'], {
    token: 'tok-x',
    accountId: 'claude-work',
    mintedAt: 1,
    organizationUuid: 'org-1',
    accountUuid: 'acct-1',
  });
  // An identity that recorded no account uuid stamps the organization alone.
  const orgOnly = setLaneToken(settings, 'lane-1', { ...entry, organizationUuid: 'org-1', accountUuid: null });
  assert.equal(orgOnly.laneTokens['lane-1'].organizationUuid, 'org-1');
  assert.equal('accountUuid' in orgOnly.laneTokens['lane-1'], false);
  // A malformed stamp stored silently would read back as "no stamp" and skip the
  // identity gate, so it is refused instead.
  assert.throws(() => setLaneToken(settings, 'lane-1', { ...entry, organizationUuid: '  ' }), /organization uuid/);
  assert.throws(() => setLaneToken(settings, 'lane-1', { ...entry, organizationUuid: 'org-1', accountUuid: 42 }), /account uuid/);
});

test('removeLaneToken deletes the entry and refuses an id with no token', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'subscription', 'lane-1')],
    { laneTokens: { 'lane-1': { token: 'tok-x', accountId: 'claude-work', mintedAt: 1 } } },
  );
  assert.deepEqual(removeLaneToken(settings, 'lane-1').laneTokens, {});
  assert.throws(() => removeLaneToken(settingsWith(), 'lane-1'), /no lane token/);
});

test('markLaneTokenDead keeps the entry and records why and when', () => {
  const settings = settingsWith(
    [buildLane(accounts[0], 'subscription', 'lane-1')],
    { laneTokens: { 'lane-1': { token: 'tok-x', accountId: 'claude-work', mintedAt: 1 } } },
  );
  const next = markLaneTokenDead(settings, 'lane-1', 'revoked or expired', 500);
  assert.deepEqual(next.laneTokens['lane-1'], {
    token: 'tok-x',
    accountId: 'claude-work',
    mintedAt: 1,
    dead: true,
    deadReason: 'revoked or expired',
    checkedAt: 500,
  });
  assert.throws(() => markLaneTokenDead(settingsWith(), 'lane-1', 'x'), /no lane token/);
  assert.throws(() => markLaneTokenDead(next, 'lane-1', '  '), /reason/);
});

test('reorderLanes keeps lanes left out of the list, at the end', () => {
  const settings = settingsWith([
    buildLane(accounts[0], 'subscription', 'lane-1'),
    buildLane(accounts[1], 'subscription', 'lane-2'),
    buildLane(accounts[2], 'subscription', 'lane-3'),
  ]);
  const next = reorderLanes(settings, ['lane-3', 'lane-1']);
  assert.deepEqual(next.lanes.map((l) => l.id), ['lane-3', 'lane-1', 'lane-2']);
});

test('reorderLanes ignores an id repeated in the list', () => {
  const settings = settingsWith([
    buildLane(accounts[0], 'subscription', 'lane-1'),
    buildLane(accounts[1], 'subscription', 'lane-2'),
  ]);
  const next = reorderLanes(settings, ['lane-2', 'lane-2']);
  assert.deepEqual(next.lanes.map((l) => l.id), ['lane-2', 'lane-1']);
});

test('unknownLaneIds names only the ids that match nothing', () => {
  const settings = settingsWith([buildLane(accounts[0], 'subscription', 'lane-1')]);
  assert.deepEqual(unknownLaneIds(settings, ['lane-1', 'lane-9']), ['lane-9']);
  assert.deepEqual(unknownLaneIds(settings, ['lane-1']), []);
});

test('setLaneBudget stores a number and clears on null', () => {
  const settings = settingsWith([buildLane(accounts[0], 'metered', 'lane-1')]);
  const set = setLaneBudget(settings, 'lane-1', '25');
  assert.deepEqual(set.spendPolicies['lane-1'], { budget: 25 });
  assert.deepEqual(setLaneBudget(set, 'lane-1', null).spendPolicies, {});
});

test('setLaneBudget refuses an amount that would block the lane while looking like a cap', () => {
  const settings = settingsWith([buildLane(accounts[0], 'metered', 'lane-1')]);
  assert.throws(() => setLaneBudget(settings, 'lane-1', 0), /greater than zero/);
  assert.throws(() => setLaneBudget(settings, 'lane-1', 'lots'), /greater than zero/);
});

test('setLaneBudget refuses an id that names no lane', () => {
  assert.throws(() => setLaneBudget(settingsWith(), 'lane-nope', 5), /no longer on the switching list/);
});

test('nextLaneId keeps the shape the app has always written', () => {
  assert.equal(nextLaneId(1787257314471), 'lane-1787257314471');
  assert.equal(nextLaneId(1787257314471, [{ id: 'lane-1' }]), 'lane-1787257314471', 'a free time is used as it is');
  assert.equal(nextLaneId(5, [{ id: 'lane-5' }, { id: 'lane-6' }]), 'lane-7', 'a taken time moves on to the next free millisecond');
});

test('rows added in the same millisecond each get an id of their own, so removing or moving one keeps the others', () => {
  const two = [...accounts, { id: 'codex-work', provider: 'codex', label: 'Work', home: 'X:\\p\\.codex-work' }];
  let settings = settingsWith([buildLane(accounts[0], 'subscription', 'lane-1000')]);
  for (const accountId of ['codex-main', 'codex-work', 'qwen-main']) settings = addLane(settings, { accountId }, two, 1000).settings;
  const ids = settings.lanes.map((l) => l.id);
  assert.equal(new Set(ids).size, ids.length, `every id is different: ${ids.join(', ')}`);
  assert.ok(ids.every((id) => /^lane-\d+$/.test(id)), 'and every one keeps the stored shape');
  const moved = reorderLanes(settings, [ids[2], ids[0], ids[1], ids[3]]);
  assert.equal(moved.lanes.length, 4, 'a reorder keeps every row');
  const removed = removeLane(settings, ids[1]);
  assert.deepEqual(removed.lanes.map((l) => l.accountId), ['claude-work', 'codex-work', 'qwen-main'], 'Remove takes away only the one row');
  const held = holdLane(settings, ids[1], 99);
  assert.deepEqual(Object.keys(held.cooldowns), [ids[1]], 'a hold is filed under the one row');
});

test('vendorForHarness names vendors for single-sign-in and installed CLI tools', () => {
  assert.equal(vendorForHarness('antigravity'), 'google');
  assert.equal(vendorForHarness('copilot'), 'github');
  assert.equal(vendorForHarness('junie'), 'jetbrains');
  assert.equal(vendorForHarness('grok'), 'xai');
  assert.equal(vendorForHarness('ollama'), 'ollama');
});

test('resolveAllAccounts includes single-sign-in accounts when signed in or installed', async () => {
  const reg = { accounts: [{ id: 'claude-1', provider: 'claude', label: 'Claude 1', home: 'X:\\p\\.claude' }] };
  const all = await resolveAllAccounts(reg, {
    antigravityFn: async () => ({ signedIn: true, cliInstalled: true, who: 'test-user', plan: 'Pro' }),
    presenceFn: async () => [
      { id: 'copilot', name: 'GitHub Copilot CLI', signedIn: true, who: 'ghuser', cliInstalled: true },
      { id: 'junie', name: 'Junie CLI', signedIn: true, who: 'jetbrains-user', cliInstalled: true },
    ],
    installedFn: async () => [{ id: 'grok', installed: true, name: 'Grok' }],
  });

  const ids = all.map((a) => a.id);
  assert.ok(ids.includes('claude-1'));
  assert.ok(ids.includes('antigravity'));
  assert.ok(ids.includes('copilot'));
  assert.ok(ids.includes('junie'));
  assert.ok(ids.includes('grok'));

  const ag = all.find((a) => a.id === 'antigravity');
  assert.equal(ag.provider, 'antigravity');
  assert.equal(ag.label, 'Antigravity (test-user, Pro)');
  assert.equal(ag.login.signedIn, true);
});

test('addLane supports Antigravity and Copilot single-sign-in accounts', () => {
  const all = [
    { id: 'antigravity', provider: 'antigravity', label: 'Antigravity', home: 'X:\\p\\.agy' },
    { id: 'copilot', provider: 'copilot', label: 'Copilot', home: 'X:\\p\\.copilot' },
  ];
  const first = addLane(settingsWith(), { accountId: 'antigravity' }, all, 1000);
  assert.equal(first.lane.harness, 'antigravity');
  assert.equal(first.lane.provider, 'google');

  const second = addLane(first.settings, { accountId: 'copilot' }, all, 2000);
  assert.equal(second.lane.harness, 'copilot');
  assert.equal(second.lane.provider, 'github');
});

test('resolveAllAccounts does not duplicate multi-account providers like Claude or Codex', async () => {
  const reg = {
    accounts: [
      { id: 'claude-1', provider: 'claude', label: 'Claude Acc 1', home: '/mock/c1' },
      { id: 'codex-1', provider: 'codex', label: 'Codex Acc 1', home: '/mock/o1' },
    ],
  };
  const all = await resolveAllAccounts(reg, {
    antigravityFn: async () => null,
    presenceFn: async () => [],
    installedFn: async () => [
      { id: 'claude', installed: true, name: 'Claude Code' },
      { id: 'codex', installed: true, name: 'Codex' },
      { id: 'grok', installed: true, name: 'Grok' },
    ],
  });

  const ids = all.map((a) => a.id);
  assert.ok(ids.includes('claude-1'));
  assert.ok(ids.includes('codex-1'));
  assert.ok(ids.includes('grok'));
  assert.ok(!ids.includes('claude'));
  assert.ok(!ids.includes('codex'));

  assert.equal(all.filter((a) => a.provider === 'claude').length, 1);
  assert.equal(all.filter((a) => a.provider === 'codex').length, 1);
});

test('every maker a switching list row can be given has a name for the window', async () => {
  const { VENDOR_IDS, VENDOR_NAMES } = await import('../core/lane-admin.js');
  const unnamed = VENDOR_IDS.filter((id) => !Object.prototype.hasOwnProperty.call(VENDOR_NAMES, id));
  assert.deepEqual(unnamed, [], 'a maker added to VENDORS needs its name in VENDOR_NAMES, or the row shows no maker');
  assert.equal(VENDOR_NAMES.anthropic, 'Anthropic');
});
