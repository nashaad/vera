---
title: "How Vera works"
description: "Understand conversations, tools, and permissions."
---

# How Vera works

Vera is an agent runtime. The model generates responses and requests tool calls;
Vera supplies context, checks permissions, runs tools, and saves the conversation.
You can inspect changes, stop work, or continue with another message.

## Conversations and tools

A conversation holds your messages, responses, and tool results. The selected
agent definition supplies instructions and a list of available tools. Your
permission setting limits what those tools may do.

<div data-diagram="conversation-loop">

```text
Your message
     |
     v
Model reads context <--- Tool results
     |                       ^
     +--> Tool request --> Permission check --> Run tool
     |
     v
Response
```

</div>

<div data-widget="screen-steps" data-steps="tool-call"></div>

Tool use can repeat while Vera works on the task. You can review workspace
changes with `/diff` and stop the active turn with Ctrl+C. Messages you submit
during a turn are queued, and can join the turn after its next tool step. See
[Queue messages](queued-messages.md) for the controls that send them.

Stopping a turn ends a running `grep` or `list` call. A filesystem scan may
continue in the background if the operating system has not finished it. A
`grep` search that reaches its 60-second limit returns any collected results as
partial and asks for a narrower path; if it collected nothing, it reports an
error. When a search encounters errors, it keeps any matches and reports a
bounded summary of the errors.

Each conversation has a scratch folder for Vera's own working notes at
`runtime/scratch/<session-id>` in its Vera home. A synchronous subagent shares
its parent's folder. The folder is removed when its session is deleted, or when
a parked session has been idle for `scratch_max_age_days` (4 days by default).
An open or running session keeps its folder. When a session resumes, Vera moves
its scratch folder from the old temporary location into the home.

When Vera keeps a task list there, the transcript shows it as a checklist with
the file's full path and a done count instead of a file diff. Other notes in
that folder show as one `Updated notes` line with the note's full path. Tool
rows show scratch files by their full path too, so you can open them.

If a conversation's working folder is deleted or moved while it is open, the
`bash`, `read`, `list`, `grep`, `write`, and `edit` tools fail with
`The working folder <path> does not exist.` None of them recreates the folder.
A missing file or subfolder inside a folder that still exists keeps its own
error for `read`, `list`, `grep`, and `edit`; `write` creates the missing
folders. A chat's own folder is the one exception: Vera recreates it empty when
you resume the chat.

### Models and definitions

The model generates responses and tool requests. The definition sets the
instructions and available tools for a role, such as planning or investigation.
Changing one does not necessarily change the other.

Use `/model` to choose a connected model and `/agent` to choose a definition.
See [Models](models.md) and [Agents and delegated work](agents.md).

### Permissions

The quick controls offer readonly, ask, and auto access. Open them with
Shift+Tab. A definition can restrict the conversation's permissions further;
it cannot grant broader access.

Automatic approval checks rules first and uses a classifier when needed. See
[Automatic approval](permission-classifier.md) for configuration and failure
behavior.

### What to expect

- No harness can guarantee safety, Vera included. A model can misread a
  request or follow instructions hidden in a file it reads.
- Ask and auto are for normal work. Both can still go wrong, so keep an eye
  on what Vera does.
- Vera does not ask you to trust a new folder. The folder's instruction
  files, skills, and rules load straight away. Extensions load only from your
  Vera home, never from the folder.

> [!WARNING]
> Use full access only in an isolated environment, such as a container or a
> virtual machine. It runs every tool without asking.

## Context and customization

Each request includes the conversation's working context. Instructions, tool
results, and other loaded sources use space in the model's context window.
Open `/context` to inspect that usage and its sources.

You can provide project instructions, reusable skills, standing instructions,
and extensions. `/plugins` lets you browse their sources. Start with
[Plugins](customize.md) and [Vera's files and settings](config-reference.md).

As the conversation grows, compaction reduces earlier context. Its limits and
related controls are under `/settings`, then Overrides. See
[Context limits and compaction](context-levers.md).

## Saved and running work

Vera's resident host owns live conversations and tool execution. The terminal
and other clients display that state and send your actions to the host.
Closing a client does not necessarily stop the work it was displaying.

Use `/resume` or Ctrl+E to switch, choosing whether the current work stops or
keeps running. See [Saved conversations](sessions.md)
and [Switch conversations](session-switching.md).

Delegated work runs in child conversations. `/subagents` opens their list;
`/parent` returns to the parent conversation.

<div data-early-access="workflows">

## Workflows

> [!NOTE]
> **Early access**
> Workflows are still being developed. The API will change.

A workflow is Python code that calls recorded steps. On resume, Vera reuses
successful step results and runs steps that have no result in the journal.
Use it for repeated sequences, processing collections, and work that pauses
for a person's decision.

A step runs ordinary Python code. Progress is stored in a file or SQLite
journal that you choose. See [How workflows run](workflows.md) for the
execution and retry rules, then [write your first workflow](python-workflows.md).

</div>
