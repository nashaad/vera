import { PROMPT_QUEUE_WITHDRAW_CORRELATED } from "../../clients/ui/src/session/model.ts";
import { setPendingPrompt } from "../../clients/ui/src/session/pendingPrompt.ts";
import { beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useCallback, useRef, useState } from "react";

import { ChatSync } from "../../clients/ui/src/chat/ChatSync.tsx";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { RouterProvider, useRouter, type Router } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import type { SessionPane } from "../../clients/ui/src/protocol/panes.ts";
import { ContributionRegistry } from "../../clients/ui/src/registry/contributions.ts";
import { registerCoreContributions } from "../../clients/ui/src/registry/core.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { DragProvider } from "../../clients/ui/src/workbench/drag.tsx";
import { LiveContent } from "../../clients/ui/src/workbench/LiveContent.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchAction } from "../../clients/ui/src/workbench/state.ts";

interface Command {
    readonly pane: string;
    readonly type: string;
    readonly content?: string;
    readonly requestId?: string;
}

interface Fixture {
    readonly window: Window;
    readonly router: () => Router;
    readonly commands: Command[];
    readonly frame: (pane: SessionPane, agentId: string, message: object) => Promise<void>;
}

beforeEach(() => chatTabs.reset());

async function fixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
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
    const listeners = new Set<(event: DesktopEvent) => void>();
    const commands: Command[] = [];
    const emit = (event: DesktopEvent): void => { for (const listener of listeners) listener(event); };
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: {
        onEvent: (listener: (event: DesktopEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
        watchSession: () => {}, unwatchSession: () => {}, reportComposerDraft: () => {},
        readNewSessionAgents: async () => ({ agents: [], errors: [] }),
        readLastSessionDirectory: async () => undefined, loadDefaultPair: async () => undefined,
        hostCapabilities: async () => ({ capabilities: [] }),
        sendSession: (pane: string, line: string) => commands.push({ pane, ...JSON.parse(line) }),
    } });
    const contributions = new ContributionRegistry();
    registerCoreContributions(contributions);
    const registry = contributions.snapshot();
    const commandRegistry = new CommandRegistry();
    const environment = { connection: { phase: "attached", sessionRows: [] }, refreshSessions: () => {}, listAgents: async () => ({}) } as unknown as ViewEnvironment;
    let router: Router | undefined;
    function Observe() { router = useRouter(); return null; }
    function App() {
        const [state, setState] = useState(initialWorkbenchState);
        const current = useRef(state);
        const get = useCallback(() => current.current, []);
        const propose = useCallback((action: WorkbenchAction) => reduceWorkbench(current.current, action, registry, chatTabs.snapshot()), []);
        const dispatch = useCallback((action: WorkbenchAction) => { current.current = propose(action); setState(current.current); }, [propose]);
        const layout = resolveLayout(state.layout, registry);
        const workbench: WorkbenchApi = { layout, dispatch: (action) => dispatch({ type: "layout", action }), run: () => {}, hidden: new Set(), openMenu: () => {} };
        return <WorkbenchContext.Provider value={workbench}>
            <RouterProvider commands={commandRegistry} loaded workbench={state} restoredSessionId={undefined}
                dispatchWorkbench={dispatch} getWorkbench={get} proposeWorkbench={propose}>
                <ViewEnvContext.Provider value={environment}>
                    <DragProvider>
                        <LiveContent root={window.document.body as unknown as HTMLElement} center={window.document.body as unknown as HTMLElement}
                            rightPane={window.document.body as unknown as HTMLElement} rightVisible platform="darwin" /><Observe /><ChatSync />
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
        await act(async () => root.render(<App />));
        await run({ window, router: () => router!, commands, frame: async (pane, agentId, message) => {
            await act(async () => {
                emit({ type: "session_frame", pane, agentId, text: JSON.stringify(message) });
                emit({ type: "window_shown", shown: true });
            });
        } });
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

async function openSession(f: Fixture, agentId: string, pane: SessionPane): Promise<{ tab: string; input: HTMLTextAreaElement }> {
    await act(async () => f.router().navigate({ kind: "session", agentId, title: agentId, chat: true }));
    const tab = f.router().workbench.layout.panes.center.active!;
    await f.frame(pane, agentId, { type: "attached", capabilities: [PROMPT_QUEUE_WITHDRAW_CORRELATED] });
    await f.frame(pane, agentId, { type: "history", entries: [], status: "idle" });
    const input = f.window.document.querySelector(`[data-live-content="${tab}"] .composer-input`) as unknown as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    return { tab, input };
}

async function type(f: Fixture, input: HTMLTextAreaElement, text: string): Promise<void> {
    await act(async () => {
        Object.getOwnPropertyDescriptor(f.window.HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
        input.dispatchEvent(new f.window.Event("input", { bubbles: true }) as unknown as Event);
    });
}

async function key(f: Fixture, input: HTMLTextAreaElement, value: string): Promise<void> {
    await act(async () => {
        input.focus();
        input.dispatchEvent(new f.window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }) as unknown as Event);
    });
}

async function send(f: Fixture, input: HTMLTextAreaElement, text: string): Promise<void> {
    await type(f, input, text);
    await key(f, input, "Enter");
    expect(f.commands.at(-1)).toMatchObject({ type: "prompt", content: text });
    expect(input.value).toBe("");
}

test("@core eviction restores an unsent first prompt once and closing its tab discards it", async () => {
    await fixture(async (f) => {
        const evict = async (prefix: string): Promise<void> => {
            for (let index = 0; index < 6; index += 1) {
                const agentId = `${prefix}-${index}`;
                await act(async () => f.router().navigate({ kind: "session", agentId, title: agentId, chat: true }));
            }
        };
        const attach = async (tab: string, agentId: string): Promise<HTMLTextAreaElement> => {
            const pane = chatTabs.get(tab)?.pane;
            expect(pane).toBeDefined();
            await f.frame(pane!, agentId, { type: "attached", capabilities: [PROMPT_QUEUE_WITHDRAW_CORRELATED] });
            await f.frame(pane!, agentId, { type: "history", entries: [], status: "idle" });
            return f.window.document.querySelector(`[data-live-content="${tab}"] .composer-input`) as unknown as HTMLTextAreaElement;
        };
        setPendingPrompt("crow-held", { text: "Chart the reef", images: [], model: { model: "synthetic", switched: true } });
        const first = await openSession(f, "crow-held", "main");
        expect(f.commands.filter((command) => command.type === "prompt")).toEqual([]);
        await evict("pressure-a");
        expect(chatTabs.get(first.tab)?.pane).toBeUndefined();
        await act(async () => f.router().dispatchLayout({ type: "activateTab", tab: first.tab }));
        const restored = await attach(first.tab, "crow-held");
        expect(restored.value).toBe("Chart the reef");
        await key(f, restored, "Enter");
        expect(f.commands.filter((command) => command.type === "prompt" && command.content === "Chart the reef")).toHaveLength(1);
        await evict("pressure-b");
        await act(async () => f.router().dispatchLayout({ type: "activateTab", tab: first.tab }));
        expect((await attach(first.tab, "crow-held")).value).toBe("");
        expect(f.commands.filter((command) => command.type === "prompt" && command.content === "Chart the reef")).toHaveLength(1);

        setPendingPrompt("crow-closed", { text: "Do not retry", images: [], agent: "helmsman" });
        await act(async () => f.router().navigate({ kind: "session", agentId: "crow-closed", title: "crow-closed", chat: true }));
        const closed = f.router().workbench.layout.panes.center.active!;
        await attach(closed, "crow-closed");
        await evict("pressure-c");
        expect(chatTabs.get(closed)?.pane).toBeUndefined();
        await act(async () => f.router().dispatchLayout({ type: "closeTab", tab: closed }));
        expect(chatTabs.get(closed)).toBeUndefined();
        await act(async () => f.router().navigate({ kind: "session", agentId: "crow-closed", title: "crow-closed", chat: true }));
        const reopened = f.router().workbench.layout.panes.center.active!;
        expect(reopened).not.toBe(closed);
        expect((await attach(reopened, "crow-closed")).value).toBe("");
        expect(f.commands.filter((command) => command.type === "prompt" && command.content === "Do not retry")).toHaveLength(0);
    });
});

test("@core sent prompt is recalled once after its live echo and a history refresh", async () => {
    await fixture(async (f) => {
        const { input } = await openSession(f, "crow-a", "main");
        await send(f, input, "Chart the reef");
        await f.frame("main", "crow-a", { type: "user_prompt", content: "Chart the reef" });
        await f.frame("main", "crow-a", { type: "history", entries: [{ kind: "user", text: "Chart the reef" }], status: "idle" });
        const before = f.commands.length;
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("Chart the reef");
        expect(input.selectionStart).toBe(input.value.length);
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("Chart the reef");
        await key(f, input, "ArrowDown");
        expect(input.value).toBe("");
        expect(f.commands.slice(before)).toEqual([]);
        await key(f, input, "ArrowUp");
        await key(f, input, "Enter");
        expect(f.commands.at(-1)).toMatchObject({ type: "prompt", content: "Chart the reef" });
        await key(f, input, "ArrowUp");
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("Chart the reef");
        await key(f, input, "ArrowDown");
        expect(input.value).toBe("Chart the reef");
        await key(f, input, "ArrowDown");
        expect(input.value).toBe("");
    });
});

test("@core older messages loaded during recall become available without a new read", async () => {
    await fixture(async (f) => {
        const { input } = await openSession(f, "crow-a", "main");
        await f.frame("main", "crow-a", { type: "history", entries: [{ kind: "user", id: "new", text: "new" }], status: "idle", page: { pageVersion: 1, hasMore: true, olderBefore: "new" } });
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("new");
        const before = f.commands.length;
        await f.frame("main", "crow-a", { type: "history_page", request_id: "page", before: "new", entries: [{ kind: "user", id: "old", text: "old" }], page: { pageVersion: 1, hasMore: false } });
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("old");
        expect(f.commands.slice(before)).toEqual([]);
    });
});

test("@core moving a mounted session preserves its recall position without leaking to another session", async () => {
    await fixture(async (f) => {
        const a = await openSession(f, "crow-a", "main");
        await send(f, a.input, "Find the map");
        await f.frame("main", "crow-a", { type: "user_prompt", content: "Find the map" });
        await send(f, a.input, "Chart the reef");
        await f.frame("main", "crow-a", { type: "user_prompt", content: "Chart the reef" });
        await key(f, a.input, "ArrowUp");
        expect(a.input.value).toBe("Chart the reef");
        await act(async () => f.router().moveContent({ type: "moveContent", from: "center", tab: a.tab }));
        const movedInput = f.window.document.querySelector(`[data-live-content="${a.tab}"] .composer-input`) as unknown as HTMLTextAreaElement;
        expect(movedInput).toBe(a.input);
        await key(f, a.input, "ArrowUp");
        expect(a.input.value).toBe("Find the map");
        const b = await openSession(f, "crow-b", "chat:0");
        await key(f, b.input, "ArrowUp");
        expect(b.input.value).toBe("");
        await send(f, b.input, "Hoist the sail");
        await key(f, b.input, "ArrowUp");
        expect(b.input.value).toBe("Hoist the sail");
        await key(f, a.input, "ArrowDown");
        expect(a.input.value).toBe("Chart the reef");
        await key(f, a.input, "ArrowDown");
        expect(a.input.value).toBe("");
        expect(b.input.value).toBe("Hoist the sail");
    });
});

test("@core withdrawing held text retains a same-text prompt that actually started", async () => {
    await fixture(async (f) => {
        const { input } = await openSession(f, "crow-a", "main");
        await f.frame("main", "crow-a", { type: "history", entries: [{ kind: "user", text: "earlier" }], status: "idle" });
        await send(f, input, "same");
        await f.frame("main", "crow-a", { type: "user_prompt", content: "same" });
        await f.frame("main", "crow-a", { type: "prompt_queue", queue: { prompts: [{ content: "same", state: "held" }] } });
        await key(f, input, "ArrowUp");
        const withdrawal = f.commands.at(-1)!;
        expect(withdrawal).toMatchObject({ pane: "main", type: "withdraw_queued_prompt" });
        await f.frame("main", "crow-a", { type: "prompt_queue", queue: { prompts: [] } });
        await f.frame("main", "crow-a", { type: "prompt_withdrawn", requestId: withdrawal.requestId, content: "same" });
        expect(input.value).toBe("same");
        await type(f, input, "");
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("same");
        await key(f, input, "ArrowUp");
        expect(input.value).toBe("earlier");
        await key(f, input, "ArrowDown");
        expect(input.value).toBe("same");
        await key(f, input, "ArrowDown");
        expect(input.value).toBe("");
    });
});

test("@core held queue withdrawal takes priority over sent-prompt recall", async () => {
    await fixture(async (f) => {
        const { input } = await openSession(f, "crow-a", "main");
        await send(f, input, "Chart the reef");
        await f.frame("main", "crow-a", { type: "user_prompt", content: "Chart the reef" });
        await f.frame("main", "crow-a", { type: "prompt_queue", queue: { prompts: [{ content: "Hoist the sail", state: "held" }] } });
        await key(f, input, "ArrowUp");
        const withdrawal = f.commands.at(-1)!;
        expect(withdrawal).toMatchObject({ pane: "main", type: "withdraw_queued_prompt" });
        expect(input.value).toBe("");
        await f.frame("main", "crow-a", { type: "prompt_withdrawn", requestId: withdrawal.requestId, content: "Hoist the sail" });
        expect(input.value).toBe("Hoist the sail");
    });
});

test("@core Escape and arrows in the large image view never reach the session", async () => {
    const previousDecoder = Object.getOwnPropertyDescriptor(globalThis, "createImageBitmap");
    Object.defineProperty(globalThis, "createImageBitmap", { configurable: true, writable: true, value: async () => ({ width: 8, height: 8, close: () => {} }) });
    try {
        await fixture(async (f) => {
            const canvas = f.window.HTMLCanvasElement.prototype as unknown as { getContext: () => object; toDataURL: () => string };
            canvas.getContext = () => ({ drawImage: () => {} });
            canvas.toDataURL = () => "data:image/webp;base64,AA";
            const { input, tab } = await openSession(f, "crow-a", "main");
            await f.frame("main", "crow-a", { type: "attached", capabilities: ["agent.image-read.v1"] });
            await f.frame("main", "crow-a", { type: "history", status: "working", entries: [{ kind: "user", text: "Look", attachments: [{ id: "att-1" }, { id: "att-2" }] }] });
            const reads = f.commands.filter((command) => command.type === "read_image_attachment") as unknown as { request_id: string; attachment_id: string }[];
            expect(reads.map((read) => read.attachment_id)).toEqual(["att-1", "att-2"]);
            for (const read of reads) {
                await f.frame("main", "crow-a", { type: "image_attachment", request_id: read.request_id, attachment_id: read.attachment_id, media_type: "image/png", data_base64: "AA" });
            }
            const thumb = f.window.document.querySelector(`[data-live-content="${tab}"] .sent-image-card .image-thumb`) as unknown as HTMLElement;
            await act(async () => { input.focus(); thumb.click(); });
            const viewer = (): Element | null => f.window.document.querySelector(".image-viewer") as unknown as Element | null;
            const press = async (type: "keydown" | "keyup", value: string): Promise<void> => {
                await act(async () => {
                    input.dispatchEvent(new f.window.KeyboardEvent(type, { key: value, bubbles: true, cancelable: true }) as unknown as Event);
                });
            };
            expect(viewer()?.getAttribute("aria-label")).toBe("Image 1");
            const interrupts = (): number => f.commands.filter((command) => command.type === "abort").length;
            await press("keydown", "ArrowRight");
            expect(viewer()?.getAttribute("aria-label")).toBe("Image 2");
            await press("keydown", "ArrowLeft");
            expect(viewer()?.getAttribute("aria-label")).toBe("Image 1");
            await press("keydown", "Escape");
            await press("keydown", "Escape");
            await press("keyup", "Escape");
            expect(viewer()).toBeNull();
            expect(interrupts()).toBe(0);
            await press("keydown", "Escape");
            expect(interrupts()).toBe(1);
        });
    } finally {
        if (previousDecoder === undefined) Reflect.deleteProperty(globalThis, "createImageBitmap");
        else Object.defineProperty(globalThis, "createImageBitmap", previousDecoder);
    }
});
