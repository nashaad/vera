import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useMemo } from "react";
import { createRoot } from "react-dom/client";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { useContextReport } from "../../clients/ui/src/session/useContextReport.ts";

type SummaryReply = {
    readonly ok: true;
    readonly type: "context_report";
    readonly part: "summary";
    readonly snapshot: string;
    readonly projection_available: boolean;
    readonly categories: readonly { readonly label: string; readonly tokens: number; readonly count: number }[];
    readonly inventory: { readonly extension_tools: number; readonly custom_agents: number };
};

function summary(snapshot: string): SummaryReply {
    return {
        ok: true,
        type: "context_report",
        part: "summary",
        snapshot,
        projection_available: true,
        categories: [],
        inventory: { extension_tools: 0, custom_agents: 0 },
    };
}

interface TimingHarness {
    readonly container: HTMLElement;
    readonly summaryRequests: { readonly agentId: string; readonly snapshot: string }[];
    render: (agentId: string, tokens: number, enabled: boolean) => Promise<void>;
    settle: (ms?: number) => Promise<void>;
    unmount: () => Promise<void>;
}

function timingHarness(reply: (call: number) => { readonly ok: true; readonly part: "summary"; readonly snapshot: string } | { readonly ok: false; readonly kind: "unavailable" | "unsupported" }): TimingHarness {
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
    const root = createRoot(container as unknown as HTMLElement);
    const summaryRequests: { agentId: string; snapshot: string }[] = [];
    let calls = 0;
    const bridge = {
        contextReport: (agentId: string, request: { part: string }) => {
            if (request.part !== "summary") return Promise.resolve({ ok: false, kind: "unavailable" });
            calls += 1;
            summaryRequests.push({ agentId, snapshot: `s${calls}` });
            const result = reply(calls);
            return Promise.resolve(result.ok ? summary(result.snapshot) : result);
        },
    } as unknown as DesktopBridge;
    const measurement: ContextState = {
        tokens: 800,
        capacity: 10_000,
        estimated: true,
        components: [{ kind: "message", id: "message-1", source: "user", displayName: "message-1", estimatedTokens: 800 }],
    };
    const session = (agentId: string, tokens: number): ActiveSession => ({
        bridge,
        agentId,
        contentId: "content",
        pane: "main",
        title: "Session",
        chat: false,
        watch: { ...initialWatch(agentId), status: "working", context: { ...measurement, tokens } },
        send: () => undefined,
        start: () => undefined,
    });
    function Probe({ agentId, tokens, enabled }: { readonly agentId: string; readonly tokens: number; readonly enabled: boolean }) {
        // The real session object is stable until its watch changes; a fresh object every render would re-run the effect.
        const active = useMemo(() => session(agentId, tokens), [agentId, tokens]);
        const report = useContextReport(active, enabled);
        return <span data-snapshot={report.summary?.snapshot ?? ""} data-status={report.status} />;
    }
    const render = async (agentId: string, tokens: number, enabled: boolean): Promise<void> => {
        await act(async () => root.render(<Probe agentId={agentId} tokens={tokens} enabled={enabled} />));
    };
    let closed = false;
    return {
        container,
        summaryRequests,
        render,
        settle: async (ms = 0) => {
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
        },
        unmount: async () => {
            if (closed) return;
            closed = true;
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

test("context reports coalesce continued updates into the trailing interval", async () => {
    const harness = timingHarness((call) => ({ ok: true, part: "summary", snapshot: `s${call}` }));
    try {
        await harness.render("session", 800, true);
        await harness.settle(20);
        expect(harness.summaryRequests.length).toBe(1);
        for (const tokens of [820, 840, 860, 880]) {
            await harness.render("session", tokens, true);
            await harness.settle(20);
        }
        expect(harness.summaryRequests.length).toBe(1);
        await harness.settle(1_100);
        expect(harness.summaryRequests.length).toBe(2);
        expect(harness.summaryRequests[1]?.snapshot).toBe("s2");
        expect(harness.container.querySelector("[data-snapshot]")?.getAttribute("data-snapshot")).toBe("s2");
    } finally {
        await harness.unmount();
    }
});

test("an unsupported host is read at the interval, not at update rate", async () => {
    const harness = timingHarness(() => ({ ok: false, kind: "unsupported" }));
    try {
        await harness.render("session", 800, true);
        await harness.settle(20);
        expect(harness.summaryRequests.length).toBe(1);
        for (const tokens of [820, 840, 860, 880, 900]) {
            await harness.render("session", tokens, true);
            await harness.settle(10);
        }
        expect(harness.container.querySelector("[data-status]")?.getAttribute("data-status")).toBe("unsupported");
        expect(harness.summaryRequests.length).toBe(1);
        await harness.settle(1_100);
        expect(harness.summaryRequests.length).toBe(2);
    } finally {
        await harness.unmount();
    }
});

test("a failed summary read keeps the last good summary", async () => {
    const harness = timingHarness((call) => call === 1 ? { ok: true, part: "summary", snapshot: "s1" } : { ok: false, kind: "unavailable" });
    try {
        await harness.render("session", 800, true);
        await harness.settle(20);
        expect(harness.container.querySelector("[data-snapshot]")?.getAttribute("data-snapshot")).toBe("s1");
        await harness.render("session", 820, true);
        await harness.settle(1_100);
        expect(harness.summaryRequests.length).toBe(2);
        expect(harness.container.querySelector("[data-snapshot]")?.getAttribute("data-snapshot")).toBe("s1");
    } finally {
        await harness.unmount();
    }
});

test("unmount, a hidden tab and an agent switch cancel the trailing read", async () => {
    const unmounted = timingHarness((call) => ({ ok: true, part: "summary", snapshot: `s${call}` }));
    try {
        await unmounted.render("session", 800, true);
        await unmounted.settle(20);
        await unmounted.render("session", 820, true);
        await unmounted.settle(20);
        await unmounted.unmount();
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        expect(unmounted.summaryRequests.length).toBe(1);
    } catch (error) {
        await unmounted.unmount();
        throw error;
    }

    const hidden = timingHarness((call) => ({ ok: true, part: "summary", snapshot: `s${call}` }));
    try {
        await hidden.render("session", 800, true);
        await hidden.settle(20);
        await hidden.render("session", 820, true);
        await hidden.settle(20);
        await hidden.render("session", 840, false);
        await hidden.settle(1_100);
        expect(hidden.summaryRequests.length).toBe(1);
        await hidden.render("session", 860, true);
        await hidden.settle(20);
        expect(hidden.summaryRequests.length).toBe(2);
    } finally {
        await hidden.unmount();
    }

    const switched = timingHarness((call) => ({ ok: true, part: "summary", snapshot: `s${call}` }));
    try {
        await switched.render("session", 800, true);
        await switched.settle(20);
        await switched.render("session", 820, true);
        await switched.settle(20);
        await switched.render("other", 900, true);
        await switched.settle(20);
        expect(switched.summaryRequests.map((request) => request.agentId)).toEqual(["session", "other"]);
        await switched.settle(1_100);
        expect(switched.summaryRequests.map((request) => request.agentId)).toEqual(["session", "other"]);
    } finally {
        await switched.unmount();
    }
});
