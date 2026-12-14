import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { ModelControls } from "../../clients/ui/src/models/controls.ts";
import type { ModelSettings } from "../../clients/ui/src/models/settings.ts";
import { useSessionModels } from "../../clients/ui/src/models/useSessionModels.ts";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { SessionWatch } from "../../clients/ui/src/session/model.ts";

const REFUSED = "Vera could not switch to that model.";
const settings: ModelSettings = {
    provider: "openrouter",
    model: "or-a",
    efforts: [],
    shortlist: [],
    catalog: [],
    refreshableProviders: [],
    providers: [],
};

function watchWith(extra: Record<string, unknown>): SessionWatch {
    return {
        agentId: "agent-1",
        phase: "attached",
        status: "working",
        models: { requestId: "models-0", settings, pending: false },
        ...extra,
    } as unknown as SessionWatch;
}

function Probe(props: {
    readonly bridge: DesktopBridge;
    readonly watch: SessionWatch;
    readonly send: (line: string) => void;
    readonly onControls: (controls: ModelControls) => void;
}) {
    props.onControls(useSessionModels(props.bridge, props.watch, props.send, undefined));
    return null;
}

async function withSession(run: (session: {
    readonly render: (watch: SessionWatch) => Promise<void>;
    readonly controls: () => ModelControls;
    readonly sent: () => readonly string[];
}) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    const root = createRoot(container as unknown as HTMLElement);
    const sent: string[] = [];
    let latest: ModelControls | undefined;
    const bridge = {} as DesktopBridge;
    const send = (line: string) => { sent.push(line); };
    try {
        await run({
            render: async (watch) => {
                await act(async () => {
                    root.render(createElement(Probe, { bridge, watch, send, onControls: (controls) => { latest = controls; } }));
                });
            },
            controls: () => {
                if (latest === undefined) throw new Error("hook not mounted");
                return latest;
            },
            sent: () => sent,
        });
    } finally {
        await act(async () => { root.unmount(); });
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
}

function pickedRequestId(line: string | undefined): string {
    if (line === undefined) throw new Error("no command was sent");
    return (JSON.parse(line) as { requestId: string }).requestId;
}

test("a pick made mid-turn gives no note while the host holds it for the next request", async () => {
    await withSession(async (session) => {
        await session.render(watchWith({}));
        expect(session.controls().note).toBeUndefined();
        await act(async () => { session.controls().actions.pick({ provider: "openrouter", model: "or-b" }); });
        const requestId = pickedRequestId(session.sent()[0]);
        await session.render(watchWith({ models: { requestId, settings, pending: true } }));
        expect(session.controls().note).toBeUndefined();
    });
});

test("a refused pick still gives the refusal note", async () => {
    await withSession(async (session) => {
        await session.render(watchWith({}));
        await act(async () => { session.controls().actions.pick({ provider: "openrouter", model: "or-b" }); });
        const requestId = pickedRequestId(session.sent()[0]);
        await session.render(watchWith({ modelRefused: { requestId, reason: "invalid" } }));
        expect(session.controls().note).toBe(REFUSED);
    });
});
