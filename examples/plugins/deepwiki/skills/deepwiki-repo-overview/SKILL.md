---
name: deepwiki-repo-overview
description: "Explain what a GitHub repository does, its main modules and where to start reading, using DeepWiki."
---

# DeepWiki repository overview

Use this when someone wants to understand a repository they have not read yet.

First make sure you have the repository as `owner/repo`. If the person gave a
GitHub URL, reduce it to that form; if the repository is still unclear, ask once
and stop.

Use the DeepWiki tools Vera offers. Start with `mcp_deepwiki_read_wiki_structure`
to see which topics DeepWiki covers, then ask focused questions with
`mcp_deepwiki_ask_wiki_question` and use `mcp_deepwiki_read_wiki_contents` when
you need the broader context.

Explain, in this order:

1. what the project does in two or three sentences;
2. the main modules or layers and how they relate;
3. the usual entry point and where a newcomer should start reading;
4. anything that looks stale, missing or contradictory in the documentation.

Keep claims grounded in the DeepWiki answer or the topic names. Do not invent
file paths or symbols. Say when DeepWiki does not cover an area, and suggest
checking the repository source for decisions that depend on exact code.

If the DeepWiki tools are not in this chat's toolset, stop and ask the person to
reconnect the host. Do not call DeepWiki's API directly.
