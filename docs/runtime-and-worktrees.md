---
title: "Development instances and process cleanup"
description: "Test a checkout separately from daily Vera and manage its processes."
---

# Development instances and process cleanup

The installed `vera` command uses your daily home at `~/.vera`. A development
instance uses a private home for one worktree, with separate settings,
conversations, and sockets.

Use a development instance to test checkout changes. Installing a release is
a separate action described in [Installation and upgrades](installation.md).

## Start a development instance

From the worktree you want to test:

```sh
cd /path/to/vera/.worktrees/NAME
bun run dev:tui
```

The launcher requires a terminal for stdin and stdout. The `--status`, `--stop`,
and `--discard` commands also work without a terminal.

From the main checkout, name the worktree: `bun run dev:tui <folder, branch or path>`.
`bun run dev:desktop` takes the same name. With no name, the command lists the
linked worktrees, each with a `cd` line to paste.

The first launch copies the factory home from `dev/factory-home`, not your
daily `~/.vera`. The TUI displays a DEV marker. Reusing the worktree keeps its
development conversations; a different worktree gets a different home.

The first launch should omit `-c`, since there is no prior conversation to
continue. Starting a TUI from a checkout without this launcher can attach to
the daily host instead of testing that checkout's code.

Each Vera home has one host. By default, that host runs separate session
processes for conversations. Clients attach to a session process and use the
host to find it again after a disconnect. To choose a different mode, see
[Host processes](configuration-files.md#host-processes). If a session process exits,
the host replaces it and an interrupted prompt turn fails. Send the prompt
again to retry it. If the host cannot confirm that the old process has exited
or cannot finish recovery cleanup, the slot stays unavailable while the host
retries with increasing delays, up to 30 seconds between checks. `vera ls`
shows the unavailable process and its reason. If the first session process
cannot start and its exit cannot be confirmed, the host stays running without
starting a replacement that could overlap it. After three process failures in
one minute, the host leaves that process unavailable until the host restarts.

An interrupted inbox, schedule, or watch wake stays unread and appears when
you next attach. A later entry can wake the conversation normally. A monitored
command keeps its owning conversation resident until its outcome is handed off.
If its executor is lost, Vera attempts to verify and stop its remaining command
processes before recording an interruption; it does not rerun the command. On
Windows, if Vera cannot verify a process or confirm it stopped, the interruption
notice names the PID and says Vera no longer manages it and it may still be
running. The conversation can resume. A host reconnect alone is not executor
loss.

If the host crashes while a session process is still running, that process keeps
its client connections and waits up to 30 seconds for a host of the same build.
An attached TUI shows `reconnecting…` and starts a host at once if none answers.
The conversation stays open, and its running turn, timers and background
commands carry on. Once the new host is up, the conversation shows
`Vera's host stopped unexpectedly and a new one has started. You can keep using
this conversation.`, along with the startup check's lines if it found or
repaired anything else. A prompt sent in the meantime waits for the new host. A turn
that was fetching its provider credentials when the host stopped ends with an
error; send it again.
Approvals and questions can still be answered. Extension and MCP tools, and
opening another conversation, fail until the new host is up.

A TUI starts a host this way at most three times per conversation in any rolling
60 seconds. It never replaces a healthy host or kills a frozen one. If no host
starts in time, the session process stops its running turns and exits, and the
TUI shows that it lost the connection; send an interrupted prompt again.

In a single-process host (`host.workers` is `0`), a conversation turn can run
in a resident agent worker (`vera-worker`). If the host is lost, that worker
stops its turn and its command groups and exits within about 2 seconds.

When a development instance has to start its own host, that host and the
worker and supervisor processes it starts run this checkout's code: the
checkout's packed release if it has one, otherwise the source. They never run
the installed release. The page server, the local web server the host starts
for `/usage`, `/runs` and extension pages, follows the same rule. Without a packed
release, the page server serves the web page from the checkout's `dist/release/annex`,
which `bun run pack:web` writes. If that page is missing, the page server does not
start, and the host reports `page server: failed` with the command to run. It never
uses the installed page server or its page.

### Provider keys

A new instance has no stored provider credentials and copies none from
`~/.vera`. Its first launch writes the instance's `machine/env` from the shell
that runs `bun run dev:tui`. That file holds only `PATH`, `LANG`, the variables
that `{env:NAME}` references in the instance's config name, and the key
variable of each provider the config selects or declares. The factory
configuration uses OpenRouter, so an exported `OPENROUTER_API_KEY` is enough to
start a conversation.

Later launches read that file as it is and never rewrite it, so a key exported
after the first launch does not reach the instance. To add one, such as
`DEEPSEEK_API_KEY`, either:

- add it to `machine/env` under the home that `bun run dev:tui --status`
  prints, then run `bun run dev:tui --stop` and launch again;
- run `bun run dev:tui --fresh` from a shell that exports it, which recreates
  the home, its conversations included, and writes a new file; or
- connect it from the model pane inside the instance, which stores it in the
  instance home.

See
[Where the host runs and what it sees](#where-the-host-runs-and-what-it-sees).

### Inspect or stop it

Run these from the same worktree:

```sh
bun run dev:tui --status
bun run dev:tui --stop
```

`--fresh` recreates the private home after confirmation. `--discard` removes
the instance. Both stop the home's host first, and stop and delete nothing when
the host cannot be confirmed as the Vera host. Use `bun run factory:home` to
refresh the factory configuration.

If the private home still has a host from an older build, the launcher replaces
that host and reports the PID and builds. It does not replace the daily host.

## Where the host runs and what it sees

A resident host runs from its Vera home folder, whichever folder the client was
started in. Deleting the folder you launched from does not affect the host.
Conversations still work in their own repo folders.

The host does not inherit the launching shell's environment. It gets your
user's `HOME`, `USER`, `LOGNAME`, `SHELL` and `TMPDIR`, then every line of
`machine/env` in the home. On Windows it also inherits system and user
variables needed by Windows processes; `machine/env` takes precedence. The
CLI, an upgrade, `bun run dev:tui` and the launchd service all start the host
this way, so it sees the same variables however it was started.

Vera never reads a `.env` or `bunfig.toml` file from the folder you start it
in. A cloned repo could otherwise choose Vera's home or run its own code. A key
that is only in a project's `.env` does not reach Vera: add it to `machine/env`
or export it in the shell before the first start.

`machine/env` holds one `NAME=value` per line. Blank lines and lines starting
with `#` are skipped. A value is literal: quotes, spaces and `=` are kept as
written, and `$NAME` is not expanded. The file cannot set `VERA_HOME` or
`VERA_DEV_INSTANCE`, which the launcher sets. A malformed line stops the host
from starting, and the error names the file and line.

```sh
# ~/.vera/machine/env
PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
OPENROUTER_API_KEY=sk-or-crowsnest
AXIOM_TOKEN=xaat-parrot
```

Without a `PATH` line the host uses `/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`
on macOS and Linux, or the Windows system directories on Windows.

When the file is missing, the first host start creates it, readable only by
you, from the launch environment. It copies `PATH`, `LANG`, every variable ending
in `_API_KEY`, and every variable that an `{env:NAME}` reference in
`config.json` or `extensions.json` names, when present. On macOS and Linux,
when the desktop starts `vera boot` with a missing or system-only `PATH`, the
boot command can use the login shell's `PATH` and the other selected variables
that are missing or empty in its inherited environment. If the shell lookup fails, boot
uses its inherited environment. An existing `machine/env` is not changed by this
lookup. After creation the file is never rewritten. Edit it and restart the
host to change what the host sees.

## Secrets in tool results

Vera replaces the values in the selected home's `machine/env`, its
`auth.json` and its MCP logins (`machine/extension-data/vera.mcp/tokens.json`)
with `[redacted NAME]` in the output of every tool. This applies in
every permission mode, including full access.

- In `machine/env`, a value is secret when its variable name ends in one of
  these words: `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `PASSPHRASE`,
  `CREDENTIAL`, `CREDENTIALS`, `PAT`, `COOKIE` or `DSN`, or ends in `APIKEY`.
  `NAME` in the replacement is the variable name. `OPENROUTER_API_KEY` and
  `AXIOM_TOKEN` qualify. `PATH` and `LANG` do not.
- In `auth.json` and the MCP logins, a string is secret when its field name contains `token`,
  `secret`, `password`, `key`, `access`, `refresh` or `cookie`. Expiry,
  timestamp, `id`, `type`, `url` and `endpoint` fields are not. Strings that
  hold a JSON document are read too. `NAME` is the field path without the
  `credentials` and `tokens` segments, such as `provider.access`.
- A value shorter than 8 characters is never redacted.
- The host's own environment value for a secret `machine/env` name is also
  redacted.

Redaction runs on each tool result before the result limit cuts it or saves it
to disk, and it covers output from hooks and from background processes. Some
output is cut earlier: long bash and skill script output, a long `grep` line, a
long web page and the tail of a watched command. At those cuts Vera also removes
a leftover start or end of a secret value that is at least 4 characters long.
The same applies to the last output of a command that is still running or was
stopped.

The file tools refuse to read, write or edit `machine/env`, `auth.json` and the
MCP logins, in every permission mode. `grep` refuses when one is named as the path. A directory
search leaves out the files of the selected home, of `~/.vera` and of folders
whose name starts with `.vera`. It searches every other `machine/env`, including
a project's own and one in a Vera home kept under another name. The refusal for `auth.json` says to run
`vera login` to change credentials. The refusal for `machine/env` shows a shell
command that appends a line. `read`, `write` and `edit` also refuse these files
in another folder whose name starts with `.vera`, or that holds `runtime/` or
`machine/auth.json`.

Bash keeps the environment it would otherwise have. Vera does not remove
secret variables from a command's environment and does not refuse a command
that reads these files. Only the output is redacted.

Redaction does not cover:

- a value that a command changes before printing, such as encoded, split,
  reversed or cut to part of its text;
- a leftover of fewer than 4 characters at a cut, or a part of a value left in
  the middle of output, for example when other output lands between two halves;
- output that an extension tool cuts itself before returning it;
- images;
- values from other Vera homes that appear in bash output;
- text typed or pasted into a conversation by you or by the model;
- session logs written before this change, which are not rewritten.

A value that is later changed or removed from the file stays redacted until
the host restarts, so the old value is still replaced in output.

## Trial an update from a worktree

A host started by `bun run dev:tui` runs the checkout's code and belongs to no
install prefix. When asked to hand off to another build it refuses, because a
handoff moves `current` in the prefix the host runs from. The refusal keeps a
development host from moving the daily install's `current`.

To exercise an update with checkout code, install the worktree as a release in
a private prefix, then run the trial from that prefix with a private home:

```sh
P=/tmp/vera-trial/prefix
H=/tmp/vera-trial/home
mkdir -p "$P" "$H"
VERA_HOME="$H" bun run install:local --prefix "$P" --no-desktop
VERA_HOME="$H" "$P/bin/vera"
```

Start the TUI through `$P/bin/vera`, not `bun run dev:tui`. The host then runs
from `$P`, and a TUI started this way can reopen on the new build after an
update. To move the trial, install another build into the same prefix from its
worktree:

```sh
VERA_HOME="$H" bun run install:local --prefix "$P" --no-desktop
```

From a terminal this waits for running turns, stops the host and activates the
new release; press Ctrl+L to reopen the conversation on it. Add
`VERA_HOT_UPDATE=1` to have the host hand off instead, as
[Activate a new release](installed-command.md#activate-a-new-release)
describes.

Keep the prefix and the home private. A running host refuses an install that
pairs a private prefix with the daily home, and the daily prefix with another
home. Do not run `bun run dev:tui` and this trial on the same home. The trial
is an installed release, not a development instance, so `bun run dev:sweep`
leaves it alone; stop it with `VERA_HOME="$H" "$P/bin/vera" host stop`.

## Choose a cleanup command

| Command | Scope and effect |
| --- | --- |
| `vera` | Start daily Vera without killing existing processes. |
| `vera doctor` | Inspect this home and clean eligible leftovers after confirmation, or with `--yes`. |
| `vera doctor --config` | Report `config.json` problems without changing the file. With `--yes`, set invalid entries aside after saving a backup. |
| `vera prune` | List posted processes in this home and ask separately before stopping each. |
| `vera host stop` | Stop this home's host after its running turns end. New turns are refused meanwhile. |
| `vera host stop --force` | Cut the running turns and stop this home's host now. |
| `vera boot` | Run the startup check, repair what it finds, and start this home's host. |
| `vera host reset` | Back up this home's runtime records, then stop its Vera processes, including ones `vera host stop` cannot reach. |
| `bun run dev:tui --stop` | Stop the current worktree's development host and its recorded TUI client, and keep the home. |
| `bun run dev:sweep` | Stop processes that have run for two days or longer in the homes of registered development instances. It never stops the default home's host. |

A host registers as a development instance only when it runs from a Git
checkout or worktree on a home other than the default `~/.vera`. An installed
release, and a checkout run on the default home, never register.

A plain-shell `vera host stop` targets daily Vera. Use the development
launcher to stop a trial.

> [!CAUTION]
> Do not run two hosts against one runtime directory.

A host stops itself within about half a minute once its socket file is deleted
or replaced, for example when a script deletes its home. Run `vera host stop`
first anyway, so the host closes while its home still exists.

## Startup check

When `vera` finds no published host for its home, it runs the startup check
before any client starts. `vera boot` runs the full check even when a host is
already running, and prints the result.

The check looks at the home folder, the active release, the host lock, Vera
processes left without a working host, and recent host start failures. When
something fails, Vera repairs it in this order and stops at the first step that
starts a host. If verified same-build session processes are waiting after a host
crash, Vera first starts a host to adopt them. If adoption cannot complete,
the check continues with these steps:

1. Back up the runtime records under `runtime/backups/`, stop this home's
   leftover Vera processes, and clear stale sockets and the host lock. These are
   the same steps as `vera host reset --yes`.
2. Start the host with session processes. A host whose session process does
   not come up fails this step.
3. Start the host as a single process.
4. Move `current` back to the previous installed release and start that.
5. With your consent, move the runtime folder to a stash and start on a fresh
   one. The inbox, schedules and session blocks are copied over. Vera then asks
   whether to keep the fresh folder; answer no to stop that host and put the
   stash back.

Invalid optional settings in Home config do not stop the host. Vera reports the
fields, uses defaults or skips invalid entries, and keeps valid settings. If an
invalid restriction cannot safely be omitted, it restricts the affected tools
or commands. Startup leaves the file unchanged. See
[config.json has invalid settings](troubleshooting.md#configjson-has-invalid-settings).

When the whole `config.json` cannot be used, Vera starts in setup mode and
reports the reason. Conversations remain available, but turns wait until the
config is repaired or provider setup succeeds.

A fault that none of these steps can fix is reported in the box and stops the
check: a home or runtime folder that is a file, or a home whose
`runtime/host.sock` path is longer than a Unix socket allows. Each names its
cause and the way out; see
[Vera does not start](troubleshooting.md#vera-does-not-start).

Each step prints a line in a box on stderr. When every check passes, `vera`
prints nothing. A question the check asks in a terminal is drawn as a card and
answered with one key: `y` for yes, `n`, Enter or Escape for no. Where a
question is marked `[Y]`, Enter means yes. Without a terminal, every question
is answered yes, so Vera still starts, with one exception. When a host still
answers but its lock file is missing, or when a repair after a failed start
would stop a host that still answers, the question is answered no: boot fails,
leaves the host running and names `vera host reset`. The host a start has just
launched is not such a case: while its process is still running, the check
waits up to half a minute more for it to publish its lock and answer, and
attaches instead of asking. A lock published in the last half minute by another
start is treated the same way. Only when the host has been up longer and still
does not answer is it treated as unresponsive and restarted when you agree.

When an open TUI reconnects, startup checks with a repair or warning appear as
one notice in the TUI instead. The checks are also recorded in its client
diagnostic log. A clean check adds no notice. Startup questions appear in the
TUI's question card; choose Yes or No, or press Escape for No.

A command run from inside a Vera session does not stop the host it runs under;
the check reports that and asks you to run `vera` from a terminal outside Vera.
Only one startup check runs for a home at a time. A second `vera` waits for it,
then uses the host it started.

`vera boot --json` prints one JSON object per line for a graphical client:
`check` lines as each check finishes, `question` lines that expect one line on
stdin (`yes`, `no`, or `{"answer": true}`), a `waiting` line when another boot
holds the lock, and a final `ready` line with the host PID, socket path, build
and page server URL, or a `failed` line with the message. If stdin closes while
`restart_running_host`, `stop_answering_host`, or `stash_runtime` is open, the
answer is no. `stop_answering_host` requires an explicit yes; a blank or
unrecognized answer is no. If stdin closes while `keep_fresh_runtime` is open,
Vera keeps the fresh host and the stash. An explicit no to that question stops
the fresh host and restores the earlier runtime.

## Reset a home that `vera host stop` cannot reach

Use `vera host reset` when `vera` and `vera host stop` cannot reach this home's
host. A common case is a host lock file that has gone missing: `host stop`
finds the host through that file, so without it the command reports that no
host is running. A running host restores its missing lock while it owns the
socket; boot waits briefly for it to return before asking to stop the host.
Reset does not depend on the lock file. It works on the selected home only.

Reset finds this home's Vera processes and prints each one with its start time,
the proof that it belongs to this home, and any running turns. A process
counts as this home's only when its command line has a Vera role. A source-mode
wrapper named `host`, `worker`, or `session-worker` has a Vera role when its
matching source or bundle entry path is the next token. One of these must also
hold:

- its launch environment sets `VERA_HOME` to this home;
- its launch environment has no `VERA_HOME` (or it is blank), and its own
  `HOME` makes this home the default;
- it answers on this home's host socket;
- it holds a socket in this home's runtime directory.

Attached clients are listed and left running. A process without a recognized
role is not a reset candidate.

If the command finds a process it cannot prove belongs to this home, it changes
nothing, prints the process and the reason, and exits 1. A process whose start
time cannot be read is one of these.

Before it stops anything, reset asks `Back up and reset?`. In a terminal the
question is a card answered with one key: `y` continues, and `n`, Enter or
Escape cancel. Without a terminal it reads `[y/N]` on a line. `--yes` or `-y`
skips the question. Without a terminal and without `--yes`, reset refuses and
changes nothing.

Reset then copies the runtime records to `runtime/backups/reset-<time>/` under
the home. The copy holds the host lock, the `workers/`, `relaunch/` and
`restarts/` directories, the page server record, the live process records, the
end
of `logs/host.jsonl` (the last 256 KiB at most), and a snapshot of the processes
it found. Sessions, configuration, the inbox and schedules are not read or
changed.

Next, reset asks the host to stop. The host stops once its running turns end,
so reset waits up to 30 seconds. If the host has not stopped by then, does
not answer, or refuses, reset sends SIGTERM to each remaining process and SIGKILL to any
that ignores it. Before each signal it checks that the process still has the
same pid, start time and Vera command line.

When every process has stopped, reset removes the records of processes that are
gone, the host lock if its process is gone, and the socket files in the runtime
directory that no process uses. Reset does not start a host. The next `vera`
starts a fresh one.

If a process cannot be stopped, reset exits 1 and leaves the records and
sockets in place. Run `vera host reset` again after the named process exits.

## Recover a host connection

Choose **Reconnect host** from Ctrl+P on Home or in a conversation. It starts a
missing host or force-stops one that is not answering. A connected conversation
reattaches after a healthy host restarts, unless other work is using it. A
disconnected conversation attaches to an answering host instead. On Home, the
last host Home reached is restarted when idle; if a different healthy host now
answers, Home attaches to it instead. Home refreshes its sessions and settings
without starting a conversation. If the host is busy, a dialog asks you to let
the work finish and retry. See [Troubleshooting](troubleshooting.md#the-client-lost-its-host).

Ordinary `vera host stop` asks the host to stop once its running turns end.
It lists the sessions it waits on and refuses new turns until the host stops.
An attached TUI says Vera is shutting down or updating and names the
conversations it is waiting for. Choose **Keep waiting** to let work finish,
or **Stop them now** to cut running turns and drop queued prompts.
A confirmed soft update asks running sessions to wrap up and offers **Stop them
now** to end the grace period early. A cut turn says `Host stopped` in its
transcript.
A turn repaired after an unexpected host stop says `Host stopped unexpectedly`.
Both messages remain in the conversation when it is reopened.
The command prints Stopped only after the process exits. If the host does not answer,
the command leaves it running and exits with status 1. `vera host stop --force`
asks the host to cut the running turns and drop their queued prompts, then stop.
The dropped prompts are recorded as not started. If the host does not answer the cut,
or has not stopped within 10 seconds, the command attempts to stop the verified
host and says what happened. On Windows, it verifies the host through its pipe
again before forcing that host process to stop.

In pool mode, an ordinary stop waits for running turns on every session
process, then stops all session processes before removing the host lock. A
forced stop asks the host to cut its turns first. If it cannot answer, the
command stops the host, then each verified session process. On Windows, an
unverified session process is left running; stop names its PID with
`left running, not verified` and exits 1 without claiming that its turns
finished. If a session process is unavailable, `vera ls` keeps its last known
session summaries and names the unavailable process and its reason after the
table. Reconnect host and automatic restart use the home configuration when
they start a host.
If a host is starting before its lock is published, stop reports the startup
in progress instead of reporting that no host is running.
An ordinary stop also reports startup in progress while a pooled host adopts
session processes; retry after startup finishes.

Neither command signals a process whose start time the system cannot report.
They print that the PID could not be confirmed as the host, keep its lockfile,
and exit with status 1; run the command again. `bun run dev:tui --stop`
refuses the same way, and so does a launch that would replace an older
development host: the launch does not go ahead. A lockfile whose recorded
start time is not a valid time is cleared as stale only when its PID's command
line can be read and is not Vera; the command then goes ahead without
signalling that process. Otherwise it is refused the same way, and so is
`bun run dev:tui --discard`, which deletes nothing. Running the command again
does not help in that case: check that the PID in `runtime/host.json` is a
Vera host before you stop it. If it is not, deleting `runtime/host.json` in
the home is safe.
A lockfile that cannot be read as a whole is damaged, not absent. The same
commands read its PID when they can and refuse a Vera PID the same way. When
no PID can be read, they print the lockfile's path, say they cannot tell
whether a host is running, and exit with status 1; they do not report that no
host is running. `bun run dev:tui --status` shows the host PID as unknown, or
the PID with a note, and names the lockfile. A launch, and the first launch's
copy of the daily home, are refused the same way unless the lockfile is stale:
its PID has gone or runs another program.
A host that cannot finish closing, for example because a turn is stuck, exits
anyway after a short deadline, and quitting the TUI does not wait on it.

Stopping and reconnecting do not install checkout changes.

### Host stop request fields

The resident host socket accepts newline-delimited JSON requests. `stop_host`,
`shutdown_if_idle`, `shutdown_for_replacement`, and `cut_stop_wait` may carry
an optional `requester` object. It contains a positive integer `pid`, a
`client_kind` string, and optional `command`, `session_id`, and `session_name`
strings. Each string is nonempty, at most 256 characters, and contains no NUL.
The stop and shutdown requests retain their existing target PID and start time;
the two shutdown requests also retain `requester_protocol_version`.

Requests without `requester` remain valid. An invalid requester is refused as
an invalid request. The host records the supplied requester on `host_stopping`;
when another client cuts a pending stop it records that client as `forced_by`.
These fields are diagnostic claims from the sender, not authentication.
After installing a build with this field, restart the host and relaunch clients
to send and record requester details.

## What prune can see

Prune reads process registrations in `~/.vera/machine/live/`. Registered
hosts, clients, workers, supervisors, and the local helper can appear there.
Shell commands, tool subprocesses, launch wrappers, and in-process SDK instances
do not. A registered process whose start time the system cannot report is not
listed, and its registration is kept. A well-formed registration with an
unrecognized kind is not listed; it is kept while its PID is alive and removed
when it is gone.

Each TUI writes a heartbeat and a diagnostic log under `runtime/logs/clients/`.
The resident host watches up to 64 TUIs, oldest first, and records detected
stalls, recovery and unexpected exits in their logs. It records a limit being
reached in the host log. Detection is best effort across host restarts.

When the TUI or `vera stdio` skips an unrecognized update or malformed notice,
its process writes a separate `skipped-updates-*.jsonl` diagnostic log in that
folder. The log records the kind, sequence and update type, not the update's
payload. It limits the number of individual entries and counts further skips;
logging is best effort and does not interrupt the conversation.

On macOS and Linux, before each signal, `vera prune`, `bun run dev:sweep` and
the stray-process cleanup in `vera doctor` check again that the PID still
belongs to the process that was listed. The start time must match and the command line must be
unchanged. If the command line could not be read when the process was listed,
the start time alone decides. This includes the SIGKILL that follows an
unanswered SIGTERM. A PID that another process has taken over is not signalled,
and the command says so. A process whose start time or command line cannot be
read at that moment is left running and reported. If that happens after a
signal was already sent, `bun run dev:sweep` reports that it could not confirm
the process exited and keeps its registration.

On Windows, doctor and prune check this home's records against the Windows
process table. A host must answer on its home pipe to be verified. Other
recorded processes are reported but left running. Prune asks before requesting
a verified host to stop. CPU and orphan checks are not available, and the
tmux socket check does not apply on Windows.

An older process that never registered will not appear merely because Activity
Monitor lists it. `vera prune` accepts no arguments; `--yes` belongs to doctor.

## Home layout

`VERA_HOME` relocates the entire home for tests and development. It is not a
separate runtime-directory selector. See
[Vera's files and settings](config-reference.md) for the directory reference.
