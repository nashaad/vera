import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";

import type { ProjectPanelCommand } from "../../clients/ui/src/projects/panel-protocol.ts";
import type { ProjectPanelRouterActions } from "../../clients/ui/src/projects/panel-router.ts";
import { ProjectPanelHost } from "../../clients/ui/src/projects/ProjectPanelHost.tsx";
import type { ProjectPanelModel } from "../../clients/ui/src/projects/panel-snapshot.ts";

function model(projectId: string): ProjectPanelModel {
    return {
        project: { id: projectId, title: "Crow chart", coordinatorId: "coord" },
        panel: "threads",
        threads: [],
        context: {
            description: { saving: false, saveToken: 0 },
            folders: { status: "ready", folders: [], busy: false },
            artifacts: { available: false, rows: [] },
            roots: { rows: [], loading: false },
            files: { rows: [], page: 0, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
        },
    };
}

function actions(): ProjectPanelRouterActions {
    const note = (): void => {};
    return {
        selectPanel: note,
        openThread: note,
        threadMenu: note,
        requestRenameProject: note,
        saveDescription: async () => {},
        addFolder: note,
        requestRemoveFolder: note,
        confirmRemoveFolder: note,
        cancelRemoveFolder: note,
        revealFolder: note,
        enterRoot: note,
        enterFolder: note,
        leaveFolder: note,
        goBack: note,
        loadFilePage: note,
        openFile: note,
        openArtifact: note,
    };
}

function restoreProperty(target: object, key: string, descriptor: PropertyDescriptor | undefined): void {
    if (descriptor === undefined) Reflect.deleteProperty(target, key);
    else Object.defineProperty(target, key, descriptor);
}

interface Harness {
    readonly calls: { readonly command: string; readonly value: unknown }[];
    readonly container: HTMLElement;
    readonly render: (projectId: string) => Promise<void>;
    readonly flush: () => Promise<void>;
    readonly setRect: (x: number, y: number, width: number, height: number) => void;
    readonly fail: (reason: string) => Promise<void>;
    readonly unmount: () => Promise<void>;
}

async function harness(): Promise<Harness> {
    const window = new Window({ url: "https://example.test" });
    let rect = { x: 10, y: 20, width: 300, height: 400 };
    const box = (): { x: number; y: number; left: number; top: number; width: number; height: number; right: number; bottom: number; toJSON: () => object } => ({
        x: rect.x, y: rect.y, left: rect.x, top: rect.y, width: rect.width, height: rect.height,
        right: rect.x + rect.width, bottom: rect.y + rect.height, toJSON: () => ({}),
    });
    const previousRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    const previousRects = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getClientRects");
    Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", { configurable: true, value: box });
    Object.defineProperty(window.HTMLElement.prototype, "getClientRects", {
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
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        ResizeObserver: window.ResizeObserver,
        MutationObserver: window.MutationObserver,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const calls: { command: string; value: unknown }[] = [];
    let failure: ((reason: string) => void) | undefined;
    (window as unknown as { veraDesktop: unknown }).veraDesktop = {
        projectPanel: (command: string, value: unknown) => {
            calls.push({ command, value });
            return Promise.resolve({ open: command !== "destroy" && command !== "hide" });
        },
        onProjectPanelCommand: (_listener: (command: ProjectPanelCommand, zoom: number) => void) => () => {},
        onProjectPanelFailure: (listener: (reason: string) => void) => {
            failure = listener;
            return () => { failure = undefined; };
        },
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const flush = async (): Promise<void> => {
        await act(async () => {
            const pending = frames;
            frames = [];
            for (const callback of pending) callback(0);
        });
    };
    const render = async (projectId: string): Promise<void> => {
        await act(async () => {
            root.render(createElement(ProjectPanelHost, {
                model: model(projectId),
                actions: actions(),
                fallback: createElement("p", { "data-fallback": "in-window" }, "In-window panel"),
            }));
        });
        await flush();
    };
    return {
        calls,
        container: container as unknown as HTMLElement,
        render,
        flush,
        setRect: (x, y, width, height) => { rect = { x, y, width, height }; },
        fail: async (reason) => { await act(async () => { failure?.(reason); }); await flush(); },
        unmount: async () => {
            await act(async () => { root.unmount(); });
            // Happy-dom shares the element classes across windows, so a patched prototype outlives
            // the window and has to be put back for the files that run next.
            restoreProperty(window.HTMLElement.prototype, "getBoundingClientRect", previousRect);
            restoreProperty(window.HTMLElement.prototype, "getClientRects", previousRects);
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
                else Object.defineProperty(globalThis, key, descriptor);
            }
        },
    };
}

test("@core project panel host opens the native view over the placeholder and destroys it on unmount", async () => {
    const mounted = await harness();
    try {
        await mounted.render("project-1");
        expect(mounted.container.querySelector("[data-project-panel='threads']")).not.toBeNull();
        expect(mounted.calls).toEqual([{ command: "open", value: { x: 10, y: 20, width: 300, height: 400 } }]);
    } finally {
        await mounted.unmount();
    }
});

test("@core project panel host moves the view when the placeholder resizes", async () => {
    const mounted = await harness();
    try {
        await mounted.render("project-1");
        mounted.setRect(0, 0, 500, 600);
        await act(async () => { window.dispatchEvent(new Event("resize")); });
        await mounted.flush();
        expect(mounted.calls.at(-1)).toEqual({ command: "bounds", value: { x: 0, y: 0, width: 500, height: 600 } });
    } finally {
        await mounted.unmount();
    }
});

test("@core project panel host hides the view while an overlay covers it and shows it again", async () => {
    const mounted = await harness();
    try {
        await mounted.render("project-1");
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        document.body.appendChild(dialog);
        await act(async () => { window.dispatchEvent(new Event("resize")); });
        await mounted.flush();
        expect(mounted.calls.at(-1)).toEqual({ command: "hide", value: undefined });

        dialog.remove();
        await act(async () => { window.dispatchEvent(new Event("resize")); });
        await mounted.flush();
        expect(mounted.calls.at(-1)).toEqual({ command: "bounds", value: { x: 10, y: 20, width: 300, height: 400 } });
    } finally {
        await mounted.unmount();
    }
});

test("@core project panel host destroys and reopens the view when the project changes", async () => {
    const mounted = await harness();
    try {
        await mounted.render("project-1");
        await mounted.render("project-2");
        expect(mounted.calls.map((call) => call.command)).toEqual(["open", "destroy", "open"]);
        expect(mounted.calls.at(-1)?.value).toEqual({ x: 10, y: 20, width: 300, height: 400 });
    } finally {
        await mounted.unmount();
    }
});

test("@core project panel host draws the in-window panel when the view fails", async () => {
    const mounted = await harness();
    try {
        await mounted.render("project-1");
        await mounted.fail("ERR_FILE_NOT_FOUND (-6)");
        expect(mounted.container.querySelector("[data-fallback='in-window']")).not.toBeNull();
        expect(mounted.container.querySelector("[data-project-panel]")).toBeNull();
        expect(mounted.calls.map((call) => call.command)).toEqual(["open", "destroy"]);
    } finally {
        await mounted.unmount();
    }
});
