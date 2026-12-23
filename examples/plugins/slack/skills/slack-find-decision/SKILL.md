---
name: slack-find-decision
description: "Find where a decision was made in Slack and cite the messages: use when someone asks when, where or why something was decided."
---

# Find a Slack decision

Turn the question into two or three search phrases. Search Slack messages for
each phrase and for the names or dates the person mentioned. Prefer a message
that states the outcome over one that only discusses options.

For each candidate, read enough of its thread to tell whether the decision was
confirmed. Return:

- the decision in one sentence;
- the channel and date;
- the people who made or confirmed it;
- a link to the message;
- a short exact quote;
- how confident you are, and what is still missing.

If two decisions conflict, show both in date order and say which one came
later. If you find nothing, say which phrases you tried and what you saw. Do
not present a proposal as a decision.
If the Slack tools are not in this chat's toolset, stop and ask the person to reconnect the host. Do not read the Slack token store and do not call Slack's API directly.
