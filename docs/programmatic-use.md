---
title: "Use Vera from scripts"
description: "Run a prompt, exchange structured messages, or export saved work."
---

# Use Vera from scripts

Use the command line for one-off prompts and exports. Use `vera stdio` to
control a hosted conversation through JSON messages, or
[`vera session`](session-commands.md) to steer one a command at a time. For application code,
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

## Drive a session in the resident host

```ts
import { Vera } from "vera";

const host = await Vera.connect();
const lookout = await host.start({ workspace: "/home/crow/voyage", name: "lookout" });
await host.send(lookout, "Chart the reef and mark the wrecks.");
const { outcome, status } = await host.wait(lookout, { timeoutMs: 600_000 });
```

`Vera.connect()` uses the resident host that `vera` runs for the current Vera
home. It does not start one, and it throws when no host is running. The
session keeps running after the script exits, and the terminal UI can attach
to it.

`timeoutMs` defaults to one hour and must be above 0 and at most 24 hours. An
aborted `signal` rejects the wait and leaves the session running. `wait`
returns one of the outcomes `idle`, `failed`, `waiting`, `gone` or `timeout`,
with the same rules as `vera session wait`
([wait for a session](session-commands.md#wait-for-a-session)). `status` is
absent for `gone` and may be absent for `timeout`.

A name that a live session already has as its title throws an error and
starts nothing. If the host refuses the name for another reason, the session
still starts and `start` throws a `SessionNameError` whose `agentId` is the
running session.

Pass agent ids only, as returned by `start` or shown by `vera session list`.

## Exchange JSON messages

`vera stdio` connects to the resident host and exchanges one JSON object per
line. Start a new conversation, attach to a live one, or resume saved work:

```sh
vera stdio --workspace ~/voyage --agent lookout --unattended
vera stdio --attach <agent-id>
vera stdio --resume <session-id|path>
```

### Flags

Flags for a new session create the session with the host. A malformed command
line is refused before the host is started. Names the host has to look up, such
as the agent and the model, are checked when it creates the session.

| Flag | Effect |
| --- | --- |
| `--workspace DIR` | The folder the session works in. Defaults to the current folder. It must exist. |
| `--permission-mode MODE` | Approval mode: `readonly`, `ask`, `auto`, `full_access`, or the name of a custom mode in the home's `permission_modes`. Omitted, the home's `approval_mode` applies. |
| `--lifetime ephemeral\|durable` | Whether the session is saved to a session file. An ephemeral session has none. |
| `--startup-profile MODE` | `default`, `bare` or `prompt_only`, as `vera --bare` and `vera --prompt-only` select. |
| `--write-root DIR` | A folder the session may write in. Repeat the flag for more folders. |
| `--read-root DIR` | A folder outside the workspace the session may read. Repeat the flag for more folders. |
| `--agent NAME` | The agent definition the session starts on. |
| `--model NAME` | A model from your library. Give a library name or `provider/model`. |
| `--effort LEVEL` | A reasoning effort the model offers. It overrides the agent's effort. |
| `--unattended` | The host answers the session's requests itself. See [Unattended sessions](#unattended-sessions). |
| `--answer-timeout SECONDS` | How long the host waits for a client's answer. Needs `--unattended`. |
| `--turn-deadline SECONDS` | Aborts any turn that runs longer than this, waiting for answers included. See [Session limits](#session-limits). |
| `--max-tool-calls N` | Caps the tool calls the session may make, subagents included. See [Session limits](#session-limits). |
| `--max-spend USD` | Caps the estimated model spend of the session, subagents included. See [Session limits](#session-limits). |
| `--attach <agent-id>` | Attach to a live session instead of creating one. |
| `--resume <session-id\|path>` | Resume a saved session by its ID or session file path. |
| `--home DIR` | The Vera home to use. |

`--write-root` and `--read-root` repeat. Every other flag may be given once.
A repeated flag is an error, as is a flag without a value, an unknown flag, and
a `--lifetime` or `--startup-profile` value outside the list above. Each error
names the flag and exits with status 1, with nothing written to stdout.

`--permission-mode` checks only that its value is a well-formed mode name. A
name that is neither a built-in mode nor a custom mode in the home's
`permission_modes` starts the session anyway. Every tool call in it is then denied with the reason
`Permission mode X is unavailable.`

`--attach` and `--resume` cannot be combined with each other. Every flag except
`--home` applies only to a new session, so `--attach` and `--resume` reject
the rest, including `--agent`, `--workspace` and `--unattended`.

`--answer-timeout` needs `--unattended`. Its value is a whole number of seconds
from 1 to 86400.

`--turn-deadline` takes a whole number of seconds from 1 to 86400. `--max-tool-calls`
takes a whole number above zero. `--max-spend` takes a decimal amount in US
dollars above zero, such as `2` or `0.50`, with no exponent, sign or currency
symbol. Each takes one value and applies only to a new session.

An unknown `--agent` fails the create with a message naming the agent. An
unknown `--model` fails it with a message that the model is not in your model
library. An effort the chosen model does not offer fails it with a message
naming the effort. In each case no session is left behind.

`--home DIR` sets the home for that process only. The directory is resolved
against the current folder. Vera never falls back to the default home when
`--home` is given, and it does not read the default home's configuration. An
empty value is an error.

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

Read the bytes of an image attached to the conversation with a
`read_image_attachment` request. `attachment_id` is the `id` of an attachment in
a prompt, a history entry or an `image_attached` reply:

```text
{"type":"read_image_attachment","request_id":"image-1","attachment_id":"<id>"}
```

The reply is an `image_attachment` message with the same `request_id`, the
`attachment_id`, a `media_type` and the file in `data_base64`. Otherwise it is
`image_attachment_read_failed` with a `reason`: `not_found` (this conversation
has no such attachment), `missing_file`, `too_large`, `unavailable`, or `busy`.
Four reads can be open at once. The request needs the `agent.image-read.v1`
capability.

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

### Unattended sessions

A session started with `--unattended` has nobody to answer its requests, so the
host answers them itself. A `user_question` is cancelled, a `tool_approval` is
denied, and a `configuration_required` is answered `unavailable`. With
`--answer-timeout SECONDS`, the host waits that long for a client's answer first.

When the attachment negotiated `session.unattended.v1`, each `ui_request`
carries `timeoutMs`: the wait in milliseconds, or 0 when there is no timeout.
A tool approval waits at most 60 seconds, the engine's own limit, so its
`timeoutMs` is the shorter of the two. Without a timeout the answer is sent at
once. The setting is fixed when the session is created, kept on resume and
branches, and passed to every subagent. Requests still appear as updates, so a
client can log them.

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

### Session limits

`--turn-deadline`, `--max-tool-calls` and `--max-spend` set work limits on a
session. The limits are set when the session is created and stored with it.
They apply again after a resume, and they cannot be changed. A branch keeps the
limits and starts its totals at zero.

The deadline is per turn and covers all of it, including time spent waiting for
an answer. When it passes, the turn is aborted the same way a client `abort`
aborts it.

Tool calls and spend are totals over the whole session. They include its
subagents, foreground and background. A background subagent gets the same
limits and also adds to the parent's totals.

A session may make exactly `--max-tool-calls` calls. A reply whose calls would
pass the maximum has none of its calls run, and those calls are not counted.

Spend is checked after each model reply, so the last reply can go past the
ceiling. That reply's tool calls are not run, and no further model requests are
made.

A foreground subagent is the one exception to both rules. The tool calls in the
reply that passes a limit still run there, and its next model request is refused.

Once a total is reached, later prompts are refused. A new session is needed.

Spend uses the cost the provider reports, then Vera's own rates, then the list
price from the address in `model_prices_url`. That setting defaults to models.dev,
and an empty string turns the fetch off. The result is an estimate, not a bill.
A call with no known price, or whose provider reports neither usage nor cost,
never stops the session. It is counted in `unpricedCalls` and adds nothing to
the spend.

`turn_finished` carries a `limits` object for a session created with limits:

```text
{"type":"turn_finished","requestId":"p1",...,"limits":{"toolCalls":12,"spendUsd":0.0841,"unpricedCalls":0,"reached":"max_tool_calls"}}
```

`reached` is one of `turn_deadline`, `max_tool_calls` or `max_spend`. It is
absent when no limit has been reached. The object is absent for a session
created without limits.

### Protocol capabilities

A client names the capabilities it reads in its attach request. `vera stdio`
requests all of them. Another client gets a field below only after naming its
capability. Every field in the table is optional and is omitted when there is
nothing to report. The `create_agent` fields are part of a request, so there the
client checks that the host lists the capability before sending them. An older
host ignores fields it does not know, and `vera stdio` refuses the flags
instead. An older host closes the attachment on a folder command, so check for
`session.folders.v1` first.

| Capability | Message | Fields |
| --- | --- | --- |
| `agent.create-options.v1` | `create_agent` | `agent`, `model`, `effort` |
| `agent.session-path.v1` | `stdio_attached` | `session_id`, `session_path` |
| `agent.turn-result.v1` | `turn_finished` | `finalText`, `requestId`, `joinedRequestIds` |
| `agent.tool-call-ids.v1` | `tool_started`, `tool_finished` | `toolCallId` |
| `agent.tool-truncation.v1` | `tool_finished` | `truncation` with `originalBytes`, `retainedBytes`, `spillPath` |
| `agent.subagent-name.v1` | `tool_finished`, `task_notification` | `agentName` |
| `session.unattended.v1` | `create_agent`, `ui_request` | `unattended.answer_timeout_ms`; `timeoutMs` |
| `session.limits.v1` | `create_agent`, `turn_finished` | `limits.turn_deadline_ms`, `limits.max_tool_calls`, `limits.max_spend_usd`; `limits` |
| `agent.output-schema.v1` | `prompt`, `turn_finished` | `outputSchema`; `output`, `outputError` |
| `session.folders.v1` | `list_session_folders`, `add_session_folder`, `remove_session_folder`, `session_folders`, `session_folder_rejected` | `path`; `folders`, `reason` |

`finalText` is the text of the final assistant message. `requestId` is the ID of
the prompt that started the turn, and `joinedRequestIds` lists the IDs of
prompts that joined the turn while it ran. `toolCallId` pairs parallel calls
to the same tool. A call that is denied never starts, so it has neither
`tool_started` nor `tool_finished`; when it needed an approval, the
`ui_request` carries its ID as `request.toolCall.id`. `truncation` is set when a tool output was shortened, as
described under [Long tool output](#long-tool-output). `agentName` is the name
of the agent definition a subagent ran as. The `tool_finished` of a `subagent`
call and the `task_notification` of an `async_subagent` child carry it when the
call named an agent.

### Structured output

A prompt can carry a JSON Schema in `outputSchema`. When its turn completes, the
host reads the JSON in the final text and checks it. `turn_finished` then has
either `output`, the parsed value, or `outputError`, which says what did not fit:

```text
{"type":"prompt","content":"Count the gold. Reply only with JSON: {\"gold\": <number>}","requestId":"p1","outputSchema":{"type":"object","properties":{"gold":{"type":"integer"}},"required":["gold"]}}
{"type":"turn_finished","requestId":"p1","finalText":"{\"gold\":3}","output":{"gold":3},...}
{"type":"turn_finished","requestId":"p2","finalText":"{}","outputError":"output.gold is missing",...}
```

The schema is not sent to the model, so the prompt has to ask for the JSON.
A turn whose output does not fit is still a completed turn and is not retried.
A failed or aborted turn has neither field. When several prompts join one turn,
the latest schema among them applies, and a joined prompt without a schema
leaves it in place. The schema is held in memory: a queued prompt that is
restored after a host restart runs without it.

The JSON can be the whole final text, the content of a code fence that closes on
the last line, or everything from the first line that starts with `{` or `[`.

The supported keywords are `type`, `properties`, `required`,
`additionalProperties`, `items`, `minItems`, `maxItems`, `enum`, `const`,
`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`,
`maxLength`, `allOf`, `anyOf`, `oneOf`, and `$ref` to `#` or to a name under
`$defs` or `definitions`. Annotations such as `title`, `description`, `default`
and `format` are accepted and not checked. Any other keyword, and a schema over
64 KiB, is refused with `prompt_rejected` before the prompt runs. An output that
takes too many steps to check, or is nested more than 256 levels deep, gets an
`outputError`.

### Resume a session

A driver keeps `session_path` from `stdio_attached` and passes it to a later
process:

```sh
vera stdio --resume /Users/you/.vera/runtime/sessions/<session-id>.jsonl --home /Users/you/.vera
```

Give the same `--home` the session was created in. The file may not exist
until the session's first prompt. An ephemeral session has no `session_path`
and no file to resume.

### Long tool output

A tool output longer than the limit reaches the stream already shortened. The
`tool_finished` update carries the shortened text, and its `truncation` field
gives the original and retained sizes. The text keeps a head and a tail and
replaces the middle with a marker. When the full output was saved, the marker
gives its path and a command for a byte range:

```text
[vera] 1234 bytes omitted from the middle of this result: 65536 of 90000 bytes are shown, as a head and a tail.
[vera] Full output: /Users/you/.vera/runtime/scratch/<session-id>/tool-results/<file> (90000 bytes, disposable).
[vera] Read a byte range from it with: tail -c +<offset> /Users/you/.vera/runtime/scratch/<session-id>/tool-results/<file> | head -c <length>
```

The limit is 64 KiB. A model with a small context window gets a lower limit,
never below 4 KiB.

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
