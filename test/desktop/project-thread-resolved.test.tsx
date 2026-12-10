import { afterEach, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement, useEffect, type ReactNode } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import type { LocationId } from "../../clients/ui/src/layout/model.ts";
import type { ResolvedLayout, ResolvedLocation } from "../../clients/ui/src/layout/resolve.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { ProjectFollowBar } from "../../clients/ui/src/projects/ProjectPane.tsx";
import { resetProjectRecord, useProjectRecord } from "../../clients/ui/src/projects/record.ts";
import { clearProjectView, selectProjectView, type ProjectView } from "../../clients/ui/src/projects/selection.ts";
import { ThreadsPanel } from "../../clients/ui/src/projects/ThreadsPanel.tsx";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { Conversation } from "../../clients/ui/src/session/Conversation.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { ThreadResolvedBar } from "../../clients/ui/src/session/ThreadResolvedBar.tsx";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

interface Mounted {
    readonly document: Window["document"];
    readonly node: (selector: string) => HTMLElement;
    readonly mount: (element: ReactNode) => Promise<void>;
    readonly click: (selector: string) => Promise<void>;
}

async function mounted(run: (mounted: Mounted) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event,
        MouseEvent: window.MouseEvent, localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
        ResizeObserver: window.ResizeObserver, MutationObserver: window.MutationObserver,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: {
            loadPins: async () => ({ sessions: [], projects: [] }),
            savePins: async () => {},
            saveSidebarSettings: async () => {},
        },
    });
    const rootNode = window.document.createElement("div");
    window.document.body.append(rootNode);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(rootNode as unknown as HTMLElement);
    const flush = async (): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };
    try {
        await run({
            document: window.document,
            node: (selector) => {
                const found = rootNode.querySelector(selector);
                expect(found).not.toBeNull();
                return found as unknown as HTMLElement;
            },
            mount: async (element) => {
                await act(async () => { root.render(element); });
                await flush();
            },
            click: async (selector) => {
                await act(async () => {
                    const found = rootNode.querySelector(selector);
                    expect(found).not.toBeNull();
                    (found as unknown as HTMLElement).click();
                });
                await flush();
            },
        });
    } finally {
        await act(async () => root.unmount());
        clearProjectView();
        resetProjectRecord();
        resetPins();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

function project(): ProjectSummary {
    return {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 3,
        coordinator_count: 1,
        sessions: [
            { id: "coordinator-1", role: "coordinator" },
            { id: "thread-1", role: "thread" },
            { id: "thread-2", role: "thread" },
        ],
    };
}

function row(id: string, name: string): SessionRow {
    return {
        id,
        name,
        workspace: "",
        status: "idle",
        live: false,
        chat: false,
    };
}

function view(): ProjectView {
    return { project: project(), coordinatorId: "coordinator-1" };
}

function recordWithResolvedThread(resolved: readonly string[] = ["thread-1"]): unknown {
    const threads = ["thread-1", "thread-2"].map((id) => ({
        id, role: "thread", values: {}, ...(resolved.includes(id) ? { resolved: true } : {}),
    }));
    return {
        schema_version: 1,
        id: "project-1",
        title: "Crow chart",
        ask: "",
        folders: [],
        created_at: 1,
        updated_at: 2,
        sessions: [{ id: "coordinator-1", role: "coordinator", values: {} }, ...threads],
        values: {},
    };
}

function threadRow(id: string, status: SessionRow["status"], updatedAt?: number): SessionRow {
    return { id, name: id, workspace: "", status, live: status === "working" || status === "waiting", chat: false, updatedAt };
}

function environment(rows: readonly SessionRow[]): ViewEnvironment {
    return {
        connection: { phase: "attached", sessionRows: rows },
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
}

function emptyLocation(id: LocationId): ResolvedLocation {
    return { id, visible: false, size: 0, containers: [], tabs: [], activeTab: undefined, all: [], active: undefined };
}

function emptyLayout(): ResolvedLayout {
    return {
        arcGroupCollapsed: false,
        locations: {
            sidebar: emptyLocation("sidebar"),
            rightPane: emptyLocation("rightPane"),
            panel: emptyLocation("panel"),
        },
        containers: [],
        panes: {
            center: { tabs: [], activeTab: undefined },
            rightPane: { tabs: [], activeTab: undefined },
        },
        pageAreas: {},
        paneTotals: { center: 0, rightPane: 0 },
        tabTotal: 0,
        recentTabs: [],
        centerTabs: undefined,
        centerLimit: 1,
    };
}

// Records each committed resolved map so a test can prove a mark never briefly disappeared.
function RecordProbe({ snapshots }: { readonly snapshots: string[] }): null {
    const record = useProjectRecord("project-1");
    const state = record.status === "ready"
        ? `ready:${[...(record.resolved ?? new Map<string, boolean>()).keys()].sort().join(",")}`
        : record.status;
    useEffect(() => {
        snapshots.push(state);
    }, [snapshots, state]);
    return null;
}

beforeEach(() => {
    resetProjectRecord();
    resetPins();
});
afterEach(() => {
    clearProjectView();
    resetProjectRecord();
    resetPins();
});

test("@core the breadcrumb shows Resolve only for a known unresolved thread", async () => {
    await mounted(async (m) => {
        const answers: string[] = [];
        const bar = (resolved: boolean, resolvedKnown: boolean): ReactNode => createElement(ProjectFollowBar, {
            view: view(),
            threadId: "thread-1",
            title: "Lookout",
            following: "Coordinator",
            resolved,
            resolvedKnown,
            onResolve: () => answers.push("resolve"),
            onBack: () => answers.push("back"),
        });

        await m.mount(bar(false, false));
        expect(m.document.querySelector(".project-breadcrumb-resolve")).toBeNull();

        await m.mount(bar(true, true));
        expect(m.document.querySelector(".project-breadcrumb-resolve")).toBeNull();

        await m.mount(bar(false, true));
        const button = m.node(".project-breadcrumb-resolve");
        expect(button.closest(".project-breadcrumb")).not.toBeNull();
        expect(button.textContent).toBe("Resolve");
        await m.click(".project-breadcrumb-resolve");
        expect(answers).toEqual(["resolve"]);
    });
});

test("@core the resolved banner names the thread state and Reopen asks to reopen", async () => {
    await mounted(async (m) => {
        const answers: string[] = [];
        await m.mount(createElement(ThreadResolvedBar, { reopening: false, onReopen: () => answers.push("reopen") }));
        const banner = m.node(".thread-resolved-bar");
        expect(banner.getAttribute("role")).toBe("status");
        expect(banner.textContent).toContain("This thread is resolved. Send a message to reopen it.");
        expect(m.node(".thread-resolved-reopen").textContent).toBe("Reopen");
        await m.click(".thread-resolved-reopen");
        expect(answers).toEqual(["reopen"]);

        await m.mount(createElement(ThreadResolvedBar, { reopening: true, onReopen: () => answers.push("again") }));
        expect((m.node(".thread-resolved-reopen") as HTMLButtonElement).disabled).toBe(true);
    });
});

test("@core the Threads list marks a resolved row and leaves other rows unmarked", async () => {
    await mounted(async (m) => {
        const threads = [row("thread-1", "Lookout"), row("thread-2", "Harbor")];
        const record = {
            schema_version: 1,
            id: "project-1",
            title: "Crow chart",
            ask: "",
            folders: [],
            created_at: 1,
            updated_at: 2,
            sessions: [
                { id: "coordinator-1", role: "coordinator", values: {} },
                { id: "thread-1", role: "thread", values: {}, resolved: true },
                { id: "thread-2", role: "thread", values: {} },
            ],
            values: {},
        };
        (window as unknown as { veraDesktop: Record<string, unknown> }).veraDesktop.projects =
            async () => ({ ok: true, value: record });

        const environment = {
            connection: { phase: "attached", sessionRows: threads },
            refreshSessions: () => {},
            showMoreSessions: () => {},
            listAgents: async () => ({}),
            getWorkRows: async () => ({ sessions: {} }),
        } as unknown as ViewEnvironment;
        const workbench = { openMenu: () => {} } as unknown as WorkbenchApi;

        await m.mount(createElement(ViewEnvContext.Provider, { value: environment },
            createElement(WorkbenchContext.Provider, { value: workbench },
                createElement(ThreadsPanel, { project: project() }))));

        const marked = m.node('[data-thread="thread-1"]');
        const mark = marked.querySelector(".thread-resolved-mark");
        expect(mark).not.toBeNull();
        expect(mark?.getAttribute("aria-label")).toBe("Resolved");
        expect(m.node('[data-thread="thread-2"]').querySelector(".thread-resolved-mark")).toBeNull();
    });
});

test("@core the Threads list rereads after a live thread stops and when its activity changes", async () => {
    await mounted(async (m) => {
        const record = recordWithResolvedThread();
        let loads = 0;
        (window as unknown as { veraDesktop: Record<string, unknown> }).veraDesktop.projects = async () => {
            loads += 1;
            return { ok: true, value: record };
        };
        const panel = (rows: readonly SessionRow[]): ReactNode => createElement(ViewEnvContext.Provider, { value: environment(rows) },
            createElement(WorkbenchContext.Provider, { value: { openMenu: () => {} } as unknown as WorkbenchApi },
                createElement(ThreadsPanel, { project: project() })));

        await m.mount(panel([threadRow("thread-1", "idle", 10), threadRow("thread-2", "idle", 10)]));
        expect(loads).toBe(1);
        expect(m.node('[data-thread="thread-1"]').querySelector(".thread-resolved-mark")).not.toBeNull();

        await m.mount(panel([threadRow("thread-1", "working", 20), threadRow("thread-2", "idle", 10)]));
        expect(loads).toBe(1);
        expect(m.node('[data-thread="thread-1"]').querySelector(".thread-resolved-mark")).toBeNull();

        await m.mount(panel([threadRow("thread-1", "idle", 30), threadRow("thread-2", "idle", 10)]));
        expect(loads).toBe(2);

        // A turn that began and ended between polls changes only the activity time.
        await m.mount(panel([threadRow("thread-1", "idle", 40), threadRow("thread-2", "idle", 10)]));
        expect(loads).toBe(3);
    });
});

test("@core a resolved thread shows Reopen above the composer and reopening clears the mark", async () => {
    await mounted(async (m) => {
        const record = recordWithResolvedThread();
        const calls: string[] = [];
        (window as unknown as { veraDesktop: Record<string, unknown> }).veraDesktop.projects = async (action: string) => {
            calls.push(action);
            return { ok: true, value: record };
        };
        selectProjectView(project(), "coordinator-1");
        const bridge = {
            onEvent: () => () => {},
            watchSession: () => {},
            unwatchSession: () => {},
            sendSession: () => {},
        } as unknown as DesktopBridge;
        const workbench = {
            layout: emptyLayout(),
            dispatch: () => {},
            run: () => {},
            hidden: new Set<string>(),
            openMenu: () => {},
        } as unknown as WorkbenchApi;
        const shell = initialWorkbenchState();

        await m.mount(createElement(RouterProvider, {
            commands: new CommandRegistry(),
            loaded: true,
            workbench: shell,
            restoredSessionId: undefined,
            dispatchWorkbench: () => {},
            getWorkbench: () => shell,
            proposeWorkbench: () => shell,
        }, createElement(ViewEnvContext.Provider, { value: environment([threadRow("thread-1", "idle", 10)]) },
            createElement(WorkbenchContext.Provider, { value: workbench },
                createElement(Conversation, {
                    bridge, agentId: "thread-1", pane: "main", title: "Lookout", workspace: undefined, chat: false,
                })))));

        expect(calls).toContain("get");
        expect(m.document.querySelector(".thread-resolved-bar")).not.toBeNull();
        const html = m.document.body.innerHTML;
        expect(html.indexOf("thread-resolved-bar")).toBeLessThan(html.indexOf("composer-wrap"));

        await m.click(".thread-resolved-reopen");
        expect(calls).toContain("set-thread-resolved");
        expect(m.document.querySelector(".thread-resolved-bar")).toBeNull();
    });
});

test("@core opening a resolved thread while another was running keeps its mark", async () => {
    await mounted(async (m) => {
        const record = recordWithResolvedThread(["thread-1", "thread-2"]);
        (window as unknown as { veraDesktop: Record<string, unknown> }).veraDesktop.projects = async () => ({ ok: true, value: record });
        selectProjectView(project(), "coordinator-1");
        const snapshots: string[] = [];
        const listeners: Array<(event: unknown) => void> = [];
        const bridge = {
            onEvent: (listener: (event: unknown) => void) => {
                listeners.push(listener);
                return () => { listeners.splice(listeners.indexOf(listener), 1); };
            },
            watchSession: () => {},
            unwatchSession: () => {},
            sendSession: () => {},
        } as unknown as DesktopBridge;
        const workbench = {
            layout: emptyLayout(),
            dispatch: () => {},
            run: () => {},
            hidden: new Set<string>(),
            openMenu: () => {},
        } as unknown as WorkbenchApi;
        const shell = initialWorkbenchState();
        const page = (agentId: string): ReactNode => createElement(RouterProvider, {
            commands: new CommandRegistry(),
            loaded: true,
            workbench: shell,
            restoredSessionId: undefined,
            dispatchWorkbench: () => {},
            getWorkbench: () => shell,
            proposeWorkbench: () => shell,
        }, createElement(ViewEnvContext.Provider, { value: environment([threadRow(agentId, "idle", 10)]) },
            createElement(WorkbenchContext.Provider, { value: workbench },
                createElement(RecordProbe, { snapshots }),
                createElement(Conversation, {
                    bridge, agentId, pane: "main", title: "Lookout", workspace: undefined, chat: false,
                }))));

        await m.mount(page("thread-1"));
        expect(m.document.querySelector(".thread-resolved-bar")).not.toBeNull();
        await act(async () => {
            for (const listener of listeners) {
                listener({ type: "session_frame", pane: "main", agentId: "thread-1", text: JSON.stringify({ type: "status", state: "working" }) });
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(m.document.querySelector(".thread-resolved-bar")).toBeNull();
        const beforeSwitch = snapshots.length;

        // Thread-1 is still working as the page switches, which once cleared thread-2's mark.
        await m.mount(page("thread-2"));
        expect(m.document.querySelector(".thread-resolved-bar")).not.toBeNull();
        const after = snapshots.slice(beforeSwitch).filter((state) => state.startsWith("ready:"));
        expect(after.length).toBeGreaterThan(0);
        for (const state of after) expect(state).toContain("thread-2");
    });
});
