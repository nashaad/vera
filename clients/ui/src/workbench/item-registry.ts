import { isPageServerPath } from "../browser/address.ts";
import { parsePaneRoute, type PaneRoute } from "../pages/pane-route.ts";

export interface PageServerItemTarget {
    readonly kind: "pageServerItem";
    readonly path: string;
    readonly query: Readonly<Record<string, string>>;
}

export type ItemRouteResolver = (id: string) => PaneRoute | PageServerItemTarget | undefined;

const resolvers = new Map<string, ItemRouteResolver>();

export function registerItemType(type: string, resolve: ItemRouteResolver): () => void {
    if (type.length === 0 || type === "pane.tab" || resolvers.has(type)) throw new Error(`Invalid or duplicate item type: ${type}`);
    resolvers.set(type, resolve);
    return () => { if (resolvers.get(type) === resolve) resolvers.delete(type); };
}

export function itemRoute(type: string, id: string): PaneRoute | PageServerItemTarget | undefined {
    if (typeof type !== "string" || type.length === 0 || type.length > 200
        || typeof id !== "string" || id.length === 0 || id.length > 2048) return undefined;
    const route = resolvers.get(type)?.(id);
    if (route?.kind !== "pageServerItem") return route === undefined ? undefined : parsePaneRoute(route);
    if (!isPageServerPath(route.path) || route.path.length > 2048 || /[?#]/.test(route.path)) return undefined;
    const entries = Object.entries(route.query);
    if (entries.length > 32 || entries.some(([key, value]) => key.length === 0 || key.length > 200
        || typeof value !== "string" || value.length > 2048)) return undefined;
    return route;
}

registerItemType("arc.task", (id) => ({ kind: "arcTask", taskId: id }));
registerItemType("notes.note", (id) => ({ kind: "pageServerItem", path: "/x/vera.notes/notes", query: { note: id } }));
