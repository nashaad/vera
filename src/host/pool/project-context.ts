import type { RegisteredAgentSummary } from "../agent-registry/support.ts";
import type {
    BranchSyncDelta,
    BranchSyncOutcome,
    BranchSyncPrepared,
    ProjectContextRequest,
} from "../agent-registry/context-sync.ts";
import { projectContextTitle } from "../agent-registry/project-context-text.ts";
import type { ModelMessage } from "../../model/types.ts";
import type { ProjectContextCursor, ProjectContextCursorStore } from "../../store/project-context-cursors.ts";
import type { ProjectMembershipReader } from "./project-membership.ts";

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

export class ProjectContextFeeder {
    private readonly options: ProjectContextFeederOptions;
    private readonly seen = new Map<string, boolean>();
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
        const dueProjects = new Set<string>();
        for (const row of rows) {
            if (!row.live) continue;
            const isIdle = row.status === "idle";
            nextSeen.set(row.id, isIdle);
            if (!isIdle) continue;
            idle.set(row.id, row);
            if (this.seen.get(row.id) === true) continue;
            const membership = await this.options.membership.forSession(row.id).catch(() => undefined);
            if (membership !== undefined) dueProjects.add(membership.projectId);
        }
        this.seen.clear();
        for (const [id, isIdle] of nextSeen) this.seen.set(id, isIdle);

        for (const projectId of dueProjects) {
            if (this.closed) return;
            const project = await this.options.membership.project(projectId).catch(() => undefined);
            if (project === undefined) continue;
            const coordinators = [...new Set(project.coordinators)].filter((id) => idle.has(id));
            const threads = [...new Set(project.threads)].filter((id) => idle.has(id));
            for (const coordinatorId of coordinators) {
                const cursors = await this.options.cursors.read(coordinatorId).catch(() => undefined);
                const projectCursors = cursors?.projects[projectId];
                const firstSync = cursors?.seeded?.includes(projectId) !== true;
                let byThread = projectCursors ?? {};
                if (firstSync) {
                    const seeds = await this.seedProject(threads, idle);
                    if (seeds === false) continue;
                    await this.options.cursors.seed(coordinatorId, projectId, seeds.map((seed) => ({
                        threadId: seed.threadId,
                        messageId: seed.cursor.messageId,
                        timestamp: seed.cursor.timestamp,
                    }))).catch(() => {});
                    byThread = Object.fromEntries(seeds.map((seed) => [seed.threadId, seed.cursor]));
                }
                for (const threadId of threads) {
                    const row = idle.get(threadId)!;
                    const title = projectContextTitle(row.title, threadId);
                    const stored = byThread[threadId];
                    const result = await this.syncThread(coordinatorId, projectId, threadId, title, stored);
                    if (result === "busy") break;
                }
            }
        }
    }

    private async seedProject(
        threads: readonly string[],
        idle: ReadonlyMap<string, RegisteredAgentSummary>,
    ): Promise<ThreadSeed[] | false> {
        const seeds: ThreadSeed[] = [];
        for (const threadId of threads) {
            const title = projectContextTitle(idle.get(threadId)?.title, threadId);
            const page = await this.options.transport.projectContextPage(threadId, null, {
                project: { title, firstSight: true },
            }).catch(() => undefined);
            if (page === undefined || page.status === "not_found" || page.status === "busy") return false;
            if (page.status !== "ready") continue;
            seeds.push({
                threadId,
                title,
                cursor: {
                    messageId: page.nextCursor,
                    timestamp: page.nextTimestamp ?? new Date().toISOString(),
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
    ): Promise<"ok" | "busy"> {
        const request: ProjectContextRequest = {
            project: {
                title,
                ...(stored === undefined ? {} : { afterTimestamp: stored.timestamp }),
            },
        };
        const messages: ModelMessage[] = [];
        let cursor = stored?.messageId ?? null;
        let timestamp = stored?.timestamp;
        let nextCursor = cursor;
        let nextTimestamp = timestamp;
        let turns = 0;
        while (true) {
            const page = await this.options.transport.projectContextPage(
                threadId,
                cursor,
                request,
            ).catch(() => undefined);
            if (page === undefined) break;
            if (page.status === "busy") return "busy";
            if (page.status !== "ready") break;
            if (page.nextCursor === cursor && page.messages.length === 0) break;
            if (page.messages.length > 0) {
                messages.push(...page.messages);
                turns += page.turns;
            }
            nextCursor = page.nextCursor;
            nextTimestamp = page.nextTimestamp ?? nextTimestamp;
            cursor = page.nextCursor;
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
        if (messages.length > 0) {
            if (nextCursor === null) return "ok";
            const delta: BranchSyncDelta = {
                status: "ready",
                cursor: stored?.messageId ?? null,
                nextCursor,
                ...(nextTimestamp === undefined ? {} : { nextTimestamp }),
                turns,
                messages,
                attachments: [],
                project: { title },
            };
            const outcome = await this.options.transport.applyProjectContext(
                coordinatorId,
                delta,
                request,
            ).catch(() => undefined);
            if (outcome === undefined || outcome.status === "busy") return "busy";
            if (outcome.status !== "synced" && outcome.status !== "unchanged") return "ok";
        }
        if (nextCursor !== null && nextCursor !== (stored?.messageId ?? null)) {
            await this.options.cursors.update(coordinatorId, projectId, threadId, {
                messageId: nextCursor,
                timestamp: nextTimestamp ?? stored?.timestamp ?? new Date().toISOString(),
            }).catch(() => {});
        }
        return "ok";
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
