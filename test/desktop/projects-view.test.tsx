import { afterEach, expect, setSystemTime, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState, type ReactNode } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { WorkRowFacts } from "../../clients/ui/src/protocol/client.ts";
import type { ProjectRequestName, ProjectsResult, ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { NO_SESSION_TAGS, setTagIcon, type SessionIcon } from "../../clients/ui/src/protocol/session-tags.ts";
import { PinnedProjectsSection, ProjectRow, ProjectsGroup, sameProjectRow } from "../../clients/ui/src/projects/ProjectsGroup.tsx";
import { OWNED_RETRY_MS, ownershipStamp, useOwnedSessions, type OwnedLookup } from "../../clients/ui/src/projects/owned.ts";
import { requestProjectsReload, resetProjects, useWindowProjects, type ProjectsState } from "../../clients/ui/src/projects/store.ts";
import { generatedSessionGlyph } from "../../clients/ui/src/session/session-glyphs.ts";
import { isPinned, isProjectPinned, toggleProjectPin, toggleSessionPin } from "../../clients/ui/src/state/usePins.ts";
import { resetSessionTags, setSessionTagIcon, useSessionTags } from "../../clients/ui/src/state/useSessionTags.ts";
import { SessionsView } from "../../clients/ui/src/views/SessionsView.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

type Bridge = (name: ProjectRequestName, payload: Record<string, unknown>) => Promise<ProjectsResult<unknown>>;

const unavailable = new Set<string>();

function summary(index: number, sessions: ProjectSummary["sessions"] = []): ProjectSummary {
    return {
        id: `project-${index}`,
        title: `Project ${index}`,
        created_at: index,
        updated_at: index,
        session_count: sessions.length,
        coordinator_count: sessions.filter((session) => session.role === "coordinator").length,
        sessions,
    };
}

function page(projects: readonly ProjectSummary[], total: number, next: { readonly updated_at: number; readonly id: string } | null): ProjectsResult<unknown> {
    return { ok: true, value: { projects, total, next_cursor: next } };
}

function projectRecord(id: string, title: string): unknown {
    return { schema_version: 1, id, title, ask: "", created_at: 1, updated_at: 2, sessions: [], values: {} };
}

function row(index: number): SessionRow {
    return {
        id: `recent-${index}`,
        name: `Recent ${index}`,
        workspace: "/tmp/work",
        status: "idle",
        live: true,
        chat: false,
        updatedAt: index + 1,
    };
}

function facts(name: string): WorkRowFacts {
    return { name, workspace: "/tmp/work", status: "idle", live: true, chat: false };
}

interface Mounted {
    readonly window: Window;
    readonly controller: () => LayoutController;
    readonly setRows: (rows: readonly SessionRow[]) => Promise<void>;
    readonly close: () => Promise<void>;
}

let api: { readonly controller: LayoutController; readonly setRows: (rows: readonly SessionRow[]) => void } | undefined;

interface ShellProps {
    readonly initialRows: readonly SessionRow[];
    readonly getWorkRows: (ids: readonly string[], signal?: AbortSignal) => Promise<{ readonly sessions: Readonly<Record<string, WorkRowFacts>> }>;
    readonly view: ReactNode;
}

// The window owns the project list; the sidebar view only reads it.
function WindowProjects() {
    useWindowProjects(true);
    return null;
}

function Shell({ initialRows, getWorkRows, view }: ShellProps) {
    const controller = useLayout(unavailable);
    const [rows, setRows] = useState<readonly SessionRow[]>(initialRows);
    api = { controller, setRows };
    if (!controller.loaded) return null;
    const environment = {
        connection: { phase: "attached", sessionRows: rows, sessions: rows.length },
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows,
    } as unknown as ViewEnvironment;
    const workbench: WorkbenchApi = {
        layout: controller.layout,
        dispatch: controller.dispatch,
        run: controller.run,
        hidden: new Set(),
        openMenu: () => {},
    };
    return (
        <WorkbenchContext.Provider value={workbench}>
            <RouterProvider
                commands={controller.commands}
                loaded={controller.loaded}
                workbench={controller.workbench}
                restoredSessionId={controller.restoredSessionId}
                dispatchWorkbench={controller.dispatchWorkbench}
                getWorkbench={controller.getWorkbench}
                proposeWorkbench={controller.proposeWorkbench}
            >
                <ViewEnvContext.Provider value={environment}><WindowProjects />{view}</ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>
    );
}

async function flush(ms = 0): Promise<void> {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
}

async function waitFor(check: () => boolean, ms = 2_000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > ms) throw new Error("Timed out waiting for the view.");
        await flush(10);
    }
}

interface MountOptions {
    readonly pins?: readonly string[];
    readonly rows?: readonly SessionRow[];
    readonly getWorkRows?: ShellProps["getWorkRows"];
    readonly view?: ReactNode;
    readonly sessionTags?: {
        readonly load: () => Promise<unknown>;
        readonly update: (id: string, field: "color" | "icon", value: unknown) => Promise<unknown>;
    };
}

async function mount(
    bridge: Bridge,
    options: MountOptions = {},
): Promise<Mounted> {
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
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: {
            loadLayout: async () => undefined,
            saveLayout: async () => {},
            loadPins: async () => ({ sessions: [], projects: options.pins ?? [] }),
            savePins: async () => {},
            loadSidebarSettings: async () => undefined,
            saveSidebarSettings: async () => {},
            loadSessionTags: options.sessionTags?.load ?? (async () => undefined),
            saveSessionTags: async () => {},
            updateSessionTag: options.sessionTags?.update ?? (async () => NO_SESSION_TAGS),
            onEvent: () => () => {},
            projects: bridge,
        },
    });
    const getWorkRows = options.getWorkRows ?? (async () => ({ sessions: {} }));
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => {
        root.render(<Shell initialRows={options.rows ?? []} getWorkRows={getWorkRows} view={options.view ?? <SessionsView visible />} />);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
        window,
        controller: () => {
            if (api === undefined) throw new Error("The shell did not render.");
            return api.controller;
        },
        setRows: async (rows) => {
            await act(async () => {
                api?.setRows(rows);
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
        },
        close: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

const mounted: Mounted[] = [];

afterEach(async () => {
    while (mounted.length > 0) await mounted.pop()!.close();
    api = undefined;
    resetProjects();
    resetSessionTags();
    chatTabs.reset();
    pageTabs.reset();
});

function keep(value: Mounted): Mounted {
    mounted.push(value);
    return value;
}

function projectsView(projects: readonly ProjectSummary[], pinned: readonly string[], pinnedProjects: readonly ProjectSummary[]) {
    return {
        projects,
        rows: new Map<string, SessionRow>(),
        now: 1,
        pinned,
        pinnedProjects,
        tags: NO_SESSION_TAGS,
        expanded: new Set<string>(),
        threadLimits: new Map<string, number>(),
        onToggleProject: () => {},
        onShowThreads: () => {},
        onOpenProject: () => {},
        onOpenThread: () => {},
        onTogglePin: () => {},
        onOpenIconPicker: () => {},
    };
}

test("memo comparison skips an untouched project when another session row changes", () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-1", role: "thread" },
    ]);
    const rows = new Map<string, SessionRow>([
        ["coordinator-1", { ...row(0), id: "coordinator-1" }],
        ["thread-1", { ...row(1), id: "thread-1" }],
    ]);
    const base = { ...projectsView([project], [], []), project, icon: generatedSessionGlyph(project.id), rows, expanded: new Set(["project-1"]) };
    const untouched = new Map(rows);
    untouched.set("other-session", { ...row(2), id: "other-session" });
    expect(sameProjectRow(base, { ...base, rows: untouched })).toBe(true);
    const changed = new Map(rows);
    changed.set("coordinator-1", { ...rows.get("coordinator-1")!, name: "Renamed" });
    expect(sameProjectRow(base, { ...base, rows: changed })).toBe(false);
});

test("project rows are memoized", () => {
    expect((ProjectRow as unknown as { readonly $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));
});

test("memo comparison notices a pinned or expanded change", () => {
    const project = summary(1);
    const base = { ...projectsView([project], [], []), project, icon: generatedSessionGlyph(project.id) };
    expect(sameProjectRow(base, { ...base, pinned: ["project-1"] })).toBe(false);
    expect(sameProjectRow(base, { ...base, expanded: new Set(["project-1"]) })).toBe(false);
});

test("a details-only thread label moves from 5m to 1h when now advances", async () => {
    const t0 = 2_000_000_000_000;
    const project = summary(1, [{ id: "thread-1", role: "thread" }]);
    const projectAt = { ...project, updated_at: t0 - 3 * 86_400_000 };
    const details = { "thread-1": { ...facts("Lookout"), updated_at: t0 - 5 * 60_000 } };
    const state: ProjectsState = {
        status: "ready",
        projects: [projectAt],
        total: 1,
        nextCursor: null,
        firstNextCursor: null,
        pagesLoaded: 1,
        loadingMore: false,
        pinnedProjects: new Map(),
    };
    const base = {
        ...projectsView([projectAt], [], []),
        details,
        expanded: new Set(["project-1"]),
    };
    let setNow: ((now: number) => void) | undefined;
    function TimedView() {
        const [now, update] = useState(t0);
        setNow = update;
        return <ProjectsGroup {...base} now={now} state={state} collapsed={false} onToggleCollapsed={() => {}} />;
    }
    const view = keep(await mount(async () => page([], 0, null), { view: <TimedView /> }));
    await waitFor(() => view.window.document.querySelector(".project-thread .session-time")?.textContent === "5m");
    await act(async () => {
        setNow?.(t0 + 55 * 60_000);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.window.document.querySelector(".project-thread .session-time")?.textContent).toBe("1h");
});

test("closing Projects keeps a pinned project's names and releases hidden ones", async () => {
    const hidden = { ...summary(1, [{ id: "hidden-thread", role: "thread" }]), id: "hidden-project" };
    const pinned = { ...summary(2, [{ id: "pinned-thread", role: "thread" }]), id: "pinned-project" };
    const bridge: Bridge = async () => page([hidden, pinned], 2, null);
    const calls: string[][] = [];
    const getWorkRows = async (ids: readonly string[]) => {
        calls.push([...ids]);
        return {
            sessions: Object.fromEntries(ids.map((id) => [id, facts(id === "pinned-thread" ? "Pinned lookout" : "Hidden lookout")])),
        };
    };
    const view = keep(await mount(bridge, { pins: ["pinned-project"], getWorkRows }));
    await waitFor(() => view.window.document.querySelector('[data-session="pinned-thread"]')?.textContent === "Pinned lookout");
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Expand Project 1 threads, 1"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[data-session="hidden-thread"]')?.textContent === "Hidden lookout");

    await act(async () => {
        (view.window.document.querySelector('[aria-label="Collapse Projects"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.window.document.querySelector('[data-session="pinned-thread"]')?.textContent).toBe("Pinned lookout");

    const beforeExpand = calls.length;
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Expand Projects"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => calls.length > beforeExpand);
    await waitFor(() => view.window.document.querySelector('[data-session="hidden-thread"]')?.textContent === "Hidden lookout");
    expect(calls.slice(beforeExpand).some((ids) => ids.includes("hidden-thread"))).toBe(true);
    expect(calls.slice(beforeExpand).some((ids) => ids.includes("pinned-thread"))).toBe(false);
});

test("a pinned project outside the loaded pages shows under Pinned", async () => {
    const pinned = summary(55);
    const view = keep(await mount(async () => page([], 0, null), {
        view: <PinnedProjectsSection {...projectsView([], ["project-55"], [pinned])} />,
    }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-55"]') !== null);
    const rowElement = view.window.document.querySelector('[data-project="project-55"]')!;
    expect(rowElement.closest('[data-group="pinned"]')).not.toBeNull();
    expect(view.window.document.querySelector('[data-group="projects"] [data-project="project-55"]')).toBeNull();
});

test("the Projects group and Show more stay when every loaded project is pinned", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    const pins = firstPage.map((project) => project.id);
    const state: ProjectsState = {
        status: "ready",
        projects: firstPage,
        total: 100,
        nextCursor: { updated_at: 1, id: "project-1" },
        firstNextCursor: { updated_at: 1, id: "project-1" },
        pagesLoaded: 1,
        loadingMore: false,
        pinnedProjects: new Map(),
    };
    const view = keep(await mount(async () => page([], 0, null), {
        view: (
            <ProjectsGroup
                {...projectsView(firstPage, pins, firstPage)}
                state={state}
                collapsed={false}
                onToggleCollapsed={() => {}}
            />
        ),
    }));
    await waitFor(() => view.window.document.querySelector('[data-group="projects"]') !== null);
    const group = view.window.document.querySelector('[data-group="projects"]')!;
    expect(group.textContent).toContain("Projects");
    expect(group.querySelector(".sessions-show-more")?.textContent).toBe("Show more");
    expect(group.querySelector("[data-project]")).toBeNull();
});

function listState(projects: readonly ProjectSummary[], total: number, nextCursor: ProjectsState["nextCursor"]): ProjectsState {
    return {
        status: "ready",
        projects,
        total,
        nextCursor,
        firstNextCursor: null,
        pagesLoaded: 4,
        loadingMore: false,
        pinnedProjects: new Map(),
    };
}

test("the cap line shows the loaded cap and the host total and is not a control", async () => {
    const loaded = Array.from({ length: 200 }, (_, index) => summary(index + 1));
    const state = listState(loaded, 1_000, null);
    const view = keep(await mount(async () => page([], 0, null), {
        view: (
            <ProjectsGroup
                {...projectsView(loaded, ["project-1"], [loaded[0]!])}
                state={state}
                collapsed={false}
                onToggleCollapsed={() => {}}
            />
        ),
    }));
    await waitFor(() => view.window.document.querySelector("[data-project-cap]") !== null);
    const note = view.window.document.querySelector("[data-project-cap]") as HTMLElement;
    expect(note.textContent).toBe("Showing the 200 most recently updated of 1000 projects");
    expect(note.tagName).toBe("P");
    expect(note.getAttribute("role")).toBeNull();
    expect(note.tabIndex).toBe(-1);
    expect(note.closest("button")).toBeNull();
    expect(note.querySelector("button")).toBeNull();
});

test("the cap line is hidden below the cap", async () => {
    const loaded = Array.from({ length: 150 }, (_, index) => summary(index + 1));
    const view = keep(await mount(async () => page([], 0, null), {
        view: (
            <ProjectsGroup
                {...projectsView(loaded, [], [])}
                state={listState(loaded, 1_000, { updated_at: 150, id: "project-150" })}
                collapsed={false}
                onToggleCollapsed={() => {}}
            />
        ),
    }));
    await waitFor(() => view.window.document.querySelector('[data-group="projects"]') !== null);
    expect(view.window.document.querySelector("[data-project-cap]")).toBeNull();
});

test("the cap line is hidden when the loaded rows cover the total", async () => {
    const loaded = Array.from({ length: 200 }, (_, index) => summary(index + 1));
    const view = keep(await mount(async () => page([], 0, null), {
        view: (
            <ProjectsGroup
                {...projectsView(loaded, [], [])}
                state={listState(loaded, 200, null)}
                collapsed={false}
                onToggleCollapsed={() => {}}
            />
        ),
    }));
    await waitFor(() => view.window.document.querySelector('[data-group="projects"]') !== null);
    expect(view.window.document.querySelector("[data-project-cap]")).toBeNull();
});

test("the cap line's numbers follow the host total", async () => {
    const loaded = Array.from({ length: 200 }, (_, index) => summary(index + 1));
    let setTotal: ((total: number) => void) | undefined;
    function TotalView() {
        const [total, update] = useState(1_000);
        setTotal = update;
        return (
            <ProjectsGroup
                {...projectsView(loaded, [], [])}
                state={listState(loaded, total, null)}
                collapsed={false}
                onToggleCollapsed={() => {}}
            />
        );
    }
    const view = keep(await mount(async () => page([], 0, null), { view: <TotalView /> }));
    await waitFor(() => view.window.document.querySelector("[data-project-cap]") !== null);
    expect(view.window.document.querySelector("[data-project-cap]")?.textContent).toContain("of 1000 projects");
    await act(async () => {
        setTotal?.(1_250);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(view.window.document.querySelector("[data-project-cap]")?.textContent).toContain("of 1250 projects");
});

test("the cap line is hidden while Projects is collapsed and returns on expand", async () => {
    const loaded = Array.from({ length: 200 }, (_, index) => summary(index + 1));
    const state = listState(loaded, 1_000, null);
    function CollapsibleView() {
        const [collapsed, setCollapsed] = useState(true);
        return (
            <ProjectsGroup
                {...projectsView(loaded, [], [])}
                state={state}
                collapsed={collapsed}
                onToggleCollapsed={() => setCollapsed((value) => !value)}
            />
        );
    }
    const view = keep(await mount(async () => page([], 0, null), { view: <CollapsibleView /> }));
    await waitFor(() => view.window.document.querySelector('[data-group="projects"]') !== null);
    expect(view.window.document.querySelector("[data-project-cap]")).toBeNull();
    expect(view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length).toBe(0);
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Expand Projects"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector("[data-project-cap]") !== null);
    expect(view.window.document.querySelector("[data-project-cap]")?.textContent).toBe("Showing the 200 most recently updated of 1000 projects");
});

test("the cap line does nothing when clicked or activated", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const bridge: Bridge = async (_name, payload) => {
        calls.push(payload);
        const start = payload.cursor === undefined
            ? 0
            : Number((payload.cursor as { readonly id: string }).id.slice("project-".length));
        const projects = Array.from({ length: 50 }, (_, index) => summary(start + index + 1));
        return page(projects, 1_000, { updated_at: start + 50, id: `project-${start + 50}` });
    };
    const view = keep(await mount(bridge));
    const rows = (): number => view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length;
    await waitFor(() => rows() === 50);
    for (let click = 0; click < 3; click += 1) {
        const before = rows();
        const more = view.window.document.querySelector('[data-group="projects"] .sessions-show-more') as HTMLElement;
        await act(async () => {
            more.click();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        await waitFor(() => rows() === before + 50);
    }
    await waitFor(() => view.window.document.querySelector("[data-project-cap]") !== null);
    const note = view.window.document.querySelector("[data-project-cap]") as HTMLElement;
    const before = {
        calls: calls.length,
        rows: rows(),
        text: note.textContent,
        href: view.window.location.href,
        pages: pageTabs.snapshot().size,
        chats: chatTabs.snapshot().size,
        layout: JSON.stringify(view.controller().layout),
    };

    await act(async () => {
        note.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    note.focus();
    if (view.window.document.activeElement === note) {
        for (const key of ["Enter", " "]) {
            await act(async () => {
                note.dispatchEvent(new view.window.KeyboardEvent("keydown", { key, bubbles: true }));
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
        }
    }

    expect(calls.length).toBe(before.calls);
    expect(rows()).toBe(before.rows);
    expect(note.textContent).toBe(before.text);
    expect(view.window.location.href).toBe(before.href);
    expect(pageTabs.snapshot().size).toBe(before.pages);
    expect(chatTabs.snapshot().size).toBe(before.chats);
    expect(JSON.stringify(view.controller().layout)).toBe(before.layout);
    // A wired showMoreProjects no-ops at the cap, so check the React props for a handler.
    const propsKey = Object.keys(note).find((key) => key.startsWith("__reactProps$"));
    const reactProps = propsKey === undefined
        ? undefined
        : (note as unknown as Record<string, unknown>)[propsKey] as { readonly onClick?: unknown } | undefined;
    expect(propsKey).toBeDefined();
    expect(reactProps?.onClick).toBeUndefined();
});

test("a missing pinned project renders no pinned group", async () => {
    const view = keep(await mount(async () => page([], 0, null), {
        view: <PinnedProjectsSection {...projectsView([], ["project-gone"], [])} />,
    }));
    await flush(20);
    expect(view.window.document.querySelector('[data-project="project-gone"]')).toBeNull();
    expect(view.window.document.querySelector('[data-group="pinned"]')).toBeNull();
});

test("a pinned project outside the loaded page is read by id and shows under Pinned", async () => {
    const bridge: Bridge = async (name) => {
        if (name === "get") return { ok: true, value: projectRecord("project-55", "Project 55") };
        return page([summary(1)], 1, null);
    };
    const view = keep(await mount(bridge, { pins: ["project-55"] }));
    await waitFor(() => view.window.document.querySelector('[data-group="pinned"] [data-project="project-55"]') !== null);
    expect(view.window.document.querySelector('[data-group="projects"] [data-project="project-55"]')).toBeNull();
});

test("focus and a new session id reload the loaded pages, and a second focus inside 30 s does not", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([], 0, null);
    };
    const view = keep(await mount(bridge));
    await waitFor(() => lists === 1);
    await flush(50);
    await act(async () => { view.window.dispatchEvent(new view.window.Event("focus")); });
    await flush(1_100);
    expect(lists).toBe(2);

    await act(async () => {
        view.window.dispatchEvent(new view.window.Event("blur"));
        view.window.dispatchEvent(new view.window.Event("focus"));
    });
    await flush(1_100);
    expect(lists).toBe(2);

    await view.setRows([row(1)]);
    await flush(1_100);
    expect(lists).toBe(3);
});

test("focus returning from an Artifacts frame inside 30 s does not reload projects", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([], 0, null);
    };
    const view = keep(await mount(bridge));
    await waitFor(() => lists === 1);
    await act(async () => { view.window.dispatchEvent(new view.window.Event("focus")); });
    await flush(1_100);
    expect(lists).toBe(2);

    // A click into a frame and back fires blur then focus on the app window.
    await act(async () => {
        view.window.dispatchEvent(new view.window.Event("blur"));
        view.window.dispatchEvent(new view.window.Event("focus"));
    });
    await flush(1_100);
    expect(lists).toBe(2);
});

test("a new session waits one second before reloading projects", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([], 0, null);
    };
    const view = keep(await mount(bridge, { rows: Array.from({ length: 50 }, (_, index) => row(index)) }));
    await waitFor(() => lists === 1);
    await view.setRows([...Array.from({ length: 50 }, (_, index) => row(index)), { ...row(500), updatedAt: 500 }]);
    await flush(100);
    expect(lists).toBe(1);
    await flush(1_000);
    expect(lists).toBe(2);
});

test("unchanged session ids, older rows and archive changes do not reload projects", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([], 0, null);
    };
    const initial = Array.from({ length: 50 }, (_, index) => row(index));
    const view = keep(await mount(bridge, { rows: initial }));
    await waitFor(() => lists === 1);

    await view.setRows(initial.map((item, index) => index === 0 ? { ...item, name: "Renamed" } : item));
    await flush(1_100);
    expect(lists).toBe(1);

    await view.setRows([...initial, { ...row(900), updatedAt: 1 }]);
    await flush(1_100);
    expect(lists).toBe(1);

    await view.setRows([...initial, { ...row(901), updatedAt: 1, archived: true }]);
    await flush(1_100);
    expect(lists).toBe(1);

    await view.setRows([...initial, { ...row(500), updatedAt: 500 }]);
    await flush(1_100);
    expect(lists).toBe(2);
});

test("an existing session row that becomes newer does not reload projects", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([], 0, null);
    };
    const initial = Array.from({ length: 50 }, (_, index) => row(index));
    const view = keep(await mount(bridge, { rows: initial }));
    await waitFor(() => lists >= 1);
    const before = lists;

    await view.setRows(initial.map((item, index) => index === 0 ? { ...item, updatedAt: 500 } : item));
    await flush(1_100);
    expect(lists).toBe(before);
});

test("the newest seen session stays the baseline when the list shrinks", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([], 0, null);
    };
    const initial = Array.from({ length: 50 }, (_, index) => row(index));
    const view = keep(await mount(bridge, { rows: initial }));
    await waitFor(() => lists >= 1);
    const before = lists;

    await view.setRows(initial.slice(0, 10));
    await flush(1_100);
    expect(lists).toBe(before);

    await view.setRows([...initial.slice(0, 10), { ...row(29), updatedAt: 30 }]);
    await flush(1_100);
    expect(lists).toBe(before);
});

test("expanding Projects reloads a reload the collapse cancelled", async () => {
    let lists = 0;
    const bridge: Bridge = async (name) => {
        if (name === "list") lists += 1;
        return page([summary(1)], 1, null);
    };
    const view = keep(await mount(bridge));
    await waitFor(() => lists >= 1);
    const before = lists;

    await act(async () => requestProjectsReload());
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Collapse Projects"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Expand Projects"]') as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flush(10);
    expect(lists).toBe(before + 1);
});

test("collapsing Projects through the view drops appended pages", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    const bridge: Bridge = async (_name, payload) => payload.cursor === undefined
        ? page(firstPage, 51, { updated_at: 50, id: "project-50" })
        : page([summary(51)], 51, null);
    const view = keep(await mount(bridge));
    await waitFor(() => view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length === 50);
    const more = view.window.document.querySelector('[data-group="projects"] .sessions-show-more') as HTMLElement;
    await act(async () => {
        more.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length === 51);
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Collapse Projects"]') as HTMLElement).click();
    });
    await flush();
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Expand Projects"]') as HTMLElement).click();
    });
    await flush();
    expect(view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length).toBe(50);
});

test("collapsing the Projects group removes every project row", async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => summary(index + 1));
    const bridge: Bridge = async () => page(firstPage, 50, null);
    const view = keep(await mount(bridge));
    await waitFor(() => view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length === 50);
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Collapse Projects"]') as HTMLElement).click();
    });
    await flush();
    expect(view.window.document.querySelectorAll('[data-group="projects"] [data-project]').length).toBe(0);
    expect(view.window.document.querySelector('[data-project="project-50"]')).toBeNull();
    expect(view.window.document.querySelector('[aria-label="Expand Projects"]')).not.toBeNull();
});

test("project names are read on expand and Show more, never on a timer", async () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        ...Array.from({ length: 60 }, (_, index) => ({ id: `thread-${index}`, role: "thread" as const })),
    ]);
    const reads: string[][] = [];
    const getWorkRows = async (ids: readonly string[]) => {
        reads.push([...ids]);
        const sessions: Record<string, WorkRowFacts> = {};
        for (const id of ids) sessions[id] = facts(id === "coordinator-1" ? "Captain" : `Thread ${id}`);
        return { sessions };
    };
    const view = keep(await mount(async () => page([project], 1, null), { getWorkRows }));
    await waitFor(() => reads.length === 1);
    expect(reads[0]).toHaveLength(26);
    await flush(3_200);
    expect(reads).toHaveLength(1);

    const more = view.window.document.querySelector('.project-thread-list .sessions-show-more') as HTMLElement;
    await act(async () => {
        more.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => reads.length === 2);
    expect(reads[1]).toHaveLength(25);
});

test("collapsing a project drops its cached names and reads them again on expand", async () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-1", role: "thread" },
    ]);
    let reads = 0;
    const getWorkRows = async (ids: readonly string[]) => {
        reads += 1;
        const sessions: Record<string, WorkRowFacts> = {};
        for (const id of ids) sessions[id] = facts(id);
        return { sessions };
    };
    const view = keep(await mount(async () => page([project], 1, null), { getWorkRows }));
    await waitFor(() => reads === 1);
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Collapse Project 1 threads, 1"]') as HTMLElement).click();
    });
    await flush();
    await act(async () => {
        (view.window.document.querySelector('[aria-label="Expand Project 1 threads, 1"]') as HTMLElement).click();
    });
    await waitFor(() => reads === 2);
});

test("a thread outside the loaded session rows takes its name and Chat title from get_work_rows", async () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-old", role: "thread" },
    ]);
    const bridge: Bridge = async () => page([project], 1, null);
    const getWorkRows = async (ids: readonly string[]) => {
        const sessions: Record<string, WorkRowFacts> = {};
        for (const id of ids) {
            if (id === "thread-old") sessions[id] = facts("Lookout watch");
            if (id === "coordinator-1") sessions[id] = facts("Captain");
        }
        return { sessions };
    };
    const view = keep(await mount(bridge, {
        rows: Array.from({ length: 50 }, (_, index) => row(index)),
        getWorkRows,
    }));
    await waitFor(() => view.window.document.querySelector('[data-session="thread-old"]') !== null);
    const thread = view.window.document.querySelector('[data-session="thread-old"]')!;
    expect(thread.textContent).toContain("Lookout watch");

    await act(async () => {
        view.controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
        (thread as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const entry = [...chatTabs.snapshot().values()].find((candidate) => candidate.agentId === "thread-old");
    expect(entry?.title).toBe("Lookout watch");
});

const PEREGRINE: SessionIcon = { kind: "emoji", emoji: "🦜" };
const PINK_GLYPH: SessionIcon = { kind: "glyph", glyph: 4, color: "pink" };

async function openProjectIconPicker(view: Mounted, id: string): Promise<void> {
    const more = view.window.document.querySelector(`[data-project="${id}"]`)!.closest(".session-item")!.querySelector(".project-more") as HTMLElement;
    await act(async () => {
        more.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const menuItem = [...view.window.document.querySelectorAll('[role="menuitem"]')]
        .find((item) => item.textContent?.includes("Change icon")) as HTMLElement | undefined;
    expect(menuItem).toBeDefined();
    await act(async () => {
        menuItem?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[role="dialog"][aria-label="Change icon"]') !== null);
}

test("a project row menu offers Rename and opens the rename dialog", async () => {
    const project = summary(9);
    const view = keep(await mount(async () => page([project], 1, null), {
        view: <ProjectsGroup {...projectGroupView([project])} />,
    }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-9"]') !== null);
    const more = view.window.document.querySelector('[data-project="project-9"]')!
        .closest(".session-item")!.querySelector(".project-more") as HTMLElement;
    await act(async () => {
        more.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const item = [...view.window.document.querySelectorAll('[role="menuitem"]')]
        .find((entry) => entry.textContent?.includes("Rename")) as HTMLElement | undefined;
    expect(item).toBeDefined();
    await act(async () => {
        item?.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const dialog = view.window.document.querySelector('[data-overlay="rename-project"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector("input") as HTMLInputElement).toHaveProperty("value", "Project 9");
});

function projectGroupView(projects: readonly ProjectSummary[], tags = NO_SESSION_TAGS) {
    return {
        ...projectsView(projects, [], []),
        tags,
        state: listState(projects, projects.length, null),
        collapsed: false,
        onToggleCollapsed: () => {},
    };
}

test("a project without a chosen icon shows a generated glyph that is stable and distinct", async () => {
    const loaded = [summary(1), summary(2, [{ id: "thread-1", role: "thread" }])];
    const view = keep(await mount(async () => page([], 0, null), {
        view: <ProjectsGroup {...projectGroupView(loaded)} />,
    }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-2"] [data-session-icon]') !== null);
    const first = view.window.document.querySelector('[data-project="project-1"] [data-session-icon="glyph"]') as HTMLElement;
    const second = view.window.document.querySelector('[data-project="project-2"] [data-session-icon="glyph"]') as HTMLElement;
    const expected = generatedSessionGlyph("project-1");
    expect(first.dataset.glyph).toBe(String(expected.glyph));
    expect(first.dataset.color).toBe(expected.color);
    expect(first.dataset.glyph).not.toBe(second.dataset.glyph);
    expect(generatedSessionGlyph("project-1")).toEqual(expected);
    expect(generatedSessionGlyph("project-2").kind).toBe("glyph");
    expect(generatedSessionGlyph("project-2")).not.toEqual(expected);
});

test("a project row shows its chosen glyph colour or emoji", async () => {
    const tags = setTagIcon(setTagIcon(NO_SESSION_TAGS, "project-1", PINK_GLYPH), "project-2", PEREGRINE);
    const loaded = [summary(1), summary(2)];
    const view = keep(await mount(async () => page([], 0, null), {
        view: <ProjectsGroup {...projectGroupView(loaded, tags)} />,
    }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-2"] [data-session-icon]') !== null);
    const glyph = view.window.document.querySelector('[data-project="project-1"] [data-session-icon="glyph"]') as HTMLElement;
    const emoji = view.window.document.querySelector('[data-project="project-2"] [data-session-icon="emoji"]') as HTMLElement;
    expect(glyph.dataset.glyph).toBe("4");
    expect(glyph.dataset.color).toBe("pink");
    expect(emoji.dataset.emoji).toBe("🦜");
});

test("a pinned project row shows its chosen icon", async () => {
    const tags = setTagIcon(NO_SESSION_TAGS, "project-1", PEREGRINE);
    const view = keep(await mount(async () => page([], 0, null), {
        view: <PinnedProjectsSection {...projectsView([], ["project-1"], [summary(1)])} tags={tags} />,
    }));
    await waitFor(() => view.window.document.querySelector('[data-group="pinned"] [data-project="project-1"]') !== null);
    const icon = view.window.document.querySelector('[data-group="pinned"] [data-project="project-1"] [data-session-icon="emoji"]') as HTMLElement;
    expect(icon.dataset.emoji).toBe("🦜");
});

test("a tag change for one project re-renders only its row", async () => {
    const reads = new Map<string, number>();
    function counted(index: number): ProjectSummary {
        const base = summary(index);
        return Object.defineProperty({ ...base }, "title", {
            configurable: true,
            enumerable: true,
            get() {
                reads.set(base.id, (reads.get(base.id) ?? 0) + 1);
                return base.title;
            },
        });
    }
    const loaded = [counted(1), counted(2)];
    const base = projectsView(loaded, [], []);
    const state = listState(loaded, loaded.length, null);
    function TaggedView() {
        const tags = useSessionTags();
        return <ProjectsGroup {...base} tags={tags} state={state} collapsed={false} onToggleCollapsed={() => {}} />;
    }
    const view = keep(await mount(async () => page([], 0, null), {
        view: <TaggedView />,
        sessionTags: { load: async () => NO_SESSION_TAGS, update: async () => NO_SESSION_TAGS },
    }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-2"]') !== null);
    await flush(10);
    reads.clear();
    await act(async () => {
        setSessionTagIcon("project-1", PEREGRINE);
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(reads.get("project-1") ?? 0).toBeGreaterThan(0);
    expect(reads.get("project-2") ?? 0).toBe(0);
});

test("a project row menu opens the picker and saves the chosen icon", async () => {
    const writes: Array<{ readonly id: string; readonly field: string; readonly value: unknown }> = [];
    let disk = NO_SESSION_TAGS;
    let loads = 0;
    const project = summary(9);
    const loaded = [project];
    const base = projectsView(loaded, [], []);
    function TaggedProjects() {
        const tags = useSessionTags();
        return <ProjectsGroup {...base} tags={tags} state={listState(loaded, loaded.length, null)} collapsed={false} onToggleCollapsed={() => {}} />;
    }
    const view = keep(await mount(async () => page([], 0, null), {
        view: <TaggedProjects />,
        sessionTags: {
            load: async () => { loads += 1; return disk; },
            update: async (id, field, value) => {
                writes.push({ id, field, value });
                if (field === "icon") disk = setTagIcon(disk, id, value as SessionIcon | undefined);
                return disk;
            },
        },
    }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-9"]') !== null);
    await waitFor(() => loads === 1);
    await openProjectIconPicker(view, "project-9");
    const iconsTab = [...view.window.document.querySelectorAll('[role="tab"]')]
        .find((tab) => tab.textContent === "Icons") as HTMLElement;
    await act(async () => {
        iconsTab.click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => view.window.document.querySelector('[data-icon][aria-label="Crossing"]') !== null);
    const glyph = view.window.document.querySelector('[data-icon][aria-label="Crossing"]') as HTMLElement;
    await act(async () => {
        glyph.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => writes.length > 0);
    expect(writes[0]).toEqual({ id: "project-9", field: "icon", value: { kind: "glyph", glyph: 0, color: "blue" } });
    await waitFor(() => {
        const icon = view.window.document.querySelector('[data-project="project-9"] [data-session-icon="glyph"]') as HTMLElement | null;
        return icon?.dataset.glyph === "0" && icon.dataset.color === "blue";
    });
    expect(view.window.document.querySelector('[role="dialog"][aria-label="Change icon"]')).toBeNull();
    expect(loads).toBe(1);
});

test("a project row icon picker removes the chosen icon", async () => {
    const writes: Array<{ readonly id: string; readonly field: string; readonly value: unknown }> = [];
    let disk = setTagIcon(NO_SESSION_TAGS, "project-9", PINK_GLYPH);
    const project = summary(9);
    const loaded = [project];
    const base = projectsView(loaded, [], []);
    function TaggedProjects() {
        const tags = useSessionTags();
        return <ProjectsGroup {...base} tags={tags} state={listState(loaded, loaded.length, null)} collapsed={false} onToggleCollapsed={() => {}} />;
    }
    const view = keep(await mount(async () => page([], 0, null), {
        view: <TaggedProjects />,
        sessionTags: {
            load: async () => disk,
            update: async (id, field, value) => {
                writes.push({ id, field, value });
                if (field === "icon") disk = setTagIcon(disk, id, value as SessionIcon | undefined);
                return disk;
            },
        },
    }));
    await waitFor(() => {
        const icon = view.window.document.querySelector('[data-project="project-9"] [data-session-icon="glyph"]') as HTMLElement | null;
        return icon?.dataset.glyph === "4" && icon.dataset.color === "pink";
    });
    await openProjectIconPicker(view, "project-9");
    const remove = [...view.window.document.querySelectorAll("button")]
        .find((button) => button.textContent === "Remove") as HTMLElement | undefined;
    expect(remove).toBeDefined();
    await act(async () => {
        remove?.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => writes.length > 0);
    expect(writes[0]).toEqual({ id: "project-9", field: "icon", value: undefined });
    const generated = generatedSessionGlyph(project.id);
    await waitFor(() => {
        const icon = view.window.document.querySelector('[data-project="project-9"] [data-session-icon="glyph"]') as HTMLElement | null;
        return icon?.dataset.glyph === String(generated.glyph) && icon.dataset.color === generated.color;
    });
    expect(view.window.document.querySelector('[role="dialog"][aria-label="Change icon"]')).toBeNull();
});

test("the Projects header title and caret both toggle the group, and the caret trails the time and leads the pin", async () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-1", role: "thread" },
    ]);
    const state: ProjectsState = {
        status: "ready",
        projects: [project],
        total: 1,
        nextCursor: null,
        firstNextCursor: null,
        pagesLoaded: 1,
        loadingMore: false,
        pinnedProjects: new Map(),
    };
    const base = { ...projectsView([project], [], []), expanded: new Set(["project-1"]), details: { "thread-1": facts("Lookout") } };
    let toggles = 0;
    const view = keep(await mount(async () => page([], 0, null), {
        view: <ProjectsGroup {...base} state={state} collapsed={false} onToggleCollapsed={() => { toggles += 1; }} onNewProject={() => {}} />,
    }));
    await waitFor(() => view.window.document.querySelector("[data-project]") !== null);
    const doc = view.window.document;
    const head = doc.querySelector('.group-head[data-kind="projects"]')!;
    const title = head.querySelector("button.group-title")!;
    expect(title.textContent).toBe("Projects");
    await act(async () => { (title as HTMLElement).click(); });
    await act(async () => { (head.querySelector(".group-disclose") as HTMLElement).click(); });
    expect(toggles).toBe(2);
    const line = doc.querySelector(".project-item .session-line")!;
    const order = [...line.children].map((child) => child.className.split(" ")[0]);
    expect(order[0]).toBe("session-row");
    expect(order.indexOf("session-fold")).toBeGreaterThan(order.indexOf("session-time"));
    expect(order.indexOf("session-fold")).toBeLessThan(order.indexOf("session-pin"));
    expect(doc.querySelector(".project-thread .project-thread-tail")).not.toBeNull();
    expect(doc.querySelector(".project-thread .session-fold")).toBeNull();
});

function bridgeWith(projects: readonly ProjectSummary[], owned: (ids: readonly string[], within: unknown) => readonly string[] | undefined, calls: Record<string, unknown>[] = [], coordinators: readonly string[] = []): Bridge {
    return async (name, payload) => {
        if (name === "owned-sessions") {
            calls.push(payload);
            const found = owned(payload.session_ids as readonly string[], payload.within);
            const asked = payload.session_ids as readonly string[];
            return found === undefined ? { ok: false, reason: "no answer" } : { ok: true, value: { owned: found, coordinators: coordinators.filter((id) => asked.includes(id)) } };
        }
        return page(projects, projects.length, null);
    };
}

function flatIds(view: Mounted): string[] {
    return [...view.window.document.querySelectorAll('.session-group:not([data-kind="projects"]):not([data-kind="pinned"]) [data-session]')]
        .map((element) => element.getAttribute("data-session")!);
}

async function clickLabel(view: Mounted, label: string): Promise<void> {
    await act(async () => {
        (view.window.document.querySelector(`[aria-label="${label}"]`) as HTMLElement).click();
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

function ownedRows(): readonly SessionRow[] {
    return [
        { ...row(1), id: "coordinator-1", name: "Coordinator" },
        { ...row(2), id: "thread-1", name: "Thread" },
        { ...row(3), id: "helper-1", name: "Helper", parentId: "thread-1" },
        { ...row(4), id: "coordinator-2", name: "Second coordinator" },
        { ...row(5), id: "free-1", name: "Free" },
    ];
}

test("an open Projects group takes its project's sessions and their subagents out of the sessions list", async () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-1", role: "thread" },
        { id: "coordinator-2", role: "coordinator" },
    ]);
    const view = keep(await mount(bridgeWith([project], () => []), { rows: ownedRows() }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-1"]') !== null);
    expect(flatIds(view)).toEqual(["free-1"]);
});

test("a collapsed Projects group releases threads and keeps every coordinator out of the sessions list", async () => {
    const project = summary(1, [
        { id: "coordinator-1", role: "coordinator" },
        { id: "thread-1", role: "thread" },
        { id: "coordinator-2", role: "coordinator" },
    ]);
    const view = keep(await mount(bridgeWith([project], () => []), { rows: ownedRows() }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-1"]') !== null);
    expect(flatIds(view)).not.toContain("thread-1");
    await clickLabel(view, "Collapse Projects");
    expect(view.window.document.querySelector('[data-group="projects"] [data-project]')).toBeNull();
    expect(flatIds(view)).toEqual(["thread-1", "free-1"]);
    expect(view.window.document.querySelector('[aria-label="Expand Thread subagents, 1"]')).not.toBeNull();
    await clickLabel(view, "Expand Projects");
    await waitFor(() => view.window.document.querySelector('[data-project="project-1"]') !== null);
    expect(flatIds(view)).toEqual(["free-1"]);
});

test("a collapsed Projects group still takes a pinned project's sessions out of the sessions list", async () => {
    const pinned = summary(1, [{ id: "thread-1", role: "thread" }]);
    const other = { ...summary(2, [{ id: "coordinator-1", role: "coordinator" }]), id: "other-project" };
    const view = keep(await mount(bridgeWith([pinned, other], () => []), { rows: ownedRows() }));
    try {
        await waitFor(() => view.window.document.querySelector('[data-project="project-1"]') !== null);
        await clickLabel(view, "Pin Project 1");
        expect(view.window.document.querySelector('[data-group="pinned"] [data-project="project-1"]')).not.toBeNull();
        await clickLabel(view, "Collapse Projects");
        expect(view.window.document.querySelector('[data-group="pinned"] [data-project="project-1"]')).not.toBeNull();
        expect(flatIds(view)).toEqual(["coordinator-2", "free-1"]);
    } finally {
        if (isProjectPinned("project-1")) toggleProjectPin("project-1");
    }
});

test("sessions of a project past the loaded pages leave the sessions list while Projects is open", async () => {
    const project = summary(1, [{ id: "thread-1", role: "thread" }]);
    const calls: Record<string, unknown>[] = [];
    const view = keep(await mount(
        bridgeWith([project], (ids) => ids.filter((id) => id === "coordinator-1" || id === "helper-1" || id === "free-9"), calls, ["coordinator-1", "coordinator-2"]),
        { rows: ownedRows() },
    ));
    await waitFor(() => !flatIds(view).includes("coordinator-1"));
    expect(flatIds(view)).toEqual(["free-1"]);
    // A session a loaded project names is never asked about, and every ask is capped.
    const asked = calls.flatMap((call) => call.session_ids as string[]);
    expect(asked).not.toContain("thread-1");
    expect(asked).toContain("coordinator-1");
    expect(calls.every((call) => (call.session_ids as string[]).length <= 100 && call.within === 200)).toBe(true);
    await clickLabel(view, "Collapse Projects");
    expect(flatIds(view)).toEqual(["thread-1", "free-1"]);
    expect(view.window.document.querySelector('[aria-label="Expand Thread subagents, 1"]')).not.toBeNull();
    const afterCollapse = calls.length;
    await flush(20);
    expect(calls.length).toBe(afterCollapse);
});

test("a session that loads while Projects is closed is asked about, so its coordinator never lists", async () => {
    const calls: Record<string, unknown>[] = [];
    const view = keep(await mount(bridgeWith([summary(1, [])], () => [], calls, ["coordinator-1"]), { rows: [] }));
    await waitFor(() => view.window.document.querySelector('[data-project="project-1"]') !== null);
    await clickLabel(view, "Collapse Projects");
    await view.setRows([...ownedRows()]);
    await waitFor(() => calls.length === 1 && !flatIds(view).includes("coordinator-1"));
    expect(flatIds(view)).toEqual(["thread-1", "coordinator-2", "free-1"]);
});

test("sessions of a project past the loaded pages stay listed when the host does not answer", async () => {
    const project = summary(1, [{ id: "thread-1", role: "thread" }]);
    const calls: Record<string, unknown>[] = [];
    const view = keep(await mount(bridgeWith([project], () => undefined, calls), { rows: ownedRows() }));
    await waitFor(() => calls.length > 0);
    await flush(20);
    expect(flatIds(view)).toEqual(["coordinator-1", "coordinator-2", "free-1"]);
});

test("rows are asked about in pages of 100 and rows past the cap are not asked about", async () => {
    const project = summary(1, []);
    const calls: Record<string, unknown>[] = [];
    const rows = Array.from({ length: 1_050 }, (_, index) => ({ ...row(index), id: `bulk-${index}` }));
    const view = keep(await mount(bridgeWith([project], () => [], calls), { rows }));
    await waitFor(() => calls.length === 10);
    await flush(20);
    expect(calls).toHaveLength(10);
    expect(calls.map((call) => (call.session_ids as string[]).length)).toEqual(Array(10).fill(100));
    expect(view.window.document.querySelector('[data-project="project-1"]')).not.toBeNull();
});

async function reloadLists(view: Mounted): Promise<void> {
    await act(async () => {
        requestProjectsReload();
        await new Promise((resolve) => setTimeout(resolve, 1_100));
    });
    await view.setRows([...ownedRows()]);
}

test("a reload that changes nothing keeps every answer and asks nothing, and a changed project keeps them published while it asks again", async () => {
    let projects = [summary(1, [{ id: "thread-1", role: "thread" }])];
    const calls: string[][] = [];
    let hold: Promise<void> | undefined;
    const bridge: Bridge = async (name, payload) => {
        if (name === "owned-sessions") {
            calls.push(payload.session_ids as string[]);
            if (hold !== undefined) await hold;
            return { ok: true, value: { owned: (payload.session_ids as string[]).filter((id) => id === "coordinator-1" || id === "helper-1") } };
        }
        return page(projects, projects.length, null);
    };
    const view = keep(await mount(bridge, { rows: ownedRows() }));
    await waitFor(() => !flatIds(view).includes("coordinator-1"));
    expect(flatIds(view)).toEqual(["coordinator-2", "free-1"]);
    expect(calls).toHaveLength(1);

    await reloadLists(view);
    expect(calls).toHaveLength(1);
    expect(flatIds(view)).toEqual(["coordinator-2", "free-1"]);

    // A project that changed is asked about again; the earlier answer stays until the new one returns.
    let release = (): void => {};
    hold = new Promise<void>((resolve) => { release = resolve; });
    projects = [{ ...summary(1, [{ id: "thread-1", role: "thread" }, { id: "coordinator-2", role: "coordinator" }]), updated_at: 50 }];
    await reloadLists(view);
    await waitFor(() => calls.length === 2);
    expect(flatIds(view)).not.toContain("coordinator-1");
    expect(flatIds(view)).not.toContain("coordinator-2");
    release();
    await flush(20);
    expect(flatIds(view)).toEqual(["free-1"]);
    expect(calls).toHaveLength(2);
});

test("the owned set never loses a known-owned id while the projects reload", async () => {
    const seen: ReadonlySet<string>[] = [];
    const inputs: { current: OwnedLookup } = { current: { active: true, rowIds: ["a", "b", "c"], known: new Set(), knownCoordinators: new Set(), stamp: "1|" } };
    let bump = (): void => {};
    function Probe() {
        const [, force] = useState(0);
        bump = () => force((count) => count + 1);
        seen.push(useOwnedSessions(inputs.current).owned);
        return null;
    }
    let release = (): void => {};
    let hold: Promise<void> | undefined;
    const calls: string[][] = [];
    const bridge: Bridge = async (name, payload) => {
        if (name !== "owned-sessions") return page([], 0, null);
        calls.push(payload.session_ids as string[]);
        if (hold !== undefined) await hold;
        return { ok: true, value: { owned: (payload.session_ids as string[]).filter((id) => id === "a") } };
    };
    keep(await mount(bridge, { view: <Probe /> }));
    await waitFor(() => seen.at(-1)?.has("a") === true);
    const firstOwned = seen.length;
    const change = async (next: Partial<OwnedLookup>): Promise<void> => {
        inputs.current = { ...inputs.current, ...next };
        await act(async () => { bump(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    };

        await change({ rowIds: ["a", "b", "c", "d"] });
    await waitFor(() => calls.length === 2);
    expect(calls[1]).toEqual(["d"]);

    hold = new Promise<void>((resolve) => { release = resolve; });
    await change({ stamp: "2|p:1:0" });
    await waitFor(() => calls.length === 3);
    expect(calls[2]).toEqual(["a", "b", "c", "d"]);
    release();
    await flush(20);
    hold = undefined;
    await change({ stamp: "2|p:1:0", rowIds: ["a", "b", "c", "d"], known: new Set(["b"]) });
    await change({ known: new Set() });
    expect(calls).toHaveLength(3);
    expect(seen.slice(firstOwned - 1).every((owned) => owned.has("a"))).toBe(true);
    expect(seen.at(-1)).toEqual(new Set(["a", "b"]));
});

test("ownershipStamp follows the newest projects only", () => {
    const old = summary(1);
    const newer = { ...summary(2, [{ id: "x", role: "thread" }]), updated_at: 9 };
    const stamp = ownershipStamp([old, newer]);
    expect(ownershipStamp([newer, old])).toBe(stamp);
    expect(ownershipStamp([newer])).toBe(stamp);
    expect(ownershipStamp([old, { ...newer, session_count: 2 }])).not.toBe(stamp);
    expect(ownershipStamp([old, { ...newer, updated_at: 10 }])).not.toBe(stamp);
    expect(ownershipStamp([])).toBe("0|");
});

test("a session pinned on its own stays under Pinned while its project hides it from the sessions list", async () => {
    const project = summary(1, [{ id: "thread-1", role: "thread" }]);
    const view = keep(await mount(bridgeWith([project], (ids) => ids.filter((id) => id === "coordinator-1"), [], ["coordinator-1"]), { rows: ownedRows() }));
    try {
        await waitFor(() => view.window.document.querySelector('[data-project="project-1"]') !== null);
        await waitFor(() => !flatIds(view).includes("coordinator-1"));
        expect(flatIds(view)).toEqual(["coordinator-2", "free-1"]);
        await act(async () => { toggleSessionPin("thread-1"); toggleSessionPin("coordinator-1"); });
        const pinned = [...view.window.document.querySelectorAll('[data-group="pinned"] [data-session]')].map((element) => element.getAttribute("data-session"));
        expect(pinned).toContain("thread-1");
        expect(pinned).toContain("coordinator-1");
        expect(view.window.document.querySelector('[data-group="pinned"] [aria-label="Expand Thread subagents, 1"]')).not.toBeNull();
        expect(flatIds(view)).toEqual(["coordinator-2", "free-1"]);
        expect(view.window.document.querySelector('[data-project="project-1"]')).not.toBeNull();
        await clickLabel(view, "Collapse Projects");
        expect(flatIds(view)).toEqual(["coordinator-2", "free-1"]);
        expect(view.window.document.querySelector('[data-group="pinned"] [data-session="coordinator-1"]')).not.toBeNull();
    } finally {
        for (const id of ["thread-1", "coordinator-1"]) if (isPinned(id)) toggleSessionPin(id);
    }
});

test("a chunk the host failed to answer is not asked again for 30 s, and a changed project asks again at once", async () => {
    let projects = [summary(1, [{ id: "thread-1", role: "thread" }])];
    let calls = 0;
    const bridge: Bridge = async (name) => {
        if (name === "owned-sessions") {
            calls += 1;
            return { ok: false, reason: "no answer" };
        }
        return page(projects, projects.length, null);
    };
    const view = keep(await mount(bridge, { rows: ownedRows() }));
    try {
        await waitFor(() => calls === 1);
        await flush(20);
        for (let index = 0; index < 5; index += 1) await view.setRows([...ownedRows()]);
        expect(calls).toBe(1);
        expect(flatIds(view)).toEqual(["coordinator-1", "coordinator-2", "free-1"]);

        setSystemTime(new Date(Date.now() + OWNED_RETRY_MS + 1_000));
        await view.setRows([...ownedRows()]);
        await waitFor(() => calls === 2);
        await flush(20);
        for (let index = 0; index < 5; index += 1) await view.setRows([...ownedRows()]);
        expect(calls).toBe(2);

        projects = [{ ...summary(1, [{ id: "thread-1", role: "thread" }]), updated_at: 99 }];
        await reloadLists(view);
        await waitFor(() => calls === 3);
        expect(flatIds(view)).toEqual(["coordinator-1", "coordinator-2", "free-1"]);
    } finally {
        setSystemTime();
    }
});
