import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import { ContextPill } from "../../clients/ui/src/session/ContextPill.tsx";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

interface Mounted {
    readonly container: HTMLElement;
    readonly dispatched: readonly unknown[];
    readonly close: () => Promise<void>;
}

async function mountPill(context: ContextState | undefined): Promise<Mounted> {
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
    const dispatched: unknown[] = [];
    const session = {
        agentId: "session",
        bridge: { contextReport: async () => ({ ok: false, kind: "unsupported" }) } as unknown as DesktopBridge,
        watch: { ...initialWatch("session"), phase: "closed", ...(context === undefined ? {} : { context }) },
    } as ActiveSession;
    await act(async () => root.render(
        <WorkbenchContext.Provider value={{ dispatch: (action: unknown) => { dispatched.push(action); } } as unknown as WorkbenchApi}>
            <ContextPill session={session} />
        </WorkbenchContext.Provider>,
    ));
    return {
        container,
        dispatched,
        close: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

async function click(element: Element | null): Promise<void> {
    if (element === null) throw new Error("Expected a context control");
    await act(async () => { (element as unknown as HTMLElement).click(); });
}

const measurement: ContextState = {
    tokens: 500,
    capacity: 4000,
    triggerFraction: 0.8,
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

test("context popover keeps the meter and legend and opens the context view", async () => {
    const mounted = await mountPill(measurement);
    const { container, dispatched } = mounted;
    try {
        await click(container.querySelector(".context-pill"));
        expect(container.querySelector(".context-headline")?.textContent).toBe("500 of 4.0K tokens");
        expect(container.querySelector(".context-basis")?.textContent).toBe("estimated");
        expect(container.querySelectorAll(".context-bar .context-seg").length).toBeGreaterThanOrEqual(4);
        const labels = [...container.querySelectorAll(".context-legend-label")].map((element) => element.textContent);
        expect(labels).toContain("Messages");
        expect(labels).toContain("Other");
        expect(labels).toContain("Free space");
        expect(labels).toContain("Compaction reserve");
        expect(container.textContent).toContain("Automatic compaction is checked at 3.2K");
        expect(container.textContent).toContain("Breakdown is partial, earlier items may be missing.");
        expect(container.textContent).not.toContain("List every message");
        expect(container.textContent).not.toContain("List prompt contributions");
        expect([...container.querySelectorAll("button")].map((element) => element.textContent?.trim())).not.toContain("Compact");
        expect(container.querySelector(".context-messages")).toBeNull();
        expect(container.querySelector("[data-start-session]")).toBeNull();
        const open = container.querySelector(".context-open-view");
        expect(open?.textContent).toBe("Open context view");
        expect(open?.querySelector("svg")).not.toBeNull();
        await click(open);
        expect(dispatched).toEqual([{ type: "activateContainer", container: CORE_CONTAINERS.context }]);
        expect(container.querySelector(".context-pop")).toBeNull();
    } finally {
        await mounted.close();
    }
});

test("context popover without a measurement keeps the open row", async () => {
    const mounted = await mountPill(undefined);
    const { container, dispatched } = mounted;
    try {
        await click(container.querySelector(".context-pill"));
        expect(container.querySelector(".context-empty")?.textContent).toBe("No measurement yet.");
        expect(container.querySelector(".context-legend")).toBeNull();
        expect(container.querySelector("[data-start-session]")).toBeNull();
        expect(container.textContent).not.toContain("This session is not running.");
        const open = container.querySelector(".context-open-view");
        expect(open?.textContent).toBe("Open context view");
        await click(open);
        expect(dispatched).toEqual([{ type: "activateContainer", container: CORE_CONTAINERS.context }]);
        expect(container.querySelector(".context-pop")).toBeNull();
    } finally {
        await mounted.close();
    }
});
