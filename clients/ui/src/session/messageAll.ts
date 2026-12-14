import type { DesktopBridge } from "../protocol/bridge.ts";
import { MESSAGE_SESSIONS_MAX_IDS, MESSAGE_SESSIONS_MAX_TEXT_BYTES, type MessageSessionsOrigin, type MessageSessionsResult } from "../protocol/message-sessions.ts";
import type { SessionRow } from "../protocol/sessions.ts";

export const MESSAGE_ALL_TEXT_ONLY = "@all sends text only. Remove attachments and comments first.";
export const MESSAGE_ALL_NO_RECIPIENTS = "No open sessions to message.";
export const MESSAGE_ALL_UNCONFIRMED = "Delivery is unconfirmed. Check the sessions before sending again.";
export const MESSAGE_ALL_RESTART = "Vera needs a restart to message all sessions.";
export const MESSAGE_ALL_TOO_MANY = "Message all can address up to 10,000 sessions at a time.";

export interface MessageAllFailure {
    readonly sessionId: string;
    readonly name: string;
    readonly reason: string;
}

export interface MessageAllReport {
    readonly sent: number;
    readonly failures: readonly MessageAllFailure[];
}

interface MessageAllNormal {
    readonly kind: "normal";
}

interface MessageAllRefused {
    readonly kind: "refused";
    readonly reason: string;
}

interface MessageAllSend {
    readonly kind: "send";
    readonly text: string;
}

export type MessageAllSubmission = MessageAllNormal | MessageAllRefused | MessageAllSend;

export interface MessageAllStagedContent {
    readonly files: number;
    readonly images: number;
    readonly pageCaptures: number;
    readonly reviewComments: number;
    readonly paneContexts: number;
    readonly preparingFiles: boolean;
}

export function messageAllRecipients(rows: readonly SessionRow[]): readonly SessionRow[] {
    const seen = new Set<string>();
    return rows.filter((row) => {
        if (row.parentId !== undefined || !row.live || row.archived === true || row.kind !== "interactive" || row.hasUserContent === false || seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
    });
}

export function parseMessageAllPrefix(text: string): string | undefined {
    return text.startsWith("@all ") ? text.slice(5) : undefined;
}

export function messageAllHint(count: number): string {
    if (count > MESSAGE_SESSIONS_MAX_IDS) return MESSAGE_ALL_TOO_MANY;
    return `Message all: ${count} ${count === 1 ? "session" : "sessions"}.`;
}

export function messageAllSubmission(text: string, staged: MessageAllStagedContent): MessageAllSubmission {
    const content = parseMessageAllPrefix(text);
    if (content === undefined) return { kind: "normal" };
    if (staged.preparingFiles || staged.files > 0 || staged.images > 0 || staged.pageCaptures > 0 || staged.reviewComments > 0 || staged.paneContexts > 0) {
        return { kind: "refused", reason: MESSAGE_ALL_TEXT_ONLY };
    }
    if (content.trim().length === 0) return { kind: "refused", reason: "Enter a message after @all." };
    return { kind: "send", text: content };
}

export function messageAllReport(rows: readonly SessionRow[], result: MessageSessionsResult): MessageAllReport | MessageAllRefused {
    if (!result.ok) {
        return { kind: "refused", reason: result.kind === "restart_required" ? MESSAGE_ALL_RESTART : MESSAGE_ALL_UNCONFIRMED };
    }
    const names = new Map(rows.map((row) => [row.id, row.name]));
    let sent = 0;
    const failures: MessageAllFailure[] = [];
    for (const entry of result.results) {
        if (entry.outcome === "queued") {
            sent += 1;
            continue;
        }
        const reason = entry.outcome === "failed" ? entry.detail : "No longer open.";
        failures.push({ sessionId: entry.session_id, name: names.get(entry.session_id) ?? entry.session_id, reason });
    }
    return { sent, failures };
}

export async function sendMessageAll(
    bridge: Pick<DesktopBridge, "messageSessions">,
    recipients: readonly SessionRow[],
    text: string,
    origin: MessageSessionsOrigin,
): Promise<MessageAllReport | MessageAllRefused> {
    if (recipients.length === 0) return { kind: "refused", reason: MESSAGE_ALL_NO_RECIPIENTS };
    if (recipients.length > MESSAGE_SESSIONS_MAX_IDS) {
        return { kind: "refused", reason: MESSAGE_ALL_TOO_MANY };
    }
    if (text.length > MESSAGE_SESSIONS_MAX_TEXT_BYTES || new TextEncoder().encode(text).byteLength > MESSAGE_SESSIONS_MAX_TEXT_BYTES) {
        return { kind: "refused", reason: "Message all accepts up to 256 KiB of text." };
    }
    try {
        const result = await bridge.messageSessions(recipients.map((row) => row.id), text, origin);
        return messageAllReport(recipients, result);
    } catch {
        return { kind: "refused", reason: MESSAGE_ALL_UNCONFIRMED };
    }
}
