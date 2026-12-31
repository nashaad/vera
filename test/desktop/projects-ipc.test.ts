import { expect, mock, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    parseCoordinatorSessions, parseOwnedSessions,
    parseProjectCreate,
    parseProjectDescription,
    parseProjectDescriptionWrite,
    parseProjectFiles,
    parseProjectFolders,
    parseProjectList,
    parseProjectRecord,
    parseProjectRoots,
    parseProjectUpdate,
    type ProjectFilesPage,
    type ProjectSummary,
} from "../../clients/ui/src/protocol/projects.ts";
import { ELECTRON_EXPORTS } from "../support/electron-exports.ts";

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const listeners = new Map<string, (...args: unknown[]) => unknown>();
mock.module("electron", () => ({
    ...ELECTRON_EXPORTS,
    ipcMain: {
        handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
            handlers.set(channel, handler);
        },
        on: (channel: string, listener: (...args: unknown[]) => unknown) => {
            listeners.set(channel, listener);
        },
    },
}));
const realExtensionClient = await import("../../src/host/extension-request-client.ts");
const realRequestExtension = realExtensionClient.requestExtensionThroughHost;
let extensionOverride: ((...args: unknown[]) => Promise<unknown>) | undefined;
mock.module("../../src/host/extension-request-client.ts", () => ({
    ...realExtensionClient,
    requestExtensionThroughHost: (...args: unknown[]) => extensionOverride
        ? extensionOverride(...args)
        : (realRequestExtension as (...rest: unknown[]) => Promise<unknown>)(...args),
}));
const { CHANNELS } = await import("../../clients/desktop/src/channels.ts");
const {
    isProjectRequest,
    isStartProjectCoordinatorRequest,
    registerProjectHandlers,
    requestCoordinatorThroughSocket,
    startProjectCoordinatorThroughIpc,
} = await import("../../clients/desktop/src/projects-ipc.ts");

interface HostSocketHarness {
    readonly socketPath: string;
    readonly requests: Record<string, unknown>[];
    waitForClose(timeoutMs?: number): Promise<void>;
    close(): Promise<void>;
}

async function hostSocket(respond: (request: Record<string, unknown>, socket: Socket) => unknown): Promise<HostSocketHarness> {
    const directory = await mkdtemp(join(tmpdir(), "vera-projects-ipc-"));
    const socketPath = join(directory, "host.sock");
    const requests: Record<string, unknown>[] = [];
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
        sockets.add(socket);
        socket.on("error", () => {});
        socket.on("close", () => sockets.delete(socket));
        let buffer = "";
        socket.on("data", (chunk) => {
            buffer += chunk.toString("utf8");
            let newline = buffer.indexOf("\n");
            while (newline >= 0) {
                const line = buffer.slice(0, newline);
                buffer = buffer.slice(newline + 1);
                newline = buffer.indexOf("\n");
                if (line.length === 0) continue;
                const request = JSON.parse(line) as Record<string, unknown>;
                requests.push(request);
                const reply = respond(request, socket);
                if (reply !== undefined) socket.write(`${JSON.stringify(reply)}\n`);
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    return {
        socketPath,
        requests,
        waitForClose: async (timeoutMs = 2_000) => {
            const start = Date.now();
            while (sockets.size > 0) {
                if (Date.now() - start > timeoutMs) throw new Error("The host socket did not close.");
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
        },
        close: async () => {
            for (const socket of sockets) socket.destroy();
            await new Promise<void>((resolve) => server.close(() => resolve()));
            await rm(directory, { recursive: true, force: true });
        },
    };
}

test("@core project delete admits exactly a project id", () => {
    expect(isProjectRequest("delete", { id: "proj_01" })).toBe(true);
    expect(isProjectRequest("delete", {})).toBe(false);
    expect(isProjectRequest("delete", { id: "../projects" })).toBe(false);
    expect(isProjectRequest("delete", { id: "proj_01", sessions: true })).toBe(false);
    expect(isProjectRequest("delete", { id: 7 })).toBe(false);
});

test("@core project requests accept list, get, create, update, delete, add-folder, remove-folder, owned-sessions, descriptions, list-files, read, resolve and a small plain body", () => {
    expect(isProjectRequest("owned-sessions", { session_ids: ["a"], within: 200 })).toBe(true);
    expect(isProjectRequest("get-description", { project_id: "project-1" })).toBe(true);
    expect(isProjectRequest("set-description", { project_id: "project-1", text: "x".repeat(65 * 1024), base_version: "v" })).toBe(true);
    expect(isProjectRequest("set-description", { project_id: "project-1", text: "x".repeat(513 * 1024), base_version: "v" })).toBe(false);
    expect(isProjectRequest("update", { id: "project-1", title: "Crow chart" })).toBe(true);
    expect(isProjectRequest("owned-sessions", [])).toBe(false);
    expect(isProjectRequest("list", { limit: 50, sessions: true })).toBe(true);
    expect(isProjectRequest("get", { id: "project-1" })).toBe(true);
    expect(isProjectRequest("delete", { id: "project-1" })).toBe(true);
    expect(isProjectRequest("create", { title: "Crow chart", ask: "Plot the route", folders: ["/tmp/crow"] })).toBe(true);
    expect(isProjectRequest("add-folder", { project_id: "project-1", folder: "/tmp/crow" })).toBe(true);
    expect(isProjectRequest("remove-folder", { project_id: "project-1", folder: "/tmp/crow" })).toBe(true);
    expect(isProjectRequest("list-files", { project_id: "project-1", limit: 50 })).toBe(true);
    expect(isProjectRequest("list-files", {
        project_id: "project-1",
        folder: "/tmp/crow/web",
        cursor: { modified_at: 7, name: "plan.md" },
    })).toBe(true);
    expect(isProjectRequest("list-roots", { project_id: "project-1" })).toBe(true);
    expect(isProjectRequest("mark-thread-read", { project_id: "p", session_id: "t" })).toBe(true);
    expect(isProjectRequest("set-thread-resolved", { project_id: "p", session_id: "t", resolved: true })).toBe(true);
    expect(isProjectRequest("report-thread", { project_id: "p", session_id: "t" })).toBe(false);
    expect(isProjectRequest("list", [])).toBe(false);
    expect(isProjectRequest("list", { query: "x".repeat(70 * 1024) })).toBe(false);
});

test("@core project update requests through the desktop IPC carry only id and title", () => {
    expect(isProjectRequest("update", { id: "project-1", title: "Crow chart" })).toBe(true);
    expect(isProjectRequest("update", { id: "project-1" })).toBe(false);
    expect(isProjectRequest("update", { title: "Crow chart" })).toBe(false);
    expect(isProjectRequest("update", { id: "project-1", title: "Crow chart", ask: "Plot the route" })).toBe(false);
    expect(isProjectRequest("update", { id: "project-1", title: "Crow chart", extra: true })).toBe(false);
    expect(isProjectRequest("update", { id: 1, title: "Crow chart" })).toBe(false);
    expect(isProjectRequest("update", { id: "project-1", title: 1 })).toBe(false);
});

test("@core owned-sessions replies keep only the ids that were asked about", () => {
    expect(parseOwnedSessions({ owned: ["a", "c"] }, ["a", "b"])).toEqual(["a"]);
    expect(parseOwnedSessions({ owned: [] }, ["a"])).toEqual([]);
    expect(parseOwnedSessions({ owned: "a" }, ["a"])).toBeUndefined();
    expect(parseOwnedSessions({ owned: [1] }, ["a"])).toBeUndefined();
    expect(parseOwnedSessions({ owned: Array.from({ length: 101 }, (_, index) => `s${index}`) }, [])).toBeUndefined();
    expect(parseOwnedSessions({}, ["a"])).toBeUndefined();
    expect(parseOwnedSessions(null, ["a"])).toBeUndefined();
});

test("@core owned-sessions coordinators are read from the same reply", () => {
    expect(parseCoordinatorSessions({ owned: [], coordinators: ["a", "c"] }, ["a", "b"])).toEqual(["a"]);
    expect(parseCoordinatorSessions({ owned: [] }, ["a"])).toEqual([]);
    expect(parseCoordinatorSessions({ owned: [], coordinators: [1] }, ["a"])).toBeUndefined();
    expect(parseCoordinatorSessions(null, ["a"])).toBeUndefined();
});

test("@core coordinator start requests require an id", () => {
    expect(isStartProjectCoordinatorRequest("proj_01J00000000000000000000001")).toBe(true);
    expect(isStartProjectCoordinatorRequest("project-1")).toBe(true);
    expect(isStartProjectCoordinatorRequest("")).toBe(false);
    expect(isStartProjectCoordinatorRequest("bad id")).toBe(false);
    expect(isStartProjectCoordinatorRequest(7)).toBe(false);
});

test("@core project create reply parser accepts a valid id", () => {
    expect(parseProjectCreate({ id: "proj_01J00000000000000000000001" })).toEqual({
        id: "proj_01J00000000000000000000001",
    });
    expect(parseProjectCreate({})).toBeUndefined();
    expect(parseProjectCreate({ id: "" })).toBeUndefined();
    expect(parseProjectCreate(null)).toBeUndefined();
});

test("@core project description parser bounds text, version and time", () => {
    expect(parseProjectDescription({ text: "## Goals\nShip", version: "abc", updated_at: 5 }))
        .toEqual({ text: "## Goals\nShip", version: "abc", updated_at: 5 });
    expect(parseProjectDescription({ text: "x".repeat(64 * 1024), version: "v", updated_at: 0 })).toBeDefined();
    expect(parseProjectDescription({ text: "x".repeat(64 * 1024 + 1), version: "v", updated_at: 0 })).toBeUndefined();
    expect(parseProjectDescription({ text: "x", version: "v".repeat(129), updated_at: 0 })).toBeUndefined();
    expect(parseProjectDescription({ text: "x", version: "v", updated_at: -1 })).toBeUndefined();
    expect(parseProjectDescription(null)).toBeUndefined();
});

test("@core project update and description write replies are parsed", () => {
    expect(parseProjectUpdate({ id: "project-1", title: "New name", ask: "Route", updated_at: 5 }))
        .toEqual({ id: "project-1", title: "New name", ask: "Route", updated_at: 5 });
    expect(parseProjectUpdate({ id: "project-1", title: "New name", ask: "Route" })).toBeUndefined();
    expect(parseProjectUpdate({ id: "bad id", title: "New name", ask: "Route", updated_at: 5 })).toBeUndefined();
    expect(parseProjectUpdate({ id: "project-1", title: 1, ask: "Route", updated_at: 5 })).toBeUndefined();
    expect(parseProjectUpdate(null)).toBeUndefined();

    expect(parseProjectDescriptionWrite({ version: "abc", updated_at: 5 }))
        .toEqual({ version: "abc", updated_at: 5 });
    expect(parseProjectDescriptionWrite({ version: "v".repeat(129), updated_at: 5 })).toBeUndefined();
    expect(parseProjectDescriptionWrite({ version: "abc", updated_at: -1 })).toBeUndefined();
    expect(parseProjectDescriptionWrite({ version: "abc", updated_at: 5, text: "x" }))
        .toEqual({ version: "abc", updated_at: 5 });
    expect(parseProjectDescriptionWrite(null)).toBeUndefined();
});

test("@core project folders parser keeps the list bounded and absolute", () => {
    expect(parseProjectFolders({ folders: ["/tmp/crow"], updated_at: 5 }))
        .toEqual({ folders: ["/tmp/crow"], updated_at: 5 });
    expect(parseProjectFolders({ folders: ["/tmp/crow", "/tmp/crow"], updated_at: 5 }))
        .toEqual({ folders: ["/tmp/crow"], updated_at: 5 });
    expect(parseProjectFolders({ folders: ["relative"], updated_at: 5 })).toBeUndefined();
    expect(parseProjectFolders({ folders: Array.from({ length: 33 }, (_, index) => `/tmp/${index}`), updated_at: 5 }))
        .toBeUndefined();
    expect(parseProjectFolders({ updated_at: 5 })).toBeUndefined();
    expect(parseProjectFolders({ folders: ["/tmp/crow"] })).toBeUndefined();
    expect(parseProjectFolders(null)).toBeUndefined();
});

test("@core project files parser bounds entries, names and cursors", () => {
    const page: ProjectFilesPage = {
        folder: "/Users/nash/Lab",
        root: "/Users/nash/Lab",
        files: [
            { name: "notes", kind: "folder", size: 0, modified_at: 10 },
            { name: "plan.md", kind: "file", size: 12, modified_at: 9 },
        ],
        total: 2,
        next_cursor: { modified_at: 9, name: "plan.md" },
        truncated: false,
    };
    expect(parseProjectFiles(page)).toEqual(page);
    expect(parseProjectFiles({ ...page, folder: "relative" })).toBeUndefined();
    expect(parseProjectFiles({ ...page, root: undefined })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], kind: "link" }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], name: "a/b.md" }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], name: "a\\b.md" }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], name: "." }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], name: ".." }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], name: "a\0.md" }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: [{ ...page.files[1], size: -1 }] })).toBeUndefined();
    expect(parseProjectFiles({ ...page, files: Array.from({ length: 101 }, () => page.files[1]) })).toBeUndefined();
    expect(parseProjectFiles({ ...page, total: 20_001 })).toBeUndefined();
    expect(parseProjectFiles({ ...page, total: 1 })).toBeUndefined();
    expect(parseProjectFiles({ ...page, next_cursor: { modified_at: -1, name: "plan.md" } })).toBeUndefined();
    expect(parseProjectFiles({ ...page, next_cursor: { modified_at: 1, name: "a/b.md" } })).toBeUndefined();
    expect(parseProjectFiles({ ...page, truncated: "no" })).toBeUndefined();
    expect(parseProjectFiles(null)).toBeUndefined();
});

test("@core project roots parser keeps names and absolute paths", () => {
    expect(parseProjectRoots({ roots: [
        { name: "web", path: "/Users/nash/Projects/crow/web", kind: "folder" },
        { name: "files", path: "/Users/nash/Projects/crow/files", kind: "files" },
    ] })).toEqual({ roots: [
        { name: "web", path: "/Users/nash/Projects/crow/web", kind: "folder" },
        { name: "files", path: "/Users/nash/Projects/crow/files", kind: "files" },
    ] });
    expect(parseProjectRoots({ roots: [{ name: "web", path: "relative", kind: "folder" }] })).toBeUndefined();
    expect(parseProjectRoots({ roots: [{ name: "web", path: "/tmp/web", kind: "link" }] })).toBeUndefined();
    expect(parseProjectRoots({ roots: [{ name: "", path: "/tmp/web", kind: "folder" }] })).toBeUndefined();
    expect(parseProjectRoots({ roots: Array.from({ length: 34 }, (_, index) => ({ name: `r${index}`, path: `/tmp/${index}`, kind: "folder" })) })).toBeUndefined();
    expect(parseProjectRoots(null)).toBeUndefined();
});

test("@core coordinator start IPC maps ready, failure, and missing host replies", async () => {
    expect(await startProjectCoordinatorThroughIpc(
        "/tmp/host.sock",
        "project-1",
        async () => ({ type: "agent_ready", agent_id: "coord-1", workspace: "/tmp/crow" }),
    )).toEqual({ ok: true, agentId: "coord-1", workspace: "/tmp/crow" });

    expect(await startProjectCoordinatorThroughIpc(
        "/tmp/host.sock",
        "project-1",
        async () => ({ type: "agent_start_failed", operation: "create", reason: "Session workspace is unavailable: /tmp/crow" }),
    )).toEqual({ ok: false, reason: "Session workspace is unavailable: /tmp/crow" });

    expect(await startProjectCoordinatorThroughIpc(
        "/tmp/host.sock",
        "project-1",
        async () => ({ type: "agent_start_failed", operation: "create" }),
    )).toEqual({ ok: false, reason: "The coordinator could not be started." });

    expect(await startProjectCoordinatorThroughIpc(
        "/tmp/host.sock",
        "project-1",
        async () => undefined,
    )).toEqual({ ok: false, reason: "The host did not answer the project request." });
});

test("@core registered project IPC handlers check window origin, request shape, and host socket", async () => {
    handlers.clear();
    const frame = {};
    registerProjectHandlers({
        socketPath: () => undefined,
        enabled: true,
        fromWindow: (event) => (event as { readonly sender: { readonly ok?: boolean } }).sender.ok === true,
    });
    const projectsHandler = handlers.get(CHANNELS.projects)!;
    const coordinatorHandler = handlers.get(CHANNELS.projectStartCoordinator)!;
    expect(projectsHandler).toBeDefined();
    expect(coordinatorHandler).toBeDefined();

    const validEvent = { sender: { ok: true, mainFrame: frame }, senderFrame: frame };
    const wrongFrame = { sender: { ok: true, mainFrame: frame }, senderFrame: {} };
    expect(await projectsHandler(wrongFrame, "create", { title: "Crow" })).toEqual({
        ok: false,
        reason: "That window cannot access projects.",
    });
    expect(await coordinatorHandler(wrongFrame, "project-1")).toEqual({
        ok: false,
        reason: "That window cannot access projects.",
    });
    expect(await coordinatorHandler(validEvent, "bad id")).toEqual({
        ok: false,
        reason: "Invalid project coordinator request.",
    });
    expect(await projectsHandler(validEvent, "create", { title: "Crow" })).toEqual({
        ok: false,
        reason: "The host is not running. Restart Vera and try again.",
    });
    expect(await coordinatorHandler(validEvent, "project-1")).toEqual({
        ok: false,
        reason: "The host is not running. Restart Vera and try again.",
    });
});

test("@core project list parsing keeps the optional sessions bounded", () => {
    const row: ProjectSummary = {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 2,
        coordinator_count: 1,
        sessions: [{ id: "coordinator-1", role: "coordinator" }, { id: "thread-1", role: "thread" }],
    };
    const page = parseProjectList({ projects: [row], total: 1, next_cursor: null });
    expect(page?.projects[0]?.sessions).toEqual(row.sessions);
    expect(parseProjectList({ projects: [{ ...row, sessions: undefined }], total: 1, next_cursor: null })?.projects[0])
        .not.toHaveProperty("sessions");
    expect(parseProjectList({ projects: [{ ...row, sessions: [{ id: "thread-1", role: "boss" }] }], total: 1, next_cursor: null })?.projects)
        .toEqual([]);
    expect(parseProjectList({ projects: [{ ...row, sessions: Array.from({ length: 101 }, (_, i) => ({ id: `s-${i}`, role: "thread" })) }], total: 1, next_cursor: null })?.projects)
        .toEqual([]);
});

test("@core project list parsing drops only the project that fails the checks", () => {
    const rows: ProjectSummary[] = Array.from({ length: 50 }, (_, index) => ({
        id: `project-${index}`,
        title: `Project ${index}`,
        created_at: index,
        updated_at: index,
        session_count: 0,
        coordinator_count: 0,
    }));
    const bad = rows[17]!;
    rows[17] = {
        ...bad,
        sessions: Array.from({ length: 101 }, (_, index) => ({ id: `s-${index}`, role: "thread" as const })),
        session_count: 101,
    };
    const page = parseProjectList({ projects: rows, total: 50, next_cursor: null });
    expect(page?.projects).toHaveLength(49);
    expect(page?.projects.some((project) => project.id === "project-17")).toBe(false);
    expect(page?.total).toBe(50);
});

test("@core project list parsing keeps the cursor and total when a row is dropped", () => {
    const row: ProjectSummary = {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 0,
        coordinator_count: 0,
    };
    const cursor = { updated_at: 8, id: "project-8" };
    const page = parseProjectList({
        projects: [row, { ...row, id: "project-2", sessions: Array.from({ length: 101 }, (_, i) => ({ id: `s-${i}`, role: "thread" })) }],
        total: 3,
        next_cursor: cursor,
    });
    expect(page?.projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(page?.total).toBe(3);
    expect(page?.next_cursor).toEqual(cursor);
});

test("@core project list parsing accepts host ids and long titles", () => {
    const row: ProjectSummary = {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 1,
        coordinator_count: 0,
    };
    const maxTitle = "t".repeat(200);
    expect(parseProjectList({ projects: [{ ...row, title: maxTitle }], total: 1, next_cursor: null })?.projects[0]?.title)
        .toBe(maxTitle);
    const overTitle = "t".repeat(201);
    expect(parseProjectList({ projects: [{ ...row, title: overTitle }], total: 1, next_cursor: null })?.projects[0]?.title)
        .toBe(overTitle);
    const longTitle = "t".repeat(501);
    expect(parseProjectList({ projects: [{ ...row, title: longTitle }], total: 1, next_cursor: null })?.projects[0]?.title)
        .toBe(longTitle);
    const longest = "s".repeat(128);
    expect(parseProjectList({ projects: [{ ...row, sessions: [{ id: longest, role: "thread" }] }], total: 1, next_cursor: null })
        ?.projects[0]?.sessions?.[0]?.id).toBe(longest);
    const dropped = parseProjectList({ projects: [{ ...row, sessions: [{ id: "s".repeat(129), role: "thread" }] }], total: 2, next_cursor: null });
    expect(dropped?.projects).toEqual([]);
    expect(dropped?.total).toBe(2);
});

test("@core project record parsing bounds sessions and values", () => {
    const record = {
        schema_version: 1,
        id: "project-1",
        title: "Crow chart",
        ask: "Where did the buttons go?",
        folders: ["/tmp/crow"],
        created_at: 1,
        updated_at: 2,
        sessions: [{
            id: "thread-1",
            role: "thread",
            added_at: 3,
            values: { status: { value: "working", by: "vera", at: 3 } },
        }],
        values: { backpressure: { value: { level: 2 }, by: "activmem", at: 4 } },
    };
    const parsed = parseProjectRecord(record);
    expect(parsed?.sessions[0]?.values.status?.value).toBe("working");
    expect(parsed?.sessions[0]?.added_at).toBe(3);
    expect(parsed?.values.backpressure?.value).toEqual({ level: 2 });
    const withoutAdded = parseProjectRecord({ ...record, sessions: [{ ...record.sessions[0], added_at: undefined }] });
    expect(withoutAdded?.sessions[0]).not.toHaveProperty("added_at");
    const thread = record.sessions[0]!;
    const withReport = parseProjectRecord({ ...record, sessions: [{
        ...thread,
        status: "ready_for_review",
        summary: "The API and tests are done.",
        reported_at: 5,
        read_at: 6,
        resolved: true,
    }] });
    expect(withReport?.sessions[0]).toMatchObject({
        status: "ready_for_review",
        summary: "The API and tests are done.",
        reported_at: 5,
        read_at: 6,
        resolved: true,
    });
    for (const broken of [
        { status: "blocked" },
        { summary: 1 },
        { reported_at: "now" },
        { summary: "a".repeat(201) },
    ]) {
        const parsedBroken = parseProjectRecord({ ...record, sessions: [{ ...thread, ...broken }] });
        expect(parsedBroken?.sessions[0]).not.toHaveProperty("status");
        expect(parsedBroken?.sessions[0]).not.toHaveProperty("reported_at");
    }
    const badRead = parseProjectRecord({ ...record, sessions: [{ ...thread, read_at: "now", resolved: "yes" }] });
    expect(badRead?.sessions[0]).not.toHaveProperty("read_at");
    expect(badRead?.sessions[0]).not.toHaveProperty("resolved");
    const coordinatorReport = parseProjectRecord({ ...record, sessions: [{
        ...thread,
        role: "coordinator",
        status: "done",
        summary: "Finished.",
        reported_at: 5,
        read_at: 6,
        resolved: true,
    }] });
    expect(coordinatorReport?.sessions[0]).not.toHaveProperty("status");
    expect(coordinatorReport?.sessions[0]).not.toHaveProperty("read_at");
    expect(coordinatorReport?.sessions[0]).not.toHaveProperty("resolved");
    const badAdded = parseProjectRecord({ ...record, sessions: [{ ...record.sessions[0], added_at: "later" }] });
    expect(badAdded?.sessions[0]).not.toHaveProperty("added_at");
    expect(parseProjectRecord({ ...record, sessions: [{ ...record.sessions[0], role: "boss" }] })).toBeUndefined();
    expect(parseProjectRecord({ ...record, values: { "bad key": { value: 1, by: "x", at: 1 } } })).toBeUndefined();
    const maxAsk = "x".repeat(2048);
    expect(parseProjectRecord({ ...record, ask: maxAsk })?.ask).toBe(maxAsk);
    const overAsk = "x".repeat(2049);
    expect(parseProjectRecord({ ...record, ask: overAsk })?.ask).toBe(overAsk);
    const longAsk = "x".repeat(17 * 1024);
    expect(parseProjectRecord({ ...record, ask: longAsk })?.ask).toBe(longAsk);
    const maxBy = "b".repeat(128);
    expect(parseProjectRecord({ ...record, values: { note: { value: "x", by: maxBy, at: 1 } } })?.values.note?.by).toBe(maxBy);
    const overBy = "b".repeat(129);
    expect(parseProjectRecord({ ...record, values: { note: { value: "x", by: overBy, at: 1 } } })?.values.note?.by).toBe(overBy);
    const longBy = "b".repeat(201);
    expect(parseProjectRecord({ ...record, values: { note: { value: "x", by: longBy, at: 1 } } })?.values.note?.by).toBe(longBy);
    expect(parsed?.folders).toEqual(["/tmp/crow"]);
    expect(parseProjectRecord({ ...record, folders: undefined, folder: "/tmp/old" })?.folders).toEqual(["/tmp/old"]);
    expect(parseProjectRecord({ ...record, folders: ["/tmp/crow", "/tmp/crow"] })?.folders).toEqual(["/tmp/crow"]);
    expect(parseProjectRecord({ ...record, folders: ["relative"] })).toBeUndefined();
    expect(parseProjectRecord({ ...record, folders: ["C:\\work", "\\\\server\\share"] })?.folders)
        .toEqual(["C:\\work", "\\\\server\\share"]);
    expect(parseProjectRecord({ ...record, folders: undefined, folder: "C:\\work" })?.folders)
        .toEqual(["C:\\work"]);
    expect(parseProjectRecord({ ...record, folders: [7] })).toBeUndefined();
    expect(parseProjectRecord({ ...record, folders: Array.from({ length: 33 }, (_, index) => `/tmp/${index}`) }))
        .toBeUndefined();
    const hundred = Array.from({ length: 100 }, (_, index) => ({ id: `s-${index}`, role: "thread" as const, values: {} }));
    expect(parseProjectRecord({ ...record, sessions: hundred })?.sessions).toHaveLength(100);
    expect(parseProjectRecord({ ...record, sessions: [...hundred, { id: "s-100", role: "thread" as const, values: {} }] }))
        .toBeUndefined();
});

test("@core registered project handlers reach a real host socket for create and start", async () => {
    const projectId = "proj_01J00000000000000000000021";
    const harness = await hostSocket((request) => {
        if (request.type === "extension_request") {
            return { type: "extension_response", value: { id: projectId } };
        }
        if (request.type === "start_project_coordinator") {
            return { type: "agent_ready", agent_id: "coord-21", workspace: "/tmp/crow" };
        }
        return undefined;
    });
    try {
        handlers.clear();
        const frame = {};
        registerProjectHandlers({ socketPath: () => harness.socketPath, enabled: true, fromWindow: () => true });
        const projectsHandler = handlers.get(CHANNELS.projects)!;
        const coordinatorHandler = handlers.get(CHANNELS.projectStartCoordinator)!;
        const event = { sender: { ok: true, mainFrame: frame }, senderFrame: frame };

        expect(await projectsHandler(event, "create", { title: "Crow" })).toEqual({
            ok: true,
            value: { id: projectId },
        });
        expect(await coordinatorHandler(event, projectId)).toEqual({
            ok: true,
            agentId: "coord-21",
            workspace: "/tmp/crow",
        });
        expect(harness.requests[0]).toMatchObject({
            type: "extension_request",
            extensionId: "vera.projects",
            name: "create",
            payload: { title: "Crow" },
        });
        expect(harness.requests[1]).toEqual({
            type: "start_project_coordinator",
            project_id: projectId,
        });
    } finally {
        await harness.close();
    }
});

test("@core registered project handlers report a broken host connection for create and start", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const harness = await hostSocket((_request, socket) => {
        socket.destroy();
        return undefined;
    });
    try {
        handlers.clear();
        const frame = {};
        registerProjectHandlers({ socketPath: () => harness.socketPath, enabled: true, fromWindow: () => true });
        const projectsHandler = handlers.get(CHANNELS.projects)!;
        const coordinatorHandler = handlers.get(CHANNELS.projectStartCoordinator)!;
        const event = { sender: { ok: true, mainFrame: frame }, senderFrame: frame };

        const createResult = await projectsHandler(event, "create", { title: "Crow" }) as { ok: boolean; reason: string };
        expect(createResult.ok).toBe(false);
        expect(createResult.reason).toContain("host connection closed");
        const startResult = await coordinatorHandler(event, "project-1") as { ok: boolean; reason: string };
        expect(startResult).toEqual({ ok: false, reason: "The host did not answer the project request." });
        expect(warn.mock.calls.at(-1)?.[0]).toContain("host connection closed");
    } finally {
        warn.mockRestore();
        await harness.close();
    }
});

test("@core coordinator socket abort maps to plain text and closes its connection", async () => {
    const harness = await hostSocket(() => undefined);
    try {
        const result = await startProjectCoordinatorThroughIpc(
            harness.socketPath,
            "project-1",
            (socketPath, projectId, _signal) => requestCoordinatorThroughSocket(
                socketPath,
                projectId,
                AbortSignal.timeout(100),
            ),
        );
        expect(result).toEqual({ ok: false, reason: "The host did not answer in time." });
        await harness.waitForClose();
    } finally {
        await harness.close();
    }
});

test("@core coordinator timeout and abort errors become plain text, other errors do not reach the dialog", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
        for (const name of ["TimeoutError", "AbortError"]) {
            expect(await startProjectCoordinatorThroughIpc(
                "/tmp/host.sock",
                "project-1",
                async () => { throw new DOMException("The operation was aborted due to timeout", name); },
            )).toEqual({ ok: false, reason: "The host did not answer in time." });
        }
        expect(await startProjectCoordinatorThroughIpc(
            "/tmp/host.sock",
            "project-1",
            async () => { throw new Error("host connection closed"); },
        )).toEqual({ ok: false, reason: "The host did not answer the project request." });
        expect(warn.mock.calls.at(-1)?.[0]).toBe("Project start_project_coordinator failed: host connection closed");
    } finally {
        warn.mockRestore();
    }
});

test("@core with Projects disabled, project IPC answers no and the window is told so", async () => {
    handlers.clear();
    listeners.clear();
    const frame = {};
    registerProjectHandlers({
        socketPath: () => "/tmp/host.sock",
        fromWindow: () => true,
        enabled: false,
    });
    const flagEvent = { sender: {}, returnValue: undefined as unknown };
    listeners.get(CHANNELS.projectsEnabled)!(flagEvent);
    expect(flagEvent.returnValue).toBe(false);
    const projectsHandler = handlers.get(CHANNELS.projects)!;
    const coordinatorHandler = handlers.get(CHANNELS.projectStartCoordinator)!;
    const validEvent = { sender: { mainFrame: frame }, senderFrame: frame };
    expect(await projectsHandler(validEvent, "list", {})).toEqual({ ok: false, reason: "Projects are off. Remove vera.projects from disabled_included_extensions in config.json." });
    expect(await coordinatorHandler(validEvent, "p")).toEqual({ ok: false, reason: "Projects are off. Remove vera.projects from disabled_included_extensions in config.json." });
});

test("@core create timeout and abort errors become plain text and other errors keep their message", async () => {
    handlers.clear();
    registerProjectHandlers({
        socketPath: () => "/tmp/host.sock",
        enabled: true, fromWindow: () => true,
    });
    const handler = handlers.get(CHANNELS.projects);
    if (handler === undefined) throw new Error("The projects handler was not registered.");
    const event = { sender: {}, senderFrame: undefined };
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
        for (const name of ["TimeoutError", "AbortError"]) {
            extensionOverride = async () => { throw new DOMException("The operation was aborted due to timeout", name); };
            expect(await handler(event, "create", { title: "Crow chart" })).toEqual({
                ok: false,
                reason: "The host did not answer in time.",
            });
        }
        extensionOverride = async () => { throw new Error("host connection closed"); };
        expect(await handler(event, "create", { title: "Crow chart" })).toEqual({
            ok: false,
            reason: "host connection closed",
        });
    } finally {
        extensionOverride = undefined;
        warn.mockRestore();
    }
});

test("@core coordinator start reply caps the whole reply and both strings", async () => {
    const hugeAgent = "a".repeat(70 * 1024);
    expect(await startProjectCoordinatorThroughIpc(
        "/tmp/host.sock",
        "project-1",
        async () => ({ type: "agent_ready", agent_id: hugeAgent, workspace: "/tmp/crow" }),
    )).toEqual({ ok: false, reason: "The host did not answer the project request." });

    const hugeWorkspace = `/${"w".repeat(70 * 1024)}`;
    expect(await startProjectCoordinatorThroughIpc(
        "/tmp/host.sock",
        "project-1",
        async () => ({ type: "agent_ready", agent_id: "coord-1", workspace: hugeWorkspace }),
    )).toEqual({ ok: false, reason: "The host did not answer the project request." });
});

test("@core coordinator socket read stops at the reply cap with a plain failure", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const harness = await hostSocket(() => ({
        type: "agent_ready",
        agent_id: "a".repeat(70 * 1024),
        workspace: "/tmp/crow",
    }));
    try {
        const result = await startProjectCoordinatorThroughIpc(harness.socketPath, "project-1");
        expect(result).toEqual({ ok: false, reason: "The host did not answer the project request." });
        expect(warn.mock.calls.at(-1)?.[0]).toContain("line exceeds maximum size");
        await harness.waitForClose();
    } finally {
        warn.mockRestore();
        await harness.close();
    }
});

test("@core registered project handlers refuse a reply line over the cap and keep one just under it", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    warn.mockClear();
    const cap = 4 * 1024 * 1024;
    let replyBytes = cap + 1024;
    const harness = await hostSocket((request) => {
        if (request.type !== "extension_request") return undefined;
        return { type: "extension_response", value: { data: "a".repeat(replyBytes) } };
    });
    try {
        handlers.clear();
        const frame = {};
        registerProjectHandlers({ socketPath: () => harness.socketPath, enabled: true, fromWindow: () => true });
        const projectsHandler = handlers.get(CHANNELS.projects)!;
        const event = { sender: { ok: true, mainFrame: frame }, senderFrame: frame };

        expect(await projectsHandler(event, "list", {})).toEqual({
            ok: false,
            reason: "The project reply is too large.",
        });
        const warnings = warn.mock.calls.map((call) => String(call[0]));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("line exceeds maximum size");

        replyBytes = cap - 1024;
        const under = await projectsHandler(event, "list", {}) as { ok: boolean; value: { data: string } };
        expect(under.ok).toBe(true);
        expect(under.value.data.length).toBe(cap - 1024);
    } finally {
        warn.mockRestore();
        await harness.close();
    }
}, 20_000);
