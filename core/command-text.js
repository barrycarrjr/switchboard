/**
 * Words from core that hold a command for a terminal, marked where they are made.
 *
 * The command line prints an error or a result as one line, command and all ("change the
 * folder with: switchboard settings shared-folder <folder>"), which is right in a terminal.
 * The window must not show that line in a toast: a toast fades after a few seconds, before a
 * command can be typed from it, and the window usually has its own control for the same step.
 * So the place that makes such words marks them: `command` is the command alone, to be shown
 * on its own line with Copy (the window's actionNote), and `windowText` the same message in
 * the window's words, without the command. The main process hands both to the window
 * (windowFailure), and the window reads the mark rather than guessing from the words.
 * `test/command-text.test.js` reads every core file and fails on an error or a detail that
 * holds a command and is not marked or explained.
 */

/** An error whose message holds a command, with the command and the window's words apart. */
export function commandError(message, { command = null, windowText = null } = {}) {
  const error = new Error(message);
  if (command) error.command = command;
  if (windowText) error.windowText = windowText;
  return error;
}

/** Whether an error was marked by commandError. */
export function isMarked(error) {
  return Boolean(error && (typeof error.windowText === 'string' || typeof error.command === 'string'));
}

/**
 * What the main process answers the window for a marked error, instead of letting it cross
 * the bridge as a bare message: `ok: false`, the window's words, and the command apart from
 * them (null when the window needs none). The window shows it in a message that stays until
 * Dismiss, because each of these is a next step only the person can take.
 */
export function windowFailure(error) {
  return {
    ok: false,
    error: String(error?.windowText ?? error?.message ?? error),
    command: typeof error?.command === 'string' && error.command ? error.command : null,
  };
}
