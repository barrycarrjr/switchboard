import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { laneApproval, laneTokenState, laneTokenIdentityMatches } from './lane-tokens.js';
import { readClaudeAccountIdentity } from './quota.js';
import { normalizeColor } from './accounts.js';
import { stateTone } from './state-tones.js';
import { createGatewayKey, normalizeGatewaySettings, publicGatewayKey, readWslKeyPut, saveWslKeyPut } from './gateway-keys.js';

/**
 * Pointing a T3 Code environment at Switchboard's Claude accounts.
 *
 * A T3 environment (a WSL distro, or another machine reached over ssh) runs the vendor CLIs on
 * that machine, so on its own it only sees that machine's sign-ins. Switchboard's lease broker
 * lends each Claude account's long-lived setup token for one run at a time, so the environment
 * needs no sign-in of its own: T3 runs a three-line wrapper per account instead of `claude`,
 * the wrapper asks the broker for that account, and `switchboard-lease` runs the real claude
 * with it. This module plans and applies that: the client key and broker address, the lease
 * wrapper, one wrapper per account, one T3 provider entry per account, and T3's quota hub entry.
 *
 * Everything that runs on the target is a bash script sent on stdin (never a command line), so
 * the key never shows in a process list on either side. Nothing here removes or disables a T3
 * entry it did not create; an entry it finds pointing at the machine's own sign-in is reported.
 */

const WRAPPER_PREFIX = 't3-claude-';
const ID_CHARS = /^[A-Za-z0-9._-]+$/;

// How each stored approval state reads in a sentence. The states themselves ('none',
// 'dead', 'unreadable') are settings values and keep their spelling.
const TOKEN_STATE_WORDS = { none: 'not given yet', dead: 'cancelled or expired', unreadable: 'unreadable on this computer' };
const TARGET_NAME = /^[A-Za-z0-9._@-]+$/;
const MASKED_SECRET = '••••••';
export const ANY_ACCOUNT_INSTANCE_ID = 'claudeAgent_sb_any';
export const PROOF_PROMPT = 'Reply with exactly: ok';

/** This machine's own T3 Code, set up by core/t3local.js rather than by a bash script. */
export const LOCAL_TARGET = Object.freeze({ id: 'local', kind: 'local', name: 'this computer' });

/**
 * `local`, `wsl:<distro>` or `ssh:<host>`; a bare name is a WSL distro when one by that name exists,
 * otherwise an ssh host (an alias from ~/.ssh/config works). The name is checked against a
 * strict character set because it ends up in a spawn argument list.
 */
export function parseT3Target(spec, wslDistros = []) {
  const raw = String(spec ?? '').trim();
  // This machine's own T3 (Windows). A WSL distro or ssh host literally named "local" is still
  // reachable with the wsl: or ssh: prefix.
  if (/^local$/i.test(raw)) return { ...LOCAL_TARGET };
  const m = /^(wsl|ssh):(.+)$/i.exec(raw);
  let kind;
  let name;
  if (m) {
    kind = m[1].toLowerCase();
    name = m[2].trim();
    // WSL distro names are not case-sensitive to wsl.exe, so wsl:ubuntu and wsl:Ubuntu are one
    // environment; the name as WSL lists it is the one remembered.
    if (kind === 'wsl') name = wslDistros.find((d) => d.toLowerCase() === name.toLowerCase()) ?? name;
  } else {
    const distro = wslDistros.find((d) => d.toLowerCase() === raw.toLowerCase());
    kind = distro ? 'wsl' : 'ssh';
    name = distro ?? raw;
  }
  if (!name || !TARGET_NAME.test(name) || name.startsWith('-')) {
    throw new Error(`"${raw}" is not a usable environment name (letters, digits, . _ @ - only)`);
  }
  return { id: `${kind}:${name}`, kind, name };
}

/**
 * Whether the broker would lend this lane, by the broker's own rule when the caller passes it
 * (`canLend`, which core/t3env-run.js wires to inspectLaneLeaseCredential: a live token whose
 * identity still matches the folder, or a metered lane with its API key). Without it, a live
 * token whose stamped identity matches the folder's sign-in.
 */
function defaultCanLend(lane, account, settings) {
  // if (laneTokenState(settings, lane.id) !== 'live') return false;
  // return laneTokenIdentityMatches(settings?.laneTokens?.[lane.id], readClaudeAccountIdentity(account.home));
  return laneApproval(settings, lane.id, readClaudeAccountIdentity(account.home)) === 'approved';
}

/**
 * The Claude accounts the broker can lend. The others come back in `skipped` with the reason,
 * so the caller can say what to do instead of silently leaving an account out.
 */
export function lendableClaudeAccounts(registry, settings, { canLend = null } = {}) {
  const lends = canLend ?? ((lane, account) => defaultCanLend(lane, account, settings));
  const lendable = [];
  const skipped = [];
  for (const account of registry?.accounts ?? []) {
    if (account?.provider !== 'claude') continue;
    if (!ID_CHARS.test(String(account.id ?? ''))) {
      skipped.push({ id: account.id, label: account.label, reason: 'its id has characters that cannot go in the name of its start script' });
      continue;
    }
    const lanes = (settings?.lanes ?? []).filter((l) => l?.accountId === account.id && l?.harness === 'claude');
    if (!lanes.length) {
      skipped.push({ id: account.id, label: account.label, reason: 'it is not on the switching list, so it cannot be lent (switchboard gateway provision-client offers to add it)' });
      continue;
    }
    const live = lanes.find((l) => lends(l, account));
    if (!live) {
      const state = laneTokenState(settings, lanes[0].id);
      const reason = state === 'live'
        ? `its approval (setup token) was given for a different sign-in than the folder now has (approve it again: switchboard lane-token ${lanes[0].id})`
        : `its approval (setup token) is ${TOKEN_STATE_WORDS[state] ?? state} (approve it: switchboard lane-token --missing)`;
      skipped.push({ id: account.id, label: account.label, reason });
      continue;
    }
    let color = null;
    try { color = normalizeColor(account.color) || null; } catch { color = null; }
    lendable.push({ id: account.id, label: String(account.label ?? account.id), color, laneId: live.id });
  }
  return { lendable, skipped };
}

/** The wrapper file name for an account: `t3-claude-default` for `claude-default`. */
export function accountWrapperName(accountId) {
  const id = String(accountId ?? '');
  if (!ID_CHARS.test(id)) throw new Error(`"${id}" is not an account id`);
  return WRAPPER_PREFIX + (id.startsWith('claude-') && id.length > 'claude-'.length ? id.slice('claude-'.length) : id);
}

/** The per-account wrapper T3 runs instead of claude. */
export function accountWrapperScript(account) {
  if (!ID_CHARS.test(String(account?.id ?? ''))) throw new Error('an account id is required');
  const label = String(account.label ?? account.id).replace(/[^\x20-\x7e]/g, '?');
  return [
    '#!/usr/bin/env bash',
    `# Written by Switchboard (switchboard t3 setup). T3 Code runs this instead of claude: it borrows`,
    `# the ${label} account from Switchboard's lease broker. Running the setup again rewrites it.`,
    `export SWITCHBOARD_ACCOUNT=${account.id}`,
    'exec "$HOME/.local/bin/switchboard-lease" "$@"',
    '',
  ].join('\n');
}

/** The account a wrapper's text names, or null. Reads hand-written wrappers too. */
export function wrapperAccountId(text) {
  const m = /^\s*(?:export\s+)?SWITCHBOARD_ACCOUNT=["']?([A-Za-z0-9._-]+)["']?\s*$/m.exec(String(text ?? ''));
  return m ? m[1] : null;
}

/**
 * The id T3 gives a quota hub entry for `url`: the entry already holding that url, else
 * `cliproxy-<host>` made safe, with a counter when taken. Copied from T3 Code's own settings
 * page so an entry written here is the one T3 would have written.
 */
export function t3HubSourceId(url, existing = {}) {
  const found = Object.entries(existing ?? {}).find(([, s]) => s?.url === url);
  if (found) return found[0];
  let host = url;
  try { host = new URL(url).host; } catch { /* keep the raw text */ }
  const base = `cliproxy-${host.toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || 'hub'}`;
  let id = base;
  for (let n = 2; id in (existing ?? {}); n += 1) id = `${base}-${n}`;
  return id;
}

/** Where T3 keeps a hub's management key: one file per source, named by base64url of its id. */
export function t3HubSecretFileName(sourceId) {
  return `usage-limit-source-${Buffer.from(String(sourceId), 'utf8').toString('base64url')}.bin`;
}

function slug(text) {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'account';
}

function basename(p) {
  return String(p ?? '').split('/').filter(Boolean).pop() ?? '';
}

/**
 * Where a Linux or macOS target keeps the files T3's entries point at, for
 * mergeT3EnvironmentSettings: one script per account in ~/.local/bin, named by the wrapper.
 * core/t3local.js has the Windows counterpart. `fileOf` turns an entry's binaryPath back into
 * the wrapper name, `claudeHome` is the config folder a new Claude entry gets ('' leaves T3's
 * field empty), and `codexDefaultHomes` are the spellings of Codex's own default folder.
 */
export function posixLayout(home) {
  return {
    binaryPath: (file) => `${home}/.local/bin/${file}`,
    fileOf: basename,
    claudeHome: '',
    join: (rel) => `${home}/${rel}`,
    codexDefaultHomes: ['', '~/.codex', `${home}/.codex`],
  };
}

/**
 * The Codex accounts Switchboard knows, each with the folder its sign-in lives in on a target,
 * relative to the home folder. The account whose folder here is Codex's own default (.codex)
 * uses ~/.codex there too, the way T3's built-in Codex entry does; every other account gets its
 * own folder under ~/.codex-t3, which T3 keeps apart as that entry's "shadow home" (the
 * account's auth.json) while sharing the rest of ~/.codex. The folder follows the account, not
 * its place in the list, so removing or re-adding an account never hands one account's
 * sign-in to another. No account registered means no Codex entries: nothing is invented.
 * This is the folder a lent copy of the account's sign-in goes into (core/sign-in-lend.js), or
 * where the account is signed in by hand on that machine.
 */
export function codexAccountsFor(registry) {
  const accounts = (registry?.accounts ?? []).filter((a) => a?.provider === 'codex' && ID_CHARS.test(String(a.id ?? '')));
  const isDefault = (a) => String(a.home ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() === '.codex';
  const plain = accounts.find(isDefault) ?? null;
  return accounts.map((a) => ({
    id: a.id,
    label: String(a.label ?? a.id),
    relHome: a === plain ? '.codex' : `.codex-t3/${slug(a.id.replace(/^codex-/, ''))}`,
    shadow: a !== plain,
  }));
}

/** The folder name T3 gives an Antigravity entry's private profile: SHA-256 of its id. */
export function antigravityProfileName(instanceId) {
  return crypto.createHash('sha256').update(String(instanceId), 'utf8').digest('hex');
}

/**
 * The file in an Antigravity profile's `antigravity-acp` folder that holds T3's sign-in, by the
 * program T3 runs. Up to 1.4 that program was `agy_acp_server` and kept the sign-in in
 * acp_token.json; from 1.5 it is the Antigravity CLI itself (`antigravity`, `agy.exe` on
 * Windows), which keeps it in antigravity-oauth-token and never reads the old file. The old file
 * stays behind after T3 moves to the new program, so counting it would call a machine signed in
 * while every thread there asks for a new sign-in (seen 2026-11-19 after T3 moved to 1.5.13).
 */
export const ANTIGRAVITY_TOKEN_FILES = { old: 'acp_token.json', new: 'antigravity-oauth-token' };

/**
 * What a lent copy of a Codex sign-in holds in place of its renewal key (core/sign-in-lend.js).
 * Codex cannot renew with it, so a lent copy can never use up the real renewal key.
 */
export const LENT_CODEX_REFRESH_TOKEN = 'switchboard-lent-copy-cannot-renew';

/**
 * Which of those files the program T3 runs now reads, from the file names in its active version
 * folder: 'old', 'new', or null when the active version cannot be read.
 */
export function antigravityTokenStore(activeFiles) {
  const names = (Array.isArray(activeFiles) ? activeFiles : []).filter(Boolean);
  if (!names.length) return null;
  return names.some((n) => /^agy_acp_server/i.test(n)) ? 'old' : 'new';
}

/**
 * The profiles signed in for that store, from the token files found ({ profile, file } pairs).
 * When the active version cannot be read either file counts, which is what Switchboard did
 * before it knew there were two.
 */
export function signedInAntigravityProfiles(found, store) {
  const wanted = store ? [ANTIGRAVITY_TOKEN_FILES[store]] : Object.values(ANTIGRAVITY_TOKEN_FILES);
  const out = [];
  for (const { profile, file } of found ?? []) {
    if (profile && wanted.includes(file) && !out.includes(profile)) out.push(profile);
  }
  return out;
}

/**
 * WSL has no program to open a link with, and from 1.5 T3's Antigravity program opens its
 * Google sign-in page with xdg-open (it no longer uses the BROWSER helper T3 gives it), so on
 * WSL the sign-in failed with `exec: "xdg-open": executable file not found`. This one hands the
 * link to Windows, so the page opens in the Windows default browser, and its sign-in returns to
 * the local address the program listens on, which WSL shares with Windows. The marker line
 * says the file is Switchboard's to update; one without it is never touched.
 */
export const WSL_XDG_OPEN_MARKER = '# switchboard-xdg-open';
export const WSL_XDG_OPEN_SCRIPT = [
  '#!/usr/bin/env bash',
  `${WSL_XDG_OPEN_MARKER} 1`,
  '# Installed by Switchboard (t3 setup): opens a link or file from WSL in its Windows program,',
  '# so a sign-in page opened here (T3 Code\'s Antigravity) shows in the Windows browser.',
  '# Remove the marker line above to keep your own changes; Switchboard then leaves this file alone.',
  'target="${1:-}"',
  '[ -n "$target" ] || { echo "usage: xdg-open <link or file>" >&2; exit 1; }',
  '[ -e "$target" ] && target="$(wslpath -w "$target")"',
  'opener="$(command -v rundll32.exe 2>/dev/null)"',
  '[ -n "$opener" ] || opener=/mnt/c/Windows/System32/rundll32.exe',
  'exec "$opener" url.dll,FileProtocolHandler "$target"',
  '',
].join('\n');

/** The ids of the enabled Antigravity entries in a T3 settings object. */
export function enabledAntigravityIds(settings) {
  return Object.entries(settings?.providerInstances ?? {})
    .filter(([, inst]) => inst?.driver === 'antigravity' && inst.enabled !== false)
    .map(([id]) => id);
}

/**
 * The target's T3 settings with one provider per lendable account, an "any account" provider,
 * and the quota hub, plus a list of what changed and what was left alone.
 *
 * - `wrappers` maps each `t3-claude-*` file already on the target to the account it names, so
 *   an entry made by hand earlier is adopted (its id, name, color and config folder kept)
 *   instead of being duplicated. Keeping the id matters: T3 binds each conversation to a
 *   provider id, and a new id would orphan every conversation on the old one.
 * - An entry pointing at `switchboard-lease` itself is the "any account" entry.
 * - A new entry leaves T3's config-folder field empty, so claude there uses the same settings,
 *   MCP servers and trusted folders as the plain `claude` command (a filled-in field makes T3
 *   set CLAUDE_CONFIG_DIR, which moves Claude's own config file). The account comes from the
 *   lent token either way.
 * - The quota hub entry Switchboard added before is moved to the new address when the broker's
 *   address changed, rather than a second one being added beside a dead one.
 * - Nothing is removed or disabled. A Claude entry that is not Switchboard's is reported,
 *   unless it is switched off.
 * - `layout` says where the target keeps its wrapper files (posixLayout unless given); this
 *   machine's own Windows T3 passes the layout from core/t3local.js.
 * Pure: returns the new settings object and never mutates `current`.
 */
export function mergeT3EnvironmentSettings(current, { home, accounts, wrappers = {}, hubUrl = null, codexAccounts = null, antigravity = false, layout = null } = {}) {
  if (!layout && (!home || !String(home).startsWith('/'))) throw new Error('the target home folder is required');
  const where = layout ?? posixLayout(home);
  const settings = current && typeof current === 'object' ? structuredClone(current) : {};
  const instances = settings.providerInstances && typeof settings.providerInstances === 'object'
    ? settings.providerInstances
    : {};
  settings.providerInstances = instances;
  const changes = [];
  const leftovers = [];
  const wrapperFiles = {}; // accountId -> wrapper file name to write
  const adoptedFiles = new Set(); // wrapper files that existed before and are rewritten

  const accountOf = (instance) => {
    const file = where.fileOf(instance?.config?.binaryPath);
    if (file === 'switchboard-lease') return '*';
    if (!file.startsWith(WRAPPER_PREFIX)) return null;
    if (wrappers[file]) return wrappers[file];
    const byName = accounts.find((a) => accountWrapperName(a.id) === file);
    return byName ? byName.id : null;
  };
  // T3 refuses a whole settings file holding a provider id over 64 characters.
  const newId = (base) => {
    const head = base.slice(0, 58);
    let id = head;
    for (let n = 2; id in instances; n += 1) id = `${head}_${n}`;
    return id;
  };

  const claimed = new Set();
  for (const account of accounts) {
    const adoptedId = Object.keys(instances).find((id) => !claimed.has(id)
      && instances[id]?.driver === 'claudeAgent' && accountOf(instances[id]) === account.id);
    if (adoptedId) {
      claimed.add(adoptedId);
      const inst = instances[adoptedId];
      const file = where.fileOf(inst.config.binaryPath);
      // A wrapper file name the scripts would refuse is not reused; the account gets the usual one.
      const usable = /^t3-claude-[A-Za-z0-9._-]+$/.test(file) ? file : accountWrapperName(account.id);
      wrapperFiles[account.id] = usable;
      if (usable === file && file in wrappers) adoptedFiles.add(file);
      const next = {
        ...inst,
        displayName: inst.displayName || `Claude - ${account.label} (Switchboard)`,
        ...(inst.accentColor || !account.color ? {} : { accentColor: account.color }),
        config: { ...inst.config, binaryPath: where.binaryPath(usable) },
      };
      if (JSON.stringify(next) !== JSON.stringify(inst)) {
        instances[adoptedId] = next;
        changes.push(`updated ${adoptedId} (${account.label})`);
      }
      continue;
    }
    const file = accountWrapperName(account.id);
    wrapperFiles[account.id] = file;
    if (file in wrappers) adoptedFiles.add(file);
    const id = newId(`claudeAgent_sb_${slug(account.id.replace(/^claude-/, ''))}`);
    claimed.add(id);
    instances[id] = {
      driver: 'claudeAgent',
      displayName: `Claude - ${account.label} (Switchboard)`,
      ...(account.color ? { accentColor: account.color } : {}),
      enabled: true,
      config: { binaryPath: where.binaryPath(file), homePath: where.claudeHome, customModels: [], launchArgs: '' },
    };
    changes.push(`added ${id} (${account.label})`);
  }

  const anyId = Object.keys(instances).find((id) => instances[id]?.driver === 'claudeAgent' && accountOf(instances[id]) === '*');
  if (!anyId) {
    const id = newId(ANY_ACCOUNT_INSTANCE_ID);
    claimed.add(id);
    instances[id] = {
      driver: 'claudeAgent',
      displayName: 'Claude - any account (Switchboard)',
      enabled: true,
      config: { binaryPath: where.binaryPath('switchboard-lease'), homePath: where.claudeHome, customModels: [], launchArgs: '' },
    };
    changes.push(`added ${id} (whichever account has the most room)`);
  } else {
    claimed.add(anyId);
  }

  // A switched-off entry runs nothing, so it is not reported: it is usually one turned off on
  // purpose and kept only for the conversations still bound to it.
  for (const [id, inst] of Object.entries(instances)) {
    if (inst?.driver !== 'claudeAgent' || claimed.has(id) || inst.enabled === false) continue;
    const who = accountOf(inst);
    leftovers.push({
      id,
      displayName: inst.displayName ?? id,
      note: who ? `points at the start script for "${who}", an account Switchboard cannot lend right now` : 'uses this machine\'s own Claude sign-in, not Switchboard',
    });
  }

  let hubId = null;
  if (hubUrl) {
    const sources = settings.usageLimitSources && typeof settings.usageLimitSources === 'object' ? settings.usageLimitSources : {};
    settings.usageLimitSources = sources;
    const sameUrl = Object.keys(sources).find((id) => sources[id]?.url === hubUrl);
    const ours = Object.keys(sources).find((id) => sources[id]?.kind === 'cliproxy' && sources[id]?.label === 'Switchboard');
    if (sameUrl) {
      hubId = sameUrl;
    } else if (ours) {
      hubId = ours;
      changes.push(`moved T3's usage source ${ours} from ${sources[ours].url} to ${hubUrl}`);
      sources[ours] = { ...sources[ours], url: hubUrl };
    } else {
      hubId = t3HubSourceId(hubUrl, sources);
      sources[hubId] = { kind: 'cliproxy', label: 'Switchboard', url: hubUrl, managementKey: MASKED_SECRET, enabled: true };
      changes.push(`added T3's usage source ${hubId}`);
    }
  }

  // Codex: one entry per account. The first is the plain entry on ~/.codex (T3's built-in
  // "codex"); an existing Codex entry with no shadow home is that one. Each further account is
  // the entry whose shadow home is its folder. Only missing entries are added; an existing one
  // keeps everything a person set on it.
  const onDefaultHome = (inst) => where.codexDefaultHomes.includes(String(inst.config?.homePath ?? '').trim());
  const claimedCodex = new Set();
  for (const acc of codexAccounts ?? []) {
    const shadowAbs = acc.shadow ? (acc.absHome ?? where.join(acc.relHome)) : '';
    const isMine = (inst) => inst?.driver === 'codex' && onDefaultHome(inst) && (acc.shadow
      ? [shadowAbs, `~/${acc.relHome}`].includes(String(inst.config?.shadowHomePath ?? ''))
      : !String(inst.config?.shadowHomePath ?? '').trim());
    const found = Object.keys(instances).find((id) => isMine(instances[id]));
    if (found) { claimedCodex.add(found); continue; }
    const id = !acc.shadow && !('codex' in instances) ? 'codex' : newId(`codex_sb_${slug(acc.id.replace(/^codex-/, ''))}`);
    claimedCodex.add(id);
    instances[id] = {
      driver: 'codex',
      ...(acc.shadow ? { displayName: `Codex - ${acc.label} (Switchboard)` } : {}),
      enabled: true,
      config: { binaryPath: 'codex', homePath: '', shadowHomePath: shadowAbs, launchArgs: '', customModels: [] },
    };
    changes.push(`added ${id} (Codex${acc.shadow ? `, ${acc.label}` : ''})`);
  }

  if (codexAccounts) {
    for (const [id, inst] of Object.entries(instances)) {
      if (inst?.driver !== 'codex' || claimedCodex.has(id) || inst.enabled === false) continue;
      leftovers.push({ id, displayName: inst.displayName ?? id, note: `a Codex entry on its own folder (${inst.config?.shadowHomePath || inst.config?.homePath || 'unknown'}); its sign-in is not checked` });
    }
  }

  // Antigravity: T3 shows a built-in entry that stays off until one is added, so the main
  // machine carries an added, enabled entry (antigravity_1). The same is added when the machine
  // has no Antigravity entry at all; one that is there, on or turned off, is left as it is.
  if (antigravity && !Object.values(instances).some((inst) => inst?.driver === 'antigravity')) {
    const id = newId('antigravity_1');
    instances[id] = { driver: 'antigravity', enabled: true };
    changes.push(`added ${id} (Antigravity)`);
  }

  return { settings, changes, leftovers, wrapperFiles, adoptedFiles: [...adoptedFiles], hubId };
}

// ---------------------------------------------------------------------------------------------
// Scripts that run on the target. Each prints `@@name=<base64>` lines, which parseMarkedOutput
// reads, so a login banner or a stray line from a profile cannot be mistaken for an answer.
// Every command that could read stdin is given /dev/null: the script itself arrives on stdin.

const B64 = (s) => Buffer.from(String(s ?? ''), 'utf8').toString('base64');
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const SCRIPT_HEAD = [
  'set -u',
  'emit() { printf "@@%s=%s\\n" "$1" "$(printf "%s" "$2" | base64 | tr -d "\\n")"; }',
];

/**
 * Facts about the target that the plan depends on. `brokerUrls` are tried in order with the
 * target's key. `defaultRoutePort` adds the default-route host on that port, which is Windows
 * only from inside WSL; on a LAN machine it is the router, and the key must never go there.
 */
export function inspectScript({ brokerUrls = [], defaultRoutePort = null, codexHomes = [], antigravity = false, wsl = false } = {}) {
  for (const h of codexHomes) if (!/^\.codex(-t3\/[a-z0-9_]+)?$/.test(h)) throw new Error(`unexpected Codex folder ${h}`);
  const urls = brokerUrls.map(shq).join(' ');
  const viaRoute = Number.isInteger(defaultRoutePort) ? ` \${gw:+"http://$gw:${defaultRoutePort}"}` : '';
  return [
    ...SCRIPT_HEAD,
    'emit home "$HOME"',
    'c=""; [ -x "$HOME/.local/bin/claude" ] && c="$HOME/.local/bin/claude"',
    'if [ -z "$c" ]; then for x in $(which -a claude 2>/dev/null); do case "$x" in /mnt/*|*/t3-claude-*|*/switchboard-lease) ;; *) c="$x"; break ;; esac; done; fi',
    'emit claude "$c"',
    // Run, not looked up, exactly as the lease wrapper decides (a shim on PATH may not run).
    'if node -e 0 >/dev/null 2>&1; then emit json node; elif python3 -I -c 0 >/dev/null 2>&1; then emit json python3; else emit json none; fi',
    // GNU tools these scripts rely on; a machine without one is refused, not half set up
    // (without sha256sum the settings guard would compare two empty hashes and pass).
    'miss=""; for t in base64 sha256sum mktemp timeout cp; do command -v "$t" >/dev/null 2>&1 || miss="$miss $t"; done; emit missing "$miss"',
    'command -v curl >/dev/null 2>&1 && emit curl yes || emit curl no',
    'p="$HOME/.local/bin/switchboard-lease"',
    'if [ -L "$p" ]; then emit lease "symlink:$(readlink -f "$p")"; elif [ -f "$p" ]; then emit lease "file:$(sha256sum "$p" | cut -d" " -f1)"; else emit lease missing; fi',
    'mp="$HOME/.local/bin/switchboard-mcp.mjs"',
    'if [ -L "$mp" ]; then emit mcpforwarder "symlink:$(readlink -f "$mp")"; elif [ -f "$mp" ]; then emit mcpforwarder "file:$(sha256sum "$mp" | cut -d" " -f1)"; else emit mcpforwarder missing; fi',
    'kf="$HOME/.config/switchboard/client-key"',
    'gw="$(ip route 2>/dev/null | awk \'/default/ {print $3; exit}\')"',
    // The key's hash, never the key, so a key that is kept can be matched to the stored key it is.
    `if [ -r "$kf" ]; then emit key present; k="$(head -n1 "$kf" | tr -d '\\r')"; emit keysha "$(printf '%s' "$k" | sha256sum | cut -d" " -f1)"; else emit key missing; k="sb-key-none"; fi`,
    `for u in ${urls}${viaRoute}; do`,
    // curl reads its config (the key) from the pipe; a </dev/null here would replace the pipe
    // and send no key at all, so every key looked refused (found on the first live run).
    `  code="$(printf 'header = "Authorization: Bearer %s"\\n' "$k" | curl -s -o /dev/null -w '%{http_code}' --max-time 5 -K - "$u/v1/info" 2>/dev/null)"`,
    '  emit "probe" "$u $code"',
    '  case "$code" in 200|401|403) break ;; esac',
    'done',
    'emit brokerfile "$(head -n1 "$HOME/.config/switchboard/broker-url" 2>/dev/null)"',
    's="$HOME/.t3/userdata/settings.json"',
    '[ -d "$HOME/.t3/userdata" ] && emit t3 yes || emit t3 no',
    // The text and its hash come from one copy, so a save by T3 between the two reads cannot
    // pair an old text with a new hash.
    'if [ -f "$s" ]; then st="$(mktemp)"; cp "$s" "$st"; emit settings "$(cat "$st")"; emit settingssha "$(sha256sum "$st" | cut -d" " -f1)"; rm -f "$st"; else emit settingssha none; fi',
    // The wrapper text comes back whole (they are a few lines) and is read here, not with sed.
    'for w in "$HOME"/.local/bin/t3-claude-*; do [ -f "$w" ] || continue; emit wrapper "$(basename "$w")"$\'\\n\'"$(head -c 4096 "$w")"; done',
    'for f in "$HOME"/.t3/userdata/secrets/usage-limit-source-*.bin; do [ -f "$f" ] && emit hubsecret "$(basename "$f")"; done',
    // A codex seen through WSL interop (/mnt/...) is the Windows one, not installed here.
    // T3 finds programs through the login shell's PATH, which a plain `bash -s` lacks, so the
    // usual install places are tried first, then PATH without the Windows copy WSL adds, then
    // the login shell.
    'cx=""; [ -x "$HOME/.local/bin/codex" ] && cx="$HOME/.local/bin/codex"',
    'if [ -z "$cx" ]; then for x in $(which -a codex 2>/dev/null); do case "$x" in /mnt/*) ;; *) cx="$x"; break ;; esac; done; fi',
    'if [ -z "$cx" ]; then x="$(timeout 10 "${SHELL:-bash}" -lc "command -v codex" </dev/null 2>/dev/null | tail -n1)"; case "$x" in /*) case "$x" in /mnt/*) ;; *) cx="$x" ;; esac ;; esac; fi',
    'emit codexbin "$cx"',
    // Each account's sign-in is asked of Codex itself, in the folder that account uses.
    // Codex refuses a CODEX_HOME that does not exist, and a folder that is not there has no
    // sign-in. "Not logged in" is the only answer read as signed out; anything else (a broken
    // config, a timeout) is reported as unknown rather than guessed.
    ...codexHomes.map((h) => `if [ -n "$cx" ]; then if [ ! -d "$HOME/${h}" ]; then emit codexstatus '${h} not-signed-in'; else o="$(CODEX_HOME="$HOME/${h}" timeout 15 "$cx" login status </dev/null 2>&1)"; c=$?; if [ $c = 0 ]; then emit codexstatus '${h} signed-in'; elif printf '%s' "$o" | grep -qi 'not logged in'; then emit codexstatus '${h} not-signed-in'; else emit codexstatus "${h} unknown"; fi; fi; fi`),
    // T3 keeps its own Antigravity sign-in in a private profile per entry, apart from the agy
    // command's. Each non-empty token file is named with its profile; which file counts depends
    // on the program T3 runs now (ANTIGRAVITY_TOKEN_FILES), so the file names in its active
    // version folder come back too.
    `for p in "$HOME"/.t3/userdata/providers/antigravity/*/antigravity-acp; do for f in ${Object.values(ANTIGRAVITY_TOKEN_FILES).join(' ')}; do [ -s "$p/$f" ] && emit agtoken "$(basename "$(dirname "$p")")/$f"; done; done`,
    `for a in "$HOME"/.t3/tools/antigravity-acp/*/active.json; do [ -r "$a" ] || continue; id="$(grep -o '[0-9a-f]\\{16,\\}' "$a" | head -n1)"; v="$(dirname "$a")/versions/$id"; [ -n "$id" ] && [ -d "$v" ] && emit agactive "$(ls -A "$v" | tr '\\n' ' ')"; done`,
    // T3 installs its own Antigravity program per machine (from that environment's provider
    // settings); until it has, there is nothing to sign in to.
    'r=no; for v in "$HOME"/.t3/tools/antigravity-acp/*/versions/*; do [ -d "$v" ] && r=yes && break; done; emit agruntime "$r"',
    // The browser opener a WSL sign-in needs (WSL_XDG_OPEN_SCRIPT): Switchboard's (with its
    // hash), someone else's, or none. Our place is looked at first because `wsl.exe --exec`
    // leaves ~/.local/bin off PATH; a Windows program seen through /mnt does not count.
    ...(wsl ? [
      `xo="$HOME/.local/bin/xdg-open"; if [ ! -L "$xo" ] && [ -f "$xo" ] && grep -q '^${WSL_XDG_OPEN_MARKER}' "$xo"; then emit xdgopen "ours $(sha256sum "$xo" | cut -d" " -f1)"; elif [ -e "$xo" ] || [ -L "$xo" ]; then emit xdgopen "other $xo"; else o=""; for x in $(which -a xdg-open 2>/dev/null); do case "$x" in /mnt/*) ;; *) o="$x"; break ;; esac; done; if [ -n "$o" ]; then emit xdgopen "other $o"; else emit xdgopen none; fi; fi`,
    ] : []),
    ...(antigravity ? nodeProbeLines({ wsl }) : []),
    'emit done 1',
    '',
  ].join('\n');
}

/**
 * Whether Node.js is on the machine, asked only when Antigravity is in use (T3 cannot install or
 * run its Antigravity program without it). T3 reads its PATH from an interactive login shell, so
 * that is what is asked when node is not on the plain PATH: that is where nvm and similar tools
 * put it. The shell runs detached (setsid, so an interactive shell cannot stop waiting for a
 * terminal), bounded by timeout with a kill, writing to a file rather than a pipe (a job the
 * profile leaves running would hold a pipe open). Emits nodestate found, missing or unknown (the
 * shell did not answer in time, or failed): only "missing" leads to install advice. Inside WSL a
 * node seen through the Windows PATH (/mnt/...) is not the Linux one; elsewhere /mnt is an
 * ordinary folder. The OS family, read only when node is missing, picks the install command.
 */
function nodeProbeLines({ wsl = false } = {}) {
  const skip = wsl ? 'case "$x" in /mnt/*) continue ;; esac; ' : '';
  return [
    `nb=""; ns=missing; while IFS= read -r x; do ${skip}nb="$x"; break; done < <(which -a node 2>/dev/null)`,
    'if [ -z "$nb" ]; then',
    '  f="$(mktemp)"',
    '  if command -v setsid >/dev/null 2>&1; then setsid timeout -k 2 8 "${SHELL:-bash}" -ilc "command -v node" </dev/null >"$f" 2>/dev/null; c=$?',
    '  else timeout -k 2 8 "${SHELL:-bash}" -lc "command -v node" </dev/null >"$f" 2>/dev/null; c=$?; fi',
    `  x="$(grep '^/' "$f" | tail -n1)"; rm -f "$f"`,
    ...(wsl ? ['  case "$x" in /mnt/*) x="" ;; esac'] : []),
    '  if [ -n "$x" ]; then nb="$x"; elif [ "$c" != 1 ] && [ "$c" != 0 ]; then ns=unknown; fi',
    'fi',
    '[ -n "$nb" ] && ns=found',
    'emit nodestate "$ns"',
    `if [ "$ns" = missing ]; then os=""; [ -r /etc/os-release ] && os="$(. /etc/os-release 2>/dev/null; printf "%s %s" "\${ID:-}" "\${ID_LIKE:-}")"; emit osfamily "$os"; fi`,
  ];
}

/** `@@name=<base64>` lines into { name: value } (repeated names into arrays where listed). */
export function parseMarkedOutput(text, repeated = []) {
  const out = {};
  for (const r of repeated) out[r] = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    // Matched at the end of the line, so text a login script printed with no newline before
    // the first mark (a terminal title, say) cannot hide it.
    const m = /@@([A-Za-z0-9_.-]+)=([A-Za-z0-9+/=]*)$/.exec(line.trim());
    if (!m) continue;
    const value = Buffer.from(m[2], 'base64').toString('utf8');
    if (repeated.includes(m[1])) out[m[1]].push(value);
    else out[m[1]] = value;
  }
  return out;
}

/** The inspect output as a plain object the planner reads. */
export function parseInspect(text) {
  const raw = parseMarkedOutput(text, ['probe', 'wrapper', 'hubsecret', 'codexstatus', 'agtoken', 'agactive']);
  if (raw.done !== '1') return null;
  const probes = raw.probe.map((p) => {
    const [url, code] = p.split(' ');
    return { url, code: Number(code) || 0 };
  });
  const answered = probes.find((p) => [200, 401, 403].includes(p.code)) ?? null;
  const wrappers = {};
  const wrapperTexts = {};
  for (const w of raw.wrapper) {
    const nl = w.indexOf('\n');
    const file = (nl >= 0 ? w.slice(0, nl) : w).trim();
    if (!file) continue;
    wrapperTexts[file] = nl >= 0 ? w.slice(nl + 1) : '';
    wrappers[file] = wrapperAccountId(wrapperTexts[file]);
  }
  let settings = null;
  let settingsError = null;
  if (raw.settingssha !== 'none') {
    if (!raw.settingssha) settingsError = 'its hash could not be read';
    else {
      try { settings = JSON.parse(raw.settings ?? ''); } catch (e) { settingsError = String(e.message || e); }
    }
  }
  // More than one platform folder is possible in principle; one on the old program is enough
  // to make the old file count.
  const agStore = raw.agactive.map((v) => antigravityTokenStore(v.trim().split(/\s+/))).reduce((a, s) => (a === 'old' || s === 'old' ? 'old' : a ?? s), null);
  return {
    home: raw.home,
    claude: raw.claude || null,
    json: raw.json,
    curl: raw.curl === 'yes',
    lease: raw.lease,
    mcpForwarder: raw.mcpforwarder ?? 'missing',
    key: raw.key,
    keySha: /^[0-9a-f]{64}$/.test(raw.keysha ?? '') ? raw.keysha : null,
    broker: answered,
    probes,
    brokerFile: raw.brokerfile || null,
    t3: raw.t3 === 'yes',
    settings,
    settingsError,
    settingsSha: raw.settingssha,
    wrappers,
    wrapperTexts,
    hubSecrets: raw.hubsecret,
    codexBin: raw.codexbin || null,
    codexStatus: Object.fromEntries(raw.codexstatus.map((v) => v.split(' '))),
    antigravityTokenProfiles: signedInAntigravityProfiles(
      raw.agtoken.map((v) => ({ profile: v.slice(0, v.lastIndexOf('/')), file: v.slice(v.lastIndexOf('/') + 1) })),
      agStore,
    ),
    // Which token file the program T3 runs there reads ('old', 'new'), or null when unknown.
    antigravityTokenStore: agStore,
    antigravityRuntime: raw.agruntime == null ? null : raw.agruntime === 'yes',
    // The WSL browser opener: { state: 'ours', sha } | { state: 'other', path } | { state: 'none' },
    // or null when it was not asked about (not WSL).
    xdgOpen: raw.xdgopen == null ? null
      : raw.xdgopen.startsWith('ours ') ? { state: 'ours', sha: raw.xdgopen.slice(5).trim() }
        : raw.xdgopen.startsWith('other ') ? { state: 'other', path: raw.xdgopen.slice(6).trim() }
          : { state: 'none' },
    // found, missing or unknown; null when Node.js was not asked about. Only "missing" leads to
    // install advice, so a check that could not tell never becomes a definite answer.
    nodeState: raw.nodestate ?? null,
    osFamily: raw.osfamily ?? '',
    missingTools: String(raw.missing ?? '').trim().split(/\s+/).filter(Boolean),
  };
}

/**
 * The script that writes the plan. Files are written to a temp name and renamed. The T3
 * settings file goes last, after everything its entries point at exists, and only if it still
 * has the content the plan was made from (T3 may have saved it meanwhile); otherwise it prints
 * `@@conflict` and the caller plans again. The old settings file is kept next to it.
 */
const PUT_LINES = [
  'umask 077',
  'fail() { emit error "$1"; exit 1; }',
  'put() { # put <path> <mode> <base64>',
  '  local d t; d="$(dirname "$1")"; mkdir -p "$d" || fail "cannot create $d"',
  '  t="$(mktemp "$d/.switchboard.XXXXXX")" || fail "cannot write in $d"',
  '  printf "%s" "$3" | base64 -d > "$t" || { rm -f "$t"; fail "cannot write $1"; }',
  '  chmod "$2" "$t" && mv -f "$t" "$1" || { rm -f "$t"; fail "cannot replace $1"; }',
  '}',
];

const CODEX_REL_HOME = /^\.codex(-t3\/[a-z0-9_]+)?$/;
const CODEX_ACCOUNT_ID = /^[A-Za-z0-9_-]+$/;
const PROFILE_NAME = /^[0-9a-f]{64}$/;

/**
 * Lines that put lent sign-ins in place (core/sign-in-lend.js), each reported with `@@codexlend`
 * or `@@aglend` and the folder or profile it was for.
 *
 * Codex: `codex` is [{ relHome, accountId, text }]. A copy goes in only where there is no
 * sign-in yet or where the one there is already a lent copy. Any sign-in with a real renewal
 * key is left alone (`kept-own`): it may be a colleague's (on a ChatGPT Team plan everyone in
 * the workspace has the same account id), and through a link it may even be this computer's
 * own folder (WSL's ~/.codex linked to the Windows one), which a lent copy would sign out. A
 * file, or a folder, that resolves into Windows (/mnt/...) is never written (`kept-link`).
 * A copy identical to the one there is not written again (`unchanged`).
 *
 * Antigravity: `antigravity` is { profiles, text }. The sign-in is written only into a profile
 * that has none: one there may be another Google account, and is never replaced.
 */
export function lendScriptLines({ codex = [], antigravity = null } = {}) {
  const lines = [];
  for (const c of codex) {
    if (!CODEX_REL_HOME.test(String(c.relHome ?? ''))) throw new Error(`unexpected Codex folder ${c.relHome}`);
    if (!CODEX_ACCOUNT_ID.test(String(c.accountId ?? ''))) throw new Error('unexpected ChatGPT account id');
    lines.push(
      `f="$HOME/${c.relHome}/auth.json"; r="$(readlink -m "$f")"`,
      `if [ -L "$f" ] || case "$r" in /mnt/*) true ;; *) false ;; esac; then emit codexlend ${shq(`${c.relHome} kept-link`)};`,
      `elif [ ! -s "$f" ] || grep -q ${shq(LENT_CODEX_REFRESH_TOKEN)} "$f"; then`,
      `  if [ -s "$f" ] && [ "$(sha256sum "$f" | cut -d" " -f1)" = ${shq(sha256(c.text))} ]; then emit codexlend ${shq(`${c.relHome} unchanged`)};`,
      `  else put "$f" 600 ${shq(B64(c.text))}; emit codexlend ${shq(`${c.relHome} written`)}; fi`,
      `else emit codexlend ${shq(`${c.relHome} kept-own`)}; fi`,
    );
  }
  if (antigravity?.text) {
    for (const p of antigravity.profiles ?? []) {
      if (!PROFILE_NAME.test(String(p))) throw new Error('unexpected Antigravity folder name');
      lines.push(
        `f="$HOME/.t3/userdata/providers/antigravity/${p}/antigravity-acp/${ANTIGRAVITY_TOKEN_FILES.new}"`,
        `if [ -s "$f" ] || [ -L "$f" ]; then emit aglend ${shq(`${p} kept`)}; else put "$f" 600 ${shq(B64(antigravity.text))}; emit aglend ${shq(`${p} written`)}; fi`,
      );
    }
  }
  return lines;
}

/** A script that only puts lent Codex sign-ins in place: the regular round from this computer. */
export function codexLendScript(codex) {
  return [...SCRIPT_HEAD, ...PUT_LINES, ...lendScriptLines({ codex }), 'emit done 1', ''].join('\n');
}

/** What a lend script reported: { codex: { relHome: state }, antigravity: { profile: state } }. */
export function parseLendOutput(text) {
  const raw = parseMarkedOutput(text, ['codexlend', 'aglend']);
  const split = (list) => Object.fromEntries(list.map((v) => {
    const sp = v.indexOf(' ');
    return sp < 0 ? [v, ''] : [v.slice(0, sp), v.slice(sp + 1).trim()];
  }));
  return { done: raw.done === '1', error: raw.error ?? null, codex: split(raw.codexlend), antigravity: split(raw.aglend) };
}

function posixMcpClientSyncNodeCode(spec) {
  const cfgJson = JSON.stringify({
    codexHomes: spec.codexHomes ?? [],
    antigravityProfiles: spec.antigravityProfiles ?? [],
    antigravityEnabled: Boolean(spec.antigravityEnabled),
    backupSuffix: spec.backupSuffix || 'bak',
  });
  return `
const fs = require('node:fs');
const path = require('node:path');
const home = process.env.HOME;
if (!home) { console.log('0 0'); process.exit(0); }
const cfg = ${cfgJson};
const forwarder = path.join(home, '.local', 'bin', 'switchboard-mcp.mjs');
let updated = 0;
let repaired = 0;

function writeWithBackup(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    const bak = file + '.' + cfg.backupSuffix;
    try { fs.copyFileSync(file, bak); } catch {}
    try {
      const base = path.basename(file) + '.bak-';
      const old = fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith(base)).sort().slice(0, -3);
      for (const n of old) { try { fs.unlinkSync(path.join(path.dirname(file), n)); } catch {} }
    } catch {}
  }
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function upsertJson(file, rootKey, entry, repairEmpty) {
  let raw = '';
  if (fs.existsSync(file)) {
    const st = fs.statSync(file);
    if (!st.isFile()) return;
    raw = fs.readFileSync(file, 'utf8');
    if ((st.size === 0 || !raw.trim()) && repairEmpty) {
      writeWithBackup(file, JSON.stringify({ [rootKey]: {} }, null, 2) + '\\n');
      raw = fs.readFileSync(file, 'utf8');
      repaired += 1;
    } else if (!raw.trim()) {
      return;
    }
  }
  let doc = {};
  if (raw.trim()) {
    try { doc = JSON.parse(raw); } catch { return; }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return;
  }
  const map = doc[rootKey];
  if (map !== undefined && (!map || typeof map !== 'object' || Array.isArray(map))) return;
  const cur = map && map.switchboard;
  if (cur && JSON.stringify(cur) === JSON.stringify(entry)) return;
  const next = { ...doc, [rootKey]: { ...(map || {}), switchboard: entry } };
  writeWithBackup(file, JSON.stringify(next, null, 2) + '\\n');
  updated += 1;
}

function upsertToml(file) {
  let raw = '';
  if (fs.existsSync(file)) {
    const st = fs.statSync(file);
    if (!st.isFile()) return;
    raw = fs.readFileSync(file, 'utf8');
  }
  const block = '[mcp_servers.switchboard]\\ncommand = "node"\\nargs = [' + JSON.stringify(forwarder) + ']\\n';
  const lines = raw.split(/\\r?\\n/);
  const kept = [];
  const existing = [];
  let mine = false;
  for (const line of lines) {
    const h = line.match(/^\\s*\\[(.+)\\]\\s*$/);
    if (h) {
      const m = h[1].trim().match(/^mcp_servers\\.(.+)$/);
      const seg = m ? m[1].trim().replace(/^["']|["']$/g, '').split('.')[0] : '';
      mine = seg === 'switchboard';
    }
    if (mine) existing.push(line);
    else kept.push(line);
  }
  while (existing.length && !existing[existing.length - 1].trim()) existing.pop();
  if (existing.length && (existing.join('\\n') + '\\n') === block) return;
  const body = kept.join('\\n').replace(/\\n{3,}/g, '\\n\\n').replace(/\\s+$/, '');
  const next = (body ? body + '\\n\\n' : '') + block;
  writeWithBackup(file, next);
  updated += 1;
}

const uniq = (arr) => [...new Set(arr)];

// 1. Claude homes
const claudeFiles = [path.join(home, '.claude.json')];
try {
  for (const d of fs.readdirSync(home, { withFileTypes: true })) {
    if (d.isDirectory() && d.name.startsWith('.claude')) {
      claudeFiles.push(path.join(home, d.name, '.claude.json'));
    }
  }
} catch {}
for (const f of uniq(claudeFiles)) {
  upsertJson(f, 'mcpServers', { type: 'stdio', command: 'node', args: [forwarder] }, false);
}

// 2. Codex homes
const codexFiles = [];
if (fs.existsSync(path.join(home, '.codex')) || cfg.codexHomes.includes('.codex')) {
  codexFiles.push(path.join(home, '.codex', 'config.toml'));
}
for (const rel of cfg.codexHomes) {
  if (/^\\.codex(-t3\\/[a-z0-9_]+)?$/.test(rel)) codexFiles.push(path.join(home, rel, 'config.toml'));
}
try {
  for (const d of fs.readdirSync(path.join(home, '.codex-t3'), { withFileTypes: true })) {
    if (d.isDirectory()) codexFiles.push(path.join(home, '.codex-t3', d.name, 'config.toml'));
  }
} catch {}
for (const f of uniq(codexFiles)) upsertToml(f);

// 3. Antigravity
const agRoot = home + '/.t3/userdata/providers/antigravity';
const agProfs = new Set(cfg.antigravityProfiles);
try {
  for (const d of fs.readdirSync(agRoot, { withFileTypes: true })) {
    if (d.isDirectory()) agProfs.add(d.name);
  }
} catch {}
const agFiles = [];
if (cfg.antigravityEnabled || agProfs.size > 0 || fs.existsSync(path.join(home, '.gemini'))) {
  agFiles.push(path.join(home, '.gemini', 'config', 'mcp_config.json'));
}
if (fs.existsSync(path.join(home, '.gemini', 'antigravity-ide'))) {
  agFiles.push(path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json'));
}
for (const p of agProfs) agFiles.push(path.join(agRoot, p, 'config', 'mcp_config.json'));
for (const f of uniq(agFiles)) {
  upsertJson(f, 'mcpServers', { command: 'node', args: [forwarder], disabled: false }, true);
}

// 4. Junie and VS Code where installed
if (fs.existsSync(path.join(home, '.junie'))) {
  upsertJson(path.join(home, '.junie', 'mcp', 'mcp.json'), 'mcpServers', { command: 'node', args: [forwarder] }, false);
}
for (const codeDir of [path.join(home, '.config', 'Code'), path.join(home, 'Library', 'Application Support', 'Code')]) {
  if (fs.existsSync(codeDir)) {
    upsertJson(path.join(codeDir, 'User', 'mcp.json'), 'servers', { type: 'stdio', command: 'node', args: [forwarder] }, false);
  }
}

console.log(updated + ' ' + repaired);
`.trim();
}

function posixMcpClientSyncPythonCode(spec) {
  const cfgJson = JSON.stringify({
    codexHomes: spec.codexHomes ?? [],
    antigravityProfiles: spec.antigravityProfiles ?? [],
    antigravityEnabled: Boolean(spec.antigravityEnabled),
    backupSuffix: spec.backupSuffix || 'bak',
  });
  return `
import json, os, re, shutil
home = os.environ.get('HOME', '')
if not home:
    print('0 0')
    raise SystemExit(0)
cfg = json.loads(${JSON.stringify(cfgJson)})
forwarder = os.path.join(home, '.local', 'bin', 'switchboard-mcp.mjs')
updated = 0
repaired = 0

def write_with_backup(file_path, text):
    d = os.path.dirname(file_path)
    os.makedirs(d, exist_ok=True)
    if os.path.exists(file_path):
        try: shutil.copy2(file_path, file_path + '.' + cfg['backupSuffix'])
        except Exception: pass
        try:
            pref = os.path.basename(file_path) + '.bak-'
            baks = sorted([n for n in os.listdir(d) if n.startswith(pref)])
            for n in baks[:-3]:
                try: os.unlink(os.path.join(d, n))
                except Exception: pass
        except Exception: pass
    tmp = file_path + '.tmp-' + str(os.getpid())
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(tmp, file_path)

def upsert_json(file_path, root_key, entry, repair_empty):
    global updated, repaired
    raw = ''
    if os.path.exists(file_path):
        if not os.path.isfile(file_path): return
        with open(file_path, 'r', encoding='utf-8') as f:
            raw = f.read()
        if (os.path.getsize(file_path) == 0 or not raw.strip()) and repair_empty:
            write_with_backup(file_path, json.dumps({root_key: {}}, indent=2) + '\\n')
            with open(file_path, 'r', encoding='utf-8') as f:
                raw = f.read()
            repaired += 1
        elif not raw.strip():
            return
    doc = {}
    if raw.strip():
        try: doc = json.loads(raw)
        except Exception: return
        if not isinstance(doc, dict): return
    mp = doc.get(root_key)
    if mp is not None and not isinstance(mp, dict): return
    if isinstance(mp, dict) and mp.get('switchboard') == entry: return
    nxt = dict(doc)
    nxt_map = dict(mp or {})
    nxt_map['switchboard'] = entry
    nxt[root_key] = nxt_map
    write_with_backup(file_path, json.dumps(nxt, indent=2) + '\\n')
    updated += 1

def upsert_toml(file_path):
    global updated
    raw = ''
    if os.path.exists(file_path):
        if not os.path.isfile(file_path): return
        with open(file_path, 'r', encoding='utf-8') as f:
            raw = f.read()
    block = '[mcp_servers.switchboard]\\ncommand = "node"\\nargs = [' + json.dumps(forwarder) + ']\\n'
    kept, existing, mine = [], [], False
    for line in raw.splitlines():
        m = re.match(r'^\\s*\\[(.+)\\]\\s*$', line)
        if m:
            tm = re.match(r'^mcp_servers\\.(.+)$', m.group(1).strip())
            seg = tm.group(1).strip().strip('"\\\'').split('.')[0] if tm else ''
            mine = (seg == 'switchboard')
        if mine: existing.append(line)
        else: kept.append(line)
    while existing and not existing[-1].strip(): existing.pop()
    if existing and ('\\n'.join(existing) + '\\n') == block: return
    body = re.sub(r'\\n{3,}', '\\n\\n', '\\n'.join(kept)).rstrip()
    nxt = (body + '\\n\\n' if body else '') + block
    write_with_backup(file_path, nxt)
    updated += 1

def uniq(seq):
    seen = set()
    out = []
    for x in seq:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out

claude_files = [os.path.join(home, '.claude.json')]
try:
    for n in os.listdir(home):
        p = os.path.join(home, n)
        if n.startswith('.claude') and os.path.isdir(p):
            claude_files.append(os.path.join(p, '.claude.json'))
except Exception: pass
for f in uniq(claude_files):
    upsert_json(f, 'mcpServers', {'type': 'stdio', 'command': 'node', 'args': [forwarder]}, False)

codex_files = []
if os.path.isdir(os.path.join(home, '.codex')) or '.codex' in cfg['codexHomes']:
    codex_files.append(os.path.join(home, '.codex', 'config.toml'))
for rel in cfg['codexHomes']:
    if re.match(r'^\\.codex(-t3/[a-z0-9_]+)?$', rel):
        codex_files.append(os.path.join(home, rel, 'config.toml'))
t3c = os.path.join(home, '.codex-t3')
if os.path.isdir(t3c):
    for n in os.listdir(t3c):
        if os.path.isdir(os.path.join(t3c, n)):
            codex_files.append(os.path.join(t3c, n, 'config.toml'))
for f in uniq(codex_files): upsert_toml(f)

ag_root = home + '/.t3/userdata/providers/antigravity'
ag_profs = set(cfg['antigravityProfiles'])
if os.path.isdir(ag_root):
    for n in os.listdir(ag_root):
        if os.path.isdir(os.path.join(ag_root, n)): ag_profs.add(n)
ag_files = []
if cfg['antigravityEnabled'] or ag_profs or os.path.isdir(os.path.join(home, '.gemini')):
    ag_files.append(os.path.join(home, '.gemini', 'config', 'mcp_config.json'))
if os.path.isdir(os.path.join(home, '.gemini', 'antigravity-ide')):
    ag_files.append(os.path.join(home, '.gemini', 'antigravity-ide', 'mcp_config.json'))
for p in sorted(ag_profs):
    ag_files.append(os.path.join(ag_root, p, 'config', 'mcp_config.json'))
for f in uniq(ag_files):
    upsert_json(f, 'mcpServers', {'command': 'node', 'args': [forwarder], 'disabled': False}, True)

if os.path.isdir(os.path.join(home, '.junie')):
    upsert_json(os.path.join(home, '.junie', 'mcp', 'mcp.json'), 'mcpServers', {'command': 'node', 'args': [forwarder]}, False)
for cd in [os.path.join(home, '.config', 'Code'), os.path.join(home, 'Library', 'Application Support', 'Code')]:
    if os.path.isdir(cd):
        upsert_json(os.path.join(cd, 'User', 'mcp.json'), 'servers', {'type': 'stdio', 'command': 'node', 'args': [forwarder]}, False)

print(f'{updated} {repaired}')
`.trim();
}

export function applyScript({
  key = null,
  brokerUrl = null,
  brokerPort = null,
  leaseScript = null,
  mcpForwarderScript = null,
  mcpClientSync = null,
  replaceSymlink = false,
  wrappers = [],
  settingsText = null,
  expectSha = null,
  backupSuffix = 'before-switchboard',
  hubSecretFile = null,
  xdgOpenScript = null,
  lend = null,
} = {}) {
  const lines = [
    ...SCRIPT_HEAD,
    ...PUT_LINES,
    'conf="$HOME/.config/switchboard"; bin="$HOME/.local/bin"',
  ];
  if (key) lines.push(`put "$conf/client-key" 600 ${shq(B64(`${key}\n`))}`, 'emit key written');
  if (brokerUrl) lines.push(`put "$conf/broker-url" 644 ${shq(B64(`${brokerUrl}\n`))}`, 'emit brokerurl written');
  if (brokerPort != null) {
    if (!Number.isInteger(brokerPort)) throw new Error('the lending port must be a number');
    lines.push(`put "$conf/broker-port" 644 ${shq(B64(`${brokerPort}\n`))}`, 'emit brokerport written');
  }
  if (leaseScript) {
    lines.push(
      'p="$bin/switchboard-lease"',
      `if [ -L "$p" ] && [ ${replaceSymlink ? 1 : 0} = 0 ]; then emit lease "symlink-kept $(readlink -f "$p")";`,
      `else [ -L "$p" ] && rm -f "$p"; put "$p" 755 ${shq(B64(leaseScript))}; emit lease written; fi`,
    );
  }
  if (mcpForwarderScript) {
    lines.push(
      'mp="$bin/switchboard-mcp.mjs"',
      `if [ -L "$mp" ] && [ ${replaceSymlink ? 1 : 0} = 0 ]; then emit mcpforwarder "symlink-kept $(readlink -f "$mp")";`,
      `else [ -L "$mp" ] && rm -f "$mp"; put "$mp" 755 ${shq(B64(mcpForwarderScript))}; emit mcpforwarder written; fi`,
    );
  }
  if (mcpClientSync) {
    const jsB64 = B64(posixMcpClientSyncNodeCode(mcpClientSync));
    const pyB64 = B64(posixMcpClientSyncPythonCode(mcpClientSync));
    lines.push(
      'mcpres=""',
      `if node -e 0 >/dev/null 2>&1; then mcpres="$(printf '%s' ${shq(jsB64)} | base64 -d | node - </dev/null 2>/dev/null)";`,
      `elif python3 -I -c 0 >/dev/null 2>&1; then mcpres="$(printf '%s' ${shq(pyB64)} | base64 -d | python3 -I - </dev/null 2>/dev/null)"; fi`,
      '[ -n "$mcpres" ] && emit mcpsync "$mcpres"',
    );
  }
  for (const w of wrappers) {
    if (!/^t3-claude-[A-Za-z0-9._-]+$/.test(w.file)) throw new Error(`unexpected start script name ${w.file}`);
    // A wrapper someone wrote by hand may carry more than the account (flags, CLAUDE_BIN), so a
    // copy is kept next to it before it is replaced.
    if (w.backup) lines.push(`[ -f "$bin/${w.file}" ] && cp -p "$bin/${w.file}" "$bin/${w.file}.${backupSuffix}" && emit wrapperbackup ${shq(`${w.file}.${backupSuffix}`)}`);
    lines.push(`put "$bin/${w.file}" 755 ${shq(B64(w.text))}`, `emit wrapper ${shq(w.file)}`);
  }
  if (xdgOpenScript) {
    // Written only where the inspection found none, or Switchboard's own: the check is made
    // again here, so a file someone put there since is still left alone.
    lines.push(
      'xo="$bin/xdg-open"',
      `if [ -L "$xo" ] || { [ -e "$xo" ] && ! grep -q '^${WSL_XDG_OPEN_MARKER}' "$xo"; }; then emit xdgopen kept; else put "$xo" 755 ${shq(B64(xdgOpenScript))}; emit xdgopen written; fi`,
    );
  }
  if (hubSecretFile) {
    if (!/^usage-limit-source-[A-Za-z0-9_-]+\.bin$/.test(hubSecretFile)) throw new Error('unexpected name for the usage key file');
    lines.push(
      'sd="$HOME/.t3/userdata/secrets"; hf="$sd/' + hubSecretFile + '"',
      // The hub key follows the client key on the machine: a key that was since replaced or
      // revoked would leave T3's quota view refused with no sign of why (found on a live run).
      'if [ -r "$conf/client-key" ]; then',
      '  want="$(head -n1 "$conf/client-key" | tr -d "\\r\\n")"; have=""; [ -f "$hf" ] && have="$(cat "$hf")"',
      '  if [ "$want" = "$have" ]; then emit hubsecret unchanged',
      '  else mkdir -p "$sd" && chmod 700 "$sd"; t="$(mktemp "$sd/.switchboard.XXXXXX")" && printf "%s" "$want" > "$t" && chmod 600 "$t" && mv -f "$t" "$hf" && emit hubsecret written || emit hubsecret failed; fi',
      'fi',
    );
  }
  // Before T3's settings, like every other file its entries rely on.
  if (lend) lines.push(...lendScriptLines(lend));
  if (settingsText != null) {
    lines.push(
      's="$HOME/.t3/userdata/settings.json"',
      'now="none"; [ -f "$s" ] && now="$(sha256sum "$s" | cut -d" " -f1)"',
      `if [ "$now" != ${shq(expectSha ?? 'none')} ]; then emit conflict 1; exit 3; fi`,
      `if [ -f "$s" ]; then b="$s.${backupSuffix}"; cp -p "$s" "$b" || fail "cannot back up $s"; emit backup "$b"; fi`,
      `put "$s" 600 ${shq(B64(settingsText))}`,
      'emit settings written',
    );
  }
  lines.push('emit done 1', '');
  return lines.join('\n');
}

/**
 * One tiny borrowed run per wrapper, to prove the whole path end to end. Waits for the broker
 * to accept the key first, because a key created a moment ago reaches the running tray only
 * when it next reads its settings (about a second).
 */
export function proveScript(wrapperFiles = [], { timeoutSeconds = 150, model = 'haiku' } = {}) {
  // From the home folder: wsl.exe starts in the caller's folder, and a project there (its hooks,
  // its MCP servers) would otherwise run with the lent token.
  const lines = [...SCRIPT_HEAD, 'cd "$HOME" || exit 1', 'bin="$HOME/.local/bin"'];
  for (const file of wrapperFiles) {
    if (!/^(t3-claude-[A-Za-z0-9._-]+|switchboard-lease)$/.test(file)) throw new Error(`unexpected start script name ${file}`);
    lines.push(
      `out="$(timeout ${Number(timeoutSeconds)} "$bin/${file}" -p ${shq(PROOF_PROMPT)} --model ${shq(model)} </dev/null 2>&1)"; code=$?`,
      `emit ${shq(`prove.${file}`)} "$code $(printf "%s" "$out" | tail -c 600)"`,
    );
  }
  lines.push('emit done 1', '');
  return lines.join('\n');
}

/**
 * prove output into [{ file, ok, cooling, code, detail }]. A run is ok when it exited 0 and said
 * ok. Exit 75 is the wrapper being told that the account cannot be lent right now. A setup only
 * proves accounts that are on the list and approved, so the causes it can meet are an account at
 * its limit and one whose sign-in on this computer has run out (and a Switchboard that does not
 * answer). It is reported as cooling rather than as a failure, and the words shown for it must
 * not claim that the setup is fine.
 */
export function parseProve(text, wrapperFiles = []) {
  const raw = parseMarkedOutput(text);
  return wrapperFiles.map((file) => {
    const v = raw[`prove.${file}`];
    if (v == null) return { file, ok: false, code: null, detail: 'no answer from the target' };
    const sp = v.indexOf(' ');
    const code = Number(sp >= 0 ? v.slice(0, sp) : v);
    const detail = (sp >= 0 ? v.slice(sp + 1) : '').trim();
    const said = detail.split(/\r?\n/).map((l) => l.trim().toLowerCase().replace(/[.!]$/, ''));
    return { file, ok: code === 0 && said.includes('ok'), cooling: code === 75, code, detail: detail.slice(-300) };
  });
}

// ---------------------------------------------------------------------------------------------
// Transport.

/** The program and arguments that run a bash script (fed on stdin) on the target. */
export function targetCommand(target) {
  if (target.kind === 'wsl') return { file: 'wsl.exe', args: ['-d', target.name, '--exec', 'bash', '-s'] };
  if (target.kind === 'ssh') {
    // BatchMode: key sign-in only. A password or host-key prompt would wait forever on a pipe.
    return { file: 'ssh', args: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', target.name, 'bash -s'] };
  }
  throw new Error(`unknown environment kind ${target.kind}`);
}

export function runScript(target, script, { spawnImpl = spawn, timeoutMs = 60000 } = {}) {
  const { file, args } = targetCommand(target);
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child;
    const finish = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
    try {
      child = spawnImpl(file, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: String(e.message || e) });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      finish({ code: null, stdout, stderr: `${stderr}\n${file} timed out after ${Math.round(timeoutMs / 1000)} s`.trim() });
    }, timeoutMs);
    child.stdout?.on('data', (c) => { stdout += c; });
    child.stderr?.on('data', (c) => { stderr += c; });
    child.on('error', (e) => finish({ code: null, stdout, stderr: String(e.message || e) }));
    child.on('close', (code) => finish({ code, stdout, stderr }));
    child.stdin?.on('error', () => {});
    child.stdin?.end(Buffer.from(script.replace(/\r\n/g, '\n'), 'utf8'));
  });
}

// ---------------------------------------------------------------------------------------------
// The whole setup for one environment.

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/**
 * Save the record of a key T3 Code's setup kept in a WSL distro, found among the stored keys by
 * the hash the distro reported (the key itself never leaves it). A kept key that matches no
 * stored key saves nothing: Switchboard accepted it, so a record naming no stored key would say
 * it was cancelled. When the record already names this key, the distro is added to the ones it
 * lists, because nothing was put anywhere and the others still hold it. Saved through
 * saveWslKeyPut, as every writer of WSL's key file saves it; true once it was saved.
 */
function saveKeptWslKey(deps, keySha, distro, now) {
  if (!keySha) return false;
  const settings = deps.loadSettings();
  const found = Object.entries(settings?.gatewayKeys ?? {})
    .find(([, e]) => e && typeof e.token === 'string' && !e.unreadable && sha256(e.token) === keySha);
  if (!found) return false;
  const prev = readWslKeyPut(settings);
  const same = prev?.keyId === found[0];
  const distros = same && prev.distros.some((d) => d.toLowerCase() === distro.toLowerCase()) ? prev.distros
    : same ? [...prev.distros, distro] : [distro];
  return saveWslKeyPut({ token: found[1].token, distros, getSettings: deps.loadSettings, setSettings: deps.saveSettings, now });
}

/**
 * The sign-ins a setup lends there (core/sign-in-lend.js), or null when there is none to lend.
 * `deps.codexLend` maps each Codex account id here to { accountId, text }: the ChatGPT account
 * and the lent copy, made on this computer. `deps.antigravitySignIn` is the text of this
 * computer's Antigravity sign-in. Antigravity is lent only where no enabled entry is signed in
 * yet, and not to the old Antigravity program, which keeps its sign-in in another file.
 * Returns { script, codex, notes }: what goes to lendScriptLines, the Codex accounts in it,
 * and lines for the report.
 */
function lendPlan(inspected, t3Settings, codexAccounts, deps, wantAntigravity) {
  const notes = [];
  const codex = [];
  for (const acc of codexAccounts) {
    const lent = deps.codexLend?.[acc.id];
    if (lent?.text && lent.accountId) codex.push({ ...acc, accountId: lent.accountId, text: lent.text });
  }
  let antigravity = null;
  if (wantAntigravity && deps.antigravitySignIn) {
    const ids = enabledAntigravityIds(t3Settings);
    const have = new Set(inspected.antigravityTokenProfiles ?? []);
    if (inspected.antigravityTokenStore === 'old') {
      notes.push('Did not lend the Antigravity sign-in: T3 there runs an older Antigravity program that keeps its sign-in in another file. Update T3 there, then run this again.');
    } else if (ids.length && !ids.some((id) => have.has(antigravityProfileName(id)))) {
      antigravity = { profiles: ids.map(antigravityProfileName), text: deps.antigravitySignIn };
    }
  }
  if (!codex.length && !antigravity && !notes.length) return null;
  return { script: codex.length || antigravity ? { codex, antigravity } : null, codex, notes };
}

/**
 * Set up one environment. `deps` carries everything with a side effect on this machine, so a
 * test can run the whole flow against fakes:
 *   loadSettings() / saveSettings(s)   Switchboard settings
 *   registry                           Switchboard accounts
 *   canLend(lane, account)             the broker's own lending rule (optional)
 *   leaseScript                        the text of bin/switchboard-lease
 *   port                               the broker's port
 *   brokerUrl                          what an ssh target is told (http://<lan ip>:<port>)
 *   wslBrokerUrls                      what a WSL target tries (its default route is added)
 *   hubUrl                             the quota hub url for T3, or null
 *   createKey(settings, label)         -> { settings, secret, key, created }
 *   codexLend                          { [codex account id]: { accountId, text } }: lent copies
 *   antigravitySignIn                  this computer's Antigravity sign-in text, or null
 *   run(target, script, opts)          -> { code, stdout, stderr }
 * Options:
 *   replaceSymlink  install a copy over a symlinked lease wrapper
 *   prove           send each account one short message from the target (default true)
 *   refreshOnly     the tray's start-up refresh: bring the wrapper files up to date and nothing
 *                   else. It never makes a key (a key someone revoked stays revoked), never
 *                   writes T3's settings (a provider someone removed stays removed), and never
 *                   proves.
 * The report's `reached` says whether the target answered at all, so a machine that is merely
 * asleep is not recorded as broken. Its `refreshOnly` says which kind of run it was, so that
 * what is remembered afterwards never passes a refresh off as a setup (rememberT3Environment).
 */
export async function setupT3Environment(target, deps, { replaceSymlink = false, prove = true, refreshOnly = false, now = Date.now() } = {}) {
  const report = {
    target: target.id, ok: false, reached: false, steps: [], accounts: [], skipped: [], leftovers: [],
    proof: [], signIns: [], keyId: null, keyCreated: false, error: null, backup: null, port: deps.port ?? 8318,
    brokerUrl: target.kind === 'ssh' ? deps.brokerUrl : null, refreshOnly,
  };
  const step = (text) => report.steps.push(text);
  const fail = (text) => { report.error = text; return report; };

  const { lendable, skipped } = lendableClaudeAccounts(deps.registry, deps.loadSettings(), { canLend: deps.canLend ?? null });
  report.skipped = skipped;
  report.accounts = lendable.map((a) => ({ id: a.id, label: a.label }));
  if (!lendable.length) return fail('Switchboard has no Claude account it can lend (each needs a row on the switching list with a live approval (setup token)).');

  const port = report.port;
  // The start-up refresh writes no entries, so it neither checks nor records sign-ins.
  const codexAccounts = refreshOnly ? [] : (deps.codexAccounts ?? []);
  const wantAntigravity = !refreshOnly && deps.antigravity === true;
  const inspectOpts = target.kind === 'ssh'
    ? { brokerUrls: [deps.brokerUrl] }
    : { brokerUrls: deps.wslBrokerUrls ?? [`http://127.0.0.1:${port}`], defaultRoutePort: port };
  // Each Codex account's status check may take up to 15 s on its own.
  const runOpts = { timeoutMs: 60000 + 20000 * codexAccounts.length }; // as askTimeoutMs in t3env-run.js

  let inspected = null;
  let applied = null;
  let keySecret = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const res = await deps.run(target, inspectScript({ ...inspectOpts, codexHomes: codexAccounts.map((a) => a.relHome), antigravity: wantAntigravity, wsl: target.kind === 'wsl' }), runOpts);
    inspected = parseInspect(res.stdout);
    if (!inspected) {
      const why = (res.stderr || '').trim().split(/\r?\n/).slice(-3).join(' ');
      return fail(`could not reach ${target.id}${why ? `: ${why}` : ''}`);
    }
    report.reached = true;
    // Checked on every attempt: after a conflict the file is read again and may be different.
    if (inspected.settingsError) return fail(`T3's settings file on ${target.id} cannot be read safely (${inspected.settingsError}); not touching it.`);
    if (!inspected.home || !inspected.home.startsWith('/')) return fail(`${target.id} did not say where its home folder is.`);
    if (attempt === 1) {
      if (!inspected.t3) return fail(`T3 Code has never run as this user on ${target.id} (no ~/.t3/userdata). Open that environment in T3 first.`);
      if (inspected.missingTools.length) return fail(`${target.id} lacks ${inspected.missingTools.join(', ')}, which the setup needs (GNU coreutils).`);
      if (!inspected.curl) return fail(`curl is not installed on ${target.id}.`);
      if (inspected.json === 'none') return fail(`${target.id} has neither node nor python3, and the switchboard-lease command needs one to read Switchboard's reply.`);
      if (!inspected.claude) return fail(`Claude Code is not installed on ${target.id}. Install it there (curl -fsSL https://claude.ai/install.sh | bash), then run this again.`);
      if (!inspected.broker) {
        const tried = inspected.probes.map((p) => p.url).join(', ') || 'no address';
        return fail(`${target.id} cannot reach Switchboard's lending address (tried ${tried}). Check Switchboard is running, lending is on, Who may connect includes your network (switchboard gateway scope lan), and Windows Firewall allows port ${port}.`);
      }
      step(`Reached ${target.id}: home ${inspected.home}, claude at ${inspected.claude}, Switchboard at ${inspected.broker.url}.`);

      // The key: keep the one on the target when the broker accepts it (other tools there, such as
      // a bridge, may share that file); otherwise give this environment its own, so it can be
      // revoked on its own. The start-up refresh never makes one: a refused key may be one a
      // person revoked on purpose to cut this machine off.
      if (inspected.broker.code === 200 && inspected.key === 'present') {
        step('Kept the access key already on the target (Switchboard accepts it).');
        // In a WSL distro this is the key file switchboard-lease reads. A T3 Code setup before
        // the record existed put it there and saved nothing, so step 5 for WSL could not tell
        // which key WSL holds; a person running Set up again saves the record for it now. The
        // start-up refresh does not, so it never rewrites the settings at every start.
        if (target.kind === 'wsl' && !refreshOnly) saveKeptWslKey(deps, inspected.keySha, target.name, now);
      } else if (refreshOnly) {
        return fail(`Switchboard refuses ${target.id}'s access key (cancelled?). Run the setup for it to make a new one.`);
      } else {
        const made = deps.createKey(deps.loadSettings(), `T3 ${target.name}`);
        deps.saveSettings(made.settings);
        keySecret = made.secret;
        report.keyId = made.key?.id ?? null;
        report.keyCreated = Boolean(made.created);
        step(`${inspected.key === 'present' ? 'Switchboard refused the key on the target, so it gets' : 'Gave the target'} its own access key "${made.key?.label ?? `T3 ${target.name}`}".`);
      }
    }

    const merged = mergeT3EnvironmentSettings(inspected.settings ?? {}, {
      home: inspected.home,
      accounts: lendable,
      wrappers: inspected.wrappers,
      hubUrl: deps.hubUrl ?? null,
      codexAccounts,
      antigravity: wantAntigravity,
    });
    report.leftovers = merged.leftovers;
    const hubSecretFile = merged.hubId && (!refreshOnly || inspected.settings?.usageLimitSources?.[merged.hubId])
      ? t3HubSecretFileName(merged.hubId)
      : null;
    const wrappers = lendable.map((a) => ({ file: merged.wrapperFiles[a.id], text: accountWrapperScript(a) }));
    // A file that already says exactly this is not rewritten (the shell drops its last newline).
    // In a refresh, only wrappers T3 already points at are touched.
    const toWrite = wrappers
      .filter((w) => (inspected.wrapperTexts?.[w.file] ?? null)?.trimEnd() !== w.text.trimEnd())
      .filter((w) => !refreshOnly || w.file in (inspected.wrapperTexts ?? {}))
      .map((w) => ({ ...w, backup: merged.adoptedFiles.includes(w.file) && wrapperAccountId(inspected.wrapperTexts[w.file]) !== null && inspected.wrapperTexts[w.file].trimEnd() !== w.text.trimEnd() }));
    const leaseCurrent = inspected.lease === `file:${sha256(deps.leaseScript)}`;
    const mcpForwarderCurrent = !deps.mcpForwarderScript
      || inspected.mcpForwarder === `file:${sha256(deps.mcpForwarderScript)}`;
    const settingsText = !refreshOnly && merged.changes.length ? `${JSON.stringify(merged.settings, null, 2)}\n` : null;
    const stamp = new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const xdgOpen = target.kind === 'wsl' ? inspected.xdgOpen : null;
    // WSL only, and only where Antigravity is in use: added where there is no opener at all,
    // brought up to date where it is Switchboard's (the start-up refresh does only that).
    const xdgOpenOutdated = xdgOpen?.state === 'ours' && xdgOpen.sha !== sha256(WSL_XDG_OPEN_SCRIPT);
    const writeXdgOpen = xdgOpenOutdated || (!refreshOnly && wantAntigravity && xdgOpen?.state === 'none');
    const lend = refreshOnly ? null : lendPlan(inspected, merged.settings, codexAccounts, deps, wantAntigravity);
    const agIds = enabledAntigravityIds(merged.settings);
    const mcpClientSync = !refreshOnly && deps.mcpForwarderScript
      ? {
        codexHomes: codexAccounts.map((a) => a.relHome),
        antigravityProfiles: agIds.map(antigravityProfileName),
        antigravityEnabled: wantAntigravity || agIds.length > 0,
        backupSuffix: `bak-${stamp}`,
      }
      : null;
    const script = applyScript({
      key: keySecret,
      brokerUrl: target.kind === 'ssh' && inspected.brokerFile !== deps.brokerUrl ? deps.brokerUrl : null,
      // Inside WSL the wrapper finds the broker by its default route on 8318; any other port is
      // saved for it, because the address itself changes with each WSL start.
      brokerPort: target.kind === 'wsl' && port !== 8318 ? port : null,
      leaseScript: leaseCurrent ? null : deps.leaseScript,
      mcpForwarderScript: mcpForwarderCurrent ? null : deps.mcpForwarderScript,
      mcpClientSync,
      replaceSymlink,
      wrappers: toWrite,
      settingsText,
      expectSha: inspected.settingsSha,
      backupSuffix: `before-switchboard-${stamp}`,
      hubSecretFile,
      xdgOpenScript: writeXdgOpen ? WSL_XDG_OPEN_SCRIPT : null,
      lend: lend?.script ?? null,
    });
    const res2 = await deps.run(target, script, runOpts);
    const out = parseMarkedOutput(res2.stdout, ['wrapper', 'wrapperbackup']);
    if (out.key) {
      step('Wrote the access key.');
      // In a WSL distro this is the key file switchboard-lease reads, the same one
      // provisionLocalAndWslClient writes, so the same record is saved: step 5 for WSL on Other
      // places then follows the key T3 Code's setup put there.
      if (target.kind === 'wsl') {
        saveWslKeyPut({ token: keySecret, distros: [target.name], getSettings: deps.loadSettings, setSettings: deps.saveSettings, now });
      }
      keySecret = null; // written; a second attempt must not write it again
    }
    if (out.conflict === '1') {
      if (attempt === 1) {
        step('T3 saved its settings while this ran; planning again.');
        continue;
      }
      return fail(`T3 kept changing its settings on ${target.id}; try again in a moment.`);
    }
    if (out.done !== '1') {
      return fail(`writing to ${target.id} failed: ${out.error || (res2.stderr || '').trim().split(/\r?\n/).pop() || 'no answer'}`);
    }
    if (out.brokerurl) step(`Saved Switchboard's lending address ${deps.brokerUrl} on the target.`);
    if (out.brokerport) step(`Saved Switchboard's lending port ${port} on the target.`);
    if (out.lease === 'written') step('Installed the switchboard-lease command (~/.local/bin/switchboard-lease).');
    else if (out.lease?.startsWith('symlink-kept')) step(`Left the switchboard-lease command alone: it is a link to ${out.lease.slice('symlink-kept '.length)}. Pass --replace-symlink to install a copy.`);
    if (leaseCurrent) step('The switchboard-lease command there is already this version.');
    if (out.mcpforwarder === 'written') step('Installed switchboard-mcp.mjs (~/.local/bin/switchboard-mcp.mjs).');
    else if (out.mcpforwarder?.startsWith('symlink-kept')) step(`Left switchboard-mcp.mjs alone: it is a link to ${out.mcpforwarder.slice('symlink-kept '.length)}. Pass --replace-symlink to install a copy.`);
    else if (deps.mcpForwarderScript && mcpForwarderCurrent) step('The switchboard-mcp.mjs file there is already this version.');
    if (out.mcpsync) {
      const [updCount, repCount] = out.mcpsync.trim().split(/\s+/).map((n) => Number(n) || 0);
      if (updCount > 0 || repCount > 0) {
        const repNote = repCount > 0 ? ` (repaired ${repCount} empty config${repCount === 1 ? '' : 's'})` : '';
        step(`Added the switchboard MCP entry to ${updCount} tool config${updCount === 1 ? '' : 's'}${repNote}.`);
      } else {
        step('Every tool config there already had the switchboard MCP entry.');
      }
    }
    step(out.wrapper.length ? `Wrote ${out.wrapper.length} account start script${out.wrapper.length === 1 ? '' : 's'}: ${out.wrapper.join(', ')}.` : 'The account start scripts there are already up to date.');
    for (const b of out.wrapperbackup) step(`Kept a copy of the hand-written start script it replaced: ~/.local/bin/${b}.`);
    if (out.xdgopen === 'written') step('Installed a browser opener (~/.local/bin/xdg-open), so T3\'s Antigravity sign-in opens in the Windows browser.');
    else if (out.xdgopen === 'kept') step('Left ~/.local/bin/xdg-open alone: someone else put it there.');
    else if (!refreshOnly && wantAntigravity && xdgOpen?.state === 'other') step(`Left the browser opener there alone (${xdgOpen.path}).`);
    if (lend) {
      const lent = parseLendOutput(res2.stdout);
      report.codexLent = [];
      for (const c of lend.codex) {
        const state = lent.codex[c.relHome];
        if (state === 'written' || state === 'unchanged') report.codexLent.push(c.id);
        if (state === 'written') step(`Lent the Codex sign-in${c.shadow ? ` for ${c.label}` : ''} (~/${c.relHome}/auth.json); this computer keeps it renewed.`);
        else if (state === 'unchanged') step(`The lent Codex sign-in${c.shadow ? ` for ${c.label}` : ''} there is already current.`);
        else if (state === 'kept-own') step(`Left the Codex sign-in in ~/${c.relHome} alone: it was signed in there by hand, so it keeps working on its own. To use the lent one instead, run "codex logout"${c.shadow ? ` with CODEX_HOME=~/${c.relHome}` : ''} there, then run this setup again.`);
        else if (state === 'kept-link') step(`Left ~/${c.relHome}/auth.json alone: it is a link, or leads into a Windows folder.`);
      }
      report.antigravityLent = Object.values(lent.antigravity).includes('written');
      if (report.antigravityLent) step('Lent the Antigravity sign-in (Google), so T3 there needs no Antigravity sign-in of its own.');
      for (const note of lend.notes) step(note);
    }
    if (out.hubsecret === 'written') step('Saved the key T3 uses to read usage from Switchboard.');
    if (out.hubsecret === 'failed') step('Could not save the key T3 uses to read usage from Switchboard; add it in T3 (Settings, Providers, Usage providers).');
    if (out.settings === 'written') {
      report.backup = out.backup ?? null;
      for (const c of merged.changes) step(`T3: ${c}.`);
      if (out.backup) step(`T3's previous settings are kept at ${out.backup}.`);
    } else if (!refreshOnly) {
      step('T3 already had every entry; its settings were not touched.');
    }
    applied = { merged, wrappers };
    break;
  }
  if (!applied) return fail(`T3 kept changing its settings on ${target.id}; try again in a moment.`);

  report.notes = [OTHER_SIGN_INS_NOTE];
  if (!refreshOnly) {
    report.signIns = signInsFor(target, inspected, codexAccounts, {
      antigravityIds: wantAntigravity ? enabledAntigravityIds(applied.merged.settings) : null,
      codexLent: report.codexLent ?? [],
      antigravityLent: report.antigravityLent === true,
    });
    report.signInsChecked = true;
    report.codexAccountIds = codexAccounts.map((a) => a.id);
    report.antigravity = wantAntigravity;
  }
  const missing = report.signIns.filter((x) => x.state !== 'signed-in');
  if (report.signIns.length) step(missing.length ? `Still to sign in on this machine: ${missing.map((x) => x.what).join(', ')}.` : `Signed in here already: ${report.signIns.map((x) => x.what).join(', ')}.`);

  if (prove && !refreshOnly) {
    const files = applied.wrappers.map((w) => w.file);
    let results = parseProve((await deps.run(target, proveScript(files), { timeoutMs: (files.length * 160 + 30) * 1000 })).stdout, files);
    // A key made a moment ago may not have reached the tray yet; those runs exit 78 with
    // "rejected". Only they are tried again, after the tray has had time to re-read its settings.
    const refused = results.filter((r) => r.code === 78).map((r) => r.file);
    if (report.keyCreated && refused.length) {
      await (deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(3000);
      const again = parseProve((await deps.run(target, proveScript(refused), { timeoutMs: (refused.length * 160 + 30) * 1000 })).stdout, refused);
      results = results.map((r) => again.find((a) => a.file === r.file) ?? r);
    }
    report.proof = results.map((r) => {
      const account = lendable.find((a) => applied.merged.wrapperFiles[a.id] === r.file);
      return { ...r, account: account?.id ?? null, label: account?.label ?? r.file };
    });
    const bad = report.proof.filter((r) => !r.ok && !r.cooling);
    const cooling = report.proof.filter((r) => r.cooling);
    if (bad.length) step(`Proof: ${bad.length} of ${report.proof.length} accounts did not answer.`);
    else step(`Proof: ${report.proof.length - cooling.length} of ${report.proof.length} accounts answered through Switchboard.`);
    if (cooling.length) step(`Not proven, because Switchboard had no account ready to lend right now (an account at its limit, or one whose sign-in on this computer has run out): ${cooling.map((r) => r.label).join(', ')}.`);
    report.ok = bad.length === 0;
  } else {
    if (!refreshOnly) step('Skipped the proof run.');
    report.ok = true;
  }
  return report;
}

/**
 * What each non-lendable provider needs on this machine, one line per account:
 * { provider, account, what, state: signed-in | needs-sign-in | not-installed, how }.
 */
export const OTHER_SIGN_INS_NOTE = 'Grok and Junie, if you use them there, need their own sign-in on that machine.';
export function signInsFor(target, inspected, codexAccounts, { antigravityIds = null, codexLent = [], antigravityLent = false } = {}) {
  const out = [];
  for (const acc of codexAccounts) {
    const what = acc.shadow ? `Codex (${acc.label})` : 'Codex';
    const local = target.kind === 'local';
    // Put there by this very run, after the machine was asked: what it said before is stale.
    if (codexLent.includes(acc.id)) {
      out.push({ provider: 'codex', account: acc.id, what, state: 'signed-in', lent: true, how: 'lent by Switchboard' });
      continue;
    }
    if (!inspected.codexBin) {
      const nodeFirst = inspected.nodeState === 'missing' ? `install Node.js first (${local ? 'Node.js 22 from https://nodejs.org' : nodeInstallCommand(inspected.osFamily)}), then ` : '';
      out.push({ provider: 'codex', account: acc.id, what, state: 'not-installed', how: local ? `${nodeFirst}install Codex here (npm install -g @openai/codex), then run this again` : `${nodeFirst}install Codex on that machine so it is on its PATH (sudo npm install -g @openai/codex, or without sudo where npm installs into your home folder), then run this again` });
      continue;
    }
    const seen = inspected.codexStatus?.[acc.relHome];
    const state = seen === 'signed-in' ? 'signed-in' : seen === 'unknown' ? 'unknown' : 'needs-sign-in';
    // This machine's own accounts live in their registered folders; elsewhere under ~/.codex-t3.
    const folder = acc.absHome ?? `~/${acc.relHome}`;
    const manual = !acc.shadow ? 'codex login --device-auth'
      : local ? `set CODEX_HOME=${folder} and run codex login --device-auth`
        : `mkdir -p ${folder} && CODEX_HOME=${folder} codex login --device-auth`;
    out.push({
      provider: 'codex', account: acc.id, what, state,
      how: state === 'unknown'
        ? `Codex there could not say whether it is signed in (check: ${acc.shadow ? `CODEX_HOME=${folder} ` : ''}codex login status)`
        : `run: switchboard t3 sign-in ${target.id} (or on that machine: ${manual}). Turn on device code sign-in in ChatGPT first: Settings, Security.`,
    });
  }
  if (antigravityIds?.length) {
    const profiles = new Set(inspected.antigravityTokenProfiles ?? []);
    const signedIn = antigravityLent || inspected.antigravityKeyring === true || antigravityIds.some((id) => profiles.has(antigravityProfileName(id)));
    const installed = inspected.antigravityRuntime !== false;
    // T3 cannot install its Antigravity program without Node.js ("Antigravity requires
    // Node.js"), so a machine where it is not installed yet and Node.js is definitely missing is
    // told that first, with the command to get it. An installed program proves T3 found Node.js,
    // so it is never contradicted by the probe.
    const nodeFirst = !installed && inspected.nodeState === 'missing'
      ? `install Node.js on that machine first (${nodeInstallCommand(inspected.osFamily)}), then `
      : '';
    out.push({
      provider: 'antigravity', account: 'antigravity', what: 'Antigravity',
      state: signedIn ? 'signed-in' : installed ? 'needs-sign-in' : 'not-installed',
      how: `${nodeFirst}in T3, pick this environment, then Settings, Providers, Antigravity${installed ? ',' : ': Install first, then'} Sign in, and finish the Google sign-in in the browser page it opens (or the link T3 shows)`,
    });
  }
  return out;
}

/**
 * How to install Node.js on a machine, by its OS family (ID and ID_LIKE from /etc/os-release):
 * NodeSource's Node 22 (a current long-term release), because the distributions' own packages
 * are older (Ubuntu 24.04 ships 18). The setup script is saved to a file first, so a failed
 * download stops the command instead of quietly installing the distribution's older package.
 */
export function nodeInstallCommand(osFamily = '') {
  const words = String(osFamily).toLowerCase().split(/\s+/);
  if (words.some((w) => w === 'debian' || w === 'ubuntu')) return 'curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh && sudo -E bash /tmp/nodesource_setup.sh && sudo apt-get install -y nodejs';
  if (words.some((w) => ['fedora', 'rhel', 'centos'].includes(w))) return 'curl -fsSL https://rpm.nodesource.com/setup_22.x -o /tmp/nodesource_setup.sh && sudo bash /tmp/nodesource_setup.sh && sudo dnf install -y nodejs';
  return 'Node.js 22 from https://nodejs.org';
}

/**
 * The command that runs Codex's device-code sign-in for one account on the target, attached
 * to this terminal so the code and link show and the person can finish it. The folder must
 * exist first (Codex refuses a CODEX_HOME that does not); the runner makes it. Nothing secret
 * is on the command line: Codex prints a one-time code and the sign-in happens in the browser.
 */
export function codexSignInCommand(target, { codexBin, home, relHome }) {
  if (!/^\/[^\s'"`$\\]+$/.test(String(codexBin ?? ''))) throw new Error('the Codex program path on the target is not usable');
  if (!/^\/[^\s'"`$\\]*$/.test(String(home ?? ''))) throw new Error('the target home folder is not usable');
  if (!/^\.codex(-t3\/[a-z0-9_]+)?$/.test(String(relHome ?? ''))) throw new Error(`unexpected Codex folder ${relHome}`);
  const codexHome = `${home}/${relHome}`;
  if (target.kind === 'wsl') return { file: 'wsl.exe', args: ['-d', target.name, '--exec', 'env', `CODEX_HOME=${codexHome}`, codexBin, 'login', '--device-auth'] };
  if (target.kind === 'ssh') {
    return { file: 'ssh', args: ['-t', '-o', 'ConnectTimeout=10', '--', target.name, `CODEX_HOME=${shq(codexHome)} ${shq(codexBin)} login --device-auth`] };
  }
  throw new Error(`unknown environment kind ${target.kind}`);
}

/**
 * The client key an environment gets when the one on it is missing or refused: a readable key
 * already made for it (a second run reuses it rather than piling up keys), else a new one, on
 * the gateway's scope either way. Keys made here are marked as belonging to a T3 environment,
 * so `gateway provision-client` does not hand one out as this machine's own key. Pure; the
 * caller saves the returned settings.
 */
export const T3_KEY_PURPOSE = 't3-environment';
export function keyForEnvironment(settings, label, { now = Date.now() } = {}) {
  const scope = normalizeGatewaySettings(settings?.gateway).scope;
  const wanted = String(label ?? '').trim().toLowerCase();
  const existing = Object.values(settings?.gatewayKeys ?? {}).find((e) => e && !e.unreadable && e.purpose === T3_KEY_PURPOSE
    && typeof e.token === 'string' && e.token.startsWith('sb-key-') && String(e.label ?? '').trim().toLowerCase() === wanted);
  if (existing) {
    const entry = existing.scope === scope ? existing : { ...existing, scope };
    return {
      settings: entry === existing ? settings : { ...settings, gatewayKeys: { ...settings.gatewayKeys, [entry.id]: entry } },
      key: publicGatewayKey(entry, now),
      secret: entry.token,
      created: false,
    };
  }
  const made = createGatewayKey(settings, { label: String(label).slice(0, 80), scope, now });
  const id = made.key.id;
  const marked = { ...made.settings, gatewayKeys: { ...made.settings.gatewayKeys, [id]: { ...made.settings.gatewayKeys[id], purpose: T3_KEY_PURPOSE } } };
  return { ...made, settings: marked, created: true };
}

/**
 * Remember an environment so `t3 setup --all`, `t3 status` and Health know about it. A target
 * that never answered and was not known before is not remembered (a typo stays a typo); one
 * that was known and is unreachable now keeps its last good record, with the failed attempt
 * noted beside it, because a machine that is asleep is not broken.
 *
 * The start-up refresh (a report with `refreshOnly`) proves nothing and adds no account, so it
 * leaves the outcome of the last full setup as it was: whether that passed, why it failed, which
 * accounts it covered and when it ran. A refresh that itself failed is kept apart, in
 * `refreshError`, and the next run clears it. Without this a refresh turned a setup whose proof
 * had failed, or one still missing an account, into a clean record.
 */
export function rememberT3Environment(settings, target, report, { leaseSha = null, now = Date.now() } = {}) {
  const envs = { ...(settings?.t3Environments ?? {}) };
  const prev = envs[target.id];
  if (!report.reached) {
    if (!prev) return settings;
    envs[target.id] = { ...prev, lastAttemptAt: now, lastAttemptError: report.error ?? null };
    return { ...settings, t3Environments: envs };
  }
  if (!prev && !report.ok && report.error) {
    // Reached but refused before anything was written there (no T3, no claude, no broker).
    return settings;
  }
  const kept = report.refreshOnly === true && prev ? prev : null;
  envs[target.id] = {
    id: target.id,
    kind: target.kind,
    name: target.name,
    keyId: report.keyId ?? prev?.keyId ?? null,
    port: report.port ?? prev?.port ?? null,
    brokerUrl: report.brokerUrl ?? prev?.brokerUrl ?? null,
    lastSetupAt: kept ? (kept.lastSetupAt ?? null) : now,
    lastOk: kept ? Boolean(kept.lastOk) : Boolean(report.ok),
    lastError: kept ? (kept.lastError ?? null) : (report.error ?? null),
    refreshError: kept ? (report.error ?? null) : null,
    lastAttemptAt: now,
    lastAttemptError: null,
    accounts: kept ? (kept.accounts ?? []) : (report.accounts ?? []).map((a) => a.id),
    proofFailed: kept ? (kept.proofFailed ?? []) : (report.proof ?? []).filter((r) => !r.ok && !r.cooling).map((r) => r.label),
    // Only a run that actually asked the machine replaces what is known about its sign-ins.
    signInsCheckedAt: report.signInsChecked ? now : (prev?.signInsCheckedAt ?? null),
    signInsMissing: report.signInsChecked
      ? signInsTodo(report.signIns ?? [], prev).map((x) => x.what)
      : (prev?.signInsMissing ?? []),
    signInsTodo: report.signInsChecked
      ? signInsTodo(report.signIns ?? [], prev)
      : (prev?.signInsTodo ?? []),
    codexAccounts: report.signInsChecked ? report.codexAccountIds : (prev?.codexAccounts ?? null),
    antigravity: report.signInsChecked ? report.antigravity : (prev?.antigravity ?? null),
    // The Codex accounts lent there, which this computer's regular round keeps current
    // (core/t3env-run.js). Only a setup changes the list; a refresh or a round keeps it.
    codexLent: Array.isArray(report.codexLent) && !report.refreshOnly ? report.codexLent : (prev?.codexLent ?? []),
    // A setup that lent a copy is the first send.
    codexLendAt: report.codexLent?.length && !report.refreshOnly ? now : (prev?.codexLendAt ?? null),
    codexLendError: report.codexLent?.length && !report.refreshOnly ? null : (prev?.codexLendError ?? null),
    leaseSha: report.error ? (prev?.leaseSha ?? null) : leaseSha,
    // A real Claude was moved out of this machine's wrapper folders (core/t3local.js). T3 goes
    // on looking for it until a person restarts T3, so when it happened, and where the copy
    // was put, are kept to say so: the start-up refresh does this with nobody watching.
    restartT3At: report.restartT3 ? now : (prev?.restartT3At ?? null),
    setAside: report.restartT3 ? (report.setAside ?? null) : (prev?.setAside ?? null),
  };
  return { ...settings, t3Environments: envs };
}

/**
 * Record a fresh reading of an environment's sign-ins (from `t3 status` asking the machine),
 * with when it was taken. Everything else about the environment is left as it was.
 */
export function rememberSignIns(settings, targetId, signIns, { now = Date.now() } = {}) {
  const prev = settings?.t3Environments?.[targetId];
  if (!prev) return settings;
  // A reading older than the one already saved (two commands at once) does not replace it.
  if (prev.signInsCheckedAt && prev.signInsCheckedAt > now) return settings;
  const envs = { ...settings.t3Environments };
  envs[targetId] = {
    ...prev, signInsMissing: signInsTodo(signIns, prev).map((x) => x.what), signInsTodo: signInsTodo(signIns, prev),
    signInsCheckedAt: now, lastAttemptError: null,
  };
  return { ...settings, t3Environments: envs };
}

/**
 * The sign-ins still to do, from a reading, as [{ key, what, how }] so `t3 status` and the
 * Gateway tab can say how (install Node.js first, where to click in T3) and not only what.
 * Keyed by provider and account, since two accounts can share a label. Those signed out or not
 * installed are listed. One Codex could not report on (a timeout, a broken config) stays listed
 * only if it was listed before, with this reading's own "could not tell" advice rather than an
 * older one this reading may contradict. `previous` is the saved environment (a record saved by
 * an older version has only the names, which are matched instead).
 */
export function signInsTodo(signIns, previous = {}) {
  const before = new Set([...(previous?.signInsTodo ?? []).map((x) => x.key), ...(previous?.signInsMissing ?? [])]);
  return signIns
    .filter((x) => x.state === 'needs-sign-in' || x.state === 'not-installed'
      || (x.state === 'unknown' && (before.has(`${x.provider}:${x.account}`) || before.has(x.what))))
    .map((x) => ({ key: `${x.provider}:${x.account}`, what: x.what, how: x.how ?? '' }));
}

/** The names of the sign-ins still to do, from a reading and the names listed before. */
export function missingSignIns(signIns, previous = []) {
  return signInsTodo(signIns, { signInsMissing: previous }).map((x) => x.what);
}

/** Record a failed attempt to ask an environment, with its reason; its last reading is kept. */
export function rememberAttempt(settings, targetId, error, { now = Date.now() } = {}) {
  const prev = settings?.t3Environments?.[targetId];
  if (!prev) return settings;
  return { ...settings, t3Environments: { ...settings.t3Environments, [targetId]: { ...prev, lastAttemptAt: now, lastAttemptError: error ?? 'no answer' } } };
}

/**
 * Record a Codex round for one environment (core/t3env-run.js): when the lent copies were last
 * sent, and why the last try failed, or null when it worked.
 */
export function rememberCodexLend(settings, targetId, { error = null, now = Date.now() } = {}) {
  const prev = settings?.t3Environments?.[targetId];
  if (!prev) return settings;
  const next = { ...prev, codexLendError: error ?? null };
  if (!error) next.codexLendAt = now;
  return { ...settings, t3Environments: { ...settings.t3Environments, [targetId]: next } };
}

/** Forget an environment: Switchboard stops listing and checking it. Nothing on it is touched. */
export function forgetT3Environment(settings, targetId) {
  const envs = { ...(settings?.t3Environments ?? {}) };
  if (!envs[targetId]) throw new Error(`no T3 environment "${targetId}" is remembered`);
  delete envs[targetId];
  return { ...settings, t3Environments: envs };
}

function ageText(ms, now) {
  if (!ms) return 'never';
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

// Switchboard cannot tell whether T3 has been restarted since a real Claude was moved out of a
// wrapper folder, so the advice to restart it is shown for a day, with its age, rather than
// for ever or not at all.
const RESTART_T3_NOTE_MS = 24 * 60 * 60 * 1000;

/**
 * What the window shows beside an environment's name on Other places: its state as one of the
 * four states the window uses everywhere (green Ready, amber Out of date, red Not working,
 * grey Unknown), and, while T3 Code there still needs a sign-in of its own, an amber count
 * of them. A ready environment with a sign-in left still reads Ready, because what it was
 * set up for works; the sign-in is a separate thing for the person to do there.
 */
export function environmentStateView(line) {
  // const state = { ok: { tone: 'ok', text: 'Ready' }, stale: { tone: 'warn', text: 'Out of date' }, failed: { tone: 'bad', text: 'Not working' } }[line?.state]
  //   ?? { tone: 'off', text: 'Unknown' };
  // const left = Array.isArray(line?.signInsMissing) ? line.signInsMissing.length : 0;
  // return { ...state, signInsLeft: left ? { tone: 'warn', text: `${left} sign-in${left === 1 ? '' : 's'} left` } : null };
  // The colours come from the one table every page uses (core/state-tones.js).
  const named = { ok: ['environment-ready', 'Ready'], stale: ['environment-out-of-date', 'Out of date'], failed: ['environment-not-working', 'Not working'] }[line?.state]
    ?? ['environment-unknown', 'Unknown'];
  const left = signInsLeftCount(line);
  return {
    state: named[0],
    tone: stateTone(named[0]),
    text: named[1],
    signInsLeft: left ? { state: 'sign-ins-left', tone: stateTone('sign-ins-left'), text: `${left} sign-in${left === 1 ? '' : 's'} left` } : null,
  };
}

/** How many sign-ins T3 Code still needs in one environment, from its status line. */
export function signInsLeftCount(line) {
  return Array.isArray(line?.signInsMissing) ? line.signInsMissing.length : 0;
}

/**
 * The T3 Code environments where T3 Code still needs a sign-in of its own, as things that
 * need the person for the status sentence (core/attention.js). Other places draws the same
 * count in amber on the environment's row, so the sentence counts it rather than saying
 * nothing needs the person beside it. Show goes to Other places.
 */
export function t3SignInNeeds(lines = []) {
  return (Array.isArray(lines) ? lines : []).filter((line) => signInsLeftCount(line) > 0).map((line) => {
    const left = signInsLeftCount(line);
    return { id: `t3-sign-ins-${line.id}`, level: 'warn', title: `T3 Code in ${line.id} still needs ${left} sign-in${left === 1 ? '' : 's'}`, place: 'gateway' };
  });
}

/**
 * One line of state per remembered environment, for `t3 status`, the Gateway tab and Health.
 * It is judged from what Switchboard knows here, without reaching out to the machine:
 * - failed: the last setup or proof failed, the key it was given has since been revoked, the
 *   start-up refresh failed, or (this machine only) T3 starts a real Claude found in a wrapper
 *   folder in the wrapper's place.
 * - stale: its lease wrapper is older than this Switchboard's (`wrapperOld`), its wrapper
 *   folders hold files Switchboard does not write (`foldersDirty`, this machine only), an
 *   account was added since, or the broker's port or address moved after it was set up. The
 *   tray's start-up refresh acts on the two flags. Running the setup again fixes each of these.
 * `localFolders` is what localWrapperFolders (core/t3local.js) found in this machine's wrapper
 * folders, or null when they were not looked at. `restartT3` on a line says a real Claude was
 * moved out of those folders within the last day, so T3 may still have to be restarted; Health
 * shows that even on a line that is otherwise fine. Each line carries its age, and a failed
 * attempt to reach it since, so a reading is never passed off as current.
 */
export function t3EnvironmentStatus(settings, { leaseSha = null, localLeaseSha = null, localFolders = null, lendableIds = [], codexIds = [], antigravity = false, port = null, brokerUrl = null, now = Date.now() } = {}) {
  return Object.values(settings?.t3Environments ?? {}).map((e) => {
    // This machine runs the Node.js lease client, the others the bash one; each is compared
    // with its own current version.
    const shippedSha = e.kind === 'local' ? localLeaseSha : leaseSha;
    const missing = lendableIds.filter((id) => !(e.accounts ?? []).includes(id));
    // Codex and Antigravity entries are part of a setup too: a Codex account registered since,
    // or an environment set up before they were added, is missing them.
    const missingCodex = codexIds.filter((id) => !(e.codexAccounts ?? []).includes(id));
    const missingAntigravity = antigravity && e.antigravity !== true;
    const wrapperOld = Boolean(shippedSha && e.leaseSha && e.leaseSha !== shippedSha);
    const keyGone = Boolean(e.keyId && !settings?.gatewayKeys?.[e.keyId]);
    // Nothing but the folders themselves shows a wrapper that was taken over: T3 lists the
    // entry as healthy, and the wrapper is never run to say otherwise.
    const folders = e.kind === 'local' ? localFolders : null;
    const takenOver = folders?.takenOver ?? [];
    const dirtyFolders = folders?.extras ?? [];
    const foldersDirty = takenOver.length > 0 || dirtyFolders.length > 0;
    const moved = [
      port != null && e.port != null && e.port !== port ? `Switchboard's lending port changed to ${port}` : null,
      e.kind === 'ssh' && brokerUrl && e.brokerUrl && e.brokerUrl !== brokerUrl ? `Switchboard's lending address changed to ${brokerUrl}` : null,
    ].filter(Boolean);
    const takeoverNote = takenOver.length
      ? `T3 Code starts a copy of Claude found in ${takenOver.join(', ')} in place of Switchboard's start script, so ${takenOver.length === 1 ? 'that entry uses' : 'those entries use'} this computer's own Claude sign-in`
      : null;
    let state = 'ok';
    let detail = `${(e.accounts ?? []).length} accounts`;
    if (!e.lastOk) {
      state = 'failed';
      detail = e.lastError || (e.proofFailed?.length ? `no answer from ${e.proofFailed.join(', ')}` : 'last setup failed');
    } else if (keyGone) {
      state = 'failed';
      detail = 'the access key it was given has been cancelled';
    } else if (e.refreshError) {
      state = 'failed';
      detail = e.refreshError;
    } else if (takeoverNote) {
      state = 'failed';
      detail = takeoverNote;
    } else if (wrapperOld || foldersDirty || missing.length || missingCodex.length || missingAntigravity || moved.length) {
      state = 'stale';
      detail = [wrapperOld ? 'the switchboard-lease command there is out of date' : null,
        foldersDirty ? `its start-script folders hold files this Switchboard does not write (${dirtyFolders.join(', ')})` : null,
        missing.length ? `not yet set up for ${missing.join(', ')}` : null,
        missingCodex.length ? `no Codex entry yet for ${missingCodex.join(', ')}` : null, missingAntigravity ? 'no Antigravity entry yet' : null, ...moved].filter(Boolean).join('; ');
    }
    // An earlier failure, a revoked key or a failed refresh names only itself, and T3 goes on
    // running that entry on this computer's sign-in whatever else is wrong, so it is said too.
    if (takeoverNote && detail !== takeoverNote) detail += `; ${takeoverNote}`;
    const checked = ageText(e.signInsCheckedAt ?? e.lastSetupAt, now);
    if (e.signInsMissing?.length) detail += `; still to sign in: ${e.signInsMissing.join(', ')} (checked ${checked})`;
    else if (e.signInsCheckedAt) detail += `; sign-ins checked ${checked}`;
    detail += `; set up ${ageText(e.lastSetupAt, now)}`;
    if (e.lastAttemptError) detail += `; could not reach it ${ageText(e.lastAttemptAt, now)} (${e.lastAttemptError})`;
    // Lent Codex copies stop working when they run out, so a round that could not send one, or
    // a sign-in here that OpenAI refused to renew, is said and makes the line need attention.
    const lentCodex = e.codexLent ?? [];
    if (lentCodex.length) {
      const refusedHere = lentCodex.filter((id) => settings?.codexRenewals?.[id]?.state === 'refused');
      const unsaved = lentCodex.filter((id) => settings?.codexRenewals?.[id]?.state === 'save-failed');
      if (refusedHere.length || unsaved.length) {
        if (state === 'ok') state = 'stale';
        if (refusedHere.length) detail += `; Codex on this computer must be signed in again (codex login) for ${refusedHere.join(', ')}, or the copies lent there stop working when they run out`;
        for (const id of unsaved) detail += `; ${settings.codexRenewals[id].message} (${id})`;
      } else if (e.codexLendError) {
        if (state === 'ok') state = 'stale';
        detail += `; the lent Codex sign-in could not be sent: ${e.codexLendError} (last sent ${ageText(e.codexLendAt, now)})`;
      } else if (e.codexLendAt) {
        detail += `; lent Codex sign-in sent ${ageText(e.codexLendAt, now)}`;
      }
    }
    const restartT3 = Boolean(e.restartT3At && now >= e.restartT3At && now - e.restartT3At < RESTART_T3_NOTE_MS);
    if (restartT3) detail += `; a copy of Claude was moved out of its start-script folders ${ageText(e.restartT3At, now)}${e.setAside ? ` (kept in ${e.setAside})` : ''}: restart T3 Code if its Switchboard entries do not start`;
    return { id: e.id, kind: e.kind, name: e.name, state, detail, wrapperOld, foldersDirty, restartT3, signInsMissing: e.signInsMissing ?? [], signInsTodo: (e.signInsTodo ?? []).filter((x) => x.how), signInsCheckedAt: e.signInsCheckedAt ?? null, lastSetupAt: e.lastSetupAt ?? null };
  });
}
