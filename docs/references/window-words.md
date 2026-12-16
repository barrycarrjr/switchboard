# Window words

Each thing in the Switchboard window has one name, used the same way in the window, the
Usage Monitor, the tray menu and the notices. This page lists each name, the one line the
window shows under it, and the name the command line uses where that differs. The command
line keeps its own words (`switchboard lanes`, `gateway`, `lane-token`), and so do settings
keys and internal names.

## What the word check covers

`test/window-words.test.js` fails when a retired word (the "Command line" column, and the
other old names in `test-support/retired-words.js`) comes back into text a person reads in
the window, the Usage Monitor, the tray or a notice. It checks:

- Every string a person can read in these whole files: `src/ui/index.html` (the window),
  `src/ui/usage-monitor.html` (the Usage Monitor), `src/preload.cjs`, `src/main.js`
  (notices, dialog boxes, and error text the window shows as a message), and every file
  under `core/` that the main process loads. The test finds those by following the imports
  from `src/main.js`, so a new `core/` file is checked as soon as the app uses it. The
  `core/` files the main process never loads (`switchboard run`, `switchboard status` and
  their helpers) are named in `test-support/window-words-allowed.js`, and the test fails if
  that list and the imports disagree.
- Text that is built while the app runs: the tray menu, hover text and Usage Monitor for
  each "When an account runs out" setting; a Recent activity row for every kind of request
  the lending server records (an account, a job report, the status request under both of
  its addresses, T3 Code's account list and usage, a chat request, a token count, the
  tools' own event logging, the list of models, and an unknown address), each with the
  words it must show; the Other places strip for each lending state; the reasons Connect T3
  Code gives for an account it cannot lend; the switching list explanation.

It reads words between tags, the title, placeholder, aria-label and alt attributes, and
string literals that read like words. It leaves alone ids, class names, function names,
settings keys, lines written only to the log, and a command written for a person to type:
a whole bracket such as "(switchboard lanes add)", or, without brackets, the command and
the subcommand, values and flags right after it ("switchboard gateway scope lan").

Some strings in the checked files keep an old word on purpose: text only the command line
prints (for example `switchboard gateway`'s own scope labels), answers sent over the network
to the other place's program, values stored in a record that the window rewords before
showing, the shell script run on another computer, and another program's own words (Windows'
"user scope", T3 Code's "Settings, Providers"). Each is listed in
`test-support/window-words-allowed.js` with its reason, and the test fails on an allowance
that no longer matches anything, so the list stays exact.

It does not check:

- Names a person chose (account and key labels), and text another program sends.
- What the command line prints from files the main process never loads. It keeps its own
  words, except where it tells a person to press a window control.
- A sentence the reader does not see as words: a string that is a single lowercase word
  (including one such piece of a sentence joined to the rest with `+`), or a sentence
  written in the shape of a style rule ("word: ...;").
- Whether a word is used in the right sense. It only proves that a retired word is absent.

## Tabs and pages

| Thing | Name in the window | One line | Command line |
| --- | --- | --- | --- |
| Lending to other places | Other places (the tab); what it does is called lending | Lend the Claude Code accounts signed in here to your own WSL, T3 Code or another computer. Skip this unless you use one of those. | `switchboard gateway` |
| Lending on or off | Turn lending on, Turn lending off; Lending is on, Lending is off | Other places can borrow an account only while lending is on and Switchboard is running. | `switchboard gateway enable`, `disable` |
| One loan | borrow, lent (for example "Lent Work") | Another place borrows one account for one job. | lease |
| The order accounts are used and lent in | Switching list (tray: Open the switching list...); one row is an account and how it is billed | The accounts Switchboard may move work between or lend, and how each is billed. On Switch automatically the account whose week resets soonest goes first, and this list decides the rest. | `switchboard lanes`; a row is a lane |
| A password for another place | Access key (card: Access keys) | A password for one other place. It lets that place borrow your accounts, and you can cancel it at any time. | client key, `switchboard keys` |
| Steps for one key | How to connect | The steps for putting this key into the other place. | |
| Taking a key back | Cancel key | That place stops working with your accounts at once. | `switchboard keys revoke` |
| Who may ask | Who may connect: Only this computer, This computer and WSL, This computer, WSL and my network | Which places are allowed to ask for an account. | `switchboard gateway scope` (`localhost`, `localhost-wsl`, `lan`) |
| Where to reach Switchboard | Address, Copy address | Where other places reach Switchboard on this computer. | |
| Permission to lend one Claude Code account | Approval (setup token), with the buttons Approve and Approve again | Your yes, given in the browser about once a year, that lets Switchboard lend one Claude Code account. Needed for lending; switchboard run uses it too. Terminals on this computer do not need it. | `switchboard lane-token` |
| The command another place runs | the switchboard-lease command | In the other place, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude. | wrapper |
| A place T3 Code runs | T3 Code environments, under Connect T3 Code | One place T3 Code runs: this computer, WSL or another computer. | `switchboard t3` |
| What other places asked for | Recent activity (each row says where the request came from, such as This computer, WSL or My network, and what happened, such as Lent Work) | The last 50 requests from other places. What was typed or answered is never recorded. | |
| A program on this computer | tool (Command-line tools, Your AI tools, On in 1 of 11 tools, Turn on for, Claude Code (Anthropic)) | A tool is an AI coding program on this computer, such as Claude Code or Codex. | provider, harness, client |
| A maker's online service | AI service (Service status, usage limit) | Whether each maker's online service is up right now, from its public status page. | provider |
| Installing and opening tools | Tools (tab), with Command-line tools and Desktop apps | Install, update and open the AI coding tools on this computer. | `switchboard providers` |
| A terminal on one account | Open terminal | Opens that tool on that account in a new terminal. Only that window uses it. | |
| A bot or script | Background programs (on Health, Checks) | A bot or script with no window. Switchboard shows whether it is running. | |
| Rules, skills and MCP servers | Add-ons | Rules, skills and MCP servers. Set them up once here and switch them on for the tools you choose. | `switchboard customizations` |
| Instructions each tool reads | Shared rules | The instructions each AI tool reads when it starts (CLAUDE.md, AGENTS.md), built from one set of files you choose. | `switchboard rules` |
| The shared folder | Shared AI folder | One folder for the rules and skills that all your AI tools share. | |
| Saved slash commands | Skills, Short name | Saved instructions an AI tool runs when you type a slash and the name. | `switchboard skills` |
| Connections to other services | MCP servers (On in 4 of 5; Turn on for (the 5 programs that take MCP servers)) | Connections that let an AI tool use another service, such as Jira. Add one here and switch it on for the tools you choose. | `switchboard mcp` |
| Ready-made add-ons | Browse | Ready-made skills, plugins and MCP servers you can add. | `switchboard customizations marketplace` |
| Prompts on a timer | Scheduled prompts (sub-page: Scheduled), marked Not working yet | A prompt saved to run on a timer. Today nothing runs them, so the page says so. | `switchboard automations` |
| Checking this computer | Health (tab) with the sub-page Checks; health checks in the tray menu and in notices | Checks this computer for sign-in and billing problems. | `switchboard doctor` |
| Switchboard's own settings | Settings (tab), with General, Alerts, Backup and About | How Switchboard starts, alerts you and backs up its own records. | |
| Messages when an account nears its limit | Alerts: Send to Slack, Run a command (optional), Save | Send a Slack message or run a command when an account nears its limit. | `switchboard notify` |

## Accounts and usage

| Thing | Name in the window | One line | Command line |
| --- | --- | --- | --- |
| What happens when an account runs out | When an account runs out: Do nothing, Tell me, Switch automatically | One setting for all tools. | `switchboard watch` |
| Starting at sign-in | Start with Windows | Starts Switchboard when you sign in to Windows, so usage, alerts, switching and lending keep working after a restart. | |
| The account new terminals get | NEW TERMINALS (label), New terminals use: Work (line), Use for new terminals (button) | New terminals and newly opened apps use this account. Anything already open keeps the account it started on. | the default, `switchboard use` |
| A sign-in Switchboard finds | Main is planned for new installs; accounts already called Default keep that name | Your own sign-in that Switchboard found on this computer. | |
| One sign-in | account | One sign-in, kept in its own folder. Switchboard remembers only its name, folder and color. | registration, profile |
| The two usage windows | new terminals; five-hour limit; week | The word session is no longer used for two different things. | 5h, wk (the tray's short hover text keeps these too, because Windows gives it about 127 characters) |
| How much is used | usage limit, LIMIT REACHED, NEARLY AT LIMIT | How much of the plan's limit is used, and when it resets. | quota |
| Billing by use | Pay per use (API key), Spending limit, Set spending limit | Billed for what you use, not by a monthly plan. Switchboard skips the row until a spending limit above zero is set. | metered, budget |
| The panel one tray click opens | Usage Monitor | The small panel that one click on the tray icon opens. It shows usage and changes nothing. | |
| Taking something off a list | Remove (and Cancel key for an access key) | Takes it off Switchboard's list. Where something else goes with it, a confirm box says what. | unregister, forget |
| Signing in once more | Sign in again | Opens the tool's own sign-in for this account. | |
| More on a card | Show details, Hide details, Details | Opens a card to show its sign-in and extra usage. | |

## What each Remove takes away

Each confirm box says what really goes, and what stays:

- An account: it leaves Switchboard's list; its folder and sign-in stay on this computer.
- A switching list row: its approval and spending limit are discarded; the account and its
  sign-in stay.
- A rule file: the rules file of every tool is rebuilt without it; the file itself stays.
- An MCP server added by hand: it leaves Switchboard's list; tools that already have it
  keep their own entry until it is switched off.
- An access key (Cancel key): that place stops working with your accounts at once.
- A background program or a desktop app you added: it leaves the list at once, with no
  confirm box, because nothing else goes with it and it can be added again.
