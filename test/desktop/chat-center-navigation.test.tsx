import { beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useCallback, useLayoutEffect, useRef, useState } from "react";

import { ChatSync } from "../../clients/ui/src/chat/ChatSync.tsx";
import { openChatTab } from "../../clients/ui/src/chat/open.ts";
import { chatTabs, type ChatSeed } from "../../clients/ui/src/chat/store.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import { chatPane } from "../../clients/ui/src/protocol/panes.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

const seed = (agentId: string): ChatSeed => ({ kind: "session", agentId, title: agentId, folder: undefined, chat: true });

beforeEach(() => chatTabs.reset());

async function fixture(
    run: (test: { readonly router: () => Router; readonly dispatch: (action: WorkbenchAction) => void; readonly open: (seed: ChatSeed) => string | undefined; readonly emit: (event: DesktopEvent) => void; readonly watches: string[]; readonly window: Window }) => Promise<void>,
    sync = true,
    onLayout?: (router: Router) => void,
    initial: WorkbenchState = initialWorkbenchState(),
): Promise<void> {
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
    const listeners = new Set<(event: DesktopEvent) => void>();
    const emit = (event: DesktopEvent): void => { for (const listener of listeners) listener(event); };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        onEvent: (listener: (event: DesktopEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
        watchSession: (pane: string, agent: string) => watches.push(`watch ${pane} ${agent}`),
        unwatchSession: (pane: string) => watches.push(`unwatch ${pane}`),
        sendSession: () => {},
        reportComposerDraft: () => {},
    } });
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const registry = contributions.snapshot();
    const commands = new CommandRegistry();
    const environment = { connection: { phase: "attached", sessionRows: [] }, refreshSessions: () => {}, listAgents: async () => ({}) } as unknown as ViewEnvironment;
    let router: Router | undefined;
    let api: WorkbenchApi;
    let send: (action: WorkbenchAction) => void = () => {};
    function Observe() {
        const currentRouter = useRouter();
        router = currentRouter;
        useLayoutEffect(() => { onLayout?.(currentRouter); }, [currentRouter]);
        return null;
    }
    function Fixture() {
        const [state, setState] = useState(initial);
        const current = useRef(state);
        const get = useCallback(() => current.current, []);
        const propose = useCallback((action: WorkbenchAction) => reduceWorkbench(current.current, action, registry, chatTabs.snapshot()), []);
        const dispatch = useCallback((action: WorkbenchAction) => { current.current = propose(action); setState(current.current); }, [propose]);
        send = dispatch;
        const layout = resolveLayout(state.layout, registry);
        const workbench: WorkbenchApi = { layout, dispatch: (action) => dispatch({ type: "layout", action }), run: () => {}, hidden: new Set(), openMenu: () => {} };
        api = workbench;
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={commands} loaded workbench={state} restoredSessionId={undefined}
                dispatchWorkbench={dispatch} getWorkbench={get} proposeWorkbench={propose}>
                <ViewEnvContext.Provider value={environment}>
                    <DragProvider>
                        <LiveContent root={window.document.body as unknown as HTMLElement} center={window.document.body as unknown as HTMLElement}
                            rightPane={window.document.body as unknown as HTMLElement} rightVisible platform="darwin" /><Observe />{sync ? <ChatSync /> : null}
                    </DragProvider>
                </ViewEnvContext.Provider>
            </RouterProvider>
        </WorkbenchContext.Provider>;
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => root.render(<Fixture />));
        await run({ router: () => router!, dispatch: (action) => send(action), open: (input) => openChatTab(api, input), emit, watches, window });
    } finally {
        await act(async () => root.unmount());
        chatTabs.reset();
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
}

const session = (agentId: string) => ({ kind: "session", agentId, title: agentId, chat: true } as const);

test("@core center navigation retains tabs and their session watches", async () => {
    await fixture(async ({ router, watches }) => {
        for (const agent of ["crow-a", "crow-b", "crow-c"]) {
            await act(async () => router().navigate(session(agent)));
            const id = router().workbench.layout.panes.center.active!;
            expect(chatTabs.get(id)?.agentId).toBe(agent);
        }
        expect(router().workbench.layout.panes.center.tabs.filter((tab) => tab.container === "core.chat")).toHaveLength(3);
        expect(watches).toEqual([
            "watch main crow-a", "watch chat:0 crow-b", "watch chat:1 crow-c",
        ]);
    });
});

test("opening a Chat tab alongside center navigation keeps both entries", async () => {
    await fixture(async ({ router, open }) => {
        let help: string | undefined;
        await act(async () => {
            router().navigate(session("crow-a"));
            help = open({ ...seed("crow-help"), kind: "help" });
        });
        const center = router().workbench.layout.panes.center.active!;
        expect(help).toBeDefined();
        expect(chatTabs.get(center)?.pane).toBe("main");
        expect(chatTabs.get(help!)?.agentId).toBe("crow-help");
        expect(chatTabs.get(help!)?.pane).toBe(chatPane(0));
    });
});

test("@core rapid center navigation retains the previous session tab", async () => {
    await fixture(async ({ router }) => {
        await act(async () => router().navigate(session("crow-a")));
        const id = router().workbench.layout.panes.center.active!;
        expect(router().route).toEqual(session("crow-b"));
        expect(chatTabs.get(id)?.agentId).toBe("crow-b");
        expect([...chatTabs.snapshot().values()].map((entry) => entry.agentId)).toEqual(["crow-a", "crow-b"]);
    }, true, (router) => {
        if (router.route.kind === "session" && router.route.agentId === "crow-a") router.navigate(session("crow-b"));
    });
});

test("@core a moved session retains main until it closes, then the next center uses main", async () => {
    await fixture(async ({ router, dispatch, watches, window }) => {
        await act(async () => router().navigate(session("crow-a")));
        const a = router().workbench.layout.panes.center.active!;
        const content = window.document.querySelector(`[data-live-content="${a}"] .session-page`);
        expect(content).not.toBeNull();
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab: a }));
        expect(window.document.querySelector(`[data-live-content="${a}"] .session-page`)).toBe(content);
        expect(chatTabs.get(a)?.pane).toBe("main");
        expect(watches).toEqual(["watch main crow-a"]);
        await act(async () => router().navigate(session("crow-b")));
        const b = router().workbench.layout.panes.center.active!;
        expect(chatTabs.get(b)?.pane).toBe(chatPane(0));
        expect(watches).toEqual(["watch main crow-a", "watch chat:0 crow-b"]);
        await act(async () => dispatch({ type: "layout", action: { type: "closeTab", tab: a } }));
        expect(chatTabs.get(b)?.pane).toBe(chatPane(0));
        await act(async () => router().navigate(session("crow-c")));
        const c = router().workbench.layout.panes.center.active!;
        expect(chatTabs.get(c)?.pane).toBe("main");
        expect(watches).toEqual([
            "watch main crow-a", "watch chat:0 crow-b", "unwatch main", "watch main crow-c",
        ]);
    });
});

test("hiding a moved session retains its watch while resident", async () => {
    await fixture(async ({ router, dispatch, watches }) => {
        await act(async () => router().navigate(session("crow-a")));
        const a = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab: a }));
        await act(async () => dispatch({ type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } }));
        expect(chatTabs.get(a)?.pane).toBe("main");
        expect(watches).toEqual(["watch main crow-a"]);
        await act(async () => router().navigate(session("crow-b")));
        const b = router().workbench.layout.panes.center.active!;
        expect(chatTabs.get(b)?.pane).toBe(chatPane(0));
        await act(async () => dispatch({ type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: true } }));
        expect(chatTabs.get(a)?.pane).toBe("main");
        expect(watches).toEqual(["watch main crow-a", "watch chat:0 crow-b"]);
    });
});

test("@core closing a hidden moved session releases main before the next center opens", async () => {
    await fixture(async ({ router, dispatch }) => {
        await act(async () => router().navigate(session("crow-a")));
        const a = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab: a }));
        await act(async () => dispatch({ type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } }));
        expect(chatTabs.get(a)?.pane).toBe("main");
        await act(async () => {
            dispatch({ type: "layout", action: { type: "closeTab", tab: a } });
            router().navigate(session("crow-b"));
        });
        const b = router().workbench.layout.panes.center.active!;
        expect(chatTabs.get(a)).toBeUndefined();
        expect(chatTabs.get(b)?.pane).toBe("main");
    });
});

test("@core opening a moved session focuses its existing composer without a second watch", async () => {
    await fixture(async ({ router, emit, watches, window }) => {
        await act(async () => router().navigate(session("crow-a")));
        const tab = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab }));
        await act(async () => {
            emit({ type: "session_frame", pane: "main", agentId: "crow-a", text: '{"type":"attached"}' });
            emit({ type: "window_shown", shown: true });
        });
        const composer = window.document.querySelector<HTMLTextAreaElement>(`[data-live-content="${tab}"] .composer-input`)!;
        expect(composer.disabled).toBe(false);
        const before = watches.slice();
        await act(async () => router().navigate(session("crow-a")));
        expect(window.document.activeElement).toBe(composer);
        expect(router().route).toEqual({ kind: "home" });
        expect(watches).toEqual(before);
    });
});

test("@core opening a right session preserves the other center Chat and its draft", async () => {
    await fixture(async ({ router, emit, watches, window }) => {
        await act(async () => router().navigate(session("crow-a")));
        const right = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab: right }));
        await act(async () => router().navigate(session("crow-b")));
        const center = router().workbench.layout.panes.center.active!;
        await act(async () => {
            emit({ type: "session_frame", pane: "main", agentId: "crow-a", text: '{"type":"attached"}' });
            emit({ type: "session_frame", pane: "chat:0", agentId: "crow-b", text: '{"type":"attached"}' });
            emit({ type: "window_shown", shown: true });
        });
        const node = window.document.querySelector(`[data-live-content="${center}"]`)!;
        const composer = node.querySelector<HTMLTextAreaElement>(".composer-input")!;
        expect(composer.disabled).toBe(false);
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(composer, "unsent draft");
            composer.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
        });
        const before = watches.slice();
        await act(async () => router().navigate(session("crow-a")));
        expect(router().route).toMatchObject({ kind: "session", agentId: "crow-b" });
        expect(router().workbench.layout.panes.center.active).toBe(center);
        expect(window.document.querySelector(`[data-live-content="${center}"]`)).toBe(node);
        expect(composer.value).toBe("unsent draft");
        expect(watches).toEqual(before);
    });
});

test("@core reopening a hidden session focuses its composer after its watch reattaches", async () => {
    await fixture(async ({ router, dispatch, emit, window }) => {
        await act(async () => router().navigate(session("crow-a")));
        const tab = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab }));
        await act(async () => dispatch({ type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } }));
        await act(async () => router().navigate(session("crow-a")));
        const composer = window.document.querySelector<HTMLTextAreaElement>(`[data-live-content="${tab}"] .composer-input`)!;
        expect(composer).not.toBeNull();
        expect(composer.disabled).toBe(true);
        await act(async () => {
            emit({ type: "session_frame", pane: "main", agentId: "crow-a", text: '{"type":"attached"}' });
            emit({ type: "window_shown", shown: true });
            await Promise.resolve();
        });
        expect(composer.disabled).toBe(false);
        expect(window.document.activeElement).toBe(composer);
        expect(router().route).toEqual({ kind: "home" });
    });
});

test("@core a reattaching composer does not take focus back from another control", async () => {
    await fixture(async ({ router, dispatch, emit, window }) => {
        await act(async () => router().navigate(session("crow-a")));
        const tab = router().workbench.layout.panes.center.active!;
        await act(async () => router().moveContent({ type: "moveContent", from: "center", tab }));
        await act(async () => dispatch({ type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } }));
        await act(async () => router().navigate(session("crow-a")));
        const other = window.document.createElement("button");
        window.document.body.appendChild(other);
        other.focus();
        await act(async () => {
            emit({ type: "session_frame", pane: "main", agentId: "crow-a", text: '{"type":"attached"}' });
            emit({ type: "window_shown", shown: true });
            await Promise.resolve();
        });
        expect(window.document.activeElement).toBe(other);
    });
});

test("@core a waiting composer releases its focus observer when closed or backgrounded", async () => {
    for (const action of ["close", "background"] as const) {
        await fixture(async ({ router, dispatch, window }) => {
            await act(async () => router().navigate(session("crow-a")));
            const tab = router().workbench.layout.panes.center.active!;
            await act(async () => router().moveContent({ type: "moveContent", from: "center", tab }));
            await act(async () => dispatch({ type: "layout", action: { type: "setLocationVisible", location: "rightPane", visible: false } }));
            const prototype = window.MutationObserver.prototype;
            const originalObserve = prototype.observe;
            const originalDisconnect = prototype.disconnect;
            const tracked = new WeakSet<object>();
            let observed = false;
            let disconnected = false;
            prototype.observe = function (target, options) {
                if (options?.attributeFilter?.includes("disabled")) {
                    tracked.add(this);
                    observed = true;
                }
                return originalObserve.call(this, target, options);
            };
            prototype.disconnect = function () {
                if (tracked.has(this)) disconnected = true;
                return originalDisconnect.call(this);
            };
            try {
                await act(async () => router().navigate(session("crow-a")));
                expect(observed).toBe(true);
                expect(disconnected).toBe(false);
                await act(async () => dispatch({
                    type: "layout",
                    action: action === "close" ? { type: "closeTab", tab } : { type: "openTab", container: "core.files", tab: "files" },
                }));
                expect(disconnected).toBe(true);
            } finally {
                prototype.observe = originalObserve;
                prototype.disconnect = originalDisconnect;
            }
        });
    }
});

test("@core a center session opens without closing existing Chat tabs", async () => {
    chatTabs.addCenter("held-main", seed("crow-main"));
    for (let index = 0; index < 5; index += 1) chatTabs.add(`held-${index}`, seed(`crow-${index}`));
    const base = defaultLayout();
    const tabs = [...chatTabs.snapshot().keys()].map((id) => ({ id, container: "core.chat" }));
    const initial = initialWorkbenchState({ ...base, panes: { ...base.panes, rightPane: { tabs, active: "held-main" } } });
    await fixture(async ({ router, window }) => {
        await act(async () => router().navigate(session("crow-waiting")));
        const id = router().workbench.layout.panes.center.active!;
        expect(chatTabs.get(id)?.agentId).toBe("crow-waiting");
        expect(router().workbench.layout.panes.rightPane.tabs).toHaveLength(6);
        expect(window.document.querySelector(`[data-live-content="${id}"] .chat-view`)).not.toBeNull();
    }, false, undefined, initial);
});

test("@core closing the right pane unmounts its non-chat tabs and keeps chat tabs mounted", async () => {
    await fixture(async ({ dispatch, open, window }) => {
        await act(async () => dispatch({
            type: "layout",
            action: { type: "openTab", container: "core.files", tab: "files-1" },
        }));
        let chat: string | undefined;
        await act(async () => { chat = open({ ...seed("crow-help"), kind: "help" }); });
        expect(chat).toBeDefined();
        const chatNode = window.document.querySelector(`[data-live-content="${chat}"]`);
        expect(window.document.querySelector('[data-live-content="files-1"]')).not.toBeNull();
        expect(chatNode).not.toBeNull();
        await act(async () => dispatch({
            type: "layout",
            action: { type: "setLocationVisible", location: "rightPane", visible: false },
        }));
        expect(window.document.querySelector('[data-live-content="files-1"]')).toBeNull();
        expect(window.document.querySelector(`[data-live-content="${chat}"]`)).toBe(chatNode);
    });
});
