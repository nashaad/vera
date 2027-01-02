import { expect, test } from "bun:test";
import { act, useRef, useState } from "react";

import { installDOM } from "../dom.ts";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout, type LayoutState, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { OpenItems } from "../../clients/ui/src/session/OpenItems.tsx";
import { NOTES_PAGE } from "../../clients/ui/src/overlays/search-open.ts";
import { closeOverlay, configFileOpen, openConfigFile, openedOverlay, openOverlay } from "../../clients/ui/src/overlays/store.ts";
import { openedSessionSheet, openSessionSheet } from "../../clients/ui/src/session/sessionSheets.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import { PageLinksProvider } from "../../clients/ui/src/pagepane/PageLinks.tsx";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { pageTabs } from "../../clients/ui/src/pagepane/store.ts";
import { ROUTE_PANE_KIND } from "../../clients/ui/src/pages/pane-route.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

const kind = pageKindId(NOTES_PAGE);
const registry: RegistrySnapshot = {
    containers: [
        { id: kind, title: "Notes", icon: "page", location: "rightPane", maxTabs: 3 },
        { id: CORE_CONTAINERS.chat, title: "Chat", icon: "chat", location: "rightPane", maxTabs: 12 },
        { id: ROUTE_PANE_KIND, title: "Page", icon: "page", location: "rightPane", maxTabs: 12 },
    ],
    views: [
        { id: kind, title: "Notes", container: kind },
        { id: CORE_CONTAINERS.chat, title: "Chat", container: CORE_CONTAINERS.chat },
        { id: ROUTE_PANE_KIND, title: "Page", container: ROUTE_PANE_KIND },
    ],
};
const notesListed = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [{ path: NOTES_PAGE, label: "Notes", pane: true }] };
const notesOff = { ok: true as const, url: "http://127.0.0.1:8090/", pages: [] };
const TASK = "mbp-324";
const CHAT = "6f1c2a3e-8b4d-4e2a-9c1f-1234567890ab";
const NOTE = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";

type PageServer = typeof notesListed | typeof notesOff;

interface Lab {
    readonly router: () => Router;
    readonly emit: (event: DesktopEvent) => Promise<void>;
    readonly setPageServer: (pageServer: PageServer | undefined) => Promise<void>;
    readonly setMounted: (mounted: boolean) => Promise<void>;
    readonly readyCalls: () => number;
    readonly readyListeners: () => number;
    readonly listeners: () => number;
}

interface LabOptions {
    readonly pageServer?: PageServer | undefined;
    readonly layout?: LayoutState;
}

// Items that open in the window are checked against the workbench the router holds.
async function lab(run: (lab: Lab) => Promise<void>, options: LabOptions = {}): Promise<void> {
    const restore = installDOM();
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true });
    const element = document.createElement("div");
    document.body.append(element);
    const listeners = new Set<(event: DesktopEvent) => void>();
    let readyCalls = 0;
    let readyListeners = -1;
    const bridge = {
        onEvent(listener: (event: DesktopEvent) => void) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        captureFeedback: async () => undefined,
        saveFeedback: async () => ({ ok: false, reason: "Not used" }),
        openItemsReady() {
            readyCalls += 1;
            readyListeners = listeners.size;
        },
    };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: bridge });
    const base = defaultLayout();
    const start = initialWorkbenchState(options.layout ?? base, undefined, registry);
    const commands = new CommandRegistry();
    const state = { pageServer: "pageServer" in options ? options.pageServer : notesListed, mounted: true };
    let router: Router | undefined;
    let bump: () => void = () => {};
    function Content() {
        router = useRouter();
        const api: WorkbenchApi = {
            layout: resolveLayout(router.workbench.layout, registry), dispatch: router.dispatchLayout,
            run: () => {}, hidden: new Set(), openMenu: () => {}, centerPage: NOTES_PAGE,
        };
        return <WorkbenchContext.Provider value={api}>
            <PageLinksProvider pageServer={state.pageServer}>{state.mounted ? <OpenItems /> : null}</PageLinksProvider>
        </WorkbenchContext.Provider>;
    }
    function Harness() {
        const [workbench, setWorkbench] = useState(start);
        const [, setTick] = useState(0);
        bump = () => setTick((tick) => tick + 1);
        const current = useRef(workbench);
        const propose = (action: WorkbenchAction) => reduceWorkbench(current.current, action, registry);
        const dispatch = (action: WorkbenchAction) => {
            current.current = propose(action);
            setWorkbench(current.current);
        };
        return <RouterProvider commands={commands} loaded workbench={workbench} restoredSessionId={undefined}
            dispatchWorkbench={dispatch} getWorkbench={() => current.current} proposeWorkbench={propose}><Content /></RouterProvider>;
    }
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(element);
    const handle: Lab = {
        router: () => router!,
        emit: async (event) => { await act(async () => { for (const listener of [...listeners]) listener(event); }); },
        setPageServer: async (pageServer) => { state.pageServer = pageServer; await act(async () => bump()); },
        setMounted: async (mounted) => { state.mounted = mounted; await act(async () => bump()); },
        readyCalls: () => readyCalls,
        readyListeners: () => readyListeners,
        listeners: () => listeners.size,
    };
    try {
        await act(async () => root.render(<Harness />));
        await run(handle);
    } finally {
        await act(async () => root.unmount());
        pageTabs.reset();
        element.remove();
        Reflect.deleteProperty(window, "veraDesktop");
        restore();
        if (previousAct === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
        else Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
    }
}

function tabCount(lab: Lab): number {
    const layout = lab.router().getWorkbench().layout;
    return layout.panes.center.tabs.length + layout.panes.rightPane.tabs.length;
}

function taskEvent(id: string): DesktopEvent {
    return { type: "open_item", target: { kind: "task", id }, title: id };
}

function chatEvent(id: string, extra: { workspace?: string; chat?: boolean } = {}): DesktopEvent {
    return { type: "open_item", target: { kind: "chat", id }, title: "Chat", ...extra };
}

function noteEvent(id: string, title = "Note"): DesktopEvent {
    return { type: "open_item", target: { kind: "note", id }, title };
}

function noteLayout(): LayoutState {
    const base = defaultLayout();
    return { ...base, panes: { ...base.panes, center: {
        active: "item-a", tabs: [{ id: "item-a", container: kind, item: { type: "notes.note", id: NOTE } }],
    } } };
}

test("@core a task event opens the task", async () => {
    await lab(async (api) => {
        const before = tabCount(api);
        await api.emit(taskEvent(TASK));
        expect(api.router().route).toEqual({ kind: "arcTask", taskId: TASK });
        expect(tabCount(api)).toBe(before + 1);
    });
});

test("@core a chat event opens the chat with its workspace", async () => {
    await lab(async (api) => {
        await api.emit(chatEvent(CHAT, { workspace: "vera" }));
        expect(api.router().route).toEqual({ kind: "session", agentId: CHAT, title: "Chat", workspace: "vera" });
    });
});

test("a chat event with chat set opens it as a chat, not in a workspace", async () => {
    await lab(async (api) => {
        await api.emit(chatEvent(CHAT, { chat: true }));
        expect(api.router().route).toEqual({ kind: "session", agentId: CHAT, title: "Chat", chat: true });
    });
});

test("a task already in a tab switches to that tab and adds none", async () => {
    await lab(async (api) => {
        const before = tabCount(api);
        await api.emit(taskEvent(TASK));
        const taskTab = api.router().getWorkbench().layout.panes.center.active;
        await api.emit(chatEvent(CHAT));
        expect(tabCount(api)).toBe(before + 2);
        await api.emit(taskEvent(TASK));
        expect(tabCount(api)).toBe(before + 2);
        expect(api.router().getWorkbench().layout.panes.center.active).toBe(taskTab);
        expect(api.router().route).toEqual({ kind: "arcTask", taskId: TASK });
    });
});

test("a chat already in a tab switches to that tab and adds none", async () => {
    await lab(async (api) => {
        const before = tabCount(api);
        await api.emit(chatEvent(CHAT));
        const chatTab = api.router().getWorkbench().layout.panes.center.active;
        await api.emit(taskEvent(TASK));
        await api.emit(chatEvent(CHAT));
        expect(tabCount(api)).toBe(before + 2);
        expect(api.router().getWorkbench().layout.panes.center.active).toBe(chatTab);
    });
});

test("a note already open as a tab is brought forward and adds none", async () => {
    await lab(async (api) => {
        await api.emit(taskEvent(TASK));
        await api.emit(noteEvent(NOTE));
        expect(tabCount(api)).toBe(2);
        expect(api.router().getWorkbench().layout.panes.center.active).toBe("item-a");
    }, { layout: noteLayout() });
});

for (const [name, event] of [["task", taskEvent(TASK)], ["chat", chatEvent(CHAT)], ["note", noteEvent(NOTE)]] as const) {
    test(`a ${name} in a hidden right pane shows the pane again and adds no tab`, async () => {
        await lab(async (api) => {
            const layout = () => api.router().getWorkbench().layout;
            await api.emit(event);
            if (name !== "note") {
                const opened = { type: "pane.tab", id: layout().panes.center.active! };
                await act(async () => api.router().dropItem(opened, "rightPane"));
            }
            const tab = layout().panes.rightPane.active;
            expect(tab).toBeDefined();
            const before = tabCount(api);
            await act(async () => api.router().dispatchLayout({ type: "setLocationVisible", location: "rightPane", visible: false }));
            expect(layout().locations.rightPane.visible).toBe(false);
            await api.emit(event);
            expect(layout().locations.rightPane.visible).toBe(true);
            expect(layout().panes.rightPane.active).toBe(tab!);
            expect(tabCount(api)).toBe(before);
        });
    });
}

test("a note asked for before Notes is listed opens once it is", async () => {
    await lab(async (api) => {
        await api.setPageServer(undefined);
        await api.emit(noteEvent("note_01ARZ3NDEKTSV4RRFFQ69G5FAV", "Later"));
        expect(api.router().getWorkbench().layout.panes.rightPane.tabs).toHaveLength(0);
        await api.setPageServer(notesListed);
        expect(api.router().getWorkbench().layout.panes.rightPane.tabs).toHaveLength(1);
        expect(currentToasts().some((toast) => toast.text === "Notes is not turned on.")).toBe(false);
    }, { pageServer: undefined });
});

test("a newer request replaces a note still waiting for Notes", async () => {
    await lab(async (api) => {
        await api.setPageServer(undefined);
        await api.emit(noteEvent(NOTE, "Waiting"));
        await api.emit(taskEvent(TASK));
        await api.setPageServer(notesListed);
        expect(api.router().getWorkbench().layout.panes.rightPane.tabs).toHaveLength(0);
        expect(api.router().route).toEqual({ kind: "arcTask", taskId: TASK });
    }, { pageServer: undefined });
});

test("a note with Notes off shows the toast and opens nothing", async () => {
    await lab(async (api) => {
        await api.emit(noteEvent(NOTE));
        expect(api.router().getWorkbench().layout.panes.rightPane.tabs).toHaveLength(0);
        expect(currentToasts().some((toast) => toast.text === "Notes is not turned on." && toast.tone === "danger")).toBe(true);
    }, { pageServer: notesOff });
});

for (const [name, event] of [["task", taskEvent(TASK)], ["chat", chatEvent(CHAT)], ["note", noteEvent(NOTE)]] as const) {
    test(`a ${name} opened from outside closes the command palette and the shortcuts sheet`, async () => {
        await lab(async (api) => {
            for (const overlay of ["palette", "shortcuts"] as const) {
                await act(async () => openOverlay(overlay));
                expect(openedOverlay()).toBe(overlay);
                await api.emit(event);
                expect(openedOverlay()).toBeUndefined();
            }
        });
    });
}

test("a sheet that can hold unsaved text stays open and the item opens behind it", async () => {
    await lab(async (api) => {
        try {
            await act(async () => {
                openOverlay("feedback");
                while (openedOverlay() !== "feedback") await new Promise((resolve) => setTimeout(resolve, 5));
            });
            await api.emit(taskEvent(TASK));
            expect(openedOverlay()).toBe("feedback");
            expect(api.router().route).toEqual({ kind: "arcTask", taskId: TASK });
            await act(async () => { closeOverlay(); openConfigFile(); });
            await api.emit(chatEvent(CHAT));
            expect(configFileOpen()).toBe(true);
        } finally {
            await act(async () => closeOverlay());
        }
    });
});

test("a chat's rename sheet closes, so it cannot rename the chat that opens", async () => {
    await lab(async (api) => {
        await act(async () => openSessionSheet("rename"));
        await api.emit(chatEvent(CHAT));
        expect(openedSessionSheet()).toBeUndefined();
    });
});

test("a failed open leaves the open overlay alone", async () => {
    await lab(async (api) => {
        await act(async () => openOverlay("palette"));
        await api.emit({ type: "open_item_failed", message: "No such task." });
        expect(openedOverlay()).toBe("palette");
        await act(async () => closeOverlay());
    });
});

test("the failure event shows its message as a danger toast", async () => {
    await lab(async (api) => {
        await api.emit({ type: "open_item_failed", message: "No such task." });
        expect(currentToasts().some((toast) => toast.text === "No such task." && toast.tone === "danger")).toBe(true);
    });
});

test("@core openItemsReady is called once, after the listener is in place", async () => {
    await lab(async (api) => {
        expect(api.readyCalls()).toBe(1);
        expect(api.readyListeners()).toBe(1);
    });
});

test("unmounting stops listening and nothing opens after it", async () => {
    await lab(async (api) => {
        const before = tabCount(api);
        await api.setMounted(false);
        expect(api.listeners()).toBe(0);
        await api.emit(taskEvent(TASK));
        expect(tabCount(api)).toBe(before);
        expect(api.readyCalls()).toBe(1);
    });
});
