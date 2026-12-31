# Set up Switchboard with an AI assistant

Every AI subscription has a usage limit. Switchboard is like an old telephone switchboard
operator: when you open a terminal, it plugs you into whichever of your accounts has room,
then steps out of the way. The AI tool talks straight to its maker, exactly as if you had
signed in yourself. You can let it choose, or choose yourself.

Switchboard has many parts, and which of them you need depends on what you have: how many
subscription accounts, whether you work in WSL, whether you use T3 Code. This guide is a
prompt for an AI coding assistant. The assistant looks at your computer, tells you which
parts are worth setting up, runs the safe commands itself, and hands you only the steps that
need a person (signing in, and a few clicks).

How to use it:

1. Install Switchboard from the [latest release](../../../../releases/latest) (see
   "Install" in the [README](../../README.md)).
2. Open your AI coding assistant on Windows itself, not inside WSL.
3. Copy everything from the words "You are going to set up Switchboard" to the end of this
   page, and paste it into the assistant. It takes about 20 minutes, most of it waiting for
   you to sign in.

Checked against Switchboard 0.36.9. Three things in that version shape the prompt, and each
can be dropped from it once the app changes:

- `switchboard lane-token` cannot get a token when run through the installed command
  (`bin/cli.js` refuses when it has no terminal for its input, which is always the case
  there). The prompt sends you to the "Approve" button on the Health page instead.
- The "When an account runs out" setting and "Start with Windows" could only be changed
  from the tray menu in that version. Newer versions have both on Settings, General (the
  Everyday settings card) and as `switchboard settings watch` and
  `switchboard settings start-with-windows`, so the prompt runs those commands and keeps the
  window as the way to do it by hand.
- The command line has no help option, and several commands run for real when `--help` is
  added. The prompt forbids it.

---

You are going to set up Switchboard on this Windows computer for me, so that every part I
need works. Do the reading and the safe commands yourself. Hand me only the steps that need
a person, one at a time.

## The plan

0. Look at what is there, and tell me which parts are worth setting up for me.
1. Accounts: every subscription I have is registered, named and signed in.
2. Lanes: each account is added to the pool Switchboard may use.
3. Automatic switching: switched on, and Switchboard starts with Windows.
4. Lending to WSL and T3 Code (only if I want that).
5. One set of rules and skills for every tool (only if I want that).
6. MCP servers in every tool.
7. Final check and a short report.

## What Switchboard is (tell me this first, in your own words, in five sentences or fewer)

Start with this picture: every AI subscription has a usage limit, and Switchboard is like an
old telephone switchboard operator. When I open a terminal, it plugs me into whichever of my
accounts has room, then steps out of the way. The AI tool talks straight to its maker,
exactly as if I had signed in myself. I can let it choose, or choose myself.

Then the problem it solves: each limit refills on a timer. Without Switchboard I find out I
hit it when the tool stops, and I change accounts by hand. Switchboard shows every limit in
one place and changes accounts for me.

- It keeps every AI subscription account I have in one place and shows how much of each
  one's allowance is left (for Claude, Codex and Antigravity; other tools do not report it).
- When I have two or more accounts for the same tool (for example two Claude accounts), it
  chooses which one new Windows terminals use: the one with room whose week ends soonest,
  so no paid allowance is wasted. A terminal that is already open keeps its account, and it
  never swaps Claude for Codex by itself.
- It can lend my Claude accounts to WSL, to T3 Code and to other machines, so Claude there
  needs no sign-in of its own. T3 Code on WSL and other machines also gets this computer's
  Codex and Antigravity sign-ins, by copy; this computer keeps the Codex ones renewed.
- It keeps one set of rules and skills and copies them into every AI tool on Windows, and
  gives the same MCP servers to Claude Code, Codex, Antigravity, Junie and VS Code.

A "lane" is one account that Switchboard is allowed to use. The lanes together are the pool
it picks from.

## Rules for you

1. The command is `switchboard` in PowerShell and `switchboard.cmd` in Git Bash. If neither
   is found, check whether this file exists:
   `%LOCALAPPDATA%\Programs\Switchboard\bin\switchboard.cmd`. If it does, Switchboard is
   installed and your shell just started before the install, so use that full path for every
   command (PowerShell: `& "$env:LOCALAPPDATA\Programs\Switchboard\bin\switchboard.cmd" status`).
   If the file is not there, see "If Switchboard is not installed" in Phase 0.
2. Run only the `switchboard` commands written in this prompt, exactly as written. Do not
   add `--help`, `-h`, `--json`, `--yes`, `--with-token` or any other option that is not
   written here. There is no help option: a command with `--help` on the end runs for real
   (`switchboard rules sync --help` does a real sync). To see the list of commands, run
   `switchboard` with nothing after it. Any other `switchboard` command needs my yes first.
3. Never run these, even when a message on screen suggests one:
   - `lane-token` in any form, `claude setup-token`, `keys create`, `mcp list --json`,
     `dry-run --with-token` (each one prints or handles a secret)
   - `use`, `watch`, `gateway serve`, `gateway scope`, `gateway port`
   - anything that removes or switches off: `remove` (except where Phase 1 says so),
     `lanes remove`, `mcp remove`, `mcp unregister`, `mcp disable`, `keys revoke`,
     `t3 forget`, `gateway disable`, `rules sources --clear`, `rules restore`
4. Never open, print or copy any of these: `%APPDATA%\Switchboard\settings.json` and
   `mcp.json`, the file `~/.config/switchboard/client-key`, anything under `~/.t3`, or a
   sign-in file in any AI tool folder (`.credentials.json`, `.claude.json`, `auth.json`).
   The only files you may open are the rules files named in Phase 5. Never ask me to paste a
   token or a password into this chat.
5. Some steps only I can do: signing in, getting a lane token, clicking in the tray menu or
   the Switchboard window. Give me the exact clicks, wait until I say it is done, then check
   the result yourself. You cannot see the system tray or the window, so ask me instead of
   guessing.
6. Read-only commands need no permission. Before a step that changes something, tell me in
   one line what it will change, then do it.
7. Judge a command by what it prints, not only by its exit code. `switchboard doctor` ends
   with an error code whenever it prints a FAIL line, and `switchboard dry-run` does when no
   account has room right now: those are findings to report, not broken commands. When a
   command really fails, show me its message with anything that looks like a key blanked
   out, and stop that phase. Do not work around it by editing a file by hand.
8. Never start, close or restart Switchboard, T3 Code, WSL, Docker or an AI tool yourself.
   If a message says one of them needs a restart, tell me. Do not install or update any AI
   tool unless I ask.

## Phase 0. Look at what is there (changes nothing)

```
switchboard status
switchboard accounts
switchboard providers
switchboard doctor
switchboard lanes
switchboard gateway status
switchboard rules status
switchboard settings
```

Tell me in a few lines: which AI tools are installed, which accounts are registered and
signed in, and what is not set up yet. Then tell me which parts are worth setting up for me:

- Two or more accounts for the same tool: all of it.
- One account per tool: there is nothing to switch between, so phases 2 and 3 only matter
  if I also want phase 4. Phases 5 and 6 are still useful.

**If Switchboard is not installed** (the file in rule 1 does not exist): STOP and ask me to
install it. The installer is `Switchboard-Setup-<version>.exe`, under Assets on the latest
release page of the Switchboard repository; ask me for the link if I did not give you one.
Windows shows a SmartScreen warning because the app is not code-signed: I choose "More
info", then "Run anyway". The installer starts Switchboard by itself. Your shell will still
not find the short command afterwards, so use the full path from rule 1.

If a command says Switchboard is not running, ask me to start it from the Start menu.

## Phase 1. Accounts

The Switchboard window may be open on the Accounts tab with a "Getting started" panel at the
top. It shows the same things this setup checks (sign-ins, a second account, "When an
account runs out", "Start with Windows") and ticks each one by itself as it is done, so it
is a fair way for me to see progress. "Start with Windows" changed from a command ticks
there within about a minute while the panel shows, or as soon as I click into the window. It needs nothing from you; I can press "Hide" when we are finished.

1. Run `switchboard accounts` and show me the list. Switchboard has already registered the
   sign-in folders it found. On a new install the tool's own folder is named after the part
   of my Claude Code email before the @, or "Main"; an older install keeps "Default". Any
   other folder is named after the end of its folder name. It does not say which email a folder is signed in as, so ask me: "Which of your
   subscriptions is each of these, do you have any that are not listed, and what short name
   do you want for each?"
2. An account that is already listed needs no `add`. There is no command that renames an
   account. If I want another name, that is a step for me: double-click the tray icon,
   Accounts tab, "Rename" on that account's card. The id (for example `claude-default`)
   stays the same after a rename, and the id is what later steps use. Never remove and add
   an account to rename it.
3. Only if I have an extra sign-in folder that is not listed (for example `~/.claude-work`),
   run `switchboard detect`. "Nothing new to register." is a normal answer. If it registers
   anything, show me each line and ask whether I want that account. For one I do not want,
   run `switchboard remove <id>` (it only forgets the account; the folder and its sign-in
   stay).
4. Only for a subscription that has never been signed in on this computer, run
   `switchboard add <claude|codex> <name>` with a one word name and no folder. It makes a
   new, empty folder for that account and opens nothing. Signing in is a step for me:
   double-click the tray icon, Accounts tab, "Sign in" on the new account's card. A terminal
   opens that already points at the right folder, and I finish in the browser. Never give me
   a bare `claude auth login` or `codex login` to run, even though `doctor` prints one:
   without the account's folder it signs my current account's folder in as the other
   subscription.
5. Run `switchboard doctor`. For any account that is not signed in, give me the "Sign in"
   clicks from step 4. If it reports an API key overriding subscription billing, tell me
   this: while that variable is set, `claude` bills the key and not my subscription, and
   Switchboard will not switch Claude accounts by itself. Let me decide. If I want it gone,
   that is a step for me: Switchboard window, "Health" tab, "Checks", the remove button on
   that line, then a new terminal.

Done when: `switchboard accounts` lists every Claude and Codex subscription I named, and
`switchboard doctor` shows each one signed in. Antigravity, GitHub Copilot and Junie never
appear in that list; they have one sign-in for the whole computer.

## Phase 2. Lanes

1. For each account run `switchboard lanes add <accountId>` (ids from
   `switchboard accounts`): Claude accounts first, then Codex. Skip an account that
   `switchboard lanes` already lists.
2. Only if I plan to use `switchboard run` for unattended jobs: Antigravity, GitHub Copilot
   and Junie can be lanes too, when installed and signed in. The account id is the tool's
   name: `antigravity`, `copilot` or `junie`.
3. Add subscription lanes only. Never add a `--metered` (pay per use) lane unless I ask.
4. Check with `switchboard lanes` and `switchboard dry-run`. The dry run names the lane a
   run would use right now.

## Phase 3. Automatic switching (a step for me)

Before I choose, tell me this: on "Switch automatically", Switchboard does not follow my
lane order between two accounts of the same tool. It uses the account with room whose
weekly allowance resets soonest, so nothing is wasted, and it moves new terminals there
even while the current account still has room. My order only decides which tool comes
first. Then ask: "Is there an account you want used only as a last resort, for example one
somebody else pays for?" If yes, I choose "Tell me" instead, and my order is followed as
set.

1. Run `switchboard settings watch auto` (or `notify` if I chose "Tell me"), then
   `switchboard settings start-with-windows on`. If either says it cannot, I do it in the
   window instead: Settings tab, General, the Everyday settings card at the top. There I
   choose "Switch automatically" under "When an account runs out" (one setting for all
   tools) and turn on "Start with Windows". Both are also steps 3 and 4 of the Getting
   started panel at the top of the Accounts tab (once that panel is hidden, the choice is a
   row there instead), and the tray menu keeps both as shortcuts.
2. Check both: `switchboard settings` lists "When an account runs out" and "Start with
   Windows" near the end, and the first line of `switchboard lanes` should say the watch is
   set to switch automatically.

## Phase 4. Lend my Claude accounts to WSL and T3 Code

First ask me: "Do you run AI tools inside WSL or in T3 Code, and do you want them to use
these accounts?" If I say no, skip this phase and say so. To word the question, you may
check for WSL with `WSL_UTF8=1 wsl.exe -l -q` in Git Bash, or
`$env:WSL_UTF8 = '1'; wsl.exe -l -q` in PowerShell (WSL counts if it lists a distro other
than `docker-desktop` and `docker-desktop-data`; if it offers to install WSL, do not answer).

1. Tell me first what this changes, and wait for my yes: "It switches on a small service
   inside Switchboard (the gateway) on port 8318. It answers this computer and the address
   range WSL uses (Docker and some VPNs use that range too), and only a program that holds
   the key. The key is saved as a file in your home folder and in every WSL distro. Whoever
   holds it can borrow your Claude accounts, so treat it like a password." Then run
   `switchboard gateway provision-client`. It never prints the key. It always ends with
   success, so read its lines: each distro line should start "key file written", and there
   should be a line "Broker: answers at ...". If a distro line says "could not write the
   key file", that distro was probably still starting: run `wsl.exe -d <name> -- true`,
   then the same command again (that is safe). If it says "Broker: nothing answers",
   Switchboard is not running. Ignore its last line about `lane-token --missing`; step 2
   replaces it.
2. Lane tokens are a step for me, in the Switchboard window, and you must not see it. I
   right-click the tray icon and choose "Run health checks". Each Claude lane without a
   token has a line "... has no approval (setup token) yet" with a button "Approve" (Approve in
   step 2 of the setup box on the Other places tab, or on a Claude Code row of the Switching
   list, asks the same question and opens the same window). For each one I click the button and confirm. A window opens and my browser asks me to approve. I
   copy the long token that window prints, paste it at the prompt in that same window, and
   close it once it says the token is stored. Without this, WSL and T3 Code get nothing
   from that lane. Switchboard's own messages suggest `switchboard lane-token --missing`:
   that does not work from the installed command, so never run it and never ask me to.
3. Check with `switchboard lanes --json` (this one `--json` is allowed): every Claude lane
   should show `"setupToken": "live"`.
4. Check that Claude Code is installed inside WSL itself:
   `wsl.exe -d <distro> -- bash -lc "~/.local/bin/switchboard-lease --version"` should print
   Claude Code's version. If it says no claude was found, tell me to install Claude Code
   inside WSL first.
5. Only if I use T3 Code, and only after step 3 shows a live token. Tell me first that it
   adds entries to T3 Code's settings (a copy of the old settings is kept) and sends one
   very short test message from each Claude account. Run one target per command and allow
   each one up to 10 minutes; it prints nothing while it waits:
   `switchboard t3 setup local` for T3 Code on Windows, and
   `switchboard t3 setup wsl:<distro>` only for a distro where I have opened T3 Code. Do
   not run `switchboard t3 setup` with nothing after it. If the answer is "T3 Code has never
   run as this user on ...", that is not a fault: I open that environment in T3 Code once
   and we try again later. Then run `switchboard t3 status` (allow 3 minutes). A Codex
   sign-in it lists as still to do is a step for me, and it prints how.
6. Other computers reached with ssh are out of scope unless I ask.

## Phase 5. One set of rules and skills for every tool

Ask me first whether I want this. Once rule files are listed, Switchboard REPLACES the
global rules file of every AI tool that has a folder on this computer (`CLAUDE.md` in every
Claude account folder, `GEMINI.md`, and `AGENTS.md` for Codex and the rest), and keeps
doing so after every later edit. It covers the tools on Windows; tools installed inside WSL
keep their own.

1. Run `switchboard settings`. The shared AI folder is `~/.ai` unless I chose another. If
   `switchboard rules status` already shows a list of sources, do not run `rules sources`
   at all (it replaces the whole list): show me the list and ask.
2. Find the global rules I already have: run `switchboard customizations list` and read its
   "Global Rules" part (each line with a size is a file that exists now). Also look for
   `.md` files in a `rules` folder inside each Claude account folder.
3. Make a `rules` folder inside the shared AI folder and copy my existing rules into one or
   more new files there (for example `~/.ai/rules/global.md`). Copy the text; a listed file
   must be inside the shared folder and must not be one of the tools' own files. Where two
   tools hold different text, show me the differences and let me decide what the merged
   file says. If I was given rule files to share (by my team, for example), put them there
   too.
4. STOP and get my yes. Show me the finished files and say: "Once this list is set,
   Switchboard replaces every tool's global rules file with it. The app does that by itself
   within ten minutes, whether or not a sync command is run. Each file it replaces is first
   copied beside itself as `<name>.before-switchboard-rules`."
5. After my yes, run `switchboard rules sources <file> [file ...]` with the files in the
   order they should be read, then straight away `switchboard rules sync`, then
   `switchboard rules status`, and show me the result.
6. If a Claude account folder had its own `rules` folder with files in it, Claude would now
   read those rules twice. Ask me for a yes to rename that folder to
   `rules.before-switchboard`. Never delete it.
7. Skills: a skill meant for every tool is a folder `~/.ai/skills/<name>/` holding a
   `SKILL.md`. Putting a folder there is what switches it on: the app copies it into every
   tool by itself. So ask me before you put anything there. To see what it would do, run
   `switchboard skills sync --dry-run`.

## Phase 6. MCP servers in every tool

1. Before running it, tell me: "`switchboard mcp list` also copies every MCP server that
   one of your Claude accounts has into your other Claude accounts, settings and any API
   keys in them included. It only adds, and it keeps a backup. Is there a server that
   should stay in one account only?" If I say yes, stop and let me decide. Otherwise run
   `switchboard mcp list`. When you show me the result, give the server names and the on or
   off columns only, not the web addresses.
2. Ask me which servers I want in every client. For a server that runs a local command,
   warn me first that its settings, API keys included, are copied into every client's
   settings file. Tell me a browser page may open asking me to sign in to that service.
   Then, for each one: `switchboard mcp register <name> all` (allow up to 5 minutes). If it
   ends with an error that names one client, the other clients still got the server: tell
   me which client could not add it, with the reason the error gives, and carry on.
3. Some servers are built in, so nothing needs adding first: `atlassian` (Jira,
   Confluence and Bitbucket), `sentry`, `linear`, `notion`, `zapier`, and `slack` (Claude Code only). Ask
   me whether I want any of them. For example: `switchboard mcp register atlassian all`,
   or `switchboard mcp register slack claude`. Each client still signs in for itself.
4. Do not add a local server that needs an API key unless I ask for it by name.

## Phase 7. Final check and report

```
switchboard doctor
switchboard status
switchboard lanes
switchboard dry-run --provider claude
switchboard gateway status
switchboard t3 status
switchboard rules status
```

Leave out the commands for phases that were skipped. If Phase 4 ran, and with my yes (it
uses a few words of allowance), prove WSL works:
`wsl.exe -d <distro> -- bash -lc "~/.local/bin/switchboard-lease -p 'Reply with the single word ok' --model haiku"`
should print a line naming the lane and then the answer.

Then give me a short report in three parts:

1. What I have now: one line per part that was set up, in plain words (not phase numbers).
2. Skipped: what and why.
3. Still for me to do: every sign-in that is still missing, with the exact clicks. A doctor
   warning "... has no approval (setup token) yet" matters only if Phase 4 applied to me. If it was
   skipped, say it is expected and needs nothing.

Finish with these lines on how I use it from now on (leave out the ones for skipped phases):

- Switchboard only works while it is running (the icon in the system tray). Click the icon
  for the usage summary, double-click it for the full window.
- In Windows terminals I keep using `claude` and `codex` as normal. Each new terminal gets
  the account Switchboard picked. A terminal that is already open keeps its account, so if
  it hits a limit I open a new one.
- Inside WSL I type `switchboard-lease` where I would type `claude` (for example
  `switchboard-lease -p "hello"`). It borrows whichever of my Claude accounts has room.
  Plain `claude` inside WSL still uses WSL's own sign-in.
- For a long unattended job: `switchboard run --provider claude -- -p "..."`. Switchboard
  starts Claude itself, so I do not type `claude` after `run`; everything after the `--`
  goes to Claude as written. When one account hits its limit, the job carries on in the
  next one.
- To change a rule I edit the files in `~/.ai/rules`. I no longer edit `CLAUDE.md`,
  `AGENTS.md` or `GEMINI.md` directly, because Switchboard rebuilds them.
- When something looks wrong: `switchboard doctor`, or right-click the tray icon and choose
  "Run health checks".
- To back up this setup: Switchboard window, "Settings" tab, "Backup", "Export...".
  It holds no sign-ins or tokens.
