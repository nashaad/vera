import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { DesktopBridge, UsageLifetimeResult } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { ContextView } from "../../clients/ui/src/views/ContextView.tsx";

function summary(snapshot: string) {
    return {
        ok: true as const,
        type: "context_report" as const,
        part: "summary" as const,
        snapshot,
        projection_available: true,
        categories: [],
        inventory: { extension_tools: 0, custom_agents: 0 },
    };
}

test("session lifetime clears the old scope while a new one is read", async () => {
    const window = new Window();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);

    const requests: { readonly agentId: string; readonly includeSubagents: boolean; readonly resolve: (result: UsageLifetimeResult) => void }[] = [];
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: {
            usageLifetime: (agentId: string, includeSubagents: boolean) => new Promise<UsageLifetimeResult>((resolve) => {
                requests.push({ agentId, includeSubagents, resolve });
            }),
        },
    });

    const bridge = {
        contextReport: async () => summary("s1"),
    } as unknown as DesktopBridge;
    const measurement: ContextState = {
        tokens: 800,
        capacity: 10_000,
        estimated: true,
        components: [],
    };
    const session: ActiveSession = {
        bridge,
        agentId: "session",
        contentId: "content",
        pane: "main",
        title: "Session",
        chat: false,
        watch: { ...initialWatch("session"), status: "idle", context: measurement },
        send: () => undefined,
        start: () => undefined,
    };
    const settle = async (ms = 0): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
    };

    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { publishActiveSession(session); });
        await act(async () => root.render(<ContextView visible />));
        await settle(20);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ agentId: "session", includeSubagents: false });
        expect(container.textContent).toContain("Input tokens");
        expect(container.textContent).toContain("—");

        await act(async () => {
            requests[0]!.resolve({
                ok: true,
                lifetime: { inputTokens: 1_200_000, outputTokens: 80_000, calls: 1_051, compactions: 13 },
            });
        });
        await settle();
        expect(container.textContent).toContain("1.2M");
        expect(container.textContent).toContain("80K");
        expect(container.textContent).toContain("1,051");
        expect(container.textContent).toContain("13");

        const toggle = container.querySelector<HTMLInputElement>(".context-lifetime-option input");
        expect(toggle).not.toBeNull();
        const option = container.querySelector(".context-lifetime-option");
        expect(option?.textContent).toContain("Include subagents");
        expect(option?.lastElementChild).toBe(toggle);
        await act(async () => { toggle!.click(); });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toMatchObject({ includeSubagents: true });
        // The old scope's totals must not read as the new scope's while it loads.
        expect(container.textContent).not.toContain("1.2M");
        expect(container.textContent).toContain("—");

        await act(async () => {
            requests[1]!.resolve({
                ok: true,
                lifetime: { inputTokens: 2_000_000, outputTokens: 100_000, calls: 2_000, compactions: 20 },
            });
        });
        await settle();
        expect(container.textContent).toContain("2.0M");
        expect(container.textContent).not.toContain("1.2M");

        // A reply for the previous scope arriving late is ignored.
        await act(async () => { toggle!.click(); });
        expect(requests[2]).toMatchObject({ includeSubagents: false });
        await act(async () => { toggle!.click(); });
        expect(requests[3]).toMatchObject({ includeSubagents: true });
        await act(async () => {
            requests[2]!.resolve({
                ok: true,
                lifetime: { inputTokens: 9_000_000, outputTokens: 900_000, calls: 9_000, compactions: 90 },
            });
        });
        await settle();
        expect(container.textContent).not.toContain("9.0M");

        // A manual compaction can finish while the session stays idle, so its end refreshes too.
        const compacting: ActiveSession = {
            ...session,
            watch: { ...session.watch, compaction: { phase: "started", trigger: "manual" } },
        };
        await act(async () => { publishActiveSession(compacting); });
        await settle();
        expect(requests).toHaveLength(4);
        const compacted: ActiveSession = {
            ...session,
            watch: { ...session.watch, compaction: { phase: "finished", trigger: "manual", outcome: "compacted" } },
        };
        await act(async () => { publishActiveSession(compacted); });
        await settle();
        expect(requests).toHaveLength(5);

        const openUsage = container.querySelector<HTMLButtonElement>(".context-lifetime-link");
        expect(openUsage).not.toBeNull();
        expect(openUsage!.disabled).toBe(true);

        const contextToggle = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Context window"));
        if (contextToggle === undefined) throw new Error("The Context window toggle did not render");
        await act(async () => { contextToggle.click(); });
        expect(container.textContent).not.toContain("Compact session");
    } finally {
        await act(async () => root.unmount());
        clearActiveSession("content");
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
