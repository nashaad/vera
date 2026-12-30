import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { useLayout } from "../../clients/ui/src/layout/useLayout.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { NO_SESSION_TAGS } from "../../clients/ui/src/protocol/session-tags.ts";
import { resetProjects, useWindowProjects } from "../../clients/ui/src/projects/store.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { resetSessionTags } from "../../clients/ui/src/state/useSessionTags.ts";
import { setSidebarGrouping } from "../../clients/ui/src/state/useSidebarGrouping.ts";
import { SessionsView } from "../../clients/ui/src/views/SessionsView.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";

function project(id: string, title: string, updatedAt: number): ProjectSummary {
    return {
        id, title, created_at: 1, updated_at: updatedAt, session_count: 2, coordinator_count: 1,
        sessions: [{ id: `coordinator-${id}`, role: "coordinator" }, { id: `thread-${id}`, role: "thread" }],
    };
}

function sessionRow(id: string, chat: boolean, archived = false): SessionRow {
    return { id, name: id, workspace: "", status: "idle", live: false, chat, archived };
}

// The newest project is pinned, so it is the one a fresh window opens.
const PINNED = project("pinned", "Crow chart", 3);
const OTHER = project("other", "Otter log", 2);
const ROWS = [sessionRow("heron-1", true), sessionRow("old-1", false, true)];
const hidden = new Set<string>();
// The session rows the next render sees.
let sessionRows: readonly SessionRow[] = ROWS;

function Shell() {
    useWindowProjects(true);
    const layout = useLayout(hidden);
    if (!layout.loaded) return null;
    const environment = {
        connection: { phase: "attached", sessionRows },
        showMoreSessions: () => {},
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
    return <WorkbenchContext.Provider value={{ layout: layout.layout, dispatch: layout.dispatch, run: layout.run, hidden, openMenu: () => {} }}>
        <RouterProvider commands={layout.commands} loaded={layout.loaded} workbench={layout.workbench}
            restoredSessionId={layout.restoredSessionId} dispatchWorkbench={layout.dispatchWorkbench}
            getWorkbench={layout.getWorkbench} proposeWorkbench={layout.proposeWorkbench}>
            <ViewEnvContext.Provider value={environment}>
                <SessionsView visible />
            </ViewEnvContext.Provider>
        </RouterProvider>
    </WorkbenchContext.Provider>;
}

interface SidebarWindow {
    readonly click: (label: string) => Promise<void>;
    readonly expanded: (label: string) => string | null | undefined;
    // Closes the window and opens a new one on the same saved layout.
    readonly reopen: () => Promise<void>;
}

async function sidebarWindow(run: (sidebar: SidebarWindow) => Promise<void>): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), "vera-sidebar-folds-"));
    const store = new LayoutStore(layoutPath(home));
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
            loadLayout: async () => store.load(),
            saveLayout: (layout: LayoutState) => { expect(store.save(layout)).toBe(true); },
            loadSidebarSettings: async () => ({ groupBy: "folder" }), saveSidebarSettings: () => {},
            loadPins: async () => ({ sessions: [], projects: [PINNED.id] }), savePins: () => {},
            loadSessionTags: async () => NO_SESSION_TAGS,
            onEvent: () => () => {},
            projects: async () => ({ ok: true, value: { projects: [PINNED, OTHER], total: 2, next_cursor: null } }),
        },
    });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    let root: Root | undefined;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const open = async () => {
        resetProjects();
        resetPins();
        resetSessionTags();
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(<Shell />); await settle(); });
        await act(async () => { setSidebarGrouping("folder"); await settle(); });
        for (let turn = 0; turn < 50 && container.querySelector(".project-item") === null; turn += 1) await act(settle);
    };
    const close = async () => {
        await act(async () => { window.dispatchEvent(new window.Event("pagehide")); });
        await act(async () => { root?.unmount(); });
    };
    const button = (label: string) => container.querySelector(`[aria-label^="${label}"]`);
    try {
        await open();
        await run({
            click: async (label) => {
                await act(async () => { (button(label) as unknown as HTMLElement).click(); await settle(); });
            },
            expanded: (label) => button(label)?.getAttribute("aria-label"),
            reopen: async () => { await close(); await open(); },
        });
    } finally {
        await close();
        setSidebarGrouping("none");
        sessionRows = ROWS;
        resetProjects();
        resetPins();
        resetSessionTags();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
        rmSync(home, { recursive: true, force: true });
    }
}

// A fold button's label says what a click does, so "Expand" means the row is closed.
const pinnedFold = "Crow chart threads";
const fold = (sidebar: SidebarWindow, name: string) => sidebar.expanded(`Collapse ${name}`) != null ? "open"
    : sidebar.expanded(`Expand ${name}`) != null ? "closed" : "missing";
const projectFold = (sidebar: SidebarWindow, title: string) => fold(sidebar, `${title} threads`);

test("@core a collapsed pinned project stays collapsed when the window opens again", async () => {
    await sidebarWindow(async (sidebar) => {
        expect(projectFold(sidebar, "Crow chart")).toBe("open");
        await sidebar.click(`Collapse ${pinnedFold}`);
        expect(projectFold(sidebar, "Crow chart")).toBe("closed");

        await sidebar.reopen();
        expect(projectFold(sidebar, "Crow chart")).toBe("closed");
        expect(projectFold(sidebar, "Otter log")).toBe("closed");

        await sidebar.click("Expand Otter log threads");
        await sidebar.reopen();
        expect(projectFold(sidebar, "Crow chart")).toBe("closed");
        expect(projectFold(sidebar, "Otter log")).toBe("open");
    });
});

test("sidebar groups keep their folds when the window opens again", async () => {
    await sidebarWindow(async (sidebar) => {
        await sidebar.click("Collapse Chats");
        await sidebar.click("Expand Archived");
        await sidebar.click("Collapse Projects");

        await sidebar.reopen();
        expect(fold(sidebar, "Chats")).toBe("closed");
        expect(fold(sidebar, "Archived")).toBe("open");
        expect(fold(sidebar, "Projects")).toBe("closed");
    });
});

test("an opened Archived group survives a launch that has not loaded an archived session", async () => {
    await sidebarWindow(async (sidebar) => {
        await sidebar.click("Expand Archived");

        sessionRows = ROWS.filter((row) => row.archived !== true);
        await sidebar.reopen();
        sessionRows = ROWS;
        await sidebar.reopen();
        expect(fold(sidebar, "Archived")).toBe("open");
    });
});

test("resetting the layout keeps sidebar folds", () => {
    const folds = { expandedProjects: [PINNED.id], projectsCollapsed: true, closedSections: ["chats"] };
    const reset = reduceLayout({ ...defaultLayout(), sidebarFolds: folds }, { type: "resetLayout" }, new ContributionRegistry().snapshot());
    expect(reset.sidebarFolds).toEqual(folds);
});

test("a layout saved without sidebar folds reads as the defaults", () => {
    const { sidebarFolds, ...older } = defaultLayout();
    expect(parseLayout(older)?.sidebarFolds).toEqual(sidebarFolds);
});
