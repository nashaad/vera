import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { MAX_TABS } from "../../clients/ui/src/layout/model.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { ServedPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";
import { PaneTiles } from "../../clients/ui/src/workbench/PaneTiles.tsx";
import { SidebarNav } from "../../clients/ui/src/workbench/SidebarNav.tsx";

const pageServer: ServedPagesAnswer = { ok: true, url: "http://127.0.0.1:8372/", pages: [
    { extensionId: "vera.crow", pageId: "board", label: "Board", path: "/x/vera.crow/board", pane: true, preferredArea: "rightPane", shipped: true },
    { extensionId: "vera.artifacts", pageId: "artifacts", label: "Artifacts", path: "/x/vera.artifacts/artifacts", pane: true, place: "library", shipped: true },
] };
const kinds = pageKinds(pageServer.pages);
const unavailable = new Set<string>();
const hidden = new Set<string>();

function Shell({ capture }: { readonly capture: (controller: LayoutController) => void }) {
    const controller = useLayout(unavailable, kinds);
    capture(controller);
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = controller;
    if (!loaded) return null;
    return <RouterProvider commands={commands} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
        dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
        <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden, openMenu: () => {} }}>
            <PageLinksProvider pageServer={pageServer}>
                <ViewEnvContext.Provider value={{ connection: { phase: "starting" } } as ViewEnvironment}>
                    <SidebarNav />
                    <PaneTiles />
                </ViewEnvContext.Provider>
            </PageLinksProvider>
        </WorkbenchContext.Provider>
    </RouterProvider>;
}

test("@core a sidebar page follows placement preferences, reuses tabs, and takes the place of the least recently used tab at capacity", async () => {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { value: {
        centerTabs: { max: MAX_TABS, projectMax: 1 },
        loadLayout: async () => undefined,
        saveLayout: () => {},
        loadPins: async () => ({ sessions: [], projects: [], pages: [] }),
        onEvent: () => () => {},
    } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    let root: Root | undefined;
    let controller!: LayoutController;
    try {
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(<Shell capture={(next) => { controller = next; }} />); });
        const row = container.querySelector('[data-extension-page="/x/vera.crow/board"]') as HTMLButtonElement;
        expect(row).not.toBeNull();
        expect(container.querySelector('[data-extension-page="/x/vera.artifacts/artifacts"]')).toBeNull();
        expect(container.querySelector('[data-page="library"]')).not.toBeNull();
        const tile = container.querySelector('[data-pane-tile="page:/x/vera.crow/board"]') as HTMLButtonElement;
        expect(tile).not.toBeNull();
        await act(async () => { tile.click(); });
        await act(async () => { tile.click(); });
        expect(controller.workbench.layout.panes.rightPane.tabs).toHaveLength(1);
        await act(async () => { controller.dispatch({ type: "closeTab", tab: controller.workbench.layout.panes.rightPane.active! }); });
        await act(async () => { row.click(); });
        const first = controller.workbench.layout.panes.rightPane.active!;
        expect(controller.workbench.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual([first]);
        expect(controller.workbench.layout.locations.rightPane.visible).toBe(true);
        await act(async () => { row.click(); });
        expect(controller.workbench.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual([first]);
        await act(async () => { controller.dispatch({ type: "moveTabToPane", tab: first, area: "center" }); });
        expect(controller.workbench.layout.pageAreas["/x/vera.crow/board"]).toBe("center");
        await act(async () => { controller.dispatch({ type: "closeTab", tab: first }); });
        await act(async () => { row.click(); });
        const second = controller.workbench.layout.panes.center.active!;
        expect(second).not.toBe(first);
        expect(controller.workbench.layout.panes.center.tabs.some((tab) => tab.id === second)).toBe(true);
        await act(async () => { controller.dispatch({ type: "closeTab", tab: second }); });
        // A tile opens the page in the pane it was clicked in, even when the page was last kept elsewhere.
        await act(async () => { tile.click(); });
        const forced = controller.workbench.layout.panes.rightPane;
        expect(forced.tabs.map((tab) => tab.container)).toEqual(["page:/x/vera.crow/board"]);
        await act(async () => { controller.dispatch({ type: "closeTab", tab: forced.active! }); });
        expect(controller.workbench.layout.pageAreas["/x/vera.crow/board"]).toBe("center");
        await act(async () => {
            while (controller.getWorkbench().layout.panes.center.tabs.length < MAX_TABS) {
                controller.dispatch({ type: "openTab", container: CORE_CONTAINERS.files, area: "center" });
            }
        });
        await act(async () => { row.click(); });
        const center = controller.workbench.layout.panes.center;
        expect(center.tabs).toHaveLength(MAX_TABS);
        expect(center.tabs.find((tab) => tab.id === center.active)?.container).toBe("page:/x/vera.crow/board");
        expect(controller.workbench.layout.panes.rightPane.tabs).toHaveLength(0);
        expect(controller.workbench.layout.pageAreas["/x/vera.crow/board"]).toBe("center");
    } finally {
        await act(async () => { root?.unmount(); });
        pageTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});

test("@core library pages leave the sidebar list and the Library entry shows only when one exists", async () => {
    const { libraryPages } = await import("../../clients/ui/src/pagepane/library.ts");
    const pages = [
        { extensionId: "vera.crow", pageId: "board", label: "Board", path: "/x/vera.crow/board", pane: true as const, shipped: true as const },
        { extensionId: "vera.artifacts", pageId: "artifacts", label: "Artifacts", path: "/x/vera.artifacts/artifacts", pane: true as const, place: "library" as const, shipped: true as const },
    ];
    expect(libraryPages(pages).map((page) => page.label)).toEqual(["Artifacts"]);
    expect(libraryPages([pages[0]!])).toEqual([]);
});
