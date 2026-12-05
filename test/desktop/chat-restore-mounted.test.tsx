import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { LayoutStore } from "../../clients/desktop/src/layout-store.ts";
import { ChatSync } from "../../clients/ui/src/chat/ChatSync.tsx";
import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs, type ChatSeed } from "../../clients/ui/src/chat/store.ts";
import { useLayout, type LayoutController } from "../../clients/ui/src/layout/useLayout.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { setPendingAgent } from "../../clients/ui/src/session/pendingAgent.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";

const unavailable = new Set<string>();
const session = (agentId: string) => ({ kind: "session", agentId, title: agentId, chat: true } as const);

async function fixture(run: (f: {
    window: Window;
    router: () => Router;
    open: (seed: ChatSeed) => string | undefined;
    emit: (event: DesktopEvent) => void;
    watches: string[];
    sent: Array<{ pane: string; text: string }>;
    flush: () => Promise<void>;
    reload: () => Promise<void>;
    disk: () => ReturnType<LayoutStore["load"]>;
}) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "vera-chat-restore-"));
    const path = join(dir, "layout.json");
    const store = new LayoutStore(path);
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
    const watches: string[] = [];
    const sent: Array<{ pane: string; text: string }> = [];
    const listeners = new Set<(event: DesktopEvent) => void>();
    const emit = (event: DesktopEvent): void => { for (const listener of listeners) listener(event); };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        loadLayout: async () => store.load(),
        saveLayout: async (layout: unknown) => { if (!store.save(layout)) throw new Error("layout save failed"); },
        onEvent: (listener: (event: DesktopEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
        watchSession: (pane: string, agent: string) => watches.push(`watch ${pane} ${agent}`),
        unwatchSession: (pane: string) => watches.push(`unwatch ${pane}`),
        sendSession: (pane: string, text: string) => sent.push({ pane, text }),
        readNewSessionAgents: async () => ({ agents: [], errors: [] }),
        readLastSessionDirectory: async () => undefined,
        loadDefaultPair: async () => undefined,
        hostCapabilities: async () => ({ capabilities: [] }),
        reportComposerDraft: () => {},
    } });
    const environment = { connection: { phase: "attached", sessionRows: [] }, refreshSessions: () => {}, listAgents: async () => ({}) } as unknown as ViewEnvironment;
    let router: Router | undefined;
    let controller: LayoutController | undefined;
    let api: WorkbenchApi;
    let root: Root | undefined;
    function Observe() { router = useRouter(); return null; }
    function Fixture() {
        controller = useLayout(unavailable);
        const workbench: WorkbenchApi = { layout: controller.layout, dispatch: controller.dispatch, run: controller.run, hidden: unavailable, openMenu: () => {} };
        api = workbench;
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={controller.commands} loaded={controller.loaded}
                workbench={controller.workbench} restoredSessionId={controller.restoredSessionId}
                dispatchWorkbench={controller.dispatchWorkbench} getWorkbench={controller.getWorkbench} proposeWorkbench={controller.proposeWorkbench}>
                <ViewEnvContext.Provider value={environment}>
                    <DragProvider>
                        <LiveContent root={window.document.body as unknown as HTMLElement} center={window.document.body as unknown as HTMLElement}
                            rightPane={window.document.body as unknown as HTMLElement} rightVisible platform="darwin" />
                        <Observe /><ChatSync />
                    </DragProvider>
                </ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const mount = async () => {
        const { createRoot } = await import("react-dom/client");
        root = createRoot(container as unknown as HTMLElement);
        await act(async () => { root!.render(<Fixture />); await Promise.resolve(); await Promise.resolve(); });
        expect(controller?.loaded).toBe(true);
    };
    const flush = async () => { await act(async () => { window.dispatchEvent(new window.Event("pagehide")); await Promise.resolve(); }); };
    const reload = async () => {
        await act(async () => root!.unmount());
        root = undefined;
        chatTabs.reset();
        await mount();
    };
    try {
        chatTabs.reset();
        await mount();
        await run({ window, router: () => router!, open: (seed) => openChatTab(api, seed), emit, watches, sent, flush, reload,
            disk: () => { expect(JSON.parse(readFileSync(path, "utf8"))).toBeObject(); return store.load(); } });
    } finally {
        if (root) await act(async () => root!.unmount());
        chatTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
        rmSync(dir, { recursive: true, force: true });
    }
}

test("@core a moved session survives a renderer reload and owns its existing composer", async () => {
    await fixture(async ({ window, router, emit, watches, flush, reload, disk }) => {
        await act(async () => router().navigate(session("crow-a")));
        const tab = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab }));
        await flush();
        expect(disk()?.panes.rightPane.tabs.find((item) => item.id === tab)?.session).toEqual({ kind: "session", agentId: "crow-a", title: "crow-a", chat: true });
        const beforeReload = watches.length;
        await reload();
        expect(router().route).toEqual({ kind: "home" });
        expect(router().workbench.layout.panes.center.tabs.find((item) => item.id === router().workbench.layout.panes.center.active)?.container).toBe("core.route");
        const entry = chatTabs.get(tab)!;
        expect(entry.agentId).toBe("crow-a");
        expect(entry.pane).toBe("chat:0");
        expect(watches.slice(beforeReload)).toContain("watch chat:0 crow-a");
        const composer = window.document.querySelector(`[data-live-content="${tab}"] .composer-input`) as unknown as HTMLTextAreaElement;
        expect(composer).not.toBeNull();
        expect(composer.disabled).toBe(true);
        await act(async () => {
            emit({ type: "session_frame", pane: entry.pane, agentId: "crow-a", text: '{"type":"attached"}' });
            emit({ type: "window_shown", shown: true });
        });
        expect(composer.disabled).toBe(false);
        const before = watches.slice();
        await act(async () => router().navigate(session("crow-a")));
        expect(window.document.activeElement as unknown).toBe(composer);
        expect(window.document.querySelectorAll(".chat-view .composer-input")).toHaveLength(1);
        expect(chatTabs.snapshot().size).toBe(1);
        expect(watches).toEqual(before);
        await act(async () => emit({ type: "session_closed", pane: entry.pane, agentId: "crow-a", reason: "Session not found" }));
        expect(window.document.querySelector(`[data-live-content="${tab}"]`)?.textContent).toContain("Session not found");
    });
});

test("@core Help is saved only after its matching agent selection and reloads", async () => {
    await fixture(async ({ window, open, emit, sent, flush, reload, disk }) => {
        setPendingAgent("crow-help", "help");
        let tab: string | undefined;
        await act(async () => { tab = open({ kind: "help", agentId: "crow-help", title: "Help", folder: undefined, chat: true }); });
        expect(tab).toBeDefined();
        await flush();
        expect(disk()?.panes.rightPane.tabs.some((item) => item.id === tab)).toBe(false);
        const pane = chatTabs.get(tab!)!.pane;
        await act(async () => emit({ type: "session_frame", pane, agentId: "crow-help", text: '{"type":"attached"}' }));
        const request = sent.map((item) => ({ ...item, message: JSON.parse(item.text) }))
            .find((item) => item.pane === pane && item.message.type === "select_agent" && item.message.name === "help");
        expect(request).toBeDefined();
        expect(typeof request!.message.requestId).toBe("string");
        await act(async () => emit({ type: "session_frame", pane, agentId: "crow-help", text: JSON.stringify({ type: "agent_selected", requestId: request!.message.requestId, name: "help" }) }));
        await flush();
        expect(disk()?.panes.rightPane.tabs.find((item) => item.id === tab)?.session).toEqual({ kind: "help", agentId: "crow-help", title: "Help", chat: true });
        await reload();
        expect(chatTabs.get(tab!)?.agentId).toBe("crow-help");
        expect(window.document.querySelector(`[data-live-content="${tab}"] .composer-input`)).not.toBeNull();
    });
});
