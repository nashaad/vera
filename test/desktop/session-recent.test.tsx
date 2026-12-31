import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { setSidebarGrouping } from "../../clients/ui/src/state/useSidebarGrouping.ts";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";

import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { SessionsView } from "../../clients/ui/src/views/SessionsView.tsx";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { cycleSidebarSession } from "../../clients/ui/src/views/sidebar-session-cycle.ts";
import { WorkbenchContext } from "../../clients/ui/src/workbench/context.tsx";
import { PaneContextScopeContext, paneContextProvider } from "../../clients/ui/src/workbench/pane-context.tsx";

const SCOPE = { tab: "sidebar", view: "sessions" };
const hidden = new Set<string>();

// A higher age is an older chat.
function chat(id: string, age: number): SessionRow {
    return { id, name: id, workspace: `/w/${id}`, status: "idle", live: false, chat: false, updatedAt: 1_000_000 - age };
}

// Chats `c<from>` up to `c<to - 1>`, each older than the one before.
function chats(from: number, to: number): SessionRow[] {
    return Array.from({ length: to - from }, (_, at) => chat(`c${from + at}`, from + at));
}

function idsOf(rows: readonly SessionRow[]): string[] {
    return rows.map((row) => row.id);
}

interface Listing {
    readonly rows: readonly SessionRow[];
    readonly total?: number;
    readonly nextCursor?: string;
}

interface Sidebar {
    readonly ids: () => (string | null)[];
    readonly note: () => string | null | undefined;
    readonly showMore: () => HTMLElement | null;
    readonly clickShowMore: () => Promise<void>;
    readonly render: (listing: Listing) => Promise<void>;
    readonly open: (id: string) => Promise<void>;
    readonly openWork: () => Promise<void>;
    readonly openBeside: (id: string) => Promise<string>;
    readonly closeTab: (tab: string) => Promise<void>;
    readonly cycle: () => Promise<string | undefined>;
    readonly snapshot: () => Promise<string>;
    readonly pagesAsked: () => number;
    readonly failPage: () => Promise<void>;
    readonly setChatsClosed: (closed: boolean) => Promise<void>;
}

async function sidebar(first: Listing, run: (view: Sidebar) => Promise<void>): Promise<void> {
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
    let pages = 0;
    let noPage: (() => void) | undefined;
    let router: Router | undefined;
    let controller: LayoutController | undefined;
    function Probe() {
        router = useRouter();
        return null;
    }
    function Shell({ listing }: { readonly listing: Listing }) {
        const layout = useLayout(hidden);
        controller = layout;
        if (!layout.loaded) return null;
        const environment = {
            connection: { phase: "attached", sessionRows: listing.rows, sessions: listing.total, sessionNextCursor: listing.nextCursor },
            showMoreSessions: (onNoPage?: () => void) => { pages += 1; noPage = onNoPage; },
            getWorkRows: async () => ({ sessions: {} }),
        } as unknown as ViewEnvironment;
        return <WorkbenchContext.Provider value={{ layout: layout.layout, dispatch: layout.dispatch, run: layout.run, hidden, openMenu: () => {} }}>
            <RouterProvider commands={layout.commands} loaded={layout.loaded} workbench={layout.workbench}
                restoredSessionId={layout.restoredSessionId} dispatchWorkbench={layout.dispatchWorkbench}
                getWorkbench={layout.getWorkbench} proposeWorkbench={layout.proposeWorkbench}>
                <ViewEnvContext.Provider value={environment}>
                    <PaneContextScopeContext.Provider value={SCOPE}>
                        <Probe />
                        <SessionsView visible />
                    </PaneContextScopeContext.Provider>
                </ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    resetPins();
    chatTabs.reset();
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const render = async (listing: Listing): Promise<void> => {
        await act(async () => { root.render(<Shell listing={listing} />); await settle(); });
    };
    const showMore = () => container.querySelector(".sessions-show-more") as unknown as HTMLElement | null;
    try {
        await render(first);
        await run({
            ids: () => [...container.querySelectorAll("[data-session]")].map((row) => row.getAttribute("data-session")),
            note: () => container.querySelector(".view-note")?.textContent,
            showMore,
            clickShowMore: async () => { await act(async () => { showMore()!.click(); await settle(); }); },
            render,
            open: async (id) => { await act(async () => { router!.navigate({ kind: "session", agentId: id, title: id }); await settle(); }); },
            openWork: async () => { await act(async () => { router!.navigate({ kind: "work" }); await settle(); }); },
            openBeside: async (id) => {
                let tab: string | undefined;
                await act(async () => {
                    tab = openChatTab(controller!, { kind: "session", agentId: id, title: id, folder: undefined, chat: false });
                    await settle();
                });
                return tab!;
            },
            closeTab: async (tab) => { await act(async () => { controller!.dispatch({ type: "closeTab", tab }); await settle(); }); },
            cycle: async () => {
                await act(async () => { cycleSidebarSession(1); await settle(); });
                return router?.route.kind === "session" ? router.route.agentId : undefined;
            },
            snapshot: async () => {
                const item = await paneContextProvider(SCOPE)!();
                return item?.kind === "text" ? item.text : "";
            },
            pagesAsked: () => pages,
            failPage: async () => { await act(async () => { noPage?.(); await settle(); }); },
            setChatsClosed: async (closed) => {
                await act(async () => { controller!.dispatch({ type: "setSectionClosed", section: "chats", closed }); await settle(); });
            },
        });
    } finally {
        await act(async () => { root.unmount(); });
        resetPins();
        chatTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

test("@core the list starts with twenty chats and Show more uses loaded rows first", async () => {
    await sidebar({ rows: chats(0, 45), total: 100, nextCursor: "c44" }, async (view) => {
        expect(view.ids()).toEqual(idsOf(chats(0, 20)));
        expect(view.note()).toBeUndefined();
        expect(await view.snapshot()).toEndWith("c19\nMore chats are not listed.\n");

        await view.clickShowMore();
        expect(view.ids()).toEqual(idsOf(chats(0, 40)));
        expect(view.pagesAsked()).toBe(0);

        await view.clickShowMore();
        expect(view.ids()).toEqual(idsOf(chats(0, 45)));
        expect(view.pagesAsked()).toBe(1);

        await view.render({ rows: chats(0, 95), total: 100, nextCursor: "c94" });
        expect(view.ids()).toEqual(idsOf(chats(0, 60)));
        expect(view.pagesAsked()).toBe(1);
    });
});

test("@core Show more goes away once every chat is listed", async () => {
    await sidebar({ rows: chats(0, 25) }, async (view) => {
        await view.clickShowMore();
        expect(view.ids()).toEqual(idsOf(chats(0, 25)));
        expect(view.showMore()).toBeNull();
        expect(view.pagesAsked()).toBe(0);
    });
});

test("@core a page that lists nothing new is followed by the next one", async () => {
    const root = chat("root", 1);
    const child = { ...chat("child", 2), parentId: "root" };
    await sidebar({ rows: [root], total: 3, nextCursor: "root" }, async (view) => {
        await view.clickShowMore();
        expect(view.pagesAsked()).toBe(1);

        await view.render({ rows: [root, child], total: 3, nextCursor: "child" });
        expect(view.pagesAsked()).toBe(2);

        await view.render({ rows: [root, child, chat("late", 3)], total: 3 });
        expect(view.ids()).toEqual(["root", "late"]);
        expect(view.pagesAsked()).toBe(2);
        expect(view.showMore()).toBeNull();
    });
});

test("@core a failed page request is not repeated by a later listing change", async () => {
    await sidebar({ rows: chats(0, 5), total: 100, nextCursor: "c4" }, async (view) => {
        await view.clickShowMore();
        await view.failPage();
        await view.render({ rows: chats(0, 5), total: 101, nextCursor: "moved" });
        expect(view.pagesAsked()).toBe(1);
    });
});

test("@core Show more lists chats that are drawn while Chats is collapsed", async () => {
    const talks = Array.from({ length: 30 }, (_, at) => ({ ...chat(`talk${at}`, at), workspace: "/talk", chat: true }));
    const work = chats(30, 75).map((row) => ({ ...row, workspace: "/work" }));
    await sidebar({ rows: [...talks, ...work] }, async (view) => {
        await act(async () => { setSidebarGrouping("folder"); });
        try {
            await view.setChatsClosed(true);
            expect(view.ids()).toEqual(idsOf(work.slice(0, 20)));

            await view.clickShowMore();
            expect(view.ids()).toEqual(idsOf(work.slice(0, 40)));

            await view.setChatsClosed(false);
            expect(view.ids()).toEqual([...idsOf(talks), ...idsOf(work.slice(0, 10))]);
        } finally {
            await act(async () => { setSidebarGrouping("none"); });
        }
    });
});

test("@core a chat held in a tab stays listed while a full page shows", async () => {
    await sidebar({ rows: chats(0, 25) }, async (view) => {
        await view.open("c24");
        await view.openWork();
        expect(view.ids()).toEqual([...idsOf(chats(0, 20)), "c24"]);
    });
});

test("@core an old chat in a second pane stays listed until its tab is closed", async () => {
    await sidebar({ rows: chats(0, 25) }, async (view) => {
        await view.open("c0");
        const tab = await view.openBeside("c24");
        expect(view.ids()).toEqual([...idsOf(chats(0, 20)), "c24"]);

        await view.closeTab(tab);
        expect(view.ids()).toEqual(idsOf(chats(0, 20)));
    });
});

test("@core stepping through the sidebar wraps within the listed chats", async () => {
    await sidebar({ rows: chats(0, 25) }, async (view) => {
        const stepped = [];
        for (let step = 0; step < 21; step += 1) stepped.push(await view.cycle());
        expect(stepped).toEqual([...idsOf(chats(0, 20)), "c0"]);
    });
});
