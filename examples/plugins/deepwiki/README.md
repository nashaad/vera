# deepwiki

Vera's DeepWiki plugin. It carries six skills and one MCP server, the public
DeepWiki endpoint at `https://mcp.deepwiki.com/mcp`. DeepWiki documents public
GitHub repositories and answers questions about them; the public endpoint needs
no sign-in and no client ID. The plugin package holds no secret or token.

## Install

    vera plugin install examples/plugins/deepwiki --dry-run
    vera plugin install examples/plugins/deepwiki

The plugin has one MCP server and no host extension. Installing it from a folder
on the desktop app's Plugins page (Add > Install from folder) reconnects the
host once its turns end, so the DeepWiki tools load without a restart.

## Tools

The server exposes three tools that read DeepWiki's documentation, bridged as:

- `mcp_deepwiki_read_wiki_structure` lists the documentation topics for a repository
- `mcp_deepwiki_read_wiki_contents` reads the full generated documentation
- `mcp_deepwiki_ask_wiki_question` asks a question about a codebase

DeepWiki does not mark its tools read-only in the MCP tool list, so Vera asks
for approval on each call. The tools never modify a repository.

## Skills

If the DeepWiki tools are not in the chat toolset, reconnect the host. Do not
call DeepWiki's API directly.

- `deepwiki-repo-overview` explains what a repository does and where to start.
- `deepwiki-codebase-question` answers one specific question from its documentation.
- `deepwiki-find-implementation` locates a feature, symbol or behavior.
- `deepwiki-onboarding-guide` builds an ordered reading path for a new contributor.
- `deepwiki-compare-repos` compares two implementations on one question.
- `deepwiki-investigate-error` investigates an error against the repository's docs.
