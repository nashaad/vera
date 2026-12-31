---
name: deepwiki-investigate-error
description: "Investigate an error message or stack trace against a GitHub repository's DeepWiki documentation."
---

# Investigate an error with DeepWiki

Use this when someone shares an error message, stack trace or failing behavior
from a public GitHub repository.

Get the repository in `owner/repo` form. Ask DeepWiki a specific question with
`mcp_deepwiki_ask_wiki_question`, including the error text and the part of the
system where it happened. Use `mcp_deepwiki_read_wiki_contents` when the likely
area is broad, and follow up on the modules it names.

Return:

- what the error usually means for this repository;
- the likely code path or configuration involved;
- concrete checks the person can run next;
- whether this is documented behavior or an inference.

Do not present a guess as a confirmed root cause. If DeepWiki has no coverage,
say so and suggest what source files or logs would narrow it down.

If the DeepWiki tools are not in this chat's toolset, stop and ask the person to
reconnect the host. Do not call DeepWiki's API directly.
