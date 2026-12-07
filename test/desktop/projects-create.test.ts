import { expect, test } from "bun:test";

import { MAX_ASK_BYTES, MAX_TITLE_BYTES } from "../../extensions/projects/limits.ts";
import { rememberNewChatFolder } from "../../clients/ui/src/composer/newChatFolder.ts";
import type { HomeRoute, RouterState } from "../../clients/ui/src/pages/routes.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";
import { MAX_FOLDER_CHECKS } from "../../clients/ui/src/protocol/bridge.ts";
import {
    ASK_LIMIT_ERROR,
    coordinatorStartErrorMessage,
    CREATE_FAILED_ERROR,
    createProjectRunner,
    defaultProjectFolder,
    EMPTY_FOLDER_ERROR,
    EMPTY_TITLE_ERROR,
    fallbackProjectSessionRow,
    FOLDER_CHECK_ERROR,
    HOST_UNAVAILABLE_ERROR,
    INVALID_CREATE_REPLY_ERROR,
    latestHomeRoute,
    mapCreateProjectError,
    MISSING_FOLDER_ERROR,
    problemAfterFolderEdit,
    PROJECT_CAP_ERROR,
    projectFolderCandidates,
    TITLE_LIMIT_ERROR,
    utf8ByteLength,
    type ProjectCreateClient,
} from "../../clients/ui/src/projects/create.ts";

function sessionRow(workspace: string, updatedAt: number): SessionRow {
    return {
        id: `session-${updatedAt}`,
        name: "Session",
        workspace,
        status: "idle",
        live: true,
        chat: false,
        updatedAt,
    };
}

test("@core create project sequence calls create then starts coordinator and notifies", async () => {
    const calls: Array<{ readonly op: string; readonly payload: unknown }> = [];
    let changed = 0;
    const client: ProjectCreateClient = {
        existingFolders: async (folders) => folders,
        projects: async (name, payload) => {
            calls.push({ op: name, payload });
            return { ok: true, value: { id: "proj_01J00000000000000000000001" } };
        },
        startProjectCoordinator: async (projectId, workspace) => {
            calls.push({ op: "start", payload: { projectId, workspace } });
            return { ok: true, agentId: "coord-1", workspace };
        },
    };
    const runner = createProjectRunner({
        client,
        onProjectsChanged: () => { changed += 1; },
        now: () => 42_000,
    });

    const outcome = await runner.submit({ title: "  Chart the crow  ", ask: "Find the buttons", folder: "/tmp/crow" });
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
        workspace: "/tmp/crow",
    });
    expect(calls).toEqual([
        { op: "create", payload: { title: "Chart the crow", ask: "Find the buttons" } },
        { op: "start", payload: { projectId: "proj_01J00000000000000000000001", workspace: "/tmp/crow" } },
    ]);
    expect(changed).toBe(1);
});

test("@core create omits empty ask and maps create failures including 1000 cap", async () => {
    const payloads: unknown[] = [];
    let starts = 0;
    const capRunner = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async (_name, payload) => {
                payloads.push(payload);
                return { ok: false, reason: "project limit of 1000 reached" };
            },
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/crow" };
            },
        },
    });

    const capOutcome = await capRunner.submit({ title: "Crow", ask: "", folder: "/tmp/crow" });
    expect(payloads).toEqual([{ title: "Crow" }]);
    expect(capOutcome).toEqual({ ok: false, stage: "create", message: PROJECT_CAP_ERROR });
    expect(starts).toBe(0);
    expect(capRunner.createdProject()).toBeUndefined();

    const failRunner = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => ({ ok: false, reason: "The host is not running." }),
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/crow" };
            },
        },
    });
    expect(await failRunner.submit({ title: "Crow", ask: "Ask", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "create",
        message: "The host is not running.",
    });
    expect(starts).toBe(0);
});

test("@core start failure keeps project id, reloads projects, and retries start without calling create twice", async () => {
    let creates = 0;
    const starts: Array<{ readonly projectId: string; readonly workspace: string }> = [];
    let changed = 0;
    let shouldFail = true;
    const runner = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000002" } };
            },
            startProjectCoordinator: async (projectId, workspace) => {
                starts.push({ projectId, workspace });
                if (shouldFail) {
                    return { ok: false, reason: "Session workspace is unavailable: /tmp/bad" };
                }
                return { ok: true, agentId: "coord-2", workspace };
            },
        },
        onProjectsChanged: () => { changed += 1; },
        now: () => 50_000,
    });

    const first = await runner.submit({ title: "Rookery", ask: "Watch", folder: "/tmp/bad" });
    expect(first).toEqual({
        ok: false,
        stage: "start",
        message: "The project was created, but its coordinator did not start: Session workspace is unavailable: /tmp/bad.",
        created: { id: "proj_01J00000000000000000000002", title: "Rookery" },
    });
    expect(creates).toBe(1);
    expect(changed).toBe(1);
    expect(runner.createdProject()).toEqual({ id: "proj_01J00000000000000000000002", title: "Rookery" });

    shouldFail = false;
    const retry = await runner.submit({ title: "Rookery", ask: "Watch", folder: "/tmp/good" });
    expect(creates).toBe(1);
    expect(starts).toEqual([
        { projectId: "proj_01J00000000000000000000002", workspace: "/tmp/bad" },
        { projectId: "proj_01J00000000000000000000002", workspace: "/tmp/good" },
    ]);
    expect(changed).toBe(2);
    expect(retry).toEqual({
        ok: true,
        project: {
            id: "proj_01J00000000000000000000002",
            title: "Rookery",
            created_at: 50_000,
            updated_at: 50_000,
            session_count: 1,
            coordinator_count: 1,
            sessions: [{ id: "coord-2", role: "coordinator" }],
        },
        agentId: "coord-2",
        workspace: "/tmp/good",
    });
    expect(coordinatorStartErrorMessage("The coordinator could not be started.")).toBe(
        "The project was created, but its coordinator did not start: The coordinator could not be started.",
    );
});

test("@core double submit while in flight runs create once", async () => {
    let creates = 0;
    let releaseCreate: (() => void) | undefined;
    const runner = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => {
                creates += 1;
                await new Promise<void>((resolve) => { releaseCreate = resolve; });
                return { ok: true, value: { id: "proj_01J00000000000000000000003" } };
            },
            startProjectCoordinator: async () => ({ ok: true, agentId: "coord-3", workspace: "/tmp/crow" }),
        },
    });

    const first = runner.submit({ title: "Crow", ask: "", folder: "/tmp/crow" });
    while (creates === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runner.isBusy()).toBe(true);
    const second = await runner.submit({ title: "Crow", ask: "", folder: "/tmp/crow" });
    expect(second).toEqual({ ok: false, stage: "busy", message: "" });
    releaseCreate?.();
    const firstOutcome = await first;
    expect(firstOutcome.ok).toBe(true);
    expect(creates).toBe(1);
    expect(runner.isBusy()).toBe(false);
});

test("@core limits check empty title, byte-length title and ask, and unusable folder", async () => {
    let creates = 0;
    const existing = new Set(["/tmp/exists"]);
    const client = {
        existingFolders: async (folders: string[]) => folders.filter((folder) => existing.has(folder)),
        projects: async () => {
            creates += 1;
            return { ok: true as const, value: { id: "proj_01J00000000000000000000004" } };
        },
        startProjectCoordinator: async (_id: string, workspace: string) => ({ ok: true as const, agentId: "coord-4", workspace }),
    };
    const runner = createProjectRunner({ client });

    expect(await runner.submit({ title: "   \n\t ", ask: "", folder: "/tmp/exists" })).toEqual({
        ok: false,
        stage: "validate",
        message: EMPTY_TITLE_ERROR,
    });

    // Multi-byte UTF-8: 67 crows (4 bytes each) = 268 bytes > 200, while 50 crows = 200 bytes.
    const exactTitle = "🦜".repeat(50);
    expect(utf8ByteLength(exactTitle)).toBe(MAX_TITLE_BYTES);
    const overTitle = `${exactTitle}a`;
    expect(await runner.submit({ title: overTitle, ask: "", folder: "/tmp/exists" })).toEqual({
        ok: false,
        stage: "validate",
        message: TITLE_LIMIT_ERROR,
    });

    // "é" is 2 bytes: 1024 of them are at the byte limit, 1025 are over it while still under 2048 characters.
    const exactAsk = "x".repeat(MAX_ASK_BYTES);
    const overAsk = "é".repeat(MAX_ASK_BYTES / 2 + 1);
    expect(await runner.submit({ title: "Crow", ask: overAsk, folder: "/tmp/exists" })).toEqual({
        ok: false,
        stage: "validate",
        message: ASK_LIMIT_ERROR,
    });

    expect(await runner.submit({ title: "Crow", ask: "", folder: "" })).toEqual({
        ok: false,
        stage: "validate",
        message: EMPTY_FOLDER_ERROR,
    });

    expect(await runner.submit({ title: "Crow", ask: "", folder: "/tmp/missing" })).toEqual({
        ok: false,
        stage: "validate",
        message: MISSING_FOLDER_ERROR,
    });

    expect(creates).toBe(0);
    const byteLimitAsk = "é".repeat(MAX_ASK_BYTES / 2);
    expect(utf8ByteLength(byteLimitAsk)).toBe(MAX_ASK_BYTES);
    const accepted = await runner.submit({ title: "Crow", ask: byteLimitAsk, folder: "/tmp/exists" });
    expect(accepted.ok).toBe(true);
    expect(creates).toBe(1);
    // A runner keeps the project it created, so the last check uses a fresh runner to create one more.
    const ok = await createProjectRunner({ client }).submit({ title: exactTitle, ask: exactAsk, folder: "/tmp/exists" });
    expect(ok.ok).toBe(true);
    expect(creates).toBe(2);
});

test("@core defaultProjectFolder prefers remembered New Chat folder, then newest existing choice, then empty", () => {
    const homeWithFolder: HomeRoute = { kind: "home", folder: "/tmp/from-workspace" };
    const plainHome: HomeRoute = { kind: "home" };
    const router: RouterState = {
        history: [plainHome, { kind: "session", agentId: "s-1", title: "Session" }],
        cursor: 1,
    };
    expect(latestHomeRoute(router)).toBe(plainHome);

    const rows = [
        sessionRow("/tmp/older", 10),
        sessionRow("/tmp/gone", 30),
        sessionRow("/tmp/newer", 20),
    ];
    const existing = new Set(["/tmp/older", "/tmp/newer"]);

    expect(defaultProjectFolder({
        draftRoute: homeWithFolder,
        startFolder: homeWithFolder.folder,
        rows,
        existing,
    })).toBe("/tmp/from-workspace");

    rememberNewChatFolder(plainHome, "/tmp/picked-in-chat");
    expect(defaultProjectFolder({
        draftRoute: plainHome,
        startFolder: plainHome.folder,
        rows,
        existing,
    })).toBe("/tmp/picked-in-chat");

    rememberNewChatFolder(plainHome, undefined);
    expect(defaultProjectFolder({
        draftRoute: plainHome,
        startFolder: plainHome.folder,
        rows,
        existing,
    })).toBe("/tmp/newer");

    expect(defaultProjectFolder({
        draftRoute: undefined,
        startFolder: undefined,
        rows: [sessionRow("/tmp/gone", 30)],
        existing,
    })).toBe("");
});

test("@core mapCreateProjectError maps empty, title and ask messages and keeps the host message", () => {
    expect(mapCreateProjectError("")).toBe(CREATE_FAILED_ERROR);
    expect(mapCreateProjectError("title must be 1 to 200 bytes")).toBe(TITLE_LIMIT_ERROR);
    expect(mapCreateProjectError("ask exceeds the 2048-byte limit")).toBe(ASK_LIMIT_ERROR);
    expect(mapCreateProjectError("The host is not running.")).toBe("The host is not running.");
});

test("@core folder check failure gets its own message and sends no create request", async () => {
    let creates = 0;
    const runner = createProjectRunner({
        client: {
            existingFolders: async () => {
                throw new Error("The folder check failed.");
            },
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000010" } };
            },
            startProjectCoordinator: async (_id, workspace) => ({ ok: true, agentId: "coord-10", workspace }),
        },
    });

    expect(await runner.submit({ title: "Crow", ask: "", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "folder",
        message: FOLDER_CHECK_ERROR,
    });
    expect(creates).toBe(0);
});

test("@core invalid reply, rejected requests, and no client map to their messages", async () => {
    let starts = 0;
    const invalid = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => ({ ok: true, value: {} }),
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/crow" };
            },
        },
    });
    expect(await invalid.submit({ title: "Crow", ask: "", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "create",
        message: INVALID_CREATE_REPLY_ERROR,
    });
    expect(starts).toBe(0);

    const rejectedCreate = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => {
                throw new Error("The host connection closed.");
            },
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: true, agentId: "coord-1", workspace: "/tmp/crow" };
            },
        },
    });
    expect(await rejectedCreate.submit({ title: "Crow", ask: "", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "create",
        message: "The host connection closed.",
    });
    expect(starts).toBe(0);

    const noClient = createProjectRunner({ client: undefined });
    expect(await noClient.submit({ title: "Crow", ask: "", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "create",
        message: HOST_UNAVAILABLE_ERROR,
    });

    const rejectedStart = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => ({ ok: true, value: { id: "proj_01J00000000000000000000012" } }),
            startProjectCoordinator: async () => {
                throw new Error("The host connection closed.");
            },
        },
    });
    expect(await rejectedStart.submit({ title: "Crow", ask: "", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "start",
        message: "The project was created, but its coordinator did not start: The host connection closed.",
        created: { id: "proj_01J00000000000000000000012", title: "Crow" },
    });
    expect(rejectedStart.isBusy()).toBe(false);
    expect(rejectedStart.createdProject()).toEqual({ id: "proj_01J00000000000000000000012", title: "Crow" });
});

test("@core project folder candidates keep the current folder, the remembered one, then newest choices once", () => {
    const rows = [
        sessionRow("/tmp/current", 30),
        sessionRow("/tmp/remembered", 20),
        sessionRow("/tmp/third", 10),
    ];
    expect(projectFolderCandidates("/tmp/current", "/tmp/remembered", rows)).toEqual([
        "/tmp/current",
        "/tmp/remembered",
        "/tmp/third",
    ]);
    expect(projectFolderCandidates("", undefined, rows)).toEqual(["/tmp/current", "/tmp/remembered", "/tmp/third"]);

    const many = Array.from({ length: MAX_FOLDER_CHECKS + 10 }, (_, index) =>
        sessionRow(`/tmp/folder-${index}`, MAX_FOLDER_CHECKS + 10 - index));
    const capped = projectFolderCandidates("/tmp/current", "/tmp/remembered", many);
    expect(capped).toHaveLength(MAX_FOLDER_CHECKS);
    expect(capped.slice(0, 2)).toEqual(["/tmp/current", "/tmp/remembered"]);
    expect(new Set(capped).size).toBe(MAX_FOLDER_CHECKS);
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

test("@core retry with an empty folder keeps the created project and does not start again", async () => {
    let starts = 0;
    const runner = createProjectRunner({
        client: {
            existingFolders: async (folders) => folders,
            projects: async () => ({ ok: true, value: { id: "proj_01J00000000000000000000014" } }),
            startProjectCoordinator: async () => {
                starts += 1;
                return { ok: false, reason: "Session workspace is unavailable: /tmp/bad" };
            },
        },
    });

    expect((await runner.submit({ title: "Crow", ask: "", folder: "/tmp/bad" })).ok).toBe(false);
    expect(starts).toBe(1);
    expect(await runner.submit({ title: "Crow", ask: "", folder: "  " })).toEqual({
        ok: false,
        stage: "validate",
        message: EMPTY_FOLDER_ERROR,
        created: { id: "proj_01J00000000000000000000014", title: "Crow" },
    });
    expect(starts).toBe(1);
});


test("@core editing the folder clears a problem only before the project exists", () => {
    expect(problemAfterFolderEdit(undefined, "Enter a project title.")).toBeUndefined();
    const created = { id: "proj_01J00000000000000000000031", title: "Crow" };
    const notice = "The project was created, but its coordinator did not start: no host.";
    expect(problemAfterFolderEdit(created, notice)).toBe(notice);
    expect(problemAfterFolderEdit(created, undefined)).toBeUndefined();
});

test("@core a folder check that never answers fails at its deadline and frees the runner", async () => {
    let creates = 0;
    const runner = createProjectRunner({
        client: {
            existingFolders: () => new Promise<string[]>(() => {}),
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: "proj_01J00000000000000000000004" } };
            },
            startProjectCoordinator: async (_projectId, workspace) => ({ ok: true, agentId: "coord-4", workspace }),
        },
        folderCheckTimeoutMs: 20,
    });

    expect(await runner.submit({ title: "Crow", ask: "", folder: "/tmp/crow" })).toEqual({
        ok: false,
        stage: "folder",
        message: FOLDER_CHECK_ERROR,
    });
    expect(runner.isBusy()).toBe(false);
    expect(creates).toBe(0);
});

test("@core a folder check that never answers on retry keeps the created project and its id", async () => {
    const projectId = "proj_01J00000000000000000000005";
    let creates = 0;
    const starts: string[] = [];
    let stall = false;
    let startWorks = false;
    const runner = createProjectRunner({
        client: {
            existingFolders: (folders) => stall ? new Promise<string[]>(() => {}) : Promise.resolve(folders),
            projects: async () => {
                creates += 1;
                return { ok: true, value: { id: projectId } };
            },
            startProjectCoordinator: async (id, workspace) => {
                starts.push(id);
                return startWorks
                    ? { ok: true, agentId: "coord-5", workspace }
                    : { ok: false, reason: "The coordinator could not be started." };
            },
        },
        folderCheckTimeoutMs: 20,
    });
    const fields = { title: "Crow", ask: "", folder: "/tmp/crow" };

    expect((await runner.submit(fields)).ok).toBe(false);
    stall = true;
    expect(await runner.submit(fields)).toEqual({
        ok: false,
        stage: "folder",
        message: FOLDER_CHECK_ERROR,
        created: { id: projectId, title: "Crow" },
    });
    expect(runner.isBusy()).toBe(false);

    stall = false;
    startWorks = true;
    expect((await runner.submit(fields)).ok).toBe(true);
    expect(starts).toEqual([projectId, projectId]);
    expect(creates).toBe(1);
});
