import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcProtocolError, ArcTransportError, createArcHostClient } from "../../src/host/arc-client.ts";

async function withServer(handler: (socket: Socket) => void, run: (path: string) => Promise<void>): Promise<void> {
    const dir = mkdtempSync(join(tmpdir(), "arc-tail-"));
    const path = join(dir, "socket");
    const server = createServer(handler);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
    try { await run(path); } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
        rmSync(dir, { recursive: true, force: true });
    }
}

function identity(): object {
    return { type: "host_identity", pid: 1, started_at: "2026-01-01T00:00:00Z", capabilities: ["arc.v1"] };
}

test("@core tail validates responses and distinguishes protocol failure", async () => {
    let result: unknown = { sequence: 4 };
    await withServer(socket => {
        socket.once("data", data => {
            const request = JSON.parse(data.toString());
            const reply = request.type === "host_identity" ? identity() : result === "protocol_error"
                ? { type: "protocol_error" } : { type: "arc_result", operation: request.type, request_id: request.request_id, result };
            socket.end(`${JSON.stringify(reply)}\n`);
        });
    }, async path => {
        const client = createArcHostClient(path);
        expect(await client.getEventTail()).toEqual({ sequence: 4 });
        for (const bad of [{ sequence: -1 }, { sequence: 1.5 }, {}, "protocol_error"]) {
            result = bad;
            await expect(client.getEventTail()).rejects.toBeInstanceOf(ArcProtocolError);
        }
    });
});

test("@core pre-aborted requests do not open sockets", async () => {
    let connections = 0;
    await withServer(socket => { connections++; socket.destroy(); }, async path => {
        const client = createArcHostClient(path);
        const controller = new AbortController();
        controller.abort();
        const options = { signal: controller.signal };
        await expect(client.status(options)).rejects.toBeInstanceOf(ArcTransportError);
        await expect(client.getEventTail(options)).rejects.toBeInstanceOf(ArcTransportError);
        await expect(client.resolveTaskRef("deck-1", options)).rejects.toBeInstanceOf(ArcTransportError);
        await expect(client.listEvents({}, options)).rejects.toBeInstanceOf(ArcTransportError);
        expect(connections).toBe(0);
    });
});

test("@core abort closes the active capability and operation sockets", async () => {
    for (const phase of ["probe", "operation"]) {
        let closed!: () => void;
        const peerClosed = new Promise<void>(resolve => { closed = resolve; });
        let received!: () => void;
        const peerReceived = new Promise<void>(resolve => { received = resolve; });
        await withServer(socket => {
            socket.once("data", data => {
                const request = JSON.parse(data.toString());
                if (phase === "operation" && request.type === "host_identity") {
                    socket.end(`${JSON.stringify(identity())}\n`);
                    return;
                }
                socket.once("close", closed);
                received();
            });
        }, async path => {
            const controller = new AbortController();
            const pending = createArcHostClient(path).getEventTail({ signal: controller.signal });
            await peerReceived;
            controller.abort();
            await expect(pending).rejects.toBeInstanceOf(ArcTransportError);
            await peerClosed;
        });
    }
});
