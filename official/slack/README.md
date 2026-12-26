# slack

Vera's Slack plugin. It carries six skills and one MCP server, Slack's hosted
server at `https://mcp.slack.com/mcp`. The server needs a Slack internal app
with PKCE turned on and the MCP feature enabled; `slack-app-manifest.json`
describes that app. The package holds the OAuth client ID in `mcp.json` and no
token. The `vera.mcp` extension stores the token after sign-in.

Slack's discovery advertises `oauth/v2_user/authorize`, which does not accept
PKCE with a loopback redirect, so `mcp.json` sets the authorization endpoint to
`https://slack.com/oauth/v2/authorize`.

## Availability

The app does not list or ship this plugin; it is installed by path. Slack
accepts the client ID in `mcp.json` only from the workspace that owns the Slack
app. Signing in from another workspace fails with
`invalid_team_for_non_distributed_app`.

Two entries list a plugin in the app: its folder in
`clients/desktop/src/plugin-catalog.ts` and its `listing.json` in
`clients/ui/src/plugins/catalog.ts`.

## Install

    vera plugin install official/slack --dry-run
    vera plugin install official/slack

Installing copies the package into the Vera home and records it. The host
loads the server through `vera.mcp` on its next start. In the desktop app, use
Plugins > Add > Install from folder and choose this folder.

## Sign in

In the desktop app, open the plugin in Plugins > Yours and use **Sign in to
slack**, or run in a chat:

    /mcp-login slack

The browser opens Slack's consent page. The token is stored under the Vera home
in `machine/extension-data/vera.mcp/tokens.json`, never in this package. Vera
renews the token from its refresh token at startup, and again when Slack
answers 401.

After sign-in from the plugin's sheet, Vera reconnects the host once its running
turns end. In the TUI, `/mcp-login slack` reconnects the host when the sign-in
finishes.

## Read and write approvals

Slack's hosted server marks its read tools with `readOnlyHint`. Vera asks for
approval under `mcp.slack` for reads and under `mcp.slack.write` for posts and
other changes. The OAuth grant includes `chat:write`, which the write tools and
`slack-post-update` use to post as the signed-in person. Without that scope the
plugin is read-only.

## Skills

If the Slack tools are not in the chat toolset, reconnect the host. Do not read
the token store or call Slack's API directly.

- `slack-channel-digest` summarises recent channel activity.
- `slack-find-decision` finds where something was decided and cites messages.
- `slack-people-lookup` finds who knows about a topic.
- `slack-thread-recap` turns a thread into decisions, owners and open questions.
- `slack-unanswered-questions` lists questions nobody answered.
- `slack-post-update` drafts a channel update and posts it after approval.
