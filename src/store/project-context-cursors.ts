import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ProjectContextCursor {
    readonly messageId: string | null;
    readonly timestamp: string;
    readonly updatedAt: number;
    readonly reportAt?: number;
}

export interface ProjectContextCursorFile {
    readonly version: 1;
    readonly projects: Readonly<Record<string, Readonly<Record<string, ProjectContextCursor>>>>;
    /** Projects whose threads were seeded at first sight; later threads start at their added time. */
    readonly seeded?: readonly string[];
}

export const PROJECT_CONTEXT_CURSOR_ENTRIES = 200;
export const PROJECT_CONTEXT_CURSOR_BYTES = 32 * 1024;

const EMPTY_FILE: ProjectContextCursorFile = { version: 1, projects: {} };

export class ProjectContextCursorStore {
    readonly directory: string;
    private readonly onWarning: ((message: string) => void) | undefined;
    // The feeder and the wake path both write; a write must not lose the other's entry.
    private mutations: Promise<void> = Promise.resolve();

    constructor(directory: string, onWarning?: (message: string) => void) {
        this.directory = directory;
        this.onWarning = onWarning;
    }

    async read(sessionId: string): Promise<ProjectContextCursorFile> {
        await this.mutations;
        return await this.readNow(sessionId);
    }

    private async readNow(sessionId: string, quiet = false): Promise<ProjectContextCursorFile> {
        let text: string;
        try {
            text = await readFile(this.pathFor(sessionId), "utf8");
        } catch (error) {
            if (isMissing(error)) return EMPTY_FILE;
            throw error;
        }
        try {
            return parseCursorFile(text);
        } catch {
            if (!quiet) {
                this.onWarning?.(`project context cursor file ${this.pathFor(sessionId)} is corrupt; starting first sight`);
            }
            return EMPTY_FILE;
        }
    }

    /** Replaces the whole file, for setup and test rewinds; a merge must use update or seed. */
    async write(sessionId: string, file: ProjectContextCursorFile): Promise<void> {
        await this.mutate(async () => await this.writeNow(sessionId, file));
    }

    private async writeNow(sessionId: string, file: ProjectContextCursorFile): Promise<void> {
        const path = this.pathFor(sessionId);
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const text = pruneCursorFile(file);
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, text, { mode: 0o600 });
            await rename(temporary, path);
        } catch (error) {
            await rm(temporary, { force: true });
            throw error;
        }
    }

    /** Marks a report as seen by this coordinator, for a wake that carried it. */
    async markReportCarried(
        sessionId: string,
        projectId: string,
        threadId: string,
        reportedAt: number,
        addedAt?: number,
    ): Promise<void> {
        if (!Number.isFinite(reportedAt)) return;
        const joined = Number.isFinite(addedAt) ? addedAt : undefined;
        await this.mutate(async () => {
            const file = await this.readNow(sessionId);
            const existing = file.projects[projectId]?.[threadId];
            // No cursor and no join time leaves nothing to anchor an entry; catch-up then shows the report
            // again, a duplicate rather than a loss.
            if (existing === undefined && joined === undefined) return;
            if ((existing?.reportAt ?? Number.NEGATIVE_INFINITY) >= reportedAt) return;
            const timestamp = existing?.timestamp ?? new Date(joined! - 1).toISOString();
            const projects = { ...file.projects };
            projects[projectId] = {
                ...projects[projectId],
                [threadId]: {
                    messageId: existing?.messageId ?? null,
                    timestamp,
                    updatedAt: Date.now(),
                    reportAt: reportedAt,
                },
            };
            await this.writeNow(sessionId, {
                version: 1,
                projects,
                ...(file.seeded === undefined ? {} : { seeded: file.seeded }),
            });
        });
    }

    async update(
        sessionId: string,
        projectId: string,
        threadId: string,
        cursor: {
            readonly messageId: string | null;
            readonly timestamp: string;
            readonly reportAt?: number;
        },
    ): Promise<void> {
        await this.mutate(async () => {
            const file = await this.readNow(sessionId);
            const existing = file.projects[projectId]?.[threadId]?.reportAt;
            const reportAt = existing === undefined
                ? cursor.reportAt
                : cursor.reportAt === undefined
                    ? existing
                    : Math.max(existing, cursor.reportAt);
            const projects = { ...file.projects };
            projects[projectId] = {
                ...projects[projectId],
                [threadId]: {
                    ...cursor,
                    ...(reportAt === undefined ? {} : { reportAt }),
                    updatedAt: Date.now(),
                },
            };
            await this.writeNow(sessionId, {
                version: 1,
                projects,
                ...(file.seeded === undefined ? {} : { seeded: file.seeded }),
            });
        });
    }

    async seed(
        sessionId: string,
        projectId: string,
        seeds: readonly {
            readonly threadId: string;
            readonly messageId: string | null;
            readonly timestamp: string;
            readonly reportAt?: number;
        }[],
    ): Promise<void> {
        await this.mutate(async () => {
            // The caller already warned about a corrupt file; re-read without warning to keep a wake's mark.
            const current = await this.readNow(sessionId, true);
            const projects = { ...current.projects };
            const threads = { ...projects[projectId] };
            const updatedAt = Date.now();
            for (const seed of seeds) {
                const existing = threads[seed.threadId]?.reportAt;
                const reportAt = existing === undefined
                    ? seed.reportAt
                    : seed.reportAt === undefined
                        ? existing
                        : Math.max(existing, seed.reportAt);
                threads[seed.threadId] = {
                    messageId: seed.messageId,
                    timestamp: seed.timestamp,
                    updatedAt,
                    ...(reportAt === undefined ? {} : { reportAt }),
                };
            }
            projects[projectId] = threads;
            await this.writeNow(sessionId, {
                version: 1,
                projects,
                seeded: [...new Set([...(current.seeded ?? []), projectId])],
            });
        });
    }

    async remove(sessionId: string): Promise<void> {
        await this.mutate(async () => await rm(this.pathFor(sessionId), { force: true }));
    }

    private async mutate<T>(operation: () => Promise<T>): Promise<T> {
        // Each operation owns the file: it must not call read, update, seed, remove or another queued method.
        const run = this.mutations.then(operation, operation);
        this.mutations = run.then(() => undefined, () => undefined);
        return await run;
    }

    pathFor(sessionId: string): string {
        if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) {
            throw new Error(`Invalid session id ${sessionId}`);
        }
        return join(this.directory, `${sessionId}.json`);
    }
}

function parseCursorFile(text: string): ProjectContextCursorFile {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || value.version !== 1 || !isRecord(value.projects)) {
        throw new Error("invalid project context cursor file");
    }
    const projects: Record<string, Record<string, ProjectContextCursor>> = {};
    for (const [projectId, threads] of Object.entries(value.projects)) {
        if (!isRecord(threads)) throw new Error("invalid project context cursor file");
        const parsed: Record<string, ProjectContextCursor> = {};
        for (const [threadId, cursor] of Object.entries(threads)) {
            if (!isRecord(cursor)
                || (cursor.messageId !== null && typeof cursor.messageId !== "string")
                || typeof cursor.timestamp !== "string"
                || typeof cursor.updatedAt !== "number"
                || (cursor.reportAt !== undefined && typeof cursor.reportAt !== "number")) {
                throw new Error("invalid project context cursor file");
            }
            parsed[threadId] = {
                messageId: cursor.messageId,
                timestamp: cursor.timestamp,
                updatedAt: cursor.updatedAt,
                ...(cursor.reportAt === undefined ? {} : { reportAt: cursor.reportAt }),
            };
        }
        if (Object.keys(parsed).length > 0) projects[projectId] = parsed;
    }
    if (value.seeded !== undefined
        && (!Array.isArray(value.seeded) || !value.seeded.every((projectId) => typeof projectId === "string"))) {
        throw new Error("invalid project context cursor file");
    }
    const seeded = Array.isArray(value.seeded) ? value.seeded as string[] : [];
    return { version: 1, projects, ...(seeded.length === 0 ? {} : { seeded }) };
}

function pruneCursorFile(file: ProjectContextCursorFile): string {
    const entries: Array<{
        projectId: string;
        threadId: string;
        cursor: ProjectContextCursor;
    }> = [];
    for (const [projectId, threads] of Object.entries(file.projects)) {
        for (const [threadId, cursor] of Object.entries(threads)) {
            if ((cursor?.messageId !== null && typeof cursor?.messageId !== "string")
                || typeof cursor.timestamp !== "string") continue;
            entries.push({ projectId, threadId, cursor });
        }
    }
    entries.sort((left, right) => right.cursor.updatedAt - left.cursor.updatedAt);
    let kept = entries.slice(0, PROJECT_CONTEXT_CURSOR_ENTRIES);
    let seeded = [...new Set(file.seeded ?? [])].slice(0, PROJECT_CONTEXT_CURSOR_ENTRIES);
    while (kept.length > 0 && Buffer.byteLength(serialize(kept, seeded), "utf8") > PROJECT_CONTEXT_CURSOR_BYTES) {
        kept = kept.slice(0, -1);
    }
    while (seeded.length > 0 && Buffer.byteLength(serialize(kept, seeded), "utf8") > PROJECT_CONTEXT_CURSOR_BYTES) {
        seeded = seeded.slice(0, -1);
    }
    return serialize(kept, seeded);
}

function serialize(entries: readonly {
    projectId: string;
    threadId: string;
    cursor: ProjectContextCursor;
}[], seeded: readonly string[] = []): string {
    const projects: Record<string, Record<string, ProjectContextCursor>> = {};
    for (const entry of entries) {
        projects[entry.projectId] ??= {};
        projects[entry.projectId]![entry.threadId] = entry.cursor;
    }
    return JSON.stringify({
        version: 1,
        projects,
        ...(seeded.length === 0 ? {} : { seeded }),
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
