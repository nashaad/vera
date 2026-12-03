import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcProtocolError, createArcHostClient } from "../../src/host/arc-client.ts";

test("host client validates recent session replies", async () => {
    const root = mkdtempSync(join(tmpdir(), "arc-recent-"));
    const path = join(root, "host.sock");
    let result: unknown = null;
    const server = createServer((socket) => {
        let buffer = "";
        socket.setEncoding("utf8");
        socket.on("data", (chunk: string) => {
            buffer += chunk;
            if (!buffer.includes("\n")) return;
            const request = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
            const response = request.type === "host_identity"
                ? { type: "host_identity", pid: 1, started_at: "2026-01-01T00:00:00.000Z", capabilities: ["arc.v1"] }
                : { type: "arc_result", operation: request.type, request_id: request.request_id, result };
            socket.end(`${JSON.stringify(response)}\n`);
        });
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    try {
        const client = createArcHostClient(path);
        expect(await client.getRecentTaskSession("mbp-1")).toBeNull();
        result = { source: "project", sessionId: "s", lastAt: "now", workspace: "/work" };
        expect(await client.getRecentTaskSession("mbp-1")).toEqual({ source: "project", sessionId: "s", lastAt: "now", workspace: "/work" });
        result = { source: "task", sessionId: "s", lastAt: "now", workspace: null };
        expect(await client.getRecentTaskSession("mbp-1")).toEqual({ source: "task", sessionId: "s", lastAt: "now", workspace: null });
        for (const invalid of [{}, { source: "task", sessionId: "s", lastAt: "now" },
            { source: "other", sessionId: "s", lastAt: "now", workspace: null },
            { source: "task", sessionId: "s", lastAt: "now", workspace: 3 }]) {
            result = invalid;
            await expect(client.getRecentTaskSession("mbp-1")).rejects.toBeInstanceOf(ArcProtocolError);
        }
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(root, { recursive: true, force: true });
    }
});
