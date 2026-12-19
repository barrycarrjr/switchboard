import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HTML, loadPage, makeNode, textOf, buttonNamed, buttonsOf, all } from '../test-support/fake-page.js';
import path from 'node:path';
import { localModelsState, rememberOllamaHandover, checkOllama, dropOllamaHandover, mergePi, setOllamaFallback, piStartFile } from '../core/ollama.js';
import { isMarked, windowFailure } from '../core/command-text.js';
import { writeJsonAtomic } from '../core/paths.js';
import { tempDir } from '../test-support/tempdir.js';
import fs from 'node:fs';
import http from 'node:http';
import { localPiState } from '../core/ollama.js';
import { handOverModels, resolveTargets } from '../core/t3env-run.js';
import { loadSettings, saveSettings } from '../core/settings.js';

/**
 * Tools, Local models: the Ollama server, its two Qwen models, giving them to T3 Code and the
 * fallback. The page lives in the single-file UI, so its own functions are lifted out of
 * index.html and run on a small fake page. Every answer the fake bridge gives is made by
 * core itself (localModelsState, and checkOllama against a fake server), so the page is
 * tested on records shaped exactly like the real ones.
 */
const ORIGIN = 'http://model-host:11434';
const M14 = 'qwen2.5-coder:14b-t3';
const M7 = 'qwen2.5-coder:7b-t3';

const PAGE = ['renderSeqs', 'beginRender', 'isCurrentRender', 'cardButton', 'LOCAL_MODELS_NOTE', 'LOCAL_MODELS_LOADED_NOTE',
  'LOCAL_MODELS_FALLBACK_NOTE', 'localModelsAge', 'localModelsProblemText', 'localModelsServerView', 'localModelsModelView',
  'localModelsAddView', 'localModelsNextStep', 'localModelsTargetText', 'localModelsResultLines', 'localModelsSaveNote',
  'localModelsForm', 'localModelsServerSection', 'localModelsModelsSection', 'localModelsT3Section', 'localModelsFallbackSection',
  'drawLocalModels', 'localModelsRedraw', 'localModelsAsk', 'localModelsSave', 'localModelsAdd', 'localModelsChooseFallback',
  'renderLocalModels', 'localModelsChosen', 'localModelsFallbackWhy', 'localModelsWindowShown', 'localModelsDrop', 'localModelsMinuteTick', 'keepFocus',
  'STATUS_TONES', 'statusTone', 'statusMark', 'fieldBox', 'localModelsTone', 'failureNote'];
const LETS = {
  localModelsCheck: null, localModelsShown: null, localModelsEditing: false, localModelsTyped: '', localModelsFormNote: null,
  localModelsSaving: false, localModelsPicked: null, localModelsBusy: false, localModelsResult: null, localModelsProbeSeq: 0,
  localModelsHost: '', localModelsShownAt: 0,
};

/** A home folder whose own Pi was set up for this address (null: none), so core can say whether a fallback can run here. */
function piHome(address) {
  const home = tempDir('sb-ollama-');
  if (address) writeJsonAtomic(path.join(home, '.local/share/switchboard/pi-ollama/agent/models.json'), { providers: { 'ollama-vm': { baseUrl: address + '/v1' } } });
  return home;
}

/** core's check of a fake server with these models, these of them loaded. */
async function coreCheck({ tags = [M7, M14], ps = null, at = Date.now(), fail = null } = {}) {
  const request = async (url) => {
    if (fail) throw fail;
    if (url.endsWith('/api/tags')) return { ok: true, status: 200, json: async () => ({ models: tags.map((name) => ({ name })) }) };
    if (!ps) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ models: ps.map((name) => ({ name })) }) };
  };
  return checkOllama(null, { load: () => ({ ollamaEndpoint: ORIGIN }), save: () => {}, request, now: () => at });
}

const ENVS = {
  'wsl:Ubuntu': { id: 'wsl:Ubuntu', kind: 'wsl', name: 'Ubuntu' },
  'ssh:worker': { id: 'ssh:worker', kind: 'ssh', name: 'worker' },
};

/** Both environments set up, with Switchboard's record that each still lacks the models for ORIGIN. */
function needingModels(extra = {}) {
  let settings = { ollamaEndpoint: ORIGIN, t3Environments: ENVS, ...extra };
  settings = rememberOllamaHandover(settings, 'wsl:Ubuntu', { ok: false, error: 'Pi could not list both models.', origin: ORIGIN }, Date.now() - 3600000);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: true, origin: 'http://old-host:11434' }, Date.now() - 7200000);
  return settings;
}

/**
 * The page on a fake panel. `settings` is what core reads; `check` is what sb.localModelsCheck
 * answers (a function of the address, or a value). Every bridge call is recorded.
 */
function page({ settings = {}, distros = [], local = false, check = null, handOver = null, fallback = null, pi = null, home: given = null, sb = {} } = {}) {
  const home = given || piHome(pi);
  const calls = { state: 0, checks: [], fallback: [], handOver: [], toasts: [], tabs: [], drop: [], notes: [] };
  const panel = makeNode('div');
  panel.id = 'tab-local-models';
  panel.className = 'panel on';
  let held = { ...settings };
  const globals = {
    sb: {
      localModels: async () => { calls.state += 1; return localModelsState({ settings: held, distros, local, home }); },
      localModelsCheck: async (address) => { calls.checks.push(address); return typeof check === 'function' ? check(address) : check; },
      localModelsFallback: async (choice) => {
        calls.fallback.push(choice);
        if (fallback) return fallback(choice);
        held = { ...held, ollamaFallback: choice === 'off' ? null : choice };
        return { ok: true, fallback: choice === 'off' ? null : choice };
      },
      localModelsHandOver: async (ids) => { calls.handOver.push(ids); return handOver ? handOver(ids) : { ok: true, reports: ids.map((id) => ({ target: id, ok: true, steps: [] })) }; },
      // Core's own Remove and Clear, on the settings this page holds, read again at the press.
      localModelsDrop: async (id, how) => {
        calls.drop.push([id, how]);
        return dropOllamaHandover(id, how, { distros, local, home, load: () => ({ ...held }), save: (next) => { held = { ...next }; } });
      },
      ...sb,
    },
    tabSubtabs: () => makeNode('nav'),
    toast: (m) => calls.toasts.push(m),
    actionNote: (text, opts) => calls.notes.push([text, opts ?? {}]),
    openTab: (name) => calls.tabs.push(name),
  };
  const p = loadPage(PAGE, ['renderLocalModels', 'drawLocalModels', 'localModelsAge', 'localModelsTargetText', 'localModelsResultLines', 'localModelsWindowShown', 'localModelsProblemText', 'localModelsFallbackWhy', 'localModelsMinuteTick'], { globals, lets: LETS, roots: [panel] });
  return { ...p, panel, calls, setSettings: (s) => { held = { ...held, ...s }; }, held: () => held };
}

const filled = (node) => buttonsOf(node).filter((b) => String(b.className).split(' ').includes('primary'));
const rowOf = (panel, id) => panel.querySelectorAll('.lm-model').find((r) => r.dataset.model === id);
const ticks = (panel) => all(panel).filter((n) => n.tag === 'input' && n.type === 'checkbox');
const radios = (panel) => all(panel).filter((n) => n.tag === 'input' && n.type === 'radio');
const hostInput = (panel) => all(panel).find((n) => n.tag === 'input' && n.attrs['aria-label'] === 'Another computer, by its ssh host or alias') ?? null;

test('with no server set up, the page says what it is for, offers the address box with the one filled button, and asks the server nothing', async () => {
  const { renderLocalModels, panel, calls } = page({ settings: { t3Environments: ENVS } });
  await renderLocalModels();
  const words = textOf(panel);
  assert.ok(words.includes('Qwen coding models that run on your own Ollama server instead of a paid account, for T3 Code to use. Skip this unless you run one.'));
  assert.ok(words.includes('No Ollama server set up yet.'));
  assert.deepEqual(calls.checks, [], 'nothing to check, so the network is not asked');
  assert.deepEqual(filled(panel).map((b) => b.innerHTML), ['Check and save'], 'the next step, and the only filled button');
  assert.equal(buttonNamed(panel, 'Cancel'), null, 'there is no address to go back to');
  for (const id of ['qwen-14b', 'qwen-7b']) assert.ok(textOf(rowOf(panel, id)).includes('Not checked. Set up the server first.'));
  assert.deepEqual(radios(panel).map((r) => [r.value, r.disabled]), [['off', false], ['qwen-14b', true], ['qwen-7b', true]], 'no model can be chosen yet');
  assert.equal(radios(panel).find((r) => r.checked).value, 'off', 'and it is off');
  assert.ok(words.includes('Not available yet: set up the server first.'));
  assert.equal(buttonNamed(panel, 'Add the models to T3 Code').disabled, true);
  assert.ok(ticks(panel).every((t) => !t.checked && t.disabled));
  assert.equal(hostInput(panel).disabled, true, 'nor can a computer be typed while Add cannot run');
  assert.ok(words.includes('Set up the server first.'));
});

test('opened with a server saved, it asks once, says it is checking, then shows each model loaded and ready and fills the Add button', async () => {
  let answer;
  const pending = new Promise((resolve) => { answer = resolve; });
  const { renderLocalModels, panel, calls } = page({ settings: needingModels(), check: () => pending });
  const opening = renderLocalModels();
  await new Promise((r) => setImmediate(r));
  assert.ok(textOf(panel).includes('Checking the server…'), 'while the check runs nothing is claimed');
  assert.equal(buttonNamed(panel, 'Checking…').disabled, true, 'and Check cannot be pressed twice');
  answer(await coreCheck({ ps: [M7, M14] }));
  await opening;
  assert.deepEqual(calls.checks, [null], 'one check, of the saved address');
  assert.ok(textOf(panel).includes(`<b>${ORIGIN}</b><span>Reachable. Checked just now.</span>`));
  for (const id of ['qwen-14b', 'qwen-7b']) assert.ok(textOf(rowOf(panel, id)).includes('<span>Loaded and ready</span>'), id);
  assert.ok(textOf(panel).includes('Loaded and ready means the server has the model in memory, so it answers at once.'), 'and says what that means');
  assert.deepEqual(filled(panel).map((b) => b.innerHTML), ['Add the models to T3 Code'], 'the next step is giving them to T3 Code');
  assert.deepEqual(ticks(panel).filter((t) => t.checked).map((t) => t.value), ['ssh:worker'], 'the one the record says was given them for an older address is ticked; a failed try is never ticked for the person');
});

test('a model missing from the server says what the server needs, and adding waits for it with the reason', async () => {
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: ENVS }, check: await coreCheck({ tags: [M14], ps: [M14] }) });
  await renderLocalModels();
  assert.ok(textOf(rowOf(panel, 'qwen-14b')).includes('Loaded and ready'));
  const seven = rowOf(panel, 'qwen-7b');
  // assert.ok(seven.className.includes('warn'));
  // The answer of a check just made: amber on the row's mark, never on the row (not counted).
  assert.equal(seven.querySelector('.hi').className, 'hi warn');
  assert.doesNotMatch(seven.className, /\bwarn\b/);
  assert.ok(textOf(seven).includes(`Not on the server. The server needs a model named exactly ${M7}.`));
  assert.equal(buttonNamed(panel, 'Add the models to T3 Code').disabled, true);
  assert.ok(textOf(panel).includes('Both models have to be on the server first.'));
  assert.equal(hostInput(panel).disabled, true, 'the ssh box waits too');
  assert.deepEqual(filled(panel), [], 'no filled button: there is no next step here');
});

test('a server that cannot be reached is said with why and when, and each model reads Not known, never a clean value', async () => {
  const at = Date.now() - 3 * 60000;
  const down = { ok: false, typed: false, origin: ORIGIN, lanes: [], states: {}, complete: false, saved: false, checkedAt: at, problem: { kind: 'unreachable', message: 'fetch failed', status: null } };
  const { renderLocalModels, panel } = page({ settings: needingModels(), check: down });
  await renderLocalModels();
  // assert.ok(panel.querySelector('.lm-server').className.includes('warn'));
  assert.equal(panel.querySelector('.lm-server .hi').className, 'hi warn');
  assert.equal(panel.querySelector('.lm-server').className, 'hc lm-server lm-check');
  assert.ok(textOf(panel).includes('Nothing answered at that address. Check that the server is on and that the address is right. Checked 3 min ago.'));
  for (const id of ['qwen-14b', 'qwen-7b']) {
    assert.ok(textOf(rowOf(panel, id)).includes('Not known. The server could not be checked 3 min ago.'), id);
    assert.doesNotMatch(textOf(rowOf(panel, id)), /Loaded and ready|Not on the server/);
  }
  assert.equal(buttonNamed(panel, 'Add the models to T3 Code').disabled, false, 'an environment may reach a server this computer cannot');
  assert.ok(textOf(panel).includes('The check from this computer did not succeed (3 min ago). An environment that can reach the server still gets the models.'), 'with the check\'s own age');
  assert.deepEqual(filled(panel), []);
});

test('with the fallback on, its model is chosen, and choosing another saves it through core and draws again without asking the server', async () => {
  const { renderLocalModels, panel, calls } = page({ settings: { ollamaEndpoint: ORIGIN, ollamaFallback: 'qwen-7b' }, check: await coreCheck(), pi: ORIGIN });
  await renderLocalModels();
  assert.deepEqual(radios(panel).map((r) => [r.value, r.checked, r.disabled]), [['off', false, false], ['qwen-14b', false, false], ['qwen-7b', true, false]]);
  assert.deepEqual(panel.querySelector('.lm-box[role="radiogroup"]').querySelectorAll('b').map((b) => b.innerHTML), ['Off', 'Qwen2.5-Coder 14B', 'Qwen2.5-Coder 7B'], 'named as core names the models');
  const fourteen = radios(panel).find((r) => r.value === 'qwen-14b');
  fourteen.checked = true;
  for (const fn of fourteen.handlers.change) await fn();
  assert.deepEqual(calls.fallback, ['qwen-14b']);
  assert.deepEqual(calls.toasts, ['Saved. A job no account can take now goes to Qwen2.5-Coder 14B.']);
  assert.equal(radios(panel).find((r) => r.checked).value, 'qwen-14b', 'drawn again from core\'s state');
  assert.equal(radios(panel).find((r) => r.checked).focused, true, 'and the choice in use has the focus back, for the arrow keys');
  assert.equal(calls.checks.length, 1, 'only the opening asked the server');
  assert.equal(calls.state, 2);
});

test('a refused fallback says why and keeps what core holds', async () => {
  const { renderLocalModels, panel, calls } = page({ settings: { ollamaEndpoint: ORIGIN }, check: await coreCheck(), pi: ORIGIN, fallback: () => ({ ok: false, error: 'Configure Ollama first with t3 ollama <url>.' }) });
  await renderLocalModels();
  const seven = radios(panel).find((r) => r.value === 'qwen-7b');
  for (const fn of seven.handlers.change) { seven.checked = true; await fn(); }
  assert.deepEqual(calls.toasts, ['Not saved: Configure Ollama first with t3 ollama <url>.']);
  assert.equal(radios(panel).find((r) => r.checked).value, 'off');
});

test('a fallback this computer cannot run, refused in the window\'s own words, goes to a message that stays, not a toast', async () => {
  // The page drawn while this computer could run the model; by the press its Pi is gone, so
  // core refuses, and the main process answers with the window's words (windowFailure).
  const gone = piHome(null);
  const refuse = (choice) => {
    try {
      return { ok: true, ...setOllamaFallback(choice, { load: () => ({ ollamaEndpoint: ORIGIN }), save: () => {}, home: gone }) };
    } catch (e) {
      if (isMarked(e)) return windowFailure(e);
      return { ok: false, error: String(e.message || e) };
    }
  };
  const { renderLocalModels, panel, calls } = page({ settings: { ollamaEndpoint: ORIGIN }, check: await coreCheck(), pi: ORIGIN, fallback: refuse });
  await renderLocalModels();
  const seven = radios(panel).find((r) => r.value === 'qwen-7b');
  assert.equal(seven.disabled, false, 'drawn while this computer could run it');
  for (const fn of seven.handlers.change) { seven.checked = true; await fn(); }
  assert.deepEqual(calls.notes, [['Not saved: this computer cannot run that model now. Local models says why and how to fix it, under When no account can take a job.', { command: '' }]], 'one message under the tabs, in the window\'s words');
  assert.deepEqual(calls.toasts, [], 'and no toast that fades');
  assert.equal(radios(panel).find((r) => r.checked).value, 'off', 'nothing was saved');
});

test('Check asks the server again, says it is checking, and draws the newer answer', async () => {
  const answers = [];
  const { renderLocalModels, panel, calls } = page({ settings: { ollamaEndpoint: ORIGIN }, check: () => new Promise((resolve) => answers.push(resolve)) });
  const opening = renderLocalModels();
  await new Promise((r) => setImmediate(r));
  answers[0](await coreCheck({ ps: [M14] }));
  await opening;
  assert.ok(textOf(rowOf(panel, 'qwen-14b')).includes('Loaded and ready'));
  const check = buttonNamed(panel, 'Check');
  const second = check.click();
  await new Promise((r) => setImmediate(r));
  assert.ok(textOf(panel).includes('Checking the server…'));
  answers[1](await coreCheck({ tags: [M14] }));
  await second;
  assert.equal(calls.checks.length, 2);
  assert.ok(textOf(rowOf(panel, 'qwen-7b')).includes('Not on the server'), 'the newer answer is drawn');
});

test('an answer to an earlier check that arrives after a newer one is left out', async () => {
  const answers = [];
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN }, check: () => new Promise((resolve) => answers.push(resolve)) });
  const opening = renderLocalModels();
  await new Promise((r) => setImmediate(r));
  const press = buttonNamed(panel, 'Checking…');
  assert.equal(press.disabled, true);
  // A second opening of the page while the first check is out.
  const reopening = renderLocalModels();
  await new Promise((r) => setImmediate(r));
  answers[1](await coreCheck({ ps: [M7, M14] }));
  await reopening;
  answers[0](await coreCheck({ tags: [] }));
  await opening;
  assert.ok(textOf(rowOf(panel, 'qwen-7b')).includes('Loaded and ready'), 'the stale "both missing" answer did not replace it');
});

test('Check and save keeps a typed address that was not saved and says why, and a saved one closes the box', async () => {
  const typedChecks = {
    'http://wrong-host:11434': { ok: false, typed: true, origin: 'http://wrong-host:11434', lanes: [], states: {}, complete: false, saved: false, checkedAt: Date.now(), problem: { kind: 'timeout', message: 'The operation was aborted due to timeout', status: null } },
    'http://half-host:11434': { ok: true, typed: true, origin: 'http://half-host:11434', lanes: [{ id: 'qwen-14b', model: M14, available: false }, { id: 'qwen-7b', model: M7, available: true }], states: {}, complete: false, saved: false, checkedAt: Date.now() },
  };
  const { renderLocalModels, panel, calls, setSettings } = page({
    settings: {},
    check: async (address) => {
      if (typedChecks[address]) return typedChecks[address];
      setSettings({ ollamaEndpoint: ORIGIN });
      return { ...(await coreCheck({ ps: [M14] })), typed: true, saved: true };
    },
  });
  await renderLocalModels();
  const type = (value) => {
    const input = panel.querySelector('.lm-form input');
    input.value = value;
    for (const fn of input.handlers.input) fn();
    return buttonNamed(panel, 'Check and save');
  };
  await type('').click();
  assert.ok(textOf(panel).includes('Type the server address first.'));
  assert.deepEqual(calls.checks, []);
  await type('http://wrong-host:11434').click();
  assert.ok(textOf(panel.querySelector('.lm-form-note')).includes('Not saved. It did not answer within 6 seconds.'));
  assert.equal(panel.querySelector('.lm-form input').value, 'http://wrong-host:11434', 'the typing is kept');
  await type('http://half-host:11434').click();
  assert.ok(textOf(panel).includes(`Not saved. The server does not have ${M14}. Add it on the server, then try again.`));
  await type(ORIGIN).click();
  assert.deepEqual(calls.checks, ['http://wrong-host:11434', 'http://half-host:11434', ORIGIN]);
  assert.deepEqual(calls.toasts, ['Saved. Both models are on the server.']);
  assert.equal(panel.querySelector('.lm-form'), null, 'the box closes');
  assert.ok(textOf(panel).includes(`<b>${ORIGIN}</b><span>Reachable. Checked just now.</span>`), 'and the save\'s own check stands');
  assert.ok(textOf(rowOf(panel, 'qwen-14b')).includes('Loaded and ready'));
  assert.equal(calls.checks.length, 3, 'no extra check after saving');
});

test('Change address opens the box on the saved address, with Cancel, and its Check and save is the filled button', async () => {
  const { renderLocalModels, panel } = page({ settings: needingModels(), check: await coreCheck() });
  await renderLocalModels();
  await buttonNamed(panel, 'Change address').click();
  assert.equal(panel.querySelector('.lm-form input').value, ORIGIN);
  assert.deepEqual(filled(panel).map((b) => b.innerHTML), ['Check and save'], 'one filled button while the box is open');
  await buttonNamed(panel, 'Cancel').click();
  assert.equal(panel.querySelector('.lm-form'), null);
  assert.deepEqual(filled(panel).map((b) => b.innerHTML), ['Add the models to T3 Code']);
});

test('Add the models to T3 Code sends only the ticked environments and says what happened in each', async () => {
  const handOver = (ids) => ({ ok: false, reports: ids.map((id) => (id === 'ssh:worker' ? { target: id, ok: false, error: 'Ollama: Missing models: <b>x</b>' } : { target: id, ok: true })) });
  const { renderLocalModels, panel, calls } = page({ settings: needingModels(), distros: ['Debian'], local: true, check: await coreCheck(), handOver });
  await renderLocalModels();
  assert.deepEqual(ticks(panel).map((t) => [t.value, t.checked]), [['local', false], ['wsl:Debian', false], ['wsl:Ubuntu', false], ['ssh:worker', true]]);
  assert.ok(textOf(panel).includes('Switchboard has no record of adding the models here, so whether they are here is not known. T3 Code here was not set up from Other places, so it may not be installed.'), 'a place only found here says so');
  await buttonNamed(panel, 'Add the models to T3 Code').click();
  assert.deepEqual(calls.handOver, [['ssh:worker']]);
  assert.deepEqual(calls.toasts, ['Not every environment got the models. The page says why.']);
  const lines = panel.querySelectorAll('.mcp-added-line');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].className.includes('bad'));
  assert.ok(textOf(lines[0]).includes('Another computer: worker: not added. Missing models: &lt;b&gt;x&lt;/b&gt;'), 'the error is escaped, without its prefix');
  await buttonNamed(panel, 'Dismiss').click();
  assert.equal(panel.querySelector('.mcp-added'), null);
});

test('with nothing ticked the Add button waits and says why', async () => {
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN }, local: true, check: await coreCheck() });
  await renderLocalModels();
  assert.equal(buttonNamed(panel, 'Add the models to T3 Code').disabled, true);
  assert.ok(textOf(panel).includes('Tick at least one environment, or type another computer.'));
  assert.deepEqual(filled(panel), [], 'nothing set up before needs them, so no step is filled');
  const here = ticks(panel)[0];
  here.checked = true;
  for (const fn of here.handlers.change) fn();
  assert.equal(buttonNamed(panel, 'Add the models to T3 Code').disabled, false);
});

test('with no T3 Code environment at all, the section says where they are set up, with one button to Other places, and still takes a computer by its ssh host', async () => {
  const { renderLocalModels, panel, calls } = page({ settings: { ollamaEndpoint: ORIGIN }, check: await coreCheck() });
  await renderLocalModels();
  assert.ok(textOf(panel).includes('No T3 Code environment found. T3 Code environments are set up on Other places, under Connect T3 Code.'));
  assert.ok(all(panel).some((n) => n.className === 'empty-state'), 'drawn as the one empty state');
  assert.equal(buttonNamed(panel, 'Add the models to T3 Code').disabled, true, 'nothing to send until a host is typed');
  assert.ok(hostInput(panel));
  await buttonNamed(panel, 'Open Other places').click();
  assert.deepEqual(calls.tabs, ['gateway']);
});

test('each environment says what Switchboard last did there, with its age', () => {
  const { localModelsTargetText } = page();
  const now = 10 * 3600000;
  let settings = { ollamaEndpoint: ORIGIN, t3Environments: ENVS };
  settings = rememberOllamaHandover(settings, 'wsl:Ubuntu', { ok: true, origin: ORIGIN }, now - 2 * 3600000);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: false, error: 'Pi could not list both models.', origin: ORIGIN }, now - 5 * 60000);
  const [ubuntu, worker] = ['wsl:Ubuntu', 'ssh:worker'].map((id) => localModelsState({ settings }).targets.find((t) => t.id === id));
  assert.equal(localModelsTargetText(ubuntu, now), 'Both models added 2 hours ago.');
  assert.equal(localModelsTargetText(worker, now), 'The last try did not finish (5 min ago): Pi could not list both models.');
  const moved = localModelsState({ settings: { ...settings, ollamaEndpoint: 'http://new-host:11434' } }).targets.find((t) => t.id === 'wsl:Ubuntu');
  assert.equal(localModelsTargetText(moved, now), 'Added 2 hours ago for an older server address. Add them again to use the saved one.');
  assert.equal(moved.suggested, true, 'and core suggests it again');
});

test('ages read as words a person says', () => {
  const { localModelsAge } = page();
  const now = 100 * 86400000;
  assert.equal(localModelsAge(now - 20000, now), 'just now');
  assert.equal(localModelsAge(now - 7 * 60000, now), '7 min ago');
  assert.equal(localModelsAge(now - 60 * 60000, now), '1 hour ago');
  assert.equal(localModelsAge(now - 30 * 3600000, now), '30 hours ago');
  assert.equal(localModelsAge(now - 3 * 86400000, now), '3 days ago');
  assert.equal(localModelsAge(null, now), 'at a time not known');
});

test('a place name or an error from another program is escaped before it reaches the page', async () => {
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN }, distros: ['<img src=x>'], check: await coreCheck() });
  await renderLocalModels();
  const words = textOf(panel);
  assert.ok(words.includes('WSL: &lt;img src=x&gt;'));
  assert.ok(!words.includes('<img'));
});

test('a state that cannot be read says so instead of drawing a page', async () => {
  const panel = makeNode('div');
  panel.id = 'tab-local-models';
  const { renderLocalModels } = loadPage(PAGE, ['renderLocalModels'], {
    lets: LETS,
    roots: [panel],
    globals: { sb: { localModels: async () => { throw new Error('<no answer>'); } }, tabSubtabs: () => makeNode('nav'), toast: () => {}, openTab: () => {} },
  });
  await renderLocalModels();
  assert.equal(panel.innerHTML, '<div class="empty">Could not read the Local models settings: &lt;no answer&gt;</div>');
});


// ---- What fix round 1 added: every model state's words, records, the ssh box, the fallback's precondition, showing again ----

test('each model state reads in its own words on screen: loaded, on the server but not loaded, on the server with its loaded state unknown, missing, and not known', async () => {
  const draw = async (check) => {
    const p = page({ settings: { ollamaEndpoint: ORIGIN }, check });
    await p.renderLocalModels();
    return { fourteen: textOf(rowOf(p.panel, 'qwen-14b')), seven: textOf(rowOf(p.panel, 'qwen-7b')) };
  };
  const loaded = await draw(await coreCheck({ ps: [M14] }));
  assert.ok(loaded.fourteen.includes('<span>Loaded and ready</span>'));
  assert.ok(loaded.seven.includes('<span>On the server, not loaded. It loads when it is first used, so its first answer takes longer.</span>'), loaded.seven);
  assert.doesNotMatch(loaded.seven, /Loaded and ready/);
  const silent = await draw(await coreCheck({ ps: null }));
  for (const row of [silent.fourteen, silent.seven]) {
    assert.ok(row.includes('<span>On the server. Whether it is loaded is not known: the server did not say.</span>'), row);
    assert.doesNotMatch(row, /Loaded and ready|not loaded/, 'an unknown is never shown as a clean value');
  }
  const half = await draw(await coreCheck({ tags: [M14], ps: [] }));
  assert.ok(half.fourteen.includes('<span>On the server, not loaded.'));
  assert.ok(half.seven.includes(`<span>Not on the server. The server needs a model named exactly ${M7}.</span>`));
  const down = await draw(await coreCheck({ fail: new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }), at: Date.now() - 120000 }));
  assert.ok(down.seven.includes('<span>Not known. The server could not be checked 2 min ago.</span>'));
});

test('a model reading older than a minute says when it was taken', async () => {
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN }, check: await coreCheck({ ps: [M14], at: Date.now() - 2 * 3600000 }) });
  await renderLocalModels();
  assert.ok(textOf(rowOf(panel, 'qwen-14b')).includes('<span>Loaded and ready. Checked 2 hours ago.</span>'));
  assert.ok(textOf(rowOf(panel, 'qwen-7b')).includes('<span>On the server, not loaded. It loads when it is first used, so its first answer takes longer. Checked 2 hours ago.</span>'));
});

test('environments with no record of being given the models say it is not known, are not ticked, and do not fill the Add button', async () => {
  // As 0.36.11 left the settings: a server saved and environments set up, and no record.
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: ENVS }, distros: ['Ubuntu'], local: true, check: await coreCheck({ ps: [M14] }) });
  await renderLocalModels();
  assert.deepEqual(ticks(panel).map((t) => [t.value, t.checked]), [['local', false], ['wsl:Ubuntu', false], ['ssh:worker', false]]);
  const words = textOf(panel);
  const lineOf = (label) => { const b = all(panel).find((n) => n.tag === 'b' && n.innerHTML === label); return b ? textOf(b.parent) : ''; };
  assert.ok(lineOf('WSL: Ubuntu').includes('Switchboard has no record of adding the models here, so whether they are here is not known.'), 'set up, but no record');
  assert.doesNotMatch(lineOf('WSL: Ubuntu'), /may not be installed/);
  assert.ok(lineOf('This computer').includes('The models are not on this computer yet. T3 Code here was not set up from Other places, so it may not be installed.'), 'this computer is read directly instead');
  assert.doesNotMatch(words, /Not added yet/, 'never a clean "no"');
  assert.deepEqual(filled(panel), [], 'Add is not the next step for places Switchboard knows nothing about');
});

test('a computer given the models from the command line alone is listed with what Switchboard did there', async () => {
  const settings = rememberOllamaHandover({ ollamaEndpoint: ORIGIN }, 'ssh:gpu-box', { ok: true, origin: ORIGIN }, Date.now() - 5 * 60000);
  const { renderLocalModels, panel } = page({ settings, check: await coreCheck() });
  await renderLocalModels();
  const b = all(panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: gpu-box');
  assert.ok(b, 'listed');
  assert.ok(textOf(b.parent).includes('Both models added 5 min ago.'));
});

test('a computer typed by its ssh host gets the models with nothing else set up, and the box empties afterwards', async () => {
  const { renderLocalModels, panel, calls } = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: ENVS }, check: await coreCheck() });
  await renderLocalModels();
  const button = buttonNamed(panel, 'Add the models to T3 Code');
  assert.equal(button.disabled, true);
  const host = hostInput(panel);
  // assert.equal(host.placeholder, 'ssh host or alias (e.g. worker01 or me@10.0.0.5)');
  // What the box takes is its label above it, as on Other places; inside it, a short example.
  assert.equal(host.placeholder, 'For example worker01');
  assert.equal(host.parent.className, 'field');
  assert.equal(host.parent.children[0].innerHTML, 'Another computer (ssh host or alias)');
  host.value = ' gpu-box ';
  for (const fn of host.handlers.input) fn();
  assert.equal(button.disabled, false, 'a typed host is enough');
  assert.ok(textOf(panel).includes('A computer typed here gets only the models; account lending there is left alone. T3 Code has to be on it already, and ssh has to sign in with a key.'));
  await button.click();
  assert.deepEqual(calls.handOver, [['ssh:gpu-box']]);
  assert.equal(hostInput(panel).value, '');
});

test('a fallback model cannot be chosen until this computer has the models, and the page says why and how to fix it', async () => {
  const missing = page({ settings: { ollamaEndpoint: ORIGIN }, check: await coreCheck(), pi: null });
  await missing.renderLocalModels();
  assert.deepEqual(radios(missing.panel).map((r) => [r.value, r.disabled]), [['off', false], ['qwen-14b', true], ['qwen-7b', true]]);
  assert.ok(textOf(missing.panel).includes('Not available yet: the fallback runs Pi on this computer, and this computer does not have the models. Tick This computer under Use in T3 Code and press Add the models to T3 Code (<code class="cmd">switchboard t3 setup local --ollama-only</code>). That needs T3 Code on this computer.'));
  const older = page({ settings: { ollamaEndpoint: ORIGIN, ollamaFallback: 'qwen-7b' }, check: await coreCheck(), pi: 'http://old-host:11434' });
  await older.renderLocalModels();
  assert.ok(textOf(older.panel).includes('Qwen2.5-Coder 7B is chosen, but cannot run on this computer now: this computer has the models for another server address.'));
  assert.equal(radios(older.panel).find((r) => r.value === 'off').disabled, false, 'and Off can still be chosen');
  const ready = page({ settings: { ollamaEndpoint: ORIGIN }, check: await coreCheck(), pi: ORIGIN });
  await ready.renderLocalModels();
  assert.ok(radios(ready.panel).every((r) => !r.disabled));
  assert.equal(ready.panel.querySelector('.lm-fallback-why'), null);
  assert.ok(textOf(ready.panel).includes(`Pi runs the job here, on this computer, with ${M7} from your Ollama server.`));
});

test('shown again with the page open, it reads again and asks the server once, keeping the ticks; elsewhere it does nothing', async () => {
  const { renderLocalModels, localModelsWindowShown, panel, calls } = page({ settings: needingModels(), check: await coreCheck({ ps: [M14] }) });
  await renderLocalModels();
  const worker = ticks(panel).find((t) => t.value === 'ssh:worker');
  worker.checked = false;
  for (const fn of worker.handlers.change) fn();
  const now = Date.now() + 3600000;
  await localModelsWindowShown(now);
  assert.deepEqual([calls.state, calls.checks.length], [2, 2], 'read and asked once more');
  await localModelsWindowShown(now + 1000);
  assert.deepEqual([calls.state, calls.checks.length], [2, 2], 'the second signal of the same showing counts for nothing');
  assert.equal(ticks(panel).find((t) => t.value === 'ssh:worker').checked, false, 'what was ticked stays');
  panel.className = 'panel';
  await localModelsWindowShown(now + 60000);
  assert.deepEqual([calls.state, calls.checks.length], [2, 2], 'another page on screen: nothing is read');
  // Both signals of a showing reach it: the page becoming visible, and the main process's word.
  assert.match(HTML, /refreshHealthDot\(\);\n {4}localModelsWindowShown\(\);\n {2}\}\n\}\);/, 'the visibility handler');
  assert.match(HTML, /\nif \(sb\.onWindowShown\) sb\.onWindowShown\(\(\) => localModelsWindowShown\(\)\);\n/, 'the main process\'s word');
});

test('nothing answering, a redirect, https typed for a plain http server and a refused certificate read differently', async () => {
  const { localModelsProblemText } = page();
  const failed = (code, message = 'x') => new TypeError('fetch failed', { cause: Object.assign(new Error(message), code ? { code } : {}) });
  const words = async (error) => localModelsProblemText((await coreCheck({ fail: error })).problem);
  assert.equal(await words(failed('ECONNREFUSED')), 'Nothing answered at that address. Check that the server is on and that the address is right.');
  assert.equal(await words(failed(null, 'unexpected redirect')), 'Something at that address answered by sending Switchboard to another address. Type the Ollama server\'s own address.');
  assert.equal(await words(failed('ERR_SSL_PACKET_LENGTH_TOO_LONG')), 'Something answered, but not over https. Ollama answers over plain http unless it was set up otherwise, so try the address with http:// at the start.');
  assert.equal(await words(failed('CERT_HAS_EXPIRED')), 'Something answered over https, but its certificate was not accepted.');
  assert.equal(await words(failed(null, 'bad port')), 'The connection to that address did not work.');
  assert.equal(localModelsProblemText({ kind: 'address' }), 'That is not an address Switchboard can use. Type one such as http://model-host:11434, with no name or password in it and nothing after the port but /v1.');
});

test('an add whose record could not be kept still reads as added, with the note said apart', () => {
  const { localModelsResultLines } = page();
  const lines = localModelsResultLines({ ok: true, reports: [{ target: 'ssh:one', ok: true, notes: ['Switchboard could not note this in its settings, so the window may not show it: EPERM'] }] }, []);
  assert.deepEqual(lines, [{ ok: true, text: 'ssh:one: added. In a new T3 Code chat, choose Ollama VM, then the model. Switchboard could not note this in its settings, so the window may not show it: EPERM' }]);
});

// ---- Where the page sits ----

test('Local models is a sub-page of Tools, and opening it draws it', () => {
  let drawn = 0;
  const p = loadPage(['resolveTab', 'browseTypeFor', 'openTab'], ['resolveTab', 'openTab'], {
    lets: { mcpView: 'rules', browseType: 'all', runningTimer: null, gatewayTimer: null },
    globals: { TOP_TABS: [{ id: 'providers', purpose: 'Tools' }], renderLocalModels: () => { drawn += 1; }, switchingWatch: { timer: null } },
  });
  assert.deepEqual(p.resolveTab('local-models'), { top: 'providers', panel: 'local-models', view: null, browse: null });
  assert.deepEqual(p.resolveTab('ollama'), { top: 'providers', panel: 'local-models', view: null, browse: null });
  p.openTab('local-models');
  assert.equal(drawn, 1);
  assert.ok(HTML.includes('<div class="panel" id="tab-local-models"><div class="empty">Loading&hellip;</div></div>'));
});

test('the Local models page keeps no filled button beyond its one next step, in every state', () => {
  // A guard on the drawing source: the only filled buttons are the two chosen by
  // localModelsNextStep, so a new one cannot be added beside them unnoticed.
  const src = ['localModelsForm', 'localModelsServerSection', 'localModelsModelsSection', 'localModelsT3Section', 'localModelsFallbackSection', 'drawLocalModels'];
  const lines = HTML.split('\n');
  const body = (name) => {
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
    const end = lines.findIndex((l, i) => i > start && l === '}');
    return lines.slice(start, end + 1).join('\n');
  };
  const primaries = src.flatMap((name) => body(name).match(/primary/g) ?? []);
  assert.equal(primaries.length, 3, 'the form takes `primary` as its argument and passes it on once; the Add button is filled only for the step "add"');
  assert.match(body('localModelsT3Section'), /localModelsNextStep\(state, check, localModelsEditing\) === 'add' \? ' primary' : ''/);
  assert.match(body('localModelsServerSection'), /localModelsForm\(state, localModelsNextStep\(state, check, localModelsEditing\) === 'save', actions\)/);
});

test('every page-level value the Local models page keeps is declared, with its starting value', () => {
  const lines = HTML.split('\n');
  for (const [name, value] of Object.entries(LETS)) {
    const line = `let ${name} = ${typeof value === 'string' ? `'${value}'` : JSON.stringify(value)};`;
    assert.ok(lines.includes(line), line);
  }
});

// No test can draw the stylesheet, so the rules this page added are pinned whole, in the run
// they sit in. A rule commented out, dropped or changed fails here.
const STYLE_RUN = [
  '.hc.lm-server .hm b{display:block;font-weight:600;overflow-wrap:anywhere}',
  '.hc.lm-server .lm-actions{display:flex;gap:var(--sp-3);flex-wrap:wrap;margin-left:auto}',
  '.hc.lm-model .lm-tag{color:var(--muted);font-size:var(--fs-sm);margin-left:var(--sp-2);overflow-wrap:anywhere}',
  '.card-form.lm-form{margin:var(--sp-3) 0 var(--sp-1)}',
  '.card-form.lm-form input{flex:1 1 220px;min-width:0}',
  '.lm-form-note{color:var(--warn);font-size:var(--fs-sm);line-height:1.45;margin:var(--sp-2) var(--sp-1) 0;overflow-wrap:anywhere}',
  '.lm-box{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:var(--sp-5) var(--sp-5);margin:var(--sp-3) 0}',
  '.lm-box .opt input[type=checkbox]{width:16px;height:16px;margin:var(--sp-1) 0 0;accent-color:var(--accent)}',
  '.lm-box .opt.off{opacity:.6}',
  '.lm-box .opt-text span{overflow-wrap:anywhere}',
  '.lm-foot{display:flex;align-items:center;gap:var(--sp-5);flex-wrap:wrap;margin:var(--sp-4) var(--sp-1) var(--sp-3)}',
  '.lm-foot .btn{flex:0 0 auto}',
  '.lm-foot span{flex:1 1 200px;min-width:0;color:var(--muted);font-size:var(--fs-sm);line-height:1.45}',
  '.lm-box .lm-host{margin:var(--sp-4) 0 0}',
  '.lm-box .lm-host.off{opacity:.6}',
  '.lm-box .lm-host-note{color:var(--muted);font-size:var(--fs-sm);line-height:1.45;margin:var(--sp-2) 0 0;overflow-wrap:anywhere}',
  '.lm-fallback-why{color:var(--muted);font-size:var(--fs-sm);line-height:1.45;margin:var(--sp-2) var(--sp-1) 0;overflow-wrap:anywhere}',
  '.lm-box .lm-target{display:flex;align-items:flex-start;gap:var(--sp-4)}',
  '.lm-box .lm-target + .lm-target{margin-top:var(--sp-4)}',
  '.lm-box .lm-target .opt{flex:1 1 auto;min-width:0}',
  '.lm-box .lm-target .btn{flex:0 0 auto}',
  '.lm-box .opt-text .state{display:inline-flex;margin-top:var(--sp-1)}',
  '.lm-fallback-why .state{margin-right:var(--sp-3)}',
];

test('every stylesheet rule the Local models page added is in the page exactly as written', () => {
  const css = HTML.slice(HTML.indexOf('<style>') + '<style>'.length, HTML.indexOf('</style>'));
  const rules = css.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const at = rules.indexOf(STYLE_RUN[0]);
  assert.ok(at >= 0, 'found: ' + STYLE_RUN[0]);
  assert.deepEqual(rules.slice(at, at + STYLE_RUN.length), STYLE_RUN);
});

// ---- Round 2: one answer about this computer, removing a record, ages that keep up ----

const lineOf = (panel, label) => { const b = all(panel).find((n) => n.tag === 'b' && n.innerHTML === label); return b ? textOf(b.parent) : ''; };

test('the This computer row and the fallback section read the same fact, so they never disagree', async () => {
  const cases = [
    [null, 'The models are not on this computer yet.', 'this computer does not have the models.', false],
    ['http://old-host:11434', 'The models here are for an older server address. Add them again to use the saved one.', 'this computer has the models for another server address.', true],
  ];
  for (const [pi, row, why, ticked] of cases) {
    const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: ENVS }, local: true, pi, check: await coreCheck() });
    await renderLocalModels();
    assert.ok(lineOf(panel, 'This computer').includes(row), row);
    assert.doesNotMatch(lineOf(panel, 'This computer'), /not known/, 'never "not known" where core can read it');
    assert.ok(textOf(panel.querySelector('.lm-fallback-why')).includes(why), why);
    assert.equal(ticks(panel).find((t) => t.value === 'local').checked, ticked, `ticked: ${ticked}`);
  }
  const ready = page({ settings: { ollamaEndpoint: ORIGIN, ollamaFallback: 'qwen-7b' }, local: true, home: withT3Entry(piHome(ORIGIN)), check: await coreCheck() });
  await ready.renderLocalModels();
  assert.ok(lineOf(ready.panel, 'This computer').includes('Both models are here, for the saved server address.'), 'Pi has them and T3 Code here lists Ollama VM');
  assert.equal(ready.panel.querySelector('.lm-fallback-why'), null, 'and the fallback can run on them');
  assert.ok(radios(ready.panel).every((r) => !r.disabled));
  assert.equal(ticks(ready.panel).find((t) => t.value === 'local').checked, false);
  const setUp = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: { local: { id: 'local', kind: 'local', name: 'this computer' } } }, local: true, pi: null, check: await coreCheck() });
  await setUp.renderLocalModels();
  assert.equal(ticks(setUp.panel).find((t) => t.value === 'local').checked, true, 'set up here and missing the models: ticked');
  assert.deepEqual(filled(setUp.panel).map((b) => b.innerHTML), ['Add the models to T3 Code']);
});

test('a computer known only by Switchboard\'s record can be removed from the list, which drops only that record and says so', async () => {
  let settings = needingModels();
  settings = rememberOllamaHandover(settings, 'ssh:gpu-bx', { ok: false, error: 'ssh: Could not resolve hostname gpu-bx', origin: ORIGIN }, Date.now() - 60000);
  settings = rememberOllamaHandover(settings, 'ssh:gpu-box', { ok: true, origin: ORIGIN }, Date.now() - 60000);
  const { renderLocalModels, panel, calls } = page({ settings, distros: ['Debian'], local: true, check: await coreCheck() });
  await renderLocalModels();
  const removes = buttonsOf(panel).filter((b) => b.innerHTML === 'Remove');
  assert.equal(removes.length, 2, 'one on each computer known only by its record; none on a place set up or found here');
  assert.ok(removes.every((b) => b.parent.className === 'lm-target' && !b.closest('label')), 'outside the row\'s label, so pressing it never ticks the row');
  assert.equal(ticks(panel).find((t) => t.value === 'ssh:gpu-bx').checked, false, 'a failed first try is not ticked again');
  assert.ok(lineOf(panel, 'Another computer: gpu-bx').includes('The last try did not finish (1 min ago): ssh: Could not resolve hostname gpu-bx'), 'and is shown as failed');
  const gpuBx = all(panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: gpu-bx').closest('.lm-target');
  await buttonNamed(gpuBx, 'Remove').click();
  assert.deepEqual(calls.drop, [['ssh:gpu-bx', 'remove']]);
  assert.deepEqual(calls.toasts, ['Removed Another computer: gpu-bx from this list. Only Switchboard\'s own record of adding the models there was dropped; T3 Code, account lending and that computer were not changed.']);
  assert.equal(lineOf(panel, 'Another computer: gpu-bx'), '', 'drawn again without it');
  assert.ok(lineOf(panel, 'Another computer: gpu-box'), 'the other one stays');
  assert.deepEqual(calls.checks, [null], 'removing asks the server nothing');
});

test('a host typed in the ssh box that fails is shown failed, unticked, with Remove, never as a filled Add, and the last add names it as its row does', async () => {
  let held = { ollamaEndpoint: ORIGIN, t3Environments: ENVS };
  const p = page({
    settings: held,
    check: await coreCheck(),
    handOver: (ids) => {
      held = rememberOllamaHandover(held, ids[0], { ok: false, error: 'ssh: Could not resolve hostname gpu-bx', origin: ORIGIN });
      p.setSettings(held);
      return { ok: false, reports: [{ target: ids[0], ok: false, error: 'Ollama: ssh: Could not resolve hostname gpu-bx' }] };
    },
  });
  await p.renderLocalModels();
  const host = hostInput(p.panel);
  host.value = ' ssh:gpu-bx ';
  for (const fn of host.handlers.input) fn();
  await buttonNamed(p.panel, 'Add the models to T3 Code').click();
  assert.deepEqual(p.calls.handOver, [['ssh:gpu-bx']], 'the command line\'s form of a host is taken as the host');
  assert.ok(textOf(p.panel.querySelector('.mcp-added-line')).includes('Another computer: gpu-bx: not added. ssh: Could not resolve hostname gpu-bx'), 'named as its row names it, not by its id');
  assert.equal(ticks(p.panel).find((t) => t.value === 'ssh:gpu-bx').checked, false);
  assert.deepEqual(filled(p.panel), [], 'Add is not offered again as the next step');
  assert.ok(buttonNamed(all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: gpu-bx').closest('.lm-target'), 'Remove'), 'with a way off the list');
  await p.renderLocalModels();
  assert.equal(ticks(p.panel).find((t) => t.value === 'ssh:gpu-bx').checked, false, 'nor ticked on the next opening');
});

test('Check and save that cannot write Switchboard\'s settings says so, never that the server answered wrongly', async () => {
  const request = async (url) => ({ ok: url.endsWith('/api/tags'), status: url.endsWith('/api/tags') ? 200 : 404, json: async () => ({ models: [{ name: M7 }, { name: M14 }] }) });
  const save = () => { throw Object.assign(new Error('EPERM: operation not permitted, rename settings.json'), { code: 'EPERM' }); };
  const { renderLocalModels, panel, calls } = page({ settings: {}, check: (address) => checkOllama(address, { load: () => ({}), save, request }) });
  await renderLocalModels();
  const input = panel.querySelector('.lm-form input');
  input.value = ORIGIN;
  for (const fn of input.handlers.input) fn();
  await buttonNamed(panel, 'Check and save').click();
  const note = textOf(panel.querySelector('.lm-form-note'));
  assert.ok(note.includes('Not saved. Both models are on the server, but Switchboard could not save the address to its settings file: EPERM: operation not permitted, rename settings.json'), note);
  assert.doesNotMatch(note, /not the way an Ollama server does/);
  assert.deepEqual(calls.toasts, []);
  assert.equal(panel.querySelector('.lm-form input').value, ORIGIN, 'the typing is kept');
});

test('saving a new address that leaves the chosen fallback unable to run says so', async () => {
  const p = page({
    settings: { ollamaEndpoint: ORIGIN, ollamaFallback: 'qwen-7b' },
    pi: ORIGIN,
    check: async (address) => {
      if (address === null) return coreCheck();
      p.setSettings({ ollamaEndpoint: 'http://new-host:11434' });
      return { ...(await coreCheck()), typed: true, saved: true };
    },
  });
  await p.renderLocalModels();
  await buttonNamed(p.panel, 'Change address').click();
  const input = p.panel.querySelector('.lm-form input');
  input.value = 'http://new-host:11434';
  for (const fn of input.handlers.input) fn();
  await buttonNamed(p.panel, 'Check and save').click();
  // assert.deepEqual(p.calls.toasts, ['Saved. Both models are on the server. The chosen fallback cannot run on this computer until it has the models for this address.']);
  // Something left to do, so it stays under the tabs until Dismiss rather than fading.
  assert.deepEqual(p.calls.notes, [['Saved. Both models are on the server. The chosen fallback cannot run on this computer until it has the models for this address.', {}]]);
  assert.deepEqual(p.calls.toasts, []);
  assert.ok(textOf(p.panel).includes('Qwen2.5-Coder 7B is chosen, but cannot run on this computer now: this computer has the models for another server address.'));
});

test('a page left on screen draws its ages again each minute from what it knows, asking nothing, and keeps the keyboard where it was', async () => {
  const down = { ok: false, typed: false, origin: ORIGIN, lanes: [], states: {}, complete: false, saved: false, checkedAt: Date.now() - 3 * 60000, problem: { kind: 'unreachable', message: 'fetch failed', status: null } };
  const p = page({ settings: needingModels(), check: down });
  await p.renderLocalModels();
  assert.ok(textOf(p.panel).includes('Checked 3 min ago.'));
  // Ten minutes pass: the page words every age from the time it is drawn.
  down.checkedAt -= 10 * 60000;
  const before = { state: p.calls.state, checks: p.calls.checks.length };
  assert.equal(p.localModelsMinuteTick(), true);
  assert.ok(textOf(p.panel).includes('Nothing answered at that address. Check that the server is on and that the address is right. Checked 13 min ago.'));
  assert.ok(textOf(p.panel).includes('The check from this computer did not succeed (13 min ago).'), 'the Add line too');
  assert.deepEqual({ state: p.calls.state, checks: p.calls.checks.length }, before, 'nothing read, the server not asked');
  down.checkedAt -= 60000;
  const tick = ticks(p.panel)[1];
  tick.focus();
  assert.equal(p.localModelsMinuteTick(), true, 'a tick box with the focus does not hold the ages back');
  assert.ok(textOf(p.panel).includes('Checked 14 min ago.'));
  assert.notEqual(p.document.activeElement, tick, 'the old tick box went with the old drawing');
  assert.equal(p.document.activeElement, ticks(p.panel)[1], 'the same tick box in the new drawing has the focus');
  assert.deepEqual(p.document.activeElement.focusOptions, { preventScroll: true }, 'without scrolling');
  down.checkedAt -= 60000;
  hostInput(p.panel).focus();
  assert.equal(p.localModelsMinuteTick(), true);
  assert.ok(textOf(p.panel).includes('Checked 15 min ago.'));
  assert.equal(p.document.activeElement, hostInput(p.panel), 'a text box is given back too');
  p.document.activeElement = null;
  p.document.hidden = true;
  assert.equal(p.localModelsMinuteTick(), false, 'a hidden window draws nothing');
  p.document.hidden = false;
  p.panel.className = 'panel';
  assert.equal(p.localModelsMinuteTick(), false, 'nor does another page');
  assert.match(HTML, /\nsetInterval\(localModelsMinuteTick, 60000\);\n/, 'and it is started once, with the page');
});

// ---- Round 3: a failed try on every row, Remove and Clear that drop only Switchboard's record ----

/** Wait for something the page does after a real child program ends. */
async function until(cond, what, ms = 60000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * A throwaway home whose T3 Code settings file is `{}` and whose private Pi is already in place
 * (so npm never runs), with `cli` as the stand-in Pi's whole program.
 */
function homeWithStandInPi(cli) {
  const home = tempDir('sb-ollama-');
  const t3 = path.join(home, '.t3', 'userdata', 'settings.json');
  fs.mkdirSync(path.dirname(t3), { recursive: true });
  fs.writeFileSync(t3, '{}');
  const base = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
  const pkg = path.join(base, 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.mkdirSync(path.join(pkg, 'dist', 'bundle'), { recursive: true });
  fs.writeFileSync(path.join(base, '.switchboard'), 'pi-1.10.0');
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '1.10.0' }));
  fs.writeFileSync(path.join(pkg, 'dist', 'bundle', 'cli.js'), cli(t3));
  return { home, t3 };
}

test('after this computer\'s add fails at its last steps, its row says so with the reason, is offered again unticked, and can be cleared, with the real installer', async () => {
  // A stand-in Ollama server on this computer only, with both models.
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [{ name: M7 }, { name: M14 }] })); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const saved = { APPDATA: process.env.APPDATA, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  // Pi's model list is written before Pi's own check and T3 Code's settings: each of these
  // fails after it, so Pi here is ready while T3 Code never got the models.
  const cases = [
    ['Pi could not list both models.', () => 'process.exit(1);\n'],
    ['T3 settings changed during setup. Run setup again.', (t3) => `require('node:fs').writeFileSync(${JSON.stringify(t3)}, '{"changed":true}');\nconsole.log(${JSON.stringify(`${M14} ${M7}`)});\n`],
  ];
  try {
    for (const [reason, cli] of cases) {
      const { home, t3 } = homeWithStandInPi(cli);
      // The installer runs in a Node of its own, which finds this home as its own.
      Object.assign(process.env, { APPDATA: tempDir('sb-ollama-'), USERPROFILE: home, HOME: home });
      saveSettings({ ...loadSettings(), ollamaEndpoint: origin });
      const p = page({
        local: true,
        home,
        check: await coreCheck(),
        sb: {
          localModels: async () => localModelsState({ settings: loadSettings(), local: true, home }),
          localModelsHandOver: (ids) => handOverModels(ids, { resolve: (specs) => resolveTargets(specs, { wslDistros: [], settings: loadSettings() }) }),
          localModelsDrop: async (id, how) => dropOllamaHandover(id, how, { local: true, home }),
        },
      });
      await p.renderLocalModels();
      const here = () => ticks(p.panel).find((t) => t.value === 'local');
      assert.equal(here().checked, false, 'found here with no record: not ticked');
      here().checked = true;
      for (const fn of here().handlers.change) fn();
      await buttonNamed(p.panel, 'Add the models to T3 Code').click();
      await until(() => p.panel.querySelector('.mcp-added') && p.calls.toasts.length, 'the add to end');
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(loadSettings().ollamaHandovers.local, { at: loadSettings().ollamaHandovers.local.at, ok: false, origin, error: reason }, 'the record of the failed try');
      assert.equal(localPiState(origin, { home }).ready, true, 'Pi here has its model list for the saved address');
      assert.equal(fs.readFileSync(t3, 'utf8').includes('pi_sb_ollama'), false, 'but T3 Code was never given the models');
      const row = `Pi here is set up for the saved server address, but T3 Code here does not list Ollama VM yet. The last try did not finish (just now): ${reason}`;
      for (const when of ['after the add', 'on the next opening']) {
        assert.ok(lineOf(p.panel, 'This computer').includes(row), `${when}: ${lineOf(p.panel, 'This computer')}`);
        assert.doesNotMatch(lineOf(p.panel, 'This computer'), /Both models are here|has both models/, when);
        assert.equal(here().checked, false, `${when}: offered again, ticked only if the person ticks it`);
        assert.equal(here().disabled, false, `${when}: and it can be ticked`);
        assert.deepEqual(filled(p.panel), [], `${when}: a failed try never makes Add the filled button`);
        const line = all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === 'This computer').closest('.lm-target');
        assert.deepEqual(buttonsOf(line).map((b) => b.innerHTML), ['Clear'], `${when}: the failed try can be cleared; it is not removed from the list`);
        if (when === 'after the add') {
          assert.ok(textOf(p.panel.querySelector('.mcp-added-line')).includes(`This computer: not added. ${reason}`), 'the Last add box says the same');
          await p.renderLocalModels();
        }
      }
      const line = all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === 'This computer').closest('.lm-target');
      await buttonNamed(line, 'Clear').click();
      assert.equal(loadSettings().ollamaHandovers.local, undefined, 'Clear dropped the record');
      assert.equal(p.calls.toasts.at(-1), 'Cleared the failed try on This computer. Only Switchboard\'s own record of that try was dropped; T3 Code, account lending and that computer were not changed.');
      for (const when of ['after Clear', 'on the next opening']) {
        assert.equal(fs.readFileSync(t3, 'utf8').includes('pi_sb_ollama'), false, `${when}: T3 Code still has no Ollama VM`);
        assert.ok(lineOf(p.panel, 'This computer').includes('Pi here is set up for the saved server address, but T3 Code here does not list Ollama VM yet. Add the models again to finish.'), `${when}: ${lineOf(p.panel, 'This computer')}`);
        assert.doesNotMatch(lineOf(p.panel, 'This computer'), /Both models are here/, `${when}: never both models here while T3 Code lacks them`);
        if (when === 'after Clear') {
          assert.equal(here().checked, false, `${when}: a redraw keeps the ticks as they were`);
          await p.renderLocalModels();
        } else {
          assert.equal(here().checked, true, `${when}: ticked for Add, now that no failed try stands`);
          assert.deepEqual(filled(p.panel).map((b) => b.innerHTML), ['Add the models to T3 Code'], `${when}: and Add is the next step`);
        }
      }
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => server.close(r));
  }
});

test('this computer and a WSL distro found here are not ticked again after a failed try, and Clear drops only that record', async () => {
  let settings = { ollamaEndpoint: ORIGIN, t3Environments: { 'ssh:worker': ENVS['ssh:worker'] } };
  settings = rememberOllamaHandover(settings, 'local', { ok: false, error: 'ENOENT: no such file or directory, open \'settings.json\'', origin: ORIGIN }, Date.now() - 3 * 86400000);
  settings = rememberOllamaHandover(settings, 'wsl:docker-desktop', { ok: false, error: 'bash: line 1: node: command not found', origin: ORIGIN }, Date.now() - 3 * 86400000);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: false, error: 'Missing models: x', origin: ORIGIN }, Date.now() - 60000);
  const p = page({ settings, distros: ['docker-desktop'], local: true, check: await coreCheck() });
  for (const opening of [1, 2]) {
    await p.renderLocalModels();
    assert.deepEqual(ticks(p.panel).map((t) => [t.value, t.checked]), [['local', false], ['wsl:docker-desktop', false], ['ssh:worker', false]], `opening ${opening}`);
    assert.deepEqual(filled(p.panel), [], `opening ${opening}: Add is not the filled button`);
    for (const label of ['This computer', 'WSL: docker-desktop', 'Another computer: worker']) {
      const line = all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === label).closest('.lm-target');
      assert.deepEqual(buttonsOf(line).map((b) => b.innerHTML), ['Clear'], `${label}: Clear, never Remove, on a row listed for more than the record`);
    }
  }
  assert.ok(lineOf(p.panel, 'This computer').includes('The models are not on this computer yet. The last try did not finish (3 days ago): ENOENT'));
  assert.ok(lineOf(p.panel, 'WSL: docker-desktop').includes('The last try did not finish (3 days ago): bash: line 1: node: command not found'));
  const distro = all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === 'WSL: docker-desktop').closest('.lm-target');
  await buttonNamed(distro, 'Clear').click();
  assert.deepEqual(p.calls.drop, [['wsl:docker-desktop', 'clear']]);
  assert.equal(p.held().ollamaHandovers['wsl:docker-desktop'], undefined, 'its record went');
  assert.deepEqual(Object.keys(p.held().ollamaHandovers).sort(), ['local', 'ssh:worker'], 'the others stayed');
  assert.deepEqual(Object.keys(p.held().t3Environments), ['ssh:worker'], 'and no T3 Code environment was touched');
  assert.equal(p.calls.toasts.at(-1), 'Cleared the failed try on WSL: docker-desktop. Only Switchboard\'s own record of that try was dropped; T3 Code, account lending and that computer were not changed.');
  assert.ok(lineOf(p.panel, 'WSL: docker-desktop').includes('Switchboard has no record of adding the models here'), 'still listed, as found here');
});

test('Remove on a page drawn before the computer was set up from the command line removes nothing, says why, and leaves its lending setup alone', async () => {
  let settings = { ollamaEndpoint: ORIGIN, t3Environments: { 'ssh:worker': ENVS['ssh:worker'] } };
  settings = rememberOllamaHandover(settings, 'ssh:gpu-box', { ok: false, error: 'ssh: Could not resolve hostname gpu-box', origin: ORIGIN }, Date.now() - 60000);
  const p = page({ settings, check: await coreCheck() });
  await p.renderLocalModels();
  // `switchboard t3 setup ssh:gpu-box` runs in a terminal; the page is not read again.
  const lending = { id: 'ssh:gpu-box', kind: 'ssh', name: 'gpu-box' };
  p.setSettings({ t3Environments: { ...p.held().t3Environments, 'ssh:gpu-box': lending } });
  p.localModelsMinuteTick();
  const line = () => all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: gpu-box').closest('.lm-target');
  assert.deepEqual(buttonsOf(line()).map((b) => b.innerHTML), ['Remove'], 'the old drawing still offers Remove');
  await buttonNamed(line(), 'Remove').click();
  assert.deepEqual(p.calls.toasts, ['Not removed: Another computer: gpu-box is now set up on Other places, so it stays on this list. Nothing was removed.']);
  assert.deepEqual(p.held().t3Environments['ssh:gpu-box'], lending, 'its lending setup stays');
  assert.equal(p.held().ollamaHandovers['ssh:gpu-box'].ok, false, 'and so does the record');
  assert.deepEqual(buttonsOf(line()).map((b) => b.innerHTML), ['Clear'], 'drawn again from the new reading: set up, with a failed try to clear');
  // Pressed twice before the page is drawn again: the second press finds nothing and says nothing.
  const q = page({ settings: rememberOllamaHandover({ ollamaEndpoint: ORIGIN }, 'ssh:twice', { ok: false, error: 'x', origin: ORIGIN }), check: await coreCheck() });
  await q.renderLocalModels();
  const twice = buttonNamed(all(q.panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: twice').closest('.lm-target'), 'Remove');
  await twice.click();
  await twice.click();
  assert.equal(q.calls.toasts.length, 1, 'one toast, the Removed one');
  assert.match(q.calls.toasts[0], /^Removed Another computer: twice from this list\./);
});

test('the ssh box takes the command line\'s prefix in any case', () => {
  const { localModelsChosen } = loadPage(['localModelsChosen'], ['localModelsChosen']);
  assert.deepEqual(localModelsChosen({ targets: [] }, new Set(), ' SSH:worker01 '), ['ssh:worker01']);
});

test('after choosing a fallback, the minute redraw still moves the ages on, and the choice keeps the focus', async () => {
  const check = await coreCheck({ ps: [M7, M14] });
  const p = page({ settings: { ollamaEndpoint: ORIGIN }, pi: ORIGIN, check });
  await p.renderLocalModels();
  const seven = radios(p.panel).find((r) => r.value === 'qwen-7b');
  seven.focus();
  seven.checked = true;
  for (const fn of seven.handlers.change) await fn();
  const chosen = p.document.activeElement;
  assert.equal(chosen.value, 'qwen-7b', 'the page gave the choice in use the focus');
  check.checkedAt -= 45 * 60000;
  assert.equal(p.localModelsMinuteTick(), true, 'the focus on a choice does not hold the ages back');
  assert.ok(textOf(p.panel).includes('Reachable. Checked 45 min ago.'));
  assert.notEqual(p.document.activeElement, chosen, 'the old choice went with the old drawing');
  assert.equal(p.document.activeElement, radios(p.panel).find((r) => r.value === 'qwen-7b'), 'the same choice in the new drawing has it');
  assert.deepEqual(p.document.activeElement.focusOptions, { preventScroll: true });
});

// ---- Round 4: this computer needs T3 Code's entry as well as Pi's list; failed tries for an older address ----

/** Give a home folder T3 Code settings that carry the Ollama VM entry exactly as setup writes it, and answer the home. */
function withT3Entry(home) {
  const base = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
  writeJsonAtomic(path.join(home, '.t3', 'userdata', 'settings.json'), mergePi({}, piStartFile(home), path.join(base, 'pi.js')));
  return home;
}

test('an add to this computer that finishes says both models added, and a T3 Code that loses its entry afterwards is said as Pi alone and offered again, with the real installer', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: [{ name: M7 }, { name: M14 }] })); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const saved = { APPDATA: process.env.APPDATA, USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  try {
    const { home, t3 } = homeWithStandInPi(() => `console.log(${JSON.stringify(`${M14} ${M7}`)});\n`);
    Object.assign(process.env, { APPDATA: tempDir('sb-ollama-'), USERPROFILE: home, HOME: home });
    saveSettings({ ...loadSettings(), ollamaEndpoint: origin });
    const p = page({
      local: true,
      home,
      check: await coreCheck(),
      sb: {
        localModels: async () => localModelsState({ settings: loadSettings(), local: true, home }),
        localModelsHandOver: (ids) => handOverModels(ids, { resolve: (specs) => resolveTargets(specs, { wslDistros: [], settings: loadSettings() }) }),
        localModelsDrop: async (id, how) => dropOllamaHandover(id, how, { local: true, home }),
      },
    });
    await p.renderLocalModels();
    const here = () => ticks(p.panel).find((t) => t.value === 'local');
    assert.ok(lineOf(p.panel, 'This computer').includes('The models are not on this computer yet.'));
    here().checked = true;
    for (const fn of here().handlers.change) fn();
    await buttonNamed(p.panel, 'Add the models to T3 Code').click();
    await until(() => p.panel.querySelector('.mcp-added') && p.calls.toasts.length, 'the add to end');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(loadSettings().ollamaHandovers.local.ok, true, textOf(p.panel.querySelector('.mcp-added-line')));
    assert.equal(JSON.parse(fs.readFileSync(t3, 'utf8')).providerInstances.pi_sb_ollama.displayName, 'Ollama VM', 'the installer gave T3 Code the entry');
    for (const when of ['after the add', 'on the next opening']) {
      assert.ok(lineOf(p.panel, 'This computer').includes('Both models added just now.'), `${when}: ${lineOf(p.panel, 'This computer')}`);
      assert.equal(here().checked, false, `${when}: nothing left to add`);
      if (when === 'after the add') await p.renderLocalModels();
    }
    // T3 Code is set up again and its settings start over: Pi still has the models, T3 Code does not.
    fs.writeFileSync(t3, '{}');
    await p.renderLocalModels();
    assert.ok(lineOf(p.panel, 'This computer').includes('Pi here is set up for the saved server address, but T3 Code here does not list Ollama VM yet. Add the models again to finish.'), lineOf(p.panel, 'This computer'));
    assert.equal(here().checked, true, 'offered again, ticked');
    assert.deepEqual(filled(p.panel).map((b) => b.innerHTML), ['Add the models to T3 Code']);
    assert.ok(radios(p.panel).every((r) => !r.disabled), 'the fallback, which runs Pi alone, can still be chosen');
    // With no T3 Code settings at all, Pi alone is said with that, and not ticked.
    fs.rmSync(t3);
    await p.renderLocalModels();
    assert.ok(lineOf(p.panel, 'This computer').includes('Pi here is set up for the saved server address, but no T3 Code settings were found here, so T3 Code may not be installed.'), lineOf(p.panel, 'This computer'));
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => server.close(r));
  }
});

test('after Check and save of a new address, rows whose last try failed for the old one stay unticked, keep Clear, and never fill Add', async () => {
  const NEW = 'http://new-host:11434';
  let settings = { ollamaEndpoint: ORIGIN, t3Environments: { 'ssh:worker': ENVS['ssh:worker'] } };
  settings = rememberOllamaHandover(settings, 'local', { ok: false, error: 'Pi could not list both models.', origin: ORIGIN }, Date.now() - 60000);
  settings = rememberOllamaHandover(settings, 'wsl:docker-desktop', { ok: false, error: 'bash: line 1: node: command not found', origin: ORIGIN }, Date.now() - 60000);
  settings = rememberOllamaHandover(settings, 'ssh:worker', { ok: false, error: 'Missing models: x', origin: ORIGIN }, Date.now() - 60000);
  const p = page({
    settings,
    distros: ['docker-desktop'],
    local: true,
    check: async (address) => {
      if (address === null) return coreCheck();
      p.setSettings({ ollamaEndpoint: NEW });
      return { ...(await coreCheck()), origin: NEW, typed: true, saved: true };
    },
  });
  await p.renderLocalModels();
  await buttonNamed(p.panel, 'Change address').click();
  const input = p.panel.querySelector('.lm-form input');
  input.value = NEW;
  for (const fn of input.handlers.input) fn();
  await buttonNamed(p.panel, 'Check and save').click();
  assert.equal(p.calls.toasts.at(-1), 'Saved. Both models are on the server.');
  for (const opening of ['after the save', 'on the next opening']) {
    assert.ok(textOf(p.panel).includes(`<b>${NEW}</b>`), `${opening}: the new address is saved`);
    assert.deepEqual(ticks(p.panel).map((t) => [t.value, t.checked]), [['local', false], ['wsl:docker-desktop', false], ['ssh:worker', false]], `${opening}: a failed try for the old address ticks nothing`);
    assert.deepEqual(filled(p.panel), [], `${opening}: and Add is not the filled button`);
    for (const label of ['This computer', 'WSL: docker-desktop', 'Another computer: worker']) {
      const line = all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === label).closest('.lm-target');
      assert.deepEqual(buttonsOf(line).map((b) => b.innerHTML), ['Clear'], `${opening}: ${label} can still clear its failed try`);
    }
    if (opening === 'after the save') await p.renderLocalModels();
  }
});

// ---- Round 5: an entry T3 Code's own Update button would replace Pi through ----

test('an Ollama VM entry that T3 Code\'s Update button would replace Pi through is said on this computer\'s row with what puts it right, and is ticked for Add', async () => {
  const home = piHome(ORIGIN);
  const base = path.join(home, '.local', 'share', 'switchboard', 'pi-ollama');
  // As an earlier version left a Windows computer: T3 Code starts Pi from inside the Pi
  // folder, where the npm package lies beside the start file.
  writeJsonAtomic(path.join(base, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'), { version: '1.10.0' });
  writeJsonAtomic(path.join(home, '.t3', 'userdata', 'settings.json'), mergePi({}, path.join(base, 'pi.cmd')));
  const settings = { ollamaEndpoint: ORIGIN };
  const check = await coreCheck();
  const shown = page({ settings, local: true, home, check, sb: { localModels: async () => localModelsState({ settings, local: true, home, platform: 'win32' }) } });
  await shown.renderLocalModels();
  const row = 'T3 Code here still starts Ollama VM the way an earlier Switchboard set it up, and the Update button that T3 Code has for Ollama VM can replace the Pi that Switchboard installed, after which the models stop working in T3 Code. Add the models again to prevent that.';
  assert.ok(lineOf(shown.panel, 'This computer').includes(row), lineOf(shown.panel, 'This computer'));
  assert.equal(ticks(shown.panel).find((t) => t.value === 'local').checked, true, 'ticked for Add');
  assert.deepEqual(filled(shown.panel).map((b) => b.innerHTML), ['Add the models to T3 Code'], 'and Add is the next step');
  assert.ok(radios(shown.panel).every((r) => !r.disabled), 'the fallback, which runs Pi alone, is not held back by it');
  // A last try that did not finish is said in place of the advice, as on every other row.
  const failed = rememberOllamaHandover(settings, 'local', { ok: false, error: 'npm was not found', origin: ORIGIN }, Date.now());
  const after = page({ settings: failed, local: true, home, check, sb: { localModels: async () => localModelsState({ settings: failed, local: true, home, platform: 'win32' }) } });
  await after.renderLocalModels();
  assert.ok(lineOf(after.panel, 'This computer').includes('after which the models stop working in T3 Code. The last try did not finish (just now): npm was not found'), lineOf(after.panel, 'This computer'));
  assert.doesNotMatch(lineOf(shown.panel, 'This computer') + lineOf(after.panel, 'This computer'), /Both models are here|Both models added/, 'never said as both models here: the button may already have been pressed');
  assert.equal(ticks(after.panel).find((t) => t.value === 'local').checked, false, 'never ticked for the person after a failed try');
  // The same files where T3 Code does not look beside the start file.
  const elsewhere = page({ settings, local: true, home, check, sb: { localModels: async () => localModelsState({ settings, local: true, home, platform: 'linux' }) } });
  await elsewhere.renderLocalModels();
  assert.ok(lineOf(elsewhere.panel, 'This computer').includes('Both models are here, for the saved server address.'), lineOf(elsewhere.panel, 'This computer'));
  assert.equal(ticks(elsewhere.panel).find((t) => t.value === 'local').checked, false);
});
