---
title: "Airlock"
description: "Run tool calls inside a virtual machine."
---

# Airlock

With Airlock on, the commands and file tools Vera runs work inside a Linux
virtual machine. The session's workspace is shared with the machine; the rest
of your computer is not. It is experimental and off unless you turn it on.

## Turn it on

Airlock needs `experimental.airlock` set to `true` in the Home `config.json`.
A repository's `.vera/config.json` cannot set it. A `config.json` that Vera
creates lists it as `false`; change that to `true`:

```json
{
  "experimental": { "airlock": true }
}
```

Then install Lima and the Airlock programs under the Vera home. A source
checkout needs Go installed to build them:

```sh
vera install airlock
```

Without the flag, `vera install airlock` installs nothing, lists the flag as
`false` if `config.json` does not have it, and says to set it to `true`. Then add
the `airlock` entry:

```json
{
  "experimental": { "airlock": true },
  "airlock": {
    "enabled": true,
    "allowed_hosts": ["github.com", "*.example.com"]
  }
}
```

A change applies to the next tool call.

| Key | Meaning |
|---|---|
| `enabled` | `true` turns Airlock on, together with `experimental.airlock` |
| `allowed_hosts` | the only hosts the machine may reach; none by default |
| `pass_env` | names of environment variables that commands in the machine receive |
| `cpus` | processors for the machine |
| `memory` | memory for the machine, such as `"2GiB"` |
| `upstream_proxy` | a proxy that allowed traffic goes through |
| `ca_cert_files` | certificate files the machine also trusts |

## After updating Vera

The Airlock programs are replaced only by `vera install airlock`. When they were
built from other sources than the running Vera expects, or the install does not
say which, Airlock runs none of the tools that need the machine. Chat still
works, and each refused call shows:

```text
The installed Airlock helper does not match this version of Vera, so Airlock runs no tools. Run `vera install airlock`.
```

A machine that an earlier helper started is restarted on the next start by the
new one. If another Vera process is still running it, the call is refused with a
line saying that the machine `was started by a different Airlock helper`: run
`vera host stop`, close other Vera windows, then try again.

## What runs where

Shell commands, `read`, `write`, `edit`, `grep` and web fetches run inside the
machine. A tool that would have to run on your computer, or that has no version
for the machine, is refused. If the machine cannot start, the call is refused
with the reason and nothing runs on your computer instead.

## A setting that cannot be read

If the `airlock` entry has a wrong type, an unknown key or a bad value, such as
`"enabled": "true"`, Vera warns and names the field, and runs no tools at all
until you fix it. Without an `airlock` entry, or with `enabled` false, tools run
as usual.

`"enabled": true` without `"experimental": { "airlock": true }` also blocks
every tool. At a terminal, `vera` draws a card titled `Airlock is experimental`
that says the config has not opted in, shows the file and the line to set, and
offers the same `y`/`N` choice to turn Airlock off. When Vera shows that card or
its plain-text advice, it adds `"airlock": false` under `experimental` if the
flag is missing, keeping every other key. It never sets the flag to `true`
there. If the file cannot be written, or is a link, Vera says to add the line.
With the flag set and Airlock not enabled, nothing changes.

The same applies to the whole file in a Home where Airlock is installed, or
where it was on since Vera started: if `config.json` exists but cannot be read,
is not valid JSON or has an unsupported `schema_version`, no tools run until you
fix it. If the file is already like that when Vera starts, new model turns are
refused too and Vera opens provider setup.

## A missing config.json

Where Airlock is installed, a missing `config.json` counts as Airlock on. The
starting config Vera writes in its place has `"experimental": { "airlock": true }`
and `"airlock": { "enabled": true }`,
and Vera says so on the terminal and in the TUI. In a Home without Airlock
installed, a missing `config.json` leaves Airlock off.

### Repairing it

Started at a terminal with an `airlock` entry it cannot read, `vera` draws a
card naming the file, the setting and the problem, says that no tools will run,
and shows what keeps Airlock on: `"enabled": true`, and also
`"experimental": { "airlock": true }` if the flag is not set. It then asks
`Turn Airlock off? Tools would then run on this computer, not in the VM. [y/N]`. Enter or `n`
changes nothing: you can chat, and tools stay blocked. `y` saves a backup beside
the file, sets `"enabled": false` and says that Airlock is now off, on the
terminal and again in the TUI. Other keys in
the entry are kept unless one of them is also unreadable, in which case only
`"enabled": false` is written and the backup has the rest.

With `--yes`, `vera -p`, a pipe or CI, Vera does not ask. It prints the problem
and the line to type. `vera doctor --config --yes` never changes or removes the
`airlock` entry; it can still set aside other invalid entries.

The offer to move a broken `config.json` aside says what Airlock will be, and
`--yes` does not accept it, in two cases. Where Airlock is installed, the new
config has Airlock on with its default settings. Where it is not installed and
the file cannot be parsed but mentions `"airlock"`, or has an entry that does
not turn it off, moving it turns Airlock off.

When provider setup saves a new config over a broken one, it keeps the old
`airlock` entry if it can be read. If Airlock is installed, or the old file has
an `"airlock": {` entry, and the entry cannot be read, the new config has
`"airlock": { "enabled": true }`. It writes
`"experimental": { "airlock": true }` only if the old file already had the flag,
or if Airlock is installed in the home and the old file did not set it to
`false`. Otherwise it writes `false`, and a config with Airlock on is then not
saved: setup says what to change. Where the new config has Airlock on, the
TUI says that tools run only in the VM.

## A Home path that is too long

Airlock's virtual machine keeps sockets under the Home, so a Home that uses
Airlock can be at most 45 characters long on macOS and 49 on Linux, after links
are resolved. In a longer one, `vera install airlock` says so and every tool is
refused with the same message, which shows the command to run with a shorter
`VERA_HOME=`. That
Home has its own settings, so install Airlock and turn it on there.

## Vera's secret files

`read`, `write`, `edit` and `grep` refuse a Vera home's saved keys and sign-ins,
as they do without Airlock. A Vera home is never shared with the machine:
Airlock does not start in a workspace that is inside a Vera home or contains
one.

## What Vera reads on your computer

Vera itself loads some files from the workspace, such as `AGENTS.md`, rules,
agents, skills and `.vera/config.json`. It never follows one of them to a saved
key or sign-in. With Airlock on, it also skips one that links to a file outside
the workspace.

With Airlock on, the Git commands Vera runs for its own views ignore programs
named by the repository's configuration: the file system monitor, hooks, diff
drivers and text converters. They run no content filter at all, including ones
from your own Git configuration such as Git LFS, because such a filter can run
programs the repository names. A file stored with LFS can therefore show as
modified in those views. They do not fetch objects that a
partial clone is missing, and they do not look inside submodules for uncommitted
changes.

Vera reads `git status`, `git diff` and file content searches on your computer
only for a repository whose Git configuration no Airlock machine of this Vera
home can change. That is:

- a repository whose `.git` folder was at the top of a workspace, or of a
  folder lent for writing, when its machine started, or
- a repository outside every folder such a machine can write, or
- a linked worktree made by `git worktree add` whose shared `.git` folder such a
  machine cannot write.

Its configuration, including every file it includes, must also be outside those
folders. Everywhere else Vera does not run these commands.

## When there is no diff

A refused diff shows one line starting `Diff unavailable:`, in `/diff`, in the
desktop Changes view and overview, and to the agent in place of a session's
changed files. The changes are then unknown, not absent. The rest of the line
says which case applies.

| The line says | Case | What to do |
| --- | --- | --- |
| `Airlock's VM started without protecting this repo's .git` | The repository at the top of the workspace, or of a folder lent for writing, was created or its `.git` replaced after the machine started. | Run `vera host stop`, reopen Vera and run a command, so the machine starts again. |
| `Airlock has no record of protecting this repo` | The machine has not finished a start that recorded it: none has run since the workspace was set up, or the installed helper does not match Vera. | Run a command in Vera. If it says to run `vera install airlock`, do that and run the command again. |
| `this repo is inside a folder Airlock's VM can edit` | A repository nested in a workspace or in a folder lent for writing, including one that another workspace of this Vera home contains. | It stays refused while a machine can write the folder around it. |
| `this repo's .git is a link Airlock's VM can change` | `.git` is a symbolic link inside a folder the machine can write. | It stays refused while `.git` is such a link. |
| `Airlock's VM can edit this repo's git config` | The Git folder, or a file the configuration includes, is in a folder a machine can write. | Keep those files outside such folders. |
| `Airlock's records in this Vera home cannot be read` | A file under `airlock/` in the Vera home is damaged or unreadable. | Make the file readable again. Deleting it makes Vera forget what a machine can write. |
| `Vera could not check this repo's git config` | Git could not report the repository or its configuration. | Check that `.git` and every file the configuration includes exist and can be read. |

A machine may have written the configuration of a refused repository, and Git
can run programs that configuration names. Read `.git/config` before running your
own Git there.

A workspace that is a subfolder of its repository keeps its diff, because the
repository's `.git` is outside what the machine can write.

Every workspace of a Vera home that has used Airlock counts, whether or not its
machine is running now.

In the desktop app, the file tree of a refused repository shows the line, lists
folders as you open them, and has no change marks or search in files.

A `config.json` that exists but cannot be read counts as Airlock on for the
files and Git commands above.

## Git folders

The repository's `.git` folder is read-only to commands in the machine. If
`core.hooksPath` points to a folder inside the workspace, that folder is
read-only too. Airlock does not start when it cannot protect the folder, for
example when the path is the whole workspace, goes through a symbolic link the
machine could change, or does not exist yet. The message says which.

The setting is checked when the machine starts.
