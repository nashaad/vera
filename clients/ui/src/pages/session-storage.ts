import { parseSessionRoute, SESSION_ROUTE_STORAGE_KEY, type SessionRoute } from "./routes.ts";

export function readStoredSessionRoute(): SessionRoute | undefined {
    if (typeof window === "undefined") return undefined;
    try {
        return parseSessionRoute(window.sessionStorage.getItem(SESSION_ROUTE_STORAGE_KEY));
    } catch {
        return undefined;
    }
}

export function writeStoredSessionRoute(value: string | undefined): void {
    if (typeof window === "undefined") return;
    try {
        if (value === undefined) window.sessionStorage.removeItem(SESSION_ROUTE_STORAGE_KEY);
        else window.sessionStorage.setItem(SESSION_ROUTE_STORAGE_KEY, value);
    } catch {}
}
