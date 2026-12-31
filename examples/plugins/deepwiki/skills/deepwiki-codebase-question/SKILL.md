---
name: deepwiki-codebase-question
description: "Answer one specific question about a GitHub repository from its DeepWiki documentation, with sources."
---

# DeepWiki codebase question

Use this for a focused question such as whether a repository supports a feature,
how a subsystem works, or what a setting changes.

Get the repository in `owner/repo` form. If the question names several
repositories, answer one at a time unless the person asked for a comparison.

Ask the question with `mcp_deepwiki_ask_wiki_question`. Keep the question
concrete and include the relevant symbol, feature or error text. If the answer
is thin, use `mcp_deepwiki_read_wiki_structure` to find a better topic and ask a
follow-up rather than guessing.

Return:

- the direct answer first;
- the reasoning or mechanism in two to five bullets;
- the DeepWiki topics you relied on, named as they appear;
- what remains uncertain or needs checking in the source.

Do not treat a generated wiki answer as authoritative when the person is about
to make a high-impact change from it.

If the DeepWiki tools are not in this chat's toolset, stop and ask the person to
reconnect the host. Do not call DeepWiki's API directly.
