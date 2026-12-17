import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, holdsSeveralAccounts } from '../core/providers.js';

/**
 * The Tools tab and Health, Service status live in the single-file UI, so there is nothing
 * to import. These tests lift the decisions those pages make out of index.html and run
 * them: which tools are cards and which wait in the folded row, what the folded row says,
 * which of the three update states a card is in, and which service cards are shown.
 */
const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'ui', 'index.html'), 'utf8');

function lift(name) {
  const lines = HTML.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`async function ${name}(`));
  assert.ok(start >= 0, `found ${name} in index.html`);
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, `found the end of ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

const make = (name) => new Function(`${lift(name)}\nreturn ${name};`)();
const splitToolsForPage = make('splitToolsForPage');
const toolShelfTitle = make('toolShelfTitle');
const toolShelfHint = make('toolShelfHint');
const toolStatusView = make('toolStatusView');
const serviceStatusView = make('serviceStatusView');
const phFoot = make('phFoot');

// The shape sb.providers() sends for each tool (core/providers.js detectTool), for a new
// person who has Claude Code and Codex and nothing else.
const detected = (installedIds) => TOOLS.map((t) => ({
  id: t.id,
  name: t.name,
  installed: installedIds.includes(t.id),
  version: installedIds.includes(t.id) ? `${t.id} 1.2.3` : null,
  onPath: installedIds.includes(t.id),
  install: t.install,
  severalAccounts: holdsSeveralAccounts(t.id),
}));

test('only the installed tools are cards; the rest wait in the folded row, several-account tools first', () => {
  const { installed, absent } = splitToolsForPage(detected(['claude', 'codex']));
  assert.deepEqual(installed.map((t) => t.name), ['Claude Code', 'Codex']);
  assert.equal(absent.length, 12);
  assert.deepEqual(absent.slice(0, 3).map((t) => t.name), ['Gemini CLI', 'Qwen Code', 'Copilot CLI'], 'the tools that can hold several accounts lead');
  assert.deepEqual(absent.slice(2).map((t) => t.id), TOOLS.map((t) => t.id).filter((id) => !['claude', 'codex', 'gemini', 'qwen'].includes(id)), 'the rest keep the tool table order');
});

test('the folded row says how many tools there are and names the first three', () => {
  const { installed, absent } = splitToolsForPage(detected(['claude', 'codex']));
  assert.equal(toolShelfTitle(absent.length, installed.length > 0), '12 more tools you can add');
  assert.equal(toolShelfHint(absent.map((t) => t.name)), 'Gemini CLI, Qwen Code, Copilot CLI and 9 more');
  assert.equal(toolShelfTitle(14, false), '14 tools you can add', 'with nothing installed there is no "more"');
  assert.equal(toolShelfTitle(1, true), '1 more tool you can add');
  assert.equal(toolShelfHint(['Amp', 'Aider']), 'Amp and Aider');
  assert.equal(toolShelfHint(['Amp', 'Aider', 'Ollama']), 'Amp, Aider and Ollama');
  assert.equal(toolShelfHint(['Amp']), 'Amp');
});

test('a card is green and up to date only when the update check really answered for it', () => {
  const claude = { id: 'claude', name: 'Claude Code', version: '2.1.335', severalAccounts: true };
  const current = toolStatusView(claude, { updateAvailable: false, latest: null }, 1);
  assert.equal(current.tone, 'ok');
  assert.equal(current.lead, 'Installed, up to date');
  assert.deepEqual(current.parts, ['2.1.335', '1 account']);

  const unknown = toolStatusView(claude, { updateAvailable: null, latest: null }, 2);
  assert.equal(unknown.tone, 'muted', 'a check with no answer is grey');
  assert.equal([unknown.lead, ...unknown.parts].join(' · '), 'Installed · update status unknown · 2.1.335 · 2 accounts', 'and keeps the version and the account count');
  assert.equal(toolStatusView(claude, null, 1).state, 'unknown', 'a tool the check said nothing about is unknown too');

  const waiting = toolStatusView(claude, { updateAvailable: true, latest: '2.1.400' }, 1);
  assert.equal(waiting.state, 'update');
  assert.equal(waiting.lead, 'Installed, update available: 2.1.400');
  assert.equal(waiting.tone, 'warn');

  const checking = toolStatusView(claude, undefined, 1);
  assert.equal(checking.state, 'checking', 'before the check answers nothing is claimed');
  assert.notEqual(checking.tone, 'ok');
});

test('a version that repeats the tool name shows only the number', () => {
  const claude = { id: 'claude', name: 'Claude Code', version: '2.1.335 (Claude Code)', severalAccounts: true };
  assert.deepEqual(toolStatusView(claude, { updateAvailable: false }, 1).parts, ['2.1.335', '1 account']);
  const codex = { id: 'codex', name: 'Codex', version: 'codex-cli 0.178.0', severalAccounts: true };
  assert.deepEqual(toolStatusView(codex, { updateAvailable: false }, 1).parts, ['codex-cli 0.178.0', '1 account'], 'any other text is kept as the tool printed it');
});

test('a tool with one sign-in per computer shows no account count', () => {
  const copilot = { id: 'copilot', name: 'Copilot CLI', version: '1.0.90', severalAccounts: false };
  assert.deepEqual(toolStatusView(copilot, { updateAvailable: false }, 0).parts, ['1.0.90']);
  const noVersion = { id: 'junie', name: 'Junie CLI', version: null, severalAccounts: false };
  assert.deepEqual(toolStatusView(noVersion, { updateAvailable: null }, 0).parts, ['update status unknown']);
});

test('Service status shows the services of the installed tools, and Show all adds the rest', () => {
  const list = TOOLS.map((t) => ({ id: t.id, name: t.name, installed: ['claude', 'codex'].includes(t.id) }));
  const mine = serviceStatusView(list, false);
  assert.deepEqual(mine.shown.map((e) => e.name), ['Claude Code', 'Codex']);
  assert.equal(mine.link, 'Show all 14');
  const all = serviceStatusView(list, true);
  assert.equal(all.shown.length, 14);
  assert.deepEqual(all.shown.slice(0, 2).map((e) => e.id), ['claude', 'codex'], 'the installed ones stay first');
  assert.equal(all.link, 'Show only installed tools', 'and there is a way back');
});

test('a service whose install state is unknown is shown, and no link offers nothing', () => {
  const unknown = TOOLS.map((t) => ({ id: t.id, name: t.name, installed: null }));
  const view = serviceStatusView(unknown, false);
  assert.equal(view.shown.length, 14);
  assert.equal(view.link, null);
  const none = serviceStatusView(TOOLS.map((t) => ({ id: t.id, name: t.name, installed: false })), false);
  assert.equal(none.shown.length, 0);
  assert.equal(none.noneInstalled, true);
  assert.equal(none.link, 'Show all 14');
});

test('the Ollama card footer points at Health, Checks, not at a check below', () => {
  assert.deepEqual(phFoot({ tier: 'local', installed: true }), ['Local check', 'See Health, Checks']);
  assert.deepEqual(phFoot({ tier: 'local', installed: false }), ['Local check', 'Not installed']);
});

test('the Tools pages and Service status have no filled blue button, because none of them has one next step', () => {
  // A guard on the source rather than a run: these pages draw their buttons in several
  // functions, and a filled button is a class name, so the class is what is checked.
  for (const name of ['renderProviders', 'installedToolCard', 'absentToolCard', 'toolShelf', 'renderApps', 'providerHealthSection', 'providerHealthCard']) {
    assert.doesNotMatch(lift(name), /btn primary|primary: true/, `${name} draws only outlined buttons`);
  }
});
