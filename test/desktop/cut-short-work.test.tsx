import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { CutShortContext, CutShortGroup } from "../../clients/ui/src/pages/CutShortGroup.tsx";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { useCutShort } from "../../clients/ui/src/state/useCutShort.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import { resetEvidence, useSurface } from "../../clients/ui/src/state/useSurfaces.ts";
import type { ListAgentsOptions } from "../../clients/ui/src/protocol/client.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { Route } from "../../clients/ui/src/pages/routes.ts";

for (const onlyMissing of [false, true]) test(onlyMissing ? "Cut short is hidden for missing sessions" : "Auto Work uses listed cut-short sessions", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let dismisses = 0;
    let lists = 0;
    const routes: Route[] = [];
    const listAgents = async (options?: ListAgentsOptions) => onlyMissing ? { agents: [] }
        : options?.cursor ? { agents: [{ id: "crow-two" }] } : { agents: [{ id: "crow-one" }], next_cursor: "crow-one" };
    const bridge = {
        listCutShort: async () => { lists += 1; return [
            { session_id: "crow-one", cause: "crash", at: "2026-12-04T20:00:00Z" },
            { session_id: "gone", cause: "stop", at: "2026-12-04T22:00:00Z" },
            { session_id: "crow-two", cause: "stop", at: "2026-12-04T21:00:00Z" },
            { session_id: "crow-one", cause: "stop", at: "2026-12-04T19:00:00Z" },
        ]; },
        dismissAllCutShort: async () => { dismisses += 1; return true; },
    } as unknown as DesktopBridge;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    function Harness() {
        const cutShort = useCutShort(true, bridge, listAgents);
        const visible = useSurface("work");
        return <CutShortContext.Provider value={cutShort}>
            {visible ? <><button type="button">Work</button><CutShortGroup attached rows={[]} navigate={(route) => routes.push(route)} /></> : null}
        </CutShortContext.Provider>;
    }
    try {
        resetEvidence();
        resetDesktopFlags();
        await act(async () => { root.render(<Harness />); });
        if (onlyMissing) {
            expect(container.textContent).not.toContain("Work");
            await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, work: "on" }); });
            expect(container.textContent).toContain("Work");
            expect(container.querySelector(".cut-short")).toBeNull();
            expect(container.textContent).not.toContain("Dismiss all");
            return;
        }
        expect(container.textContent).not.toContain("gone");
        expect(container.textContent).toContain("Work");
        expect(lists).toBe(1);
        await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, work: "off" }); });
        expect(container.textContent).not.toContain("Work");
        await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, work: "on" }); });
        expect(container.textContent).toContain("Work");
        await act(async () => { setDesktopFlags(DEFAULT_DESKTOP_FLAGS); });
        expect(lists).toBe(1);
        expect(container.querySelectorAll(".cut-short-row")).toHaveLength(2);
        expect(container.textContent).toContain("Cut short 2");
        const row = container.querySelector<HTMLButtonElement>(".cut-short-row")!;
        await act(async () => { row.click(); });
        expect(routes).toEqual([{ kind: "session", agentId: "crow-two", title: "crow-two" }]);
        const dismiss = [...container.querySelectorAll("button")].find((button) => button.textContent === "Dismiss all")!;
        await act(async () => { dismiss.click(); });
        expect(dismisses).toBe(1);
        expect(container.querySelector(".cut-short")).toBeNull();
        expect(container.textContent).not.toContain("Work");
        await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, work: "on" }); });
        expect(container.textContent).toContain("Work");
    } finally {
        await act(async () => root.unmount());
        resetEvidence();
        resetDesktopFlags();
        window.happyDOM.abort();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
});
