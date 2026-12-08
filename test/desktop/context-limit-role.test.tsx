import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { chatTabs } from "../../clients/ui/src/chat/store.ts";
import type { ResolvedLayout } from "../../clients/ui/src/layout/resolve.ts";
import { ContextSection } from "../../clients/ui/src/pages/settings/ContextSection.tsx";
import type { DesktopBridge, HostModelsResult } from "../../clients/ui/src/protocol/bridge.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

const COORDINATOR = 150_000;
const GLOBAL = 90_000;

function answer(tokens: number): HostModelsResult {
    return {
        ok: true,
        settings: {
            contextScope: tokens === COORDINATOR ? "coordinator" : "global",
            overrides: {
                rows: [{ key: "contextLimit", value: tokens, source: "configured" }],
            },
        },
    };
}

function layoutWithChat(agentId: string): ResolvedLayout {
    const session = { kind: "session" as const, agentId, title: "coordinator", chat: true };
    const tab = { id: "tab-chat", container: {} as never, session };
    return {
        recentTabs: ["tab-settings", "tab-chat"],
        panes: {
            center: { tabs: [], activeTab: undefined },
            rightPane: { tabs: [tab], activeTab: tab },
        },
    } as unknown as ResolvedLayout;
}

async function withDom(run: (container: HTMLElement) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, HTMLButtonElement: window.HTMLButtonElement,
        Node: window.Node, Event: window.Event, MouseEvent: window.MouseEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    })) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    try {
        await run(container as unknown as HTMLElement);
    } finally {
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
}

test("@core a coordinator chat's Settings row shows and writes the coordinator key", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const reads: Array<readonly [string | undefined, string | undefined]> = [];
        const writes: Array<readonly [number | null, string | undefined, string | undefined]> = [];
        const bridge = {
            readModelSettings: async (workspace?: string, sessionId?: string) => {
                reads.push([workspace, sessionId]);
                return answer(COORDINATOR);
            },
            setContextLimit: async (tokens: number | null, workspace?: string, sessionId?: string) => {
                writes.push([tokens, workspace, sessionId]);
                return answer(GLOBAL);
            },
        } as unknown as DesktopBridge;
        (globalThis.window as unknown as { veraDesktop: DesktopBridge }).veraDesktop = bridge;
        const workbench = { layout: layoutWithChat("agent-1") } as unknown as WorkbenchApi;
        try {
            await act(async () => {
                root.render(
                    <WorkbenchContext.Provider value={workbench}>
                        <ContextSection />
                    </WorkbenchContext.Provider>,
                );
            });
            expect(reads).toEqual([[undefined, "agent-1"]]);
            expect(container.textContent).toContain("Coordinator context limit");
            expect(container.textContent).toContain("Now: 146k");
            const button = container.querySelector<HTMLButtonElement>("[data-action='context-limit-default']");
            expect(button).not.toBeNull();
            await act(async () => {
                button!.click();
            });
            expect(writes).toEqual([[null, undefined, "agent-1"]]);
        } finally {
            await act(async () => {
                root.unmount();
            });
        }
    });
});

test("@core a live chat tab's session comes from the chat tab store", async () => {
    await withDom(async (container) => {
        await chatTabs.add("tab-live", {
            kind: "session",
            agentId: "agent-2",
            title: "coordinator",
            folder: undefined,
            chat: true,
        });
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const reads: Array<readonly [string | undefined, string | undefined]> = [];
        const bridge = {
            readModelSettings: async (workspace?: string, sessionId?: string) => {
                reads.push([workspace, sessionId]);
                return answer(COORDINATOR);
            },
        } as unknown as DesktopBridge;
        (globalThis.window as unknown as { veraDesktop: DesktopBridge }).veraDesktop = bridge;
        const tab = { id: "tab-live", container: {} as never };
        const layout = {
            recentTabs: ["tab-settings", "tab-live"],
            panes: {
                center: { tabs: [], activeTab: undefined },
                rightPane: { tabs: [tab], activeTab: tab },
            },
        } as unknown as ResolvedLayout;
        const workbench = { layout } as unknown as WorkbenchApi;
        try {
            await act(async () => {
                root.render(
                    <WorkbenchContext.Provider value={workbench}>
                        <ContextSection />
                    </WorkbenchContext.Provider>,
                );
            });
            expect(reads).toEqual([[undefined, "agent-2"]]);
            expect(container.textContent).toContain("Coordinator context limit");
        } finally {
            await act(async () => {
                root.unmount();
            });
            chatTabs.drop(["tab-live"]);
        }
    });
});

test("@core Settings with no chat shows and writes the global key", async () => {
    await withDom(async (container) => {
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container);
        const reads: Array<readonly [string | undefined, string | undefined]> = [];
        const bridge = {
            readModelSettings: async (workspace?: string, sessionId?: string) => {
                reads.push([workspace, sessionId]);
                return answer(GLOBAL);
            },
        } as unknown as DesktopBridge;
        (globalThis.window as unknown as { veraDesktop: DesktopBridge }).veraDesktop = bridge;
        const workbench = { layout: undefined } as unknown as WorkbenchApi;
        try {
            await act(async () => {
                root.render(
                    <WorkbenchContext.Provider value={workbench}>
                        <ContextSection />
                    </WorkbenchContext.Provider>,
                );
            });
            expect(reads).toEqual([[undefined, undefined]]);
            expect(container.textContent).toContain("Context limit");
            expect(container.textContent).not.toContain("Coordinator context limit");
        } finally {
            await act(async () => {
                root.unmount();
            });
        }
    });
});
