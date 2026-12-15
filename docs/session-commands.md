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
| `--name NAME` | The session's name, as shown by `vera ls` and `vera session list`. |
| `--permission-mode MODE` | The approval mode, as in `vera -p`. |
| `--agent NAME` | An agent definition to run as. |

If no host is running, `start` starts one. If the host refuses the name, the
session still exists: `start` prints its id, then the reason, and exits 1.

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
are kept by default; `--queue send` sends them next and `--queue clear`
removes them.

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
subagents, background commands and queued prompts, and the open question or
approval if there is one. A session counts as working from the moment it
accepts a prompt that will start a turn, so `status` right after `send` never
reads idle.

```sh
vera session list
vera session list --workspace ~/voyage
```

`list` prints one line per live session, separated by tabs: its agent id,
state, workspace and session name (the one set with `--name`, shown as TITLE
by `vera ls`).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done. |
| 1 | The command failed, for example nothing was waiting for an answer. |
| 2 | The command line was not valid. |
| 4 | No live session has that id. |

Wherever a command takes `<agent-id>`, the session's name, its handle (the
AGENT column of `vera ls`) or a unique start of its id works too. A name
that more than one session shares exits 1 and lists their ids.

A command that hears nothing from the host within 10 seconds gives up and
exits 1. `compact` waits up to 10 minutes for the compaction to finish.
