import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ModelMessage } from "../../model/types.ts";
import { PROJECT_CHAT_FORWARDED_SOURCE } from "../../model/forwarded-source.ts";
import { SessionStore } from "../../store/session-store.ts";
import { canonicalPermissionPath } from "../../engine/workspace-scope.ts";
import type { ToolOutput } from "../../tools/types.ts";
import type {
    CloseThreadEffect,
    MessageThreadEffect,
    ProjectThreadEffect,
    ReadThreadEffect,
    StartThreadEffect,
    ThreadStatusEffect,
} from "../../tools/types.ts";
import type { AgentRegistry } from "../agent-registry.ts";
import type { RegisteredAgentSummary } from "./support.ts";

const RECENT_MESSAGE_LIMIT = 50;
const RECENT_PROMPT_LIMIT = 50;
const RECENT_ENTRY_LIMIT = 500;
const RECENT_TEXT_BYTES = 4_096;
const RECENT_TOTAL_BYTES = 16_384;
const MESSAGE_PAGE_BYTES = 32_768;
const MAX_FORWARDED_BYTES = 32_768;

interface ProjectSessionPlan {
    readonly id: string;
    readonly title: string;
    readonly role: "coordinator" | "thread";
    readonly folder: string;
    readonly files: string;
    readonly folders: readonly string[];
    readonly plan_path: string;
}

interface ProjectLookup {
    readonly project: ProjectSessionPlan | null;
}

interface ProjectThreadRecord {
    readonly sessions: readonly {
        readonly id: string;
        readonly role: "coordinator" | "thread";
        readonly values: Record<string, {
            readonly value: unknown;
            readonly by: string;
            readonly at: number;
        }>;
    }[];
}

export function isProjectThreadEffect(effect: { readonly type: string }): effect is ProjectThreadEffect {
    return effect.type === "start_thread"
        || effect.type === "message_thread"
        || effect.type === "read_thread"
        || effect.type === "thread_status"
        || effect.type === "close_thread";
}

export async function applyProjectThreadEffect(
    registry: AgentRegistry,
    callerId: string,
    effect: ProjectThreadEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    try {
        switch (effect.type) {
            case "start_thread":
                return await startThread(registry, callerId, effect, signal);
            case "message_thread":
                return await messageThread(registry, callerId, effect, signal);
            case "read_thread":
                return await readThread(registry, callerId, effect, signal);
            case "thread_status":
                return await threadStatus(registry, callerId, signal);
            case "close_thread":
                return await closeThread(registry, callerId, effect, signal);
        }
    } catch (error) {
        return failure(error instanceof Error ? error.message : String(error));
    }
}

async function startThread(
    registry: AgentRegistry,
    callerId: string,
    effect: StartThreadEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const caller = await coordinatorPlan(registry, callerId, signal);
    const callerEntry = registry.agents.get(callerId);
    if (callerEntry === undefined) return failure("This session is not a project coordinator.");
    const forwarded = await checkedForwarded(
        callerEntry.store,
        effect.forwarded,
    );
    if (forwarded === false) {
        return failure("forwarded must be the person's exact words from this conversation.");
    }
    const folders = caller.folders ?? [];
    const files = caller.files ?? callerEntry.store.header.cwd;
    const folder = effect.folder === undefined
        ? folders[0] ?? files
        : resolve(callerEntry.store.header.cwd, effect.folder);
    if (effect.folder === undefined && folders.length === 0) {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
    }
    const threadId = randomUUID();
    // The caller's turn may have been cancelled; cleanup still has to run.
    const cleanup = new AbortController().signal;
    try {
        await projectRequest(registry, "add-session", {
            project_id: caller.id,
            session_id: threadId,
            role: "thread",
        }, signal);
    } catch {
        await projectRequest(registry, "remove-session", {
            project_id: caller.id,
            session_id: threadId,
        }, cleanup).catch(() => undefined);
        return failure("The thread could not be started.");
    }
    let created;
    try {
        created = await registry.create({
            id: threadId,
            workspace: folder,
            agentName: "thread",
            title: effect.title,
        });
        const plan = await projectRequest(registry, "for-session", {
            session_id: threadId,
        }, signal) as ProjectLookup;
        const planPath = plan.project?.plan_path;
        if (planPath === undefined) throw new Error("The thread plan is unavailable.");
        const entry = registry.agents.get(threadId);
        if (entry === undefined) throw new Error("The thread is unavailable.");
        // The evaluator canonicalizes tool paths, so the grant must name the same form or a symlinked home never matches.
        const grantPath = canonicalPermissionPath(planPath);
        await entry.store.appendPermissionGrants([
            {
                kind: "action",
                when: { tool: "edit", verb: "write", path: grantPath },
                scope: "session",
                lifetime: "session",
            },
            {
                kind: "action",
                when: { tool: "write", verb: "write", path: grantPath },
                scope: "session",
                lifetime: "session",
            },
        ]);
        const descriptionPath = join(caller.folder, "description.md");
        const firstMessage = effect.brief.endsWith("\n")
            ? `${effect.brief}Project description: ${descriptionPath}`
            : `${effect.brief}\nProject description: ${descriptionPath}`;
        entry.agent.sendPrompt(
            firstMessage,
            false,
            forwarded === undefined
                ? undefined
                : { content: forwarded, from: PROJECT_CHAT_FORWARDED_SOURCE },
            callerId,
            { descriptionPath },
        );
        return success(JSON.stringify({
            thread_id: threadId,
            plan_path: planPath,
            workspace: created.workspace,
        }));
    } catch (error) {
        await registry.closeAgent(threadId).catch(() => undefined);
        await projectRequest(registry, "remove-session", {
            project_id: caller.id,
            session_id: threadId,
        }, cleanup).catch(() => undefined);
        return failure(
            error instanceof Error && error.message.startsWith("Session workspace is unavailable:")
                ? error.message
                : "The thread could not be started.",
        );
    }
}

async function messageThread(
    registry: AgentRegistry,
    callerId: string,
    effect: MessageThreadEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const caller = await coordinatorPlan(registry, callerId, signal);
    const target = await threadPlan(registry, caller.id, effect.threadId, signal);
    if (target === undefined) return failure(`No thread ${effect.threadId} in this project.`);
    if (effect.message === undefined && effect.forwarded === undefined) {
        return failure("Give message or forwarded.");
    }
    const callerEntry = registry.agents.get(callerId);
    if (callerEntry === undefined) return failure("This session is not a project coordinator.");
    const forwarded = await checkedForwarded(callerEntry.store, effect.forwarded);
    if (forwarded === false) {
        return failure("forwarded must be the person's exact words from this conversation.");
    }
    if (effect.message === undefined && forwarded === undefined) {
        return failure("Give message or forwarded.");
    }
    let entry = registry.agents.get(effect.threadId);
    if (entry === undefined) {
        const resumed = await resumeThread(registry, effect.threadId);
        if (resumed === false) return failure("The thread could not be resumed.");
        entry = registry.agents.get(effect.threadId);
        if (entry === undefined) return failure("The thread could not be resumed.");
    }
    try {
        entry.agent.sendPrompt(
            effect.message ?? "",
            false,
            forwarded === undefined
                ? undefined
                : { content: forwarded, from: PROJECT_CHAT_FORWARDED_SOURCE },
            effect.message === undefined ? undefined : callerId,
        );
    } catch {
        return failure("The message could not be sent.");
    }
    // A closed value on a thread that just accepted a message is stale; clearing it is bookkeeping after the send.
    const cleanup = new AbortController().signal;
    try {
        await projectRequest(registry, "set-values", {
            project_id: caller.id,
            session_id: effect.threadId,
            set: { closed: { value: null, by: "coordinator" } },
        }, cleanup);
    } catch (error) {
        try {
            registry.options.hostLog?.({
                type: "project_thread_closed_clear_failed",
                level: "warn",
                session_id: effect.threadId,
                message: error instanceof Error ? error.message : String(error),
            });
        } catch {
        }
    }
    return success(JSON.stringify({ thread_id: effect.threadId, sent: true }));
}

async function readThread(
    registry: AgentRegistry,
    callerId: string,
    effect: ReadThreadEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const caller = await coordinatorPlan(registry, callerId, signal);
    const target = await threadPlan(registry, caller.id, effect.threadId, signal);
    if (target === undefined) return failure(`No thread ${effect.threadId} in this project.`);
    const summary = await readSummary(registry, effect.threadId);
    const live = registry.agents.get(effect.threadId);
    if (summary === undefined && live === undefined) {
        return failure(`No thread ${effect.threadId} in this project.`);
    }
    let store: SessionStore | undefined;
    let opened: SessionStore | undefined;
    try {
        store = live?.store;
        if (store === undefined) {
            if (summary?.session_path === undefined) throw new Error("The thread has no session.");
            opened = await SessionStore.openReadOnly(summary.session_path);
            store = opened;
        }
        if (effect.messageId !== undefined) {
            return await readOneMessage(store, effect);
        }
        return await readRecentMessages(store, effect.limit ?? 20);
    } catch (error) {
        return failure(
            error instanceof Error && error.message === "That message has no text."
                ? error.message
                : "The thread's messages could not be read.",
        );
    } finally {
        await opened?.closeReadOnly().catch(() => undefined);
    }
}

async function readOneMessage(store: SessionStore, effect: ReadThreadEffect): Promise<ToolOutput> {
    const entry = await store.readActiveMessageEntry(effect.messageId!);
    if (entry === undefined) return failure(`No message ${effect.messageId} in this thread.`);
    const text = messageText(entry.message);
    if (text.length === 0) throw new Error("That message has no text.");
    const bytes = Buffer.from(text, "utf8");
    const offset = Math.min(effect.offset ?? 0, bytes.length);
    const page = decodePage(bytes.subarray(offset, offset + MESSAGE_PAGE_BYTES));
    return success(JSON.stringify({
        message_id: effect.messageId,
        offset,
        next_offset: offset + page.bytes,
        text: page.text,
    }));
}

async function readRecentMessages(store: SessionStore, limit: number): Promise<ToolOutput> {
    const entries = await store.readRecentSessionMessages(
        RECENT_PROMPT_LIMIT,
        RECENT_ENTRY_LIMIT,
        RECENT_TOTAL_BYTES,
        ["user", "assistant"],
        RECENT_TEXT_BYTES,
    );
    const rows = entries.filter(
        (entry) => entry.role === "user" || entry.role === "assistant",
    );
    const selected = rows.slice(-Math.min(Math.max(limit, 1), RECENT_MESSAGE_LIMIT));
    const messages: { id: string; role: "user" | "assistant"; text: string; truncated: boolean }[] = [];
    let used = 0;
    let truncated = selected.length < rows.length;
    for (let index = selected.length - 1; index >= 0; index -= 1) {
        const row = selected[index]!;
        const remaining = RECENT_TOTAL_BYTES - used;
        if (remaining <= 0) {
            truncated = true;
            break;
        }
        const capped = truncateUtf8(row.text, RECENT_TEXT_BYTES);
        const body = truncateUtf8(capped.text, remaining);
        if (body.text.length === 0 && capped.text.length > 0) {
            truncated = true;
            break;
        }
        const cut = row.truncated === true || capped.truncated || body.truncated;
        used += Buffer.byteLength(body.text, "utf8");
        messages.push({
            id: row.id,
            role: row.role as "user" | "assistant",
            text: body.text,
            truncated: cut,
        });
        if (cut) truncated = true;
    }
    messages.reverse();
    return success(JSON.stringify({ messages, truncated }));
}

async function threadStatus(
    registry: AgentRegistry,
    callerId: string,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const caller = await coordinatorPlan(registry, callerId, signal);
    let record: ProjectThreadRecord;
    try {
        record = await projectRequest(registry, "get", { id: caller.id }, signal) as ProjectThreadRecord;
    } catch {
        return failure("The project's threads could not be read.");
    }
    const live = new Map(registry.list().map((summary) => [summary.id, summary]));
    const stored = new Map<string, RegisteredAgentSummary>();
    if (registry.storedPeers !== undefined) {
        for (const summary of await registry.storedPeers.list()) stored.set(summary.id, summary);
    }
    const rows = record.sessions
        .filter((session) => session.role === "thread")
        .map((session) => {
            const current = live.get(session.id) ?? stored.get(session.id);
            const closed = session.values.closed;
            const closedAt = closed?.value === true ? closed.at : undefined;
            const updatedAt = current?.updated_at === undefined
                ? undefined
                : Date.parse(current.updated_at);
            const stayClosed = closedAt !== undefined
                && (updatedAt === undefined || Number.isNaN(updatedAt) || updatedAt <= closedAt);
            const entry = registry.agents.get(session.id);
            const status = stayClosed
                ? "closed"
                : entry?.agent.failed === true
                    ? "failed"
                    : entry !== undefined
                        ? entry.agent.status
                        : current?.status ?? "missing";
            return {
                id: session.id,
                title: current?.title ?? current?.name ?? "Untitled",
                status,
                live: entry !== undefined && entry.agent.closed === false,
                last_update: current?.updated_at ?? (closedAt === undefined
                    ? undefined
                    : new Date(closedAt).toISOString()),
            };
        });
    return success(JSON.stringify({ threads: rows }));
}

async function closeThread(
    registry: AgentRegistry,
    callerId: string,
    effect: CloseThreadEffect,
    signal: AbortSignal,
): Promise<ToolOutput> {
    const caller = await coordinatorPlan(registry, callerId, signal);
    const target = await threadPlan(registry, caller.id, effect.threadId, signal);
    if (target === undefined) return failure(`No thread ${effect.threadId} in this project.`);
    if (registry.agents.has(effect.threadId)) {
        const closed = await registry.closeAgentTree(effect.threadId);
        if (closed.status !== "closed") return failure("The thread could not be closed.");
    }
    try {
        await projectRequest(registry, "set-values", {
            project_id: caller.id,
            session_id: effect.threadId,
            set: { closed: { value: true, by: "coordinator" } },
        }, signal);
    } catch {
        return failure("The thread could not be closed.");
    }
    return success(JSON.stringify({ thread_id: effect.threadId, closed: true }));
}

async function coordinatorPlan(
    registry: AgentRegistry,
    callerId: string,
    signal: AbortSignal,
): Promise<ProjectSessionPlan> {
    let lookup: ProjectLookup;
    try {
        lookup = await projectRequest(registry, "for-session", {
            session_id: callerId,
        }, signal) as ProjectLookup;
    } catch {
        throw new Error("This session is not a project coordinator.");
    }
    if (lookup.project === null || lookup.project.role !== "coordinator") {
        throw new Error("This session is not a project coordinator.");
    }
    return lookup.project;
}

async function threadPlan(
    registry: AgentRegistry,
    projectId: string,
    threadId: string,
    signal: AbortSignal,
): Promise<ProjectSessionPlan | undefined> {
    let lookup: ProjectLookup;
    try {
        lookup = await projectRequest(registry, "for-session", {
            session_id: threadId,
        }, signal) as ProjectLookup;
    } catch {
        return undefined;
    }
    const project = lookup.project;
    return project !== null
        && project.role === "thread"
        && project.id === projectId
        ? project
        : undefined;
}

async function checkedForwarded(
    store: SessionStore,
    forwarded: string | undefined,
): Promise<string | undefined | false> {
    if (forwarded === undefined) return undefined;
    if (Buffer.byteLength(forwarded, "utf8") > MAX_FORWARDED_BYTES) {
        throw new Error(`forwarded must be at most ${MAX_FORWARDED_BYTES} bytes.`);
    }
    const trimmed = forwarded.trim();
    if (trimmed.length === 0) return false;
    const prompts = await store.recentPersonPrompts(RECENT_PROMPT_LIMIT, RECENT_ENTRY_LIMIT);
    return prompts.some((prompt) => prompt.includes(trimmed)) ? trimmed : false;
}

async function readSummary(
    registry: AgentRegistry,
    sessionId: string,
): Promise<RegisteredAgentSummary | undefined> {
    if (registry.storedPeers === undefined) return undefined;
    return await registry.storedPeers.withTarget(sessionId, async (summary) => summary);
}

async function resumeThread(
    registry: AgentRegistry,
    sessionId: string,
): Promise<boolean> {
    if (registry.storedPeers === undefined) return false;
    const resumed = await registry.storedPeers.withTarget(sessionId, async (summary, resume) => {
        if (summary === undefined) return undefined;
        try {
            await resume();
            return true;
        } catch {
            return null;
        }
    });
    return resumed === true;
}

async function projectRequest(
    registry: AgentRegistry,
    name: string,
    payload: Record<string, unknown>,
    signal: AbortSignal,
): Promise<unknown> {
    const request = registry.options.projectRequest;
    if (request === undefined) throw new Error("Projects are unavailable.");
    return await request(name, payload as never, signal);
}

function messageText(message: ModelMessage): string {
    return message.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
}

function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
    const bytes = Buffer.from(text, "utf8");
    if (bytes.length <= maxBytes) return { text, truncated: false };
    return { text: decodePage(bytes.subarray(0, maxBytes)).text, truncated: true };
}

function decodePage(bytes: Buffer): { text: string; bytes: number } {
    let end = bytes.length;
    let index = end - 1;
    while (index >= 0 && (bytes[index]! & 0xc0) === 0x80) index -= 1;
    const lead = bytes[index];
    if (lead !== undefined) {
        const needed = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
        if (index + needed > end) end = index;
    }
    return { text: bytes.subarray(0, end).toString("utf8"), bytes: end };
}

function success(output: string): ToolOutput {
    return { kind: "output", output, isError: false };
}

function failure(output: string): ToolOutput {
    return { kind: "output", output, isError: true };
}
