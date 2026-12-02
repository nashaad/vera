import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import { chatTabs, type ChatKind, type ChatSeed } from "../../clients/ui/src/chat/store.ts";
import { LAYOUT_COMMANDS } from "../../clients/ui/src/commands/layout-commands.ts";
import { NAVIGATION_COMMANDS } from "../../clients/ui/src/commands/navigation-commands.ts";
import { defaultLayout, type LayoutState } from "../../clients/ui/src/layout/model.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { registerArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { SESSION_ROUTE_STORAGE_KEY, serializeSessionRoute, sessionPlace, type SessionRoute } from "../../clients/ui/src/pages/routes.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { rightPaneAllowed } from "../../clients/ui/src/workbench/state.ts";

const unavailable = new Set<string>();
const session: SessionRoute = { kind: "session", agentId: "crow-a", title: "Crow A" };

function seed(kind: ChatKind, agentId = session.agentId): ChatSeed {
    return { kind, agentId, title: agentId, folder: undefined, chat: true, ...(kind === "sidekick" ? { primary: "crow-parent" } : {}) };
}

interface FixtureOptions {
    readonly saved?: LayoutState;
    readonly restored?: SessionRoute;
    readonly tabs?: readonly { readonly id: string; readonly seed: ChatSeed }[];
}

interface Fixture {
    readonly router: () => Router;
    readonly controller: () => LayoutController;
    readonly window: Window;
}

async function fixture(run: (state: Fixture) => Promise<void>, options: FixtureOptions = {}): Promise<void> {
    chatTabs.reset();
    for (const tab of options.tabs ?? []) chatTabs.add(tab.id, tab.seed);
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        Element: window.Element, HTMLElement: window.HTMLElement, Event: window.Event,
        MouseEvent: window.MouseEvent, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    if (options.restored !== undefined) window.sessionStorage.setItem(SESSION_ROUTE_STORAGE_KEY, serializeSessionRoute(options.restored)!);
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => options.saved,
        saveLayout: async () => {},
        onEvent: () => () => {},
    } });
    let router: Router | undefined;
    let controller: LayoutController | undefined;
    function Observe() {
        router = useRouter();
        return null;
    }
    function Harness() {
        controller = useLayout(unavailable);
        return <RouterProvider commands={controller.commands} layoutDispatch={controller.dispatch} loaded={controller.loaded}
            workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
            dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
            <Observe />
        </RouterProvider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => {
            root.render(<Harness />);
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(controller?.loaded).toBe(true);
        await run({ router: () => router!, controller: () => controller!, window });
    } finally {
        await act(async () => root.unmount());
        chatTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor !== undefined) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

async function openRight(controller: LayoutController, kind: ChatKind): Promise<void> {
    await act(async () => {
        chatTabs.add("right-chat", seed(kind));
        controller.dispatch({ type: "openTab", container: "core.chat", tab: "right-chat" });
    });
}

test("@core session openers focus active, background and hidden right Chats without leaving a dirty task", async () => {
    for (const [kind, placement] of [["session", "active"], ["help", "background"], ["sidekick", "hidden"]] as const) {
        await fixture(async ({ router, controller, window }) => {
            await openRight(controller(), kind);
            if (placement === "background") await act(async () => controller().dispatch({ type: "openTab", container: "core.files", tab: "files" }));
            if (placement === "hidden") await act(async () => controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: false }));
            await act(async () => router().navigate({ kind: "arcTask", taskId: "task-1" }));
            const before = router().workbench;
            let discarded = 0;
            const unregister = registerArcDraft({ isDirty: () => true, isSaving: () => false, discard: () => { discarded += 1; } });
            try {
                for (const title of ["Sidebar row", "Palette result"]) {
                    await act(async () => router().navigate({ ...session, title }));
                    expect(router().workbench.router).toBe(before.router);
                    expect(router().workbench.layout.center).toBe(before.layout.center);
                    expect(router().workbench.layout.locations.rightPane).toMatchObject({ visible: true, active: "right-chat" });
                    expect(router().workbench.focus).toEqual({ tab: "right-chat" });
                    expect(window.document.querySelector('[role="dialog"]')).toBeNull();
                    expect(discarded).toBe(0);
                }
            } finally {
                unregister();
            }
        });
    }
});

test("@core an unrelated session still opens in the center", async () => {
    await fixture(async ({ router, controller }) => {
        await openRight(controller(), "help");
        await act(async () => router().navigate({ kind: "session", agentId: "crow-b", title: "Crow B" }));
        expect(router().route).toMatchObject({ kind: "session", agentId: "crow-b" });
        expect(router().workbench.layout.center?.container).toBe("core.chat");
        expect(router().workbench.layout.tabs).toEqual([{ id: "right-chat", container: "core.chat" }]);
    });
});

test("@core history skips session entries already in a right Chat tab", async () => {
    await fixture(async ({ router, controller }) => {
        await act(async () => router().navigate(session));
        await act(async () => router().navigate({ kind: "home" }));
        await act(async () => router().navigate(session));
        const tab = router().workbench.layout.center!.id;
        await act(async () => {
            chatTabs.addCenter(tab, seed("session"));
            router().moveContent({ type: "moveContent", from: "center", tab });
        });
        expect(router().workbench.layout.tabs.map((item) => item.id)).toContain(tab);
        for (const [command, cursor] of [
            [NAVIGATION_COMMANDS.back, 2], [NAVIGATION_COMMANDS.back, 0],
            [NAVIGATION_COMMANDS.forward, 2], [NAVIGATION_COMMANDS.forward, 3],
        ] as const) {
            await act(async () => controller().commands.execute(command));
            expect(router().route.kind).not.toBe("session");
            expect(router().workbench.router.cursor).toBe(cursor);
            expect(router().workbench.layout.center).toBeUndefined();
            expect(router().workbench.layout.tabs.map((item) => item.id)).toContain(tab);
        }
        expect(router().canForward).toBe(false);
    });
});

test("@core history availability follows right Chat identity changes", async () => {
    await fixture(async ({ router, controller }) => {
        await act(async () => router().navigate({ kind: "search" }));
        await openRight(controller(), "session");
        expect(router().canBack).toBe(false);
        await act(async () => chatTabs.retarget("right-chat", "crow-b"));
        expect(router().canBack).toBe(true);
        await act(async () => controller().commands.execute(NAVIGATION_COMMANDS.back));
        expect(router().route).toMatchObject({ kind: "session", agentId: "crow-a" });
    }, { restored: session });
});

test("@core a right session can be revealed without leaving Settings", async () => {
    await fixture(async ({ router, controller }) => {
        await openRight(controller(), "help");
        await act(async () => router().navigate({ kind: "settings" }));
        expect(rightPaneAllowed(router().workbench)).toBe(false);
        await act(async () => router().navigate(session));
        expect(router().route).toEqual({ kind: "settings" });
        expect(rightPaneAllowed(router().workbench)).toBe(true);
        expect(router().workbench.focus).toEqual({ tab: "right-chat" });
        await act(async () => controller().commands.execute(LAYOUT_COMMANDS.toggleRightPane));
        expect(router().workbench.layout.locations.rightPane.visible).toBe(false);
        await act(async () => controller().commands.execute(LAYOUT_COMMANDS.toggleRightPane));
        expect(router().workbench.layout.locations.rightPane.visible).toBe(true);
    });
});

test("@core restoring a known right Chat prefers it over the stored center session", async () => {
    const base = defaultLayout();
    const saved = {
        ...base,
        tabs: [{ id: "restored-chat", container: "core.chat" }],
        locations: { ...base.locations, rightPane: { ...base.locations.rightPane, visible: false } },
    };
    await fixture(async ({ router }) => {
        expect(router().route).toEqual({ kind: "home" });
        expect(router().workbench.layout.center).toBeUndefined();
        expect(router().workbench.layout.locations.rightPane).toMatchObject({ visible: true, active: "restored-chat" });
        expect(router().workbench.focus).toEqual({ tab: "restored-chat" });
    }, { saved, restored: session, tabs: [{ id: "restored-chat", seed: seed("help") }] });
});

test("@core a guarded session request revalidates to right-tab focus without discarding the task", async () => {
    await fixture(async ({ router, controller, window }) => {
        await act(async () => router().navigate({ kind: "arcTask", taskId: "task-1" }));
        let discarded = 0;
        const unregister = registerArcDraft({ isDirty: () => true, isSaving: () => false, discard: () => { discarded += 1; } });
        try {
            await act(async () => router().navigate(session));
            expect(window.document.querySelector('[role="dialog"]')).not.toBeNull();
            await openRight(controller(), "help");
            const confirm = Array.from(window.document.querySelectorAll("button")).find((button) => button.textContent === "Discard changes");
            expect(confirm).toBeDefined();
            await act(async () => confirm!.click());
            expect(discarded).toBe(0);
            expect(router().route).toEqual({ kind: "arcTask", taskId: "task-1" });
            expect(router().workbench.focus).toEqual({ tab: "right-chat" });
        } finally {
            unregister();
        }
    });
});

test("@core sidebar row navigation reveals the retained primary's right Chat", async () => {
    await fixture(async ({ router, controller }) => {
        await openRight(controller(), "session");
        publishActiveSession({
            bridge: {} as DesktopBridge,
            agentId: session.agentId,
            contentId: "right-chat",
            pane: chatTabs.get("right-chat")!.pane,
            title: session.title,
            chat: true,
            watch: initialWatch(session.agentId),
            send: () => {},
            start: () => {},
        });
        try {
            await act(async () => controller().dispatch({ type: "setLocationVisible", location: "rightPane", visible: false }));
            const before = router().workbench.router;
            const row = { id: session.agentId, name: session.title, workspace: "", chat: true };
            await act(async () => router().navigate({ kind: "session", agentId: row.id, title: row.name, ...sessionPlace(row.workspace, row.chat) }));
            expect(router().workbench.router).toBe(before);
            expect(router().workbench.layout.center).toBeUndefined();
            expect(router().workbench.layout.tabs).toEqual([{ id: "right-chat", container: "core.chat" }]);
            expect(router().workbench.layout.locations.rightPane).toMatchObject({ visible: true, active: "right-chat" });
            expect(router().workbench.focus).toEqual({ tab: "right-chat" });
        } finally {
            clearActiveSession("right-chat");
        }
    });
});
