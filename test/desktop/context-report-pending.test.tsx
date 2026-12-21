import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { useContextReport, type ContextReportState } from "../../clients/ui/src/session/useContextReport.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";

interface Env {
    report?: ContextReportState & { readonly loadPage: (part: "instruction-files", cursor?: { component: number; part: number }) => void };
    resolveSecond: (value: unknown) => void;
}

const MEASURE: ContextState = {
    tokens: 800,
    capacity: 10_000,
    estimated: true,
    components: [{ kind: "message", id: "message-1", source: "user", displayName: "message-1", estimatedTokens: 800 }],
};

const FIRST_ITEM = { name: "AGENTS.md", tokens: 100 };
const SECOND_ITEM = { name: "CLAUDE.md", tokens: 90 };

function Probe({ session, env }: { readonly session: ActiveSession; readonly env: Env }) {
    env.report = useContextReport(session, true) as Env["report"];
    return null;
}

test("a shown page stays on screen and keeps its status while the next page loads", async () => {
    const window = new Window();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);

    const env: Env = { resolveSecond: () => undefined };
    let secondRequested = false;
    const bridge = {
        contextReport: (_agentId: string, request: { part: string; cursor?: { component: number } }) => {
            if (request.part === "summary") {
                return Promise.resolve({ ok: true, type: "context_report", part: "summary", snapshot: "s1", projection_available: true, categories: [], inventory: { custom_agents: 0, tools: 0 } });
            }
            if (request.part !== "instruction-files") return Promise.resolve({ ok: false, kind: "unavailable" });
            if (request.cursor === undefined) {
                return Promise.resolve({ ok: true, type: "context_report", part: "instruction-files", snapshot: "s1", items: [FIRST_ITEM], next: { component: 1, part: 0 } });
            }
            secondRequested = true;
            return new Promise((resolve) => {
                env.resolveSecond = resolve;
            });
        },
    } as unknown as DesktopBridge;
    const session: ActiveSession = {
        bridge,
        agentId: "session",
        contentId: "content",
        pane: "main",
        title: "Session",
        chat: false,
        watch: { ...initialWatch("session"), status: "idle", context: MEASURE },
        send: () => undefined,
        start: () => undefined,
    };
    const flush = async (): Promise<void> => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    };

    await act(async () => { root.render(<Probe session={session} env={env} />); });
    await flush();
    await act(async () => { env.report?.loadPage("instruction-files"); });
    await flush();
    expect(env.report?.pages["instruction-files"]?.page?.items).toEqual([FIRST_ITEM]);

    await act(async () => { env.report?.loadPage("instruction-files", { component: 1, part: 0 }); });
    await flush();
    expect(secondRequested).toBe(true);
    const during = env.report?.pages["instruction-files"];
    expect(during?.status).toBe("ready");
    expect(during?.pending).toBe(true);
    expect(during?.page?.items).toEqual([FIRST_ITEM]);

    await act(async () => { env.resolveSecond({ ok: true, type: "context_report", part: "instruction-files", snapshot: "s1", items: [SECOND_ITEM] }); });
    await flush();
    const after = env.report?.pages["instruction-files"];
    expect(after?.pending).toBe(false);
    expect(after?.page?.items).toEqual([SECOND_ITEM]);

    await act(async () => root.unmount());
    await window.happyDOM.close();
    for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
});
