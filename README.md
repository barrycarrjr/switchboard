# Switchboard

A small Windows tray app that manages the AI tooling on a developer's machine: install and
update the AI CLIs, keep several subscription accounts per tool, switch the account new
terminals use in two clicks, see each account's usage against its available limits, turn
MCP servers on for every supported AI tool at once, and run health checks for broken
setups and billing traps.

It also acts as an execution broker (`switchboard run`): it routes a command to the
healthiest available account through ordered "execution lanes," and starts the command
again in the next lane when the one it is using hits a provider limit.

For deep-dives into architecture, guides, and full command references, see the **[`docs/`](./docs/)** directory.

## How it works

- An account is a vendor config folder. Switchboard registers labels, folder paths and an
  optional display color, nothing else. Four tools qualify, because each has a variable that moves its whole
  sign-in to another folder: Claude Code (`CLAUDE_CONFIG_DIR`), Codex (`CODEX_HOME`),
  Gemini CLI (`GEMINI_CLI_HOME`) and Qwen Code (`QWEN_HOME`).
- Three of those variables name the folder itself. `GEMINI_CLI_HOME` alone names the
  folder above it, so `GEMINI_CLI_HOME=C:\profiles\work` means the account lives in
  `C:\profiles\work\.gemini`. Switchboard appends the vendor's folder name for you and
  refuses to register a folder the vendor could never read.
- A tool is deliberately absent when its sign-in lives outside the config folder. GitHub
  Copilot CLI is the case in point: `COPILOT_HOME` moves its settings, but the token sits
  in Windows Credential Manager keyed by GitHub login, so a second folder would look like
  a second account and quietly share the first one's identity. Tools like that appear on
  the Accounts page as a single machine-wide login instead.
- Switching sets the user-scope default for those variables, so new terminals and newly
  launched tools inherit it. Running processes are untouched. `switchboard run` does not
  read that default at all: it pins each command it launches to the account of the lane
  it picked, so a switch never disturbs a run already under way.
- With the watch set to "Switch automatically", a tool that has lanes has its account
  picked by the watch instead of by hand (for Claude Code and Codex, the ready account
  whose weekly quota resets soonest), because the watch would switch a hand-picked account
  straight back at its next check. So for
  that tool the Accounts page and the tray list its accounts in the order they will be
  used, show which one is in use, and do not offer to switch it. Set the watch to "Tell
  me" or "Do nothing" to choose by hand again. Gemini CLI and Qwen Code report no usage,
  so the watch never moves their default between subscription accounts (only onto a
  ready pay-per-use lane, when the account in use is signed out or has no subscription
  lane of its own); the switch is still not offered for them on this setting, so
  use "Tell me" or "Do nothing" for those too. `switchboard use` still switches from a
  terminal, since it cannot tell whether a watch is running, and says what one would do.
- Adding an account asks only for a name. Switchboard makes a fresh folder for it
  (`~/.claude-work` for a Claude Code account called Work, `~/work/.gemini` for Gemini CLI,
  never reusing a folder that already exists) and opens the vendor's sign-in pointed at
  it, so a subscription that has never been used on this machine can be added. A folder
  that already holds a login can still be picked by hand from the same form.
  `switchboard add <tool> <label>` makes the folder the same way from a terminal when the
  folder is left out, and prints the sign-in command to run in it.
  Under the name box the window says what happens next: "Switchboard makes a new folder for
  this account and opens a terminal where you sign in with your browser. Your other accounts
  are not touched." Once the terminal opens, a card stays above the add button until the
  sign-in lands, however often the page is drawn: "Waiting for you to sign in to Work in the
  terminal that just opened.", with "Open the terminal again" and "Stop waiting" (the account
  stays listed, as not signed in). After five minutes it reads, for Sign in again on an
  account that was already signed in, "Switchboard has not seen a new sign-in to Work yet."
  (whatever its sign-in reads now); otherwise "Not signed in to Work yet." when the account
  reads as signed out, or "Switchboard has not seen a sign-in to Work yet." when its sign-in
  cannot be read.
  When the sign-in lands it says "Work is signed in." and offers "Use Work for new terminals
  now" and "Keep using Main" (just "Got it" where no switch is offered). After a second Claude
  Code or Codex account it also asks "What should happen when one runs out?" with the same
  three choices as Settings, and after a second Codex account it offers to put both on the
  switching list, as Getting started does. For Claude Code it warns when the new sign-in has
  the same email as an account already listed, since the two may be one subscription. A
  second sign-in of an account that was already signed in counts as landed once its
  credential file changes.
- On a new install, a sign-in Switchboard finds on the computer is offered a name in an open
  name box on its card: for Claude Code the part of its email before the @ when it can be
  read, otherwise "Main", never "Default". The short name used in commands stays as it always
  was (`claude-default`), and an account on a computer set up before is never renamed. Its
  card keeps Rename in view until it is named.
- An account can have a color, so it is easy to tell at a glance which one you are using,
  and so it can match the color T3 Code shows it in. Choose Color in an account card's or a
  switching list row's "..." menu (or click the square of an account that already has a
  color) to pick one, type a hex value, or clear it. The color is shown as a small
  filled square before the account's name, on its card, in the Desktop apps menus, the
  switching list, the Usage Monitor and the tray menu (plus a 3 px top stripe across the
  Usage Monitor's card for reading from across a room); an account with no color shows no
  mark. An account's color is always a square, so it is never read as one of the round state
  dots. On the account cards, the Desktop apps menus and the Usage Monitor an account with
  no color keeps the square's empty space only when another account in the same list (the
  same tool's cards, one menu, the same tool's group) has a color, so the names line up;
  where none has one, each name starts flush with the line under it. The Switching list
  always keeps the space, because its rows are one line each in fixed columns.
  Where T3 Code has a color for an account folder Switchboard also knows, the tool's
  heading offers "Copy colors from T3 Code", and the chooser offers T3's color for that one
  account. The two are matched by config folder only, never by name, and a T3 entry with
  no folder set is left alone because it could be any account. From a terminal,
  `switchboard color <id> <hex|none>` sets or clears one (type `2563eb` without the `#`,
  which a shell would read as the start of a comment) and `switchboard color --from-t3`
  copies T3's.
- Each account card shows its sign-in state even while it is folded: a green dot and
  "Signed in" at the end of the email line, an amber dot and "Not signed in" beside the name
  with a "Sign in" button and "Sign in to see usage.", an amber "Needs a new sign-in" with
  "Sign in again" when a Claude Code login has ended or ends within the week, or a grey
  "Sign-in not known" with the time it was checked when the sign-in could not be read (that
  one is not treated as signed out). Cards start folded, a signed-out card too, since its
  "Sign in" button and "Sign in to see usage." show while it is folded; only a card that
  "Needs a new sign-in" opens by itself. "Details" with its arrow at the right of any card opens
  or folds every card on the page at once, as "Show details" and "Hide details" at the top do,
  and the cards are drawn that way next time. Every card of an installed tool has "Open
  terminal" (hover text: "Only that window uses Work. Everything else stays as it is."), and
  the accounts new terminals do not use have "Use for new terminals", except on a signed-out
  card and while the switching list picks the tool's account. Rename, Color, Sign in again, Sign out and Remove
  are in the card's "..." menu (Open terminal moves there too on a signed-out card, where
  Sign in takes its place). What a card says and offers is decided in
  `core/account-cards.js`; the page only draws it. Antigravity has a card on Accounts only
  when its app or its command-line tool is installed or it is signed in; otherwise it is a
  row under "Add another tool" that keeps its "Install CLI" button.
- Signing in and signing out both stay the vendor's own job. The card's Sign in again
  button opens a terminal already pointed at that account's folder, which is also how you
  move a folder to a different subscription or replace a login the vendor has stopped
  accepting. Every Sign in (the card, Health, the switching list, the waiting card) first
  looks again for the tool: when it is not installed, no terminal opens and Switchboard
  says to install it on the Tools page first. The terminals Switchboard opens on a tool by
  name (Sign in, Open terminal, Install) are given the PATH saved in Windows as well as
  Switchboard's own, so a tool installed after Switchboard started is found. Sign out runs the vendor's own logout command against that folder and then
  reports what the folder actually looks like, rather than trusting the command's exit
  code. Switchboard never deletes a credential file itself, so the button only appears for
  a tool that publishes a logout command (Claude Code and Codex do; Gemini CLI and Qwen
  Code sign out only from inside the tool itself) and only while there is a login there to
  remove. Removing an account is a different thing again: it takes the folder off
  Switchboard's list and leaves the login in place.
- A Claude login the vendor refused to renew is named as such on the card, with the time it
  happened, rather than reported as a plain "Not signed in". Claude Code blanks both tokens
  in place when a refresh is rejected and leaves a login expiry still in the future. The
  usual cause is another program on the machine renewing the same login and keeping what it
  got back: a refresh token works exactly once, so the one left in the folder is already
  dead. Switchboard's own readers never renew anything themselves (the one Claude renewal it
  starts is Claude Code's own, below; the Codex sign-ins it lends to other machines are the
  one thing it renews, writing the result back where Codex reads it, under T3 Code below), and its sign-in check (`claude auth status`) makes
  no network call at all. Those same marks are also left by a
  login that moved to the system credential store, and that account is signed in and at
  fault for nothing, so the sentence is only ever said where Claude itself has just
  confirmed the account is signed out. A terminal `switchboard status` or `doctor`, which
  does not run that check, keeps the plain line rather than naming a cause it cannot stand
  behind.
- A desktop app follows the same switch where the app can. Claude Desktop keeps each
  account in its own data folder, so the Desktop apps page names the account its Launch button
  will open (the one that is the machine default right now) and puts the others behind
  the arrow. Switchboard finds the standard folder
  and any `~/.claude-desktop*` folder the app has run in, names each one after the
  registered account it is signed in as, and lets you add a folder kept anywhere else.
  Signing in stays the app's own job, and an app that keeps one login per machine
  (Antigravity), switches accounts inside itself (T3 Code), or has no account at all
  (LM Studio) keeps its plain button. So does the Codex app, until opening it on a
  chosen account has been checked to work.
- Account switching and usage display store no secrets. Quota display reads each
  account's own credentials file transiently and calls the vendor usage endpoint; that
  token is never persisted or logged. The one secret Switchboard does keep is a lane
  token you mint yourself for automation, stored encrypted in its own settings file.
  See `lane-token` under Development.
- Usage is shown wherever the vendor gives an honest source. Claude and Codex both read
  the account's own sign-in and ask the vendor what that account has spent. When a check
  is refused, Switchboard falls back to a record the vendor's own software already keeps:
  for Claude, the usage log Claude Desktop writes for the same organization; for Codex,
  the rate-limit reply its CLI recorded in that account's session log (usually the cause
  is a token that CLI has not refreshed in a while). It says why the fallback is standing
  in, and always shows when the snapshot was taken rather than passing it off as live.
  A Claude account nobody has used for a few hours holds an expired access token, because
  Claude Code renews it only while it runs, so its usage could not be read and the card
  kept showing the figure from before the week turned over. When the app's check is
  refused for that reason, it runs Claude Code's own `/usage` command for that account
  (`claude -p /usage` with plugins, hooks, MCP servers and session saving switched off),
  which makes Claude Code renew its login in its own folder, and then reads the usage
  again. It does this only when the folder's token has actually expired and its login can
  still renew it, at most once an hour per account after a failure, and it confirms the
  renewal from the credential file rather than the exit code. The command is answered
  without a model; if a run ever reports a model turn or a cost, renewing is switched off
  until the app restarts, so it can never spend an account's quota. The CLI does not
  renew: it answers automation within seconds and reads the reading the app shares.
  Antigravity's usage is read by asking its own CLI. After each reading, Switchboard stops
  helper processes that it can prove were started by that reading, including when the
  reading fails or times out. It leaves existing sessions and the CLI's updater alone.
  This does not remove helpers left by earlier versions. If Windows cannot list or stop
  a process, cleanup may be incomplete. Gemini and Qwen publish nothing, and
  the card says so instead of showing an empty bar.
- Claude plans differ in which windows they have. Most have a five-hour limit and
  a weekly one. Ultra (formerly Max 20x) has no five-hour window, only the weekly one plus
  a weekly cap on the Fable model. Everything below that mentions the five-hour window
  applies only where the account has one. The Fable cap is shown on the card, but it is
  not one of the limits that moves the default or picks a lane, and it raises no alert
  unless you set a threshold for it (see `switchboard notify`).
- Hovering over the tray icon shows the status sentence first (below), then every
  signed-in account for each installed tool
  and, where the tool reports them, that account's five-hour and weekly usage. Each
  tool is a heading, with its accounts indented beneath it, the account in use first.
  Windows cuts a tray hover at 127 characters, so a compact layout is used when that is
  what fits, and when even that does not, only the account in use for each tool, with a
  count of the ones left out. The icon already identifies Switchboard, so the hover
  spends none of the limit repeating the app name.
- The hover itself asks the AI services nothing: it shows readings already made by the
  Accounts page or the tray's five-minute pass. That pass reads usage live only when it
  has a reason to: "When an account runs out" is not "Do nothing", an alert is set, or Antigravity is
  signed in (its usage is read on every pass). Normal reads are shared for five minutes. A
  rate-limited response backs automatic checks off for thirty minutes. A rejected
  credential backs off for an hour unless the credential file changes. A newer sign-in
  check on the Accounts page also clears any older tray warning.
- A fallback never replaces something newer. When a live check fails and the snapshot
  standing in was taken before the last live reading, the card keeps that reading, says
  the newer check failed, and marks it stale once it is old enough to be. A snapshot is
  also never given the reset time of a window that began after it was taken, so last
  week's usage cannot pass for this week's.
- The Desktop apps page (Tools tab) shows what is actually running. An app card gets a green corner dot while
  a process of that app is alive, matched by its program file (or, for a Store app, the
  package folder its processes run from) so a same-named file elsewhere never counts. A
  background worker with no window, such as a Slack bot, can be watched too, under
  Background programs on the Health tab's Checks page: give it a
  name and a piece of its command line (or pick it from a searchable list of what is
  running now), and its card says Running or Not running. The
  check is a local process listing taken only while the window is open; nothing is ever
  started or stopped.
- Installs and updates delegate to vendor mechanisms: winget, npm, pip, or the vendor's
  own install script. A tool with no such command for Windows is detected but not
  installed, and links to the vendor site instead. Nothing is bundled.
- Antigravity is kept up to date by Switchboard rather than by itself. Its CLI looks for a
  new version of itself whenever it starts, and it does that in a second process it gives
  a console of its own, so Windows draws a command window on screen for about a second,
  several times an hour. Nothing the program starting it can do will hide that window.
  While Switchboard is running it keeps the CLI's own record of that check current, which
  stops the CLI starting one, and runs `agy update` itself once a day with no window. That
  is also the only thing the Command-line tools page will say about Antigravity: the vendor has no
  command that reports an available update without installing it, so the row reports the
  result of the last update Switchboard ran, and says it does not know once that result is
  more than two days old.
- Execution lanes are the failover pool. A lane is one account of one tool. Besides the
  four tools above, a lane can use a tool with a single machine-wide login, such as
  Antigravity, Copilot or Junie. `switchboard run` picks the first healthy lane (on
  "Switch automatically", the accounts of each tool are taken soonest weekly reset
  first), launches the vendor's own CLI pinned to that account, and, when a run stops on a
  provider limit, a provider server error, or a sign-in the vendor refused, drops that
  lane and starts the command again in the next one. Between two Claude accounts the
  conversation goes with it: the session is copied into the incoming account and resumed
  there, so the new account carries on from where the spent one stopped instead of
  starting over. Every other combination gets a handoff instead: Switchboard writes one
  from what the spent session said as it worked, and tells the next tool to read it.
  Claude and Codex can each hand over to the other, and to another account of their own.
  Moving work that has already started to a different tool asks first, unless you passed
  `--yes`. A handoff you
  wrote yourself is used as it is and never overwritten.

## The window

Six tabs, each with one line under the strip that says what it is for:

- Accounts: your AI subscriptions, with the sub-pages Accounts and Switching list (the
  accounts Switchboard may move work between or lend; the command line calls each row a
  lane, `switchboard lanes`).
- Tools: Command-line tools (install and update), Desktop apps (the app launchers) and
  Local models (your own Ollama server's Qwen models for T3 Code; see
  [Remote Ollama through Pi](#remote-ollama-through-pi)).
  Open terminal, which starts a tool on one account in a new terminal, is on each account
  card on Accounts, on each installed tool's card on Command-line tools and in the tray
  menu; the Terminals strip that used to sit on Desktop apps is gone. Command-line tools
  shows what is on this computer first: under "On this computer" one card per installed
  tool, with Open terminal (a new terminal on the account new terminals use, or on the
  tool's first account when new terminals use a folder that is not one of its accounts)
  and, on the four tools marked
  "Several accounts" (Claude Code, Codex, Gemini CLI, Qwen Code), Add account, which opens
  the Accounts tab at that tool's add form (for a tool with no account yet, inside the
  "Add another tool" fold, which it opens). The card's "..." button holds the rest:
  Reinstall, Uninstall, Vendor site, and a terminal on any other account of that tool. A
  card says "Installed, up to date" (in plain words after a green dot) only when the update check answered for that
  tool; otherwise it says "update status unknown" in grey (also for a copy winget did not
  install, which winget cannot check), and with an update waiting it says so and offers
  Update. Every tool that is not installed waits in one folded row ("12 more tools you can
  add"), each with an Install button where the vendor has an automatic install (Cursor CLI
  says it has none and links to its site), together with the note on how installs run,
  which also says that the arrow on those cards opens the vendor site; with every tool
  installed that note follows the cards, without the arrow sentence, since no card there
  shows one. No button on the Tools pages is
  filled blue, because none of them has one next step.
- Add-ons: Rules (shared rules, the shared AI folder and its rule files, each tool's rules
  file, custom agents), Skills & plugins, MCP servers, Browse (ready-made skills, plugins
  and MCP servers, picked with a Type list) and Scheduled. Each page shows what you have
  first. A section with nothing in it says in one sentence what it is for and offers at
  most one button (for example "No plugins yet. Plugins add ready-made skills to your
  tools." with Browse); "Nothing matches" appears only when a filter hides everything
  (something typed, or a kind, source or category chosen). Only the one next step on a screen is a filled blue button.
- Other places: lending the Claude Code accounts signed in here to WSL, T3 Code or another
  computer (`switchboard gateway`, `switchboard t3`). It opens with a setup box, "Use your
  Claude Code accounts in other places", which asks where you want to use them (WSL on this
  computer, T3 Code or Another computer) and then shows five steps, each ticked from what
  Switchboard reads and each with one control: put the accounts on the switching list (Add
  and the account's name), approve each Claude Code account (Approve, which asks the same
  question and opens the same window as Health and the Switching list rows; greyed out until step 1, and a pay per use row needs none), turn lending
  on (with Who may connect beside it), keep Switchboard running (the Start with Windows
  switch, the same setting as Settings, General), and connect the place (Make access key for
  WSL or another computer; for T3 Code, Set up goes to the Connect T3 Code card). The count
  at the top says how many are done, and only the next step has a filled button, never Turn
  lending off. For T3 Code, once steps 1, 2 and 4 are done, its own Set up is the next step
  rather than Turn lending on, because it turns lending on itself; once T3 Code is set up,
  Turn lending on is the next step again if lending is off. Turn lending on is never greyed out: with nothing approved it says why WSL and
  other computers would get nothing. Another computer needs Who may connect set to "This
  computer, WSL and my network" and Windows Firewall to allow Switchboard; Turn lending on
  asks before it changes Who may connect, and a no leaves it as it was. When lending is
  already on but Who may connect shuts the chosen place out, step 3 offers "Let my network
  connect" (or "Let WSL connect"), which asks the same question and changes nothing on a no.
  Step 5 is ticked only from what belongs to that place. For WSL: from Switchboard's record of
  the last key it put into WSL (which key, by its id and never the key itself, and which WSL distros took it; the
  window, `switchboard gateway provision-client` and T3 Code's own setup of a WSL distro all
  keep it when they write WSL's key file, and each new put replaces it). It is ticked while
  that key is still there (not cancelled), its Who may connect is meant for WSL and at least
  one distro that took it is still listed by WSL, and says why not otherwise: the key was
  cancelled, it was made with Only this computer (so WSL may be refused with it), no distro
  took it, or none that took it is on this computer now, with Make access key. When the WSL
  list could not be read, the record stands and the step says the list was not checked. With no record
  (a settings file from before this version) it says "Switchboard cannot tell which access
  key WSL holds." with "Put a key into WSL", which puts the newest key made for WSL (or else
  one for another computer) there, as Put this key into WSL again does. When the only keys
  that let WSL in are ones T3 Code's setup made (an earlier T3 Code setup may have put one into
  WSL), it says the same with Make access key; running T3 Code's Set up again for that distro
  saves the record for the key it keeps there. Only with no access key at all that lets WSL in
  does it say "Make a key and Switchboard puts it into WSL for you." It says "No WSL was found on this computer" only when
  wsl.exe answers that there is none, and that it could not check when the WSL list could not
  be read. For another computer: only once a request with its
  key came from an address on my network, because Switchboard also puts that key into this
  computer and WSL, so a use from either says nothing about the other computer (lending
  keeps, for each key, when it was last used from this computer, WSL and my network; a key
  used before Switchboard kept that says it cannot tell yet). For T3 Code: once one of its
  environments works. Codex and Antigravity are lent to T3 Code's other places by copy
  (below, under `switchboard t3 setup`). Under the box one status line says whether Claude Code accounts can
  be lent now, from the same state the steps read and from what lending itself would hand
  out first: "Claude Code: not ready to lend. 0 of 1 accounts on the switching list." with
  Set up (which goes to the next step you need, the one with the filled button when there is
  one; for T3 Code that may be the Start with Windows switch or its own Set up), or with
  "1 account needs approval" or
  "Lending is off"; it says ready only when a row on the switching list can be used and
  lending is on. Then three cards folded to one row each, with a grey status and Details:
  Connect T3 Code, Access keys (the address and Copy address are inside, above the keys) and
  Recent activity. Recent activity's status counts as refused only what Switchboard itself
  refused, and a request it handed on that the AI service answered with an error apart, and
  one that could not reach the AI service apart again. A failed reading is said as such:
  "Switchboard could not read the T3 Code environments just now." rather than none.
  Turn lending on and Who may connect are only in step 3. After a key is
  made, a box says what to do with it: "The key was put into WSL for you. In WSL, start
  Claude Code with ~/.local/bin/switchboard-lease where you would type claude.", with Put
  this key into WSL again; a key for another computer leads with the line that connects it,
  Copy, and "Waiting for the first request from that computer" until a request with it comes
  from my network, and says when it was also put into WSL. Every key made here is put in
  place exactly as `switchboard gateway provision-client` puts one, into this computer and
  every WSL distro, whatever its Who may connect. So a key made with Only this computer
  also replaces the key in WSL; the box then says that the key is meant for this computer
  only, that other computers are refused with it and WSL may be too (WSL 1 and mirrored
  networking reach Switchboard from this computer's own address, which such a key lets in),
  and that a key made with "This computer and WSL" works in WSL, and step 5 for WSL is no
  longer ticked (How to connect on such a key starts with the same line; Put this key into
  WSL again is still offered there, and puts that key back into WSL). On any key, How to
  connect shows that line with the key masked, and Copy puts the whole line, key included,
  on the clipboard straight from the main process, so the key is never drawn in the window
  and making a key puts nothing on the clipboard by itself.
  The line sets `SWITCHBOARD_URL` and `SWITCHBOARD_CLIENT_KEY`, which the switchboard-lease
  command reads.
- Health: Checks (sign-in, billing and setup problems, plus the background programs being
  watched) and Service status (each AI service's public status page). The button that fixes
  a problem is on the same line: "Claude Code Work is not signed in" with "Sign in" (it opens
  the sign-in terminal and the waiting card on Accounts; an account whose tool is not
  installed gets no sign-in line, only the line saying the tool is not installed), "Lending for Work needs approval"
  with "Approve" ("Approve again" when it had one before). Terminal commands appear only in
  what `switchboard doctor` prints in a terminal. The Ollama check is there only when
  Ollama is installed (or when Switchboard cannot tell what is installed), in the window
  and in `switchboard doctor` alike. Service status shows the services of the tools
  installed here (and any whose install state could not be read); the rest wait in a fold
  under them ("12 more, for tools not on this computer"), which stays as it was left for as
  long as the window stays open. The tab shows a small
  amber dot while a check is a warning or a failure; the tray's "Run health checks" and the
  notices that point at problems open Checks.
- Settings: General, Alerts (Send to Slack and Run a command, folded behind one row),
  Backup (export, import, and which shared folders travel with a backup) and About.
  General opens with the Everyday settings card: "Start with Windows", "When an account
  runs out" (Do nothing, Tell me or Switch automatically; one setting for all tools, with a
  note on what it cannot do on this computer, such as Codex switching only once its
  accounts are on the switching list) and the two warning levels ("Warn me at 80% of the
  five-hour limit and 85% of the weekly limit"). Below it: the tray icon clicks, Appearance
  (Light, Dark or Match Windows; the title bar of both the main window and the Usage Monitor
  also has a one-click Appearance button that steps through those three choices and updates
  both windows at once) and "Quit Switchboard". Both settings used to be only in
  the tray menu, which keeps them as shortcuts; the window, the tray menu and the command
  line (`switchboard settings watch`, `switchboard settings start-with-windows`) read and
  write them the same way. A change made in the window or the tray menu shows in both at
  once. "When an account runs out" changed from the command line shows as soon as the
  settings file changes. "Start with Windows" lives in Windows itself, so a change made from
  the command line or in Windows' own Startup apps page is read again: when the pointer
  reaches the tray icon, when the window is shown or brought forward, when Settings, General
  opens, about once a minute while Accounts shows the Getting started panel, and every five
  minutes. When it cannot be read at all, the window, the tray menu ("Start
  with Windows (could not read it)") and the command line say so rather than showing it as
  off.
- Every page is drawn for the window's own size, 544 px inside a 560 px window: nothing
  scrolls sideways, no button leaves the window and no sentence is cut. A row of buttons
  wraps onto a second line rather than running past the edge of its card. A table (the
  access keys and the T3 Code environments on Other places) turns into stacked rows below
  about 700 px of room: the name and its state on the first line, each detail beside the
  short label from its column head, then the buttons. Recent activity is one row a request:
  who asked and from where, what for and which account was lent, then its result and when. Every text box on a
  row with other boxes has a short label above it ("Who is it for?", "Address or command",
  "Prompt to run") and only a short example inside it.
- One set of four states, the same in the window and the Usage Monitor, always a colour
  with words: green for OK, amber for something that needs you (and for a usage meter from 70%), red for something that is
  not working (and for a usage meter in its last 10%, from 90%), grey for off or not known. Blue is never a state: it marks buttons, the lit
  tab, the account new terminals use and a step under way. Which colour a state gets is
  decided once in core (`core/state-tones.js`), so "NEARLY AT LIMIT" beside an account's
  name is amber in both places and "LIMIT REACHED" is red (and so is "Limit reached" on the
  Switching list), a signed-out account reads "Not signed in" in amber on its card, its row
  and in the Usage Monitor, a lent request that was moved to another account and then
  failed is red, and a T3 Code environment that is set up but still needs a sign-in of its own there
  reads "Ready" with an amber "1 sign-in left". A maker's or a type's label (a Browse card's
  source, the place on a Recent activity row) is drawn plain, because a colour on the page
  means a state.
- A usage meter is green below 70%, amber from 70% and red from 90%, by the same rule for
  every limit. The warning levels in Settings, General decide only when an alert is sent,
  not the colour. Core decides the colour (`core/hooks.js`) and sends it with each meter, so
  the window and the Usage Monitor always agree, and each meter's percentage text takes the
  same green, amber or red colour.
- One status sentence under the tab strip, at the top of the Usage Monitor and first in the
  tray hover text says whether anything needs you: "Nothing needs you. Switching: automatic.
  Lending: on." or "2 things need you: Claude Code Work is not signed in. Lending is off.
  Show". It is decided in one place (`core/attention.js`) from what Switchboard already
  knows: the health checks (a warning or a failure counts, a note does not), "When an
  account runs out" (Switching: automatic, tell me or off), whether lending is running, and
  these things the window and the Usage Monitor draw in amber or red: the Usage Monitor's
  warnings such as "Update available"; one of Switchboard's own accounts that is not signed
  in or needs a new sign-in (its card, its health check); a tool on Command-line tools that
  is installed but not on PATH, so Open terminal and Sign in cannot start it (its health
  check, with the folder to add to PATH); a switching list row that is not signed in, has no
  spending limit or whose account is gone; a T3 Code environment that is out of date or not
  working, judged by Health exactly as Other places judges it (a Codex account added since,
  Antigravity, lending's port or address moved, an older start script), and a sign-in T3
  Code still needs there; an MCP server waiting for a sign-in or still on in a tool where it
  was switched off, a tool whose MCP list cannot be read; shared rules or skills out of
  step; and on Tools, Local models, a try at adding the models to a T3 Code environment that
  did not finish ("Last add did not finish" on its row, until a later add finishes or Clear
  or Remove drops it), and a chosen fallback that cannot run on this computer now ("Cannot
  run here now"). Local models is counted from saved state only: the server is asked only by
  that page (when it is opened, on Check and when the window is shown again), never by the
  status answer. Each account is counted once: a pay per use row with no spending limit whose account
  is also not signed in shows, and is counted for, its sign-in alone.
  Each health check is named by what needs you ("Claude Code Work needs a new sign-in" for a
  login about to run out), never by words that say what is fine. Four kinds of amber and
  red are not counted. Three because nothing can be done about them here but wait: usage
  nearing or at a limit, or a usage reading that failed, shown on each account; a vendor's
  own service status on Health; and Recent activity, the record of requests already
  answered. The fourth is the result of something you just did, shown where you did it: on
  Local models the answer of a check of the Ollama server (a server that did not answer, a
  model not on it; only that page asks the server, so the status answer cannot know), the
  note under the address box after Check and save, and the red lines of Last add; the lines
  of Add to my tools on Add-ons; and the card that waits for a sign-in you just started.
  What lasts is counted where it lasts: a try at adding the models that did not finish stays
  marked on its row, and an account's sign-in is its health check. Everything else is grey and not counted: the sign-in of a tool whose accounts Switchboard
  does not switch (the Antigravity card and the cards under "Other tool accounts" say "Not
  signed in" in grey; a switching list row for one is amber and counted), a tool's own
  update (bold, beside its Update button), the lending step's caution that no account is
  approved yet (Health's own approval check is the amber one while lending is on), and on
  Local models a server not checked yet, a model not loaded or not known, and the note on
  what a fallback needs while none is chosen. Blue is
  for buttons, links, the lit tab and the NEW TERMINALS label, never for a state.
  (Switchboard's own update is counted.) Lending being off needs
  you only when something depends on it: it was turned on but is not running, or an access
  key or a T3 Code environment is set up. Show opens the tab of the first thing that needs
  you, the worst first, and on Health brings that check into view, from the window and from
  the Usage Monitor alike.
  The window names up to three things and counts the rest; the tray hover keeps the sentence
  to 90 characters so the accounts still fit in Windows' 127. Before the checks have run once
  it says "Not checked yet." rather than that nothing needs you. The checks run again soon
  after something they read changes: a sign-in lands, an account is added, removed or
  renamed from the window or the tray, lending is turned on or off, a key is made or cancelled, a T3 Code environment,
  the switching list, a spending limit or an approval changes in the settings file (from the
  window or from `switchboard` in a terminal), the Local models server address, its chosen
  fallback or a try at adding the models changes (from the window, from `switchboard t3
  ollama` or `switchboard t3 setup --ollama-only`), lending finishes starting, a rules or skills
  sync writes or fails something, the shared AI folder changes, or Add-ons shows MCP
  servers, rules or skills differently from the last run. What lending writes on every request it serves (a key's last use and
  its count for the day) and the hourly approval check's time stamp start nothing. A burst
  of these costs one run, and a run never starts beside another. Otherwise the window, when
  it is shown, takes the last answer at once while it is under a minute old and runs the
  checks for an older one, which is how a change no event reports is caught (an account
  added from `switchboard` in a terminal, a sign-out in a tool's own terminal); the tray
  takes an answer at most five minutes old on its five-minute pass, which reads usage and
  sign-ins first and runs the checks after, never two passes at once. The sentence, the Health dot, the tray icon and hover
  and the Usage Monitor are redrawn together from one answer, whichever of them is redrawn
  first, and the tray icon has a small amber dot while something needs you (`npm run icons`
  draws both pictures). The checks read the registry's environment in two processes that do
  not hold up the tray, the windows or lending while they run, shared by the whole run and
  given ten seconds to answer. The tray and the windows read every environment variable
  (which account new terminals use, the Claude Code sign-in variables, the persisted PATH)
  from that same listing: a reading answers from the last listing at once and, when that one
  is over 15 seconds old, starts a new one in the background; when the new one differs, every
  screen is redrawn and the checks run again. A listing that cannot be read or takes longer
  than ten seconds keeps the last good one, which is tried again 15 seconds later, and is
  never taken as "nothing set"; with no good listing yet, each value is read by itself.
  Which tools are installed, and where, is one answer for the whole app: one listing of the
  PATH folders (this process's PATH, then the user's and the machine's from a registry
  listing at most 15 seconds old), read without starting a program and kept at most a
  minute from when it was read, so a tool installed in a terminal shows within a minute. It
  is read again at once when a tool is installed, updated or removed through Switchboard,
  and whenever a person asks to look: Run checks again, opening Command-line tools, and the
  wait after Install CLI or an install, update or removal. Add-ons offers a tool for MCP
  servers only when it is on Switchboard's own PATH, where its `mcp add` can start it.
  `switchboard doctor` is a new process each time and keeps nothing. A run reads no MCP config and redoes no rules or skills dry
  run of its own: it takes the answer the last sync or Add-ons worked out (every sync, the
  watched one, the ten-minute one and Sync now, leaves its result for it), and the MCP part
  is read again only when one of the files it reads has changed (their size and time of
  change, read without blocking), each file once. A run that finds a changed answer starts
  no second run.
- A message that carries something to act on stays under the tab strip and the status
  sentence, outside the part of the window that scrolls (so it is in view wherever you
  pressed the button), until Dismiss,
  instead of fading from the bottom of the window after a few seconds: Sign in after an
  account is added from a folder (the sign-in for that account's own folder, as its card
  has), a key or an address that could not be put on the clipboard (on its own line, with
  Copy), an update check from the title bar that needs `gh auth login` or the GitHub CLI, a
  sign-out that could not finish (with Open terminal on that same account and the sign-out
  to type there; no command to copy, because pasted into another terminal it would sign out
  the account that terminal uses), a rule file outside the shared AI folder, and a next step only you
  can take ("Check the terminal output", "Take it out from inside Codex"). Core marks the
  words that hold a command where it makes them, so the window never has to guess. Quick
  confirmations still show briefly at the bottom, with a green edge for something done, a
  red edge for something that failed, and a plain edge for anything else. A result that
  reports any failure (a rules file or skill copy a sync could not write, a sync after
  Restore that failed, a test alert or a sign-out that did not work) gets the red edge.
- One look for one kind of control: every link-like action is a blue link, every field
  label is the same small bold grey words without a colon, and every command the window
  names in a sentence (`switchboard run`, `~/.local/bin/switchboard-lease`, a command in
  brackets) is set in code type. A list is never narrower than its longest choice: in a
  row it takes a line of its own rather than cutting that choice under its arrow.
- One way to show and hide something: a label with a small arrow after it ("Details" on a
  card, "Add another tool", "12 more tools you can add", "Choose tools", "How to connect",
  "How this works"). The label stays the same open or closed and only the arrow turns, and
  what it opens is set apart by a line at its left. A long explanation folds under "How
  this works"; the one-line explanations the window promises stay in plain sight.
- Accounts opens with the Getting started panel: one paragraph on what Switchboard does,
  then four steps that tick themselves from what Switchboard can read. "1. Your sign-ins"
  ticks when every account found is signed in ("Found and signed in: Claude Code (email,
  Pro plan) and Codex."; with no AI tool installed it says so and links to Tools). "2. Add a
  second account" is optional and has "+ Claude Code" and "+ Codex", which open the usual
  name form. "3. Choose what happens when an account runs out" is the same setting as
  Settings, General and ticks on "Tell me" or "Switch automatically"; on "Switch
  automatically" with two Codex accounts it asks once whether to put both on the switching
  list. "4. Keep Switchboard running" is the "Start with Windows" switch. The top row counts
  steps 1, 3 and 4 ("1 of 3 done") and always has "Hide". Once those three are ticked the
  panel shrinks to one line, "You are set up. ...", with "Got it", unless the switching list
  question is still waiting for its answer: then it stays in full until Yes or No (Yes puts
  each account on the list as a row of its own). The round "?" beside the
  version in the title bar, and "Show Getting started again" on Settings, About, bring it
  back. While it shows in full it replaces the line under the tab strip, the row below and
  the note about accounts. A computer that used Switchboard before the panel existed starts
  with it hidden. What the person chose is saved (`gettingStarted` in settings.json).
- Once the panel is shrunk or hidden, the top of Accounts has the same "When an account runs
  out" choice as one compact row: the label with "One setting for all tools" under it at the
  left, the three choices beside them. The note about accounts (what an account is, and what
  NEW TERMINALS means) sits under the cards, so the page opens on the first card. Five more
  pages draw their explanation the same way, whole and in plain sight just under the content
  it explains rather than above it: what a tool is under the installed tools on Command-line
  tools, what the page is for under the Ollama server section on Local models, what shared
  rules are at the end of their section on Rules, what an MCP server is under the list on
  MCP servers, and an empty Switching list's first words under its add button (other sections,
  such as Browse and Service status, keep their line above). A heading
  with a count and each tab's purpose line stay on top. Across the
  window the gaps from the status sentence to the line under the tab strip, the sub-page
  buttons and the first card are the small steps of the spacing scale. The Usage Monitor shows the setting as a
  link, "When an account runs out: Do nothing. Change", on one line under its title bar, that
  opens Settings, General; the Usage Monitor itself switches no accounts. Its footer says
  when it was drawn ("Updated 11:47 AM.") beside Switching list and Open Switchboard, on one
  row. A meter's reset time reads "Resets Sun 5:45 PM": the
  time alone today, the weekday and time up to seven days out (the date and time in the last
  of those days, when the weekday would read as today's), and the date alone further out.
  The Switching list words its times the same way, from the same function. Every tool's row has
  a drag bar underneath it at every panel size, and dragged row sizes are remembered: drag down
  to grow that row's cards, bars and spacing (and its text while meter labels fit on one line),
  drag up to compact that row tighter so more fits on a smaller or scaled screen, or
  double-click any bar to reset all rows. Releasing a drag bar in the docked tray panel refits
  the panel up to the screen height, and the list scrolls whenever the rows are taller than the
  window. When opened from the tray at its own compact size with untouched rows, every card
  keeps its natural height and its text at its normal size. When maximised or sized taller by
  hand with leftover vertical room beyond all rows, non-compacted rows share out the extra
  height according to their saved weights and scale up only as far as each row still fits
  without overlapping the next row. No label is cut. Every
  account card shows its `#1`, `#2`, `#3` place at its right end; while "Switch
  automatically" is on and a tool is on the switching list, listed cards after the account
  new terminals use add where they stand (`"#2 · next"`, `"#3 · then"`), while an account
  off the list or a tool not using the list shows its number alone. Only the account new
  terminals really use says NEW TERMINALS, whether or not it is on the list, and when new
  terminals use a folder that is none of the accounts, no account is called theirs and none
  says "next" or "then", because Switchboard moves nothing until new terminals use one of
  them.
- The line under each tool's heading on Accounts says who new terminals use and why there is
  or is not something to switch to: "New terminals use: Work. Personal is not signed in, so
  there is nothing to switch to.", "... There is no other account to switch to.",
  "... Switchboard picks it from the switching list, soonest weekly reset first." or, on Do
  nothing, "... You choose which one with Use for new terminals.". Otherwise it adds what
  "When an account runs out" does for that tool. On "Switch automatically", a tool other than
  Claude Code that only switches by itself from the switching list says so ("New terminals
  use: Work. Codex only switches by itself from the switching list.") with "Add both
  accounts" ("Add all 3 accounts" for three), which puts each of them on the list as a row
  of its own, the way "Put my accounts on the list" does. A tool Switchboard reads no usage
  for (Gemini CLI, Qwen Code) that is on the list adds why its cards have no "Use for new
  terminals": "Gemini CLI is on the switching list, so Use for new terminals is not offered.
  To choose by hand, set When an account runs out to Tell me or Do nothing." A tool none of whose accounts new
  terminals use keeps the count of its accounts and folders. The line is worded in
  `core/switching-list.js` (toolSummary).
- Accounts, Switching list has one line per row, in the list's order; drag a row by its grip
  to reorder (the heading says "3 rows · drag to reorder" once there are two or more). Each
  row shows its number in the order rows are really used (on "Switch automatically" the
  account whose week resets soonest goes first, so a number can differ from the row's place),
  the account's color square, its name, the tool and its maker, and how it is billed
  ("Subscription", or "Pay per use (API key)" with its spending limit). Under that is one
  state, with the button that fixes it where there is one: "New terminals use this",
  "Ready", "Nearly at limit, resets Thu 8:00 PM", "Limit reached, back Thu 8:00 PM", "Usage
  unknown · last read 2:10 PM" ("Usage unknown · not read yet" before the first reading, and
  just "Usage unknown" when the last reading failed without saying when), "Usage not
  reported" for a tool Switchboard reads no usage for (Gemini CLI, Qwen Code, and Antigravity
  without its command-line tool), the words its account card uses, "Sign-in not known · checked 3:47 AM", "Not signed in" with Sign in,
  "Needs a new sign-in" with Sign in again for a login that has ended or ends within a week (as its card says),
  "No spending limit, so this row is skipped" with "Set spending limit", or "Cannot be
  picked: the account is no longer on Switchboard's list" with Remove (such a row says
  nothing about lending). A Claude Code row also says "Approved for lending", "Not approved for lending" with Approve ("Approve again"
  when it had one before), or "Approval no longer matches the sign-in" with Approve again
  when the folder is now signed in as a different account, its sign-in cannot be read, or
  the approval does not say who gave it, the same rule lending, `switchboard run`, Health
  and step 2 of the setup box on Other places use; the button is the same as on Health, Checks.
  The page draws itself again when what it shows changes: after its own buttons, on every
  refresh the rest of the window gets (the tray changing accounts, a setting saved in the
  window), when the window is shown again, and once a minute while it is on screen (a limit
  resetting, a sign-in or approval finished elsewhere, a change from the command line);
  after Approve or a row's Sign in it watches that row for up to about five minutes, until
  it changes. It holds off only while the add form or a "..." menu is open, while a row is
  being dragged and while someone is typing or choosing in a box on the page, and draws the
  change once that ends (a button that keeps the focus after a click, such as Sign in, never
  holds it off). After a drawing the keyboard is put back on the same button of the same row
  where that button is still there, without scrolling, as it is on Accounts and on a usage
  card read again. Where several buttons in one place share a label (the "Add account" of
  each tool under "Add another tool", the buttons of two sign-ins being waited for), it
  goes back to the same one only when the new drawing has as many of them, and is otherwise
  not put back. Accounts does not wait for an open "+ Add ... account" form or an opened
  "Add another tool" list: every drawing of it, whatever asks for one (its minute check, a
  refresh the window gets, a sign-in wait ending), draws them again as they were left, with
  the name typed in the form and the keyboard back in its box if it was there. Its minute
  check skips a turn only while a "..." menu is open or someone is typing in a box. An
  Antigravity row reads the same usage the tray menu shows and the card last read,
  and is judged nearly at its limit on its own five-hour and weekly windows, the same marks
  as any other account. Whether a tool reports usage at all is one answer in
  `core/usage-reading.js` that the account cards, the Antigravity card, the list and the tray
  menu share; the "Other tool accounts" cards are all tools it reads no usage for, and
  `switchboard status` words it in its own way. The row's "..." menu has Color, "Set spending limit" for a
  pay-per-use row, and Remove, which asks first and keeps the account and its sign-in. Above
  the rows, one line says the rule in force ("When an account runs out is set to Switch
  automatically: the account whose week resets soonest goes first, and this list decides the
  rest.", or "...: rows are used in this order." on the other two), with Change, which opens
  Settings; three lines say what the list is used for: "New terminals:", "switchboard run:"
  and "Other places:" (lending on or off). "Put my accounts on the list" shows while a
  registered account has no subscription row and adds each such account as a row of its own;
  "+ Add an account to the list" opens a form with the account and how it is billed. Under
  the add button, above the foot, the page says what the list is ("The accounts Switchboard
  may move work between or lend, and how each is billed."), after "You may not need this
  yet. ..." on an empty list, so the page opens on the rows. An empty list's "New
  terminals:" line carries the Change link while the setting is "Do nothing". The foot of the page says once
  what the command line calls a row: "The command line calls each row a lane (switchboard
  lanes)." Every word and decision on the page comes from `core/switching-list.js`
  (switchingListView), from the same settings, sign-ins and readings the tray menu and
  `switchboard run` use; the page only draws it.

## MCP servers

An MCP server connects an AI tool to an outside service such as an issue tracker or an
error reporter, or to a program on your own machine. Every tool keeps its own private
list, so connecting one service to five tools means doing the same job five times, and a
new machine repeats all of it.

The MCP servers page (Add-ons tab) keeps the list in one place and turns it on for each tool you choose. Claude
Code, Codex, Antigravity, Junie and VS Code are supported today. The MCP servers page shows
what is switched on right now, with a chip per tool, including anything a tool was given
outside Switchboard. With none yet, it says "No MCP servers yet." and its Browse button
opens Browse with Type set to MCP servers: a catalogue of public servers with search and
categories, and a short suggested list at the top of it. Each row says what the server is
and where it points (its address, or the program the tool starts), and its Details opens
the full description, the catalogue that lists it and that address or command. Once a
tool on this computer has listed what a server lets it do, its row also counts those
actions ("26 actions"). On Skills & plugins, a tool that several accounts share reads
"Claude Code (4 accounts)".

- Adding a server to a tool goes through one piece of Switchboard: "Add to my tools", with
  a small "Choose tools" beside it that opens a tick per tool (Add then says "Add to the
  chosen tools"; closing Choose tools again goes back to every tool). A tool that cannot take the
  server is greyed out with the reason under its name. Afterwards a box at the top of MCP
  servers says what happened in each tool, one line each. "added" is said only once the
  server's name reads back from that tool's config: "Codex: added, sign-in not known."
  (the tool cannot report its sign-in), "Claude Code: added. Sign in to it inside Claude
  Code the first time it connects.". The other lines are "already had it", "cannot use
  it." with the reason, "could not add it." with a fixed reason for the kind of failure
  (the tool's own command reported an error, the tool did not answer within 60 seconds,
  the tool is not on this computer, its config does not list the server afterwards, or
  its config file could not be written), and "not known whether it was added." when its
  config could not be read afterwards. The box never shows what the tool itself printed,
  because that can carry a key; where the tool had something to say, the line ends "To
  see Codex's own message, add the server inside Codex.", and `switchboard mcp register`
  still prints the tool's own reason in the terminal. One limit: the window runs each
  tool's own command with the settings Switchboard started with, so after the default
  Codex account is switched while Switchboard is running, "Add to my tools" puts the server
  into the account that was in use when Switchboard started, not the one the window then
  shows. A tool whose config cannot be read
  gets a line of its own at the top of MCP servers and Browse ("Not known which MCP
  servers Codex has"; for Claude Code when some of its several configs were read and
  others could not be, "Not known which other MCP servers Claude Code has", ending "could
  not read one of its configs." or, when more than one could not be read, how many, such
  as "could not read 2 of its configs."). On each row below it, that tool is
  shown as not known ("Not known whether Codex has it.") for every server it was not read
  to have: it is not counted in "On in N of M", its entry in that list cannot be pressed,
  and "Turn on for all" leaves it out. "Add to my tools" still tries it and says what it
  found. `switchboard mcp list` shows that tool's state as `unknown` in the same places
  (`codex:unknown`); its `--json` keeps `off` there. A server some tool
  already has keeps the row's "On in N of M" list, which
  turns it on in one more tool or, with "Turn on for all", in every tool that does not
  have it yet, through the same piece and with the same lines; removing it from one tool
  is on that list too.
- A server is either remote (an https address) or local (a program the tool starts
  itself, with optional arguments and environment values, for example `node` and the path
  to a script). The "Add your own" form at the foot of the page takes either: an address
  starting `https://`, or a command with its arguments in the box beside it, and adds it
  to Switchboard's list and to your tools in the same press. Environment values, and an
  argument with a space in it, need the terminal (see below).
- Switchboard also runs an MCP Tool Hub on its existing `:8318` lending server
  (`POST /v1/mcp` and streaming file transfers on `GET/POST /v1/mcp/files`), paired with
  a zero-dependency stdio forwarder (`bin/switchboard-mcp.mjs`). Every AI tool on Windows,
  WSL, and remote SSH workers connects through that single standard stdio command, reading
  `~/.config/switchboard/client-key` and caching the last good `tools/list` response in
  `~/.cache/switchboard/mcp-tools.json` so brief restarts stay seamless. Inside automated
  bot runs (`SWITCHBOARD_MCP_DISABLED` or unattended runner environment markers in
  `process.env`, `WSLENV`, or Linux `/proc` ancestors), the forwarder serves zero tools so
  unattended jobs never inherit personal user MCP access.
- Local stdio MCP servers run in a warm host pool (`core/mcp-hub.js`) with at most one
  shared child process per enabled server, lazy startup, serialized 30-second JSON-RPC
  calls, crash recovery, and automatic shutdown after 15 minutes idle. Small or pinned
  servers (`<= 30` actions, or `exposure: 'direct'`) appear directly in `tools/list` as
  `<server>__<tool>`, while large tool packs (`> 30` actions, or `exposure: 'search'`)
  stay behind two compact live tools (`switchboard_tool_search` and
  `switchboard_tool_call`), preventing context-window token bloat and making newly enabled
  servers immediately usable inside open threads.
- Remote OAuth 2.1 MCP servers can sign in once inside Switchboard (`core/mcp-oauth.js`,
  supporting RFC 9728 / RFC 8414 discovery, PKCE `S256` loopback callback, automatic
  Dynamic Client Registration, and pre-approved `Client ID` + `Client Secret` apps via
  `client_secret_post` such as `https://mcp.slack.com/mcp`). Atlassian is used at its
  version 2 address, which covers Jira, Confluence and Bitbucket; a tool whose config still
  names the version 1 address is recognised as the same server. The Bitbucket workspace has
  to be linked to the Atlassian organization, or its actions do not appear. `clientId`, `clientSecret`,
  `accessToken`, `refreshToken`, and `expiresAt` are encrypted at rest in
  `%APPDATA%\Switchboard\mcp-hub.json` via `core/vault.js`, tokens refresh silently before
  expiry, and an attention notice (`Needs sign-in`) appears only when refresh fails and a
  token is rejected. Team presets (**Copy Preset** / **Import Preset**, or `switchboard mcp
  preset export|import`) share a server's URL, scopes, policy defaults, and custom app
  credentials without ever exporting personal access or refresh tokens.
- In each server's Details view (and `switchboard mcp policy`), **My sessions** toggles
  the server for interactive sessions on this computer and WSL with per-action checkboxes,
  while **Lend to workers** (`Off | Read-only | Custom`) controls what remote SSH workers
  can see (`Read-only` hides write, send, delete, and private direct-message actions;
  loopback IDE servers stay locked to `Off`). When signed in to `https://mcp.slack.com/mcp`,
  Switchboard also provides four companion tools powered by the stored user OAuth token:
  two read-only tools (`slack_read_canvas_comments`, deriving the `F...` to `C...` comment
  thread channel, and `slack_download_file`, streaming private files through `/v1/mcp/files`
  into the caller machine's own temp folder) plus two write tools (`slack_update_message`
  via `chat.update` and `slack_delete_message` via `chat.delete`, both hidden from
  `Read-only` workers and controllable via per-action checkboxes).
- A local server's command, arguments and environment values may not contain any of
  `` " ' ` < > | & ; $ ( ) % ^ ``. On Windows the tools' own commands run through the
  command prompt, and those are the characters that could make a value start a second
  command. A server whose entry uses one can still be shown and removed here, but has to be
  set up inside the tool itself.
- Registration delegates to the tool's own command line where one exists, because the config
  formats genuinely conflict and at least one tool destroys its whole server list when
  handed a shape it does not expect. Where a file must be edited, a timestamped backup is
  written first and a config that cannot be parsed is refused rather than overwritten.
- Claude Code and Antigravity each keep more than one list on a machine, and a session
  reads only one of them, so a server added while one account was in use would be missing
  under the next. Switchboard shares them automatically: every server any of these
  lists has is added to every other list of the same tool. For Claude Code the lists are the
  `.claude.json` in the folder `CLAUDE_CONFIG_DIR` points at, the one in your home folder
  (something may start Claude without that variable set), and the one in each Claude
  account's folder registered here. For Antigravity they are `~/.gemini/config`,
  `~/.gemini/antigravity-ide`, and each profile T3 Code keeps under
  `~/.t3/userdata/providers/antigravity`, each holding an `mcp_config.json`.
- That sharing runs whenever the Add-ons tab opens and on `switchboard mcp list`, `register`
  and `sync`. It only ever adds: an entry already in a list is left exactly as it is, even
  where another list describes the same name differently, and the one change it makes to an
  existing Antigravity entry is to add the second address key Antigravity's two readers use,
  with the entry's own address. Every file is backed up beside itself before it is changed,
  and only the newest three backups are kept. A file that does not exist yet is not
  created, and a file that is empty, cannot be read or will not parse is left alone and
  named in the output of `switchboard mcp sync`. A server switched off here is not shared,
  so it cannot creep back on from a list that still had it. For the same reason, taking a
  server out of Claude Code or Antigravity takes it out of every one of that tool's lists.
- A chip shows five states: not registered, registered and signed in, registered but not
  signed in, plain registered for a tool that cannot report its sign-in state, and
  registered even though the server is switched off here. A tick that meant "signed out
  and broken" would be worse than no tick, so the fourth case says what it knows rather
  than guessing. The fifth means the server came back into that tool by some other
  route (added by hand, or by another program) after it was switched off here; the row is
  shown as a warning naming those tools instead of greyed out, and
  `switchboard mcp list` reports the state as `on-despite-disabled` with a line saying
  what to run.
- The mark at the left of an active row is a switch for the whole server: one click takes
  it out of every tool that has it, and the next click puts it back. Switching off
  copies each tool's own entry out first, so it works for servers Switchboard could
  remove but never re-create. Those copies are the tool's entry as written, arguments
  and environment included, because a partial copy could not be put back; they live in
  `%APPDATA%\Switchboard\mcp.json`, are never shown in the panel, and are not part of an
  exported configuration. A tool that refuses keeps its copy and is named in the
  message, so the button can be pressed again. Switching off takes the server out of
  every list of every tool, every Claude account and Antigravity home included, and
  switching back on puts it into every list of each tool it was taken from. A list
  that already has the server again is left as it is, and when one of a tool's lists
  already has it, that entry, being the one in use, is what its other lists are given
  rather than the older copy. A switched-off server that turns up in a tool anyway
  stays switched off here until it is switched back on, so it is still not shared.
- Servers needing an API key are deliberately absent from the catalogue. They cannot work
  without stored secrets, and listing them would offer a server that looks configured and
  fails on first use.

The same is available from a terminal:

```
switchboard mcp list [--json]                       servers and their state in each client
switchboard mcp add <name> <https url>              add a remote server to the list
switchboard mcp add <name> [-e KEY=VALUE ...] --stdio <command> [args...]
                                                    add a local server; everything after
                                                    the command is passed to it as typed
switchboard mcp remove <name>                       take a server off Switchboard's list
switchboard mcp register <name> [client|all]        give a server to one client, or every one here
switchboard mcp unregister <name> [client|all]      take it out of one client, or every one
switchboard mcp disable <name>                      switch it off everywhere, keeping a copy
switchboard mcp enable <name>                       put it back from that copy
switchboard mcp sync [--json]                       share servers across accounts now
switchboard mcp sign-in <name> [--client-id <id>] [--client-secret <secret>] [--no-open]
                                                    sign in once via OAuth 2.1 + PKCE S256
switchboard mcp oauth <name> [--client-id <id>] [--client-secret <secret>] [--scopes <s1,s2>]
                                                    save or inspect OAuth app configuration
switchboard mcp policy <name> [--my-sessions on|off] [--exposure auto|direct|search]
                              [--workers off|read-only|custom] [--disable-tool <t>]
                              [--enable-tool <t>] [--allow-worker-tool <t>] [--json]
switchboard mcp preset export <name>                export shareable preset (no personal tokens)
switchboard mcp preset import <json-or-file>        import a team preset ready for sign-in
switchboard mcp tools [name] [--worker] [--search <query>] [--json]
                                                    inspect or search exposed hub tools live
```

`<client>` is one of `claude`, `codex`, `antigravity`, `junie` or `vscode`; leaving it out
means all of them. With `--json`, anything Switchboard has to say about a file it left
alone goes to standard error, so standard output is only the JSON.

`register` reads each tool's config back after the tool's own command, as the window's
"Add to my tools" does. It reads two places: the config Switchboard reads for that tool,
and the one the tool's command was pointed at by the terminal it ran in (its own
`CODEX_HOME`, `CLAUDE_CONFIG_DIR` or `GEMINI_HOME`), so a terminal opened on a second
Codex account says "registered" for a server added to that account. Found in either is
"registered". Found in neither, with both read, is a failure ("Codex said it added it, but
its config does not list it."), and found in neither with one that cannot be read prints
"not known whether it was added." without failing.

## Add-ons and scheduled prompts

The Add-ons tab (once called Customizations; `switchboard customizations`) takes that same
one-list idea beyond MCP servers to plugins, skills (`SKILL.md`), shared rules (`CLAUDE.md`,
`GEMINI.md`, `AGENTS.md`) and custom agents, with Browse for ready-made ones from several
sources. Its Scheduled page keeps prompts saved with a timer, which nothing runs yet (see
below).

- The tools it lists are the ones installed or set up on the machine, found each time, so a
  newly installed tool (such as Grok or Qwen) appears in the `On in N of M tools` selector
  without any setting.
- Skills, rules, and custom agents are stored in `%APPDATA%\Switchboard\customizations` and
  copied into every account folder of each tool they are turned on for, with timestamped
  backups before any existing file is updated.
- Browse (Add-ons) is one page with one search box and one Type list (All, Skills,
  Plugins, MCP servers). Skills and plugins come from the trusted catalogs of Google
  Antigravity, Anthropic Claude Code and OpenAI Codex, with a list to narrow them to one
  source, and can also be installed from any GitHub `owner/repo`. MCP servers come from
  the MCP catalogue, with a category list, show their address or command with a Details
  button, and are added with the same "Add to my tools" as on the MCP servers page.
- Scheduled prompts (Add-ons, Scheduled; `switchboard automations`) are saved with a timer,
  but nothing runs them yet. The page says "Scheduled prompts. Not working yet: nothing
  runs a saved prompt today.", and each prompt's Run now button is shown but switched off,
  with the reason written above the list.

```
switchboard customizations [list] [--json]          installed plugins, skills, rules, agents and MCP
switchboard customizations marketplace [query]      search the trusted multi-source marketplace
switchboard customizations install <name|owner/repo> [client|all]
switchboard customizations enable-skill|disable-skill <name> <client>
switchboard customizations enable-agent|disable-agent <name> <client>
switchboard automations [list] [--json]             list scheduled prompts (nothing runs them yet)
switchboard automations add "<name>" "<prompt>" [<minutes>]
switchboard automations toggle|remove <id>
```

### Shared rules

Every tool keeps its own global rules file, and every account of a tool keeps its own copy.
Kept by hand, those copies drift apart until no two tools follow the same rules. Instead,
name the rule files once, in the order they should be read:

```
switchboard rules sources <file> [file ...]   set the list (each must exist); --clear turns it off
switchboard rules [status] [--json]           what a sync would change, without writing
switchboard rules sync [--dry-run] [--json]   build every tool's rules file from the list now
```

- Switchboard joins the files in that order and writes the result into every account folder
  it knows about, under the same file name the Add-ons tab uses for each tool
  (`CLAUDE.md` for Claude Code, `GEMINI.md` for Gemini and Antigravity, `AGENTS.md` for
  Codex, Junie and the rest). Some tools in that list may read their global rules from
  somewhere else; for those the file is harmless but not used. The top of each generated
  file names the sources and says to edit those, not the copy.
- Some tools cut a long rules file short without saying so (Antigravity was seen keeping
  only the first 24,000 bytes or so). For those, whole files are copied in, in order, until
  the next one would not fit, and the rest are listed at the end as files to read.
- The tray app syncs at start, again a moment after any source file is saved, and every ten
  minutes in case a folder cannot be watched (a list changed from the terminal is picked up
  on that timer). A file already in step is not rewritten; one that changes is backed up
  beside itself first.
- A source that is missing or unreadable stops the whole sync, so a typo can never quietly
  drop a rule from every tool at once. So does a source that is itself one of the files the
  sync writes, which would otherwise feed its own output back in.
- Only tools on this machine, and account folders that already exist, are written to.
- Claude Code also reads every file in its `rules` folder by itself. If that folder already
  holds every source (a link to the folder the sources live in, links to each source, or
  copies with the same text), that account is left alone, because writing a `CLAUDE.md` as
  well would load each rule twice. `switchboard rules` lists it as skipped, and says so if
  an earlier generated `CLAUDE.md` is still there.
- Switching it on replaces the rules files Switchboard writes to, so move anything that is
  only in one tool's copy into a source file first. The first time a file Switchboard did
  not generate is replaced, a copy is kept beside it as `<file>.before-switchboard-rules`
  and never pruned; the ordinary backups keep only the newest three.
- In the window, Add-ons, Rules says "Shared rules: off." while there is no rule file,
  with a Set up button. Set up first lists the rules files that will change, one line per
  file ("Codex: ~/.codex/AGENTS.md is replaced", or "is made" where none exists yet). When
  every listed file exists it says "This replaces the current rules file of each tool. A
  copy of the old one is kept." (when only some do, that those are replaced; when none
  does, that nothing is replaced; a file that is there but cannot be read is listed as
  not known, never as new), and only then offers "Choose a rule file...". Nothing is
  written before a file is chosen.
  Each tool's rules file is listed under it, with Open file once the file exists.

#### Rule file history

One edit to a rule file now reaches every tool on every account within seconds, and many
agent sessions edit those files, so one bad edit is everywhere at once. So every time a
sync sees a rule file's text change (the tray's watcher, its ten-minute timer, or
`switchboard rules sync`), a dated copy is kept in `%APPDATA%\Switchboard\rules-history`,
one folder per rule file. The first version is kept too, a copy equal to the newest one is
not, and only the newest 20 per file are kept. A dry run (`switchboard rules`, or opening
the Add-ons tab) keeps nothing.

```
switchboard rules history <file> [--json]        the saved copies, newest first, with date and size
switchboard rules restore <file> <version>       put one back (the version id, or its number in the list), then sync
```

A restore first keeps the file's current text in the history, so it can be undone the same
way. The rule file list on Add-ons, Rules has a History button per file that does the same.

### Skills from the shared AI folder

A skill meant for every tool is kept once, as a folder in the shared AI folder's `skills`
folder (`~/.ai/skills/<name>/`, holding a `SKILL.md` and any files it uses). Switchboard
copies each one into every tool's skills folder in every account folder it knows about,
so a global skill no longer has to be copied by hand per tool and per account.

```
switchboard skills sync [--dry-run] [--json]   copy the shared skills out now (--dry-run only reports)
```

- The tray app syncs at start, a moment after anything in the shared `skills` folder
  changes, and every ten minutes, as it does for rules. The Add-ons tab shows one
  line about it above the skills list, with a Sync now button.
- If the shared folder or its `skills` folder does not exist, nothing happens at all:
  nothing is written and nothing already copied is removed.
- Only tools on this machine, and account folders that already exist, are written to.
- Every folder Switchboard writes holds a small `.switchboard-skill.json` marker naming
  the skill and a hash of its files. A copy already matching is not touched, so frequent
  syncs cost a few small reads. A changed file is backed up beside itself first.
- A same-name folder without the marker is a copy kept by hand. If it differs, it is
  moved into `skills.before-switchboard-skills/<name>` beside the tool's skills folder
  (never pruned; a later one gets `-2`, `-3` and so on) before the shared copy is written.
  It goes beside the skills folder rather than inside it, because a tool that loads every
  folder in `skills` would load the set-aside copy as a second skill of the same name. A
  hand copy identical to the shared one is taken over in place, and its marker records
  that it was. A copy Switchboard wrote and someone later edited is set aside the same way
  before it is replaced.
- A copy Switchboard wrote whose skill has left the shared folder is removed. A copy that
  was taken over from a hand-kept folder, or that was edited, is set aside into
  `skills.before-switchboard-skills/<name>` instead, without its marker, because it was
  the person's own. A folder without the marker, or a link, is never removed.
- A same-name entry that is a link (a symbolic link or junction) to any folder other than
  its shared one is skipped and reported, even when the content matches: Switchboard never
  writes through a link.
- Switching a skill off for one tool in the Add-ons tab (or with
  `switchboard customizations disable-skill <name> <client>`) is remembered, so the sync
  does not copy it back there, and removes the copy it wrote. Switching it on copies it
  back.
- A tool skills folder that is the shared one (or a link into it), and a skill that is
  already a link to its shared folder, are skipped, so nothing is ever written onto the
  source.
- Files Switchboard itself writes (`*.bak-*`, `*.before-*`, the marker) are never copied
  out of a source.
- Switchboard's own skills store (`%APPDATA%\Switchboard\customizations\skills`) keeps
  working. When a skill of the same name is in both, the shared folder's copy is the one
  written, and the sync says so.

### Shared AI folder

Rule files, skills and scripts meant for every AI tool on the machine belong in one folder,
`~/.ai` unless you choose another (Add-ons, Rules, "Shared AI folder"; Settings, Backup holds
its "Back up these folders" ticks and links there). The
setting is stored as typed, with `~` meaning your home folder, so it never spells out a
user name and still means your own folder on another machine.

```
switchboard settings [--json]                          the folder, whether it exists, and the ticks
switchboard settings shared-folder <folder>|--clear    choose it (a folder under home is stored as ~/...) or turn it off
switchboard settings backup-folders <name> [name ...]  which of its top-level folders a backup carries; --clear for none
switchboard settings watch [off|notify|auto]           When an account runs out: Do nothing, Tell me or Switch automatically
switchboard settings start-with-windows [on|off]       whether Switchboard starts when you sign in to Windows
```

The last two are the Everyday settings from Settings, General, under the command line's own
words. `switchboard settings` (without `--json`) lists them too.

- Switchboard never creates the folder because the setting names it. Until it exists,
  nothing uses it and rule files can live anywhere. The card on Add-ons, Rules then says
  it is optional and which folder will be used once it exists, with "Choose another
  folder" and "Do not use a shared folder".
- It must be a folder inside your home folder: the home folder itself, a folder outside
  it (a link leading outside it included) and a network folder (`\\server\share`) are
  refused, from the window (Add-ons, Rules), the command line and an import alike. A stored value like that
  (from a hand-edited settings file) is shown with the reason and treated as absent. A
  mapped drive letter that is really a network share is not detected.
- "Back up these folders" lists the folders that exist inside it, each with a tick box. A
  fresh install ticks `rules` and `skills`. Ticks are plain folder names; a name with a
  slash, a backslash or `..` is refused, and so is a hidden name (one starting with a
  dot, such as `.ssh`), which is not offered either.
- Its `skills` folder, when there is one, is copied to every tool (see "Skills from the
  shared AI folder" above).
- Once the folder exists, a rule file added to the list must be inside it, and anything
  else is refused with its name. A rule file listed before then keeps working;
  `switchboard rules` and the Add-ons tab mark it as outside the shared folder.
- The Shared AI folder card on Add-ons, Rules also holds the rule file list: add (the
  first one goes through Set up, described under "Shared rules"; the file chooser starts in the
  folder's `rules`), remove, and move up or down. It saves through the same code as
  `switchboard rules sources`, and syncs straight away.

## Install

1. Go to the [latest release](../../releases/latest) and download
   `Switchboard-Setup-<version>.exe` (under Assets).
2. Run it. Windows shows a SmartScreen warning because the app is not code-signed yet:
   choose **More info**, then **Run anyway**.
3. That's it. No admin rights needed. Switchboard opens its window, appears by the clock
   (Windows sometimes tucks the icon behind the small arrow), detects your installed AI
   tools, and registers your existing accounts if you have them.

How it starts after that:

- The very first start opens the window by itself, on Accounts with the Getting started
  panel showing. A computer that already held Switchboard accounts when this arrived counts
  as past its first start, so an update does not open the window for someone already using
  it, and the panel starts hidden there (the "?" beside the version brings it back).
- A start by a person (the desktop or Start menu shortcut) always opens the window. A start
  by Windows at sign-in ("Start with Windows", which writes the entry with a `--hidden`
  marker) and the start the installer makes after an update or a re-install stay quiet by
  the clock. An entry written by an older version has no marker; Switchboard adds it at its
  next start, and that start stays quiet in case Windows made it. To decide that the entry
  is its own, it reads the entry exactly once (`reg export` of the Run key to a file in the
  system temp folder, removed straight after), because the quick reading can change letters
  outside plain ASCII in a folder name, and compares it letter for letter with its own
  program path, letter case and quotes aside. It then writes the entry again from that
  path. An entry that points at any other program, folder or copy is left alone. When the
  exact reading fails, nothing is written and that start counts as a person's. If Windows
  refuses the repair, each start that finds the old entry stays quiet the same way;
  double-click the icon to open the window.
- The first time the window is closed, one Windows notice says "Switchboard is still
  running" and how to get back: click the S icon by the clock for the Usage Monitor,
  double-click it for the window. Closing only hides the window; "Quit Switchboard" on
  Settings, General and Quit in the tray menu stop it.

What to set up after that depends on what you have: how many accounts, whether you work in
WSL, whether you use T3 Code. An AI coding assistant can do it with you:
[docs/guides/set-up-with-an-ai-assistant.md](./docs/guides/set-up-with-an-ai-assistant.md)
is a prompt to paste into one. It checks the computer, says which parts are worth setting
up, runs the safe commands, and hands you only the sign-ins and clicks.

It installs per-user to `%LOCALAPPDATA%\Programs\Switchboard`, registers an uninstaller in
Apps & Features, and running a newer setup upgrades in place. App data lives in
`%APPDATA%\Switchboard` and is kept on uninstall.

Settings, Backup can export the portable part of Switchboard's own configuration to a
versioned JSON file and import it later: accounts and which one new terminals use,
preferences, custom app launchers, and custom MCP server definitions. It does not contain
tokens, vendor credential files, MCP client sign-ins, or the environment values of a local
MCP server (an import keeps the ones this machine already has for the same server), and
it does not carry the switching list, spending limits, approvals (setup tokens, `switchboard
lane-token`) or alerts, which stay on the machine that set them up. Import
validates the complete file and writes a pre-import recovery backup under
`%APPDATA%\Switchboard\backups` before replacing anything.
An in-app upgrade writes the same kind of importable backup immediately before its setup
program is launched; if that backup cannot be written, the upgrade does not start.

The export and both recovery copies also carry a `files` section: the shared AI folder
setting and its ticks, the rule file list stored relative to the shared folder, the text of
every file in each ticked folder (by path relative to the shared folder), and every file in
Switchboard's own skills folder (`%APPDATA%\Switchboard\customizations\skills`). Only text
travels: a file holding a NUL byte, one that is not UTF-8, and one over 1 MB are left out,
and the files stop at 15 MB in total, counted as written into the export. Switchboard's
own skills are read first, so a large shared folder cannot crowd them out. Once the 15 MB
is spent nothing further is read, and `node_modules`, `.git`, `__pycache__` and `.venv`
folders are left out whole. What is left out is listed with its reason in the export and in
a message when it is made; the list keeps 200 entries and counts the rest. Switchboard's own
backup copies (`*.bak-*`, `*.before-switchboard-rules`, `*.before-import-*`) are left out
without a note, and nothing outside those two folders is ever included, including through
a link. An export or recovery copy is never larger than the 20 MB an import reads: if the
files would take it past that, or cannot be gathered at all, it is written with the records
only, and the export message, the import result or the upgrade result says so.

Importing a file with that section says how many folders, files and bytes it holds and
where the shared folder will go (the backup's own setting, resolved for this machine), with
a button to choose another. It names that folder even when the backup holds no files,
because the import stores it as the setting, and nothing is stored until you confirm. A
backup naming a folder that the window would refuse (the home folder itself, a folder outside
it, a network folder) is not used: the confirmation says so and offers `~/.ai` instead, and
a folder chosen with the button is checked the same way. Only files inside the backup's own
ticked folders are restored, and hidden ticks are refused; anything else is skipped and
reported. Each file with the same text is left alone; one with different
text is copied aside as `<file>.before-import-<time>` and then replaced; a missing one is
created with its folders. An entry whose path is absolute, contains `..`, or would land
outside its folder (a link included) is skipped and reported. The rule file list then moves
onto the chosen folder, the setting and ticks are restored, and one rules sync runs. The
import size limit is 20 MB. A backup made by 0.34.0 or older has no `files` section and
imports exactly as before; 0.34.0 and older import a newer backup's records and ignore its
files, but refuse any backup over their 2 MB limit.

After installing, updates come from inside the app: it checks the [Releases](../../releases)
automatically, and the version number in the header becomes an Update button when a newer
version exists. The check asks GitHub without signing in, which GitHub allows 60 times an
hour for everything on your network together. When GitHub refuses it, for that limit or
anything else, the check asks again through the GitHub CLI (`gh`) if it is signed in, and
otherwise says when the limit lifts rather than that the check failed.

Releases are built by CI whenever master receives a `package.json` version that has not
been released yet; CI creates the `v<version>` tag on that commit. Pushing a matching tag by
hand still works, and a version that is already released is never built twice.

## Development

```
npm install
npm run icons
npm test
npm start
npm run catalog   # refreshes the MCP server catalogue in core/
npm run dist      # builds dist/Switchboard-Setup-<version>.exe
```

Tests that need scratch space take it from `tempDir` in `test-support/tempdir.js`, never
from `mkdtempSync` directly. `tempDir` removes what it made when the test process ends, and
`npm test` first runs `test-support/sweep-temp.js` to collect anything a killed process
left behind. Add any new fixture prefix to `PREFIXES` in that file; `test/tempdir.test.js`
reads the test sources and fails if one is missing. This is not housekeeping for its own
sake: these directories used to be left in `%TEMP%` forever, about 1,900 a day, and `%TEMP%`
is shared with every other program on the machine.

Tests also never touch the app's own data. `npm test` loads
`test-support/isolate-appdata.js` into every test process, which points `APPDATA` at a
throwaway folder before any test runs, so nothing a test writes through `dataDir()` can land
beside the real settings, accounts or usage cache, and no result depends on what that
folder holds on the machine running the suite. `test/isolation.test.js` fails if the script
stops loading it. A suite that writes app data should still set its own `APPDATA`, so it is
safe when run on its own with `node --test`.

`npm run catalog` regenerates `core/catalog-remote.json` from Docker's published MCP
catalogue over plain HTTPS. Docker itself is not needed, to regenerate it or to use it: the
result is data we ship, not a dependency. It keeps only servers reachable at an https
address and drops any that need an API key.

The core (`core/`, `bin/cli.js`) is plain Node with no Electron dependency; the tray shell
is a thin skin over it. `switchboard` is also a CLI: `status`, `accounts`, `add`,
`remove`, `use`, `color`, `detect`, `providers`, `doctor`, `quota`, `lanes`, `lane-token`,
`gateway`, `t3`, `keys`, `watch`, `notify`, `mcp`, `dry-run` and `run`. Running it with no command
prints the same list with a line each.

Everything the tray decides, the CLI decides the same way, because both call the same code
in `core/`. That is what makes a machine with no desktop usable: `switchboard lanes` edits
the same pool the Switching list (Accounts tab) edits, and `switchboard watch` runs the same quota watch the
tray runs on its five-minute timer.

`switchboard status` is the whole picture in one screen, and the only way to read the
machine from somewhere else: per tool, the variable and its value, every registered
account, which one new terminals will use, whether it is signed in, and how much of its
allowance is left with the reset times. `switchboard status --json` prints the same thing
for scripts.

`switchboard lanes` is the failover pool: `lanes` lists it in the order as set (and says
when "Switch automatically" ranks each tool's accounts by reset instead), `lanes add
<accountId> [--metered] [--budget <amount>]` appends one, `lanes order <id>...` reorders
it, `lanes remove <id>` takes one out, and `lanes budget <id> <amount|none>` sets or
clears what a metered lane may spend. A metered lane
with no budget is deliberately unselectable rather than unlimited, and the listing says so
rather than leaving it to be discovered by a run that skips it.

`switchboard lane-token <laneId>` mints a token a Claude lane can hand to automation, so
fleets authenticate with the token instead of opening the account folder's credential
file. Run through the installed app (`switchboard.cmd`), the command has no terminal for
its input, so it mints nothing and names the route that works: the **Approve** button
(**Approve again** once a token has run out) on that account's line in Health, Checks, on
its row on Accounts, Switching list, or in step 2 of the setup box on Other places, which opens a window that can take the paste. The window calls a lane token an approval (setup
token). Run from a
checkout with plain `node`, minting runs `claude setup-token` interactively in your
terminal, inside the lane's own account folder with any inherited token stripped, so it
can never bind the wrong account. Claude's own tool prints the minted token on screen,
exactly as it does when run by hand; copy it and paste it at the prompt Switchboard shows
next. The token
is validated by a small real Claude run using it before it is stored, and a refused one
is not stored at all; a check that cannot reach the vendor stores the token anyway and
says it is unverified, so you can confirm it later with `--check`. It is kept in
`%APPDATA%\Switchboard\settings.json`, encrypted with a key derived from your Windows user
name, computer name and home folder. That keeps it unreadable in a copy of the file taken
to another machine or account, but not from a program running as you on this one, so
still treat that file as a secret. A token that cannot be decrypted (the computer was
renamed, say) is never handed out; Health says so and asks for it to be approved again.
The minting login's identity is stamped into the stored entry,
so a lane folder later signed in to a different account stops receiving the token (and
Health says why) instead of quietly billing the account the token was minted for; a
folder with no readable sign-in identity refuses to mint until it is signed in.
`lane-token <laneId> --check` asks the vendor whether the
stored token is still honoured, and `lane-token <laneId> --remove` deletes it.
`lane-token --missing` runs the mint for every Claude lane that holds no live token, one
lane after another, so a machine with several lanes is done in one sitting. The token
never appears in `lanes --json`, the tray, a config export, or anything Switchboard
itself prints; the one place it is ever visible is the mint step above, where the
vendor's own tool shows it to you once. What does appear is one word per lane:
`lanes --json` carries it as `setupToken` (`live`, `dead`, `unreadable` or `none`) and
`status --json` as the `laneTokens` map, and Health lists a Claude lane with no token at
all, as a warning while lending is on (the lease broker can only lend a lane that holds one)
and as information while it is off, so putting accounts on the switching list for switching
alone raises no alarm. `switchboard doctor` exits the same way either way. Terminals on
this machine never notice a missing token (they use the folder sign-in); a caller inside
WSL or on another machine gets nothing from that lane.
`switchboard dry-run --json --with-token` adds the token to the JSON for the calling
process only, and only when the caller passes the flag; a token the vendor has revoked
is marked dead, stops being emitted, and shows up as a Health warning saying to approve it
again (Approve again), while the lane itself keeps running on its folder sign-in. Uninstalling
Switchboard leaves `settings.json` behind in `%APPDATA%\Switchboard`, so remove lane
tokens first if the machine is being retired.

`switchboard gateway provision-client [--label <text>] [--replace-symlink] [--yes] [--json]`
does in one command what the Other places tab does in clicks. It turns the lease broker on (a
gateway configured before keeps its scope and port exactly as they were, in either
direction; one never configured gets `localhost-wsl`), reuses the stored client key or
creates one, and gives that key the gateway's scope, because a key is checked against its
own scope and a `localhost-wsl` key on a `lan` gateway refuses every caller on the LAN.
Then it writes the key file on Windows (`~/.config/switchboard/client-key`) and in every
WSL distro except Docker's, copies `bin/switchboard-lease` to
`~/.local/bin/switchboard-lease` in each, and prints one line per distro, never the key
itself. A wrapper that is a symlink (a developer's link into a checkout) is kept and
named; `--replace-symlink` replaces it with a copy. It then asks two things a script may
not decide alone, unless `--json`: to start Switchboard with Windows when it does not
(the broker lives in the tray, so without that every caller loses its lanes after a
restart), and to add a lane for each Claude account that has none; `--yes` answers yes to
both. It ends with the lanes that hold no setup token, which `lane-token --missing` mints.
The tray watches `settings.json`, so `gateway enable`, `disable`, `scope`, `port` and
`provision-client` take effect within a second while it runs; and at every start the tray
refreshes the wrapper in each distro when the file differs from this version's, leaving
symlinks alone. A key made on the Other places tab is put in place the same way, through the
same code, whatever its scope, `lan` and `localhost` included; WSL may be refused with a
`localhost` key (in WSL's usual setup it is; WSL 1 and mirrored networking come from this
computer's own address), and the window says so when one is made. Each of these puts, and
`t3 setup` when it writes a WSL distro's key file, also saves in `settings.json` which stored
key went into WSL (its id, never the key) and which distros took it, replacing the one
before; step 5 for WSL on the Other places tab reads that record.

`switchboard t3 setup [local|wsl:<distro>|ssh:<host> ...]` (or the Connect T3 Code card on
the Other places tab) points T3 Code on a WSL distro or another machine at the Claude accounts
the broker lends, so T3 there needs no Claude sign-in. It installs the key and wrapper as
above, writes one small wrapper per Claude account, and adds one T3 provider per account,
an "any account" provider, and Switchboard as a usage source to T3's settings on that machine.
It keeps entries made there by hand (and the conversations on them), removes nothing,
backs T3's settings up first, and ends by sending each account one short message from that
machine to prove it works. It adds the same Codex and Antigravity entries the main machine
has, and on WSL or another machine lends those sign-ins too, by copying them, because neither
OpenAI nor Google offers a token like Claude's setup token:

- Codex: each account's sign-in here is copied into that account's folder there, with its
  renewal key replaced by a placeholder. A Codex renewal key works once, so two machines
  renewing the same sign-in sign each other out; with the placeholder only this computer ever
  renews. Switchboard renews here when the access key has under three days left (Codex
  itself waits until the last five minutes) and sends each machine the new copy, every two
  hours while the tray runs, or now with `switchboard t3 lend-codex` (a machine run without
  the tray schedules that command instead); Codex there reads the new file without a
  restart. A copy goes only where there is no sign-in or a lent one, never over a sign-in
  made there by hand (it may be a colleague's: on a ChatGPT Team plan the whole workspace
  shares one account id), which keeps working on its own; to use the lent copy there
  instead, sign Codex out there and run the setup again. A Codex sign-in ends 30 days after
  it was made, so lending turns one sign-in per machine a month into one here. When OpenAI
  refuses a renewal here, or the renewed sign-in cannot be saved, Health and `t3 status` say
  what to do on this computer, before the copies run out. The tray also shows a desktop notice
  three days before a Codex sign-in here ends, and again if it runs out or OpenAI refuses to
  renew it, each once per sign-in, with the command that signs it in again; `t3 status` prints
  the same lines. Signing in again is all it takes: the next two-hourly round sends the new
  sign-in to the other machines.
- Antigravity: this computer's T3 sign-in (its `antigravity-oauth-token` file) is copied into
  each enabled Antigravity entry there that has none. Google keeps the same renewal key when
  it is used, so each machine renews its copy for itself. The sign-in carries the whole
  Google account's access (Google Cloud included), as a sign-in made on that machine would.
- MCP forwarder: `switchboard t3 setup` on `local`, `wsl:<distro>`, and `ssh:<host>` also
  installs `switchboard-mcp.mjs` beside `switchboard-lease` and registers the `switchboard`
  stdio MCP entry across every registered Claude account home, every Codex account home
  (`CODEX_HOME`, `~/.codex`, and `~/.codex-t3/*`), Antigravity (`~/.gemini/config/mcp_config.json`,
  backing up and repairing a 0-byte empty file automatically, plus
  `~/.t3/userdata/providers/antigravity/*/config/mcp_config.json`), and Junie / VS Code
  where installed.

What could not be lent is listed as a sign-in still missing on that machine;
`switchboard t3 sign-in <target>` runs Codex's one-time device-code sign-in there, and
Antigravity's is done in T3 itself (after installing Node.js on that machine, which T3 needs
for Antigravity and which the advice then says first). On WSL it also adds a small
`~/.local/bin/xdg-open` that opens links in the Windows browser, because T3's Antigravity
program opens its Google sign-in page with that command and WSL has none. Health warns when an environment's setup failed,
its wrapper is older than this Switchboard, or (on this machine) T3 would start something
other than the wrapper. The full behaviour is in `docs/references/cli-commands.md`.

### Remote Ollama through Pi

1. Run `switchboard t3 ollama http://model-host:11434` with your trusted server address.
2. Run `switchboard t3 setup --all --ollama-only` for remembered environments, or name
   targets such as `switchboard t3 setup local wsl:Ubuntu ssh:worker --ollama-only`.
3. In a new T3 chat, choose Ollama VM and select Qwen2.5-Coder 7B or 14B.
4. Run `switchboard t3 ollama` to see which profiles are installed and warm.

The server needs the exact profiles `qwen2.5-coder:7b-t3` and `qwen2.5-coder:14b-t3`.
Each uses 24,576 tokens of context and 2,048 output tokens. Pi defaults internally to
14B. T3 hides the generic default. Setup checks each target, installs private Pi 1.10.0
with npm under `~/.local/share/switchboard/pi-ollama`, and backs up T3 settings before
changing them. Use Node 22.23 or later and an existing T3 settings file. The server sees
prompts and tool results. Use a trusted network for HTTP.

T3 Code shows an Update button for a tool it knows how to update, and the Pi behind Ollama
VM is not one to update from there: setup installs one version and checks for it. Two things
keep that button from replacing it. On Windows the file T3 Code starts is a `pi.cmd` in a
folder of its own, `~/.local/share/switchboard/pi-ollama/t3`. T3 Code there takes the folder
a tool's program is in for an npm install whenever the npm package lies beside the program
(read from T3 Code 0.1.16), and its button then runs `npm install -g --prefix <that folder>`.
Run on the Pi folder itself, that replaced the Pi setup had installed and wrote npm's own
`pi.cmd` over the start file, after which Ollama VM started a Pi that no longer read the
model list Switchboard wrote. And the launcher answers Pi's `update` command itself, with a
line saying that nothing was changed: that command is what T3 Code runs when it finds no
package manager to ask, on Windows and elsewhere. Earlier versions kept the Windows start
file in the Pi folder. Adding the models again moves it (which needs the Ollama server to
answer, as every add does); the old file is left where it is, because a Pi that T3 Code
started through it may still be running. Until then the This computer row on Tools, Local
models says so and is ticked for Add; nothing else reports it. If that button was already
pressed there, the add stops and says so: it names the folder whose `node_modules` to delete
before adding again, and does not delete it itself, because a Pi may be running from it.

Once configured, normal T3 setup from the Other places tab or CLI also distributes Pi.
Use `--ollama-only` to leave account lending alone. Repeat setup after changing the address;
until then a chosen fallback cannot run on this computer, and `switchboard t3 ollama <url>`
says so when it saves the new address.
For explicit runs and optional fallback see the [CLI guide](docs/references/cli-commands.md).

The window does the same on Tools, Local models. Its Ollama server row shows the saved
address and checks it when the page opens, when you press Check, and when the window is
shown again with the page open (never on a timer, and for up to 6 seconds per request);
Change address and Check and save keep the command line's rule that an address is saved
only once both models are on that server. A check that fails says why: nothing answered,
it answered by sending Switchboard to another address, https was typed for a server that
answers in plain http, its certificate was not accepted, it did not answer in time, or it
answered with an error or not as Ollama does. Each model reads Loaded and ready (the server
has it in memory, what `t3 ollama` calls warm), On the server, not loaded (`available`), On
the server with its loaded state not known (`warm state unknown`), Not on the server, or
Not known with the age of the check when the server cannot be reached; a reading older than
a minute says when it was taken. A page left on screen draws itself again once a minute from
what it already knows, so every age stays true, and the keyboard stays on the control it was
on; that asks the server nothing. If the address
cannot be saved because Switchboard's own settings file cannot be written, Check and save
says that, with the reason. Use in T3 Code lists the T3 Code environments set up
before, every environment Switchboard has given the models to (also with `switchboard t3
setup <target> --ollama-only`), this computer and each WSL distro found, each with what
Switchboard last did there ("Both models added 2 hours ago.", or why the last try did not
finish). Where Switchboard has no record of its own (0.36.11 kept none), it says that
whether the models are there is not known, and does not tick it. This computer is read
directly as well, from the two things an add here leaves: Pi's model list and T3 Code's own
settings. Its row says both models are here only when Pi has them for the saved address and
T3 Code here lists Ollama VM. When only Pi has them (the add writes Pi's model list first, so
an add that stopped before its last step, or a T3 Code set up again since, leaves that), the
row says exactly that and is ticked for Add. When T3 Code here still starts Pi from inside
the Pi folder on Windows, where its own Update button would replace Pi (see above), the row
says that and is ticked for Add, which moves the start file. The fallback below runs Pi
alone, so it reads
Pi's model list alone, the same reading as the row. When the last add here did not finish,
the row says so with the reason. A row whose last try did not finish, of any kind, is
marked "Last add did not finish" in amber, which the status sentence counts, and is
never ticked for you and never makes Add the models to T3 Code the filled button: tick it to
try again, or press Clear, which drops only Switchboard's record of that try. The box
labelled Another computer (ssh host or alias) takes a computer that already runs T3 Code by its ssh host (`worker01` or
`ssh:worker01`), and gives it only the models, leaving account lending alone. A computer
listed only because of Switchboard's record (typed there, or given the models from the
command line) has Remove, which drops only that record. Remove and Clear read the settings
again when pressed, change nothing on the computer, and never touch a T3 Code environment set
up on Other places or its account lending, so a computer set up there since the page was
drawn stays on the list. Add the models to T3 Code runs `switchboard t3 setup <targets>
--ollama-only` on the ticked ones, this computer's in a Node of its own so the window and
the tray keep answering.

When no account can take a job chooses the model `switchboard run` uses when no account
lane can start a job: Off (the default), Qwen2.5-Coder 14B or Qwen2.5-Coder 7B, the same
setting as `switchboard t3 ollama fallback`. It runs Pi on this computer against your
server, so a model can be chosen only once this computer has the models for the saved
address (`switchboard t3 setup local --ollama-only`, which needs T3 Code on this computer);
until then the page says so. Only a run that is nothing but one quoted prompt of several
words moves (`switchboard run -- "explain this project"`); every other run, such as one
with a tool's own command or flags, stops as before. With it on, the Switching list's
"switchboard run:" line says so too. A chosen model that can no longer run here (the address
changed, or this computer's Pi is gone) is said as that everywhere: the page ("is chosen,
but cannot run on this computer now", marked "Cannot run here now" in amber and counted by
the status sentence; saving a new address that leaves it so says it in a message under the
tabs that stays until Dismiss), the Switching list, `switchboard t3 ollama fallback`
and `dry-run`, and `switchboard run` then stops with the same reason instead of starting
Pi.

### Local T3 on Windows

The target `local` is T3 Code on this Windows machine itself, which gets the same entries.
T3 on Windows cannot start a script file as Claude, but it does start the folder layout an
npm install of Claude leaves, so each account gets a folder of that shape under
`~/.local/share/switchboard/t3`, and the program in it borrows the account through
`bin/switchboard-lease.mjs`, a Node.js copy of the lease wrapper. It needs Node.js on PATH
(T3 runs the entries with it). New entries use `~/.claude` as their config folder, so their
conversations stay in one place whichever account Switchboard last picked. The entries T3
already had for this machine's own sign-ins are left as they are.

The `.cmd` in each folder is written line for line as npm writes its own, because T3 Code
0.1.17 and later find the `cli.js` only by reading that line. The `.cmd` that versions up to
0.37.9 wrote cannot be read that way, so T3 tried to start the `.cmd` itself and every
Switchboard entry failed to start a conversation, with "Needs attention" on T3's providers
page. Every setup, and the tray at start while the gateway is on, writes an older `.cmd` again.

Each of those folders holds exactly two files, the `.cmd` and the `cli.js`, and Switchboard
keeps it that way, because T3 decides from the folder's contents what to start and what to
offer. T3 looks for a real Claude (`node_modules/@anthropic-ai/claude-code/bin/claude.exe`)
before the `cli.js`, so one installed there is started in the wrapper's place: the entry
then runs on the sign-in in `~/.claude` whatever account it is named for, nothing is
borrowed, and T3 still shows the entry as healthy. And a `package.json` beside the `cli.js`
makes T3 take the folder for an npm install of Claude and offer to update it, which installs
exactly such a copy. Versions up to 0.36.6 wrote that `package.json`; it is no longer
written, and an old one is removed. Every setup, and the tray at start while the gateway is
on, moves anything else found in those folders to `~/.local/share/switchboard/t3-set-aside`
(moved, not deleted: it may be a program that is running, and it is yours to delete). When a
real Claude was moved out, restart T3 Code: it keeps looking for the copy it found when it
started, so those entries do not start until then. `switchboard t3 status`, the Other places tab
and Health say so when T3 would start something other than the wrapper, and for a day after
such a copy was moved out they carry the advice to restart T3 Code. The setup's proof fails
for an entry T3 would not run the wrapper for.

When a run on a lent account comes back refused for a limit, the lease wrapper reports it
with the reset time the vendor stated, and the broker lends that lane to nobody until then,
so the next caller is not sent into the same refusal. That is a lane cooling down. The hold
ends early when a usage reading taken after the report shows every meter that resets at
that time back under 97%, which is what a limit the vendor has lifted looks like; a vendor
can hand an account its week back days before the reset. A point or two under the limit
does not count, because the usage sources read that far apart for one account. Anything
short of that leaves the hold where it is: a reading from before the refusal, one that
cannot be read or does not say when it was taken, one in which a meter resetting then is
still full (a per-model meter counts here, because it can be what refused the run), or one
with no meter resetting then at all. The five-minute hold placed for anything else (a
refused sign-in, a pay-per-use request the vendor turned away, a limit reported with no
reset time) never ends early. A hold used to run to the reset time whatever the readings
said, so an account whose limit had been lifted stayed out of reach until then while its
reading showed it unused. While a lane is held, T3 Code marks that account's provider as
needing attention, because its account check cannot borrow the account; the wrapper's own
message names the reason and the reset time.

`switchboard watch` is the quota watch without the tray. `--once` takes a single pass, for
Task Scheduler or cron; without it, it stays running and takes a pass every five minutes,
or every `--interval <minutes>` if you would rather set the gap yourself. `--mode notify`
reports what "Tell me" would suggest (lane order, with the last-day exception below) and
`--mode auto` switches the machine default as "Switch automatically" does (soonest weekly
reset first), so the two can pick different accounts. Either overrides the
stored setting for that one command without writing it back, and `--json` prints each pass
as one line of JSON. Readings come through the same shared cache the tray fills, so running
both costs no extra requests for quota readings. Stored lane tokens are validated on the
same schedule, throttled to about one small Claude run per token per hour, and the tray
checks them on every pass even with the quota watch off, so a revoked token is noticed
within the hour rather than at the next failed run. An explicit `--check` is never
throttled and always asks the vendor immediately.

The watch moves the default before an account is completely out, not after. Two windows
decide it: the five-hour limit and the weekly one. Where an account has a five
hour window, that is the one that stops work first in practice, because it is the smallest
and fills fastest, and it can sit at ninety odd percent while the weekly figure still looks
comfortable. So an account gives the machine default up as soon as either window passes
its mark (90 percent of the five hour window, 95 percent of the weekly one) and somewhere
better exists. An account with no five hour window (Ultra) is judged on the weekly one
alone.

Winning the default back is a stricter test than giving it up, deliberately. An account
that has been passed over takes the default back only once it has dropped clear to under
87 percent and 92 percent, and a reading anywhere in the gap between the two sets of marks
leaves the default exactly where it already is. Without that gap a single mark answered in
both directions, and the two usage sources do not always agree to the point: the live usage
endpoint and the Claude Desktop fallback can read a couple of percent apart for the same
account. A reading hovering around 90 percent then moved the default pass after pass, worst
of all on a switching list (`switchboard lanes`), where the order pulls the default back to
the first row the moment that account looks roomy again, so it left and returned all day long. Three points is wider
than the two sources disagree by and small enough that an account which has genuinely
recovered is preferred again well inside one window.

The order decides which account is preferred; usage only decides which accounts are in the
running. One run is judged differently: a lane at 95 percent still works, so
`switchboard run` will happily use it and fall over to the next lane if it does hit the
wall. Pointing every terminal on the machine at an account with minutes left is the thing
these limits prevent.

On "Switch automatically", for a tool with lanes, the order is soonest weekly reset first.
A weekly window is use-it-or-lose-it: whatever is unspent when the week turns over is
forfeited, so the account that turns over first is spent first, and the least is lost
across all of them. Accounts of the same tool are ranked by when their week resets, however
far off that is, and the lane order only settles accounts that reset at the same time. Each
tool keeps the places its lanes were given, so the lane order still decides which tool a
run tries first, and a metered lane never moves, because pay-per-use quota does not expire.
Only an account that can take work right now is ranked: one that is signed out, whose
sign-in cannot be read, whose lane is cooling down, that has hit a limit, or whose usage
cannot be read follows the ones that can run, in the order as set. Ranked on its reading
alone, a signed-out account (which can still have a reading) took its tool's first place,
was skipped there, and the work went to whatever came next, a metered lane included. For
the machine default the bar is higher: only an account with room to take the default is
ranked, so the places ahead of a metered lane go to accounts that could actually take it.

An account whose week is at 95 percent or more goes after every account of its tool that is
under 95 percent, even one whose week resets later, and each group keeps soonest reset first.
So a run, `dry-run` and a lease from the broker take an account at 95 percent or more only
when no account of that tool under 95 percent can run, and then still up to the limit itself.
Before this, an account at 96 and then 98 percent was lent to long sessions only because its
week reset soonest, while another account was at 3 percent, and both sessions hit the weekly
limit part way through. Only the weekly window counts here, and exactly 95 counts as past it.
A week that has turned over since the reading, or whose percentage cannot be read, is not
held back by this.

A week that has not started yet (nothing used, so the vendor states no reset) or that has
turned over since the reading was taken counts as a whole week from its next reset, the
latest of all, so the account whose week was just used up hands over to the next soonest
straight away. A week under way whose reading states no reset goes after those whose
reading does, and before any week that has only begun, since it must end within seven
days. A reset once read is carried over to later fallback readings until it passes, so a
reading does not normally lose its reset; the case this covers is an account whose live
usage call has kept failing since its week turned over. Resets are compared to the minute,
because the vendor states them to the millisecond and two readings of the same reset
differ in the last digits; compared exactly, two accounts whose weeks end together would
trade the default every few minutes.

The tray and the Accounts page list each tool's accounts in the order the default is
picked in: those with room first, soonest reset first, then any account too close to a
limit to take the default, which the tray marks "nearly at limit". A pay-per-use (metered) lane
keeps its place in the lane order, so when every subscription is too full and the default
moves onto one, it is listed below the accounts marked "nearly at limit", and the Accounts page
says the switching list picked it. Otherwise the account shown in use is
normally the first in the list; it can sit lower while a switch waits out the ten-minute
cooldown, and a default whose own usage or sign-in merely failed to read is left where it
is rather than moved on the absence of a reading, as on "Tell me". A
run uses the same ranking, but counts any account that can run at all, since a run that
hits the wall simply moves on to the next lane. `run` and `dry-run` rank on the last reading
the shared cache holds for each account, at any age, because a reset time stays true until
it passes, and read in full only the lanes they actually reach, so an account whose usage
call is failing is not asked on every run just to be ranked last. When a full reading shows
that an account ranked first cannot run after all, the rest of its tool is ranked again
before the run moves on, so the work does not slip past an account of the same tool that
has room. Because both commands rank on whatever the cache holds at the moment, `dry-run`
names the lane `run` would take with the same arguments and the same readings. When no
account lane can start the run and the saved Ollama fallback would take it (`switchboard t3
ollama fallback`, in [Remote Ollama through Pi](#remote-ollama-through-pi)), `dry-run` still
answers that no lane is available, with exit 1, and names the fallback beside it (a
`fallback` field in `--json`); when that model cannot run on this computer now, it says so
with the reason (and `--json` adds `fallbackCannotRun`), the line `run` then stops with. They go by
the stored setting, so on a machine that runs `switchboard watch --mode auto` without
storing it, runs keep the order as set. A tool with only one subscription account has
nothing to rank: it follows its lane order, and the tray and the Accounts page say "set by
the switching list" for it. Gemini CLI and Qwen Code report no usage at all, so runs take their
lanes in the order as set, and the watch has no reading to move their default on, so it
never moves it between subscription accounts. It moves it only onto the first ready
pay-per-use lane, and only when the account in use is signed out or has no subscription
lane of its own. The tray and the Accounts page say "no usage reading" for them. The app does not offer to switch
them by hand on "Switch automatically", so choose "Tell me" or "Do nothing" to change them.

On "Tell me", and on "Switch automatically" for Claude Code with no lanes configured, the
old rule applies: the order is the lane order as set, with one exception. When an
account's weekly window resets within the next day and still has room, the watch moves the
default there for that last day (on "Tell me" it suggests the move instead), and back once
the reset passes and lane order resumes. Soonest turnover wins when several qualify. With
no lanes configured there is no preferred account, so after that last day the default
stays where the move put it. A metered lane never qualifies, and the usual rules still
hold: only a signed-in account with a current reading and room on both windows is trusted
with the default, and a default whose own meter merely failed to read is left where it is
rather than bounced on a blip.

On "Tell me", the tray says each suggestion once instead of on every five-minute pass, and
"no account has room" once for each time it ends. A suggestion is said again only after the
account in use has changed, or after "When an account runs out" is chosen again (in the
window, the tray menu or `switchboard settings watch`). A
switch the watch makes on "Switch automatically" is always reported. `switchboard watch`
prints every pass's decisions to its own output, which is its log, but what it sends to
the notification hooks follows the same once-only rule. What has already been said is kept
in `%APPDATA%\Switchboard\alerts.json`, so this holds across separate `watch --once` runs
too. It keeps two records: what went to the notification hooks, which
the tray and `switchboard watch` share so the hooks hear each thing once when both are
running, and what the tray showed on the desktop, so a terminal watch that told the hooks
first does not stop the desktop notification.

`switchboard notify` manages notification hooks for quota thresholds, lane switches and
exhaustion events. You can configure an incoming webhook URL (such as a Slack or Discord
webhook), a local shell command hook, and threshold percentages per usage window:

- `switchboard notify` shows current notification hooks and threshold settings.
- `switchboard notify --webhook <url|none>` configures or removes the webhook URL.
- `switchboard notify --command <cmd|none>` configures or removes the local command hook.
- `switchboard notify --threshold session=80 --threshold week=85` sets alert thresholds.
  Any window an account reports can be named (for example `week_fable` or `week_opus`);
  only `session` and `week` have a threshold by default.
- `switchboard notify --test` dispatches a test alert through configured hooks.
- `switchboard notify --json` outputs configuration and status in JSON.

Notifications are evaluated automatically during background quota passes (in both
`switchboard watch` and the tray's five-minute pass, whatever the watch is set to). When
an account crosses a threshold (default: 80% of the five-hour limit, 85% of the
weekly one), Switchboard sends one alert for that reset period, even if a later reading
dips under the mark and back. A reading whose window has already reset raises none. The
tray also shows it as a desktop notification, with or without hooks. Account switches and "no account has room" go to the hooks too; suggestions
made on "Tell me" do not. Payloads include standard `text` (Slack) and `content`
(Discord) fields, whose sentence names the tool and the limit in words ("Work (Claude Code)
reached 82% of its five-hour limit"), along with structured JSON, where the tool keeps its id
(`"provider": "claude"`), delivered to command hooks via stdin and the
`SWITCHBOARD_EVENT` environment variable. The same settings can also be configured in the
desktop app: Send to Slack and Run a command on Settings, Alerts, and the `session` and
`week` levels on Settings, General ("Warn me at ...").

`switchboard run` is the execution broker. It walks the lanes in order (soonest weekly reset
first within each tool on "Switch automatically", as described above), takes the first
healthy one, and launches the vendor's own CLI with an environment scoped to that
lane's account. The tool's folder variable is set to that account's folder, and every
variable that would sign the tool in some other way, or send its requests and its bill
elsewhere, is removed: `ANTHROPIC_API_KEY` and Claude's token variables, `OPENAI_API_KEY`
and `CODEX_API_KEY`, `GEMINI_API_KEY` and `GOOGLE_API_KEY`, `GH_TOKEN` for Copilot, and
the like. An account signs in one way only, through its own folder, set up from
Switchboard with the vendor's own sign-in (Codex, for one, takes an API key there). The
same goes for a sign-in, a sign-out and a terminal opened on an account, and for whatever
the agent itself runs during the session. Health mentions any of these variables it finds
set for a tool you use here. It does not offer to remove them, because other programs
(`gh`, git and so on) may rely on the same ones. Switchboard's own
flags can go anywhere on the line; everything after a `--` goes to the tool untouched.

Your arguments are passed through as you wrote them, with one addition: on a Claude lane
it puts `--session-id` in front of them, so that if the run has to move accounts later it
knows which conversation to take with it. If your own command line already names the
session, with `--resume <id>` or a `--session-id` of your own, it adds nothing and uses
your name instead (either spelling, `--resume <id>` or `--resume=<id>`), so your session
moves between accounts just the same. `--continue`
and `--fork-session` name no session Switchboard can find, so a run using them is not
carried. `--provider` and `--account` narrow the pool, `--no-fallback` keeps it to one
lane, and `--quiet` moves Switchboard's own lines to standard error so a caller can parse
the tool's output. `--spec <file>` supplies a command line per tool instead, for a caller
that cannot know in advance which tool it will get; the session name is added to its
Claude command line in the same way.

Lanes can sit in any order, whatever each caller supports. A caller that can only drive
some tools says which, and lanes for the rest are left out before anything is chosen, for
the first pick and for every fallback after it. A spec says so by itself: the tools it
holds a command line for are the tools the run may use. `--harnesses claude,codex` says
the same thing without a spec, which is what `dry-run` needs, since a caller usually asks
which lane it will get before it has written one. `dry-run` reads `--spec` too, only for
the tools it covers, so its answer is always the lane `run` would take with the same
arguments and the same readings (or, when no account lane can, the saved Ollama fallback
`run` would turn to; an explicit `--fallback-lane` is not part of the answer). A narrowed `dry-run --json` answer carries a `harnesses` field listing the
tools it was narrowed to, because a version from before this existed ignores the flag
and answers for every lane: a caller that named its tools and does not get them back
knows the order still matters on that machine. A run says once which lanes it left out and
why, so a lane that never gets work from that caller does not look broken. Because a lane
the caller cannot drive is left out before anything is chosen, the order never has to be
arranged around a particular caller.

Choosing a lane reads each account only when its lane comes up, and stops at the first lane
with room, for `dry-run`, for the first pick of a run and for every fallback. A lane further
down cannot change that answer, and reading it can be slow: a usage reading older than five
minutes means asking the vendor, and Antigravity's means starting its CLI twice. Reading
every lane first would make an answer about the top lane wait many seconds on a lane it
was never going to pick, long enough for an automated caller with a deadline to give up.
Every account is still read when no lane has room, because the last resort, a lane whose
usage could not be read, is only chosen once all of them have been seen. On "Switch
automatically" a tool's accounts are ranked the first time the walk reaches one of its
lanes, from the last reading the shared cache holds for each (the reset time is all
ranking needs, and it stays true until it passes), so ranking never asks the vendor and a
tool the walk never reaches is never looked at. Readings come from the shared cache the
tray fills on its five-minute pass, including its Antigravity reading, so a check that
does reach Antigravity normally finds one there instead of starting the CLI itself.

A prompt piped into `switchboard run` reaches every lane the run lands on, not only the
first. An automated caller hands its prompt over on standard input, and the first tool
reads that pipe to its end, so a tool on the next lane that merely inherited it would start
with no question at all. So the input is recorded as it arrives and replayed to a lane the
run falls back to. It is passed on while it is still arriving and never waited for, and
the process is not kept alive by it, so a caller that leaves its pipe open cannot hang a
run. Only a complete prompt is replayed: a caller feeding turns down a pipe it keeps open
would otherwise have every earlier turn run twice, so a lane it falls back to gets what
arrives from then on. Input past 8 MB is still delivered to the lane that is running and
is simply not kept for a second one.

When a lane takes over part-way with a handoff to read, where it is told about the
handoff depends on how the caller gave its command line and its prompt:

- With a spec and a piped prompt, a sentence offering the handoff follows the replayed
  prompt on standard input. The command line is the wrong place: after Claude's
  list-valued flags the sentence is swallowed as one more tool name, and Codex and
  Antigravity reject a stray argument outright. The sentence is worded for a tool that
  also has the request in front of it: the handoff opens with the first thing that
  session was ever asked, which in a conversation several requests long is not what is
  being asked now, so the request is said to be what counts and the handoff is offered as
  the first tool's notes. Only a handoff this run derived is offered this way. It is never
  added to input that is a stream of JSON messages, which a bare sentence would corrupt;
  the run says so, and the lane starts from the request alone.
- With a spec and nothing piped at all, a lane of a different tool gets the pointer added
  to the end of its command line, because there is nowhere else to put it. A lane of the
  same tool does not: it runs the same spec, which already holds the request as an
  argument, and Codex refuses a second one outright. Input that is still arriving or too
  big to keep is not "nothing", so it gets no pointer on the command line either. In both
  cases the run says the handoff went unused.
- Without a spec, the lane taking over is started with just the one sentence pointing at
  the handoff, because your arguments were written for the first tool or already hold a
  prompt. The exception is a command line that resumes a conversation by name on the same
  tool: it is kept as it is, since it holds the request being asked now, and the handoff
  would only offer that conversation's first request.

A person at a keyboard is unaffected by the piping: their tool keeps the real terminal,
and none of it applies unless both the input and the output are something other than a
terminal.

A fallback that changes tool is always announced, as
`[switchboard] Cross-provider failover: claude to codex (lane <id>).`, because the new
tool does not hold the conversation the old one had and a caller that handed over one
process has no other way to find out. It is also said when only the vendor behind a lane
changes. Automated callers match on that line; under `--quiet` it is on standard error
with Switchboard's other lines.

A run that ends on a provider limit, a provider server error, or a sign-in the vendor
refused, drops that lane and starts again in the next healthy one. An ordinary non-zero
exit is still reported and left alone, because guessing would move work to another account
on any old failure.

The three are read apart, because they do not mean the same thing. A limit means the
account is real and merely spent, and a server error (a 500, 502, 503, 504 or 529 reply,
or the vendor saying it is overloaded) means the vendor failed part-way: either way the
work started, and between two lanes of the same tool it is carried across so the next
account picks it up mid-task. A refused sign-in means the run never began, so there is no
new work to carry or hand off: the next lane is given whatever the refused one was given
(a conversation carried into it, or the handoff it was pointed at), and when the next lane
is back on the tool whose work it is, the conversation itself is carried from the last
lane that ran. A handoff you wrote yourself is only ever given to a different tool, so it
is not passed back to the tool whose work it is. Otherwise the command simply starts there
as if it were the first. When a handoff is written after a lane that itself started from
one, the new handoff keeps the original objective and adds that lane's work to what was
already recorded. A refused sign-in and a server error are both said out loud with
the account named. That matters most for the sign-in: a spent lane returns by itself when
its window resets and a broken one does not, so without that line every later run would
quietly start one lane lower and nobody would know a lane had gone.

All three readings are deliberately narrow, and they are taken from the tool's own output.
A refused sign-in is recognized from specific phrases, never from a lone word like
unauthorized, because a run's output includes what the agent itself printed and an agent
discussing an unauthorized request in somebody else's code must not be mistaken for a lane
that cannot log in. Output is only ever classified after a non-zero exit, which keeps the
cost of a wrong reading to a run that had already failed. They are checked in order:
limit, then refused sign-in, then server error. Where a limit and a sign-in failure both
appear, it is read as a limit: an exhausted account is not a broken one, and sending
somebody to repair a sign-in that was never at fault is the worse mistake.

Classification reads the tool's standard output as well as its standard error, because
that is where a harness actually reports both of these. It is captured only when
Switchboard's own output is not a terminal, so an interactive run at a keyboard is
reported rather than classified, on the same reasoning as a limit notice: a person is
already reading it.

Between two Claude accounts the retry is a real continuation. Claude Code keeps each
session as a file under the account folder it ran in, and that file is portable, so
Switchboard copies the session into the incoming account and resumes it there. The new
account sees everything the spent one had established and picks the work up mid-task.
This works whoever named the session, Switchboard or your own command line. The spent
account keeps its own copy. A copy the incoming account already holds is never
overwritten, with one exception that loses nothing: an older copy of the very same
conversation (identical as far as it goes, just shorter), which is brought up to date. An
identical copy is simply resumed.
Switchboard reads none of it: this is a file copy, not a summary, and nothing is sent
anywhere.

The same happens before any Claude lane resumes a conversation by name
(`--resume <id>`), not only on a failover. A caller that keeps one conversation going over
many requests, such as a chat bot answering a thread, can land on a different account each
time, and the conversation lives in whichever account it last ran in. So Switchboard looks
for that session in every registered Claude account folder and, when another account has
gone further with it, brings that copy over first and says so. A copy that differs from
the others is a conversation of its own and is left alone.

Every part of that is allowed to fail without ending the run. A spent lane that left no
session, a destination holding a different conversation under the same name, an
unreadable folder: each falls back to starting the tool from your command line as given,
and the run says which happened. That is a fresh start, unless your own command line
resumes a session by name, in which case it resumes whatever that account holds under it. Carrying only works between Claude accounts, because Codex files its sessions
differently and that has not been proven the same way.

Every other hop gets a written handoff instead, because a session file means nothing to
another vendor and Codex sessions have not been shown to move between accounts at all.
The spent session already wrote the handoff without being asked: an agent narrates its
work as it goes, so the text of its turns holds the objective it was set, what it got done
and the decisions it took along the way. Switchboard lifts exactly that out of the
transcript and writes it as a handoff document under `%APPDATA%\Switchboard\handoffs`,
under a name derived from the working directory, then tells the next tool to read that
file and continue from its next actions. No summarising model is involved, so nothing here
can invent a decision that was never made, and it costs nothing.

Claude and Codex are both readable this way, so either can hand over to the other or to a
second account of its own. The two are found differently. Switchboard names a Claude
session itself, so it knows the exact file, and where a caller built its own command line
and named the session there (`--session-id` or `--resume` with an id), the name is read
from that command line. Codex has no such flag, so its session is recognised afterwards by
the working directory it recorded and by having been written during this run; a session
left over from earlier work in the same directory is ignored rather than handed over as
though it were current.

A handoff you wrote yourself is used exactly as it is and never overwritten, on the
grounds that it may be better than anything derivable and is not Switchboard's to replace.
One that Switchboard derived is a different thing, and it says so just under its title,
with the run it belongs to. It describes that run and nothing else, so it is removed when
the run ends, and one found from an earlier run (a run that was killed before it could
tidy up) is replaced or removed rather than followed, so an unrelated later run is never
pointed at it. A same-tool hop only ever uses a handoff its own run derived, and so does a
caller with a spec that piped its prompt; a hop to another tool otherwise points at a
handoff you wrote yourself too. Where there is nothing to write from, because the spent
lane was not a Claude or Codex session or died before saying anything, it says a handoff
is missing rather than inventing one.

Moving work to a different tool asks first, unless you passed `--yes`, whether or not
there is a handoff, as soon as any lane has actually run, including when the hop passes a
lane whose sign-in was refused on the way. It can only ask a person: with no terminal on
standard input there is nobody to answer, so without `--yes` the run is not moved to
another tool, says that `--yes` is needed, and ends with a failing exit. A hop between two
lanes of the same tool goes ahead without asking, and so does a hop after the first lane's
sign-in was refused, because nothing had started yet.

Two limits are worth stating plainly. Only Claude and Codex sessions can be read, so a hop
away from any other tool (Gemini, Qwen, Antigravity and the rest) still starts fresh;
adding one is a table entry in `core/transcripts.js` and a session layout somebody has
actually checked. And the document is capped at 4 KB. A long run is recorded from its most
recent work backwards, and a long first request keeps its opening, each trimmed until the
document fits, and the run says when it had to do that. The document also gets the
redaction of common API-key shapes.

A run never uses a stored lane token; the launched tool authenticates with the account
folder's own sign-in. `switchboard dry-run` answers which lane would be picked without
launching anything.
