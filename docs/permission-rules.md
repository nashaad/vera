---
title: "Permission modes and rules"
description: "Choose how much Vera may do without asking, and write your own rules."
---

# Permission modes and rules

Every tool call is checked before it runs. The answer is one of four: run it,
ask you, send it to the [classifier](permission-classifier.md), or refuse it.

Shell commands can also run inside a second layer that limits what they may
write and which hosts they reach. See [Sandboxed commands](sandbox.md).

## Built-in modes

| Mode | What runs without asking | Everything else |
|---|---|---|
| `readonly` | Reads, including shell commands that only read such as `cat` or `git log`, `ask_user`, reading process output, functions an SDK program gave its agent | Refused |
| `ask` | Reads, writes inside the workspace outside `.git`, `git commit`, web searches and page fetches, subagent messages, extensions writing their own data, functions an SDK program gave its agent | Asks you |
| `auto` | Same as `ask`, plus Arc task writes | Goes to the classifier |
| `full_access` | Everything except the recursive `rm` cases below | Refused |

Shell commands that only look run without review in readonly, ask, and auto.
That covers `cd`, `ps`, `du`, `which`, and `hostname -s`, and a read such as
`cat "$FILE"` whose argument comes from a variable. A `for`, `while`, or
`until` loop is judged by the commands inside it. `sed`, `find`, `rg`, `sort`,
and `git` still go to review when an argument comes from a variable, because
the variable could hold a flag that writes. So do `rg`, `sort`, `git`, `cp` and
`mv` when a bare `*` could expand to a file named like a flag, and `sed` with any
glob that starts the word: write `./*` or put `--` first. `sed` is a read only
when its script holds no command that writes a file or runs a program. `pnpm`
and `cargo` always go to review, because they run programs the project names.
`npm ls -r` is a read.

These checks catch mistakes. A command can be written in ways they do not see.
Protection against hostile code comes from isolation, such as the
[sandbox](sandbox.md), which limits what a command may write and reach.

After `cd`, relative paths are read from the new folder when the target starts
with `/`, `~`, `./`, or `../`. For any other `cd`, such as `cd src` or `cd -`,
later relative paths are not resolved, so a write through one goes to review in
auto and asks in ask. A `cd` that some bash would not run, such as the second
`time` in `time time cd /Users/me/proj/a`, a `cd` after `time -p`, a `cd` in a
`function` body or after `coproc`, or one that ends in `&` and so runs in the
background, is treated the same way: later relative paths are not resolved.

A checkout of the same git repository other than the session's counts as
outside the workspace, except one nested under the workspace root. With a
session in `~/proj`, a write into `~/proj/.worktrees/fix` is a workspace write.
A write into `~/proj`, or into a sibling `~/proj/.worktrees/other` from a
session in `~/proj/.worktrees/fix`, is outside. So is a worktree elsewhere on
disk, including one whose root is reached through a symlink under the
workspace. Submodules, nested clones and the worktrees of other repositories
stay inside.

A write or delete in a worktree that is not under the workspace root goes to
the classifier in auto and asks in ask. A `permission_rules` allow does not
skip that review or ask. That covers the file tools and shell targets such as
`printf x > ~/proj/out.txt` or `rm ~/proj/old.txt`. A write or delete in a
worktree under the workspace root is a workspace action: a write is allowed,
and a delete follows the mode, which means review in auto and ask in ask.
Other writes outside the workspace follow the ordinary rule. `full_access`
allows and readonly refuses. A run with nobody to answer refuses an action
that asks.

Shell write and delete targets are checked where they really land. Vera follows
symlinks in the path, so `printf x > hold/map.txt`, with `hold` linking to a
folder outside the workspace, is a write outside the workspace. Deleting a
symlink is judged by what it points to. A target Vera cannot follow, such as a
symlink loop, goes to review in auto and asks in ask.

On Windows, opening a network share such as `//server/share/map.txt` signs you in
to that server. A command or file tool that names a share outside the workspace
goes to review in auto and asks in ask, and Vera does not look at the share
first. The same applies to a file tool path Windows opens as a different file,
such as `.env::$DATA`, `.env.` or `GIT~1`.

In readonly, ask, and auto, the file tools refuse to read these secret files:

- files named `.env`, `*.pem`, `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` (and
  the `_sk` forms), `.netrc`, `_netrc`, `.git-credentials`, `.pgpass` or `.pypirc`
- everything in a `.ssh`, `.gnupg`, `.aws` or `.config/gcloud` folder, except
  `*.pub` files, `.aws/config`, and `config`, `known_hosts` and `authorized_keys`
  in `.ssh`
- `.kube/config`, `.docker/config.json` and `.config/gh/hosts.yml`

A link is judged by the file it leads to as well as by its own name, so
`read notes.txt` is refused when `notes.txt` links to `~/.ssh/id_rsa`.

Files such as `.env.example` and `.env.local` are not on the list. When the
`grep` tool searches a folder it leaves the secret files out, in every mode; in
full access, name the file to search it.

A shell command that reads one by name gets the same refusal: `cat .env`,
`cp ~/.ssh/id_rsa leak.txt` (the source, not the destination) and `cat < .env`,
also inside `bash -c`. So does copying, moving or searching a whole folder that
holds them, such as `cp -r ~/.ssh .`, `cp -r ~ backup` or `grep -r key ~/.aws`.
Listing such a folder is allowed.

The check sees a name written in the command, and reads `$HOME/` as `~/`. The
pattern of `grep`, `rg`, `sed`, `awk` and `jq` is not a file, so `rg .env docs`
is not refused. A name built from another variable, a glob such as `cat .e*`, a
link that a glob matches, a link inside a searched folder, a link read after a
plain `cd docs`, or a secret file that a search such as `grep -r key .` comes
across is not seen. The sandbox's read fence does not cover these inside the
workspace: it only limits reads outside it. Stopping a process this conversation
started is always allowed.

Copying a `.env` file within the project asks you in ask and auto, in place of
the refusal, and the prompt says that a secret file is being copied. Both ends
must be in the workspace or another worktree of the same repository, the copy
must keep the name `.env`, and neither end may be a link to somewhere else. The
whole command must be one `cp`, with no flags other than `-f`, `-i`, `-n`, `-p`
and `-v`, optionally after `mkdir` commands, with or without `-p`, joined by
`&&` or a new line. A command with anything else in it, such as another command,
an assignment, a redirect, a pipe or a substitution, is refused. The prompt
offers no answer to remember. Readonly refuses the copy.

In every mode, including full access, the file tools (`read`, `write`, `edit`
and `grep`) refuse the selected Vera home's `machine/env`, `auth.json` and MCP logins, and
tool output has their secret values replaced with `[redacted NAME]`. See
[Secrets in tool results](runtime-and-worktrees.md#secrets-in-tool-results).

Shift+Tab switches the current conversation only. `/permissions <mode>`
switches it and also makes that mode your default. For a one-shot run, pass
`--permission-mode <mode>` to `vera -p`. With no default set, the mode is
`auto`.

In every mode, including full access, Vera refuses a recursive `rm` in the
`bash` tool when it targets a filesystem root, your home directory or everything
in it (`~/*`), the workspace or everything in it (`./*`), or a folder above the
workspace. This check runs before the mode, so an Always allow answer or an
Allow for this chat answer cannot allow it. Run the deletion yourself if you
mean it. The check reads the command as written, so a target built from a
variable or a command substitution, such as `$HOME`, is not caught.

The check also reads the command inside `bash -c`, `sh -c`, `zsh -c`, `$(...)`,
backticks (including backticks nested inside backticks), `eval`, `exec`,
`env -S`, `xargs` and `find -exec`. Each of these counts as a level of nesting,
like `bash -c`. Shell nested more than four levels deep, such as `bash -c`
inside `bash -c` five times, is refused too, because Vera cannot check what
runs inside it.

Every here-document body and every here-string is read as a shell script,
whichever command receives it, and a here-document body is also read line by
line. So `rm -rf ~` in the body of `cat <<EOF`, or in `grep x <<< 'rm -rf /'`,
is refused, and each body counts as a level of nesting. The command is also
read as if it had no here-documents, so text after a `<<` is checked as
ordinary commands too. Run the deletion yourself if you mean it.

A here-document is refused when its delimiter holds an opening backtick, `$(`,
`${` or `$[` outside single quotes, or a quoted `-` right after `<<`, because
Vera cannot tell where the document ends. The delimiter ends at an unquoted `>`
or `<`, so `cat <<EOF>"$out"` is not refused.

A command whose nested scripts need more checking than a fixed limit is
refused, because Vera cannot check what runs inside them. The limit grows with
the length of the command.

Text after a `#` is read too, because bash can read that `#` as part of a word:
the command is checked once with each `#` as the start of a comment and once as
ordinary text. So a comment that holds `; rm -rf /` or `$(rm -rf /)` is
refused, except after an earlier comment with an unmatched quote, such as
`# don't`, which hides the later one from the second check.

The check sees through the shell's own words that come before a command: `!`,
`time` (with `-p` or `--`), `coproc` (with or without a name), `function` (with
its name), `if`, `while`, `then`, `do`, `{`, `command`, `env`, `exec` and
`eval`. So `time -p rm -rf /`, `coproc { rm -rf /; }`,
`function f { rm -rf /; }` and `! time rm -rf /` are refused. Any of these
words can be followed by an assignment or a redirect and then by another such
word, so `{ 2>/dev/null rm -rf /; }` and `time A=1 rm -rf /` are refused too.
An assignment before a command can be `A=1`, `A+=1` or `A[0]=1`, and a redirect
can name its descriptor with `{name}`, as in `{fd}>x rm -rf /`; the command
after either is checked. A subscript that holds a space, a tab, an operator
such as `;`, `|`, `&` or `(`, or an arithmetic expansion, such as
`A[1 + 1]=x rm -rf /`, is not read as an assignment, and a descriptor with a
subscript, as in `{a[0]}>x`, is not read as a redirect. Both follow the mode.

Bash 3.2 reads `time` after a `case` pattern's `)` as a program and later bash
reads it as a keyword, and bash in POSIX mode does not read `time -p` as the
keyword. The command is checked both ways, and a `cd` after such a `time` is
not trusted. A `#` after a `?`, `*`, `+`, `@` or `!` group, as in `!(true)#`,
is read both as a comment and as part of the word. A backslash and newline
inside `<<`, `<(` or `>(` join the operator, as bash does.

Program wrappers such as `/usr/bin/time`, `nohup`, `sudo` and `nice` are not
followed. `nohup rm -rf /` is not caught by this check and follows the mode.

The check reads only the literal text of the command and of the scripts it
wraps. It does not check code built from variables or command output, such as
`eval "$cmd"` or `eval "$(ssh-agent -s)"`, a script read from a file, or a pipe
into a shell such as `curl ... | sh`; those follow the mode. Commands like
`find . -name '*.tmp' -exec rm {} +` and `xargs rm < list` follow the mode too.

## Write outside the workspace

Start a new session with `--write-root <dir>` to name a folder outside the
workspace where `write` and `edit` run without asking or review:

```sh
vera --write-root /path/to/shared-assets
```

Repeat the flag for more folders, up to 16. Each one must already exist and
be a directory. Vera records its real path, so a symlink and a path with `..`
name the folder they reach. It refuses the filesystem root, your home
directory, a folder that contains your home directory, and a folder that
contains Vera's home at `~/.vera` or sits inside it, because those hold your
configuration and rules.

A root changes the file tools only. `write` and `edit` under it run as if it
were inside the workspace; `bash` commands that write there still follow the
mode and the [sandbox](sandbox.md), and reads, deletes, and other tools are
unchanged. A custom mode keeps its own rules, so a root adds no allow there.
A worktree of the same repository that is not under the workspace root is
outside every root: in auto a write there goes to the classifier, and in ask
it asks. A `permission_rules` allow does not skip either.

A rooted write still counts as outside the workspace for every rule. A deny
or ask in `permission_rules` that names the path wins, and so does anything
else that already refuses. A folder outside every root keeps its review or
ask, and `readonly` still refuses every write.

The roots are fixed when the session is created. `resume`, `vera -c`, a
branch, and a subagent keep them. The flag starts the session, so only a
session launched with it has roots: `vera -p`, `vera -c`, `resume`, `attach`,
and commands refuse the flag, and a conversation started inside the TUI or
the desktop app has none.

## Limit reads to some folders

Reads run without asking in every built-in mode, so the crow may read
anywhere on the ship. To keep it to the charts and the logbook, add a
[home rule](#write-a-home-rule) that asks about reads outside the workspace,
then start the session with `--read-root <dir>` for each folder the crow may
read freely. In Home `config.json`:

```json
"permission_rules": [
  { "when": { "verb": "read", "path_scope": "outside_workspace" }, "then": "ask" }
]
```

```sh
vera --read-root ~/charts --read-root ~/logbook
```

In ask and auto, reads in the workspace and under `~/charts` and `~/logbook`
run without asking, and a read anywhere else asks. With `"then": "deny"`, a
read anywhere else is refused, in every mode. The prompt from an ask offers only
Allow once and Don't allow.

A read root on its own changes nothing in the built-in modes, because they
already run reads without asking. It matters with a rule like the one above.

Repeat the flag for more folders, up to 16. The folder rules are the same as for
`--write-root`: each one must already exist and be a directory, and Vera records
its real path, so a symlink and a path with `..` name the folder they reach. It
refuses the filesystem root, your home directory, a folder that contains your
home directory, and a folder that contains Vera's home at `~/.vera` or sits
inside it.

A read under a root counts as inside the workspace for every rule, so a rule
with `path_scope: outside_workspace` does not match it. That covers the file
tools. A root in any other checkout of the session's repository counts as
inside for reads too.

A shell read such as `cat ~/rum/cellar.md` carries no path, so at the
permission check a `path_scope` rule does not see it and it follows the mode.
With the [sandbox](sandbox.md) on, the same rule also fences commands at the OS
level: they can read the workspace, the read roots and the folders listed in
[Fence shell reads](sandbox.md#fence-shell-reads), and any other read fails with
`Operation not permitted` instead of asking. With the sandbox off, or in
`full_access`, shell reads are not fenced.

Everything else about a root is unchanged. Writes, deletes and every other
action under it follow the mode as before, and a root adds no write access. A
rule that names a path still matches inside a root, so a deny on `~/.aws` still
refuses a read there. The built-in refusal to read secret files such as `.env`, `*.pem` and `id_rsa`
still applies. A read root adds no write access to the [sandbox](sandbox.md);
its folder is one of the folders commands may read under the fence.

Read roots and write roots are independent, and one folder can be both.

The roots are fixed when the session is created. `resume`, `vera -c`, a
branch, and a subagent keep them. The flag starts the session, so only a
session launched with it has roots: `vera -p`, `vera -c`, `resume`, `attach`,
and commands refuse the flag, and a conversation started inside the TUI or
the desktop app has none.

To add a folder to a conversation that is already running, use
[Linked folders](desktop.md#linked-folders) in the desktop app. A linked folder
works like the workspace, including reads, deletes and shell commands, so it
gives more than `--write-root`. Folders named with `--write-root` are listed
there too and can be removed.

## Write a home rule

`permission_rules` in Home `config.json` holds rules that apply beside
whichever mode is selected. A `when` takes the same fields as a rule in a
custom mode, including `path_scope`; see [Rule fields](#rule-fields). Here a
read of the cloud credentials is always refused, and reads under the logs
folder are allowed:

```json
"permission_rules": [
  { "when": { "verb": "read", "path": "~/.aws" }, "then": "deny" },
  { "when": { "verb": "read", "path": "/Users/me/logs" }, "then": "allow" }
]
```

A deny applies in every mode, including readonly, full access and your own
custom modes. An ask or allow applies only in ask and auto; the other modes
ignore those two and decide themselves.

Within the list, deny beats allow and ask beats allow whatever the order of
the entries. After the list, the selected mode's own rules and default decide.
An ask from this list cannot be remembered, and its prompt offers only
Allow once and Don't allow, beside the line to tell Vera what to do instead.

Paths are read as the filesystem sees them: `~`, `..`, and a symlinked folder
such as `/tmp` on a Mac name the same place they really point at. A shell
command that names a path a deny or ask rule covers is caught, so
`cat ~/.aws/credentials` and `cp ~/.aws/credentials .` are both refused by the
deny above. That check sees only a path written out in the command: one built
from a variable, a command substitution, or a relative path after `cd` is not
seen.

An allow here does not override Vera's built-in deny for secret files such as
`.env` and `id_rsa`, or its review or ask for a write or delete in a worktree
that is not under the workspace root.

A mistake in any entry stops the whole config from loading. Each `then` must
be `allow`, `ask` or `deny`, and a `path` must be absolute or start with `~/`.

## Answer a prompt

The prompt asks what the call does, such as `Save plunder.md in charts?` or
`Read the-map.md?`. When Vera cannot tell what a shell command does, it names
the program, as in `Run curl?`, or asks `Run this command?`. The command
itself shows under the question.

| Answer | Effect |
|---|---|
| 1 Allow once | Runs this call only. |
| 2 Allow for this chat | Runs this call and allows calls like it for the rest of the session. It appears only when Vera can propose a grant. |
| 3 Always allow | Runs this call and saves an allow rule that applies in every session. It appears only when Vera can propose a grant. |
| 4 Allow, and switch to Approve for me | Runs this call and switches the session to Approve for me. It appears in ask only, when Approve for me is available, and never on a subagent's call, an ask from `permission_rules`, a classifier denial that asks or a desktop Chat tab. |
| 5 Don't allow | Refuses this call. Escape does the same. |

Answers are numbered from 1 in the order they are shown. An answer that is
left out leaves no gap in the numbers. The answer labels do not describe the
saved scope; **Review granted permissions** shows the rule.

A web fetch or download grant names the host. Allow for this chat and Always
allow on one of those calls remember that host only, so a fetch from another
host still asks. A saved rule that names only the operation, without a host,
still matches every host.

When the call comes from a subagent, when the ask comes from
`permission_rules`, and when a classifier denial asks, the prompt offers only
Allow once and Don't allow. A subagent's prompt and a classifier denial have
no line to tell Vera what to do instead.

A bash command Vera cannot identify offers no reusable approval, even when it
is mixed with a command Vera can identify; you can allow the call once. An old
grant or saved permission broad enough to match an unidentified bash command
no longer allows anything, though it remains listed so it can be removed.
Legacy unscoped `unknown` entries without a tool are still dropped on load.
Permissions that cannot match such a command remain in effect.

Some commands also offer only Allow once and Don't allow in ask, and no saved
answer covers them:

- A program name taken from a variable or a substitution, such as `$SHELL git`.
- A redirect to a target Vera cannot resolve, such as `> $OUT` or `> *.log`.
  `>|`, `<>` and a redirect on a here-document line count as writes.
  A saved redirect permission that names no file no longer allows any write,
  though it remains listed.
- A command that runs another command: `eval`, `source`, `.`, `exec`, `xargs`,
  `sudo`, `doas`, `su`, `nohup`, `nice`, `timeout`, `/usr/bin/time`, `stdbuf`,
  `setsid`, `watch`, `find -exec` and `-execdir`, `fd -x`, `dash -c`,
  `direnv exec`, `mise exec`, `mapfile -C` and similar.
- A shell program run with a script file, stdin or a here-string, such as
  `bash ./build.sh`, `echo x | sh` or `bash <<< x`. A literal `bash -c`, `sh -c`
  or `zsh -c` offers the reusable approval of the command inside it, such as
  `make` for `bash -c 'make test'`, and never one for the shell.
- A `find` or `fd` argument that could turn into a flag, such as `\-exec`,
  `"$A"` or `*`. A quoted variable after `-name` and similar is fine. So is an
  unquoted glob after `-name`, `-path` and similar when no flag name such as
  `-exec` or `-delete` can match it, as in `find . -name *.log`. `find . -name *`
  is not, because a file named `-delete` in the folder would become a flag.
- A variable the shell evaluates: `${X@P}`, `${X@E}` and `${!X}`. The first two
  run or expand what the variable holds, and the last reads the variable it
  names. `${X}`, `${X@Q}` and the name lists `${!P*}` and `${!A[@]}` are plain
  reads.
- A `bash`, `sh` or `zsh` script or option taken from a variable or a
  substitution, such as `bash -c "$CMD"`.

The same holds for these:

- A `git` command that skips hooks or starts a program the command line names:
  `git commit --no-verify` and `-n`, `git push --no-verify`, any `git -c`,
  `--config-env` or `--exec-path`, `--upload-pack`, `--receive-pack` and
  `--exec` on `fetch`, `pull`, `push` and `ls-remote`, `-u`, `-c`, `--template`
  and `--config` on `clone`, and a remote written `ext::...` or `fd::...`. Git
  accepts a shortened long option, so a start such as `--receive` counts. A
  saved `git.push`, `git.fetch`, `git.pull`, `git.clone` or `git.commit`
  permission covers none of these.
- A `git` command run in another repository: `git -C`, `--git-dir` or
  `--work-tree` naming a place outside the workspace, or a `cd` there first. It
  is not a routine read or commit, because that repository's config can name
  programs git runs, even for `git status`.
- A `git` subcommand the shell may change, such as `git {push,--force} commit`,
  or a `git commit` or `git push` argument that could become a flag, such as
  `$FLAGS` or `"$BRANCH"`. A quoted message after `-m` is fine.
- A program named by a path, such as `./cat` or `/usr/local/bin/git`. Only a
  name directly in `/bin`, `/sbin`, `/usr/bin` or `/usr/sbin` counts as that
  program, so `/usr/bin/git status` is judged as `git status`. Deny rules naming
  a path-qualified program still apply.
- A script that changes what a name may run: `export`, `alias`, `source`,
  `hash`, `read`, `unset`, a function definition, a variable assignment, a
  `for` loop over an all-uppercase name that is not accepted below, such as
  `for PAGER in ...`, or `env` with an option. A `for` loop over a name with
  a lowercase letter, such as `for f in a b`, is not a change. Only `COLUMNS`, `CI`, `FORCE_COLOR`, `LANG`, `LINES`, `NODE_ENV`,
  `NO_COLOR`, `RUST_BACKTRACE`, `TERM`, `TZ` and any `LC_*` name, set to a
  literal value before a command or after `env`, are accepted. Other names,
  such as `FOO` or `PATH`, are not. `PAGER` and `GIT_PAGER` set to `cat` or to
  nothing, and `DEBUG` set to nothing, `0`, `1`, `true` or `false`, are accepted
  the same way.

Backslashes are removed before flags and paths are checked. Backticks inside
`${...}` and in a here-document with an unquoted delimiter are read as
commands.

A write or delete inside a `.git` folder asks in ask and is reviewed in auto.
An `allow` rule in `permission_rules`, or a saved permission that names the
path, can allow it.

This applies to the whole call when one of its parts is like this. `env`,
`command`, `builtin` and the `time` keyword do not count: the command after
them is judged. Neither does `bash -c`, `sh -c` or `zsh -c` with a literal
script: the command inside is judged. These limits change only grants, saved
answers and routine allows in ask and auto. Readonly judges a command by what
it does, so a read stays allowed under them. The one exception is a variable
that picks the program or code that runs: an assignment, `env` word or `for`
loop naming `PATH`, `BASH_ENV`, `ENV`, `LD_*`, `DYLD_*` or `GIT_*`, or any
variable other than a display one such as `LC_ALL` set for `git`, `npm`, `pip`,
`rg` or a shell. Readonly refuses a command with one of those. The `PAGER`,
`GIT_PAGER` and `DEBUG` settings accepted above are not refused. `FOO=bar ls`
stays allowed. Deny rules and
allow rules in `permission_rules` apply as before.

A prompt warns `Deleted files don't go to the Trash.` when the call includes a
delete action, and `This is outside the repo folder.` when it includes a
write outside the workspace. A delete outside the workspace alone gets only
the first warning; both appear only when separate actions include a delete and
an outside write.

The terminal shows the folder a file call lands in under the question, and
keeps every answer visible in a short window by giving up that line, the key
hints and then the space above the answers before it cuts an answer. On the
desktop a non-shell call keeps the folder in `Show details`, a shell command
is always visible, and the question sits on its own line.

In the terminal, Tab opens the line to tell Vera what to do instead; on the
desktop, the card has the field below its answers. Enter refuses the call and
passes what you typed to Vera; Escape or Tab goes back to the answers.

To see or remove what the grant answers allowed, open Ctrl+P and choose
**Review granted permissions**.

An approval waits 60 seconds, even with a TUI or desktop open, in a
top-level session or a subagent. When it expires the call does not run, the
prompt or card closes, and Vera receives `Tool approval timed out.` and carries
on with the turn. An answer that arrives after that is ignored. A headless run
such as `vera -p` or an SDK run refuses a prompt at once instead of waiting.
No setting changes the 60 seconds.

## Write a custom mode

A custom mode is a named list of rules in Home `config.json`. Here the crow may
read anything and write its log, may never push the stolen charts, and asks
about the rest:

```json
"permission_modes": {
  "crows-nest": {
    "default": "ask",
    "rules": [
      { "when": { "operation": "git.push" }, "then": "deny" },
      { "when": { "verb": "read" }, "then": "allow" },
      { "when": { "verb": "write", "path_scope": "workspace" }, "then": "allow" }
    ]
  }
}
```

Select it with `/permissions crows-nest`.

Each action takes the first rule that matches; if none match, it gets
`default`. When one tool call is several actions (a fetch is both a web
operation and a read of a URL), the strictest answer wins.

A custom mode starts empty. It does not copy the `.env` rule or anything else
from the built-in modes, so add what you want to keep.

### Rule fields

A `when` must name at least one field, and every field it names must match.

| Field | Matches |
|---|---|
| `tool` | A tool name, such as `bash` or `web_fetch`. |
| `verb` | `read`, `write`, `delete`, or `unknown`. |
| `path` | That absolute path or anything under it. |
| `path_glob` | The file name; `*` matches any run of characters. |
| `host` | The website a URL points at, such as `github.com`. `*.github.com` matches its subdomains but not `github.com` itself. |
| `path_scope` | `workspace` or `outside_workspace`. A write under a declared write root counts as `outside_workspace`. A read under a declared read root counts as `workspace`. |
| `operation` | An operation such as `git.push`, or a prefix ending in `*` such as `git.*`. |
| `executable` | A shell command name, such as `make`. |

`then` is `allow`, `ask`, `review`, or `deny`. A mode that uses `review`
anywhere needs a `reviewer_profile` naming an entry in `reviewer_profiles`.

Operations you can name: `agent.close`, `agent.inbox`, `agent.message`,
`agent.roster`, `agent.spawn`, `data.read`, `data.write`, `extension.storage.read`,
`extension.storage.write`, `function.call`, `git.clone`, `git.commit`, `git.fetch`,
`git.ls_remote`, `git.pull`, `git.push`, `git.remote_update`, `memory.write`,
`process.kill`, `process.read`, `web.download`, `web.fetch`, `web.search`.

`data.read` covers reads of structured data Vera keeps, such as Arc tasks; ask,
auto and readonly run them without asking by default. `data.write` covers Arc
writes, including publishing a task and recording a session. Auto runs them
without review, ask asks, and readonly refuses them by default. A saved approval
for one of these tools does not approve another. A home deny or ask rule can
still stop or ask about a call in auto.

An extension tool that writes only the extension's own data can declare
`permissionOperation: "extension.storage.write"`. Ask and auto run it without
asking, and readonly refuses it. A tool that only reads the extension's own
data can declare `extension.storage.read`, which runs without asking in ask,
auto and readonly. Either one needs the tool's name in the manifest's
`unreviewed_tools` list, and `/extension install` shows that list before you
enable the extension. Installing the extension is the consent.

In auto mode, the first time one of these tools from an extension you
installed runs, the transcript shows a muted line such as "crow.tools ran
shanty_write without review." It shows once per extension in each home.
Extensions included with Vera do not show it. To stop an extension's tools
from running, turn the extension off in `/extensions`.

The other operations above belong to Vera. An extension you install that
declares one of them fails to load, and `/extensions` shows it as `failed`
with the reason once the host has restarted. An extension may name an
operation of its own, such as `crow.shout`; ask asks and auto reviews it.
Once the classifier allows it, auto runs that operation for the rest of the
conversation without review.

> [!WARNING]
> A mistake in any custom mode stops the whole config from loading. Mode names
> use lowercase letters, digits, `-`, and `_`. A custom mode cannot replace a
> built-in one.

### Deny a whole tool

A rule whose `when` names only `tool` and whose `then` is `deny` removes that
tool from the session's offered list as well as refusing every call:

```json
"permission_rules": [
  { "when": { "tool": "note_patch" }, "then": "deny" }
]
```

A new session starts without that tool. An open session keeps the list it
started with, but the rule still refuses its calls immediately. Removing the
rule reaches new sessions; an open session keeps the tool unavailable until it
ends. Add any other field, such as `path` or `host`, and the rule decides
matching calls without removing the tool from the offer.

A `deny` from a mode's own rules, including readonly, refuses calls without
removing the tool from the offer. Only a home `permission_rules` entry that
names a tool and denies it changes the offered list. `resume` reads the current
config again, so a resumed session resolves its offered list from the rules and
enabled tools in place when it resumes. A child session inherits the parent's
unavailable tools, even when the config changed after the parent started.

### Websites

`host` lets a rule name a website. On shore leave the crow may download
from GitHub without asking, and the navy is refused outright:

```json
"permission_modes": {
  "shore-leave": {
    "default": "ask",
    "rules": [
      { "when": { "host": "royal-navy.example" }, "then": "deny" },
      { "when": { "operation": "web.download", "host": "github.com" }, "then": "allow" },
      { "when": { "operation": "web.download", "host": "*.github.com" }, "then": "allow" },
      { "when": { "verb": "read" }, "then": "allow" }
    ]
  }
}
```

Put a host `deny` before any rule that would allow the same request.
Write international names in their `xn--` form, without a port or path.

A host rule checks the address Vera asked for. A redirect to another site
is not checked again, and shell commands such as `curl` are not covered.
