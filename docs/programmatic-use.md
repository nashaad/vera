---
title: "Use Vera from scripts"
description: "Run a prompt, exchange structured messages, or export saved work."
---

# Use Vera from scripts

Use the command line for one-off prompts and exports. Use `vera stdio` to
control a hosted conversation through JSON messages. For application code,
see the [embedded SDK](embedded-sdk-reviewer.md) or
[Python workflows](python-workflows.md).

## Send a single prompt

Print mode sends a prompt from the terminal. Add `--prompt-only` for a request
containing only Vera's identity prompt and your message, with no tools:

```sh
vera -p "Summarize this text" --prompt-only
```

Print mode loads the extensions in the home's `config.json` `extensions` list,
and a model-call extension such as telemetry sees its calls. Other extension
hooks, tools and commands do not run in print mode. An extension that fails to
load ends the turn with an error naming it, and the model is not called.

### Choose the model and effort for one run

`--model` selects a model from your library for this turn. `--effort` overrides
its reasoning effort for this turn; the selected model must support that level.
If `--effort` is omitted, no per-run effort override is applied.

```sh
vera -p "Count the pirate crow's feathers." --model "provider/model" --effort low
```

Replace `provider/model` with a model ID from `vera library list`.

### Choose a minimal startup

| Flag | Effect |
| --- | --- |
| `--bare` | Omit model-side extensions, repo instructions, memory, and scratch context. Client UI extensions remain available. |
| `--prompt-only` | Send only the identity prompt and user message, with no tools. |

Both also work without print mode. The selected startup mode is saved with
the conversation and restored on resume.

## Read a named session's history

Read pages from newest to oldest. Entries within each page are oldest first.
The session belongs to this `Vera` instance and remains available until it closes.

```ts
import { Vera } from "vera";

const vera = await Vera.create();
const crow = vera.agent({ name: "lookout", instructions: "Watch the horizon.", tools: [] });
await crow.run("Chart the island.", { session: "voyage" });
for await (const page of vera.history("voyage")) {
    for (const entry of page) console.log(entry);
}
await vera.close();
```

## Exchange JSON messages

`vera stdio` connects to the resident host and exchanges one JSON object per
line. Start a new conversation, attach to a live one, or resume saved work:

```sh
vera stdio
vera stdio --attach <agent-id>
vera stdio --resume <session-id|path>
```

On attach and resume, `vera stdio` sends the latest page of the conversation as
one `history` message. When its `page.hasMore` is true, older entries are on
disk; ask for the page before `page.olderBefore` with a `history_page` request:

```text
{"type":"history_page","request_id":"page-1","before":"<page.olderBefore>"}
```

The reply is a `history_page` message with the same `request_id`, or
`history_page_failed` with a `reason`. Send one page request at a time; a second
request while one is open fails with reason `busy`. A client that stops reading
falls behind, is disconnected, and can attach again.
Its entries include `{ "kind": "reasoning", "text": "..." }` for saved
readable reasoning summaries, in their original transcript order. Provider
signatures and encrypted reasoning are not included.
Clients should skip unrecognized history entry kinds and reject malformed
entries whose kind they know.

Ask how many background commands the attached conversation is running with a
`read_background_command_count` request:

```text
{"type":"read_background_command_count","request_id":"count-1"}
```

The reply is a `background_command_count` message with the same `request_id` and
a `count`. When the count cannot be read, the reply has no `count`.

The exchange includes prompts and responses to UI requests. This is the
message shape, with omitted fields shown as ellipses:

```text
{"type":"prompt","content":"Review this file"}
{"type":"ui_request",...}
{"type":"ui_response","requestId":"...","response":{...}}
```

A session started with `--unattended` has nobody to answer its requests, so the
host answers them itself. A `user_question` is cancelled, a `tool_approval` is
denied, and a `configuration_required` is answered `unavailable`. With
`--answer-timeout SECONDS`, the host waits that long for a client's answer first.
A tool approval waits at most 60 seconds, the engine's own limit. Each
`ui_request` then carries `timeoutMs`, the wait in milliseconds, when the
attachment negotiated `session.unattended.v1`. Without a timeout, the answer
is sent at once and `timeoutMs` is `0`. The setting is fixed when the session
is created, kept on resume and branches, and passed to every subagent. Requests
still appear as updates, so a client can log them.

```text
vera stdio --unattended --answer-timeout 30
{"type":"prompt","content":"Find the treasure map, matey"}
{"type":"ui_request","requestId":"...","request":{"type":"tool_approval",...},"timeoutMs":30000}
{"type":"ui_request_closed","requestId":"..."}
```

The first message is `stdio_attached`; its `capabilities` list names the host
features available through this attachment at attach time. To take a queued
prompt back for editing, send `withdraw_queued_prompt` with a `requestId` only
when that list contains `prompt-queue.withdraw-correlated.v1`. The matching
`prompt_withdrawn` reply repeats the `requestId`, the prompt `content`, its
`attachmentIds` and, when another session sent the prompt, its `sourceAgentId`.
A refusal arrives as a `notice` with the same `requestId`.
Without the capability, `vera stdio` rejects the command with `stdio_rejected`
instead of risking a withdrawal it cannot match to a result. An attachment that
cannot check the capability and send in one step is rejected the same way. The
list is a snapshot; if the attachment reconnects to an older host, the command
is still rejected rather than sent uncorrelated.

When `agent.session-path.v1` is in that list, `stdio_attached` also carries
`session_id`, and a durable session carries `session_path`, its absolute
session file. Pass that path to `vera stdio --resume` to continue the same
session later. The file may not exist until the session's first prompt. An
ephemeral session has no `session_path`.

Updates carry extra fields when the matching capability is in that list:

- `agent.turn-result.v1` adds `finalText` to `turn_finished`, the text of the
  final assistant message. It also adds `requestId`, the ID of the prompt that
  started the turn, and `joinedRequestIds`, the IDs of prompts that joined the
  turn while it ran.
- `agent.tool-call-ids.v1` adds `toolCallId` to `tool_started` and
  `tool_finished`, so parallel calls to the same tool can be paired.
- `agent.tool-truncation.v1` adds `truncation` to `tool_finished` when the
  output was shortened. It holds `originalBytes`, `retainedBytes` and, when the
  full output was kept on disk, `spillPath`.
- `agent.subagent-name.v1` adds `agentName` to `tool_finished` for a `subagent`
  call that named an agent.

A field is omitted when there is nothing to report.

## Export a conversation

Export the active conversation branch as Markdown:

```sh
vera export ~/.vera/runtime/sessions/<session-id>.jsonl
```

Add `--format json` for the same user-facing transcript as versioned JSON.
Output goes to stdout; redirect it to save a file. Export does not modify the
conversation or workspace.

To print only the latest saved assistant text entry on the active branch:

```sh
vera export quiet-reef:7e3d --last-reply
```

Use a session name from `vera ls --all`, a session UUID, or a session-file
path. A name needs a running host and must be unambiguous across its listing.
A UUID can also name a file in the current Vera home's session directory when
the host is stopped. A path works without the host. An existing path takes
precedence over a session name; use the UUID when both have the same name.
The reply is written as saved, without an added newline. The saved entry can be
older than a turn that is still running. A missing session or a branch with no
reply is an error.
`--last-reply` cannot be combined with `--format`.

## Inspect a recorded request

```sh
vera inspect ~/.vera/runtime/sessions/<session-id>.jsonl
```

This prints the latest recorded provider-neutral request: system prompt,
model-visible messages, and offered tools. It is not the provider's wire
payload. The request is saved when a turn ends. During a running turn this
prints the previous turn's request; during a session's first turn there is
none yet.

> [!WARNING]
> The export can contain repo files, tool results, prompts, and private
> reasoning from earlier messages. Treat it as sensitive local data.
