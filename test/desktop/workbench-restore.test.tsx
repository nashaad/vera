import { afterEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { RouterProvider, useRouter } from "../../clients/ui/src/pages/router.tsx";
import { SESSION_ROUTE_STORAGE_KEY, serializeSessionRoute, type Route } from "../../clients/ui/src/pages/routes.ts";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";

const unavailable = new Set<string>();
let root: Root | undefined;
let browser: Window | undefined;
const oldWindow = globalThis.window;
const oldDocument = globalThis.document;

async function unmount(): Promise<void> {
    if (root !== undefined) await act(async () => root?.unmount());
    root = undefined;
    browser?.happyDOM.abort();
    browser = undefined;
    globalThis.window = oldWindow;
    globalThis.document = oldDocument;
}

afterEach(unmount);

test("@core the real layout controller restores a durable center before the stored session", async () => {
    browser = new Window({ url: "http://localhost" });
    globalThis.window = browser as unknown as typeof window;
    globalThis.document = browser.document as unknown as Document;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const session = { kind: "session", agentId: "crow-1", title: "Crow" } as const;
    browser.sessionStorage.setItem(SESSION_ROUTE_STORAGE_KEY, serializeSessionRoute(session)!);
    const saved = { ...defaultLayout(), panes: { center: { tabs: [{ id: "tab.9", container: pageKindId("/usage") }], active: "tab.9" }, rightPane: { tabs: [] } }, tabSeq: 9 };
    const writes: unknown[] = [];
    Object.defineProperty(browser, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => saved,
        saveLayout: async (layout: unknown) => { writes.push(layout); },
        onEvent: () => () => {},
    } });

    let controller: LayoutController | undefined;
    let route: Route | undefined;
    function Observe() {
        route = useRouter().route;
        return null;
    }
    function Fixture() {
        controller = useLayout(unavailable);
        return <RouterProvider commands={controller.commands} loaded={controller.loaded}
            workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
            dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
            <Observe />
        </RouterProvider>;
    }
    const container = browser.document.createElement("div");
    browser.document.body.append(container);
    const { createRoot } = await import("react-dom/client");
    root = createRoot(container as unknown as Element);
    await act(async () => {
        root?.render(<Fixture />);
        await Promise.resolve();
        await Promise.resolve();
    });
    expect(controller?.loaded).toBe(true);
    expect(controller?.workbench.layout.panes.center).toEqual(saved.panes.center);
    expect(route).toMatchObject({ kind: "extension", path: "/usage", title: "/usage" });
    expect(browser.sessionStorage.getItem(SESSION_ROUTE_STORAGE_KEY)).toBeNull();
    expect(writes).toEqual([]);
});
