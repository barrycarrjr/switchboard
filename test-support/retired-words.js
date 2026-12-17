// The retired words of the window (docs/references/window-words.md), and the two small
// filters the word check applies before it looks for them. Kept here rather than in the
// test so that one list serves both the test and any script that audits a file by hand.

/** Each retired word, and the name that replaced it. Case matters only where it says so. */
export const RETIRED = [
  [/\blanes?\b/i, 'switching list, or a row of it'],
  [/\bfailover\b/i, 'switching list'],
  [/\bgateway\b/i, 'Other places, lending'],
  [/\bbroker\b/i, 'lending'],
  [/\bhub\b/i, 'address'],
  [/\bclient keys?\b|\bsecret key\b|key hint|\bissued\b/i, 'access key'],
  [/quick-connect/i, 'How to connect'],
  [/\brevoked?\b/i, 'Cancel key'],
  [/allowed scope|\bscope\b/i, 'Who may connect'],
  [/\blocalhost\b/i, 'Only this computer'],
  [/\bLAN\b/, 'my network'],
  [/\bStopped\b|\bListening\b/, 'Lending is off, Lending is on'],
  // "switchboard-lease" is the new name of the command, so only the bare word is retired.
  [/(?<!switchboard-)\bleas(e|ed|es|ing)\b/i, 'lend, lent, Lent Work'],
  [/\bpool\b/i, 'switching list'],
  [/get new token|\bmint(ed|ing)?\b|lane token/i, 'Approval (setup token), Approve, Approve again'],
  [/\bwrappers?\b|binary path/i, 'the switchboard-lease command'],
  [/live feed|routed target/i, 'Recent activity'],
  [/\bproviders?\b/i, 'tool, or AI service'],
  [/\bclients?\b(?!-)/i, 'tool'],
  [/\bharness(es)?\b/i, 'tool'],
  [/\bvia\b/i, 'through'],
  [/tools & apps|apps & bridges|\bbridges?\b/i, 'Tools, Background programs'],
  [/more actions/i, 'More'],
  [/watched process|background process(es)?\b/i, 'background program'],
  [/customizations?/i, 'Add-ons'],
  [/global rules|rules from one source|instruction files?/i, 'Shared rules'],
  [/slash commands?|\bslug\b/i, 'Skills, Short name'],
  [/marketplace|mcp catalog/i, 'Browse'],
  [/\bautomations?\b/i, 'Scheduled prompts'],
  [/\bdoctor\b/i, 'health checks'],
  [/health & settings/i, 'Health, Settings'],
  [/\bWatch:/, 'When an account runs out'],
  [/\bCURRENT\b/, 'NEW TERMINALS'],
  [/new sessions|switch to this|make default|active account|\bthe default\b/i, 'New terminals use, Use for new terminals'],
  [/\bsessions?\b/i, 'new terminals, five-hour limit'],
  [/\bquota\b|\bOUT OF QUOTA\b|\bNEARLY OUT\b|nearly out\b|\ballowance\b/i, 'usage limit, LIMIT REACHED, NEARLY AT LIMIT'],
  [/\bmetered\b|\bbudget\b/i, 'Pay per use (API key), Spending limit'],
  [/flyout|usage panel|tray panel/i, 'Usage Monitor'],
  [/\bregistrations?\b|\bregistered\b|config[- ]folder|\bprofiles?\b/i, 'account'],
  [/\bunregister(ed)?\b|\bforget\b|stop offering|stop watching|remove launcher|clear registration/i, 'Remove'],
  [/re-?authenticate/i, 'Sign in again'],
  [/expand all|compact all/i, 'Show details, Hide details'],
  [/notification hooks?|command hook|save hooks/i, 'Alerts'],
  [/\b5h\b|\bwk\b/, 'five-hour, week'],
];

/**
 * A command written for a person to type keeps the command line's words: (switchboard lanes).
 * In brackets the whole bracket is the command. Written without brackets, only the words
 * that can follow the command are taken out (a subcommand, a value, a flag, a <placeholder>),
 * so a retired word later in the same sentence is still found.
 */
export const withoutCommands = (text) => text.replace(/\(switchboard [^)]*\)|switchboard (lanes|lane-token|gateway)\b( (<[^>]*>|--?[a-z-]+|[a-z]+-[a-z0-9-]+|scope|lan|localhost|enable|disable|status|add|remove|order|budget|list|…))*/g, '');

/** Lines written to the log file go to a developer reading a log, never to the person. */
export const withoutLogLines = (src) => src.replace(/console\.(log|info|warn|error|debug)\([^\n]*/g, (m) => ' '.repeat(m.length));

/** The names that should replace each retired word found in `text`; empty when it is clean. */
export function retiredIn(text) {
  const words = withoutCommands(text);
  return RETIRED.filter(([re]) => re.test(words)).map(([, now]) => now);
}
