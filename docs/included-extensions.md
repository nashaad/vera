---
title: "Included extensions"
description: "Use side conversations, workspace diffs, artifacts, context inspection, and other capabilities that ship with Vera."
---

# Included extensions

Vera includes extensions for side conversations, workspace diffs,
context inspection, commentable artifacts, command hooks, and local image viewing.
They appear in `/extensions`, not in `/plugins`; no separate installation is needed.

Extension code lives in five places in the repository. Vera loads the first
two on its own:

```text
src/core-extensions/   core extensions: part of Vera, can be switched off
extensions/            optional extensions: on by default, delete a folder to remove one
official/              official extensions: built by Vera's project, not loaded until the user adds one by path
examples/extensions/   example extensions: never loaded unless added by path
src/extensions/        the extension host: discovery, manifests, registry, manager
```

The `extensions/` folder also holds `vscode-theme-import/`, which has a
`vera.desktop.json` and no `vera.extension.json`. It is a desktop extension that
only the desktop app runs, always on; the terminal UI does not load it. See
[Desktop extensions](desktop.md#desktop-extensions).

To use an example, install its folder with `/extension install <path>`, as in
[Install a local extension](extensions.md#install-a-local-extension), or add
it by path when it needs configuration.

The core and optional extensions are:

```text
core       vera.arc, vera.command-hooks, vera.context, vera.customize,
           vera.help, vera.monitor, vera.reasoning-cycle,
           vera.session-identity, vera.view-image, vera.web-search
included   vera.artifacts, vera.btw, vera.budget, vera.cache, vera.diff,
           vera.feedback, vera.mcp, vera.notes, vera.projects
```

## BTW and Pair

Use `/btw` for a read-only side conversation that can refer to the primary
conversation. `/btw <message>` opens it and sends the message. `/btw close`
closes its pane, and so does plain `/close` or Ctrl+W while that pane is
focused. In the terminal, its tab is restored with the main conversation.

The [desktop app](desktop.md#chat-tabs) offers `/btw` in a session's composer
while `vera.btw` is on. It opens the same readonly sidekick, branched from the
session the same way, in a Chat tab of the right pane. The sidekick is brought up
to date only when `/btw` sends a question.

A btw chat lasts as long as it is open, including across restarts. Closing it
moves its transcript to the Trash, and it leaves `/resume`. Vera also deletes a
btw chat that no window has held for 10 minutes, counted from when the last
window let go, the last transcript update or its load after a restart, whichever
is latest. Its tab is then removed.

Use `/pair` for a fresh peer conversation with ask permissions.
`/pair <message>` sends a message as it opens. `/pair close` closes its pane,
and so does plain `/close` or Ctrl+W while that pane is focused. Pair
attachments survive restart, and the conversation is available in `/resume`.
`/pair` is available in the terminal only.

### Work with the right pane

Side conversations and read-only files share the right pane. Ask Vera to open a
local file in the sidebar, press Ctrl+X then F, or click `+` in the pane header.
A request made in chat opens the file in the terminal that sent it. Desktop and
headless turns omit the terminal sidebar tool. The sidebar lists related chats
and files mentioned in the conversation. Choose a file or enter a local path.

Choose `New BTW` in the picker to start another independent read-only BTW chat.
Each has its own draft and can refer to the main conversation without displaying
its inherited transcript. A new tab starts as `BTW`, then shows its own session
title. Use `/btw` to reopen and focus the selected or existing BTW chat. The
picker offers new BTW chats after the main conversation has started.

Select a local text or image link in the transcript to open it in a read-only
tab. You can also click a source path in an assistant reply if the file exists.
Paths with spaces must appear in inline code or a link. Relative paths use the
conversation's working folder. Markdown opens rendered. Other text files open
with line numbers. Supported languages also use the theme's syntax colors.
An image tab uses terminal graphics when
available, or colored Unicode blocks when supported. Otherwise it shows the path
and a message. An animated GIF keeps its first frame, and an animated WebP cannot
be decoded here.

Ctrl+X then O changes focus between the main conversation and the right pane.
Ctrl+X then N or P selects the next or previous tab, W closes the selected tab,
and R retries an unavailable tab. You can also select or close a tab with the
mouse. Back and `›` hide the pane and return focus to the main composer without
closing tabs or losing their drafts and positions. Reopen the pane with `/btw`,
the picker, or a file link. Ctrl+\ cycles split and single-pane layouts when a
side conversation is open.

Closing a BTW tab asks whether to end that particular chat. Cancel leaves it
open; confirming ends its server session and moves its transcript to the Trash.
File tabs close without this confirmation.

Side conversations and file tabs reopen in their saved order with the main
conversation. A tab that cannot reopen stays available to retry. A BTW tab whose
chat has been deleted is removed. `/btw` opens and focuses a side conversation
even when a file is selected.

`@sidekick`, `@peer`, and `@vera` address the currently visible conversation;
`@all` addresses both visible conversations.

## Project records

The included `vera.projects` extension stores project records and serves them
through host requests. It is on unless `vera.projects` is listed in
`disabled_included_extensions` in Home config. See [Project records](projects.md).

## Inspect changes and context

Use `/diff` to [review workspace changes](workspace-diff.md). Use `/context`
to [inspect context usage](context-usage.md). The Context extension also
provides `/dashboard`; disabling it removes both commands.

## View a local image

The included `vera.view-image` extension registers `view_image` for Vera to
inspect a local still image. Give it an absolute path or a path relative to the
workspace. It accepts PNG, JPEG, GIF, and WebP images up to 20 MiB, subject to
the existing image dimension limits. Invalid, oversized, and animated files
are rejected rather than downscaled. A symlink crossing the workspace boundary
in either direction is rejected, and the error names the target path to use.

The tool uses the existing `read` permission input and the same verb and path
rules as `read`. A permission rule naming the tool `read` matches only `read`,
not `view_image`. Deny rules apply in every mode; ask rules apply in ask and
auto. Vera attaches the image through the existing session mechanism, and it
replays with the conversation. If the file changes before attachment and cannot
be attached, Vera provides an image-unavailable note. If the active model does
not accept image input, Vera provides the existing image-omission note. The
result reports the validated file's name, format, dimensions, and size. Both
clients show the ordinary tool call, not an inline image preview. The included
chat and explorer agents do not offer this tool.

## Monitor a background command

The included `vera.monitor` extension lets Vera start a shell command with a
short description and continue the conversation while it runs. It uses the same
permission checks, destructive-command guard, automatic review and sandbox as
`bash`. Ask, for example, "Run the crow tests in the background and tell me
when they finish."

When the command and its output finish, its owning conversation receives a
notice with the description, process ID, exit status and the last output. It can
start a new turn even when no client is attached; a child command wakes the
child's conversation, not its parent. Work already in progress finishes before
the notice starts its turn. If the executor is lost or an outcome cannot be
confirmed, the notice reports an interruption rather than inventing an exit
code. Vera does not rerun the command. If formatting or saving a notice fails,
Vera shows an error in the live owning conversation; any saved outcome is
retried when the host restarts.

For `bash`, a `yield_after` above 60 seconds is treated as 60 seconds. Negative
and non-finite values are rejected.

The `process` tool can still read or stop a running command. After a command
exits or is stopped, its conversation can read its final status and captured
output again for up to ten minutes. Reading does not extend that time. A
conversation holds at most 32 command records, including running commands;
older finished records may be discarded sooner to make room for a new command.
Closing the conversation removes its records. An expired, invalid or
out-of-conversation ID is reported as unavailable.

A conversation can have at most 8 live commands at once, whether started with
`bash` or `monitor`. When a new command would exceed that, Vera refuses it and
lists the live processes with their ID, command, running time, time since
their last output (or that they have printed nothing) and total output size,
so one can be stopped with `process kill`.

Disable this extension with `/extension disable vera.monitor` to remove
`monitor` and prevent new monitor notices; ordinary `bash` and `process` remain
available.

## Run command hooks

`vera.command-hooks` runs a `hooks` list from its own configuration, in any
hook phase: around tool calls and turns, when a conversation starts, resumes,
or compacts, when a session closes, and when a subagent hands back its result. With no list
configured, it runs nothing. Hooks in the home `config.json` are run by the
host, not by this extension, and disabling it does not stop them. See
[Hooks](hooks.md).

To configure this extension's list, add an `extensions` entry
whose path is the absolute directory shown for `vera.command-hooks` in
`/extensions`. That entry replaces the included copy. Its `argv` is an absolute
path. Malformed supplied configuration prevents activation.

## Write artifacts

`vera.artifacts` gives agents four tools: `artifact_write` and `artifact_edit`
write a markdown artifact, `artifact_read` reads one, and `artifact_comments`
lists, closes, or deletes your comments. The agent reads artifacts without
asking in every mode. In ask and auto mode it also writes artifacts and closes
comments without asking. Each artifact belongs to the conversation that wrote
it. An image, audio or video file written as `![alt](https://…)` shows as a
picture or player. A fenced block marked `html embed` runs its own HTML and
JavaScript, such as a wavesurfer.js player, in a sandboxed frame that cannot
read the page or act for you. An embed uses the available artifact width,
and its comments appear below it.

Read an artifact on the Artifacts page: run `/usage` and pick Artifacts from the
`≡`
menu, or open the link the transcript shows after `artifact_write`. In the
desktop app the transcript shows a card for the artifact under the tool run, and
clicking it opens the artifact in the right pane's Artifacts tab. The tab is
added when an artifact is written, behind the tab you are on, with a green dot
until you look at it. The Artifacts row in the sidebar opens the list of every
artifact, newest first, grouped by session. When a conversation has multiple
artifacts, tabs above an open artifact let you switch between them. Use the left
and right arrow keys to move between tabs, then Enter or Space to open one. The
selected tab is brought into view when the artifact opens. Artifact updates keep
the tab strip's position and your focused tab. The tabs show up to 50 artifacts;
use the list for the rest. Hover a block and click
the comment button to comment on it. A comment does not start
a turn; the agent reads it the next time it checks. When the text a comment
was left on changes, the comment is marked Outdated.

Tick Send to Vera on a comment to also send it to the conversation. It starts
a turn right away, or after the running one, without asking. Disable it with
`/extension disable vera.artifacts`.

## Save feedback

`vera.feedback` is off unless Home config sets `"experimental": { "feedback": true }`.
Setting `disabled_included_extensions` to include it also turns it off. After
a change, restart both the host and the desktop. While it is off, the window's Feedback button and command,
the terminal's `/feedback`, and the `file_feedback` tool are absent. Saved reports
are not touched.

When it is on, `vera.feedback` provides `/feedback` in the terminal and the `file_feedback`
tool for requests made in conversation. The window's Feedback form uses the
same host handler. Reports stay under `machine/feedback/` in the Vera home.
Each report has a title, description and optional images. The tool follows the
normal approval rules. A report holds up to four images of 10 MB each, and Vera
refuses new reports after 500 until reports are moved out of that folder. If Vera
reports a lock left after an interruption, remove the named lock folder after any
save has finished.

## Configure or disable included copies

Use the extension manager for available controls. To suppress included copies
in configuration, name their IDs in `disabled_included_extensions`:

```json
{
    "disabled_included_extensions": ["vera.diff", "vera.command-hooks", "vera.btw"]
}
```

Any ID from the lists above works here.
`/extension disable <id>` and `/extension enable <id>` edit this list, as does
Space on an included row in `/extensions`.

An `extensions` entry in `config.json` whose path is an included directory
replaces the included copy, even when that entry is disabled. It keeps its own
configuration. An installed extension with the same ID also replaces the
included copy.

A plugin host extension cannot be installed with an ID used by an included or
core extension.

Restart the host for command-hook changes. Restart the client for BTW
changes.

## Official extensions

Official extensions are made and maintained by Vera, like the included ones,
but are not included in a release. Add one to the `extensions` list in the
Vera home's `config.json` to use it.

### Excalidraw Whiteboard

A page where you and an agent edit one drawing at the same time, in an
unmodified Excalidraw editor. Edits to different shapes, or to different parts
of one shape, are both kept; when both change the same text, the page asks
which to keep. Every change is saved as it happens. Excalidraw's own menu on
the page saves a `.excalidraw` file or exports a PNG or SVG.
The board follows Vera's light or dark theme, so a dark theme shows a dark board; outside Vera it follows the system color scheme.

The page is labelled Whiteboard. Its home shows drawings as cards under Saved
(starred drawings) and Recent. Each card has a star toggle and a Delete button;
Delete removes the drawing and its history. In the desktop app the page sits in the Library, which lists drawings as cards with their previews and has a Drawing tile that starts a new one.
A new drawing is named Untitled with the time and date it was made, and a drawing's tab shows its name.
A drawing deleted while it is open stays open as view-only, says it was deleted, and its tab adds (deleted).
Card data (update time, star, blank flag and SVG preview) is stored apart from the
drawing, so listing the Library does not read any drawing. A drawing is blank when
it has no drawable, non-deleted elements. The preview route is cached for a year
only when its `rev` query is the drawing's current revision; otherwise it is
revalidated on each request.

Run `bun install` and `bun build.ts` in `official/excalidraw-whiteboard`,
then add an entry whose path is the absolute path of its `extension` folder,
and restart the host. `/extension install` does not work for it: its page is
one 8.4 MiB file, and an installed extension is limited to 4 MiB per file.
Ask an agent for a drawing; its reply links to the page. Its README covers
the tests and limits.

## Example extensions

Examples are not included. Install one by path to try it.

### Plan

Install it with `/extension install examples/extensions/plan`. Then use
`/agent plan` to agree a plan before the work starts. Use `/agent default` to
return to the default definition.

With Artifacts enabled, Plan writes its plan as an artifact you can comment on,
instead of keeping it only in the conversation. It works through
the steps you agree to and updates the artifact when the plan changes. It has
the default agent's tools and keeps the access mode you already have, so ask
mode still asks before it edits files or runs commands.

#### Configure Plan

An installed copy runs with the defaults. To set options, skip the install and
add a `config.json` `extensions` entry whose path is the absolute path of
`examples/extensions/plan`. Its configuration supports:

| Option | Effect |
| --- | --- |
| `compose_suggestion: true` | Offer to switch from the composer. Off by default. |
| `skills` | List allowed skills. Omit for installed skills, or use `[]` for none. |

A home or repo `plan.md` overrides the extension's definition. Restart
the host and client after changing its configuration.

### Telemetry

Telemetry reports model-call counts, timings and cache-miss findings; prompts,
messages and completions are not sent. It does nothing without a destination,
so use a `config.json` `extensions` entry whose path is the absolute path of
`examples/extensions/telemetry` rather than installing it: an installed copy
runs with no configuration and stays off. `sink.type` is `axiom`, which needs
a `dataset` and a `token` such as `{env:AXIOM_TOKEN}`, or `jsonl`, which writes
to the extension's profile directory. `vera -p` print mode loads the entry
too and sends its model-call events, but no session-end event; it reads the
entry on every run, so it needs no restart. Restart the host after adding or
changing the entry: Ctrl+P, then Reconnect host. The token's variable must be
in `machine/env` in the Vera home, or the extension does not load. The
example's README lists the events it sends and some Axiom queries.

#### Set up Telemetry

This sends model calls to an Axiom dataset named `crow-nest`. Create the
dataset and an API token that can only ingest into it, then add the token to
`machine/env` in the Vera home:

```sh
echo 'AXIOM_TOKEN=xaat-...' >> ~/.vera/machine/env
```

Add an entry to `extensions` in the home's `config.json`, with `path` set to
your checkout:

```json
{
  "extensions": [
    {
      "path": "/Users/blackfeather/vera/examples/extensions/telemetry",
      "config": {
        "developer": "blackfeather",
        "sink": {
          "type": "axiom",
          "dataset": "crow-nest",
          "token": "{env:AXIOM_TOKEN}"
        }
      }
    }
  ]
}
```

`developer` is a label on every event, so rows from several people sending to
one dataset can be told apart. Leave `token` as the reference; the host reads
the variable when it loads the extension. Press Ctrl+P, choose Reconnect host,
then check that it loaded:

```sh
grep '"example.telemetry"' ~/.vera/runtime/logs/host.jsonl | tail -1
```

The last line shows `"outcome":"loaded"`. Send a message, and its model calls
reach the dataset within `flush_seconds` (10 by default). To try it without an
Axiom account, use `"sink": { "type": "jsonl" }` instead; events are appended
to `events.jsonl` in the extension's profile directory.
