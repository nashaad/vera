---
title: "Drive a session from the command line"
description: "Start a session, send prompts, answer its questions and read its state, one command at a time."
---

# Drive a session from the command line

`vera session` drives a live session one step at a time. Each command finds
the resident host, does one thing, prints one short answer and exits. The
session keeps running in the host between commands, so a script or another
agent can steer it without holding a window open. You can watch or join the
same session in the TUI or the desktop app at any time.

For a stream of JSON messages from one long-running process, use
[`vera stdio`](programmatic-use.md#exchange-json-messages) instead.

## Start a session

```sh
vera session start --workspace ~/voyage --model deepseek/deepseek-flash --effort high --name lookout
```

`start` creates a durable session and prints its agent id. Every flag is
optional:

| Flag | Meaning |
| --- | --- |
| `--workspace DIR` | The folder the session works in. Defaults to the current folder. |
| `--model MODEL` | A model from your library (`vera library list`), by `provider/model` or its short name. |
| `--effort LEVEL` | The reasoning effort for that model. |
| `--name NAME` | The session's title, as shown in the TITLE column of `vera ls` and by `vera session list`. |
| `--permission-mode MODE` | The approval mode, as in `vera -p`. |
| `--agent NAME` | An agent definition to run as. |

If no host is running, `start` starts one. A title that a live session
already has is refused before anything starts: `start` names that session and
exits 1. If the host refuses the name for another reason, the session still
exists: `start` prints its id, then the reason, and exits 1.

## Send a prompt

```sh
vera session send <agent-id> "Chart the reef north of the cove."
vera session send <agent-id> --file orders.md
echo "Count the barrels." | vera session send <agent-id> -
```

`send` prints `started` when the session was idle and the prompt began a
turn, or `queued` when the prompt waits behind the current turn. The prompt
is sent exactly as given. When the session refuses the prompt, for example
because no model is selected, `send` prints the reason to stderr and exits 1.

## Answer a question or an approval

When a session asks you something, `status` shows it with its request id.

```sh
vera session answer <agent-id> approve
vera session answer <agent-id> deny --notes "Not the powder room."
vera session answer <agent-id> underscore
vera session answer <agent-id> --text "Use the old map."
```

- `approve` allows that one tool call. `deny` refuses it, with optional
  `--notes` the session reads.
- For a question, give a choice by its id or its label. `--notes` adds a
  remark to the choice. `--text` gives your own answer when the question
  allows one.
- A question whose choices are named `approve` or `deny` takes those words
  as choices.
- `--request ID` answers only if that request is still the open one, so an
  answer meant for an earlier question is not given to a later one. Give the
  id as `status` prints it, or its start.

`answer` fails when nothing is waiting for an answer.

## Stop a turn

```sh
vera session interrupt <agent-id>
vera session interrupt <agent-id> --queue send
```

`interrupt` stops the current turn. The session stays live. Queued prompts
are kept by default and held until someone sends them; `--queue send` sends
them next and `--queue clear` removes them. With `--queue send`, `interrupt`
returns once the host has released them, so a `wait` right after it waits for
those prompts.

## Switch the model or effort

```sh
vera session model <agent-id> --model openai-codex/gpt-6.1-terra --effort xhigh
```

`--model` takes a model from the session's library (`vera library list`), by
`provider/model` or by its short name; any other model is refused. The change
applies to this session only, from its next turn. Your default model is not
changed.

## Compact the context

```sh
vera session compact <agent-id>
```

`compact` summarizes the older part of the session's context now, instead of
waiting for it to fill. It waits for the result and prints
`compacted before=TOKENS after=TOKENS`, or `not_needed` when there was
nothing to compact. Any other outcome, such as `busy` or `unavailable`, goes
to stderr with its reason and exits 1.

## Rewind to an earlier prompt

```sh
vera session rewind <agent-id> --list
vera session rewind <agent-id> 3
vera session rewind <agent-id> last
```

`--list` prints one line per prompt you sent, oldest first: its number, its
time and its first 200 characters. `rewind N` removes prompt N and
everything after it from the conversation; `last` removes the most recent
prompt. Files the session changed stay as they are. The removed prompt is
printed in full, so you can edit it and send it again with
`vera session send <agent-id> -`. A session that is working refuses the
rewind; interrupt it first.

## Read a session's state

```sh
vera session status <agent-id>
```

`status` prints one line: whether the session is idle, working or waiting
for you, how much of its context is used, what it has spent, its running
subagents, background commands and queued prompts, and the open question,
approval or configuration request if there is one. On an idle session,
`held=N` counts the queued prompts that wait to be sent, as after `interrupt`,
and `error=` gives the error that ended the last turn. A session counts as working from the moment it
accepts a prompt that will start a turn, so `status` right after `send` never
reads idle.

```sh
vera session list
vera session list --workspace ~/voyage
```

`list` prints one line per live session, separated by tabs: its agent id,
state, workspace and title (the one set with `--name`, shown as TITLE
by `vera ls`).

## Wait for a session

```sh
vera session send lookout "Chart the reef" && vera session wait lookout
```

`wait` blocks until the session is idle, has a turn that failed, has an
approval, question or configuration request open for you, or closes. It returns at once when the session already needs you. Then
it prints the same line as `status` (for `gone` it prints only the "No live
session" message on stderr, and for `timeout` the line appears only when the
last read succeeded), and its exit code says what happened:

| Code | Outcome | Meaning |
| --- | --- | --- |
| 0 | idle | Not working, with no queued prompts other than held ones. |
| 3 | waiting | An approval, question or configuration request is open. |
| 4 | gone | The session closed, or no live session has that id. |
| 5 | timeout | Nothing happened before `--timeout` ran out. |
| 6 | failed | Not working, and the last turn ended in an error. |

A configuration request asks for a setting, such as a model for subagents.
`answer` does not take one: open the session in `vera` to choose it.

Background commands and subagents do not count as working, so a session
running them can be idle; `status` shows both counts. A finished turn that
starts a queued prompt keeps the session working, so `wait` keeps going.
Held prompts do not run on their own, so they do not keep `wait` going.

```sh
vera session wait lookout --timeout 10m
```

`--timeout` takes a whole number from 1 with an optional unit: `s` for
seconds (the default when no unit is given), `m` for minutes or `h` for
hours. The longest wait is 24 hours. The default is 1 hour. Any other value
exits 2.

If the host restarts during a wait, the wait reconnects to the new host and
carries on. If no host is back within 30 seconds, it exits 1. A wait that
finds no host when it starts exits 1 at once. A planned restart cuts short the
turn that was running, and so does a crash that ends the session process. The
session then comes back idle and the wait exits 0 without that turn's reply.

## Read the reply

```sh
vera session wait "$id" && vera export "$id" --last-reply
```

`vera export --last-reply` prints the last reply the session saved. It takes
the agent id, the session's handle or its title. After a
`wait` that exits 6 it can be a reply from an earlier turn, since the failed
turn may not have written one. See
[Export a conversation](programmatic-use.md#export-a-conversation).

## Close a session

```sh
vera close "$id"
```

`vera close` takes the agent id, the handle or the title. It ends the session's agent and discards its queued prompts. The
session stays on disk, and `vera resume <id>` opens it again; `vera resume`
takes the full id or the session file's path. After a
close, every `vera session` command for that id exits 4.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done. |
| 1 | The command failed, for example nothing was waiting for an answer. |
| 2 | The command line was not valid. |
| 3 | `wait`: an approval, question or configuration request is open. |
| 4 | No live session has that id. |
| 5 | `wait`: the `--timeout` passed before the session needed you. |
| 6 | `wait`: the last turn ended in an error. |

A closed session is not reopened: every command that takes `<agent-id>`
exits 4 for it. Open it again with `vera` first.

Wherever a command takes `<agent-id>`, the exact id, the session's handle (the
AGENT column of `vera ls`), a unique start of its id or its title works too,
tried in that order. A session Vera creates has an id such as
`sable-delta-5e6dd43d8a1f4c2e`: a nickname and 16 hex characters, and that id is
also its handle, so `sable-delta-5e6d` or just `sable-delta` finds it when
nothing else starts the same way. A session you gave an id yourself keeps that
id and gets a handle such as `quiet-reef:7e3d`, and sessions from earlier
versions keep their UUID ids and handles. `/rename` changes only the title.
Titles are compared by their first 80 characters, as lists show
them. `vera session` and `vera close` look only at live sessions; `vera export`
and `vera block` also find closed ones, which keep their handle, so a title
reused after a close can match more than one there. A title that more than one session shares, as after a
`/rename`, exits 1 and lists each title with its id.

The commands work with a host of any Vera build that speaks a compatible
protocol, such as a newer host or one started from another install. A host
outside that range exits 1 with both protocol versions.

A command that hears nothing from the host within 10 seconds gives up and
exits 1. `compact` waits up to 10 minutes for the compaction to finish.
