import { expect, test } from "bun:test";

import { MAX_ASK_BYTES, MAX_FOLDERS, MAX_TITLE_BYTES } from "../../extensions/projects/limits.ts";
import {
    ASK_LIMIT_ERROR,
    coordinatorStartErrorMessage,
    CREATE_FAILED_ERROR,
    createProjectRunner,
    EMPTY_TITLE_ERROR,
    fallbackProjectSessionRow,
    FOLDER_CHECK_ERROR,
    FOLDER_LIMIT_ERROR,
    HOST_UNAVAILABLE_ERROR,
    INVALID_CREATE_REPLY_ERROR,
    INVALID_FOLDER_ERROR,
    mapCreateProjectError,
    MISSING_FOLDER_ERROR,
    PROJECT_CAP_ERROR,
    TITLE_LIMIT_ERROR,
    utf8ByteLength,
    validateProjectFields,
    type ProjectCreateClient,
} from "../../clients/ui/src/projects/create.ts";

function fakeClient(overrides: Partial<ProjectCreateClient> = {}): ProjectCreateClient {
    return {
        existingFolders: async (folders) => folders,
        projects: async () => ({ ok: true, value: { id: "proj_01J00000000000000000000001" } }),
        startProjectCoordinator: async () => ({ ok: true, agentId: "coord-1", workspace: "/tmp/project-storage" }),
        ...overrides,
    };
}

test("@core create project sequence stores folders, starts the coordinator and notifies", async () => {
    const calls: Array<{ readonly op: string; readonly payload: unknown }> = [];
    let changed = 0;
    const runner = createProjectRunner({
        client: fakeClient({
            projects: async (name, payload) => {
                calls.push({ op: name, payload });
                return { ok: true, value: { id: "proj_01J00000000000000000000001" } };
            },
            startProjectCoordinator: async (projectId) => {
                calls.push({ op: "start", payload: { projectId } });
                return { ok: true, agentId: "coord-1", workspace: "/tmp/storage" };
            },
        }),
        onProjectsChanged: () => { changed += 1; },
        now: () => 42_000,
    });

    const outcome = await runner.submit({
        title: "  Chart the crow  ",
        ask: "Find the buttons",
        folders: ["/tmp/crow", "/tmp/crow/", "/tmp/docs"],
    });
    expect(outcome).toEqual({
        ok: true,
        project: {
            id: "proj_01J00000000000000000000001",
            title: "Chart the crow",
            created_at: 42_000,
            updated_at: 42_000,
            session_count: 1,
            coordinator_count: 1,
            sessions: [{ id: "coord-1", role: "coordinator" }],
        },
        agentId: "coord-1",
        workspace: "/tmp/storage",
    });
    expect(calls).toEqual([
        { op: "create", payload: { title: "Chart the crow", ask: "Find the buttons", folders: ["/tmp/crow", "/tmp/docs"] } },
        { op: "start", payload: { projectId: "proj_01J00000000000000000000001" } },
    ]);
    expect(changed).toBe(1);
});

test("@core create with only a name sends no ask and no folders", async () => {
    const payloads: unknown[] = [];
    const runner = createProjectRunner({
        client: fakeClient({
            projects: async (_name, payload) => {
                payloads.push(payload);
                return { ok: true, value: { id: "proj_01J00000000000000000000002" } };
            },
        }),
    });
    const outcome = await runner.submit({ title: "Crow", ask: "", folders: [] });
    expect(payloads).toEqual([{ title: "Crow" }]);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.project.title).toBe("Crow");
});

test("@core create omits empty ask and maps create failures including the project cap", async () => {
    const payloads: unknown[] = [];
    let starts = 0;
    const capRunner = createProjectRunner({
        client: fakeClient({
            projects: async (_name, payload) => {
                payloads.push(payload);
                return { ok: false, reason: "project limit of 1000 reached" };
            },
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/storage" };
            },
        }),
    });

    expect(await capRunner.submit({ title: "Crow", ask: "", folders: ["/tmp/crow"] })).toEqual({
        ok: false,
        stage: "create",
        message: PROJECT_CAP_ERROR,
    });
    expect(payloads).toEqual([{ title: "Crow", folders: ["/tmp/crow"] }]);
    expect(starts).toBe(0);
    expect(capRunner.createdProject()).toBeUndefined();

    const failRunner = createProjectRunner({
        client: fakeClient({
            projects: async () => ({ ok: false, reason: "The host is not running." }),
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/storage" };
            },
        }),
    });
    expect(await failRunner.submit({ title: "Crow", ask: "Ask", folders: [] })).toEqual({
        ok: false,
        stage: "create",
        message: "The host is not running.",
    });
    expect(starts).toBe(0);
});

test("@core start failure keeps project id, reloads projects, and retries start without creating twice", async () => {
    let creates = 0;
    const starts: string[] = [];
    let changed = 0;
    let shouldFail = true;
    const runner = createProjectRunner({
        client: fakeClient({
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000003" } };
            },
            startProjectCoordinator: async (projectId) => {
                starts.push(projectId);
                if (shouldFail) return { ok: false, reason: "Session workspace is unavailable: /tmp/bad" };
                return { ok: true, agentId: "coord-2", workspace: "/tmp/storage" };
            },
        }),
        onProjectsChanged: () => { changed += 1; },
        now: () => 50_000,
    });

    const first = await runner.submit({ title: "Rookery", ask: "Watch", folders: ["/tmp/bad"] });
    expect(first).toEqual({
        ok: false,
        stage: "start",
        message: "The project was created, but its coordinator did not start: Session workspace is unavailable: /tmp/bad.",
        created: { id: "proj_01J00000000000000000000003", title: "Rookery" },
    });
    expect(creates).toBe(1);
    expect(changed).toBe(1);
    expect(runner.createdProject()).toEqual({ id: "proj_01J00000000000000000000003", title: "Rookery" });

    shouldFail = false;
    const retry = await runner.submit({ title: "Ignored", ask: "", folders: ["/tmp/ignored"] });
    expect(creates).toBe(1);
    expect(starts).toEqual(["proj_01J00000000000000000000003", "proj_01J00000000000000000000003"]);
    expect(changed).toBe(2);
    expect(retry).toEqual({
        ok: true,
        project: {
            id: "proj_01J00000000000000000000003",
            title: "Rookery",
            created_at: 50_000,
            updated_at: 50_000,
            session_count: 1,
            coordinator_count: 1,
            sessions: [{ id: "coord-2", role: "coordinator" }],
        },
        agentId: "coord-2",
        workspace: "/tmp/storage",
    });
    expect(coordinatorStartErrorMessage("The coordinator could not be started.")).toBe(
        "The project was created, but its coordinator did not start: The coordinator could not be started.",
    );
});

test("@core double submit while in flight runs create once", async () => {
    let creates = 0;
    let releaseCreate: (() => void) | undefined;
    const runner = createProjectRunner({
        client: fakeClient({
            projects: async () => {
                creates += 1;
                await new Promise<void>((resolve) => { releaseCreate = resolve; });
                return { ok: true, value: { id: "proj_01J00000000000000000000004" } };
            },
        }),
    });

    const first = runner.submit({ title: "Crow", ask: "", folders: [] });
    while (creates === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runner.isBusy()).toBe(true);
    const second = await runner.submit({ title: "Crow", ask: "", folders: [] });
    expect(second).toEqual({ ok: false, stage: "busy", message: "" });
    releaseCreate?.();
    expect((await first).ok).toBe(true);
    expect(creates).toBe(1);
    expect(runner.isBusy()).toBe(false);
});

test("@core limits check empty title, byte lengths and the folder list", () => {
    expect(validateProjectFields({ title: "   \n\t ", ask: "", folders: [] })).toEqual({
        ok: false,
        message: EMPTY_TITLE_ERROR,
    });

    // Multi-byte UTF-8: 50 crows (4 bytes each) are exactly 200 bytes.
    const exactTitle = "🦜".repeat(50);
    expect(utf8ByteLength(exactTitle)).toBe(MAX_TITLE_BYTES);
    expect(validateProjectFields({ title: `${exactTitle}a`, ask: "", folders: [] })).toEqual({
        ok: false,
        message: TITLE_LIMIT_ERROR,
    });

    // "é" is 2 bytes: 1024 of them are at the byte limit.
    const overAsk = "é".repeat(MAX_ASK_BYTES / 2 + 1);
    expect(validateProjectFields({ title: "Crow", ask: overAsk, folders: [] })).toEqual({
        ok: false,
        message: ASK_LIMIT_ERROR,
    });

    expect(validateProjectFields({ title: "Crow", ask: "", folders: ["relative"] })).toEqual({
        ok: false,
        message: INVALID_FOLDER_ERROR,
    });
    expect(validateProjectFields({
        title: "Crow",
        ask: "",
        folders: Array.from({ length: MAX_FOLDERS + 1 }, (_, index) => `/tmp/${index}`),
    })).toEqual({ ok: false, message: FOLDER_LIMIT_ERROR });

    expect(validateProjectFields({ title: " Crow ", ask: "", folders: ["/tmp/crow", "/tmp/crow/", ""] })).toEqual({
        ok: true,
        title: "Crow",
        ask: "",
        folders: ["/tmp/crow"],
    });
});

test("@core folder fields accept Windows drive and UNC paths", () => {
    for (const folder of ["C:\\work", "c:/work", "\\\\server\\share"]) {
        expect(validateProjectFields({ title: "Crow", ask: "", folders: [folder] })).toEqual({
            ok: true,
            title: "Crow",
            ask: "",
            folders: [folder],
        });
    }
    expect(validateProjectFields({ title: "Crow", ask: "", folders: ["work\\sub"] })).toEqual({
        ok: false,
        message: INVALID_FOLDER_ERROR,
    });
});

test("@core a missing folder refuses before create", async () => {
    let creates = 0;
    const runner = createProjectRunner({
        client: fakeClient({
            existingFolders: async () => [],
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000005" } };
            },
        }),
    });
    expect(await runner.submit({ title: "Crow", ask: "", folders: ["/tmp/missing"] })).toEqual({
        ok: false,
        stage: "validate",
        message: MISSING_FOLDER_ERROR,
    });
    expect(creates).toBe(0);
});

test("@core mapCreateProjectError maps empty, title, ask and folder messages and keeps the host message", () => {
    expect(mapCreateProjectError("")).toBe(CREATE_FAILED_ERROR);
    expect(mapCreateProjectError("title must be 1 to 200 bytes")).toBe(TITLE_LIMIT_ERROR);
    expect(mapCreateProjectError("ask exceeds the 2048-byte limit")).toBe(ASK_LIMIT_ERROR);
    expect(mapCreateProjectError("folder must be an absolute path")).toBe(INVALID_FOLDER_ERROR);
    expect(mapCreateProjectError("a project holds at most 32 folders")).toBe(FOLDER_LIMIT_ERROR);
    expect(mapCreateProjectError("The host is not running.")).toBe("The host is not running.");
});

test("@core folder check failure gets its own message and sends no create request", async () => {
    let creates = 0;
    const runner = createProjectRunner({
        client: fakeClient({
            existingFolders: async () => {
                throw new Error("The folder check failed.");
            },
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000010" } };
            },
        }),
    });

    expect(await runner.submit({ title: "Crow", ask: "", folders: ["/tmp/crow"] })).toEqual({
        ok: false,
        stage: "folder",
        message: FOLDER_CHECK_ERROR,
    });
    expect(creates).toBe(0);
});

test("@core invalid reply, rejected requests, and no client map to their messages", async () => {
    let starts = 0;
    const invalid = createProjectRunner({
        client: fakeClient({
            projects: async () => ({ ok: true, value: {} }),
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/storage" };
            },
        }),
    });
    expect(await invalid.submit({ title: "Crow", ask: "", folders: [] })).toEqual({
        ok: false,
        stage: "create",
        message: INVALID_CREATE_REPLY_ERROR,
    });
    expect(starts).toBe(0);

    const rejectedCreate = createProjectRunner({
        client: fakeClient({
            projects: async () => {
                throw new Error("The host connection closed.");
            },
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/storage" };
            },
        }),
    });
    expect(await rejectedCreate.submit({ title: "Crow", ask: "", folders: [] })).toEqual({
        ok: false,
        stage: "create",
        message: "The host connection closed.",
    });
    expect(starts).toBe(0);

    const noClient = createProjectRunner({ client: undefined });
    expect(await noClient.submit({ title: "Crow", ask: "", folders: [] })).toEqual({
        ok: false,
        stage: "create",
        message: HOST_UNAVAILABLE_ERROR,
    });

    const rejectedStart = createProjectRunner({
        client: fakeClient({
            projects: async () => ({ ok: true, value: { id: "proj_01J00000000000000000000012" } }),
            startProjectCoordinator: async () => {
                throw new Error("The host connection closed.");
            },
        }),
    });
    expect(await rejectedStart.submit({ title: "Crow", ask: "", folders: [] })).toEqual({
        ok: false,
        stage: "start",
        message: "The project was created, but its coordinator did not start: The host connection closed.",
        created: { id: "proj_01J00000000000000000000012", title: "Crow" },
    });
    expect(rejectedStart.isBusy()).toBe(false);
    expect(rejectedStart.createdProject()).toEqual({ id: "proj_01J00000000000000000000012", title: "Crow" });
});

test("@core fallback project session row names the coordinator after the project", () => {
    expect(fallbackProjectSessionRow("Crow chart", "coord-1", "/tmp/crow")).toEqual({
        id: "coord-1",
        name: "Crow chart",
        workspace: "/tmp/crow",
        status: "idle",
        live: true,
        chat: false,
    });
});

test("@core a folder check that never answers fails at its deadline and frees the runner", async () => {
    let creates = 0;
    const runner = createProjectRunner({
        client: fakeClient({
            existingFolders: () => new Promise<string[]>(() => {}),
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000006" } };
            },
        }),
        folderCheckTimeoutMs: 20,
    });

    expect(await runner.submit({ title: "Crow", ask: "", folders: ["/tmp/crow"] })).toEqual({
        ok: false,
        stage: "folder",
        message: FOLDER_CHECK_ERROR,
    });
    expect(runner.isBusy()).toBe(false);
    expect(creates).toBe(0);
});

test("@core a retry after start failure ignores folder fields and only starts", async () => {
    const projectId = "proj_01J00000000000000000000007";
    let creates = 0;
    const starts: string[] = [];
    let startWorks = false;
    const runner = createProjectRunner({
        client: fakeClient({
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: projectId } };
            },
            startProjectCoordinator: async (id) => {
                starts.push(id);
                return startWorks
                    ? { ok: true, agentId: "coord-7", workspace: "/tmp/storage" }
                    : { ok: false, reason: "The coordinator could not be started." };
            },
        }),
    });
    expect((await runner.submit({ title: "Crow", ask: "", folders: ["/tmp/crow"] })).ok).toBe(false);

    startWorks = true;
    expect(await runner.submit({ title: "Ignored", ask: "", folders: [] })).toEqual({
        ok: true,
        project: {
            id: projectId,
            title: "Crow",
            created_at: expect.any(Number),
            updated_at: expect.any(Number),
            session_count: 1,
            coordinator_count: 1,
            sessions: [{ id: "coord-7", role: "coordinator" }],
        },
        agentId: "coord-7",
        workspace: "/tmp/storage",
    });
    expect(starts).toEqual([projectId, projectId]);
    expect(creates).toBe(1);
});
