import { expect, test } from "bun:test";
import { act, useState } from "react";

import { installDOM } from "../dom.ts";
import { LAYOUT_COMMANDS } from "../../clients/ui/src/commands/layout-commands.ts";
import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageKindId, pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { NOTES_PAGE } from "../../clients/ui/src/overlays/search-open.ts";
import { HomePage } from "../../clients/ui/src/pages/HomePage.tsx";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { ServedPage, ServedPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { listenForPageShow, type PageShowQuery } from "../../clients/ui/src/views/page-show.ts";
import { ContentPane } from "../../clients/ui/src/workbench/ContentPane.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";

const kind = pageKindId(NOTES_PAGE);
const registry: RegistrySnapshot = {
    containers: [{ id: kind, title: "Notes", icon: "page", location: "rightPane", maxTabs: 3 }],
    views: [{ id: kind, title: "Notes", container: kind }],
};
const notesPage: ServedPage = { path: NOTES_PAGE, label: "Notes", pane: true, preferredArea: "center" };
const pageServer = (pages: readonly ServedPage[]): ServedPagesAnswer => ({ ok: true, url: "http://127.0.0.1:8090/", pages });

interface Fixture {
    readonly root: HTMLElement;
    readonly click: (selector: string) => Promise<void>;
    readonly actions: readonly LayoutAction[];
}

async function withAct(run: () => Promise<void>): Promise<void> {
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    try {
        await run();
    } finally {
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    }
}

async function homeFixture(run: (f: Fixture) => Promise<void>, pages: readonly ServedPage[] = [notesPage]): Promise<void> {
    const restore = installDOM();
    await withAct(async () => {
        const element = document.createElement("div");
        document.body.append(element);
        const actions: LayoutAction[] = [];
        function Harness() {
            const [layout, setLayout] = useState(defaultLayout);
            const dispatch = (action: LayoutAction): void => {
                actions.push(action);
                setLayout((state) => reduceLayout(state, action, registry));
            };
            const api: WorkbenchApi = {
                layout: resolveLayout(layout, registry), dispatch, run: () => {},
                hidden: new Set(), openMenu: () => {}, centerPage: undefined,
            };
            return <WorkbenchContext.Provider value={api}>
                <PageLinksProvider pageServer={pageServer(pages)}><HomePage platform="darwin" /></PageLinksProvider>
            </WorkbenchContext.Provider>;
        }
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(element);
        try {
            await act(async () => root.render(<Harness />));
            await run({
                root: element,
                actions,
                click: async (selector) => {
                    const button = element.querySelector<HTMLButtonElement>(selector);
                    expect(button).not.toBeNull();
                    await act(async () => button!.click());
                },
            });
        } finally {
            await act(async () => root.unmount());
            element.remove();
        }
    });
    restore();
}

async function paneFixture(run: (f: { readonly root: HTMLElement }) => Promise<void>): Promise<void> {
    const restore = installDOM();
    const previousResize = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
        configurable: true,
        writable: true,
        value: class { observe() {} unobserve() {} disconnect() {} },
    });
    await withAct(async () => {
        const element = document.createElement("div");
        document.body.append(element);
        Object.defineProperty(window, "veraDesktop", {
            configurable: true,
            value: {
                loadLayout: async () => undefined, saveLayout: async () => {}, onEvent: () => () => {},
                loadSidebarSettings: async () => undefined, loadPins: async () => undefined, savePins: async () => {},
                loadSessionTags: async () => ({ sessions: {}, recent: [], order: [] }), updateState: async () => undefined,
            },
        });
        const environment = { connection: { phase: "disconnected", sessionRows: [] }, refreshSessions: () => {} } as unknown as ViewEnvironment;
        const kinds = pageKinds([notesPage]);
        const hidden = new Set<string>();
        let controller!: LayoutController;
        function Contents() {
            return <>
                <ContentPane area="center" platform="darwin" />
                <ContentPane area="rightPane" platform="darwin" />
            </>;
        }
        function Harness() {
            controller = useLayout(hidden, kinds);
            const workbench: WorkbenchApi = { layout: controller.layout, dispatch: controller.dispatch, run: controller.run, hidden, openMenu: () => {} };
            return <WorkbenchContext.Provider value={workbench}>
                <RouterProvider commands={controller.commands} loaded={controller.loaded}
                    workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
                    dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
                    <ViewEnvContext.Provider value={environment}><DragProvider>
                        <PageLinksProvider pageServer={pageServer([notesPage])}><Contents /></PageLinksProvider>
                    </DragProvider></ViewEnvContext.Provider>
                </RouterProvider>
            </WorkbenchContext.Provider>;
        }
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(element);
        try {
            await act(async () => { root.render(<Harness />); await Promise.resolve(); await Promise.resolve(); });
            await act(async () => {
                for (const tab of [...controller.layout.panes.center.tabs]) controller.dispatch({ type: "closeTab", tab: tab.id });
            });
            await run({ root: element });
        } finally {
            await act(async () => root.unmount());
            element.remove();
        }
    });
    if (previousResize === undefined) Reflect.deleteProperty(globalThis, "ResizeObserver");
    else Object.defineProperty(globalThis, "ResizeObserver", previousResize);
    restore();
}

test("@core New Chat keeps no Sidebar or Right pane rows and adds New note", async () => {
    await homeFixture(async ({ root }) => {
        expect(root.querySelector(".greeting")?.textContent).toBe("Where to, captain?");
        expect(root.querySelector(`[data-command="${LAYOUT_COMMANDS.toggleSidebar}"]`)).toBeNull();
        expect(root.querySelector(`[data-command="${LAYOUT_COMMANDS.toggleRightPane}"]`)).toBeNull();
        expect(root.querySelector(`[data-command="${LAYOUT_COMMANDS.togglePanel}"]`)).not.toBeNull();
        expect(root.querySelector("[data-new-note]")?.textContent).toContain("New note");
    });
});

test("@core New Chat hides New note when Notes is not served", async () => {
    await homeFixture(async ({ root }) => {
        expect(root.querySelector("[data-new-note]")).toBeNull();
    }, []);
});

test("@core New note opens Notes and asks it to start a note", async () => {
    await homeFixture(async ({ click, actions }) => {
        await click("[data-new-note]");
        const opened = actions.find((action): action is Extract<LayoutAction, { type: "openTab" }> => action.type === "openTab");
        expect(opened).toEqual(expect.objectContaining({ type: "openTab", area: "center" }));
        const seen: PageShowQuery[] = [];
        const stop = listenForPageShow(NOTES_PAGE, async (_id, query) => { seen.push(query); return true; }, opened?.tab);
        try {
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });
            expect(seen).toEqual([{ new: "1" }]);
        } finally {
            stop();
        }
    });
});

test("@core the empty center shows the New Chat screen and the right pane keeps its tiles", async () => {
    await paneFixture(async ({ root }) => {
        const center = root.querySelector('[data-location="center"]');
        const right = root.querySelector('[data-location="rightPane"]');
        expect(center?.querySelector(".greeting")?.textContent).toBe("Where to, captain?");
        expect(center?.querySelector(".home-composer")).not.toBeNull();
        expect(center?.querySelector("[data-new-note]")).not.toBeNull();
        expect(center?.querySelector("[data-pane-tiles]")).toBeNull();
        expect(right?.querySelector("[data-pane-tiles]")).not.toBeNull();
    });
});
