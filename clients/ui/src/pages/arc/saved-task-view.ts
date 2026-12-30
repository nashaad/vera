import type { CommentKind, JsonObject, SavedFilter, SavedFilterInput, SavedFilterView, TaskStatus } from "../../../../../packages/arc/src/types.ts";
import { defaultArcDisplay } from "./helpers.ts";
import { DEFAULT_ARC_TASK_FILTER, type ArcTaskListOptions } from "./TaskFilters.tsx";
import type { ArcDisplaySettings, ArcGroupBy, ArcOrder, ArcProperty } from "./types.ts";

const GROUPS: readonly ArcGroupBy[] = ["status", "project", "epic", "place", "priority", "assignee", "none"];
const ORDERS: readonly ArcOrder[] = ["priority", "title", "due", "newest", "oldest", "updated"];
const PROPERTIES: readonly ArcProperty[] = ["id", "priority", "project", "epic", "topic", "assignee", "sessions", "place", "age"];
const STATUSES = ["draft", "needs_breakdown", "ready", "in_progress", "blocked", "review", "done", "failed"];
const COMMENT_KINDS = ["", "decided", "accepted", "sent_back", "finding", "status"];
export const FILTER_KEYS = ["place", "q", "project", "epic", "status", "priority", "maxPriority", "assignee", "commentKind", "session", "topic", "openOnly", "overdue", "staleAfterMs", "createdByMe"];

export interface OpenedSavedTaskView {
    readonly filter: ArcTaskListOptions;
    readonly display: ArcDisplaySettings;
}

function unsupported(): never {
    throw new Error("This saved filter contains criteria or display settings that this page cannot use.");
}

function stringValue(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string") return unsupported();
    return value;
}

function booleanValue(value: unknown): boolean | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "boolean") return unsupported();
    return value;
}

export function savedTaskDisplay(view: SavedFilterView): ArcDisplaySettings {
    const groupBy = view.groupBy === null ? defaultArcDisplay("tasks").groupBy : view.groupBy;
    const order = view.order === "recently_updated" ? "updated" : view.order;
    if ((view.layout !== "list" && view.layout !== "board")
        || !GROUPS.includes(groupBy as ArcGroupBy)
        || !ORDERS.includes(order as ArcOrder)
        || !Array.isArray(view.properties)
        || view.properties.length > PROPERTIES.length
        || !view.properties.every((property) => PROPERTIES.includes(property as ArcProperty))) {
        return unsupported();
    }
    return {
        layout: view.layout,
        groupBy: groupBy as ArcGroupBy,
        order: order as ArcOrder,
        properties: [...new Set(view.properties as ArcProperty[])],
    };
}

function taskFilter(value: JsonObject): ArcTaskListOptions {
    if (!value || typeof value !== "object" || Array.isArray(value)) return unsupported();
    if (Object.keys(value).some((key) => !FILTER_KEYS.includes(key))) return unsupported();
    const result: ArcTaskListOptions = {};
    for (const key of ["project", "epic"] as const) {
        const ref = value[key];
        if (ref !== undefined) {
            if (ref !== null && typeof ref !== "string"
                && !(typeof ref === "number" && Number.isSafeInteger(ref) && ref > 0)) return unsupported();
            result[key] = ref;
        }
    }
    if (value.priority !== undefined) {
        const exact = value.priority;
        if (typeof exact !== "number" || !Number.isInteger(exact) || exact < 0 || exact > 5) return unsupported();
        result.priority = exact;
    }
    const priority = value.maxPriority;
    if (priority !== undefined) {
        if (typeof priority !== "number" || !Number.isInteger(priority) || priority < 1 || priority > 5) return unsupported();
        result.maxPriority = priority;
    }
    const staleAfterMs = value.staleAfterMs;
    if (staleAfterMs !== undefined) {
        if (typeof staleAfterMs !== "number" || !Number.isSafeInteger(staleAfterMs) || staleAfterMs < 1) return unsupported();
        result.staleAfterMs = staleAfterMs;
    }
    const status = stringValue(value.status);
    if (status !== undefined) {
        if (!STATUSES.includes(status)) return unsupported();
        result.status = status as TaskStatus;
    }
    const commentKind = stringValue(value.commentKind);
    if (commentKind !== undefined) {
        if (!COMMENT_KINDS.includes(commentKind)) return unsupported();
        result.commentKind = commentKind as CommentKind;
    }
    if (value.assignee !== undefined) {
        result.assignee = value.assignee === null ? null : stringValue(value.assignee);
    }
    for (const key of ["q", "session", "topic", "place"] as const) {
        const item = stringValue(value[key]);
        if (item !== undefined) result[key] = item;
    }
    for (const key of ["openOnly", "overdue", "createdByMe"] as const) {
        const item = booleanValue(value[key]);
        if (item !== undefined) result[key] = item;
    }
    return result;
}

export function openSavedTaskView(saved: SavedFilter): OpenedSavedTaskView {
    return { filter: taskFilter(saved.filter), display: savedTaskDisplay(saved.view) };
}

export function savedTaskInput(name: string, filter: ArcTaskListOptions, display: ArcDisplaySettings): SavedFilterInput {
    const criteria: JsonObject = {};
    for (const [key, value] of Object.entries(filter)) {
        if (value === undefined) continue;
        if (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
            return unsupported();
        }
        criteria[key] = value;
    }
    taskFilter(criteria);
    return {
        name,
        filter: criteria,
        view: {
            layout: display.layout,
            groupBy: display.groupBy,
            order: display.order,
            properties: [...display.properties],
        },
    };
}

export function defaultTaskView(): OpenedSavedTaskView {
    return {
        filter: { ...DEFAULT_ARC_TASK_FILTER },
        display: defaultArcDisplay("tasks"),
    };
}
