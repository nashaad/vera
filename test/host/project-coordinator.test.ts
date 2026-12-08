import { expect, test } from "bun:test";

import {
    startProjectCoordinator,
    type ProjectCoordinatorServices,
} from "../../src/host/project-coordinator.ts";

function services(overrides: Partial<ProjectCoordinatorServices> = {}): ProjectCoordinatorServices {
    return {
        forProject: async (projectId) => ({
            id: projectId,
            title: "Crow chart",
            folder: "/projects/crow",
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
    workspace: "/work/crow",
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

test("@core start_project_coordinator keeps the workspace error and sends the workspace", async () => {
    const seen: unknown[] = [];
    const failed = await startProjectCoordinator(request, services({
        createAgent: async (options) => {
            seen.push(options);
            throw new Error("Session workspace is unavailable: /work/crow");
        },
    }));
    expect(failed).toEqual({
        type: "agent_start_failed",
        operation: "create",
        reason: "Session workspace is unavailable: /work/crow",
    });
    expect(seen).toEqual([{
        workspace: "/work/crow",
        agentName: "coordinator",
        title: "Crow chart",
    }]);
});

test("@core start_project_coordinator titles the next coordinator and adds the session", async () => {
    const added: unknown[] = [];
    const reply = await startProjectCoordinator(request, services({
        coordinatorCount: async () => 2,
        addSession: async (projectId, sessionId) => {
            added.push({ projectId, sessionId });
        },
    }));
    expect(reply).toEqual({
        type: "agent_ready",
        agent_id: "session-1",
        workspace: "/work",
    });
    expect(added).toEqual([{ projectId: request.project_id, sessionId: "session-1" }]);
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
