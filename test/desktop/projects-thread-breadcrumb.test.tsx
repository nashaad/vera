import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import type { ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { openProjectThread } from "../../clients/ui/src/projects/open.ts";
import { ProjectViewSync } from "../../clients/ui/src/projects/ProjectViewSync.tsx";
import { clearProjectView, projectPanelState } from "../../clients/ui/src/projects/selection.ts";
import { loadProjects, resetProjects } from "../../clients/ui/src/projects/store.ts";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { ContentPane } from "../../clients/ui/src/workbench/ContentPane.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";

const COORDINATOR = "coordinator-1";
const THREAD = "thread-abcdefgh";

function project(): ProjectSummary {
    return {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 2,
        coordinator_count: 1,
        sessions: [
            { id: COORDINATOR, role: "coordinator" },
            { id: THREAD, role: "thread" },
        ],
    };
}

function threadRow(): SessionRow {
    return { id: THREAD, name: "Lookout", workspace: "", status: "idle", live: false, chat: false };
}

interface Fixture {
    readonly document: Window["document"];
    readonly controller: () => LayoutController;
    readonly openThread: () => Promise<void>;
    readonly node: (selector: string) => HTMLElement;
}

async function fixture(run: (fixture: Fixture) => Promise<void>, sync = false): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event,
        MouseEvent: window.MouseEvent, ResizeObserver: window.ResizeObserver, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: {
            loadLayout: async () => undefined, saveLayout: async () => {},
            loadSidebarSettings: async () => undefined, saveSidebarSettings: async () => {},
            loadPins: async () => ({ sessions: [], projects: [] }), savePins: async () => {},
            loadSessionTags: async () => ({ sessions: {}, recent: [], order: [] }), updateState: async () => undefined,
            projects: async () => ({ ok: true, value: { projects: [project()], total: 1, next_cursor: null } }),
            listArtifacts: async () => ({ ok: true, artifacts: [] }),
            onEvent: () => () => {},
        },
    });
    const rootNode = window.document.createElement("div");
    window.document.body.append(rootNode);
    const environment = {
        connection: { phase: "disconnected", sessionRows: [] },
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
    const hidden = new Set<string>();
    let controller!: LayoutController;
    function Harness() {
        controller = useLayout(hidden);
        if (!controller.loaded) return null;
        const workbench: WorkbenchApi = {
            layout: controller.layout,
            dispatch: controller.dispatch,
            run: controller.run,
            hidden,
            openMenu: () => {},
        };
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={controller.commands} loaded={controller.loaded} workbench={controller.workbench}
                restoredSessionId={controller.restoredSessionId} dispatchWorkbench={controller.dispatchWorkbench}
                getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
                <ViewEnvContext.Provider value={environment}>
                    {sync ? <ProjectViewSync /> : null}
                    <DragProvider><ContentPane area="center" /><ContentPane area="rightPane" /></DragProvider>
                </ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(rootNode as unknown as HTMLElement);
    const flush = async (): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const host = {
        get layout(): ResolvedLayout { return controller.layout; },
        dispatch: (action: LayoutAction) => controller.dispatch(action),
    };
    const openThread = async (): Promise<void> => {
        await act(async () => {
            openProjectThread(host, project(), { id: THREAD, role: "thread" },
                { get: (id) => id === THREAD ? threadRow() : undefined }, []);
        });
        await flush();
    };
    try {
        chatTabs.reset();
        clearProjectView();
        await act(async () => { root.render(<Harness />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller.loaded).toBe(true);
        if (sync) {
            await act(async () => loadProjects());
            await flush();
        }
        await run({
            document: window.document,
            controller: () => controller,
            openThread,
            node: (selector) => {
                const found = rootNode.querySelector(selector);
                expect(found).not.toBeNull();
                return found as unknown as HTMLElement;
            },
        });
    } finally {
        await act(async () => root.unmount());
        resetProjects();
        chatTabs.reset();
        clearProjectView();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

function rightPaneThreadTab(f: Fixture): string {
    const pane = f.controller().layout.panes.rightPane;
    const tab = pane.tabs.find((candidate) => chatTabs.get(candidate.id)?.agentId === THREAD);
    expect(tab).toBeDefined();
    return tab!.id;
}

beforeEach(() => {
    chatTabs.reset();
    clearProjectView();
    resetPins();
});
afterEach(() => {
    chatTabs.reset();
    clearProjectView();
    resetPins();
});

test("@core a project thread's Chat in the right pane shows a Threads breadcrumb that returns to the list", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const crumb = f.node(".project-breadcrumb");
        expect(crumb.closest('[data-location="rightPane"]')).not.toBeNull();
        expect(crumb.querySelector(".project-breadcrumb-link")?.textContent).toBe("Threads");
        expect(crumb.querySelector(".project-breadcrumb-sep")?.textContent).toBe(">");
        const title = crumb.querySelector(".project-breadcrumb-title") as HTMLElement;
        expect(title.textContent).toBe("Lookout");
        expect(title.title).toBe("Lookout");
        expect(f.document.querySelector(".project-back")).toBeNull();

        const tab = rightPaneThreadTab(f);
        await act(async () => {
            (f.node(".project-breadcrumb-link") as HTMLElement).click();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(projectPanelState()).toEqual({ coordinatorId: COORDINATOR, panel: "threads", baseTab: tab });
        expect(f.document.querySelector(".project-breadcrumb")).toBeNull();
        expect(f.document.querySelector('[data-project-panel="threads"]')).not.toBeNull();
    });
});

test("@core the breadcrumb is not drawn when the thread's Chat is in the center", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const tab = rightPaneThreadTab(f);
        await act(async () => {
            f.controller().dispatch({ type: "moveTabToPane", tab, area: "center" });
            f.controller().dispatch({ type: "activateTab", tab });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(f.controller().layout.panes.center.activeTab?.id).toBe(tab);
        expect(f.document.querySelector('[data-location="center"]')).not.toBeNull();
        expect(f.document.querySelector(".project-breadcrumb")).toBeNull();
        expect(f.document.querySelector(".project-follow-bar")).toBeNull();
    });
});

test("@core a chat that is not a thread of the open project has no breadcrumb", async () => {
    await fixture(async (f) => {
        await f.openThread();
        let outsider: string | undefined;
        await act(async () => {
            outsider = openChatTab({
                get layout() { return f.controller().layout; },
                dispatch: f.controller().dispatch,
            }, { kind: "session", agentId: "outside-session", title: "Elsewhere", folder: undefined, chat: false }, "rightPane");
            if (outsider !== undefined) f.controller().dispatch({ type: "activateTab", tab: outsider });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(outsider).toBeDefined();
        expect(f.document.querySelector(".project-breadcrumb")).toBeNull();
        expect(f.document.querySelector(".project-follow-bar")).toBeNull();
    });
});

test("@core the coordinator chat in the right pane keeps the Following line", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const coordinatorTab = f.controller().layout.panes.center.tabs
            .find((candidate) => chatTabs.get(candidate.id)?.agentId === COORDINATOR);
        expect(coordinatorTab).toBeDefined();
        await act(async () => {
            f.controller().dispatch({ type: "moveTabToPane", tab: coordinatorTab!.id, area: "rightPane" });
            f.controller().dispatch({ type: "activateTab", tab: coordinatorTab!.id });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(f.document.querySelector(".project-breadcrumb")).toBeNull();
        expect(f.node(".project-following").textContent).toContain("Following:");
    });
});

test("@core the Library puts the project's right pane away and Back brings it back", async () => {
    await fixture(async (f) => {
        const route = async (action: { type: "navigate"; route: { kind: "library" } } | { type: "back" }): Promise<void> => {
            await act(async () => {
                f.controller().dispatchWorkbench({ type: "router", action });
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
        };
        const paneShown = (): boolean => f.controller().layout.locations.rightPane.visible;
        await f.openThread();
        const tab = rightPaneThreadTab(f);
        expect(paneShown()).toBe(true);
        expect(f.document.querySelector(".project-breadcrumb")).not.toBeNull();
        expect(f.document.querySelector("[data-project-tab]")).not.toBeNull();

        await route({ type: "navigate", route: { kind: "library" } });
        expect(paneShown()).toBe(false);

        // A pane opened again beside the Library stays open and carries nothing fixed to the project.
        await act(async () => {
            f.controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(paneShown()).toBe(true);
        expect(f.document.querySelector(".project-breadcrumb")).toBeNull();
        expect(f.document.querySelector("[data-project-tab]")).toBeNull();
        await act(async () => {
            f.controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: false });
        });

        await route({ type: "back" });
        expect(paneShown()).toBe(true);
        expect(f.controller().layout.panes.rightPane.activeTab?.id).toBe(tab);
        expect(f.document.querySelector(".project-breadcrumb")).not.toBeNull();
        expect(f.document.querySelector("[data-project-tab]")).not.toBeNull();
    }, true);
});
