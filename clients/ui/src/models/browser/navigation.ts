import type { HomeRoute, Route, RouterState, SessionRoute } from "../../pages/routes.ts";
import type { ModelChoice } from "../settings.ts";
import type { BrowserTab } from "./rows.ts";

export interface ModelBrowserOrigin {
    readonly route: HomeRoute | SessionRoute;
    readonly choice?: ModelChoice;
    readonly tab: BrowserTab;
    readonly setupRequestId?: string;
    // The provider whose group the menu's Show all row opened.
    readonly provider?: string;
}

const defaultOrigin: ModelBrowserOrigin = { route: { kind: "home" }, tab: "All models" };
let origin: ModelBrowserOrigin = defaultOrigin;
const listeners = new Set<() => void>();
let pending: { readonly route: HomeRoute | SessionRoute; readonly choice: ModelChoice } | undefined;
let configuredRequest: string | undefined;
const setupListeners = new Set<() => void>();
let activeChoice: { readonly agentId: string; readonly choice: ModelChoice } | undefined;
let openingOrigin: ModelBrowserOrigin | undefined;

export function takeModelBrowserOpening(): ModelBrowserOrigin | undefined {
    const result = openingOrigin;
    openingOrigin = undefined;
    return result;
}

export function rememberSessionChoice(route: Route, choice: ModelChoice | undefined): void {
    if (route.kind === "session" && choice !== undefined) activeChoice = { agentId: route.agentId, choice };
}

export function settingsModelTarget(state: RouterState): { readonly route: HomeRoute | SessionRoute; readonly choice?: ModelChoice } {
    for (let index = state.cursor; index >= 0; index -= 1) {
        const route = state.history[index];
        if (route?.kind === "home") return { route };
        if (route?.kind === "session") {
            const choice = activeChoice?.agentId === route.agentId ? activeChoice.choice : undefined;
            return { route, ...(choice === undefined ? {} : { choice }) };
        }
    }
    return { route: { kind: "home" } };
}

export function rememberModelBrowser(route: Route, choice: ModelChoice | undefined, tab: BrowserTab, setup?: { readonly requestId: string }, provider?: string): void {
    origin = { route: route.kind === "session" || route.kind === "home" ? route : { kind: "home" }, ...(choice === undefined ? {} : { choice }), tab, ...(setup === undefined ? {} : { setupRequestId: setup.requestId }), ...(provider === undefined ? {} : { provider }) };
    openingOrigin = origin;
    for (const listener of listeners) listener();
}

export function modelBrowserOrigin(): ModelBrowserOrigin {
    return origin;
}

export function subscribeModelBrowser(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function markSetupConfigured(requestId: string): void {
    configuredRequest = requestId;
    for (const listener of setupListeners) listener();
}

export function subscribeSetupConfigured(listener: () => void): () => void {
    setupListeners.add(listener);
    return () => { setupListeners.delete(listener); };
}

export function takeSetupConfigured(requestId: string): boolean {
    if (configuredRequest !== requestId) return false;
    configuredRequest = undefined;
    return true;
}

export function queueModelPick(route: HomeRoute | SessionRoute, choice: ModelChoice): void {
    pending = { route, choice };
    if (route.kind === "session") activeChoice = { agentId: route.agentId, choice };
    origin = { ...origin, route, choice };
    for (const listener of listeners) listener();
}

export function takeModelPick(route: Route): ModelChoice | undefined {
    if (pending === undefined || route.kind !== pending.route.kind) return undefined;
    if (route.kind === "session" && pending.route.kind === "session" && route.agentId !== pending.route.agentId) return undefined;
    if (route.kind === "home" && pending.route.kind === "home" && route.folder !== pending.route.folder) return undefined;
    const choice = pending.choice;
    pending = undefined;
    return choice;
}
