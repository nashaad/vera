import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { ContextPill } from "../../clients/ui/src/session/ContextPill.tsx";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

test("context popover pages the older host's partial messages and prompts independently", async () => {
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
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const context: ContextState = {
        tokens: 500,
        capacity: 4000,
        estimated: true,
        components: [
            ...Array.from({ length: 90 }, (_, index) => ({
                kind: "message" as const,
                id: `message-${index}`,
                source: "user",
                displayName: `message-${index}`,
                estimatedTokens: 1,
            })),
            ...Array.from({ length: 85 }, (_, index) => ({
                kind: "prompt_contribution" as const,
                id: `prompt-${index}`,
                source: "core",
                displayName: `prompt-${index}`,
                estimatedTokens: 1,
            })),
        ],
    };
    const session = {
        agentId: "session",
        bridge: { contextReport: async () => ({ ok: false, kind: "unsupported" }) } as unknown as DesktopBridge,
        watch: { ...initialWatch("session"), context },
    } as ActiveSession;
    const click = async (element: Element | null) => {
        if (element === null) throw new Error("Expected a context control");
        await act(async () => { (element as unknown as HTMLElement).click(); });
    };
    const toggle = (label: string) => [...container.querySelectorAll(".context-toggle")].find((element) => element.textContent?.includes(label)) ?? null;
    const rows = (index: number) => [...(container.querySelectorAll(".context-messages")[index]?.querySelectorAll(".context-message") ?? [])].map((element) => element.textContent);
    const pageButton = (index: number, label: string) => [...(container.querySelectorAll(".context-page")[index]?.querySelectorAll("button") ?? [])].find((element) => element.textContent?.startsWith(label)) ?? null;
    try {
        await act(async () => root.render(<WorkbenchContext.Provider value={{ dispatch: () => {} } as WorkbenchApi}><ContextPill session={session} onCompact={() => {}} /></WorkbenchContext.Provider>));
        await click(container.querySelector(".context-pill"));
        expect(container.textContent).toContain("Breakdown is partial, earlier items may be missing.");
        await click(toggle("List every message"));
        expect(rows(0)).toHaveLength(40);
        expect(rows(0)[0]).toContain("message-0");
        expect(rows(0)[39]).toContain("message-39");
        await click(pageButton(0, "Next"));
        expect(rows(0)).toHaveLength(40);
        expect(rows(0)[0]).toContain("message-40");
        await click(toggle("List prompt contributions"));
        expect(rows(0)[0]).toContain("message-40");
        expect(rows(1)).toHaveLength(40);
        expect(rows(1)[0]).toContain("prompt-0");
        await click(pageButton(1, "Next"));
        expect(rows(1)[0]).toContain("prompt-40");
        expect(rows(0)[0]).toContain("message-40");
        await click(toggle("Hide messages"));
        await click(toggle("List every message"));
        expect(rows(0)[0]).toContain("message-0");
        expect(rows(1)[0]).toContain("prompt-40");
        await click(pageButton(0, "Next"));
        await click(pageButton(0, "Next"));
        expect(rows(0)).toHaveLength(10);
        expect(rows(0)[0]).toContain("message-80");
        expect((pageButton(0, "Next") as HTMLButtonElement).disabled).toBe(true);
        await click(pageButton(0, "First"));
        expect(rows(0)[0]).toContain("message-0");
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
