import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { shortcutCommand } from "../../clients/desktop/src/shortcuts.ts";
import type { BrowserState } from "../../clients/ui/src/browser/native-types.ts";
import { browserSlots } from "../../clients/ui/src/browser/slots.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { defaultLayout, MAX_TABS, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout, type LayoutAction } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { registerSidebarSessionCycle } from "../../clients/ui/src/views/sidebar-session-cycle.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { CORE_CONTAINERS, registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { ClosedTabs } from "../../clients/ui/src/workbench/closed-tabs.ts";
import { initialWorkbenchState, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const registry = new ContributionRegistry();
registerCoreContributions(registry);
const snapshot = registry.snapshot();
function apply(state: LayoutState, ...actions: LayoutAction[]): LayoutState {
    return actions.reduce((current, action) => reduceLayout(current, action, snapshot), state);
}

test("@core bracket shortcuts step previous/next while shifted brackets walk history", () => {
    const key = (code: string, shift: boolean, platform = "darwin") => shortcutCommand({
        type: "keyDown", code, shift, alt: false, meta: platform === "darwin", control: platform !== "darwin", isAutoRepeat: false,
    }, platform);
    expect(key("BracketLeft", false)).toBe("layout.previousTab");
    expect(key("BracketRight", false)).toBe("layout.nextTab");
    expect(key("KeyT", true)).toBe("layout.reopenTab");
    expect(key("BracketLeft", true)).toBe("go.back");
    expect(key("BracketRight", true)).toBe("go.forward");
    expect(key("BracketLeft", false, "linux")).toBe("layout.previousTab");
    expect(key("BracketLeft", true, "linux")).toBe("go.back");
    expect(key("KeyT", true, "win32")).toBe("layout.reopenTab");
});

test("@core cycling wraps only visible tabs in the selected pane", () => {
    let state = apply(defaultLayout(),
        { type: "openTab", container: CORE_CONTAINERS.files, tab: "center-one", area: "center" },
        { type: "openTab", container: CORE_CONTAINERS.plan, tab: "center-two", area: "center" },
        { type: "openTab", container: CORE_CONTAINERS.files, tab: "right-one", area: "rightPane" },
        { type: "openTab", container: CORE_CONTAINERS.plan, tab: "right-two", area: "rightPane" },
    );
    state = apply(state, { type: "cycleTab", direction: 1, area: "center" });
    expect(resolveLayout(state, snapshot).panes.center.activeTab?.id).toBe("center-one");
    expect(resolveLayout(state, snapshot).panes.rightPane.activeTab?.id).toBe("right-two");
    state = apply(state, { type: "cycleTab", direction: -1, area: "center" });
    expect(resolveLayout(state, snapshot).panes.center.activeTab?.id).toBe("center-two");
    state = apply(state, { type: "activateTab", tab: "right-two" }, { type: "cycleTab", direction: 1 });
    expect(resolveLayout(state, snapshot).panes.rightPane.activeTab?.id).toBe("right-one");
    const noRecency = { ...state, recentTabs: [] };
    const legacy = apply(noRecency, { type: "cycleTab", direction: 1 });
    expect(resolveLayout(legacy, snapshot).panes.center.activeTab?.id).toBe("center-one");
    expect(resolveLayout(legacy, snapshot).panes.rightPane.activeTab?.id).toBe("right-one");
    const hidden = apply(state, { type: "toggleLocation", location: "rightPane" });
    expect(apply(hidden, { type: "cycleTab", direction: 1, area: "rightPane" })).toBe(hidden);
    const one = apply(hidden, { type: "closeTab", tab: "center-one" });
    expect(apply(one, { type: "cycleTab", direction: 1, area: "center" })).toBe(one);
});

test("@core closed-tab history is bounded and independent for each pane", () => {
    const history = new ClosedTabs();
    let state: WorkbenchState = initialWorkbenchState(defaultLayout());
    for (let index = 0; index < MAX_TABS + 1; index += 1) {
        const id = `closed-${index}`;
        const before = { ...state, layout: apply(state.layout, { type: "openTab", container: CORE_CONTAINERS.files, tab: id, area: "center" }) };
        const after = { ...before, layout: apply(before.layout, { type: "closeTab", tab: id }) };
        history.record(before, after);
        state = after;
    }
    expect(history.peek("rightPane")).toBeUndefined();
    for (let index = MAX_TABS; index >= 1; index -= 1) {
        const selected = history.peek("center")!;
        expect(selected.entry.tab.id).toBe(`closed-${index}`);
        history.remove(selected.area, selected.entry);
    }
    expect(history.peek("center")).toBeUndefined();
});

async function fixture(
    run: (router: () => Router, controller: () => LayoutController) => Promise<void>,
    browser?: (command: string, value?: unknown) => Promise<BrowserState | undefined>,
    centerTabs?: { readonly max: number; readonly projectMax: number },
): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event,
        ResizeObserver: window.ResizeObserver, MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => undefined, saveLayout: async () => {}, onEvent: () => () => {}, browser,
        ...(centerTabs === undefined ? {} : { centerTabs }),
    } });
    let router: Router;
    let controller: LayoutController;
    const kinds = pageKinds([]);
    function Capture() { router = useRouter(); return null; }
    function Fixture() {
        controller = useLayout(new Set<string>(), kinds);
        return <RouterProvider commands={controller.commands} loaded={controller.loaded} workbench={controller.workbench}
            restoredSessionId={controller.restoredSessionId} dispatchWorkbench={controller.dispatchWorkbench}
            getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}><Capture /></RouterProvider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(window.document.body as unknown as HTMLElement);
    try {
        chatTabs.reset();
        pageTabs.reset();
        browserSlots.reset();
        await act(async () => { root.render(<Fixture />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller!.loaded).toBe(true);
        await run(() => router, () => controller);
    } finally {
        await act(async () => root.unmount());
        chatTabs.reset();
        pageTabs.reset();
        browserSlots.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

test("@core explicit close and reopen restore the conversation and former position", async () => {
    await fixture(async (router, controller) => {
        await act(async () => {
            router().navigate({ kind: "session", agentId: "first", title: "First", chat: true });
            router().navigate({ kind: "session", agentId: "second", title: "Second", chat: true });
        });
        const before = router().workbench.layout.panes.center;
        const closed = before.active!;
        const index = before.tabs.findIndex((tab) => tab.id === closed);
        await act(async () => router().dispatchLayout({ type: "closeTab", tab: closed }));
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "center" }));
        const pane = router().workbench.layout.panes.center;
        expect(pane.tabs[index]?.id).toBe(pane.active);
        expect(router().route).toMatchObject({ kind: "session", agentId: "second" });
        expect(pane.active).not.toBe(closed);
    });
});

test("@core a tab that a full center replaced reopens like a closed tab", async () => {
    await fixture(async (router, controller) => {
        const names = ["first", "second", "third", "fourth", "fifth"];
        for (const name of names) {
            await act(async () => router().navigate({ kind: "session", agentId: name, title: name, chat: true }));
        }
        const agents = () => router().workbench.layout.panes.center.tabs.map((tab) => tab.session?.agentId);
        expect(agents()).toHaveLength(4);
        expect(agents()).not.toContain("first");
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "center" }));
        expect(agents()).toHaveLength(4);
        expect(agents()).toContain("first");
        expect(router().route).toMatchObject({ kind: "session", agentId: "first" });
        expect(agents()).not.toContain("second");
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "center" }));
        expect(agents()).toContain("second");
    }, undefined, { max: 4, projectMax: 1 });
});

test("@core reopen after the last tab closes stays in its pane", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.files, tab: "last", area: "rightPane" }));
        const target = document.createElement("button");
        target.setAttribute("data-placement", "rightPane");
        document.body.appendChild(target);
        await act(async () => target.focus());
        await act(async () => controller().commands.execute("layout.closeTab"));
        target.remove();
        expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(0);
        await act(async () => controller().commands.execute("layout.reopenTab"));
        expect(router().workbench.layout.panes.rightPane.tabs[0]?.container).toBe(CORE_CONTAINERS.files);
    });
});

test("@core reopening an application page restores its path and query", async () => {
    await fixture(async (router, controller) => {
        const path = "/x/arc/todos?project=3&status=ready";
        await act(async () => router().navigate({ kind: "extension", path, title: "Todos" }));
        const original = router().workbench.layout.panes.center.active!;
        await act(async () => pageTabs.show(original, path));
        await act(async () => router().dispatchLayout({ type: "closeTab", tab: original }));
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "center" }));
        const restored = router().workbench.layout.panes.center.active!;
        expect(restored).not.toBe(original);
        expect(pageTabs.get(restored)).toBe(path);
        expect(router().route).toMatchObject({ kind: "extension", path });
    });
});

test("@core dirty closes enter reopen history only after discard", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().navigate({ kind: "arcTask", taskId: "task-1" }));
        const tab = router().workbench.layout.panes.center.active!;
        let dirty = true;
        const unregister = registerArcDraft({ tab, isDirty: () => dirty, isSaving: () => false, discard: () => { dirty = false; } });
        try {
            await act(async () => router().dispatchLayout({ type: "closeTab", tab }));
            const keep = Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "Keep editing");
            expect(keep).toBeDefined();
            await act(async () => keep!.click());
            await act(async () => controller().commands.execute("layout.reopenTab", { area: "center" }));
            expect(router().workbench.layout.panes.center.tabs.filter((entry) => entry.route?.kind === "arcTask")).toHaveLength(1);
            await act(async () => router().dispatchLayout({ type: "closeTab", tab }));
            const discard = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("Discard"));
            expect(discard).toBeDefined();
            await act(async () => discard!.click());
            expect(dirty).toBe(false);
            await act(async () => controller().commands.execute("layout.reopenTab", { area: "center" }));
            expect(router().route).toMatchObject({ kind: "arcTask", taskId: "task-1" });
        } finally {
            unregister();
        }
    });
});

test("@core automatic Browser reconciliation does not record a closed tab", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.browser, tab: "browser", area: "rightPane" }));
        await act(async () => router().dispatchLayout({ type: "closeTab", tab: "browser", automatic: true }));
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "rightPane" }));
        expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(0);
    });
});

test("@core queued Browser reopen preserves order across panes and binds before release", async () => {
    const address = "https://example.test/map?query=atlas#place";
    const empty: BrowserState = { tabs: [], active: null, toolsEnabled: false, toolsAvailable: false, toolsOffBehavior: "refuse", defaultBrowser: "pane" };
    const page = { id: 11, title: "Atlas", url: address, back: false, forward: false };
    const opened: BrowserState = { ...empty, tabs: [page], active: page.id, opened: page.id };
    const requests: { value: unknown; resolve: (state: BrowserState) => void }[] = [];
    const browser = (command: string, value?: unknown): Promise<BrowserState | undefined> => {
        if (command !== "open") return Promise.resolve(empty);
        return new Promise((resolve) => requests.push({ value, resolve }));
    };
    await fixture(async (router, controller) => {
        await act(async () => {
            router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.changes, tab: "changes", area: "rightPane" });
            router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.browser, tab: "browser", area: "rightPane" });
            router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.files, tab: "files", area: "center" });
            browserSlots.bind("browser", 10);
            browserSlots.read({ ...empty, tabs: [{ ...page, id: 10 }], active: 10 });
        });
        await act(async () => {
            router().dispatchLayout({ type: "closeTab", tab: "changes" });
            router().dispatchLayout({ type: "closeTab", tab: "browser" });
            router().dispatchLayout({ type: "closeTab", tab: "files" });
        });
        let liveAtRelease = false;
        const unsubscribe = browserSlots.subscribe(() => {
            const held = browserSlots.get();
            if (held.claims !== 0 || !held.native?.tabs.some((tab) => tab.id === page.id)) return;
            const tabs = router().workbench.layout.panes.rightPane.tabs;
            liveAtRelease = tabs.some((tab) => held.slots.get(tab.id)?.page === page.id);
        });
        try {
            await act(async () => {
                controller().commands.execute("layout.reopenTab", { area: "rightPane" });
                controller().commands.execute("layout.reopenTab", { area: "rightPane" });
                controller().commands.execute("layout.reopenTab", { area: "center" });
                await Promise.resolve();
            });
            expect(requests).toHaveLength(1);
            expect(requests[0]!.value).toBe(address);
            expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(0);
            await act(async () => { requests[0]!.resolve(opened); await Promise.resolve(); await Promise.resolve(); });
            const right = router().workbench.layout.panes.rightPane;
            expect(right.tabs.map((tab) => tab.container)).toEqual([CORE_CONTAINERS.changes, CORE_CONTAINERS.browser]);
            expect(right.tabs.find((tab) => tab.id === right.active)?.container).toBe(CORE_CONTAINERS.changes);
            expect(router().workbench.layout.panes.center.tabs.some((tab) => tab.container === CORE_CONTAINERS.files)).toBe(true);
            const browserTab = right.tabs.find((tab) => tab.container === CORE_CONTAINERS.browser)!;
            expect(browserSlots.slot(browserTab.id).page).toBe(page.id);
            expect(browserSlots.get().native?.tabs[0]?.url).toBe(address);
            expect(liveAtRelease).toBe(true);
        } finally {
            unsubscribe();
        }
    }, browser);
});

test("@core reopen retains its entry when the kind is at capacity", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.subagents, tab: "original", area: "rightPane" }));
        await act(async () => router().dispatchLayout({ type: "closeTab", tab: "original" }));
        await act(async () => router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.subagents, tab: "replacement", area: "center" }));
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "rightPane" }));
        expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(0);
        await act(async () => router().dispatchLayout({ type: "closeTab", tab: "replacement" }));
        await act(async () => controller().commands.execute("layout.reopenTab", { area: "rightPane" }));
        expect(router().workbench.layout.panes.rightPane.tabs[0]?.container).toBe(CORE_CONTAINERS.subagents);
    });
});

// A sidebar with one item, counting how often Previous or Next reached it.
function sidebarProbe(): { readonly opened: () => number; readonly dispose: () => void } {
    let opened = 0;
    const dispose = registerSidebarSessionCycle({
        getTargets: () => [{ key: "session:probe", open: () => { opened += 1; }, isCurrent: () => false }],
    });
    return { opened: () => opened, dispose };
}

test("@core next steps the sidebar when the center's only other tab is a page", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().navigate({ kind: "customize" }));
        await act(async () => router().navigate({ kind: "home" }));
        expect(router().workbench.layout.panes.center.tabs.map((tab) => tab.container)).toHaveLength(2);
        const sidebar = sidebarProbe();
        try {
            await act(async () => controller().commands.execute("layout.nextTab", { area: "center" }));
            expect(sidebar.opened()).toBe(1);
        } finally {
            sidebar.dispose();
        }
    }, undefined, { max: 4, projectMax: 1 });
});

test("@core next leaves a right pane that was clicked and then hidden", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.files, tab: "right", area: "rightPane" }));
        const target = document.createElement("button");
        target.setAttribute("data-placement", "rightPane");
        document.body.appendChild(target);
        await act(async () => target.focus());
        await act(async () => target.blur());
        await act(async () => router().dispatchLayout({ type: "toggleLocation", location: "rightPane" }));
        target.setAttribute("hidden", "");
        const sidebar = sidebarProbe();
        try {
            await act(async () => controller().commands.execute("layout.nextTab"));
            expect(sidebar.opened()).toBe(1);
        } finally {
            sidebar.dispose();
            target.remove();
        }
    });
});

test("@core next steps several center tabs when neither pane has focus", async () => {
    await fixture(async (router, controller) => {
        await act(async () => router().navigate({ kind: "session", agentId: "first", title: "First", chat: true }));
        await act(async () => router().navigate({ kind: "session", agentId: "second", title: "Second", chat: true }));
        const sidebar = sidebarProbe();
        try {
            await act(async () => controller().commands.execute("layout.nextTab"));
            expect(sidebar.opened()).toBe(0);
            expect(router().route).toMatchObject({ kind: "home" });
        } finally {
            sidebar.dispose();
        }
    }, undefined, { max: 4, projectMax: 1 });
});
