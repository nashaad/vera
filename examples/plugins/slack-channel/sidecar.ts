/**
 * The Slack channel sidecar. It holds the Socket Mode connection, decides what
 * may reach Vera, runs one bounded agent turn, and posts the reply as the bot.
 *
 *   SLACK_APP_TOKEN=xapp-...
 *   SLACK_BOT_TOKEN=xoxb-...
 *   SLACK_CHANNEL_CONFIG='{"allowedUserId":"U0123","maxPerHour":20}'
 *   [SLACK_CHANNEL_LOG=<path to jsonl>]
 *   bun examples/plugins/slack-channel/sidecar.ts
 *
 * Without SLACK_BOT_TOKEN it logs the turn's answer instead of posting it.
 * A DM of "stop" blocks further turns; "start" or "resume" releases them.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { ChannelGate, type AcceptedMessage, type ChannelConfig } from "./channel.ts";
import { connectSocketMode, openSocketUrl, type SocketModeConnection } from "./socket.ts";
import { respond } from "./responder.ts";
import { postMessage } from "./reply.ts";

const appToken = process.env.SLACK_APP_TOKEN?.trim();
const botToken = process.env.SLACK_BOT_TOKEN?.trim();
const configText = process.env.SLACK_CHANNEL_CONFIG?.trim();
const logPath = process.env.SLACK_CHANNEL_LOG?.trim();
if (appToken === undefined || appToken.length === 0) {
    console.error("[slack-channel] SLACK_APP_TOKEN is required");
    process.exit(1);
}
if (configText === undefined || configText.length === 0) {
    console.error("[slack-channel] SLACK_CHANNEL_CONFIG is required");
    process.exit(1);
}

let config: ChannelConfig;
try {
    config = JSON.parse(configText) as ChannelConfig;
} catch (error) {
    console.error(
        `[slack-channel] SLACK_CHANNEL_CONFIG is not JSON: ${
            error instanceof Error ? error.message : String(error)
        }`,
    );
    process.exit(1);
}
if (typeof config.allowedUserId !== "string" || config.allowedUserId.length === 0) {
    console.error("[slack-channel] config needs allowedUserId");
    process.exit(1);
}

function log(entry: Record<string, unknown>): void {
    const line = JSON.stringify({ ...entry, at: new Date().toISOString() });
    console.log(line);
    if (logPath === undefined || logPath.length === 0) return;
    try {
        mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
        appendFileSync(logPath, `${line}\n`, { mode: 0o600 });
    } catch (error) {
        console.error(
            `[slack-channel] could not write the log: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
    }
}

const gate = new ChannelGate(config);
let connection: SocketModeConnection | undefined;
let blocked = false;
let stopping = false;
let attempts = 0;
let currentTurn: AbortController | undefined;
// One turn at a time keeps replies in order and the load bounded.
let queue: Promise<void> = Promise.resolve();

async function post(channelId: string, text: string, threadTs?: string): Promise<boolean> {
    if (botToken === undefined || botToken.length === 0) return false;
    await postMessage({
        botToken,
        channelId,
        text,
        ...(threadTs === undefined ? {} : { threadTs }),
    });
    return true;
}

async function runTurn(message: AcceptedMessage): Promise<void> {
    const started = Date.now();
    const controller = new AbortController();
    currentTurn = controller;
    try {
        const reply = await respond(
            { workspace: process.cwd() },
            message.text,
            controller.signal,
        );
        const posted = await post(message.channelId, reply, message.timestamp);
        log({
            direction: "out",
            eventId: message.eventId,
            channelId: message.channelId,
            chars: reply.length,
            posted,
            ms: Date.now() - started,
        });
    } catch (error) {
        log({
            direction: "error",
            eventId: message.eventId,
            message: error instanceof Error ? error.message : String(error),
        });
    } finally {
        if (currentTurn === controller) currentTurn = undefined;
    }
}

function handle(message: AcceptedMessage): void {
    const command = message.text.trim().toLowerCase();
    if (command === "stop") {
        blocked = true;
        currentTurn?.abort();
        queue = queue.then(async () => {
            await post(message.channelId, "Stopped. Send \"start\" when you want me again.", message.timestamp)
                .catch(() => false);
            log({ direction: "out", eventId: message.eventId, command: "stop" });
        });
        return;
    }
    if (command === "start" || command === "resume") {
        blocked = false;
        queue = queue.then(async () => {
            await post(message.channelId, "Ready.", message.timestamp).catch(() => false);
            log({ direction: "out", eventId: message.eventId, command: "start" });
        });
        return;
    }
    if (blocked) {
        log({ direction: "ignored", eventId: message.eventId, reason: "stopped" });
        return;
    }
    queue = queue.then(() => runTurn(message));
}

async function connect(): Promise<void> {
    const url = process.env.SLACK_SOCKET_URL?.trim()
        || await openSocketUrl(appToken!);
    connection = connectSocketMode({
        url,
        onStatus: (status) => {
            if (status === "hello") attempts = 0;
            log({ type: "status", status });
            if (status === "closed" && !stopping) scheduleReconnect();
        },
        onEnvelope: (envelope) => {
            const decision = gate.decide(envelope);
            if (decision.kind === "ignore") {
                log({ direction: "ignored", reason: decision.reason });
                return;
            }
            log({
                direction: "in",
                eventId: decision.eventId,
                channelId: decision.channelId,
                userId: decision.userId,
                text: decision.text,
            });
            handle(decision);
        },
    });
}

function scheduleReconnect(): void {
    attempts += 1;
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempts - 1, 6));
    log({ type: "reconnect", attempt: attempts, inMs: delay });
    const timer = setTimeout(() => {
        if (stopping) return;
        void connect().catch((error: unknown) => {
            log({
                type: "connect_failed",
                message: error instanceof Error ? error.message : String(error),
            });
            scheduleReconnect();
        });
    }, delay);
    timer.unref?.();
}

await connect();

const stop = (): void => {
    stopping = true;
    currentTurn?.abort();
    connection?.close();
    process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
