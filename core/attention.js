import crypto from 'node:crypto';
import { stateTone } from './state-tones.js';
import { configWrites } from './paths.js';
import { environmentWrites } from './env.js';

/**
 * Whether anything on this computer needs the person, and how many things.
 *
 * One answer, decided here, so every place that shows it agrees: the dot on the window's
 * Health tab, the status sentence under the tab strip, the same sentence in the Usage
 * Monitor and the tray hover text, and the amber dot on the tray icon. It is built only from
 * what Switchboard already knows, never from a guess: the health checks it runs (among them
 * each of Switchboard's own accounts' sign-in, a tool that is not on PATH and each T3 Code
 * environment, judged as Other places judges it), the "When an account runs out" setting,
 * whether lending is on, and the other things the window and the Usage Monitor draw in amber
 * or red: the Usage Monitor's warnings, a switching list row that cannot be used until it is
 * fixed, a sign-in T3 Code still needs, an MCP server waiting for a sign-in or still on in a
 * tool where it was switched off, a tool whose MCP list cannot be read, shared rules or
 * skills out of step, and on Tools, Local models, a saved Ollama server whose last check
 * failed or found a model missing, a try at adding the models to T3 Code that did not finish
 * and a chosen fallback that cannot run here (core/tray.js, core/switching-list.js,
 * core/t3env.js, core/mcp.js, core/rules-sync.js, core/skills-sync.js, core/ollama.js). Whatever is none of these is drawn grey
 * (core/state-tones.js), such as the sign-in of a tool whose accounts Switchboard does not
 * switch. `test/ui-amber-counted.test.js` draws each card and row kind with the page's own
 * code and checks that every amber or red mark on it is counted here, and
 * `test/ui-tone-rules.test.js` lists every stylesheet rule that draws amber or red.
 *
 * Three kinds of amber and red are not counted, because nothing on this computer can be done
 * about them but wait: usage nearing or at a limit, or a usage reading that failed, which is
 * shown on each account and which switching deals with; a vendor's own service status, on
 * Health; and the record of requests already answered or refused, under Recent activity.
 *
 * A check needs the person when it is a warning or a failure. A green check needs nothing,
 * and an "info" check is a note (a tool not installed, a local runtime not running) that
 * asks for nothing, so neither is counted: a dot that lit for a note would soon be ignored.
 */

const NEEDS_PERSON = new Set(['bad', 'warn']);

/** Where "Show" takes the person for each kind of thing: a window tab. */
const PLACE_OF_CHECK = 'health';
const PLACE_OF_LENDING = 'gateway';

/**
 * Whether lending is on, and whether it being off needs the person. Off needs the person
 * only when something depends on it: lending was turned on but is not running (it could
 * not start), or an access key or a T3 Code environment was set up, which cannot borrow
 * anything while lending is off. Off with nothing set up is how a new computer starts, and
 * asks for nothing.
 *
 * @param {{ settings?: object, running?: boolean }} [known]
 * @returns {{ on: boolean, needsYou: boolean }}
 */
export function lendingAttention({ settings = {}, running = false } = {}) {
  const on = running === true;
  const wanted = settings?.gateway?.enabled === true;
  const count = (map) => (map && typeof map === 'object' && !Array.isArray(map) ? Object.keys(map).length : 0);
  const placesSetUp = count(settings?.gatewayKeys) + count(settings?.t3Environments);
  return { on, needsYou: !on && (wanted || placesSetUp > 0) };
}

/**
 * `others` are things that need the person found outside the health checks, already in the
 * same shape ({ id, level, title, place }): core/tray.js trayWarningNeeds,
 * core/switching-list.js switchingListNeeds, core/t3env.js t3SignInNeeds, core/mcp.js
 * mcpNeeds, core/rules-sync.js rulesNeeds, core/skills-sync.js skillsNeeds and
 * core/ollama.js localModelsNeeds make them. Each
 * account is counted once (onceByAccount).
 *
 * @param {{ checks?: Array<{ id?: string, level?: string, title?: string }>, lending?: { on?: boolean, needsYou?: boolean } | null, others?: Array<{ id?: string, level?: string, title?: string, place?: string }> }} [known]
 * @returns {{ needed: boolean, count: number, items: Array<{ id: string, level: string, title: string, place: string }> }}
 */
export function attentionSummary({ checks = [], lending = null, others = [] } = {}) {
  const list = Array.isArray(checks) ? checks : [];
  const extra = onceByAccount(list, Array.isArray(others) ? others : []);
  // const items = list
  //   .filter((c) => c && NEEDS_PERSON.has(c.level))
  //   .map((c) => ({ id: String(c.id ?? ''), level: c.level, title: String(c.title ?? ''), place: PLACE_OF_CHECK }));
  // A check is named by what needs the person (`needs`, core/doctor.js), never by a title
  // that can describe the part that is fine.
  const items = list
    .filter((c) => c && NEEDS_PERSON.has(c.level))
    .map((c) => ({ id: String(c.id ?? ''), level: c.level, title: String(c.needs ?? c.title ?? ''), place: PLACE_OF_CHECK }));
  // for (const o of Array.isArray(others) ? others : []) {
  for (const o of extra) {
    if (!o || !NEEDS_PERSON.has(o.level) || !o.place) continue;
    items.push({ id: String(o.id ?? ''), level: o.level, title: String(o.title ?? ''), place: String(o.place) });
  }
  if (lending?.needsYou === true) items.push({ id: 'lending-off', level: 'warn', title: 'Lending is off', place: PLACE_OF_LENDING });
  // Failures first, so a caller that can show only one thing shows the worst. The sort is
  // stable, so among warnings the checks keep their order and lending comes last.
  items.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
  return { needed: items.length > 0, count: items.length, items };
}

/**
 * The things found outside the health checks, each account counted once: when a health
 * check says an account's sign-in needs the person (`signInOf`, core/doctor.js), anything
 * else found for that account (`accountId`, such as its switching list row with no spending
 * limit) is dropped, because that row shows the sign-in first and says nothing else
 * (core/switching-list.js rowState). One thing to fix, one count.
 */
export function onceByAccount(checks = [], others = []) {
  const signIns = new Set((Array.isArray(checks) ? checks : []).filter((c) => c && NEEDS_PERSON.has(c.level) && c.signInOf).map((c) => String(c.signInOf)));
  return (Array.isArray(others) ? others : []).filter((o) => !(o && o.accountId && signIns.has(String(o.accountId))));
}

/** The "Switching:" word for each "When an account runs out" choice (core/everyday.js). */
const SWITCHING_WORDS = { off: 'off', notify: 'tell me', auto: 'automatic' };

/** How many things the window's sentence names before it counts the rest. */
export const STATUS_WINDOW_ITEMS = 3;

/**
 * The longest status sentence the tray hover gives to itself. Windows shows 127 characters
 * of hover text in all (core/tray.js, TOOLTIP_LIMIT), and the accounts and their usage
 * follow the sentence, so it leaves them room for a line or two.
 */
export const STATUS_TRAY_MAX = 90;

/** One thing's title as a sentence of its own. */
function asSentence(title) {
  const t = String(title ?? '').trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/** "2 things need you: A. B." naming at most `max` of them, and counting the rest. */
function needsSentence(items, max) {
  const n = items.length;
  const head = `${n} ${n === 1 ? 'thing needs' : 'things need'} you`;
  if (max <= 0) return `${head}.`;
  const named = items.slice(0, max).map((i) => asSentence(i.title));
  const rest = n - named.length;
  return `${head}: ${named.join(' ')}${rest > 0 ? ` And ${rest} more.` : ''}`;
}

/**
 * The one status sentence, decided here so the window, the Usage Monitor and the tray say
 * the same thing: "Nothing needs you. Switching: automatic. Lending: on." or "2 things need
 * you: Claude Code Work is not signed in. Lending is off." Before the health checks have run
 * once it does not claim that nothing needs the person; it says they have not been checked.
 *
 * `show` is where "Show" goes: the tab of the first thing that needs the person (the worst
 * first), that thing's id so the window can bring it into view, and `action`, the same as
 * the Usage Monitor sends it to open the window there (`open:health?check=<id>`). `tone` is
 * the sentence's colour (core/state-tones.js) and `healthCount` how many of the things are
 * health checks, which the dot on the Health tab counts. `tray` is the same
 * sentence fitted to STATUS_TRAY_MAX characters: as many things as fit are named and the
 * rest counted, and when not even one fits, only the count is given.
 *
 * @param {{ checks?: Array<object> | null, watchMode?: string, lending?: { on?: boolean, needsYou?: boolean } | null, others?: Array<object> }} [known]
 */
export function statusView({ checks = null, watchMode = 'off', lending = null, others = [] } = {}) {
  const known = Array.isArray(checks);
  const summary = attentionSummary({ checks: known ? checks : [], lending, others });
  const switching = SWITCHING_WORDS[watchMode] ?? SWITCHING_WORDS.off;
  const lendingWord = lending?.on === true ? 'on' : 'off';
  const first = summary.items[0] ?? null;
  let text;
  let tray;
  if (summary.needed) {
    text = needsSentence(summary.items, STATUS_WINDOW_ITEMS);
    tray = null;
    for (let max = summary.items.length; max >= 0 && !tray; max -= 1) {
      const line = needsSentence(summary.items, max);
      if (line.length <= STATUS_TRAY_MAX || max === 0) tray = line;
    }
  } else {
    text = `${known ? 'Nothing needs you.' : 'Not checked yet.'} Switching: ${switching}. Lending: ${lendingWord}.`;
    tray = text;
  }
  return {
    ...summary,
    known,
    switching,
    lending: lendingWord,
    text,
    tray,
    tone: stateTone(summary.needed ? 'needs-you' : known ? 'nothing-needs-you' : 'not-checked'),
    healthCount: summary.items.filter((i) => i.place === PLACE_OF_CHECK).length,
    show: first ? { place: first.place, id: first.id, action: showAction(first) } : null,
  };
}

/** What the Usage Monitor sends to open the window where one thing is (the window reads it back with navigationTarget). */
function showAction(item) {
  return item.place === PLACE_OF_CHECK && item.id ? `open:${item.place}?check=${encodeURIComponent(item.id)}` : `open:${item.place}`;
}

/**
 * Whether two answers would be drawn the same: what the sentence says, its colour, where
 * Show goes and the Health dot's count. A redraw is needed only when this changes.
 */
export function statusKey(view) {
  return JSON.stringify([view?.needed ?? null, view?.text ?? null, view?.tray ?? null, view?.tone ?? null, view?.healthCount ?? null, view?.show?.action ?? null]);
}

/**
 * The parts of the settings file the status answer and the health checks read, and only
 * those fields: whether lending is on, which access keys exist (and whether each can be
 * read), the T3 Code environments, the switching list with its spending limits, and each
 * approval's account, setup token, state and the sign-in it was given under, the shared
 * AI folder the shared rules and skills are read from, and the Local models server, fallback
 * and tries at adding the models. A change to any
 * of them, from the window or from `switchboard` in a terminal, runs the checks again; a
 * change to anything else does not: where a window was left, a colour scheme, and above all
 * the bookkeeping lending writes on every request it serves (a key's last use, where from,
 * the account and row it lent, its count for the day) and the hourly approval check's time
 * stamp, which would otherwise run the checks after every lent request. The "When an account
 * runs out" choice is read when the sentence is built and redraws it through its own notice,
 * so it needs no run. Kept as a hash, because the keys and approvals hold secrets and this
 * value is kept in memory to compare.
 */
// const STATUS_SETTINGS = ['gateway', 'gatewayKeys', 't3Environments', 'lanes', 'spendPolicies', 'laneTokens'];
const pick = (record, fields) => Object.fromEntries(fields.map((f) => [f, record?.[f] ?? null]));
const eachOf = (map, fields) => Object.fromEntries(Object.entries(map && typeof map === 'object' ? map : {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, record]) => [id, pick(record, fields)]));
export function statusSettingsKey(settings) {
  // const picked = STATUS_SETTINGS.map((name) => [name, settings?.[name] ?? null]);
  const picked = {
    gateway: pick(settings?.gateway, ['enabled']),
    gatewayKeys: eachOf(settings?.gatewayKeys, ['unreadable', 'purpose']),
    t3Environments: settings?.t3Environments ?? null,
    lanes: settings?.lanes ?? null,
    spendPolicies: eachOf(settings?.spendPolicies, ['budget']),
    laneTokens: eachOf(settings?.laneTokens, ['accountId', 'token', 'dead', 'unreadable', 'organizationUuid', 'accountUuid']),
    // The shared AI folder, which the shared rules and skills parts read.
    sharedAiFolder: settings?.sharedAiFolder ?? null,
    // Local models: the saved server and fallback, which decide whether this computer's Pi
    // can run the fallback (read again by the next run), and each try at adding the models.
    ollama: {
      endpoint: settings?.ollamaEndpoint ?? null,
      fallback: settings?.ollamaFallback ?? null,
      handovers: eachOf(settings?.ollamaHandovers, ['at', 'ok', 'origin']),
    },
  };
  return crypto.createHash('sha256').update(JSON.stringify(picked)).digest('hex');
}

/**
 * How often the tray works the status answer out again with the window shut (src/main.js, the
 * tray pass), so the amber dot is never further behind than this.
 */
export const TRAY_PASS_MS = 5 * 60 * 1000;

/**
 * How old a status answer a window just shown may take instead of running the checks: a
 * minute, as before the tray pass took five. Opening the window is what catches a change no
 * event reports (an account added from the command line, a sign-out in a tool's own terminal,
 * a variable or a PATH folder set outside Switchboard), and a run now costs a few program
 * starts, not about fifty.
 */
export const SHOWN_REUSE_MS = 60 * 1000;

/** Every write this process has made that a drawing of the window reads: config files and variables. */
export function writesSoFar() {
  return `${configWrites()}:${environmentWrites()}`;
}

/**
 * One piece of work shared by everyone who asks while it runs, but only with callers that
 * asked since the last write: `version` counts the writes the work reads (config files and
 * environment variables, writesSoFar), and an ask made after a write starts its own run,
 * because a run that began before the write would show the state from before it (a spending
 * limit just set drawn as the old one). `drop` stops sharing the current run, for any other
 * change.
 *
 * @param {() => Promise<any>} work
 * @param {{ version?: () => any }} [options]
 */
export function sharedUntilWritten(work, { version = writesSoFar } = {}) {
  let shared = null;
  return {
    ask() {
      const v = version();
      if (shared && shared.version === v) return shared.job;
      const entry = { version: v, job: null };
      // Started at once, as the ask itself, so it reads what was written before this moment.
      try { entry.job = Promise.resolve(work()); } catch (err) { entry.job = Promise.reject(err); }
      shared = entry;
      entry.job.finally(() => { if (shared === entry) shared = null; }).catch(() => {});
      return entry.job;
    },
    drop() {
      shared = null;
    },
  };
}

/**
 * Runs `steps` one after another, as one pass, and never two passes at once: a pass asked for
 * while one is still working gets that one. A step that fails costs only itself. The tray's
 * five-minute pass reads the usage and sign-ins first and runs the health checks after, so the
 * checks find those readings (and the shared tool lookup and registry listing) already made
 * instead of starting the same work beside them at the same moment.
 *
 * @param {Array<() => any>} steps
 */
export function passOneAtATime(steps) {
  let running = null;
  return () => {
    if (!running) {
      running = (async () => {
        for (const step of steps) {
          try { await step(); } catch { /* the next step and the next pass still run */ }
        }
      })().finally(() => { running = null; });
    }
    return running;
  };
}

/**
 * The one status answer and when it is worked out again, for the main process.
 *
 * `check` runs the health checks and `extras` finds the other things that need the person
 * that cost a run to find (switching list rows, T3 Code sign-ins); both run together, one run
 * at a time (oneRunAtATime). `facts` reads what is cheap and current at the moment of asking
 * (the settings, whether lending runs, the tray's warnings, what Local models last found,
 * all synchronous and none of it a file read beyond the settings), and `answer`
 * builds the sentence from the last run and those facts without running anything. `redraw`
 * is called with the new answer whenever it would be drawn differently (statusKey), so the
 * window's line and Health dot, the tray icon and hover and the Usage Monitor are redrawn
 * together from one answer; `drawn` records an answer drawn by any other redraw so the next
 * comparison is with what is really on screen.
 *
 * The checks run again on events, not only on a timer: `recheckSoon` (after a sign-in lands,
 * a T3 Code environment is set up or removed, lending finishes starting, the window is shown)
 * waits `debounceMs` so a burst of events costs one run, and a run never starts beside one
 * already working. `noticeSettings` and `noticeSignIns` call it only when what they are given
 * differs from last time; the first value they see is only remembered.
 */
// export function statusKeeper({ check, extras = async () => [], facts = () => ({}), redraw = () => {}, debounceMs = 1500, shownReuseMs = TRAY_PASS_MS, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
export function statusKeeper({ check, extras = async () => [], facts = () => ({}), redraw = () => {}, debounceMs = 1500, shownReuseMs = SHOWN_REUSE_MS, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now } = {}) {
  let last = null;
  let lastKey = null;
  let timer = null;
  const seen = { settings: undefined, signIns: undefined, accounts: undefined };
  // Each part of the extras is found on its own (statusExtras in src/main.js), so one that
  // fails costs only itself; a whole failure keeps the last answer rather than dropping it.
  const runs = oneRunAtATime(async () => {
    // const [checks, others] = await Promise.all([check(), extras().catch(() => [])]);
    // last = { checks, others: Array.isArray(others) ? others : [] };
    const [checks, others] = await Promise.all([check(), extras().catch(() => null)]);
    last = { checks, others: Array.isArray(others) ? others : (last?.others ?? []) };
    changed();
    return checks;
  }, { now });

  /** The answer now, from the last run and the facts as they are at this moment. */
  function answer(current = facts()) {
    const f = current ?? {};
    const known = Array.isArray(last?.checks);
    return statusView({
      checks: last?.checks ?? null,
      watchMode: f.settings?.quotaWatch,
      lending: lendingAttention({ settings: f.settings ?? {}, running: f.running === true }),
      // `others` among the facts: things known at the moment of asking without a run, such as
      // what Local models last found (core/ollama.js localModelsNeeds).
      others: [...(typeof f.warnings === 'function' ? f.warnings({ checksKnown: known }) : []), ...(Array.isArray(f.others) ? f.others : []), ...(last?.others ?? [])],
    });
  }
  /** Records an answer some redraw has just drawn. */
  function drawn(view) {
    lastKey = statusKey(view);
  }
  /** Redraws everything when the answer has changed since it was last drawn; says whether it did. */
  function changed(current) {
    const view = answer(current);
    const key = statusKey(view);
    if (key === lastKey) return false;
    lastKey = key;
    redraw(view);
    return true;
  }
  /** Runs the checks again shortly, once for a burst of requests. */
  function recheckSoon() {
    if (timer) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      runs.fresh().catch(() => {});
    }, debounceMs);
  }
  /** Runs the checks again when `value` differs from the last one seen under `name`. */
  function notice(name, value) {
    const before = seen[name];
    seen[name] = value;
    if (before !== undefined && before !== value) recheckSoon();
  }
  return {
    answer,
    drawn,
    changed,
    recheckSoon,
    noticeSettings: (settings) => notice('settings', statusSettingsKey(settings)),
    noticeSignIns: (signedIn) => notice('signIns', JSON.stringify(signedIn ?? {})),
    noticeAccounts: (signature) => notice('accounts', String(signature ?? '')),
    // Anything else a run reads that changes outside it (a rules or skills sync that wrote
    // or failed something), under its own name; the first value is only remembered.
    notice: (name, value) => notice(`other:${name}`, String(value ?? '')),
    // What a run itself just found, under the same name, remembered without starting another
    // run: the run that found it already holds it, so a page that later shows the same answer
    // starts nothing, and one change costs one run, not two.
    remember: (name, value) => { seen[`other:${name}`] = String(value ?? ''); },
    run: runs.run,
    recent: runs.recent,
    fresh: runs.fresh,
    /**
     * The answer for a window just shown: the kept one while it is under `shownReuseMs` (a
     * minute) old, else a run, shared with one already working. Five minutes was tried, to
     * match the tray pass, but some changes have no event that runs the checks again (an
     * account added from the command line, a sign-out in a tool's own terminal, a variable or
     * PATH folder set outside Switchboard), and opening the window is how those are caught.
     */
    whenShown: () => runs.recent(shownReuseMs),
  };
}

/**
 * Answers kept between status runs, each with the key it was worked out for (src/main.js
 * keeps the MCP, rules and skills parts this way). `get` hands back the kept answer while
 * the key is the same and works it out again, once, when the key changed or nothing is kept;
 * `set` keeps an answer worked out elsewhere (a sync that just ran, a page that just read
 * the same state), so the next run needs no work of its own.
 */
export function keptAnswers() {
  const kept = new Map();
  return {
    get(name, key, work) {
      const k = kept.get(name);
      if (k && k.key === key) return k.value;
      const value = work();
      kept.set(name, { key, value });
      return value;
    },
    set(name, key, value) {
      kept.set(name, { key, value });
    },
  };
}

/**
 * The tray icon for a status answer: the plain icon, or the one with a small amber dot
 * while something needs the person. Both pictures are drawn by `npm run icons`
 * (scripts/make-icons.js) and are never kept in the repository.
 */
export function trayIconFile(status) {
  return status?.needed === true ? 'tray-attention.png' : 'tray.png';
}

/**
 * Runs the health checks one at a time. A request made while a run is still working gets
 * that run's answer rather than starting a second run beside it: the checks start one
 * process per known tool, and a notice that opens Health asks for them twice at once (the
 * page draws Checks, and the window being shown refreshes the dot). The last answer is
 * kept with the time it finished, so a caller that can live with an answer of a given age
 * (the dot) takes it without running anything, and a caller that needs the state after a
 * change (`fresh`) waits for the run in progress and then starts its own.
 *
 * @param {() => Promise<any>} job
 * @param {{ now?: () => number }} [opts]
 */
export function oneRunAtATime(job, { now = Date.now } = {}) {
  let inFlight = null;
  let last = null;
  /** A run now, or the one already working. */
  const run = () => {
    if (!inFlight) {
      inFlight = Promise.resolve()
        .then(job)
        .then((value) => { last = { at: now(), value }; return value; })
        .finally(() => { inFlight = null; });
    }
    return inFlight;
  };
  /** The run already working, else an answer under `maxAgeMs` old, else a new run. */
  const recent = (maxAgeMs) => {
    if (inFlight) return inFlight;
    if (last && now() - last.at < maxAgeMs) return Promise.resolve(last.value);
    return run();
  };
  /**
   * A run that starts only after any run already working has finished, so its answer
   * reflects everything done before it was asked for (Run checks again, and the redraw
   * after a fix). Requests made while it waits share the one new run.
   */
  const fresh = () => (inFlight ? inFlight.catch(() => {}) : Promise.resolve()).then(() => run());
  return { run, recent, fresh };
}
