import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface ProjectContextCursor {
    readonly messageId: string;
    readonly timestamp: string;
    readonly updatedAt: number;
}

export interface ProjectContextCursorFile {
    readonly version: 1;
    readonly projects: Readonly<Record<string, Readonly<Record<string, ProjectContextCursor>>>>;
}

export const PROJECT_CONTEXT_CURSOR_ENTRIES = 200;
export const PROJECT_CONTEXT_CURSOR_BYTES = 32 * 1024;

const EMPTY_FILE: ProjectContextCursorFile = { version: 1, projects: {} };

export class ProjectContextCursorStore {
    readonly directory: string;

    constructor(directory: string) {
        this.directory = directory;
    }

    async read(sessionId: string): Promise<ProjectContextCursorFile> {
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
            return EMPTY_FILE;
        }
    }

    async write(sessionId: string, file: ProjectContextCursorFile): Promise<void> {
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

    async update(
        sessionId: string,
        projectId: string,
        threadId: string,
        cursor: { readonly messageId: string; readonly timestamp: string },
    ): Promise<void> {
        const file = await this.read(sessionId);
        const projects = { ...file.projects };
        projects[projectId] = {
            ...projects[projectId],
            [threadId]: { ...cursor, updatedAt: Date.now() },
        };
        await this.write(sessionId, { version: 1, projects });
    }

    async remove(sessionId: string): Promise<void> {
        await rm(this.pathFor(sessionId), { force: true });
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
    if (!isRecord(value) || value.version !== 1 || !isRecord(value.projects)) return EMPTY_FILE;
    const projects: Record<string, Record<string, ProjectContextCursor>> = {};
    for (const [projectId, threads] of Object.entries(value.projects)) {
        if (!isRecord(threads)) continue;
        const parsed: Record<string, ProjectContextCursor> = {};
        for (const [threadId, cursor] of Object.entries(threads)) {
            if (!isRecord(cursor)
                || typeof cursor.messageId !== "string"
                || typeof cursor.timestamp !== "string"
                || typeof cursor.updatedAt !== "number") continue;
            parsed[threadId] = {
                messageId: cursor.messageId,
                timestamp: cursor.timestamp,
                updatedAt: cursor.updatedAt,
            };
        }
        if (Object.keys(parsed).length > 0) projects[projectId] = parsed;
    }
    return { version: 1, projects };
}

function pruneCursorFile(file: ProjectContextCursorFile): string {
    const entries: Array<{
        projectId: string;
        threadId: string;
        cursor: ProjectContextCursor;
    }> = [];
    for (const [projectId, threads] of Object.entries(file.projects)) {
        for (const [threadId, cursor] of Object.entries(threads)) {
            if (typeof cursor?.messageId !== "string" || typeof cursor.timestamp !== "string") continue;
            entries.push({ projectId, threadId, cursor });
        }
    }
    entries.sort((left, right) => right.cursor.updatedAt - left.cursor.updatedAt);
    let kept = entries.slice(0, PROJECT_CONTEXT_CURSOR_ENTRIES);
    while (kept.length > 0 && Buffer.byteLength(serialize(kept), "utf8") > PROJECT_CONTEXT_CURSOR_BYTES) {
        kept = kept.slice(0, -1);
    }
    return serialize(kept);
}

function serialize(entries: readonly {
    projectId: string;
    threadId: string;
    cursor: ProjectContextCursor;
}[]): string {
    const projects: Record<string, Record<string, ProjectContextCursor>> = {};
    for (const entry of entries) {
        projects[entry.projectId] ??= {};
        projects[entry.projectId]![entry.threadId] = entry.cursor;
    }
    return JSON.stringify({ version: 1, projects });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissing(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
