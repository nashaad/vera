import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState, type ReactNode } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { GENERIC_PAGE_KIND } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { ProjectsPage } from "../../clients/ui/src/pages/ProjectsPage.tsx";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { ProjectViewSync } from "../../clients/ui/src/projects/ProjectViewSync.tsx";
import { clearProjectView } from "../../clients/ui/src/projects/selection.ts";
import { DeleteProjectSheet } from "../../clients/ui/src/projects/DeleteProjectSheet.tsx";
import { PinnedProjectsSection } from "../../clients/ui/src/projects/ProjectRows.tsx";
import { useProjectRecord } from "../../clients/ui/src/projects/record.ts";
import { MAX_PROJECTS, pinnedProjectList, reloadProjects, resetProjects, useLoadedProjects } from "../../clients/ui/src/projects/store.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ProjectRequestName, ProjectsResult, ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { NO_SESSION_TAGS } from "../../clients/ui/src/protocol/session-tags.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import type { PaneKind } from "../../clients/ui/src/registry/core.ts";
import { resetSessionTags } from "../../clients/ui/src/state/useSessionTags.ts";
import { resetPins, toggleProjectPin, usePinnedProjects } from "../../clients/ui/src/state/usePins.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { SidebarNav } from "../../clients/ui/src/workbench/SidebarNav.tsx";

const unavailable = new Set<string>();
const pageKinds: readonly PaneKind[] = [{ id: GENERIC_PAGE_KIND, title: "Page", icon: "page", transientTabs: true }];

interface FakeHostOptions {
    readonly withoutProjects?: boolean;
    readonly projects?: (name: ProjectRequestName, payload: Record<string, unknown>) => Promise<ProjectsResult<unknown>>;
    readonly rows?: readonly SessionRow[];
    readonly view?: ReactNode;
}

interface Mounted {
    readonly window: Window;
    readonly controller: () => LayoutController;
    readonly close: () => Promise<void>;
}

let api: { readonly controller: LayoutController } | undefined;

function Shell({ initialRows, view }: { readonly initialRows: readonly SessionRow[]; readonly view: ReactNode }) {
    const controller = useLayout(unavailable, pageKinds);
    const [rows] = useState<readonly SessionRow[]>(initialRows);
    api = { controller };
    if (!controller.loaded) return null;
    const environment = {
        connection: { phase: "attached", sessionRows: rows, sessions: rows.length },
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows: async () => ({ sessions: {} }),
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
                <ViewEnvContext.Provider value={environment}>{view}</ViewEnvContext.Provider>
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
        if (Date.now() - start > ms) throw new Error("Timed out waiting for condition.");
        await flush(10);
    }
}

async function mount(options: FakeHostOptions = {}): Promise<Mounted> {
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
        KeyboardEvent: window.KeyboardEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const bridge = {
        loadLayout: async () => undefined,
        saveLayout: async () => {},
        loadPins: async () => ({ sessions: [], projects: [] }),
        savePins: async () => {},
        loadSidebarSettings: async () => undefined,
        saveSidebarSettings: async () => {},
        loadSessionTags: async () => NO_SESSION_TAGS,
        saveSessionTags: async () => {},
        updateSessionTag: async () => NO_SESSION_TAGS,
        onEvent: () => () => {},
        existingFolders: async () => [],
        projects: options.withoutProjects === true
            ? undefined
            : options.projects ?? (async () => ({ ok: true, value: { projects: [], total: 0, next_cursor: null } })),
    } as unknown as DesktopBridge;
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: bridge });

    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    await act(async () => {
        root.render(<Shell initialRows={options.rows ?? []} view={<><ProjectViewSync />{options.view ?? <ProjectsPage />}</>} />);
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
        window,
        controller: () => {
            if (api === undefined) throw new Error("The shell did not render.");
            return api.controller;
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
    route = "";
    clearProjectView();
    resetProjects();
    resetPins();
    resetSessionTags();
    chatTabs.reset();
    pageTabs.reset();
});

let route = "";

function RouteProbe() {
    route = useRouter().route.kind;
    return null;
}

async function show(options: FakeHostOptions): Promise<Mounted> {
    const value = await mount(options);
    mounted.push(value);
    await flush(10);
    return value;
}

function summary(index: number): ProjectSummary {
    return {
        id: `project-${index}`,
        title: `Project ${index}`,
        created_at: index,
        updated_at: index,
        session_count: 1,
        coordinator_count: 1,
        sessions: [{ id: `coordinator-${index}`, role: "coordinator" }],
    };
}

const summaries = (from: number, count: number) => Array.from({ length: count }, (_, index) => summary(from + index));

// Pages of 50, out of as many projects as the host says it has.
function pagedHost(total: number) {
    return async (_name: ProjectRequestName, payload: Record<string, unknown>): Promise<ProjectsResult<unknown>> => {
        const after = (payload.cursor as { updated_at: number } | undefined)?.updated_at ?? 0;
        const projects = summaries(after + 1, Math.min(50, total - after));
        const last = after + projects.length;
        const next_cursor = last < total ? { updated_at: last, id: `project-${last}` } : null;
        return { ok: true, value: { projects, total, next_cursor } };
    };
}

const rowTitles = (window: Window) => [...window.document.querySelectorAll(".project-page-list .project-row .session-name")]
    .map((node) => node.textContent);

async function click(window: Window, selector: string): Promise<void> {
    const element = window.document.querySelector(selector) as unknown as HTMLElement | null;
    if (element === null) throw new Error(`Nothing matches ${selector}.`);
    await act(async () => element.click());
    await flush(10);
}

test("the page lists the projects in the host's order", async () => {
    const view = await show({ projects: pagedHost(3) });
    expect(rowTitles(view.window)).toEqual(["Project 1", "Project 2", "Project 3"]);
    expect(view.window.document.querySelector(".sessions-show-more")).toBeNull();
});

test("an empty list and a failed read each say so", async () => {
    const empty = await show({});
    expect(empty.window.document.querySelector(".view-note")?.textContent).toBe("No projects yet.");
    await mounted.pop()!.close();
    resetProjects();
    const failed = await show({ projects: async () => ({ ok: false, error: { code: "failed", message: "no" } }) as ProjectsResult<unknown> });
    expect(failed.window.document.querySelector(".view-note")?.textContent).toBe("Projects could not be loaded.");
});

test("without the projects bridge the page says they are off and the nav has no row", async () => {
    const view = await show({ withoutProjects: true, view: <><SidebarNav /><ProjectsPage /></> });
    expect(view.window.document.querySelector(".view-note")?.textContent).toBe("Projects are turned off.");
    expect(view.window.document.querySelector('.nav-row[data-page="projects"]')).toBeNull();
});

test("Show more adds pages up to the cap, then a line says where the list stops", async () => {
    const view = await show({ projects: pagedHost(MAX_PROJECTS + 30) });
    expect(rowTitles(view.window)).toHaveLength(50);
    for (let pages = 2; pages <= MAX_PROJECTS / 50; pages += 1) await click(view.window, ".sessions-show-more");
    expect(rowTitles(view.window)).toHaveLength(MAX_PROJECTS);
    const note = view.window.document.querySelector("[data-project-cap]")!;
    expect(note.tagName).toBe("P");
    expect(note.textContent).toBe(`Showing the ${MAX_PROJECTS} most recently updated of ${MAX_PROJECTS + 30} projects`);
});

let setPageShown: ((shown: boolean) => void) | undefined;

// Stands in for a page another one covers, which stays mounted.
function Coverable() {
    const [shown, setShown] = useState(true);
    setPageShown = setShown;
    return <ProjectsPage visible={shown} />;
}

function Leavable() {
    const [shown, setShown] = useState(true);
    setPageShown = setShown;
    return shown ? <ProjectsPage /> : null;
}

test("leaving the page releases the pages after the first", async () => {
    const view = await show({ projects: pagedHost(120), view: <Leavable /> });
    await click(view.window, ".sessions-show-more");
    expect(rowTitles(view.window)).toHaveLength(100);
    await act(async () => setPageShown!(false));
    await act(async () => setPageShown!(true));
    await flush(10);
    expect(rowTitles(view.window)).toHaveLength(50);
});

test("hiding the page releases the pages after the first while it stays mounted", async () => {
    const view = await show({ projects: pagedHost(120), view: <Coverable /> });
    await click(view.window, ".sessions-show-more");
    expect(rowTitles(view.window)).toHaveLength(100);
    await act(async () => setPageShown!(false));
    await flush(10);
    expect(rowTitles(view.window)).toHaveLength(50);
});

test("a row opens its project and its pin button pins it", async () => {
    const view = await show({ projects: pagedHost(2), view: <><ProjectsPage /><RouteProbe /></> });
    const pin = () => view.window.document.querySelector('[data-project-pin="project-2"]')!.getAttribute("aria-pressed");
    await click(view.window, '[data-project-pin="project-2"]');
    expect(pin()).toBe("true");
    await click(view.window, '.project-row[data-project="project-2"]');
    expect(route).toBe("session");
});

test("the Projects nav row carries a dot while a project is waiting", async () => {
    const waiting: SessionRow = { id: "coordinator-1", name: "Coordinator", workspace: "", status: "waiting", live: true, chat: false };
    const view = await show({ projects: pagedHost(1), rows: [waiting], view: <SidebarNav /> });
    expect(view.window.document.querySelector('.nav-row[data-page="projects"] .nav-dot')).not.toBeNull();
    await mounted.pop()!.close();
    resetProjects();
    const quiet = await show({ projects: pagedHost(1), rows: [{ ...waiting, status: "working" }], view: <SidebarNav /> });
    expect(quiet.window.document.querySelector('.nav-row[data-page="projects"]')).not.toBeNull();
    expect(quiet.window.document.querySelector(".nav-dot")).toBeNull();
});

// Holds a project's record, as the open project's panels do.
function RecordHolder() {
    useProjectRecord("project-1");
    return null;
}

function reportingHost(status: string) {
    const listed = { ...summary(1), sessions: [{ id: "thread-1", role: "thread" as const }] };
    return async (name: ProjectRequestName): Promise<ProjectsResult<unknown>> => {
        if (name !== "get") return { ok: true, value: { projects: [listed], total: 1, next_cursor: null } };
        const session = { id: "thread-1", role: "thread", values: {}, status, summary: "Which one?", reported_at: 1 };
        return { ok: true, value: {
            schema_version: 1, id: "project-1", title: "Project 1", ask: "", created_at: 1, updated_at: 1,
            sessions: [session], values: {},
        } };
    };
}

test("a loaded report that needs you shows on the nav row and the page", async () => {
    const view = await show({
        projects: reportingHost("needs_you"),
        view: <><SidebarNav /><ProjectsPage /><RecordHolder /></>,
    });
    expect(view.window.document.querySelector('.nav-row[data-page="projects"] .nav-dot')).not.toBeNull();
    expect(view.window.document.querySelector(".project-row")?.getAttribute("data-status")).toBe("waiting");
});

const focused = (window: Window) => window.document.activeElement as unknown as HTMLElement;

async function focus(window: Window, selector: string): Promise<void> {
    await act(async () => (window.document.querySelector(selector) as unknown as HTMLElement).focus());
}

// A host whose projects can be taken away, as a delete does.
function shrinkingHost() {
    let projects = summaries(1, 3);
    return {
        remove: (id: string) => { projects = projects.filter((project) => project.id !== id); },
        read: async (): Promise<ProjectsResult<unknown>> =>
            ({ ok: true, value: { projects, total: projects.length, next_cursor: null } }),
    };
}

test("a focused row that goes away hands focus to a neighbour, then to the Projects nav row", async () => {
    const host = shrinkingHost();
    const view = await show({ projects: host.read, view: <><SidebarNav /><ProjectsPage /></> });
    const remove = async (id: string): Promise<void> => {
        host.remove(id);
        await act(async () => reloadProjects());
        await flush(10);
    };
    await focus(view.window, '[data-project-pin="project-2"]');
    await remove("project-2");
    expect(focused(view.window).dataset.project).toBe("project-3");
    await remove("project-3");
    expect(focused(view.window).dataset.project).toBe("project-1");
    await remove("project-1");
    expect(focused(view.window).dataset.page).toBe("projects");
});

function PinnedRows() {
    const pinned = usePinnedProjects();
    const projects = useLoadedProjects();
    return (
        <PinnedProjectsSection
            projects={pinnedProjectList(projects.projects, projects.pinnedProjects, pinned)}
            rows={new Map()}
            now={0}
            pinned={pinned}
            tags={NO_SESSION_TAGS}
            onOpenProject={() => {}}
            onTogglePin={toggleProjectPin}
        />
    );
}

test("unpinning the last pinned row moves focus to the Projects nav row", async () => {
    const view = await show({ projects: pagedHost(2), view: <><SidebarNav /><PinnedRows /></> });
    await act(async () => toggleProjectPin("project-1"));
    await flush(10);
    await focus(view.window, '[data-project-pin="project-1"]');
    await click(view.window, '[data-project-pin="project-1"]');
    expect(focused(view.window).dataset.page).toBe("projects");
});

test("closing the rename sheet returns focus to the row's menu button", async () => {
    const view = await show({ projects: pagedHost(2) });
    await focus(view.window, '.project-more[aria-label="Project 1 menu"]');
    await click(view.window, '.project-more[aria-label="Project 1 menu"]');
    const items = [...view.window.document.querySelectorAll('[role="menuitem"]')] as unknown as HTMLElement[];
    await act(async () => items.find((item) => item.textContent?.startsWith("Rename"))!.click());
    await flush(10);
    expect(view.window.document.querySelector('[data-overlay="rename-project"]')).not.toBeNull();
    await click(view.window, ".sheet-x");
    expect(focused(view.window).getAttribute("aria-label")).toBe("Project 1 menu");
});

test("closing the delete sheet returns focus to what opened it", async () => {
    let open: ((shown: boolean) => void) | undefined;
    function Opener() {
        const [shown, setShown] = useState(false);
        open = setShown;
        const request = { target: { id: "project-1", title: "Project 1", sessionCount: 0 }, confirm: () => {} };
        return (
            <>
                <button type="button" id="opener">Open</button>
                {shown ? <DeleteProjectSheet request={request} onCancel={() => setShown(false)} onConfirm={() => {}} /> : null}
            </>
        );
    }
    const view = await show({ view: <Opener /> });
    await focus(view.window, "#opener");
    await act(async () => open!(true));
    await flush(10);
    await click(view.window, ".sheet-x");
    expect(focused(view.window).id).toBe("opener");
});
