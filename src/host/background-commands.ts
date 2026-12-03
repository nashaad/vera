import { isChatFolder } from "../store/chat-folder.ts";
import type { ManagedBackgroundCommand, ManagedProcessSnapshot } from "../tools/process-runtime.ts";
import type { AgentRegistry } from "./agent-registry.ts";

export interface BackgroundCommandCursor {
    readonly sessionId: string;
    readonly processId: string;
}

export interface BackgroundCommandRow extends ManagedBackgroundCommand {
    readonly sessionId: string;
    readonly sessionName?: string;
    readonly workspace: string;
    readonly chat?: true;
}

export interface BackgroundCommandPage {
    readonly commands: readonly BackgroundCommandRow[];
    readonly runningCount: number;
    /** Start of the longest running command, absent when nothing runs. */
    readonly oldestRunningStartedAt?: number;
    readonly hasMore: boolean;
    readonly nextCursor?: BackgroundCommandCursor;
    readonly unavailable: number;
}

export type BackgroundCommandRequest =
    | { readonly action: "list"; readonly limit: number; readonly after?: BackgroundCommandCursor }
    | { readonly action: "read" | "stop"; readonly sessionId: string; readonly processId: string };

export type BackgroundCommandResult = BackgroundCommandPage | ManagedProcessSnapshot | null;

const RETENTION_MS = 10 * 60_000;
const CANDIDATE_PAGE_SIZE = 64;
const CANDIDATE_BATCH_SIZE = 8;
export const BACKGROUND_COMMAND_PAGE_SIZE = 50;

export function compareBackgroundCommands(left: BackgroundCommandCursor, right: BackgroundCommandCursor): number {
    return left.sessionId.localeCompare(right.sessionId) || left.processId.localeCompare(right.processId);
}

/** The earliest of the given start times, as the page field that carries it. */
export function oldestRunning(startedAt: readonly (number | undefined)[]): { readonly oldestRunningStartedAt?: number } {
    let oldest: number | undefined;
    for (const value of startedAt) {
        if (value !== undefined && (oldest === undefined || value < oldest)) oldest = value;
    }
    return oldest === undefined ? {} : { oldestRunningStartedAt: oldest };
}

export async function backgroundCommands(registry: AgentRegistry, request: BackgroundCommandRequest): Promise<BackgroundCommandResult> {
    if (request.action !== "list") {
        const entry = registry.agents.get(request.sessionId);
        if (entry === undefined) return null;
        if (entry.worker !== undefined) {
            if (entry.worker.backgroundCommands === undefined) throw new Error("The session process does not support background commands.");
            return await entry.worker.backgroundCommands(request.sessionId, request.action, request.processId) as ManagedProcessSnapshot | null;
        }
        return request.action === "read"
            ? registry.processRegistry.readBackground(request.sessionId, request.processId) ?? null
            : await registry.processRegistry.stopBackground(request.sessionId, request.processId) ?? null;
    }

    const limit = Math.max(0, Math.min(BACKGROUND_COMMAND_PAGE_SIZE, Math.floor(request.limit)));
    const cutoff = Date.now() - RETENTION_MS;
    let runningCount = 0;
    let unavailable = 0;
    const oldest = oldestRunning([...registry.agents.values()].map((entry) => entry.backgroundCommandsOldestStartedAt));
    if (limit === 0) {
        for (const entry of registry.agents.values()) {
            runningCount += entry.backgroundCommands ?? 0;
            if (((entry.backgroundCommands ?? 0) > 0 || (entry.backgroundCommandsChangedAt ?? 0) >= cutoff)
                && entry.worker !== undefined && (entry.worker.reportedFailure || entry.worker.backgroundCommands === undefined)) unavailable += 1;
        }
        return { commands: [], runningCount, ...oldest, hasMore: false, unavailable };
    }

    let overflow = false;
    const candidates: Array<readonly [string, (typeof registry.agents extends Map<string, infer T> ? T : never)]> = [];
    for (const [id, entry] of registry.agents) {
        runningCount += entry.backgroundCommands ?? 0;
        const eligible = (entry.backgroundCommands ?? 0) > 0 || (entry.backgroundCommandsChangedAt ?? 0) >= cutoff;
        if (!eligible) continue;
        if (entry.worker !== undefined && (entry.worker.reportedFailure || entry.worker.backgroundCommands === undefined)) {
            unavailable += 1;
            continue;
        }
        if (request.after !== undefined) {
            const order = id.localeCompare(request.after.sessionId);
            if (order < 0 || (order === 0 && request.after.processId === "\uffff")) continue;
        }
        let start = 0;
        let end = candidates.length;
        while (start < end) {
            const middle = (start + end) >>> 1;
            if (candidates[middle]![0].localeCompare(id) < 0) start = middle + 1;
            else end = middle;
        }
        if (start >= CANDIDATE_PAGE_SIZE) {
            overflow = true;
            continue;
        }
        candidates.splice(start, 0, [id, entry]);
        if (candidates.length > CANDIDATE_PAGE_SIZE) {
            candidates.pop();
            overflow = true;
        }
    }

    const commands: BackgroundCommandRow[] = [];
    const deadline = Date.now() + 2_500;
    for (let offset = 0; offset < candidates.length; offset += CANDIDATE_BATCH_SIZE) {
        if (Date.now() >= deadline && offset > 0) {
            return { commands, runningCount, ...oldest, hasMore: true, nextCursor: { sessionId: candidates[offset - 1]![0], processId: "\uffff" }, unavailable: unavailable + 1 };
        }
        const batch = candidates.slice(offset, offset + CANDIDATE_BATCH_SIZE);
        const results = await Promise.all(batch.map(async ([sessionId, entry]) => {
            try {
                if (entry.worker === undefined) return registry.processRegistry.listBackground(sessionId);
                if (entry.worker.reportedFailure || entry.worker.backgroundCommands === undefined) return undefined;
                const result = await entry.worker.backgroundCommands(sessionId, "list");
                return Array.isArray(result) ? result as readonly ManagedBackgroundCommand[] : undefined;
            } catch {
                return undefined;
            }
        }));
        for (const [index, [sessionId, entry]] of batch.entries()) {
            const records = results[index];
            if (records === undefined) {
                if (entry.worker !== undefined && !entry.worker.reportedFailure && entry.worker.backgroundCommands !== undefined) unavailable += 1;
                continue;
            }
            for (const record of records) {
                const cursor = { sessionId, processId: record.processId };
                if (request.after !== undefined && compareBackgroundCommands(cursor, request.after) <= 0) continue;
                const name = entry.store.name();
                commands.push({ ...record, sessionId, workspace: entry.agent.workspace,
                    ...(isChatFolder(entry.store.path, entry.agent.workspace) ? { chat: true as const } : {}),
                    ...(name === undefined ? {} : { sessionName: name.slice(0, 512) }) });
                if (commands.length > limit) {
                    const page = commands.slice(0, limit);
                    const last = page.at(-1)!;
                    return { commands: page, runningCount, ...oldest, hasMore: true, nextCursor: { sessionId: last.sessionId, processId: last.processId }, unavailable };
                }
            }
        }
    }
    if (overflow) {
        return { commands, runningCount, ...oldest, hasMore: true, nextCursor: { sessionId: candidates.at(-1)![0], processId: "\uffff" }, unavailable: unavailable + 1 };
    }
    return { commands, runningCount, ...oldest, hasMore: false, unavailable };
}
