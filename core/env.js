import { execFile, spawnSync } from 'node:child_process';

const HKCU = 'HKCU\\Environment';
const HKLM = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

const regCache = new Map();
const REG_CACHE_TTL_MS = 15_000;
// Every value of a hive, read at once without blocking (readEnvironmentHives), by lower-case
// name. While a reading is fresh, a single value is answered from it instead of starting
// `reg` for that one name.
const hiveCache = new Map();

function regQuery(hive, name) {
  const key = `${hive}::${name}`;
  const now = Date.now();
  const whole = hiveCache.get(hive);
  if (whole && now - whole.at < REG_CACHE_TTL_MS) return whole.values.get(String(name).toLowerCase()) ?? null;
  const hit = regCache.get(key);
  if (hit && now - hit.at < REG_CACHE_TTL_MS) return hit.value;

  const r = spawnSync('reg', ['query', hive, '/v', name], { encoding: 'utf8', windowsHide: true });
  let value = null;
  if (r.status === 0 && r.stdout) {
    // "    NAME    REG_SZ    value" (value may contain spaces)
    const line = r.stdout.split(/\r?\n/).find((l) => l.match(/REG_(EXPAND_)?SZ/));
    if (line) {
      const m = line.match(/REG_(?:EXPAND_)?SZ\s+(.*)$/);
      value = m ? m[1].trim() : null;
    }
  }
  regCache.set(key, { at: now, value });
  return value;
}

/**
 * Every string value `reg query <hive>` lists, by lower-case name (Windows names are not
 * case sensitive). Lines look like "    NAME    REG_SZ    value"; subkeys and values of other
 * types are left out, as a single reading leaves them out (regQuery). Exported for tests.
 */
export function parseRegValues(stdout) {
  const values = new Map();
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    const m = /^ {4}(.+?) {4}(REG_(?:EXPAND_)?SZ)(?: {4}(.*))?$/.exec(line);
    if (!m || m[1] === '(Default)') continue;
    values.set(m[1].toLowerCase(), (m[3] ?? '').trim());
  }
  return values;
}

/**
 * Reads the user and machine environment from the registry in two `reg` processes that do
 * not block, and keeps each reading for the cache's 15 seconds. The health checks read many
 * variables one by one, and each single reading used to start its own `reg` and wait for it,
 * holding the main process (the tray, the windows and lending) about a second and a half on
 * every pass. With this done first, those readings are answered from memory. A hive that
 * cannot be read counts as holding nothing, as a single reading that fails does. Returns
 * the two readers for the pass that asked, which keep answering from this reading after the
 * cache has moved on. `run`, `platform` and `now` exist for tests.
 */
export async function readEnvironmentHives({ run = runFile, platform = process.platform, freshFor = 0, now = Date.now } = {}) {
  if (platform !== 'win32') return { user: readUserEnv, machine: readMachineEnv };
  const read = async (hive) => {
    // A reading younger than `freshFor` is used as it is, so a second step of one pass
    // starts no process at all.
    const kept = hiveCache.get(hive);
    if (kept && now() - kept.at < freshFor) return kept.values;
    let values = new Map();
    try {
      values = parseRegValues((await run('reg', ['query', hive], { encoding: 'utf8', windowsHide: true })).stdout);
    } catch {
      // Nothing listed: the same as each name answering nothing.
    }
    hiveCache.set(hive, { at: now(), values });
    return values;
  };
  const [user, machine] = await Promise.all([read(HKCU), read(HKLM)]);
  return {
    user: (name) => user.get(String(name).toLowerCase()) ?? null,
    machine: (name) => machine.get(String(name).toLowerCase()) ?? null,
  };
}

function runFile(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout, stderr) => (err ? reject(err) : resolve({ stdout, stderr })));
  });
}

/** Read a variable from the user's persistent environment (registry, not this process). */
export function readUserEnv(name) {
  if (process.platform !== 'win32') return process.env[name] ?? null;
  return regQuery(HKCU, name);
}

/** Read a variable from the machine-wide persistent environment. */
export function readMachineEnv(name) {
  if (process.platform !== 'win32') return null;
  return regQuery(HKLM, name);
}

/** Expand %VAR% references against the current process environment. */
export function expandEnvString(value) {
  return String(value ?? '').replace(/%([^%]+)%/g, (m, name) => process.env[name] ?? m);
}

/**
 * Directories on the PERSISTED PATH (user + machine, fresh from the registry) plus
 * this process's PATH. A running app's own PATH goes stale the moment an installer
 * adds a new entry; the registry does not.
 */
export function freshPathDirs() {
  const parts = [
    expandEnvString(readUserEnv('Path') ?? ''),
    expandEnvString(readMachineEnv('Path') ?? ''),
    process.env.PATH ?? '',
  ].join(';');
  return [...new Set(parts.split(';').map((p) => p.trim()).filter(Boolean))];
}

/**
 * Delete a user-scope variable. .NET's SetEnvironmentVariable removes the registry
 * value AND broadcasts the change, which plain `reg delete` does not.
 */
export function deleteUserEnv(name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`invalid variable name: ${name}`);
  regCache.clear();
  hiveCache.clear();
  if (process.platform !== 'win32') {
    delete process.env[name];
    return true;
  }
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('${name}', $null, 'User')`], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`removing ${name} failed: ${(r.stderr || r.stdout || '').trim()}`);
  return true;
}

/**
 * Persist a user-scope variable. setx also broadcasts the change so Explorer and
 * newly launched apps pick it up without a logoff.
 */
export function setUserEnv(name, value) {
  if (String(value).length > 1000) throw new Error(`${name}: value too long for setx`);
  regCache.clear();
  hiveCache.clear();
  if (process.platform !== 'win32') {
    process.env[name] = String(value);
    return true;
  }
  const r = spawnSync('setx', [name, String(value)], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`setx ${name} failed: ${(r.stderr || r.stdout || '').trim()}`);
  return true;
}
