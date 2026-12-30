import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import type { MenuEntry } from "../../clients/ui/src/commands/menus.ts";
import { MAX_TABS } from "../../clients/ui/src/layout/model.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { pageKinds } from "../../clients/ui/src/pagepane/kinds.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { LibraryPage } from "../../clients/ui/src/pages/LibraryPage.tsx";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { removeInstalledPlugin } from "../../clients/ui/src/plugins/installedActions.ts";
import type { ServedPagesAnswer } from "../../clients/ui/src/protocol/bridge.ts";
import type { SavedPins } from "../../clients/ui/src/protocol/pins.ts";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";
import { SidebarNav } from "../../clients/ui/src/workbench/SidebarNav.tsx";

const LOOT = "/x/acme.hoard/loot";
const NOTES = "/x/vera.notes/notes";
const MAP = "/x/acme.map/map";

const pageServer: ServedPagesAnswer = { ok: true, url: "http://127.0.0.1:8372/", pages: [
    { extensionId: "vera.notes", pageId: "notes", label: "Notes", path: NOTES, pane: true, shipped: true },
    { extensionId: "acme.hoard", pageId: "loot", label: "Loot", path: LOOT, pane: true },
    { extensionId: "acme.map", pageId: "map", label: "Map", path: MAP, pane: true, place: "library", library: { items: "items" } },
] };
const kinds = pageKinds(pageServer.pages);
const none = new Set<string>();

interface Menu { entries: readonly MenuEntry[] }

function Shell({ capture, menu }: { readonly capture: (controller: LayoutController) => void; readonly menu: Menu }) {
    const controller = useLayout(none, kinds);
    capture(controller);
    const { loaded, layout, workbench, restoredSessionId, dispatchWorkbench, getWorkbench, proposeWorkbench, dispatch, run, commands } = controller;
    if (!loaded) return null;
    return <RouterProvider commands={commands} loaded={loaded} workbench={workbench} restoredSessionId={restoredSessionId}
        dispatchWorkbench={dispatchWorkbench} getWorkbench={getWorkbench} proposeWorkbench={proposeWorkbench}>
        <WorkbenchContext.Provider value={{ layout, dispatch, run, hidden: none, openMenu: (entries) => { menu.entries = entries; } }}>
            <PageLinksProvider pageServer={pageServer}>
                <ViewEnvContext.Provider value={{ connection: { phase: "starting" } } as ViewEnvironment}>
                    <SidebarNav />
                    <LibraryPage />
                </ViewEnvContext.Provider>
            </PageLinksProvider>
        </WorkbenchContext.Provider>
    </RouterProvider>;
}

interface Mounted {
    readonly find: (selector: string) => HTMLElement | null;
    readonly click: (selector: string) => Promise<void>;
    readonly rightClick: (selector: string) => Promise<void>;
    readonly menu: Menu;
    readonly controller: () => LayoutController;
}

async function withPages(file: { pins: SavedPins }, run: (mounted: Mounted) => Promise<void>) {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        CustomEvent: window.CustomEvent, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    Object.defineProperty(window, "veraDesktop", { value: {
        centerTabs: { max: MAX_TABS, projectMax: 1 },
        loadLayout: async () => undefined,
        saveLayout: () => {},
        onEvent: () => () => {},
        loadPins: async () => file.pins,
        savePins: (pins: SavedPins) => { file.pins = pins; },
        readLibraryItems: async () => ({ ok: true, url: "http://127.0.0.1:8372/", items: [], total: 0, failed: [] }),
    } });
    resetPins();
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    let root: Root | undefined;
    let controller!: LayoutController;
    const menu: Menu = { entries: [] };
    const find = (selector: string) => container.querySelector(selector) as unknown as HTMLElement | null;
    const fire = async (selector: string, send: (element: HTMLElement) => void) => {
        const element = find(selector);
        expect(element).not.toBeNull();
        await act(async () => { send(element!); });
        await act(async () => {});
    };
    try {
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(<Shell capture={(next) => { controller = next; }} menu={menu} />); });
        await act(async () => {});
        await run({
            find,
            menu,
            controller: () => controller,
            click: (selector) => fire(selector, (element) => element.click()),
            rightClick: (selector) => fire(selector, (element) => {
                element.dispatchEvent(new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event);
            }),
        });
    } finally {
        await act(async () => { root?.unmount(); });
        resetPins();
        pageTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

const row = (path: string) => `.sidebar-nav [data-extension-page="${path}"]`;
const pin = (path: string) => `[data-library-pin="${path}"]`;

test("@core an installed page has no sidebar row until pinned, and can be unpinned from the row", async () => {
    const file = { pins: { sessions: [], projects: [], pages: [] } as SavedPins };
    await withPages(file, async ({ find, click, rightClick, menu, controller }) => {
        expect(find(row(NOTES))).not.toBeNull();
        expect(find(row(LOOT))).toBeNull();
        expect(find(row(MAP))).toBeNull();
        expect(find(`[data-library-page="${LOOT}"]`)).not.toBeNull();
        expect(find(pin(NOTES))).toBeNull();

        await click(pin(LOOT));
        expect(find(row(LOOT))).not.toBeNull();
        expect(file.pins.pages).toEqual(["acme.hoard/loot"]);
        expect(find(pin(LOOT))?.getAttribute("aria-pressed")).toBe("true");

        await rightClick(row(NOTES));
        expect(menu.entries).toEqual([]);
        await rightClick(row(LOOT));
        const unpin = menu.entries[0];
        if (unpin?.kind !== "item") throw new Error("the pinned row has no menu item");
        expect(unpin.label).toBe("Unpin from Sidebar");
        await act(async () => { controller().run(unpin.command, unpin.args); });
        expect(find(row(LOOT))).toBeNull();
        expect(file.pins.pages).toEqual([]);
    });
});

test("@core a saved page pin shows its row again, and a page with items is pinned from its tab", async () => {
    const file = { pins: { sessions: [], projects: [], pages: ["acme.hoard/loot"] } as SavedPins };
    await withPages(file, async ({ find, click }) => {
        expect(find(row(LOOT))).not.toBeNull();
        await click('[data-library-tab="acme.map/map"]');
        await click(pin(MAP));
        expect(find(row(MAP))).not.toBeNull();
        expect(file.pins.pages).toEqual(["acme.hoard/loot", "acme.map/map"]);
        await click(pin(MAP));
        expect(find(row(MAP))).toBeNull();
    });
});

test("@core after a plugin is removed, the next pin does not write its old pins back", async () => {
    const file = { pins: { sessions: [], projects: [], pages: ["acme.hoard/loot"] } as SavedPins };
    await withPages(file, async ({ click }) => {
        const bridge = {
            ...window.veraDesktop!,
            removePlugin: async () => {
                file.pins = { ...file.pins, pages: [] };
                return { ok: true as const };
            },
            reconnectWhenIdle: async () => ({ ok: true as const, restarted: false }),
            readPluginState: async () => ({ ok: false as const, reason: "" }),
        };
        await act(async () => { await removeInstalledPlugin(bridge, { id: "hoard", name: "Hoard" }, () => {}, () => {}); });
        await click('[data-library-tab="acme.map/map"]');
        await click(pin(MAP));
        expect(file.pins.pages).toEqual(["acme.map/map"]);
    });
});
