import { rm } from "node:fs/promises";

import { AttachmentStore } from "../attachments/store.ts";
import type { ModelMessage, UserMessage } from "../model/types.ts";
import { clearSessionMetadata } from "./session-metadata.ts";
import { SessionStore, sessionTurnTextPart, startsSessionTurn, type SessionMessageEntry } from "./session-store.ts";
import { copiedToBranch } from "../sidekick/branch.ts";
export interface CreateSessionBranchOptions {
    readonly source: SessionStore;
    readonly destinationPath: string;
    readonly sessionId: string;
    readonly position: "before" | "at";
    readonly entryId?: string;
    readonly hideInheritedMessages?: boolean;
    /** Recorded in place of the source's cwd, for a branch that owns a copy of the source's chat folder. */
    readonly cwd?: string;
}

export interface CreatedSessionBranch {
    readonly store: SessionStore;
    readonly prompt?: UserMessage;
}

export type CompletedBranchDelta =
    | { readonly status: "unchanged" | "stale_cursor" }
    | { readonly status: "ready"; readonly entries: readonly SessionMessageEntry[]; readonly turns: number };

export async function completedBranchDelta(
    source: SessionStore,
    cursor: string | null,
): Promise<CompletedBranchDelta> {
    const headId = source.activeHeadId();
    if (headId === null) return { status: "unchanged" };
    const additions: SessionMessageEntry[] = [];
    let completed = false;
    let found = cursor === null;
    for await (const entry of source.walkMessageAncestors(headId)) {
        if (!completed && entry.message.role !== "assistant") continue;
        completed = true;
        if (entry.id === cursor) {
            found = true;
            break;
        }
        additions.push(entry);
    }
    if (!completed) return { status: "unchanged" };
    if (!found) return { status: "stale_cursor" };
    const turns = additions.filter((entry) => entry.message.role === "user" && entry.message.internal !== true).length;
    if (additions.length === 0 || turns === 0) return { status: "unchanged" };
    additions.reverse();
    return { status: "ready", entries: additions, turns };
}

export interface ProjectContextTurn {
    readonly person: string | null;
    readonly reply: string | null;
}

export interface CompletedProjectPageOptions {
    readonly firstSight?: true;
    readonly afterTimestamp?: string;
    readonly pageEntries?: number;
    readonly pageBytes?: number;
}

export type CompletedProjectPage =
    | {
        readonly status: "unchanged";
        readonly cursor: string | null;
        readonly nextCursor: string | null;
        readonly nextTimestamp: string | null;
    }
    | {
        readonly status: "ready";
        readonly cursor: string | null;
        readonly nextCursor: string;
        readonly nextTimestamp: string;
        readonly turns: readonly ProjectContextTurn[];
    };

export const PROJECT_CONTEXT_PAGE_ENTRIES = 256;
export const PROJECT_CONTEXT_PAGE_BYTES = 256 * 1024;

/** The last completed turn's final assistant entry, or undefined when no turn completed. */
export async function completedProjectHead(
    source: SessionStore,
    headId: string | null = source.activeHeadId(),
): Promise<{ readonly id: string; readonly timestamp: string } | undefined> {
    if (headId === null) return undefined;
    for await (const entry of source.walkMessageAncestors(headId)) {
        if (entry.message.role === "assistant"
            && entry.message.internal !== true
            && entry.message.stopReason !== "tool_use") {
            return { id: entry.id, timestamp: entry.timestamp };
        }
    }
    return undefined;
}

export async function completedProjectPage(
    source: SessionStore,
    cursor: string | null,
    options: CompletedProjectPageOptions = {},
): Promise<CompletedProjectPage> {
    const headId = source.activeHeadId();
    if (headId === null) return unchangedPage(cursor, options.afterTimestamp);
    if (options.firstSight === true) {
        const head = await completedProjectHead(source, headId);
        return head === undefined
            ? unchangedPage(cursor, options.afterTimestamp)
            : {
                status: "ready",
                cursor,
                nextCursor: head.id,
                nextTimestamp: head.timestamp,
                turns: [],
            };
    }
    const maxEntries = options.pageEntries ?? PROJECT_CONTEXT_PAGE_ENTRIES;
    const maxBytes = options.pageBytes ?? PROJECT_CONTEXT_PAGE_BYTES;
    const turns: ProjectContextTurn[] = [];
    let pageEntries = 0;
    let pageBytes = 0;
    let nextCursor: SessionMessageEntry | undefined;
    let current: {
        entries: number;
        person: string[];
        reply: string[];
        complete: boolean;
        replyContinues: boolean;
        last?: SessionMessageEntry;
    } | undefined;

    const finishTurn = (): boolean => {
        if (current === undefined || !current.complete) return false;
        pageEntries += current.entries;
        const person = current.person.length === 0 ? null : current.person.join("\n\n");
        const reply = current.reply.join("\n\n").trim() || null;
        pageBytes += Buffer.byteLength(person ?? "", "utf8") + Buffer.byteLength(reply ?? "", "utf8");
        if (person !== null || reply !== null) turns.push({ person, reply });
        nextCursor = current.last;
        current = undefined;
        return pageEntries >= maxEntries || pageBytes >= maxBytes;
    };

    for await (const entry of source.walkMessageBranchAfter(headId, {
        ...(cursor === null ? {} : { id: cursor }),
        ...(options.afterTimestamp === undefined ? {} : { timestamp: options.afterTimestamp }),
    })) {
        if (isProjectContextTurnStart(entry)) {
            // A later user prompt ends the previous turn however it ended.
            if (current !== undefined) current.complete = true;
            const full = finishTurn();
            if (full) break;
            current = { entries: 0, person: [], reply: [], complete: false, replyContinues: false };
        }
        if (current === undefined) continue;
        current.entries += 1;
        current.last = entry;
        const part = sessionTurnTextPart(entry.message);
        if (part !== undefined && part.role === "user"
            && entry.deliveryId === undefined
            && !(entry.message.role === "user" && entry.message.forwardedFrom !== undefined)
            && !(entry.message.role === "user" && entry.message.sourceAgentId !== undefined)) {
            current.person.push(part.text);
        }
        if (entry.message.role === "assistant") {
            if (entry.message.internal === true) {
                current.replyContinues = false;
            } else {
                const toolCall = entry.message.stopReason === "tool_use";
                const raw = assistantRawText(entry.message);
                const hasText = raw.trim().length > 0;
                if (toolCall) {
                    current.replyContinues = false;
                } else {
                    const continues = current.replyContinues;
                    if (continues && current.reply.length > 0 && raw.length > 0) {
                        current.reply[current.reply.length - 1] += raw;
                    } else if (hasText) {
                        current.reply = [raw];
                    }
                    // An empty length part carries no text; a later text part still continues the cut reply.
                    current.replyContinues = entry.message.stopReason === "length" && (hasText || continues);
                    // A stop reply counts as complete only because readers run while the source is idle.
                    current.complete = true;
                }
            }
        }
    }
    finishTurn();
    if (nextCursor === undefined) return unchangedPage(cursor, options.afterTimestamp);
    return {
        status: "ready",
        cursor,
        nextCursor: nextCursor.id,
        nextTimestamp: nextCursor.timestamp,
        turns,
    };
}

function assistantRawText(message: ModelMessage): string {
    return message.content.map((part) => part.type === "text" ? part.text : "").join("");
}

function unchangedPage(cursor: string | null, afterTimestamp: string | undefined): CompletedProjectPage {
    return {
        status: "unchanged",
        cursor,
        nextCursor: cursor,
        nextTimestamp: afterTimestamp ?? null,
    };
}

function isProjectContextTurnStart(entry: SessionMessageEntry): boolean {
    return entry.turnStartRecord === true || startsSessionTurn(entry.message);
}

export async function createSessionBranch(
    options: CreateSessionBranchOptions,
): Promise<CreatedSessionBranch> {
    const headId = options.source.activeHeadId();
    const promptEntry = await selectPrompt(options.source, headId, options.position, options.entryId);
    const originEntryId = options.position === "before"
        ? promptEntry?.id ?? null
        : headId;
    const destination = await SessionStore.create(options.destinationPath, {
        sessionId: options.sessionId,
        cwd: options.cwd ?? options.source.header.cwd,
        origin: {
            sessionId: options.source.header.id,
            entryId: originEntryId,
            position: options.position,
        },
        ...(options.source.header.contextAssemblyMode === undefined
            ? {}
            : { contextAssemblyMode: options.source.header.contextAssemblyMode }),
        ...(options.source.header.notesOffer === true ? { notesOffer: true } : {}),
        // Copied entries get new ids, so lastMessageId matches nothing here.
        ...(options.source.header.importedFrom === undefined
            ? {}
            : { importedFrom: options.source.header.importedFrom }),
        // The folders as the source started with them; its changes are copied below.
        ...(options.source.header.writeRoots === undefined
            ? {}
            : { writeRoots: options.source.header.writeRoots }),
        ...(options.source.header.addedFolders === undefined
            ? {}
            : { addedFolders: options.source.header.addedFolders }),
        ...(options.source.header.readRoots === undefined
            ? {}
            : { readRoots: options.source.header.readRoots }),
        ...(options.source.header.unattended === undefined
            ? {}
            : { unattended: options.source.header.unattended }),
        // The branch starts its own totals at zero.
        ...(options.source.header.limits === undefined
            ? {}
            : { limits: options.source.header.limits }),
        // A branch is its own session, not a member of the source's project.
        projectRole: null,
    });

    try {
        const modelSettings = options.source.modelSettings();
        if (modelSettings !== undefined) {
            await destination.appendModelSettings(
                modelSettings,
                options.source.modelSettingsOrigin(),
            );
        }
        const selected = options.source.selectedAgent();
        if (selected !== undefined) {
            await destination.appendSelectedAgent(selected.name, selected.snapshot);
        }
        const copied = new Set<string>();
        const copiedIds = new Map<string, string>();
        if (headId !== null) {
            for await (const entry of options.source.walkMessageBranch(headId)) {
                await copySessionMessageAttachments(options.source, destination, [entry.message], copied);
                if (entry.id === promptEntry?.id) break;
                const message = copiedToBranch(entry.message);
                const written = await destination.appendMessage(options.hideInheritedMessages === true
                    ? { ...message, internal: true } as ModelMessage
                    : message);
                copiedIds.set(entry.id, written.id);
            }
        }
        await destination.copyFolderChanges(options.source, copiedIds);
        return {
            store: destination,
            ...(promptEntry === undefined
                ? {}
                : {
                    prompt: structuredClone(
                        promptEntry.message,
                    ) as UserMessage,
                }),
        };
    } catch (error) {
        await rm(options.destinationPath, { force: true });
        await clearSessionMetadata(options.destinationPath);
        await rm(`${options.destinationPath}.attachments`, {
            recursive: true,
            force: true,
        });
        throw error;
    }
}

async function selectPrompt(
    source: SessionStore,
    headId: string | null,
    position: "before" | "at",
    entryId: string | undefined,
): Promise<SessionMessageEntry | undefined> {
    if (position === "at") {
        if (entryId !== undefined) {
            throw new Error("Clone does not accept a source entry");
        }
        return undefined;
    }
    if (entryId === undefined) {
        throw new Error("Fork requires a source user message");
    }
    if (headId !== null) {
        for await (const entry of source.walkMessageAncestors(headId)) {
            if (entry.id !== entryId) continue;
            if (entry.message.role === "user" && entry.message.internal !== true) return entry;
            break;
        }
    }
    throw new Error("Fork source must be an active user message");
}

export async function copySessionMessageAttachments(
    source: SessionStore,
    destination: SessionStore,
    messages: readonly ModelMessage[],
    copied = new Set<string>(),
): Promise<void> {
    const ids = new Set(messages.flatMap(messageAttachmentIds).filter((id) => !copied.has(id)));
    if (ids.size === 0) return;
    const metadata = new Map(
        source.attachmentRecords().map((attachment) => [
            attachment.id,
            attachment,
        ]),
    );
    const sourceFiles = new AttachmentStore(source.path);
    const destinationFiles = new AttachmentStore(destination.path);
    for (const id of ids) {
        const attachment = metadata.get(id);
        if (attachment === undefined) {
            throw new Error(`Source attachment ${id} is unavailable`);
        }
        const bytes = await sourceFiles.readImage(attachment);
        const stored = await destinationFiles.saveImage(
            bytes,
            attachment,
            attachment.name,
        );
        await destination.appendAttachment(stored);
        copied.add(id);
    }
}

function messageAttachmentIds(message: ModelMessage): string[] {
    return message.role === "user"
        ? message.content.flatMap((content) =>
            content.type === "image_attachment"
                ? [content.attachmentId]
                : []
        )
        : [];
}
