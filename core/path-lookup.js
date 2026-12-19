import fs from 'node:fs';
import path from 'node:path';
// import { expandEnvString, readMachineEnv, readUserEnv } from './env.js';
import { expandEnvString, readEnvironmentHives, READING_KEPT_MS } from './env.js';

/**
 * Where a command is on PATH, found by reading each PATH folder once and answering every
 * command from that one listing.
 *
 * Every lookup used to start `where.exe` for each of the fourteen known tools at once, and for
 * each tool not found it also checked every PATH folder itself, four names per folder, on the
 * main process. One health run did that three times, an Accounts redraw twice, and nothing
 * shared the answer: about 50 program starts and 5,000 file checks a run, measured at about
 * five seconds of processor time on a fast desktop. A listing of the folders answers the same
 * question with no program at all and one directory read per folder, without blocking.
 *
 * The folders are this process's own PATH first (what `where` searched), then the user's and
 * the machine's PATH from a registry listing at most READING_KEPT_MS (15 seconds) old, because
 * a running app's own PATH goes stale the moment an installer adds a folder. The listing is
 * the one answer: it is kept at most KEEP_MS (60 seconds) from when it was read, everything
 * worked out from it (which tools are installed, core/providers.js) goes with it, so a tool
 * installed outside Switchboard is noticed within a minute. It is dropped at once when a tool
 * is installed, updated or removed through Switchboard, and whenever a person asks to look
 * again (forgetPathLookup).
 */
export const KEEP_MS = 60_000;

// The extensions Windows starts directly, in the order `where` lists them (PATHEXT), and the
// ones preferredExecutablePath (core/providers.js) accepts: CreateProcess cannot start an
// extensionless npm shim, so a launchable copy anywhere on PATH wins over one of those.
const LAUNCHABLE = ['.exe', '.bat', '.cmd'];

// /**
//  * The PATH folders to look in, in order. The persisted PATH is read the way every other
//  * variable is read in this process: in the main process from the kept registry listing, which
//  * waits on nothing (core/env.js, answerFromListings), and on the command line as it is now.
//  */
// async function pathDirs() {
//   return uniqueDirs([
//     process.env.PATH ?? '',
//     expandEnvString(readUserEnv('Path') ?? ''),
//     expandEnvString(readMachineEnv('Path') ?? ''),
//   ]);
// }
/**
 * The PATH folders to look in: this process's own (`own`, the folders a tool started by bare
 * name is found in) and then the persisted ones. The persisted PATH comes from a registry
 * listing at most READING_KEPT_MS old, waited for without blocking: the main process answers
 * single readings from a listing of any age, which would let a new PATH listing take a PATH
 * from minutes ago and keep it another minute.
 */
async function pathDirs() {
  const env = await readEnvironmentHives({ freshFor: READING_KEPT_MS });
  return {
    own: uniqueDirs([process.env.PATH ?? '']),
    persisted: uniqueDirs([expandEnvString(env.user('Path') ?? ''), expandEnvString(env.machine('Path') ?? '')]),
  };
}

/**
 * `env` with its PATH replaced by `dirs`, for a terminal Switchboard opens on a tool by its bare
 * name. Windows spells the variable Path and treats the name without regard to case, but a
 * JavaScript object does not, so every spelling is removed first and one is set: two entries
 * that differ only in case reach the child in an order nobody chose.
 */
export function withPathDirs(env, dirs, platform = process.platform) {
  const out = {};
  for (const [name, value] of Object.entries(env ?? {})) {
    if (name.toUpperCase() !== 'PATH') out[name] = value;
  }
  out[platform === 'win32' ? 'Path' : 'PATH'] = dirs.join(platform === 'win32' ? ';' : ':');
  return out;
}

/**
 * The environment for a terminal that runs a tool by its bare name (a sign-in, Open
 * terminal, an install): `env` with this process's PATH followed by the persisted one. The
 * Accounts page and Health find a tool on the persisted PATH too, so a tool installed after
 * Switchboard started reads as installed; a terminal given only this process's PATH, which
 * went stale when the installer added its folder, then could not find it by name.
 */
export async function withLaunchPath(env, { dirs = pathDirs, platform = process.platform } = {}) {
  const sep = platform === 'win32' ? ';' : ':';
  const found = await dirs();
  // The PATH `env` already carries comes first, so a caller that set its own keeps it; this
  // process's PATH stands in only when `env` has none.
  const given = Object.entries(env ?? {}).find(([name]) => name.toUpperCase() === 'PATH')?.[1];
  const own = given != null ? String(given) : (Array.isArray(found) ? found : found.own ?? []).join(sep);
  const persisted = Array.isArray(found) ? [] : found.persisted ?? [];
  return withPathDirs(env, uniqueDirs([own, persisted.join(sep)], platform), platform);
}

/** Folders from PATH strings, in order, each once (Windows folder names ignore case). */
export function uniqueDirs(pathStrings, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  const seen = new Set();
  const out = [];
  for (const dir of pathStrings.join(sep).split(sep)) {
    const d = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!d) continue;
    const key = platform === 'win32' ? d.toLowerCase() : d;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(d);
  }
  return out;
}

/**
 * A PATH lookup with its own kept listing. `dirs`, `readdir`, `now` and `platform` exist for
 * tests; the app uses the one shared lookup below. `dirs` gives `{ own, persisted }` or one
 * list, which counts as this process's own PATH. `now` reads Date.now when called, so a test
 * can move the clock of the shared lookup too.
 */
export function createPathLookup({ dirs = pathDirs, readdir = (dir) => fs.promises.readdir(dir, { withFileTypes: true }), now = () => Date.now(), keepMs = KEEP_MS, platform = process.platform } = {}) {
  let kept = null;
  let building = null;
  let generation = 0;

  /** Every folder's file names, read at once; a folder that cannot be read holds nothing. */
  async function build() {
    const startedAt = generation;
    // const list = await dirs();
    const given = await dirs();
    const own = Array.isArray(given) ? given : (given?.own ?? []);
    const ownKeys = new Set(own.map((d) => (platform === 'win32' ? d.toLowerCase() : d)));
    const list = Array.isArray(given) ? given : uniqueDirs([...own, ...(given?.persisted ?? [])].map(String), platform);
    const folders = await Promise.all(list.map(async (dir) => {
      const names = new Map();
      try {
        for (const entry of await readdir(dir)) {
          // A folder of the same name is not a command; a file or a link to one is.
          if (typeof entry === 'string') names.set(platform === 'win32' ? entry.toLowerCase() : entry, entry);
          else if (!entry.isDirectory()) names.set(platform === 'win32' ? entry.name.toLowerCase() : entry.name, entry.name);
        }
      } catch {
        // Missing or unreadable: the same as a folder with nothing in it, as `where` treats it.
      }
      return { dir, names, own: ownKeys.has(platform === 'win32' ? dir.toLowerCase() : dir) };
    }));
    const index = { at: now(), folders };
    index.find = (bin, opts) => findIn(index, bin, opts);
    // A listing that started before a forget would describe the machine before the install
    // that caused it; it answers the caller that asked but is not kept.
    if (generation === startedAt) kept = index;
    return index;
  }

  /** The kept listing while it is young enough, else a new one, shared by everyone asking. */
  function index() {
    if (kept && now() - kept.at < keepMs) return Promise.resolve(kept);
    if (!building) {
      const job = build();
      building = job;
      job.finally(() => { if (building === job) building = null; }).catch(() => {});
    }
    return building;
  }

  /**
   * The full path of `bin` from a listing, or null. `ownPathOnly` looks only in this process's
   * own PATH: for a caller that then starts the command by bare name, which searches nothing else.
   */
  function findIn(listing, bin, { ownPathOnly = false } = {}) {
    const name = String(bin ?? '');
    if (!name) return null;
    const key = (n) => (platform === 'win32' ? n.toLowerCase() : n);
    const folders = ownPathOnly ? listing.folders.filter((f) => f.own) : listing.folders;
    if (platform !== 'win32') {
      for (const { dir, names } of folders) if (names.has(name)) return path.join(dir, names.get(name));
      return null;
    }
    // Windows: the first launchable copy in PATH order; failing that, the first copy at all
    // (an extensionless shim or another PATHEXT kind), as `where` plus preferredExecutablePath
    // chose. A name that already has an extension is looked for as it is.
    const others = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter((e) => e && !LAUNCHABLE.includes(e));
    const hasExt = path.extname(name) !== '';
    let fallback = null;
    for (const { dir, names } of folders) {
      if (hasExt) {
        if (names.has(key(name))) return path.join(dir, names.get(key(name)));
        continue;
      }
      for (const ext of LAUNCHABLE) {
        const k = key(name + ext);
        if (names.has(k)) return path.join(dir, names.get(k));
      }
      if (!fallback) {
        for (const ext of ['', ...others]) {
          const k = key(name + ext);
          if (names.has(k)) { fallback = path.join(dir, names.get(k)); break; }
        }
      }
    }
    return fallback;
  }

  return {
    /** Where `bin` is on PATH, or null. */
    async find(bin, opts) {
      return findIn(await index(), bin, opts);
    },
    /**
     * The listing itself (its time is `at`), with `find(bin, opts)`; the same object for as
     * long as it is kept, so an answer worked out from it can be kept exactly as long.
     */
    listing() {
      return index();
    },
    /** Where each of `bins` is, from one listing: an object by name. */
    async findAll(bins) {
      const listing = await index();
      return Object.fromEntries(bins.map((b) => [b, findIn(listing, b)]));
    },
    /** Drops the kept listing, after a tool was installed, updated or removed. */
    forget() {
      generation += 1;
      kept = null;
      building = null;
    },
  };
}

const shared = createPathLookup();

/**
 * Where `bin` is on PATH, or null, from the listing every caller in this process shares.
 * `{ ownPathOnly: true }` looks only in this process's own PATH.
 */
export function findOnPath(bin, opts) {
  return shared.find(bin, opts);
}

/** The shared PATH listing (see createPathLookup's `listing`). */
export function pathListing() {
  return shared.listing();
}

/** Where each of `bins` is on PATH, from one shared listing. */
export function findAllOnPath(bins) {
  return shared.findAll(bins);
}

/** Drops the shared listing, so the next lookup reads PATH again. */
export function forgetPathLookup() {
  shared.forget();
}
