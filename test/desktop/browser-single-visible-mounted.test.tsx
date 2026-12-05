import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { browserSlots } from "../../clients/ui/src/browser/slots.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { ContentTabs } from "../../clients/ui/src/workbench/ContentTabs.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";

test("Browser placeholder selects its page without activating its toolbar", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event, ResizeObserver: window.ResizeObserver,
        MutationObserver: window.MutationObserver, getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const calls: Array<[string, unknown]> = [];
    let native = { tabs: [1, 2].map((id) => ({ id, title: `Page ${id}`, url: `https://example.test/${id}`, back: true, forward: true })),
        active: 1 as number | null, toolsEnabled: false, toolsAvailable: true, toolsOffBehavior: "ask" as const, defaultBrowser: "ask" as const };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => undefined, saveLayout: async () => {}, onEvent: () => () => {},
        browser: async (name: string, value: unknown) => { calls.push([name, value]); if (name === "select") native = { ...native, active: value as number | null }; return native; },
    } });
    const rootNode = window.document.createElement("div");
    const center = window.document.createElement("main");
    const right = window.document.createElement("div");
    window.document.body.append(rootNode, center, right);
    const rect = (left: number, width: number) => ({ left, top: 0, width, height: 500, right: left + width, bottom: 500, x: left, y: 0, toJSON: () => ({}) });
    Object.defineProperty(rootNode, "getBoundingClientRect", { value: () => rect(0, 1000) });
    Object.defineProperty(center, "getBoundingClientRect", { value: () => rect(0, 600) });
    Object.defineProperty(right, "getBoundingClientRect", { value: () => rect(600, 400) });
    const hidden = new Set<string>();
    const kinds = pageKinds([]);
    const environment = { connection: { phase: "disconnected", sessionRows: [] }, refreshSessions: () => {} } as unknown as ViewEnvironment;
    let controller!: LayoutController;
    function Fixture() {
        controller = useLayout(hidden, kinds);
        const workbench: WorkbenchApi = { layout: controller.layout, dispatch: controller.dispatch, run: controller.run, hidden, openMenu: () => {} };
        return <WorkbenchContext.Provider value={workbench}><RouterProvider commands={controller.commands} loaded={controller.loaded}
            workbench={controller.workbench} restoredSessionId={controller.restoredSessionId} dispatchWorkbench={controller.dispatchWorkbench}
            getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
            <ViewEnvContext.Provider value={environment}><DragProvider><ContentTabs area="center" /><ContentTabs area="rightPane" />
                <LiveContent root={rootNode as unknown as HTMLElement} center={center as unknown as HTMLElement}
                    rightPane={right as unknown as HTMLElement} rightVisible platform="darwin" />
            </DragProvider></ViewEnvContext.Provider></RouterProvider></WorkbenchContext.Provider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(rootNode as unknown as HTMLElement);
    try {
        browserSlots.reset();
        browserSlots.read(native);
        browserSlots.bind("c", 1);
        browserSlots.bind("r", 2);
        await act(async () => { root.render(<Fixture />); await Promise.resolve(); await Promise.resolve(); });
        await act(async () => {
            controller.dispatch({ type: "openTab", container: "core.browser", tab: "c", area: "center" });
            controller.dispatch({ type: "openTab", container: "core.browser", tab: "r", area: "rightPane" });
        });
        expect(rootNode.querySelector('[data-browser-placeholder="c"]')).not.toBeNull();
        expect(rootNode.querySelector('[data-tab="c"]')?.getAttribute("aria-selected")).toBe("false");
        expect(rootNode.querySelector('[data-live-content="c"] .view-stack')?.hasAttribute("hidden")).toBe(true);
        await act(async () => { (rootNode.querySelector('[data-browser-placeholder="c"]') as unknown as HTMLButtonElement).click(); });
        expect(rootNode.querySelector('[data-browser-placeholder="r"]')).not.toBeNull();
        expect(rootNode.querySelector('[data-tab="c"]')?.getAttribute("aria-selected")).toBe("true");
        expect(native.active).toBe(1);
        await act(async () => { (rootNode.querySelector('[data-tab="r"]') as unknown as HTMLButtonElement).click(); });
        expect(rootNode.querySelector('[data-browser-placeholder="c"]')).not.toBeNull();
        expect(native.active).toBe(2);
        expect(calls.filter(([name]) => name === "select").map(([, value]) => value)).toEqual([2, 1, 2]);
        await act(async () => { controller.dispatch({ type: "setLocationVisible", location: "rightPane", visible: false }); });
        expect(rootNode.querySelector('[data-tab="c"]')?.getAttribute("aria-selected")).toBe("true");
        expect(rootNode.querySelector('[data-browser-placeholder="c"]')).toBeNull();
        expect(native.active).toBe(1);
    } finally {
        await act(async () => root.unmount());
        browserSlots.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
