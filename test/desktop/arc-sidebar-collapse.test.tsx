import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { useLayout } from "../../clients/ui/src/layout/useLayout.ts";
import type { LayoutState } from "../../clients/ui/src/layout/model.ts";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { notifySavedFilters, type ArcSavedFilterSource } from "../../clients/ui/src/pages/arc/saved-filters.ts";
import { savedTaskInput } from "../../clients/ui/src/pages/arc/saved-task-view.ts";
import { defaultArcDisplay } from "../../clients/ui/src/pages/arc/helpers.ts";
import { ArcTaskFilterSaveForm } from "../../clients/ui/src/pages/arc/TaskFilters.tsx";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";
import { SidebarNav } from "../../clients/ui/src/workbench/SidebarNav.tsx";
import type { SavedFilter } from "../../packages/arc/src/types.ts";

const filter: SavedFilter = {
    id: 1,
    name: "Crow charts",
    filter: {},
    view: { layout: "list", groupBy: null, order: "priority", properties: [] },
    createdAt: "",
    updatedAt: "",
};
const unavailable = new Set<string>();
const hidden = new Set<string>();

function RouteState() {
    const { route } = useRouter();
    return <output data-route={JSON.stringify(route)} />;
}

function Shell({ source }: { readonly source: ArcSavedFilterSource }) {
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = useLayout(unavailable);
    const [formOpen, setFormOpen] = useState(true);
    if (!loaded) return null;
    return <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden, openMenu: () => {} }}>
        <RouterProvider commands={commands} layoutDispatch={dispatch} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
            dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
            <ViewEnvContext.Provider value={{ connection: { phase: "starting" } } as ViewEnvironment}>
                <SidebarNav savedFilterSource={source} />
                {formOpen ? <ArcTaskFilterSaveForm name="Crow maps" filter={{}} display={defaultArcDisplay("tasks")}
                    onNameChange={() => {}} onSaved={() => setFormOpen(false)} onUnavailable={() => {}} onCancel={() => setFormOpen(false)}
                    onSave={async (name, criteria, display) => {
                        const savedFilter = await source.createSavedFilter(savedTaskInput(name, criteria, display));
                        document.dispatchEvent(new CustomEvent("arc-saved-filter-created", { detail: { source, savedFilter } }));
                        notifySavedFilters(source);
                    }} /> : null}
                <RouteState />
            </ViewEnvContext.Provider>
        </RouterProvider>
    </WorkbenchContext.Provider>;
}

test("Arc disclosure hides navigation, preserves the page and restores from the layout file", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-arc-sidebar-"));
    const path = layoutPath(home);
    const store = new LayoutStore(path);
    let listCalls = 0;
    const created = { ...filter, id: 2, name: "Crow maps" };
    const source: ArcSavedFilterSource = {
        listSavedFilters: async () => {
            listCalls += 1;
            return { items: [filter], nextCursor: "next" };
        },
        getSavedFilter: async () => filter,
        createSavedFilter: async () => created,
        deleteSavedFilter: async () => {},
    };
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, KeyboardEvent: window.KeyboardEvent,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { value: {
        loadLayout: async () => store.load(),
        saveLayout: (layout: LayoutState) => { expect(store.save(layout)).toBe(true); },
        onEvent: () => () => {},
    } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    let root: Root | undefined;
    const mount = async () => {
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(<Shell source={source} />); });
    };
    const unmount = async () => {
        await act(async () => { root?.unmount(); });
        root = undefined;
    };
    const heading = () => container.querySelector("button.nav-group-title") as HTMLButtonElement;
    const row = (label: string) => Array.from(container.querySelectorAll("button"))
        .find((item) => item.textContent?.trim() === label);
    const route = () => JSON.parse(container.querySelector("output")!.getAttribute("data-route")!);
    try {
        setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, arc: "on", search: "on" });
        await mount();
        expect(heading().type).toBe("button");
        expect(heading().textContent?.trim()).toBe("ARC");
        expect(heading().getAttribute("aria-expanded")).toBe("true");
        expect(heading().getAttribute("aria-controls")).toBe("arc-nav-items");
        expect(heading().classList.contains("view-toggle")).toBe(true);
        expect(heading().querySelector(".view-chevron")?.getAttribute("aria-hidden")).toBe("true");
        for (const label of ["Tasks", "Todos", "Projects", "Crow charts", "More", "Search"]) expect(row(label)).toBeDefined();
        await act(async () => { row("Crow charts")!.click(); });
        expect(route()).toEqual({ kind: "arcTasks", savedFilterId: 1 });
        expect(row("Crow charts")!.getAttribute("aria-current")).toBe("page");
        await act(async () => { row("More")!.click(); });
        expect(container.querySelector('[role="dialog"]')).not.toBeNull();
        heading().focus();
        expect(window.document.activeElement).toBe(heading());
        await act(async () => { heading().click(); });
        expect(heading().getAttribute("aria-expanded")).toBe("false");
        expect(container.querySelector("#arc-nav-items")?.hasAttribute("hidden")).toBe(true);
        for (const label of ["Tasks", "Todos", "Projects", "Crow charts", "More"]) expect(row(label)).toBeUndefined();
        expect(container.querySelector('[role="dialog"]')).toBeNull();
        expect(row("Search")).toBeDefined();
        expect(route()).toEqual({ kind: "arcTasks", savedFilterId: 1 });
        const callsWhileOpen = listCalls;
        await act(async () => { notifySavedFilters(source); });
        expect(listCalls).toBe(callsWhileOpen);
        await act(async () => { heading().click(); });
        expect(route()).toEqual({ kind: "arcTasks", savedFilterId: 1 });
        expect(row("Crow charts")!.getAttribute("aria-current")).toBe("page");
        expect(container.querySelector('[role="dialog"]')).toBeNull();
        await act(async () => { heading().click(); });
        expect(listCalls).toBe(callsWhileOpen + 1);
        await act(async () => { window.dispatchEvent(new window.Event("pagehide")); });
        expect(JSON.parse(readFileSync(path, "utf8")).arcGroupCollapsed).toBe(true);
        await unmount();
        await mount();
        expect(heading().getAttribute("aria-expanded")).toBe("false");
        expect(row("Tasks")).toBeUndefined();
        await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, arc: "off", search: "on" }); });
        expect(container.querySelector(".nav-group-title")).toBeNull();
        (container.querySelector('input[aria-label="Filter name"]') as HTMLInputElement).focus();
        await act(async () => {
            window.document.dispatchEvent(new window.CustomEvent("arc-saved-filter-created", { detail: { source, savedFilter: created } }));
        });
        await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, arc: "on", search: "on" }); });
        expect(heading().getAttribute("aria-expanded")).toBe("false");
        await act(async () => { heading().click(); });
        expect(heading().getAttribute("aria-expanded")).toBe("true");
        for (const label of ["Tasks", "Todos", "Projects", "Crow charts", "More"]) expect(row(label)).toBeDefined();
        expect(listCalls).toBe(callsWhileOpen + 2);
        await act(async () => { row("Projects")!.click(); });
        expect(route()).toEqual({ kind: "arcProjects" });
        await act(async () => { row("Tasks")!.click(); });
        await act(async () => { heading().click(); });
        const input = container.querySelector('input[aria-label="Filter name"]') as HTMLInputElement;
        const announce = (eventSource: ArcSavedFilterSource) => window.document.dispatchEvent(new window.CustomEvent(
            "arc-saved-filter-created", { detail: { source: eventSource, savedFilter: created } },
        ));
        input.focus();
        await act(async () => { announce({ ...source }); });
        expect(heading().getAttribute("aria-expanded")).toBe("false");
        row("Search")!.focus();
        await act(async () => { announce(source); });
        expect(heading().getAttribute("aria-expanded")).toBe("false");
        expect(window.document.activeElement).toBe(row("Search"));
        input.focus();
        await act(async () => {
            input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
        });
        expect(container.querySelector('input[aria-label="Filter name"]')).toBeNull();
        expect(heading().getAttribute("aria-expanded")).toBe("true");
        expect(window.document.activeElement).toBe(row("Crow maps"));
        expect(route()).toEqual({ kind: "arcTasks" });
        await act(async () => { window.dispatchEvent(new window.Event("pagehide")); });
        expect(new LayoutStore(path).load()?.arcGroupCollapsed).toBe(false);
    } finally {
        await unmount();
        resetDesktopFlags();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
        rmSync(home, { recursive: true, force: true });
    }
});

test("Arc caret matches the view disclosure states", async () => {
    const window = new Window();
    try {
        const document = window.document;
        const style = document.createElement("style");
        style.textContent = readFileSync(new URL("../../clients/ui/src/styles/views.css", import.meta.url), "utf8");
        document.head.appendChild(style);
        const heading = document.createElement("button");
        heading.className = "view-toggle nav-group-title";
        heading.setAttribute("aria-expanded", "true");
        const arcCaret = document.createElement("span");
        arcCaret.className = "view-chevron";
        heading.appendChild(arcCaret);
        const view = document.createElement("div");
        view.className = "view";
        view.dataset.collapsed = "false";
        const viewCaret = document.createElement("span");
        viewCaret.className = "view-chevron";
        view.appendChild(viewCaret);
        document.body.append(heading, view);
        const styleOf = (element: typeof arcCaret) => {
            const computed = window.getComputedStyle(element);
            return { opacity: computed.opacity, transform: computed.transform };
        };
        expect(styleOf(arcCaret)).toEqual(styleOf(viewCaret));
        expect(styleOf(arcCaret)).toEqual({ opacity: "0", transform: "rotate(90deg)" });
        heading.setAttribute("aria-expanded", "false");
        view.dataset.collapsed = "true";
        expect(styleOf(arcCaret)).toEqual(styleOf(viewCaret));
        expect(styleOf(arcCaret).opacity).toBe("1");
        const rules = Array.from(style.sheet!.cssRules) as CSSStyleRule[];
        for (const selector of [".nav-group-title:hover .view-chevron", ".nav-group-title:focus .view-chevron"]) {
            expect(rules.some((rule) => rule.selectorText?.includes(selector) && rule.style.opacity === "1")).toBe(true);
        }
    } finally {
        await window.happyDOM.close();
    }
});
