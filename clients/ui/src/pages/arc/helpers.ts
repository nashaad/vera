import type { ArcDisplaySettings, ArcFilterState, ArcGroupBy, ArcItem, ArcOrder, ArcPageName, ArcProperty, ArcTaskRow } from "./types";

export const EMPTY_ARC_FILTER: ArcFilterState = {
    query: "", place: "", project: "", status: "", priority: "", assignee: "",
    commentKind: "", session: "", topic: "", openOnly: true, overdue: false,
    stale: false, hasFiles: false, createdByMe: false,
};

const properties: readonly ArcProperty[] = ["id", "priority", "project", "epic", "topic", "assignee", "sessions", "place", "age", "summary", "progress", "target"];
const orders: readonly ArcOrder[] = ["priority", "title", "due", "newest", "oldest", "updated", "target"];
const groups: readonly ArcGroupBy[] = ["status", "project", "epic", "place", "priority", "assignee", "none"];

export function defaultArcDisplay(page: ArcPageName, desktop = false): ArcDisplaySettings {
    return {
        layout: page === "projects" ? "board" : "list",
        groupBy: "status",
        order: page === "projects" ? "target" : "priority",
        properties: page === "tasks"
            ? desktop ? ["id", "priority", "project", "assignee", "age"] : ["id", "priority", "project", "topic", "assignee", "sessions", "place", "age"]
            : page === "projects" ? ["summary", "progress", "target", "place"] : ["place"],
    };
}

function contains(value: string | undefined, query: string): boolean {
    return (value ?? "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

function isOpen(status: string): boolean {
    return !["done", "completed", "closed", "cancelled", "canceled"].includes(status.trim().toLowerCase());
}

export function filterArcTasks(rows: readonly ArcTaskRow[], filter: ArcFilterState, now: number): ArcTaskRow[] {
    return rows.filter((row) => {
        const open = isOpen(row.status);
        const query = filter.query.trim();
        return (!query || [row.title, row.id, row.shortId, row.project, row.topic, row.assignee].some((value) => contains(value, query)))
            && (!filter.place || row.place === filter.place)
            && (!filter.project || row.project === filter.project)
            && (!filter.status || row.status === filter.status)
            && (!filter.priority || String(row.priority) === filter.priority || `P${row.priority}` === filter.priority)
            && (!filter.assignee || row.assignee === filter.assignee)
            && (!filter.commentKind || (row.commentKinds.state === "ready" && row.commentKinds.value.includes(filter.commentKind)))
            && (!filter.session || (row.sessions.state === "ready" && row.sessions.value.some((session) => session.id === filter.session)))
            && (!filter.topic || contains(row.topic, filter.topic))
            && (!filter.openOnly || open)
            && (!filter.overdue || (open && row.dueAt !== undefined && row.dueAt < now))
            && (!filter.stale || (row.stale.state === "ready" && row.stale.value))
            && (!filter.hasFiles || (row.hasFiles.state === "ready" && row.hasFiles.value))
            && (!filter.createdByMe || (row.createdByMe.state === "ready" && row.createdByMe.value));
    });
}

export function orderArcItems<T extends ArcItem>(rows: readonly T[], order: ArcOrder): T[] {
    if (order === "title") return [...rows].sort((left, right) => left.title.localeCompare(right.title));
    const value = (row: T): number | undefined => {
        switch (order) {
            case "priority": return row.priority;
            case "due": return row.dueAt;
            case "target": return row.targetAt;
            case "newest": case "oldest": return row.createdAt;
            case "updated": return row.updatedAt;
        }
    };
    const direction = order === "newest" || order === "updated" ? -1 : 1;
    return rows.map((row, index) => ({ row, index })).sort((a, b) => {
        const left = value(a.row);
        const right = value(b.row);
        const leftMissing = left === undefined || !Number.isFinite(left);
        const rightMissing = right === undefined || !Number.isFinite(right);
        if (leftMissing || rightMissing) return leftMissing === rightMissing ? a.index - b.index : leftMissing ? 1 : -1;
        return (left! - right!) * direction || a.index - b.index;
    }).map(({ row }) => row);
}

const statusOrder = ["backlog", "planned", "todo", "open", "draft", "needs_breakdown", "ready", "in progress", "in_progress", "blocked", "done", "completed", "closed", "cancelled", "canceled"];

export function groupArcItems<T extends ArcItem>(rows: readonly T[], by: ArcGroupBy): { name: string; items: T[] }[] {
    const grouped = new Map<string, T[]>();
    for (const row of rows) {
        const name = by === "project" ? row.project || "No project"
            : by === "epic" ? row.epic || "No epic"
            : by === "none" ? "Tasks" : by === "priority" ? row.priority ? "P" + row.priority : "No priority"
            : by === "assignee" ? ("assignee" in row && row.assignee ? String(row.assignee) : "Unassigned") : row[by];
        const items = grouped.get(name);
        if (items) items.push(row);
        else grouped.set(name, [row]);
    }
    const result = Array.from(grouped, ([name, items]) => ({ name, items }));
    if (by === "status") {
        result.sort((a, b) => {
            const left = statusOrder.indexOf(a.name.toLowerCase());
            const right = statusOrder.indexOf(b.name.toLowerCase());
            return (left < 0 ? statusOrder.length : left) - (right < 0 ? statusOrder.length : right);
        });
    }
    return result;
}

function storageKey(page: ArcPageName): string {
    return `vera.arc.display.${page}`;
}

export function readArcDisplay(storage: Pick<Storage, "getItem"> | undefined, page: ArcPageName, desktop = false): ArcDisplaySettings {
    const fallback = defaultArcDisplay(page, desktop);
    try {
        const raw = storage?.getItem(storageKey(page));
        if (!raw || raw.length > 4096) return fallback;
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== "object" || Array.isArray(value)) return fallback;
        const data = value as Record<string, unknown>;
        return {
            layout: data.layout === "list" || data.layout === "board" ? data.layout : fallback.layout,
            groupBy: groups.includes(data.groupBy as ArcGroupBy) ? data.groupBy as ArcGroupBy : fallback.groupBy,
            order: orders.includes(data.order as ArcOrder) ? data.order as ArcOrder : fallback.order,
            properties: Array.isArray(data.properties) && data.properties.length <= properties.length && new Set(data.properties).size === data.properties.length && data.properties.every((item) => properties.includes(item))
                ? [...new Set(data.properties as ArcProperty[])] : fallback.properties,
        };
    } catch {
        return fallback;
    }
}

export function writeArcDisplay(storage: Pick<Storage, "setItem"> | undefined, page: ArcPageName, settings: ArcDisplaySettings): void {
    try {
        storage?.setItem(storageKey(page), JSON.stringify(settings));
    } catch {
        return;
    }
}
