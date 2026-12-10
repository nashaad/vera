import { expect, test } from "bun:test";

import {
    parseProjectPanelBounds,
    parseProjectPanelCommand,
    parseProjectPanelSnapshot,
    PROJECT_PANEL_MAX_ROWS,
    PROJECT_PANEL_PROTOCOL_VERSION,
} from "../../clients/ui/src/projects/panel-protocol.ts";

function snapshot(): Record<string, unknown> {
    return {
        version: PROJECT_PANEL_PROTOCOL_VERSION,
        project: { id: "project-1", title: "Crow chart", coordinatorId: "coord" },
        panel: "threads",
        theme: {
            attributes: { "data-theme": "dark", "color-scheme": "dark" },
            variables: { "--bg": "#111111" },
        },
        threads: [{
            id: "working",
            title: "Working",
            threads: [
                { id: "t1", name: "Fix", summary: "Buttons", group: "working", updatedAt: 10, unread: true, resolved: false },
                { id: "t2", name: "Wait", summary: "", group: "waiting", unread: false, resolved: true },
            ],
        }],
        context: {
            description: { text: "## Goals", version: "v1", saving: false, saveToken: 0 },
            folders: { status: "ready", folders: ["/tmp/crow"], busy: false },
            artifacts: { available: true, rows: [{ sessionId: "s1", name: "plan.md", title: "Plan", updatedAt: 3 }] },
            roots: { rows: [{ name: "web", path: "/tmp/crow/web", kind: "folder" }], loading: false },
            files: { rows: [], page: 0, hasPreviousPage: false, hasNextPage: false, truncated: false, loading: false },
        },
    };
}

test("@core panel snapshot parser accepts a full snapshot and rejects a wrong version", () => {
    expect(parseProjectPanelSnapshot(snapshot())).toMatchObject({
        version: PROJECT_PANEL_PROTOCOL_VERSION,
        panel: "threads",
        project: { id: "project-1" },
    });
    expect(parseProjectPanelSnapshot({ ...snapshot(), version: 2 })).toBeUndefined();
    expect(parseProjectPanelSnapshot(null)).toBeUndefined();
});

test("@core panel snapshot parser bounds rows and drops unsafe theme values", () => {
    const oversized = snapshot();
    oversized.threads = [{
        id: "working",
        title: "Working",
        threads: Array.from({ length: PROJECT_PANEL_MAX_ROWS + 1 }, (_, index) => ({
            id: `t${index}`, name: "Fix", summary: "", group: "working", unread: false, resolved: false,
        })),
    }];
    expect(parseProjectPanelSnapshot(oversized)).toBeUndefined();

    const injection = snapshot();
    injection.theme = { attributes: {}, variables: { "--bg": "red; background: url(x)" } };
    expect(parseProjectPanelSnapshot(injection)).toBeUndefined();

    const badAttribute = snapshot();
    badAttribute.theme = { attributes: { onclick: "x" }, variables: {} };
    expect(parseProjectPanelSnapshot(badAttribute)).toBeUndefined();

    const badGroup = snapshot();
    badGroup.threads = [{ id: "working", title: "Working", threads: [{ id: "t", name: "n", summary: "", group: "boss", unread: false }] }];
    expect(parseProjectPanelSnapshot(badGroup)).toBeUndefined();
});

test("@core panel command parser accepts each command and refuses unknown or malformed ones", () => {
    const at = (command: Record<string, unknown>): Record<string, unknown> => ({ projectId: "project-1", ...command });
    expect(parseProjectPanelCommand(at({ type: "openThread", threadId: "t1" })))
        .toEqual({ projectId: "project-1", type: "openThread", threadId: "t1" });
    expect(parseProjectPanelCommand(at({ type: "threadMenu", threadId: "t1", anchor: { x: 3, y: 4 } })))
        .toEqual({ projectId: "project-1", type: "threadMenu", threadId: "t1", anchor: { x: 3, y: 4 } });
    expect(parseProjectPanelCommand(at({ type: "selectPanel", panel: "context" })))
        .toEqual({ projectId: "project-1", type: "selectPanel", panel: "context" });
    expect(parseProjectPanelCommand(at({ type: "requestRenameProject" })))
        .toEqual({ projectId: "project-1", type: "requestRenameProject" });
    expect(parseProjectPanelCommand(at({ type: "saveDescription", text: "", version: "v1" })))
        .toEqual({ projectId: "project-1", type: "saveDescription", text: "", version: "v1" });
    expect(parseProjectPanelCommand(at({ type: "addFolder" })))
        .toEqual({ projectId: "project-1", type: "addFolder" });
    expect(parseProjectPanelCommand(at({ type: "confirmRemoveFolder", folder: "/tmp/crow" })))
        .toEqual({ projectId: "project-1", type: "confirmRemoveFolder", folder: "/tmp/crow" });
    expect(parseProjectPanelCommand(at({ type: "openArtifact", sessionId: "s1", name: "plan.md" })))
        .toEqual({ projectId: "project-1", type: "openArtifact", sessionId: "s1", name: "plan.md" });
    expect(parseProjectPanelCommand(at({ type: "loadFilePage", page: 2 })))
        .toEqual({ projectId: "project-1", type: "loadFilePage", page: 2 });

    expect(parseProjectPanelCommand({ type: "unknown" })).toBeUndefined();
    expect(parseProjectPanelCommand({ projectId: "project-1", type: "unknown" })).toBeUndefined();
    expect(parseProjectPanelCommand({ type: "addFolder" })).toBeUndefined();
    expect(parseProjectPanelCommand(at({ type: "selectPanel", panel: "chat" }))).toBeUndefined();
    expect(parseProjectPanelCommand(at({ type: "openThread" }))).toBeUndefined();
    expect(parseProjectPanelCommand(at({ type: "threadMenu", threadId: "t1", anchor: { x: -1, y: 0 } }))).toBeUndefined();
    expect(parseProjectPanelCommand(at({ type: "saveDescription", text: "x" }))).toBeUndefined();
    expect(parseProjectPanelCommand(at({ type: "saveDescription", text: "x", version: "" }))).toBeUndefined();
    expect(parseProjectPanelCommand(at({ type: "loadFilePage", page: 1.5 }))).toBeUndefined();
    expect(parseProjectPanelCommand(null)).toBeUndefined();
});

test("@core panel description parser requires the save state and keeps the stale notice", () => {
    const withDescription = (description: unknown) => {
        const value = snapshot();
        value.context = { ...(value.context as Record<string, unknown>), description };
        return parseProjectPanelSnapshot(value)?.context.description;
    };
    expect(withDescription({ text: "x", version: "v2", saving: true, saveToken: 3 }))
        .toEqual({ text: "x", version: "v2", saving: true, saveToken: 3 });
    expect(withDescription({ text: "x", version: "v2", saving: false, saveToken: 4, saveFailure: "stale" }))
        .toEqual({ text: "x", version: "v2", saving: false, saveToken: 4, saveFailure: "stale" });
    expect(withDescription({ text: "x", version: "v2" })).toBeUndefined();
    expect(withDescription({ text: "x", version: "v2", saving: false, saveToken: -1 })).toBeUndefined();
});

test("@core panel bounds parser keeps finite non-negative box values", () => {
    expect(parseProjectPanelBounds({ x: 0, y: 1, width: 2, height: 3 })).toEqual({ x: 0, y: 1, width: 2, height: 3 });
    expect(parseProjectPanelBounds({ x: -1, y: 0, width: 2, height: 3 })).toBeUndefined();
    expect(parseProjectPanelBounds({ x: 0, y: 0, width: Number.NaN, height: 3 })).toBeUndefined();
    expect(parseProjectPanelBounds({ x: 0, y: 0, width: 2 })).toBeUndefined();
    expect(parseProjectPanelBounds(null)).toBeUndefined();
});
