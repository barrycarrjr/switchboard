# CLI Command Reference

*(Stub: `status`, `accounts`, `add`, `remove`, `use`, `detect`, `providers`, `doctor`,
`quota`, `dry-run` and `run` are still to be written up here. Run `switchboard` with no
arguments for their flags in the meantime.)*

Everything below works with no desktop session and no Electron: `bin/cli.js` imports only
`core/`, and reads and writes the same files the tray app does.

## `switchboard color`

The color an account is shown in, in the window and the tray.

```
switchboard color <id> <hex|none>
switchboard color --from-t3
```

- A color is a hex value, `2563eb` or `abc`, stored as `#` plus six lowercase digits.
  Leave the `#` off when typing it: PowerShell and bash both read `#` after a space as the
  start of a comment, so the color never reaches Switchboard. A quoted `'#2563eb'` works
  too. Anything else is refused and nothing changes. `none` clears it.
- `--from-t3` reads T3 Code's `~/.t3/userdata/settings.json` and gives each registered
  account the accent color of the T3 Claude or Codex instance on the same config folder.
  It prints each account it set. A T3 instance with no folder set is skipped.
- `switchboard accounts` prints an account's color at the end of its line.

## `switchboard lanes`

The failover pool `switchboard run` chooses from, in the order as set. The first healthy lane
gets the work. With the watch set to "Switch automatically", the subscription accounts of a
tool whose usage Switchboard reads (Claude Code, Codex) are taken soonest weekly reset first
instead. The order as set decides everything else: which tool
comes first, where a metered lane sits, accounts that reset at the same time, and accounts that
cannot be ranked. `lanes` says so when that applies.

```
switchboard lanes [--json]
switchboard lanes add <accountId> [--metered] [--budget <n>]
switchboard lanes remove <laneId>
switchboard lanes order <laneId>...
switchboard lanes budget <laneId> <amount|none>
```

- `add` appends at the lowest priority. On "Switch automatically" that position only settles
  ties for a Claude Code or Codex subscription lane: those are taken soonest weekly reset
  first, so a new one whose week resets soonest is used first. Account ids come from `switchboard accounts`. The
  harness and the vendor behind it are derived from the account, not supplied: a lane on a
  Claude account is `claude / anthropic`, and `--provider` accepts either name.
- A second lane naming the same account on the same billing is refused. Selection walks the
  pool in order, so the first one would answer every time and the second could never be
  reached.
- `order` accepts a partial list; lanes left out keep their relative order at the end. An id
  that names no lane is refused before anything is written, so a typo cannot silently
  reorder nothing.
- `budget` applies to metered lanes. `none` clears it, which blocks the lane: a metered lane
  with no budget is unselectable rather than unlimited.

Exit code 1 on anything refused.

## `switchboard watch`

The quota watch, without the tray. It reads every account a decision could name, then either
reports the switch of the machine default or performs it. Running processes are never
touched, and quota that cannot be read is never acted on.

```
switchboard watch [--once] [--interval <minutes>] [--mode notify|auto] [--json]
```

- `--once` takes one pass and exits, which is the shape Task Scheduler and cron want.
  Without it the command stays running and takes a pass every `--interval` minutes,
  default 5. A pass that fails is reported and the next one still runs.
- `--mode` overrides the stored `quotaWatch` setting for this command only and is never
  written back, so a scheduled task cannot quietly change what the desktop app does. With
  no `--mode` and the setting off, the command explains and exits 1.
- `notify` prints what "Tell me" would suggest, including the `switchboard use` command
  that would do it. It follows the lane order (with the last-day exception), so it can
  name a different account from `auto`, which picks as "Switch automatically" does,
  soonest weekly reset first. `auto` performs the switch, after re-reading the target's sign-in state: the reading
  that chose it can be minutes old, and a sign-out in between would point every new
  terminal at an account that cannot work.
- `--json` prints one object per pass: `{ at, mode, decisions }`.
- Readings go through the shared quota cache, so a watch running every five minutes leaves
  readings behind for `dry-run` rather than competing with it for the same rate limit.

Changing the machine default is a Windows facility (`setx`, user-scope environment). On any
other platform the watch says so and reports rather than pretending to switch; `switchboard
run` still routes by lane, because it scopes the account to the child process instead.

## `switchboard t3`

Points T3 Code environments (a WSL distro, or another machine reached with ssh) at the
Claude accounts the lease broker lends, so T3 there needs no Claude sign-in of its own.

```
switchboard t3 ollama [url] [--json]
switchboard t3 ollama fallback [qwen-7b|qwen-14b|off] [--json]
switchboard t3 setup [local|wsl:<distro>|ssh:<host> ...] [--all] [--ollama-only] [--replace-symlink] [--no-proof] [--json]
switchboard t3 status [--saved] [--json]
switchboard t3 sign-in <local|wsl:<distro>|ssh:<host>>
switchboard t3 lend-codex [wsl:<distro>|ssh:<host> ...] [--json]
switchboard t3 forget <local|wsl:<distro>|ssh:<host>>
```

Configure the [remote Ollama server](../../README.md#remote-ollama-through-pi) once.
With no URL, `t3 ollama` checks the saved address. Setup checks both profiles on
each target and reuses the managed provider. The server's warm state comes from
`/api/ps`. A cold model can still run. No model is downloaded or kept warm by setup.
Setup also keeps T3 Code's own Update button from replacing the Pi it installed: on
Windows T3 Code is pointed at a `pi.cmd` in a folder of its own (`pi-ollama/t3`), and the
launcher answers Pi's `update` command itself. Run setup again on a Windows computer that an
earlier version set up, to move its start file; the README section says why.

After local setup, `switchboard run --lane qwen-7b -- "Explain this project"`
runs Pi in the current directory. Choose `qwen-14b` for the larger model.
Pi can use coding tools with your account's permissions. Use T3 approval mode
when you want to review commands. Both lanes stay outside automatic account selection.
`switchboard run --fallback-lane qwen-7b -- "Explain this project"` tries the
normal account pool first and uses Pi only when no account can start the run.
It never replays a partially completed run on Pi. Use a plain prompt with these flags.

`switchboard t3 ollama fallback qwen-7b` saves that lane as the fallback for
`switchboard run -- "<prompt>"`: when no account lane can start the run, the prompt goes to
Pi on this computer, on that model, with the same line as `--fallback-lane`. It is off until
chosen, and `off` switches it off again. A model is refused until it could run: a server
address has to be saved ("Configure Ollama first with t3 ollama <url>.") and this
computer's own Pi has to have the models for that address ("This computer does not have the
models yet. Run t3 setup local --ollama-only first.", or the same for "another server
address"). A blank or unknown value is refused ("Choose qwen-14b, qwen-7b or off."), never
read as off. With no value it prints the choice (`Fallback: qwen-7b`, or `Fallback: off`);
`--json` prints `{ "fallback": "qwen-7b" }`, with `null` for off.

A chosen model can stop being able to run later: the address changed, or this computer's Pi
is gone. Then every command says it in one line, `Fallback: qwen-7b is chosen, but cannot
run on this computer now: <reason>`, with the same reasons as above: `t3 ollama fallback`
prints that line in place of `Fallback: qwen-7b` (`--json` adds `"fallbackCannotRun": {
"reason": "older", "message": "..." }`, where reason is `not-set`, `missing` or `older`),
`t3 ollama <url>` prints it after the model lines when the address it saved leaves the
fallback unable to run (on stderr with `--json`, so that answer is unchanged), and `run`
prints the reason no account lane could start the run and then that line, with exit 1,
instead of starting Pi.

Only a run that is nothing but one quoted argument of several words after `--` moves
(`run -- "explain this project"`). Without `--fallback-lane` a run hands its words to the
account's tool one by one, so anything else could mean the tool's own command or flag
there: a run with its own options (`--spec`, `--account`, `--quiet`), a tool's flags
(`run -- "fix it" --model opus`), a tool's command (`run -- mcp list`, `run -- update`), or
unquoted words (`run -- explain this`) fails as before. `--lane` and `--fallback-lane`
keep their own model and their released rule (any words after `--` whose first is not a
flag, joined into one prompt for either lane). `switchboard dry-run` names the saved
fallback whenever `run` with the same arguments would take it: the text form adds a
`Fallback: qwen-7b (...)` line under the reason, `--json` adds a `fallback` field
(`laneId`, `harness`, `model`), and `available` stays false with exit 1, since no account
lane is free. When that model cannot run on this computer now, the added line is the one
`run` stops with, and `--json` also carries `fallbackCannotRun` beside `fallback`. An
explicit `--fallback-lane` is not part of the `dry-run` answer.

The window's Tools, Local models page sets the same value, and checks the server, adds the
models to T3 Code and changes the address with the same code as `t3 ollama` and
`t3 setup --ollama-only`. Giving the models to an environment, from either, is remembered
with its time, address and outcome, and the window lists every environment so remembered
(an ssh computer given the models with `t3 setup ssh:<host> --ollama-only` too). A
settings file that cannot be written costs only that note: every environment is still
tried, and the report adds a line saying the note was not kept. `t3 forget <target>` forgets
only an environment set up for lending, as before, and leaves the note. The window's Remove
(for an environment listed only because of its note) and Clear (for one whose last try
failed) drop the note alone and have no command. `switchboard t3 ollama ""` and
an address of spaces are refused as they always were.

- A bare name is a WSL distro when one by that name exists, otherwise an ssh host (an alias
  from `~/.ssh/config` works). With no target, every WSL distro is set up. `--all` sets up
  again every environment set up before.
- `local` is T3 Code on this Windows machine. Nothing runs through a shell script there:
  Switchboard writes `~/.local/share/switchboard/t3/switchboard-lease.mjs` (the Node.js lease
  client) and one folder per account (plus `switchboard-lease` for "any account"), each holding
  `<name>.cmd` and `node_modules/@anthropic-ai/claude-code/cli.js`, the layout T3 accepts for
  an npm-installed Claude. T3 runs the cli.js with node for conversations and the .cmd for its
  `--version` check. The .cmd is laid out as npm's own (`"%_prog%" "%dp0%\...\cli.js" %*`),
  because T3 0.1.17 and later find the cli.js only from that line; a .cmd in the layout of
  0.37.9 or earlier is written again by every setup and by the start-up refresh. It needs Node.js and Claude Code (`~/.local/bin/claude.exe` or on PATH),
  keeps the client key in `~/.config/switchboard/client-key` when the broker accepts it, gives
  new entries `~/.claude` as their config folder, and proves every entry, "any account"
  included, the way T3 starts it.
- Those folders hold only those two files. T3 starts a real Claude at
  `node_modules/@anthropic-ai/claude-code/bin/claude.exe` in preference to the cli.js, on the
  sign-in in `~/.claude` and with nothing borrowed, and it offers to install one there
  (`npm install -g --prefix <the folder>`) whenever a `package.json` lies beside the cli.js.
  So no `package.json` is written (one left by 0.36.6 or earlier is removed), and every setup,
  and the tray's start-up refresh, moves anything else out of the folders into
  `~/.local/share/switchboard/t3-set-aside/<time>/<folder>`. It is kept there until you delete
  it. A folder counts as a wrapper folder only while it holds its own `<name>.cmd`, so a copy
  kept under another name is left alone, and a wrapper folder that is itself a link is never
  emptied. After a real Claude was moved out, restart T3 Code; until then it looks for the copy
  it found when it started and those entries do not start. A copy that is running is moved all
  the same. If the copy cannot be moved, the wrappers are still written, then the setup stops,
  says what the system answered, and asks you to close T3 Code and anything else that may have
  the file open. `t3 status` shows this machine as not working while T3 would start something
  other than the wrapper, and as out of date while other files lie there.
- ssh runs with `BatchMode=yes`: the machine must accept a key sign-in, because a password
  prompt cannot be answered on a pipe. Everything sent to the target (the key included)
  travels inside a script on stdin, never on a command line.
- On the target it checks Claude Code, curl, node or python3, the GNU tools the scripts use
  (`base64`, `sha256sum`, `mktemp`, `timeout`, `cp`), that T3 has run there, and that the
  broker answers. Then it writes, in this order: the client key (kept when the broker
  already accepts the one there; otherwise the environment gets its own key labelled
  `T3 <name>`, which `gateway provision-client` never reuses for this machine),
  `~/.config/switchboard/broker-url` for an ssh machine (or `broker-port` inside WSL when
  the port is not 8318), `~/.local/bin/switchboard-lease`, one
  `~/.local/bin/t3-claude-<account>` per account the broker can lend, T3's quota hub key
  (kept equal to the machine's client key), and last T3's `settings.json`.
- T3 gets one provider per account (`Claude - <label> (Switchboard)`, in the account's
  color) and one "any account" provider that lets the broker pick the account with the most
  room, plus the Switchboard quota hub under Usage providers (moved, not duplicated, when the
  broker's address changes). New providers leave T3's config-folder field empty, so Claude
  there reads the same settings and MCP servers as the plain `claude` command; the account
  comes from the lent token. Entries made by hand before are adopted with their ids, names,
  colors and config folders, so conversations on them keep working, and a hand-written
  wrapper that differs is copied to `<name>.before-switchboard-<time>` before it is
  replaced. Nothing is removed or turned off; a Claude entry on the machine's own sign-in is
  listed as left alone, unless it is switched off (it then runs nothing, and is usually kept
  only for its old conversations). The previous settings file is kept as
  `settings.json.before-switchboard-<time>`, a settings file that cannot be read is never
  overwritten, and if T3 saved the file while the setup ran it is planned again.
- The proof sends one short message per account through its wrapper on the target (Haiku),
  from the home folder, and reports which answered. An account that could
  not be lent at that moment (at its limit, or its sign-in on this computer has run out) is
  reported as not proven and does not make the environment fail. `--no-proof` skips it.
- A symlinked `switchboard-lease` (a developer's link into a checkout) is left alone and
  named; `--replace-symlink` installs a copy instead.
- Codex and Antigravity get the same entries the main machine has: one Codex entry per Codex
  account Switchboard knows (the account whose folder here is `.codex` uses `~/.codex` there;
  each other one gets its own sign-in folder under `~/.codex-t3`, which T3 keeps apart as that
  entry's shadow home), and, when this machine's T3 has Antigravity turned on or Switchboard
  has an Antigravity lane, one enabled Antigravity entry. An entry already there, on or off,
  is left as it is; a hand-made Codex entry on another folder that is switched on is listed as
  left alone.
  OpenAI and Google offer no long-lived subscription token, so both sign-ins are lent by copy
  (core/sign-in-lend.js). Each Codex account's `auth.json` here is copied into its folder
  there with the renewal key replaced by a placeholder, so only this computer renews (a Codex
  renewal key works once, and two machines renewing one sign-in sign each other out); it is
  written only where there is no sign-in or a lent copy, never over a sign-in made there by
  hand (reported as left alone, with how to switch it), and never through a link or into a
  Windows folder (WSL's ~/.codex may be the Windows one). This computer's
  Antigravity sign-in (`antigravity-oauth-token` of an enabled entry) is written into each
  enabled Antigravity entry there that has none, and not where T3 still runs the 1.4 program.
  A refresh run lends nothing. What is still not signed in is then listed: the setup asks
  each machine which are already done and lists only the missing ones; a Codex state it cannot read is shown as unknown, not as signed out. For Codex, `switchboard t3 sign-in <target>` runs `codex login --device-auth`
  on that machine for each account still signed out (making its folder first), in this terminal: Codex shows a link and
  a code to enter in your browser (device code sign-in must be on in ChatGPT, under Settings,
  Security). Antigravity's sign-in belongs to T3 itself, kept apart from the `agy` command's,
  so it is done in T3: pick the environment, then Settings, Providers, Antigravity (Install
  first where T3 has not installed its Antigravity program there yet), then Sign in, and finish
  the Google sign-in in the browser page it opens. Which file holds that sign-in depends on
  the program T3 runs: up to 1.4 (`agy_acp_server`) it is `acp_token.json`, from 1.5 (`antigravity`,
  `agy.exe` on Windows) it is `antigravity-oauth-token`, so the check reads the active version
  and a 1.4 sign-in left behind after T3 updates is reported as still to do. On Windows the
  1.5 program keeps its sign-in in Windows Credential Manager instead (entry
  `gemini:antigravity`, one for every T3 profile), so on this machine the check asks
  `cmdkey` whether that entry exists; it never reads the secret itself. From 1.5 the
  program opens that page with `xdg-open`, which WSL lacks, so on a WSL machine where
  Antigravity is used the setup adds `~/.local/bin/xdg-open`, which hands the link to the
  Windows browser. It is added only where no `xdg-open` exists, is kept up to date while it
  carries Switchboard's marker line, and one someone else put there is left alone. T3 cannot install Antigravity on a machine without
  Node.js, so on such a machine the advice starts with installing Node.js 22, with the command
  for that system (NodeSource for Debian, Ubuntu and Fedora families). `t3 status` prints the
  how-to under each machine for every sign-in still to do. Codex's usage reaches T3 through the Switchboard hub;
  T3 reads Antigravity's itself once signed in. Grok and Junie need their own sign-in on each
  machine where they are used.
- An ssh machine needs the gateway on scope `lan`. The scope is never changed from here; a
  narrower one is reported with the command that widens it.
- A target that never answered, or refused before anything was written, is not remembered.
  A remembered one that does not answer keeps its last result, with the failed attempt and
  its age shown beside it.
- `t3 status` lists each environment as ready, out of date (its lease wrapper is older than
  this Switchboard, an account was added, the broker's port or address moved, or, on this
  machine, its wrapper folders hold files Switchboard does not write) or not working (the last
  setup or proof failed, its key was revoked, the start-up refresh failed, or, on this machine,
  T3 would start a real Claude found in a wrapper folder), each with its age. It asks
  every machine at once which Codex and Antigravity sign-ins are done (read-only) and saves the
  answer with its time, so `--saved` and the Other places tab show it afterwards with its age; a
  machine that does not answer keeps its last reading and is marked as not reached, with the
  reason. A Codex state it cannot read keeps what was known before. When there is nothing to
  ask (no Codex account, Antigravity not in use) no machine is contacted. `--saved` skips the
  asking. Health warns only about environments that are not working or out of date, not about
  sign-ins still to do. For a day after a real Claude was moved out of this machine's wrapper
  folders, the status line and Health also say to restart T3 Code and where the copy was put.
  At start, while the gateway is on, the tray refreshes an environment whose wrapper is out of
  date, and this machine when its wrapper folders hold anything Switchboard does not write. It
  touches only the wrapper files and, on this machine, what else lies in the wrapper folders
  (moved out as above): it never issues a key (a revoked key stays revoked), never writes T3's
  settings and never proves. Because it proves nothing and adds no account, it leaves the result
  of the last full setup as it was; if the refresh itself fails, the environment shows as not
  working with that reason until the next run.
- The Codex round: every two hours (first three minutes after start), the tray renews each
  lent Codex account's sign-in here when its access key has under three days left (at most
  once in twelve hours; once it has run out, at each round), and sends the new copy to every
  environment it was lent to. Without the tray, schedule `t3 lend-codex` instead. One
  renewal runs at a time across Switchboard's processes (a lock file in its data folder),
  and a renewed sign-in that cannot be saved over auth.json is put beside it as
  auth.json.switchboard-pending, with Health saying so. `t3 lend-codex [targets]` runs the round now and prints, per
  account, whether it was renewed and when its key runs out, and per machine whether the
  copy was sent; it exits 1 when one could not be sent. A machine that cannot be reached
  keeps its copy and has the reason noted; when OpenAI refuses a renewal, nothing is sent and
  the environments it was lent to say to sign Codex in again here (`codex login`).
  `t3 forget` stops listing one;
  nothing on the machine is changed. The Other places tab's Connect T3 Code card does all of
  this in clicks.
- The lease wrapper itself passes `--version` and `--help` straight to claude without
  borrowing (T3 checks each provider with `--version` every few minutes), refuses to run
  claude when a lease carries no credential, and reports a session ended by a stop signal.
  It never passes `SWITCHBOARD_CLIENT_KEY` on to claude, so neither claude nor a command it
  runs holds a key that could lease a lane; the wrapper keeps the key to itself for the lease
  and the report.
- A run the vendor refuses for a limit is reported with the reset time it stated, and the
  broker holds that lane until then. The hold ends early once a usage reading taken after the
  report shows every meter that resets at that time back under 97%, which is how a limit lifted
  ahead of time shows up; a reading that is older, unreadable, undated, or that shows no meter
  resetting then leaves the hold in place. While a lane is held T3 marks that account's
  provider as needing attention, since its account check cannot borrow the account, and the
  wrapper prints `no lane leased` with the reset time.
