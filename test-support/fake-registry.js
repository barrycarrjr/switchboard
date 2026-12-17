// A pretend Windows registry that answers reg.exe the way the real one does, so no test
// reads or writes this computer's own start-up entry.
//
// It is shared by the suites that call core/startup.js directly (they pass `fakeReg().reg`
// in place of reg.exe) and by the command-line suites, which load fake-reg-preload.mjs into
// the command they start so that its reg.exe is this one too. It lives in test-support/
// because `node --test` would run anything under test/ as a suite.
import { APPROVED_KEY, LOGIN_ITEM_NAME, RUN_KEY } from '../core/startup.js';

export const RUN_ID = `${RUN_KEY}|${LOGIN_ITEM_NAME}`;
export const APPROVED_ID = `${APPROVED_KEY}|${LOGIN_ITEM_NAME}`;

/**
 * How reg.exe's output reaches Node. It prints in the console's code page, not UTF-8, so a
 * letter outside plain ASCII comes back as a replacement mark (`lossy`) or as a near letter
 * (`bestFit`, "e" for "é"). Plain ASCII always comes through.
 */
function printed(text, { lossy = false, bestFit = false } = {}) {
  if (lossy) return text.replace(/[^\x00-\x7f]/g, '�');
  if (bestFit) return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x00-\x7f]/g, '?');
  return text;
}

/**
 * One reg.exe run against `values` (a Map of "key|name" to data). `query <key>` lists the
 * key; `query <key> /v <name>` prints one value or exits 1 when it is missing. Options:
 * `failing` (reg.exe cannot start: code null), `refused` (every read and write is refused
 * with exit 1, as a policy or a permission does), `lossy` and `bestFit` (see printed).
 */
export function regAnswer(values, args, options = {}) {
  if (options.failing) return { code: null, stdout: '' };
  const [verb, key] = args;
  const hasName = args[2] === '/v';
  const name = hasName ? args[3] : null;
  if (options.refused) return { code: 1, stdout: '' };
  if (verb === 'query') {
    const type = key === APPROVED_KEY ? 'REG_BINARY' : 'REG_SZ';
    const line = (n, data) => `    ${n}    ${type}    ${data}\r\n`;
    if (!hasName) {
      const lines = [...values.entries()].filter(([id]) => id.startsWith(`${key}|`)).map(([id, data]) => line(id.slice(key.length + 1), data));
      return { code: 0, stdout: printed(`\r\n${key}\r\n${lines.join('')}\r\n`, options) };
    }
    const id = `${key}|${name}`;
    if (!values.has(id)) return { code: 1, stdout: '' };
    return { code: 0, stdout: printed(`\r\n${key}\r\n${line(name, values.get(id))}\r\n`, options) };
  }
  if (verb === 'add') {
    values.set(`${key}|${name}`, args[args.indexOf('/d') + 1]);
    return { code: 0, stdout: '' };
  }
  if (verb === 'delete') return { code: values.delete(`${key}|${name}`) ? 0 : 1, stdout: '' };
  return { code: 1, stdout: '' };
}

/** A registry in memory with a `reg` function to pass to core/startup.js, and what it was asked. */
export function fakeReg(initial = {}, options = {}) {
  const values = new Map(Object.entries(initial));
  const calls = [];
  const reg = async (args) => {
    calls.push(args);
    return regAnswer(values, args, options);
  };
  return { reg, values, calls, run: () => values.get(RUN_ID), approved: () => values.get(APPROVED_ID) };
}
