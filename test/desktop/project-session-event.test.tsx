import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useCallback, useRef, useState } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { ProjectViewSync } from "../../clients/ui/src/projects/ProjectViewSync.tsx";
import { eventThreadTitles, resetProjects } from "../../clients/ui/src/projects/store.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { subscribeProjectChanged } from "../../clients/ui/src/projects/projectChanges.ts";
import { projectChanged, projectSessionAdded } from "../../clients/ui/src/session/wire.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

afterEach(() => resetProjects());

test("@core project_session_added parses only with a project, a session and its title", () => {
    expect(projectSessionAdded(JSON.stringify({
        type: "project_session_added",
        project_id: "project-1",
        session_id: "thread-1",
        title: "Crow fix",
    }))).toEqual({ projectId: "project-1", sessionId: "thread-1", title: "Crow fix" });
    expect(projectSessionAdded(JSON.stringify({
        type: "session_title",
        agent_id: "project-1",
        title: "project_session_added",
    }))).toBeUndefined();
    expect(projectSessionAdded(JSON.stringify({
        type: "project_session_added",
        project_id: "",
        session_id: "thread-1",
        title: "Crow fix",
    }))).toBeUndefined();
    expect(projectSessionAdded(JSON.stringify({
        type: "project_session_added",
        project_id: "project-1",
        title: "Crow fix",
    }))).toBeUndefined();
    expect(projectSessionAdded(JSON.stringify({
        type: "project_session_added",
        project_id: "project-1",
        session_id: "thread-1",
    }))).toBeUndefined();
    expect(projectSessionAdded(JSON.stringify({
        type: "project_session_added",
        project_id: "project-1",
        session_id: "thread-1",
        title: "",
    }))).toBeUndefined();
    expect(projectSessionAdded('{"type":"project_session_added"')).toBeUndefined();
});

interface MountedSync {
    readonly emit: (event: DesktopEvent) => void;
    readonly lists: () => number;
    readonly close: () => Promise<void>;
}

function frame(text: string): DesktopEvent {
    return { type: "session_frame", pane: "main", agentId: "coordinator-1", text };
}

async function mountProjectSync(): Promise<MountedSync> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const listeners = new Set<(event: DesktopEvent) => void>();
    let lists = 0;
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        onEvent: (listener: (event: DesktopEvent) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        loadPins: async () => ({ sessions: [], projects: [], pages: [] }),
        projects: async (name: string) => {
            if (name === "list") lists += 1;
            return { ok: true, value: { projects: [] as ProjectSummary[], total: 0, next_cursor: null } };
        },
    } });
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const registry = contributions.snapshot();
    const commands = new CommandRegistry();
    const environment = {
        connection: { phase: "attached", sessionRows: [] },
        refreshSessions: () => {},
        listAgents: async () => ({}),
    } as unknown as ViewEnvironment;
    function Fixture() {
        const [state, setState] = useState(initialWorkbenchState());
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
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={commands} loaded workbench={state} restoredSessionId={undefined}
                dispatchWorkbench={dispatch} getWorkbench={get} proposeWorkbench={propose}>
                <ViewEnvContext.Provider value={environment}>
                    <ProjectViewSync />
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
        emit: (event) => {
            for (const listener of listeners) listener(event);
        },
        lists: () => lists,
        async close() {
            await act(async () => root.unmount());
            chatTabs.reset();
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

test("@core a project session frame through the bridge reloads the project list once", async () => {
    const mounted = await mountProjectSync();
    try {
        // The window-level project list loads once when the sync mounts; frames count from there.
        await flush(0);
        const baseline = mounted.lists();
        await act(async () => mounted.emit(frame(JSON.stringify({ type: "session_title", title: "Crow chart" }))));
        await flush(80);
        expect(mounted.lists()).toBe(baseline);
        expect(eventThreadTitles().size).toBe(0);

        await act(async () => mounted.emit(frame(JSON.stringify({
            type: "project_session_added",
            project_id: "project-1",
            session_id: "thread-1",
            title: "Crow fix",
        }))));
        await flush(80);
        expect(mounted.lists()).toBe(baseline + 1);
        expect(eventThreadTitles().get("thread-1")).toBe("Crow fix");

        await act(async () => mounted.emit(frame(JSON.stringify({
            type: "project_session_added",
            project_id: "project-1",
            session_id: "thread-2",
            title: "Gate fix",
        }))));
        await flush(80);
        expect(mounted.lists()).toBe(baseline + 2);
    } finally {
        await mounted.close();
    }
});

test("@core project_changed parses only with a project and a known change", () => {
    expect(projectChanged(JSON.stringify({ type: "project_changed", project_id: "project-1", change: "description" })))
        .toEqual({ projectId: "project-1", change: "description" });
    expect(projectChanged(JSON.stringify({ type: "project_changed", project_id: "project-1", change: "title" })))
        .toEqual({ projectId: "project-1", change: "title" });
    expect(projectChanged(JSON.stringify({ type: "project_changed", project_id: "", change: "title" }))).toBeUndefined();
    expect(projectChanged(JSON.stringify({ type: "project_changed", project_id: "project-1", change: "colour" }))).toBeUndefined();
    expect(projectChanged(JSON.stringify({ type: "project_changed", project_id: "project-1" }))).toBeUndefined();
    expect(projectChanged('{"type":"project_changed"')).toBeUndefined();
});

test("@core a project_changed frame reaches the project's readers and reloads titles only", async () => {
    const seen: string[] = [];
    const stop = subscribeProjectChanged("project-1", () => seen.push("project-1"));
    const mounted = await mountProjectSync();
    try {
        await flush(0);
        const baseline = mounted.lists();
        await act(async () => mounted.emit(frame(JSON.stringify({
            type: "project_changed",
            project_id: "project-1",
            change: "description",
        }))));
        await flush(80);
        expect(seen).toEqual(["project-1"]);
        expect(mounted.lists()).toBe(baseline);

        await act(async () => mounted.emit(frame(JSON.stringify({
            type: "project_changed",
            project_id: "project-1",
            change: "title",
        }))));
        await flush(80);
        expect(seen).toEqual(["project-1", "project-1"]);
        expect(mounted.lists()).toBe(baseline + 1);
    } finally {
        stop();
        await mounted.close();
    }
});
