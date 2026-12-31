import { ArcStoreError } from "./errors.ts";
import { eventKinds } from "./events.ts";
import { checkFieldCap, checkFilterTextCaps } from "./field-caps.ts";
import { validateSavedFilter } from "./operation-saved-filter.ts";
import type { ArcOperationName } from "./operations.ts";
import type {
    CommentListOptions, CursorPageOptions, EpicListOptions, EventListOptions, PageOptions,
    ProjectListOptions, TaskListOptions, TaskListOrder,
} from "./types.ts";

export type ArcListOptionType = "string" | "nullableString" | "nullableRef" | "number" | "boolean" | "stringArray";
type Rule = ArcListOptionType | "ref";
type ListOptionTypeFor<T> = [NonNullable<T>] extends [readonly string[]] ? "stringArray"
    : [NonNullable<T>] extends [boolean] ? "boolean"
        : [NonNullable<T>] extends [number] ? "number"
            : [NonNullable<T>] extends [string] ? (null extends T ? "nullableString" : "string")
                : [NonNullable<T>] extends [string | number] ? "nullableRef"
                    : never;
type ListOptionTypes<T> = { readonly [K in keyof T]-?: ListOptionTypeFor<T[K]> };

function strictArray(value: unknown): value is unknown[] {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 200) return false;
    for (const key of Reflect.ownKeys(value)) {
        if (key === "length") continue;
        if (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return false;
    }
    return true;
}

function stringArray(value: unknown): boolean {
    if (!strictArray(value)) return false;
    for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor) || typeof descriptor.value !== "string") return false;
    }
    return true;
}

const ruleChecks: Record<Rule, (value: unknown) => boolean> = {
    string: value => typeof value === "string",
    nullableString: value => value === null || typeof value === "string",
    ref: value => typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value)),
    nullableRef: value => value === null || ruleChecks.ref(value),
    number: value => typeof value === "number" && Number.isFinite(value),
    boolean: value => typeof value === "boolean",
    stringArray,
};
const todoFields: Record<string, Rule> = {
    title: "string", body: "string", status: "string", priority: "number", topic: "string",
    assignee: "nullableString", dueAt: "nullableString", createdSession: "nullableString",
};
const taskFields: Record<string, Rule> = {
    ...todoFields, project: "nullableRef", epic: "nullableRef", parent: "nullableString",
};
const projectFields: Record<string, Rule> = {
    name: "string", brief: "string", status: "string", targetDate: "nullableString",
};
const cursorPageFields = {
    limit: "number",
    cursor: "nullableString",
} as const satisfies ListOptionTypes<CursorPageOptions>;
const pageFields = {
    ...cursorPageFields,
    includeArchived: "boolean",
    order: "string",
} as const;
const taskListFields = {
    ...pageFields,
    project: "nullableRef",
    epic: "nullableRef",
    status: "string",
    kind: "string",
    parent: "nullableString",
    q: "string",
    topic: "string",
    assignee: "nullableString",
    commentKind: "string",
    priority: "number",
    maxPriority: "number",
    place: "string",
    staleAfterMs: "number",
    overdue: "boolean",
    createdByMe: "boolean",
    openOnly: "boolean",
    session: "string",
} as const satisfies ListOptionTypes<TaskListOptions>;
const projectListFields = {
    ...pageFields,
    status: "string",
} as const satisfies ListOptionTypes<ProjectListOptions>;
const epicListFields = {
    ...projectListFields,
    project: "nullableRef",
} as const satisfies ListOptionTypes<EpicListOptions>;
const dependencyListFields = {
    ...pageFields,
} as const satisfies ListOptionTypes<PageOptions<TaskListOrder>>;
const commentListFields = {
    ...cursorPageFields,
    kind: "string",
    commentKind: "string",
} as const satisfies ListOptionTypes<CommentListOptions>;
const eventListFields = {
    ...cursorPageFields,
    afterSequence: "number",
    task: "string",
    topic: "string",
    kinds: "stringArray",
} as const satisfies ListOptionTypes<EventListOptions>;
export const arcListOptionTypes = {
    list_tasks: taskListFields,
    list_queue: { ...cursorPageFields, project: "nullableRef" },
    list_task_details: { ...cursorPageFields, state: "string", since: "string" },
    list_todos: taskListFields,
    list_projects: projectListFields,
    list_epics: epicListFields,
    list_ready: cursorPageFields,
    list_task_sessions: cursorPageFields,
    list_dependencies: dependencyListFields,
    list_dependents: dependencyListFields,
    list_comments: commentListFields,
    list_body_versions: cursorPageFields,
    list_events: eventListFields,
    list_saved_filters: cursorPageFields,
    count_tasks: taskListFields,
    count_todos: taskListFields,
    count_projects: projectListFields,
} as const satisfies Record<string, Record<string, ArcListOptionType>>;

export const ASK_HEALTH_EVIDENCE_MAX_BYTES = 1024 * 1024;

export function parseAskHealthEvidence(value: unknown): string {
    if (typeof value !== "string" || value.trim().length === 0) invalid("Evidence must be text");
    if (new TextEncoder().encode(value).byteLength > ASK_HEALTH_EVIDENCE_MAX_BYTES) invalid("Evidence is larger than 1 MiB");
    return value;
}

function invalid(message = "Invalid request"): never {
    throw new ArcStoreError("invalid_request", message);
}

function object(value: unknown, rules: Record<string, Rule>, required: string[] = []): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
        return invalid();
    }
    const result = value as Record<string, unknown>;
    for (const key of Reflect.ownKeys(result)) {
        if (typeof key !== "string" || !Object.hasOwn(rules, key)) return invalid();
        const descriptor = Object.getOwnPropertyDescriptor(result, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return invalid();
        const item: unknown = descriptor.value;
        const rule = rules[key];
        if (rule === undefined || !ruleChecks[rule](item)) {
            if (key === "title") return invalid("Invalid title. Use a nonblank string of at most 500 characters.");
            if (key === "topic" || key === "assignee") return invalid(`Invalid ${key}. Use a string of at most 200 characters.`);
            if (key === "priority") return invalid("Invalid priority. Use an integer from 0 to 5.");
            return invalid();
        }
    }
    for (const key of required) {
        if (!Object.hasOwn(result, key)) return invalid();
    }
    return result;
}

function envelope(value: unknown, keys: string[], required = keys): Record<string, unknown> {
    const rules = Object.fromEntries(keys.map(key => [key, "string" as Rule]));
    for (const key of ["input", "patch", "options", "refs", "report"]) {
        delete rules[key];
    }
    if (keys.includes("ref")) rules.ref = "ref";
    if (keys.includes("project")) rules.project = "ref";
    if (keys.includes("id")) rules.id = "number";
    if (keys.includes("version")) rules.version = "number";
    if (value === null || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
        return invalid();
    }
    const entries = value as Record<string, unknown>;
    for (const key of Reflect.ownKeys(entries)) {
        if (typeof key !== "string" || !keys.includes(key)) return invalid();
        const d = Object.getOwnPropertyDescriptor(entries, key);
        if (!d || !d.enumerable || !("value" in d)) return invalid();
    }
    for (const key of required) {
        if (!Object.hasOwn(entries, key)) return invalid();
    }
    const scalar: Record<string, unknown> = {};
    for (const key of Object.keys(rules)) {
        if (Object.hasOwn(entries, key)) scalar[key] = entries[key];
    }
    object(scalar, rules);
    return entries;
}

function ref(value: unknown, project = false): string | number {
    if (typeof value === "string" && value.trim()) return value;
    if (project && typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
    return invalid("Invalid reference");
}

function fields(value: unknown, rules: Record<string, Rule>, required?: string): Record<string, unknown> {
    const result = object(value, rules, required ? [required] : []);
    const cappedFields = [
        ["title", "title"],
        ["name", "project name"],
        ["body", "body"],
        ["brief", "project brief"],
        ["topic", "topic"],
        ["assignee", "assignee"],
        ["createdSession", "created session"],
    ] as const;
    for (const [key, label] of cappedFields) {
        const v = result[key];
        if (typeof v === "string") {
            checkFieldCap(label, key === "name" ? v.trim() : v);
        }
    }
    return result;
}

function validateListOptions(name: keyof typeof arcListOptionTypes, value: unknown): void {
    const options = object(value, arcListOptionTypes[name]);
    checkFilterTextCaps(options);
    if (options.limit !== undefined && (!Number.isInteger(options.limit) || (options.limit as number) < 1)) invalid("Invalid page limit");
    if (options.cursor != null && (options.cursor as string).length > 2048) invalid("Invalid page cursor");
    if (options.order !== undefined) {
        const orders = name === "list_projects" || name === "list_epics" || name === "count_projects"
            ? ["recently_updated", "newest", "oldest", "target_date"]
            : ["recently_updated", "newest", "oldest", "priority", "due"];
        if (!orders.includes(options.order as string)) invalid("Invalid page order");
    }
    if (options.status !== undefined) {
        const statuses = name === "list_projects" || name === "list_epics" || name === "count_projects"
            ? ["planned", "in_progress", "completed"]
            : ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];
        if (!statuses.includes(options.status as string)) invalid(`Invalid status. Allowed: ${statuses.join(", ")}.`);
    }
    if (options.kind !== undefined) {
        const kinds = name === "list_comments" ? ["block", "comment", "unblock", "close", "edit"] : ["task", "todo"];
        if (!kinds.includes(options.kind as string)) invalid("Invalid kind");
    }
    if (options.project != null) ref(options.project, true);
    if ((name === "list_epics" || name === "list_queue") && options.project === null) invalid("Invalid project reference");
    if (options.epic != null) ref(options.epic, true);
    if (options.parent != null) ref(options.parent);
    if (options.commentKind !== undefined && !["", "decided", "accepted", "sent_back", "finding", "status"].includes(options.commentKind as string)) {
        invalid("Invalid comment kind. Allowed: empty, decided, accepted, sent_back, finding, status.");
    }
    if (options.priority !== undefined && ![0, 1, 2, 3, 4, 5].includes(options.priority as number)) {
        invalid("Invalid priority. Use an integer from 0 to 5.");
    }
    if (options.maxPriority !== undefined && (!Number.isInteger(options.maxPriority) || (options.maxPriority as number) < 0 || (options.maxPriority as number) > 5)) {
        invalid("Invalid maximum priority. Use an integer from 0 to 5.");
    }
    if (options.staleAfterMs !== undefined && (!Number.isSafeInteger(options.staleAfterMs) || (options.staleAfterMs as number) < 1)) {
        invalid("Invalid stale threshold");
    }
    if (typeof options.session === "string") {
        let length = 0;
        for (const _character of options.session) {
            if (++length > 200) throw new ArcStoreError("too_large", "session exceeds 200 characters");
        }
    }
    if (options.afterSequence !== undefined && (!Number.isSafeInteger(options.afterSequence) || (options.afterSequence as number) < 0)) {
        invalid("Invalid event sequence");
    }
    if (options.afterSequence !== undefined && options.cursor != null) invalid("Choose a cursor or event sequence");
    if (options.kinds !== undefined) {
        const kinds = options.kinds as string[];
        if (kinds.length > eventKinds.length || kinds.some(kind => !eventKinds.includes(kind as typeof eventKinds[number]))) {
            invalid("Invalid event kind");
        }
    }
}

export function parseParams(name: ArcOperationName, params: unknown): Record<string, unknown> {
    if (name === "status" || name === "get_event_tail") return object(params, {});
    let p: Record<string, unknown>;
    if (name === "transition_task") {
        p = envelope(params, ["ref", "transition", "reason"], ["ref", "transition"]);
        if (typeof p.reason === "string") checkFieldCap("comment", p.reason);
    } else if (name === "move_queue_task") {
        p = envelope(params, ["ref", "direction", "project"], ["ref", "direction"]);
        if (p.direction !== "up" && p.direction !== "down") invalid("Invalid queue direction");
        if (p.project !== undefined) ref(p.project, true);
    } else if (name === "move_queue_task_to") {
        p = envelope(params, ["ref", "target", "placement", "project"], ["ref", "target", "placement"]);
        ref(p.target);
        if (p.placement !== "before" && p.placement !== "after") invalid("Invalid queue placement");
        if (p.project !== undefined) ref(p.project, true);
    } else if (name === "add_dependency" || name === "remove_dependency") {
        p = envelope(params, ["ref", "dependency"]);
        ref(p.dependency);
    } else if (name === "add_comment") {
        p = envelope(params, ["ref", "input"]);
    } else if (name === "get_body_version") {
        p = envelope(params, ["ref", "version"]);
    } else if (name === "get_saved_filter" || name === "delete_saved_filter") {
        p = envelope(params, ["id"]);
    } else if (name === "update_saved_filter") {
        p = envelope(params, ["id", "input"]);
    } else if (name === "count_tasks" || name === "count_todos" || name === "count_projects") {
        p = envelope(params, ["groupBy", "options"]);
    } else if (name === "project_progress" || name === "epic_progress") {
        p = envelope(params, ["refs"]);
    } else if (name.startsWith("list_")) {
        const withRef = name === "list_dependencies" || name === "list_dependents"
            || name === "list_comments" || name === "list_body_versions" || name === "list_task_sessions";
        p = withRef ? envelope(params, ["ref", "options"], ["ref"]) : envelope(params, ["options"], []);
    } else if (name.startsWith("create_")) {
        p = envelope(params, ["input"]);
    } else if (name === "update_task") {
        p = envelope(params, ["ref", "patch", "options"], ["ref", "patch"]);
    } else if (name.startsWith("update_")) {
        p = envelope(params, ["ref", "patch"]);
    } else if (name === "record_session") {
        p = envelope(params, ["ref", "session_id"]);
    } else if (name === "import") {
        p = envelope(params, ["source_path"]);
    } else if (name === "export") {
        p = envelope(params, ["destination_path"]);
    } else if (name === "set_place") {
        p = envelope(params, ["place"]);
    } else if (name === "get_health") {
        p = envelope(params, []);
    } else if (name === "save_health_report") {
        p = envelope(params, ["report"]);
    } else if (name === "set_health_mark") {
        p = envelope(params, ["input"]);
    } else if (name === "clear_health_mark") {
        p = envelope(params, ["kind", "key"]);
    } else if (name === "ask_health") {
        p = envelope(params, ["evidence"]);
        parseAskHealthEvidence(p.evidence);
    } else if (name === "put_image") {
        p = envelope(params, ["data"]);
        if (typeof p.data !== "string") invalid("Image data must be base64");
    } else if (name === "get_image") {
        p = envelope(params, ["name"]);
        if (typeof p.name !== "string") invalid("Invalid image name");
    } else {
        p = envelope(params, ["ref"]);
    }
    const project = name.endsWith("project") || name.endsWith("epic");
    if (Object.hasOwn(p, "ref")) ref(p.ref, project);
    if (Object.hasOwn(p, "id") && (!Number.isSafeInteger(p.id) || (p.id as number) < 1)) invalid("Invalid saved filter ID");
    if (Object.hasOwn(p, "version") && (!Number.isSafeInteger(p.version) || (p.version as number) < 1)) invalid("Invalid body version");
    if (name === "project_progress" || name === "epic_progress") {
        if (!strictArray(p.refs)) invalid("Invalid project references");
        const seen = new Set<string | number>();
        for (let index = 0; index < p.refs.length; index++) {
            const descriptor = Object.getOwnPropertyDescriptor(p.refs, index);
            if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) invalid("Invalid project references");
            const reference = ref(descriptor.value, true);
            if (seen.has(reference)) invalid("Duplicate project reference");
            seen.add(reference);
        }
    }
    if (name === "count_tasks" || name === "count_todos" || name === "count_projects") {
        const groups = name === "count_tasks" ? ["status", "project", "epic", "place", "priority"] : name === "count_todos" ? ["status", "place"] : ["status"];
        if (!groups.includes(p.groupBy as string)) invalid("Invalid grouping");
    }
    if (Object.hasOwn(p, "options")) {
        if (name === "update_task") {
            const options = object(p.options, { baseVersion: "number", expectedPriority: "number" });
            if (options.baseVersion !== undefined && (!Number.isSafeInteger(options.baseVersion) || (options.baseVersion as number) < 1)) {
                invalid("Invalid body base version");
            }
            if (options.expectedPriority !== undefined && ![0, 1, 2, 3, 4, 5].includes(options.expectedPriority as number)) {
                invalid("Invalid expected priority");
            }
        } else if (Object.hasOwn(arcListOptionTypes, name)) {
            validateListOptions(name as keyof typeof arcListOptionTypes, p.options);
        }
    }
    if (name === "import" && !(p.source_path as string).trim()) return invalid("Invalid source path");
    if (name === "export" && !(p.destination_path as string).trim()) return invalid("Invalid destination path");
    if (name === "set_place" && !/^[a-z][a-z0-9]{0,15}$/.test(p.place as string)) return invalid("Invalid place");
    if (name === "record_session" && !(p.session_id as string).trim()) return invalid("Invalid session ID");
    if (name === "transition_task" && !["publish", "breakdown", "start", "review", "done", "fail", "release", "block", "unblock"].includes(p.transition as string)) {
        invalid("Invalid task transition. Allowed: publish, breakdown, start, review, done, fail, release, block, unblock.");
    }
    if (name === "create_saved_filter" || name === "update_saved_filter") {
        validateSavedFilter(p.input, filter => validateListOptions("list_tasks", filter));
    } else if (name === "get_health" || name === "save_health_report" || name === "set_health_mark" || name === "clear_health_mark" || name === "ask_health") {
        return p;
    } else if (name === "add_comment") {
        const input = object(p.input, { body: "string", kind: "string", commentKind: "string" }, ["body"]);
        if (input.kind !== undefined && input.kind !== "comment" && input.kind !== "close") invalid("Invalid comment entry kind");
        if (input.commentKind !== undefined && !["", "decided", "accepted", "sent_back", "finding", "status"].includes(input.commentKind as string)) {
            invalid("Invalid comment kind. Allowed: empty, decided, accepted, sent_back, finding, status.");
        }
        checkFieldCap("comment", input.body as string);
    } else {
        let rules = taskFields;
        if (name === "create_epic") {
            rules = { ...projectFields, project: "ref" };
        } else if (project) {
            rules = projectFields;
        } else if (name.endsWith("todo")) {
            rules = todoFields;
        }
        if (Object.hasOwn(p, "input")) {
            const input = fields(p.input, rules, project ? "name" : "title");
            if (name === "create_epic") ref(input.project, true);
        }
        if (Object.hasOwn(p, "patch")) fields(p.patch, rules);
    }
    return p;
}
