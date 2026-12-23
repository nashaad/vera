# slack

Vera's Slack plugin. It carries six skills and one MCP server, Slack's hosted
server at `https://mcp.slack.com/mcp`. The server needs a Slack internal app
with PKCE turned on and the MCP feature enabled. Its client ID is the only
value the package holds; the token is stored by the `vera.mcp` extension after
sign-in. Slack's discovery advertises `oauth/v2_user/authorize`, which rejects
PKCE for a loopback redirect, so `mcp.json` overrides the authorization endpoint
to `https://slack.com/oauth/v2/authorize`.

## Install

    vera plugin install examples/plugins/slack --dry-run
    vera plugin install examples/plugins/slack

Restart the resident host after install so the server joins `vera.mcp`. From
the plugin page you can skip that restart: sign in and Vera reconnects once to
load the plugin and its tools together.

## Sign in

Use **Sign in to Slack** on the plugin page, or:

    /mcp-login slack

The detail page runs the same login in a task process with a five-minute
timeout, so it works before the host has restarted. The browser opens Slack's
consent page. The token is stored under the Vera home in
`machine/extension-data/vera.mcp/tokens.json`, never in this package. The
token is renewed from its refresh token at startup, and again if Slack answers
401, so a host left running does not lose the tools when the token expires.

After signing in from the plugin page, Vera asks the host to stop once its
running turns end, then starts it again, so the Slack tools load without a
manual restart. From the TUI, `/mcp-login slack` reconnects the host once the
sign-in finishes.

## Read and write approvals

Slack's hosted server marks its read tools with `readOnlyHint`, so Vera asks for
`mcp.slack` on reads and `mcp.slack.write` on posts and other mutations. The
OAuth grant includes `chat:write` because the write tools and `slack-post-update`
post as you; dropping that scope makes the plugin read-only.

## Skills

If the Slack tools are not in the chat toolset, reconnect the host. Do not read the token store or call Slack's API directly.

- `slack-channel-digest` summarises recent channel activity.
- `slack-find-decision` finds where something was decided and cites messages.
- `slack-people-lookup` finds who knows about a topic.
- `slack-thread-recap` turns a thread into decisions, owners and open questions.
- `slack-unanswered-questions` lists questions nobody answered.
- `slack-post-update` drafts a channel update and posts it after approval.
