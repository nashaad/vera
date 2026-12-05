import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { act, useState } from "react";

import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { TitleBar } from "../../clients/ui/src/components/TitleBar.tsx";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { CenterContentTitle } from "../../clients/ui/src/workbench/ContentControls.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";
import { ContentPane } from "../../clients/ui/src/workbench/ContentPane.tsx";
import { useContentDropTarget } from "../../clients/ui/src/workbench/useContentDrop.ts";

interface Transfer {
    readonly data: Map<string, string>;
    effectAllowed: string;
    dropEffect: string;
    setData: (key: string, value: string) => void;
    clearData: (key: string) => void;
}

interface Fixture {
    readonly window: Window;
    readonly router: () => Router;
    readonly controller: () => LayoutController;
    readonly node: (selector: string) => HTMLElement;
    readonly event: (selector: string, type: string, data: Transfer, related?: Element) => Promise<Event>;
    readonly begin: (selector: string) => Promise<Transfer>;
    readonly setBounds: () => Promise<void>;
}

async function fixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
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
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => undefined, saveLayout: async () => {}, onEvent: () => () => {},
        loadSidebarSettings: async () => undefined, loadPins: async () => undefined, savePins: async () => {},
        loadSessionTags: async () => ({ sessions: {}, recent: [], order: [] }), updateState: async () => undefined,
    } });
    const rootNode = window.document.createElement("div");
    window.document.body.append(rootNode);
    const environment = { connection: { phase: "disconnected", sessionRows: [] }, refreshSessions: () => {} } as unknown as ViewEnvironment;
    const kinds = pageKinds([]);
    const hidden = new Set<string>();
    let controller!: LayoutController;
    let router!: Router;
    function Contents() {
        router = useRouter();
        const [titlebar, setTitlebar] = useState<HTMLElement | null>(null);
        const [center, setCenter] = useState<HTMLElement | null>(null);
        const [rightBody, setRightBody] = useState<HTMLDivElement | null>(null);
        const [rightFrame, setRightFrame] = useState<HTMLElement | null>(null);
        const centerDrop = useContentDropTarget("content.center", "center", true);
        const rightDrop = useContentDropTarget("content.rightPane", "rightHeader", controller.layout.locations.rightPane.visible);
        return <>
            <TitleBar title={<CenterContentTitle title="Center" />} sidebarShown showRightPaneToggle
                onElement={setTitlebar} dropTarget={centerDrop} />
            <div data-content-drop-region="center" data-trial-banner {...centerDrop.props}>Banner</div>
            <main ref={setCenter} />
            {controller.layout.locations.rightPane.visible
                ? <ContentPane area="rightPane" bodyRef={setRightBody} paneRef={setRightFrame} contentDrop={rightDrop} /> : null}
            <LiveContent root={rootNode as unknown as HTMLElement} center={center} rightPane={rightBody} rightVisible
                titlebar={titlebar} rightFrame={rightFrame} centerDrop={centerDrop} rightDrop={rightDrop} platform="darwin" />
        </>;
    }
    function Harness() {
        controller = useLayout(hidden, kinds);
        const workbench: WorkbenchApi = { layout: controller.layout, dispatch: controller.dispatch, run: controller.run, hidden, openMenu: () => {} };
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={controller.commands} loaded={controller.loaded}
                workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
                dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
                <ViewEnvContext.Provider value={environment}><DragProvider><Contents /></DragProvider></ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(rootNode as unknown as HTMLElement);
    const node = (selector: string): HTMLElement => {
        const found = rootNode.querySelector(selector);
        expect(found).not.toBeNull();
        return found as unknown as HTMLElement;
    };
    const event = async (selector: string, type: string, data: Transfer, related?: Element): Promise<Event> => {
        const action = new window.Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(action, {
            dataTransfer: { value: data }, clientX: { value: 0 }, clientY: { value: 0 }, relatedTarget: { value: related ?? null },
        });
        await act(async () => {
            node(selector).dispatchEvent(action as unknown as Event);
            if (type === "dragstart") await new Promise((resolve) => setTimeout(resolve, 5));
        });
        return action as unknown as Event;
    };
    const begin = async (selector: string): Promise<Transfer> => {
        const values = new Map<string, string>();
        const data: Transfer = {
            data: values, effectAllowed: "none", dropEffect: "none",
            setData: (key, value) => values.set(key, value), clearData: (key) => values.delete(key),
        };
        await event(selector, "dragstart", data);
        expect(data.effectAllowed).toBe("move");
        return data;
    };
    const setBounds = async (): Promise<void> => {
        const rect = (left: number, top: number, width: number, height: number) => ({
            left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}),
        });
        for (const [element, box] of [
            [rootNode, rect(10, 20, 1000, 700)],
            [node(".titlebar"), rect(30, 20, 600, 50)],
            [node("main"), rect(30, 70, 600, 500)],
            [node('[data-location="rightPane"]'), rect(650, 20, 300, 550)],
            [node(".pane-top"), rect(650, 20, 300, 50)],
            [node('[data-location="rightPane"] .location-body'), rect(650, 70, 300, 500)],
        ] as const) Object.defineProperty(element, "getBoundingClientRect", { configurable: true, value: () => box });
        await act(async () => window.dispatchEvent(new window.Event("resize")));
    };
    try {
        chatTabs.reset();
        await act(async () => { root.render(<Harness />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller.loaded).toBe(true);
        await run({ window, router: () => router, controller: () => controller, node, event, begin, setBounds });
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

async function openPage(f: Fixture, right: string): Promise<string> {
    await act(async () => {
        f.controller().dispatch({ type: "openTab", container: right, tab: "right-page" });
        f.router().navigate({ kind: "extension", path: "/usage", title: "Usage" });
    });
    await f.setBounds();
    return f.router().workbench.layout.panes.center.active!;
}

test("@core one full-pane outline shares header and body drops in both directions", async () => {
    await fixture(async (f) => {
        const center = await openPage(f, "page:/runs");
        const centerNode = f.node(`[data-live-content="${center}"]`);
        const rightNode = f.node('[data-live-content="right-page"]');
        const data = await f.begin(".titlebar-title");
        const outline = f.node('[data-content-drop-outline="rightPane"]');
        expect(f.window.document.querySelectorAll("[data-content-drop-outline]").length).toBe(1);
        expect(outline.getAttribute("data-drop")).toBe("available");
        expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height]).toEqual(["640px", "0px", "300px", "550px"]);
        expect(f.node(".pane-top").getAttribute("data-content-drop-active")).toBe("true");
        expect(f.node(".titlebar").hasAttribute("data-content-drop-active")).toBe(false);
        expect(f.node('[data-content-shield="rightPane"]').hasAttribute("data-drop")).toBe(false);
        expect((await f.event('[data-switcher="rightPane"]', "dragover", data)).defaultPrevented).toBe(true);
        expect(outline.getAttribute("data-drop")).toBe("available");
        expect((await f.event(".pane-top", "dragover", data)).defaultPrevented).toBe(true);
        expect(outline.getAttribute("data-drop")).toBe("over");
        await f.event(".pane-top", "dragleave", data, f.node('[data-content-shield="rightPane"]'));
        expect(outline.getAttribute("data-drop")).toBe("over");
        expect((await f.event('[data-content-shield="rightPane"]', "dragover", data)).defaultPrevented).toBe(true);
        await f.event('[data-content-shield="rightPane"]', "drop", data);
        expect(f.router().workbench.layout.panes.center.active).toBe("right-page");
        expect(f.router().workbench.layout.panes.rightPane.active).toBe(center);
        expect(f.node(`[data-live-content="${center}"]`)).toBe(centerNode);
        expect(f.node('[data-live-content="right-page"]')).toBe(rightNode);
        expect(f.window.document.querySelector("[data-content-drop-outline]")).toBeNull();
        expect(f.node(".pane-top").hasAttribute("data-content-drop-active")).toBe(false);

        const back = await f.begin(`[data-tab="${center}"]`);
        const centerOutline = f.node('[data-content-drop-outline="center"]');
        expect(f.window.document.querySelectorAll("[data-content-drop-outline]").length).toBe(1);
        expect([centerOutline.style.left, centerOutline.style.top, centerOutline.style.width, centerOutline.style.height]).toEqual(["20px", "0px", "600px", "550px"]);
        expect(f.node(".titlebar").getAttribute("data-content-drop-active")).toBe("true");
        expect(f.node(".pane-top").hasAttribute("data-content-drop-active")).toBe(false);
        expect((await f.event(".titlebar", "dragover", back)).defaultPrevented).toBe(true);
        expect(centerOutline.getAttribute("data-drop")).toBe("over");
        await f.event(".titlebar", "dragleave", back, f.node("[data-trial-banner]"));
        expect(centerOutline.getAttribute("data-drop")).toBe("over");
        expect((await f.event("[data-trial-banner]", "dragover", back)).defaultPrevented).toBe(true);
        await f.event(".titlebar", "dragleave", back, f.node('[data-content-shield="center"]'));
        expect(centerOutline.getAttribute("data-drop")).toBe("over");
        expect((await f.event('[data-content-shield="center"]', "dragover", back)).defaultPrevented).toBe(true);
        await f.event('[data-content-shield="center"]', "drop", back);
        expect(f.router().workbench.layout.panes.center.active).toBe(center);
        expect(f.router().workbench.layout.panes.rightPane.active).toBe("right-page");
        expect(f.node(`[data-live-content="${center}"]`)).toBe(centerNode);
        expect(f.node('[data-live-content="right-page"]')).toBe(rightNode);
        expect(f.node(".titlebar").hasAttribute("data-content-drop-active")).toBe(false);

        const headerRight = await f.begin(".titlebar-title");
        const rightOutline = f.node('[data-content-drop-outline="rightPane"]');
        expect(f.window.document.querySelectorAll("[data-content-drop-outline]").length).toBe(1);
        expect((await f.event(".pane-top", "dragover", headerRight)).defaultPrevented).toBe(true);
        expect(rightOutline.getAttribute("data-drop")).toBe("over");
        await f.event(".pane-top", "drop", headerRight);
        expect(f.router().workbench.layout.panes.center.active).toBe("right-page");
        expect(f.router().workbench.layout.panes.rightPane.active).toBe(center);

        const headerCenter = await f.begin(`[data-tab="${center}"]`);
        const restoredCenterOutline = f.node('[data-content-drop-outline="center"]');
        expect(f.window.document.querySelectorAll("[data-content-drop-outline]").length).toBe(1);
        expect((await f.event(".titlebar", "dragover", headerCenter)).defaultPrevented).toBe(true);
        expect(restoredCenterOutline.getAttribute("data-drop")).toBe("over");
        await f.event(".titlebar", "drop", headerCenter);
        expect(f.router().workbench.layout.panes.center.active).toBe(center);
        expect(f.router().workbench.layout.panes.rightPane.active).toBe("right-page");
        expect(f.node(`[data-live-content="${center}"]`)).toBe(centerNode);
        expect(f.node('[data-live-content="right-page"]')).toBe(rightNode);
    });
});

test("@core right tab pills shrink before scrolling without a visible scrollbar", async () => {
    await fixture(async (f) => {
        await openPage(f, "page:/runs");
        await act(async () => f.controller().dispatch({ type: "openTab", container: "page:/usage", tab: "usage-tab" }));
        const style = f.window.document.createElement("style");
        style.textContent = [
            ":root { --vera-space: 4px; }",
            readFileSync(new URL("../../clients/ui/src/styles/workbench.css", import.meta.url), "utf8"),
            readFileSync(new URL("../../clients/ui/src/styles/pane.css", import.meta.url), "utf8"),
        ].join("\n");
        f.window.document.head.append(style);
        const stripNode = f.window.document.querySelector('[data-switcher="rightPane"]')!;
        const itemNode = f.window.document.querySelector('[data-tab="right-page"]')!;
        const titleNode = itemNode.querySelector('.switcher-title')!;
        const strip = f.window.getComputedStyle(stripNode);
        const pill = f.window.getComputedStyle(itemNode.parentElement!);
        const item = f.window.getComputedStyle(itemNode);
        const title = f.window.getComputedStyle(titleNode);
        expect(strip.getPropertyValue("overflow-x")).toBe("auto");
        expect(strip.getPropertyValue("overflow-y")).toBe("hidden");
        expect(strip.getPropertyValue("scrollbar-width")).toBe("none");
        expect(pill.getPropertyValue("flex")).toBe("0 1 auto");
        expect(pill.getPropertyValue("min-width")).toBe("calc(4px * 18)");
        expect(item.getPropertyValue("min-width")).toBe("0");
        expect(title.getPropertyValue("text-overflow")).toBe("ellipsis");
    });
});

test("@core browser keeps a header-only content target and no body shield", async () => {
    await fixture(async (f) => {
        const center = await openPage(f, "core.browser");
        const data = await f.begin(".titlebar-title");
        const outline = f.node('[data-content-drop-outline="rightPane"]');
        expect(f.window.document.querySelectorAll("[data-content-drop-outline]").length).toBe(1);
        expect([outline.style.left, outline.style.top, outline.style.width, outline.style.height]).toEqual(["640px", "0px", "300px", "50px"]);
        expect(f.window.document.querySelector('[data-content-shield="rightPane"]')).toBeNull();
        expect((await f.event('[data-location="rightPane"] .location-body', "dragover", data)).defaultPrevented).toBe(true);
        expect((await f.event(".pane-top", "dragover", data)).defaultPrevented).toBe(true);
        expect(outline.getAttribute("data-drop")).toBe("over");
        await f.event(".pane-top", "drop", data);
        expect(f.router().workbench.layout.panes.rightPane.active).toBe(center);
        expect(f.router().workbench.layout.panes.center.active).toBe("right-page");
        const browser = await f.begin(".titlebar-title");
        expect((await f.event(".pane-top", "dragover", browser)).defaultPrevented).toBe(true);
        await f.event(".pane-top", "drop", browser);
        expect(f.router().workbench.layout.panes.rightPane.active).toBe("right-page");
        expect(f.router().workbench.layout.panes.center.active).toBe(center);
    });
});
