import { MAX_SESSION_TITLES, type SessionTitleLookup } from "./session-titles.ts";

interface TaskSessionRow {
    readonly sessionId: string;
}

interface TaskSessionPage {
    readonly items: readonly TaskSessionRow[];
    readonly nextCursor: string | null;
}

export async function decorateTaskSessionResult(
    operation: string, value: unknown, lookup: SessionTitleLookup, closed: () => boolean,
): Promise<unknown> {
    if (operation !== "arc_list_task_sessions" || value === null || typeof value !== "object" || "code" in value) return value;
    const page = value as TaskSessionPage;
    if (!Array.isArray(page.items) || page.items.length > MAX_SESSION_TITLES
        || !page.items.every((row) => row !== null && typeof row === "object" && typeof row.sessionId === "string")) {
        throw new Error("Invalid task session page");
    }
    if (page.items.length === 0) return closed() ? undefined : value;
    const titles = await lookup(page.items.map((row) => row.sessionId));
    if (closed()) return undefined;
    if (titles.length !== page.items.length) throw new Error("Invalid session title result");
    return { ...page, items: page.items.map((row, index) => ({ ...row, title: titles[index] })) };
}
