import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { publishNewChatFolder } from "../../clients/ui/src/composer/newChatFolder.ts";
import { TitleBar } from "../../clients/ui/src/components/TitleBar.tsx";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { forSave, parseLayout } from "../../clients/ui/src/layout/saved.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKindId, pageKinds, GENERIC_PAGE_KIND } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { DEFAULT_ARC_HOME_SETTINGS } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, registerCoreContributions, registerPaneKind } from "../../clients/ui/src/registry/core.ts";
import { OutputLog } from "../../clients/ui/src/state/outputLog.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { Workbench } from "../../clients/ui/src/workbench/Workbench.tsx";
import { CenterContentTitle, ContentMoveCommands } from "../../clients/ui/src/workbench/ContentControls.tsx";
import { WorkbenchProvider } from "../../clients/ui/src/workbench/WorkbenchProvider.tsx";
import { useDrag, type DragPayload } from "../../clients/ui/src/workbench/drag.tsx";
import { DropStrip } from "../../clients/ui/src/workbench/DropStrip.tsx";
import { LocationPane } from "../../clients/ui/src/workbench/LocationPane.tsx";
import { ContentPane } from "../../clients/ui/src/workbench/ContentPane.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";
import { useContentDropTarget } from "../../clients/ui/src/workbench/useContentDrop.ts";
import { restoreWindowFill, useWindowFill, WindowFillButton } from "../../clients/ui/src/workbench/WindowFillButton.tsx";
import { savedFilesSidebarLayout } from "./fixtures/files-sidebar-layout.ts";

const kinds = pageKinds([]);
const hidden = new Set<string>();
const session = { kind: "session", agentId: "crow-a", title: "Crow A", chat: true } as const;

interface Transfer {
    data: Map<string, string>;
    effectAllowed: string;
    dropEffect: string;
    setData: (key: string, value: string) => void;
    clearData: (key: string) => void;
}

function transfer(): Transfer {
    const data = new Map<string, string>([["text/plain", "old"]]);
    return { data, effectAllowed: "none", dropEffect: "none", setData: (key, value) => data.set(key, value), clearData: (key) => data.delete(key) };
}

interface Fixture {
    window: Window;
    router: () => Router;
    controller: () => LayoutController;
    startPayload: (payload: DragPayload) => Promise<Transfer>;
}

interface FixtureOptions {
    readonly saved?: LayoutState;
    readonly sidebar?: boolean;
    readonly fullWorkbench?: boolean;
    readonly centerTabs?: { readonly max: number; readonly projectMax: number };
}

async function fixture(run: (f: Fixture) => Promise<void>, unavailable = hidden, options: FixtureOptions = {}): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, HTMLTemplateElement: window.HTMLTemplateElement,
        HTMLStyleElement: window.HTMLStyleElement, HTMLDivElement: window.HTMLDivElement, SVGElement: window.SVGElement,
        ShadowRoot: window.ShadowRoot, customElements: window.customElements, Event: window.Event,
        MouseEvent: window.MouseEvent, ResizeObserver: window.ResizeObserver, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadArcHomeSettings: async () => DEFAULT_ARC_HOME_SETTINGS,
        centerTabs: options.centerTabs,
        loadLayout: async () => options.saved, saveLayout: async () => {}, onEvent: () => () => {},
        loadSidebarSettings: async () => undefined, loadPins: async () => undefined, savePins: async () => {},
        loadSessionTags: async () => ({ sessions: {}, recent: [], order: [] }), updateState: async () => undefined,
        gitRead: async (request: { readonly kind: string }) => request.kind === "paths"
            ? { kind: "paths", ok: true, paths: [], truncated: false }
            : { kind: "state", ok: true, state: { repo: false } },
    } });
    const environment = { connection: { phase: "disconnected", sessionRows: [] }, log: new OutputLog(), refreshSessions: () => {} } as unknown as ViewEnvironment;
    let controller: LayoutController;
    let router: Router;
    let drag: ReturnType<typeof useDrag>;
    function Contents() {
        router = useRouter();
        drag = useDrag();
        const filled = useWindowFill();
        const [titlebar, setTitlebar] = useState<HTMLElement | null>(null);
        const [center, setCenter] = useState<HTMLElement | null>(null);
        const [rightBody, setRightBody] = useState<HTMLDivElement | null>(null);
        const [rightFrame, setRightFrame] = useState<HTMLElement | null>(null);
        const centerDrop = useContentDropTarget("content.titlebar.center", "center", !filled);
        const rightDrop = useContentDropTarget("content.rightPane", "rightHeader", controller.layout.locations.rightPane.visible);
        return <>
            <TitleBar title={<CenterContentTitle title="Center" />} sidebarShown showChatControls onElement={setTitlebar} dropTarget={centerDrop} />
            <WindowFillButton target={{ tab: "files", view: "core.files" }} />
            {options.sidebar ? <><LocationPane location="sidebar" /><DropStrip location="panel" /></> : null}
            <main ref={setCenter} />
            {controller.layout.locations.rightPane.visible
                ? <ContentPane area="rightPane" contentDrop={rightDrop} bodyRef={setRightBody} paneRef={setRightFrame} /> : null}
            <LiveContent root={node as unknown as HTMLElement} center={center} rightPane={rightBody}
                rightVisible={controller.layout.locations.rightPane.visible} titlebar={titlebar} rightFrame={rightFrame}
                centerDrop={centerDrop} rightDrop={rightDrop} platform="darwin" />
        </>;
    }
    function Observe() {
        router = useRouter();
        drag = useDrag();
        return null;
    }
    function GuardedContent() {
        const guarded = useRouter();
        return <WorkbenchProvider layout={controller.layout} dispatch={guarded.dispatchLayout} run={controller.run} hidden={unavailable}>
            <ViewEnvContext.Provider value={environment}>
                {options.fullWorkbench ? <><Observe /><Workbench platform="darwin" /></> : <><ContentMoveCommands /><Contents /></>}
            </ViewEnvContext.Provider>
        </WorkbenchProvider>;
    }
    function Harness() {
        controller = useLayout(unavailable, kinds);
        return <RouterProvider commands={controller.commands} loaded={controller.loaded}
            workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
            dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
            <GuardedContent />
        </RouterProvider>;
    }
    const node = window.document.createElement("div");
    window.document.body.appendChild(node);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(node as unknown as HTMLElement);
    try {
        chatTabs.reset();
        await act(async () => { root.render(<Harness />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller!.loaded).toBe(true);
        await run({ window, router: () => router, controller: () => controller, startPayload: async (payload) => {
            const data = transfer();
            await act(async () => { drag.start(payload, { currentTarget: node, dataTransfer: data } as never); await new Promise((resolve) => setTimeout(resolve, 5)); });
            return data;
        } });
    } finally {
        await act(async () => { restoreWindowFill(); root.unmount(); });
        clearActiveSession("round6-session");
        chatTabs.reset();
        pageTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

function element(f: Fixture, selector: string): Element {
    const found = f.window.document.querySelector(selector);
    expect(found).not.toBeNull();
    return found as unknown as Element;
}

async function contextMenu(f: Fixture, selector: string): Promise<void> {
    await act(async () => {
        element(f, selector).dispatchEvent(new f.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event);
    });
}

function menuEntry(f: Fixture, label: string): HTMLElement {
    const entry = Array.from(f.window.document.querySelectorAll('[role="menuitem"]')).find((item) => item.textContent === label);
    expect(entry).toBeDefined();
    return entry as unknown as HTMLElement;
}

function menuLabels(f: Fixture): string[] {
    return Array.from(f.window.document.querySelectorAll('[role="menuitem"]'), (item) => item.textContent ?? "");
}

function menuSnapshot(f: Fixture): string[] {
    const menu = element(f, '[role="menu"]');
    return Array.from(menu.children, (item) => item.getAttribute("role") === "separator" ? "|"
        : `${item.textContent}:${item.getAttribute("aria-checked")}:${item.getAttribute("aria-disabled")}`);
}

function anyMenuEntry(f: Fixture, label: string): HTMLElement {
    const entry = Array.from(f.window.document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]'))
        .find((item) => item.textContent === label);
    expect(entry).toBeDefined();
    return entry as unknown as HTMLElement;
}

async function closeMenu(f: Fixture): Promise<void> {
    await act(async () => element(f, '[role="menu"]').dispatchEvent(new f.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event));
}

async function event(f: Fixture, target: Element, type: string, data: Transfer): Promise<Event> {
    const e = new f.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(e, { dataTransfer: { value: data }, clientX: { value: 0 }, clientY: { value: 0 } });
    await act(async () => { target.dispatchEvent(e as unknown as Event); if (type === "dragstart") await new Promise((resolve) => setTimeout(resolve, 5)); });
    return e as unknown as Event;
}

async function begin(f: Fixture, selector: string): Promise<Transfer> {
    const data = transfer();
    await event(f, element(f, selector), "dragstart", data);
    expect(data.effectAllowed).toBe("move");
    expect(data.data.has("text/plain")).toBe(false);
    return data;
}

async function openCenter(f: Fixture): Promise<string> {
    await act(async () => f.router().navigate(session));
    return f.router().workbench.layout.panes.center.active!;
}

async function openTab(f: Fixture, id: string, container: string): Promise<void> {
    await act(async () => f.controller().dispatch({ type: "openTab", container, tab: id }));
}

test("@core repaired Chat stays out of the sidebar and its move and drag targets work", async () => {
    const base = defaultLayout();
    const repaired = parseLayout({
        ...base,
        containerLocation: { "core.chat": "sidebar" },
        containerOrder: { ...base.containerOrder, sidebar: ["core.chat", "core.sessions"] },
        locations: { ...base.locations, sidebar: { ...base.locations.sidebar, active: "core.chat" } },
    })!;
    await fixture(async (f) => {
        expect(f.controller().layout.locations.sidebar.active?.id).toBe("core.sessions");
        expect(f.window.document.querySelector('[data-location="sidebar"] [data-view="core.chat"]')).toBeNull();
        expect(f.window.document.querySelector('[data-location="sidebar"] [data-container="core.chat"]')).toBeNull();
        const center = await openCenter(f);
        expect(f.window.document.querySelector('[aria-label="Move to side pane"]')).toBeNull();
        await contextMenu(f, ".titlebar-title");
        const move = menuEntry(f, "Move to side pane");
        expect(move.getAttribute("aria-disabled")).toBe("false");
        await act(async () => move.click());
        expect(f.router().workbench.layout.panes.center.tabs.some((tab) => tab.id === center)).toBe(false);
        expect(f.router().workbench.layout.panes.rightPane.active).toBe(center);
        expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === center)).toBe(true);
        await openTab(f, "another-chat", "core.chat");

        for (const payload of [
            { kind: "item", type: "pane.tab", id: "another-chat" },
            { kind: "container", id: "core.chat" },
            { kind: "view", id: "core.chat" },
        ] as const) {
            const data = payload.kind === "item" ? await begin(f, '[data-tab="another-chat"]') : await f.startPayload(payload);
            for (const selector of [
                '[data-location="sidebar"] .location-body',
                '[data-switcher="sidebar"]',
                '[data-view-header="core.sessions"]',
            ]) {
                const target = element(f, selector);
                expect(target.hasAttribute("data-drop")).toBe(false);
                expect((await event(f, target, "dragover", data)).defaultPrevented).toBe(false);
            }
            expect(f.window.document.querySelector('[data-drop-zone="panel"]')).toBeNull();
            const rightStrip = element(f, '[data-switcher="rightPane"]');
            expect(rightStrip.getAttribute("data-drop")).toBe("available");
            if (payload.kind === "item") {
                expect((await event(f, rightStrip, "dragover", data)).defaultPrevented).toBe(true);
                await event(f, rightStrip, "drop", data);
                expect(f.router().workbench.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["another-chat", center]);
            }
        }
    }, hidden, { saved: repaired, sidebar: true });
});

test("@core right Chat tab menu moves and closes without container location actions", async () => {
    await fixture(async (f) => {
        await openTab(f, "chat", "core.chat");
        await act(async () => chatTabs.add("chat", { kind: "session", agentId: "crow-b", title: "Crow B", folder: undefined, chat: true }));
        expect(f.window.document.querySelector(".content-move")).toBeNull();
        await contextMenu(f, '[data-tab="chat"]');
        expect(menuLabels(f)).toEqual(["Move to center", "Close Crow B"]);
        expect(element(f, '[role="menu"]').lastElementChild?.getAttribute("role")).toBe("menuitem");
        expect(menuEntry(f, "Move to center").getAttribute("aria-disabled")).toBe("false");
        await act(async () => menuEntry(f, "Move to center").click());
        expect(f.router().workbench.layout.panes.center.active).toBe("chat");
        expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === "chat")).toBe(false);

        await openTab(f, "close-chat", "core.chat");
        await contextMenu(f, '[data-tab="close-chat"]');
        expect(menuLabels(f)).toEqual(["Move to center", "Close Chat"]);
        expect(element(f, '[role="menu"]').lastElementChild?.getAttribute("role")).toBe("menuitem");
        expect(menuEntry(f, "Move to center").getAttribute("aria-disabled")).toBe("false");
        await act(async () => menuEntry(f, "Close Chat").click());
        expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === "close-chat")).toBe(false);
        expect(f.router().workbench.layout.panes.center.active).toBe("chat");
    });
});

test("@core moving an Arc draft preserves it and its close guard revalidates", async () => {
    await fixture(async (f) => {
        await act(async () => f.controller().dispatch({ type: "openTab", container: "core.chat", tab: "chat", area: "center" }));
        await act(async () => chatTabs.add("chat", { kind: "session", agentId: "crow-b", title: "Crow B", folder: undefined, chat: true }));
        await act(async () => f.router().navigate({ kind: "arcTask", taskId: "task-1" }));
        const task = f.router().workbench.layout.panes.center.active!;
        let discarded = 0;
        const unregister = registerArcDraft({ tab: task, isDirty: () => true, isSaving: () => false, discard: () => { discarded += 1; } });
        try {
            await act(async () => f.router().dropItem({ type: "pane.tab", id: task }, "rightPane"));
            expect(f.window.document.querySelector('[role="dialog"]') === null).toBe(true);
            expect(f.router().workbench.layout.panes.center.active).toBe("chat");
            expect(f.router().workbench.layout.panes.rightPane.active).toBe(task);
            await act(async () => (element(f, `[data-close="${task}"]`) as HTMLButtonElement).click());
            expect(f.window.document.querySelector('[role="dialog"]') !== null).toBe(true);
            const cancel = Array.from(f.window.document.querySelectorAll("button")).find((button) => button.textContent === "Keep editing");
            expect(cancel).toBeDefined();
            await act(async () => cancel!.click());
            expect(discarded).toBe(0);
            expect(f.router().workbench.layout.panes.rightPane.active).toBe(task);

            await act(async () => (element(f, `[data-close="${task}"]`) as HTMLButtonElement).click());
            await act(async () => f.controller().dispatch({ type: "closeTab", tab: task }));
            const confirm = Array.from(f.window.document.querySelectorAll("button")).find((button) => button.textContent === "Discard changes");
            expect(confirm).toBeDefined();
            await act(async () => confirm!.click());
            expect(discarded).toBe(0);
            expect(f.router().workbench.layout.panes.center.active).toBe("chat");
            expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === task)).toBe(false);
        } finally {
            unregister();
        }
    });
});

test("@core right dedicated page menu retains container location actions", async () => {
    await fixture(async (f) => {
        await openTab(f, "usage", pageKindId("/usage"));
        await contextMenu(f, '[data-tab="usage"]');
        expect(menuLabels(f)).toEqual([
            "Move to center", "Close Usage", "Hide Usage", "Move to Sidebar",
            "Move to Right Pane", "Move to Panel", "Reset Location",
        ]);
        expect(menuEntry(f, "Move to center").getAttribute("aria-disabled")).toBe("false");
        expect(menuEntry(f, "Move to Right Pane").getAttribute("aria-disabled")).toBe("true");
        await act(async () => menuEntry(f, "Move to center").click());
        expect(f.router().workbench.layout.panes.center.active).toBe("usage");
    });
});

function savedFilesSidebar(generated = false): LayoutState {
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    for (const kind of pageKinds([])) registerPaneKind(contributions, kind);
    const registry = contributions.snapshot();
    let state = savedFilesSidebarLayout();
    if (generated) state = reduceLayout(state, { type: "moveView", view: CORE_CONTAINERS.files, to: { location: "sidebar" } }, registry);
    const parsed = parseLayout(JSON.parse(JSON.stringify(forSave(state, () => false))));
    expect(parsed).toBeDefined();
    return parsed!;
}

function expectSavedOtherLocations(f: Fixture): void {
    const state = f.controller().workbench.layout;
    expect(state.containerLocation["page:/usage"]).toBe("sidebar");
    expect(state.containerLocation["generated.page:/usage.2"]).toBe("rightPane");
    expect(state.viewContainer["page:/usage"]).toBe("generated.page:/usage.2");
    expect(state.locations.sidebar.size).toBe(543);
    expect(state.locations.rightPane.size).toBe(434);
    expect(state.locations.panel).toEqual({ visible: true, size: 405 });
    expect(state.panes.rightPane.tabs.some((tab) => tab.container === "generated.page:/usage.2")).toBe(false);
}

test("@core Files options and header share one menu with working local and layout actions", async () => {
    await fixture(async (f) => {
        const route = f.router().route;
        if (route.kind !== "home") throw new Error("Expected Home");
        const bridge = {
            gitRead: async () => ({ kind: "paths", ok: true, paths: [], truncated: false }),
        } as unknown as import("../../clients/ui/src/protocol/bridge.ts").DesktopBridge;
        let unpublish = () => {};
        try {
            await act(async () => { unpublish = publishNewChatFolder({ bridge, route, folder: "/fixture" }); });
            expect(f.window.document.querySelector('[data-view-header="core.files"] .view-actions')).toBeNull();
            await act(async () => (element(f, '[aria-label="Files options"]') as HTMLButtonElement).click());
            const expected = menuSnapshot(f);
            expect(expected).toContain("Close all tabs:null:true");
            expect(expected.indexOf("Hide Files:null:false")).toBe(expected.indexOf("Close all tabs:null:true") + 2);
            expect(expected[expected.indexOf("Hide Files:null:false") - 1]).toBe("|");
            expect(expected).toContain("Move to Right Pane:null:false");
            expect(expected).toContain("Reset Location:null:false");
            await closeMenu(f);
            await contextMenu(f, '[data-view-header="core.files"]');
            expect(menuSnapshot(f)).toEqual(expected);
            await closeMenu(f);
            await contextMenu(f, '[data-view="core.files"] .file-preview-path');
            expect(menuSnapshot(f)).toEqual(expected);
            await act(async () => anyMenuEntry(f, "Hide file tree").click());
            expect(element(f, '[data-view="core.files"] .files-tree').hasAttribute("hidden")).toBe(true);
            await contextMenu(f, '[data-view-header="core.files"]');
            expect(anyMenuEntry(f, "Show file tree")).toBeDefined();
            await act(async () => anyMenuEntry(f, "Tab size…").click());
            expect(menuSnapshot(f).map((item) => item.split(":")[0])).toEqual(["2", "4", "8"]);
            await act(async () => anyMenuEntry(f, "4").click());
            await contextMenu(f, '[data-view-header="core.files"]');
            await act(async () => anyMenuEntry(f, "Reset Location").click());
            expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
            expectSavedOtherLocations(f);
        } finally {
            await act(async () => unpublish());
        }
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core Changes options and header share one menu with working local and layout actions", async () => {
    await fixture(async (f) => {
        await act(async () => f.router().navigate({ kind: "session", agentId: "round6-session", title: "Crow", chat: false }));
        await openTab(f, "changes", CORE_CONTAINERS.changes);
        await act(async () => publishActiveSession({
            bridge: (f.window as unknown as { veraDesktop: DesktopBridge }).veraDesktop,
            agentId: "round6-session", contentId: "round6-session",
            title: "Crow", folder: "/fixture", chat: false, watch: { status: "idle" },
            send: () => {}, start: () => {},
        } as unknown as ActiveSession));
        const toolbar = element(f, '[data-view="core.changes"] .changes-toolbar');
        expect(toolbar.getAttribute("draggable")).toBe("true");
        const data = transfer();
        await event(f, toolbar, "dragstart", data);
        expect(data.data.get("text/plain")).toBe(CORE_CONTAINERS.changes);
        await event(f, toolbar, "dragend", data);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        expect(f.window.document.querySelector('[data-view-header="core.changes"] .view-actions')).toBeNull();
        await act(async () => (element(f, '[aria-label="More changes actions"]') as HTMLButtonElement).click());
        const expected = menuSnapshot(f);
        expect(expected).toContain("Collapse all files:null:true");
        expect(expected.indexOf("Hide Changes:null:false")).toBe(expected.indexOf("Copy changed file paths:null:false") + 2);
        expect(expected[expected.indexOf("Hide Changes:null:false") - 1]).toBe("|");
        await closeMenu(f);
        await contextMenu(f, '[data-view-header="core.changes"]');
        expect(menuSnapshot(f)).toEqual(expected);
        await closeMenu(f);
        await contextMenu(f, '[data-view="core.changes"] .changes-toolbar-start');
        expect(menuSnapshot(f)).toEqual(expected);
        await act(async () => anyMenuEntry(f, "Scroll long lines").click());
        await contextMenu(f, '[data-view-header="core.changes"]');
        expect(anyMenuEntry(f, "Scroll long lines").getAttribute("aria-checked")).toBe("true");
        await act(async () => anyMenuEntry(f, "Move to Sidebar").click());
        expect(f.controller().layout.locations.sidebar.active?.views.some((view) => view.id === CORE_CONTAINERS.changes)).toBe(true);
        await act(async () => {
            f.controller().dispatch({ type: "moveView", view: CORE_CONTAINERS.changes, to: { container: CORE_CONTAINERS.sessions } });
            f.controller().dispatch({ type: "activateContainer", container: CORE_CONTAINERS.sessions });
            f.controller().dispatch({ type: "setViewCollapsed", view: CORE_CONTAINERS.changes, collapsed: true });
        });
        await act(async () => (element(f, '[data-view-header="core.changes"] .view-actions') as HTMLButtonElement).click());
        expect(anyMenuEntry(f, "Copy changed file paths")).toBeDefined();
        expect(element(f, '[role="menu"]').closest("[hidden]")).toBeNull();
        await act(async () => f.controller().dispatch({ type: "activateContainer", container: CORE_CONTAINERS.files }));
        expect(f.window.document.querySelector('[role="menu"]') === null).toBe(true);
        await act(async () => f.controller().dispatch({ type: "activateContainer", container: CORE_CONTAINERS.sessions }));
        expect(f.window.document.querySelector('[role="menu"]') === null).toBe(true);
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core collapsed Files header opens its own menu outside the hidden view body", async () => {
    await fixture(async (f) => {
        const route = f.router().route;
        if (route.kind !== "home") throw new Error("Expected Home");
        const bridge = { gitRead: async () => ({ kind: "paths", ok: true, paths: [], truncated: false }) } as unknown as DesktopBridge;
        let unpublish = () => {};
        try {
            await act(async () => {
                unpublish = publishNewChatFolder({ bridge, route, folder: "/fixture" });
                f.controller().dispatch({ type: "moveView", view: CORE_CONTAINERS.files, to: { container: CORE_CONTAINERS.sessions } });
                f.controller().dispatch({ type: "activateContainer", container: CORE_CONTAINERS.sessions });
                f.controller().dispatch({ type: "setViewCollapsed", view: CORE_CONTAINERS.files, collapsed: true });
            });
            expect(element(f, '[data-view="core.files"] .view-body').hasAttribute("hidden")).toBe(true);
            const button = element(f, '[data-view-header="core.files"] .view-actions') as HTMLButtonElement;
            await act(async () => button.click());
            const expected = menuSnapshot(f);
            expect(expected.some((item) => item.startsWith("Preview tabs:"))).toBe(true);
            expect(element(f, '[role="menu"]').closest("[hidden]")).toBeNull();
            await closeMenu(f);
            await contextMenu(f, '[data-view-header="core.files"]');
            expect(menuSnapshot(f)).toEqual(expected);
            expect(element(f, '[role="menu"]').closest("[hidden]")).toBeNull();
        } finally {
            await act(async () => unpublish());
        }
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core switching containers closes a Files menu instead of leaving its portal open", async () => {
    await fixture(async (f) => {
        const route = f.router().route;
        if (route.kind !== "home") throw new Error("Expected Home");
        const bridge = { gitRead: async () => ({ kind: "paths", ok: true, paths: [], truncated: false }) } as unknown as DesktopBridge;
        let unpublish = () => {};
        try {
            await act(async () => { unpublish = publishNewChatFolder({ bridge, route, folder: "/fixture" }); });
            await contextMenu(f, '[data-view-header="core.files"]');
            expect(f.window.document.querySelector('[role="menu"]') !== null).toBe(true);
            await act(async () => f.controller().dispatch({ type: "activateContainer", container: CORE_CONTAINERS.sessions }));
            expect(f.window.document.querySelector('[role="menu"]') === null).toBe(true);
            await act(async () => f.controller().dispatch({ type: "activateContainer", container: CORE_CONTAINERS.files }));
            expect(f.window.document.querySelector('[role="menu"]') === null).toBe(true);
        } finally {
            await act(async () => unpublish());
        }
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core empty Files and Changes and Sessions retain their generic view menus", async () => {
    await fixture(async (f) => {
        await openTab(f, "changes", CORE_CONTAINERS.changes);
        for (const view of ["core.files", "core.changes", "core.sessions"]) {
            expect(f.window.document.querySelector(`[data-view-header="${view}"] .view-actions`)).not.toBeNull();
        }
        expect(f.window.document.querySelector('[aria-label="Files options"]')).toBeNull();
        expect(f.window.document.querySelector('[aria-label="More changes actions"]')).toBeNull();
        await contextMenu(f, '[data-view-header="core.changes"]');
        expect(menuLabels(f)).toContain("Reset Location");
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core restored sidebar Files body shows its source and loads the selected folder", async () => {
    await fixture(async (f) => {
        const body = element(f, '[data-view="core.files"] .view-body');
        expect(body.hasAttribute("hidden")).toBe(false);
        expect(body.textContent).toContain("Pick a folder to see its files.");
        expect(f.router().route.kind).toBe("home");
        const route = f.router().route;
        if (route.kind !== "home") throw new Error("Expected Home");
        const requests: string[] = [];
        const bridge = {
            gitRead: async (request: { readonly folder: string }) => {
                requests.push(request.folder);
                return { kind: "paths", ok: true, paths: [{ path: "nest.txt", ignored: false, status: null }], truncated: false };
            },
        } as unknown as import("../../clients/ui/src/protocol/bridge.ts").DesktopBridge;
        let unpublish = () => {};
        try {
            await act(async () => {
                unpublish = publishNewChatFolder({ bridge, route, folder: "/fixture" });
                await new Promise((resolve) => setTimeout(resolve, 20));
            });
            expect(element(f, '[data-view="core.files"] .files-tree-search')).toBeDefined();
            expect(requests).toContain("/fixture");
            expectSavedOtherLocations(f);
        } finally {
            await act(async () => unpublish());
        }
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core restored sidebar Files view header resets to the right pane", async () => {
    await fixture(async (f) => {
        expect(f.controller().layout.locations.sidebar.active?.id).toBe(CORE_CONTAINERS.files);
        await contextMenu(f, '[data-view-header="core.files"]');
        await act(async () => menuEntry(f, "Reset Location").click());
        expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
        expect(f.controller().layout.locations.rightPane.visible).toBe(true);
        expect(f.controller().layout.locations.sidebar.containers.some((container) => container.id === CORE_CONTAINERS.files)).toBe(false);
        expectSavedOtherLocations(f);
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core restored sidebar Files icon resets and preserves deliberate location moves", async () => {
    await fixture(async (f) => {
        await contextMenu(f, '[data-switcher="sidebar"] [data-container="core.files"]');
        await act(async () => menuEntry(f, "Reset Location").click());
        expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
        await contextMenu(f, '[data-switcher="rightPane"] [data-container="core.files"]');
        await act(async () => menuEntry(f, "Move to Sidebar").click());
        expect(f.controller().layout.locations.sidebar.active?.id).toBe(CORE_CONTAINERS.files);
        expect(f.controller().layout.locations.rightPane.tabs.some((tab) => tab.container.id === CORE_CONTAINERS.files)).toBe(false);
        await contextMenu(f, '[data-switcher="sidebar"] [data-container="core.files"]');
        await act(async () => menuEntry(f, "Move to Right Pane").click());
        expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
        expectSavedOtherLocations(f);
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core restored generated Files icon resets its moved home container", async () => {
    const saved = savedFilesSidebar(true);
    const generated = saved.viewContainer[CORE_CONTAINERS.files]!;
    await fixture(async (f) => {
        expect(f.controller().layout.locations.sidebar.active?.id).toBe(generated);
        await contextMenu(f, `[data-switcher="sidebar"] [data-container="${generated}"]`);
        await act(async () => menuEntry(f, "Reset Location").click());
        expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
        expect(f.controller().workbench.layout.generated[generated]).toBeUndefined();
        expectSavedOtherLocations(f);
    }, hidden, { sidebar: true, saved });
});

test("@core restored Files view header can move it to the right pane", async () => {
    await fixture(async (f) => {
        await contextMenu(f, '[data-view-header="core.files"]');
        await act(async () => menuEntry(f, "Move to Right Pane").click());
        const active = f.controller().layout.locations.rightPane.activeTab?.container;
        expect(active?.views.some((view) => view.id === CORE_CONTAINERS.files)).toBe(true);
        expect(active?.generated).toBe(true);
        await contextMenu(f, '[data-placement="rightPane"] [data-view-header="core.files"]');
        await act(async () => menuEntry(f, "Reset Location").click());
        expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
        expectSavedOtherLocations(f);
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core restored sidebar Files view header drags to the visible right strip", async () => {
    await fixture(async (f) => {
        await act(async () => f.controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: true }));
        const data = transfer();
        await event(f, element(f, '[data-location="sidebar"] [data-view-header="core.files"]'), "dragstart", data);
        expect(data.effectAllowed).toBe("move");
        expect(data.data.get("text/plain")).toBe(CORE_CONTAINERS.files);
        const strip = element(f, '[data-switcher="rightPane"]');
        expect((await event(f, strip, "dragover", data)).defaultPrevented).toBe(true);
        await event(f, strip, "drop", data);
        const active = f.controller().layout.locations.rightPane.activeTab?.container;
        expect(active?.views.some((view) => view.id === CORE_CONTAINERS.files)).toBe(true);
        expect(active?.generated).toBe(true);
        expectSavedOtherLocations(f);
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core merged Files toolbar drags its view to the visible right strip", async () => {
    await fixture(async (f) => {
        const route = f.router().route;
        if (route.kind !== "home") throw new Error("Expected Home");
        const bridge = { gitRead: async () => ({ kind: "paths", ok: true, paths: [], truncated: false }) } as unknown as DesktopBridge;
        let unpublish = () => {};
        try {
            await act(async () => {
                unpublish = publishNewChatFolder({ bridge, route, folder: "/fixture" });
                f.controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: true });
            });
            const toolbar = element(f, '[data-view="core.files"] .file-preview-bar');
            expect(toolbar.getAttribute("draggable")).toBe("true");
            const data = transfer();
            await event(f, toolbar, "dragstart", data);
            expect(data.effectAllowed).toBe("move");
            expect(data.data.get("text/plain")).toBe(CORE_CONTAINERS.files);
            const strip = element(f, '[data-switcher="rightPane"]');
            expect((await event(f, strip, "dragover", data)).defaultPrevented).toBe(true);
            await event(f, strip, "drop", data);
            expect(f.controller().layout.locations.rightPane.activeTab?.container.views.some((view) => view.id === CORE_CONTAINERS.files)).toBe(true);
            expectSavedOtherLocations(f);
        } finally {
            await act(async () => unpublish());
        }
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core restored sidebar Files container drags to the visible right strip", async () => {
    await fixture(async (f) => {
        await act(async () => f.controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: true }));
        const data = transfer();
        await event(f, element(f, '[data-switcher="sidebar"] [data-container="core.files"]'), "dragstart", data);
        expect(data.effectAllowed).toBe("move");
        expect(data.data.get("text/plain")).toBe(CORE_CONTAINERS.files);
        const strip = element(f, '[data-switcher="rightPane"]');
        expect((await event(f, strip, "dragover", data)).defaultPrevented).toBe(true);
        await event(f, strip, "drop", data);
        expect(f.controller().layout.locations.rightPane.activeTab?.container.id).toBe(CORE_CONTAINERS.files);
        expectSavedOtherLocations(f);
    }, hidden, { sidebar: true, saved: savedFilesSidebar() });
});

test("@core pane header moves content while the tab strip shows an insertion marker", async () => {
    for (const selector of [".pane-top", '[data-switcher="rightPane"]']) {
        await fixture(async (f) => {
            await openTab(f, "files", "core.files");
            const id = await openCenter(f);
            const data = await begin(f, ".titlebar-title");
            expect(JSON.parse(data.data.get("application/x-vera-layout")!)).toEqual({ kind: "item", type: "pane.tab", id });
            expect((await event(f, element(f, selector), "dragover", data)).defaultPrevented).toBe(true);
            expect(data.dropEffect).toBe("move");
            expect(f.window.document.querySelector("[data-marker]") !== null).toBe(selector !== ".pane-top");
            await event(f, element(f, selector), "drop", data);
            expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === id)).toBe(true);
            expect(f.router().workbench.layout.panes.center.tabs.some((tab) => tab.id === id)).toBe(false);
        });
    }
});

test("@core drop target legacy pill reorder retains insertion marker", async () => {
    await fixture(async (f) => {
        await openTab(f, "first", "core.files");
        await openTab(f, "second", "core.browser");
        const close = element(f, '[data-close="second"]');
        expect(close.getAttribute("draggable")).toBe("false");
        const data = await begin(f, '[data-tab="second"]');
        const strip = element(f, '[data-switcher="rightPane"]');
        expect((await event(f, strip, "dragover", data)).defaultPrevented).toBe(true);
        expect(data.dropEffect).toBe("move");
        expect(element(f, '[data-tab="first"]').getAttribute("data-marker")).toBe("before");
        await event(f, strip, "drop", data);
        expect(f.router().workbench.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["second", "first"]);
    });
});

test("@core hidden right pane offers no strip for content view or container drags", async () => {
    await fixture(async (f) => {
        await act(async () => f.router().navigate({ kind: "extension", path: "/usage", title: "Usage" }));
        for (const selector of [".titlebar-title", '[data-view-header="core.files"]', '[data-container="core.files"]']) {
            const source = element(f, selector);
            const data = transfer();
            await event(f, source, "dragstart", data);
            expect(data.effectAllowed).toBe("move");
            expect(f.window.document.querySelector('[data-drop-zone="rightPane"]')).toBeNull();
            expect(f.controller().layout.locations.rightPane.visible).toBe(false);
            await event(f, source, "dragend", data);
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
        }
        expect(f.controller().layout.locations.sidebar.active?.id).toBe(CORE_CONTAINERS.files);
    }, hidden, { saved: savedFilesSidebarLayout(), sidebar: true, fullWorkbench: true });
});

test("@core hidden panel and sidebar strips still move containers and reveal their locations", async () => {
    await fixture(async (f) => {
        await act(async () => f.controller().dispatch({ type: "setLocationVisible", location: "panel", visible: false }));
        let source = element(f, '[data-switcher="sidebar"] [data-container="core.files"]');
        let data = transfer();
        await event(f, source, "dragstart", data);
        let strip = element(f, '[data-drop-zone="panel"]');
        expect((await event(f, strip, "dragover", data)).defaultPrevented).toBe(true);
        await event(f, strip, "drop", data);
        expect(f.controller().layout.locations.panel.visible).toBe(true);
        expect(f.controller().layout.locations.panel.active?.id).toBe(CORE_CONTAINERS.files);
        await act(async () => f.controller().dispatch({ type: "setLocationVisible", location: "sidebar", visible: false }));
        source = element(f, '[data-switcher="panel"] [data-container="core.files"]');
        data = transfer();
        await event(f, source, "dragstart", data);
        strip = element(f, '[data-drop-zone="sidebar"]');
        expect((await event(f, strip, "dragover", data)).defaultPrevented).toBe(true);
        await event(f, strip, "drop", data);
        expect(f.controller().layout.locations.sidebar.visible).toBe(true);
        expect(f.controller().layout.locations.sidebar.active?.id).toBe(CORE_CONTAINERS.files);
        expect(f.window.document.querySelector('[data-drop-zone="rightPane"]')).toBeNull();
    }, hidden, { saved: savedFilesSidebarLayout(), fullWorkbench: true });
});

test("@core drop target titlebar accepts Files, generic pages and Chat", async () => {
    await fixture(async (f) => {
        await openTab(f, "files", "core.files");
        await openTab(f, "page", GENERIC_PAGE_KIND);
        await openTab(f, "chat", "core.chat");
        await act(async () => chatTabs.add("chat", { kind: "session", agentId: "crow-b", title: "Crow B", folder: undefined, chat: true }));
        for (const tab of ["files", "page", "chat"]) {
            const data = await begin(f, `[data-tab="${tab}"]`);
            const title = element(f, ".titlebar");
            expect((await event(f, title, "dragover", data)).defaultPrevented).toBe(true);
            expect(data.dropEffect).toBe("move");
            await event(f, title, "drop", data);
            expect(f.router().workbench.layout.panes.center.active).toBe(tab);
            expect(f.router().workbench.layout.panes.rightPane.tabs.some((item) => item.id === tab)).toBe(false);
        }
    });
});

test("drop target stale payload and refused nested center stay unadvertised", async () => {
    await fixture(async (f) => {
        await openTab(f, "files", "core.files");
        const id = await openCenter(f);
        const data = await begin(f, ".titlebar-title");
        await act(async () => f.router().dispatchLayout({ type: "closeTab", tab: id }));
        const switcher = element(f, '[data-switcher="rightPane"]');
        expect((await event(f, switcher, "dragover", data)).defaultPrevented).toBe(false);
        expect(data.dropEffect).toBe("none");
        expect(element(f, ".pane-top").hasAttribute("data-drop")).toBe(false);
        expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === id)).toBe(false);
        const staleCenter = await f.startPayload({ kind: "item", type: "pane.tab", id });
        expect((await event(f, switcher, "dragover", staleCenter)).defaultPrevented).toBe(false);
        expect(staleCenter.dropEffect).toBe("none");
        expect(element(f, ".pane-top").hasAttribute("data-drop")).toBe(false);
        const stale = await f.startPayload({ kind: "item", type: "pane.tab", id: "missing" });
        expect((await event(f, element(f, ".titlebar"), "dragover", stale)).defaultPrevented).toBe(false);
        expect(stale.dropEffect).toBe("none");
    });
});

test("drop target browser header accepts center", async () => {
    await fixture(async (f) => {
        await openTab(f, "browser", "core.browser");
        const id = await openCenter(f);
        const data = await begin(f, ".titlebar-title");
        const header = element(f, ".pane-top");
        expect((await event(f, header, "dragover", data)).defaultPrevented).toBe(true);
        expect(data.dropEffect).toBe("move");
        await event(f, header, "drop", data);
        expect(f.router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === id)).toBe(true);
    });
});

test("@core drop target window fill refuses center destination", async () => {
    await fixture(async (f) => {
        await openTab(f, "chat", "core.chat");
        await act(async () => chatTabs.add("chat", { kind: "session", agentId: "crow-b", title: "Crow B", folder: undefined, chat: true }));
        await openTab(f, "files", "core.files");
        await act(async () => (element(f, '[aria-label="Fill window"]') as HTMLButtonElement).click());
        const data = await begin(f, '[data-tab="chat"]');
        expect((await event(f, element(f, ".titlebar"), "dragover", data)).defaultPrevented).toBe(false);
        expect(data.dropEffect).toBe("none");
        expect(f.router().workbench.layout.panes.center.tabs.some((tab) => tab.id === "chat")).toBe(false);
    });
});

test("@core a full page draws no center strip, title text or right pane, and they return with the chat", async () => {
    await fixture(async (f) => {
        await openTab(f, "files", "core.files");
        const chat = await openCenter(f);
        const center = () => f.window.document.querySelector('.location[data-location="center"] > .pane-top');
        const right = () => element(f, ".right-pane-slot").hasAttribute("hidden");
        expect(center() === null).toBe(false);
        expect(right()).toBe(false);

        await act(async () => f.router().navigate({ kind: "work" }));
        expect(center() === null).toBe(true);
        expect(right()).toBe(true);
        expect(element(f, ".titlebar-title").textContent).toBe("");

        await act(async () => f.router().navigate(session));
        expect(center() === null).toBe(false);
        expect(f.router().workbench.layout.panes.center.active).toBe(chat);
        expect(right()).toBe(false);
    }, hidden, { fullWorkbench: true });
});

test("@core the strip leaves out pages, and a drop lands by the tab it was dropped before", async () => {
    await fixture(async (f) => {
        const open = async (id: string) => {
            await act(async () => f.controller().dispatch({ type: "openTab", container: "core.files", tab: id, area: "center" }));
        };
        await open("one");
        await act(async () => f.router().navigate({ kind: "work" }));
        await open("two");
        await open("three");
        const stored = () => f.router().workbench.layout.panes.center.tabs.map((tab) => tab.id);
        const before = stored();
        const page = before.find((id) => f.window.document.querySelector(`[data-tab="${id}"]`) === null)!;
        expect(before.indexOf(page)).toBeGreaterThan(before.indexOf("one"));

        // A pointer at 0 falls before the tab "two" and after every tab left of it.
        const drawn = Array.from(f.window.document.querySelectorAll('.switcher[data-switcher="center"] [data-tab]')) as unknown as HTMLElement[];
        const at = drawn.findIndex((tab) => tab.dataset.tab === "two");
        drawn.forEach((tab, index) => {
            tab.getBoundingClientRect = () => ({ left: (index - at) * 100 + 10, width: 50, top: 0, height: 20 }) as DOMRect;
        });
        const data = await begin(f, '[data-tab="three"]');
        const strip = element(f, '.switcher[data-switcher="center"]');
        await event(f, strip, "dragover", data);
        await event(f, strip, "drop", data);

        const expected = before.filter((id) => id !== "three");
        expected.splice(expected.indexOf("two"), 0, "three");
        expect(stored()).toEqual(expected);
    }, hidden, { fullWorkbench: true, centerTabs: { max: 4, projectMax: 1 } });
});
