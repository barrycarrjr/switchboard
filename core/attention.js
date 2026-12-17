/**
 * Whether anything on this computer needs the person, and how many things.
 *
 * One answer, decided here, so every place that shows it agrees: the dot on the window's
 * Health tab today, and later the tray icon and a status sentence. It is built only from
 * what Switchboard already knows (the health checks it runs), never from a guess.
 *
 * A check needs the person when it is a warning or a failure. A green check needs nothing,
 * and an "info" check is a note (a tool not installed, a local runtime not running) that
 * asks for nothing, so neither is counted: a dot that lit for a note would soon be ignored.
 */

const NEEDS_PERSON = new Set(['bad', 'warn']);

/**
 * @param {{ checks?: Array<{ id?: string, level?: string, title?: string }> }} [known]
 * @returns {{ needed: boolean, count: number, items: Array<{ id: string, level: string, title: string }> }}
 */
export function attentionSummary({ checks = [] } = {}) {
  const list = Array.isArray(checks) ? checks : [];
  // Failures first, so a caller that can show only one thing shows the worst.
  const items = list
    .filter((c) => c && NEEDS_PERSON.has(c.level))
    .map((c) => ({ id: String(c.id ?? ''), level: c.level, title: String(c.title ?? '') }))
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
  return { needed: items.length > 0, count: items.length, items };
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
