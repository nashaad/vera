import { AttachmentStore } from "../../attachments/store.ts";
import type { ModelMessage } from "../../model/types.ts";
import type { SessionImageAttachmentMetadata } from "../../store/session-store.ts";
import { completedBranchDelta, completedProjectPage } from "../../store/session-branch.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import type { RegisteredAgentEntry } from "./support.ts";
import {
    projectContextSoftLine,
    projectContextTitle,
    projectContextTurnText,
} from "./project-context-text.ts";

export interface BranchSyncInfo {
    readonly sourceId?: string;
    readonly cursor: string | null;
    readonly ready: boolean;
}

export interface BranchSyncAttachment {
    readonly metadata: SessionImageAttachmentMetadata;
    readonly data: string;
}

export interface ProjectContextRequest {
    readonly project: {
        readonly title: string;
        readonly firstSight?: true;
        readonly afterTimestamp?: string;
    };
}

export interface BranchSyncProject {
    readonly title: string;
}

export interface BranchSyncDelta {
    readonly status: "ready";
    readonly cursor: string | null;
    readonly nextCursor: string;
    readonly turns: number;
    readonly reports?: number;
    readonly messages: readonly ModelMessage[];
    readonly attachments: readonly BranchSyncAttachment[];
    readonly project?: BranchSyncProject;
    readonly nextTimestamp?: string;
}

export interface BranchSyncRefusal {
    readonly status: "unchanged" | "stale_cursor" | "not_found" | "busy";
}

export type BranchSyncPrepared = BranchSyncDelta | BranchSyncRefusal;
export interface BranchSyncOutcome {
    readonly status: "synced" | "unchanged" | "stale_cursor" | "not_found" | "busy";
    readonly turns: number;
}

export function branchSyncInfo(reg: AgentRegistry, id: string): BranchSyncInfo | undefined {
    const entry = reg.agents.get(id);
    if (entry === undefined) return undefined;
    return {
        ...(entry.store.header.origin?.sessionId === undefined ? {} : { sourceId: entry.store.header.origin.sessionId }),
        cursor: entry.syncedSourceEntryId ?? entry.store.header.origin?.entryId ?? null,
        ready: !entry.agent.closed && !entry.agent.failed && entry.agent.status === "idle" && entry.inbound !== undefined,
    };
}

export function branchSourceReady(reg: AgentRegistry, id: string): boolean | undefined {
    const source = reg.agents.get(id);
    return source === undefined ? undefined : !source.agent.closed && !source.agent.failed && source.agent.status === "idle";
}

export async function branchSyncDelta(
    reg: AgentRegistry,
    id: string,
    cursor: string | null,
    request?: ProjectContextRequest,
): Promise<BranchSyncPrepared> {
    const source = reg.agents.get(id);
    if (source === undefined) return { status: "not_found" };
    if (source.agent.closed || source.agent.failed || source.agent.status !== "idle") return { status: "busy" };
    if (request?.project !== undefined) {
        const page = await completedProjectPage(source.store, cursor, {
            ...(request.project.firstSight === true ? { firstSight: true as const } : {}),
            ...(request.project.afterTimestamp === undefined ? {} : { afterTimestamp: request.project.afterTimestamp }),
        });
        if (page.status !== "ready") return page;
        const title = projectContextTitle(request.project.title, id);
        const messages: ModelMessage[] = page.turns.map((turn) => ({
            role: "user",
            internal: true,
            content: [{ type: "text", text: projectContextTurnText(title, turn) }],
        }));
        return {
            status: "ready",
            cursor,
            nextCursor: page.nextCursor,
            ...(page.nextTimestamp === null ? {} : { nextTimestamp: page.nextTimestamp }),
            turns: messages.length,
            messages,
            attachments: [],
            project: { title },
        };
    }
    const delta = await completedBranchDelta(source.store, cursor);
    if (delta.status !== "ready") return delta;
    const additions = delta.entries;
    const turns = delta.turns;
    const messages = additions.map((entry) => entry.message);
    const ids = new Set(messages.flatMap((message) => message.role === "user"
        ? message.content.flatMap((part) => part.type === "image_attachment" ? [part.attachmentId] : [])
        : []));
    const metadata = new Map(source.store.attachmentRecords().map((entry) => [entry.id, entry]));
    const files = new AttachmentStore(source.store.path);
    const attachments: BranchSyncAttachment[] = [];
    for (const attachmentId of ids) {
        const attachment = metadata.get(attachmentId);
        if (attachment === undefined) throw new Error(`Source attachment ${attachmentId} is unavailable`);
        attachments.push({ metadata: attachment, data: Buffer.from(await files.readImage(attachment)).toString("base64") });
    }
    return { status: "ready", cursor, nextCursor: additions.at(-1)!.id, turns, messages, attachments };
}

export async function applyBranchSync(
    reg: AgentRegistry,
    id: string,
    delta: BranchSyncDelta,
    _request?: ProjectContextRequest,
): Promise<BranchSyncOutcome> {
    const target = reg.agents.get(id);
    if (target === undefined) return { status: "not_found", turns: 0 };
    if (target.agent.closed || target.agent.failed || target.agent.status !== "idle" || target.inbound === undefined) {
        return { status: "busy", turns: 0 };
    }
    if (delta.project !== undefined) {
        let messages: readonly ModelMessage[] = delta.messages;
        let reports = delta.reports ?? 0;
        if (reports > 0) {
            const report = messages.at(-1);
            if (report !== undefined && reportAlreadyAppended(target, report)) {
                messages = messages.slice(0, -1);
                reports -= 1;
            }
        }
        if (messages.length === 0) return { status: "unchanged", turns: 0 };
        const appended = await appendHiddenContext(target, messages, {
            text: projectContextSoftLine(delta.turns, delta.project.title, reports),
            tone: "soft",
        });
        return appended
            ? { status: "synced", turns: delta.turns }
            : { status: "busy", turns: 0 };
    }
    if ((target.syncedSourceEntryId ?? target.store.header.origin?.entryId ?? null) !== delta.cursor) {
        return { status: "busy", turns: 0 };
    }
    const files = new AttachmentStore(target.store.path);
    for (const attachment of delta.attachments) {
        const stored = await files.saveImage(Buffer.from(attachment.data, "base64"), attachment.metadata, attachment.metadata.name);
        await target.store.appendAttachment(stored);
    }
    const appended = await appendHiddenContext(target, delta.messages, {
        text: `Caught up with ${delta.turns} new ${delta.turns === 1 ? "turn" : "turns"} from the primary conversation.`,
        tone: "soft",
    });
    if (!appended) return { status: "busy", turns: 0 };
    target.syncedSourceEntryId = delta.nextCursor;
    return { status: "synced", turns: delta.turns };
}

export async function appendHiddenContext(
    target: RegisteredAgentEntry,
    messages: readonly ModelMessage[],
    harnessMessage: { readonly text: string; readonly tone: "primary" | "soft" | "error" },
): Promise<boolean> {
    return target.inbound === undefined
        ? false
        : target.inbound.appendContext(messages, harnessMessage);
}

// Reports are current state, so an identical report already in the session adds nothing.
function reportAlreadyAppended(target: RegisteredAgentEntry, report: ModelMessage): boolean {
    const text = messageText(report);
    if (text === undefined) return false;
    const messages = target.store.messages();
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index]!;
        if (message.role === "user" && message.internal === true && messageText(message) === text) {
            return true;
        }
    }
    return false;
}

function messageText(message: ModelMessage): string | undefined {
    let text = "";
    for (const part of message.content) {
        if (part.type !== "text") return undefined;
        text += part.text;
    }
    return text;
}
