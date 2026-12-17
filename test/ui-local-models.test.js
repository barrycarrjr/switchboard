import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HTML, loadPage, makeNode, textOf, buttonNamed, buttonsOf, all } from '../test-support/fake-page.js';
import path from 'node:path';
import { localModelsState, rememberOllamaHandover, checkOllama } from '../core/ollama.js';
import { writeJsonAtomic } from '../core/paths.js';
import { tempDir } from '../test-support/tempdir.js';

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
  'renderLocalModels', 'localModelsChosen', 'localModelsFallbackWhy', 'localModelsWindowShown', 'localModelsForget', 'localModelsMinuteTick'];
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
function page({ settings = {}, distros = [], local = false, check = null, handOver = null, fallback = null, pi = null } = {}) {
  const home = piHome(pi);
  const calls = { state: 0, checks: [], fallback: [], handOver: [], toasts: [], tabs: [], forget: [] };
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
      // As core's forgetT3 does for an environment known only by its record: the record goes.
      t3EnvForget: async (id) => {
        calls.forget.push(id);
        const notes = { ...(held.ollamaHandovers || {}) };
        delete notes[id];
        held = { ...held, ollamaHandovers: notes };
        return { ok: true };
      },
    },
    tabSubtabs: () => makeNode('nav'),
    toast: (m) => calls.toasts.push(m),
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
  assert.deepEqual(ticks(panel).filter((t) => t.checked).map((t) => t.value), ['wsl:Ubuntu', 'ssh:worker'], 'the environments the record says lack the models are ticked');
});

test('a model missing from the server says what the server needs, and adding waits for it with the reason', async () => {
  const { renderLocalModels, panel } = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: ENVS }, check: await coreCheck({ tags: [M14], ps: [M14] }) });
  await renderLocalModels();
  assert.ok(textOf(rowOf(panel, 'qwen-14b')).includes('Loaded and ready'));
  const seven = rowOf(panel, 'qwen-7b');
  assert.ok(seven.className.includes('warn'));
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
  assert.ok(panel.querySelector('.lm-server').className.includes('warn'));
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
  assert.deepEqual(ticks(panel).map((t) => [t.value, t.checked]), [['local', false], ['wsl:Debian', false], ['wsl:Ubuntu', true], ['ssh:worker', true]]);
  assert.ok(textOf(panel).includes('Switchboard has no record of adding the models here, so whether they are here is not known. T3 Code here was not set up from Other places, so it may not be installed.'), 'a place only found here says so');
  const ubuntu = ticks(panel).find((t) => t.value === 'wsl:Ubuntu');
  ubuntu.checked = false;
  for (const fn of ubuntu.handlers.change) fn();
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
  assert.ok(textOf(panel).includes('No T3 Code environment found.<span>T3 Code environments are set up on Other places, under Connect T3 Code.'));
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
  assert.equal(host.placeholder, 'ssh host or alias (e.g. worker01 or me@10.0.0.5)');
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
  assert.ok(textOf(missing.panel).includes('Not available yet: the fallback runs Pi on this computer, and this computer does not have the models. Tick This computer under Use in T3 Code and press Add the models to T3 Code (switchboard t3 setup local --ollama-only). That needs T3 Code on this computer.'));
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
  const ubuntu = ticks(panel).find((t) => t.value === 'wsl:Ubuntu');
  ubuntu.checked = false;
  for (const fn of ubuntu.handlers.change) fn();
  const now = Date.now() + 3600000;
  await localModelsWindowShown(now);
  assert.deepEqual([calls.state, calls.checks.length], [2, 2], 'read and asked once more');
  await localModelsWindowShown(now + 1000);
  assert.deepEqual([calls.state, calls.checks.length], [2, 2], 'the second signal of the same showing counts for nothing');
  assert.equal(ticks(panel).find((t) => t.value === 'wsl:Ubuntu').checked, false, 'what was ticked stays');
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
  '.hc.lm-server .lm-actions{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}',
  '.hc.lm-server .lm-actions .btn{min-height:32px;padding:4px 9px}',
  '.hc.lm-model .lm-tag{color:var(--muted);font-size:.72rem;margin-left:4px;overflow-wrap:anywhere}',
  '.card-form.lm-form{margin:6px 0 2px}',
  '.card-form.lm-form input{flex:1 1 220px;min-width:0}',
  '.lm-form-note{color:var(--warn);font-size:.78rem;line-height:1.45;margin:4px 2px 0;overflow-wrap:anywhere}',
  '.lm-box{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:6px 0}',
  '.lm-box .opt input[type=checkbox]{width:16px;height:16px;margin:1px 0 0;accent-color:var(--accent)}',
  '.lm-box .opt.off{opacity:.6}',
  '.lm-box .opt-text span{overflow-wrap:anywhere}',
  '.lm-foot{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:8px 2px 6px}',
  '.lm-foot .btn{flex:0 0 auto;min-height:32px;padding:4px 9px}',
  '.lm-foot span{flex:1 1 200px;min-width:0;color:var(--muted);font-size:.76rem;line-height:1.45}',
  '.lm-box .lm-host{margin:8px 0 0}',
  '.lm-box .lm-host input{flex:1 1 200px;min-width:0}',
  '.lm-box .lm-host.off{opacity:.6}',
  '.lm-box .lm-host-label{flex:0 0 auto;font-weight:600;font-size:.82rem}',
  '.lm-box .lm-host-note{color:var(--muted);font-size:.76rem;line-height:1.45;margin:4px 0 0;overflow-wrap:anywhere}',
  '.lm-fallback-why{color:var(--muted);font-size:.78rem;line-height:1.45;margin:4px 2px 0;overflow-wrap:anywhere}',
  '.lm-box .lm-target{display:flex;align-items:flex-start;gap:8px}',
  '.lm-box .lm-target + .lm-target{margin-top:8px}',
  '.lm-box .lm-target .opt{flex:1 1 auto;min-width:0}',
  '.lm-box .lm-target .btn{flex:0 0 auto;min-height:28px;padding:3px 8px}',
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
  const ready = page({ settings: { ollamaEndpoint: ORIGIN, ollamaFallback: 'qwen-7b' }, local: true, pi: ORIGIN, check: await coreCheck() });
  await ready.renderLocalModels();
  assert.ok(lineOf(ready.panel, 'This computer').includes('Both models are here, for the saved server address.'));
  assert.equal(ready.panel.querySelector('.lm-fallback-why'), null, 'and the fallback can run on them');
  assert.ok(radios(ready.panel).every((r) => !r.disabled));
  assert.equal(ticks(ready.panel).find((t) => t.value === 'local').checked, false);
  const setUp = page({ settings: { ollamaEndpoint: ORIGIN, t3Environments: { local: { id: 'local', kind: 'local', name: 'this computer' } } }, local: true, pi: null, check: await coreCheck() });
  await setUp.renderLocalModels();
  assert.equal(ticks(setUp.panel).find((t) => t.value === 'local').checked, true, 'set up here and missing the models: ticked');
  assert.deepEqual(filled(setUp.panel).map((b) => b.innerHTML), ['Add the models to T3 Code']);
});

test('a computer known only by Switchboard\'s record can be removed from the list, which forgets only that record and says so', async () => {
  let settings = needingModels();
  settings = rememberOllamaHandover(settings, 'ssh:gpu-bx', { ok: false, error: 'ssh: Could not resolve hostname gpu-bx', origin: ORIGIN }, Date.now() - 60000);
  settings = rememberOllamaHandover(settings, 'ssh:gpu-box', { ok: true, origin: ORIGIN }, Date.now() - 60000);
  const { renderLocalModels, panel, calls } = page({ settings, distros: ['Debian'], local: true, check: await coreCheck() });
  await renderLocalModels();
  const removes = buttonsOf(panel).filter((b) => b.innerHTML === 'Remove from this list');
  assert.equal(removes.length, 2, 'one on each computer known only by its record; none on a place set up or found here');
  assert.ok(removes.every((b) => b.parent.className === 'lm-target' && !b.closest('label')), 'outside the row\'s label, so pressing it never ticks the row');
  assert.equal(ticks(panel).find((t) => t.value === 'ssh:gpu-bx').checked, false, 'a failed first try is not ticked again');
  assert.ok(lineOf(panel, 'Another computer: gpu-bx').includes('The last try did not finish (1 min ago): ssh: Could not resolve hostname gpu-bx'), 'and is shown as failed');
  const gpuBx = all(panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: gpu-bx').closest('.lm-target');
  await buttonNamed(gpuBx, 'Remove from this list').click();
  assert.deepEqual(calls.forget, ['ssh:gpu-bx']);
  assert.deepEqual(calls.toasts, ['Removed Another computer: gpu-bx from this list. Switchboard forgot only its own record; nothing on that computer was changed.']);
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
  assert.ok(buttonNamed(all(p.panel).find((n) => n.tag === 'b' && n.innerHTML === 'Another computer: gpu-bx').closest('.lm-target'), 'Remove from this list'), 'with a way off the list');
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
  assert.deepEqual(p.calls.toasts, ['Saved. Both models are on the server. The chosen fallback cannot run on this computer until it has the models for this address.']);
  assert.ok(textOf(p.panel).includes('Qwen2.5-Coder 7B is chosen, but cannot run on this computer now: this computer has the models for another server address.'));
});

test('a page left on screen draws its ages again each minute from what it knows, asking nothing, and waits while the keyboard is on a control', async () => {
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
  p.document.activeElement = ticks(p.panel)[0];
  assert.equal(p.localModelsMinuteTick(), false, 'a tick box held by the keyboard keeps its place');
  assert.ok(textOf(p.panel).includes('Checked 13 min ago.'));
  p.document.activeElement = hostInput(p.panel);
  assert.equal(p.localModelsMinuteTick(), true, 'a text box is given back by the redraw, so it does not hold it up');
  p.document.activeElement = null;
  p.document.hidden = true;
  assert.equal(p.localModelsMinuteTick(), false, 'a hidden window draws nothing');
  p.document.hidden = false;
  p.panel.className = 'panel';
  assert.equal(p.localModelsMinuteTick(), false, 'nor does another page');
  assert.match(HTML, /\nsetInterval\(localModelsMinuteTick, 60000\);\n/, 'and it is started once, with the page');
});
