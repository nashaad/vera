import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { canonicalPermissionPath } from "../../src/engine/workspace-scope.ts";
import {
    revokeFolderGrant,
    startProjectCoordinator,
    type ProjectCoordinatorServices,
} from "../../src/host/project-coordinator.ts";
import { SessionStore } from "../../src/store/session-store.ts";

function services(overrides: Partial<ProjectCoordinatorServices> = {}): ProjectCoordinatorServices {
    return {
        forProject: async (projectId) => ({
            id: projectId,
            title: "Crow chart",
            folders: ["/projects/crow"],
            files: "/projects/crow/files",
        }),
        coordinatorCount: async () => 0,
        createAgent: async () => ({ id: "session-1", workspace: "/work" }),
        addSession: async () => {},
        ...overrides,
    };
}

const request = {
    type: "start_project_coordinator" as const,
    project_id: "proj_00000000000000000000000000",
};

test("@core start_project_coordinator refuses an unknown project", async () => {
    const reply = await startProjectCoordinator(request, services({
        forProject: async () => null,
    }));
    expect(reply).toEqual({
        type: "agent_start_failed",
        operation: "create",
        reason: `No project ${request.project_id}.`,
    });
});

test("@core start_project_coordinator runs in the first project folder", async () => {
    const seen: unknown[] = [];
    const failed = await startProjectCoordinator(request, services({
        createAgent: async (options) => {
            seen.push(options);
            throw new Error("Session workspace is unavailable: /projects/crow");
        },
    }));
    expect(failed).toEqual({
        type: "agent_start_failed",
        operation: "create",
        reason: "Session workspace is unavailable: /projects/crow",
    });
    expect(seen).toEqual([{
        workspace: "/projects/crow",
        agentName: "coordinator",
        title: "Crow chart",
        projectRole: "coordinator",
    }]);
});

test("@core start_project_coordinator uses and creates the files folder when no folder is listed", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-coordinator-files-"));
    try {
        const files = join(root, "files");
        const seen: unknown[] = [];
        const reply = await startProjectCoordinator(request, services({
            forProject: async (projectId) => ({ id: projectId, title: "Crow chart", folders: [], files }),
            createAgent: async (options) => {
                seen.push(options);
                return { id: "session-1", workspace: options.workspace };
            },
        }));
        expect(reply).toMatchObject({ type: "agent_ready", workspace: files });
        expect(seen).toEqual([{ workspace: files, agentName: "coordinator", title: "Crow chart", projectRole: "coordinator" }]);
        expect(statSync(files).isDirectory()).toBe(true);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core start_project_coordinator titles the next coordinator and adds the session", async () => {
    const added: unknown[] = [];
    const granted: unknown[] = [];
    const reply = await startProjectCoordinator(request, services({
        coordinatorCount: async () => 2,
        addSession: async (projectId, sessionId) => {
            added.push({ projectId, sessionId });
        },
        grantFolders: async (sessionId, folders) => {
            granted.push({ sessionId, folders });
        },
    }));
    expect(reply).toEqual({
        type: "agent_ready",
        agent_id: "session-1",
        workspace: "/work",
    });
    expect(added).toEqual([{ projectId: request.project_id, sessionId: "session-1" }]);
    expect(granted).toEqual([{ sessionId: "session-1", folders: ["/projects/crow"] }]);
});

test("@core start_project_coordinator grants no folders when none are listed", async () => {
    let granted = 0;
    await startProjectCoordinator(request, services({
        forProject: async (projectId) => ({ id: projectId, title: "Crow chart", folders: [], files: "/projects/crow/files" }),
        grantFolders: async () => {
            granted += 1;
        },
    }));
    expect(granted).toBe(0);
});

test("@core start_project_coordinator closes a session when the record write fails", async () => {
    const closed: string[] = [];
    const reply = await startProjectCoordinator(request, services({
        addSession: async () => {
            throw new Error("record is read-only");
        },
        closeAgent: async (sessionId) => {
            closed.push(sessionId);
        },
    }));
    expect(reply).toEqual({
        type: "agent_start_failed",
        operation: "create",
        reason: "The coordinator could not be started.",
    });
    expect(closed).toEqual(["session-1"]);
});

test("@core revokeFolderGrant removes only the removed folder's start_thread grant", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-folder-grant-"));
    try {
        const folder = join(root, "work");
        const other = join(root, "other");
        mkdirSync(folder);
        mkdirSync(other);
        const path = join(root, "session-1.jsonl");
        const store = await SessionStore.create(path, { sessionId: "session-1", cwd: root });
        await store.appendPermissionGrants([folder, other].map((target) => ({
            kind: "action" as const,
            when: { tool: "start_thread", verb: "write" as const, path: canonicalPermissionPath(target) },
            scope: "session" as const,
            lifetime: "session" as const,
        })));
        expect(store.permissionGrants()).toHaveLength(2);
        expect(await revokeFolderGrant(store, folder)).toBe(1);
        expect(store.permissionGrants().map((grant) => grant.when.path))
            .toEqual([canonicalPermissionPath(other)]);
        expect((await SessionStore.open(path)).permissionGrants()).toHaveLength(1);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core two coordinator starts in one project are peers", async () => {
    let count = 0;
    const titles: string[] = [];
    const added: unknown[] = [];
    const reply = await startProjectCoordinator(request, services({
        coordinatorCount: async () => count,
        createAgent: async (options) => {
            titles.push(options.title);
            count += 1;
            return { id: `session-${count}`, workspace: options.workspace };
        },
        addSession: async (projectId, sessionId) => {
            added.push({ projectId, sessionId });
        },
    }));
    const second = await startProjectCoordinator(request, services({
        coordinatorCount: async () => count,
        createAgent: async (options) => {
            titles.push(options.title);
            count += 1;
            return { id: `session-${count}`, workspace: options.workspace };
        },
        addSession: async (projectId, sessionId) => {
            added.push({ projectId, sessionId });
        },
    }));
    expect(reply).toMatchObject({ type: "agent_ready", agent_id: "session-1" });
    expect(second).toMatchObject({ type: "agent_ready", agent_id: "session-2" });
    expect(titles).toEqual(["Crow chart", "Crow chart 2"]);
    expect(added).toEqual([
        { projectId: request.project_id, sessionId: "session-1" },
        { projectId: request.project_id, sessionId: "session-2" },
    ]);
});
