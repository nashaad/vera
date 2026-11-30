---
title: "Queue messages while Vera works"
description: "Prepare follow-up prompts and choose when to send them."
---

# Queue messages while Vera works

You can write a follow-up while Vera is working. Press Enter to add it to the
current conversation's queue without interrupting the active turn.

When Vera finishes a tool step and is about to call the model again, waiting
prompts join the running turn in order. Vera reads them before its next step
and answers them without stopping its work.

A prompt queued under a different model or effort, or with an image the
current model cannot read, waits for its own turn. If the turn ends before a
prompt joins, Vera starts the oldest queued prompt after a successful reply
and continues one prompt and one reply at a time. You can also send waiting
prompts together before the current reply finishes.

An agent switch or a skill command you send while Vera is working waits behind
the current turn. If that turn fails or is stopped, Vera drops the waiting
switch or skill and says so in one line; select the agent or run the skill
again. Prompts waiting at the same time stay queued.

In the desktop, Work's Message all and `@all ` in an open session's composer
can queue the same text in the running or waiting top-level sessions in the
window's session list. A session waiting for an approval keeps the message
queued until it can continue. Idle and finished sessions are not started. See
[Desktop](desktop.md) for the controls and delivery notices.

## Send queued prompts

<div data-widget="screen-steps" data-steps="queued-messages"></div>

With the composer empty and the queue visible:

| Key | Result |
| --- | --- |
| Escape | Stop the active turn and send the oldest queued prompt. |
| Enter | Stop the active turn and send the whole queue together. |
| Ctrl+C | Stop the active turn without sending queued prompts. |

A turn stopped by Escape or Enter ends with "Stopped for your message". A turn
stopped by Ctrl+C ends with "Interrupted".

Sending the whole queue preserves prompt order as separate user messages and
produces one response to the batch. Sending only the oldest starts a turn for
it; the rest join that turn at its next tool step, or wait for its reply.

If the composer contains text or an attachment, Enter adds that draft to the
queue instead of sending existing queued prompts. Escape stops the active turn
and leaves the draft in the composer; it sends no queued prompt.

## Edit a queued prompt

Press Up with the composer empty to take the newest waiting prompt out of the
queue and back into the composer. Its attachments come with it. Change it and
press Enter to queue it again; it goes to the back of the queue.

Up only does this while at least one prompt is waiting. A prompt that has
already joined the running turn, or is being sent, can no longer be taken back,
and Vera says so when you press Up. With nothing waiting, Up recalls your last
submission as usual.

## Leave and return

The queue belongs to the conversation. Switching away or returning from
another client preserves it while the conversation remains live.

If you stop a batch or it fails, Vera reports that result once. Prompts added
after the batch began remain queued.
