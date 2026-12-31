---
name: deepwiki-find-implementation
description: "Locate where a feature, symbol or behavior is implemented in a GitHub repository using DeepWiki."
---

# Find an implementation with DeepWiki

Use this when someone asks where something lives or how a path through the code
works.

Confirm the repository in `owner/repo` form and the feature, symbol or behavior
to find. Ask DeepWiki with `mcp_deepwiki_ask_wiki_question`, phrasing the
question around where the behavior is implemented and which modules take part.

Check the topic list with `mcp_deepwiki_read_wiki_structure` if the first answer
does not name a module or file area. Then follow up with one narrower question
for the entry point or call path.

Report:

- the likely starting point or module;
- the sequence of parts that handle the behavior;
- the DeepWiki topics used;
- confidence, and any file path that should be verified in the source.

Never invent exact line numbers or file paths. If DeepWiki only describes a
module and not an exact file, say so.

If the DeepWiki tools are not in this chat's toolset, stop and ask the person to
reconnect the host. Do not call DeepWiki's API directly.
