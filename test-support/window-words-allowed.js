// The places a retired window word (test-support/retired-words.js) is still the right one,
// for test/window-words.test.js. Each entry says why. Everything else that a person can
// read in a scanned file and that holds a retired word fails the test.
//
// - `texts` allows exact strings, as the reader returns them (a template literal's ${...}
//   parts read as an ellipsis). Use it for a sentence only the command line prints, an
//   answer sent over HTTP to another place's program, or a value that is stored and never
//   shown in the window as it is.
// - `strip` takes a phrase out of every string of that file before it is read. Use it for
//   another program's own words, such as Windows' "user scope" or T3 Code's menu names.
//
// An allowance that no longer matches anything also fails the test, so this list stays an
// exact account of what is kept. The full trace of each one (who calls it, where it is
// shown) is in the retired-words inventory written with this list.

/**
 * Files under core/ that the main process never loads, so nothing in them can reach the
 * window, the Usage Monitor, the tray or a notice. The test checks that each one really is
 * out of src/main.js's reach, and that every core file out of its reach is named here.
 */
export const COMMAND_LINE_ONLY = [
  ['core/browser-curl.js', 'a helper for command-line fetches'],
  ['core/errors.js', 'the phrases a run\'s output is matched against; printed only by switchboard run'],
  ['core/handoff.js', 'the note switchboard run writes for the next account when one runs out'],
  ['core/piped-input.js', 'reads what is piped into switchboard run'],
  ['core/runargs.js', 'the command line\'s own argument errors'],
  ['core/status.js', 'switchboard status'],
  ['core/transcripts.js', 'what switchboard run says about carrying a conversation over'],
];

const UNKNOWN_CLIENT = 'unknown client: …';

export const ALLOWED = [
  // The one line that tells a person the command line's word for a switching list row.
  // It is worded in core with the rest of the Switching list page (switchingListView).
  { file: 'core/switching-list.js', texts: ['The command line calls each row a lane (switchboard lanes).'] },
  // The argument error of switchboard run's Qwen choice. Only the command line prints it,
  // and --lane and --fallback-lane are the command's own flags.
  { file: 'core/ollama.js', texts: ['Usage: run [--lane|--fallback-lane]'] },
  // The start of two outcomes the lending server records, which Recent activity matches to
  // tell Switchboard's own refusals from the AI service's answers. Matched, never shown.
  { file: 'src/ui/other-places.js', texts: ['Use /v1/lease', 'No ready metered'] },
  // OAuth 2.0's own field names for pre-approved app credentials, and the MCP server toggle
  // label distinguishing personal interactive runs ("My sessions") from remote workers.
  { file: 'src/ui/addons.js', strip: /\bClient (ID|Secret)\b|\bMy sessions\b/g },
  // The compact hover text has about 127 characters for every account, so it keeps the
  // short forms; the menu and the Usage Monitor spell them out.
  { file: 'core/tray.js', texts: ['wk out'] },
  // The old form of an Antigravity meter name, from which the meter's key is still made
  // ("gemini-5h-"), so a reading keeps the key the tray and the switching rules find it by.
  // Only the key is made from it; the name a person reads says five-hour.
  { file: 'core/quota.js', texts: ['… (5h)'] },
  // Windows says an environment variable is set at machine or user scope. That scope is
  // Windows' own word, not "who may connect".
  { file: 'core/doctor.js', strip: /(\bmachine|\buser|…) scope\b/gi },
  // T3 Code's own menu names, which the setup log tells a person to click in T3 Code.
  { file: 'core/t3env.js', strip: /Settings, Providers(, Usage providers)?/g },
  { file: 'core/t3local.js', strip: /Settings, Providers(, Usage providers)?/g },
  // The shell script Switchboard runs on the other computer: the words its lines report
  // back by (emit lease, emit wrapper), the files it writes there and T3 Code's own folder
  // names. A person never reads them; the setup log words each answer itself.
  { file: 'core/t3env.js', strip: /\bemit [a-z]+\b|\bbroker-(url|port)\b|\/userdata\/providers\//g },
  // A comment line inside each start script written on the other computer. Changing it
  // would change every written script, and setups compare them to see what is out of date.
  { file: 'core/t3env.js', texts: ["# the … account from Switchboard's lease broker. Running the setup again rewrites it."] },
  // The name of the script file this computer's T3 Code runs, written into its error line.
  { file: 'core/t3local.js', strip: /\bclaude-leased\b/g },
  // The plain English word in a ready-made item's own title and description in Browse. It
  // does not name Switchboard's scheduled prompts.
  {
    file: 'core/customizations.js',
    texts: [
      'Playwright Browser Automation',
      'Browser automation and end-to-end test generation powered by Playwright accessibility snapshots.',
    ],
  },
  // An id the window never sends: it offers only the tools core listed, so only a command
  // typed with a wrong name (switchboard skills enable <name> <client>) reaches these.
  { file: 'core/customizations.js', texts: [UNKNOWN_CLIENT] },
  { file: 'core/mcp.js', texts: [UNKNOWN_CLIENT] },
  { file: 'core/skills-sync.js', texts: [UNKNOWN_CLIENT] },
  { file: 'core/accounts.js', texts: ['unknown provider: …'] },
  // Why a tool has no sign-out command: only a test reads it today, nothing shows it.
  {
    file: 'core/accounts.js',
    texts: [
      'Gemini CLI signs out only from inside its own session, so Switchboard has no command to offer.',
      'Qwen Code signs out only from inside its own session, so Switchboard has no command to offer.',
    ],
  },
  { file: 'core/signout.js', texts: ['Unknown provider.'] },
  // A Windows registry path, not words.
  { file: 'core/env.js', texts: ['HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'] },
  // The PowerShell line the Approve terminal runs: the command's own name and arguments.
  {
    file: 'core/signin.js',
    texts: ["Start-Process -FilePath $env:SWITCHBOARD_EXE -ArgumentList ([char]34 + $env:SWITCHBOARD_CLI + [char]34), 'lane-token', $env:SWITCHBOARD_LANE_ID, '--from-env' -NoNewWindow -Wait"],
  },
  // switchboard gateway's own labels and errors. The window's Who may connect box offers
  // only valid choices in its own words, and the window has no port box.
  {
    file: 'core/gateway-keys.js',
    texts: [
      'Localhost only (127.0.0.1)',
      'Localhost + WSL (127.0.0.1 + 172.16.0.0/12)',
      'Localhost + WSL + LAN (10.x / 192.168.x / 100.64.x)',
      'invalid gateway scope "…". Expected one of: …',
      'gateway port must be an integer between 1024 and 65535',
    ],
  },
  // Answers sent over HTTP to the other place's program. The switchboard-lease command
  // prints only the reason code from them, never this text, and the window words these
  // requests itself (Recent activity).
  {
    file: 'core/gateway-keys.js',
    texts: [
      'Caller address … is outside the gateway listener scope (…).',
      'Missing Switchboard client key. Pass an sb-key-... token in Authorization: Bearer or x-api-key.',
      'Invalid or revoked Switchboard client key.',
      'Client key "…" is scoped to … and cannot be used from ….',
    ],
  },
  {
    file: 'core/gateway.js',
    texts: [
      'No lanes are configured in Switchboard.',
      'No configured lanes match the requested provider or harness.',
      'Healthy Claude lanes exist, but none have a live setup-token minted yet. Run: switchboard lane-token',
      'No healthy lane is currently available.',
      'laneId is required in /v1/lease/report',
      'Request body exceeds maximum gateway limit',
      'Browser requests are not permitted on the Switchboard Gateway.',
      'Switchboard Gateway does not route …. Use /v1/info, /v1/lease, /v1/lease/report, or metered /v1/messages and /v1/responses.',
      'Use POST for /v1/lease/report',
      'Pass-through on … is only enabled for metered API-key lanes. For subscription lanes, request a credential lease from POST /v1/lease so the native CLI connects directly to the vendor.',
      'No metered … lane with remaining budget and API key is available.',
    ],
  },
  // What the lending server stores in each Recent activity record. The window never shows
  // it as it is: gatewayEventView builds the row's words from the record's fields, and
  // switchboard gateway status prints it in the command line's words.
  {
    file: 'core/gateway.js',
    texts: [
      'Gateway Status',
      'Leased (…)',
      'T3 Hub (… accounts)',
      'T3 Hub quota (…)',
      'Use /v1/lease for subscription lanes',
      'No ready metered … lane',
      'Failover (… -> …)',
    ],
  },
  // Why an approval stopped working, stored with it and printed only by
  // switchboard lane-token; the window says "cancelled or expired" itself.
  { file: 'core/gateway.js', texts: ['revoked or expired', 'rejected during leased worker run'] },
  { file: 'core/lane-tokens.js', texts: ['revoked or expired'] },
  // Approval storage, used only by switchboard lane-token (the Approve button runs that
  // command in a terminal, which prints these only on a broken hand-over).
  {
    file: 'core/lane-admin.js',
    texts: [
      'no lane with id "…"',
      'lane token must be a non-empty string',
      'lane token needs the account id it belongs to',
      'lane token needs the time it was minted',
      'lane token organization uuid must be a non-empty string',
      'lane token account uuid must be a non-empty string',
      'no lane token for "…"',
    ],
  },
  // Printed by switchboard run, dry-run and use (and sent to the switchboard-lease command
  // with each candidate); the window shows its own words for a row's state.
  {
    file: 'core/lanes.js',
    texts: [
      'Lane is on cooldown',
      'Metered lane requires an active spend policy with remaining budget',
      'Metered quota exhausted',
      'Metered API is available',
      'Subscription quota exhausted',
      'Note: Switchboard reads no usage for …, so a running watch never moves new … sessions between subscription accounts; it moves them only onto the first ready pay-per-use lane, and only when the account in use is signed out or has no subscription lane of its own.',
      'Note: … has lanes and the watch is set to switch automatically, so if the tray app or "switchboard watch" is running, it will move new … sessions at its next check to the first ready account in your lanes, taking subscription accounts soonest weekly reset first.',
      'Note: … has lanes and the watch is set to switch automatically, so if the tray app or "switchboard watch" is running, it will move new … sessions back to the first ready account in your lane order at its next check. Reorder the lanes to change which account that is.',
      'No lanes are configured.',
      'No configured lanes match the criteria.',
      'No lane is currently available.',
    ],
  },
];
