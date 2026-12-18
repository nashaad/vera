---
name: slack-post-update
description: "Draft a Slack channel update and post it only after the person approves the exact text."
---

# Post a Slack update

Ask for the channel and the audience if either is missing. Draft the update in
the person's voice: a short opening line, the facts, and one clear ask. Keep it
skimmable. Do not add emoji, mentions or links the person did not ask for.

Show the exact text and wait for explicit approval. If the person edits it,
show the new text and wait again. Post only the approved text, once. If the
post fails, report the error and do not retry blindly. When it succeeds, give
the link to the message.
If the Slack tools are not in this chat's toolset, stop and ask the person to reconnect the host. Do not read the Slack token store and do not call Slack's API directly.
