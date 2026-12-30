// The three answers to "Who may connect", in one wording wherever they are offered. The
// words come from core with the lending state (scopeWords, from LENDING_SCOPE_WORDS in
// core/gateway-keys.js), because the T3 Code setup text names one of them and the page must
// offer the choice it names. The stored values ('localhost', 'localhost-wsl', 'lan') are
// settings and keep their names. A value core does not word reads as the default choice.
function gatewayScopeLabel(scope, words) {
  const own = (key) => (words && Object.prototype.hasOwnProperty.call(words, key) ? words[key] : null);
  return own(scope) ?? own('localhost-wsl') ?? String(scope ?? '');
}

function formatGatewayTimeAgo(ts) {
  if (!ts) return 'never';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return diffSec + 's ago';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return diffMin + 'm ago';
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return diffHr + 'h ago';
  return new Date(ts).toLocaleDateString();
}

// Why a request was refused, keyed by the reason code the lending server records. The codes
// are also part of the server's answer to the other place, so they keep their spelling.
const GATEWAY_REFUSALS = {
  'invalid-key': 'Refused: wrong access key',
  'missing-key': 'Refused: no access key',
  // Both of these are about where the request came from, so they say which Who may connect
  // setting turned it away: the one for lending as a whole, or the access key's own.
  'ip-outside-gateway-scope': 'Refused: Who may connect does not include this place',
  'ip-outside-key-scope': "Refused: this key's Who may connect does not include this place",
  'no-healthy-lane': 'Nothing ready to lend',
  'needs-setup-token': 'Nothing approved to lend',
  'no-matching-lanes': 'No account on the switching list fits',
  'no-lanes-configured': 'The switching list is empty',
};

// What each request a place can make is for, by the kind core reads from its path
// (gatewayRequestKind in core/gateway.js).
const GATEWAY_ASKED = {
  lease: 'An account',
  report: 'How a job went',
  status: 'What is ready',
  info: 'Where to connect',
  't3-accounts': 'The account list (T3 Code)',
  't3-usage': 'Usage (T3 Code)',
  chat: 'A chat request',
  'token-count': 'A token count',
  'event-log': "The tool's own event logging",
  models: 'The list of models',
  mcp: 'MCP tools',
  'mcp-files': 'An MCP file',
};

// How a finished job was reported, by the outcome word the other place sends.
const GATEWAY_REPORTS = {
  ok: 'Job done',
  error: 'Job failed',
  exhausted: 'Reached its limit',
  'rate-limited': 'Slowed down by the AI service',
  'auth-failed': 'Sign-in refused',
};

/** A table entry only when the table itself holds it, so a word such as "constructor" is not read as one. */
function ownWords(table, key) {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : null;
}

/**
 * Plain words for one Recent activity row: { from, place, asked, tool, lent, result }.
 * The lending server records each request with its own words (a reason code, a path,
 * "Leased (lane-1)"), so the words a person reads are built here from the record's fields,
 * and the record itself is never changed. `kind` and `passThrough` come from core with each
 * record. Everything returned is plain text; the row escapes it when it is drawn.
 */
function gatewayEventView(ev) {
  const route = String(ev?.path || '').split('?')[0];
  const kind = String(ev?.kind || 'other');
  const passThrough = ev?.passThrough === true;
  const status = Number(ev?.status) || 0;
  const outcome = String(ev?.outcome || '');
  const lent = ev?.accountLabel && ev.vendor !== 'status' ? String(ev.accountLabel) : '';
  const scope = String(ev?.scope || (ev?.remoteAddress ? '' : 'localhost')).toLowerCase();
  const place = scope === 'localhost' || scope === 'local' ? 'This computer' : scope === 'wsl' ? 'WSL' : scope === 'lan' ? 'My network' : 'Somewhere else';
  // The server's own markers for a request with no valid key carry no key id; a real key
  // always has one, so a key someone named "unverified" still shows its own name. A request
  // turned away for where it came from is refused before its key is looked at, so the key
  // may be a good one: that row says so rather than calling the key wrong.
  const keyless = !ev?.keyId;
  const browser = keyless && ev?.keyLabel === 'browser-rejected';
  const unchecked = keyless && outcome === 'ip-outside-gateway-scope';
  const from = browser ? 'A web page' : unchecked ? 'Key not checked' : (!ev?.keyLabel || (keyless && ev.keyLabel === 'unverified')) ? 'No valid key' : String(ev.keyLabel);
  // The tool's name comes from core with the record (gatewayRecordFacts); a record from a
  // page that was given none shows nothing rather than the tool's id.
  const tool = ev?.toolName ? String(ev.toolName) : '';
  const asked = ownWords(GATEWAY_ASKED, kind) || `Other request (${route || 'no address'})`;
  const refusal = ownWords(GATEWAY_REFUSALS, outcome);
  let result;
  if (browser) result = 'Refused: web pages may not ask';
  else if (refusal) result = refusal;
  else if (kind === 'report') {
    // The server records the word the other place sent as it was sent, and accepts it in any
    // case, so "Report: EXHAUSTED" is the same report as "Report: exhausted".
    const said = (/^Report: ([A-Za-z-]+)/.exec(outcome)?.[1] ?? 'ok').toLowerCase();
    result = ownWords(GATEWAY_REPORTS, said) || 'Report received';
    if (ev?.failoverFromLabel) result += `; ${ev.failoverFromLabel} is skipped for now`;
  } else if (passThrough) result = passThroughResult(ev, outcome, status, lent);
  else if (kind === 'lease') result = status === 200 ? `Lent ${lent || 'an account'}` : 'Nothing lent';
  else if (kind === 'status' || kind === 'info') result = 'Answered';
  else if (kind === 't3-accounts') result = 'Sent the account list';
  else if (kind === 't3-usage') result = lent ? `Sent the usage of ${lent}` : 'Sent the usage';
  else if (kind === 'mcp') {
    if (status >= 400) result = `Refused (${status})`;
    else if (outcome.startsWith('MCP list')) result = 'Sent the tool list';
    else if (outcome === 'MCP search') result = 'Searched tools';
    else if (outcome.startsWith('MCP call: ')) result = `Ran ${outcome.slice('MCP call: '.length)}`;
    else if (outcome === 'MCP error') result = 'Tool error';
    else result = 'Answered';
  } else if (kind === 'mcp-files') {
    result = status >= 400 ? `Refused (${status})` : 'Transferred the file';
  }
  else if (status === 404) result = 'Refused: not something Switchboard offers';
  else result = status >= 400 ? `Refused (${status})` : 'Answered';
  return { from, place, asked, tool, lent, result };
}

/**
 * The result of a request Switchboard hands on to the AI service with a pay-per-use row's
 * key. Switchboard's own refusals are told apart from the AI service's answers by the
 * outcome the server recorded, never by the status alone, because the AI service can send
 * back any status, a 400 or a 503 included.
 */
function passThroughResult(ev, outcome, status, lent) {
  if (outcome.startsWith('Use /v1/lease')) return 'Refused: no pay-per-use row for this tool on the switching list';
  if (outcome.startsWith('No ready metered')) return 'Nothing pay-per-use ready to lend';
  if (outcome === 'Upstream error') return 'Could not reach the AI service';
  const moved = ev?.failoverFromLabel ? `Moved from ${ev.failoverFromLabel} to ${lent || 'another account'}` : '';
  if (status >= 200 && status < 300) return moved || `Lent ${lent || 'an account'}`;
  const code = status || 'no status';
  return moved ? `${moved}; the AI service answered with an error (${code})` : `The AI service answered with an error (${code})`;
}

// The line for another computer is worded by core now (connectLine in core/lending-steps.js),
// and Copy fetches the real one from the main process. The old builder is kept, switched off.
// function buildGatewayExportSnippet(endpointUrl, keyHintOrSecret) {
//   const token = keyHintOrSecret || 'sb-key-YOUR_KEY';
//   return `export SWITCHBOARD_BROKER_URL="${endpointUrl}" SWITCHBOARD_CLIENT_KEY="${token}"`;
// }

let openGatewayQuickConnectKeyId = null;
// The last T3 environment setup's lines, shown under the card until the next render that clears them.
let lastT3SetupLines = null;
let t3SetupBusy = false;

/**
 * The marks beside a T3 Code environment's name on Other places: its state, and an amber
 * count when T3 Code there still needs a sign-in of its own. Core words both
 * (environmentStateView); an answer from an older main process without them falls back to
 * the state's words alone.
 */
function t3EnvStateMarks(e) {
  const view = e?.view;
  if (!view) return [{ tone: { ok: 'ok', stale: 'warn', failed: 'bad' }[e?.state] ?? 'off', text: t3EnvStateText(e?.state) }];
  return [{ tone: view.tone, text: view.text }, ...(view.signInsLeft ? [view.signInsLeft] : [])];
}

// The words a T3 Code environment's state is shown with on the Other places tab.
function t3EnvStateText(state) {
  if (state === 'ok') return 'Ready';
  if (state === 'stale') return 'Out of date';
  if (state === 'failed') return 'Not working';
  return 'Unknown';
}

// One result line per environment after a setup, with the accounts that failed their proof
// run, anything left alone and what still needs its own sign-in there.
function t3SetupSummary(res) {
  const lines = [...(res?.lines ?? [])];
  for (const r of res?.reports ?? []) {
    lines.push(`${r.target}: ${r.ok ? 'ready' : 'NOT ready'}${r.error ? ` (${r.error})` : ''}`);
    for (const p of r.proof ?? []) {
      if (p.ok) continue;
      // The lending server answers 503 for every refused loan (for an account the setup proves:
      // one at its limit, or one whose sign-in on this computer has run out), and the
      // switchboard-lease command turns each into the same exit code, so this line claims only
      // what is common to all of them.
      if (p.cooling) lines.push(`  ${p.label} not proven: Switchboard had no account ready to lend right now`);
      else lines.push(`  ${p.label} did not answer: ${String(p.detail || '').split('\n').filter(Boolean).pop() || `exit ${p.code}`}`);
    }
    for (const s of r.skipped ?? []) lines.push(`  not added: ${s.label} (${s.reason})`);
    for (const l of r.leftovers ?? []) lines.push(`  left alone: ${l.displayName} (${l.note})`);
    for (const s of (r.signIns ?? []).filter((x) => x.state !== 'signed-in')) lines.push(`  still to sign in: ${s.what}: ${s.how}`);
    for (const n of r.notes ?? []) lines.push(`  ${n}`);
  }
  if (!res?.reports && res?.error) lines.push(res.error);
  return lines;
}

// The strip this worded was replaced by the status line core words (lendingSetup's status in
// core/lending-steps.js), so it is kept here switched off.
// /**
//  * What the Other places strip says for one tool: { title, sub, jump }. It claims only what
//  * the lending state it reads really knows. With nothing on the switching list, core still
//  * names the account new terminals use (laneId null), but nothing can be lent from it; a row
//  * that is on the list but cannot be lent says why, as far as the state tells.
//  */
// function lendingRouteView(key, r) {
//   const p = r?.primary;
//   const label = String(r?.label || key);
//   if (!p || p.laneId == null) {
//     return {
//       title: `${label}: nothing ready to lend`,
//       sub: key === 'claude' ? 'Put an account on the switching list and approve it to lend it.' : 'Put an account on the switching list to lend it.',
//       jump: 'lanes',
//     };
//   }
//   const name = String(p.accountLabel || p.accountId || 'An account');
//   if (p.leaseable !== true) {
//     let sub = `${name} is on the switching list but cannot be lent right now.`;
//     if (p.tokenStatus === 'needs-setup-token') sub = `${name} is on the switching list and waits for its approval (Health, Checks, Approve).`;
//     else if (p.tokenStatus === 'dead') sub = `${name} is on the switching list and needs approving again (Health, Checks, Approve again).`;
//     else if (p.signedIn === false) sub = `${name} is on the switching list but signed out.`;
//     return { title: `${label}: nothing ready to lend`, sub, jump: 'lanes' };
//   }
//   const pctNote = p.sessionPct != null ? ` (${p.sessionPct}% of the five-hour limit)` : '';
//   const missing = key === 'claude' ? (r.needsSetupTokenLanes?.length || 0) : 0;
//   const tokenNote = missing > 0 ? ` (${missing} account${missing === 1 ? ' needs' : 's need'} approval: Health, Checks, Approve)` : '';
//   const more = Number(r.standbyCount) || 0;
//   return {
//     title: `${label}: ${name}${pctNote}`,
//     sub: more > 0 ? `Lent first, ${more} more ready on the switching list${tokenNote}` : `Ready to lend${tokenNote}`,
//     jump: more > 0 ? 'lanes' : 'accounts',
//   };
// }

// The setup box's fixed words. What changes with the state (each step, the ticks, the count,
// the places to choose from) comes from core with the lending state (lendingSetup in
// core/lending-steps.js).
const LENDING_SETUP_WORDS = {
  title: 'Use your Claude Code accounts in other places',
  text: 'Tools in WSL, in T3 Code or on another computer can borrow the Claude Code accounts signed in here, so you do not sign in again there.',
  grey: 'Codex and Antigravity cannot be lent. The other place uses its own sign-in for those.',
  question: 'Where do you want to use them?',
};

// The place chosen in the setup box. It is only a view of the steps core worked out for all
// three places, so it is kept by the page and not saved.
let lendingPlace = 'wsl';
// What core said for all three places at the last drawing, so choosing a place draws the box
// again from it with no new reading.
let lastLendingSetup = null;

/** A step's grey line, escaped, with the commands a person types set in code type. */
function lendingNoteHtml(text) {
  // return esc(text).replace(/~\/\.local\/bin\/switchboard-lease|switchboard run/g, (m) => `<code>${m}</code>`);
  return commandHtml(text);
}

/**
 * Choose where the accounts are to be used, and draw the steps for that place. Only the box is
 * drawn again, from what core already said for every place, and the chosen place keeps the
 * keyboard focus, so the arrow keys can go on moving it.
 */
function chooseLendingPlace(id) {
  if (lendingPlace === id) return;
  lendingPlace = id;
  const box = $('.lend-setup');
  if (!box || !lastLendingSetup) {
    renderGateway();
    return;
  }
  const fresh = lendingSetupBox(lastLendingSetup);
  box.replaceWith(fresh);
  [...fresh.querySelectorAll('.choice')].find((b) => b.dataset.lendPlace === id)?.focus();
}

/**
 * What one step's button does. Each calls an action the program already has: put an account
 * on the switching list, open the approval window, turn lending on or off, make an access
 * key, or go to Connect T3 Code's own Set up. Turning lending on for a place that Who may
 * connect shuts out asks before it widens it, and a "no" turns lending on as it is.
 */
async function runLendingAction(action, button) {
  if (!action) return;
  if (action.kind === 'open-tab') {
    openTab(action.tab);
    return;
  }
  if (action.kind === 't3-setup') {
    const card = $('#gw-t3')?.closest('.account-card');
    // A folded card is opened first, or its form cannot be seen.
    if (card?.classList.contains('compact')) await (card.querySelector('.details-btn') ?? card.querySelector('.account-head-toggle'))?.click();
    const pick = card?.querySelector('select');
    if (pick) {
      pick.scrollIntoView({ block: 'center' });
      pick.focus();
    }
    return;
  }
  if (action.kind === 'copy-line') {
    await copyConnectLine(action.keyId);
    return;
  }
  // Put a key into WSL: the same as Put this key into WSL again under Access keys, on the key
  // core named, and the steps are drawn again from the record it leaves.
  if (action.kind === 'put-key') {
    if (button) button.disabled = true;
    try {
      await putKeyIntoWsl(action.keyId);
    } finally {
      renderGateway();
    }
    return;
  }
  // Lending is on but Who may connect shuts the place out: ask, and change nothing on a no.
  if (action.kind === 'widen' && !confirm(action.ask)) return;
  // Approve asks core's question first, as the Approve on a Switching list row does.
  if (action.kind === 'approve' && action.confirm && !confirm(action.confirm)) return;
  if (button) button.disabled = true;
  try {
    if (action.kind === 'widen') {
      const res = await sb.gatewaySetScope(action.to);
      toast(res?.ok ? `Who may connect: ${action.toLabel}.` : 'Could not change who may connect: ' + (res?.error || 'unknown error'), res?.ok ? 'ok' : 'bad');
    } else if (action.kind === 'add-to-list') {
      const res = await sb.addLane({ accountId: action.accountId, billing: 'subscription' });
      toast(res?.ok ? `Put ${action.accountLabel} on the switching list.` : 'Could not put it on the switching list: ' + (res?.error || 'unknown error'), res?.ok ? 'ok' : 'bad');
    } else if (action.kind === 'approve') {
      // const res = await sb.fix('mint-lane-token', { laneId: action.laneId, label: action.accountLabel });
      const res = await sb.fix(action.action, action.args);
      toast(res?.did || 'Done.', 'ok');
    } else if (action.kind === 'lending') {
      if (action.on && action.widen && confirm(action.widen.ask)) {
        const widened = await sb.gatewaySetScope(action.widen.to);
        if (!widened?.ok) {
          toast('Could not change who may connect: ' + (widened?.error || 'unknown error'), 'bad');
          return;
        }
      }
      const res = await sb.gatewayToggle(action.on);
      if (!res?.ok) toast(`Could not turn lending ${action.on ? 'on' : 'off'}: ` + (res?.error || 'unknown error'), 'bad');
      else toast(res.status?.running ? 'Lending is on.' : 'Lending is off.', 'ok');
    } else if (action.kind === 'make-key') {
      const res = await sb.gatewayCreateKey({ label: action.keyLabel, scope: action.keyScope });
      if (!res?.ok) {
        toast('Could not make the key: ' + (res?.error || 'unknown error'), 'bad');
        return;
      }
      // What to do next is said in the box under the steps, as for a key made under Access
      // keys. The key itself is not kept in the page: Copy fetches it when it is needed.
      // lastCreatedGatewaySecret = { id: res.key.id, label: res.key.label, secret: res.secret };
      lastMadeAccessKey = madeKeyFrom(res, action.keyScope);
      openGatewayQuickConnectKeyId = res.key.id;
      const wslNote = res.provisioned?.wslDistros?.length ? ` and put it into WSL (${res.provisioned.wslDistros.join(', ')})` : '';
      toast(`Made a key for "${res.key.label}"${wslNote}.`, 'ok');
    }
  } catch (e) {
    toast('That did not work: ' + (e.message || e), 'bad');
  } finally {
    renderGateway();
  }
}

/** One step of the setup box, drawn from what core said about it. */
function lendingStepRow(step) {
  const row = el('section', 'account-area lend-step');
  row.dataset.step = step.id;
  row.dataset.done = step.done ? 'true' : 'false';
  row.appendChild(stepMark(step));
  const body = el('div', 'step-body');
  body.appendChild(el('b', 'step-title', esc(step.title)));
  if (step.note) body.appendChild(el('div', 'step-note', lendingNoteHtml(step.note)));
  if (step.help) body.appendChild(el('div', 'step-note lend-help', esc(step.help)));
  if (step.choose) {
    const field = el('label', 'lend-field');
    // field.appendChild(el('span', null, esc(step.choose.label)));
    field.appendChild(el('span', 'field-label', esc(step.choose.label)));
    const pick = el('select', 'lend-who');
    for (const c of step.choose.choices ?? []) {
      const opt = new Option(c.label, c.value);
      if (c.value === step.choose.value) opt.selected = true;
      pick.appendChild(opt);
    }
    pick.value = step.choose.value;
    // The saved choice, as the latest drawing showed it. A redraw while the list has the
    // keyboard leaves the list itself in place (keepLendingWhoInPlace) and brings this up to date.
    pick.dataset.drawn = step.choose.value;
    pick.addEventListener('change', async () => {
      const chosen = pick.value;
      const res = await sb.gatewaySetScope(chosen);
      const words = (v) => (step.choose.choices ?? []).find((c) => c.value === v)?.label ?? v;
      if (res?.ok) {
        toast(`Who may connect: ${words(chosen)}.`, 'ok');
      } else {
        // Nothing was saved, so the choice is forgotten and the list shows the saved one again,
        // unless another pick has been made since.
        if (pick.value === chosen) pick.value = pick.dataset.drawn;
        toast(`Could not change who may connect, so it stays ${words(pick.dataset.drawn)}: ${res?.error || 'unknown error'}`, 'bad');
      }
      renderGateway();
    });
    // field.appendChild(pick);
    field.appendChild(fitsChoices(pick));
    body.appendChild(field);
  }
  // if (step.warn) body.appendChild(el('div', 'lend-warn', esc(step.warn)));
  // A caution inside a step is drawn in core's tone for it (grey: core/lending-steps.js),
  // never in the link blue.
  if (step.warn) body.appendChild(el('div', `lend-warn ${statusTone(step.warnTone)}`, esc(step.warn)));
  row.appendChild(body);
  if (step.switch) {
    const act = el('div', 'lend-act on-title');
    const label = el('label', 'step-switch');
    label.appendChild(el('span', null, esc(step.switch.label)));
    const sw = el('input', 'sw');
    sw.type = 'checkbox';
    sw.setAttribute('role', 'switch');
    sw.checked = step.switch.on === true;
    sw.disabled = step.switch.disabled === true;
    sw.addEventListener('change', async () => {
      sw.disabled = true;
      try {
        const r = await sb.setStartWithWindows(sw.checked);
        toast(r.on ? 'Switchboard now starts with Windows.' : 'Switchboard no longer starts with Windows.', 'ok');
      } catch (e) {
        toast('Could not change Start with Windows: ' + (e.message || e), 'bad');
      }
      renderGateway();
    });
    label.appendChild(sw);
    act.appendChild(label);
    row.appendChild(act);
  } else if (step.action) {
    const act = el('div', 'lend-act');
    const action = step.action;
    const button = cardButton(action.label, () => runLendingAction(action, button), { primary: action.primary === true, disabled: action.disabled === true });
    button.dataset.lendAction = action.kind;
    act.appendChild(button);
    if (action.after) act.appendChild(el('small', null, esc(action.after)));
    row.appendChild(act);
  }
  return row;
}

/** The setup box: who it is for, where to use the accounts, and the five steps for that place. */
function lendingSetupBox(setup) {
  const views = setup?.views ?? {};
  const view = views[lendingPlace] ?? views[setup?.places?.[0]?.id] ?? null;
  const card = el('article', 'acct account-card lend-setup');
  card.setAttribute('aria-labelledby', 'lend-title');
  // Which step core named as the next one, for Set up on the status line.
  card.dataset.next = view?.next ?? '';
  const head = el('div', 'lend-head');
  const top = el('div', 'lend-top');
  const title = el('h3', 'account-name', esc(LENDING_SETUP_WORDS.title));
  title.id = 'lend-title';
  top.appendChild(title);
  if (view) top.appendChild(el('span', 'lend-count', esc(view.countText)));
  head.appendChild(top);
  head.appendChild(el('p', 'lend-text', esc(LENDING_SETUP_WORDS.text)));
  head.appendChild(el('p', 'lend-grey', esc(LENDING_SETUP_WORDS.grey)));
  const question = el('div', 'lend-q', esc(LENDING_SETUP_WORDS.question));
  question.id = 'lend-where';
  head.appendChild(question);
  const pick = el('div', 'lend-pick');
  const group = el('div', 'choices');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-labelledby', 'lend-where');
  const shown = view?.place;
  for (const p of setup?.places ?? []) {
    const on = p.id === shown;
    const btn = el('button', 'choice' + (on ? ' on' : ''), esc(p.label));
    btn.type = 'button';
    btn.dataset.lendPlace = p.id;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    btn.tabIndex = on ? 0 : -1;
    btn.addEventListener('click', () => chooseLendingPlace(p.id));
    group.appendChild(btn);
  }
  // One stop for Tab, and the arrow keys move the choice, as on the Appearance row.
  group.addEventListener('keydown', (e) => {
    const move = themeChoiceStep(e.key);
    if (!move) return;
    e.preventDefault();
    const items = [...group.querySelectorAll('.choice')];
    const next = items[(items.indexOf(document.activeElement) + move + items.length) % items.length];
    next.focus();
    next.click();
  });
  pick.appendChild(group);
  head.appendChild(pick);
  card.appendChild(head);
  for (const step of view?.steps ?? []) card.appendChild(lendingStepRow(step));
  return card;
}

// The small arrow after Details, pointing down while the card is folded.
const DETAILS_ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';

/**
 * A card under the setup box, folded to one row: its bold title, one grey status and Details
 * at the right. Details or a click on the row opens it; the areas the caller adds show only
 * while it is open. Whether it is open is remembered per card, under its own key, so every
 * card starts folded the first time, as the plan draws them.
 */
function lendingFoldCard({ titleId, title, status, person = null }) {
  const card = el('article', 'acct account-card lend-row lend-fold');
  card.setAttribute('aria-labelledby', titleId);
  const store = typeof localStorage !== 'undefined' ? localStorage : null;
  let open = false;
  try { open = store?.getItem(`sb-fold:${titleId}`) === 'open'; } catch {}
  if (!open) card.classList.add('compact');
  const head = el('header', 'account-head');
  const name = el('h3', 'account-name', esc(title));
  name.id = titleId;
  head.appendChild(name);
  head.appendChild(el('span', 'fold-status', esc(status || '')));
  const details = el('button', 'details-btn', 'Details' + DETAILS_ARROW);
  details.type = 'button';
  details.setAttribute('aria-expanded', open ? 'true' : 'false');
  details.setAttribute('aria-label', `Details: ${title}`);
  const flip = () => {
    const nowOpen = !card.classList.toggle('compact');
    details.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
    try { store?.setItem(`sb-fold:${titleId}`, nowOpen ? 'open' : 'folded'); } catch {}
  };
  details.addEventListener('click', (e) => {
    e.stopPropagation();
    flip();
  });
  head.addEventListener('click', (ev) => {
    if (ev.target?.closest && ev.target.closest('button, a, input, select')) return;
    flip();
  });
  head.appendChild(details);
  card.appendChild(head);
  if (person) {
    const about = el('section', 'account-area note-area');
    about.appendChild(el('div', 'qnote', esc(person)));
    card.appendChild(about);
  }
  return { card };
}

/**
 * The status line under the setup box, from core (lendingSetup's status): whether Claude
 * Code accounts can be lent now, why not, and one button. Not ready offers Set up, which goes
 * to the next step the person needs, the one core names (for T3 Code that may be the Start
 * with Windows switch or its own Set up); ready offers the switching list.
 */
function lendingStatusRow(status) {
  const card = el('article', 'acct account-card lend-row lend-status');
  card.dataset.ready = status?.ready === true ? 'true' : 'false';
  const head = el('div', 'account-head');
  const note = status?.note ? ` <span>${esc(status.note)}</span>` : '';
  head.appendChild(el('div', 'lend-status-text', `<b>${esc(status?.title || '')}</b>${note}`));
  const action = status?.action;
  if (action) {
    const button = cardButton(action.label, () => (action.kind === 'next-step' ? goToNextLendingStep() : runLendingAction(action, button)));
    button.dataset.lendAction = action.kind;
    head.appendChild(button);
  }
  card.appendChild(head);
  return card;
}

/**
 * Set up on the status line: bring the next step into view, with its control focused. Core
 * names it (for T3 Code that is its own Set up while it is offered, and Turn lending on once
 * T3 Code is set up); with none named, the first step still to do.
 */
function goToNextLendingStep() {
  const box = $('.lend-setup');
  if (!box) return;
  const steps = [...box.querySelectorAll('.lend-step')];
  const next = steps.find((s) => box.dataset.next && s.dataset.step === box.dataset.next) ?? steps.find((s) => s.dataset.done !== 'true');
  const target = next ?? box;
  target.scrollIntoView({ block: 'center' });
  const control = [...target.querySelectorAll('button')].find((b) => !b.disabled) ?? target.querySelector('select') ?? target.querySelector('input');
  control?.focus();
}

/**
 * Copy the line that connects another computer, the key in it. The main process puts it on
 * the clipboard itself, so the key is never handed to the page or drawn on it.
 */
async function copyConnectLine(keyId) {
  try {
    const res = await sb.gatewayCopyConnectLine(keyId);
    // toast(res?.ok ? `Copied the line for "${res.keyLabel}". The key is in it, so paste it only into that computer.` : 'Could not copy it: ' + (res?.error || 'unknown error'));
    // A key that could not be copied stays as a message until dismissed; the key itself is
    // never drawn on the page, so the message says what to do instead.
    if (res?.ok) toast(`Copied the line for "${res.keyLabel}". The key is in it, so paste it only into that computer.`, 'ok');
    else actionNote('Could not copy it: ' + (res?.error || 'unknown error'));
  } catch (e) {
    // toast('Could not copy it: ' + (e.message || e));
    actionNote('Could not copy it: ' + (e.message || e));
  }
}

/** Put one key, and the switchboard-lease command, into this computer and every WSL distro again. */
async function putKeyIntoWsl(keyId) {
  const res = await sb.gatewayInstallClient(keyId);
  if (!res?.ok) {
    toast('Could not put the key in place: ' + (res?.error || 'unknown error'), 'bad');
    return;
  }
  const distros = res.wslDistros?.length ? ` and WSL (${res.wslDistros.join(', ')})` : '';
  toast(`Put the key ("${res.keyLabel}") and the switchboard-lease command into Windows${distros}.`, 'ok');
}

/** What the page keeps about a key it has just made: never the key itself. */
function madeKeyFrom(res, scope) {
  return {
    id: res.key.id,
    label: res.key.label,
    scope: res.key.scope ?? scope ?? null,
    wslDistros: Array.isArray(res.provisioned?.wslDistros) ? [...res.provisioned.wslDistros] : [],
  };
}

/**
 * The box under the steps after a key is made: what to do with it now. A key for another
 * computer leads with that computer: the line that connects it (with the masked key; Copy
 * puts the real one on the clipboard) and whether Switchboard is still waiting for its first
 * request. A key that went into WSL says how to start Claude Code there, and a key for this
 * computer only says other computers are refused with it, WSL may be, and which key works in
 * WSL, never to use it there.
 * The sentences come from core (keyConnectViews), from the key as it is now.
 */
function newAccessKeyBox(made, st) {
  const key = (st?.keys ?? []).find((k) => k.id === made.id);
  if (!key) return null;
  const connect = st?.connect?.[made.id] ?? null;
  const box = el('div', 'gw-secret-banner lend-made');
  box.dataset.keyId = made.id;
  box.appendChild(el('b', null, esc(`New access key: ${made.label}`)));
  const inWsl = (made.wslDistros ?? []).length > 0;
  const said = (inWsl ? connect?.made?.tookWsl : connect?.made?.noWsl) ?? [];
  const forAnother = key.scope === 'lan';
  if (said[0]) box.appendChild(el('div', 'lend-made-line', lendingNoteHtml(said[0])));
  if (forAnother && connect) {
    box.appendChild(el('div', 'gw-code', esc(connect.line)));
    if (connect.waiting) box.appendChild(el('div', 'lend-made-line', esc(connect.waiting)));
  }
  for (const line of said.slice(1)) box.appendChild(el('div', 'lend-made-line', lendingNoteHtml(line)));
  const actions = el('div', 'lend-made-actions');
  if (forAnother) actions.appendChild(cardButton('Copy', () => copyConnectLine(made.id)));
  actions.appendChild(cardButton('Put this key into WSL again', () => putKeyIntoWsl(made.id)));
  actions.appendChild(cardButton('Dismiss', () => {
    lastMadeAccessKey = null;
    renderGateway();
  }));
  box.appendChild(actions);
  return box;
}

/**
 * How to connect, under one key's row: put it into WSL again, copy the command and the
 * address, and the line that connects another computer. The line on screen carries the key's
 * masked hint; Copy puts the whole line, the key in it, on the clipboard. A key WSL and other
 * computers are refused with begins with core's line saying so (keyConnectViews `refused`)
 * instead of the steps for the other place.
 */
function keyConnectDrawer(k, st) {
  const connect = st?.connect?.[k.id] ?? null;
  const box = el('div', 'gw-drawer-box');
  if (connect?.refused) box.appendChild(el('div', 'muted', esc(connect.refused)));
  // else box.appendChild(el('div', 'muted', 'The steps for putting this key into the other place. In the other place, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.'));
  else box.appendChild(el('div', 'muted', commandHtml('The steps for putting this key into the other place. In the other place, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.')));
  const actionsRow = el('div', 'gw-drawer-actions');
  actionsRow.appendChild(cardButton('Put this key into WSL again', () => putKeyIntoWsl(k.id)));
  actionsRow.appendChild(cardButton('Copy the switchboard-lease command', async () => {
    const p = '~/.local/bin/switchboard-lease';
    try {
      await navigator.clipboard.writeText(p);
      toast('Copied ~/.local/bin/switchboard-lease to the clipboard.', 'ok');
    } catch {
      // toast(p);
      actionNote('Could not put it on the clipboard. Copy it from here:', { command: p });
    }
  }));
  actionsRow.appendChild(cardButton('Copy address', () => copyAddress(st.endpointUrl)));
  box.appendChild(actionsRow);
  if (connect) {
    const snippetBox = el('div', 'gw-snippet');
    const snippetCode = el('span', '', esc(connect.line));
    snippetCode.style.wordBreak = 'break-all';
    snippetBox.appendChild(snippetCode);
    snippetBox.appendChild(cardButton('Copy', () => copyConnectLine(k.id)));
    box.appendChild(snippetBox);
    if (connect.waiting) box.appendChild(el('div', 'muted', esc(connect.waiting)));
  }
  return box;
}

/** Copy the address other places reach Switchboard at. */
async function copyAddress(url) {
  try {
    await navigator.clipboard.writeText(url);
    toast('Copied the address to the clipboard.', 'ok');
  } catch {
    // toast(url);
    actionNote('Could not put the address on the clipboard. Copy it from here:', { command: url });
  }
}

async function renderGateway() {
  const seq = beginRender('gateway');
  const realPanel = $('#tab-gateway');
  let st;
  try {
    st = await sb.gatewayState();
  } catch (e) {
    realPanel.innerHTML = `<div class="empty">Could not read the lending state: ${esc(e.message || e)}</div>`;
    return;
  }
  if (!isCurrentRender('gateway', seq)) return;

  const panel = document.createDocumentFragment();
  // The setup box comes first. Under it: what to do with a key just made, the status line,
  // and the three cards folded to one row each (Connect T3 Code, Access keys, Recent
  // activity). Turn lending on and Who may connect are in step 3 only, so the page has one
  // of each; the address and Copy address are under Access keys. The old lending block is
  // kept below, switched off.
  const grid = el('div', 'account-grid one-column lend-grid');
  lastLendingSetup = st.setup ?? null;
  if (st.setup) grid.appendChild(lendingSetupBox(st.setup));
  const made = lastMadeAccessKey ? newAccessKeyBox(lastMadeAccessKey, st) : null;
  if (made) grid.appendChild(made);
  if (st.setup?.status) grid.appendChild(lendingStatusRow(st.setup.status));
  const cards = st.setup?.cards ?? {};
  // // The setup box comes first; everything the tab had before stays below it.
  // if (st.setup) {
    // const setupGrid = el('div', 'account-grid one-column lend-grid');
    // setupGrid.appendChild(lendingSetupBox(st.setup));
    // panel.appendChild(setupGrid);
  // }
  // const section = el('div', 'provider-section');

  // const head = el('div', 'provider-head');
  // head.appendChild(el('div', 'grouphead', 'Lending'));
  // const summary = el('div', 'provider-summary', 'Another place borrows one account for one job. Other places can borrow an account only while lending is on and Switchboard is running.');
  // head.appendChild(summary);
  // section.appendChild(head);

  // // 1. Listener Control Bar
  // const bar = el('div', 'gw-bar');
  // const barLeft = el('div', 'gw-bar-left');
  // const pill = el('span', 'gw-status-pill' + (st.running ? '' : ' off'));
  // pill.innerHTML = `<i></i>${st.running ? 'Lending is on' : 'Lending is off'}`;
  // barLeft.appendChild(pill);

  // const urlBox = el('span', 'gw-url');
  // urlBox.appendChild(el('span', '', esc(st.endpointUrl)));
  // const copyUrlBtn = cardButton('Copy address', async () => {
    // try {
      // await navigator.clipboard.writeText(st.endpointUrl);
      // toast('Copied the address to the clipboard.');
    // } catch {
      // toast(st.endpointUrl);
    // }
  // });
  // urlBox.appendChild(copyUrlBtn);
  // barLeft.appendChild(urlBox);
  // bar.appendChild(barLeft);

  // const barRight = el('div', 'gw-bar-left');
  // const scopeSelect = el('select');
  // scopeSelect.style.cssText = 'font:inherit;font-size:.78rem;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink)';
  // scopeSelect.setAttribute('aria-label', 'Who may connect');
  // barRight.appendChild(el('span', 'muted', 'Who may connect:'));
  // for (const sc of ['localhost', 'localhost-wsl', 'lan']) {
    // const opt = new Option(gatewayScopeLabel(sc, st.scopeWords), sc);
    // if (st.scope === sc) opt.selected = true;
    // scopeSelect.appendChild(opt);
  // }
  // scopeSelect.addEventListener('change', async () => {
    // const res = await sb.gatewaySetScope(scopeSelect.value);
    // if (!res?.ok) {
      // toast('Could not change who may connect: ' + (res?.error || 'unknown error'));
    // } else {
      // toast(`Who may connect: ${gatewayScopeLabel(scopeSelect.value, st.scopeWords)}.`);
    // }
    // renderGateway();
  // });
  // barRight.appendChild(scopeSelect);

  // const toggleBtn = cardButton(st.running ? 'Turn lending off' : 'Turn lending on', async () => {
    // const res = await sb.gatewayToggle(!st.running);
    // if (!res?.ok) {
      // toast(`Could not turn lending ${st.running ? 'off' : 'on'}: ` + (res?.error || 'unknown error'));
      // return;
    // }
    // toast(res.status?.running ? `Lending is on at ${res.status.endpointUrl}` : 'Lending is off.');
    // renderGateway();
  // });
  // // }, { primary: !st.running });
  // barRight.appendChild(toggleBtn);
  // bar.appendChild(barRight);
  // section.appendChild(bar);
  // section.appendChild(el('p', 'panelnote', 'The address is where other places reach Switchboard on this computer. Who may connect says which places are allowed to ask for an account.'));

  // // 2. Compact "Routing right now" strip (links back to Accounts or the switching list without duplicating usage bars)
  // const strip = el('div', 'gw-route-strip');
  // for (const key of ['claude', 'codex']) {
    // const r = st.routes?.[key];
    // if (!r) continue;
    // const chip = el('div', 'gw-route-chip');
    // const left = el('div', 'gw-route-left');
    // const dot = el('span', 'gw-route-dot');
    // dot.style.background = r.primary?.color || (key === 'claude' ? '#2563eb' : '#10a37f');
    // left.appendChild(dot);

    // const view = lendingRouteView(key, r);
    // const textWrap = el('div', 'gw-route-text');
    // textWrap.appendChild(el('div', 'gw-route-title', esc(view.title)));
    // textWrap.appendChild(el('div', 'gw-route-sub', esc(view.sub)));
    // left.appendChild(textWrap);
    // chip.appendChild(left);

    // const jumpBtn = el('button', 'gw-route-meta', view.jump === 'lanes' ? 'Switching list' : 'Accounts');
    // jumpBtn.type = 'button';
    // jumpBtn.style.cursor = 'pointer';
    // jumpBtn.addEventListener('click', () => openTab(view.jump));
    // chip.appendChild(jumpBtn);
    // strip.appendChild(chip);
  // }
  // section.appendChild(strip);

  // // 3. Newly minted secret banner (shown once right after creation)
  // if (lastCreatedGatewaySecret) {
    // const banner = el('div', 'gw-secret-banner');
    // const topRow = el('div', '');
    // topRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap';
    // topRow.appendChild(el('b', '', `New access key for "${esc(lastCreatedGatewaySecret.label)}" (copy it now, it is shown once):`));
    // const actions = el('div', '');
    // actions.style.cssText = 'display:flex;gap:6px';
    // actions.appendChild(cardButton('Copy key', async () => {
      // try {
        // await navigator.clipboard.writeText(lastCreatedGatewaySecret.secret);
        // toast('Copied the access key to the clipboard.');
      // } catch {
        // toast(lastCreatedGatewaySecret.secret);
      // }
    // }, { primary: true }));
    // actions.appendChild(cardButton('Dismiss', () => {
      // lastCreatedGatewaySecret = null;
      // renderGateway();
    // }));
    // topRow.appendChild(actions);
    // banner.appendChild(topRow);
    // const codeLine = el('div', 'gw-code', esc(lastCreatedGatewaySecret.secret));
    // codeLine.style.userSelect = 'all';
    // banner.appendChild(codeLine);
    // section.appendChild(banner);
  // }


  // 4. Access keys card (with a per-row "How to connect" drawer)
  // const grid = el('div', 'account-grid one-column');
  const { card: keysCard } = lendingFoldCard({
    titleId: 'gw-keys',
    title: 'Access keys',
    status: cards.keys,
    person: 'A password for one other place. It lets that place borrow your accounts, and you can cancel it at any time. Your own sign-in files never leave this computer.',
  });

  // The address, which the lending block above the cards used to show.
  const { area: addressArea } = cardArea(keysCard, 'Address');
  addressArea.appendChild(el('div', 'qnote area-line', 'Where other places reach Switchboard on this computer. Other places can borrow an account only while lending is on and Switchboard is running.'));
  const addressRow = el('div', 'lend-address');
  addressRow.appendChild(el('span', 'gw-url', esc(st.endpointUrl)));
  addressRow.appendChild(cardButton('Copy address', () => copyAddress(st.endpointUrl)));
  addressArea.appendChild(addressRow);

  const { area: keysArea } = cardArea(keysCard, 'Keys (' + (st.keys?.length || 0) + ')');
  if (st.keys && st.keys.length > 0) {
    // const table = el('table', 'gw-table gw-keys-table');
    // table.innerHTML = `<thead><tr>
    //   <th>Who it is for</th>
    //   <th>Who may connect</th>
    //   <th>Last lent</th>
    //   <th></th>
    // </tr></thead>`;
    // Four columns, not six: at the window's real width six pushed How to connect and
    // Cancel key past the card's edge, where nobody could reach them. The masked key sits
    // under its name and today's count under Last lent. At the window's own size the rows
    // stack (fitTable): the name, then Who may connect and Last lent under their labels,
    // then the two buttons.
    const keyColumns = [{ head: 'Who it is for', part: 'lead' }, { head: 'Who may connect' }, { head: 'Last lent' }, { head: '', part: 'actions' }];
    const { table, body: tbody } = fitTable('gw-table gw-keys-table', keyColumns);
    for (const k of st.keys) {
      // const tr = el('tr');
      const routeText = k.lastAccountLabel
        ? `${esc(k.lastAccountLabel)} (${esc(formatGatewayTimeAgo(k.lastUsedAt))})`
        : 'Not used yet';

      // 1. Click-to-edit Client Label cell
      const labelTd = el('td');
      const labelSpan = el('span', 'gw-key-label');
      labelSpan.title = 'Click to rename this key';
      labelSpan.appendChild(document.createTextNode(k.label));
      const editHint = el('span', 'gw-edit-hint', '\u270e');
      labelSpan.appendChild(editHint);
      labelSpan.addEventListener('click', () => {
        const input = el('input', 'gw-key-label-input');
        input.type = 'text';
        input.value = k.label;
        input.maxLength = 80;
        let committed = false;
        const commit = async () => {
          if (committed) return;
          committed = true;
          const nextLabel = input.value.trim();
          if (!nextLabel || nextLabel === k.label) {
            renderGateway();
            return;
          }
          const res = await sb.gatewayUpdateKey({ keyId: k.id, label: nextLabel });
          if (!res?.ok) {
            toast('Could not rename key: ' + (res?.error || 'unknown error'), 'bad');
            renderGateway();
            return;
          }
          if (lastMadeAccessKey?.id === k.id) {
            lastMadeAccessKey.label = res.key.label;
          }
          toast(`Renamed key to "${res.key.label}".`, 'ok');
          renderGateway();
        };
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            input.blur();
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            committed = true;
            renderGateway();
          }
        });
        input.addEventListener('blur', () => { void commit(); });
        labelTd.replaceChildren(input);
        input.focus();
        input.select();
      });
      labelTd.appendChild(labelSpan);
      labelTd.appendChild(el('div', 'gw-key-hint', `<span class="gw-code">${esc(k.hint)}</span>`));
      // tr.appendChild(labelTd);

      // 2. Key Hint cell
      // const hintTd = el('td');
      // hintTd.innerHTML = `<span class="gw-code">${esc(k.hint)}</span>`;
      // tr.appendChild(hintTd);

      // 3. Inline Scope selector cell
      const scopeTd = el('td');
      const rowScopeSelect = el('select', 'gw-scope-select');
      rowScopeSelect.title = 'Who may connect with this key';
      for (const sc of ['localhost', 'localhost-wsl', 'lan']) rowScopeSelect.appendChild(new Option(gatewayScopeLabel(sc, st.scopeWords), sc));
      rowScopeSelect.value = k.scope || 'localhost-wsl';
      rowScopeSelect.addEventListener('change', async () => {
        const nextScope = rowScopeSelect.value;
        const res = await sb.gatewayUpdateKey({ keyId: k.id, scope: nextScope });
        if (!res?.ok) {
          toast('Could not change who may connect: ' + (res?.error || 'unknown error'), 'bad');
          renderGateway();
          return;
        }
        toast(`"${k.label}" now allows: ${gatewayScopeLabel(res.key.scope, st.scopeWords)}.`, 'ok');
        renderGateway();
      });
      scopeTd.appendChild(rowScopeSelect);
      // tr.appendChild(scopeTd);

      // 4. Last lent and Today cells
      const routeTd = el('td');
      routeTd.style.color = 'var(--muted)';
      const today = Number(k.requestsToday) || 0;
      routeTd.innerHTML = `${routeText}<br>${today} request${today === 1 ? '' : 's'} today`;
      // tr.appendChild(routeTd);

      // const todayTd = el('td');
      // todayTd.textContent = `${Number(k.requestsToday) || 0} requests`;
      // tr.appendChild(todayTd);

      const isDrawerOpen = openGatewayQuickConnectKeyId === k.id;
      const actionTd = el('td', 'gw-key-actions');
      // actionTd.style.cssText = 'text-align:right;white-space:nowrap';
      // const qcBtn = cardButton(isDrawerOpen ? 'How to connect \u25b4' : 'How to connect \u25be', () => {
      // The one fold control: the same label open or closed, and the chevron turns.
      const qcBtn = foldToggle('How to connect', { open: isDrawerOpen, row: false });
      qcBtn.addEventListener('click', () => {
        openGatewayQuickConnectKeyId = openGatewayQuickConnectKeyId === k.id ? null : k.id;
        renderGateway();
      });
      // qcBtn.style.marginRight = '6px';
      actionTd.appendChild(qcBtn);
      actionTd.appendChild(cardButton('Cancel key', async () => {
        if (!confirm(`Cancel the key "${k.label}"? That place stops working with your accounts at once. The key is deleted here; a copy saved in that place stays but no longer works.`)) return;
        const res = await sb.gatewayRevokeKey(k.id);
        if (!res?.ok) {
          toast('Could not cancel the key: ' + (res?.error || 'unknown error'), 'bad');
          return;
        }
        if (lastMadeAccessKey?.id === k.id) lastMadeAccessKey = null;
        if (openGatewayQuickConnectKeyId === k.id) openGatewayQuickConnectKeyId = null;
        toast(`Cancelled the key "${k.label}".`, 'ok');
        renderGateway();
      }));
      // tr.appendChild(actionTd);
      // tbody.appendChild(tr);
      tbody.appendChild(fitRow(keyColumns, [labelTd, scopeTd, routeTd, actionTd]));

      if (isDrawerOpen) {
        const drawerTr = el('tr', 'gw-drawer-row');
        const drawerTd = el('td');
        drawerTd.colSpan = 4;
        const box = keyConnectDrawer(k, st);
        // const box = el('div', 'gw-drawer-box');
        // box.appendChild(el('div', 'muted', 'The steps for putting this key into the other place. In the other place, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude.'));
        // const actionsRow = el('div', 'gw-drawer-actions');
        // actionsRow.appendChild(cardButton('Put this key into WSL', async () => {
          // const res = await sb.gatewayInstallClient(k.id);
          // if (!res?.ok) {
            // toast('Could not put the key in place: ' + (res?.error || 'unknown error'));
            // return;
          // }
          // const distros = res.wslDistros?.length ? ` and WSL (${res.wslDistros.join(', ')})` : '';
          // toast(`Put the key ("${res.keyLabel}") and the switchboard-lease command into Windows${distros}.`);
        // }, { primary: true }));
        // actionsRow.appendChild(cardButton('Copy the switchboard-lease command', async () => {
          // const p = '~/.local/bin/switchboard-lease';
          // try {
            // await navigator.clipboard.writeText(p);
            // toast('Copied ~/.local/bin/switchboard-lease to the clipboard.');
          // } catch {
            // toast(p);
          // }
        // }));
        // actionsRow.appendChild(cardButton('Copy address', async () => {
          // try {
            // await navigator.clipboard.writeText(st.endpointUrl);
            // toast('Copied the address to the clipboard.');
          // } catch {
            // toast(st.endpointUrl);
          // }
        // }));
        // box.appendChild(actionsRow);

        // const keyToken = lastCreatedGatewaySecret?.id === k.id ? lastCreatedGatewaySecret.secret : k.hint;
        // const snippetText = buildGatewayExportSnippet(st.endpointUrl, keyToken);
        // const snippetBox = el('div', 'gw-snippet');
        // const snippetCode = el('span', '', esc(snippetText));
        // snippetCode.style.wordBreak = 'break-all';
        // snippetBox.appendChild(snippetCode);
        // snippetBox.appendChild(cardButton('Copy settings for another computer', async () => {
          // try {
            // await navigator.clipboard.writeText(snippetText);
            // toast('Copied the settings for another computer to the clipboard.');
          // } catch {
            // toast(snippetText);
          // }
        // }));
        // box.appendChild(snippetBox);

        drawerTd.appendChild(box);
        drawerTr.appendChild(drawerTd);
        tbody.appendChild(drawerTr);
      }
    }
    // table.appendChild(tbody);
    keysArea.appendChild(table);
  } else {
    keysArea.appendChild(el('div', 'muted', 'No keys yet. Make one below for WSL, T3 Code or another computer.'));
  }

  const { area: newKeyArea } = cardArea(keysCard, 'Make access key', 'note-area');
  newKeyArea.appendChild(el('div', 'qnote area-line', 'Who may connect says which places are allowed to ask for an account with this key.'));
  const form = el('div', 'card-form');
  const labelInput = el('input');
  // labelInput.placeholder = 'Who is it for? For example WSL Ubuntu, or Build server';
  // labelInput.setAttribute('aria-label', 'Who is it for?');
  // labelInput.style.cssText = 'flex:1;min-width:190px;font:inherit;font-size:.82rem;padding:5px 9px;border:1px solid var(--line);border-radius:6px';
  // form.appendChild(labelInput);
  // The question is the box's label; only a short example sits inside, so nothing is cut.
  labelInput.placeholder = 'For example WSL Ubuntu';
  labelInput.className = 'input';
  form.appendChild(fieldBox('Who is it for?', labelInput, { flex: '1 1 190px' }));

  const keyScopeSelect = el('select');
  // keyScopeSelect.setAttribute('aria-label', 'Who may connect');
  for (const sc of ['localhost', 'localhost-wsl', 'lan']) keyScopeSelect.appendChild(new Option(gatewayScopeLabel(sc, st.scopeWords), sc));
  keyScopeSelect.value = st.scope || 'localhost-wsl';
  // form.appendChild(keyScopeSelect);
  // form.appendChild(fieldBox('Who may connect', keyScopeSelect, { flex: '1 1 170px' }));
  form.appendChild(fitsChoices(keyScopeSelect, fieldBox('Who may connect', keyScopeSelect)));

  form.appendChild(cardButton('+ Make access key', async () => {
    const label = labelInput.value.trim();
    if (!label) {
      toast('Say who the key is for first.');
      labelInput.focus();
      return;
    }
    const res = await sb.gatewayCreateKey({ label, scope: keyScopeSelect.value });
    if (!res?.ok) {
      toast('Could not make the key: ' + (res?.error || 'unknown error'), 'bad');
      return;
    }
    // lastCreatedGatewaySecret = { id: res.key.id, label: res.key.label, secret: res.secret };
    lastMadeAccessKey = madeKeyFrom(res, keyScopeSelect.value);
    openGatewayQuickConnectKeyId = res.key.id;
    const wslNote = res.provisioned?.wslDistros?.length
      ? ` and put it into WSL (${res.provisioned.wslDistros.join(', ')})`
      : (res.provisioned?.ok ? ' and saved it to ~/.config/switchboard/client-key' : '');
    // The key is never handed to the window, so nothing is put on the clipboard here: the box
    // under the steps and How to connect offer Copy, which goes through the main process.
    // try {
      // await navigator.clipboard.writeText(res.secret);
      // toast(`Made a key for "${res.key.label}"${wslNote}. Copied the key to the clipboard.`);
    // } catch {
      // toast(`Made a key for "${res.key.label}"${wslNote}.`);
    // }
    toast(`Made a key for "${res.key.label}"${wslNote}.`, 'ok');
    renderGateway();
  }));
  // }, { primary: true }));
  newKeyArea.appendChild(form);
  // grid.appendChild(keysCard);

  // 4b. T3 Code environments: give a WSL distro or another machine one T3 provider per
  //     Claude account, lent from here, with no sign-in there. Same code as
  //     `switchboard t3 setup`.
  const { card: t3Card } = lendingFoldCard({
    titleId: 'gw-t3',
    title: 'Connect T3 Code',
    status: cards.t3,
    person: 'Point T3 Code in WSL or on another computer at these Claude Code accounts, so it needs no sign-in of its own.',
  });
  let t3State = null;
  try { t3State = await sb.t3EnvState(); } catch { t3State = null; }
  if (!isCurrentRender('gateway', seq)) return;
  const runT3Setup = async (targets, btn) => {
    if (t3SetupBusy) return;
    t3SetupBusy = true;
    if (btn) { btn.disabled = true; btn.textContent = 'Setting up... (proving each account takes up to a minute)'; }
    let res;
    try { res = await sb.t3EnvSetup({ targets }); } catch (e) { res = { ok: false, error: String(e.message || e) }; }
    t3SetupBusy = false;
    lastT3SetupLines = t3SetupSummary(res);
    toast(res?.ok ? 'T3 Code environment ready: every account answered through Switchboard.' : 'T3 Code environment setup did not finish cleanly; see the card for why.', res?.ok ? 'ok' : 'bad');
    renderGateway();
  };
  const envs = t3State?.environments ?? [];
  const { area: t3Area } = cardArea(t3Card, 'T3 Code environments (' + envs.length + ')');
  t3Area.appendChild(el('div', 'qnote area-line', 'One place T3 Code runs: this computer, WSL or another computer.'));
  if (envs.length) {
    // const table = el('table', 'gw-table');
    // table.innerHTML = '<thead><tr><th>Environment</th><th>State</th><th>Detail</th><th></th></tr></thead>';
    // const tbody = el('tbody');
    const envColumns = [{ head: 'Environment', part: 'lead' }, { head: 'State', part: 'state' }, { head: 'Detail' }, { head: '', part: 'actions' }];
    const { table, body: tbody } = fitTable('gw-table', envColumns);
    for (const e of envs) {
      // const tr = el('tr');
      // tr.appendChild(el('td', '', esc(e.id)));
      // tr.appendChild(el('td', '', esc(t3EnvStateText(e.state))));
      const nameTd = el('td', '', esc(e.id));
      const stateTd = el('td');
      for (const mark of t3EnvStateMarks(e)) stateTd.appendChild(statusMark(mark.tone, mark.text));
      const advice = (e.signInsTodo ?? []).map((x) => `<br>${esc(x.what)}: ${esc(x.how)}`).join('');
      const detailTd = el('td', '', esc(e.detail) + advice);
      detailTd.style.color = 'var(--muted)';
      // tr.appendChild(detailTd);
      const actionTd = el('td');
      // actionTd.style.cssText = 'text-align:right;white-space:nowrap';
      actionTd.style.textAlign = 'right';
      const again = cardButton('Set up again', () => runT3Setup([e.id], again));
      again.style.marginRight = 'var(--sp-3)';
      actionTd.appendChild(again);
      actionTd.appendChild(cardButton('Remove', async () => {
        if (!confirm(`Remove ${e.id} from this list? Switchboard stops checking it. Nothing in that place is changed, and its T3 Code entries keep working while its access key is valid.`)) return;
        const res = await sb.t3EnvForget(e.id);
        toast(res?.ok ? `Removed ${e.id}.` : 'Could not remove it: ' + (res?.error || 'unknown error'), res?.ok ? 'ok' : 'bad');
        renderGateway();
      }));
      // tr.appendChild(actionTd);
      // tbody.appendChild(tr);
      tbody.appendChild(fitRow(envColumns, [nameTd, stateTd, detailTd, actionTd]));
    }
    // table.appendChild(tbody);
    t3Area.appendChild(table);
  } else if (t3State?.ok) {
    // Only a list that was read can say none; a failed reading says so under Set up instead.
    t3Area.appendChild(el('div', 'muted', 'None yet. Pick a WSL distro or type a computer reachable with ssh (a key sign-in, no password), then Set up.'));
  }
  const { area: t3NewArea } = cardArea(t3Card, 'Set up an environment', 'note-area');
  const t3Form = el('div', 'card-form');
  const t3Pick = el('select');
  t3Pick.appendChild(new Option('Another computer (ssh)...', ''));
  if (t3State?.local) t3Pick.appendChild(new Option('This computer', 'local'));
  for (const d of t3State?.distros ?? []) t3Pick.appendChild(new Option(`WSL: ${d}`, `wsl:${d}`));
  if (t3State?.distros?.length) t3Pick.value = `wsl:${t3State.distros[0]}`;
  // t3Form.appendChild(t3Pick);
  // t3Form.appendChild(fieldBox('Where', t3Pick, { flex: '1 1 170px' }));
  t3Form.appendChild(fitsChoices(t3Pick, fieldBox('Where', t3Pick)));
  const t3Host = el('input');
  // t3Host.placeholder = 'ssh host or alias (e.g. worker01 or me@10.0.0.5)';
  // t3Host.style.cssText = 'flex:1;min-width:190px;font:inherit;font-size:.82rem;padding:5px 9px;border:1px solid var(--line);border-radius:6px';
  // t3Form.appendChild(t3Host);
  t3Host.placeholder = 'For example worker01';
  t3Host.className = 'input';
  t3Form.appendChild(fieldBox('Another computer (ssh host or alias)', t3Host, { flex: '1 1 190px' }));
  const t3Go = cardButton(t3SetupBusy ? 'Setting up...' : 'Set up', () => {
    const host = t3Host.value.trim();
    const target = host ? `ssh:${host}` : t3Pick.value;
    if (!target) { toast('Pick a WSL distro or type an ssh host first.'); t3Host.focus(); return; }
    runT3Setup([target], t3Go);
  });
  // }, { primary: true });
  t3Form.appendChild(t3Go);
  t3NewArea.appendChild(t3Form);
  if (lastT3SetupLines?.length) {
    const log = el('div', 'gw-snippet');
    const pre = el('span', '', esc(lastT3SetupLines.join('\n')));
    pre.style.whiteSpace = 'pre-wrap';
    log.appendChild(pre);
    log.appendChild(cardButton('Dismiss', () => { lastT3SetupLines = null; renderGateway(); }));
    t3NewArea.appendChild(log);
  }
  if (!t3State?.ok) t3NewArea.appendChild(el('div', 'muted', 'Could not read the environment list: ' + esc(t3State?.error || 'no answer')));
  // grid.appendChild(t3Card);

  // 5. Recent activity card
  const { card: feedCard } = lendingFoldCard({
    titleId: 'gw-feed',
    title: 'Recent activity',
    status: cards.activity,
    person: 'Another place borrows one account for one job. The last 50 requests from other places. What was typed or answered is never recorded.',
  });
  const { area: feedArea } = cardArea(feedCard, 'Requests (' + (st.events?.length || 0) + ')');
  if (st.events && st.events.length > 0) {
    // const feedTable = el('table', 'gw-table');
    // feedTable.innerHTML = `<thead><tr>
    //   <th>When</th>
    //   <th>From</th>
    //   <th>Asked for</th>
    //   <th>Account lent</th>
    //   <th>Result</th>
    // </tr></thead>`;
    // const feedBody = el('tbody');
    // Stacked at the window's own size: who asked and the result on the first line, then
    // when, what was asked for and the account lent, each under its label.
    // const feedColumns = [{ head: 'When' }, { head: 'From', part: 'lead' }, { head: 'Asked for' }, { head: 'Account lent' }, { head: 'Result', part: 'state' }];
    // const { table: feedTable, body: feedBody } = fitTable('gw-table', feedColumns);
    // One request is one row: who asked and from where, what for and which account was
    // lent, in one sentence, its result with its dot, and when at the right. As a stacked
    // table each request took five lines under capital labels, about 130 px a request.
    const feedList = el('div', 'gw-feed');
    for (const ev of st.events.slice(0, 50)) {
      // const tr = el('tr');
      const view = gatewayEventView(ev);
      // const isFailover = Boolean(ev.failoverFromLaneId || ev.failoverFromLabel);
      // const isErr = ev.status >= 400;
      // const badgeCls = 'gw-feed-outcome' + (isFailover ? ' failover' : isErr ? ' err' : '');
      // The result's colour comes from core with the record (resultTone): a request moved to
      // another account and then failed is a failure.
      const badgeCls = 'gw-feed-outcome ' + statusTone(ev.resultTone);
      const scopeCls = view.place === 'WSL' ? ' wsl' : view.place === 'My network' ? ' lan' : '';
      const lentText = view.lent ? (view.tool ? `${view.tool} \u00b7 ${view.lent}` : view.lent) : '';
      const routedHtml = lentText
        ? `${colorDot(ev.accountColor)}<b>${esc(lentText)}</b>`
        : (view.tool ? esc(view.tool) : '-');
      // tr.innerHTML = `
      //   <td style="color:var(--muted)">${esc(formatGatewayTimeAgo(ev.time))}</td>
      //   <td>
      //     <div><b>${esc(view.from)}</b></div>
      //     <div style="margin-top:2px"><span class="gw-scope-badge${scopeCls}">${esc(view.place)}</span><span class="gw-code">${esc(ev.remoteAddress || '')}</span></div>
      //   </td>
      //   <td title="${esc(`${ev.method || ''} ${String(ev.path || '').split('?')[0]}`.trim())}">${esc(view.asked)}</td>
      //   <td>${routedHtml}</td>
      //   <td><span class="${badgeCls}">${esc(view.result)}</span></td>
      // `;
      // feedBody.appendChild(tr);
      // const whenTd = el('td', '', esc(formatGatewayTimeAgo(ev.time)));
      // whenTd.style.color = 'var(--muted)';
      // const fromTd = el('td', '', `<div><b>${esc(view.from)}</b></div><div style="margin-top:var(--sp-1)"><span class="gw-scope-badge${scopeCls}">${esc(view.place)}</span><span class="gw-code">${esc(ev.remoteAddress || '')}</span></div>`);
      // const askedTd = el('td', '', esc(view.asked));
      // askedTd.title = `${ev.method || ''} ${String(ev.path || '').split('?')[0]}`.trim();
      // const lentTd = el('td', '', routedHtml);
      // const resultTd = el('td', '', `<span class="${badgeCls}">${esc(view.result)}</span>`);
      // feedBody.appendChild(fitRow(feedColumns, [whenTd, fromTd, askedTd, lentTd, resultTd]));
      const row = el('div', 'gw-feed-row');
      const what = el('div', 'gw-feed-what',
        `<b>${esc(view.from)}</b> <span class="gw-feed-place${scopeCls}">${esc(view.place)}</span>`
        + ` \u00b7 ${esc(view.asked)}`
        + (lentText ? ` \u00b7 ${routedHtml}` : (view.tool ? ` \u00b7 ${esc(view.tool)}` : '')));
      what.title = `${ev.method || ''} ${String(ev.path || '').split('?')[0]}${ev.remoteAddress ? ` from ${ev.remoteAddress}` : ''}`.trim();
      row.appendChild(what);
      // The result and when it was stay together, at the right or on the line under.
      const end = el('span', 'gw-feed-end');
      end.appendChild(el('span', badgeCls, esc(view.result)));
      end.appendChild(el('span', 'gw-feed-when', esc(formatGatewayTimeAgo(ev.time))));
      row.appendChild(end);
      feedList.appendChild(row);
    }
    // feedTable.appendChild(feedBody);
    // feedArea.appendChild(feedTable);
    feedArea.appendChild(feedList);
  } else {
    feedArea.appendChild(el('div', 'muted', 'Nothing yet. Turn lending on and connect an access key to see requests here.'));
  }
  // grid.appendChild(feedCard);

  // section.appendChild(grid);
  // panel.appendChild(section);
  // In the order the plan draws them: Connect T3 Code, Access keys, Recent activity.
  grid.append(t3Card, keysCard, feedCard);
  panel.appendChild(grid);
  // The redraw replaces the place choice, so a keyboard resting on it is put back afterwards.
  // Step 3's Who may connect with the keyboard on it is left where it is and everything else is
  // drawn around it (keepLendingWhoInPlace); only when that cannot be done is the tab drawn
  // whole and the keyboard put back on the new list.
  const placeFocus = focusedLendingPlace(document.activeElement);
  const whoFocus = focusedLendingWho(document.activeElement);
  if (!keepLendingWhoInPlace(realPanel, panel, whoFocus)) {
    realPanel.replaceChildren(...panel.childNodes);
    refocusLendingWho(realPanel, whoFocus);
  }
  refocusLendingPlace(realPanel, placeFocus);

  if (!gatewayTimer && $('#tab-gateway').classList.contains('on')) {
    gatewayTimer = setInterval(() => {
      if (!$('#tab-gateway').classList.contains('on')) {
        clearInterval(gatewayTimer);
        gatewayTimer = null;
        return;
      }
      // Avoid clobbering while typing a new key label
      // const activeEl = document.activeElement;
      // if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT') && $('#tab-gateway').contains(activeEl)) return;
      if (gatewayRedrawWaits(document.activeElement)) return;
      renderGateway();
    }, 5000);
  }
}

/**
 * Whether the five second redraw of Other places waits this time: while the keyboard is in a
 * box or a list on the tab, because a redraw would take away what is being typed or picked.
 * The place choice and step 3's Who may connect in the setup box never hold it back, or the
 * steps would stop following what WSL, the command line and the tray change. The redraw puts
 * the focus back on the place choice (refocusLendingPlace), and leaves step 3's list itself in
 * place, open or not, while it draws everything else (keepLendingWhoInPlace).
 */
function gatewayRedrawWaits(activeEl) {
  if (!activeEl?.closest?.('#tab-gateway')) return false;
  // return Boolean(activeEl.matches('input') || activeEl.matches('select') || activeEl.closest('.lend-pick'));
  if (activeEl.matches('select.lend-who') && activeEl.closest('.lend-setup')) return false;
  return Boolean(activeEl.matches('input') || activeEl.matches('select'));
}

/**
 * The place whose choice has the keyboard before a redraw of Other places, or null: only the
 * chosen place (lendingPlace), because that is the one choice the redraw draws as chosen
 * again, so putting the focus back on it is certain to land where it was.
 */
function focusedLendingPlace(activeEl) {
  if (!activeEl?.closest?.('#tab-gateway') || !activeEl.closest('.lend-pick')) return null;
  const id = activeEl.dataset?.lendPlace;
  return id && id === lendingPlace ? id : null;
}

/**
 * After a redraw, the keyboard back on the chosen place, when exactly one choice is it. The
 * person did not ask for this redraw and may have scrolled the tab away from the choice, so
 * putting the focus back must not scroll it there.
 */
function refocusLendingPlace(root, id) {
  if (!id || id !== lendingPlace) return;
  const found = [...root.querySelectorAll('.lend-pick .choice')].filter((b) => b.dataset.lendPlace === id);
  if (found.length === 1) found[0].focus({ preventScroll: true });
}

/**
 * Step 3's Who may connect when it has the keyboard before a redraw of Other places, or null.
 */
function focusedLendingWho(activeEl) {
  if (!activeEl?.closest?.('#tab-gateway') || !activeEl.closest('.lend-setup') || !activeEl.matches('select.lend-who')) return null;
  return activeEl;
}

/**
 * Draws a new Other places into the tab while step 3's Who may connect has the keyboard, and
 * leaves that one list where it is. Taking it out of the page, even to put it straight back,
 * would shut its list if it is open, and the engine then saves the entry the arrow keys rest
 * on as if it had been picked. So the list and every element above it stay, and only what
 * sits beside each of them is swapped for the new drawing (with the new drawing's data
 * attributes, the only ones that change there). The list keeps what it shows, a pick still
 * being saved included, unless it still shows the saved choice and that has changed meanwhile
 * (in the tray or on the command line). Answers false, having changed nothing, when the new
 * drawing has no such list in the same place, so the caller draws the tab whole.
 */
function keepLendingWhoInPlace(root, fresh, kept) {
  if (!kept) return false;
  const drawn = [...fresh.querySelectorAll('.lend-setup select.lend-who')];
  if (drawn.length !== 1) return false;
  const chainUp = (top, node) => {
    const out = [];
    for (let n = node; n; n = n.parentNode) {
      if (n === top) return out;
      out.unshift(n);
    }
    return null;
  };
  const was = chainUp(root, kept);
  const now = chainUp(fresh, drawn[0]);
  if (!was || !now || was.length !== now.length) return false;
  if (was.some((n, i) => n.tagName !== now[i].tagName || n.className !== now[i].className)) return false;
  was.forEach((keep, i) => {
    const parent = i ? was[i - 1] : root;
    const from = i ? now[i - 1] : fresh;
    for (const n of [...parent.childNodes]) if (n !== keep) n.remove();
    const kids = [...from.childNodes];
    const at = kids.indexOf(now[i]);
    for (const n of kids.slice(0, at)) parent.insertBefore(n, keep);
    for (const n of kids.slice(at + 1)) parent.appendChild(n);
    if (keep === kept) return;
    for (const k of Object.keys(keep.dataset)) if (!(k in now[i].dataset)) delete keep.dataset[k];
    Object.assign(keep.dataset, now[i].dataset);
  });
  const saved = drawn[0].dataset.drawn;
  if (kept.value === kept.dataset.drawn && saved !== kept.dataset.drawn) kept.value = saved;
  kept.dataset.drawn = saved;
  return true;
}

/**
 * After a redraw that drew the tab whole, the keyboard back on step 3's Who may connect,
 * without scrolling, when exactly one such list was drawn.
 */
function refocusLendingWho(root, noted) {
  if (!noted) return;
  const found = [...root.querySelectorAll('.lend-setup select.lend-who')];
  if (found.length === 1) found[0].focus({ preventScroll: true });
}
