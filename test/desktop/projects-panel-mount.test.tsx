import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";

import type { ProjectPanelCommand } from "../../clients/ui/src/projects/panel-protocol.ts";
import type { ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";
import { ProjectPanelMount } from "../../clients/ui/src/projects/ProjectPanelMount.tsx";
import type { ProjectView } from "../../clients/ui/src/projects/selection.ts";
import { resetPins } from "../../clients/ui/src/state/usePins.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

const PROJECT: ProjectSummary = {
    id: "project-1",
    title: "Crow chart",
    created_at: 1,
    updated_at: 2,
    session_count: 1,
    coordinator_count: 1,
    sessions: [{ id: "coordinator-1", role: "coordinator" }],
} as ProjectSummary;

const VIEW: ProjectView = { project: PROJECT, coordinatorId: "coordinator-1" };

interface Call {
    readonly command: string;
    readonly value: unknown;
}

// Runs one mount in a happy-dom window. The native view is faked on window.veraDesktop, and the
// element rect is one box for every node, so an overlay in the document covers the placeholder.
async function mountPanel(run: (mounted: MountedPanel) => Promise<void>): Promise<void> {
    const window = new Window({ url: "https://example.test/" });
    resetPins();
    let rect = { x: 10, y: 20, width: 300, height: 400 };
    const box = () => ({
        x: rect.x, y: rect.y, left: rect.x, top: rect.y, width: rect.width, height: rect.height,
        right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => ({}),
    });
    const proto = window.HTMLElement.prototype;
    const previousRect = Object.getOwnPropertyDescriptor(proto, "getBoundingClientRect");
    const previousRects = Object.getOwnPropertyDescriptor(proto, "getClientRects");
    Object.defineProperty(proto, "getBoundingClientRect", { configurable: true, value: box });
    Object.defineProperty(proto, "getClientRects", {
        configurable: true,
        value: () => Object.assign([box()], { item: (index: number) => index === 0 ? box() : null }),
    });
    let frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = ((callback: FrameRequestCallback) => { frames.push(callback); return frames.length; }) as typeof window.requestAnimationFrame;
    window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        Node: window.Node,
        Element: window.Element,
        HTMLElement: window.HTMLElement,
        Event: window.Event,
        MouseEvent: window.MouseEvent,
        ResizeObserver: window.ResizeObserver,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        requestAnimationFrame: window.requestAnimationFrame,
        cancelAnimationFrame: window.cancelAnimationFrame,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const calls: Call[] = [];
    let commandListener: ((command: ProjectPanelCommand, zoom: number) => void) | undefined;
    let failureListener: ((reason: string) => void) | undefined;
    Object.defineProperty(window, "veraDesktop", {
        configurable: true,
        value: {
            projectPanel: (command: string, value: unknown) => {
                calls.push({ command, value });
                return Promise.resolve({ open: command !== "destroy" && command !== "hide" });
            },
            onProjectPanelCommand: (listener: (command: ProjectPanelCommand, zoom: number) => void) => {
                commandListener = listener;
                return () => { commandListener = undefined; };
            },
            onProjectPanelFailure: (listener: (reason: string) => void) => {
                failureListener = listener;
                return () => { failureListener = undefined; };
            },
            loadPins: async () => ({ sessions: [], projects: [] }),
            savePins: async () => {},
            listArtifacts: async () => ({ ok: true, artifacts: [] }),
            onEvent: () => () => {},
        },
    });
    const environment = {
        connection: { phase: "disconnected", sessionRows: [] },
        refreshSessions: () => {},
        showMoreSessions: () => {},
        listAgents: async () => ({}),
        getWorkRows: async () => ({ sessions: {} }),
    } as unknown as ViewEnvironment;
    const workbench = { layout: undefined, dispatch: () => {}, run: async () => {}, hidden: new Set<string>(), openMenu: () => {} } as unknown as WorkbenchApi;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const mounted: MountedPanel = {
        calls,
        container: container as unknown as HTMLElement,
        flush: async () => {
            await act(async () => {
                const pending = frames;
                frames = [];
                for (const callback of pending) callback(0);
            });
        },
        command: async (command) => { await act(async () => { commandListener?.(command, 1); }); await mounted.flush(); },
        fail: async (reason) => { await act(async () => { failureListener?.(reason); }); await mounted.flush(); },
        setRect: (x, y, width, height) => { rect = { x, y, width, height }; },
        unmount: async () => { await act(async () => { root.unmount(); }); },
    };
    try {
        await act(async () => {
            root.render(createElement(WorkbenchContext.Provider, { value: workbench },
                createElement(ViewEnvContext.Provider, { value: environment },
                    createElement(ProjectPanelMount, { view: VIEW, panel: "threads", activeTab: "tab-1" }))));
        });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        await mounted.flush();
        await run(mounted);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        resetPins();
        if (previousRect !== undefined) Object.defineProperty(proto, "getBoundingClientRect", previousRect);
        else Reflect.deleteProperty(proto, "getBoundingClientRect");
        if (previousRects !== undefined) Object.defineProperty(proto, "getClientRects", previousRects);
        else Reflect.deleteProperty(proto, "getClientRects");
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
            else Object.defineProperty(globalThis, key, descriptor);
        }
    }
}

interface MountedPanel {
    readonly calls: Call[];
    readonly container: HTMLElement;
    readonly flush: () => Promise<void>;
    readonly command: (command: ProjectPanelCommand) => Promise<void>;
    readonly fail: (reason: string) => Promise<void>;
    readonly setRect: (x: number, y: number, width: number, height: number) => void;
    readonly unmount: () => Promise<void>;
}

test("@core the right pane's Threads panel mounts in its native view with a snapshot of the project", async () => {
    await mountPanel(async (mounted) => {
        expect(mounted.calls.find((call) => call.command === "open")?.value).toEqual({ x: 10, y: 20, width: 300, height: 400 });
        const snapshot = mounted.calls.findLast((call) => call.command === "snapshot")?.value as { project: { title: string }; panel: string };
        expect(snapshot.project.title).toBe("Crow chart");
        expect(snapshot.panel).toBe("threads");
        expect(mounted.container.querySelector(".project-panel-native")).not.toBeNull();
        expect(mounted.container.querySelector(".project-panel:not(.project-panel-native)")).toBeNull();
    });
});

test("@core the Rename dialog hides the native panel while it is open and the panel returns after it closes", async () => {
    await mountPanel(async (mounted) => {
        await mounted.command({ projectId: "project-1", type: "requestRenameProject" });
        expect(document.querySelector('[role="dialog"]')).not.toBeNull();
        expect(mounted.calls.at(-1)).toEqual({ command: "hide", value: undefined });

        const cancel = [...document.querySelectorAll("button")].find((button) => button.textContent === "Cancel");
        expect(cancel).toBeDefined();
        await act(async () => { cancel!.click(); });
        await mounted.flush();
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(mounted.calls.at(-1)).toEqual({ command: "bounds", value: { x: 10, y: 20, width: 300, height: 400 } });
    });
});

test("@core the native panel draws the in-window Threads panel when its view fails", async () => {
    await mountPanel(async (mounted) => {
        await mounted.fail("did-fail-load");
        expect(mounted.container.querySelector(".project-panel-native")).toBeNull();
        expect(mounted.container.querySelector('[data-project-panel="threads"]')).not.toBeNull();
    });
});

test("@core closing the pane destroys the native view", async () => {
    await mountPanel(async (mounted) => {
        await mounted.unmount();
        expect(mounted.calls.at(-1)).toEqual({ command: "destroy", value: undefined });
    });
});
