---
name: slack-channel-digest
description: "Summarise recent activity in a Slack channel: use when someone asks what happened in a channel or wants a catch-up."
---

# Slack channel digest

Read the channel the person names. If no channel is named, ask once and stop.

Use the Slack tools Vera offers to read the channel's recent messages. Default
to the last working day unless the person gives another window. Include thread
replies; a busy channel's top-level messages alone miss most of the context.

Group the result by subject, not by the order messages arrived. For each group:

- one line saying what happened;
- the people involved;
- any decision, stated in one line;
- any request that still needs an answer.

Quote the exact wording for a decision, a number or a deadline. Link the message
when a link is available. Put anything addressed to the person at the end under
`For you`.

Finish with `Open questions` only when the channel leaves something unresolved.
If the channel is quiet, say how many messages you read and over what window.
Do not post anything.
If the Slack tools are not in this chat's toolset, stop and ask the person to reconnect the host. Do not read the Slack token store and do not call Slack's API directly.
