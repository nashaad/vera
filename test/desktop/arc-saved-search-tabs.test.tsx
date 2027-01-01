import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { NAVIGATION_COMMANDS } from "../../clients/ui/src/commands/navigation-commands.ts";
import { useLayout } from "../../clients/ui/src/layout/useLayout.ts";
import { MainPage } from "../../clients/ui/src/pages/MainPage.tsx";
import type { ArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import type { ArcSavedFilterSource } from "../../clients/ui/src/pages/arc/saved-filters.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { SidebarNav } from "../../clients/ui/src/workbench/SidebarNav.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";
import type { SavedFilter } from "../../packages/arc/src/types.ts";

const unavailable = new Set<string>();
const hidden = new Set<string>();

function savedSearch(id: number, name: string): SavedFilter {
    return { id, name, filter: {}, view: { layout: "list", groupBy: null, order: "priority", properties: [] }, createdAt: "", updatedAt: "" };
}

// Holds the searches in memory; a deleted one is gone from both the list and a lookup.
function memorySource(searches: SavedFilter[]): ArcSavedFilterSource {
    return {
        listSavedFilters: async () => ({ items: [...searches], nextCursor: null }),
        getSavedFilter: async (id) => searches.find((search) => search.id === id) ?? null,
        createSavedFilter: async () => searches[0]!,
        deleteSavedFilter: async (id) => {
            const index = searches.findIndex((search) => search.id === id);
            if (index < 0) throw Object.assign(new Error("Saved filter not found"), { code: "not_found" });
            searches.splice(index, 1);
        },
    };
}

const port = { key: 1, name: "Port", brief: "", status: "planned", place: "ship", targetDate: null, createdAt: "", updatedAt: "", archivedAt: null, epicCount: 0 };

const catalogSource = {
    status: async () => ({ state: "ready", place: "ship" }),
    listProjects: async () => ({ items: [port], nextCursor: null }),
    getProject: async () => port,
    projectProgress: async () => [],
    listEpics: async () => ({ items: [], nextCursor: null }),
    epicProgress: async () => [],
    subscribe: () => () => {},
} as unknown as ArcSource;

function CenterPage() {
    const { route, workbench, commands } = useRouter();
    return <section data-route={JSON.stringify(route)} data-tabs={workbench.layout.panes.center.tabs.length} data-tab={workbench.layout.panes.center.active}>
        <button type="button" data-back onClick={() => commands.execute(NAVIGATION_COMMANDS.back)} />
        {route.kind === "arcHome" || route.kind === "arcTasks" || route.kind === "arcProjects" ? <MainPage route={route} platform="darwin" /> : null}
    </section>;
}

function Shell({ source, arc }: { readonly source: ArcSavedFilterSource; readonly arc?: ArcSource | undefined }) {
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = useLayout(unavailable);
    if (!loaded) return null;
    return <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden, openMenu: () => {} }}>
        <RouterProvider commands={commands} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
            dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
            <ViewEnvContext.Provider value={{ connection: { phase: "ready" } } as unknown as ViewEnvironment}>
                <ArcSourcesProvider sources={{ savedFilters: source, ...(arc && { arc }) }}>
                    <SidebarNav savedFilterSource={source} />
                    <CenterPage />
                </ArcSourcesProvider>
            </ViewEnvContext.Provider>
        </RouterProvider>
    </WorkbenchContext.Provider>;
}

const globalNames = ["HTMLElement", "HTMLButtonElement", "Node", "Event", "CustomEvent", "KeyboardEvent"] as const;

interface Page {
    readonly center: () => Element;
    readonly route: () => { savedFilterId?: number };
    readonly tabs: () => number;
    readonly tab: () => string | null;
    readonly click: (selector: string, name?: string) => Promise<void>;
    readonly focus: (selector: string) => Promise<void>;
    readonly key: (name: string, shiftKey?: boolean) => Promise<void>;
    readonly focused: () => Element | null;
    readonly back: () => Promise<void>;
}

async function withArcPage(searches: SavedFilter[], body: (page: Page) => Promise<void>, arc?: ArcSource): Promise<void> {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator,
        ...Object.fromEntries(globalNames.map((name) => [name, window[name]])),
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const center = () => container.querySelector("section")! as unknown as Element;
    const find = (selector: string, name?: string) => {
        const button = Array.from(container.querySelectorAll(selector))
            .find((item) => item.closest("[hidden]") === null && (name === undefined || item.textContent?.trim() === name));
        if (button === undefined) throw new Error(`no ${selector} ${name ?? ""}`);
        return button as unknown as HTMLElement;
    };
    const click = (selector: string, name?: string) => act(async () => { find(selector, name).click(); });
    try {
        setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, arc: "on" });
        await act(async () => { root.render(<Shell source={memorySource(searches)} arc={arc} />); });
        await click(".nav-row", "Arc");
        await body({
            center, click,
            focus: (selector) => act(async () => { find(selector).focus(); }),
            route: () => JSON.parse(center().getAttribute("data-route")!),
            tabs: () => Number(center().getAttribute("data-tabs")),
            tab: () => center().getAttribute("data-tab"),
            key: (name, shiftKey = false) => act(async () => {
                window.document.activeElement!.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, shiftKey, bubbles: true, cancelable: true }));
            }),
            focused: () => window.document.activeElement as unknown as Element | null,
            back: () => click("button[data-back]"),
        });
    } finally {
        await act(async () => root.unmount());
        resetDesktopFlags();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

const SAVED_SEARCHES = 'section button[aria-label="Saved searches"]';

function shown(page: Page, selector: string): Element | undefined {
    return Array.from(page.center().querySelectorAll(selector)).find((item) => item.closest("[hidden]") === null);
}

test("choosing and deleting saved searches stays in the same window tab", async () => {
    const searches = [savedSearch(1, "Crow charts"), savedSearch(2, "Crow maps"), savedSearch(3, "Crow nests")];
    await withArcPage(searches, async (page) => {
        const opened = page.tabs();
        await page.click(".nav-row", "Crow charts");
        expect(page.route().savedFilterId).toBe(1);
        await page.click(SAVED_SEARCHES);
        await page.click('[role="menuitemradio"]', "Crow maps");
        expect(page.route().savedFilterId).toBe(2);
        await page.click(SAVED_SEARCHES);
        await page.click('[role="menuitem"][aria-label="Delete Crow maps"]');
        expect(page.route().savedFilterId).toBeUndefined();
        expect(page.center().textContent).not.toContain("Saved search not found.");
        expect(page.tabs()).toBe(opened);
    });
});

test("arrow keys choose a saved search without reaching its delete button", async () => {
    const searches = [savedSearch(1, "Crow charts"), savedSearch(2, "Crow maps"), savedSearch(3, "Crow nests")];
    await withArcPage(searches, async (page) => {
        await page.click(".nav-row", "Crow charts");
        await page.click(SAVED_SEARCHES);
        expect(page.focused()?.textContent).toBe("Crow charts");
        for (const name of ["Crow maps", "Crow nests"]) {
            await page.key("ArrowDown");
            expect(page.focused()?.textContent).toBe(name);
        }
        await page.key("ArrowRight");
        expect(page.focused()?.getAttribute("aria-label")).toBe("Delete Crow nests");
        await page.key("ArrowLeft");
        await page.key("Enter");
        expect(page.route().savedFilterId).toBe(3);
        expect(searches).toHaveLength(3);
        expect(page.focused()).toBe(shown(page, 'button[aria-label="Saved searches"]')!);
    });
});

test("going back to a deleted saved search shows all tasks and says it was not found", async () => {
    const searches = [savedSearch(1, "Crow charts"), savedSearch(2, "Crow maps")];
    await withArcPage(searches, async (page) => {
        await page.click(".nav-row", "Crow charts");
        await page.click(SAVED_SEARCHES);
        await page.click('[role="menuitemradio"]', "Crow maps");
        searches.shift();
        await page.back();
        expect(page.route().savedFilterId).toBe(1);
        expect(shown(page, '[role="alert"]')?.textContent).toBe("Saved search not found.");
        expect(shown(page, 'input[type="search"]')).toBeDefined();
        expect(shown(page, 'button[aria-label="Saved searches"]')?.getAttribute("data-selected")).toBe("false");
        await page.click("section nav button", "All tasks");
        expect(page.route().savedFilterId).toBeUndefined();
        expect(shown(page, '[role="alert"]')).toBeUndefined();
    });
});

test("the menu opens on the chosen search and answers keys from its button", async () => {
    const searches = [savedSearch(1, "Crow charts"), savedSearch(2, "Crow maps")];
    await withArcPage(searches, async (page) => {
        await page.click(".nav-row", "Crow maps");
        await page.click(SAVED_SEARCHES);
        expect(page.focused()?.textContent).toBe("Crow maps");
        await page.focus(SAVED_SEARCHES);
        await page.key("ArrowDown");
        expect(page.focused()?.textContent).toBe("Crow charts");
        await page.focus(SAVED_SEARCHES);
        await page.key("Escape");
        expect(shown(page, '[role="menuitemradio"]')).toBeUndefined();
        expect(page.focused()).toBe(shown(page, 'button[aria-label="Saved searches"]')!);
    });
});

test("deleting a search that is already gone removes its row", async () => {
    const searches = [savedSearch(1, "Crow charts"), savedSearch(2, "Crow maps")];
    await withArcPage(searches, async (page) => {
        await page.click(".nav-row", "Crow charts");
        await page.click(SAVED_SEARCHES);
        searches.pop();
        await page.click('[role="menuitem"][aria-label="Delete Crow maps"]');
        expect(shown(page, '[role="alert"]')).toBeUndefined();
        expect(shown(page, '[role="menu"]')?.textContent).not.toContain("Crow maps");
    });
});

test("Shift+Tab from a row closes the menu and returns to its button", async () => {
    await withArcPage([savedSearch(1, "Crow charts")], async (page) => {
        await page.click(".nav-row", "Crow charts");
        await page.click(SAVED_SEARCHES);
        await page.key("Tab", true);
        expect(shown(page, '[role="menu"]')).toBeUndefined();
        expect(page.focused()).toBe(shown(page, 'button[aria-label="Saved searches"]')!);
    });
});

test("opening a project stays in the same window tab, so Back finds the list as it was", async () => {
    await withArcPage([], async (page) => {
        await page.click(".arc-frame-tabs button", "Projects");
        const list = page.tab();
        await page.click("[data-arc-project] button");
        expect(page.route()).toMatchObject({ kind: "arcProjects", project: 1 });
        expect(page.tab()).toBe(list);
        await page.back();
        expect(page.route()).toEqual({ kind: "arcProjects" });
        expect(shown(page, 'input[aria-label="Search projects"]')).toBeDefined();
    }, catalogSource);
});
