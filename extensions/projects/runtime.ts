import type { JsonValue } from "../../src/sdk/json.ts";
import type { ProjectsRequestName } from "./request-names.ts";
import { ProjectStore, isJsonValue, type ProjectStoreOptions } from "./store.ts";
import { ProjectRefusal } from "./store/refusal.ts";
import type { ProjectCursor, ProjectFileCursor, SessionRole, SetValueInput } from "./types.ts";
import {
    MAX_BY_BYTES,
    MAX_FILE_NAME_BYTES,
    MAX_FOLDERS,
    MAX_OWNED_LOOKUP_IDS,
    MAX_PROJECTS,
    MAX_QUERY_BYTES,
    VALUE_KEY,
} from "./limits.ts";
import { isProjectId, isSessionId } from "./ids.ts";
import { isThreadReportStatus } from "./status.ts";

type ProjectsHandler = (payload: JsonValue | undefined) => JsonValue | Promise<JsonValue>;

export interface ProjectsRuntime {
    handle(name: ProjectsRequestName, payload: JsonValue | undefined): JsonValue | Promise<JsonValue>;
    // Reads the resolved index at activation, off the first turn's path.
    start(): void;
    // Called from the extension's pre-turn hook, outside the request surface.
    reopenThreadForSession(sessionId: string): boolean;
    dispose(): void;
}

export function openProjects(profile: string, options: ProjectStoreOptions = {}): ProjectsRuntime {
    const store = new ProjectStore(profile, options);
    const handlers = new Map<ProjectsRequestName, ProjectsHandler>();
    const register = (name: ProjectsRequestName, handler: ProjectsHandler): void => {
        handlers.set(name, handler);
    };
    register("list", (payload) => {
        const input = inputOf(payload);
        let query: string | undefined;
        if (input.query !== undefined && input.query !== null) {
            if (typeof input.query !== "string") throw new ProjectRefusal("invalid query", 400);
            if (byteLength(input.query) > MAX_QUERY_BYTES) {
                throw new ProjectRefusal(`query exceeds the ${MAX_QUERY_BYTES}-byte limit`, 400);
            }
            query = input.query;
        }
        let cursor: ProjectCursor | undefined;
        if (input.cursor !== undefined && input.cursor !== null) {
            const value = record(input.cursor);
            if (!isTimestamp(value.updated_at) || !isProjectId(stringField(value, "id"))) {
                throw new ProjectRefusal("invalid project cursor", 400);
            }
            cursor = { updated_at: value.updated_at as number, id: value.id as string };
        }
        let limit: number | undefined;
        if (input.limit !== undefined && input.limit !== null) {
            if (typeof input.limit !== "number" || !Number.isSafeInteger(input.limit) || input.limit < 1) {
                throw new ProjectRefusal("invalid limit", 400);
            }
            limit = input.limit;
        }
        let sessions: boolean | undefined;
        if (input.sessions !== undefined && input.sessions !== null) {
            if (typeof input.sessions !== "boolean") throw new ProjectRefusal("invalid sessions", 400);
            sessions = input.sessions;
        }
        return store.list({ query, cursor, limit, sessions }) as unknown as JsonValue;
    });
    register("get", (payload) => {
        const id = projectIdField(inputOf(payload), "id");
        return store.get(id) as unknown as JsonValue;
    });
    register("create", (payload) => {
        const input = inputOf(payload);
        const title = stringField(input, "title");
        const ask = input.ask === undefined || input.ask === null ? "" : stringField(input, "ask");
        return store.create({ title, ask, folders: folderList(input.folders) }) as unknown as JsonValue;
    });
    register("add-folder", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        return store.addFolder({ projectId, folder: stringField(input, "folder") }) as unknown as JsonValue;
    });
    register("remove-folder", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        return store.removeFolder({ projectId, folder: stringField(input, "folder") }) as unknown as JsonValue;
    });
    register("update", (payload) => {
        const input = inputOf(payload);
        const id = projectIdField(input, "id");
        const title = input.title === undefined ? undefined : stringField(input, "title");
        const ask = input.ask === undefined ? undefined : stringField(input, "ask");
        if (title === undefined && ask === undefined) {
            throw new ProjectRefusal("update needs a title or an ask", 400);
        }
        return store.update({ id, title, ask }) as unknown as JsonValue;
    });
    register("delete", (payload) => {
        const id = projectIdField(inputOf(payload), "id");
        return store.delete(id) as unknown as JsonValue;
    });
    register("add-session", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        const sessionId = sessionIdField(input, "session_id");
        const role = sessionRole(stringField(input, "role"));
        return store.addSession({ projectId, sessionId, role }) as unknown as JsonValue;
    });
    register("remove-session", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        const sessionId = sessionIdField(input, "session_id");
        return store.removeSession({ projectId, sessionId }) as unknown as JsonValue;
    });
    register("set-values", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        const sessionId = input.session_id === undefined || input.session_id === null
            ? undefined
            : sessionIdField(input, "session_id");
        const set = setOf(input.set);
        return store.setValues({ projectId, sessionId, set }) as unknown as JsonValue;
    });
    register("report-thread", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        const sessionId = sessionIdField(input, "session_id");
        const status = stringField(input, "status");
        if (!isThreadReportStatus(status)) {
            throw new ProjectRefusal("invalid thread status", 400);
        }
        const summary = stringField(input, "summary");
        return store.reportThread({ projectId, sessionId, status, summary }) as unknown as JsonValue;
    });
    register("mark-thread-read", (payload) => {
        const input = inputOf(payload);
        return store.markThreadRead({
            projectId: projectIdField(input, "project_id"),
            sessionId: sessionIdField(input, "session_id"),
        }) as unknown as JsonValue;
    });
    register("set-thread-resolved", (payload) => {
        const input = inputOf(payload);
        const resolved = input.resolved;
        if (typeof resolved !== "boolean") {
            throw new ProjectRefusal("invalid resolved", 400);
        }
        return store.setThreadResolved({
            projectId: projectIdField(input, "project_id"),
            sessionId: sessionIdField(input, "session_id"),
            resolved,
        }) as unknown as JsonValue;
    });
    register("get-description", (payload) => {
        const projectId = projectIdField(inputOf(payload), "project_id");
        return store.getDescription(projectId) as unknown as JsonValue;
    });
    register("set-description", (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        const text = stringField(input, "text");
        const baseVersion = stringField(input, "base_version");
        return store.setDescription({ projectId, text, baseVersion }) as unknown as JsonValue;
    });
    register("for-session", (payload) => {
        const sessionId = sessionIdField(inputOf(payload), "session_id");
        return store.forSession(sessionId) as unknown as JsonValue;
    });
    register("for-project", (payload) => {
        const projectId = projectIdField(inputOf(payload), "project_id");
        return store.forProject(projectId) as unknown as JsonValue;
    });
    register("list-roots", async (payload) => {
        const projectId = projectIdField(inputOf(payload), "project_id");
        return await store.listRoots({ projectId }) as unknown as JsonValue;
    });
    register("list-files", async (payload) => {
        const input = inputOf(payload);
        const projectId = projectIdField(input, "project_id");
        let folder: string | undefined;
        if (input.folder !== undefined && input.folder !== null) {
            if (typeof input.folder !== "string") throw new ProjectRefusal("invalid folder", 400);
            folder = input.folder;
        }
        let cursor: ProjectFileCursor | undefined;
        if (input.cursor !== undefined && input.cursor !== null) {
            const value = record(input.cursor);
            if (!isTimestamp(value.modified_at) || !isFileName(value.name)
                || value.modified_at > Date.now()) {
                throw new ProjectRefusal("invalid file cursor", 400);
            }
            cursor = { modified_at: value.modified_at, name: value.name };
        }
        let limit: number | undefined;
        if (input.limit !== undefined && input.limit !== null) {
            if (typeof input.limit !== "number" || !Number.isSafeInteger(input.limit) || input.limit < 1) {
                throw new ProjectRefusal("invalid limit", 400);
            }
            limit = input.limit;
        }
        return await store.listFiles({ projectId, folder, cursor, limit }) as unknown as JsonValue;
    });
    register("owned-sessions", (payload) => {
        const input = inputOf(payload);
        const ids = input.session_ids;
        if (!Array.isArray(ids) || ids.length > MAX_OWNED_LOOKUP_IDS) {
            throw new ProjectRefusal(`session_ids must be a list of at most ${MAX_OWNED_LOOKUP_IDS} ids`, 400);
        }
        for (const id of ids) {
            if (typeof id !== "string" || !isSessionId(id)) throw new ProjectRefusal("invalid session_ids", 400);
        }
        let within: number | undefined;
        if (input.within !== undefined && input.within !== null) {
            if (typeof input.within !== "number" || !Number.isSafeInteger(input.within)
                || input.within < 1 || input.within > MAX_PROJECTS) {
                throw new ProjectRefusal("invalid within", 400);
            }
            within = input.within;
        }
        return { owned: store.ownedSessions(ids as string[], within) } as unknown as JsonValue;
    });
    return {
        handle(name, payload) {
            return handlers.get(name)!(payload);
        },
        start() {
            store.start();
        },
        reopenThreadForSession(sessionId) {
            return store.reopenThreadForSession(sessionId);
        },
        dispose() {
            store.dispose();
        },
    };
}

function setOf(value: unknown): Record<string, SetValueInput> {
    const input = record(value);
    const set: Record<string, SetValueInput> = {};
    for (const [key, raw] of Object.entries(input)) {
        if (!VALUE_KEY.test(key)) throw new ProjectRefusal(`invalid value key "${key}"`, 400);
        const entry = record(raw);
        if (!Object.prototype.hasOwnProperty.call(entry, "value") || !isJsonValue(entry.value)) {
            throw new ProjectRefusal(`invalid value for "${key}"`, 400);
        }
        const by = stringField(entry, "by");
        if (byteLength(by) < 1 || byteLength(by) > MAX_BY_BYTES) {
            throw new ProjectRefusal(`set by must be 1 to ${MAX_BY_BYTES} bytes`, 400);
        }
        set[key] = { value: entry.value as JsonValue, by };
    }
    return set;
}

function inputOf(payload: JsonValue | undefined): Record<string, unknown> {
    if (payload === undefined || payload === null) return {};
    return record(payload);
}

function record(value: unknown): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ProjectRefusal("invalid request", 400);
    }
    return value as Record<string, unknown>;
}

function stringField(input: Record<string, unknown>, field: string): string {
    const value = input[field];
    if (typeof value !== "string") throw new ProjectRefusal(`invalid ${field}`, 400);
    return value;
}

function projectIdField(input: Record<string, unknown>, field: string): string {
    const value = stringField(input, field);
    if (!isProjectId(value)) throw new ProjectRefusal(`invalid ${field}`, 400);
    return value;
}

function sessionIdField(input: Record<string, unknown>, field: string): string {
    const value = stringField(input, field);
    if (!isSessionId(value)) throw new ProjectRefusal(`invalid ${field}`, 400);
    return value;
}

function sessionRole(value: string): SessionRole {
    if (value !== "coordinator" && value !== "thread") {
        throw new ProjectRefusal("invalid role", 400);
    }
    return value;
}

function byteLength(value: string): number {
    return Buffer.byteLength(value, "utf8");
}

function folderList(value: unknown): readonly string[] | undefined {
    if (value === undefined || value === null) return undefined;
    if (!Array.isArray(value) || value.length > MAX_FOLDERS) {
        throw new ProjectRefusal(`folders must be a list of at most ${MAX_FOLDERS} paths`, 400);
    }
    for (const entry of value) {
        if (typeof entry !== "string") throw new ProjectRefusal("folders must be a list of paths", 400);
    }
    return value as readonly string[];
}

function isTimestamp(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isFileName(value: unknown): value is string {
    return typeof value === "string"
        && value.length > 0
        && value !== "."
        && value !== ".."
        && !value.includes("/")
        && !value.includes("\\")
        && !value.includes("\0")
        && byteLength(value) <= MAX_FILE_NAME_BYTES;
}
