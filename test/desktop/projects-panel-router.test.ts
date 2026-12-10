import { expect, test } from "bun:test";

import type { ProjectPanelCommand, ProjectPanelCommandBody, ProjectPanelId } from "../../clients/ui/src/projects/panel-protocol.ts";
import { routeProjectPanelCommand, type ProjectPanelRouterActions } from "../../clients/ui/src/projects/panel-router.ts";

function recorder(): { readonly calls: unknown[][]; readonly actions: ProjectPanelRouterActions } {
    const calls: unknown[][] = [];
    const note = (name: string, ...args: unknown[]): void => { calls.push([name, ...args]); };
    const actions: ProjectPanelRouterActions = {
        selectPanel: (panel: ProjectPanelId) => note("selectPanel", panel),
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

const bounds = { x: 10, y: 20, width: 300, height: 400 } as const;

function command(body: ProjectPanelCommandBody, projectId = "project-1"): ProjectPanelCommand {
    return { projectId, ...body };
}

const cases: readonly [ProjectPanelCommandBody, unknown[]][] = [
    [{ type: "selectPanel", panel: "context" }, ["selectPanel", "context"]],
    [{ type: "openThread", threadId: "t1" }, ["openThread", "t1"]],
    [{ type: "threadMenu", threadId: "t1", anchor: { x: 3, y: 4 } }, ["threadMenu", "t1", { x: 13, y: 24 }]],
    [{ type: "requestRenameProject" }, ["requestRenameProject"]],
    [{ type: "saveDescription", text: "hello", version: "v1" }, ["saveDescription", "hello", "v1"]],
    [{ type: "addFolder" }, ["addFolder"]],
    [{ type: "requestRemoveFolder", folder: "/tmp/a" }, ["requestRemoveFolder", "/tmp/a"]],
    [{ type: "confirmRemoveFolder", folder: "/tmp/a" }, ["confirmRemoveFolder", "/tmp/a"]],
    [{ type: "cancelRemoveFolder" }, ["cancelRemoveFolder"]],
    [{ type: "revealFolder", folder: "/tmp/a" }, ["revealFolder", "/tmp/a"]],
    [{ type: "enterRoot", path: "/tmp/a" }, ["enterRoot", "/tmp/a"]],
    [{ type: "enterFolder", path: "/tmp/a/b" }, ["enterFolder", "/tmp/a/b"]],
    [{ type: "leaveFolder" }, ["leaveFolder"]],
    [{ type: "goBack" }, ["goBack"]],
    [{ type: "loadFilePage", page: 2 }, ["loadFilePage", 2]],
    [{ type: "openFile", path: "/tmp/a/b.txt" }, ["openFile", "/tmp/a/b.txt"]],
    [{ type: "openArtifact", sessionId: "s1", name: "plan.md" }, ["openArtifact", "s1", "plan.md"]],
];

test("@core panel router maps every command to its action", () => {
    for (const [body, expected] of cases) {
        const { calls, actions } = recorder();
        const handled = routeProjectPanelCommand(command(body), { projectId: "project-1", bounds, zoom: 1, actions });
        expect(handled).toBe(true);
        expect(calls).toEqual([expected]);
    }
});

test("@core panel router ignores a command that names another project", () => {
    const { calls, actions } = recorder();
    const handled = routeProjectPanelCommand(command({ type: "addFolder" }, "project-2"), { projectId: "project-1", bounds, zoom: 1, actions });
    expect(handled).toBe(false);
    expect(calls).toHaveLength(0);
});

test("@core panel router offsets the menu anchor by the view bounds and the window zoom", () => {
    const { calls, actions } = recorder();
    routeProjectPanelCommand(command({ type: "threadMenu", threadId: "t1", anchor: { x: 6, y: 8 } }),
        { projectId: "project-1", bounds, zoom: 2, actions });
    expect(calls[0]).toEqual(["threadMenu", "t1", { x: 13, y: 24 }]);
    const zero = recorder();
    routeProjectPanelCommand(command({ type: "threadMenu", threadId: "t1", anchor: { x: 0, y: 0 } }),
        { projectId: "project-1", bounds, zoom: 0, actions: zero.actions });
    expect(zero.calls[0]).toEqual(["threadMenu", "t1", { x: 10, y: 20 }]);
});
