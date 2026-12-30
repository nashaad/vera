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
import { registerSidebarSessionCycle } from "../../clients/ui/src/views/sidebar-session-cycle.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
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
        // The center holds one tab, so the coordinator chat swaps into the right pane.
        const swapped = f.controller().layout.panes.rightPane.activeTab;
        expect(chatTabs.get(swapped!.id)?.agentId).toBe(COORDINATOR);
        expect(f.node(".project-following").textContent).toContain("Following:");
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

        await route({ type: "back" });
        expect(paneShown()).toBe(true);
        expect(f.controller().layout.panes.rightPane.activeTab?.id).toBe(tab);
        expect(f.document.querySelector(".project-breadcrumb")).not.toBeNull();
        expect(f.document.querySelector("[data-project-tab]")).not.toBeNull();
    }, true);
});

// The label of the entry the right pane's switcher marks as selected.
function shownPanelView(f: Fixture): string | null | undefined {
    return f.document.querySelector('[data-switcher="rightPane"] [role="tab"][aria-selected="true"]')
        ?.getAttribute("aria-label");
}

async function press(f: Fixture, command: string): Promise<void> {
    await act(async () => {
        f.controller().commands.execute(command);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

function sidebarCounter(): { readonly opened: () => number; readonly dispose: () => void } {
    let opened = 0;
    const dispose = registerSidebarSessionCycle({
        getTargets: () => [{ key: "session:other", open: () => { opened += 1; }, isCurrent: () => false }],
    });
    return { opened: () => opened, dispose };
}

async function clickContext(f: Fixture): Promise<void> {
    const context = f.node('[data-project-tab="context"]') as HTMLButtonElement;
    await act(async () => {
        context.focus();
        context.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

test("@core previous and next walk every view of a focused project panel and wrap", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const chat = shownPanelView(f);
        const sidebar = sidebarCounter();
        try {
            await clickContext(f);
            expect(shownPanelView(f)).toBe("Context");
            await press(f, "layout.nextTab");
            expect(shownPanelView(f)).toBe(chat);
            await press(f, "layout.nextTab");
            expect(shownPanelView(f)).toStartWith("Threads");
            await press(f, "layout.nextTab");
            expect(shownPanelView(f)).toBe("Context");
            await press(f, "layout.previousTab");
            expect(shownPanelView(f)).toStartWith("Threads");
            await press(f, "layout.previousTab");
            expect(shownPanelView(f)).toBe(chat);
            expect(sidebar.opened()).toBe(0);
            expect(f.controller().layout.panes.center.tabs).toHaveLength(1);
        } finally {
            sidebar.dispose();
        }
    });
});

test("@core a panel with one view ignores previous and next", async () => {
    await fixture(async (f) => {
        await act(async () => f.controller().dispatch({ type: "openTab", container: CORE_CONTAINERS.files, tab: "only", area: "rightPane" }));
        const sidebar = sidebarCounter();
        try {
            await act(async () => (f.node('[data-tab="only"]') as HTMLButtonElement).focus());
            await press(f, "layout.nextTab");
            await press(f, "layout.previousTab");
            expect(sidebar.opened()).toBe(0);
            expect(f.controller().layout.panes.rightPane.activeTab?.id).toBe("only");
        } finally {
            sidebar.dispose();
        }
    });
});

test("@core focusing the panel's own web view outranks an earlier focus in the center", async () => {
    await fixture(async (f) => {
        await f.openThread();
        await clickContext(f);
        const composer = f.document.createElement("textarea");
        f.node('[data-location="center"]').append(composer as unknown as Node);
        const sidebar = sidebarCounter();
        try {
            await act(async () => composer.focus());
            await press(f, "layout.focusRightPane");
            await press(f, "layout.nextTab");
            expect(shownPanelView(f)).not.toBe("Context");
            expect(sidebar.opened()).toBe(0);
        } finally {
            sidebar.dispose();
        }
    });
});

function rightPaneTabs(f: Fixture): readonly string[] {
    return f.controller().layout.panes.rightPane.tabs.map((tab) => tab.id);
}

function centerTabIds(f: Fixture): readonly string[] {
    return f.controller().layout.panes.center.tabs.map((tab) => tab.id);
}

test("@core close tab does nothing on Threads or Context and keeps the tab behind them", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const tabs = rightPaneTabs(f);
        const center = centerTabIds(f);
        for (const view of ["context", "threads"]) {
            await act(async () => (f.node(`[data-project-tab="${view}"]`) as HTMLButtonElement).click());
            await press(f, "layout.focusRightPane");
            await press(f, "layout.closeTab");
            await press(f, "layout.closeTab");
            expect(projectPanelState()?.panel).toBe(view as "context" | "threads");
            expect(f.document.querySelector(`[data-project-panel="${view}"]`)).not.toBeNull();
            expect(rightPaneTabs(f)).toEqual(tabs);
            expect(centerTabIds(f)).toEqual(center);
        }
    });
});

test("@core close tab with no pane focused never closes the tab under Threads or Context", async () => {
    await fixture(async (f) => {
        await f.openThread();
        await act(async () => f.controller().dispatch({ type: "openTab", container: CORE_CONTAINERS.files, tab: "covered", area: "rightPane" }));
        await act(async () => (f.node('[data-tab="covered"]') as HTMLButtonElement).click());
        const tabs = rightPaneTabs(f);
        for (const view of ["context", "threads"]) {
            await act(async () => (f.node(`[data-project-tab="${view}"]`) as HTMLButtonElement).click());
            await act(async () => {
                (f.document.activeElement as HTMLElement | null)?.blur();
                // Stands in for blank sidebar: a place outside both content panes.
                f.document.body.dispatchEvent(new f.document.defaultView!.Event("pointerdown", { bubbles: true }) as unknown as Event);
            });
            await press(f, "layout.closeTab");
            await press(f, "layout.closeTab");
            expect(rightPaneTabs(f)).toEqual(tabs);
            expect(projectPanelState()?.panel).toBe(view as "context" | "threads");
        }
    });
});

test("@core close tab on an opened thread returns to the thread list", async () => {
    await fixture(async (f) => {
        await act(async () => f.controller().dispatch({ type: "openTab", container: CORE_CONTAINERS.files, tab: "behind", area: "rightPane" }));
        await f.openThread();
        const thread = rightPaneThreadTab(f);
        const center = centerTabIds(f);
        await press(f, "layout.focusRightPane");
        await press(f, "layout.closeTab");
        expect(rightPaneTabs(f)).toEqual(["behind"]);
        expect(rightPaneTabs(f)).not.toContain(thread);
        expect(projectPanelState()?.panel).toBe("threads");
        expect(f.document.querySelector('[data-project-panel="threads"]')).not.toBeNull();
        // Pressing again is on the list, so the tab behind it stays.
        await press(f, "layout.closeTab");
        expect(rightPaneTabs(f)).toEqual(["behind"]);
        expect(centerTabIds(f)).toEqual(center);
        // The thread is only put away; it opens again from the list.
        await f.openThread();
        expect(f.node(".project-breadcrumb-title").textContent).toBe("Lookout");
    });
});

test("@core Close Tab with focus outside both panes returns an opened thread to the list", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const thread = rightPaneThreadTab(f);
        const center = centerTabIds(f);
        const sidebar = f.document.createElement("div");
        f.document.body.append(sidebar);
        await act(async () => {
            (f.document.activeElement as unknown as HTMLElement | null)?.blur();
            sidebar.dispatchEvent(new (f.document.defaultView!.Event)("pointerdown", { bubbles: true }));
        });
        await press(f, "layout.closeTab");
        expect(rightPaneTabs(f)).not.toContain(thread);
        expect(centerTabIds(f)).toEqual(center);
        expect(projectPanelState()?.panel).toBe("threads");
        expect(shownPanelView(f)).toBe("Threads, 1 thread");
        expect(f.document.querySelector('[data-project-panel="threads"]')).not.toBeNull();
        expect(f.document.querySelector(".project-breadcrumb")).toBeNull();
        // The thread is only put away; it opens again from the list.
        await f.openThread();
        expect(f.node(".project-breadcrumb-title").textContent).toBe("Lookout");
    });
});

test("@core Close Tab with focus outside both panes leaves the thread open when the center was used last", async () => {
    await fixture(async (f) => {
        await f.openThread();
        const thread = rightPaneThreadTab(f);
        await act(async () => f.controller().dispatch({ type: "activateTab", tab: centerTabIds(f)[0]! }));
        await act(async () => (f.document.activeElement as unknown as HTMLElement | null)?.blur());
        await press(f, "layout.closeTab");
        expect(rightPaneTabs(f)).toContain(thread);
        expect(projectPanelState()).toBeUndefined();
    });
});

test("@core close tab on an ordinary tab of a project's right pane closes it", async () => {
    await fixture(async (f) => {
        await f.openThread();
        await act(async () => f.controller().dispatch({ type: "openTab", container: CORE_CONTAINERS.files, tab: "files", area: "rightPane" }));
        await act(async () => (f.node('[data-tab="files"]') as HTMLButtonElement).click());
        const tabs = rightPaneTabs(f);
        await press(f, "layout.focusRightPane");
        await press(f, "layout.closeTab");
        expect(rightPaneTabs(f)).toEqual(tabs.filter((id) => id !== "files"));
    });
});
