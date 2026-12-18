import { execFile, spawnSync } from 'node:child_process';

const HKCU = 'HKCU\\Environment';
const HKLM = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';

const regCache = new Map();
const REG_CACHE_TTL_MS = 15_000;
/** How long a reading of the registry counts as current (single readings and listings). */
export const READING_KEPT_MS = REG_CACHE_TTL_MS;
// Every value of a hive, read at once without blocking (readEnvironmentHives), by lower-case
// name. While a reading is fresh, a single value is answered from it instead of starting
// `reg` for that one name.
const hiveCache = new Map();
// A listing that started before a variable was written would otherwise land after the write
// and be kept as fresh, answering every single reading with the value from before it (an
// account switch read back as the old folder). Each write counts here, and a listing that
// started before the last write is used by the pass that asked but never kept.
let writes = 0;
// A listing already running is shared: the checks and the extras of one pass ask together,
// and one `reg` per hive answers both.
const listing = new Map();
// A `reg` that never answers would leave the pass working for good, and every later pass
// waiting behind it; after this long the hive counts as unreadable, as a failed listing does.
const LISTING_TIMEOUT_MS = 10_000;

// Whether single readings are answered from the last listing whatever its age, renewing it in
// the background (answerFromListings). Off by default, so the command line, which runs once
// and exits, keeps reading each value as it is now.
let fromListings = false;
// Called with nothing after a renewed listing turned out to differ from the one before it.
let listingChanged = null;
// Set by a hive's renewal that differed, and cleared by the one call to listingChanged made
// once both hives are in: a renewal that changes both hives redraws the screens once, not twice.
let changeWaiting = false;
// When each hive's listing was last tried, read or not. A listing that failed keeps the last
// good one (with that one's own time, so it still reads as old) and is tried again by a
// reading at least READING_KEPT_MS after the failed try, not by every reading in between.
const lastTried = new Map();

/** Drops every kept reading, after a variable was written. */
function forgetReadings() {
  writes += 1;
  regCache.clear();
  listing.clear();
  // While readings come from the listing, it is kept and marked old instead of dropped: with
  // nothing kept, the next reading would have to wait for `reg` on the main process. The
  // write itself is put into it (keepWritten), and the next reading renews it.
  if (fromListings) {
    for (const [hive, kept] of hiveCache) hiveCache.set(hive, { ...kept, at: 0 });
    // The next reading renews it even if a listing was tried a moment ago.
    lastTried.clear();
  } else {
    hiveCache.clear();
  }
}

/** Puts a value just written into the kept user listing, so it is read back at once. */
function keepWritten(name, value) {
  if (!fromListings) return;
  const kept = hiveCache.get(HKCU);
  if (!kept) return;
  const values = new Map(kept.values);
  if (value == null) values.delete(String(name).toLowerCase());
  else values.set(String(name).toLowerCase(), String(value));
  hiveCache.set(HKCU, { at: 0, values });
}

/** Whether two listings hold the same names and values. */
function sameValues(a, b) {
  if (!a || !b || a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/**
 * Makes every single reading in this process come from the last listing of its hive
 * (readEnvironmentHives) instead of a `reg` started and waited for. For the main process:
 * each such wait held the tray, the windows and lending, and the tray menu, the hover text and
 * every Usage Monitor redraw read about 26 values (CLAUDE_CONFIG_DIR and the Claude Code sign-in
 * variables), about half a second each time. A listing older than the readings' 15 seconds is
 * still answered from and renewed in the background (two `reg` that do not block), and
 * `onChange` is called when the renewed one differs, so the screens are redrawn with what
 * changed. A write made here is put into the listing at once (setUserEnv, deleteUserEnv).
 * Before the first listing has finished, a reading still starts its own `reg`, so the caller
 * lists once before anything reads (src/main.js does at start-up).
 */
export function answerFromListings({ onChange = null } = {}) {
  fromListings = true;
  listingChanged = typeof onChange === 'function' ? onChange : null;
}

/** Starts a listing in the background when the kept one is old and none was tried lately. */
function renewSoon(hive, now) {
  const kept = hiveCache.get(hive);
  if (kept && now - kept.at < REG_CACHE_TTL_MS) return;
  if (now - (lastTried.get(hive) ?? -Infinity) < REG_CACHE_TTL_MS) return;
  readEnvironmentHives({ freshFor: REG_CACHE_TTL_MS }).catch(() => {});
}

function regQuery(hive, name) {
  const key = `${hive}::${name}`;
  const now = Date.now();
  const whole = hiveCache.get(hive);
  // if (whole && fromListings) {
  //   if (now - whole.at >= REG_CACHE_TTL_MS) readEnvironmentHives({ freshFor: REG_CACHE_TTL_MS }).catch(() => {});
  //   return whole.values.get(String(name).toLowerCase()) ?? null;
  // }
  if (fromListings) {
    renewSoon(hive, now);
    // The last listing that was read, whatever its age. With none ever read (the registry
    // could not be listed), the value is read by itself below, as before the first listing,
    // rather than taken as not set.
    if (whole) return whole.values.get(String(name).toLowerCase()) ?? null;
  }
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
 * cannot be listed keeps its last good listing, and with none its values are read one by one;
 * it never counts as holding nothing. Returns the two readers for the pass that asked, which keep answering from this reading after the
 * cache has moved on. `run`, `platform` and `now` exist for tests.
 */
export async function readEnvironmentHives({ run = runFile, platform = process.platform, freshFor = 0, now = Date.now } = {}) {
  if (platform !== 'win32') return { user: readUserEnv, machine: readMachineEnv };
  // const read = async (hive) => {
  //   // A reading younger than `freshFor` is used as it is, so a second step of one pass
  //   // starts no process at all.
  //   const kept = hiveCache.get(hive);
  //   if (kept && now() - kept.at < freshFor) return kept.values;
  //   let values = new Map();
  //   try {
  //     values = parseRegValues((await run('reg', ['query', hive], { encoding: 'utf8', windowsHide: true })).stdout);
  //   } catch {
  //     // Nothing listed: the same as each name answering nothing.
  //   }
  //   hiveCache.set(hive, { at: now(), values });
  //   return values;
  // };
  const read = (hive) => {
    // A reading younger than `freshFor` is used as it is, so a second step of one pass
    // starts no process at all; a listing already running is joined.
    const kept = hiveCache.get(hive);
    if (kept && now() - kept.at < freshFor) return Promise.resolve(kept.values);
    if (listing.has(hive)) return listing.get(hive);
    const startedAt = writes;
    // const job = (async () => {
    //   let values = new Map();
    //   try {
    //     values = parseRegValues((await run('reg', ['query', hive], { encoding: 'utf8', windowsHide: true, timeout: LISTING_TIMEOUT_MS })).stdout);
    //   } catch {
    //     // Nothing listed, or no answer in time: the same as each name answering nothing.
    //   }
    //   if (writes === startedAt) {
    //     const before = hiveCache.get(hive);
    //     hiveCache.set(hive, { at: now(), values });
    //     if (fromListings && before && listingChanged && !sameValues(before.values, values)) {
    //       try { listingChanged(); } catch { /* a redraw that fails must not fail the reading */ }
    //     }
    //   }
    //   return values;
    // })();
    const job = (async () => {
      let values = null;
      try {
        values = parseRegValues((await run('reg', ['query', hive], { encoding: 'utf8', windowsHide: true, timeout: LISTING_TIMEOUT_MS })).stdout);
      } catch {
        // Nothing listed, or no answer in time. That says nothing about the values, so the
        // last good listing stays as it was (still old, so a later reading tries again), and
        // with none there each name is read by itself. Taking it as "nothing set" once put
        // every screen on the default account and hid the sign-in variable warnings.
      }
      lastTried.set(hive, now());
      if (values && writes === startedAt) {
        const before = hiveCache.get(hive);
        hiveCache.set(hive, { at: now(), values });
        // Something outside this process changed a variable (an account switched from a
        // terminal, a PATH entry added by an installer): the screens drawn from the old
        // listing are redrawn, once for both hives. The first listing has nothing to differ from.
        if (fromListings && before && !sameValues(before.values, values)) changeWaiting = true;
      }
      return values ?? hiveCache.get(hive)?.values ?? null;
    })();
    listing.set(hive, job);
    job.finally(() => { if (listing.get(hive) === job) listing.delete(hive); });
    return job;
  };
  const [user, machine] = await Promise.all([read(HKCU), read(HKLM)]);
  if (changeWaiting) {
    changeWaiting = false;
    if (listingChanged) {
      try { listingChanged(); } catch { /* a redraw that fails must not fail the reading */ }
    }
  }
  // return {
  //   user: (name) => user.get(String(name).toLowerCase()) ?? null,
  //   machine: (name) => machine.get(String(name).toLowerCase()) ?? null,
  // };
  // A hive never listed is read value by value, never answered as holding nothing.
  return {
    user: user ? (name) => user.get(String(name).toLowerCase()) ?? null : readUserEnv,
    machine: machine ? (name) => machine.get(String(name).toLowerCase()) ?? null : readMachineEnv,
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
  forgetReadings();
  if (process.platform !== 'win32') {
    delete process.env[name];
    return true;
  }
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `[Environment]::SetEnvironmentVariable('${name}', $null, 'User')`], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`removing ${name} failed: ${(r.stderr || r.stdout || '').trim()}`);
  keepWritten(name, null);
  return true;
}

/**
 * Persist a user-scope variable. setx also broadcasts the change so Explorer and
 * newly launched apps pick it up without a logoff.
 */
export function setUserEnv(name, value) {
  if (String(value).length > 1000) throw new Error(`${name}: value too long for setx`);
  forgetReadings();
  if (process.platform !== 'win32') {
    process.env[name] = String(value);
    return true;
  }
  const r = spawnSync('setx', [name, String(value)], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`setx ${name} failed: ${(r.stderr || r.stdout || '').trim()}`);
  keepWritten(name, value);
  return true;
}

/**
 * How many environment writes this process has made, so a shared answer that read the
 * environment is handed only to callers that asked before the next write.
 */
export function environmentWrites() {
  return writes;
}

/** When each hive was last listed successfully (milliseconds since 1970), or null: its age. */
export function listingTimes() {
  return { user: hiveCache.get(HKCU)?.at ?? null, machine: hiveCache.get(HKLM)?.at ?? null };
}

// The step every write takes first, for tests, which never write the real environment.
export const __testing = {
  forgetReadings,
  keepWritten,
  /** Back to reading each value as it is now, with nothing kept, as a new process starts. */
  reset() {
    fromListings = false;
    listingChanged = null;
    changeWaiting = false;
    lastTried.clear();
    writes += 1;
    regCache.clear();
    hiveCache.clear();
    listing.clear();
  },
};
