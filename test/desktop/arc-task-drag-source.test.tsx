import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";

import { ArcShellPage } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { openArcStore, runArcOperation } from "../../packages/arc/src/index.ts";
import type { ArcOperationPorts } from "../../packages/arc/src/index.ts";

test("@core recent Arc tasks start registered item drags", async () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-task-drag-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
    const task = store.createTask({ title: "Chart waters", status: "ready" });
    const arc = (async (name: string, params: unknown) => ({ ok: true, result: runArcOperation(ports, name, params) })) as DesktopBridge["arc"];
    const source = createArcSource({ arc });
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Element: window.Element, Node: window.Node,
        Event: window.Event, MutationObserver: window.MutationObserver,
        IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
        IntersectionObserver: undefined, ResizeObserver: undefined,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { value: { arc, loadArcHomeSettings: async () => DEFAULT_ARC_HOME_SETTINGS, getWindowShown: () => true, onEvent: () => () => {} } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => {
            root.render(<DragProvider><ArcSourcesProvider sources={{ arc: source }}>
                <ArcShellPage route={{ kind: "arcTasks", recent: true }} onOpenTask={() => {}} onOpenTasks={() => {}} />
            </ArcSourcesProvider></DragProvider>);
        });
        for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        const row = container.querySelector<HTMLButtonElement>(`.arc-recent-row[data-arc-task="${task.id}"]`);
        if (!row) throw new Error(`Recent task row missing: ${container.textContent}`);
        expect(row.getAttribute("draggable")).toBe("true");
        const data = new Map<string, string>();
        const transfer = { setData: (type: string, value: string) => data.set(type, value), clearData: (type: string) => data.delete(type), effectAllowed: "" };
        const event = new window.Event("dragstart", { bubbles: true });
        Object.defineProperty(event, "dataTransfer", { value: transfer });
        await act(async () => { row.dispatchEvent(event); });
        expect(JSON.parse(data.get("application/x-vera-layout")!)).toEqual({ kind: "item", type: "arc.task", id: task.id });
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
