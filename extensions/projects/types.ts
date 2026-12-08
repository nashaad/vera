import type { JsonValue } from "../../src/sdk/json.ts";
import type { ThreadReportStatus } from "./status.ts";

export type SessionRole = "coordinator" | "thread";

export interface StoredValue {
    readonly value: JsonValue;
    readonly by: string;
    readonly at: number;
}

export type Values = Readonly<Record<string, StoredValue>>;

export interface ThreadReport {
    readonly status: ThreadReportStatus;
    readonly summary: string;
    readonly reported_at: number;
}

export interface ProjectSession {
    readonly id: string;
    readonly role: SessionRole;
    readonly values: Values;
    readonly added_at?: number;
    readonly status?: ThreadReportStatus;
    readonly summary?: string;
    readonly reported_at?: number;
    readonly read_at?: number;
    readonly resolved?: boolean;
}

export interface ProjectRecord {
    readonly schema_version: 1;
    readonly id: string;
    readonly title: string;
    readonly ask: string;
    // Absolute paths, deduped, in the order they were added.
    readonly folders: readonly string[];
    readonly created_at: number;
    readonly updated_at: number;
    readonly sessions: readonly ProjectSession[];
    readonly values: Values;
}

export interface ProjectSessionRef {
    readonly id: string;
    readonly role: SessionRole;
}

/** The list row, deliberately without the ask or any values. */
export interface ProjectSummary {
    readonly id: string;
    readonly title: string;
    readonly created_at: number;
    readonly updated_at: number;
    readonly session_count: number;
    readonly coordinator_count: number;
    // Present only when the caller asked for sessions; record order.
    readonly sessions?: readonly ProjectSessionRef[];
}

export interface ProjectCursor {
    readonly updated_at: number;
    readonly id: string;
}

export interface ProjectDescription {
    readonly text: string;
    readonly version: string;
    readonly updated_at: number;
}

export interface ListProjectsInput {
    readonly query?: string;
    readonly cursor?: ProjectCursor;
    readonly limit?: number;
    readonly sessions?: boolean;
}

export interface ListProjectsResult {
    readonly projects: readonly ProjectSummary[];
    readonly next_cursor: ProjectCursor | null;
    readonly total: number;
}

export type ProjectFileKind = "file" | "folder";

export interface ProjectFileEntry {
    readonly name: string;
    readonly kind: ProjectFileKind;
    readonly size: number;
    readonly modified_at: number;
}

export interface ProjectFileCursor {
    readonly modified_at: number;
    readonly name: string;
}

export type ProjectFileRootKind = "folder" | "files";

export interface ProjectFileRoot {
    // The root's basename, shown as its row label.
    readonly name: string;
    // The absolute path, shown on hover.
    readonly path: string;
    readonly kind: ProjectFileRootKind;
}

export interface ListProjectRootsResult {
    readonly roots: readonly ProjectFileRoot[];
}

export interface ListProjectFilesInput {
    readonly projectId: string;
    // Absolute folder to list. Omit for the project's own files folder.
    readonly folder?: string;
    readonly cursor?: ProjectFileCursor;
    readonly limit?: number;
}

export interface ListProjectFilesResult {
    // The listed folder, absolute.
    readonly folder: string;
    // The project root that contains it; file reads must stay inside it.
    readonly root: string;
    readonly files: readonly ProjectFileEntry[];
    // Entries considered, at most MAX_FILE_ENTRIES.
    readonly total: number;
    readonly next_cursor: ProjectFileCursor | null;
    // True when the folder holds more entries than the scan cap.
    readonly truncated: boolean;
}

export interface SetValueInput {
    readonly value: JsonValue | null;
    readonly by: string;
}

export interface SessionPlan {
    readonly project: {
        readonly id: string;
        readonly title: string;
        readonly role: SessionRole;
        // The project's storage folder inside the Vera home.
        readonly folder: string;
        // Where a project with no folders keeps its own files.
        readonly files: string;
        readonly folders: readonly string[];
        readonly plan_path: string;
    } | null;
}

export interface ProjectPlan {
    readonly id: string;
    readonly title: string;
    readonly folder: string;
    readonly files: string;
    readonly folders: readonly string[];
    readonly plan_path: string;
}

export interface ProjectPlanResult {
    readonly project: ProjectPlan | null;
}
