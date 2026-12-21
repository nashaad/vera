import { ArcStoreError } from "./errors.ts";
import { arcUnavailableError } from "./sqlite-errors.ts";
import type { ArcStoreErrorCode } from "./errors.ts";
import { arcOperationNames } from "./operation-names.ts";
import type { HealthAnswer, HealthMark, HealthMarkInput, HealthReport, SavedHealth } from "./health/report-types.ts";
import { parseParams } from "./operation-validation.ts";
import { contextOf } from "./internal.ts";
import { decodeArcImageBase64, getArcImage, putArcImage } from "./images.ts";
import type { ArcImageData, ArcImageStored } from "./images.ts";
import { recordArcImageUpload } from "./image-refs.ts";
export { arcListOptionTypes } from "./operation-validation.ts";
export type { ArcListOptionType } from "./operation-validation.ts";
import type {
    ArcExportResult, ArcProjectSummary, ArcStore, ArcTaskDetail, ArcTaskSummary, TaskDetailListOptions, ImportResult, Page, Project, ProjectInput, ProjectListOptions, ProjectRef,
    ArcEpicSummary, ArcEvent, BodyVersion, BodyVersionSummary, Comment, CommentInput, CommentListOptions, CursorPageOptions,
    Epic, EpicInput, EpicListOptions, EpicProgress, EpicRef,
    EventListOptions, PageOptions, ProjectGroupBy, ProjectProgress, SavedFilter, SavedFilterInput, Task, TaskGroupBy, TaskGroupPage,
    QueueDirection, QueueListOptions, QueuePlacement, RecentTaskSession, TaskInput, TaskListOptions, TaskListOrder, TaskSession, TaskTransition, TodoGroupBy, TodoInput,
} from "./types.ts";

export type ArcOperationErrorCode = ArcStoreErrorCode | "unavailable";
export interface ArcOperationError {
    code: ArcOperationErrorCode;
    message: string;
}
export class ArcOperationException extends Error {
    constructor(public readonly code: ArcOperationErrorCode, message: string) {
        super(message);
        this.name = "ArcOperationException";
    }
}
export interface ArcOperationIdentity {
    account: string;
    place: string;
}
export interface ArcOperationPorts {
    store(): ArcStore | null;
    identity(): ArcOperationIdentity;
    setPlace?(place: string): ArcOperationIdentity;
    importSource?(sourcePath: string): ImportResult;
    imageDirectory?: string;
}
export type { ArcProjectSummary, ArcTaskSummary } from "./types.ts";
export interface ArcRecreationStatus {
    readonly recreatedAt?: string | null;
    readonly recreatedThisRun?: boolean;
}
export type ArcOperationStatus = (({ state: "ready" } & ArcOperationIdentity) | { state: "unavailable"; reason: string }) & ArcRecreationStatus;
export interface ArcTaskUpdateOptions {
    baseVersion?: number;
    expectedPriority?: number;
}
export interface ArcOperationParams {
    list_tasks: { options?: TaskListOptions };
    list_queue: { options?: QueueListOptions };
    list_task_details: { options?: TaskDetailListOptions };
    is_queued: { ref: string };
    enqueue_task: { ref: string };
    dequeue_task: { ref: string };
    move_queue_task: { ref: string; direction: QueueDirection; project?: ProjectRef };
    move_queue_task_to: { ref: string; target: string; placement: QueuePlacement; project?: ProjectRef };
    get_task: { ref: string };
    create_task: { input: TaskInput };
    update_task: { ref: string; patch: Partial<TaskInput>; options?: ArcTaskUpdateOptions };
    archive_task: { ref: string };
    list_todos: { options?: TaskListOptions };
    get_todo: { ref: string };
    create_todo: { input: TodoInput };
    update_todo: { ref: string; patch: Partial<TodoInput> };
    archive_todo: { ref: string };
    list_projects: { options?: ProjectListOptions };
    list_ready: { options?: CursorPageOptions };
    get_project: { ref: ProjectRef };
    create_project: { input: ProjectInput };
    update_project: { ref: ProjectRef; patch: Partial<ProjectInput> };
    archive_project: { ref: ProjectRef };
    list_epics: { options?: EpicListOptions };
    get_epic: { ref: EpicRef };
    create_epic: { input: EpicInput };
    update_epic: { ref: EpicRef; patch: Partial<ProjectInput> };
    archive_epic: { ref: EpicRef };
    unarchive_epic: { ref: EpicRef };
    epic_progress: { refs: EpicRef[] };
    resolve_task_ref: { ref: string };
    record_session: { ref: string; session_id: string };
    list_task_sessions: { ref: string; options?: CursorPageOptions };
    get_recent_task_session: { ref: string };
    transition_task: { ref: string; transition: TaskTransition; reason?: string };
    add_dependency: { ref: string; dependency: string };
    remove_dependency: { ref: string; dependency: string };
    list_dependencies: { ref: string; options?: PageOptions<TaskListOrder> };
    list_dependents: { ref: string; options?: PageOptions<TaskListOrder> };
    add_comment: { ref: string; input: CommentInput };
    list_comments: { ref: string; options?: CommentListOptions };
    list_body_versions: { ref: string; options?: CursorPageOptions };
    get_body_version: { ref: string; version: number };
    list_events: { options?: EventListOptions };
    get_event_tail: Record<string, never>;
    create_saved_filter: { input: SavedFilterInput };
    get_saved_filter: { id: number };
    update_saved_filter: { id: number; input: SavedFilterInput };
    list_saved_filters: { options?: CursorPageOptions };
    delete_saved_filter: { id: number };
    count_tasks: { options: TaskListOptions; groupBy: TaskGroupBy };
    count_todos: { options: TaskListOptions; groupBy: TodoGroupBy };
    count_projects: { options: ProjectListOptions; groupBy: ProjectGroupBy };
    project_progress: { refs: ProjectRef[] };
    import: { source_path: string };
    export: { destination_path: string };
    status: Record<string, never>;
    set_place: { place: string };
    put_image: { data: string };
    get_health: Record<string, never>;
    save_health_report: { report: HealthReport };
    set_health_mark: { input: HealthMarkInput };
    clear_health_mark: { kind: HealthMark["kind"]; key: string };
    ask_health: { evidence: string };
    get_image: { name: string };
}
export interface ArcOperationResults {
    list_tasks: Page<ArcTaskSummary>;
    list_queue: Page<ArcTaskSummary>;
    list_task_details: Page<ArcTaskDetail>;
    is_queued: boolean;
    enqueue_task: null;
    dequeue_task: null;
    move_queue_task: null;
    move_queue_task_to: null;
    get_task: Task | null;
    create_task: Task;
    update_task: Task;
    archive_task: Task;
    list_todos: Page<ArcTaskSummary>;
    get_todo: Task | null;
    create_todo: Task;
    update_todo: Task;
    archive_todo: Task;
    list_projects: Page<ArcProjectSummary>;
    list_ready: Page<ArcTaskSummary>;
    get_project: Project | null;
    create_project: Project;
    update_project: Project;
    archive_project: Project;
    list_epics: Page<ArcEpicSummary>;
    get_epic: Epic | null;
    create_epic: Epic;
    update_epic: Epic;
    archive_epic: Epic;
    unarchive_epic: Epic;
    epic_progress: EpicProgress[];
    resolve_task_ref: string | null;
    record_session: null;
    list_task_sessions: Page<TaskSession>;
    get_recent_task_session: RecentTaskSession | null;
    transition_task: Task;
    add_dependency: null;
    remove_dependency: null;
    list_dependencies: Page<ArcTaskSummary>;
    list_dependents: Page<ArcTaskSummary>;
    add_comment: Comment;
    list_comments: Page<Comment>;
    list_body_versions: Page<BodyVersionSummary>;
    get_body_version: BodyVersion | null;
    list_events: Page<ArcEvent>;
    get_event_tail: { sequence: number };
    create_saved_filter: SavedFilter;
    get_saved_filter: SavedFilter | null;
    update_saved_filter: SavedFilter;
    list_saved_filters: Page<SavedFilter>;
    delete_saved_filter: null;
    count_tasks: TaskGroupPage;
    count_todos: TaskGroupPage;
    count_projects: TaskGroupPage;
    project_progress: ProjectProgress[];
    import: ImportResult;
    export: ArcExportResult;
    status: ArcOperationStatus;
    set_place: null;
    put_image: ArcImageStored;
    get_health: SavedHealth;
    save_health_report: null;
    set_health_mark: HealthMark;
    clear_health_mark: null;
    ask_health: HealthAnswer;
    get_image: ArcImageData | null;
}
export type ArcOperationName = typeof arcOperationNames[number];
export type ArcOperationResult<N extends ArcOperationName> = ArcOperationResults[N] | ArcOperationError;

function invalid(message = "Invalid request"): never {
    throw new ArcOperationException("invalid_request", message);
}

function errorResult(error: unknown, importing: boolean): ArcOperationError {
    if (error instanceof ArcOperationException) {
        return { code: error.code, message: error.message };
    }
    if (error instanceof ArcStoreError) {
        return { code: error.code, message: error.code === "not_found" && !importing ? "Record not found. Check the ID or alias, or list records and retry." : error.message };
    }
    if (!importing && error instanceof Error && "code" in error && error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return { code: "conflict", message: "Record already exists" };
    }
    return arcUnavailableError(error);
}

export function runArcOperation<N extends ArcOperationName>(ports: ArcOperationPorts, name: N, params: ArcOperationParams[N]): ArcOperationResult<N>;
export function runArcOperation(ports: ArcOperationPorts, name: string, params: unknown): ArcOperationResults[ArcOperationName] | ArcOperationError;
export function runArcOperation(ports: ArcOperationPorts, name: string, params: unknown): ArcOperationResults[ArcOperationName] | ArcOperationError {
    let importing = false;
    try {
        if (!(arcOperationNames as readonly string[]).includes(name)) return invalid("Unknown operation");
        const p = parseParams(name as ArcOperationName, params);
        if (name === "status") {
            return ports.store() ? { state: "ready", ...ports.identity() } : { state: "unavailable", reason: "Arc store is unavailable" };
        }
        if (name === "ask_health") throw new ArcOperationException("unavailable", "An assessment needs the running host.");
        if (name === "set_place" && !ports.setPlace) return invalid("set_place is not supported here");
        if (name === "import" && !ports.importSource) return invalid("import is not supported here");
        const store = ports.store();
        if (!store) throw new ArcOperationException("unavailable", "Arc store is unavailable");
        const r = p.ref as string;
        const pr = p.ref as ProjectRef;
        switch (name) {
            case "list_tasks":
                return store.listTasks((p.options ?? {}) as TaskListOptions);
            case "list_queue":
                return store.listQueue((p.options ?? {}) as QueueListOptions);
            case "list_task_details":
                return store.listTaskDetails((p.options ?? {}) as TaskDetailListOptions);
            case "is_queued":
                return store.isQueued(r);
            case "enqueue_task":
                store.enqueueTask(r);
                return null;
            case "dequeue_task":
                store.dequeueTask(r);
                return null;
            case "move_queue_task":
                store.moveQueuedTask(r, p.direction as QueueDirection, p.project as ProjectRef | undefined);
                return null;
            case "move_queue_task_to":
                store.moveQueuedTaskTo(r, p.target as string, p.placement as QueuePlacement, p.project as ProjectRef | undefined);
                return null;
            case "list_todos":
                return store.listTodos((p.options ?? {}) as TaskListOptions);
            case "list_projects":
                return store.listProjects((p.options ?? {}) as ProjectListOptions);
            case "list_epics":
                return store.listEpics((p.options ?? {}) as EpicListOptions);
            case "list_ready":
                return store.listReady((p.options ?? {}) as CursorPageOptions);
            case "get_task":
                return store.getTask(r);
            case "get_todo":
                return store.getTodo(r);
            case "get_project":
                return store.getProject(pr);
            case "get_epic":
                return store.getEpic(pr);
            case "create_task":
                return store.createTask(p.input as TaskInput);
            case "create_todo":
                return store.createTodo(p.input as TodoInput);
            case "create_project":
                return store.createProject(p.input as ProjectInput);
            case "create_epic":
                return store.createEpic(p.input as EpicInput);
            case "update_task":
                return store.updateTask(r, p.patch as Partial<TaskInput>, p.options as ArcTaskUpdateOptions | undefined);
            case "update_todo":
                return store.updateTodo(r, p.patch as Partial<TodoInput>);
            case "update_project":
                return store.updateProject(pr, p.patch as Partial<ProjectInput>);
            case "update_epic":
                return store.updateEpic(pr, p.patch as Partial<ProjectInput>);
            case "archive_task":
                return store.archiveTask(r);
            case "archive_todo":
                return store.archiveTodo(r);
            case "archive_project":
                return store.archiveProject(pr);
            case "archive_epic":
                return store.archiveEpic(pr);
            case "unarchive_epic":
                return store.unarchiveEpic(pr);
            case "resolve_task_ref":
                return store.resolveTaskRef(r);
            case "record_session":
                store.recordSession(r, p.session_id as string);
                return null;
            case "list_task_sessions":
                return store.listTaskSessions(r, p.options as CursorPageOptions | undefined);
            case "get_recent_task_session":
                return store.getRecentTaskSession(r);
            case "transition_task":
                return store.transitionTask(r, p.transition as TaskTransition, p.reason === undefined ? undefined : { reason: p.reason as string });
            case "add_dependency":
                store.addDependency(r, p.dependency as string);
                return null;
            case "remove_dependency":
                store.removeDependency(r, p.dependency as string);
                return null;
            case "list_dependencies":
                return store.listDependencies(r, p.options as PageOptions<TaskListOrder> | undefined);
            case "list_dependents":
                return store.listDependents(r, p.options as PageOptions<TaskListOrder> | undefined);
            case "add_comment":
                return store.addComment(r, p.input as CommentInput);
            case "list_comments":
                return store.listComments(r, p.options as CommentListOptions | undefined);
            case "list_body_versions":
                return store.listBodyVersions(r, p.options as CursorPageOptions | undefined);
            case "get_body_version":
                return store.getBodyVersion(r, p.version as number);
            case "list_events":
                return store.listEvents(p.options as EventListOptions | undefined);
            case "get_event_tail":
                return store.getEventTail();
            case "create_saved_filter":
                return store.createSavedFilter(p.input as SavedFilterInput);
            case "get_saved_filter":
                return store.getSavedFilter(p.id as number);
            case "update_saved_filter":
                return store.updateSavedFilter(p.id as number, p.input as SavedFilterInput);
            case "list_saved_filters":
                return store.listSavedFilters(p.options as CursorPageOptions | undefined);
            case "delete_saved_filter":
                store.deleteSavedFilter(p.id as number);
                return null;
            case "count_tasks":
                return store.countTasks(p.options as TaskListOptions, p.groupBy as TaskGroupBy);
            case "count_todos":
                return store.countTodos(p.options as TaskListOptions, p.groupBy as TodoGroupBy);
            case "count_projects":
                return store.countProjects(p.options as ProjectListOptions, p.groupBy as ProjectGroupBy);
            case "project_progress": {
                const progress = store.projectProgress(p.refs as ProjectRef[]);
                if (new Set(progress.map(item => item.project)).size !== progress.length) invalid("Duplicate project reference");
                return progress;
            }
            case "epic_progress": {
                const progress = store.epicProgress(p.refs as EpicRef[]);
                if (new Set(progress.map(item => item.epic)).size !== progress.length) invalid("Duplicate epic reference");
                return progress;
            }
            case "get_health":
                return store.getHealth();
            case "save_health_report":
                store.saveHealthReport(p.report as HealthReport);
                return null;
            case "set_health_mark":
                return store.setHealthMark(p.input as HealthMarkInput);
            case "clear_health_mark":
                store.clearHealthMark(p.kind as HealthMark["kind"], p.key as string);
                return null;
            case "put_image":
                return storeImage(ports, decodeArcImageBase64(p.data as string));
            case "get_image":
                return getArcImage(requireImageDirectory(ports), p.name as string);
            case "set_place":
                ports.setPlace!(p.place as string);
                return null;
            case "export":
                return store.exportArc(p.destination_path as string);
            case "import":
                importing = true;
                return ports.importSource!(p.source_path as string);
            default:
                return invalid("Unknown operation");
        }
    } catch (error) {
        try {
            return errorResult(error, importing);
        } catch {
            return { code: "unavailable", message: "Arc operation failed" };
        }
    }
}

function requireImageDirectory(ports: ArcOperationPorts): string {
    if (ports.imageDirectory === undefined) throw new ArcOperationException("unavailable", "Arc image storage is unavailable");
    return ports.imageDirectory;
}

function storeImage(ports: ArcOperationPorts, bytes: Uint8Array): ArcImageStored {
    const directory = requireImageDirectory(ports);
    const stored = putArcImage(directory, bytes);
    const store = ports.store();
    if (store !== null) recordArcImageUpload(contextOf(store).db, directory, stored.name, new Date().toISOString());
    return stored;
}
