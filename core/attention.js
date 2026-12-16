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
