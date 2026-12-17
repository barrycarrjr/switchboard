import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The interface lives in one HTML file, so there is nothing to import. These tests lift
 * its card helpers out of index.html and run them against a DOM small enough to read.
 * What they protect is the promise the pages make together: one card shape for every
 * account, lane and settings block, and a section only for the tools this machine has.
 */
const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8');

/** Pull one top-level `const x = ...` line or `function x() { ... }` block out of the page. */
function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `) || l.startsWith(`function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  if (lines[start].startsWith('const ')) return lines[start];
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

function makeDom() {
  const createElement = (tag) => {
    const node = {
      tag,
      className: '',
      innerHTML: '',
      textContent: '',
      title: '',
      style: { setProperty(k, v) { this[k] = v; } },
      attrs: {},
      children: [],
      handlers: {},
      classList: {
        add: (c) => { if (!node.className.split(' ').includes(c)) node.className = `${node.className} ${c}`.trim(); },
        remove: (c) => { node.className = node.className.split(' ').filter((x) => x && x !== c).join(' '); },
        contains: (c) => node.className.split(' ').includes(c),
        toggle: (c, on) => (on ? node.classList.add(c) : node.classList.remove(c)),
      },
      setAttribute: (k, v) => { node.attrs[k] = v; },
      getAttribute: (k) => node.attrs[k] ?? null,
      addEventListener: (ev, fn) => { (node.handlers[ev] ||= []).push(fn); },
      appendChild: (child) => { node.children.push(child); return child; },
      replaceChildren: (...kids) => { node.children = kids; },
      click: () => (node.handlers.click || []).forEach((fn) => fn({})),
    };
    return node;
  };
  return { document: { createElement, createTextNode: (text) => ({ tag: '#text', textContent: text, className: '' }) } };
}

function load(names, exports) {
  const { document } = makeDom();
  const src = [lift('el'), lift('esc'), lift('safeColor'), lift('colorDot'), lift('accountDot'), lift('cardStartsFolded'), lift('setCardFolded'), lift('detailsCardShell'), ...names.map(lift), `return { ${exports.join(', ')} };`].join('\n');
  return new Function('document', src)(document);
}

const PROVIDERS = [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }, { id: 'gemini', name: 'Gemini CLI' }];

test('a tool with a registered account gets its own section', () => {
  const { splitToolsByPresence } = load(['splitToolsByPresence'], ['splitToolsByPresence']);
  const { present, absent } = splitToolsByPresence(PROVIDERS, [{ provider: 'claude' }], []);
  assert.deepEqual(present.map((p) => p.id), ['claude']);
  assert.deepEqual(absent.map((p) => p.id), ['codex', 'gemini']);
});

test('a signed-in folder waiting to be registered counts as having the tool', () => {
  const { splitToolsByPresence } = load(['splitToolsByPresence'], ['splitToolsByPresence']);
  const { present, absent } = splitToolsByPresence(PROVIDERS, [], [{ provider: 'codex' }]);
  assert.deepEqual(present.map((p) => p.id), ['codex']);
  assert.deepEqual(absent.map((p) => p.id), ['claude', 'gemini']);
});

test('a tool you do not have never takes a section, and nothing is lost', () => {
  const { splitToolsByPresence } = load(['splitToolsByPresence'], ['splitToolsByPresence']);
  const { present, absent } = splitToolsByPresence(PROVIDERS, [], []);
  assert.deepEqual(present, []);
  assert.deepEqual(absent.map((p) => p.id), ['claude', 'codex', 'gemini'], 'still offered, in order, behind the shelf');
});

test('an account and a vendor-managed tool build the same card', () => {
  const { cardShell, cardSignIn } = load(['cardArea', 'cardShell', 'cardSignIn'], ['cardShell', 'cardSignIn']);

  const account = cardShell({
    titleId: 'account-claude-1',
    title: 'Main Account',
    badge: 'CURRENT',
    person: 'account owner · max plan',
    folder: 'D:\\profiles\\one\\.claude',
    accent: true,
  });
  cardSignIn(account.card, { signedIn: true, detail: 'Signed in', note: 'Status checked by Claude Code' });

  const tool = cardShell({
    titleId: 'account-tool-copilot',
    title: 'Copilot CLI',
    person: 'GitHub account · the signed-in user',
  });
  cardSignIn(tool.card, { signedIn: false, detail: 'Not signed in', note: 'CLI installed' });

  assert.equal(account.card.tag, tool.card.tag, 'the same element');
  assert.equal(account.card.className, 'acct account-card is-default');
  assert.equal(tool.card.className, 'acct account-card', 'no accent, but the same card');
  for (const built of [account, tool]) {
    assert.equal(built.card.children.length, 2, 'a head and a sign-in area, in that order');
    assert.equal(built.card.children[0].className, 'account-head');
  }
  assert.equal(account.card.children[1].className, 'account-area signin-area');
  assert.equal(tool.card.children[1].className, 'account-area signin-area warn', 'a signed-out tool is flagged like a signed-out account');

  const [accountHead, toolHead] = [account.card.children[0], tool.card.children[0]];
  assert.deepEqual(accountHead.children.map((c) => c.className), ['account-identity', 'account-actions']);
  assert.deepEqual(toolHead.children.map((c) => c.className), ['account-identity', 'account-actions']);
  assert.deepEqual(
    accountHead.children[0].children.map((c) => c.className),
    ['account-title', 'account-person', 'account-path'],
  );
  assert.deepEqual(
    toolHead.children[0].children.map((c) => c.className),
    ['account-title', 'account-person'],
    'a tool with no folder to open simply omits that line',
  );
});

test('the sign-in area carries both of its buttons, grouped together', () => {
  const { cardShell, cardSignIn } = load(['cardArea', 'cardShell', 'cardSignIn'], ['cardShell', 'cardSignIn']);
  const { card } = cardShell({ titleId: 'account-claude-1', title: 'Main Account' });
  const reauth = { tag: 'button', className: 'btn', textContent: 'Sign in again' };
  const signout = { tag: 'button', className: 'btn ghost', textContent: 'Sign out' };
  const area = cardSignIn(card, { signedIn: true, detail: 'Signed in', buttons: [reauth, signout] });

  const status = area.children.find((c) => String(c.className).startsWith('signin-status'));
  const row = status.children.find((c) => c.className === 'signin-actions');
  assert.deepEqual(row.children.map((c) => c.textContent), ['Sign in again', 'Sign out']);

  // A card with one button keeps the same shape, so the two never sit differently.
  const { card: single } = cardShell({ titleId: 'account-tool-copilot', title: 'Copilot CLI' });
  const only = cardSignIn(single, { signedIn: false, detail: 'Not signed in', button: reauth });
  const onlyStatus = only.children.find((c) => String(c.className).startsWith('signin-status'));
  assert.equal(onlyStatus.children.filter((c) => c.className === 'signin-actions').length, 1);
});

/**
 * Signing out removes something, so the button may only appear where it can actually do
 * that: a vendor with its own logout command, and a login that is really there. Gemini
 * CLI and Qwen Code sign out from inside their own sessions, and a button that quietly
 * did nothing would be worse than no button.
 */
test('sign-out is offered only where the vendor has a logout command and a login to remove', () => {
  const { offersSignOut } = load(['offersSignOut'], ['offersSignOut']);
  const claude = { id: 'claude', canSignOut: true };
  const gemini = { id: 'gemini', canSignOut: false };
  assert.equal(offersSignOut(claude, { signedIn: true }), true);
  assert.equal(offersSignOut(claude, { signedIn: false }), false, 'nothing to sign out of');
  assert.equal(offersSignOut(claude, { signedIn: null }), false, 'an unreadable status is not a login');
  assert.equal(offersSignOut(gemini, { signedIn: true }), false, 'no vendor command to run');
  assert.equal(offersSignOut(undefined, { signedIn: true }), false);
});

test('a folder not on the list yet is offered as the same card, with Add on it', () => {
  const { candidateCard } = load(
    ['setUsageSummary', 'showUsageState', 'cardArea', 'cardShell', 'cardButton', 'cardUsage', 'candidateCard'],
    ['candidateCard'],
  );
  const card = candidateCard({ provider: 'claude', label: 'work', home: 'D:\\profiles\\work\\.claude' });
  assert.equal(card.className, 'acct account-card compact', 'folded, like every card on Accounts that needs nothing');
  const [head, usage] = card.children;
  const [row, folder] = head.children;
  assert.deepEqual(row.children[1].children.map((b) => b.innerHTML.replace(/<svg.*$/, '')), ['Add', 'Details']);
  assert.deepEqual(
    [row.children[0].className, folder.className],
    ['account-title', 'account-path'],
    'a folder nobody has registered has no person to name yet',
  );
  assert.equal(usage.className, 'account-area usage-area');
  assert.equal(usage.children[1].children[0].className, 'usage-state');
});

test('the shelf lists only the tools you do not have, and the button opens it', () => {
  const { shelfSection } = load(['cardButton', 'shelfNote', 'foldRow', 'shelfSection'], ['shelfSection']);
  const section = shelfSection([{ id: 'qwen', name: 'Qwen Code', note: 'Signs in with Qwen OAuth.' }], false);
  const [toggle, list] = section.children;

  assert.equal(toggle.innerHTML, '+ Add another tool');
  assert.equal(toggle.attrs['aria-expanded'], 'false');
  assert.equal(list.className, 'tool-shelf', 'closed until asked for');
  assert.deepEqual(list.children.map((row) => row.children[0].children[0].innerHTML), ['Qwen Code']);
  assert.equal(list.children[0].children[0].children[1].innerHTML, 'Signs in with Qwen OAuth.');

  toggle.click();
  assert.equal(list.classList.contains('open'), true);
  assert.equal(toggle.attrs['aria-expanded'], 'true');
  assert.equal(toggle.textContent, 'Hide other tools');
  toggle.click();
  assert.equal(list.classList.contains('open'), false);
  assert.equal(toggle.attrs['aria-expanded'], 'false');
});

test('with nothing registered the shelf opens itself, because it is the whole page', () => {
  const { shelfSection } = load(['cardButton', 'shelfNote', 'foldRow', 'shelfSection'], ['shelfSection']);
  const [toggle, list] = shelfSection([{ id: 'claude', name: 'Claude Code', note: null }], true).children;
  assert.equal(list.classList.contains('open'), true);
  assert.equal(toggle.innerHTML, 'Hide other tools');
  assert.equal(toggle.attrs['aria-expanded'], 'true');
});

test('the usage area is present on every card, filled or not', () => {
  const { cardShell, cardUsage } = load(['cardArea', 'cardShell', 'cardUsage'], ['cardShell', 'cardUsage']);
  const { card } = cardShell({ titleId: 'account-tool-junie', title: 'Junie' });
  const { summary, content } = cardUsage(card);
  assert.equal(card.children[1].className, 'account-area usage-area');
  assert.equal(summary.className, 'usage-summary');
  assert.equal(content.attrs['aria-live'], 'polite');
});

test('a card carries as many labelled areas as the thing it describes has', () => {
  const { cardShell, cardArea, cardNote } = load(['cardArea', 'cardNote', 'cardShell'], ['cardShell', 'cardArea', 'cardNote']);
  const { card } = cardShell({ titleId: 'about-config', title: 'Switchboard configuration' });
  cardNote(card, 'What is included', 'Folder paths, never tokens.');
  const { area } = cardArea(card, 'Updates', 'note-area');
  area.appendChild({ tag: 'div', className: 'qnote', children: [] });

  assert.deepEqual(card.children.map((c) => c.className), [
    'account-head',
    'account-area note-area',
    'account-area note-area',
  ]);
  const [, included] = card.children;
  assert.equal(included.children[0].children[0].innerHTML, 'What is included', 'the area names itself');
  assert.equal(included.children[1].className, 'qnote');
});

test('a lane is the same card as the account it points at', () => {
  const { laneCard } = load(
    ['cardArea', 'cardShell', 'cardButton', 'laneToolLabel', 'laneCard'],
    ['laneCard'],
  );
  const lane = { id: 'lane-1', provider: 'anthropic', harness: 'claude', accountId: 'claude-1', billing: 'subscription' };
  const card = laneCard(lane, { id: 'claude-1', label: 'Main Account' }, { onRemove() {}, toolName: 'Claude Code', vendorName: 'Anthropic' });

  assert.equal(card.className, 'acct account-card');
  const [head, billing] = card.children;
  assert.equal(head.children[0].children[0].children[0].innerHTML, 'Main Account');
  assert.equal(head.children[0].children[1].innerHTML, 'Claude Code (Anthropic)', 'the tool, then the AI service that makes it');
  const bare = laneCard(lane, { id: 'claude-1', label: 'Main Account' }, { onRemove() {} });
  assert.equal(bare.children[0].children[0].children[1].innerHTML, 'claude', 'with no names from core, the id stands in for the tool and no maker is guessed');
  assert.deepEqual(head.children[1].children.map((b) => b.innerHTML), ['Remove'], 'no spending limit button on a subscription row');
  assert.equal(billing.className, 'account-area note-area');
  assert.equal(billing.children[1].children[0].innerHTML, 'Subscription');
});

// Lanes could always be dragged into a new order, but only a grab cursor said so, and only
// once the pointer was over a card, so the order read as fixed. A reorderable lane now
// carries a grip at its left edge.
test('a lane that can be reordered shows a grip on its left, and one that cannot does not', () => {
  const { laneCard } = load(['cardArea', 'dragHandle', 'cardShell', 'cardButton', 'laneToolLabel', 'laneCard'], ['laneCard']);
  const lane = { id: 'lane-1', provider: 'anthropic', harness: 'claude', accountId: 'claude-1', billing: 'subscription' };

  const [head] = laneCard(lane, { id: 'claude-1', label: 'Main Account' }, { onRemove() {}, reorderable: true }).children;
  assert.deepEqual(head.children.map((c) => c.className), ['drag-handle', 'account-identity', 'account-actions'], 'the grip comes first, at the left');
  const grip = head.children[0];
  assert.equal(grip.title, 'Drag to reorder', 'hovering it says what it is for');
  assert.equal(grip.attrs['aria-hidden'], 'true', 'a picture of what the mouse can do, not a control');

  const [single] = laneCard(lane, { id: 'claude-1', label: 'Main Account' }, { onRemove() {} }).children;
  assert.deepEqual(single.children.map((c) => c.className), ['account-identity', 'account-actions'], 'nothing to reorder, no grip');
});

test('the lanes and the apps list both draw the grip only when there are two to reorder', () => {
  assert.match(HTML, /const reorderable = data\.lanes\.length > 1;/);
  assert.match(HTML, /card\.draggable = reorderable;/);
  assert.match(HTML, /const reorderable = apps\.length > 1;/);
  assert.match(HTML, /row\.draggable = reorderable;/);
  assert.match(HTML, /if \(reorderable\) row\.appendChild\(dragHandle\(\)\);/);
});

test('a metered lane with no budget says so, and offers the button that fixes it', () => {
  const { laneCard } = load(['cardArea', 'cardShell', 'cardButton', 'laneToolLabel', 'laneCard'], ['laneCard']);
  const lane = { id: 'lane-2', provider: 'openai', harness: 'codex', accountId: 'codex-1', billing: 'metered' };
  const card = laneCard(lane, { id: 'codex-1', label: 'Work' }, { budget: null, onSetBudget() {}, onRemove() {} });

  const [head, billing] = card.children;
  assert.deepEqual(head.children[1].children.map((b) => b.innerHTML), ['Set spending limit', 'Remove']);
  assert.equal(billing.className, 'account-area note-area warn', 'a lane that cannot be chosen is tinted');
  const chip = billing.children[1].children[1];
  assert.equal(chip.className, 'chip bad');
  assert.equal(chip.innerHTML, 'No spending limit set, so Switchboard skips this row');
  assert.equal(billing.children[1].children[0].innerHTML, 'Pay per use (API key)');
  assert.equal(billing.children[2].innerHTML, 'Billed for what you use, not by a monthly plan. Switchboard skips the row until a spending limit above zero is set.',
    'the one line for pay per use, in plain sight under the billing');
});

test('a lane whose account was unregistered says what is wrong instead of showing a blank', () => {
  const { laneCard } = load(['cardArea', 'cardShell', 'cardButton', 'laneToolLabel', 'laneCard'], ['laneCard']);
  const lane = { id: 'lane-3', provider: 'anthropic', harness: 'claude', accountId: 'gone', billing: 'subscription' };
  const card = laneCard(lane, undefined, { onRemove() {} });
  assert.equal(card.children[0].children[0].children[0].children[0].innerHTML, 'Account missing');
  assert.match(card.children[1].children[2].innerHTML, /no longer on Switchboard's list/);
  assert.equal(card.children[1].className, 'account-area note-area warn');
});

/**
 * The account marked here is the one new terminals and newly launched tools will use, and
 * "default" read as "the one it came with" rather than "the one you switched to". These
 * assertions pin the words themselves, because nothing else in the suite renders them and a
 * copy change is exactly the kind of thing that slides back without anyone noticing.
 */
test('the marked account is named for what it does, new terminals, not as a default', () => {
  assert.match(HTML, /if \(a\.id === p\?\.activeAccountId\) return 'NEW TERMINALS';/, 'the badge says what the account is used for');
  assert.match(HTML, /cardButton\('Use for new terminals'/, 'the button says what Switchboard does');
  assert.match(HTML, /`New terminals use: \$\{active\.label\}/, 'the section header says what the mark means');
  assert.doesNotMatch(HTML, /'DEFAULT'|Make default|Default for new sessions|'CURRENT'|Switch to this|New sessions use/, 'no default or current wording is left on the accounts page');
});

/**
 * Switching to an account nobody is signed into hands every new terminal a folder that
 * cannot run anything, and the usage watch already refuses to make such an account the
 * default by itself. These pin the two halves of that: what counts as a refusal, and
 * that a refused button really cannot act.
 */
test('a confirmed signed-out account cannot be made the default', () => {
  const { switchBlockedReason } = load(['switchBlockedReason'], ['switchBlockedReason']);
  assert.equal(
    switchBlockedReason('Main Account', { signedIn: false, detail: 'Not signed in' }),
    'Not signed in. Sign Main Account in before using it for new terminals.',
  );
  assert.equal(
    switchBlockedReason('Main Account', { signedIn: false, detail: 'Claude is using API-key authentication, not this Claude subscription login' }),
    'Claude is using API-key authentication, not this Claude subscription login. Sign Main Account in before using it for new terminals.',
    'the reason names what is actually wrong, not just "signed out"',
  );
});

test('a sign-in that could not be read still allows the switch', () => {
  const { switchBlockedReason } = load(['switchBlockedReason'], ['switchBlockedReason']);
  assert.equal(switchBlockedReason('Secondary', { signedIn: true, detail: 'Signed in' }), null);
  assert.equal(
    switchBlockedReason('Secondary', { signedIn: null, detail: 'Sign-in status unavailable' }),
    null,
    'an unreachable check is not evidence of being signed out',
  );
  assert.equal(switchBlockedReason('Secondary', undefined), null, 'nor is a card drawn before any reading arrived');
});

test('the account card puts that refusal on the switch button', () => {
  assert.match(HTML, /const blocked = switchBlockedReason\(a\.label, login\);/, 'the card asks before offering the switch');
  assert.match(HTML, /disabled: Boolean\(blocked\)/, 'a refused switch is disabled, not merely explained');
  assert.match(HTML, /title: blocked \?\?/, 'the reason becomes the hover text');
});

/**
 * With lanes and the watch switching automatically, a switch made on a card is put back
 * within five minutes, so the card says where the choice is made instead. Whether that
 * applies, and the words, come from core with the state; the card only draws them.
 */
const SWITCH_HELPERS = ['cardButton', 'switchBlockedReason', 'switchControl'];

test('with the default following the lanes, a card says so where the switch would be', () => {
  const { switchControl } = load(SWITCH_HELPERS, ['switchControl']);
  const note = 'While the watch is set to switch automatically, new Claude Code sessions use the ready account whose weekly quota resets soonest.';
  const p = { id: 'claude', name: 'Claude Code', followsLanes: true, followsLanesNote: note };
  const control = switchControl(p, { id: 'b', label: 'Secondary' }, { signedIn: true });
  assert.equal(control.innerHTML, 'Picked automatically');
  assert.equal(control.className, 'btn link', 'quiet, and not the primary action it replaces');
  assert.equal(control.title, note, 'hovering it says why, and how to choose by hand');
  assert.ok(!control.disabled, 'it takes you to the lanes rather than sitting there inert');
});

test('otherwise a card offers the switch exactly as before, refusal included', () => {
  const { switchControl } = load(SWITCH_HELPERS, ['switchControl']);
  const p = { id: 'claude', name: 'Claude Code', followsLanes: false, followsLanesNote: null };
  const live = switchControl(p, { id: 'b', label: 'Secondary' }, { signedIn: true });
  assert.equal(live.innerHTML, 'Use for new terminals');
  assert.equal(live.className, 'btn primary');
  assert.equal(live.title, 'Use Secondary for new Claude Code terminals');
  const refused = switchControl(p, { id: 'b', label: 'Secondary' }, { signedIn: false, detail: 'Not signed in' });
  assert.equal(refused.disabled, true);
});

test('the section summary says how the account in use is picked when the watch picks it', () => {
  const { accountsSectionSummary } = load(['accountsSectionSummary'], ['accountsSectionSummary']);
  assert.equal(accountsSectionSummary(2, 0, { label: 'Main Account' }, true), 'New terminals use: Main Account, picked by soonest weekly reset · 2 accounts');
  assert.equal(accountsSectionSummary(2, 0, { label: 'Work' }, true, false), 'New terminals use: Work, set by the switching list · 2 accounts',
    'a tool with nothing ranked by reset says the switching list sets it');
  assert.equal(accountsSectionSummary(2, 0, { label: 'Main Account' }), 'New terminals use: Main Account · 2 accounts');
});

// Found in review: the page listed an account that resets sooner below one that resets
// later, beside "picked by soonest weekly reset", and said nothing about why.
test('an account passed over for being near its limit is badged, and the one in use stays NEW TERMINALS', () => {
  const { accountBadge } = load(['accountBadge'], ['accountBadge']);
  const p = { activeAccountId: 'main', nearlyOutIds: ['third'], outIds: ['fourth'] };
  assert.equal(accountBadge(p, { id: 'main' }), 'NEW TERMINALS');
  assert.equal(accountBadge(p, { id: 'third' }), 'NEARLY AT LIMIT');
  assert.equal(accountBadge(p, { id: 'fourth' }), 'LIMIT REACHED');
  assert.equal(accountBadge(p, { id: 'second' }), null);
  assert.equal(accountBadge({ activeAccountId: 'main' }, { id: 'third' }), null, 'nothing is marked where the watch is not picking');
  assert.match(HTML, /badge: accountBadge\(p, a\),/, 'and the card uses it');
});

test('a tool whose lanes are not ranked by reset says the switching list sets it', () => {
  const { switchControl } = load(SWITCH_HELPERS, ['switchControl']);
  const p = { id: 'gemini', name: 'Gemini CLI', followsLanes: true, ranksByReset: false, followsLanesNote: 'New Gemini CLI sessions follow your lane order.' };
  assert.equal(switchControl(p, { id: 'b', label: 'Work' }, { signedIn: true }).innerHTML, 'Set by the switching list');
});

test('a tool with no usage reading does not claim its lanes set the account', () => {
  const { switchControl } = load(SWITCH_HELPERS, ['switchControl']);
  const p = { id: 'gemini', name: 'Gemini CLI', hasQuota: false, followsLanes: true, ranksByReset: false, followsLanesNote: 'Switchboard reads no usage for Gemini CLI.' };
  assert.equal(switchControl(p, { id: 'b', label: 'Work' }, { signedIn: true }).innerHTML, 'No usage reading');
});

// The wiring that keeps the page in step with the tray, pinned at source because
// renderAccounts needs the whole app to run. Without the first, the panel was rebuilt on
// every poll; without the second, the cards went back to registry order beside a summary
// saying how the order is decided.
test('the accounts page records the order it drew and lists cards through the shared order', () => {
  assert.match(HTML, /drawnOrder = listOrderSignature\(state\.providers\);/);
  assert.match(HTML, /const mine = accountsInListOrder\(state\.accounts\.filter\(\(a\) => a\.provider === p\.id\), p\);/);
  const main = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main.js'), 'utf8');
  assert.match(main, /p\.accountOrder = accountUseOrder\(reg\.accounts, settings\.lanes, p\.id, listOrderContext, p\.activeAccountId\)/);
  assert.match(main, /loginStates: loginStatesFrom\(signedIn\), cooldowns: settings\.cooldowns/, 'from the same sign-ins and cooldowns the tray menu is built from');
  assert.match(main, /cooldowns: settings\.cooldowns,\s+overrideBlocking/, 'and the tray is given the cooldowns too');
  assert.match(main, /const byReset = ranksByReset\(settings, p\.id, reg\.accounts\);/);
  assert.match(main, /followsLanesNote\(p\.name, byReset, Boolean\(p\.quota\)\)/);
  assert.match(main, /!notes\[id\] && tooFullForDefault\(/, 'an account the tray has a note for is not badged nearly out');
});

// Each of these builds its own picture of which lanes are held, and a cooldown can only be
// judged with the time a limit report placed it (cooldownEnd in core/lanes.js). One of
// them left without it would go on holding an account the others had already let back
// in. Pinned at source because main.js and the command line need the whole app to run.
test('the page, the tray and the command line all judge a cooldown with the time it was placed', () => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const main = fs.readFileSync(path.join(root, 'src', 'main.js'), 'utf8');
  assert.match(main, /cooldowns: settings\.cooldowns, cooldownSince: settings\.cooldownSince \};/, 'the order the page lists accounts in');
  assert.match(main, /cooldownSince: settings\.cooldownSince,\s+cooldowns: settings\.cooldowns,/, 'what the tray menu and the usage monitor are built from');
  const cli = fs.readFileSync(path.join(root, 'bin', 'cli.js'), 'utf8');
  assert.match(cli, /context: \{ now, loginStates: \{\}, quotas: \{\}, spendPolicies, cooldowns, cooldownSince, requirements: overrides \}/, 'run, dry-run and the fallback');
});

// run, dry-run and the fallback all rank from what is already cached, and none of them may
// quietly go back to reading every account of a tool from the vendor.
test('every lane selection on the command line ranks from the cached look', () => {
  const cli = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js'), 'utf8');
  assert.equal((cli.match(/bySoonestReset: ordersBySoonestReset\(\w+\), peekAccount/g) ?? []).length, 3, 'dry-run, run and the fallback');
  assert.match(cli, /quota: lastSharedQuota\(account\.id\) \?\? undefined/);
});

// Asked for on 2026-10-26: the summary said the account was picked automatically while
// the cards beside it sat in the order they were registered.
test('when the watch picks the account, cards are listed in the order the accounts would be used', () => {
  const { accountsInListOrder } = load(['accountsInListOrder'], ['accountsInListOrder']);
  const accounts = [{ id: 'main' }, { id: 'second' }, { id: 'third' }];
  const ids = (list) => list.map((a) => a.id);
  assert.deepEqual(ids(accountsInListOrder(accounts, { activeAccountId: 'second', accountOrder: ['second', 'third', 'main'] })), ['second', 'third', 'main']);
  assert.deepEqual(ids(accountsInListOrder(accounts, { activeAccountId: 'main', accountOrder: ['second', 'third', 'main'] })), ['second', 'third', 'main'],
    'the order is the one they would be used in, even in the minutes before the watch moves the default');
  assert.deepEqual(ids(accountsInListOrder(accounts, { activeAccountId: 'third', accountOrder: null })), ['third', 'main', 'second'],
    'when a person is choosing, the account in use comes first as it always has');
  assert.deepEqual(ids(accounts), ['main', 'second', 'third'], 'and the list it was given is left alone');
});

test('the lanes page says what the watch setting adds to the order', () => {
  const { lanesWatchNote } = load(['lanesWatchNote'], ['lanesWatchNote']);
  assert.match(lanesWatchNote('auto'), /new terminals follow this list too/);
  assert.match(lanesWatchNote('auto'), /does not offer to switch it by hand/);
  assert.doesNotMatch(lanesWatchNote('auto'), /weekly reset/, 'with no tool ranked, nothing is claimed about resets');
  const ranked = lanesWatchNote('auto', ['Claude Code', 'Codex']);
  assert.match(ranked, /For Claude Code and Codex, runs and new terminals take the subscription accounts soonest weekly reset first/);
  assert.match(ranked, /still decides which tool comes first and settles accounts that reset at the same time/);
  assert.match(lanesWatchNote('auto', ['Claude Code']), /For Claude Code, runs/);
  assert.match(lanesWatchNote('auto', [], ['Gemini CLI']), /Gemini CLI report no usage, so Switchboard never moves their new terminals between subscription accounts/,
    'a tool the watch leaves alone is named, so reordering it is not mistaken for changing its default');
  assert.match(lanesWatchNote('notify'), /suggests moving/);
  assert.equal(lanesWatchNote('off'), null, 'doing nothing adds nothing');
  assert.equal(lanesWatchNote(undefined), null);
});

test('a disabled card button says why and cannot be clicked', () => {
  const { cardButton } = load(['cardButton'], ['cardButton']);
  let ran = 0;

  const live = cardButton('Switch to this', () => { ran += 1; }, { primary: true, title: 'Use Secondary for new Claude Code sessions' });
  live.click();
  assert.equal(ran, 1);
  assert.ok(!live.disabled, 'a usable button is left alone');

  const blocked = cardButton('Use for new terminals', () => { ran += 1; }, { primary: true, disabled: true, title: 'Not signed in. Sign Main Account in before using it for new terminals.' });
  blocked.click();
  assert.equal(ran, 1, 'the handler never runs');
  assert.equal(blocked.disabled, true);
  assert.equal(blocked.title, 'Not signed in. Sign Main Account in before using it for new terminals.', 'hovering it says why');
  assert.equal(blocked.className, 'btn primary', 'it stays the same button, only unusable');
});

// ---- A tool that is not on the machine ----

test('a tool that is not installed takes no section, whatever is registered for it', () => {
  const { splitToolsByPresence } = load(['splitToolsByPresence'], ['splitToolsByPresence']);
  // Installing a tool makes Switchboard register its folder, so uninstalling leaves an
  // account behind. That account kept an empty section alive, with every button inert.
  const providers = [{ id: 'qwen', name: 'Qwen Code', installed: false }];

  const { present, absent } = splitToolsByPresence(providers, [{ provider: 'qwen' }], [{ provider: 'qwen' }]);

  assert.deepEqual(present, []);
  assert.deepEqual(absent.map((p) => p.id), ['qwen']);
});

test('an installed tool with a registered account still gets its section', () => {
  const { splitToolsByPresence } = load(['splitToolsByPresence'], ['splitToolsByPresence']);
  const providers = [{ id: 'codex', name: 'Codex', installed: true }];
  const { present } = splitToolsByPresence(providers, [{ provider: 'codex' }], []);
  assert.deepEqual(present.map((p) => p.id), ['codex']);
});

test('a state payload with no installed flag behaves exactly as before', () => {
  const { splitToolsByPresence } = load(['splitToolsByPresence'], ['splitToolsByPresence']);
  const { present } = splitToolsByPresence(PROVIDERS, [], [{ provider: 'codex' }]);
  assert.deepEqual(present.map((p) => p.id), ['codex']);
});

test('the shelf accounts for registrations a hidden tool still holds', () => {
  const { shelfNote } = load(['shelfNote'], ['shelfNote']);
  const qwen = { id: 'qwen', name: 'Qwen Code' };

  assert.match(shelfNote(qwen, [{ provider: 'qwen' }]), /1 account kept for when it is back/);
  assert.match(shelfNote(qwen, [{ provider: 'qwen' }, { provider: 'qwen' }]), /2 accounts kept/);
  assert.equal(shelfNote(qwen, []), null, 'nothing registered, nothing to say');
});

test('the shelf keeps a vendor note alongside what is registered', () => {
  const { shelfNote } = load(['shelfNote'], ['shelfNote']);
  const withNote = { id: 'gemini', name: 'Gemini CLI', note: 'Retired for personal accounts' };

  assert.equal(shelfNote(withNote, []), 'Retired for personal accounts');
  assert.match(shelfNote(withNote, [{ provider: 'gemini' }]), /1 account kept.*Retired for personal accounts/);
});

test('the section summary says what it can, without claiming anything about installs', () => {
  const { accountsSectionSummary } = load(['accountsSectionSummary'], ['accountsSectionSummary']);

  assert.equal(accountsSectionSummary(1, 0, { label: 'Main' }), 'New terminals use: Main · 1 account');
  assert.equal(accountsSectionSummary(2, 0, null), '2 accounts · the folder in use is not one of them');
  assert.equal(accountsSectionSummary(0, 1, null), '1 folder found, none added yet');
});

test('adding an account asks for a name, makes the account, and opens its sign-in', async () => {
  const calls = [];
  const src = [lift('el'), lift('esc'), lift('cardButton'), lift('ADD_ACCOUNT_NOTE'), lift('addAccountForm'), 'return { addAccountForm };'].join('\n');
  const { document } = makeDom();
  const createElement = document.createElement;
  document.createElement = (tag) => Object.assign(createElement(tag), { focus: () => {} });
  const sb = {
    createAccount: async (provider, label) => { calls.push(['create', provider, label]); return { ok: true, account: { id: 'claude-new', label } }; },
    signin: async (id, opts) => { calls.push(['signin', id, opts]); return { ok: true }; },
    addAccount: async () => { calls.push(['pick']); return { ok: false }; },
  };
  const toasts = [];
  const { addAccountForm } = new Function('document', 'sb', 'toast', 'pollUntil', 'renderAccounts', 'addToolAccount', src)(
    document, sb, (m) => toasts.push(m), () => calls.push(['poll']), () => calls.push(['draw']), () => sb.addAccount(),
  );
  const slot = { replaced: null };
  const button = { replaceWith: (form) => { slot.replaced = form; } };
  addAccountForm({ id: 'claude', name: 'Claude Code' }, button);
  const form = slot.replaced;
  form.replaceWith = () => { slot.replaced = button; };
  const [input, create] = form.children;

  input.value = '   ';
  create.click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [], 'a blank name makes nothing');

  input.value = 'Work';
  create.click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [['create', 'claude', 'Work'], ['signin', 'claude-new', { added: true }], ['draw']], 'the waiting card core holds takes over: no toast, no watch of its own');
  assert.deepEqual(toasts, []);

  const note = form.children.at(-1);
  assert.equal(note.className, 'add-account-note');
  assert.equal(note.innerHTML, 'Switchboard makes a new folder for this account and opens a terminal where you sign in with your browser. Your other accounts are not touched.');
  const existing = form.children.at(-2);
  assert.match(existing.innerHTML, /already has a login/);
  existing.click();
  assert.equal(slot.replaced, button, 'picking a folder instead puts the add button back');
  assert.deepEqual(calls.at(-1), ['pick']);
});
test('a colored account gets the top bar and a dot after its name, and nothing moves', () => {
  const { cardShell } = load(['cardArea', 'cardShell'], ['cardShell']);
  const plain = cardShell({ titleId: 'a', title: 'Plain' });
  const colored = cardShell({ titleId: 'b', title: 'Work', color: '#2563EB', badge: 'CURRENT' });
  assert.ok(colored.card.className.split(' ').includes('has-color'));
  assert.equal(colored.card.style['--acct-color'], '#2563eb');
  assert.ok(!plain.card.className.includes('has-color'));
  const titleRow = (card) => card.children[0].children[0].children[0];
  assert.deepEqual(titleRow(colored.card).children.map((c) => c.className.split(' ')[0]),
    ['account-name', 'account-dot', 'badge', 'account-head-toggle'],
    'the dot comes after the name, so the name starts where it always did');
  assert.ok(!titleRow(plain.card).children.some((c) => c.className.includes('account-dot')),
    'a card that cannot be colored and is not shows no dot at all');
});

test('where the color can be changed, an uncolored account offers an empty dot that opens the chooser', () => {
  const { cardShell } = load(['cardArea', 'cardShell'], ['cardShell']);
  let opened = null;
  const { card } = cardShell({ titleId: 'a', title: 'Spare', onColor: (anchor) => { opened = anchor; } });
  const dot = card.children[0].children[0].children[0].children.find((c) => c.className.includes('account-dot'));
  assert.equal(dot.tag, 'button');
  assert.ok(dot.className.includes('unset'), 'not "empty", which the page already uses for its empty-state text');
  dot.handlers.click[0]({ stopPropagation() {} });
  assert.equal(opened, dot, 'the chooser opens beside the dot that was clicked');
});

test('a hand-edited color is never written into the page as anything but a hex value', () => {
  const { colorDot, safeColor } = load([], ['colorDot', 'safeColor']);
  assert.equal(safeColor('red;background:url(x)'), null);
  assert.equal(colorDot('"><img src=x>'), '');
  assert.equal(colorDot(null, true), '<i class="color-dot" style="visibility:hidden"></i>', 'kept space is still blank');
  assert.match(colorDot('#B225EB'), /background:#b225eb/);
});
