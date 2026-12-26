import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, type ReactNode } from "react";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import type { MenuEntry } from "../../clients/ui/src/commands/menus.ts";
import { OVERLAY_COMMANDS } from "../../clients/ui/src/commands/overlay-ids.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { DiagnosticsSheet } from "../../clients/ui/src/overlays/DiagnosticsSheet.tsx";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";
import { clearActiveSession, publishActiveSession, type ActiveSession } from "../../clients/ui/src/session/activeSession.ts";
import type { ContextState } from "../../clients/ui/src/session/model.ts";
import { SessionTitleTools } from "../../clients/ui/src/session/SessionTitleTools.tsx";
import { initialWatch } from "../../clients/ui/src/session/transcript.ts";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState, reduceWorkbench, type WorkbenchState } from "../../clients/ui/src/workbench/state.ts";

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

const REGISTRY = {
    containers: [{ id: CORE_CONTAINERS.chat, title: "Chat", icon: "chat", location: "rightPane" as const }],
    views: [{ id: "chat.view", title: "Chat", container: CORE_CONTAINERS.chat }],
};

function workbench(rightPane: "hidden" | "active" | "inactive"): WorkbenchState {
    const base = initialWorkbenchState();
    if (rightPane === "hidden") return base;
    const shown = { id: "tab-first", container: CORE_CONTAINERS.chat };
    const other = { id: "tab-other", container: CORE_CONTAINERS.chat };
    return {
        ...base,
        layout: {
            ...base.layout,
            locations: { ...base.layout.locations, rightPane: { ...base.layout.locations.rightPane, visible: true } },
            panes: { ...base.layout.panes, rightPane: { tabs: [shown, other], active: rightPane === "active" ? shown.id : other.id } },
        },
    };
}

interface MountOptions {
    readonly onMenu?: (entries: readonly MenuEntry[]) => void;
    readonly rightPane?: "hidden" | "active" | "inactive";
    readonly library?: boolean;
}

function hasDiagnostics(entries: readonly MenuEntry[] | undefined): boolean {
    return entries?.some((entry) => entry.kind === "item" && entry.command === OVERLAY_COMMANDS.diagnostics.id) === true;
}

async function mount(node: ReactNode, options: MountOptions = {}): Promise<Mounted> {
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
    const base = workbench(options.rightPane ?? "hidden");
    const state = options.library === true
        ? reduceWorkbench(base, { type: "router", action: { type: "navigate", route: { kind: "library" } } }, REGISTRY)
        : base;
    const layout = resolveLayout(state.layout, REGISTRY);
    const api: WorkbenchApi = {
        layout,
        dispatch: () => {},
        run: () => {},
        hidden: new Set(),
        openMenu: (entries) => options.onMenu?.(entries),
    };
    await act(async () => root.render(
        <RouterProvider commands={new CommandRegistry()} loaded={false} workbench={state} restoredSessionId={undefined}
            dispatchWorkbench={() => {}} getWorkbench={() => state} proposeWorkbench={() => state}>
            <WorkbenchContext.Provider value={api}>
                <ViewEnvContext.Provider value={{ connection: {} } as unknown as ViewEnvironment}>
                    {node}
                </ViewEnvContext.Provider>
            </WorkbenchContext.Provider>
        </RouterProvider>,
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

function mountTools(onMenu?: (entries: readonly MenuEntry[]) => void, rightPane: "hidden" | "active" = "hidden"): Promise<Mounted> {
    return mount(<SessionTitleTools />, { onMenu, rightPane });
}

function mountToolsAndDiagnostics(onMenu: (entries: readonly MenuEntry[]) => void, rightPane: "hidden" | "active" | "inactive"): Promise<Mounted> {
    return mount(<><SessionTitleTools /><DiagnosticsSheet onClose={() => {}} /></>, { onMenu, rightPane });
}

async function openSessionMenu(container: HTMLElement): Promise<void> {
    await act(async () => { (container.querySelector("[data-session-menu]") as HTMLButtonElement).click(); });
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

test("@core the Library hides the covered chat's title bar tools, but not those of a chat in the right pane", async () => {
    for (const [rightPane, shown] of [["hidden", 0], ["active", 1]] as const) {
        const mounted = await mount(<SessionTitleTools />, { rightPane, library: true });
        try {
            expect(mounted.container.querySelectorAll("[data-session-menu]")).toHaveLength(shown);
            expect(mounted.container.querySelectorAll(".context-pill")).toHaveLength(shown);
        } finally {
            await act(async () => { clearActiveSession("tab-first"); });
            await mounted.close();
        }
    }
});

test("@core the session menu offers Session Diagnostics unless it is Off", async () => {
    const menus: (readonly MenuEntry[])[] = [];
    const mounted = await mountTools((entries) => menus.push(entries), "active");
    const { container } = mounted;
    try {
        await openSessionMenu(container);
        expect(hasDiagnostics(menus.at(-1))).toBe(true);
        expect(menus.at(-1)?.some((entry) => entry.kind === "item" && entry.label === "Session Diagnostics…")).toBe(true);

        await act(async () => { setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, contextPill: "on", diagnostics: "off" }); });
        await openSessionMenu(container);
        expect(hasDiagnostics(menus.at(-1))).toBe(false);
    } finally {
        await act(async () => { clearActiveSession("tab-first"); });
        await mounted.close();
    }
});

test("@core a retained session hidden behind New Chat contributes only host facts", async () => {
    const menus: (readonly MenuEntry[])[] = [];
    const mounted = await mountToolsAndDiagnostics((entries) => menus.push(entries), "hidden");
    const { container } = mounted;
    try {
        await openSessionMenu(container);
        expect(hasDiagnostics(menus.at(-1))).toBe(false);
        expect(container.textContent).not.toContain("Session id");
        expect(container.textContent).not.toContain("first");
        expect(container.textContent).toContain("No session is shown");
        expect(container.textContent).toContain("Host");
    } finally {
        await act(async () => { clearActiveSession("tab-first"); });
        await mounted.close();
    }
});

test("@core an inactive right-pane tab is not a visible session", async () => {
    const menus: (readonly MenuEntry[])[] = [];
    const mounted = await mountToolsAndDiagnostics((entries) => menus.push(entries), "inactive");
    const { container } = mounted;
    try {
        await openSessionMenu(container);
        expect(hasDiagnostics(menus.at(-1))).toBe(false);
        expect(container.textContent).not.toContain("Session id");
        expect(container.textContent).not.toContain("first");
        expect(container.textContent).toContain("No session is shown");
    } finally {
        await act(async () => { clearActiveSession("tab-first"); });
        await mounted.close();
    }
});

test("@core a visible right-pane session contributes session facts", async () => {
    const menus: (readonly MenuEntry[])[] = [];
    const mounted = await mountToolsAndDiagnostics((entries) => menus.push(entries), "active");
    const { container } = mounted;
    try {
        await openSessionMenu(container);
        expect(hasDiagnostics(menus.at(-1))).toBe(true);
        const idHeader = [...container.querySelectorAll("th")].find((cell) => cell.textContent === "Session id");
        expect(idHeader?.nextElementSibling?.textContent).toBe("first");
        expect(container.textContent).not.toContain("No session is shown");
    } finally {
        await act(async () => { clearActiveSession("tab-first"); });
        await mounted.close();
    }
});
