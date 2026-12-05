# slack

Vera's Slack plugin. It carries four skills and one MCP server, Slack's hosted
server at `https://mcp.slack.com/mcp`. The server needs a Slack internal app
with PKCE turned on and the MCP feature enabled. Its client ID is the only
value the package holds; the token is stored by the `vera.mcp` extension after
sign-in.

## Install

    vera plugin install examples/plugins/slack --dry-run
    vera plugin install examples/plugins/slack

Restart the resident host after install so the server joins `vera.mcp`.

## Sign in

    /mcp-login slack

The browser opens Slack's consent page. The token is stored under the Vera
home in `machine/extension-data/vera.mcp/tokens.json`, never in this package.
Restart the host once more so the Slack tools load into a chat.

## Skills

- `slack-channel-digest` summarises recent channel activity.
- `slack-find-decision` finds where something was decided and cites messages.
- `slack-thread-recap` turns a thread into decisions, owners and open questions.
- `slack-post-update` drafts a channel update and posts it after approval.
