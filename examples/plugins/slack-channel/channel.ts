/**
 * Decides what a Socket Mode envelope is allowed to do, before anything
 * reaches Vera. The rules are deliberately narrow: a DM, from one person,
 * about some text, at a bounded rate.
 */

export interface ChannelConfig {
    /** The only Slack user whose DMs are accepted. */
    readonly allowedUserId: string;
    /** Bounds on Slack-started turns. Defaults: 20 per hour, 80 per day. */
    readonly maxPerHour?: number;
    readonly maxPerDay?: number;
}

export interface AcceptedMessage {
    readonly kind: "accept";
    readonly eventId: string;
    readonly userId: string;
    readonly channelId: string;
    readonly text: string;
    readonly timestamp: string;
}

export interface IgnoredEnvelope {
    readonly kind: "ignore";
    readonly reason: string;
}

export type ChannelDecision = AcceptedMessage | IgnoredEnvelope;

interface SlackEvent {
    readonly type?: unknown;
    readonly subtype?: unknown;
    readonly bot_id?: unknown;
    readonly channel_type?: unknown;
    readonly channel?: unknown;
    readonly user?: unknown;
    readonly text?: unknown;
    readonly ts?: unknown;
    readonly event_ts?: unknown;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SEEN_LIMIT = 2_000;

export class ChannelGate {
    private readonly seen = new Set<string>();
    private readonly accepted: number[] = [];

    constructor(
        private readonly config: ChannelConfig,
        private readonly now: () => number = Date.now,
    ) {}

    decide(envelope: unknown): ChannelDecision {
        if (typeof envelope !== "object" || envelope === null) {
            return { kind: "ignore", reason: "not an envelope" };
        }
        const value = envelope as {
            type?: unknown;
            envelope_id?: unknown;
            payload?: unknown;
        };
        if (value.type !== "events_api") {
            return { kind: "ignore", reason: "not an events_api envelope" };
        }
        const event = eventOf(value.payload);
        if (event === undefined) {
            return { kind: "ignore", reason: "no event in payload" };
        }
        if (event.type !== "message") {
            return { kind: "ignore", reason: "not a message" };
        }
        if (event.subtype !== undefined || event.bot_id !== undefined) {
            return { kind: "ignore", reason: "bot message or edit" };
        }
        if (event.channel_type !== "im") {
            return { kind: "ignore", reason: "not a direct message" };
        }
        if (event.user !== this.config.allowedUserId) {
            return { kind: "ignore", reason: "sender is not allowed" };
        }
        if (typeof event.text !== "string" || event.text.trim().length === 0) {
            return { kind: "ignore", reason: "empty message" };
        }
        if (typeof event.channel !== "string" || typeof event.user !== "string") {
            return { kind: "ignore", reason: "message has no channel or user" };
        }
        const eventId = eventIdOf(value.payload) ?? (
            typeof value.envelope_id === "string" ? value.envelope_id : undefined
        );
        if (eventId === undefined) {
            return { kind: "ignore", reason: "message has no id" };
        }
        if (this.seen.has(eventId)) {
            return { kind: "ignore", reason: "already handled" };
        }
        const now = this.now();
        if (!this.withinRate(now)) {
            return { kind: "ignore", reason: "rate limit" };
        }
        this.remember(eventId);
        this.accepted.push(now);
        return {
            kind: "accept",
            eventId,
            userId: event.user,
            channelId: event.channel,
            text: event.text,
            timestamp: typeof (event.ts ?? event.event_ts) === "string"
                ? String(event.ts ?? event.event_ts)
                : "",
        };
    }

    private withinRate(now: number): boolean {
        const hour = this.config.maxPerHour ?? 20;
        const day = this.config.maxPerDay ?? 80;
        const inHour = this.accepted.filter((at) => now - at < HOUR_MS).length;
        const inDay = this.accepted.filter((at) => now - at < DAY_MS).length;
        return inHour < hour && inDay < day;
    }

    private remember(eventId: string): void {
        this.seen.add(eventId);
        if (this.seen.size > SEEN_LIMIT) {
            const oldest = this.seen.values().next().value;
            if (oldest !== undefined) this.seen.delete(oldest);
        }
    }
}

function eventOf(payload: unknown): SlackEvent | undefined {
    if (typeof payload !== "object" || payload === null) return undefined;
    const event = (payload as { event?: unknown }).event;
    return typeof event === "object" && event !== null
        ? event as SlackEvent
        : undefined;
}

function eventIdOf(payload: unknown): string | undefined {
    if (typeof payload !== "object" || payload === null) return undefined;
    const id = (payload as { event_id?: unknown }).event_id;
    return typeof id === "string" && id.length > 0 ? id : undefined;
}
