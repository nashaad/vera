import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { ArcShellPage } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import type { Route } from "../../clients/ui/src/pages/routes.ts";
import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../clients/ui/src/protocol/arcHomeSettings.ts";

test("store notice survives navigation and reconnect, and resets for a replacement", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const listeners = new Set<(event: { type: string; reason?: string }) => void>();
    const emit = (event: { type: string; reason?: string }) => { for (const listener of listeners) listener(event); };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: { loadArcHomeSettings: async () => DEFAULT_ARC_HOME_SETTINGS, onEvent: (callback: (event: { type: string; reason?: string }) => void) => { listeners.add(callback); return () => { listeners.delete(callback); }; } } });
    let result = { state: "ready", account: "a", place: "p", recreatedAt: "2026-01-01T00:00:00.000Z", recreatedThisRun: true };
    const source = {
        status: async () => result,
        loadTasks: async () => ({ items: [], nextCursor: null }),
        loadProjects: async () => ({ items: [], nextCursor: null }),
        getTask: async () => null,
    } as unknown as ArcSource;
    const sources = { arc: source };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const render = async (route: Route) => { await act(async () => { root.render(<ArcSourcesProvider sources={sources}><ArcShellPage route={route} onOpenTask={() => {}} /></ArcSourcesProvider>); }); };
    const notice = () => container.querySelector(".session-notice.session-notice-warning");
    try {
        await render({ kind: "arcTasks" });
        expect(notice()?.textContent).toContain(result.recreatedAt);
        await render({ kind: "arcProjects" });
        expect(notice()?.textContent).toContain(result.recreatedAt);
        await render({ kind: "arcTask", taskId: "42" });
        expect(notice()?.textContent).toContain(result.recreatedAt);
        await act(async () => { (notice()!.querySelector("button") as HTMLButtonElement).click(); });
        await render({ kind: "arcTodos" });
        expect(notice()).toBeNull();
        await act(async () => { emit({ type: "disconnected", reason: "offline" }); emit({ type: "ready" }); });
        expect(notice()).toBeNull();
        result = { ...result, recreatedThisRun: false };
        await act(async () => { emit({ type: "ready" }); });
        expect(notice()).toBeNull();
        result = { ...result, recreatedAt: "2026-01-02T00:00:00.000Z", recreatedThisRun: true };
        await act(async () => { emit({ type: "ready" }); });
        expect(notice()?.textContent).toContain(result.recreatedAt);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
