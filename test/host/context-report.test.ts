import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestContextReport } from "../../clients/desktop/src/context-report.ts";
import { socketExchange } from "../../clients/desktop/src/message-sessions.ts";
import { HOST_CAPABILITY_AGENT_CONTEXT_REPORT } from "../../src/host/capabilities.ts";
import { HOST_PROTOCOL_VERSION, requestHostShutdownIfIdle } from "../../src/host/protocol.ts";
import type { ResidentAgent } from "../../src/host/resident-agent.ts";
import { startHostServer } from "../../src/host/server.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("context report routes to a resident without restoring sessions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-context-"));
    const hostPath = join(directory, "host.sock");
    const workerPath = join(directory, "worker.sock");
    let sequence = 1;
    const agent = { closed: false, get contextReportSource() { return { measurement: { tokens: 0 }, sequence }; } } as unknown as ResidentAgent;
    let restores = 0;
    const worker = await startHostServer({
        socketPath: workerPath, lockPath: join(directory, "worker.lock"),
        findAgent: () => { restores += 1; return undefined; },
        findResidentAgent: (id) => id === "crow" ? agent : undefined,
    });
    const host = await startHostServer({
        socketPath: hostPath, lockPath: join(directory, "host.lock"),
        capabilities: [HOST_CAPABILITY_AGENT_CONTEXT_REPORT],
        routeRequest: async () => workerPath,
        findAgent: () => { restores += 1; return undefined; },
    });
    try {
        const exchange = socketExchange(hostPath);
        const summary = await exchange({ type: "get_context_report", agent_id: "crow", part: "summary" }) as Record<string, unknown>;
        expect(summary).toMatchObject({ type: "context_report", part: "summary", projection_available: false, categories: [] });
        sequence += 1;
        expect(await exchange({ type: "get_context_report", agent_id: "crow", part: "Messages", snapshot: summary.snapshot })).toEqual({ type: "context_report_failed", reason: "stale" });
        expect(restores).toBe(0);
    } finally {
        await host.close();
        await worker.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

socketTest("context report routing stops when shutdown is fenced during lookup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "vera-context-fence-"));
    const hostPath = join(directory, "host.sock");
    const workerPath = join(directory, "worker.sock");
    const routeStarted = Promise.withResolvers<void>();
    const releaseRoute = Promise.withResolvers<void>();
    let workerLookups = 0;
    const worker = await startHostServer({
        socketPath: workerPath,
        lockPath: join(directory, "worker.lock"),
        findResidentAgent: () => {
            workerLookups += 1;
            return undefined;
        },
    });
    const host = await startHostServer({
        socketPath: hostPath,
        lockPath: join(directory, "host.lock"),
        routeRequest: async () => {
            routeStarted.resolve();
            await releaseRoute.promise;
            return workerPath;
        },
        canShutdown: () => true,
    });
    try {
        const outcome = socketExchange(hostPath)({ type: "get_context_report", agent_id: "crow", part: "summary" })
            .then(() => "reply", () => "closed");
        await routeStarted.promise;
        expect(await requestHostShutdownIfIdle(hostPath, host.identity, HOST_PROTOCOL_VERSION + 1))
            .toMatchObject({ type: "shutdown_if_idle_accepted" });
        releaseRoute.resolve();
        expect(await outcome).toBe("closed");
        expect(workerLookups).toBe(0);
    } finally {
        releaseRoute.resolve();
        await host.close();
        await worker.close();
        rmSync(directory, { recursive: true, force: true });
    }
});

test("desktop report gates old hosts before making a request", async () => {
    const calls: unknown[] = [];
    const result = await requestContextReport(async (request) => {
        calls.push(request);
        return { type: "host_identity", capabilities: [] };
    }, "crow", { part: "summary" });
    expect(result).toEqual({ ok: false, kind: "unsupported" });
    expect(calls).toHaveLength(1);
});

test("desktop report accepts a summary inventory and rejects malformed counts", async () => {
    const summary = {
        type: "context_report", part: "summary", snapshot: "s", projection_available: true,
        categories: [{ label: "Skills", tokens: 10, count: 1 }], inventory: { extension_tools: 2, custom_agents: 1 },
    };
    const exchange = async (request: Record<string, unknown>, reply: Record<string, unknown> = summary) => request.type === "host_identity"
        ? { type: "host_identity", capabilities: ["agent.context-report.v1"] }
        : reply;
    expect(await requestContextReport(exchange, "crow", { part: "summary" })).toMatchObject({ ok: true, inventory: { extension_tools: 2, custom_agents: 1 } });
    expect(await requestContextReport((request) => exchange(request, { ...summary, inventory: { extension_tools: -1 } }), "crow", { part: "summary" })).toEqual({ ok: false, kind: "unavailable" });
});

test("desktop report rejects malformed input and forwards stale responses", async () => {
    const exchange = async (request: Record<string, unknown>) => request.type === "host_identity"
        ? { type: "host_identity", capabilities: ["agent.context-report.v1"] }
        : { type: "context_report_failed", reason: "stale" };
    expect(await requestContextReport(exchange, "crow", { part: "Messages", snapshot: "s", cursor: { component: -1, part: 0 } })).toEqual({ ok: false, kind: "invalid" });
    expect(await requestContextReport(exchange, "crow", { part: "Messages", snapshot: "s" })).toEqual({ ok: false, kind: "stale" });
});

test("desktop report accepts the turned_off reason and refuses an unknown one", async () => {
    const group = (reason: string) => ({
        key: "web", name: "Web", kind: "core", start: 0, always: 0, estimatedTokens: 0,
        off: [{ reason, count: 1 }],
    });
    const reply = (reason: string) => ({
        type: "context_report", part: "summary", snapshot: "s", projection_available: true,
        categories: [], inventory: { tool_groups: [group(reason)] },
    });
    const exchange = (summary: Record<string, unknown>) => async (request: Record<string, unknown>) => request.type === "host_identity"
        ? { type: "host_identity", capabilities: ["agent.context-report.v1"] }
        : summary;
    expect(await requestContextReport(exchange(reply("turned_off")), "crow", { part: "summary" })).toMatchObject({ ok: true });
    expect(await requestContextReport(exchange(reply("switched_off")), "crow", { part: "summary" })).toEqual({ ok: false, kind: "unavailable" });
});
