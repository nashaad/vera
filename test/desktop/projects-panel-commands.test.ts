import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement } from "react";

import type { ProjectPanelBounds, ProjectPanelCommand } from "../../clients/ui/src/projects/panel-protocol.ts";
import type { ProjectPanelRouterActions } from "../../clients/ui/src/projects/panel-router.ts";
import { useProjectPanelCommands, type ProjectPanelCommandHost } from "../../clients/ui/src/projects/useProjectPanelCommands.ts";

function recorder(): { readonly calls: unknown[][]; readonly actions: ProjectPanelRouterActions } {
    const calls: unknown[][] = [];
    const note = (name: string, ...args: unknown[]): void => { calls.push([name, ...args]); };
    const actions: ProjectPanelRouterActions = {
        selectPanel: (panel) => note("selectPanel", panel),
        openThread: (threadId) => note("openThread", threadId),
        threadMenu: (threadId, anchor) => note("threadMenu", threadId, anchor),
        requestRenameProject: () => note("requestRenameProject"),
        saveDescription: async (text, version) => { note("saveDescription", text, version); },
        addFolder: () => note("addFolder"),
        requestRemoveFolder: (folder) => note("requestRemoveFolder", folder),
        confirmRemoveFolder: (folder) => note("confirmRemoveFolder", folder),
        cancelRemoveFolder: () => note("cancelRemoveFolder"),
        revealFolder: (folder) => note("revealFolder", folder),
        enterRoot: (path) => note("enterRoot", path),
        enterFolder: (path) => note("enterFolder", path),
        leaveFolder: () => note("leaveFolder"),
        goBack: () => note("goBack"),
        loadFilePage: (page) => note("loadFilePage", page),
        openFile: (path) => note("openFile", path),
        openArtifact: (sessionId, name) => note("openArtifact", sessionId, name),
    };
    return { calls, actions };
}

const bounds: ProjectPanelBounds = { x: 10, y: 20, width: 300, height: 400 };

interface Mounted {
    readonly setProject: (projectId: string | undefined) => void;
    readonly deliver: (command: ProjectPanelCommand, zoom: number) => void;
    readonly unsubscribed: () => number;
    readonly unmount: () => Promise<void>;
}

async function mount(projectId: string | undefined, actions: ProjectPanelRouterActions): Promise<Mounted> {
    const window = new Window({ url: "https://example.test" });
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let currentProject = projectId;
    let listener: ((command: ProjectPanelCommand, zoom: number) => void) | undefined;
    let removed = 0;
    (window as unknown as { veraDesktop: unknown }).veraDesktop = {
        onProjectPanelCommand: (next: (command: ProjectPanelCommand, zoom: number) => void) => {
            listener = next;
            return () => { removed += 1; listener = undefined; };
        },
    };
    const host: ProjectPanelCommandHost = {
        actions,
        currentProjectId: () => currentProject,
        currentBounds: () => bounds,
    };
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const Probe = ({ callbacks }: { readonly callbacks: ProjectPanelCommandHost }) => {
        useProjectPanelCommands(callbacks);
        return null;
    };
    await act(async () => { root.render(createElement(Probe, { callbacks: host })); });
    let closed = false;
    return {
        setProject: (next) => { currentProject = next; },
        deliver: (command, zoom) => { listener?.(command, zoom); },
        unsubscribed: () => removed,
        unmount: async () => {
            if (closed) return;
            closed = true;
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor === undefined) Reflect.deleteProperty(globalThis, key);
                else Object.defineProperty(globalThis, key, descriptor);
            }
        },
    };
}

test("@core panel command hook routes a forwarded command with the event zoom", async () => {
    const { calls, actions } = recorder();
    const mounted = await mount("project-1", actions);
    try {
        mounted.deliver({ projectId: "project-1", type: "threadMenu", threadId: "t1", anchor: { x: 6, y: 8 } }, 2);
        expect(calls).toEqual([["threadMenu", "t1", { x: 13, y: 24 }]]);
        mounted.deliver({ projectId: "project-1", type: "addFolder" }, 1);
        expect(calls).toHaveLength(2);
    } finally {
        await mounted.unmount();
    }
});

test("@core panel command hook drops a command for a project the window has left", async () => {
    const { calls, actions } = recorder();
    const mounted = await mount("project-2", actions);
    try {
        mounted.deliver({ projectId: "project-1", type: "addFolder" }, 1);
        expect(calls).toHaveLength(0);
        mounted.setProject(undefined);
        mounted.deliver({ projectId: "project-2", type: "goBack" }, 1);
        expect(calls).toHaveLength(0);
    } finally {
        await mounted.unmount();
    }
});

test("@core panel command hook unsubscribes on unmount", async () => {
    const { calls, actions } = recorder();
    const mounted = await mount("project-1", actions);
    mounted.deliver({ projectId: "project-1", type: "leaveFolder" }, 1);
    expect(calls).toEqual([["leaveFolder"]]);
    await mounted.unmount();
    expect(mounted.unsubscribed()).toBe(1);
});
