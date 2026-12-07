import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";

import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { SessionTitleTools } from "../../clients/ui/src/session/SessionTitleTools.tsx";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

interface Mounted {
    readonly container: HTMLElement;
    readonly close: () => Promise<void>;
}

function session(agentId: string, context?: ContextState): ActiveSession {
    return {
        agentId,
        contentId: `tab-${agentId}`,
        bridge: { contextReport: async () => ({ ok: false, kind: "unsupported" }) } as unknown as DesktopBridge,
        title: agentId,
        watch: { ...initialWatch(agentId), phase: "closed", ...(context === undefined ? {} : { context }) },
    } as ActiveSession;
}

const measurement: ContextState = {
    tokens: 35,
    capacity: 100,
    estimated: true,
    components: [],
};

async function mountTools(): Promise<Mounted> {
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
    setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, contextPill: "on" });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    publishActiveSession(session("first", measurement));
    await act(async () => root.render(
        <WorkbenchContext.Provider value={{ openMenu: () => {}, dispatch: () => {} } as unknown as WorkbenchApi}>
            <ViewEnvContext.Provider value={{ connection: {} } as unknown as ViewEnvironment}>
                <SessionTitleTools />
            </ViewEnvContext.Provider>
        </WorkbenchContext.Provider>,
    ));
    return {
        container,
        close: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            resetDesktopFlags();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

test("switching sessions keeps one context pill in the title bar", async () => {
    const mounted = await mountTools();
    const { container } = mounted;
    const second = session("second");
    try {
        expect(container.querySelectorAll(".context-pill")).toHaveLength(1);
        expect(container.querySelector(".pill-label-value")?.textContent).toBe("35%");

        await act(async () => { publishActiveSession(second); });
        expect(container.querySelectorAll(".context-pill")).toHaveLength(1);
        expect(container.querySelector(".pill-label-value")?.textContent).toBe("–");
        expect(container.querySelectorAll(".overview-picker")).toHaveLength(1);
    } finally {
        await act(async () => { clearActiveSession(second.contentId); });
        await mounted.close();
    }
});
