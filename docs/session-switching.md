---
title: "Switch and search conversations"
description: "Return to saved work, find a past message, and move between delegated tasks."
---

# Switch and search conversations

Vera keeps conversations separately so you can move between tasks without
mixing their history. You can read saved work, resume it, or leave one
conversation running while you open another.

## Resume a conversation

<div data-widget="screen-steps" data-steps="resume-conversation"></div>

Run `/resume`, choose a conversation, and press Enter. If you are leaving a
live conversation, choose what happens to it:

| Choice | Result |
| --- | --- |
| Stop & switch | Stop its work and open the selected conversation. |
| Switch, keep running | Leave it working and open the selected conversation. |
| Escape | Return to the picker. |

In the leave menu, press `1` to stop and switch or `2` to switch and keep
running. Either key acts immediately. You can also move with the arrows and
press Enter. In the conversation list, digits remain search input. When the
conversation has background shell commands, the leave menu counts them and
warns that closing stops them.

Space on a highlighted conversation opens a preview and does not switch.
Escape closes the preview.

<div data-widget="screen-steps" data-steps="keep-running"></div>

From Home, a saved-file view, or an empty conversation with no turn running,
Enter opens the selected conversation directly. Typing a slash command at Home
does not start a conversation.
`Ctrl+E` opens the same picker as `/resume`.

A listed subagent stays under its parent, even when one is working and the
other has finished. Each row keeps its own activity. If the parent is not in
the list, the subagent appears in the group for its own state. Search, preview,
and Enter work on the subagent's row too.

## See what is running

Press Ctrl+X, then B, or run `/sidebar`, to show a sidebar of running
conversations and what each is doing: waiting for you, working, or idle. Do
the same again to hide it. A `●` in place of its status marks the
conversation on screen. The header says how many clients are connected, and
each row says how many have that conversation open, with here for the one on
screen. Only terminal clients with a conversation open are counted. The
sidebar only shows status; open a conversation
with `/resume`, Ctrl+E, or Ctrl+Shift+Left and Right, which its footer lists.
Drag its right edge to change its width; Vera remembers the width. To show it
whenever Vera starts, set `tui.sidebar.open_at_launch` to `true` in
`config.json`.

## Search for past work

Each query is searched in a separate process that reads the session files in the
Vera home and exits when it has answered, so it does not wait on the host or
delay it. A newer query stops the search before it, and a search that takes
longer than a minute says it did not finish.

| Command or key | Search scope |
| --- | --- |
| Ctrl+F | The conversation on screen. |
| Ctrl+Shift+F | Past work across conversations. |
| `/search` | Past work, available from any screen. |

Type a query, select a result, and press Enter to open the conversation at
that entry. Home has no current conversation, so use Ctrl+Shift+F there.

### Narrow or widen results

Tab moves between the query, filter control, and results. Open the filter
with Enter or Space to choose all content, messages, tools, or files.

Within search, Ctrl+W cycles through this conversation, this workspace, and
everywhere. The same key outside search has a different action.

## Visit delegated work

`/subagents` lists asynchronous child conversations. Select one to open it
while the parent keeps running. Use `/parent` to return to the parent, or
`/back` to return to the previously viewed conversation. These view changes
do not stop work.

Elsewhere a child conversation's name starts with `sub:`: in the window
title, the conversation rail, `/resume`, and the jump menu.

A blocking delegated task is part of the parent's active turn. It shows as
Delegating and does not leave an openable child in this list.

For a side conversation, Ctrl+X then O changes focus and Ctrl+\ cycles
between split and single-pane layouts. See [BTW and Pair](included-extensions.md#btw-and-pair).

## Copy conversation text

Drag over transcript text or your draft. Vera copies the selection immediately
and reports the character count. Copying a draft does not change it.

In the transcript, double-click a word or triple-click a line to select and
copy it. A triple-click takes the whole line, even when it wraps.
