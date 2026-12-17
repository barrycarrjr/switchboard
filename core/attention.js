/**
 * Whether anything on this computer needs the person, and how many things.
 *
 * One answer, decided here, so every place that shows it agrees: the dot on the window's
 * Health tab, the status sentence under the tab strip, the same sentence in the Usage
 * Monitor and the tray hover text, and the amber dot on the tray icon. It is built only from
 * what Switchboard already knows (the health checks it runs, the "When an account runs out"
 * setting and whether lending is on), never from a guess.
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
 * @param {{ checks?: Array<{ id?: string, level?: string, title?: string }>, lending?: { on?: boolean, needsYou?: boolean } | null }} [known]
 * @returns {{ needed: boolean, count: number, items: Array<{ id: string, level: string, title: string, place: string }> }}
 */
export function attentionSummary({ checks = [], lending = null } = {}) {
  const list = Array.isArray(checks) ? checks : [];
  const items = list
    .filter((c) => c && NEEDS_PERSON.has(c.level))
    .map((c) => ({ id: String(c.id ?? ''), level: c.level, title: String(c.title ?? ''), place: PLACE_OF_CHECK }));
  if (lending?.needsYou === true) items.push({ id: 'lending-off', level: 'warn', title: 'Lending is off', place: PLACE_OF_LENDING });
  // Failures first, so a caller that can show only one thing shows the worst. The sort is
  // stable, so among warnings the checks keep their order and lending comes last.
  items.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
  return { needed: items.length > 0, count: items.length, items };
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
 * first), and that thing's id so the window can bring it into view. `tray` is the same
 * sentence fitted to STATUS_TRAY_MAX characters: as many things as fit are named and the
 * rest counted, and when not even one fits, only the count is given.
 *
 * @param {{ checks?: Array<object> | null, watchMode?: string, lending?: { on?: boolean, needsYou?: boolean } | null }} [known]
 */
export function statusView({ checks = null, watchMode = 'off', lending = null } = {}) {
  const known = Array.isArray(checks);
  const summary = attentionSummary({ checks: known ? checks : [], lending });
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
    show: first ? { place: first.place, id: first.id } : null,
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
