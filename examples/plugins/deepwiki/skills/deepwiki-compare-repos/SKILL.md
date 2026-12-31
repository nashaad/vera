---
name: deepwiki-compare-repos
description: "Compare two repositories or implementations on one technical question using DeepWiki."
---

# Compare repositories with DeepWiki

Use this when someone wants to compare two GitHub repositories or libraries on a
specific topic.

Get both repositories in `owner/repo` form and pin down the comparison topic.
Ask the same question of each repository with `mcp_deepwiki_ask_wiki_question`;
DeepWiki accepts a list of repositories, but asking separately makes it easier
to see which answer came from where.

Then summarize:

- what both implementations do the same way;
- where they differ, in a short table or paired bullets;
- the trade-off or context that could make one fit better;
- gaps: topics one repository's wiki does not cover or where the answer was
  unclear.

Do not rank one above the other without a stated criterion from the person or
clear evidence from the answers. Separate documented behavior from inference.

If the DeepWiki tools are not in this chat's toolset, stop and ask the person to
reconnect the host. Do not call DeepWiki's API directly.
