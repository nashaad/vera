import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import type { LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { NO_SESSION_TAGS } from "../../clients/ui/src/protocol/session-tags.ts";
import { openProject } from "../../clients/ui/src/projects/open.ts";
import { ProjectViewSync } from "../../clients/ui/src/projects/ProjectViewSync.tsx";
import { clearProjectView, projectPanelState, projectViewState } from "../../clients/ui/src/projects/selection.ts";
import { resetProjects } from "../../clients/ui/src/projects/store.ts";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { resetSessionTags } from "../../clients/ui/src/state/useSessionTags.ts";
import { SessionsView } from "../../clients/ui/src/views/SessionsView.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { CenterContentTitle } from "../../clients/ui/src/workbench/ContentControls.tsx";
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

function sessionRow(id: string, name: string): SessionRow {
    return { id, name, workspace: "", status: "idle", live: false, chat: false };
}

interface Fixture {
    readonly document: Window["document"];
    readonly root: HTMLElement;
    readonly controller: () => LayoutController;
    readonly dispatch: (action: LayoutAction) => Promise<void>;
}

async function fixture(run: (f: Fixture) => Promise<void>): Promise<void> {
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
            loadSessionTags: async () => NO_SESSION_TAGS, saveSessionTags: async () => {},
            updateSessionTag: async () => NO_SESSION_TAGS,
            listArtifacts: async () => ({ ok: true, artifacts: [] }),
            onEvent: () => () => {},
            projects: async (name: string, payload: Record<string, unknown>) => {
                if (name === "get") {
                    return { ok: true, value: { ...project(), ask: "", values: {} } };
                }
                void payload;
                return { ok: true, value: { projects: [project()], total: 1, next_cursor: null } };
            },
        },
    });
    const rootNode = window.document.createElement("div");
    window.document.body.append(rootNode);
    const environment = {
        connection: { phase: "attached", sessionRows: [sessionRow(COORDINATOR, "Crow chart"), sessionRow(THREAD, "Lookout")] },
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
                    {controller.layout.locations.sidebar.visible ? <SessionsView visible /> : null}
                    <ProjectViewSync />
                    <DragProvider>
                        <header className="titlebar"><CenterContentTitle title="Center" /></header>
                        <ContentPane area="center" /><ContentPane area="rightPane" />
                    </DragProvider>
                </ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(rootNode as unknown as HTMLElement);
    const flush = async (): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    const dispatch = async (action: LayoutAction): Promise<void> => {
        await act(async () => {
            controller.dispatch(action);
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    };
    try {
        chatTabs.reset();
        pageTabs.reset();
        clearProjectView();
        resetPins();
        resetSessionTags();
        await act(async () => { root.render(<Harness />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller.loaded).toBe(true);
        await flush();
        await run({
            document: window.document,
            root: rootNode as unknown as HTMLElement,
            controller: () => controller,
            dispatch,
        });
    } finally {
        await act(async () => root.unmount());
        resetProjects();
        chatTabs.reset();
        pageTabs.reset();
        clearProjectView();
        resetPins();
        resetSessionTags();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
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

test("@core hiding the sidebar keeps the project view, its center policy and its Threads panel", async () => {
    await fixture(async (f) => {
        await act(async () => {
            openProject(
                { get layout() { return f.controller().layout; }, dispatch: f.controller().dispatch },
                project(),
                new Map(),
                [project()],
            );
            f.controller().dispatchWorkbench({ type: "router", action: { type: "navigate", route: { kind: "session", agentId: COORDINATOR, title: "Crow chart" } } });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(projectViewState()?.coordinatorId).toBe(COORDINATOR);
        expect(projectPanelState()?.panel).toBe("threads");
        expect(f.controller().layout.centerLimit).toBe(1);
        expect(f.root.querySelector('[data-project-panel="threads"]')).not.toBeNull();
        expect(f.root.querySelector('[data-location="center"] .switcher')).toBeNull();
        expect(f.root.querySelector('[data-location="rightPane"] .switcher')).not.toBeNull();

        await f.dispatch({ type: "toggleLocation", location: "sidebar" });

        expect(f.controller().layout.locations.sidebar.visible).toBe(false);
        expect(projectViewState()?.coordinatorId).toBe(COORDINATOR);
        expect(projectPanelState()?.panel).toBe("threads");
        expect(f.controller().layout.centerLimit).toBe(1);
        expect(f.root.querySelector('[data-project-panel="threads"]')).not.toBeNull();
        expect(f.root.querySelector('[data-project-tab="threads"]')?.getAttribute("data-active")).toBe("true");
        expect(f.root.querySelector('[data-location="center"] .switcher')).toBeNull();
    });
});

test("an open project shows its icon and name in the center header and icons on the panel tabs", async () => {
    await fixture(async (f) => {
        await act(async () => {
            openProject(
                { get layout() { return f.controller().layout; }, dispatch: f.controller().dispatch },
                project(),
                new Map(),
                [project()],
            );
            f.controller().dispatchWorkbench({ type: "router", action: { type: "navigate", route: { kind: "session", agentId: COORDINATOR, title: "Crow chart" } } });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        const heading = f.root.querySelector(".titlebar-project-title");
        expect(heading).not.toBeNull();
        expect(heading?.querySelector(".titlebar-project-tile .titlebar-project-glyph")).not.toBeNull();
        expect(heading?.querySelector(".titlebar-project-name")?.textContent).toBe("Crow chart");
        expect(f.root.querySelector('.titlebar-title:not(.titlebar-project-title)')).toBeNull();

        const threads = f.root.querySelector('[data-project-tab="threads"]');
        expect(threads?.querySelector(".project-tab-icon")).not.toBeNull();
        expect(threads?.querySelector(".project-tab-count")?.textContent).toBe("1");
        expect(f.root.querySelector('[data-project-tab="context"] .project-tab-icon')).not.toBeNull();
        expect(f.root.querySelector('[data-project-tab="context"] .project-tab-count')).toBeNull();
    });
});

test("@core collapsing Projects numbers and cycles the coordinator but not its threads", async () => {
    await fixture(async (f) => {
        const collapse = f.root.querySelector<HTMLElement>('[aria-label="Collapse Projects"]')!;
        await act(async () => { collapse.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
        const numbered = (id: string): boolean => f.root.querySelector(`[data-session="${id}"]`)!.closest("[data-shortcut-slot]") !== null;
        expect(numbered(COORDINATOR)).toBe(true);
        expect(numbered(THREAD)).toBe(false);
        // Two steps over a list that holds only the coordinator stay on it.
        for (let step = 0; step < 2; step += 1) {
            await act(async () => {
                f.controller().commands.execute("layout.nextTab");
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            expect(f.root.querySelector(`[data-session="${THREAD}"]`)!.getAttribute("aria-current")).toBeNull();
        }
    });
});
