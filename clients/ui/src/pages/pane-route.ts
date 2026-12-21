import type { ExtensionRoute, Route, SessionRoute } from "./routes.ts";

export type PaneRoute = Exclude<Route, SessionRoute | ExtensionRoute>;
export const ROUTE_PANE_KIND = "core.route";
export const SETTINGS_PANE_KIND = "core.settings";

const MAX_ROUTE_SIZE = 32768;
const MAX_DEPTH = 12;
const MAX_ENTRIES = 512;

function isJsonSafe(value: unknown): boolean {
    let entries = 0;
    let size = 0;
    const visit = (item: unknown, depth: number): boolean => {
        if (++entries > MAX_ENTRIES || depth > MAX_DEPTH) return false;
        if (item === null || typeof item === "boolean") { size += 5; return true; }
        if (typeof item === "number") { size += 24; return Number.isFinite(item); }
        if (typeof item === "string") { size += item.length * 6 + 2; return size <= MAX_ROUTE_SIZE; }
        if (typeof item !== "object") return false;
        if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
        for (const [key, child] of Object.entries(item)) {
            size += key.length * 6 + 4;
            if (size > MAX_ROUTE_SIZE || !visit(child, depth + 1)) return false;
        }
        return size <= MAX_ROUTE_SIZE;
    };
    return visit(value, 0);
}

function object(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function optional(value: unknown, check: (value: unknown) => boolean): boolean {
    return value === undefined || check(value);
}

const string = (value: unknown): boolean => typeof value === "string";
const number = (value: unknown): boolean => typeof value === "number" && Number.isFinite(value);
const boolean = (value: unknown): boolean => typeof value === "boolean";
const nullableString = (value: unknown): boolean => value === null || string(value);
const laterView = (value: unknown): boolean => value === "later";
const queueFlag = (value: unknown): boolean => value === true;
const ref = (value: unknown): boolean => value === null || string(value) || number(value);

function criteriaValid(value: unknown): boolean {
    const criteria = object(value);
    if (criteria === undefined) return false;
    const checks: Record<string, (value: unknown) => boolean> = {
        project: ref, epic: ref, parent: nullableString, assignee: nullableString,
        cursor: nullableString, status: string, kind: string, q: string, topic: string,
        commentKind: string, session: string, order: string, limit: number,
        maxPriority: number, staleAfterMs: number, overdue: boolean, createdByMe: boolean,
        openOnly: boolean, includeArchived: boolean,
    };
    return Object.entries(criteria).every(([key, item]) => !Object.hasOwn(checks, key) || checks[key]!(item));
}

export function parsePaneRoute(value: unknown): PaneRoute | undefined {
    if (!isJsonSafe(value)) return undefined;
    const route = object(value);
    if (route === undefined) return undefined;
    switch (route.kind) {
        case "home":
            if (!optional(route.folder, string)) return undefined;
            break;
        case "workspace":
            if (!string(route.folder)) return undefined;
            break;
        case "arcTask":
            if (!string(route.taskId) || route.taskId === "") return undefined;
            break;
        case "arcHome":
            if (!optional(route.view, laterView)) return undefined;
            break;
        case "arcProjects":
            if (!optional(route.project, number) || !optional(route.epic, number)) return undefined;
            break;
        case "arcTasks": {
            const scope = route.scope === undefined ? undefined : object(route.scope);
            if (route.scope !== undefined && (scope === undefined || !number(scope.project) || !string(scope.projectName)
                || !optional(scope.epic, number) || !optional(scope.epicName, string))) return undefined;
            if (!optional(route.recent, boolean) || !optional(route.savedFilterId, number)
                || !optional(route.showSaved, boolean) || !optional(route.criteria, criteriaValid)
                || !optional(route.queue, queueFlag)) return undefined;
            break;
        }
        case "search": case "work": case "customize": case "settings": case "devices":
        case "tour": case "coverage": case "arcTodos":
            break;
        default:
            return undefined;
    }
    return value as PaneRoute;
}
