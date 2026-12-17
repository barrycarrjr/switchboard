// A pretend Windows registry that answers reg.exe the way the real one does, so no test
// reads or writes this computer's own start-up entry.
//
// It is shared by the suites that call core/startup.js directly (they pass `fakeReg().reg`
// in place of reg.exe) and by the command-line suites, which load fake-reg-preload.mjs into
// the command they start so that its reg.exe is this one too. It lives in test-support/
// because `node --test` would run anything under test/ as a suite.
import fs from 'node:fs';
import { APPROVED_KEY, LOGIN_ITEM_NAME, RUN_KEY } from '../core/startup.js';

export const RUN_ID = `${RUN_KEY}|${LOGIN_ITEM_NAME}`;
export const APPROVED_ID = `${APPROVED_KEY}|${LOGIN_ITEM_NAME}`;

// Letters whose second byte is 0x5C, the backslash, in Shift_JIS (Japanese: ソ 83 5C,
// 表 95 5C, 能 94 5C, 十 8F 5C) or Big5 (Traditional Chinese: 許 B3 5C, 功 A5 5C).
const SECOND_BYTE_IS_BACKSLASH = new Set(['ソ', '表', '能', '十', '許', '功']);

/**
 * How reg.exe's output reaches Node. It prints in the console's code page, not UTF-8, so a
 * letter outside plain ASCII comes back as a replacement mark (`lossy`) or as a near letter
 * (`bestFit`, "e" for "é"). In a double-byte code page (`doubleByte`) each such letter is
 * two bytes that Node cannot read as UTF-8: the first comes back as a mark, and a second
 * byte equal to the backslash comes back as a backslash. Plain ASCII always comes through.
 */
function printed(text, { lossy = false, bestFit = false, doubleByte = false } = {}) {
  if (lossy) return text.replace(/[^\x00-\x7f]/g, '�');
  if (bestFit) return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x00-\x7f]/g, '?');
  if (doubleByte) return [...text].map((c) => (c <= '\x7f' ? c : SECOND_BYTE_IS_BACKSLASH.has(c) ? '�\\' : '��')).join('');
  return text;
}

// A string as a .reg file writes it: in quotes, with a backslash as \\ and a quote as \".
const regString = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * What `reg export <key> <file> /y` writes: a UTF-16 file with its byte order mark, every
 * letter exact, the key's own values in its section and each key under it in a section of
 * its own (a subkey is a value id whose key starts with `<key>\`).
 */
function exportFile(values, key) {
  const sections = new Map([[key, []]]);
  for (const [id, data] of values.entries()) {
    const at = id.lastIndexOf('|');
    const k = id.slice(0, at);
    if (k !== key && !k.startsWith(`${key}\\`)) continue;
    if (!sections.has(k)) sections.set(k, []);
    sections.get(k).push(`${regString(id.slice(at + 1))}=${regString(data)}`);
  }
  const header = (k) => `[${k.replace(/^HKCU\\/, 'HKEY_CURRENT_USER\\')}]`;
  const body = [...sections].map(([k, lines]) => [header(k), ...lines, ''].join('\r\n')).join('\r\n');
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`Windows Registry Editor Version 5.00\r\n\r\n${body}\r\n`, 'utf16le')]);
}

/**
 * One reg.exe run against `values` (a Map of "key|name" to data). `query <key>` lists the
 * key; `query <key> /v <name>` prints one value or exits 1 when it is missing;
 * `export <key> <file> /y` writes the file exactly (see exportFile). Options: `failing`
 * (reg.exe cannot start: code null), `refused` (every read and write is refused with exit
 * 1, as a policy or a permission does), `lossy`, `bestFit` and `doubleByte` (see printed,
 * for what reg.exe prints; the export file is exact whatever the printing),
 * `exportRefused` (only the export fails, with exit 1), `exportFailsLate` (it writes the
 * file and then exits 1), `exportNoFile` (it says it worked and writes nothing),
 * `exportWrongFile` (it says it worked but leaves a file that is not UTF-16), and
 * `addRefused` (Windows refuses to write a value, as a policy can).
 */
export function regAnswer(values, args, options = {}) {
  if (options.failing) return { code: null, stdout: '' };
  const [verb, key] = args;
  const hasName = args[2] === '/v';
  const name = hasName ? args[3] : null;
  if (options.refused) return { code: 1, stdout: '' };
  if (verb === 'export') {
    if (options.exportRefused) return { code: 1, stdout: '' };
    if (options.exportNoFile) return { code: 0, stdout: '' };
    fs.writeFileSync(args[2], options.exportWrongFile ? Buffer.from(exportFile(values, key).subarray(2).toString('utf16le'), 'latin1') : exportFile(values, key));
    return { code: options.exportFailsLate ? 1 : 0, stdout: '' };
  }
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
    if (options.addRefused) return { code: 1, stdout: '' };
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
