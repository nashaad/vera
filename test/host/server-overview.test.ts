import { afterAll, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { connectHost } from "../../src/host/connection.ts";
import { HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW } from "../../src/host/capabilities.ts";
import { OVERVIEW_RESPONSE_MAX_BYTES } from "../../src/host/protocol.ts";
import { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) rmSync(directory, { recursive: true, force: true });
});

function temporaryHostDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-host-overview-"));
    temporaryDirectories.push(directory);
    return directory;
}

async function receiveType<T extends string>(
    connection: Awaited<ReturnType<typeof connectHost>>,
    type: T,
): Promise<Record<string, unknown> & { readonly type: T }> {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const frame = await connection.receive() as Record<string, unknown> & { readonly type?: string };
        if (frame.type === type) return frame as Record<string, unknown> & { readonly type: T };
    }
    throw new Error(`Never received ${type}`);
}

socketTest(
    "host refuses a session overview the client did not negotiate",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        let calls = 0;
        const agent = new ResidentAgent("agent-1", "/work/one", {
            overviewSource: () => {
                calls += 1;
                return { sources: [], sourceTotal: 0, editedPaths: [], editedPathTotal: 0 };
            },
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW],
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING],
            });
            await receiveType(connection, "attached");
            await connection.send({
                type: "session_overview",
                request_id: "overview-1",
                source_offset: 0,
                source_limit: 8,
                edit_limit: 10,
            });
            expect(await receiveType(connection, "session_overview_failed")).toMatchObject({
                request_id: "overview-1",
                reason: "unavailable",
            });
            expect(calls).toBe(0);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);

socketTest(
    "host bounds a session overview reply by bytes as well as count",
    async () => {
        const directory = temporaryHostDirectory();
        const socketPath = join(directory, "host.sock");
        const paths = Array.from({ length: 1_000 }, (_, index) => `src/${"d".repeat(2_000)}-${index}.ts`);
        const agent = new ResidentAgent("agent-1", "/work/one", {
            overviewSource: () => ({
                sources: [{ id: "image-1", name: "crow.png" }],
                sourceTotal: 1,
                editedPaths: paths,
                editedPathTotal: paths.length,
            }),
        });
        const server = await startHostServer({
            socketPath,
            lockPath: join(directory, "host.json"),
            capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW],
            findAgent: () => agent,
        });
        const connection = await connectHost({ socketPath });
        try {
            await connection.send({
                type: "attach",
                agent_id: agent.id,
                requested_capabilities: [HOST_CAPABILITY_AGENT_HISTORY_PAGING, HOST_CAPABILITY_AGENT_OVERVIEW],
            });
            await receiveType(connection, "attached");
            await connection.send({
                type: "session_overview",
                request_id: "overview-2",
                source_offset: 0,
                source_limit: 8,
                edit_limit: 1_000,
            });
            const reply = await receiveType(connection, "session_overview");
            expect(Buffer.byteLength(JSON.stringify(reply))).toBeLessThanOrEqual(OVERVIEW_RESPONSE_MAX_BYTES);
            const edited = reply.edited_paths as string[];
            expect(edited.length).toBeGreaterThan(0);
            expect(edited.length).toBeLessThan(paths.length);
            expect(edited[0]).toBe(paths[0]);
            expect(edited).not.toContain(paths[paths.length - 1]);
            expect(reply.edited_path_total).toBe(paths.length);
        } finally {
            connection.close();
            agent.close();
            await server.close();
        }
    },
);
