import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { TitleBar } from "../../clients/ui/src/components/TitleBar.tsx";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { routeTitle } from "../../clients/ui/src/pages/routes.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { CenterContentTitle, ContentMoveCommands } from "../../clients/ui/src/workbench/ContentControls.tsx";
import { WorkbenchProvider } from "../../clients/ui/src/workbench/WorkbenchProvider.tsx";
import { PaneTabContext, usePublishTabTitle } from "../../clients/ui/src/workbench/tab-context.tsx";

const session = (agentId: string) => ({ kind: "session", agentId, title: agentId, chat: true } as const);
const page = { kind: "extension", path: "/x/example/page", title: "Example page" } as const;
const kinds = pageKinds([]);

async function fixture(run: (f: { window: Window; router: () => Router; publish: (title: string) => Promise<void> }) => Promise<void>, unavailable = new Set<string>()): Promise<void> {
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
        loadLayout: async () => undefined, saveLayout: async () => {}, onEvent: () => () => {},
    } });
    const environment = { connection: { phase: "disconnected", sessionRows: [] }, refreshSessions: () => {} } as unknown as ViewEnvironment;
    let router: Router;
    let controller: LayoutController;
    let setTitle: (title: string) => void = () => {};
    function Publish({ title }: { readonly title: string }) { usePublishTabTitle(title); return null; }
    function Header() {
        router = useRouter();
        const [title, update] = useState("");
        setTitle = update;
        const center = router.workbench.layout.panes.center.active;
        return <>
            <TitleBar title={<CenterContentTitle title={routeTitle(router.route)} />} sidebarShown showChatControls />
            {center && title ? <PaneTabContext.Provider value={center}><Publish title={title} /></PaneTabContext.Provider> : null}
        </>;
    }
    function Fixture() {
        controller = useLayout(unavailable, kinds);
        return <RouterProvider commands={controller.commands} loaded={controller.loaded}
            workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
            dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
            <WorkbenchProvider layout={controller.layout} dispatch={controller.dispatch} run={controller.run} hidden={unavailable}>
                <ViewEnvContext.Provider value={environment}><ContentMoveCommands /><Header /></ViewEnvContext.Provider>
            </WorkbenchProvider>
        </RouterProvider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        chatTabs.reset();
        await act(async () => { root.render(<Fixture />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller!.loaded).toBe(true);
        await run({ window, router: () => router, publish: async (title) => { await act(async () => setTitle(title)); } });
    } finally {
        await act(async () => root.unmount());
        chatTabs.reset();
        pageTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

async function openTitleMenu(window: Window): Promise<void> {
    const title = window.document.querySelector(".titlebar-title")!;
    await act(async () => {
        title.dispatchEvent(new window.MouseEvent("contextmenu", {
            bubbles: true, cancelable: true, clientX: 40, clientY: 50,
        }));
    });
}

function menuItem(window: Window): HTMLElement {
    const entries = window.document.querySelectorAll('[role="menuitem"]');
    expect(entries).toHaveLength(1);
    expect(entries[0]!.textContent).toBe("Move to side pane");
    return entries[0] as unknown as HTMLElement;
}

async function moveByMenu(window: Window): Promise<void> {
    await openTitleMenu(window);
    const item = menuItem(window);
    expect(item.getAttribute("aria-disabled")).toBe("false");
    await act(async () => item.click());
}

function drag(window: Window, title: Element): Map<string, string> {
    const data = new Map<string, string>([["text/plain", "old"]]);
    const event = new window.Event("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: {
        setData: (type: string, value: string) => data.set(type, value),
        clearData: (type: string) => data.delete(type), effectAllowed: "none",
    } });
    title.dispatchEvent(event as unknown as Event);
    return data;
}

test("@core center Chat title publishes, drags, and moves by context menu", async () => {
    await fixture(async ({ window, router, publish }) => {
        await act(async () => router().navigate(session("chat-a")));
        const id = router().workbench.layout.panes.center.active!;
        expect(window.document.querySelectorAll(".titlebar-title")).toHaveLength(1);
        const title = window.document.querySelector(".titlebar-title")!;
        expect(title.textContent).toBe("chat-a");
        await publish("Renamed chat");
        expect(title.textContent).toBe("Renamed chat");
        expect(title.getAttribute("draggable")).toBe("true");
        expect(title.getAttribute("data-content-drag")).toBe("center");
        let data: Map<string, string> = new Map();
        await act(async () => { data = drag(window, title as unknown as Element); });
        expect(JSON.parse(data.get("application/x-vera-layout")!)).toEqual({ kind: "item", type: "pane.tab", id });
        expect(data.has("text/plain")).toBe(false);
        expect(window.document.querySelector('[aria-label="Move to side pane"]')).toBeNull();
        await moveByMenu(window);
        expect(router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === id)).toBe(true);
        expect(router().workbench.layout.panes.center.tabs.some((tab) => tab.id === id)).toBe(false);
    });
});

test("@core the center title is blank while the Library covers the center tab", async () => {
    await fixture(async ({ window, router }) => {
        await act(async () => router().navigate(session("chat-a")));
        const title = () => window.document.querySelector(".titlebar-title")!;
        expect(title().textContent).toBe("chat-a");
        await act(async () => router().navigate({ kind: "library" }));
        expect(title().textContent).toBe("");
        expect(title().getAttribute("draggable")).toBeNull();
    });
});

test("@core generic page swaps with a shown movable page through its context menu", async () => {
    await fixture(async ({ window, router, publish }) => {
        await act(async () => router().navigate(page));
        const first = router().workbench.layout.panes.center.active!;
        pageTabs.show(first, page.path);
        await moveByMenu(window);
        await act(async () => router().navigate({ ...page, path: "/x/example/other", title: "Other page" }));
        const second = router().workbench.layout.panes.center.active!;
        expect(window.document.querySelectorAll(".titlebar-title")).toHaveLength(1);
        const title = window.document.querySelector(".titlebar-title")!;
        expect(title.textContent).toBe("Other page");
        await publish("Renamed page");
        expect(title.textContent).toBe("Renamed page");
        expect(title.getAttribute("draggable")).toBe("true");
        let data: Map<string, string> = new Map();
        await act(async () => { data = drag(window, title as unknown as Element); });
        expect(JSON.parse(data.get("application/x-vera-layout")!)).toEqual({ kind: "item", type: "pane.tab", id: second });
        expect(data.has("text/plain")).toBe(false);
        await openTitleMenu(window);
        const menu = window.document.querySelector('[role="menu"]')!;
        expect(menuItem(window).getAttribute("aria-disabled")).toBe("false");
        await act(async () => {
            menu.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        });
        expect(router().workbench.layout.panes.center.active).toBe(first);
        expect(router().workbench.layout.panes.rightPane.tabs.some((tab) => tab.id === second)).toBe(true);
    });
});

test("@core a stale center title menu does not move a replacement conversation", async () => {
    await fixture(async ({ window, router }) => {
        await act(async () => router().navigate(session("chat-a")));
        const original = router().workbench.layout.panes.center.active!;
        await openTitleMenu(window);
        expect(menuItem(window).getAttribute("aria-disabled")).toBe("false");
        await act(async () => router().navigate(session("chat-b")));
        const replacement = router().workbench.layout.panes.center.active!;
        await act(async () => menuItem(window).click());
        expect(router().workbench.layout.panes.center.active).toBe(replacement);
        expect(replacement).not.toBe(original);
        expect(router().workbench.layout.panes.center.tabs.map((tab) => tab.id)).toEqual([replacement]);
        expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(0);
    });
});

test("@core Home is movable and Settings has no move action or draggable title", async () => {
    await fixture(async ({ window, router }) => {
        await act(async () => router().navigate({ kind: "home" }));
        const home = window.document.querySelector(".titlebar-title")!;
        expect(home.getAttribute("draggable")).toBe("true");
        await openTitleMenu(window);
        expect(menuItem(window).getAttribute("aria-disabled")).toBe("false");
        await act(async () => window.document.querySelector('[role="menu"]')!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        await act(async () => router().navigate({ kind: "settings" }));
        const settings = window.document.querySelector(".titlebar-title")!;
        expect(window.document.querySelectorAll(".titlebar-title")).toHaveLength(1);
        await openTitleMenu(window);
        expect(window.document.querySelector('[role="menu"]') === null).toBe(true);
        expect(settings.hasAttribute("draggable")).toBe(false);
        expect(settings.hasAttribute("data-content-drag")).toBe(false);
    });
});

test("@core a refused non-chat move disables the menu item but leaves the title draggable", async () => {
    await fixture(async ({ window, router }) => {
        await act(async () => router().navigate(page));
        const id = router().workbench.layout.panes.center.active!;
        await act(async () => {
            for (let index = 0; index < 16; index++) {
                router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.files, tab: `file.${index}` });
            }
            router().dispatchLayout({ type: "setLocationVisible", location: "rightPane", visible: false });
        });
        const title = window.document.querySelector(".titlebar-title")!;
        await openTitleMenu(window);
        expect(menuItem(window).getAttribute("aria-disabled")).toBe("true");
        expect(title.getAttribute("draggable")).toBe("true");
        expect(title.getAttribute("data-content-drag")).toBe("center");
        let data: Map<string, string> = new Map();
        await act(async () => { data = drag(window, title as unknown as Element); menuItem(window).click(); });
        expect(JSON.parse(data.get("application/x-vera-layout")!)).toEqual({ kind: "item", type: "pane.tab", id });
        expect(data.has("text/plain")).toBe(false);
        expect(router().workbench.layout.panes.center.active).toBe(id);
    });
});

test("@core a chat can move into a full side pane through the title menu", async () => {
    await fixture(async ({ window, router }) => {
        await act(async () => router().navigate(session("chat-a")));
        const id = router().workbench.layout.panes.center.active!;
        await act(async () => {
            for (let index = 0; index < 16; index++) {
                router().dispatchLayout({ type: "openTab", container: CORE_CONTAINERS.files, tab: `file.${index}` });
            }
            router().dispatchLayout({ type: "setLocationVisible", location: "rightPane", visible: false });
        });
        await moveByMenu(window);
        expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(17);
        expect(router().workbench.layout.panes.rightPane.active).toBe(id);
        expect(router().workbench.layout.panes.center.tabs.some((tab) => tab.id === id)).toBe(false);
    });
});
