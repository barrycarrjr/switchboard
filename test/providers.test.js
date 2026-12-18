import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from '../test-support/tempdir.js';
import { TOOLS, detectTool, uninstallCmdFor, preferredExecutablePath, holdsSeveralAccounts } from '../core/providers.js';
import { PROVIDERS } from '../core/accounts.js';

test('tool table invariants: unique ids, vendor sites, vendor install commands or honest notes', () => {
  const ids = TOOLS.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const t of TOOLS) {
    assert.ok(t.name, `${t.id} has a name`);
    assert.ok(t.bin || t.appPaths, `${t.id} is detectable`);
    assert.match(t.url, /^https:\/\//, `${t.id} has a vendor site`);
    if (t.install.via === 'manual') {
      assert.match(t.install.url, /^https:\/\//, `${t.id} links to the vendor over https`);
      assert.equal(t.install.cmd, undefined, `${t.id} manual entries carry no command`);
      assert.ok(t.note, `${t.id} explains why there is no install button`);
    } else if (t.install.via === 'vendor') {
      // A vendor bootstrap script must come from the vendor's own https domain.
      const host = new URL(t.url).host;
      assert.match(t.install.cmd, new RegExp(`^irm https://${host.replace(/\./g, '\\.')}/`), `${t.id} bootstraps only from ${host}`);
    } else {
      assert.match(t.install.cmd, /^(winget|npm|python) /, `${t.id} delegates to a vendor mechanism`);
    }
  }
});

test('installCmdFor derives every lifecycle command from the one table entry', async () => {
  const { installCmdFor } = await import('../core/providers.js');
  const winget = { install: { via: 'winget', cmd: 'winget install --id Vendor.Tool -e' } };
  assert.equal(installCmdFor(winget, 'install'), 'winget install --id Vendor.Tool -e');
  assert.equal(installCmdFor(winget, 'update'), 'winget upgrade --id Vendor.Tool -e');
  assert.equal(installCmdFor(winget, 'reinstall'), 'winget install --id Vendor.Tool -e --force');
  assert.equal(installCmdFor(winget, 'uninstall'), 'winget uninstall --id Vendor.Tool');
  const npm = { install: { via: 'npm', cmd: 'npm install -g @scope/pkg' } };
  assert.equal(installCmdFor(npm, 'update'), 'npm install -g @scope/pkg');
  assert.equal(installCmdFor(npm, 'reinstall'), 'npm install -g @scope/pkg');
  assert.equal(installCmdFor(npm, 'uninstall'), 'npm uninstall -g @scope/pkg');
  assert.equal(installCmdFor({ install: { via: 'manual', url: 'https://x' } }, 'install'), null);
  assert.equal(installCmdFor(winget, 'format-disk'), null);
});

test('uninstall commands mirror the install mechanism, and only where safe', () => {
  assert.equal(uninstallCmdFor({ install: { via: 'winget', cmd: 'winget install --id Vendor.Tool -e' } }), 'winget uninstall --id Vendor.Tool');
  assert.equal(uninstallCmdFor({ install: { via: 'npm', cmd: 'npm install -g @scope/pkg' } }), 'npm uninstall -g @scope/pkg');
  assert.equal(uninstallCmdFor({ install: { via: 'pip', cmd: 'python -m pip install x' } }), null);
  assert.equal(uninstallCmdFor({ install: { via: 'manual', url: 'https://x' } }), null);
  // A Store app: the product id installs it but never finds it again, so the entry says
  // how to remove it and that wins over anything derived from the install command.
  assert.equal(uninstallCmdFor({ install: { via: 'winget', cmd: 'winget install --id 9ABCDEF -e --source msstore', uninstallCmd: 'winget uninstall --id Vendor.App' } }), 'winget uninstall --id Vendor.App');
});

test('findBinIn finds windows launchers by extension and skips unreadable dirs', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = tempDir('sb-p-');
  fs.writeFileSync(path.join(dir, 'mytool.cmd'), '@echo hi');
  const { findBinIn } = await import('../core/providers.js');
  assert.equal(findBinIn(['C:/no/such/dir', dir], 'mytool'), path.join(dir, 'mytool.cmd'));
  assert.equal(findBinIn([dir], 'other'), null);
});

test('Windows lookup prefers a launchable npm shim over the extensionless companion', () => {
  const stdout = [
    'C:\\profiles\\person\\npm\\claude',
    'C:\\profiles\\person\\npm\\claude.cmd',
  ].join('\r\n');
  assert.equal(
    preferredExecutablePath(stdout, 'win32'),
    'C:\\profiles\\person\\npm\\claude.cmd',
  );
  assert.equal(
    preferredExecutablePath('C:\\first-on-path\\claude.cmd\r\nC:\\later\\claude.exe', 'win32'),
    'C:\\first-on-path\\claude.cmd',
  );
  assert.equal(preferredExecutablePath('/usr/local/bin/claude\n/usr/bin/claude', 'linux'), '/usr/local/bin/claude');
});

test('detectTool reports a missing binary as not installed, without throwing', async () => {
  const out = await detectTool({ id: 'ghost', name: 'Ghost', bin: 'switchboard-no-such-binary-xyz', versionArgs: ['--version'], install: { via: 'npm', cmd: 'npm install -g ghost' } });
  assert.equal(out.installed, false);
  assert.equal(out.onPath, false);
  assert.equal(out.version, null);
  // The whole record the Tools tab draws from, field by field as the cards read it.
  const install = { via: 'npm', cmd: 'npm install -g ghost' };
  const claude = await detectTool({ id: 'claude', name: 'Claude Code', url: 'https://example.com/claude', note: 'A note.', bin: 'switchboard-no-such-binary-xyz', install });
  assert.deepEqual(claude, {
    id: 'claude', name: 'Claude Code', url: 'https://example.com/claude', note: 'A note.', bin: 'switchboard-no-such-binary-xyz',
    installed: false, onPath: false, version: null, path: null, install, uninstallCmd: 'npm uninstall -g ghost', severalAccounts: true,
    pathNote: null,
  });
});

test('detectInstalled answers for every tool in the table, without running any of them', async () => {
  const { detectInstalled } = await import('../core/providers.js');
  const out = await detectInstalled();
  assert.deepEqual(out.map((t) => t.id), TOOLS.map((t) => t.id));
  for (const t of out) {
    assert.equal(typeof t.installed, 'boolean', `${t.id} says whether it is installed`);
    assert.equal('version' in t, false, `${t.id} carries no version: asking for one means running the tool`);
    assert.ok(t.name);
  }
});

test("Muse Code installs with Meta's own Windows script, and Switchboard does not invent an uninstall for it", async () => {
  const { installCmdFor } = await import('../core/providers.js');
  const muse = TOOLS.find((t) => t.id === 'muse');
  assert.ok(muse, 'Muse Code is in the tool table');
  assert.equal(muse.bin, 'muse');
  assert.equal(installCmdFor(muse, 'install'), 'irm https://dev.meta.ai/install.ps1 | iex');
  assert.equal(installCmdFor(muse, 'uninstall'), null);
});

test('the tools that can hold several accounts are exactly the ones accounts are kept for', () => {
  const several = TOOLS.filter((t) => holdsSeveralAccounts(t.id)).map((t) => t.name);
  assert.deepEqual(several, ['Claude Code', 'Codex', 'Gemini CLI', 'Qwen Code']);
  assert.deepEqual(TOOLS.filter((t) => holdsSeveralAccounts(t.id)).map((t) => t.id).sort(), Object.keys(PROVIDERS).sort(), 'one list, read from core/accounts.js');
  assert.equal(holdsSeveralAccounts('toString'), false, 'a name every object has is not a tool');
  assert.equal(holdsSeveralAccounts(undefined), false);
});
