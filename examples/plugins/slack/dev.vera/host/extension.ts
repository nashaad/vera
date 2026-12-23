import { readFileSync } from "node:fs";
import { join } from "node:path";

const SLACK_POST_MESSAGE_URL = "https://slack.com/api/chat.postMessage";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_TEXT_CHARS = 40_000;

interface VeraExtensionApiShape {
    readonly storage: { readonly machine: string };
    readonly tools: {
        register(spec: Record<string, unknown>): void;
    };
}

interface SlackBotTokens {
    readonly botToken: string;
}

function readBotToken(storageMachine: string): SlackBotTokens | undefined {
    try {
        const parsed: unknown = JSON.parse(
            readFileSync(join(storageMachine, "tokens.json"), "utf8"),
        );
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return undefined;
        }
        const botToken = (parsed as { botToken?: unknown }).botToken;
        return typeof botToken === "string" && /^xoxb-/.test(botToken)
            ? { botToken }
            : undefined;
    } catch {
        return undefined;
    }
}

function stringInput(
    input: Readonly<Record<string, unknown>>,
    name: string,
): string | undefined {
    const value = input[name];
    return typeof value === "string" && value.length > 0 ? value : undefined;
}

function slackErrorText(error: string): string {
    if (error === "not_in_channel") return "The Vera bot is not in that channel. Invite it there first.";
    if (error === "channel_not_found") return "Slack could not find that channel or user.";
    if (error === "invalid_auth" || error === "token_revoked" || error === "account_inactive") {
        return "Slack rejected the saved Vera bot token. Update it under Plugins > Slack > Vera bot.";
    }
    if (error === "missing_scope") return "The Vera bot token lacks the scope Slack needs to post.";
    return `Slack refused the message (${error}).`;
}

export function activate(vera: VeraExtensionApiShape): void {
    vera.tools.register({
        name: "slack_bot_post_message",
        description:
            "Post a message in Slack as Vera's bot user (not as the signed-in person). "
            + "Use when someone asks Vera to send a message as the Vera bot. Requires the Vera bot tokens from Plugins > Slack.",
        permissionOperation: "slack.bot.write",
        parallel: false,
        inputSchema: {
            type: "object",
            properties: {
                channel: {
                    type: "string",
                    description: "Slack channel ID (C...), or a user ID (U...) to message that person directly.",
                },
                text: {
                    type: "string",
                    description: "Message text to post.",
                },
                thread_ts: {
                    type: "string",
                    description: "Optional Slack message timestamp to reply in that thread.",
                },
            },
            required: ["channel", "text"],
            additionalProperties: false,
        },
        async run(request: {
            input: Readonly<Record<string, unknown>>;
            signal: AbortSignal;
        }) {
            const tokens = readBotToken(vera.storage.machine);
            if (tokens === undefined) {
                return {
                    output:
                        "Vera's Slack bot tokens are not set up. Open Plugins > Slack > Vera bot and save them first.",
                    isError: true,
                };
            }
            const channel = stringInput(request.input, "channel");
            const text = stringInput(request.input, "text");
            const threadTs = stringInput(request.input, "thread_ts");
            if (channel === undefined || channel.length > 256) {
                return { output: "Provide a Slack channel ID or user ID.", isError: true };
            }
            if (text === undefined || text.length > MAX_TEXT_CHARS) {
                return {
                    output: `Provide message text of at most ${MAX_TEXT_CHARS} characters.`,
                    isError: true,
                };
            }
            if (threadTs !== undefined && !/^\d+\.\d+$/.test(threadTs)) {
                return { output: "thread_ts must be a Slack message timestamp.", isError: true };
            }

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
            const onAbort = (): void => controller.abort();
            request.signal.addEventListener("abort", onAbort, { once: true });
            try {
                const response = await fetch(SLACK_POST_MESSAGE_URL, {
                    method: "POST",
                    headers: {
                        authorization: `Bearer ${tokens.botToken}`,
                        "content-type": "application/json; charset=utf-8",
                    },
                    body: JSON.stringify({
                        channel,
                        text,
                        ...(threadTs === undefined ? {} : { thread_ts: threadTs }),
                    }),
                    signal: controller.signal,
                });
                if (!response.ok) {
                    return {
                        output: `Slack refused the message (HTTP ${response.status}).`,
                        isError: true,
                    };
                }
                const body = await response.json() as {
                    ok?: unknown;
                    error?: unknown;
                    ts?: unknown;
                };
                if (body.ok !== true) {
                    const code = typeof body.error === "string" ? body.error : "unknown_error";
                    return { output: slackErrorText(code), isError: true };
                }
                return {
                    output: `Posted to ${channel} as Vera bot${threadTs === undefined ? "" : " in the thread"}.`,
                };
            } catch (error) {
                if (controller.signal.aborted) {
                    return { output: "Posting to Slack was cancelled or timed out.", isError: true };
                }
                const reason = error instanceof Error ? error.message : String(error);
                return { output: `Vera could not reach Slack: ${reason}`, isError: true };
            } finally {
                clearTimeout(timer);
                request.signal.removeEventListener("abort", onAbort);
            }
        },
    });
}
