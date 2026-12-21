import { taskGroups, taskPage, type TaskCollectionOptions } from "./task-query-fallback.ts";
import type {
    ArcEpicSummary,
    ArcProjectSummary,
    ArcTaskSummary,
    CursorPageOptions,
    Epic,
    EpicInput,
    EpicListOptions,
    EpicProgress,
    EpicRef,
    Page,
    PageOptions,
    Project,
    ProjectInput,
    ProjectListOptions,
    ProjectProgress,
    ProjectRef,
    QueueDirection,
    QueueListOptions,
    QueuePlacement,
    SavedFilter,
    SavedFilterInput,
    Task,
    TaskGroupPage,
    TaskInput,
    TaskListOptions,
    TaskListOrder,
    TaskUpdateOptions,
    TodoGroupBy,
    TodoInput,
    TransitionOptions,
    WriteOptions,
} from "../../../../../packages/arc/src/types.ts";
import type { ArcOperationStatus } from "../../../../../packages/arc/src/operations.ts";
import type { ArcImageData, ArcImageStored } from "../../../../../packages/arc/src/images.ts";
import type { DesktopBridge } from "../../protocol/bridge.ts";
import { mapArcProjectCard, mapArcSession, mapArcTaskRow, mapArcTodoRow } from "./arc-source-map.ts";
import { ArcSourceError, createArcSourceRequest } from "./arc-source-operations.ts";
import type { ArcProjectCreateSource, ArcTaskCreateSource } from "./create-source.ts";
import type { ArcPage, ArcPageRequest } from "./page-controller.ts";
import type { ArcGroupBy, ArcProjectCard, ArcTaskPageSource, ArcTaskRow, ArcTodoRow } from "./types.ts";

export { ArcSourceError } from "./arc-source-operations.ts";

export interface ArcTaskCountQuery {
    options: TaskCollectionOptions;
    groupBy: ArcGroupBy;
}

export interface ArcTodoCountQuery {
    options: TaskListOptions;
    groupBy: TodoGroupBy;
}

export interface ArcSource extends ArcTaskPageSource {
    readonly taskCreate: ArcTaskCreateSource;
    readonly projectCreate: ArcProjectCreateSource;
    status(): Promise<ArcOperationStatus>;
    loadTasks(request: ArcPageRequest<TaskCollectionOptions>): Promise<ArcPage<ArcTaskRow>>;
    loadTodos(request: ArcPageRequest<TaskListOptions>): Promise<ArcPage<ArcTodoRow>>;
    loadReady(request: ArcPageRequest<CursorPageOptions>): Promise<ArcPage<ArcTaskRow>>;
    loadQueue(request: ArcPageRequest<QueueListOptions>): Promise<ArcPage<ArcTaskRow>>;
    isQueued(ref: string): Promise<boolean>;
    enqueueTask(ref: string): Promise<void>;
    dequeueTask(ref: string): Promise<void>;
    moveQueuedTask(ref: string, direction: QueueDirection, project?: ProjectRef): Promise<void>;
    moveQueuedTaskTo(ref: string, target: string, placement: QueuePlacement, project?: ProjectRef): Promise<void>;
    loadProjects(request: ArcPageRequest<ProjectListOptions>): Promise<ArcPage<ArcProjectCard>>;
    countTasks(request: ArcPageRequest<ArcTaskCountQuery>): Promise<TaskGroupPage>;
    countTodos(request: ArcPageRequest<ArcTodoCountQuery>): Promise<TaskGroupPage>;
    countProjects(request: ArcPageRequest<ProjectListOptions>): Promise<TaskGroupPage>;
    createTask(input: TaskInput): Promise<Task>;
    listReady(options?: CursorPageOptions): Promise<Page<ArcTaskSummary>>;
    listDependents(ref: string, options?: PageOptions<TaskListOrder>): Promise<Page<ArcTaskSummary>>;
    listTodos(options?: TaskListOptions): Promise<Page<ArcTaskSummary>>;
    getTodo(ref: string): Promise<Task | null>;
    createTodo(input: TodoInput, options?: WriteOptions): Promise<Task>;
    updateTodo(ref: string, patch: Partial<TodoInput>, options?: TaskUpdateOptions): Promise<Task>;
    archiveTodo(ref: string): Promise<Task>;
    getProject(ref: ProjectRef): Promise<Project | null>;
    createProject(input: ProjectInput): Promise<Project>;
    updateProject(ref: ProjectRef, patch: Partial<ProjectInput>): Promise<Project>;
    archiveProject(ref: ProjectRef): Promise<Project>;
    projectProgress(refs: ProjectRef[]): Promise<ProjectProgress[]>;
    listEpics(options?: EpicListOptions, signal?: AbortSignal): Promise<Page<ArcEpicSummary>>;
    getEpic(ref: EpicRef): Promise<Epic | null>;
    createEpic(input: EpicInput): Promise<Epic>;
    updateEpic(ref: EpicRef, patch: Partial<ProjectInput>): Promise<Epic>;
    archiveEpic(ref: EpicRef): Promise<Epic>;
    unarchiveEpic(ref: EpicRef): Promise<Epic>;
    epicProgress(refs: EpicRef[], signal?: AbortSignal): Promise<EpicProgress[]>;
    createSavedFilter(input: SavedFilterInput, uniqueName?: boolean): Promise<SavedFilter>;
    getSavedFilter(id: number): Promise<SavedFilter | null>;
    updateSavedFilter(id: number, input: SavedFilterInput): Promise<SavedFilter>;
    listSavedFilters(options?: CursorPageOptions): Promise<Page<SavedFilter>>;
    deleteSavedFilter(id: number): Promise<void>;
    putImage(data: string): Promise<ArcImageStored>;
    getImage(name: string): Promise<ArcImageData | null>;
}

function checkAuthor(options: WriteOptions | undefined): void {
    if (options?.author !== undefined) {
        throw new ArcSourceError("invalid_request", "Specifying an author is not supported by this host.");
    }
}

function taskUpdateOptions(options: TaskUpdateOptions | undefined): { baseVersion?: number; expectedPriority?: number } | undefined {
    checkAuthor(options);
    const guard = {
        ...(options?.baseVersion === undefined ? {} : { baseVersion: options.baseVersion }),
        ...(options?.expectedPriority === undefined ? {} : { expectedPriority: options.expectedPriority }),
    };
    return Object.keys(guard).length === 0 ? undefined : guard;
}

function mapPage<From, To>(page: Page<From>, map: (item: From) => To): Page<To> {
    return { items: page.items.map(map), nextCursor: page.nextCursor };
}

export function createArcSource(bridge: Pick<DesktopBridge, "arc">): ArcSource {
    const request = createArcSourceRequest(bridge);
    return {
        taskCreate: {
            createTask: (input) => bridge.arc("create_task", { input }),
            listProjects: (options) => bridge.arc("list_projects", { options }),
        },
        projectCreate: { createProject: (input) => bridge.arc("create_project", { input }) },
        status: () => request("status", {}),
        putImage: (data) => request("put_image", { data }),
        getImage: (name) => request("get_image", { name }),
        loadTasks: async ({ query, cursor, limit, signal }) => {
            const page = await taskPage(options => request("list_tasks", { options }, { signal }), { ...query, cursor, limit }, signal);
            return mapPage(page, mapArcTaskRow);
        },
        loadTodos: async ({ query, cursor, limit, signal }) => {
            const page = await request("list_todos", { options: { ...query, cursor, limit } }, { signal });
            return mapPage(page, mapArcTodoRow);
        },
        loadReady: async ({ query, cursor, limit, signal }) => {
            const page = await request("list_ready", { options: { ...query, cursor, limit } }, { signal });
            return mapPage(page, mapArcTaskRow);
        },
        loadQueue: async ({ query, cursor, limit, signal }) => {
            const page = await request("list_queue", { options: { ...query, cursor, limit } }, { signal });
            return mapPage(page, mapArcTaskRow);
        },
        isQueued: (ref) => request("is_queued", { ref }),
        enqueueTask: async (ref) => { await request("enqueue_task", { ref }, { write: true }); },
        dequeueTask: async (ref) => { await request("dequeue_task", { ref }, { write: true }); },
        moveQueuedTask: async (ref, direction, project) => {
            await request("move_queue_task", { ref, direction, ...(project === undefined ? {} : { project }) }, { write: true });
        },
        moveQueuedTaskTo: async (ref, target, placement, project) => {
            await request("move_queue_task_to", { ref, target, placement, ...(project === undefined ? {} : { project }) }, { write: true });
        },
        loadProjects: async ({ query, cursor, limit, signal }) => {
            const page = await request("list_projects", { options: { ...query, cursor, limit } }, { signal });
            if (page.items.length > 200) throw new Error("The project page exceeds the limit.");
            const refs = [...new Set(page.items.map((project) => project.key))];
            const progress = refs.length === 0 ? [] : await request("project_progress", { refs }, { signal });
            const byProject = new Map(progress.map((item) => [item.project, item]));
            return mapPage(page, (project: ArcProjectSummary) => {
                const item = byProject.get(project.key);
                return mapArcProjectCard(project, item === undefined
                    ? undefined
                    : { totalTasks: item.total, doneTasks: item.done });
            });
        },
        countTasks: ({ query, cursor, limit, signal }) => {
            const options = { ...query.options, cursor, limit };
            return taskGroups((page, groupBy) => request("count_tasks", { options: page, groupBy }, { signal }),
                page => request("list_tasks", { options: page }, { signal }), options, query.groupBy, signal);
        },
        countTodos: ({ query, cursor, limit, signal }) => request("count_todos", {
            options: { ...query.options, cursor, limit }, groupBy: query.groupBy,
        }, { signal }),
        countProjects: ({ query, cursor, limit, signal }) => request("count_projects", {
            options: { ...query, cursor, limit }, groupBy: "status",
        }, { signal }),
        listTasks: (options) => request("list_tasks", { options }),
        getTask: (ref) => request("get_task", { ref }),
        createTask: (input) => request("create_task", { input }, { write: true }),
        updateTask: async (ref, patch, options) => {
            const update = taskUpdateOptions(options);
            return request("update_task", { ref, patch, ...(update === undefined ? {} : { options: update }) }, { write: true });
        },
        archiveTask: (ref) => request("archive_task", { ref }, { write: true }),
        transitionTask: async (ref, transition, options?: TransitionOptions) => {
            checkAuthor(options);
            return request("transition_task", {
                ref, transition, ...(options?.reason === undefined ? {} : { reason: options.reason }),
            }, { write: true });
        },
        addDependency: async (ref, dependency) => { await request("add_dependency", { ref, dependency }, { write: true }); },
        removeDependency: async (ref, dependency) => { await request("remove_dependency", { ref, dependency }, { write: true }); },
        listDependencies: (ref, options) => request("list_dependencies", { ref, options }),
        listDependents: (ref, options = {}) => request("list_dependents", { ref, options }),
        listReady: (options = {}) => request("list_ready", { options }),
        listTaskSessions: async (ref, options) => {
            const page = await request("list_task_sessions", { ref, options });
            return mapPage(page, mapArcSession);
        },
        listComments: (ref, options) => request("list_comments", { ref, options }),
        addComment: (ref, input) => request("add_comment", { ref, input }, { write: true }),
        listEvents: (options) => request("list_events", { options }),
        listBodyVersions: (ref, options) => request("list_body_versions", { ref, options }),
        getBodyVersion: (ref, version) => request("get_body_version", { ref, version }),
        listTodos: (options = {}) => request("list_todos", { options }),
        getTodo: (ref) => request("get_todo", { ref }),
        createTodo: async (input, options) => {
            checkAuthor(options);
            return request("create_todo", { input }, { write: true });
        },
        updateTodo: async (ref, patch, options) => {
            const update = taskUpdateOptions(options);
            if (update !== undefined) throw new ArcSourceError("invalid_request", "Conditional todo updates are not supported by this host.");
            return request("update_todo", { ref, patch }, { write: true });
        },
        archiveTodo: (ref) => request("archive_todo", { ref }, { write: true }),
        listProjects: (options) => request("list_projects", { options }),
        getProject: (ref) => request("get_project", { ref }),
        createProject: (input) => request("create_project", { input }, { write: true }),
        updateProject: (ref, patch) => request("update_project", { ref, patch }, { write: true }),
        archiveProject: (ref) => request("archive_project", { ref }, { write: true }),
        projectProgress: (refs) => request("project_progress", { refs }),
        listEpics: (options = {}, signal) => request("list_epics", { options }, { signal }),
        getEpic: (ref) => request("get_epic", { ref }),
        createEpic: (input) => request("create_epic", { input }, { write: true }),
        updateEpic: (ref, patch) => request("update_epic", { ref, patch }, { write: true }),
        archiveEpic: (ref) => request("archive_epic", { ref }, { write: true }),
        unarchiveEpic: (ref) => request("unarchive_epic", { ref }, { write: true }),
        epicProgress: (refs, signal) => request("epic_progress", { refs }, { signal }),
        createSavedFilter: async (input, uniqueName) => {
            try {
                return await request("create_saved_filter", { input, ...(uniqueName ? { uniqueName } : {}) }, { write: true });
            } catch (error) {
                if (!uniqueName || !(error instanceof ArcSourceError) || error.code !== "invalid_request" || error.message !== "Invalid request") throw error;
            }
            const name = input.name.trim().toLowerCase();
            let cursor: string | null = null;
            do {
                const page: Page<SavedFilter> = await request("list_saved_filters", { options: { cursor, limit: 100 } });
                if (page.items.some(item => item.name.toLowerCase() === name)) {
                    throw new ArcSourceError("conflict", "A saved search already uses that name.");
                }
                cursor = page.nextCursor;
            } while (cursor);
            return request("create_saved_filter", { input }, { write: true });
        },
        getSavedFilter: (id) => request("get_saved_filter", { id }),
        updateSavedFilter: (id, input) => request("update_saved_filter", { id, input }, { write: true }),
        listSavedFilters: (options = {}) => request("list_saved_filters", { options }),
        deleteSavedFilter: async (id) => { await request("delete_saved_filter", { id }, { write: true }); },
    };
}
