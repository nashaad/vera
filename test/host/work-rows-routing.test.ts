import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection } from "node:net";
import { parseHostRequest } from "../../src/host/protocol.ts";
import { startWorkerServer } from "../../src/host/server.ts";
import { serveSessionEndpoint } from "../../src/host/pool/remote-endpoint.ts";
import type { SessionEndpoint } from "../../src/host/pool/session-endpoint.ts";
import { createSessionHandlers } from "../../src/host/session-host/handlers.ts";

test("work rows request parser clamps and rejects invalid ids", () => {
    const ids = Array.from({ length: 105 }, (_, index) => `id-${index}`);
    expect(parseHostRequest(JSON.stringify({ type: "get_work_rows", session_ids: ids })))
        .toEqual({ type: "get_work_rows", session_ids: ids.slice(0, 100) });
    expect(parseHostRequest(JSON.stringify({ type: "get_work_rows", session_ids: [1] }))).toBeUndefined();
});

test("work rows worker RPC validates and clamps its input", async () => {
    let received: readonly string[] = [];
    const endpoint = { workRows: async (ids: readonly string[]) => { received = ids; return {}; } } as SessionEndpoint;
    const signal = new AbortController().signal;
    await serveSessionEndpoint(endpoint, "workRows", [Array(110).fill("crow")], signal);
    expect(received).toHaveLength(100);
    await expect(serveSessionEndpoint(endpoint, "workRows", [["crow", 1]], signal)).rejects.toThrow();
});

test("work rows read resident facts and parked branches without histories", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-work-rows-owner-"));
    try {
        await mkdir(join(directory, ".git"));
        await writeFile(join(directory, ".git", "HEAD"), "ref: refs/heads/deck\n");
        const sessionPath = join(directory, "session.jsonl");
        await writeFile(sessionPath, "");
        const updatedAt = "2026-01-02T03:04:05.000Z";
        const stored = new Map([["parked", { id: "parked", workspace: directory }]]);
        const store = {
            path: sessionPath,
            appendedLineCount: () => 0,
            name: () => "Resident thread",
            archived: () => false,
            agentFailure: () => undefined,
            firstUserFacts: () => undefined,
            latestMessageTimestamp: () => updatedAt,
            header: { timestamp: updatedAt },
        };
        const registry = {
            agents: new Map([["resident", {
                agent: { id: "resident", workspace: directory, status: "working", workRowFacts: { turn_started_at: 123 } },
                store,
                kind: "session",
            }]]),
            options: {},
        };
        const handlers = createSessionHandlers({
            registry, storedSessionIndex: stored, storedSessions: Promise.resolve(stored),
            extensions: {}, extensionLoadFailures: [], sessionDirectory: directory,
            blockedDirectory: directory, modelFailureLedgerPath: "", showHub: { subscribe: () => () => {} },
            projectSessions: { subscribe: () => () => {} },
            forgetRestartRecords: () => {}, recentScheduleRuns: () => [], onWorkChanged: () => () => {}, hostLog: () => {},
        } as unknown as Parameters<typeof createSessionHandlers>[0]);
        expect(await handlers.readWorkRows(["resident", "parked", "missing"])).toEqual({
            resident: {
                turn_started_at: 123,
                name: "Resident thread",
                workspace: directory,
                status: "working",
                updated_at: Date.parse(updatedAt),
                live: true,
                chat: false,
                branch: "deck",
            },
            parked: { workspace: directory, live: false, chat: false, branch: "deck" },
        });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("work rows public server answers only the owner results", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-work-rows-"));
    const socketPath = join(directory, "host.sock");
    const host = await startWorkerServer({
        socketPath, lockPath: join(directory, "host.lock"),
        readWorkRows: async (ids) => Object.fromEntries(ids.filter((id) => id === "known").map((id) => [id, {}])),
    }, { id: "w0", index: 0, count: 1, generation: 1 });
    try {
        const result = await new Promise<string>((resolve, reject) => {
            const socket = createConnection(socketPath);
            let data = "";
            socket.on("connect", () => socket.write(`${JSON.stringify({ type: "get_work_rows", session_ids: ["known", "unknown"] })}\n`));
            socket.on("data", (chunk) => { data += chunk.toString(); });
            socket.on("end", () => resolve(data));
            socket.on("error", reject);
        });
        expect(JSON.parse(result)).toEqual({ type: "work_rows", sessions: { known: {} } });
    } finally {
        await host.close();
        await rm(directory, { recursive: true, force: true });
    }
});
