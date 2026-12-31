import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useCallback, useRef, useState } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { NAVIGATION_COMMANDS } from "../../clients/ui/src/commands/navigation-commands.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { currentRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { ProjectViewSync } from "../../clients/ui/src/projects/ProjectViewSync.tsx";
import { ProjectPanel, ProjectTabButtons } from "../../clients/ui/src/projects/ProjectPane.tsx";
import { openProject, openProjectRow } from "../../clients/ui/src/projects/open.ts";
import { clearProjectView, followedProjectThread, projectViewState, useProjectPanel, useProjectView } from "../../clients/ui/src/projects/selection.ts";
import { resetProjects } from "../../clients/ui/src/projects/store.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { useWorkbench, WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const orphan: ProjectSummary = {
    id: "project-1",
    title: "Crow chart",
    created_at: 1,
    updated_at: 2,
    session_count: 2,
    coordinator_count: 0,
    sessions: [
        { id: "thread-1", role: "thread" },
        { id: "thread-2", role: "thread" },
    ],
};

const coordinated: ProjectSummary = {
    id: "project-2",
    title: "Star map",
    created_at: 1,
    updated_at: 2,
    session_count: 1,
    coordinator_count: 1,
    sessions: [{ id: "coordinator-1", role: "coordinator" }],
};

afterEach(() => {
    clearProjectView();
    chatTabs.reset();
    resetProjects();
});

// The right pane's fixed panel, driven by the same stores the app uses.
function PanelProbe() {
    const view = useProjectView();
    const panel = useProjectPanel(view?.coordinatorId);
    const workbench = useWorkbench();
    if (view === undefined || panel === undefined) return <div data-project-empty="true" />;
    return <>
        <ProjectTabButtons view={view} panel={panel.panel}
            activeTab={workbench.layout.panes.rightPane.activeTab?.id} open={true} />
        <ProjectPanel view={view} panel={panel.panel} />
    </>;
}

interface Mounted {
    readonly host: () => Parameters<typeof openProject>[0];
    readonly navigate: () => (route: Route) => void;
    readonly back: () => void;
    readonly runCommand: (id: string) => boolean;
    readonly state: () => WorkbenchState;
    readonly close: () => Promise<void>;
}

async function mountPanel(options: { readonly start?: WorkbenchState; readonly projects?: readonly ProjectSummary[] } = {}): Promise<Mounted> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        MouseEvent: window.MouseEvent,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        onEvent: () => () => {},
        projects: async () => ({ ok: true, value: { projects: [...(options.projects ?? [])], total: (options.projects ?? []).length, next_cursor: null } }),
        loadPins: async () => ({ sessions: [], projects: [] }),
        savePins: async () => {},
    } });
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    // A project's center holds one tab, and a route opened from one can land in the right pane.
    contributions.setCenterTabs({ max: 4, projectMax: 1, inProject: true });
    const registry = contributions.snapshot();
    const commands = new CommandRegistry();
    const environment = {
        connection: { phase: "attached", sessionRows: [] },
        refreshSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
    let latest: WorkbenchApi | undefined;
    let latestState: WorkbenchState | undefined;
    let latestNavigate: ((route: Route) => void) | undefined;
    let latestDispatch: ((action: WorkbenchAction) => void) | undefined;
    // The row handler needs the router's navigate, which only exists below RouterProvider.
    function NavigateProbe() {
        latestNavigate = useRouter().navigate;
        return null;
    }
    function Fixture() {
        const [state, setState] = useState(options.start ?? initialWorkbenchState());
        const current = useRef(state);
        const get = useCallback(() => current.current, []);
        const propose = useCallback((action: WorkbenchAction) =>
            reduceWorkbench(current.current, action, registry, chatTabs.snapshot()), []);
        const dispatch = useCallback((action: WorkbenchAction) => {
            current.current = propose(action);
            setState(current.current);
        }, [propose]);
        const layout = resolveLayout(state.layout, registry);
        const workbench: WorkbenchApi = {
            layout,
            dispatch: (action) => dispatch({ type: "layout", action }),
            run: () => {},
            hidden: new Set(),
            openMenu: () => {},
        };
        latest = workbench;
        latestState = state;
        latestDispatch = dispatch;
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={commands} loaded workbench={state} restoredSessionId={undefined}
                dispatchWorkbench={dispatch} getWorkbench={get} proposeWorkbench={propose}>
                <ViewEnvContext.Provider value={environment}>
                    <NavigateProbe />
                    <ProjectViewSync />
                    <PanelProbe />
                </ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => root.render(<Fixture />));
    return {
        host: () => ({
            get layout() { return latest!.layout; },
            dispatch: (action) => latest!.dispatch(action),
        }),
        navigate: () => {
            if (latestNavigate === undefined) throw new Error("The router did not render.");
            return latestNavigate;
        },
        back: () => latestDispatch!({ type: "router", action: { type: "back" } }),
        runCommand: (id) => commands.execute(id),
        state: () => latestState!,
        async close() {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

async function flush(ms: number): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

test("@core a coordinatorless project row opens its panel over Home from a session route", async () => {
    const start = initialWorkbenchState(undefined, { kind: "session", agentId: "elsewhere", title: "Elsewhere" });
    expect(currentRoute(start.router)).toMatchObject({ kind: "session" });
    const mounted = await mountPanel({ start });
    try {
        await act(async () => {
            openProjectRow({ ...mounted.host(), navigate: mounted.navigate() }, orphan, new Map());
        });
        await flush(30);
        expect(currentRoute(mounted.state().router)).toEqual({ kind: "home" });
        const center = mounted.state().layout.panes.center;
        const active = center.tabs.find((tab) => tab.id === center.active);
        expect(active?.route).toEqual({ kind: "home" });
        expect(document.querySelector("[data-project-tab=\"threads\"]")).not.toBeNull();
        expect(document.querySelector("[data-project-tab=\"context\"]")).not.toBeNull();
    } finally {
        await mounted.close();
    }
});

test("@core a project without a coordinator keeps its panel and opens a thread", async () => {
    const mounted = await mountPanel();
    try {
        await act(async () => {
            openProject(mounted.host(), orphan, new Map());
        });
        await flush(30);
        expect(document.querySelector("[data-project-tab=\"threads\"]")).not.toBeNull();
        expect(document.querySelector("[data-project-tab=\"context\"]")).not.toBeNull();
        expect(document.querySelector("[data-thread=\"thread-1\"]")).not.toBeNull();

        const row = document.querySelector("[data-thread=\"thread-1\"] .thread-row-main") as HTMLElement | null;
        expect(row).not.toBeNull();
        await act(async () => row!.click());
        await flush(30);
        expect(followedProjectThread()).toMatchObject({ coordinatorId: "project-1", threadId: "thread-1" });
        const tabs = mounted.state().layout.panes.rightPane.tabs;
        expect(tabs.some((tab) => chatTabs.get(tab.id)?.agentId === "thread-1" || tab.session?.agentId === "thread-1")).toBe(true);
    } finally {
        await mounted.close();
    }
});

test("project tabs carry their icons and the Threads count badge", async () => {
    const mounted = await mountPanel();
    try {
        await act(async () => {
            openProject(mounted.host(), orphan, new Map());
        });
        await flush(30);
        const threads = document.querySelector("[data-project-tab=\"threads\"]");
        const context = document.querySelector("[data-project-tab=\"context\"]");
        expect(threads?.querySelector(".project-tab-icon")).not.toBeNull();
        expect(threads?.querySelector(".project-tab-count")?.textContent).toBe("2");
        expect(threads?.getAttribute("aria-label")).toBe("Threads, 2 threads");
        expect(context?.querySelector(".project-tab-icon")).not.toBeNull();
        expect(context?.querySelector(".project-tab-count")).toBeNull();
    } finally {
        await mounted.close();
    }
});

test("@core a project without a coordinator comes back from the Library by Back and by its row", async () => {
    const mounted = await mountPanel();
    const openRow = async (): Promise<void> => {
        await act(async () => openProjectRow({ ...mounted.host(), navigate: mounted.navigate() }, orphan, new Map()));
        await flush(30);
    };
    const openLibrary = async (): Promise<void> => {
        await act(async () => mounted.navigate()({ kind: "library" }));
        await flush(30);
        expect(currentRoute(mounted.state().router)).toEqual({ kind: "library" });
        expect(mounted.state().layout.locations.rightPane.visible).toBe(false);
    };
    const expectProject = (): void => {
        expect(currentRoute(mounted.state().router)).toEqual({ kind: "home" });
        expect(mounted.state().layout.locations.rightPane.visible).toBe(true);
        expect(document.querySelector("[data-project-tab=\"threads\"]")).not.toBeNull();
    };
    try {
        await openRow();
        expectProject();

        await openLibrary();
        await act(async () => mounted.back());
        await flush(30);
        expectProject();

        await openLibrary();
        await openRow();
        expectProject();
    } finally {
        await mounted.close();
    }
});

test("@core New Chat leaves a project without a coordinator that is already on Home", async () => {
    const mounted = await mountPanel();
    try {
        await act(async () => openProjectRow({ ...mounted.host(), navigate: mounted.navigate() }, orphan, new Map()));
        await flush(30);
        expect(projectViewState()).toBeDefined();
        expect(document.querySelector("[data-project-tab=\"threads\"]")).not.toBeNull();

        await act(async () => { mounted.runCommand(NAVIGATION_COMMANDS.newChat); });
        await flush(30);
        expect(projectViewState()).toBeUndefined();
        expect(document.querySelector("[data-project-tab=\"threads\"]")).toBeNull();
        expect(currentRoute(mounted.state().router)).toEqual({ kind: "home" });
        const center = mounted.state().layout.panes.center;
        expect(center.tabs.find((tab) => tab.id === center.active)?.route).toEqual({ kind: "home" });
    } finally {
        await mounted.close();
    }
});

test("@core New Chat from a project chat returns the center to Home and leaves the project", async () => {
    const mounted = await mountPanel({ projects: [coordinated] });
    try {
        await act(async () => {
            openProjectRow({ ...mounted.host(), navigate: mounted.navigate() }, coordinated, new Map());
        });
        await flush(30);
        expect(currentRoute(mounted.state().router)).toMatchObject({ kind: "session", agentId: "coordinator-1" });
        expect(projectViewState()).toBeDefined();
        expect(document.querySelector("[data-project-tab=\"threads\"]")).not.toBeNull();

        await act(async () => { mounted.runCommand(NAVIGATION_COMMANDS.newChat); });
        await flush(30);
        expect(currentRoute(mounted.state().router)).toEqual({ kind: "home" });
        const center = mounted.state().layout.panes.center;
        expect(center.tabs.find((tab) => tab.id === center.active)?.route).toEqual({ kind: "home" });
        expect(projectViewState()).toBeUndefined();
        expect(document.querySelector("[data-project-tab=\"threads\"]")).toBeNull();
    } finally {
        await mounted.close();
    }
});
