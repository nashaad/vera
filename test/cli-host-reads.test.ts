import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runCli } from "../clients/cli/main.ts";
import { findOrStartResidentHost } from "../clients/host/launch.ts";
import { attachReconnectingAgent } from "../src/host/reconnecting-agent-client.ts";
import { createHostLockfile, type HostLockfile } from "../src/host/lockfile.ts";
import { HOST_PROTOCOL_VERSION, requestHostIdentity } from "../src/host/protocol.ts";
import { thisProcessBuildId } from "../src/release/stamp.ts";
import { socketTest } from "./support/socket-probe.ts";

const task = {
    id: "crow/mbp/1", shortId: "mbp-1", place: "mbp", number: 1, kind: "task", title: "Crow",
    body: "body", bodyVersion: 1, status: "review", priority: 2, topic: "", project: null, projectName: null,
    epic: null, epicName: null, parent: null, assignee: null, dueAt: null, createdAt: "2026-01-01",
    updatedAt: "2026-01-01", createdSession: null, archivedAt: null,
};

for (const action of ["show", "list", "attach"] as const) {
    const description = action === "attach"
        ? "CLI discovery and direct attach retain the attach identity check"
        : `arc task ${action} reads and identifies the existing host once`;
    socketTest(`@core ${description}`, async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-read-"));
        const previousHome = process.env.VERA_HOME;
        process.env.VERA_HOME = home;
        const socketPath = join(home, "runtime", "host.sock");
        mkdirSync(join(home, "runtime"));
        const identity = {
            type: "host_identity", pid: 101, started_at: "2026-01-01T00:00:00.000Z",
            protocol_version: HOST_PROTOCOL_VERSION, build_id: thisProcessBuildId(), capabilities: ["arc.v1"],
        };
        let connections = 0;
        const requests: string[] = [];
        const lines: string[] = [];
        const server = createServer((socket) => {
            let buffer = "";
            socket.setEncoding("utf8");
            socket.on("data", (data: string) => {
                buffer += data;
                const newline = buffer.indexOf("\n");
                if (newline < 0) return;
                const line = buffer.slice(0, newline + 1);
                buffer = buffer.slice(newline + 1);
                lines.push(line);
                const request = JSON.parse(line) as { type: string; request_id: string };
                requests.push(request.type);
                if (request.type === "host_identity") {
                    connections += 1;
                    socket.end(`${JSON.stringify(identity)}\n`);
                } else if (request.type === "attach") {
                    socket.end(`${JSON.stringify({
                        type: "attached", agent_id: "agent-1", workspace: "/work/one", capabilities: [],
                        background_agents: { running: 0, children: [], has_parent: false },
                    })}\n`);
                } else {
                    const { body: _body, ...summary } = task;
                    const result = request.type === "arc_get_task" ? task : { items: [summary], nextCursor: null };
                    socket.end(`${JSON.stringify({ type: "arc_result", operation: request.type, request_id: request.request_id, result })}\n`);
                }
            });
        });
        await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
        let reads = 0;
        let inspections = 0;
        const base = createHostLockfile({
            path: join(home, "runtime", "host.json"), socketPath, pid: identity.pid,
            startedAt: identity.started_at, buildId: identity.build_id,
            inspectSocket: async (path) => { inspections += 1; return requestHostIdentity(path); },
        });
        await base.publish();
        const lockfile: HostLockfile = {
            publish: () => base.publish(),
            read: async () => { reads += 1; return base.read(); },
            readWithIdentity: async () => { reads += 1; return base.readWithIdentity!(); },
            diagnose: () => base.diagnose!(),
        };
        let out = "";
        let err = "";
        try {
            const args = action === "attach"
                ? ["attach", "agent-1"]
                : action === "show" ? ["arc", "task", "show", "mbp-1", "--json"] : ["arc", "task", "list", "--json"];
            const code = await runCli(args, {
                hostLockfile: lockfile,
                stdout: { write: (text) => { out += text; } },
                stderr: { write: (text) => { err += text; } },
                runTui: async (_target, options) => {
                    const host = await findOrStartResidentHost({
                        dispatchedHost: options?.dispatchedHost, lockfile: options?.hostLockfile,
                    });
                    const client = await attachReconnectingAgent({
                        socketPath: () => host.socket_path, agentId: "agent-1", buildId: thisProcessBuildId(),
                    });
                    client.close();
                },
            });
            expect(code, err).toBe(0);
            if (action !== "attach") expect(out).toContain("Crow");
            expect(reads).toBe(1);
            expect(inspections).toBe(1);
            expect(connections).toBe(action === "attach" ? 2 : 1);
            expect(requests).toEqual(action === "attach"
                ? ["host_identity", "host_identity", "attach"]
                : ["host_identity", action === "show" ? "arc_get_task" : "arc_list_tasks"]);
            expect(lines[0]).toBe('{"type":"host_identity"}\n');
            if (action !== "attach") {
                const request = JSON.parse(lines[1]!) as { options?: unknown; request_id: string };
                expect(typeof request.request_id).toBe("string");
                const params = action === "show" ? { ref: "mbp-1" } : { options: request.options };
                expect(lines[1]).toBe(`${JSON.stringify({
                    ...params, type: action === "show" ? "arc_get_task" : "arc_list_tasks", request_id: request.request_id,
                })}\n`);
            }
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
            if (previousHome === undefined) delete process.env.VERA_HOME;
            else process.env.VERA_HOME = previousHome;
            rmSync(home, { recursive: true, force: true });
        }
    });
}
