import { isComment, isEpic, isEpicProgress, isEvent, isHealthMark, isSavedHealth, isTaskDetail, isTaskSummary, isVersion, isVersionSummary, taskFields } from "../../packages/arc/src/value-validation.ts";
import type { HealthAnswer, HealthAssessor, HealthMark, HealthMarkInput, HealthReport, HostSavedHealth } from "../../packages/arc/src/health/report-types.ts";
import type {
    ArcEpicSummary, ArcExportResult, ArcProjectSummary, ArcTaskDetail, ArcTaskSummary, Epic, EpicInput, EpicListOptions, EpicRef, ImportResult, Page, Project, ProjectInput, ProjectListOptions, ProjectRef,
    CursorPageOptions, QueueDirection, QueueListOptions, QueuePlacement, Task, TaskDetailListOptions, TaskInput, TaskListOptions, TodoInput,
} from "../../packages/arc/src/types.ts";
import type {
    ArcOperationErrorCode, ArcOperationName, ArcOperationParams, ArcTaskUpdateOptions,
} from "../../packages/arc/src/operations.ts";
import type { ArcOperationStatus as ArcStatus } from "../../packages/arc/src/operations.ts";
import type { HostArcOperationResults } from "./arc-result-types.ts";
import type { ArcImageData, ArcImageStored } from "../../packages/arc/src/images.ts";
export type { ArcOperationStatus as ArcStatus } from "../../packages/arc/src/operations.ts";
import { HOST_CAPABILITY_ARC } from "./capabilities.ts";
import { connectHost } from "./connection.ts";
import { requestArcHostCapabilities } from "./arc-capability-probe.ts";

export type ArcHostOperationName = ArcOperationName;
// An assessment waits for a model, which may take longer than the host's default silence limit.
export const ASSESSMENT_SILENCE_MS = 11 * 60 * 1_000;
export type ArcHostOperationResults = HostArcOperationResults;
export type ArcHostErrorCode = ArcOperationErrorCode | "result_too_large";

export class ArcHostError extends Error {
    constructor(readonly code: ArcHostErrorCode, message: string) {
        super(message);
        this.name = "ArcHostError";
    }
}

export class ArcTransportError extends Error {
    constructor(message: string, cause: unknown) {
        super(message, { cause });
        this.name = "ArcTransportError";
    }
}

export class ArcProtocolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ArcProtocolError";
    }
}

export interface ArcHostClient {
    status(options?: ArcRequestOptions): Promise<ArcStatus>;
    listTasks(options?: TaskListOptions): Promise<Page<ArcTaskSummary>>;
    listReady(options?: CursorPageOptions): Promise<Page<ArcTaskSummary>>;
    listQueue(options?: QueueListOptions): Promise<Page<ArcTaskSummary>>;
    listTaskDetails(options: TaskDetailListOptions): Promise<Page<ArcTaskDetail>>;
    isQueued(ref: string): Promise<boolean>;
    enqueueTask(ref: string): Promise<void>;
    dequeueTask(ref: string): Promise<void>;
    moveQueuedTask(ref: string, direction: QueueDirection, project?: ProjectRef): Promise<void>;
    moveQueuedTaskTo(ref: string, target: string, placement: QueuePlacement, project?: ProjectRef): Promise<void>;
    getTask(ref: string): Promise<Task | null>;
    createTask(input: TaskInput): Promise<Task>;
    updateTask(ref: string, patch: Partial<TaskInput>, options?: ArcTaskUpdateOptions): Promise<Task>;
    archiveTask(ref: string): Promise<Task>;
    listTodos(options?: TaskListOptions): Promise<Page<ArcTaskSummary>>;
    getTodo(ref: string): Promise<Task | null>;
    createTodo(input: TodoInput): Promise<Task>;
    updateTodo(ref: string, patch: Partial<TodoInput>): Promise<Task>;
    archiveTodo(ref: string): Promise<Task>;
    listProjects(options?: ProjectListOptions): Promise<Page<ArcProjectSummary>>;
    getProject(ref: ProjectRef): Promise<Project | null>;
    createProject(input: ProjectInput): Promise<Project>;
    updateProject(ref: ProjectRef, patch: Partial<ProjectInput>): Promise<Project>;
    archiveProject(ref: ProjectRef): Promise<Project>;
    listEpics(options?: EpicListOptions): Promise<Page<ArcEpicSummary>>;
    getEpic(ref: EpicRef): Promise<Epic | null>;
    createEpic(input: EpicInput): Promise<Epic>;
    updateEpic(ref: EpicRef, patch: Partial<ProjectInput>): Promise<Epic>;
    archiveEpic(ref: EpicRef): Promise<Epic>;
    unarchiveEpic(ref: EpicRef): Promise<Epic>;
    resolveTaskRef(ref: string, options?: ArcRequestOptions): Promise<string | null>;
    recordSession(ref: string, sessionId: string): Promise<void>;
    listTaskSessions(ref: string, options?: ArcOperationParams["list_task_sessions"]["options"]): Promise<HostArcOperationResults["list_task_sessions"]>;
    getRecentTaskSession(ref: string): Promise<HostArcOperationResults["get_recent_task_session"]>;
    transitionTask(ref: string, transition: ArcOperationParams["transition_task"]["transition"], reason?: string): Promise<HostArcOperationResults["transition_task"]>;
    addDependency(ref: string, dependency: string): Promise<void>;
    removeDependency(ref: string, dependency: string): Promise<void>;
    listDependencies(ref: string, options?: ArcOperationParams["list_dependencies"]["options"]): Promise<HostArcOperationResults["list_dependencies"]>;
    listDependents(ref: string, options?: ArcOperationParams["list_dependents"]["options"]): Promise<HostArcOperationResults["list_dependents"]>;
    addComment(ref: string, input: ArcOperationParams["add_comment"]["input"]): Promise<HostArcOperationResults["add_comment"]>;
    listComments(ref: string, options?: ArcOperationParams["list_comments"]["options"]): Promise<HostArcOperationResults["list_comments"]>;
    listBodyVersions(ref: string, options?: ArcOperationParams["list_body_versions"]["options"]): Promise<HostArcOperationResults["list_body_versions"]>;
    getBodyVersion(ref: string, version: number): Promise<HostArcOperationResults["get_body_version"]>;
    listEvents(options?: ArcOperationParams["list_events"]["options"], requestOptions?: ArcRequestOptions): Promise<HostArcOperationResults["list_events"]>;
    getEventTail(options?: ArcRequestOptions): Promise<{ sequence: number }>;
    createSavedFilter(input: ArcOperationParams["create_saved_filter"]["input"]): Promise<HostArcOperationResults["create_saved_filter"]>;
    getSavedFilter(id: number): Promise<HostArcOperationResults["get_saved_filter"]>;
    updateSavedFilter(id: number, input: ArcOperationParams["update_saved_filter"]["input"]): Promise<HostArcOperationResults["update_saved_filter"]>;
    listSavedFilters(options?: ArcOperationParams["list_saved_filters"]["options"]): Promise<HostArcOperationResults["list_saved_filters"]>;
    deleteSavedFilter(id: number): Promise<void>;
    countTasks(options: ArcOperationParams["count_tasks"]["options"], groupBy: ArcOperationParams["count_tasks"]["groupBy"]): Promise<HostArcOperationResults["count_tasks"]>;
    countTodos(options: ArcOperationParams["count_todos"]["options"], groupBy: ArcOperationParams["count_todos"]["groupBy"]): Promise<HostArcOperationResults["count_todos"]>;
    countProjects(options: ArcOperationParams["count_projects"]["options"], groupBy: ArcOperationParams["count_projects"]["groupBy"]): Promise<HostArcOperationResults["count_projects"]>;
    projectProgress(refs: ArcOperationParams["project_progress"]["refs"]): Promise<HostArcOperationResults["project_progress"]>;
    epicProgress(refs: ArcOperationParams["epic_progress"]["refs"]): Promise<HostArcOperationResults["epic_progress"]>;
    importArc(sourcePath: string): Promise<ImportResult>;
    exportArc(destinationPath: string): Promise<ArcExportResult>;
    setPlace(place: string): Promise<void>;
    putImage(base64: string): Promise<ArcImageStored>;
    getImage(name: string): Promise<ArcImageData | null>;
    getHealth(): Promise<HostSavedHealth>;
    askHealth(evidence: string, requestOptions?: ArcRequestOptions): Promise<HealthAnswer>;
    saveHealthReport(report: HealthReport): Promise<void>;
    setHealthMark(input: HealthMarkInput): Promise<HealthMark>;
    clearHealthMark(kind: HealthMark["kind"], key: string): Promise<void>;
}

export interface ArcRequestOptions {
    readonly signal?: AbortSignal;
}

interface ArcClientOptions extends ArcRequestOptions {
    readonly responseTimeoutMs?: number;
    readonly importTimeoutMs?: number;
    readonly onStoreRecreated?: () => void;
    readonly initialCapabilities?: readonly string[] | null;
}

type Validator<T> = (value: unknown) => value is T;

export async function requestArcOperation<N extends ArcHostOperationName>(
    socketPath: string,
    name: N,
    params: ArcOperationParams[N],
    options: ArcClientOptions = {},
): Promise<ArcHostOperationResults[N]> {
    const valid = validators[name];
    if (valid === undefined) throw new ArcHostError("invalid_request", "Unsupported arc operation");
    const unsupported = "This Vera host does not support arc.";
    const capabilities = options.initialCapabilities === undefined
        ? await requestArcHostCapabilities(socketPath, options.signal)
        : options.initialCapabilities;
    if (options.signal?.aborted) throw new ArcTransportError("The host request was aborted.", options.signal.reason);
    if (capabilities === undefined) throw new ArcTransportError("The Vera host is not answering.", undefined);
    if (capabilities?.includes(HOST_CAPABILITY_ARC) !== true) {
        if (name === "status") return { state: "unavailable", reason: unsupported } as ArcHostOperationResults[N];
        throw new ArcHostError("unavailable", unsupported);
    }
    let connection: Awaited<ReturnType<typeof connectHost>> | undefined;
    const onAbort = (): void => connection?.close();
    try {
        connection = await connectHost({ socketPath, signal: options.signal, ...(name === "status" ? { maxLineBytes: 16 * 1_024 } : {}) });
        options.signal?.addEventListener("abort", onAbort, { once: true });
        if (options.signal?.aborted) onAbort();
        const requestId = crypto.randomUUID();
        const operation = `arc_${name}`;
        await connection.send({ ...params, type: operation, request_id: requestId });
        const fileOperation = name === "import" || name === "export";
        const silenceMs = name === "ask_health" ? ASSESSMENT_SILENCE_MS : fileOperation ? options.importTimeoutMs : options.responseTimeoutMs ?? 10_000;
        const received = silenceMs === undefined
            ? connection.receive()
            : connection.receiveWithin(silenceMs, "Host arc response deadline exceeded");
        const response = record(await received);
        if (response?.request_id !== requestId || response.operation !== operation) throw new ArcProtocolError("Invalid arc response identity");
        if (response.type === "arc_failed" && isFailureCode(response.code) && isReason(response.message)) {
            throw new ArcHostError(response.code, response.message);
        }
        if (response.type !== "arc_result" || !valid(response.result)
            || (Object.hasOwn(response, "storeRecreated") && response.storeRecreated !== true)) throw new ArcProtocolError("Invalid arc response");
        if (response.storeRecreated === true) options.onStoreRecreated?.();
        return response.result as ArcHostOperationResults[N];
    } catch (error) {
        if (error instanceof ArcHostError || error instanceof ArcProtocolError) throw error;
        if (error instanceof Error && error.message === "host connection received malformed JSON") {
            throw new ArcProtocolError("Invalid arc response JSON");
        }
        throw new ArcTransportError("The host connection was lost or returned an invalid response.", error);
    } finally {
        options.signal?.removeEventListener("abort", onAbort);
        connection?.close();
    }
}

export function createArcHostClient(socketPath: string, options: ArcClientOptions = {}): ArcHostClient {
    const request = <N extends ArcHostOperationName>(name: N, params: ArcOperationParams[N], requestOptions?: ArcRequestOptions): Promise<ArcHostOperationResults[N]> =>
        requestArcOperation(socketPath, name, params, { ...options, ...requestOptions });
    return {
        status: (requestOptions) => request("status", {}, requestOptions),
        listTasks: (options = {}) => request("list_tasks", { options }),
        listReady: (options = {}) => request("list_ready", { options }),
        listQueue: (options = {}) => request("list_queue", { options }),
        listTaskDetails: (options) => request("list_task_details", { options }),
        isQueued: (ref) => request("is_queued", { ref }),
        enqueueTask: async (ref) => { await request("enqueue_task", { ref }); },
        dequeueTask: async (ref) => { await request("dequeue_task", { ref }); },
        moveQueuedTask: async (ref, direction, project) => { await request("move_queue_task", { ref, direction, ...(project === undefined ? {} : { project }) }); },
        moveQueuedTaskTo: async (ref, target, placement, project) => { await request("move_queue_task_to", { ref, target, placement, ...(project === undefined ? {} : { project }) }); },
        getTask: (ref) => request("get_task", { ref }),
        createTask: (input) => request("create_task", { input }),
        updateTask: (ref, patch, options) => request("update_task", { ref, patch, ...(options === undefined ? {} : { options }) }),
        archiveTask: (ref) => request("archive_task", { ref }),
        listTodos: (options = {}) => request("list_todos", { options }),
        getTodo: (ref) => request("get_todo", { ref }),
        createTodo: (input) => request("create_todo", { input }),
        updateTodo: (ref, patch) => request("update_todo", { ref, patch }),
        archiveTodo: (ref) => request("archive_todo", { ref }),
        listProjects: (options = {}) => request("list_projects", { options }),
        getProject: (ref) => request("get_project", { ref }),
        createProject: (input) => request("create_project", { input }),
        updateProject: (ref, patch) => request("update_project", { ref, patch }),
        archiveProject: (ref) => request("archive_project", { ref }),
        listEpics: (options = {}) => request("list_epics", { options }),
        getEpic: (ref) => request("get_epic", { ref }),
        createEpic: (input) => request("create_epic", { input }),
        updateEpic: (ref, patch) => request("update_epic", { ref, patch }),
        archiveEpic: (ref) => request("archive_epic", { ref }),
        unarchiveEpic: (ref) => request("unarchive_epic", { ref }),
        resolveTaskRef: (ref, requestOptions) => request("resolve_task_ref", { ref }, requestOptions),
        recordSession: async (ref, sessionId) => { await request("record_session", { ref, session_id: sessionId }); },
        listTaskSessions: (ref, options = {}) => request("list_task_sessions", { ref, options }),
        getRecentTaskSession: (ref) => request("get_recent_task_session", { ref }),
        transitionTask: (ref, transition, reason) => request("transition_task", { ref, transition, ...(reason === undefined ? {} : { reason }) }),
        addDependency: async (ref, dependency) => { await request("add_dependency", { ref, dependency }); },
        removeDependency: async (ref, dependency) => { await request("remove_dependency", { ref, dependency }); },
        listDependencies: (ref, options = {}) => request("list_dependencies", { ref, options }),
        listDependents: (ref, options = {}) => request("list_dependents", { ref, options }),
        addComment: (ref, input) => request("add_comment", { ref, input }),
        listComments: (ref, options = {}) => request("list_comments", { ref, options }),
        listBodyVersions: (ref, options = {}) => request("list_body_versions", { ref, options }),
        getBodyVersion: (ref, version) => request("get_body_version", { ref, version }),
        listEvents: (options = {}, requestOptions) => request("list_events", { options }, requestOptions),
        getEventTail: (requestOptions) => request("get_event_tail", {}, requestOptions),
        createSavedFilter: (input) => request("create_saved_filter", { input }),
        getSavedFilter: (id) => request("get_saved_filter", { id }),
        updateSavedFilter: (id, input) => request("update_saved_filter", { id, input }),
        listSavedFilters: (options = {}) => request("list_saved_filters", { options }),
        deleteSavedFilter: async (id) => { await request("delete_saved_filter", { id }); },
        countTasks: (options, groupBy) => request("count_tasks", { options, groupBy }),
        countTodos: (options, groupBy) => request("count_todos", { options, groupBy }),
        countProjects: (options, groupBy) => request("count_projects", { options, groupBy }),
        projectProgress: (refs) => request("project_progress", { refs }),
        epicProgress: (refs) => request("epic_progress", { refs }),
        importArc: (sourcePath) => request("import", { source_path: sourcePath }),
        exportArc: (destinationPath) => request("export", { destination_path: destinationPath }),
        setPlace: async (place) => { await request("set_place", { place }); },
        putImage: (data) => request("put_image", { data }),
        getImage: (name) => request("get_image", { name }),
        getHealth: () => request("get_health", {}),
        askHealth: (evidence, requestOptions) => request("ask_health", { evidence }, requestOptions),
        saveHealthReport: async (report) => { await request("save_health_report", { report }); },
        setHealthMark: (input) => request("set_health_mark", { input }),
        clearHealthMark: async (kind, key) => { await request("clear_health_mark", { kind, key }); },
    };
}

function isHostSavedHealth(value: unknown): value is HostSavedHealth {
    const item = record(value);
    return isSavedHealth(value) && item !== undefined && (item.assessor === null || isHealthAssessor(item.assessor));
}
function isHealthAssessor(value: unknown): value is HealthAssessor {
    const item = record(value);
    return item !== undefined && isString(item.provider) && isString(item.model)
        && (item.contextWindow === null || (Number.isSafeInteger(item.contextWindow) && (item.contextWindow as number) > 0));
}
function isHealthAnswer(value: unknown): value is HealthAnswer {
    const item = record(value);
    return item !== undefined && isString(item.answer) && isString(item.provider) && isString(item.model);
}

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function isString(value: unknown): value is string { return typeof value === "string"; }
function isNull(value: unknown): value is null { return value === null; }
function nullable<T>(valid: Validator<T>): Validator<T | null> { return (value): value is T | null => value === null || valid(value); }
function isName(value: unknown): value is string { return isString(value) && /^[a-z][a-z0-9]{0,15}$/.test(value); }
function isReason(value: unknown): value is string { return isString(value) && value.trim().length > 0 && value.length <= 1_024; }
function isFailureCode(value: unknown): value is ArcHostErrorCode {
    return value === "invalid_request" || value === "not_found" || value === "conflict"
        || value === "too_large" || value === "unavailable" || value === "result_too_large";
}
function isStatus(value: unknown): value is ArcStatus {
    const item = record(value);
    if (item === undefined) return false;
    if (Object.hasOwn(item, "recreatedAt") && item.recreatedAt !== null
        && !(typeof item.recreatedAt === "string" && !Number.isNaN(Date.parse(item.recreatedAt)))) return false;
    if (Object.hasOwn(item, "recreatedThisRun") && typeof item.recreatedThisRun !== "boolean") return false;
    return item.state === "ready" ? isName(item.account) && isName(item.place)
        : item.state === "unavailable" && isReason(item.reason);
}
function isTask(value: unknown): value is Task { const item = taskFields(value); return item !== undefined && isString(item.body); }
function isProject(value: unknown): value is Project {
    const item = record(value);
    return item !== undefined && Number.isSafeInteger(item.key) && isName(item.place) && isString(item.name) && isString(item.brief)
        && ["planned", "in_progress", "completed"].includes(String(item.status))
        && nullable(isString)(item.targetDate) && isString(item.createdAt) && isString(item.updatedAt) && nullable(isString)(item.archivedAt);
}
function isProjectSummary(value: unknown): value is ArcProjectSummary {
    return isProject(value) && (record(value)?.briefTruncated === undefined || record(value)?.briefTruncated === true);
}
function isPage<T>(value: unknown, valid: Validator<T>): value is Page<T> {
    const item = record(value);
    return item !== undefined && Array.isArray(item.items) && item.items.length <= 200 && item.items.every(valid) && nullable(isString)(item.nextCursor);
}
function isImageStored(value: unknown): value is ArcImageStored {
    const item = record(value);
    return item !== undefined && isString(item.name) && isString(item.mime) && Number.isSafeInteger(item.size) && (item.size as number) > 0;
}
function isImageData(value: unknown): value is ArcImageData {
    const item = record(value);
    return item !== undefined && isString(item.name) && isString(item.mime) && isString(item.dataUrl);
}
function isTaskPage(value: unknown): value is Page<ArcTaskSummary> { return isPage(value, isTaskSummary); }
function isTaskDetailPage(value: unknown): value is Page<ArcTaskDetail> { return isPage(value, isTaskDetail); }
function isProjectPage(value: unknown): value is Page<ArcProjectSummary> { return isPage(value, isProjectSummary); }
function isImportResult(value: unknown): value is ImportResult {
    const result = record(value);
    if (result === undefined) return false;
    const names: (keyof ImportResult)[] = [
        "tasks", "todos", "projects", "dependencies", "comments", "bodyVersions", "bodyHistoryTasks", "savedFilters", "events",
    ];
    return names.every((name) => {
        const counts = record(result[name]);
        const reasons = record(counts?.skippedByReason);
        return counts !== undefined && Number.isSafeInteger(counts.imported) && Number.isSafeInteger(counts.skipped)
            && (counts.imported as number) >= 0 && (counts.skipped as number) >= 0
            && reasons !== undefined && Object.values(reasons).every((count) => Number.isSafeInteger(count) && (count as number) >= 0);
    });
}

function isArcExportResult(value: unknown): value is ArcExportResult {
    const result = record(value);
    return result !== undefined && ["projects", "tasks", "todos"].every((name) => Number.isSafeInteger(result[name]) && (result[name] as number) >= 0);
}

function isJson(value: unknown): boolean {
    if (value === null || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (Array.isArray(value)) return value.every(isJson);
    const item = record(value);
    return item !== undefined && Object.values(item).every(isJson);
}
function isSavedFilter(value: unknown): boolean {
    const item = record(value);
    const view = record(item?.view);
    return item !== undefined && Number.isSafeInteger(item.id) && isString(item.name)
        && record(item.filter) !== undefined && isJson(item.filter) && isString(item.createdAt) && isString(item.updatedAt)
        && view !== undefined && (view.layout === "list" || view.layout === "board") && nullable(isString)(view.groupBy)
        && isString(view.order) && Array.isArray(view.properties) && view.properties.every(isString);
}
function isSession(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && isString(item.sessionId) && isString(item.firstAt) && isString(item.lastAt)
        && nullable(isString)(item.title);
}
function isRecentTaskSession(value: unknown): boolean {
    if (value === null) return true;
    const item = record(value);
    return item !== undefined && (item.source === "task" || item.source === "project")
        && isString(item.sessionId) && isString(item.lastAt) && nullable(isString)(item.workspace);
}
function isGroupPage(value: unknown): boolean {
    const item = record(value);
    return item !== undefined && Array.isArray(item.groups) && item.groups.length <= 200 && item.groups.every((value: unknown) => {
        const group = record(value);
        return group !== undefined && (group.key === null || isString(group.key) || Number.isSafeInteger(group.key))
            && Number.isSafeInteger(group.count) && (group.count as number) >= 0
            && (group.label === undefined || nullable(isString)(group.label));
    }) && nullable(isString)(item.nextCursor);
}
function isProgress(value: unknown): boolean {
    return Array.isArray(value) && value.length <= 200 && value.every((entry: unknown) => {
        const item = record(entry);
        return item !== undefined && Number.isSafeInteger(item.project) && (item.project as number) > 0
            && Number.isSafeInteger(item.total) && (item.total as number) >= 0
            && Number.isSafeInteger(item.done) && (item.done as number) >= 0 && (item.done as number) <= (item.total as number);
    });
}
function pageOf(valid: (value: unknown) => boolean): Validator<unknown> {
    return (value): value is unknown => isPage(value, (entry): entry is unknown => valid(entry));
}

const validators: Record<ArcHostOperationName, (value: unknown) => boolean> = {
    list_tasks: isTaskPage,
    list_queue: isTaskPage,
    list_task_details: isTaskDetailPage,
    is_queued: (value) => typeof value === "boolean",
    enqueue_task: isNull,
    dequeue_task: isNull,
    move_queue_task: isNull,
    move_queue_task_to: isNull,
    list_ready: isTaskPage,
    get_task: nullable(isTask),
    create_task: isTask,
    update_task: isTask,
    archive_task: isTask,
    list_todos: isTaskPage,
    get_todo: nullable(isTask),
    create_todo: isTask,
    update_todo: isTask,
    archive_todo: isTask,
    list_projects: isProjectPage,
    get_project: nullable(isProject),
    create_project: isProject,
    update_project: isProject,
    archive_project: isProject,
    list_epics: pageOf(isEpic),
    get_epic: nullable(isEpic),
    create_epic: isEpic,
    update_epic: isEpic,
    archive_epic: isEpic,
    unarchive_epic: isEpic,
    epic_progress: isEpicProgress,
    resolve_task_ref: nullable(isString),
    record_session: isNull,
    list_task_sessions: pageOf(isSession),
    get_recent_task_session: isRecentTaskSession,
    transition_task: isTask,
    add_dependency: isNull,
    remove_dependency: isNull,
    list_dependencies: isTaskPage,
    list_dependents: isTaskPage,
    add_comment: isComment,
    list_comments: pageOf(isComment),
    list_body_versions: pageOf(isVersionSummary),
    get_body_version: (value): value is unknown => value === null || isVersion(value),
    list_events: pageOf(isEvent),
    get_event_tail: (value) => {
        const item = record(value);
        return item !== undefined && Number.isSafeInteger(item.sequence) && (item.sequence as number) >= 0;
    },
    create_saved_filter: isSavedFilter,
    get_saved_filter: (value): value is unknown => value === null || isSavedFilter(value),
    update_saved_filter: isSavedFilter,
    list_saved_filters: pageOf(isSavedFilter),
    delete_saved_filter: isNull,
    count_tasks: isGroupPage,
    count_todos: isGroupPage,
    count_projects: isGroupPage,
    project_progress: isProgress,
    import: isImportResult,
    export: isArcExportResult,
    status: isStatus,
    set_place: isNull,
    put_image: isImageStored,
    get_image: (value): value is unknown => value === null || isImageData(value),
    get_health: isHostSavedHealth,
    ask_health: isHealthAnswer,
    save_health_report: isNull,
    set_health_mark: isHealthMark,
    clear_health_mark: isNull,
};
