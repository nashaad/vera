import { expect, test } from "bun:test";
import { act, useRef, useState } from "react";

import { installDOM } from "../dom.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { useSearchOpen } from "../../clients/ui/src/overlays/search-open.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { listenForPageShow } from "../../clients/ui/src/views/page-show.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

const path = "/x/vera.notes/notes";
const kind = pageKindId(path);
const registry: RegistrySnapshot = {
    containers: [{ id: kind, title: "Notes", icon: "page", location: "rightPane", maxTabs: 3 }],
    views: [{ id: kind, title: "Notes", container: kind }],
};
const pageServer = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [{ path, label: "Notes", pane: true }] };

type SearchOpen = ReturnType<typeof useSearchOpen>;

async function fixture(run: (api: { open: SearchOpen; router: () => Router; refuse: () => void }) => Promise<void>): Promise<void> {
    const restore = installDOM();
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    const element = document.createElement("div");
    document.body.append(element);
    const base = defaultLayout();
    const layout = { ...base, panes: { ...base.panes, center: {
        active: "item-a", tabs: [{ id: "item-a", container: kind, item: { type: "notes.note", id: "a" } }],
    } } };
    const start = initialWorkbenchState(layout, undefined, registry);
    const commands = new CommandRegistry();
    let router: Router;
    let open: SearchOpen;
    let refused = false;
    function Content() {
        router = useRouter();
        const api: WorkbenchApi = {
            layout: resolveLayout(router.workbench.layout, registry), dispatch: router.dispatchLayout,
            run: () => {}, hidden: new Set(), openMenu: () => {}, centerPage: path,
        };
        return <WorkbenchContext.Provider value={api}><PageLinksProvider pageServer={pageServer}><Capture /></PageLinksProvider></WorkbenchContext.Provider>;
    }
    function Capture() {
        open = useSearchOpen();
        return null;
    }
    function Harness() {
        const [state, setState] = useState(start);
        const current = useRef(state);
        const propose = (action: WorkbenchAction) => reduceWorkbench(current.current, action, registry);
        const dispatch = (action: WorkbenchAction) => {
            if (refused) return;
            current.current = propose(action);
            setState(current.current);
        };
        return <RouterProvider commands={commands} loaded workbench={state} restoredSessionId={undefined}
            dispatchWorkbench={dispatch} getWorkbench={() => current.current} proposeWorkbench={propose}><Content /></RouterProvider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(element);
    try {
        await act(async () => root.render(<Harness />));
        await run({ open: (target, label) => open(target, label), router: () => router, refuse: () => { refused = true; } });
    } finally {
        await act(async () => root.unmount());
        pageTabs.reset();
        element.remove();
        restore();
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    }
}

test("search targets the late ordinary Notes page instead of a listening item frame", async () => {
    await fixture(async ({ open, router }) => {
        const seen: string[] = [];
        const stopItem = listenForPageShow(path, async (_id, query) => { seen.push(`item:${query.note}`); return true; }, "item-a");
        await act(async () => open({ kind: "note", id: "b" }, "B"));
        const pane = router().getWorkbench().layout.panes.rightPane;
        const tab = pane.active!;
        expect(pane.tabs).toHaveLength(1);
        expect(pane.tabs[0]?.item).toBeUndefined();
        expect(seen).toEqual([]);
        const stopPage = listenForPageShow(path, async (_id, query) => { seen.push(`page:${query.note}`); return true; }, tab);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(seen).toEqual(["page:b"]);
        expect(router().getWorkbench().layout.panes.center.tabs[0]?.item?.id).toBe("a");
        stopPage(); stopItem();
    });
});

test("rapid search note requests reuse the pending ordinary page in order", async () => {
    await fixture(async ({ open, router }) => {
        const seen: string[] = [];
        await act(async () => {
            open({ kind: "note", id: "b" }, "B");
            open({ kind: "note", id: "c" }, "C");
        });
        const pane = router().getWorkbench().layout.panes.rightPane;
        expect(pane.tabs).toHaveLength(1);
        const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, pane.active);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
        expect(seen).toEqual(["b", "c"]);
        stop();
    });
});

test("search reuses an existing ordinary Notes page", async () => {
    await fixture(async ({ open, router }) => {
        const seen: string[] = [];
        await act(async () => open({ kind: "note", id: "b" }, "B"));
        const id = router().getWorkbench().layout.panes.rightPane.active!;
        const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, id);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        await act(async () => open({ kind: "note", id: "c" }, "C"));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(router().getWorkbench().layout.panes.rightPane.tabs).toHaveLength(1);
        expect(seen).toEqual(["b", "c"]);
        stop();
    });
});

test("search reuses an ordinary Notes page with an existing query", async () => {
    await fixture(async ({ open, router }) => {
        const seen: string[] = [];
        await act(async () => router().dispatchLayout({ type: "openTab", container: kind, tab: "ordinary", area: "rightPane" }));
        pageTabs.show("ordinary", `${path}?note=old`);
        const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, "ordinary");
        await act(async () => open({ kind: "note", id: "new" }, "New"));
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(seen).toEqual(["new"]);
        expect(router().getWorkbench().layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual(["ordinary"]);
        stop();
    });
});

test("a pending search reaches its page without changing a later selection", async () => {
    await fixture(async ({ open, router }) => {
        const seen: string[] = [];
        await act(async () => open({ kind: "note", id: "first" }, "First"));
        const opened = router().getWorkbench().layout.panes.rightPane.active!;
        await act(async () => router().dispatchLayout({ type: "openTab", container: kind, tab: "other", area: "rightPane" }));
        const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, opened);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(seen).toEqual(["first"]);
        expect(router().getWorkbench().layout.panes.rightPane.active).toBe("other");
        stop();
    });
});

test("a closed page cannot receive its stale queued search", async () => {
    await fixture(async ({ open, router }) => {
        const seen: string[] = [];
        await act(async () => open({ kind: "note", id: "b" }, "B"));
        const id = router().getWorkbench().layout.panes.rightPane.active!;
        await act(async () => router().dispatchLayout({ type: "closeTab", tab: id }));
        const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, id);
        await act(async () => { await Promise.resolve(); await Promise.resolve(); });
        expect(seen).toEqual([]);
        stop();
    });
});

test("a refused page open sends no show and drops its temporary path", async () => {
    await fixture(async ({ open, router, refuse }) => {
        const seen: string[] = [];
        const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, "item-a");
        refuse();
        await act(async () => open({ kind: "note", id: "b" }, "B"));
        expect(router().getWorkbench().layout.panes.rightPane.tabs).toHaveLength(0);
        expect(pageTabs.snapshot().size).toBe(0);
        expect(seen).toEqual([]);
        stop();
    });
});
