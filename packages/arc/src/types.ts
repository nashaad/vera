import type { HealthMark, HealthMarkInput, HealthReport, SavedHealth } from "./health/report-types.ts";
import type { ArcIdempotencyOptions, ArcIdempotentOperationResult } from "./idempotent-operation.ts";

export type TaskKind = "task" | "todo";
export type TaskStatus = "draft" | "needs_breakdown" | "ready" | "in_progress" | "blocked" | "review" | "done" | "failed";
export type TodoStatus = "ready" | "done";
export type ProjectStatus = "planned" | "in_progress" | "completed";
export type ProjectRef = string | number;
export type EpicRef = string | number;
export type ListOrder = "recently_updated" | "newest" | "oldest";
export type TaskListOrder = ListOrder | "priority" | "due";
export type ProjectListOrder = ListOrder | "target_date";

export interface Task {
    id: string;
    shortId: string;
    place: string;
    number: number;
    kind: TaskKind;
    title: string;
    body: string;
    bodyVersion: number;
    status: TaskStatus;
    priority: number;
    topic: string;
    project: number | null;
    projectName: string | null;
    epic: number | null;
    epicName: string | null;
    parent: string | null;
    assignee: string | null;
    dueAt: string | null;
    createdAt: string;
    updatedAt: string;
    createdSession: string | null;
    archivedAt: string | null;
}

export type ArcTaskSummary = Omit<Task, "body">;

export interface TaskPrerequisite {
    id: string;
    status: TaskStatus;
    archived: boolean;
}

export interface ArcTaskDetail extends ArcTaskSummary {
    body: string;
    statusChangedAt: string;
    queuePosition: number | null;
    waitsOn: TaskPrerequisite[];
}

export type TaskDetailState = "open" | "finished";

export interface TaskDetailListOptions extends CursorPageOptions {
    state: TaskDetailState;
    since?: string;
}

export interface Project {
    key: number;
    place: string;
    name: string;
    brief: string;
    status: ProjectStatus;
    targetDate: string | null;
    createdAt: string;
    updatedAt: string;
    archivedAt: string | null;
}

export interface ArcProjectSummary extends Project {
    briefTruncated?: true;
}

export interface Epic extends Project {
    project: number;
    projectName: string;
}

export interface ArcEpicSummary extends Epic {
    briefTruncated?: true;
}

export interface EpicInput extends ProjectInput {
    project: ProjectRef;
}

export interface EpicListOptions extends ProjectListOptions {
    project?: ProjectRef;
}

export interface EpicProgress {
    epic: number;
    total: number;
    done: number;
    open: number;
    blocked: number;
    percentDone: number;
}

export interface TaskInput {
    title: string;
    body?: string;
    status?: TaskStatus;
    priority?: number;
    topic?: string;
    project?: ProjectRef | null;
    epic?: EpicRef | null;
    parent?: string | null;
    assignee?: string | null;
    dueAt?: string | null;
    createdSession?: string | null;
}

export interface TodoInput {
    title: string;
    body?: string;
    status?: TodoStatus;
    priority?: number;
    topic?: string;
    assignee?: string | null;
    dueAt?: string | null;
    createdSession?: string | null;
}

export type AuthorKind = "user" | "session" | "import";

export interface UserAuthor {
    kind: "user";
}

export interface SessionAuthor {
    kind: "session";
    sessionId: string;
}

export interface ImportAuthor {
    kind: "import";
}

export type AuthorInput = UserAuthor | SessionAuthor | ImportAuthor;

export interface Author {
    kind: AuthorKind;
    sessionId: string | null;
}

export interface WriteOptions {
    author?: AuthorInput;
}

export interface TaskUpdateOptions extends WriteOptions {
    baseVersion?: number;
    expectedPriority?: number;
}

export type TaskTransition = "publish" | "breakdown" | "start" | "review" | "done" | "fail" | "release" | "block" | "unblock";

export interface TransitionOptions extends WriteOptions {
    reason?: string;
}

export interface ProjectInput {
    name: string;
    brief?: string;
    status?: ProjectStatus;
    targetDate?: string | null;
}

export interface PageOptions<Order extends TaskListOrder | ProjectListOrder = ListOrder> {
    limit?: number;
    cursor?: string | null;
    includeArchived?: boolean;
    order?: Order;
}

export interface CursorPageOptions {
    limit?: number;
    cursor?: string | null;
}

export interface QueueListOptions extends CursorPageOptions {
    project?: ProjectRef;
}

export type QueueDirection = "up" | "down";
export type QueuePlacement = "before" | "after";

export interface RecentTaskSession {
    source: "task" | "project";
    sessionId: string;
    lastAt: string;
}

export interface TaskSession {
    sessionId: string;
    firstAt: string;
    lastAt: string;
}

export type CommentEntryKind = "block" | "comment" | "unblock" | "close" | "edit";
export type CommentKind = "" | "decided" | "accepted" | "sent_back" | "finding" | "status";
export type NewCommentEntryKind = "comment" | "close";

export interface CommentInput {
    body: string;
    kind?: NewCommentEntryKind;
    commentKind?: CommentKind;
}

export interface Comment {
    id: number;
    taskId: string;
    kind: CommentEntryKind;
    commentKind: CommentKind;
    body: string;
    createdAt: string;
    author: Author;
}

export interface CommentListOptions extends CursorPageOptions {
    kind?: CommentEntryKind;
    commentKind?: CommentKind;
}

export interface BodyVersionSummary {
    version: number;
    createdAt: string;
    author: Author | null;
}

export interface BodyVersion extends BodyVersionSummary {
    body: string;
}

export type EventKind = "create" | "edit" | "status" | "dep_add" | "dep_drop" | "comment" | "close" | "archive"
    | "publish" | "breakdown" | "start" | "review" | "done" | "fail" | "release" | "block" | "unblock";

export interface EventPayload {
    taskId: string;
    title: string;
    excerpt?: string;
}

export interface ArcEvent {
    seq: number;
    kind: EventKind;
    taskId: string;
    topic: string;
    payload: EventPayload;
    createdAt: string;
    author: Author;
}

export interface EventListOptions extends CursorPageOptions {
    afterSequence?: number;
    task?: string;
    topic?: string;
    kinds?: EventKind[];
}

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

export interface JsonObject {
    [key: string]: JsonValue;
}

export interface SavedFilterView {
    layout: "list" | "board";
    groupBy: string | null;
    order: string;
    properties: string[];
}

export interface SavedFilterInput {
    name: string;
    filter: JsonObject;
    view: SavedFilterView;
}

export interface SavedFilter extends SavedFilterInput {
    id: number;
    createdAt: string;
    updatedAt: string;
}

export interface TaskListOptions extends PageOptions<TaskListOrder> {
    project?: ProjectRef | null;
    epic?: EpicRef | null;
    status?: TaskStatus;
    kind?: TaskKind;
    parent?: string | null;
    q?: string;
    topic?: string;
    assignee?: string | null;
    commentKind?: CommentKind;
    // An exact priority. 0 selects the tasks that have none.
    priority?: number;
    maxPriority?: number;
    // The machine a task is stored on. A store lists only its own, so any other name matches nothing.
    place?: string;
    staleAfterMs?: number;
    overdue?: boolean;
    createdByMe?: boolean;
    openOnly?: boolean;
    session?: string;
}

export type TaskGroupBy = "status" | "project" | "epic" | "place" | "priority";
export type TodoGroupBy = "status" | "place";
export type ProjectGroupBy = "status";

export interface TaskGroupCount {
    key: string | number | null;
    count: number;
    label?: string | null;
}

export interface TaskGroupPage {
    groups: TaskGroupCount[];
    nextCursor: string | null;
}

export interface ProjectProgress {
    project: number;
    total: number;
    done: number;
}

export interface ProjectListOptions extends PageOptions<ProjectListOrder> {
    status?: ProjectStatus;
}

export interface Page<T> {
    items: T[];
    nextCursor: string | null;
}

export interface ArcStore {
    readonly incarnation: string;
    close(): void;
    runIdempotentWrite(name: string, params: unknown, options: ArcIdempotencyOptions): ArcIdempotentOperationResult;
    setPlace(place: string): void;
    resolveTaskRef(ref: string): string | null;
    recordSession(ref: string, sessionId: string): void;
    listTaskSessions(ref: string, options?: CursorPageOptions): Page<TaskSession>;
    getRecentTaskSession(ref: string): RecentTaskSession | null;
    createTask(input: TaskInput, options?: WriteOptions): Task;
    getTask(ref: string): Task | null;
    updateTask(ref: string, patch: Partial<TaskInput>, options?: TaskUpdateOptions): Task;
    archiveTask(ref: string, options?: WriteOptions): Task;
    listTasks(options?: TaskListOptions): Page<ArcTaskSummary>;
    listQueue(options?: QueueListOptions): Page<ArcTaskSummary>;
    listTaskDetails(options: TaskDetailListOptions): Page<ArcTaskDetail>;
    isQueued(ref: string): boolean;
    enqueueTask(ref: string): void;
    dequeueTask(ref: string): void;
    moveQueuedTask(ref: string, direction: QueueDirection, project?: ProjectRef): void;
    moveQueuedTaskTo(ref: string, target: string, placement: QueuePlacement, project?: ProjectRef): void;
    countTasks(options: TaskListOptions, groupBy: TaskGroupBy): TaskGroupPage;
    transitionTask(ref: string, transition: TaskTransition, options?: TransitionOptions): Task;
    listReady(options?: CursorPageOptions): Page<ArcTaskSummary>;
    addDependency(ref: string, dependencyRef: string, options?: WriteOptions): void;
    removeDependency(ref: string, dependencyRef: string, options?: WriteOptions): void;
    listDependencies(ref: string, options?: PageOptions<TaskListOrder>): Page<ArcTaskSummary>;
    listDependents(ref: string, options?: PageOptions<TaskListOrder>): Page<ArcTaskSummary>;
    addComment(ref: string, input: CommentInput, options?: WriteOptions): Comment;
    listComments(ref: string, options?: CommentListOptions): Page<Comment>;
    listBodyVersions(ref: string, options?: CursorPageOptions): Page<BodyVersionSummary>;
    getBodyVersion(ref: string, version: number): BodyVersion | null;
    listEvents(options?: EventListOptions): Page<ArcEvent>;
    getEventTail(): { sequence: number };
    createSavedFilter(input: SavedFilterInput): SavedFilter;
    getSavedFilter(id: number): SavedFilter | null;
    updateSavedFilter(id: number, input: SavedFilterInput): SavedFilter;
    listSavedFilters(options?: CursorPageOptions): Page<SavedFilter>;
    deleteSavedFilter(id: number): void;
    getHealth(): SavedHealth;
    saveHealthReport(report: HealthReport): void;
    setHealthMark(input: HealthMarkInput): HealthMark;
    clearHealthMark(kind: HealthMark["kind"], key: string): void;
    createTodo(input: TodoInput, options?: WriteOptions): Task;
    getTodo(ref: string): Task | null;
    updateTodo(ref: string, patch: Partial<TodoInput>, options?: TaskUpdateOptions): Task;
    archiveTodo(ref: string, options?: WriteOptions): Task;
    listTodos(options?: TaskListOptions): Page<ArcTaskSummary>;
    countTodos(options: TaskListOptions, groupBy: TodoGroupBy): TaskGroupPage;
    createProject(input: ProjectInput): Project;
    getProject(ref: ProjectRef): Project | null;
    updateProject(ref: ProjectRef, patch: Partial<ProjectInput>): Project;
    archiveProject(ref: ProjectRef): Project;
    listProjects(options?: ProjectListOptions): Page<ArcProjectSummary>;
    countProjects(options: ProjectListOptions, groupBy: ProjectGroupBy): TaskGroupPage;
    projectProgress(refs: ProjectRef[]): ProjectProgress[];
    createEpic(input: EpicInput): Epic;
    getEpic(ref: EpicRef): Epic | null;
    updateEpic(ref: EpicRef, patch: Partial<ProjectInput>): Epic;
    archiveEpic(ref: EpicRef): Epic;
    unarchiveEpic(ref: EpicRef): Epic;
    listEpics(options?: EpicListOptions): Page<ArcEpicSummary>;
    epicProgress(refs: EpicRef[]): EpicProgress[];
    exportArc(destinationPath: string): ArcExportResult;
    identity(): { account: string; place: string };
}

export interface ImportCount {
    imported: number;
    skipped: number;
    skippedByReason: Record<string, number>;
}

export interface ArcExportResult {
    projects: number;
    tasks: number;
    todos: number;
}

export interface ImportResult {
    projects: ImportCount;
    tasks: ImportCount;
    todos: ImportCount;
    dependencies: ImportCount;
    comments: ImportCount;
    bodyVersions: ImportCount;
    bodyHistoryTasks: ImportCount;
    savedFilters: ImportCount;
    events: ImportCount;
}
