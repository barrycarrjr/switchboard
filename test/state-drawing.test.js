import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tempDir } from '../test-support/tempdir.js';
import { sharedUntilWritten } from '../core/attention.js';
import { loadSettings, saveSettings } from '../core/settings.js';
import { readGettingStarted, writeGettingStarted } from '../core/getting-started.js';
import { setLaneBudget } from '../core/lane-admin.js';
import { __testing as envTesting } from '../core/env.js';

/**
 * The window's drawing (sb:state in src/main.js) is shared by the pages that ask while it is
 * being worked out. A page that saves something and then redraws itself (Hide on Getting
 * started, Set spending limit) must never be handed a drawing that started before its save:
 * that drawing read the settings before the save and shows the old state. The drawing here
 * reads the settings first and then waits, as stateSnapshot does while its sign-in and tool
 * lookups run.
 */

function drawingOf(file) {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const shared = sharedUntilWritten(async () => {
    const settings = loadSettings(file);
    await gate;
    return { panel: readGettingStarted({ file }).panel, budget: settings.spendPolicies?.['lane-1']?.budget ?? null, gettingStarted: settings.gettingStarted?.panel ?? null };
  });
  return { shared, open };
}

test('Getting started: a redraw after Hide is never handed the drawing that began before it', async () => {
  const file = path.join(tempDir('sb-statedraw-'), 'settings.json');
  saveSettings({ gettingStarted: { panel: 'open' } }, file);
  const { shared, open } = drawingOf(file);
  const before = shared.ask();
  writeGettingStarted({ panel: 'hidden' }, { file });
  const after = shared.ask();
  open();
  assert.equal((await before).gettingStarted, 'open', 'the earlier drawing read the settings before the save');
  assert.notEqual(after, before, 'the redraw after the save gets a drawing of its own');
  assert.equal((await after).gettingStarted, 'hidden');
});

test('Set spending limit: the Switching list drawn after the save shows the new limit', async () => {
  const file = path.join(tempDir('sb-statedraw-'), 'settings.json');
  saveSettings({ lanes: [{ id: 'lane-1', provider: 'claude', accountId: 'claude-default' }] }, file);
  const { shared, open } = drawingOf(file);
  const before = shared.ask();
  saveSettings(setLaneBudget(loadSettings(file), 'lane-1', 42), file);
  const after = shared.ask();
  open();
  assert.equal((await before).budget, null);
  assert.equal((await after).budget, 42, 'not "No spending limit" from the drawing begun before the save');
});

test('an environment variable written meanwhile also starts a new drawing, and pages asking with no write between share one', async () => {
  const file = path.join(tempDir('sb-statedraw-'), 'settings.json');
  saveSettings({}, file);
  const { shared, open } = drawingOf(file);
  const first = shared.ask();
  assert.equal(shared.ask(), first, 'Accounts, the Switching list and About asking together share one');
  // The step every variable write takes (setUserEnv, deleteUserEnv), without writing one.
  envTesting.forgetReadings();
  assert.notEqual(shared.ask(), first);
  open();
  await first;
});
