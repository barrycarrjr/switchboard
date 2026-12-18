import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pageText, scriptOf, styleOf } from '../test-support/stylesheet.js';
import { lift } from '../test-support/fake-page.js';
import { accountBadge, requestState, stateTone, toolUpdateTone, TONES } from '../core/state-tones.js';
import { noteChipOf } from '../core/tray.js';
import { mcpNeeds, mcpRowState } from '../core/mcp.js';
import { rulesNeeds } from '../core/rules-sync.js';
import { skillsNeeds } from '../core/skills-sync.js';

/**
 * Amber means something needs the person, and the status sentence says "Nothing needs you"
 * only when nothing the window or the Usage Monitor draws in amber or red is left uncounted.
 * No test can draw the pages, so every stylesheet rule that paints with a state colour
 * (--ok, --warn, --bad, or --tone, which those set) is listed here whole, with what it draws
 * and why that is counted or not. A rule added, changed or with a selector dropped fails
 * until it is looked at and listed; a rule listed as counted names the core function that
 * counts it. The two pages' own state colours come from core's tones (core/state-tones.js).
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** One rule as one line: no comments, single spaces, none around punctuation. */
const norm = (t) => t.replace(/\s+/g, ' ').replace(/\s*([{};:,>])\s*/g, '$1').replace(/;}/g, '}').trim();

/** Every rule of a page's stylesheet that paints with a state colour, as one line each. */
function stateColourRules(page) {
  const css = styleOf(pageText(page));
  const rules = [];
  let depth = 0;
  let buf = '';
  for (const ch of css) {
    buf += ch;
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth <= 1) { rules.push(buf); buf = ''; }
    }
  }
  return rules.map((r) => norm(r).replace(/^@media[^{]*\{/, '')).filter((t) => /var\(--(ok|warn|bad|tone)\b/.test(t) && !/^(:root|html)/.test(t));
}

// What each kind of rule is, and why it is or is not counted by the status sentence.
const KINDS = {
  'tone-class': 'sets the state colour for a class (core/state-tones.js) and draws nothing itself',
  green: 'green only: a state that is fine needs nothing',
  grey: 'grey only: off, or a note, which needs nothing',
  counted: 'amber or red that the status sentence counts (`by` names the core functions)',
  sentence: 'the status sentence and the Health dot themselves',
  'not-a-state': 'a hover, a highlight or a step, not a state',
  usage: 'usage nearing or at a limit, or a reading that failed: shown on each account, not counted (core/attention.js)',
  'service-status': 'a vendor\'s own service status on Health: not counted (core/attention.js)',
  history: 'Recent activity, the record of requests already answered: not counted (core/attention.js)',
  'just-done': 'the answer to something the person just did, shown once where they did it; what lasts is counted where it lasts',
  unused: 'nothing in the page draws it (`absent` is the class the script never sets)',
};

const WINDOW_RULES = [
  ['.ok,.good{--tone:var(--ok);--tone-bg:var(--ok-bg);--tone-fill:var(--ok-fill)}', 'tone-class'],
  ['.warn{--tone:var(--warn);--tone-bg:var(--warn-bg);--tone-fill:var(--warn-fill)}', 'tone-class'],
  ['.bad,.err,.hot,.failed{--tone:var(--bad);--tone-bg:var(--bad-bg);--tone-fill:var(--bad-fill)}', 'tone-class'],
  ['.step-mark.done{background:var(--ok-bg);color:var(--ok)}', 'green'],
  ['.tab-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--warn-fill);margin-left:var(--sp-2);vertical-align:middle;position:relative;top:-1px}', 'sentence'],
  ['.status-line i{width:8px;height:8px;border-radius:50%;background:var(--tone-fill,var(--off-fill));flex:0 0 auto;margin-top:.42em}', 'sentence'],
  ['.hc.hc-shown{outline:2px solid var(--warn-fill);outline-offset:2px;border-radius:6px}', 'not-a-state'],
  ['.badge{font-size:var(--fs-xs);font-weight:700;border-radius:99px;padding:var(--sp-1) var(--sp-4);background:var(--ok-bg);color:var(--ok)}', 'green'],
  // The pointer on a button that removes something; every other quiet button stays in ink.
  ['.btn.danger:hover,.btn.ghost.danger:hover{color:var(--bad)}', 'not-a-state'],
  // An MCP server's chip for one tool: "On, not signed in yet" or "Still on there".
  ['.btn.pending{border-color:var(--warn);color:var(--warn);background:var(--warn-bg)}', 'counted', ['mcp.js:mcpNeeds']],
  ['.bar.ok i,.bar.warn i,.bar.bad i,.bar.off i{background:var(--tone-fill)}', 'usage'],
  ['.qnote.needsauth{color:var(--warn);background:var(--warn-bg);border-radius:6px;padding:var(--sp-2) var(--sp-4);margin-top:var(--sp-4)}', 'unused', null, /needsauth/],
  ['.qnote.needsauth .loginstate{color:var(--warn)}', 'unused', null, /needsauth/],
  ['.default-badge.out-badge{background:var(--bad-bg);color:var(--bad)}', 'unused', null, /out-badge/],
  // NEARLY AT LIMIT and LIMIT REACHED beside an account's name, in core's tones.
  ['.default-badge.ok,.default-badge.warn,.default-badge.bad,.default-badge.off{background:var(--tone-bg);color:var(--tone)}', 'usage'],
  // The sign-in half of an account card, amber for Not signed in and Needs a new sign-in.
  ['.account-area.warn{background:var(--warn-bg)}', 'counted', ['doctor.js:runChecks']],
  ['.chip.bad{background:var(--bad-bg);color:var(--bad)}', 'unused', null, /chip bad|'chip ' \+/],
  ['.account-area.signin-area.warn{background:var(--warn-bg)}', 'counted', ['doctor.js:runChecks']],
  ['.usage-summary.warn,.usage-summary.bad{color:var(--tone)}', 'usage'],
  ['.usage-state.warn,.usage-state.bad{background:var(--tone-bg)}', 'usage'],
  ['.usage-state.warn strong,.usage-state.bad strong{color:var(--tone)}', 'usage'],
  ['.quota-reset.past{color:var(--warn)}', 'usage'],
  ['.quota-source.warn{background:var(--warn-bg);border-color:var(--warn)}', 'usage'],
  ['.quota-source.warn strong{color:var(--warn)}', 'usage'],
  ['.signin-status .status-dot{width:8px;height:8px;border-radius:50%;background:var(--tone-fill,var(--ok-fill));flex:0 0 auto;margin-top:.34em}', 'counted', ['doctor.js:runChecks']],
  // ['.signin-status.warn strong,.signin-status.unknown strong{color:var(--tone)}', 'counted', ['doctor.js:runChecks']],
  // Amber only on Switchboard's own accounts (their health check); a tool whose accounts
  // Switchboard does not switch is drawn in core's grey (otherToolSignIn), never amber.
  ['.signin-status.warn strong,.signin-status.unknown strong,.signin-status.off strong{color:var(--tone)}', 'counted', ['doctor.js:runChecks']],
  ['.menu button.danger{color:var(--bad)}', 'not-a-state'],
  ['.prov.running .pi::after{content:"";position:absolute;right:-4px;bottom:-4px;width:9px;height:9px;border-radius:50%;background:var(--ok);border:2px solid var(--card)}', 'green'],
  ['.prov .runstate{color:var(--ok);font-weight:600}', 'green'],
  ['.prov.tool-card .tool-status .tick{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ok-fill);color:transparent;overflow:hidden;vertical-align:middle;font-size:var(--fs-xs);margin-right:var(--sp-3)}', 'green'],
  // "not on PATH" on a tool's card: Open terminal and Sign in cannot start it.
  ['.prov.tool-card .pm .chip.warn{background:var(--tone-bg);color:var(--tone)}', 'counted', ['doctor.js:runChecks']],
  // The lending step's caution, in core's tone for it (grey, lending-steps.js).
  ['.lend-warn{margin-top:var(--sp-2);font-size:var(--fs-sm);line-height:1.42;color:var(--tone,var(--muted))}', 'grey'],
  // Health checks, MCP server rows and the lines for tools whose MCP list cannot be read, and
  // the shared rules' and skills' lines on Add-ons. (Local models' server and model rows carry
  // their tone on the mark, not the row, so this rule never paints them: .hc.lm-check below.)
  // ['.hc.ok .hi,.hc.warn .hi,.hc.bad .hi,.hc.info .hi{background:var(--tone-bg);color:var(--tone)}', 'counted', ['doctor.js:runChecks', 'mcp.js:mcpNeeds', 'rules-sync.js:rulesNeeds', 'skills-sync.js:skillsNeeds', 'ollama.js:localModelsNeeds']],
  // ['.hc.ok .hi,.hc.warn .hi,.hc.bad .hi,.hc.info .hi{background:var(--tone-bg);color:var(--tone)}', 'counted', ['doctor.js:runChecks', 'mcp.js:mcpNeeds', 'rules-sync.js:rulesNeeds', 'skills-sync.js:skillsNeeds']],
  // ['.hc.off .hi{background:var(--tone-bg);color:var(--tone)}', 'grey'],
  // Since the polish, a row's mark is the one round dot, in the tone of the row or of the mark
  // itself: the same rows as before (Local models' rows carry it on the mark, just done, and the
  // lines of what an add did are just done too), so the same core functions count it.
  ['.hi{flex:0 0 auto;width:8px;height:8px;border-radius:50%;font-size:var(--fs-xs);color:transparent;overflow:hidden;align-self:flex-start;margin-top:.55em;background:var(--tone-fill,var(--off-fill))}', 'counted', ['doctor.js:runChecks', 'mcp.js:mcpNeeds', 'rules-sync.js:rulesNeeds', 'skills-sync.js:skillsNeeds']],
  // An MCP server's on/off switch was a round button drawn like a mark; it is the window's
  // switch now (.sw), which paints no state colour.
  // ['button.hi{width:20px;height:20px;border-radius:99px;display:inline-flex;align-items:center;justify-content:center;align-self:center;margin:0;font:inherit;font-size:var(--fs-sm);font-weight:700;border:1px solid var(--btn-border);padding:0;background:var(--btn-bg);color:var(--tone,var(--muted));cursor:pointer}', 'counted', ['mcp.js:mcpNeeds']],
  ['.phc-pill::before{content:"";flex:0 0 auto;width:8px;height:8px;border-radius:50%;background:var(--tone-fill,var(--off-fill))}', 'service-status'],
  ['.phc-pill.warn,.phc-pill.bad,.phc-pill.info{color:var(--tone)}', 'service-status'],
  ['.phc .dot,.phc-summary .dot{background:var(--tone-fill,var(--off-fill))}', 'service-status'],
  ['.phc-issue.warn,.phc-issue.bad,.phc-issue.info{color:var(--tone)}', 'service-status'],
  // The one status mark: switching list rows, T3 Code environments, an account's sign-in, and
  // on Local models a try at adding the models that did not finish and a chosen fallback that
  // cannot run; a row's limit is usage.
  ['.state i{width:8px;height:8px;border-radius:50%;background:var(--tone-fill,var(--off-fill));flex:0 0 auto}', 'counted', ['switching-list.js:switchingListNeeds', 't3env.js:t3SignInNeeds', 'doctor.js:runChecks', 'ollama.js:localModelsNeeds']],
  ['.state.warn,.state.bad,.state.off,.state.unknown{color:var(--tone)}', 'counted', ['switching-list.js:switchingListNeeds', 't3env.js:t3SignInNeeds', 'doctor.js:runChecks', 'ollama.js:localModelsNeeds']],
  // The card that waits for a sign-in the person just started; the account's own sign-in is
  // counted by its health check.
  ['.signin-wait.late{border-color:var(--warn)}', 'just-done'],
  ['.signin-wait-warn{color:var(--warn);font-size:var(--fs-sm);margin-top:var(--sp-2)}', 'just-done'],
  // ['.account-meter-left.warn,.account-meter-left.bad{color:var(--tone)}', 'usage'],
  ['.account-meter-left.ok,.account-meter-left.warn,.account-meter-left.bad{color:var(--tone)}', 'usage'],
  // Why a typed Ollama server address was not saved, under the box it was typed in: the
  // answer to Check and save just pressed.
  ['.lm-form-note{color:var(--warn);font-size:var(--fs-sm);line-height:1.45;margin:var(--sp-2) var(--sp-1) 0;overflow-wrap:anywhere}', 'just-done'],
  // Local models' server and model rows: the answer of a check the page just made (on opening
  // the page, on Check, when the window is shown again). Only the page asks the server, so a
  // status run cannot know what it found; test/ui-amber-counted.test.js holds the same list.
  // (Drawn by the .hi rule above since the polish, on the mark only, so no counted row rule paints the row.)
  // What "Add to my tools" did, tool by tool; the server's row is counted by mcpNeeds. The
  // same lines say what Add the models to T3 Code did on Local models; a try that did not
  // finish stays marked on its row, counted by localModelsNeeds.
  // (Drawn by the .hi rule above since the polish.)
  ['.gw-status-pill{display:inline-flex;align-items:center;gap:var(--sp-3);font-size:var(--fs-sm);font-weight:600;padding:var(--sp-1) var(--sp-5);border-radius:99px;background:var(--ok-bg);color:var(--ok);border:1px solid var(--line)}', 'green'],
  ['.gw-status-pill.off{background:var(--tone-bg);color:var(--tone);border-color:var(--line)}', 'grey'],
  ['.gw-secret-banner{background:var(--ok-bg);border:1px solid var(--ok);border-radius:8px;padding:var(--sp-5) var(--sp-5);margin-bottom:var(--sp-5);display:flex;flex-direction:column;gap:var(--sp-3)}', 'green'],
  ['.gw-feed-outcome::before{content:"";flex:0 0 auto;width:8px;height:8px;border-radius:50%;margin-top:.35em;background:var(--tone-fill,var(--ok-fill))}', 'history'],
  // A lent request's result in core's tone (requestState): red for one that failed, also
  // after a move to another account.
  ['.gw-feed-outcome.ok,.gw-feed-outcome.warn,.gw-feed-outcome.bad,.gw-feed-outcome.off{color:var(--tone)}', 'history'],
  // A note that fades by itself, after something the person just did: its edge is the OK
  // colour only for something done and the Not working colour for something that failed
  // (toast's tone); a note that is neither has a plain edge and no rule of this list.
  ['.toast.ok,.toast.bad{border-left-color:var(--tone-fill)}', 'just-done'],
  // A message with a step to take after something the person just did (a sign-in command
  // to run), in the amber edge its own comment names; it stays until Dismiss.
  ['.notice{display:flex;align-items:flex-start;flex-wrap:wrap;gap:var(--sp-3) var(--sp-5);background:var(--card);border:1px solid var(--line);border-left:3px solid var(--warn-fill);border-radius:8px;padding:var(--sp-4) var(--sp-5);font-size:var(--fs-md);line-height:1.45}', 'just-done'],
];

const MONITOR_RULES = [
  ['.ok,.good{--tone:var(--ok);--tone-bg:var(--ok-bg);--tone-fill:var(--ok-fill)}', 'tone-class'],
  ['.warn{--tone:var(--warn);--tone-bg:var(--warn-bg);--tone-fill:var(--warn-fill)}', 'tone-class'],
  ['.bad,.err,.hot,.failed{--tone:var(--bad);--tone-bg:var(--bad-bg);--tone-fill:var(--bad-fill)}', 'tone-class'],
  ['.status-line i{width:8px;height:8px;border-radius:50%;background:var(--tone-fill,var(--off-fill));flex:0 0 auto;margin-top:0.42em}', 'sentence'],
  ['.warn-banner{display:flex;align-items:center;justify-content:space-between;gap:var(--sp-4);padding:var(--sp-4) var(--sp-5);border-radius:6px;background:var(--warn-bg);border:1px solid var(--warn);color:var(--warn);font-size:var(--fs-md);cursor:pointer;flex-shrink:0}', 'counted', ['tray.js:trayWarningNeeds']],
  // NEARLY AT LIMIT and LIMIT REACHED, in core's tones (accountBadge).
  ['.badge.warn,.badge.bad,.badge.err{background:var(--tone-bg);color:var(--tone)}', 'usage'],
  // The chip beside an account: Not signed in (its health check) in amber; a limit is usage.
  ['.badge.note.warn,.badge.note.bad{background:var(--tone-bg);color:var(--tone);border-color:transparent}', 'counted', ['doctor.js:runChecks']],
  // ['.meter-left.warn,.meter-left.bad{color:var(--tone)}', 'usage'],
  ['.meter-left.ok,.meter-left.warn,.meter-left.bad{color:var(--tone)}', 'usage'],
  // ['.bar>i{display:block;height:100%;border-radius:3px;background:var(--ok-fill);transition:width 0.25s ease}', 'green'],
  ['.bar>i{display:block;height:100%;border-radius:calc(3px * var(--bar-scale,1));background:var(--ok-fill);transition:width 0.25s ease}', 'green'],
  ['.bar.ok>i,.bar.warn>i,.bar.bad>i,.bar.off>i{background:var(--tone-fill)}', 'usage'],
];

for (const [page, listed] of [['window', WINDOW_RULES], ['monitor', MONITOR_RULES]]) {
  test(`every rule the ${page === 'window' ? 'window' : 'Usage Monitor'} paints a state colour with is listed whole, with whether the sentence counts it`, async () => {
    const found = stateColourRules(page);
    const known = new Map(listed.map(([rule, kind, by, absent]) => [rule, { kind, by, absent }]));
    assert.deepEqual(found.filter((r) => !known.has(r)), [], 'a rule that is new or changed: list it, and count it or make it not amber');
    assert.deepEqual(listed.map(([r]) => r).filter((r) => !found.includes(r)), [], 'a listed rule that is gone or was changed');
    const script = scriptOf(pageText(page));
    for (const [rule, { kind, by, absent }] of known) {
      assert.ok(KINDS[kind], `${rule}: a known kind`);
      if (kind === 'counted') {
        assert.ok(Array.isArray(by) && by.length, `${rule} names what counts it`);
        for (const ref of by) {
          const [file, name] = ref.split(':');
          const mod = await import(pathToFileURL(path.join(root, 'core', file)).href);
          assert.equal(typeof mod[name], 'function', `${ref} counts ${rule}`);
        }
      }
      if (kind === 'unused') assert.doesNotMatch(script, absent, `${rule} is drawn by nothing`);
      // A rule that is not counted is never one that paints amber or red for a thing a
      // person can fix: those kinds are named above, and nothing else may be amber.
      const body = rule.replace(/^[^{]*\{/, '').replace(/\}$/, '');
      if (kind === 'tone-class') assert.ok(body.split(';').every((d) => d.startsWith('--tone')), `${rule} only sets the tone`);
      else if (!['counted', 'sentence', 'usage', 'service-status', 'history', 'just-done', 'unused', 'not-a-state'].includes(kind)) {
        assert.doesNotMatch(body, /var\(--(warn|bad)/, `${rule} is ${kind}, so it paints no amber or red`);
      }
      // A rule that paints with the tone is grey or green only when its selectors give it no
      // amber or red class.
      if ((kind === 'grey' || kind === 'green') && /var\(--tone/.test(body)) {
        assert.doesNotMatch(rule.slice(0, rule.indexOf('{')), /\.(warn|bad|err|hot|failed)\b/, `${rule} is ${kind}`);
      }
    }
  });
}

test('the marks drawn in core\'s tones have a colour for every tone core can give them', () => {
  const selectorsOf = (page, start) => {
    const rule = stateColourRules(page).find((r) => r.startsWith(start));
    assert.ok(rule, `found ${start}`);
    return rule.slice(0, rule.indexOf('{')).split(',');
  };
  // A lent request's result: core's requestState, drawn through the page's statusTone, which
  // gives one of the four tones. Without this rule a request that was moved and then failed
  // would be green again (.gw-feed-outcome is green by default).
  const feed = selectorsOf('window', '.gw-feed-outcome.ok,');
  for (const tone of TONES) assert.ok(feed.includes(`.gw-feed-outcome.${tone}`), `Recent activity has ${tone}`);
  for (const ev of [{ status: 200 }, { status: 200, failoverFromLaneId: 'l1' }, { status: 429 }, { status: 502, failoverFromLaneId: 'l1' }]) {
    assert.ok(feed.includes(`.gw-feed-outcome.${stateTone(requestState(ev))}`));
  }
  assert.ok(feed.includes('.gw-feed-outcome.bad'), 'a failed request is drawn red');
  // The Usage Monitor's badge: core's accountBadge tones. Without .badge.bad LIMIT REACHED
  // would have no colour at all.
  const badge = selectorsOf('monitor', '.badge.warn,');
  for (const b of [accountBadge({ out: true }), accountBadge({ nearlyOut: true })]) assert.ok(badge.includes(`.badge.${b.tone}`), `${b.text} is drawn in ${b.tone}`);
  assert.ok(badge.includes('.badge.bad') && badge.includes('.badge.warn'));
  // The Usage Monitor's chip: an amber or red tone gets its colour; grey stays the plain chip.
  const chip = selectorsOf('monitor', '.badge.note.warn,');
  for (const note of ['signed out', 'nearly at limit', 'limit reached', 'usage unknown']) {
    const { noteTone } = noteChipOf(note);
    if (noteTone === 'warn' || noteTone === 'bad') assert.ok(chip.includes(`.badge.note.${noteTone}`), `${note} is drawn in ${noteTone}`);
  }
  // The window's badge and status mark take every tone too.
  const windowBadge = selectorsOf('window', '.default-badge.ok,');
  for (const tone of TONES) assert.ok(windowBadge.includes(`.default-badge.${tone}`));
  const mark = selectorsOf('window', '.state.warn,');
  for (const tone of ['warn', 'bad', 'off']) assert.ok(mark.includes(`.state.${tone}`));
});

// ---- Marks the page draws from core's state, each with its count

const RULES_PAGE = new Function(`${lift('rulesSourceSummary')}\n${lift('skillsSyncSummary')}\nreturn { rulesSourceSummary, skillsSyncSummary };`)();
const amberOrRed = (tone) => tone === 'warn' || tone === 'bad';

test('the shared rules line is amber or red exactly when the sentence counts it', () => {
  const t = (action) => ({ clientId: 'claude', file: `x-${action}`, action });
  const states = [
    null,
    { error: 'a source file is missing' },
    { sources: [], targets: [] },
    { sources: ['a.md'], targets: [t('same'), t('same')] },
    { sources: ['a.md'], targets: [t('same'), t('write')] },
    { sources: ['a.md'], targets: [t('same'), t('create')] },
    { sources: ['a.md'], targets: [t('same'), t('skip')] },
    { sources: ['a.md'], targets: [t('same')], outsideSharedFolder: ['a.md'] },
  ];
  for (const st of states) {
    const line = RULES_PAGE.rulesSourceSummary(st);
    const needs = rulesNeeds(st);
    assert.equal(needs.length > 0, amberOrRed(line.tone), `${JSON.stringify(st)}: ${line.tone}`);
    if (needs.length) {
      assert.equal(needs.length, 1, 'one line, one thing');
      assert.equal(needs[0].level, line.tone, 'red stays red, amber amber');
      assert.equal(needs[0].place, 'mcp:rules');
    }
  }
  assert.equal(rulesNeeds({ sources: ['a.md'], targets: [t('same'), t('write'), t('write')] })[0].title, '2 of 3 rules files are out of step with the shared rules');
});

test('the shared skills line is amber or red exactly when the sentence counts it', () => {
  const t = (action, extra = {}) => ({ clientId: 'claude', path: `x-${action}`, action, ...extra });
  const states = [
    null,
    { error: 'cannot read the shared folder' },
    { off: 'no shared AI folder', skills: [], targets: [] },
    { skills: [{}], targets: [t('same'), t('skip')] },
    { skills: [{}], targets: [t('same'), t('write')] },
    { skills: [{}], targets: [t('create')] },
    { skills: [{}], targets: [t('remove')] },
    { skills: [{}], targets: [t('same'), t('failed')] },
    { skills: [{}], targets: [t('same')], overridesCentral: ['x'] },
    { skills: [{}], targets: [t('same', { keepAs: 'y' })] },
  ];
  for (const st of states) {
    const line = RULES_PAGE.skillsSyncSummary(st);
    const needs = skillsNeeds(st);
    assert.equal(needs.length > 0, amberOrRed(line.tone), `${JSON.stringify(st)}: ${line.tone}`);
    if (needs.length) {
      assert.equal(needs[0].level, line.tone);
      assert.equal(needs[0].place, 'mcp:skills');
    }
  }
});

test('an MCP server row is amber exactly when the sentence counts it, and the page draws core\'s colour', () => {
  const MCP_PAGE = new Function(`${lift('mcpRowLevel')}\nreturn { mcpRowLevel };`)();
  const clients = [{ id: 'claude', name: 'Claude Code', available: true }, { id: 'codex', name: 'Codex', available: true }];
  const ids = clients.map((c) => c.id);
  const servers = [
    { name: 'on', state: { claude: 'on', codex: 'off' } },
    { name: 'ready', state: { claude: 'ready' } },
    { name: 'waiting', state: { claude: 'needs-auth', codex: 'on' } },
    { name: 'still', disabled: true, state: { codex: 'on-despite-disabled' } },
    { name: 'off', disabled: true, state: {} },
    { name: 'never', state: { claude: 'off', codex: 'off' } },
    { name: 'unknown', state: { claude: 'unknown' } },
    // A catalogue caveat is a note in the row's words, not a state.
    { name: 'caveat', caveat: 'Only apps Slack has approved can sign in.', state: { claude: 'on' } },
  ].map((s) => ({ ...s, row: mcpRowState(s, ids) }));
  const unreadable = [{ clientId: 'codex', clientName: 'Codex', line: 'Not known which MCP servers Codex has: Switchboard could not read its config.' }];
  const needs = mcpNeeds({ servers, clients, unreadable });
  for (const s of servers) {
    const level = MCP_PAGE.mcpRowLevel(s);
    assert.equal(level, s.row.level, `${s.name}: the page draws core's colour`);
    assert.equal(needs.some((n) => n.id.endsWith(`-${s.name}`)), amberOrRed(level), `${s.name} (${level})`);
  }
  assert.equal(MCP_PAGE.mcpRowLevel({ name: 'x' }), 'info', 'a row without core\'s answer is grey, never amber');
  // The page draws one amber line per tool whose list could not be read (mcpUnreadableRows).
  assert.ok(needs.some((n) => n.id === 'mcp-unreadable-codex' && n.level === 'warn'));
  assert.deepEqual(needs.map((n) => n.title), [
    'Switchboard could not read the MCP servers of Codex',
    'MCP server waiting is waiting for a sign-in in Claude Code',
    'MCP server still is switched off, but still on in Codex',
  ]);
  assert.ok(needs.every((n) => n.place === 'mcp:mcp'));
  const page = scriptOf(pageText('window'));
  assert.match(page, /function mcpUnreadableRows\(list\) \{\n\s+return \(Array\.isArray\(list\) \? list : \[\]\)\.map\(\(u\) => \{\n\s+const row = el\('div', 'hc warn'\);/, 'each unreadable tool is one amber line, counted above');
});

// test('a tool\'s update, a tool that is not on PATH and a message under the tabs are not drawn in amber', ...
test('a tool\'s update and the lending caution are in core\'s grey, a tool not on PATH in amber, and a message has its amber edge', () => {
  const tools = new Function(`${lift('toolStatusView')}\nreturn toolStatusView;`)();
  const update = { updateAvailable: true, latest: '2.1.400' };
  const view = tools({ name: 'Claude Code', version: '2.1.335' }, { ...update, tone: toolUpdateTone(update) }, 1);
  assert.equal(view.tone, 'off', 'core\'s tone for an update on offer');
  assert.equal(toolUpdateTone(update), stateTone('tool-update-available'));
  assert.equal(stateTone('tool-update-available'), 'off');
  assert.equal(stateTone('tool-not-on-path'), 'warn');
  assert.equal(stateTone('lending-not-approved-yet'), 'off');
  const css = norm(styleOf(pageText('window')));
  assert.ok(!css.includes('.tool-status .step{'), 'no blue line for an update');
  assert.match(css, /\}\.chip\{[^}]*background:var\(--off-bg\);color:var\(--off\)/, 'a chip is grey unless it carries a tone');
  // Blue is for buttons; a message with a step to take has the amber edge its comment names, a border and not text.
  assert.match(css, /\}\.notice\{[^}]*border-left:3px solid var\(--warn-fill\)/, 'a message with a step to take has its amber edge, a border and not text');
  assert.match(css, /\}\.lend-warn\{[^}]*color:var\(--tone,var\(--muted\)\)\}/);
});

// ---- Blue is for buttons, links, the lit tab and the NEW TERMINALS label, never for a state

/** Every rule of a page that sets the text colour to the accent (the link and button blue). */
function accentTextRules(page) {
  const css = styleOf(pageText(page));
  const rules = [];
  let depth = 0;
  let buf = '';
  for (const ch of css) {
    buf += ch;
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth <= 1) { rules.push(buf); buf = ''; }
    }
  }
  return rules.map((r) => norm(r).replace(/^@media[^{]*\{/, '')).filter((t) => /(^|[{;])color:var\(--accent\)/.test(t));
}

// What each blue text is. Anything else in blue (a state, a caution, a status line) fails.
const BLUE_KINDS = {
  button: 'a button, or the pointer over or keyboard on one',
  link: 'a link or a button drawn as a link',
  chosen: 'the lit tab or a chosen filter',
  label: 'NEW TERMINALS, a label and not a state',
  unused: 'nothing in the page draws it',
};
const BLUE_RULES = {
  window: [
    ['.themebtn:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
    ['.helpbtn:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
    ['.tab.on{color:var(--accent);border-bottom-color:var(--accent);font-weight:600}', 'chosen'],
    ['.btn:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
    // ['.btn.link:hover{color:var(--accent)}', 'button'],
    ['.subtab.on{background:var(--seg-active);color:var(--accent);border-color:var(--btn-border);font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.12)}', 'chosen'],
    // ['.qnote a{color:var(--accent);cursor:pointer;text-decoration:underline}', 'link'],
    ['.qnote a{color:var(--accent);cursor:pointer;text-decoration:underline;text-underline-offset:2px}', 'link'],
    ['.default-badge{flex:0 0 auto;background:var(--accent-soft);color:var(--accent)}', 'label'],
    ['.account-path:hover{color:var(--accent);text-decoration:underline}', 'button'],
    ['[draggable="true"]:hover .drag-handle{opacity:1;color:var(--accent)}', 'button'],
    ['.linkbtn{border:0;background:none;padding:0;font:inherit;font-size:var(--fs-sm);color:var(--accent);cursor:pointer;text-align:left}', 'link'],
    ['.addbtn:hover{color:var(--accent);border-color:var(--accent)}', 'button'],
    ['.caret:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
    ['.prov .pm .ext:hover{color:var(--accent)}', 'button'],
    ['.phc-filter:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
    ['.phc-filter.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}', 'chosen'],
    ['.phc-filter.on b{color:var(--accent)}', 'chosen'],
    // The one fold control, wherever it is drawn (a list's row, Details, a long note).
    ['.fold:hover,.details-btn:hover,.account-head-toggle:hover,.note-fold>summary:hover{color:var(--accent)}', 'button'],
    ['.cust-pill:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
    ['.cust-pill.on{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}', 'chosen'],
    ['.cust-badge{display:inline-flex;align-items:center;gap:var(--sp-2);font-size:var(--fs-sm);font-weight:600;border-radius:99px;padding:var(--sp-1) var(--sp-4);background:var(--accent-soft);color:var(--accent);border:1px solid var(--accent);cursor:pointer;white-space:nowrap}', 'button'],
    ['.cust-pop-item.on{font-weight:600;color:var(--accent)}', 'chosen'],
    ['.gw-route-meta{font-size:var(--fs-sm);font-weight:600;color:var(--accent);background:var(--accent-soft);border:1px solid var(--line);padding:var(--sp-1) var(--sp-4);border-radius:99px;white-space:nowrap;margin-left:auto}', 'unused', /gw-route-meta/],
  ],
  monitor: [
    ['.mode-link{font:inherit;font-size:var(--fs-sm);line-height:1.4;color:var(--accent);background:none;border:none;padding:0;text-align:left;white-space:normal;min-width:0;cursor:pointer}', 'link'],
    ['.win-btn.pinned{color:var(--accent);background:var(--accent-soft)}', 'chosen'],
    ['.status-text button{font:inherit;font-weight:600;color:var(--accent);background:none;border:none;padding:0;cursor:pointer;text-decoration:underline;text-underline-offset:2px}', 'link'],
    ['.badge.current{background:var(--accent-soft);color:var(--accent)}', 'label'],
    ['.btn:hover{border-color:var(--accent);color:var(--accent)}', 'button'],
  ],
};

for (const page of ['window', 'monitor']) {
  test(`no status text in the ${page === 'window' ? 'window' : 'Usage Monitor'} uses the link or button blue`, () => {
    const found = accentTextRules(page);
    const listed = BLUE_RULES[page];
    assert.deepEqual(found.filter((r) => !listed.some(([l]) => l === r)), [], 'a new rule in blue: a status or a caution takes core\'s tone, never the blue');
    assert.deepEqual(listed.map(([r]) => r).filter((r) => !found.includes(r)), [], 'a listed rule that is gone or changed');
    const script = scriptOf(pageText(page));
    for (const [rule, kind, absent] of listed) {
      assert.ok(BLUE_KINDS[kind], `${rule}: a known kind`);
      if (kind === 'unused') assert.doesNotMatch(script, absent, `${rule} is drawn by nothing`);
    }
  });
}

// ---- The documents name every kind of amber and red that is not counted, and every change that runs the checks

test('README and the word list name every kind of amber and red the sentence does not count, and every Local models change that runs the checks', () => {
  const flat = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\s+/g, ' ');
  for (const file of ['README.md', 'docs/references/window-words.md']) {
    const doc = flat(file);
    // The kinds this test file lets stay uncounted: usage, a vendor's status, Recent activity
    // and the result of something just done, which on Local models includes a check's answer.
    assert.match(doc, /Four kinds of amber and red are not counted\./, `${file}: the number of uncounted kinds`);
    assert.match(doc, /usage nearing or at a limit/, file);
    assert.match(doc, /a vendor's own service status on Health/, file);
    assert.match(doc, /Recent activity, the record of requests already answered/, file);
    assert.match(doc, /The fourth is the result of something you just did, shown where you did it: on Local models the answer of a check of the (Ollama )?server/, `${file}: a check's answer is just done`);
    for (const part of ['the note under the address box after Check and save', 'the red lines of Last add', 'the lines of Add to my tools', 'the card that waits for a sign-in you just started']) {
      assert.ok(doc.includes(part), `${file}: ${part}`);
    }
    assert.doesNotMatch(doc, /whose last check (from the page )?failed or found a model missing/, `${file}: a check of the server is no longer counted`);
    // core/attention.js statusSettingsKey reads these, so a change to them runs the checks.
    assert.match(doc, /the Local models server address, its chosen fallback or a try at adding the models changes/, `${file}: what runs the checks again`);
  }
});
