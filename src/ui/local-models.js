// ---- Tools, Local models: the Ollama server, its two Qwen models, T3 Code and the fallback ----
//
// Every decision is core's (core/ollama.js and core/t3env-run.js, the same code as
// `switchboard t3 ollama` and `switchboard t3 setup --ollama-only`); the page only words the
// answers. The server is asked when the page is opened and when Check is pressed, never on a
// timer, so a page left open in the background never reaches the network.

// The one line for Local models (docs/references/window-words.md), under the sub-page buttons.
const LOCAL_MODELS_NOTE = 'Qwen coding models that run on your own Ollama server instead of a paid account, for T3 Code to use. Skip this unless you run one.';
// The one line for "Loaded and ready", the window's words for what Ollama calls a warm model.
const LOCAL_MODELS_LOADED_NOTE = 'Loaded and ready means the server has the model in memory, so it answers at once. One that is not loaded still works; its first answer takes longer while it loads.';
// The one line for the fallback, which the command line calls `t3 ollama fallback` (and, for
// one run, --fallback-lane). Which jobs move is core's rule (savedFallbackChoice).
const LOCAL_MODELS_FALLBACK_NOTE = 'When none of your accounts can start a job from switchboard run, Pi runs it here, on this computer, with the model you choose from your Ollama server. Off unless you choose one. Only a job that is nothing but a prompt of several words in quotes moves; every other job stops as before.';

// The last check of the saved server since the page was opened: null, { checking: true }, or
// core's answer (checkOllama).
let localModelsCheck = null;
// What core last said the page holds (localModelsState), kept so a redraw needs no new read.
let localModelsShown = null;
let localModelsEditing = false;
let localModelsTyped = '';
let localModelsFormNote = null;
let localModelsSaving = false;
// The environments ticked under Use in T3 Code, by id; null until the page first draws them.
let localModelsPicked = null;
let localModelsBusy = false;
let localModelsResult = null;
let localModelsProbeSeq = 0;
// The ssh host typed under Use in T3 Code, kept across redraws until an add sends it.
let localModelsHost = '';
// When the window was last shown with this page on screen, so the two signals of one showing
// (the visibility event and the main process's word) read the page once, not twice.
let localModelsShownAt = 0;

/** How long ago something happened, in words. */
function localModelsAge(at, now) {
  if (!at) return 'at a time not known';
  const mins = Math.max(0, Math.round((now - at) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** Why a check of the server failed, from the kind core gave it (core/ollama.js problemKind). */
function localModelsProblemText(problem) {
  const kind = problem && problem.kind;
  if (kind === 'address') return 'That is not an address Switchboard can use. Type one such as http://model-host:11434, with no name or password in it and nothing after the port but /v1.';
  if (kind === 'not-set') return 'No server address is saved yet.';
  if (kind === 'timeout') return 'It did not answer within 6 seconds.';
  if (kind === 'unreachable') return 'Nothing answered at that address. Check that the server is on and that the address is right.';
  if (kind === 'redirect') return 'Something at that address answered by sending Switchboard to another address. Type the Ollama server\'s own address.';
  if (kind === 'plain-http') return 'Something answered, but not over https. Ollama answers over plain http unless it was set up otherwise, so try the address with http:// at the start.';
  if (kind === 'certificate') return 'Something answered over https, but its certificate was not accepted.';
  if (kind === 'failed') return 'The connection to that address did not work.';
  if (kind === 'refused') return `It answered with ${problem.status ? `error ${problem.status}` : 'an error'}, so it is not working as an Ollama server.`;
  // The server was fine; Switchboard's own settings file could not be written.
  if (kind === 'save') return `Both models are on the server, but Switchboard could not save the address to its settings file: ${problem.message || 'no reason given'}`;
  return 'Something answered, but not the way an Ollama server does.';
}

/**
 * The tone core gives one Local models state (core/ollama.js localModelsState `tones`, from
 * core/state-tones.js): the page decides which state applies, never its colour. An answer
 * without tones draws grey rather than a guessed colour.
 */
function localModelsTone(state, name) {
  const tones = state && state.tones;
  return tones && Object.prototype.hasOwnProperty.call(tones, name) ? statusTone(tones[name]) : 'off';
}

/** The server row: what is saved and what the last check found, with its age. */
function localModelsServerView(state, check, now) {
  // if (!state.endpoint) return { tone: 'info', icon: 'i', title: 'No Ollama server set up yet.', text: 'Type the address of your Ollama server. Switchboard checks that both models are on it before it saves the address.' };
  // if (!check || check.checking) return { tone: 'info', icon: '…', title: state.endpoint, text: 'Checking the server…', checking: true };
  // if (check.ok) return { tone: 'ok', icon: '✓', title: state.endpoint, text: `Reachable. Checked ${localModelsAge(check.checkedAt, now)}.` };
  // return { tone: 'warn', icon: '!', title: state.endpoint, text: `${localModelsProblemText(check.problem)} Checked ${localModelsAge(check.checkedAt, now)}.` };
  const tone = (name) => localModelsTone(state, name);
  if (!state.endpoint) return { tone: tone('ollama-server-not-checked'), icon: 'i', title: 'No Ollama server set up yet.', text: 'Type the address of your Ollama server. Switchboard checks that both models are on it before it saves the address.' };
  if (!check || check.checking) return { tone: tone('ollama-server-not-checked'), icon: '…', title: state.endpoint, text: 'Checking the server…', checking: true };
  if (check.ok) return { tone: tone('ollama-server-reachable'), icon: '✓', title: state.endpoint, text: `Reachable. Checked ${localModelsAge(check.checkedAt, now)}.` };
  return { tone: tone('ollama-server-not-working'), icon: '!', title: state.endpoint, text: `${localModelsProblemText(check.problem)} Checked ${localModelsAge(check.checkedAt, now)}.` };
}

/** One model's row, from the state core decided for it (core/ollama.js modelState). */
function localModelsModelView(model, state, check, now) {
  // if (!state.endpoint) return { tone: 'off', icon: '?', label: 'Not checked', text: 'Set up the server first.' };
  // if (!check || check.checking) return { tone: 'info', icon: '…', label: 'Checking…', text: '' };
  // if (!check.ok) return { tone: 'off', icon: '?', label: 'Not known', text: `The server could not be checked ${localModelsAge(check.checkedAt, now)}.` };
  const tone = (name) => localModelsTone(state, name);
  if (!state.endpoint) return { tone: tone('ollama-model-unknown'), icon: '?', label: 'Not checked', text: 'Set up the server first.' };
  if (!check || check.checking) return { tone: tone('ollama-model-unknown'), icon: '…', label: 'Checking…', text: '' };
  if (!check.ok) return { tone: tone('ollama-model-unknown'), icon: '?', label: 'Not known', text: `The server could not be checked ${localModelsAge(check.checkedAt, now)}.` };
  // A reading older than a minute says its age: a loaded model is unloaded by the server
  // after a few idle minutes, so "Loaded and ready" alone would claim more than is known.
  const seen = check.checkedAt && now - check.checkedAt >= 60000 ? `Checked ${localModelsAge(check.checkedAt, now)}.` : '';
  const said = (text) => [text, seen].filter(Boolean).join(' ');
  const s = check.states && check.states[model.id];
  // if (s === 'warm') return { tone: 'ok', icon: '✓', label: 'Loaded and ready', text: said('') };
  // if (s === 'available') return { tone: 'info', icon: 'i', label: 'On the server, not loaded', text: said('It loads when it is first used, so its first answer takes longer.') };
  // if (s === 'missing') return { tone: 'warn', icon: '!', label: 'Not on the server', text: said(`The server needs a model named exactly ${model.model}.`) };
  // if (s === 'unknown') return { tone: 'info', icon: 'i', label: 'On the server', text: said('Whether it is loaded is not known: the server did not say.') };
  // return { tone: 'off', icon: '?', label: 'Not known', text: said('The check said nothing about this model.') };
  if (s === 'warm') return { tone: tone('ollama-model-loaded'), icon: '✓', label: 'Loaded and ready', text: said('') };
  if (s === 'available') return { tone: tone('ollama-model-on-server'), icon: 'i', label: 'On the server, not loaded', text: said('It loads when it is first used, so its first answer takes longer.') };
  if (s === 'missing') return { tone: tone('ollama-model-missing'), icon: '!', label: 'Not on the server', text: said(`The server needs a model named exactly ${model.model}.`) };
  if (s === 'unknown') return { tone: tone('ollama-model-on-server'), icon: 'i', label: 'On the server', text: said('Whether it is loaded is not known: the server did not say.') };
  return { tone: tone('ollama-model-unknown'), icon: '?', label: 'Not known', text: said('The check said nothing about this model.') };
}

/** Whether Add the models to T3 Code can run, and the line that says why not, with the check's age. */
function localModelsAddView(state, check, now) {
  if (!state.endpoint) return { can: false, why: 'Set up the server first.' };
  if (check && check.ok && !check.complete) return { can: false, why: 'Both models have to be on the server first.' };
  if (check && !check.checking && !check.ok) return { can: true, why: `The check from this computer did not succeed (${localModelsAge(check.checkedAt, now)}). An environment that can reach the server still gets the models.` };
  return { can: true, why: null };
}

/** The one step the page fills its button for: save, add, or none. */
function localModelsNextStep(state, check, editing) {
  if (!state.endpoint || editing) return 'save';
  if (check && check.ok && check.complete && state.targets.some((t) => t.suggested)) return 'add';
  return null;
}

/**
 * What Switchboard last did for one T3 Code environment, with its age. With no record of its
 * own, Switchboard does not know: 0.36.11 gave the models out and kept no record, and so does
 * anything done by hand. This computer is read directly as well (core's `here`): its Pi, the
 * reading the fallback section words too, so the two can never disagree, and T3 Code's own
 * settings here. "Both models are here" needs both; Pi's model list is written before T3
 * Code's entry, so Pi ready alone is said as only that. An entry T3 Code's own Update button
 * replaces Pi through (core's `replaceable`) is said as that, with what prevents it, and
 * without saying the models are here: the button may already have been pressed. A last try
 * that failed is said on every row, with its reason, the same record the Last add box was
 * worded from.
 */
function localModelsTargetText(target, now) {
  const h = target.handover;
  const unset = target.setUp ? '' : ' T3 Code here was not set up from Other places, so it may not be installed.';
  const age = h ? localModelsAge(h.at, now) : '';
  const here = target.here;
  if (here && here.reason !== 'not-set') {
    const failed = h && !h.ok ? ` The last try did not finish (${age}): ${h.error || 'no reason given'}` : '';
    if (here.ready) return h && h.ok && h.current ? `Both models added ${age}.` : 'Both models are here, for the saved server address.' + failed;
    if (here.pi) {
      if (here.t3 === 'replaceable') return 'T3 Code here still starts Ollama VM the way an earlier Switchboard set it up, and the Update button that T3 Code has for Ollama VM can replace the Pi that Switchboard installed, after which the models stop working in T3 Code.' + (failed || ' Add the models again to prevent that.');
      const t3 = here.t3 === 'not-found' ? 'no T3 Code settings were found here, so T3 Code may not be installed.' : 'T3 Code here does not list Ollama VM yet.';
      return 'Pi here is set up for the saved server address, but ' + t3 + (failed || (here.t3 === 'not-found' ? '' : ' Add the models again to finish.'));
    }
    if (here.reason === 'older') return 'The models here are for an older server address. Add them again to use the saved one.' + failed;
    return 'The models are not on this computer yet.' + (failed || unset);
  }
  if (!h) return 'Switchboard has no record of adding the models here, so whether they are here is not known.' + unset;
  if (!h.ok) return `The last try did not finish (${age}): ${h.error || 'no reason given'}`;
  if (!h.current) return `Added ${age} for an older server address. Add them again to use the saved one.`;
  return `Both models added ${age}.`;
}

/** One line per environment after Add the models to T3 Code. */
function localModelsResultLines(res, targets) {
  if (!res || !Array.isArray(res.reports)) return [{ ok: false, text: 'Could not add them: ' + ((res && res.error) || 'no answer') }];
  return res.reports.map((r) => {
    const t = targets.find((x) => x.id === r.target);
    const label = t ? t.label : String(r.target);
    // A note Switchboard could not keep (its settings file could not be written) is said
    // apart from the outcome, so a finished install still reads as added.
    const notes = Array.isArray(r.notes) && r.notes.length ? ' ' + r.notes.map(String).join(' ') : '';
    if (r.ok) return { ok: true, text: label + ': added. In a new T3 Code chat, choose Ollama VM, then the model.' + notes };
    return { ok: false, text: label + ': not added. ' + String(r.error || 'No reason given.').replace(/^Ollama: /, '') + notes };
  });
}

/** Why a typed address was not saved, or null when it was. */
function localModelsSaveNote(r) {
  if (!r) return 'Not saved: no answer.';
  if (r.saved) return null;
  if (!r.ok) return 'Not saved. ' + localModelsProblemText(r.problem);
  const missing = (r.lanes || []).filter((l) => !l.available).map((l) => l.model);
  if (missing.length) return `Not saved. The server does not have ${missing.join(' or ')}. Add ${missing.length === 1 ? 'it' : 'them'} on the server, then try again.`;
  return 'Not saved.';
}

/** The address box with Check and save, for a first address or a new one. */
function localModelsForm(state, primary, actions) {
  const wrap = el('div');
  const form = el('div', 'card-form lm-form');
  const input = el('input');
  input.type = 'text';
  input.placeholder = 'http://model-host:11434';
  input.setAttribute('aria-label', 'Ollama server address');
  input.value = localModelsTyped || '';
  input.addEventListener('input', () => { localModelsTyped = input.value; });
  const go = cardButton(localModelsSaving ? 'Checking…' : 'Check and save', () => actions.save(input, go), { primary, disabled: localModelsSaving });
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !localModelsSaving) actions.save(input, go); });
  form.appendChild(input);
  form.appendChild(go);
  if (state.endpoint) form.appendChild(cardButton('Cancel', actions.cancel));
  wrap.appendChild(form);
  if (localModelsFormNote) wrap.appendChild(el('p', 'lm-form-note', esc(localModelsFormNote)));
  return wrap;
}

function localModelsServerSection(state, check, now, actions) {
  const wrap = el('div');
  wrap.appendChild(el('div', 'grouphead', 'Ollama server'));
  const view = localModelsServerView(state, check, now);
  // const row = el('div', 'hc lm-server ' + view.tone);
  // row.appendChild(el('div', 'hi', esc(view.icon)));
  const row = el('div', 'hc lm-server lm-check' + (view.tone === 'off' ? ' off' : ''));
  row.appendChild(el('div', 'hi ' + view.tone, esc(view.icon)));
  row.appendChild(el('div', 'hm', `<b>${esc(view.title)}</b><span>${esc(view.text)}</span>`));
  if (state.endpoint && !localModelsEditing) {
    const buttons = el('div', 'lm-actions');
    buttons.appendChild(cardButton(view.checking ? 'Checking…' : 'Check', actions.check, { disabled: Boolean(view.checking) }));
    buttons.appendChild(cardButton('Change address', actions.edit));
    row.appendChild(buttons);
  }
  wrap.appendChild(row);
  if (!state.endpoint || localModelsEditing) wrap.appendChild(localModelsForm(state, localModelsNextStep(state, check, localModelsEditing) === 'save', actions));
  wrap.appendChild(el('p', 'panelnote', 'The server sees every prompt and answer sent to it, so use one you trust, and an http address only on a network you trust.'));
  return wrap;
}

function localModelsModelsSection(state, check, now) {
  const wrap = el('div');
  wrap.appendChild(el('div', 'grouphead', 'Models'));
  wrap.appendChild(noteFold(esc(LOCAL_MODELS_LOADED_NOTE), { cls: 'panelnote lead' }));
  for (const m of state.models) {
    const v = localModelsModelView(m, state, check, now);
    // const row = el('div', 'hc lm-model ' + v.tone);
    const row = el('div', 'hc lm-model lm-check' + (v.tone === 'off' ? ' off' : ''));
    row.dataset.model = m.id;
    // row.appendChild(el('div', 'hi', esc(v.icon)));
    row.appendChild(el('div', 'hi ' + v.tone, esc(v.icon)));
    row.appendChild(el('div', 'hm', `${esc(m.name)} <small class="lm-tag">${esc(m.model)}</small><span>${esc(v.label)}${v.text ? '. ' + esc(v.text) : ''}</span>`));
    wrap.appendChild(row);
  }
  return wrap;
}

/** The environments Add the models to T3 Code sends: the ticked ones and a typed ssh host. */
function localModelsChosen(state, picked, host) {
  const ids = state.targets.filter((t) => picked.has(t.id)).map((t) => t.id);
  // The command line's own form (ssh:worker01) is taken as well as the bare host.
  const typed = String(host || '').trim().replace(/^ssh:/i, '');
  if (typed && !ids.includes('ssh:' + typed)) ids.push('ssh:' + typed);
  return ids;
}

function localModelsT3Section(state, check, now, actions) {
  const wrap = el('div');
  wrap.appendChild(el('div', 'grouphead', 'Use in T3 Code'));
  if (!state.targets.length) {
    wrap.appendChild(emptyState('No T3 Code environment found. T3 Code environments are set up on Other places, under Connect T3 Code. Each one set up there is listed here.', cardButton('Open Other places', () => openTab('gateway'))));
  } else {
    wrap.appendChild(el('p', 'panelnote lead', 'Each T3 Code environment you tick gets both models. In a new T3 Code chat, choose Ollama VM, then the model.'));
  }
  if (!localModelsPicked) localModelsPicked = new Set(state.targets.filter((t) => t.suggested).map((t) => t.id));
  const add = localModelsAddView(state, check, now);
  const usable = add.can && !localModelsBusy;
  const box = el('div', 'lm-box');
  const foot = el('div', 'lm-foot');
  const label = localModelsBusy ? 'Adding… (this can take a few minutes)' : 'Add the models to T3 Code';
  const button = el('button', 'btn' + (localModelsNextStep(state, check, localModelsEditing) === 'add' ? ' primary' : ''), esc(label));
  button.type = 'button';
  const hint = el('span');
  const chosen = () => localModelsChosen(state, localModelsPicked, localModelsHost);
  const sync = () => {
    button.disabled = !usable || chosen().length === 0;
    hint.textContent = add.why || (localModelsBusy || chosen().length ? '' : 'Tick at least one environment, or type another computer.');
  };
  for (const t of state.targets) {
    const opt = el('label', 'opt' + (usable ? '' : ' off'));
    const line = el('div', 'lm-target');
    const tick = el('input');
    tick.type = 'checkbox';
    tick.value = t.id;
    tick.checked = localModelsPicked.has(t.id);
    tick.disabled = !usable;
    tick.addEventListener('change', () => {
      if (tick.checked) localModelsPicked.add(t.id);
      else localModelsPicked.delete(t.id);
      sync();
    });
    opt.appendChild(tick);
    const text = el('span', 'opt-text');
    text.appendChild(el('b', null, esc(t.label)));
    // A try that did not finish needs the person until a later add finishes or Clear or
    // Remove drops it, so it is marked in core's amber, which the status answer counts
    // (core/ollama.js localModelsNeeds); the words after it say when and why.
    if (t.handover && !t.handover.ok) text.appendChild(statusMark(localModelsTone(state, 'ollama-handover-failed'), 'Last add did not finish'));
    text.appendChild(el('span', null, esc(localModelsTargetText(t, now))));
    opt.appendChild(text);
    line.appendChild(opt);
    // Remove: listed only because of Switchboard's own record (a host typed here, or given the
    // models from the command line). Clear: any other row whose last try failed. Both drop only
    // that record (core's dropRecord says which applies). Outside the label, so pressing one
    // never ticks the row.
    if (t.dropRecord === 'remove') line.appendChild(cardButton('Remove', () => actions.drop(t, 'remove'), { disabled: localModelsBusy }));
    if (t.dropRecord === 'clear') line.appendChild(cardButton('Clear', () => actions.drop(t, 'clear'), { disabled: localModelsBusy }));
    box.appendChild(line);
  }
  // A computer that already runs T3 Code gets the models without being set up for lending,
  // as `switchboard t3 setup ssh:<host> --ollama-only` does.
  const host = el('div', 'card-form lm-host' + (usable ? '' : ' off'));
  // host.appendChild(el('span', 'lm-host-label', 'Another computer (ssh)'));
  const hostInput = el('input');
  hostInput.type = 'text';
  // hostInput.placeholder = 'ssh host or alias (e.g. worker01 or me@10.0.0.5)';
  // The label above the box says what it takes, as on Other places; the box holds a short example.
  hostInput.placeholder = 'For example worker01';
  hostInput.setAttribute('aria-label', 'Another computer, by its ssh host or alias');
  hostInput.value = localModelsHost || '';
  hostInput.disabled = !usable;
  hostInput.addEventListener('input', () => { localModelsHost = hostInput.value; sync(); });
  // host.appendChild(hostInput);
  host.appendChild(fieldBox('Another computer (ssh host or alias)', hostInput, { flex: '1 1 200px' }));
  box.appendChild(host);
  box.appendChild(el('p', 'lm-host-note', 'A computer typed here gets only the models; account lending there is left alone. T3 Code has to be on it already, and ssh has to sign in with a key.'));
  button.addEventListener('click', () => { if (!button.disabled) actions.add(chosen(), button); });
  sync();
  wrap.appendChild(box);
  foot.appendChild(button);
  foot.appendChild(hint);
  wrap.appendChild(foot);
  if (localModelsResult) {
    const done = el('div', 'mcp-added');
    const head = el('div', 'mcp-added-head');
    head.appendChild(el('b', null, 'Last add'));
    head.appendChild(cardButton('Dismiss', () => { localModelsResult = null; localModelsRedraw(); }));
    done.appendChild(head);
    for (const line of localModelsResultLines(localModelsResult, state.targets)) {
      const row = el('div', 'mcp-added-line ' + (line.ok ? 'ok' : 'bad'));
      row.appendChild(el('div', 'hi', line.ok ? '✓' : '!'));
      row.appendChild(el('div', null, esc(line.text)));
      done.appendChild(row);
    }
    wrap.appendChild(done);
  }
  return wrap;
}

/**
 * Why no model can be chosen for the fallback here, or null when one can. The fallback runs
 * Pi on this computer, so core says whether this computer has it (fallbackAvailability).
 */
function localModelsFallbackWhy(state) {
  const can = state.fallbackAvailable || { can: false, reason: 'not-set' };
  if (can.can) return null;
  const chosen = state.fallback ? (state.models.find((m) => m.id === state.fallback) || { name: state.fallback }).name : null;
  const lead = chosen ? `${chosen} is chosen, but cannot run on this computer now: ` : 'Not available yet: ';
  if (can.reason === 'not-set') return lead + 'set up the server first.';
  const fix = 'Tick This computer under Use in T3 Code and press Add the models to T3 Code (switchboard t3 setup local --ollama-only). That needs T3 Code on this computer.';
  if (can.reason === 'older') return lead + 'this computer has the models for another server address. ' + fix;
  return lead + 'the fallback runs Pi on this computer, and this computer does not have the models. ' + fix;
}

function localModelsFallbackSection(state, actions) {
  const wrap = el('div');
  wrap.appendChild(el('div', 'grouphead', 'When no account can take a job'));
  // The fallback's one line, in plain sight as the words reference promises: never folded.
  // wrap.appendChild(noteFold(esc(LOCAL_MODELS_FALLBACK_NOTE), { cls: 'panelnote lead' }));
  // wrap.appendChild(el('p', 'panelnote lead', esc(LOCAL_MODELS_FALLBACK_NOTE)));
  wrap.appendChild(el('p', 'panelnote lead', commandHtml(LOCAL_MODELS_FALLBACK_NOTE)));
  const why = localModelsFallbackWhy(state);
  const group = el('div', 'lm-box');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'When no account can take a job');
  const choices = [
    { id: 'off', label: 'Off', line: 'The job stops and says that no account could take it.' },
    ...state.models.map((m) => ({ id: m.id, label: m.name, line: `Pi runs the job here, on this computer, with ${m.model} from your Ollama server.` })),
  ];
  for (const c of choices) {
    // Off can always be chosen, also to switch off a model that can no longer run here.
    const off = c.id !== 'off' && Boolean(why);
    const opt = el('label', 'opt' + (off ? ' off' : ''));
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'lm-fallback';
    radio.value = c.id;
    radio.checked = (state.fallback || 'off') === c.id;
    radio.disabled = off;
    radio.addEventListener('change', () => (radio.checked ? actions.fallback(c.id) : null));
    opt.appendChild(radio);
    const text = el('span', 'opt-text');
    text.appendChild(el('b', null, esc(c.label)));
    text.appendChild(el('span', null, esc(c.line)));
    opt.appendChild(text);
    group.appendChild(opt);
  }
  wrap.appendChild(group);
  // if (why) wrap.appendChild(el('p', 'lm-fallback-why', esc(why)));
  // A chosen model that cannot run leaves jobs stopping that the person meant to move, so it is
  // marked in core's amber, which the status answer counts (core/ollama.js localModelsNeeds).
  // With none chosen the line is only a note on what a choice needs, and stays grey.
  if (why) {
    const line = el('p', 'lm-fallback-why');
    if (state.fallback) line.appendChild(statusMark(localModelsTone(state, 'ollama-fallback-cannot-run'), 'Cannot run here now'));
    // line.appendChild(el('span', null, esc(why)));
    line.appendChild(el('span', null, commandHtml(why)));
    wrap.appendChild(line);
  }
  return wrap;
}

/** Draw the page from what core said, with no read and no check of its own. */
function drawLocalModels(realPanel, state) {
  const now = Date.now();
  // const focused = typeof document !== 'undefined' ? document.activeElement : null;
  // const typingIn = ['.lm-form input', '.lm-host input'].find((sel) => { const n = realPanel.querySelector(sel); return Boolean(n) && n === focused; });
  // Every drawing (a check that lands, the minute's redraw) keeps the keyboard's place: the
  // same control in the new drawing gets the focus back, without scrolling, as on Accounts.
  const putFocusBack = keepFocus(realPanel);
  const panel = el('div');
  panel.appendChild(tabSubtabs('providers', 'local-models'));
  // panel.appendChild(el('p', 'panelnote lead', esc(LOCAL_MODELS_NOTE)));
  const actions = {
    check: () => localModelsAsk(),
    edit: () => { localModelsEditing = true; localModelsTyped = state.endpoint || ''; localModelsFormNote = null; localModelsRedraw(); },
    cancel: () => { localModelsEditing = false; localModelsFormNote = null; localModelsRedraw(); },
    save: (input, button) => localModelsSave(input, button),
    add: (ids, button) => localModelsAdd(state, ids, button),
    fallback: (choice) => localModelsChooseFallback(choice),
    drop: (target, how) => localModelsDrop(target, how),
  };
  panel.appendChild(localModelsServerSection(state, localModelsCheck, now, actions));
  // What the page is for, under the server section rather than above it (noteUnderContent):
  // the first section it explains, and still on the first screen, where its "Skip this"
  // can still save the reader the rest of the page.
  panel.appendChild(noteUnderContent(esc(LOCAL_MODELS_NOTE)));
  panel.appendChild(localModelsModelsSection(state, localModelsCheck, now));
  panel.appendChild(localModelsT3Section(state, localModelsCheck, now, actions));
  panel.appendChild(localModelsFallbackSection(state, actions));
  // panel.appendChild(noteFold('On the command line, switchboard t3 ollama checks or changes the server, switchboard t3 ollama fallback chooses the model for a job no account can take, and switchboard t3 setup --ollama-only adds the models to T3 Code.', { title: 'On the command line' }));
  panel.appendChild(noteFold(commandHtml('On the command line, switchboard t3 ollama checks or changes the server, switchboard t3 ollama fallback chooses the model for a job no account can take, and switchboard t3 setup --ollama-only adds the models to T3 Code.'), { title: 'On the command line' }));
  realPanel.replaceChildren(...panel.childNodes);
  putFocusBack();
  // // A check that lands while an address or a host is being typed keeps the typing where it was.
  // if (typingIn) {
  //   const input = realPanel.querySelector(typingIn);
  //   if (input) input.focus();
  // }
}

/** Draw again from what is already known, if the page is the one on show. */
function localModelsRedraw() {
  const panel = $('#tab-local-models');
  if (panel && panel.classList.contains('on') && localModelsShown) drawLocalModels(panel, localModelsShown);
}

/** Ask the server once; a later ask makes an earlier answer that lands after it count for nothing. */
async function localModelsAsk() {
  const mine = ++localModelsProbeSeq;
  localModelsCheck = { checking: true };
  localModelsRedraw();
  let r;
  try {
    r = await sb.localModelsCheck(null);
  } catch (e) {
    r = { ok: false, problem: { kind: 'unexpected', message: String(e.message || e) }, checkedAt: Date.now() };
  }
  if (mine !== localModelsProbeSeq) return;
  localModelsCheck = r;
  localModelsRedraw();
}

async function localModelsSave(input, button) {
  const typed = String(input.value || '').trim();
  if (localModelsSaving) return;
  if (!typed) {
    localModelsFormNote = 'Type the server address first.';
    localModelsRedraw();
    return;
  }
  localModelsSaving = true;
  localModelsTyped = typed;
  button.disabled = true;
  button.textContent = 'Checking…';
  let r;
  try {
    r = await sb.localModelsCheck(typed);
  } catch (e) {
    r = { ok: false, problem: { kind: 'unexpected', message: String(e.message || e) } };
  }
  localModelsSaving = false;
  localModelsFormNote = localModelsSaveNote(r);
  if (r && r.saved) {
    // The answer is the check of the address now saved, so it stands as the page's check.
    localModelsProbeSeq += 1;
    localModelsCheck = r;
    localModelsEditing = false;
    localModelsTyped = '';
    localModelsPicked = null;
    await renderLocalModels(false);
    // A new address can leave a chosen fallback unable to run here (core decides; the fallback
    // section says why), as `switchboard t3 ollama <url>` says it.
    const blocked = localModelsShown && localModelsShown.fallback && localModelsShown.fallbackAvailable && !localModelsShown.fallbackAvailable.can;
    // toast(blocked ? 'Saved. Both models are on the server. The chosen fallback cannot run on this computer until it has the models for this address.' : 'Saved. Both models are on the server.');
    // A fallback that can no longer run is a next step for the person, so it stays until Dismiss.
    if (blocked) actionNote('Saved. Both models are on the server. The chosen fallback cannot run on this computer until it has the models for this address.');
    else toast('Saved. Both models are on the server.', 'ok');
    return;
  }
  localModelsRedraw();
}

async function localModelsAdd(state, ids, button) {
  if (localModelsBusy || !ids.length) return;
  localModelsBusy = true;
  button.disabled = true;
  button.textContent = 'Adding… (this can take a few minutes)';
  let res;
  try {
    res = await sb.localModelsHandOver(ids);
  } catch (e) {
    res = { ok: false, error: String(e.message || e) };
  }
  localModelsBusy = false;
  // Kept as core answered it and worded at each draw from the list then drawn, so a computer
  // typed by its ssh host is named as its new row names it, not by its id.
  localModelsResult = res || { ok: false, error: null };
  localModelsPicked = null;
  localModelsHost = '';
  // toast(res && res.ok ? 'Both models added to T3 Code.' : 'Not every environment got the models. The page says why.');
  // What did not finish stays on the page, in Last add and on each row that failed, so the
  // toast only points there.
  if (res && res.ok) toast('Both models added to T3 Code.', 'ok');
  else toast('Not every environment got the models. The page says why.', 'bad');
  await renderLocalModels(false);
}

/**
 * Remove (a row listed only because of Switchboard's record) or Clear (a row whose last try
 * failed): core drops that record and nothing else, after reading the settings again, so a row
 * set up on Other places since this page was drawn stays as it is. Not during an add, which
 * writes the same records. A record already gone (pressed twice) just draws the page again.
 */
async function localModelsDrop(target, how) {
  if (localModelsBusy) return;
  let r;
  try {
    r = await sb.localModelsDrop(target.id, how);
  } catch (e) {
    r = { ok: false, error: String(e.message || e) };
  }
  if (r && r.ok) {
    if (localModelsPicked && how === 'remove') localModelsPicked.delete(target.id);
    if (r.dropped && how === 'remove') toast(`Removed ${target.label} from this list. Only Switchboard's own record of adding the models there was dropped; T3 Code, account lending and that computer were not changed.`, 'ok');
    if (r.dropped && how === 'clear') toast(`Cleared the failed try on ${target.label}. Only Switchboard's own record of that try was dropped; T3 Code, account lending and that computer were not changed.`, 'ok');
  } else {
    // toast((how === 'clear' ? 'Not cleared: ' : 'Not removed: ') + ((r && r.error) || 'no answer'));
    if (how === 'clear') toast('Not cleared: ' + ((r && r.error) || 'no answer'), 'bad');
    else toast('Not removed: ' + ((r && r.error) || 'no answer'), 'bad');
  }
  await renderLocalModels(false);
}

async function localModelsChooseFallback(choice) {
  let r;
  try {
    r = await sb.localModelsFallback(choice);
  } catch (e) {
    r = { ok: false, error: String(e.message || e) };
  }
  const name = r && r.fallback ? ((localModelsShown && localModelsShown.models.find((m) => m.id === r.fallback)) || { name: r.fallback }).name : null;
  if (r && r.ok) toast(name ? `Saved. A job no account can take now goes to ${name}.` : 'Saved. A job no account can take now stops.', 'ok');
  // A refusal core marked (this computer cannot run that model; windowFailure answers it with
  // its `command` field) is a next step, so it stays until Dismiss (failureNote).
  else if (r && Object.prototype.hasOwnProperty.call(r, 'command')) failureNote(r);
  else toast('Not saved: ' + ((r && r.error) || 'no answer'), 'bad');
  await renderLocalModels(false);
  // The redraw replaces the choices, so the one in use gets the focus back: someone moving
  // through them with the arrow keys can carry on from there.
  const panel = $('#tab-local-models');
  const held = panel ? Array.from(panel.querySelectorAll('input')).find((n) => n.type === 'radio' && n.checked) : null;
  if (held && typeof held.focus === 'function') held.focus({ preventScroll: true });
}

/**
 * The Local models page. Opened (`probe`, the default): the ticks and the last add start
 * over and the server is asked once. Drawn again after a change (`probe` false): core's state
 * is read again and the last check stands.
 */
async function renderLocalModels(probe = true) {
  const seq = beginRender('local-models');
  const realPanel = $('#tab-local-models');
  if (probe) {
    localModelsCheck = null;
    localModelsPicked = null;
    localModelsResult = null;
    localModelsEditing = false;
    localModelsFormNote = null;
  }
  let state;
  try {
    state = await sb.localModels();
  } catch (e) {
    if (isCurrentRender('local-models', seq)) realPanel.innerHTML = `<div class="empty">Could not read the Local models settings: ${esc(e.message || e)}</div>`;
    return;
  }
  if (!isCurrentRender('local-models', seq)) return;
  localModelsShown = state;
  drawLocalModels(realPanel, state);
  if (probe && state.endpoint) await localModelsAsk();
}

/**
 * The window was shown again. With Local models on screen, what it showed may be hours old
 * (a loaded model is unloaded after a few idle minutes), so it reads again and asks the server
 * once, as opening the page does, keeping the ticks, the last add and any typing. A showing
 * sends two signals, so one within a few seconds of the last counts once. Nothing here runs
 * on a timer.
 */
async function localModelsWindowShown(now = Date.now()) {
  const panel = $('#tab-local-models');
  if (!panel || !panel.classList.contains('on')) return;
  if (now - localModelsShownAt < 3000) return;
  localModelsShownAt = now;
  await renderLocalModels(false);
  if (localModelsShown && localModelsShown.endpoint && !localModelsSaving) await localModelsAsk();
}

/**
 * Once a minute: with Local models on screen in a shown window, draw it again from what is
 * already known, so every age ("Checked 4 min ago", "added 2 hours ago") stays true on a page
 * left open. Nothing is read and the server is not asked. It never waits on the keyboard: a
 * focused control would hold the ages back for as long as it kept the focus, so the drawing
 * gives the focus back to the same control instead (keepFocus). Answers whether it drew.
 */
function localModelsMinuteTick() {
  const panel = $('#tab-local-models');
  if (!panel || !panel.classList.contains('on') || !localModelsShown || document.hidden) return false;
  // const focused = document.activeElement;
  // const held = focused && typeof focused.closest === 'function' && focused.closest('#tab-local-models');
  // if (held && focused.type !== 'text') return false;
  localModelsRedraw();
  return true;
}
