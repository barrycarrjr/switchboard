# Window words

Each thing in the Switchboard window has one name, used the same way in the window, the
Usage Monitor, the tray menu and the notices. This page lists each name, the one line the
window shows in plain sight where the word first appears, and the name the command line uses
where that differs. A one line that starts "Not shown yet" belongs to a part of the window
that is still to be rebuilt; it says which. `test/window-words.test.js` checks every other
one line against the text the window draws; hover text does not count. The command
line keeps its own words (`switchboard lanes`, `gateway`, `lane-token`), and so do settings
keys and internal names.

## What the word check covers

`test/window-words.test.js` fails when a retired word (the "Command line" column, and the
other old names in `test-support/retired-words.js`) comes back into text a person reads in
the window, the Usage Monitor, the tray or a notice. It checks:

- Every string a person can read in these whole files: `src/ui/index.html` and the scripts it
  loads under `src/ui/` (the window),
  `src/ui/usage-monitor.html` (the Usage Monitor), `src/preload.cjs`, `src/main.js`
  (notices, dialog boxes, and error text the window shows as a message), and every file
  under `core/` that the main process loads. The test finds those by following the imports
  from `src/main.js`, so a new `core/` file is checked as soon as the app uses it. The
  `core/` files the main process never loads (`switchboard run`, `switchboard status` and
  their helpers) are named in `test-support/window-words-allowed.js`, and the test fails if
  that list and the imports disagree.
- Text that is built while the app runs: the tray menu, hover text and Usage Monitor for
  each "When an account runs out" setting; every meter name a usage reading can carry, made
  by core's own readers from each tool's reply (Claude Code's two reply shapes, Codex's
  windows of any length, Antigravity's reply and its text table, Copilot), as it appears on
  Accounts, in the Usage Monitor and in an alert; the alert sentences; a Recent activity
  row for every outcome the lending server records (an account lent or refused for each
  reason, each refused key and address, a job report of each kind, the status request under
  both of its addresses, T3 Code's account list and usage, a chat request, a token count,
  the tools' own event logging, the list of models, and an unknown address), each with the
  words it must show, checked against the records a running server really writes; the Other
  places strip for each lending state; the reasons Connect T3 Code gives for an account it
  cannot lend; the switching list explanation.
- That a tool is named, not shown by its id ("Claude Code", never "claude"), in every
  checked file, apart from a short list of keys and ids that are never read as words.
- That the names the page shows for tools, makers and the Who may connect choices come
  from core rather than from a second copy in the page.
- That the window keeps no helper nothing calls (one is commented out instead), so a
  retired helper cannot keep a one line counted as drawn after nothing draws it. Three
  older ones that were already uncalled before the redesign (barClass, mcpChip and
  customizationClientChip) are named in the test and let stay.
- That each one line in the tables below is in plain sight: one found only inside a long
  explanation the window folds under "How this works" (or another fold title) counts as not
  shown, so folding a promised line fails the check.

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
  written in the shape of a style rule ("word: ...;"). A template whose words come after a
  value, such as `${group} (5h)`, is read: the value counts as a word.
- A name a tool sends with its reading and that core passes on (an Antigravity bucket
  Switchboard does not recognise, an unfamiliar Claude Code limit). Core rewrites the short
  forms 5h and wk in them, but not other words.
- A tool id that reaches a sentence some other way than inside `${...}`: joined in with `+`,
  or passed through a helper first. Inside `${...}` an id is seen even behind a fallback
  (`${x.provider || 'AI'}`), and a name that is looked up there (`toolName(...)`, `.name`) is
  let through.
- Whether a one line is drawn where its word first appears. It proves that the line is drawn
  somewhere on the page: text between tags, or a string that is not hover text, not a hint
  in a box and not a named text that nothing draws. A hover text chosen by a condition
  (`a ? 'x' : 'y'`) or handed to a helper still counts as drawn.
- What the page does with a line it is handed as data. A card's subtitle, a tab's purpose line
  or a table entry counts as drawn whatever reads it, so a card that cuts its subtitle short
  and keeps the rest in hover text is not caught. So does a line shown only in a confirm box.
- Whether a word is used in the right sense. It only proves that a retired word is absent.

## Tabs and pages

| Thing | Name in the window | One line | Command line |
| --- | --- | --- | --- |
| Lending to other places | Other places (the tab); what it does is called lending | Lend the Claude Code accounts signed in here to your own WSL, T3 Code or another computer. Skip this unless you use one of those. | `switchboard gateway` |
| Setting up lending | Use your Claude Code accounts in other places (the box at the top of Other places), with the question Where do you want to use them? (WSL on this computer, T3 Code, Another computer), a count such as 0 of 5 done, and five steps: 1. Put the accounts to lend on the switching list, 2. Approve each Claude Code account, 3. Turn lending on, 4. Keep Switchboard running, 5. Connect WSL (or T3 Code, or another computer); when lending is on but Who may connect shuts the place out, step 3 offers Let my network connect (or Let WSL connect); step 5 for WSL is ticked from the record of the last key Switchboard put into WSL, by the window, the command line or T3 Code's setup (Switchboard put the access key ... into WSL (...).), naming only distros WSL still lists, and says why not when that key was cancelled, was made with Only this computer (so WSL may be refused with it), no distro took it, or none that took it is on this computer now, says Switchboard cannot tell which access key WSL holds. with Put a key into WSL when there is no record (with Make access key when the only keys that let WSL in are ones T3 Code's setup made), and Make a key and Switchboard puts it into WSL for you. only when no access key at all lets WSL in; No WSL was found on this computer. only when wsl.exe says there is none, and Switchboard could not check whether WSL is on this computer just now. when the WSL list could not be read; step 5 for T3 Code and the Connect T3 Code card say Switchboard could not read the T3 Code environments just now. when that reading failed | Tools in WSL, in T3 Code or on another computer can borrow the Claude Code accounts signed in here, so you do not sign in again there. | `switchboard gateway provision-client` does most of the steps in one command |
| Whether lending can work now | The status line under the setup box: Claude Code: ready to lend, or Claude Code: not ready to lend, with what is missing (such as 0 of 1 accounts on the switching list, 1 account needs approval, Lending is off) and Set up | Not shown as one fixed line: the status line itself says what is missing. | `switchboard gateway status` |
| What to do with a key just made | The box New access key: (name), with Copy for a key for another computer, Put this key into WSL again, and Dismiss; it says The key was put into WSL for you, or, for another computer, the line that connects it and Waiting for the first request from that computer, or, for a key made with Only this computer, that it is meant for this computer only, other computers are refused with it and WSL may be too, and that a key made with This computer and WSL works in WSL (the key still goes into WSL, as with the command line) | Not shown as one fixed line: the box says what to do with that key. | `switchboard gateway provision-client` |
| Lending on or off | Turn lending on, Turn lending off; Lending is on, Lending is off | Other places can borrow an account only while lending is on and Switchboard is running. | `switchboard gateway enable`, `disable` |
| One loan | borrow, lent (for example "Lent Work") | Another place borrows one account for one job. | lease |
| The order accounts are used and lent in | Switching list (tray: Open the switching list...); one row is an account and how it is billed; Put my accounts on the list, + Add an account to the list, Add both accounts (under a tool's heading on Accounts); the rule line above the rows says the order in force (on Switch automatically: the account whose week resets soonest goes first, and this list decides the rest); a row of a tool Switchboard reads no usage for (Gemini CLI, Qwen Code, Antigravity without its command-line tool) says Usage not reported, as its account card does; the page draws itself again when what it shows changes, except while the add form or a "..." menu is open, during a drag, or while someone types or chooses in a box on it (a focused button never holds it), and watches a row for about five minutes after its own Sign in or Approve | The accounts Switchboard may move work between or lend, and how each is billed. | `switchboard lanes`; a row is a lane |
| A password for another place | Access key (card: Access keys, folded to one row under the setup box on Other places with a grey status such as No keys yet and Details; inside: Address, the keys and Make access key) | A password for one other place. It lets that place borrow your accounts, and you can cancel it at any time. | client key, `switchboard keys` |
| Steps for one key | How to connect (with Put this key into WSL again, Copy address, and Copy, which puts the whole line that connects another computer, key included, on the clipboard; the key itself is never shown; for a key made with Only this computer the first line says instead that it is meant for this computer only, other computers are refused with it and WSL may be too, and that a key made with This computer and WSL works in WSL) | The steps for putting this key into the other place. | |
| Taking a key back | Cancel key | That place stops working with your accounts at once. | `switchboard keys revoke` |
| Who may ask | Who may connect: Only this computer, This computer and WSL, This computer, WSL and my network | Which places are allowed to ask for an account. | `switchboard gateway scope` (`localhost`, `localhost-wsl`, `lan`) |
| Where to reach Switchboard | Address, Copy address (inside Access keys on Other places) | Where other places reach Switchboard on this computer. | |
| Permission to lend one Claude Code account | Approval (setup token), with the buttons Approve and Approve again (on Health, Checks, in step 2 of the setup box on Other places, and on each Claude Code row of the Switching list, which says Approved for lending, Not approved for lending, or Approval no longer matches the sign-in when its folder is now signed in as another account, its sign-in cannot be read, or the approval does not say who gave it) | Your yes, given in the browser about once a year, that lets Switchboard lend one Claude Code account. Needed for lending; switchboard run uses it too. Terminals on this computer do not need it. | `switchboard lane-token` |
| The command another place runs | the switchboard-lease command | In the other place, start Claude Code with ~/.local/bin/switchboard-lease where you would type claude. | wrapper |
| A place T3 Code runs | T3 Code environments, under Connect T3 Code | One place T3 Code runs: this computer, WSL or another computer. | `switchboard t3` |
| What other places asked for | Recent activity (each row says where the request came from, such as This computer, WSL or My network, and what happened, such as Lent Work) | The last 50 requests from other places. What was typed or answered is never recorded. | |
| A program on this computer | tool (Command-line tools, Your AI tools, On in 1 of 11 tools, Turn on for, Claude Code (Anthropic)) | A tool is an AI coding program on this computer, such as Claude Code or Codex. | provider, harness, client |
| A maker's online service | AI service (Service status, usage limit) | Whether each maker's online service is up right now, from its public status page. | provider |
| Installing and opening tools | Tools (tab), with Command-line tools, Desktop apps and Local models | Install, update and open the AI coding tools on this computer. | `switchboard providers` |
| Models on your own server | Local models (a sub-page of Tools): the Ollama server row, with Check, Change address and Check and save (an address is saved only once both models are on that server; a check that fails says why, such as nothing answered, a redirect, or https typed for a plain http server, and when it ran); one row per model: Loaded and ready, On the server, not loaded, On the server (whether it is loaded is not known), Not on the server, or Not known with the age of the last check; a reading older than a minute says when it was taken | Qwen coding models that run on your own Ollama server instead of a paid account, for T3 Code to use. Skip this unless you run one. | `switchboard t3 ollama` |
| A model the server has in memory | Loaded and ready | Loaded and ready means the server has the model in memory, so it answers at once. One that is not loaded still works; its first answer takes longer while it loads. | warm (`switchboard t3 ollama`; a model on the server and not loaded is `available`) |
| Giving the models to T3 Code | Use in T3 Code: a tick for each T3 Code environment (those set up on Other places, those Switchboard gave the models to, this computer and each WSL distro found), a box labelled Another computer (ssh host or alias) for a computer that already runs T3 Code, and Add the models to T3 Code; each says "Both models added 2 hours ago.", that Switchboard has no record of adding them there so whether they are there is not known, that they were added for an older server address, or why the last try did not finish (This computer is read directly, from Pi's model list and T3 Code's own settings: both models are here only when both have them; otherwise Pi here is set up for the saved server address but T3 Code here does not list Ollama VM yet, T3 Code here still starts Ollama VM the way an earlier Switchboard set it up, so the Update button that T3 Code has for Ollama VM can replace the Pi that Switchboard installed (add the models again to prevent that), they are not here yet, or they are for an older server address, and a last try that did not finish is said there too); a row whose last try did not finish is marked Last add did not finish (amber), is never ticked for you and has Clear; a computer known only by Switchboard's record has Remove; each drops only Switchboard's record of adding the models | Each T3 Code environment you tick gets both models. In a new T3 Code chat, choose Ollama VM, then the model. | `switchboard t3 setup <targets> --ollama-only`; Remove and Clear have no command (`switchboard t3 forget <target>` forgets a T3 Code environment set up for lending, which they never do) |
| Where a job goes when no account can take it | When no account can take a job: Off, Qwen2.5-Coder 14B, Qwen2.5-Coder 7B (Off until someone chooses a model; a model only once this computer has the models, otherwise "Not available yet" with the reason and how to fix it; a chosen model that can no longer run is marked Cannot run here now (amber) and says "<model> is chosen, but cannot run on this computer now:" with the reason) | When none of your accounts can start a job from switchboard run, Pi runs it here, on this computer, with the model you choose from your Ollama server. Off unless you choose one. Only a job that is nothing but a prompt of several words in quotes moves; every other job stops as before. | `switchboard t3 ollama fallback`; for one run, `switchboard run --fallback-lane` |
| A terminal on one account | Open terminal (on each account card, on each installed tool's card on Command-line tools, and Open a terminal in the tray menu) | Opens that tool on that account in a new terminal. Only that window uses it. | |
| A bot or script | Background programs (on Health, Checks) | A bot or script with no window. Switchboard shows whether it is running. | |
| Rules, skills and MCP servers | Add-ons | Rules, skills and MCP servers. Set them up once here and switch them on for the tools you choose. | `switchboard customizations` |
| Instructions each tool reads | Shared rules | The instructions each AI tool reads when it starts (CLAUDE.md, AGENTS.md), built from one set of files you choose. | `switchboard rules` |
| Turning shared rules on | Shared rules: off, with the button Set up, which lists the files that will change (when every listed file already exists: "This replaces the current rules file of each tool. A copy of the old one is kept."; when only some do, that the ones marked "is replaced" are replaced; when none does, that nothing is replaced; a file that is there but cannot be read is marked not known) and then offers Choose a rule file... | Each tool reads its own rules file (CLAUDE.md, AGENTS.md). | `switchboard rules sources` |
| The shared folder | Shared AI folder | One folder for the rules and skills that all your AI tools share. | |
| Saved slash commands | Skills, Short name | Saved instructions an AI tool runs when you type a slash and the name. | `switchboard skills` |
| Connections to other services | MCP servers (On in 4 of 5; Turn on for (the 5 programs that take MCP servers); what one lets a tool do is counted in actions, such as 26 actions; the one line's second sentence shows only once a tool here takes MCP servers, since without one nothing can be added; a tool whose config cannot be read gets a warning line at the top, "Not known which MCP servers Codex has: Switchboard could not read its config.", or "Not known which other MCP servers Claude Code has: Switchboard could not read one of its configs." when some of its configs were read and one could not be, with the number in place of "one" when more could not be (such as "could not read 2 of its configs."), and on each row "Not known whether Codex has it." in place of off; `switchboard mcp list` shows `unknown` there too) | Connections that let an AI tool use another service, such as Jira. Add one here and switch it on for the tools you choose. | `switchboard mcp` |
| Adding an MCP server | Add to my tools, with Choose tools beside it; afterwards one line per tool, such as "Codex: added, sign-in not known." or "Junie: cannot use it." with the reason; a failure says "could not add it." with a fixed reason for its kind, never the tool's own words, ending, where the tool had something to say, "To see Codex's own message, add the server inside Codex." | An MCP server lets your AI tools use another service, such as Jira. | `switchboard mcp add`, `switchboard mcp register <name> all` |
| Ready-made add-ons | Browse (one Type list: All, Skills, Plugins, MCP servers) | Ready-made skills, plugins and MCP servers you can add. | `switchboard customizations marketplace` |
| Prompts on a timer | Scheduled prompts (sub-page: Scheduled), marked Not working yet; its Run now is shown but switched off | A prompt saved to run on a timer. | `switchboard automations` |
| Checking this computer | Health (tab) with the sub-page Checks; health checks in the tray menu and in notices | Checks for sign-in and billing problems on this computer, and whether each AI service is up. | `switchboard doctor` |
| Switchboard's own settings | Settings (tab), with General, Alerts, Backup and About | How Switchboard starts, alerts you and backs up its own records. | |
| Messages when an account nears its limit | Alerts: Send to Slack, Run a command (optional), Save | Send a Slack message or run a command when an account nears its limit. | `switchboard notify` |

## Accounts and usage

| Thing | Name in the window | One line | Command line |
| --- | --- | --- | --- |
| The guide on the first screen | Getting started (a panel at the top of Accounts with four steps that tick themselves, "1 of 3 done" and Hide; it shrinks to one line with Got it once steps 1, 3 and 4 are ticked; the round ? beside the version and Show Getting started again on Settings, About bring it back) | Every AI subscription has a usage limit. Switchboard is like an old telephone switchboard operator: when you open a terminal, it plugs you into whichever of your accounts has room, then steps out of the way. The AI tool talks straight to its maker, exactly as if you had signed in yourself. You can let it choose, or choose yourself. | |
| What happens when an account runs out | When an account runs out: Do nothing, Tell me, Switch automatically (Settings, General; step 3 of Getting started; a row at the top of Accounts once Getting started is shrunk or hidden; a shortcut in the tray menu; a link in the Usage Monitor) | One setting for all tools. | `switchboard watch`, `switchboard settings watch` |
| Starting at sign-in | Start with Windows (Settings, General; step 4 of Getting started; step 4 of the setup box on Other places; a shortcut in the tray menu) | Keeps usage, alerts, switching and lending working after a restart. | `switchboard settings start-with-windows` |
| The account new terminals get | NEW TERMINALS (label), New terminals use: Work (line), Use for new terminals (button) | New terminals and newly opened apps use the account marked NEW TERMINALS. Anything already open keeps the account it started on. | the default, `switchboard use` |
| A sign-in Switchboard finds | Main, offered in an open name box on a new install (for Claude Code, the part of the email before the @ when it can be read); accounts already called Default keep that name | Not shown: the name box opens on the card by itself, so the card says it. The line would be: Your own sign-in that Switchboard found on this computer. | |
| One sign-in | account | One sign-in, kept in its own folder. Switchboard remembers only its name, folder and color. | registration, profile |
| The two usage windows | new terminals; five-hour limit; week (on a meter: Five-hour, Week (all models), Gemini (five-hour), Claude & GPT (week)) | Not shown: this row records a change of words rather than a thing to explain. Each of the three names is used where it applies, and the word session is used for neither. | 5h, wk (the tray's short hover text keeps these too, because Windows gives it about 127 characters) |
| How much is used | usage limit, LIMIT REACHED, NEARLY AT LIMIT | Not shown: each card's meters say it with their own numbers and reset times. The line would be: How much of the plan's limit is used, and when it resets. | quota |
| Billing by use | Pay per use (API key), Spending limit, Set spending limit (a switching list row says "Pay per use (API key) · Spending limit $5", or "No spending limit, so this row is skipped" with Set spending limit; the add form offers "Pay per use (API key, needs a spending limit)") | Not shown: each row says its own billing and spending limit. The line would be: Billed for what you use, not by a monthly plan. Switchboard skips the row until a spending limit above zero is set. | metered, budget |
| The panel one tray click opens | Usage Monitor (footer: "Updated 11:47 AM." beside Switching list and Open Switchboard; an Appearance button in the title bar that steps through Light, Dark and Match Windows; a meter's reset reads "Resets Sun 5:45 PM"; at the right end of each account card its #1, #2, #3 place in the list, followed by "next" or "then" on listed cards after the account new terminals use, which alone is marked NEW TERMINALS whether or not it is on the list, while Switch automatically is on and the tool is on the switching list; a drag bar under every tool row at any window size grows or compacts that row and remembers its size, with double-click to reset, and shares leftover height when maximised or sized taller by hand) | The small panel that one click on the tray icon opens. It shows usage and changes nothing. | |
| Taking something off a list | Remove (and Cancel key for an access key) | Not shown: Remove sits in each card's and each switching list row's "..." menu, and each confirm box says what goes (below). The line would be: Takes it off Switchboard's list. Where something else goes with it, a confirm box says what. | unregister, forget |
| Signing in once more | Sign in again (Sign in when it is not signed in); the card that waits for the sign-in says "Waiting for you to sign in to Work in the terminal that just opened.", and after five minutes "Not signed in to Work yet." when the account reads as signed out, "Switchboard has not seen a sign-in to Work yet." when its sign-in cannot be read, or "Switchboard has not seen a new sign-in to Work yet." after Sign in again on an account that was signed in (that one wins, whatever its sign-in reads now) | Not shown: it is a button on a card that needs it and in the "..." menu otherwise. The line would be: Opens the tool's own sign-in for this account. | |
| More on a card | Show details, Hide details (for every card at once), Details (on each card, also for every card at once) | Not shown: the Details button opens the cards in place, which says it. The line would be: Opens every card to show its sign-in and extra usage. | |

## States, boxes and messages

The same four states are used on every page and in the Usage Monitor, always as a colour
with words, never a colour alone:

- Green, OK: "Signed in", "Ready", "Installed, up to date", "Operational".
- Amber, needs you (and a usage meter from 70%): "Not signed in", "Needs a new sign-in", "NEARLY AT LIMIT", "Out of date", "1 sign-in left".
- Red, not working (and a usage meter in its last 10%, from 90%): "LIMIT REACHED", "Not working", a refused request.
- Grey, off or not known: "Sign-in not known", a server switched off, a service with no
  live check, "Not signed in" on the Antigravity card and the cards under "Other tool
  accounts" (Switchboard does not switch those accounts), a tool's "Installed, update
  available" (bold, beside its Update button), and the caution inside the lending step that
  no account is approved yet.

Blue is never a state: it marks buttons, links, the lit tab, the NEW TERMINALS label with
the edge of the card new terminals use, a box around a step under way (Getting started, a
sign-in being waited for, setting up shared rules), and the edge of a message under the tab
strip that carries something to act on. No status text is blue. "not on PATH" beside a tool
is amber: Open terminal and Sign in cannot start it, and the line under the card says which
folder to add to PATH. An account's own colour
is a small square wherever it is shown, so it is never read as one of the round state dots.
A T3 Code environment that is set up but still needs a sign-in of its own there reads
"Ready" with an amber "1 sign-in left" (or "2 sign-ins left").

Which of the four a state gets is decided once, in `core/state-tones.js`, and every page and
the Usage Monitor take it from there: a signed-out account reads "Not signed in" in amber on
its card, its switching list row and in the Usage Monitor, and "Limit reached" is red on the
Switching list as LIMIT REACHED is on the card. A lent request that was moved to another
account and then failed is red, never green.

A box on a row with other boxes has a short label above it and only a short example inside:
Who is it for? and Who may connect (Make access key), Where and Another computer (ssh host
or alias) (Set up an environment), Account and Billed as (adding a row to the switching
list), Name, Address or command and Extra arguments (optional) (an MCP server of your own),
Short name and What it does (a new skill), Name, Prompt to run and How often (a scheduled
prompt), Name and Text in its command line (a background program), Repository (where
updates come from).

On the pages named here, the one line that explains a section is drawn whole and in plain
sight just under the content it explains, not above it, so the page opens on its first card
or row: the note about
accounts under the cards on Accounts; "A tool is an AI coding program ..." under the
installed tools on Command-line tools, before the tools that are not installed; "Qwen coding
models ..." under the Ollama server section on Local models; "The instructions each AI tool
reads ..." at the end of the Shared rules section on Rules; "Connections that let an AI tool
use another service ..." under the list on MCP servers; and on the Switching list "The
accounts Switchboard may move work between or lend ..." (after "You may not need this yet.
..." on an empty list) under the add button, above the foot. A heading that carries a count
and each tab's purpose line stay above the content. Other sections (Browse, Service status,
Skills, Background programs, and the later sections of Local models) still draw their one
line above their content. `test/ui-calm-top.test.js` holds each named page to it.

One status sentence sits under the tab strip, at the top of the Usage Monitor and first in
the tray hover text, decided in one place so the three never disagree: "Nothing needs you.
Switching: automatic. Lending: on." (Switching is automatic, tell me or off, after "When an
account runs out"), or "2 things need you: Claude Code Work is not signed in. Lending is
off. Show", where Show opens the tab of the first thing (a health check is brought into
view on Health; lending on Other places). The window names three things and counts the
rest ("And 2 more."); the tray hover names as many as fit. Before the health checks have run
once it starts "Not checked yet." Lending being off needs you only when something depends on
it: lending was turned on but is not running, or an access key or a T3 Code environment is
set up. A health check is named by what needs you ("Claude Code Work needs a new sign-in"),
never by words that say what is fine. Besides lending, the sentence counts exactly these
amber and red marks: the Usage Monitor's warnings ("Update available", "No accounts set up
yet", a tool pointed at a folder that is not one of your accounts); one of Switchboard's own
accounts that is not signed in or needs a new sign-in; a tool that is installed but not on
PATH; a switching list row that is not signed in, has no spending limit or names an account
no longer on Switchboard's list; a T3 Code environment that is out of date or not working
(Health judges it exactly as Other places does) and a sign-in T3 Code still needs there; an
MCP server waiting for a sign-in or still on in a tool where it was switched off, a tool
whose MCP list cannot be read; shared rules or skills out of step; and on Local models "Last
add did not finish" on a T3 Code environment and "Cannot run here now" under a chosen
fallback (a server not checked yet, a model not loaded or not known, and the fallback's note
while none is chosen are grey). Each account is
counted once: a pay per use row with no spending limit whose account is also not signed in
is counted for its sign-in alone, as the row shows. Four kinds of amber and red are not
counted. Three because nothing can be done about them here but wait: usage nearing or at a
limit (NEARLY AT LIMIT, LIMIT REACHED, "Limit reached" on a row, a meter) or a usage reading
that failed; a vendor's own service status on Health; and Recent activity, the record of
requests already answered. The fourth is the result of something you just did, shown where
you did it: on Local models the answer of a check of the server ("Nothing answered at that
address", "Not on the server"; only that page asks the server, so the sentence cannot know),
the note under the address box after Check and save, and the red lines of Last add; the
lines of Add to my tools; and the card that waits for a sign-in you just started. What lasts
is counted where it lasts ("Last add did not finish" on the row). While
something needs you the tray icon has a small amber dot. The sentence, the Health dot, the
tray icon and hover and the Usage Monitor are always redrawn together from one answer, and
the checks behind it run again soon after a sign-in lands, an account is added or removed,
lending is turned on or off, a key is made or cancelled, a T3 Code environment, the
switching list, a spending limit or an approval changes (in the window or from a terminal),
the Local models server address, its chosen fallback or a try at adding the models changes,
lending finishes starting, a rules or skills sync writes or fails something, the shared AI
folder changes, or Add-ons shows MCP servers, rules or skills differently from the last run;
a request lending serves starts nothing.

A message that carries something to act on stays under the tab strip with Dismiss (and
Copy, when it holds a command): Sign in after an account is added (the sign-in for that
account's own folder, offered only when that folder is not already signed in), a key or an
address that could not be put on the clipboard, an update check that needs `gh auth login`
or the GitHub CLI, a sign-out that could not finish (with Open terminal on that same
account and the sign-out to type there, never a command to copy), a rule file outside the shared AI folder, and a next step only you can
take. A quick confirmation still shows briefly at the bottom of the window.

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
- A computer under Use in T3 Code on Local models (Remove), or a failed try there (Clear):
  only Switchboard's record of adding the models goes, with no confirm box; T3 Code, account
  lending and the computer stay, and a computer set up on Other places is never removed.
