import { isAbsolutePath } from "../platform-paths.ts";

export { PROJECTS_EXTENSION_ID } from "../../../../src/extensions/included-state.ts";

export const MAX_PROJECT_SESSIONS = 100;
export const MAX_PROJECT_VALUES = 64;
export const MAX_PROJECT_FOLDERS = 32;
export const MAX_OWNED_LOOKUP_IDS = 100;

export type ProjectRequestName = "list" | "get" | "create" | "add-folder" | "remove-folder" | "owned-sessions" | "get-description";
export type ProjectRole = "coordinator" | "thread";

export interface ProjectSessionRef {
    readonly id: string;
    readonly role: ProjectRole;
}

export interface ProjectSummary {
    readonly id: string;
    readonly title: string;
    readonly created_at: number;
    readonly updated_at: number;
    readonly session_count: number;
    readonly coordinator_count: number;
    readonly sessions?: readonly ProjectSessionRef[];
}

export interface ProjectListCursor {
    readonly updated_at: number;
    readonly id: string;
}

export interface ProjectListPage {
    readonly projects: readonly ProjectSummary[];
    readonly total: number;
    readonly next_cursor: ProjectListCursor | null;
}

export interface StoredProjectValue {
    readonly value: unknown;
    readonly by: string;
    readonly at: number;
}

export interface ProjectSession {
    readonly id: string;
    readonly role: ProjectRole;
    readonly values: Readonly<Record<string, StoredProjectValue>>;
    readonly added_at?: number;
}

export interface ProjectRecord {
    readonly schema_version: 1;
    readonly id: string;
    readonly title: string;
    readonly ask: string;
    readonly folders: readonly string[];
    readonly created_at: number;
    readonly updated_at: number;
    readonly sessions: readonly ProjectSession[];
    readonly values: Readonly<Record<string, StoredProjectValue>>;
}

export interface ProjectListRequest {
    readonly query?: string;
    readonly cursor?: ProjectListCursor;
    readonly limit?: number;
    readonly sessions?: boolean;
}

export interface OwnedSessionsRequest {
    readonly session_ids: readonly string[];
    readonly within?: number;
}

export interface ProjectGetRequest {
    readonly id: string;
}

export interface ProjectCreateRequest {
    readonly title: string;
    readonly ask?: string;
    readonly folders?: readonly string[];
}

export interface ProjectDescription {
    readonly text: string;
    readonly version: string;
    readonly updated_at: number;
}

export interface ProjectCreateResult {
    readonly id: string;
}

export type StartProjectCoordinatorResult =
    | { readonly ok: true; readonly agentId: string; readonly workspace: string }
    | { readonly ok: false; readonly reason: string };

export type ProjectsResult<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly reason: string };

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const VALUE_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function plain(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        && Object.getPrototypeOf(value) === Object.prototype;
}

function count(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function id(value: unknown): value is string {
    return typeof value === "string" && ID.test(value);
}

function role(value: unknown): value is ProjectRole {
    return value === "coordinator" || value === "thread";
}

function values(value: unknown): Readonly<Record<string, StoredProjectValue>> | undefined {
    if (!plain(value)) return undefined;
    const entries = Object.entries(value);
    if (entries.length > MAX_PROJECT_VALUES) return undefined;
    const result: Record<string, StoredProjectValue> = {};
    for (const [key, entry] of entries) {
        if (!VALUE_KEY.test(key)) return undefined;
        if (!plain(entry) || !Object.hasOwn(entry, "value")) return undefined;
        if (typeof entry.by !== "string") return undefined;
        if (typeof entry.at !== "number" || !Number.isFinite(entry.at)) return undefined;
        result[key] = { value: entry.value, by: entry.by, at: entry.at };
    }
    return result;
}

function sessionRef(value: unknown): ProjectSessionRef | undefined {
    if (!plain(value) || !id(value.id) || !role(value.role)) return undefined;
    return { id: value.id, role: value.role };
}

function session(value: unknown): ProjectSession | undefined {
    if (!plain(value) || !id(value.id) || !role(value.role)) return undefined;
    const stored = values(value.values);
    if (stored === undefined) return undefined;
    return {
        id: value.id,
        role: value.role,
        values: stored,
        ...(count(value.added_at) ? { added_at: value.added_at } : {}),
    };
}

function summary(value: unknown): ProjectSummary | undefined {
    if (!plain(value) || !id(value.id) || typeof value.title !== "string") {
        return undefined;
    }
    if (!count(value.created_at) || !count(value.updated_at) || !count(value.session_count) || !count(value.coordinator_count)) {
        return undefined;
    }
    let sessions: readonly ProjectSessionRef[] | undefined;
    if (Object.hasOwn(value, "sessions")) {
        if (!Array.isArray(value.sessions) || value.sessions.length > MAX_PROJECT_SESSIONS) return undefined;
        const parsed = value.sessions.map(sessionRef);
        if (parsed.some((item) => item === undefined)) return undefined;
        sessions = parsed as ProjectSessionRef[];
    }
    return {
        id: value.id,
        title: value.title,
        created_at: value.created_at,
        updated_at: value.updated_at,
        session_count: value.session_count,
        coordinator_count: value.coordinator_count,
        ...(sessions === undefined ? {} : { sessions }),
    };
}

export function parseProjectList(value: unknown): ProjectListPage | undefined {
    if (!plain(value) || !Array.isArray(value.projects) || value.projects.length > 100) return undefined;
    if (!count(value.total)) return undefined;
    const projects: ProjectSummary[] = [];
    for (const row of value.projects) {
        const parsed = summary(row);
        if (parsed !== undefined) projects.push(parsed);
    }
    let next: ProjectListCursor | null = null;
    if (value.next_cursor !== null) {
        if (!plain(value.next_cursor) || !count(value.next_cursor.updated_at) || !id(value.next_cursor.id)) return undefined;
        next = { updated_at: value.next_cursor.updated_at, id: value.next_cursor.id };
    }
    return { projects, total: value.total, next_cursor: next };
}

// Only ids that were asked about count; anything else in the reply is ignored.
export function parseOwnedSessions(value: unknown, asked: readonly string[]): readonly string[] | undefined {
    if (!plain(value) || !Array.isArray(value.owned) || value.owned.length > MAX_OWNED_LOOKUP_IDS) return undefined;
    const wanted = new Set(asked);
    const owned: string[] = [];
    for (const item of value.owned) {
        if (!id(item)) return undefined;
        if (wanted.has(item)) owned.push(item);
    }
    return owned;
}

export function parseProjectCreate(value: unknown): ProjectCreateResult | undefined {
    if (!plain(value) || !id(value.id)) return undefined;
    return { id: value.id };
}

export function parseProjectDescription(value: unknown): ProjectDescription | undefined {
    if (!plain(value) || typeof value.text !== "string" || value.text.length > 64 * 1024) return undefined;
    if (typeof value.version !== "string" || value.version.length > 128) return undefined;
    if (!count(value.updated_at)) return undefined;
    return { text: value.text, version: value.version, updated_at: value.updated_at };
}

export function parseProjectRecord(value: unknown): ProjectRecord | undefined {
    if (!plain(value) || value.schema_version !== 1 || !id(value.id)) return undefined;
    if (typeof value.title !== "string") return undefined;
    if (typeof value.ask !== "string") return undefined;
    const folders = folderList(value.folders, value.folder);
    if (folders === undefined) return undefined;
    if (!count(value.created_at) || !count(value.updated_at)) return undefined;
    if (!Array.isArray(value.sessions) || value.sessions.length > MAX_PROJECT_SESSIONS) return undefined;
    const sessions = value.sessions.map(session);
    if (sessions.some((item) => item === undefined)) return undefined;
    const stored = values(value.values);
    if (stored === undefined) return undefined;
    return {
        schema_version: 1,
        id: value.id,
        title: value.title,
        ask: value.ask,
        folders,
        created_at: value.created_at,
        updated_at: value.updated_at,
        sessions: sessions as ProjectSession[],
        values: stored,
    };
}

// Records written before the list shape hold one folder; the next host save writes the list.
function folderList(value: unknown, legacy: unknown): readonly string[] | undefined {
    const raw = value !== undefined ? value : legacy !== undefined ? [legacy] : [];
    if (!Array.isArray(raw) || raw.length > MAX_PROJECT_FOLDERS) return undefined;
    const folders: string[] = [];
    for (const entry of raw) {
        if (typeof entry !== "string" || entry.length === 0 || entry.length > 4_096) return undefined;
        if (!isAbsolutePath(entry)) return undefined;
        if (!folders.includes(entry)) folders.push(entry);
    }
    return folders;
}

export function projectSummaryFromRecord(record: ProjectRecord): ProjectSummary {
    return {
        id: record.id,
        title: record.title,
        created_at: record.created_at,
        updated_at: record.updated_at,
        session_count: record.sessions.length,
        coordinator_count: record.sessions.filter((session) => session.role === "coordinator").length,
        sessions: record.sessions.map(({ id, role }) => ({ id, role })),
    };
}

export function projectSessionIds(record: ProjectRecord): readonly string[] {
    return record.sessions.map((session) => session.id);
}

export function projectCoordinator(record: ProjectRecord): ProjectSession | undefined {
    return record.sessions.find((session) => session.role === "coordinator");
}

export function projectThreads(record: ProjectRecord): readonly ProjectSession[] {
    return record.sessions.filter((session) => session.role === "thread");
}
