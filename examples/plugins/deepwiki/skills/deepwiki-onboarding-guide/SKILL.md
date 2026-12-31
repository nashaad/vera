---
name: deepwiki-onboarding-guide
description: "Build an ordered reading path for someone new to a GitHub repository, using DeepWiki."
---

# DeepWiki onboarding guide

Use this when someone wants a reading path or contributor guide for a
repository.

Get the repository in `owner/repo` form and ask about the project's structure
and main entry points with DeepWiki. Use
`mcp_deepwiki_read_wiki_structure` to see the documentation sections, then
`mcp_deepwiki_ask_wiki_question` for the pieces that matter to a new
contributor: setup, architecture, tests and common change paths.

Produce a short guide:

1. a one-paragraph orientation;
2. a numbered reading order of topics or modules, each with one sentence on
   why to read it;
3. a first small task that helps the reader check their understanding;
4. questions to ask a maintainer when the wiki is silent.

Keep the guide practical and mark anything the docs did not cover.

If the DeepWiki tools are not in this chat's toolset, stop and ask the person to
reconnect the host. Do not call DeepWiki's API directly.
