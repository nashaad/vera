import type { RegisteredAgentSummary } from "../agent-registry/support.ts";
import type {
    BranchSyncDelta,
    BranchSyncOutcome,
    BranchSyncPrepared,
    ProjectContextRequest,
} from "../agent-registry/context-sync.ts";
import {
    PROJECT_CONTEXT_DELTA_BYTES,
    PROJECT_CONTEXT_DELTA_MESSAGES,
    PROJECT_CONTEXT_WINDOW_BYTES,
    projectContextTitle,
} from "../agent-registry/project-context-text.ts";
import type { ModelMessage } from "../../model/types.ts";
import type { ProjectContextCursor, ProjectContextCursorStore } from "../../store/project-context-cursors.ts";
import type { ProjectMembershipReader } from "./project-membership.ts";

function modelMessageBytes(message: ModelMessage): number {
    let bytes = 0;
    for (const part of message.content) {
        if (part.type === "text") bytes += Buffer.byteLength(part.text, "utf8");
    }
    return bytes;
}

export interface ProjectContextTransport {
    projectContextPage(
        id: string,
        cursor: string | null,
        request: ProjectContextRequest,
    ): Promise<BranchSyncPrepared>;
    applyProjectContext(
        id: string,
        delta: BranchSyncDelta,
        request: ProjectContextRequest,
    ): Promise<BranchSyncOutcome>;
}

export interface ProjectContextFeederOptions {
    readonly list: () => readonly RegisteredAgentSummary[];
    readonly onChanged: (listener: () => void) => () => void;
    readonly membership: ProjectMembershipReader;
    readonly transport: ProjectContextTransport;
    readonly cursors: ProjectContextCursorStore;
    readonly schedule?: (run: () => void) => void;
}

interface ThreadSeed {
    readonly threadId: string;
    readonly title: string;
    readonly cursor: ProjectContextCursor;
}

interface DueProject {
    readonly firstSightTime: string;
}

export class ProjectContextFeeder {
    private readonly options: ProjectContextFeederOptions;
    private readonly seen = new Map<string, boolean>();
    private readonly dueProjects = new Map<string, DueProject>();
    private unsubscribe: (() => void) | undefined;
    private started = false;
    private closed = false;
    private scheduled = false;
    private running = false;
    private rerun = false;

    constructor(options: ProjectContextFeederOptions) {
        this.options = options;
    }

    start(): void {
        if (this.started || this.closed) return;
        this.started = true;
        this.unsubscribe = this.options.onChanged(() => this.schedule());
        this.schedule();
    }

    close(): void {
        this.closed = true;
        this.unsubscribe?.();
        this.unsubscribe = undefined;
    }

    async removeCursor(sessionId: string): Promise<void> {
        await this.options.cursors.remove(sessionId).catch(() => {});
    }

    async syncOnce(): Promise<void> {
        const rows = this.options.list();
        const idle = new Map<string, RegisteredAgentSummary>();
        const nextSeen = new Map<string, boolean>();
        const due = new Map(this.dueProjects);
        for (const row of rows) {
            if (!row.live) continue;
            const isIdle = row.status === "idle";
            nextSeen.set(row.id, isIdle);
            if (!isIdle) continue;
            idle.set(row.id, row);
            if (this.seen.get(row.id) === true) continue;
            let membership;
            try {
                membership = await this.options.membership.forSession(row.id);
            } catch {
                // Keep the row eligible so a later snapshot retries membership.
                nextSeen.set(row.id, false);
                continue;
            }
            if (membership !== undefined && !due.has(membership.projectId)) {
                // Strictly after keeps a turn completed in the same millisecond.
                due.set(membership.projectId, { firstSightTime: new Date(Date.now() - 1).toISOString() });
            }
        }
        this.seen.clear();
        for (const [id, isIdle] of nextSeen) this.seen.set(id, isIdle);
        for (const [projectId, entry] of due) this.dueProjects.set(projectId, entry);

        for (const [projectId, entry] of due) {
            if (this.closed) return;
            if (await this.processProject(projectId, idle, entry.firstSightTime)) this.dueProjects.delete(projectId);
        }
    }

    private async processProject(
        projectId: string,
        idle: ReadonlyMap<string, RegisteredAgentSummary>,
        firstSightTime: string,
    ): Promise<boolean> {
        let lookup: Awaited<ReturnType<ProjectMembershipReader["project"]>>;
        try {
            lookup = await this.options.membership.project(projectId);
        } catch {
            return false;
        }
        if (lookup.status === "missing") return true;
        if (lookup.status === "malformed") return false;
        const project = lookup.project;
        const allCoordinators = [...new Set(project.coordinators)];
        const coordinators = allCoordinators.filter((id) => idle.has(id));
        if (coordinators.length === 0) return allCoordinators.length === 0;
        const threads = [...new Set(project.threads)];
        const idleThreads = threads.filter((id) => idle.has(id));
        let complete = true;
        for (const coordinatorId of coordinators) {
            let cursors;
            try {
                cursors = await this.options.cursors.read(coordinatorId);
            } catch {
                complete = false;
                continue;
            }
            const projectCursors = cursors.projects[projectId];
            const firstSync = cursors.seeded?.includes(projectId) !== true;
            let byThread = projectCursors ?? {};
            if (firstSync) {
                const seeds = await this.seedProject(threads, idle, firstSightTime);
                try {
                    await this.options.cursors.seed(coordinatorId, projectId, seeds.map((seed) => ({
                        threadId: seed.threadId,
                        messageId: seed.cursor.messageId,
                        timestamp: seed.cursor.timestamp,
                    })), cursors);
                } catch {
                    complete = false;
                    continue;
                }
                byThread = Object.fromEntries(seeds.map((seed) => [seed.threadId, seed.cursor]));
            }
            for (const threadId of idleThreads) {
                const row = idle.get(threadId)!;
                const title = projectContextTitle(row.title, threadId);
                const stored = byThread[threadId]
                    ?? this.joinedCursor(project.threadAddedAt, threadId, firstSightTime);
                const result = await this.syncThread(coordinatorId, projectId, threadId, title, stored);
                if (result !== "ok") {
                    complete = false;
                    break;
                }
            }
        }
        return complete;
    }

    private joinedCursor(
        addedAt: Readonly<Record<string, number>> | undefined,
        threadId: string,
        firstSightTime: string,
    ): ProjectContextCursor {
        const joined = addedAt?.[threadId];
        return {
            messageId: null,
            timestamp: joined === undefined ? firstSightTime : new Date(joined - 1).toISOString(),
            updatedAt: Date.now(),
        };
    }

    private async seedProject(
        threads: readonly string[],
        idle: ReadonlyMap<string, RegisteredAgentSummary>,
        firstSightTime: string,
    ): Promise<ThreadSeed[]> {
        const seeds: ThreadSeed[] = [];
        for (const threadId of threads) {
            const title = projectContextTitle(idle.get(threadId)?.title, threadId);
            const page = await this.options.transport.projectContextPage(threadId, null, {
                project: { title, firstSight: true },
            }).catch(() => undefined);
            seeds.push({
                threadId,
                title,
                cursor: page?.status === "ready"
                    ? {
                        messageId: page.nextCursor,
                        timestamp: page.nextTimestamp ?? firstSightTime,
                        updatedAt: Date.now(),
                    }
                    : {
                        messageId: null,
                        timestamp: firstSightTime,
                        updatedAt: Date.now(),
                    },
            });
        }
        return seeds;
    }

    private async syncThread(
        coordinatorId: string,
        projectId: string,
        threadId: string,
        title: string,
        stored: ProjectContextCursor | undefined,
    ): Promise<"ok" | "retry"> {
        const request: ProjectContextRequest = {
            project: {
                title,
                ...(stored === undefined ? {} : { afterTimestamp: stored.timestamp }),
            },
        };
        let cursor = stored?.messageId ?? null;
        let lastCursor = cursor;
        let lastTimestamp = stored?.timestamp;
        const kept: { readonly message: ModelMessage; readonly bytes: number }[] = [];
        let keptBytes = 0;
        let dropped = 0;
        const read = (at: string | null): Promise<BranchSyncPrepared | undefined> =>
            this.options.transport.projectContextPage(threadId, at, request).catch(() => undefined);
        const save = async (current: string | null, at: string): Promise<boolean> => {
            try {
                await this.options.cursors.update(coordinatorId, projectId, threadId, {
                    messageId: current,
                    timestamp: at,
                });
                return true;
            } catch {
                return false;
            }
        };

        let sawPage = false;
        while (true) {
            const page = await read(cursor);
            if (page === undefined || page.status === "busy" || page.status === "stale_cursor") return "retry";
            if (page.status !== "ready") break;
            sawPage = true;
            for (const message of page.messages) {
                const bytes = modelMessageBytes(message);
                kept.push({ message, bytes });
                keptBytes += bytes;
                while (kept.length > 1
                    && (keptBytes > PROJECT_CONTEXT_WINDOW_BYTES || kept.length > PROJECT_CONTEXT_DELTA_MESSAGES)) {
                    const removed = kept.shift()!;
                    keptBytes -= removed.bytes;
                    dropped += 1;
                }
            }
            const pageCursor = page.nextCursor;
            lastCursor = pageCursor;
            lastTimestamp = page.nextTimestamp ?? lastTimestamp;
            if (pageCursor === cursor && page.messages.length === 0) break;
            cursor = pageCursor;
            await new Promise<void>((resolve) => setImmediate(resolve));
        }

        if (!sawPage) {
            if (stored === undefined) return "ok";
            return await save(stored.messageId, stored.timestamp) ? "ok" : "retry";
        }
        if (lastCursor === null) return "retry";
        if (kept.length === 0) {
            return await save(lastCursor, lastTimestamp ?? new Date().toISOString()) ? "ok" : "retry";
        }
        const leftOut = (): string =>
            `[Left out ${dropped} earlier turns from thread "${title}". Read them with read_thread.]`;
        while (kept.length > 1) {
            const note = dropped > 0 ? leftOut() : undefined;
            const noteBytes = note === undefined ? 0 : Buffer.byteLength(note, "utf8");
            if (keptBytes + noteBytes <= PROJECT_CONTEXT_DELTA_BYTES
                && kept.length + (note === undefined ? 0 : 1) <= PROJECT_CONTEXT_DELTA_MESSAGES) break;
            const removed = kept.shift()!;
            keptBytes -= removed.bytes;
            dropped += 1;
        }
        const messages: ModelMessage[] = dropped > 0
            ? [{
                role: "user",
                internal: true,
                content: [{ type: "text", text: leftOut() }],
            }, ...kept.map((entry) => entry.message)]
            : kept.map((entry) => entry.message);
        const delta: BranchSyncDelta = {
            status: "ready",
            cursor: stored?.messageId ?? null,
            nextCursor: lastCursor,
            ...(lastTimestamp === undefined ? {} : { nextTimestamp: lastTimestamp }),
            turns: kept.length,
            messages,
            attachments: [],
            project: { title },
        };
        const outcome = await this.options.transport.applyProjectContext(
            coordinatorId,
            delta,
            request,
        ).catch(() => undefined);
        if (outcome === undefined || outcome.status === "busy" || outcome.status === "stale_cursor") {
            return "retry";
        }
        if (outcome.status !== "synced" && outcome.status !== "unchanged") return "retry";
        return await save(lastCursor, lastTimestamp ?? new Date().toISOString()) ? "ok" : "retry";
    }

    private schedule(): void {
        if (this.closed) return;
        if (this.running) {
            this.rerun = true;
            return;
        }
        if (this.scheduled) return;
        this.scheduled = true;
        const run = () => {
            this.scheduled = false;
            void this.drain();
        };
        (this.options.schedule ?? setImmediate)(run);
    }

    private async drain(): Promise<void> {
        if (this.running || this.closed) return;
        this.running = true;
        try {
            do {
                this.rerun = false;
                await this.syncOnce();
            } while (this.rerun && !this.closed);
        } catch {
            // A later snapshot retries whatever an extension or worker refused.
        } finally {
            this.running = false;
        }
    }
}
