import { expect, test } from "bun:test";
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { installDOM } from "../../packages/notes/test/dom.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";
import { listenForPageShow, requestPageShow } from "../../clients/ui/src/views/page-show.ts";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

const path = "/x/vera.notes/notes";
const kind = `page:${path}`;
const registry: RegistrySnapshot = {
    containers: [{ id: kind, title: "Notes", icon: "page", location: "rightPane", maxTabs: 3 }],
    views: [{ id: kind, title: "Notes", container: kind }],
};
const annex = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [
    { path, label: "Notes", extensionId: "vera.notes", pageId: "notes" },
] };

interface FakePage {
    readonly shows: string[];
    readonly hellos: { readonly token: string | undefined; readonly draftAvailable: boolean | undefined }[];
    current: string | undefined;
}

async function fixture(run: (options: { router: () => Router; container: HTMLElement; connect: (frame: HTMLIFrameElement) => Promise<FakePage> }) => Promise<void>): Promise<void> {
    const restore = installDOM();
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        verifyAnnexFrame: async () => ({ identity: "notes", generation: 1, documentGeneration: 1 }),
    } });
    const container = document.createElement("div");
    const center = document.createElement("div");
    const right = document.createElement("div");
    document.body.append(container, center, right);
    const rect = () => ({ left: 0, top: 0, width: 400, height: 500, right: 400, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
    container.getBoundingClientRect = rect;
    center.getBoundingClientRect = rect;
    right.getBoundingClientRect = rect;
    const commands = new CommandRegistry();
    const base = defaultLayout();
    const layout = { ...base, locations: { ...base.locations, rightPane: { ...base.locations.rightPane, visible: true } } };
    const start = initialWorkbenchState(layout, undefined, registry);
    let router: Router;
    function Content() {
        router = useRouter();
        const api = { layout: resolveLayout(router.workbench.layout, registry), dispatch: router.dispatchLayout, run: () => {}, hidden: new Set(), openMenu: () => {} } as WorkbenchApi;
        return <WorkbenchContext.Provider value={api}><PageLinksProvider annex={annex}><DragProvider>
            <LiveContent root={container} center={center} rightPane={right} rightVisible platform="darwin" />
        </DragProvider></PageLinksProvider></WorkbenchContext.Provider>;
    }
    function Harness() {
        const [state, setState] = useState(start);
        const current = useRef(state);
        const propose = (action: WorkbenchAction) => reduceWorkbench(current.current, action, registry);
        const dispatch = (action: WorkbenchAction) => { current.current = propose(action); setState(current.current); };
        return <RouterProvider commands={commands} loaded workbench={state} restoredSessionId={undefined}
            dispatchWorkbench={dispatch} getWorkbench={() => current.current} proposeWorkbench={propose}><Content /></RouterProvider>;
    }
    const root = createRoot(container);
    const connect = async (frame: HTMLIFrameElement): Promise<FakePage> => {
        const page: FakePage = { shows: [], hellos: [], current: undefined };
        const source = frame.contentWindow!;
        const receive = (message: object) => window.dispatchEvent(new window.MessageEvent("message", {
            source, origin: "http://127.0.0.1:8090", data: { channel: "vera-pane-context-v1", ...message },
        }));
        source.postMessage = (message: unknown) => {
            const data = message as { kind?: string; token?: string; id?: string; query?: { note?: string }; draftAvailable?: boolean };
            if (data.kind === "hello") {
                page.hellos.push({ token: data.token, draftAvailable: data.draftAvailable });
                receive({ kind: "ready", token: data.token, hasContext: false });
            }
            if (data.kind === "show") {
                page.current = data.query?.note;
                page.shows.push(page.current ?? "");
                receive({ kind: "show-result", token: data.token, id: data.id, shown: true });
            }
        };
        await act(async () => { receive({ kind: "available" }); await Promise.resolve(); await Promise.resolve(); });
        return page;
    };
    try {
        await act(async () => root.render(<Harness />));
        await run({ router: () => router!, container, connect });
    } finally {
        await act(async () => root.unmount());
        pageTabs.reset();
        container.remove(); center.remove(); right.remove();
        restore();
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    }
}

function frame(container: HTMLElement): HTMLIFrameElement {
    const element = container.querySelector("iframe");
    if (element === null) throw new Error("Missing note frame");
    return element;
}

test("a visible note item tab shows its note after reload and reconnect", async () => {
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        const first = frame(container);
        const shows = await connect(first);
        expect(shows.shows).toEqual(["crow/a"]);
        await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click());
        const reloaded = frame(container);
        expect(reloaded).not.toBe(first);
        const reloadShows = await connect(reloaded);
        expect(reloadShows.shows).toEqual(["crow/a"]);
        const reconnectedShows = await connect(reloaded);
        expect(reconnectedShows.shows).toEqual(["crow/a"]);
        expect(shows.shows).toEqual(["crow/a"]);
    });
});

test("unmount removes the durable target and the old frame handler", async () => {
    let tab = "";
    let old: FakePage | undefined;
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        tab = router().workbench.layout.panes.center.active!;
        old = await connect(frame(container));
        expect(old.shows).toEqual(["crow/a"]);
    });
    const seen: string[] = [];
    const stop = listenForPageShow(path, async (_id, query) => { seen.push(query.note!); return true; }, tab);
    expect(seen).toEqual([]);
    expect(await requestPageShow(path, { note: "new" }, tab)).toBe(true);
    expect(seen).toEqual(["new"]);
    expect(old?.shows).toEqual(["crow/a"]);
    stop();
});

test("a failed frame send releases its show before the next reuse", async () => {
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        const element = frame(container);
        await connect(element);
        let attempts = 0;
        element.contentWindow!.postMessage = (message: unknown) => {
            if ((message as { kind?: string }).kind === "show") {
                attempts++;
                throw new Error("frame disconnected");
            }
        };
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        expect(attempts).toBe(2);
    });
});

test("inactive note item reuse reactivates its tab and shows the target once", async () => {
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        const id = router().workbench.layout.panes.center.active!;
        const first = frame(container);
        const shows = await connect(first);
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/b" }, "center"));
        expect(first.closest("[hidden]")).not.toBeNull();
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        expect(router().workbench.layout.panes.center.active).toBe(id);
        expect(shows.shows).toEqual(["crow/a", "crow/a"]);
        expect(router().workbench.layout.panes.center.tabs).toHaveLength(2);
    });
});

test("moving a note tab preserves its frame without reopening the item", async () => {
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        const id = router().workbench.layout.panes.center.active!;
        const first = frame(container);
        const shows = await connect(first);
        await act(async () => router().dropItem({ type: "pane.tab", id }, "rightPane"));
        expect(router().workbench.layout.panes.rightPane.active).toBe(id);
        expect(frame(container)).toBe(first);
        expect(shows.shows).toEqual(["crow/a"]);
        expect(shows.hellos.map((hello) => hello.draftAvailable)).toEqual([false, true]);
        expect(shows.hellos[0]?.token).toBe(shows.hellos[1]?.token);
        expect(router().workbench.layout.panes.center.tabs).toHaveLength(0);
    });
});

test("right note reload then reopening A after navigating to B shows A again", async () => {
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dispatchLayout({ type: "openTab", area: "center", container: kind, tab: "notes-list" }));
        await connect(frame(container));
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "rightPane"));
        const id = router().workbench.layout.panes.rightPane.active!;
        const body = container.querySelector<HTMLElement>(`[data-tab-body="${id}"]`)!;
        const first = frame(body);
        const initial = await connect(first);
        expect(initial.current).toBe("crow/a");
        await act(async () => body.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click());
        const second = frame(body);
        expect(second).not.toBe(first);
        const page = await connect(second);
        expect(page.current).toBe("crow/a");
        page.current = "crow/b";
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "rightPane"));
        expect(page.current).toBe("crow/a");
        expect(page.shows).toEqual(["crow/a", "crow/a"]);
        expect(router().workbench.layout.panes.center.tabs.map((tab) => tab.id)).toEqual(["notes-list"]);
        expect(router().workbench.layout.panes.rightPane.tabs.map((tab) => tab.id)).toEqual([id]);
    });
});

test("note item tab reload reconnect and explicit reuse show the targeted note", async () => {
    await fixture(async ({ router, container, connect }) => {
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        const id = router().workbench.layout.panes.center.active!;
        const first = frame(container);
        const shows = await connect(first);
        expect(shows.shows).toEqual(["crow/a"]);
        await act(async () => router().dropItem({ type: "notes.note", id: "crow/a" }, "center"));
        expect(shows.shows).toEqual(["crow/a", "crow/a"]);
        expect(router().workbench.layout.panes.center.tabs.filter((tab) => tab.id === id)).toHaveLength(1);
        await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click());
        const reloaded = frame(container);
        expect(reloaded).not.toBe(first);
        const reloadShows = await connect(reloaded);
        expect(reloadShows.shows).toEqual(["crow/a"]);
    });
});
