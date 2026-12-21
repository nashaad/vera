import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { findOpenItem } from "../../clients/desktop/src/find-open-item.ts";
import { previewNote } from "../../clients/desktop/src/palette-requests.ts";
import type { Task } from "../../packages/arc/src/types.ts";
import { HOST_CAPABILITY_ARC } from "../../src/host/capabilities.ts";
import { socketTest } from "../support/socket-probe.ts";

interface Request {
    readonly type: string;
    readonly request_id?: string;
}

type Respond = (request: Request) => unknown;

interface FakeHost {
    readonly socketPath: string;
    readonly requests: Request[];
}

interface FakeNotes {
    readonly url: string;
    readonly close: () => void;
}

const TASK: Task = {
    id: "crow/mbp/1", shortId: "mbp-1", place: "mbp", number: 1, kind: "task", title: "Crow",
    body: "body", bodyVersion: 1, status: "review", priority: 2, topic: "", project: null, projectName: null, epic: null, epicName: null,
    parent: null, assignee: null, dueAt: null, createdAt: "2026-01-01", updatedAt: "2026-01-01",
    createdSession: null, archivedAt: null,
};

const NOTE_ID = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";

async function withHost(capabilities: readonly string[], respond: Respond, run: (host: FakeHost) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "open-find-"));
    const socketPath = join(root, "host.sock");
    const requests: Request[] = [];
    const server = createServer((socket: Socket) => {
        let buffer = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk: string) => {
            buffer += chunk;
            const newline = buffer.indexOf("\n");
            if (newline < 0) return;
            const request = JSON.parse(buffer.slice(0, newline)) as Request;
            if (request.type === "host_identity") {
                socket.end(`${JSON.stringify({ type: "host_identity", pid: 1, started_at: "2026-01-01T00:00:00.000Z", capabilities })}\n`);
                return;
            }
            requests.push(request);
            socket.end(`${JSON.stringify(respond(request))}\n`);
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolve);
    });
    try {
        await run({ socketPath, requests });
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(root, { recursive: true, force: true });
    }
}

// Stands in for the page server: answers the notes read route with the given status and body.
function withNotes(status: number, body: string, run: (notes: FakeNotes) => Promise<void>): Promise<void> {
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(body, { status, headers: { "content-type": status === 200 ? "application/json" : "text/plain" } }),
    });
    return run({ url: `http://127.0.0.1:${server.port}/`, close: () => server.stop(true) }).finally(() => server.stop(true));
}

function pageServerAt(url: string): Respond {
    return (request) => request.type === "page_server_url" ? { type: "page_server_url", url } : { type: "unknown" };
}

socketTest("@core a task is found by its id and its title is returned", async () => {
    await withHost([HOST_CAPABILITY_ARC], (request) => ({
        type: "arc_result", request_id: request.request_id, operation: "arc_get_task", result: TASK,
    }), async (host) => {
        expect(await findOpenItem(host.socketPath, { kind: "task", id: "mbp-1" })).toEqual({ found: true, title: "Crow" });
    });
});

socketTest("a task that does not exist says so with the asked id", async () => {
    await withHost([HOST_CAPABILITY_ARC], (request) => ({
        type: "arc_failed", request_id: request.request_id, operation: "arc_get_task", code: "not_found", message: "Task not found",
    }), async (host) => {
        expect(await findOpenItem(host.socketPath, { kind: "task", id: "mbp-9999" }))
            .toEqual({ found: false, message: "There is no task mbp-9999." });
    });
});

socketTest("a task on a host without arc says why it cannot open", async () => {
    await withHost([], () => ({ type: "unused" }), async (host) => {
        const lookup = await findOpenItem(host.socketPath, { kind: "task", id: "mbp-1" });
        expect(lookup).toEqual({ found: false, message: "This Vera host does not support arc." });
    });
});

socketTest("a chat is found only by its exact id, and its name is shown", async () => {
    const id = "0195f2a0-0000-7000-8000-000000000001";
    await withHost([], () => ({
        type: "agent_list",
        agents: [{
            id: "0195f2a0-0000-7000-8000-000000000002", title: `Notes about ${id}`, workspace: "/work", session_path: "/s/2.jsonl",
            kind: "interactive", status: "idle", live: false,
        }, {
            id, name: "Fix the build", workspace: "/work", session_path: "/s/1.jsonl", kind: "interactive", status: "idle", live: false, chat: true,
        }],
    }), async (host) => {
        expect(await findOpenItem(host.socketPath, { kind: "chat", id }))
            .toEqual({ found: true, title: "Fix the build", workspace: "/work", chat: true });
    });
});

socketTest("a chat id that only appears inside another chat's title is not found", async () => {
    const id = "0195f2a0-0000-7000-8000-000000000001";
    await withHost([], () => ({
        type: "agent_list",
        agents: [{
            id: "0195f2a0-0000-7000-8000-000000000002", title: id, workspace: "/work", session_path: "/s/2.jsonl",
            kind: "interactive", status: "idle", live: false,
        }],
    }), async (host) => {
        expect(await findOpenItem(host.socketPath, { kind: "chat", id }))
            .toEqual({ found: false, message: "There is no chat with that id." });
    });
});

socketTest("a chat that no reachable worker can list says it cannot be reached", async () => {
    await withHost([], () => ({ type: "agent_list", agents: [], unavailable_workers: ["worker-1"] }), async (host) => {
        expect(await findOpenItem(host.socketPath, { kind: "chat", id: "0195f2a0-0000-7000-8000-000000000001" }))
            .toEqual({ found: false, message: "That chat cannot be reached right now." });
    });
});

socketTest("a note opens with its title and its text stays out of the lookup", async () => {
    await withNotes(200, JSON.stringify({ title: "Plans", text: "private body" }), async (notes) => {
        await withHost([], pageServerAt(notes.url), async (host) => {
            expect(await findOpenItem(host.socketPath, { kind: "note", id: NOTE_ID })).toEqual({ found: true, title: "Plans" });
        });
    });
});

// The body is the one the Notes read route sends, asserted in test/extensions/notes/page-requests.test.ts.
socketTest("a missing note and Notes turned off get different reasons", async () => {
    await withNotes(404, JSON.stringify({ error: "Notes request failed." }), async (notes) => {
        await withHost([], pageServerAt(notes.url), async (host) => {
            expect(await findOpenItem(host.socketPath, { kind: "note", id: NOTE_ID }))
                .toEqual({ found: false, message: "There is no note with that id." });
        });
    });
    await withNotes(404, "Not found", async (notes) => {
        await withHost([], pageServerAt(notes.url), async (host) => {
            expect(await findOpenItem(host.socketPath, { kind: "note", id: NOTE_ID }))
                .toEqual({ found: false, message: "Notes is not turned on." });
        });
    });
});

socketTest("the preview reads both 404 cases as Notes being off, as before", async () => {
    await withNotes(404, JSON.stringify({ error: "Notes request failed." }), async (notes) => {
        await withHost([], pageServerAt(notes.url), async (host) => {
            expect(await previewNote(host.socketPath, NOTE_ID)).toEqual({ ok: false, reason: "Notes is not turned on." });
        });
    });
});

socketTest("a note lookup on a host that cannot be reached does not name the socket path", async () => {
    const lookup = await findOpenItem("/nonexistent-open-items/host.sock", { kind: "note", id: NOTE_ID });
    expect(lookup.found).toBe(false);
    if (!lookup.found) expect(lookup.message).not.toContain("/nonexistent-open-items");
});
