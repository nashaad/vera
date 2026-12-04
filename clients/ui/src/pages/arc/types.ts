import type {
    ArcEvent,
    ArcEpicSummary,
    ArcProjectSummary,
    ArcTaskSummary,
    BodyVersion,
    BodyVersionSummary,
    Comment,
    CommentInput,
    CommentListOptions,
    CursorPageOptions,
    EventListOptions,
    EpicListOptions,
    Page,
    PageOptions,
    ProjectListOptions,
    Task,
    TaskInput,
    TaskListOptions,
    TaskListOrder,
    TaskTransition,
    TaskUpdateOptions,
    TodoInput,
    TransitionOptions,
    WriteOptions,
} from "../../../../../packages/arc/src/types.ts";

export type ArcLayout = "list" | "board";
export type ArcGroupBy = "status" | "project" | "epic" | "place" | "priority" | "assignee" | "none";
export type ArcOrder = "priority" | "title" | "due" | "newest" | "oldest" | "updated" | "target";
export type ArcPageName = "tasks" | "projects" | "todos";
export type ArcProperty = "id" | "priority" | "project" | "epic" | "topic" | "assignee" | "sessions" | "place" | "age" | "summary" | "progress" | "target";

export interface ArcUnknown {
    readonly state: "unknown";
}

export interface ArcFailed {
    readonly state: "failed";
    readonly reason: string;
}

export interface ArcReady<T> {
    readonly state: "ready";
    readonly value: T;
}

export type ArcData<T> = ArcUnknown | ArcFailed | ArcReady<T>;

export interface ArcDisplaySettings {
    readonly layout: ArcLayout;
    readonly groupBy: ArcGroupBy;
    readonly order: ArcOrder;
    readonly properties: readonly ArcProperty[];
}

export interface ArcFilterState {
    readonly query: string;
    readonly place: string;
    readonly project: string;
    readonly status: string;
    readonly priority: string;
    readonly assignee: string;
    readonly commentKind: string;
    readonly session: string;
    readonly topic: string;
    readonly openOnly: boolean;
    readonly overdue: boolean;
    readonly stale: boolean;
    readonly hasFiles: boolean;
    readonly createdByMe: boolean;
}

export interface ArcItem {
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly place: string;
    readonly project?: string;
    readonly epic?: string;
    readonly priority?: number;
    readonly dueAt?: number;
    readonly targetAt?: number;
    readonly createdAt: number;
    readonly updatedAt: number;
}

export interface ArcSession {
    readonly id: string;
    readonly title: string;
}

export interface ArcTaskRow extends ArcItem {
    readonly sessionCount?: number;
    readonly projectKey?: number;
    readonly epicKey?: number;
    readonly shortId: string;
    readonly topic?: string;
    readonly assignee?: string;
    readonly sessions: ArcData<readonly ArcSession[]>;
    readonly commentKinds: ArcData<readonly string[]>;
    readonly stale: ArcData<boolean>;
    readonly hasFiles: ArcData<boolean>;
    readonly createdByMe: ArcData<boolean>;
}

export interface ArcDependency {
    readonly id: string;
    readonly shortId: string;
    readonly title: string;
    readonly status: string;
}

export interface ArcTaskPageData {
    readonly task: ArcTaskRow;
    readonly body: string;
    readonly bodyVersion?: number;
    readonly dependencies: ArcData<readonly ArcDependency[]>;
    readonly activity: ArcData<readonly string[]>;
}

export interface ArcTaskPageSource {
    getTask(ref: string): Promise<Task | null>;
    updateTask(ref: string, patch: Partial<TaskInput>, options: TaskUpdateOptions): Promise<Task>;
    archiveTask(ref: string): Promise<Task>;
    transitionTask(ref: string, transition: TaskTransition, options?: TransitionOptions): Promise<Task>;
    listDependencies(ref: string, options: PageOptions<TaskListOrder>): Promise<Page<ArcTaskSummary>>;
    addDependency(ref: string, dependencyRef: string): Promise<void>;
    removeDependency(ref: string, dependencyRef: string): Promise<void>;
    listTasks(options: TaskListOptions): Promise<Page<ArcTaskSummary>>;
    listTaskSessions(ref: string, options: CursorPageOptions): Promise<Page<ArcSession>>;
    listProjects(options: ProjectListOptions): Promise<Page<ArcProjectSummary>>;
    listEpics?(options?: EpicListOptions, signal?: AbortSignal): Promise<Page<ArcEpicSummary>>;
    listComments(ref: string, options: CommentListOptions): Promise<Page<Comment>>;
    addComment(ref: string, input: CommentInput): Promise<Comment>;
    listEvents(options: EventListOptions): Promise<Page<ArcEvent>>;
    listBodyVersions(ref: string, options: CursorPageOptions): Promise<Page<BodyVersionSummary>>;
    getBodyVersion(ref: string, version: number): Promise<BodyVersion | null>;
}

export interface ArcTodosPageSource {
    createTodo(input: TodoInput, options?: WriteOptions): Promise<Task>;
    listTodos(options?: TaskListOptions): Promise<Page<ArcTaskSummary>>;
    updateTodo(ref: string, patch: Partial<TodoInput>, options?: TaskUpdateOptions): Promise<Task>;
}

export interface ArcProgress {
    readonly doneTasks: number;
    readonly totalTasks: number;
}

export interface ArcProjectCard extends ArcItem {
    readonly summary: string;
    readonly progress: ArcData<ArcProgress>;
}

export interface ArcTodoRow extends ArcItem {
    readonly done: boolean;
}
