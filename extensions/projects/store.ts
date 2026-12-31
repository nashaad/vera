import { createHash } from "node:crypto";
import {
    closeSync,
    constants,
    existsSync,
    fstatSync,
    linkSync,
    lstatSync,
    mkdirSync,
    openSync,
    promises as fsp,
    readdirSync,
    readFileSync,
    readSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
    type Dirent,
} from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { JsonValue } from "../../src/sdk/json.ts";
import { isProjectId, isSessionId, newProjectId } from "./ids.ts";
import {
    DEFAULT_PAGE_SIZE,
    MAX_ASK_BYTES,
    MAX_BY_BYTES,
    MAX_DESCRIPTION_BYTES,
    MAX_FILE_ENTRIES,
    MAX_FOLDER_BYTES,
    MAX_FOLDERS,
    MAX_PAGE_SIZE,
    MAX_PROJECTS,
    MAX_RECORD_BYTES,
    MAX_SESSIONS,
    MAX_SUMMARY_CHARS,
    MAX_TITLE_BYTES,
    MAX_VALUE_BYTES,
    MAX_VALUE_KEYS,
    VALUE_KEY,
} from "./limits.ts";
import { isThreadReportStatus, type ThreadReportStatus } from "./status.ts";
import { ProjectRefusal } from "./store/refusal.ts";
import type {
    ListProjectFilesInput,
    ListProjectFilesResult,
    ListProjectRootsResult,
    ListProjectsInput,
    ListProjectsResult,
    ProjectDescription,
    ProjectFileEntry,
    ProjectFileRoot,
    ProjectRecord,
    ProjectSession,
    ProjectSessionRef,
    ProjectPlanResult,
    ProjectSummary,
    SessionPlan,
    SessionRole,
    SetValueInput,
    StoredValue,
    ThreadReport,
    Values,
} from "./types.ts";

const PLAN_TEXT = "# Plan\n\n## Open questions\n";
const DESCRIPTION_TEMPLATE = "## Goals\n\n## Scope\n\n## Budget\n\n## Decisions\n";
const DESCRIPTION_VERSION = hashBytes(Buffer.from(DESCRIPTION_TEMPLATE, "utf8"));
const OVERSIZED_VERSION = "oversized";
const VERSION_SHAPE = /^[0-9a-f]{64}$/;

// The resolved index is a small cache of the records: one session id and its project per line.
const RESOLVED_INDEX_VERSION = "v1";
const RESOLVED_INDEX_CHUNK_BYTES = 64 * 1024;
const RESOLVED_INDEX_MAX_BYTES = 16 * 1024 * 1024;
const MAX_RESOLVED_ENTRIES = MAX_PROJECTS * MAX_SESSIONS;
// A rebuild reads records until this much time has passed, then yields.
const REBUILD_BUDGET_MS = 5;
// Calls that arrive while the index loads wait here with their turn time; past the cap the next turn retries.
const MAX_PENDING_REOPENS = 1024;

interface CachedProject {
    readonly mtimeMs: number;
    readonly size: number;
    readonly summary: ProjectSummary;
    readonly ask: string;
    readonly folders: readonly string[];
    // Wire-shaped refs, reused by every list call.
    readonly sessions: readonly ProjectSessionRef[];
}

interface BrokenProject {
    readonly mtimeMs?: number;
    readonly size?: number;
}

interface RootStamp {
    readonly mtimeNs: bigint | null;
    readonly ctimeNs: bigint | null;
    readonly size: bigint | null;
}

type DescriptionState =
    | { readonly size: "missing" }
    | { readonly size: "oversized"; readonly path: string }
    | {
        readonly size: "present";
        readonly bytes: Buffer;
        readonly text: string;
        readonly version: string;
    };

export interface ProjectStoreOptions {
    readonly now?: () => number;
}

export interface CreateProjectInput {
    readonly title: string;
    readonly ask?: string;
    readonly folders?: readonly string[];
}

export interface UpdateProjectInput {
    readonly id: string;
    readonly title?: string;
    readonly ask?: string;
}

export interface ProjectFolderInput {
    readonly projectId: string;
    readonly folder: string;
}

export interface ProjectFoldersResult {
    readonly folders: readonly string[];
    readonly updated_at: number;
}

export interface AddSessionInput {
    readonly projectId: string;
    readonly sessionId: string;
    readonly role: SessionRole;
}

export interface RemoveSessionInput {
    readonly projectId: string;
    readonly sessionId: string;
}

export interface SetValuesInput {
    readonly projectId: string;
    readonly sessionId?: string;
    readonly set: Readonly<Record<string, SetValueInput>>;
}

export interface ReportThreadInput {
    readonly projectId: string;
    readonly sessionId: string;
    readonly status: ThreadReportStatus;
    readonly summary: string;
}

export interface ReportThreadResult {
    readonly report: ThreadReport;
    readonly updated_at: number;
}

export interface MarkThreadReadInput {
    readonly projectId: string;
    readonly sessionId: string;
}

export interface MarkThreadReadResult {
    readonly read_at: number;
    readonly updated_at: number;
}

export interface SetThreadResolvedInput {
    readonly projectId: string;
    readonly sessionId: string;
    readonly resolved: boolean;
}

export interface SetThreadResolvedResult {
    readonly resolved: boolean;
    readonly updated_at: number;
}

export interface SetDescriptionInput {
    readonly projectId: string;
    readonly text: string;
    readonly baseVersion: string;
}

export interface SetDescriptionResult {
    readonly version: string;
    readonly updated_at: number;
}

export interface DeleteProjectResult {
    readonly deleted: true;
    readonly sessions: readonly string[];
}

/** One JSON file per project; every write is a rename and every read is bounded by its caller. */
export class ProjectStore {
    private readonly root: string;
    private readonly trashRoot: string;
    private readonly now: () => number;
    private readonly projects = new Map<string, CachedProject>();
    private readonly broken = new Map<string, BrokenProject>();
    private readonly owners = new Map<string, string>();
    private indexStamp: RootStamp | undefined;
    private indexToken: string | undefined;
    private scanned = false;
    private disposed = false;
    // Resolved threads by session id, loaded once and kept in step with record writes.
    private readonly resolved = new Map<string, string>();
    private indexState: "unloaded" | "loading" | "ready" = "unloaded";
    // Mutations that land while a load or rebuild is still building are replayed onto it.
    private readonly resolvedChanges = new Map<string, string | null>();
    // Session id to the time its turn started, so a report that lands after that keeps the thread resolved.
    private readonly pendingReopens = new Map<string, number>();
    private rebuilding = false;
    private batchingIndex = false;
    private indexDirty = false;

    constructor(profile: string, options: ProjectStoreOptions = {}) {
        this.root = join(profile, "projects");
        this.trashRoot = join(profile, ".trash");
        this.now = options.now ?? Date.now;
    }

    // Reads the index at activation so no turn pays for the read.
    start(): void {
        this.ensureResolvedIndex();
    }

    list(input: ListProjectsInput): ListProjectsResult {
        this.refresh();
        const query = input.query?.toLowerCase();
        const matches: CachedProject[] = [];
        for (const project of this.projects.values()) {
            if (query !== undefined && query !== ""
                && !project.summary.title.toLowerCase().includes(query)
                && !project.ask.toLowerCase().includes(query)) continue;
            matches.push(project);
        }
        matches.sort((left, right) =>
            right.summary.updated_at - left.summary.updated_at
            || compareText(right.summary.id, left.summary.id));
        const total = matches.length;
        const after = input.cursor === undefined
            ? matches
            : matches.filter((project) => isAfter(project.summary, input.cursor!));
        const limit = Math.min(Math.max(Math.floor(input.limit ?? DEFAULT_PAGE_SIZE), 1), MAX_PAGE_SIZE);
        const page = after.slice(0, limit);
        const last = page[page.length - 1];
        return {
            projects: page.map((project) => input.sessions === true
                ? { ...project.summary, sessions: project.sessions }
                : project.summary),
            next_cursor: after.length > page.length && last !== undefined
                ? { updated_at: last.summary.updated_at, id: last.summary.id }
                : null,
            total,
        };
    }

    get(id: string): ProjectRecord {
        return this.readRecord(requireProjectId(id));
    }

    delete(id: string): DeleteProjectResult {
        requireProjectId(id);
        const sessions = this.sessionIdsForDelete(id);
        const target = this.trashTarget(id);
        mkdirSync(this.trashRoot, { recursive: true, mode: 0o700 });
        renameSync(this.projectFolder(id), target);
        this.dropEntry(id);
        this.broken.delete(id);
        if (this.dropResolvedProjects([id])) this.writeResolvedIndex();
        // The folder has moved, so the delete stands; another store still finds the record gone on its next read.
        try {
            this.markChanged();
        } catch {}
        return { deleted: true, sessions };
    }

    create(input: CreateProjectInput): { id: string } {
        this.refreshIfCold();
        if (this.projects.size + this.broken.size >= MAX_PROJECTS) {
            throw new ProjectRefusal(`project limit of ${MAX_PROJECTS} reached`, 409);
        }
        const title = normalizeTitle(input.title);
        const ask = normalizeAsk(input.ask ?? "");
        const folders = normalizeFolders(input.folders);
        const id = newProjectId(this.now());
        const folder = this.projectFolder(id);
        mkdirSync(this.root, { recursive: true, mode: 0o700 });
        mkdirSync(folder, { mode: 0o700 });
        try {
            mkdirSync(this.filesFolder(id), { mode: 0o700 });
            this.writePlan(folder);
            this.writeDescription(folder);
            const at = this.now();
            const record: ProjectRecord = {
                schema_version: 1,
                id,
                title,
                ask,
                folders,
                created_at: at,
                updated_at: at,
                sessions: [],
                values: {},
            };
            this.writeRecord(record);
            return { id };
        } catch (error) {
            rmSync(folder, { recursive: true, force: true });
            throw error;
        }
    }

    update(input: UpdateProjectInput): { id: string; title: string; ask: string; updated_at: number } {
        const record = this.readRecord(requireProjectId(input.id));
        const title = input.title === undefined ? record.title : normalizeTitle(input.title);
        const ask = input.ask === undefined ? record.ask : normalizeAsk(input.ask);
        if (title === record.title && ask === record.ask) {
            return { id: record.id, title, ask, updated_at: record.updated_at };
        }
        const next: ProjectRecord = { ...record, title, ask, updated_at: this.now() };
        this.writeRecord(next);
        return { id: next.id, title, ask, updated_at: next.updated_at };
    }

    addFolder(input: ProjectFolderInput): ProjectFoldersResult {
        const projectId = requireProjectId(input.projectId);
        const folder = normalizeNewFolder(input.folder);
        const record = this.readRecord(projectId);
        if (record.folders.includes(folder)) {
            return { folders: record.folders, updated_at: record.updated_at };
        }
        if (record.folders.length >= MAX_FOLDERS) {
            throw new ProjectRefusal(`project ${projectId} has the maximum ${MAX_FOLDERS} folders`, 409);
        }
        const next: ProjectRecord = {
            ...record,
            folders: [...record.folders, folder],
            updated_at: this.now(),
        };
        this.writeRecord(next);
        return { folders: next.folders, updated_at: next.updated_at };
    }

    removeFolder(input: ProjectFolderInput): ProjectFoldersResult {
        const projectId = requireProjectId(input.projectId);
        const folder = normalizeFolderPath(input.folder);
        const record = this.readRecord(projectId);
        const canonical = canonicalFolder(folder);
        const listed = record.folders.find((entry) =>
            entry === folder || (canonical !== undefined && entry === canonical)
        );
        if (listed === undefined) {
            throw new ProjectRefusal(`folder is not in project ${projectId}`, 404);
        }
        const next: ProjectRecord = {
            ...record,
            folders: record.folders.filter((entry) => entry !== listed),
            updated_at: this.now(),
        };
        this.writeRecord(next);
        return { folders: next.folders, updated_at: next.updated_at };
    }

    addSession(input: AddSessionInput): { session: ProjectSession; updated_at: number } {
        const projectId = requireProjectId(input.projectId);
        const sessionId = requireSessionId(input.sessionId);
        if (input.role !== "coordinator" && input.role !== "thread") {
            throw new ProjectRefusal("invalid session role", 400);
        }
        this.refresh();
        const record = this.readRecord(projectId);
        const owner = this.owners.get(sessionId);
        if (owner !== undefined) {
            if (owner === projectId) {
                throw new ProjectRefusal(`session ${sessionId} is already in project ${projectId}`, 409);
            }
            const title = this.projects.get(owner)?.summary.title ?? owner;
            throw new ProjectRefusal(`session ${sessionId} is already in project ${owner} (${title})`, 409);
        }
        if (record.sessions.length >= MAX_SESSIONS) {
            throw new ProjectRefusal(`project ${projectId} has the maximum ${MAX_SESSIONS} sessions`, 409);
        }
        const folder = join(this.projectFolder(projectId), "threads", sessionId);
        let createdFolder = false;
        if (input.role === "thread" && !existsSync(join(folder, "plan.md"))) {
            const existed = existsSync(folder);
            mkdirSync(folder, { recursive: true, mode: 0o700 });
            createdFolder = !existed;
            writeFileSync(join(folder, "plan.md"), PLAN_TEXT, { mode: 0o600 });
        }
        const session: ProjectSession = { id: sessionId, role: input.role, values: {}, added_at: this.now() };
        const next: ProjectRecord = {
            ...record,
            sessions: [...record.sessions, session],
            updated_at: this.now(),
        };
        try {
            this.writeRecord(next);
        } catch (error) {
            if (createdFolder) rmSync(folder, { recursive: true, force: true });
            throw error;
        }
        return { session, updated_at: next.updated_at };
    }

    removeSession(input: RemoveSessionInput): { removed: true; updated_at: number } {
        const projectId = requireProjectId(input.projectId);
        const sessionId = requireSessionId(input.sessionId);
        const record = this.readRecord(projectId);
        if (!record.sessions.some((session) => session.id === sessionId)) {
            throw new ProjectRefusal(`session ${sessionId} is not in project ${projectId}`, 404);
        }
        const next: ProjectRecord = {
            ...record,
            sessions: record.sessions.filter((session) => session.id !== sessionId),
            updated_at: this.now(),
        };
        this.writeRecord(next);
        this.forgetResolved(sessionId);
        return { removed: true, updated_at: next.updated_at };
    }

    setValues(input: SetValuesInput): { values: Values; updated_at: number } {
        const projectId = requireProjectId(input.projectId);
        const sessionId = input.sessionId === undefined ? undefined : requireSessionId(input.sessionId);
        const record = this.readRecord(projectId);
        const sessionIndex = sessionId === undefined
            ? -1
            : record.sessions.findIndex((session) => session.id === sessionId);
        if (sessionId !== undefined && sessionIndex === -1) {
            throw new ProjectRefusal(`session ${sessionId} is not in project ${projectId}`, 404);
        }
        const current = sessionIndex === -1 ? record.values : record.sessions[sessionIndex]!.values;
        const values: Record<string, StoredValue> = { ...current };
        const at = this.now();
        let changed = false;
        for (const [key, change] of Object.entries(input.set)) {
            requireValueKey(key);
            requireBy(change.by);
            if (change.value === null) {
                if (Object.hasOwn(values, key)) {
                    delete values[key];
                    changed = true;
                }
                continue;
            }
            const serialized = JSON.stringify(change.value);
            if (serialized === undefined || Buffer.byteLength(serialized, "utf8") > MAX_VALUE_BYTES) {
                throw new ProjectRefusal(`value for "${key}" exceeds the 16 KiB limit`, 413);
            }
            const existing = values[key];
            if (existing === undefined || existing.by !== change.by || !jsonEqual(existing.value, change.value)) {
                values[key] = { value: change.value, by: change.by, at };
                changed = true;
            }
        }
        if (Object.keys(values).length > MAX_VALUE_KEYS) {
            throw new ProjectRefusal(`an owner holds at most ${MAX_VALUE_KEYS} value keys`, 409);
        }
        if (!changed) return { values: current, updated_at: record.updated_at };
        let next: ProjectRecord;
        if (sessionIndex === -1) {
            next = { ...record, values, updated_at: at };
        } else {
            const sessions = record.sessions.map((session, index) =>
                index === sessionIndex ? { ...session, values } : session);
            next = { ...record, sessions, updated_at: at };
        }
        this.writeRecord(next);
        return { values, updated_at: at };
    }

    reportThread(input: ReportThreadInput): ReportThreadResult {
        const projectId = requireProjectId(input.projectId);
        const sessionId = requireSessionId(input.sessionId);
        if (!isThreadReportStatus(input.status)) {
            throw new ProjectRefusal("invalid thread status", 400);
        }
        const summary = normalizeSummary(input.summary);
        const record = this.readRecord(projectId);
        const index = this.threadIndex(record, projectId, sessionId);
        const at = this.now();
        const report: ThreadReport = { status: input.status, summary, reported_at: at };
        // A done report is the thread saying its work is over, so the thread resolves.
        const resolved = input.status === "done" ? { resolved: true } : {};
        const sessions = record.sessions.map((session, current) => current === index
            ? { ...session, ...report, ...resolved }
            : session);
        // The index entry goes first: a crash between the two leaves an entry for a record that does
        // not resolve, which the next turn's reopen drops after reading the record.
        if (input.status === "done") this.noteResolved(sessionId, projectId);
        try {
            this.writeRecord({ ...record, sessions, updated_at: at });
        } catch (error) {
            if (input.status === "done") this.reconcileResolved(sessionId, projectId);
            throw error;
        }
        return { report, updated_at: at };
    }

    // A turn starting in a thread reopens it. The pre-turn hook calls this for every session, so
    // the in-memory resolved index answers no without a record read unless the thread is resolved.
    reopenThreadForSession(sessionId: string): boolean {
        if (this.disposed || !isSessionId(sessionId)) return false;
        if (!this.ensureResolvedIndex()) {
            this.queueReopen(sessionId);
            return false;
        }
        return this.reopenResolved(sessionId);
    }

    // `queuedAt` is when the turn that asked for this reopen started. A report written after it
    // means the thread did that work while resolved, so the mark stays.
    private reopenResolved(sessionId: string, queuedAt?: number): boolean {
        if (this.disposed) return false;
        const projectId = this.resolved.get(sessionId);
        if (projectId === undefined) return false;
        let record: ProjectRecord;
        try {
            record = this.readRecord(projectId);
        } catch (error) {
            // A project that is gone cannot hold the thread; an unreadable one may still.
            if (error instanceof ProjectRefusal && error.status === 404) this.forgetResolved(sessionId);
            return false;
        }
        const index = record.sessions.findIndex((session) => session.id === sessionId);
        const session = index === -1 ? undefined : record.sessions[index];
        if (session === undefined || session.role !== "thread" || session.resolved !== true) {
            this.forgetResolved(sessionId);
            return false;
        }
        if (queuedAt !== undefined && (session.reported_at ?? 0) > queuedAt) return false;
        const sessions = record.sessions.map((entry, current) => current === index
            ? { ...entry, resolved: false }
            : entry);
        this.writeRecord({ ...record, sessions, updated_at: this.now() });
        this.forgetResolved(sessionId);
        return true;
    }

    markThreadRead(input: MarkThreadReadInput): MarkThreadReadResult {
        const projectId = requireProjectId(input.projectId);
        const sessionId = requireSessionId(input.sessionId);
        const record = this.readRecord(projectId);
        const index = this.threadIndex(record, projectId, sessionId);
        const session = record.sessions[index]!;
        const readAt = Math.max(session.read_at ?? 0, this.now());
        if (session.read_at === readAt) {
            return { read_at: readAt, updated_at: record.updated_at };
        }
        const sessions = record.sessions.map((entry, current) => current === index
            ? { ...entry, read_at: readAt }
            : entry);
        this.writeRecord({ ...record, sessions });
        return { read_at: readAt, updated_at: record.updated_at };
    }

    setThreadResolved(input: SetThreadResolvedInput): SetThreadResolvedResult {
        const projectId = requireProjectId(input.projectId);
        const sessionId = requireSessionId(input.sessionId);
        const record = this.readRecord(projectId);
        const index = this.threadIndex(record, projectId, sessionId);
        const session = record.sessions[index]!;
        if ((session.resolved ?? false) === input.resolved) {
            return { resolved: input.resolved, updated_at: record.updated_at };
        }
        const at = this.now();
        const sessions = record.sessions.map((entry, current) => current === index
            ? { ...entry, resolved: input.resolved }
            : entry);
        // The index entry goes first so a crash cannot leave a resolved thread with no entry; an
        // entry whose record is still unresolved is dropped by the next turn's reopen.
        if (input.resolved) this.noteResolved(sessionId, projectId);
        try {
            this.writeRecord({ ...record, sessions, updated_at: at });
        } catch (error) {
            this.reconcileResolved(sessionId, projectId);
            throw error;
        }
        if (!input.resolved) this.forgetResolved(sessionId);
        return { resolved: input.resolved, updated_at: at };
    }

    private threadIndex(record: ProjectRecord, projectId: string, sessionId: string): number {
        const index = record.sessions.findIndex((session) => session.id === sessionId);
        if (index === -1) {
            throw new ProjectRefusal(`session ${sessionId} is not in project ${projectId}`, 404);
        }
        if (record.sessions[index]!.role !== "thread") {
            throw new ProjectRefusal(`session ${sessionId} is not a thread in project ${projectId}`, 400);
        }
        return index;
    }

    getDescription(projectId: string): ProjectDescription {
        const id = requireProjectId(projectId);
        const record = this.readRecord(id);
        const current = this.inspectDescription(id);
        if (current.size === "oversized") throw this.oversizedDescription();
        return {
            text: current.size === "missing" ? DESCRIPTION_TEMPLATE : current.text,
            version: current.size === "missing" ? DESCRIPTION_VERSION : current.version,
            updated_at: record.updated_at,
        };
    }

    setDescription(input: SetDescriptionInput): SetDescriptionResult {
        const projectId = requireProjectId(input.projectId);
        if (typeof input.baseVersion !== "string"
            || (!VERSION_SHAPE.test(input.baseVersion) && input.baseVersion !== OVERSIZED_VERSION)) {
            throw new ProjectRefusal("base_version must be a 64-character lowercase hex string", 400);
        }
        if (Buffer.byteLength(input.text, "utf8") > MAX_DESCRIPTION_BYTES) {
            throw new ProjectRefusal(`description exceeds the ${MAX_DESCRIPTION_BYTES}-byte limit`, 400);
        }
        const record = this.readRecord(projectId);
        const current = this.inspectDescription(projectId);
        if (current.size === "oversized") {
            if (input.baseVersion !== OVERSIZED_VERSION) throw this.oversizedDescription();
            const next: ProjectRecord = { ...record, updated_at: this.now() };
            this.replaceOversizedDescription(current.path, input.text, next);
            return { version: hashText(input.text), updated_at: next.updated_at };
        }
        if (input.baseVersion === OVERSIZED_VERSION) {
            throw new ProjectRefusal(
                `base_version "oversized" is only accepted when the description is larger than ${MAX_DESCRIPTION_BYTES} bytes`,
                400,
            );
        }
        const version = current.size === "missing" ? DESCRIPTION_VERSION : current.version;
        if (input.baseVersion !== version) {
            throw new ProjectRefusal(
                `stale description version: current description version is ${version}; read the description again and retry`,
                409,
                "stale_description_version",
            );
        }
        if (hashText(input.text) === version) {
            return { version, updated_at: record.updated_at };
        }
        const path = this.descriptionPath(projectId);
        atomicWrite(path, input.text);
        const next: ProjectRecord = {
            ...record,
            updated_at: this.now(),
        };
        try {
            this.writeRecord(next);
        } catch (error) {
            if (current.size === "present") {
                atomicWrite(path, current.bytes);
            } else {
                rmSync(path, { force: true });
            }
            throw error;
        }
        return { version: hashText(input.text), updated_at: next.updated_at };
    }

    private replaceOversizedDescription(path: string, text: string, record: ProjectRecord): void {
        const backup = `${path}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.old`;
        linkSync(path, backup);
        try {
            atomicWrite(path, text);
            this.writeRecord(record);
        } catch (error) {
            try {
                renameSync(backup, path);
            } catch {
                // A failed restore leaves the backup beside the new text instead of losing the old one.
            }
            throw error;
        }
        try {
            rmSync(backup, { force: true });
        } catch {
            // The new text and record are written; a leftover backup is harmless.
        }
    }

    private oversizedDescription(): ProjectRefusal {
        return new ProjectRefusal(`project description is larger than ${MAX_DESCRIPTION_BYTES} bytes`, 409);
    }

    /**
     * Of the given session ids, in request order: `owned` holds the threads and first coordinators
     * of projects among the `within` most recently updated, and `coordinators` holds every
     * coordinator of any project.
     */
    ownedSessions(sessionIds: readonly string[], within?: number): { readonly owned: readonly string[]; readonly coordinators: readonly string[] } {
        this.refresh();
        let reachable: ReadonlySet<string> | undefined;
        if (within !== undefined && this.projects.size > within) {
            const newest = [...this.projects.values()]
                .sort((left, right) =>
                    right.summary.updated_at - left.summary.updated_at
                    || compareText(right.summary.id, left.summary.id))
                .slice(0, within);
            reachable = new Set(newest.map((project) => project.summary.id));
        }
        const owned: string[] = [];
        const coordinators: string[] = [];
        const seen = new Set<string>();
        for (const sessionId of sessionIds) {
            if (seen.has(sessionId)) continue;
            seen.add(sessionId);
            const projectId = this.owners.get(sessionId);
            if (projectId === undefined) continue;
            const project = this.projects.get(projectId);
            if (project === undefined) continue;
            const role = project.sessions.find((session) => session.id === sessionId)?.role;
            if (role === "coordinator") coordinators.push(sessionId);
            if (reachable !== undefined && !reachable.has(projectId)) continue;
            if (role === "coordinator" && project.sessions.find((session) => session.role === "coordinator")?.id !== sessionId) continue;
            owned.push(sessionId);
        }
        return { owned, coordinators };
    }

    forProject(projectId: string): ProjectPlanResult {
        const id = requireProjectId(projectId);
        this.refresh();
        const project = this.projects.get(id);
        if (project === undefined) return { project: null };
        const folder = this.projectFolder(id);
        return {
            project: {
                id,
                title: project.summary.title,
                folder,
                files: this.filesFolder(id),
                folders: project.folders,
                plan_path: join(folder, "plan.md"),
            },
        };
    }

    async listRoots(input: { readonly projectId: string }): Promise<ListProjectRootsResult> {
        const projectId = requireProjectId(input.projectId);
        this.refresh();
        const project = this.projects.get(projectId);
        if (project === undefined) {
            throw new ProjectRefusal(`unknown project ${projectId}`, 404);
        }
        const roots: ProjectFileRoot[] = project.folders.map((folder) => ({
            name: basename(folder),
            path: folder,
            kind: "folder",
        }));
        const files = this.filesFolder(projectId);
        const filesRoot = canonicalFolder(files);
        if (filesRoot !== undefined && await hasVisibleEntry(files, filesRoot)) {
            roots.push({ name: basename(files), path: filesRoot, kind: "files" });
        }
        return { roots };
    }

    async listFiles(input: ListProjectFilesInput): Promise<ListProjectFilesResult> {
        const projectId = requireProjectId(input.projectId);
        this.refresh();
        const project = this.projects.get(projectId);
        if (project === undefined) {
            throw new ProjectRefusal(`unknown project ${projectId}`, 404);
        }
        const located = locateRoot(project.folders, this.filesFolder(projectId), input.folder);
        const scanned = await scanFileEntries(located.folder, located.root);
        scanned.entries.sort(compareFileEntries);
        let start = 0;
        if (input.cursor !== undefined) {
            const found = scanned.entries.findIndex((entry) => compareFileEntries(entry, input.cursor!) > 0);
            start = found === -1 ? scanned.entries.length : found;
        }
        const limit = Math.min(input.limit ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
        const files = scanned.entries.slice(start, start + limit);
        const last = files[files.length - 1];
        return {
            folder: located.folder,
            root: located.root,
            files,
            total: scanned.entries.length,
            next_cursor: last !== undefined && start + files.length < scanned.entries.length
                ? { modified_at: last.modified_at, name: last.name }
                : null,
            truncated: scanned.truncated,
        };
    }

    forSession(sessionId: string): SessionPlan {
        requireSessionId(sessionId);
        const cold = !this.scanned;
        this.refreshIfCold();
        const cachedId = this.owners.get(sessionId);
        if (cachedId !== undefined) {
            const cached = this.projects.get(cachedId);
            if (cached !== undefined && this.recordCurrent(cachedId, cached)) {
                return this.sessionPlan(cachedId, cached, sessionId);
            }
        }
        if (cachedId === undefined
            && this.indexStamp !== undefined
            && this.rootCurrent(this.indexStamp)
            && this.tokenCurrent()) return { project: null };
        if (!cold) this.refresh();
        const projectId = this.owners.get(sessionId);
        if (projectId === undefined) return { project: null };
        const project = this.projects.get(projectId);
        if (project === undefined) return { project: null };
        return this.sessionPlan(projectId, project, sessionId);
    }

    private recordCurrent(id: string, project: CachedProject): boolean {
        try {
            const stat = statSync(this.recordPath(id));
            return stat.mtimeMs === project.mtimeMs && stat.size === project.size;
        } catch {
            return false;
        }
    }

    private rootStamp(): RootStamp {
        try {
            const stat = statSync(this.root, { bigint: true });
            return { mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, size: stat.size };
        } catch {
            return { mtimeNs: null, ctimeNs: null, size: null };
        }
    }

    private rootCurrent(stamp: RootStamp): boolean {
        try {
            const stat = statSync(this.root, { bigint: true });
            return stat.mtimeNs === stamp.mtimeNs
                && stat.ctimeNs === stamp.ctimeNs
                && stat.size === stamp.size;
        } catch {
            return stamp.mtimeNs === null && stamp.ctimeNs === null && stamp.size === null;
        }
    }

    private tokenCurrent(): boolean {
        return this.indexToken !== undefined && this.readToken() === this.indexToken;
    }

    private readToken(): string {
        try {
            return readFileSync(this.tokenPath(), "utf8");
        } catch {
            return "";
        }
    }

    private sessionPlan(projectId: string, project: CachedProject, sessionId: string): SessionPlan {
        const session = project.sessions.find((entry) => entry.id === sessionId);
        if (session === undefined) return { project: null };
        const folder = this.projectFolder(projectId);
        return {
            project: {
                id: projectId,
                title: project.summary.title,
                role: session.role,
                folder,
                files: this.filesFolder(projectId),
                folders: project.folders,
                plan_path: session.role === "coordinator"
                    ? join(folder, "plan.md")
                    : join(folder, "threads", sessionId, "plan.md"),
            },
        };
    }

    dispose(): void {
        this.disposed = true;
        this.rebuilding = false;
        this.batchingIndex = false;
        this.indexDirty = false;
        this.pendingReopens.clear();
        this.resolvedChanges.clear();
        this.resolved.clear();
        this.indexState = "unloaded";
        this.projects.clear();
        this.broken.clear();
        this.owners.clear();
        this.indexStamp = undefined;
        this.indexToken = undefined;
        this.scanned = false;
    }

    private queueReopen(sessionId: string): void {
        if (this.pendingReopens.size >= MAX_PENDING_REOPENS) return;
        this.pendingReopens.set(sessionId, this.now());
    }

    // Loads the index once. A missing or unreadable file leaves the state loading while records
    // rebuild it off the hook path, so no caller waits on a full scan.
    private ensureResolvedIndex(): boolean {
        if (this.indexState === "ready") return true;
        if (this.indexState === "loading") return false;
        this.indexState = "loading";
        const path = this.resolvedIndexPath();
        let text: string;
        try {
            const size = statSync(path).size;
            if (size > RESOLVED_INDEX_CHUNK_BYTES) {
                void this.loadResolvedIndexAsync(path, size);
                return false;
            }
            text = readFileSync(path, "utf8");
        } catch {
            this.rebuildResolvedIndex();
            return false;
        }
        const entries = parseResolvedIndex(text);
        if (entries === undefined) {
            this.rebuildResolvedIndex();
            return false;
        }
        this.finishLoad(entries, false);
        return true;
    }

    private async loadResolvedIndexAsync(path: string, size: number): Promise<void> {
        if (size > RESOLVED_INDEX_MAX_BYTES) {
            this.rebuildResolvedIndex();
            return;
        }
        let handle;
        try {
            handle = await fsp.open(path, "r");
        } catch {
            this.rebuildResolvedIndex();
            return;
        }
        const entries = new Map<string, string>();
        const buffer = Buffer.allocUnsafe(RESOLVED_INDEX_CHUNK_BYTES);
        let carry = "";
        let header = false;
        let count = 0;
        const accept = (line: string): void => {
            if (!header) {
                if (line !== RESOLVED_INDEX_VERSION) throw new Error("invalid resolved index");
                header = true;
                return;
            }
            if (line === "") return;
            const space = line.indexOf(" ");
            const sessionId = space < 1 ? "" : line.slice(0, space);
            const projectId = space < 1 ? "" : line.slice(space + 1);
            if (!isSessionId(sessionId) || !isProjectId(projectId)) throw new Error("invalid resolved index");
            count += 1;
            if (count > MAX_RESOLVED_ENTRIES) throw new Error("resolved index too large");
            entries.set(sessionId, projectId);
        };
        try {
            for (;;) {
                const read = await handle.read(buffer, 0, buffer.length, null);
                if (read.bytesRead === 0) break;
                const lines = (carry + buffer.toString("utf8", 0, read.bytesRead)).split("\n");
                carry = lines.pop() ?? "";
                for (const line of lines) accept(line);
                if (this.disposed) return;
            }
            if (carry !== "") accept(carry);
            if (!header) throw new Error("invalid resolved index");
        } catch {
            this.rebuildResolvedIndex();
            return;
        } finally {
            try {
                await handle.close();
            } catch {
                // A failed read may already have closed it.
            }
        }
        this.finishLoad(entries, true);
    }

    // Scans records a bounded slice at a time so a rebuild never blocks the host for long.
    private rebuildResolvedIndex(): void {
        if (this.disposed || this.rebuilding) return;
        this.rebuilding = true;
        const projects: string[] = [];
        try {
            for (const entry of readdirSync(this.root, { withFileTypes: true })) {
                if (entry.isDirectory() && isProjectId(entry.name)) projects.push(entry.name);
            }
        } catch {
            // No records folder yet means no resolved threads.
        }
        const built = new Map<string, string>();
        let cursor = 0;
        const step = (): void => {
            if (this.disposed) return;
            const deadline = Date.now() + REBUILD_BUDGET_MS;
            while (cursor < projects.length && Date.now() < deadline) {
                const id = projects[cursor]!;
                cursor += 1;
                let record: ProjectRecord;
                try {
                    record = decodeRecord(readFileSync(this.recordPath(id), "utf8"), id);
                } catch {
                    // An unreadable record contributes nothing; the record stays authoritative.
                    continue;
                }
                for (const session of record.sessions) {
                    if (session.role === "thread" && session.resolved === true) built.set(session.id, id);
                }
            }
            if (cursor < projects.length) {
                setImmediate(step);
                return;
            }
            this.finishLoad(built, true);
        };
        setImmediate(step);
    }

    private finishLoad(entries: Map<string, string>, persist: boolean): void {
        this.rebuilding = false;
        if (this.disposed) return;
        let changed = persist;
        for (const [sessionId, projectId] of this.resolvedChanges) {
            if (projectId === null) {
                if (entries.delete(sessionId)) changed = true;
            } else {
                if (entries.get(sessionId) !== projectId) changed = true;
                entries.set(sessionId, projectId);
            }
        }
        this.resolvedChanges.clear();
        this.resolved.clear();
        for (const [sessionId, projectId] of entries) this.resolved.set(sessionId, projectId);
        this.indexState = "ready";
        if (changed) this.writeResolvedIndex();
        this.drainPendingReopens();
    }

    private drainPendingReopens(): void {
        if (this.pendingReopens.size === 0) return;
        const waiting = [...this.pendingReopens];
        this.pendingReopens.clear();
        // One file write for the whole drain, however many threads it reopens.
        this.batchingIndex = true;
        try {
            for (const [sessionId, queuedAt] of waiting) {
                if (this.disposed) return;
                this.reopenResolved(sessionId, queuedAt);
            }
        } finally {
            this.batchingIndex = false;
            if (this.indexDirty) this.writeResolvedIndex();
        }
    }

    // A failed record write can still have committed project.json, so the index is set from what the
    // record says now rather than from the write that failed.
    private reconcileResolved(sessionId: string, projectId: string): void {
        let resolved: boolean;
        try {
            const record = this.readRecord(projectId);
            const session = record.sessions.find((entry) => entry.id === sessionId);
            resolved = session?.role === "thread" && session.resolved === true;
        } catch {
            return;
        }
        if (resolved) this.noteResolved(sessionId, projectId);
        else this.forgetResolved(sessionId);
    }

    private noteResolved(sessionId: string, projectId: string): void {
        if (!this.ensureResolvedIndex()) {
            this.resolvedChanges.set(sessionId, projectId);
            return;
        }
        if (this.resolved.get(sessionId) === projectId) return;
        this.resolved.set(sessionId, projectId);
        this.writeResolvedIndex();
    }

    private forgetResolved(sessionId: string): void {
        if (!this.ensureResolvedIndex()) {
            this.resolvedChanges.set(sessionId, null);
            return;
        }
        if (this.resolved.delete(sessionId)) this.writeResolvedIndex();
    }

    // Resolving writes the index before the record and reopening writes the record before the index,
    // so a crash leaves an entry the next turn drops. A record write that fails after project.json
    // landed is reconciled from the record, because the write's own errors can come after the commit.
    private writeResolvedIndex(): void {
        if (this.disposed || this.indexState !== "ready") return;
        if (this.batchingIndex) {
            this.indexDirty = true;
            return;
        }
        this.indexDirty = false;
        const lines = [RESOLVED_INDEX_VERSION];
        for (const [sessionId, projectId] of this.resolved) lines.push(`${sessionId} ${projectId}`);
        try {
            mkdirSync(this.root, { recursive: true, mode: 0o700 });
            atomicWrite(this.resolvedIndexPath(), `${lines.join("\n")}\n`);
        } catch {
            // The index is a cache; a failed write leaves the last valid file in place, and the next
            // successful write, or a reconcile after a failed record write, corrects it.
        }
    }

    private dropResolvedProjects(projectIds: readonly string[]): boolean {
        if (this.indexState !== "ready") return false;
        const gone = new Set(projectIds);
        let dropped = false;
        for (const [sessionId, owner] of this.resolved) {
            if (!gone.has(owner)) continue;
            this.resolved.delete(sessionId);
            dropped = true;
        }
        return dropped;
    }

    private refreshIfCold(): void {
        if (!this.scanned) this.refresh();
    }

    private refresh(): void {
        // The token changes on every record write, including writes a coarse
        // filesystem clock would leave indistinguishable in the root stamp.
        const token = this.readToken();
        const stamp = this.rootStamp();
        const seen = new Set<string>();
        if (existsSync(this.root)) {
            for (const entry of readdirSync(this.root, { withFileTypes: true })) {
                if (!entry.isDirectory() || !isProjectId(entry.name)) continue;
                const id = entry.name;
                const path = this.recordPath(id);
                let stat;
                try {
                    stat = statSync(path);
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
                    seen.add(id);
                    this.dropEntry(id);
                    this.broken.set(id, {});
                    continue;
                }
                seen.add(id);
                const cached = this.projects.get(id);
                if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) continue;
                const broken = this.broken.get(id);
                if (broken !== undefined
                    && broken.mtimeMs === stat.mtimeMs
                    && broken.size === stat.size) continue;
                try {
                    this.setEntry(decodeRecord(readFileSync(path, "utf8"), id), stat.mtimeMs, stat.size);
                } catch {
                    this.dropEntry(id);
                    this.broken.set(id, { mtimeMs: stat.mtimeMs, size: stat.size });
                }
            }
        }
        const dropped: string[] = [];
        for (const id of [...this.projects.keys()]) {
            if (seen.has(id)) continue;
            this.dropEntry(id);
            dropped.push(id);
        }
        if (dropped.length > 0 && this.dropResolvedProjects(dropped)) this.writeResolvedIndex();
        for (const id of [...this.broken.keys()]) {
            if (!seen.has(id)) this.broken.delete(id);
        }
        this.scanned = true;
        this.indexStamp = stamp;
        this.indexToken = token;
    }

    private readRecord(id: string): ProjectRecord {
        const path = this.recordPath(id);
        let text: string;
        try {
            text = readFileSync(path, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                throw new ProjectRefusal(`unknown project ${id}`, 404);
            }
            throw new ProjectRefusal(`unreadable project record ${path}`, 409);
        }
        let record: ProjectRecord;
        try {
            record = decodeRecord(text, id);
        } catch {
            this.forget(id);
            throw new ProjectRefusal(`unreadable project record ${path}`, 409);
        }
        this.remember(record, path);
        return record;
    }

    private forget(id: string): void {
        try {
            const stat = statSync(this.recordPath(id));
            this.dropEntry(id);
            this.broken.set(id, { mtimeMs: stat.mtimeMs, size: stat.size });
        } catch {
            this.dropEntry(id);
        }
    }

    private writeRecord(record: ProjectRecord): void {
        const text = `${JSON.stringify(record, null, 2)}\n`;
        if (Buffer.byteLength(text, "utf8") > MAX_RECORD_BYTES) {
            throw new ProjectRefusal(`project record exceeds the 2 MiB limit`, 413);
        }
        const path = this.recordPath(record.id);
        atomicWrite(path, text);
        try {
            this.markChanged();
        } finally {
            this.remember(record, path);
        }
    }

    // Both signals are cleared before the root touch so a failed touch
    // cannot leave a session cached as a non-member.
    private markChanged(): void {
        this.indexStamp = undefined;
        this.indexToken = undefined;
        atomicWrite(this.tokenPath(), crypto.randomUUID());
        const now = new Date();
        utimesSync(this.root, now, now);
    }

    // An unreadable record still has a folder to move; its sessions are unknown, so none are reported.
    private sessionIdsForDelete(id: string): string[] {
        try {
            return this.readRecord(id).sessions.map((session) => session.id);
        } catch (error) {
            if (!(error instanceof ProjectRefusal) || error.status !== 409) throw error;
            if (!existsSync(this.projectFolder(id))) throw new ProjectRefusal(`unknown project ${id}`, 404);
            return [];
        }
    }

    private trashTarget(id: string): string {
        const direct = join(this.trashRoot, id);
        return existsSync(direct) ? join(this.trashRoot, `${id}-${this.now()}`) : direct;
    }

    private remember(record: ProjectRecord, path: string): void {
        let stat;
        try {
            stat = statSync(path);
        } catch {
            return;
        }
        this.setEntry(record, stat.mtimeMs, stat.size);
    }

    private setEntry(record: ProjectRecord, mtimeMs: number, size: number): void {
        this.indexStamp = undefined;
        this.indexToken = undefined;
        const previous = this.projects.get(record.id);
        if (previous !== undefined) {
            for (const session of previous.sessions) {
                if (this.owners.get(session.id) === record.id) this.owners.delete(session.id);
            }
        }
        for (const session of record.sessions) this.owners.set(session.id, record.id);
        this.broken.delete(record.id);
        this.projects.set(record.id, {
            mtimeMs,
            size,
            summary: {
                id: record.id,
                title: record.title,
                created_at: record.created_at,
                updated_at: record.updated_at,
                session_count: record.sessions.length,
                coordinator_count: record.sessions.filter((session) => session.role === "coordinator").length,
            },
            ask: record.ask,
            folders: record.folders,
            sessions: record.sessions.map((session) => ({ id: session.id, role: session.role })),
        });
    }

    private dropEntry(id: string): void {
        this.indexStamp = undefined;
        this.indexToken = undefined;
        const entry = this.projects.get(id);
        if (entry !== undefined) {
            for (const session of entry.sessions) {
                if (this.owners.get(session.id) === id) this.owners.delete(session.id);
            }
        }
        this.projects.delete(id);
    }

    private projectFolder(id: string): string {
        return join(this.root, id);
    }

    private filesFolder(id: string): string {
        return join(this.projectFolder(id), "files");
    }

    private recordPath(id: string): string {
        return join(this.root, id, "project.json");
    }

    private tokenPath(): string {
        return join(this.root, "index.token");
    }

    private resolvedIndexPath(): string {
        return join(this.root, "resolved.index");
    }

    private descriptionPath(id: string): string {
        return join(this.root, id, "description.md");
    }

    private inspectDescription(id: string): DescriptionState {
        const path = this.descriptionPath(id);
        let stat;
        try {
            stat = lstatSync(path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return { size: "missing" };
            throw this.unreadableDescription(path);
        }
        if (!stat.isFile()) throw this.nonRegularDescription(path);
        if (stat.size > MAX_DESCRIPTION_BYTES) return { size: "oversized", path };
        let fd: number | undefined;
        try {
            fd = openSync(path, this.descriptionOpenFlags());
            const opened = fstatSync(fd);
            if (!opened.isFile()) throw this.nonRegularDescription(path);
            if (opened.size > MAX_DESCRIPTION_BYTES) return { size: "oversized", path };
            const buffer = Buffer.allocUnsafe(MAX_DESCRIPTION_BYTES + 1);
            let total = 0;
            while (total < buffer.length) {
                const read = readSync(fd, buffer, total, buffer.length - total, null);
                if (read === 0) break;
                total += read;
            }
            if (total > MAX_DESCRIPTION_BYTES) return { size: "oversized", path };
            const bytes = buffer.subarray(0, total);
            return {
                size: "present",
                bytes,
                text: bytes.toString("utf8"),
                version: hashBytes(bytes),
            };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return { size: "missing" };
            if (error instanceof ProjectRefusal) throw error;
            if ((error as NodeJS.ErrnoException).code === "ELOOP") throw this.nonRegularDescription(path);
            throw this.unreadableDescription(path);
        } finally {
            if (fd !== undefined) closeSync(fd);
        }
    }

    private descriptionOpenFlags(): number {
        return constants.O_RDONLY
            | (constants.O_NONBLOCK ?? 0)
            | (constants.O_NOFOLLOW ?? 0);
    }

    private nonRegularDescription(path: string): ProjectRefusal {
        return new ProjectRefusal(`project description is not a regular file ${path}`, 409);
    }

    private unreadableDescription(path: string): ProjectRefusal {
        return new ProjectRefusal(`unreadable project description ${path}`, 409);
    }

    private writePlan(folder: string): void {
        const path = join(folder, "plan.md");
        if (!existsSync(path)) writeFileSync(path, PLAN_TEXT, { mode: 0o600 });
    }

    private writeDescription(folder: string): void {
        const path = join(folder, "description.md");
        if (!existsSync(path)) writeFileSync(path, DESCRIPTION_TEMPLATE, { mode: 0o600 });
    }
}

function decodeRecord(text: string, id: string): ProjectRecord {
    const value: unknown = JSON.parse(text);
    if (!isObject(value)
        || value.schema_version !== 1
        || value.id !== id
        || typeof value.title !== "string"
        || typeof value.ask !== "string"
        || !isTimestamp(value.created_at)
        || !isTimestamp(value.updated_at)
        || !Array.isArray(value.sessions)) {
        throw new Error("invalid project record");
    }
    const sessions: ProjectSession[] = [];
    const seen = new Set<string>();
    for (const raw of value.sessions) {
        if (!isObject(raw)
            || typeof raw.id !== "string"
            || !isSessionId(raw.id)
            || seen.has(raw.id)
            || (raw.role !== "coordinator" && raw.role !== "thread")
            || (raw.added_at !== undefined && !isTimestamp(raw.added_at))) {
            throw new Error("invalid project session");
        }
        let report: ThreadReport | undefined;
        if (raw.status !== undefined || raw.summary !== undefined || raw.reported_at !== undefined) {
            if (!isThreadReportStatus(raw.status)
                || typeof raw.summary !== "string"
                || !summaryFits(raw.summary)
                || !isTimestamp(raw.reported_at)) {
                throw new Error("invalid project session");
            }
            report = { status: raw.status, summary: raw.summary, reported_at: raw.reported_at };
        }
        if (report !== undefined && raw.role !== "thread") {
            throw new Error("invalid project session");
        }
        if (raw.read_at !== undefined && (!isTimestamp(raw.read_at) || raw.role !== "thread")) {
            throw new Error("invalid project session");
        }
        if (raw.resolved !== undefined && (typeof raw.resolved !== "boolean" || raw.role !== "thread")) {
            throw new Error("invalid project session");
        }
        seen.add(raw.id);
        sessions.push({
            id: raw.id,
            role: raw.role,
            values: decodeValues(raw.values),
            ...(raw.added_at === undefined ? {} : { added_at: raw.added_at }),
            ...(report === undefined ? {} : report),
            ...(raw.read_at === undefined ? {} : { read_at: raw.read_at }),
            ...(raw.resolved === undefined ? {} : { resolved: raw.resolved }),
        });
    }
    return {
        schema_version: 1,
        id,
        title: value.title,
        ask: value.ask,
        folders: decodeFolders(value.folders, value.folder),
        created_at: value.created_at,
        updated_at: value.updated_at,
        sessions,
        values: decodeValues(value.values),
    };
}

function decodeValues(value: unknown): Values {
    if (!isObject(value)) throw new Error("invalid values");
    const values: Record<string, StoredValue> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!VALUE_KEY.test(key)
            || !isObject(entry)
            || entry.value === null
            || !isJsonValue(entry.value)
            || typeof entry.by !== "string"
            || entry.by === ""
            || !isTimestamp(entry.at)) {
            throw new Error("invalid value");
        }
        values[key] = { value: entry.value, by: entry.by, at: entry.at };
    }
    return values;
}

export function isJsonValue(value: unknown): value is JsonValue {
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (Array.isArray(value)) return value.every(isJsonValue);
    if (isObject(value)) return Object.values(value).every(isJsonValue);
    return false;
}

function jsonEqual(left: JsonValue, right: JsonValue): boolean {
    if (left === right) return true;
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
        return left.every((item, index) => jsonEqual(item, right[index]!));
    }
    if (isObject(left) && isObject(right)) {
        const leftKeys = Object.keys(left).sort();
        const rightKeys = Object.keys(right).sort();
        return leftKeys.length === rightKeys.length
            && leftKeys.every((key, index) => key === rightKeys[index]
                && jsonEqual(left[key] as JsonValue, right[key] as JsonValue));
    }
    return false;
}

function isAfter(summary: ProjectSummary, cursor: { readonly updated_at: number; readonly id: string }): boolean {
    return summary.updated_at < cursor.updated_at
        || (summary.updated_at === cursor.updated_at && compareText(summary.id, cursor.id) < 0);
}

function compareFileEntries(
    left: { readonly modified_at: number; readonly name: string },
    right: { readonly modified_at: number; readonly name: string },
): number {
    if (left.modified_at !== right.modified_at) return right.modified_at - left.modified_at;
    return compareText(left.name, right.name);
}

const SCAN_BATCH = 256;

// Streams the folder in batches and holds at most MAX_FILE_ENTRIES entries, so no
// synchronous slice covers the whole directory. A missing folder reads as empty.
async function scanFileEntries(
    folder: string,
    root: string,
): Promise<{ entries: ProjectFileEntry[]; truncated: boolean }> {
    let dir;
    try {
        dir = await fsp.opendir(folder);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entries: [], truncated: false };
        throw new ProjectRefusal(`project files folder could not be read: ${folder}`, 409);
    }
    const entries: ProjectFileEntry[] = [];
    let truncated = false;
    try {
        for (;;) {
            const batch = await readBatch(dir, folder);
            const resolved = await Promise.all(batch.map((entry) => resolveFileEntry(entry, folder, root)));
            for (const entry of resolved) {
                if (entry === undefined) continue;
                if (entries.length >= MAX_FILE_ENTRIES) {
                    truncated = true;
                    break;
                }
                entries.push(entry);
            }
            if (truncated || batch.length < SCAN_BATCH) break;
        }
    } finally {
        try {
            await dir.close();
        } catch {
            // A directory that failed mid-read may already be closed.
        }
    }
    return { entries, truncated };
}

// A short batch yields between stat rounds; fewer entries means the directory ended.
async function readBatch(dir: Awaited<ReturnType<typeof fsp.opendir>>, folder: string): Promise<Dirent[]> {
    const batch: Dirent[] = [];
    while (batch.length < SCAN_BATCH) {
        let entry;
        try {
            entry = await dir.read();
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") break;
            throw new ProjectRefusal(`project files folder could not be read: ${folder}`, 409);
        }
        if (entry === null) break;
        if (entry.name === ".DS_Store") continue;
        batch.push(entry);
    }
    return batch;
}

async function resolveFileEntry(
    entry: Dirent,
    folder: string,
    root: string,
): Promise<ProjectFileEntry | undefined> {
    const path = join(folder, entry.name);
    let target = path;
    if (await isLinkAsync(entry, path)) {
        try {
            target = await fsp.realpath(path);
        } catch {
            return undefined;
        }
        if (!insidePath(root, target)) return undefined;
    }
    let stat;
    try {
        stat = await fsp.stat(target);
    } catch {
        return undefined;
    }
    const kind = kindOf(stat);
    if (kind === undefined) return undefined;
    return {
        name: entry.name,
        kind,
        size: stat.size,
        modified_at: Math.max(0, Math.floor(stat.mtimeMs)),
    };
}

// A dirent can carry no type on filesystems that do not record one; ask the path then.
async function isLinkAsync(
    entry: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean },
    path: string,
): Promise<boolean> {
    if (entry.isSymbolicLink()) return true;
    if (entry.isFile() || entry.isDirectory()) return false;
    try {
        return (await fsp.lstat(path)).isSymbolicLink();
    } catch {
        return false;
    }
}

function kindOf(stat: { isDirectory(): boolean; isFile(): boolean }): "file" | "folder" | undefined {
    return stat.isDirectory() ? "folder" : stat.isFile() ? "file" : undefined;
}

function insidePath(root: string, target: string): boolean {
    const rel = relative(root, target);
    return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// The files folder is listed when no folder is asked for; any listed project folder is a root too.
function locateRoot(
    folders: readonly string[],
    files: string,
    requested: string | undefined,
): { folder: string; root: string } {
    if (requested === undefined) {
        // A files folder that does not exist yet reads as empty, not as a refusal.
        return { folder: files, root: canonicalFolder(files) ?? resolve(files) };
    }
    if (typeof requested !== "string" || !isAbsolute(requested)) {
        throw new ProjectRefusal("folder must be an absolute path", 400);
    }
    const folder = resolve(requested);
    requireFolderLength(folder);
    const real = canonicalFolder(folder);
    if (real === undefined) {
        throw new ProjectRefusal(`project folder could not be read: ${folder}`, 409);
    }
    for (const candidate of [files, ...folders]) {
        const root = canonicalFolder(candidate);
        if (root !== undefined && insidePath(root, real)) return { folder, root };
    }
    throw new ProjectRefusal("folder is not part of this project", 400);
}

// Whether a folder would show at least one row: not .DS_Store, not a link leaving the root.
// Stops at the first row and examines at most MAX_FILE_ENTRIES; past that it reads as empty.
async function hasVisibleEntry(folder: string, root: string): Promise<boolean> {
    let dir;
    try {
        dir = await fsp.opendir(folder);
    } catch {
        return false;
    }
    let examined = 0;
    try {
        for (;;) {
            const batch = await readBatch(dir, folder);
            for (const entry of batch) {
                examined += 1;
                const path = join(folder, entry.name);
                let target = path;
                if (await isLinkAsync(entry, path)) {
                    try {
                        target = await fsp.realpath(path);
                    } catch {
                        if (examined >= MAX_FILE_ENTRIES) return false;
                        continue;
                    }
                    if (!insidePath(root, target)) {
                        if (examined >= MAX_FILE_ENTRIES) return false;
                        continue;
                    }
                }
                try {
                    if (kindOf(await fsp.stat(target)) !== undefined) return true;
                } catch {
                    // A missing or unreadable entry cannot show a row.
                }
                if (examined >= MAX_FILE_ENTRIES) return false;
            }
            if (batch.length < SCAN_BATCH) return false;
        }
    } finally {
        try {
            await dir.close();
        } catch {
            // A directory that failed mid-read may already be closed.
        }
    }
}

function parseResolvedIndex(text: string): Map<string, string> | undefined {
    const entries = new Map<string, string>();
    const lines = text.split("\n");
    if (lines[0] !== RESOLVED_INDEX_VERSION) return undefined;
    let count = 0;
    for (let index = 1; index < lines.length; index += 1) {
        const line = lines[index]!;
        if (line === "") continue;
        const space = line.indexOf(" ");
        const sessionId = space < 1 ? "" : line.slice(0, space);
        const projectId = space < 1 ? "" : line.slice(space + 1);
        if (!isSessionId(sessionId) || !isProjectId(projectId)) return undefined;
        count += 1;
        if (count > MAX_RESOLVED_ENTRIES) return undefined;
        entries.set(sessionId, projectId);
    }
    return entries;
}

function compareText(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function requireProjectId(value: string): string {
    if (!isProjectId(value)) throw new ProjectRefusal("invalid project id", 400);
    return value;
}

function requireSessionId(value: string): string {
    if (!isSessionId(value)) throw new ProjectRefusal("invalid session id", 400);
    return value;
}

function requireValueKey(key: string): void {
    if (!VALUE_KEY.test(key)) throw new ProjectRefusal(`invalid value key "${key}"`, 400);
}

function requireBy(value: string): void {
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes < 1 || bytes > MAX_BY_BYTES) {
        throw new ProjectRefusal(`set by must be 1 to ${MAX_BY_BYTES} bytes`, 400);
    }
}

function normalizeFolders(value: readonly string[] | undefined): readonly string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw new ProjectRefusal("folders must be a list of paths", 400);
    if (value.length > MAX_FOLDERS) {
        throw new ProjectRefusal(`a project holds at most ${MAX_FOLDERS} folders`, 409);
    }
    const folders: string[] = [];
    for (const entry of value) {
        const folder = normalizeNewFolder(entry);
        if (!folders.includes(folder)) folders.push(folder);
    }
    return folders;
}

function normalizeFolderPath(value: unknown): string {
    if (typeof value !== "string") throw new ProjectRefusal("folder must be a path", 400);
    const text = value.trim();
    if (!isAbsolute(text)) throw new ProjectRefusal("folder must be an absolute path", 400);
    const folder = resolve(text);
    requireFolderLength(folder);
    return folder;
}

// The stored path is the real path so a symlink and its target are one folder.
function normalizeNewFolder(value: unknown): string {
    const folder = normalizeFolderPath(value);
    const canonical = canonicalFolder(folder);
    if (canonical === undefined) {
        throw new ProjectRefusal(`folder does not exist: ${folder}`, 400);
    }
    requireFolderLength(canonical);
    let directory = false;
    try {
        directory = statSync(canonical).isDirectory();
    } catch {
        directory = false;
    }
    if (!directory) {
        throw new ProjectRefusal(`folder is not a directory: ${folder}`, 400);
    }
    return canonical;
}

function canonicalFolder(folder: string): string | undefined {
    try {
        return realpathSync(folder);
    } catch {
        return undefined;
    }
}

function requireFolderLength(folder: string): void {
    if (Buffer.byteLength(folder, "utf8") > MAX_FOLDER_BYTES) {
        throw new ProjectRefusal(`folder exceeds the ${MAX_FOLDER_BYTES}-byte limit`, 400);
    }
}

// Older records kept one folder; the next save writes the list shape.
function decodeFolders(value: unknown, legacy: unknown): readonly string[] {
    let raw: readonly unknown[];
    if (value !== undefined) {
        if (!Array.isArray(value) || value.length > MAX_FOLDERS) throw new Error("invalid project folders");
        raw = value;
    } else if (legacy !== undefined) {
        if (typeof legacy !== "string") throw new Error("invalid project folder");
        raw = [legacy];
    } else {
        raw = [];
    }
    const folders: string[] = [];
    for (const entry of raw) {
        if (typeof entry !== "string" || !isAbsolute(entry)) throw new Error("invalid project folder");
        const folder = resolve(entry);
        if (Buffer.byteLength(folder, "utf8") > MAX_FOLDER_BYTES) throw new Error("invalid project folder");
        if (!folders.includes(folder)) folders.push(folder);
    }
    return folders;
}

function normalizeTitle(value: string): string {
    const title = value.trim();
    const bytes = Buffer.byteLength(title, "utf8");
    if (bytes < 1 || bytes > MAX_TITLE_BYTES) {
        throw new ProjectRefusal(`title must be 1 to ${MAX_TITLE_BYTES} bytes`, 400);
    }
    return title;
}

function normalizeSummary(value: string): string {
    const summary = value.trim().replace(/\s+/g, " ");
    if (!summaryFits(summary)) {
        throw new ProjectRefusal(`summary must be 1 to ${MAX_SUMMARY_CHARS} characters`, 400);
    }
    return summary;
}

function summaryFits(value: string): boolean {
    const length = Array.from(value).length;
    return length >= 1 && length <= MAX_SUMMARY_CHARS;
}

function normalizeAsk(value: string): string {
    if (Buffer.byteLength(value, "utf8") > MAX_ASK_BYTES) {
        throw new ProjectRefusal(`ask exceeds the ${MAX_ASK_BYTES}-byte limit`, 413);
    }
    return value;
}

function atomicWrite(path: string, content: string | Uint8Array): void {
    const temporary = `${path}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(temporary, content, { mode: 0o600 });
    renameSync(temporary, path);
}

function hashText(text: string): string {
    return hashBytes(Buffer.from(text, "utf8"));
}

function hashBytes(bytes: Uint8Array): string {
    return createHash("sha256").update(bytes).digest("hex");
}
