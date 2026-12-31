import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { DesktopBridge, UsageLifetimeResult } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { ContextView } from "../../clients/ui/src/views/ContextView.tsx";

// The report's category split, which always adds up to what the host has measured.
function summary(tokens: number) {
    return {
        ok: true as const,
        type: "context_report" as const,
        part: "summary" as const,
        snapshot: `s${tokens}`,
        projection_available: true,
        categories: [{ label: "Messages" as const, tokens, count: 1 }],
        inventory: { extension_tools: 0, custom_agents: 0 },
    };
}

function mount(contextReport: DesktopBridge["contextReport"], usageLifetime?: () => Promise<UsageLifetimeResult>) {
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
    Object.defineProperty(window, "veraDesktop", { configurable: true, value: { usageLifetime } });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    const bridge = { contextReport } as unknown as DesktopBridge;
    const session = (tokens: number, status: "idle" | "working"): ActiveSession => {
        const context: ContextState = { tokens, capacity: 10_000, estimated: true, components: [] };
        return {
            bridge,
            agentId: "session",
            contentId: "content",
            pane: "main",
            title: "Session",
            chat: false,
            watch: { ...initialWatch("session"), status, context },
            send: () => undefined,
            start: () => undefined,
        };
    };
    const settle = async (ms = 20): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
    };
    return {
        text: (): string => container.textContent ?? "",
        total: (): string => container.querySelector(".context-view-summary")?.textContent ?? "",
        settle,
        expand: async (): Promise<void> => {
            const row = container.querySelector("button.context-view-category") as unknown as HTMLButtonElement;
            await act(async () => row.click());
            await settle();
        },
        publish: async (tokens: number, status: "idle" | "working" = "working"): Promise<void> => {
            await act(async () => { publishActiveSession(session(tokens, status)); });
        },
        render: async (): Promise<void> => {
            await act(async () => root.render(<ContextView visible />));
            await settle();
        },
        close: async (): Promise<void> => {
            await act(async () => root.unmount());
            clearActiveSession("content");
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

test("a new message never adds a row while the category split catches up", async () => {
    let measured = 800;
    const view = mount(async () => summary(measured));
    try {
        await view.publish(800);
        await view.render();
        expect(view.total()).toContain("800 /");

        measured = 900;
        await view.publish(900);
        expect(view.text()).not.toContain("Other");
        expect(view.total()).toContain("800 /");

        await view.settle(1_100);
        expect(view.text()).not.toContain("Other");
        expect(view.total()).toContain("900 /");
    } finally {
        await view.close();
    }
});

test("a measurement that arrives while the split is being read is read next", async () => {
    let measured = 800;
    const view = mount((async () => {
        const answer = summary(measured);
        await new Promise((resolve) => setTimeout(resolve, 100));
        return answer;
    }) as unknown as DesktopBridge["contextReport"]);
    try {
        await view.publish(800);
        await view.render();
        measured = 900;
        await view.publish(900);
        // Two waits: the next read is scheduled once the first one has been applied.
        await view.settle(200);
        await view.settle(1_200);
        expect(view.total()).toContain("900 /");
    } finally {
        await view.close();
    }
});

test("an answer from a newer measurement is matched as soon as that measurement arrives", async () => {
    let measured = 900;
    const view = mount(async () => summary(measured));
    try {
        await view.publish(900);
        await view.render();
        measured = 460;
        await view.publish(900, "idle");
        await view.settle();
        // No wait for the next throttled read.
        await view.publish(460, "idle");
        expect(view.text()).not.toContain("Other");
        expect(view.total()).toContain("460 /");
    } finally {
        await view.close();
    }
});

test("a failed report read still shows the latest total", async () => {
    let failing = false;
    const view = mount((async () => failing ? { ok: false, kind: "unavailable" } : summary(800)) as unknown as DesktopBridge["contextReport"]);
    try {
        await view.publish(800);
        await view.render();
        failing = true;
        await view.publish(900, "idle");
        await view.settle();
        expect(view.total()).toContain("900 /");
    } finally {
        await view.close();
    }
});

test("details that moved on while being read show as loading, not unavailable", async () => {
    const view = mount((async (_agent: string, request: { part: string }) => request.part === "summary" ? summary(800) : { ok: false, kind: "stale" }) as unknown as DesktopBridge["contextReport"]);
    try {
        await view.publish(800);
        await view.render();
        await view.expand();
        expect(view.text()).not.toContain("Details are unavailable.");
        expect(view.text()).toContain("Loading details.");
    } finally {
        await view.close();
    }
});

test("session lifetime totals stay on screen while a finished turn is counted", async () => {
    const replies: ((result: UsageLifetimeResult) => void)[] = [];
    const view = mount(async () => summary(800) as never, () => new Promise((resolve) => replies.push(resolve)));
    const answer = async (result: UsageLifetimeResult): Promise<void> => {
        await act(async () => { replies.at(-1)!(result); });
    };
    try {
        await view.publish(800);
        await view.render();
        await answer({ ok: true, lifetime: { inputTokens: 1_200_000, outputTokens: 80_000, calls: 1_051, compactions: 13 } });

        await view.publish(800, "idle");
        expect(replies).toHaveLength(2);
        expect(view.text()).toContain("1.2M");
        await answer({ ok: true, lifetime: { inputTokens: 2_000_000, outputTokens: 80_000, calls: 1_052, compactions: 13 } });
        expect(view.text()).toContain("2.0M");

        // The same holds for the note shown when the totals cannot be read.
        await view.publish(800, "working");
        await view.publish(800, "idle");
        await answer({ ok: false, reason: "gone" });
        await view.publish(800, "working");
        await view.publish(800, "idle");
        expect(view.text()).toContain("Session totals unavailable.");
    } finally {
        await view.close();
    }
});
