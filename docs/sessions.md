---
title: "Saved conversations"
description: "Understand what survives when you stop work, close the client, or restart the host."
---

# Saved conversations

Vera saves conversations as you work. Stopping a turn or closing the terminal
client does not delete a saved conversation. You can return to its history and
resume it later.

A new conversation that has only been opened or configured need not have a
session file yet. Sending a message, naming the conversation, or moving it to
another folder saves it. If an unused conversation closes before it is saved,
it has no history to resume.

The resident host owns live work. A client is the window you use to read and
control it, so closing one client does not stop every conversation.

## Return to a conversation

Run `/resume` to choose saved work. From the terminal, `vera -c` continues the
most recent conversation. See [Switch and search conversations](session-switching.md)
for moving between active tasks. The picker says how many clients are connected
at the top, and each live conversation says how many clients have it open, with
here marking the one on screen. Only terminal clients with a conversation open
are counted. A parked conversation, or one no client has open, shows no count.

`/close` leaves a saved conversation's file on screen for reading. That view has
no worker attached for this client. Use its resume overlay when you want to
continue working. Closing an unsaved, unused conversation returns to Home
instead. Home means no conversation is open. If starting a conversation from
Home fails, the message you typed stays in the composer for you to retry.

## Read the transcript

Ctrl+Up and Ctrl+Down scroll one row. Ctrl+U and Ctrl+D scroll half a page,
and Ctrl+End returns to the bottom. When the terminal width changes while you
read earlier text, the row containing that text stays at the top. Returning to
the original width restores the original row until you scroll or the transcript
changes. At the bottom, the transcript continues to follow new text, except
when a late subagent update arrives after the reply.

A late subagent attention message or completion holds the reply in view, even
if Vera starts an automatic follow-up. If you were already scrolled up, your
view stays in place. The status band counts the updates, for example
`2 subagent updates · Ctrl+End to view`, and adds `1 needs attention` when an
attention message is included. Press Ctrl+End or scroll deliberately to the
bottom to see the messages and resume following. Sending a new prompt also
resumes following.

Late attention messages are labelled `Subagent update after the reply, may be out of date`.
Their content stays intact, and completions remain distinguishable. On reopening,
messages whose timing cannot be established keep their original labels.

A `write`, `edit` or generic extension tool that ran and returned an error is
headed Failed, also when you reopen the conversation. A call denied by the
classifier or skipped by a halt is headed Did not run. Tools with their own
headings, such as Ran or Explored, keep them when they return errors. A command
that exits with a non-zero code shows a neutral `exit N` on its row and group
heading. The heading shows the first three distinct codes, counts repetitions
and counts any further distinct codes. A bash call that errors without an exit
code shows a neutral `failed` on its row. A timeout or a failure to start or
observe an exit is not an exit code.

Older parts of a long conversation load as you scroll up, in the main transcript
and in a side pane.

If a client falls behind, Vera can skip an intermediate transcript refresh and
show the newer history. Recovered unsent prompts remain available.

## See attached images

The terminal shows a small picture of each image waiting in a composer and of
each image in a sent message, next to its name. Removing an image from the
composer removes its picture. Click a picture to see it large over the
transcript. Left and Right step through the images in the loaded transcript and
then the ones waiting in the composer. Escape or a click closes the view. While
it is open, other keys and paste do nothing except Ctrl+C, so nothing reaches
the conversation. If Vera asks for an answer meanwhile, the view stays open and
you can answer after closing it.

Pictures use the terminal's image support where it has one and coloured blocks
otherwise. If an image cannot be loaded, only its name is shown.

## Stop, park, or exit

| Action | Result |
| --- | --- |
| Ctrl+C while working | Stop the active turn. |
| Ctrl+C while a stop is in progress | Quit the TUI, with a warning if attached conversations have background commands. |
| Ctrl+C while idle with a draft | Clear the draft. |
| Ctrl+C twice while idle with an empty composer | Quit, with a warning if attached conversations have background commands. |
| Ctrl+X then D | Detach: exit the TUI and leave this conversation running, including a turn in progress. |
| `/close` or Ctrl+W from the composer | Park the live conversation and keep its saved history. |

When the TUI is idle with an empty composer, Ctrl+C once asks for a second
press; Escape cancels. On the second press, if any distinct attached
conversation that the TUI would release has background commands, a confirmation
summarizes the command count and the number and location of affected
conversations. Choose `1. Stop them and quit` to ask Vera to stop those
conversations and exit, or `2. Keep running` to leave them running and exit.
Escape cancels and returns to the conversation. Ctrl+C on the same prompt does
what `1. Stop them and quit` does. With no affected background commands, Ctrl+C
exits as before. When Vera cannot check for background commands and knows of
none, quitting keeps the conversation running, the same as `2. Keep running`.
The warning covers attached conversations, including a side pane such as `/btw`'s
sidekick, not every conversation visible in another client.

When a side pane such as `/btw`'s sidekick is focused, `/close` or Ctrl+W
closes that pane instead and leaves the live conversation running.

Detach matches Keep running: nothing is stopped or sent, and the host closes
the conversation after ten idle minutes. `vera resume <id>` returns to it.
Commands Vera starts in the background stop when their conversation closes,
including ten minutes after you leave it running. On macOS and Linux,
Vera also stops background commands that a crash left running, when it recovers
or next starts. It leaves one running if it cannot confirm that the process is
still that command.

Closing the terminal counts as exiting, not detaching. The same holds when a
tmux pane is killed, an SSH connection drops or the terminal app crashes: a
running turn stops unless another window shows the conversation. To leave work
running, detach with Ctrl+X then D first.

`/clear` starts a new conversation and asks Close this conversation or Keep
running. Keep running stays idle for ten minutes, then closes. `/clear stop`
closes without asking unless the conversation has background commands, when it
asks with the same menu. `/clear keep` keeps running without asking. `/new` is
the same command as `/clear`.

In the New conversation picker, `1. Close this conversation` closes the source
and starts fresh, while `2. Keep running` keeps the source running and starts
fresh. Either number acts immediately without Enter. Arrow navigation, Enter,
and Escape keep their usual picker behavior.

When this conversation has background shell commands, the switch and New
conversation leave menus count them and warn that closing stops them. `/close`
and Ctrl+W open a picker when background commands or work are in flight. Press
`1` for Stop & close or `2` for Keep running; either acts immediately. You can
also use the arrows and Enter. Escape cancels and leaves the conversation open.
An idle conversation with no background commands closes directly. A focused side
pane handles `/close` or Ctrl+W by closing the pane and leaving the conversation
running.

Other conversations can remain running after the TUI exits.

## Block a session that will not stop

`vera abort <agent-id>` ends a live agent's active turn and leaves the agent
running. `vera close <agent-id>` ends the agent and discards its queued prompts.
When a session ignores both, `vera block <agent-id>` is the stronger move.

`vera block <agent-id>` lists the session and every session it started, with
their ids and whether each is live, then asks you to confirm. Once confirmed,
Vera stops their running turns and writes a block for each one. A blocked
session stays open and inert: a new prompt, a queued prompt, an inbox message,
a scheduled job, or a resume does not start a turn in it, and an extension's
side question to it is refused. It is not closed.
Run `vera close <agent-id>` afterwards to end it.

`vera block --reason <text>` records a short reason with the block.

A block reaches a running session at its next step, and an in-flight model
stream or tool is stopped at once. Prompts that were queued in the session
are dropped, not held, and each one leaves a "Not started" line in the
transcript. A turn that was running when the block landed ends with a
"Stopped" line that gives the block's reason.

`vera unblock <agent-id>` lists the sessions blocked with that session, asks
you to confirm, and clears their blocks. Turns can start again after that.
If a running session does not confirm the unblock, the command says so, and
that session stays stopped until its process exits.

If the host is running but does not answer, `vera block` writes the flags
itself and says that work already running may not have stopped.

Both commands need a terminal to confirm. Without one they refuse, and nothing
is blocked or unblocked.

## Recognize a finished turn

A **Worked for** divider records active turn time after turns that ran at least
five minutes, whether they finished, failed or were interrupted. It counts
model and tool work but pauses while Vera waits for your response or approval.
Shorter turns omit it during live conversation.
Reopening finished work shows its final divider even for a short turn.
Loading earlier history does not repeat a restored divider.
When the classifier allowed low-risk actions during a turn, the divider also
shows how many, such as `Worked for 6m 00s · 3 auto-approved`. A short turn's
divider then shows only the count.

For work finished more than 24 hours ago, the divider also shows the saved
finish date and time in your local timezone. Older turns without timing data
have no divider.

## Sessions cut short by a restart

When a single-process host stops, updates, or crashes during a turn, that turn
is cut short. The TUI Home screen lists those sessions above its rows under
`Cut short (N)`, newest first, with the cause of each. Up and Down move through
the entries and the rows as one list. Enter opens the session, the same way the
resume picker does, and removes its entry. Delete removes an entry without
opening it. Removing an entry clears its records from the host's restart log.

When an unexpected host loss leads a pooled session process to close an
interrupted turn after its grace period, it records the session as crashed in
the restart log. TUI Home lists it under Cut short even if the transcript turn
was already repaired before a replacement host starts.

With the default pool, a surviving session process can keep a turn running
while a new host starts, as described in
[Recover a host connection](runtime-and-worktrees.md#recover-a-host-connection).

The list is read when Vera starts on the home screen and each time the home
screen opens. It does not refresh on a timer. Vera does not resend an
interrupted turn. After a crash, the transcript marks the cut turn and records
an unknown effect for any unfinished tool call. Check the workspace before
relying on that call or running it again. Finished tool results that were saved
before the crash remain in the transcript. Streamed text that was not committed
before the crash is lost.

After a crash, prompts still waiting in the queue and prompts that received no
assistant reply return unsent. The earliest appears in an empty composer; if
you already have a draft, it stays in place. Use Up to recall the recovered
prompts, including their image attachments. Vera does not send them until you
choose to submit them.
If only queued prompts were left, Vera marks the unsent queue after the last reply.

Session files written by older builds have no turn-start records, so a turn
cut in one of them is not marked.

## Where history is stored

In an open terminal session, paste or type an existing absolute file path in
the message. When you send it, a chat copies the file into its own folder; a
folder session refers to it in place. Paths inside the workspace become
relative and paths outside it stay absolute. A message can name up to eight
files including images, each at most 20 MB. Chats refuse folders. Non-image
paths stay as text in the composer. While preparing files, the terminal shows a
status. If preparation fails or the session folder lookup times out, it reports
the cause and keeps the draft for another attempt. The read tool reads UTF-8
text and refuses binary files, including local PDFs.

Session files live in `~/.vera/runtime/sessions/`. A conversation started
without a repo folder, a chat, keeps its files in a folder beside its session
file, named after it with `.files` added. See
[Use the chat agent](agents.md#use-the-chat-agent). Moving a chat into a folder
from the desktop moves those files into the folder. One host owns the home's
runtime directory at a time. Replacing that host preserves conversation
identity; **Reconnect host** (Ctrl+P) returns to the same conversation.

## Find a session that was cut short

Open **Cut short** on the desktop Work page or TUI Home, or run `vera cut-short`.
The command shows the session name beside its ID when available.
Use `vera cut-short --json` for session IDs, causes and timestamps. Nothing
restarts automatically. Open a session to continue it when you are ready.
Opening it or starting a new turn clears its row. **Dismiss all** on Work
clears the whole list without changing any transcript.

Vera keeps the last three days by default. Set `cut_short_max_age_days` to a
positive whole number in the home config to change the limit.

`VERA_HOME` relocates the whole home for tests and development. There is no
separate runtime-directory selector or daily profile flag. See
[Vera's home directory](config-reference.md) and
[Development instances](runtime-and-worktrees.md).
