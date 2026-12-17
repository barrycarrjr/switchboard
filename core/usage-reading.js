import { PROVIDERS, antigravityAccount } from './accounts.js';

/**
 * Whether Switchboard reads usage for a tool, what it says when it does not, and the
 * readings it holds by account. The account cards, the Switching list and the tray menu all
 * ask here, so one of them cannot say a tool reports no usage while another waits for a
 * reading that will never come, or shows a reading another never sees.
 */

/** What a card or a switching list row says for a tool Switchboard reads no usage for. */
export const USAGE_NOT_REPORTED = 'Usage not reported';

const NO_READER_NOTE = 'This tool has no usage reading Switchboard can read.';

// Antigravity is not an account tool (it keeps one Google sign-in for the whole machine), so
// it has no PROVIDERS entry, but Switchboard does read its usage from its own command-line
// tool (fetchAntigravityQuota), and the tray shows that reading.
const READ_APART = new Set(['antigravity']);

/** Whether Switchboard reads usage for this tool at all. */
export function reportsUsage(toolId) {
  return Boolean(PROVIDERS[toolId]?.quota) || READ_APART.has(toolId);
}

/**
 * The answer for one tool: `reported`, and for a tool that reports none the title a card or
 * row shows and the sentence that says why (the vendor's own reason where one is known).
 */
export function usageReporting(toolId) {
  if (reportsUsage(toolId)) return { reported: true, title: null, note: null };
  return { reported: false, title: USAGE_NOT_REPORTED, note: PROVIDERS[toolId]?.quotaNote ?? NO_READER_NOTE };
}

/**
 * Every usage reading Switchboard holds, by account id: the account readings the tray's
 * pass took, and Antigravity's one machine-wide reading filed under its account's id, the
 * way the shared cache files it (antigravityAccount), so a switching list row on Antigravity
 * reads the same figures the tray menu shows.
 */
export function usageReadings({ quotas = {}, antigravityQuota = null } = {}) {
  if (!antigravityQuota) return quotas;
  return { ...quotas, [antigravityAccount().id]: antigravityQuota };
}
