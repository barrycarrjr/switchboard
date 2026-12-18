import fs from 'node:fs';
import path from 'node:path';
import { expandEnvString, readMachineEnv, readUserEnv } from './env.js';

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
 * the machine's PATH as the registry holds them now, because a running app's own PATH goes
 * stale the moment an installer adds a folder. The answer is kept for KEEP_MS, so a tool
 * installed outside Switchboard is noticed within a minute, and is dropped at once when a tool
 * is installed, updated or removed through Switchboard (forgetPathLookup).
 */
export const KEEP_MS = 60_000;

// The extensions Windows starts directly, in the order `where` lists them (PATHEXT), and the
// ones preferredExecutablePath (core/providers.js) accepts: CreateProcess cannot start an
// extensionless npm shim, so a launchable copy anywhere on PATH wins over one of those.
const LAUNCHABLE = ['.exe', '.bat', '.cmd'];

/**
 * The PATH folders to look in, in order. The persisted PATH is read the way every other
 * variable is read in this process: in the main process from the kept registry listing, which
 * waits on nothing (core/env.js, answerFromListings), and on the command line as it is now.
 */
async function pathDirs() {
  return uniqueDirs([
    process.env.PATH ?? '',
    expandEnvString(readUserEnv('Path') ?? ''),
    expandEnvString(readMachineEnv('Path') ?? ''),
  ]);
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
 * tests; the app uses the one shared lookup below.
 */
export function createPathLookup({ dirs = pathDirs, readdir = (dir) => fs.promises.readdir(dir, { withFileTypes: true }), now = Date.now, keepMs = KEEP_MS, platform = process.platform } = {}) {
  let kept = null;
  let building = null;
  let generation = 0;

  /** Every folder's file names, read at once; a folder that cannot be read holds nothing. */
  async function build() {
    const startedAt = generation;
    const list = await dirs();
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
      return { dir, names };
    }));
    const index = { at: now(), folders };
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

  /** The full path of `bin` from a listing, or null. */
  function findIn(listing, bin) {
    const name = String(bin ?? '');
    if (!name) return null;
    const key = (n) => (platform === 'win32' ? n.toLowerCase() : n);
    if (platform !== 'win32') {
      for (const { dir, names } of listing.folders) if (names.has(name)) return path.join(dir, names.get(name));
      return null;
    }
    // Windows: the first launchable copy in PATH order; failing that, the first copy at all
    // (an extensionless shim or another PATHEXT kind), as `where` plus preferredExecutablePath
    // chose. A name that already has an extension is looked for as it is.
    const others = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim().toLowerCase()).filter((e) => e && !LAUNCHABLE.includes(e));
    const hasExt = path.extname(name) !== '';
    let fallback = null;
    for (const { dir, names } of listing.folders) {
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
    async find(bin) {
      return findIn(await index(), bin);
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

/** Where `bin` is on PATH, or null, from the listing every caller in this process shares. */
export function findOnPath(bin) {
  return shared.find(bin);
}

/** Where each of `bins` is on PATH, from one shared listing. */
export function findAllOnPath(bins) {
  return shared.findAll(bins);
}

/** Drops the shared listing, so the next lookup reads PATH again. */
export function forgetPathLookup() {
  shared.forget();
}
