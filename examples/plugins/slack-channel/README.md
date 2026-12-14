# slack-channel (work in progress)

The channel half: a Slack DM starts work in Vera. It connects over Socket
Mode, filters what may reach Vera, runs one bounded agent turn, and posts the
reply as the bot.

## What it does today

- Opens a Socket Mode connection with an app-level token (`xapp-`).
- Acknowledges every envelope before doing anything else.
- Accepts only direct messages from one Slack user ID.
- Drops bots, edits, channel messages, empty text and duplicates.
- Caps accepted turns per hour and per day.
- Runs one agent turn per accepted message with exactly two tools:
  `create_task` and `read_status`, both served by this process against the
  same Arc store the host uses. No shell, no file edits, no Slack tools.
- Posts the reply as the bot, in the same DM thread.
- A DM of `stop` aborts the running turn and blocks further ones; `start` or
  `resume` releases them.
- Logs every message in and out as JSONL, to stdout and optionally a file.
- Reconnects with exponential backoff when Slack closes the socket.

## Run it

```sh
SLACK_APP_TOKEN=xapp-... \
SLACK_BOT_TOKEN=xoxb-... \
SLACK_CHANNEL_CONFIG='{"allowedUserId":"U0123","maxPerHour":20,"maxPerDay":80}' \
SLACK_CHANNEL_LOG=/path/to/slack-channel.jsonl \
bun examples/plugins/slack-channel/sidecar.ts
```

Without `SLACK_BOT_TOKEN` the sidecar logs the turn's answer instead of posting
it. Without `SLACK_CHANNEL_LOG` it logs to stdout only.

`SLACK_SOCKET_URL` points the client at a fixed WebSocket URL instead of
calling `apps.connections.open`; the tests use it with a fake server.

## Slack app setup (needed before a real run)

The existing Slack app can carry this alongside the MCP server:

1. Bot scopes in **OAuth & Permissions**: `im:history`, `im:read`,
   `chat:write`, `users:read`. The first one creates the bot user.
2. **App Home -> Show Tabs**: turn on **Messages Tab** and tick
   "Allow users to send Slash commands and messages from the messages tab".
3. **Socket Mode**: turn on, and generate an app-level token with
   `connections:write` (`xapp-`).
4. **Event Subscriptions**: subscribe to `message.im`.
5. **Install App**: reinstall, and keep the Bot User OAuth Token (`xoxb-`).
6. DM the bot once, and copy your member ID into `allowedUserId`.

## Distribution

This is a single-workspace setup: the tokens live on one machine and the
connection serves one install. Letting anyone add the app from any workspace
needs a distributed Slack app with a hosted relay that owns the per-workspace
bot tokens and routes events to each person's Vera. That is a separate project
with infrastructure, not a change to this plugin.

## Next

- Channel mentions and tasks assigned in a channel, not only DMs.
- A signed, versioned task envelope instead of the raw message text.
- Run the turn with a per-conversation Arc project rather than the store root.
