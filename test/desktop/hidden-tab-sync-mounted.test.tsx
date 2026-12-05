import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";

import { BrowserSync } from "../../clients/ui/src/browser/BrowserSync.tsx";
import { browserSlots } from "../../clients/ui/src/browser/slots.ts";
import { ChatSync } from "../../clients/ui/src/chat/ChatSync.tsx";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { PagePaneSync } from "../../clients/ui/src/pagepane/PagePaneSync.tsx";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { INITIAL_ROUTER } from "../../clients/ui/src/pages/routes.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import type { WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const oldWindow = globalThis.window;
const oldDocument = globalThis.document;
let browser: Window | undefined;
let root: Root | undefined;

afterEach(async () => {
    if (root !== undefined) await act(async () => root?.unmount());
    root = undefined;
    browser?.happyDOM.abort();
    browser = undefined;
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
    chatTabs.reset();
    pageTabs.reset();
    browserSlots.reset();
});

function registry(kind: string): RegistrySnapshot {
    return {
        containers: [{ id: kind, title: kind, icon: "", location: "rightPane" }],
        views: [{ id: `${kind}.view`, title: kind, container: kind }],
    };
}

function layoutFor(kind: string, area: "center" | "rightPane"): LayoutState {
    const base = defaultLayout();
    return {
        ...base,
        locations: { ...base.locations, rightPane: { ...base.locations.rightPane, visible: true } },
        panes: { ...base.panes, [area]: { tabs: [{ id: "tab.one", container: kind }], active: "tab.one" } },
    };
}

async function mountFixture(child: ReactNode, initial: LayoutState, initialRegistry: RegistrySnapshot, native?: (name: string, value?: unknown) => Promise<unknown>) {
    browser = new Window({ url: "http://localhost" });
    globalThis.window = browser as unknown as typeof window;
    globalThis.document = browser.document as unknown as Document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(browser, "veraDesktop", { configurable: true, value: { onEvent: () => () => {}, browser: native } });
    const element = browser.document.createElement("div");
    browser.document.body.append(element);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(element as unknown as Element);
    const commands = new CommandRegistry();
    async function show(layout: LayoutState, contributions: RegistrySnapshot) {
        const workbench: WorkbenchState = { layout, router: INITIAL_ROUTER };
        const api: WorkbenchApi = { layout: resolveLayout(layout, contributions), dispatch: () => {}, run: () => {}, hidden: new Set(), openMenu: () => {} };
        await act(async () => {
            root!.render(<RouterProvider commands={commands} loaded={false} workbench={workbench} restoredSessionId={undefined}
                dispatchWorkbench={() => {}} getWorkbench={() => workbench} proposeWorkbench={() => workbench}>
                <WorkbenchContext.Provider value={api}>{child}</WorkbenchContext.Provider>
            </RouterProvider>);
            for (let i = 0; i < 8; i++) await Promise.resolve();
        });
    }
    await show(initial, initialRegistry);
    return show;
}

for (const area of ["center", "rightPane"] as const) {
    test(`hidden Chat lifecycle retains state in ${area}`, async () => {
        const kind = CORE_CONTAINERS.chat;
        const state = layoutFor(kind, area);
        const contributions = registry(kind);
        const entry = chatTabs.add("tab.one", { kind: "session", agentId: "crow", title: "Crow", folder: undefined, chat: true });
        const show = await mountFixture(<ChatSync />, state, contributions);
        await show({ ...state, hiddenViews: [`${kind}.view`] }, contributions);
        expect(chatTabs.get("tab.one")).toBe(entry);
        await show(state, { containers: [], views: [] });
        expect(chatTabs.get("tab.one")).toBe(entry);
        await show(state, contributions);
        expect(chatTabs.get("tab.one")).toBe(entry);
        await show({ ...state, panes: { ...state.panes, [area]: { tabs: [] } } }, contributions);
        expect(chatTabs.get("tab.one")).toBeUndefined();
    });

    test(`hidden extension page lifecycle retains path in ${area}`, async () => {
        const kind = "extension.crow";
        const state = layoutFor(kind, area);
        const contributions = registry(kind);
        pageTabs.show("tab.one", "/crow?note=one");
        const show = await mountFixture(<PagePaneSync />, state, contributions);
        await show({ ...state, hiddenViews: [`${kind}.view`] }, contributions);
        expect(pageTabs.get("tab.one")).toBe("/crow?note=one");
        await show(state, { containers: [], views: [] });
        expect(pageTabs.get("tab.one")).toBe("/crow?note=one");
        await show(state, contributions);
        expect(pageTabs.get("tab.one")).toBe("/crow?note=one");
        await show({ ...state, panes: { ...state.panes, [area]: { tabs: [] } } }, contributions);
        expect(pageTabs.get("tab.one")).toBeUndefined();
    });

    test(`hidden Browser lifecycle retains native page in ${area}`, async () => {
        const kind = CORE_CONTAINERS.browser;
        const state = layoutFor(kind, area);
        const contributions = registry(kind);
        const closed: unknown[] = [];
        let native = { tabs: [{ id: 7, title: "Crow", url: "https://example.com", back: false, forward: false }], active: 7, toolsEnabled: false, toolsAvailable: true, toolsOffBehavior: "ask" as const, defaultBrowser: "ask" as const };
        browserSlots.bind("tab.one", 7);
        browserSlots.read(native);
        const show = await mountFixture(<BrowserSync />, state, contributions, async (name, value) => {
            if (name === "close") {
                closed.push(value);
                native = { ...native, tabs: [], active: null as unknown as number };
            }
            return native;
        });
        await show({ ...state, hiddenViews: [`${kind}.view`] }, contributions);
        expect(closed).toEqual([]);
        expect(browserSlots.slot("tab.one").page).toBe(7);
        await show(state, { containers: [], views: [] });
        expect(closed).toEqual([]);
        await show(state, contributions);
        expect(browserSlots.slot("tab.one").page).toBe(7);
        await show({ ...state, panes: { ...state.panes, [area]: { tabs: [] } } }, contributions);
        expect(closed).toEqual([7]);
    });
}
