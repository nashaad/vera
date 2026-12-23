---
name: slack-unanswered-questions
description: "Find questions in a Slack channel that nobody answered: use when someone wants to clear a backlog or check what is waiting."
---

# Unanswered questions

Read the channel the person names, including thread replies. A question is
answered when a later reply in the same thread responds to it, not merely when
someone reacts or says they will look.

Return a short list. For each question:

- the exact question, trimmed;
- who asked it and when;
- a link to the message;
- how long it has waited.

Leave out rhetorical questions and anything the channel later resolved. Sort
oldest first. If everything is answered, say so and give the window you read.
Do not reply in the channel.
If the Slack tools are not in this chat's toolset, stop and ask the person to reconnect the host. Do not read the Slack token store and do not call Slack's API directly.
