import { expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { closeAgentThroughHost } from "../../src/host/agent-close-client.ts";
import { listAgentsThroughHost } from "../../src/host/agent-list-client.ts";
import { createAgentThroughHost } from "../../src/host/agent-start-client.ts";
import { reportClosedMembers } from "../../src/host/agent-registry/lifecycle.ts";
import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { startResidentHost, type ResidentHost } from "../../src/host/runtime.ts";
import { setSessionArchivedThroughHost } from "../../src/host/session-archive-client.ts";
import { readSessionSeed } from "../../src/host/agent-registry/helpers.ts";
import { WorkerSessionStore } from "../../src/host/worker/session.ts";
import { readSessionMetadata, readSessionName, sessionNamePath } from "../../src/store/session-metadata.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

const reply = "The crow found the map. ".repeat(4_000);
const title = "The crow's renamed map";

const cases = [
    { transition: "park", pool: false },
    { transition: "close", pool: false },
    { transition: "close", pool: true },
] as const;

for (const { transition, pool } of cases) {
    socketAndLoopbackTest(`@core renamed large session remains listed after ${transition} and restart, pool=${pool}`, async () => {
        const home = await mkdtemp(join(tmpdir(), "vri-"));
        let server: ReturnType<typeof Bun.serve> | undefined;
        let host: ResidentHost | undefined;
        let client: AttachedAgentClient | undefined;
        try {
            server = Bun.serve({
                hostname: "127.0.0.1",
                port: 0,
                fetch(request) {
                    if (!new URL(request.url).pathname.endsWith("/chat/completions")) {
                        return new Response("not found", { status: 404 });
                    }
                    const chunk = {
                        id: "crow", object: "chat.completion.chunk", model: "stub-model",
                        choices: [{ index: 0, delta: { role: "assistant", content: reply }, finish_reason: "stop" }],
                        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                    };
                    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
                        headers: { "content-type": "text/event-stream" },
                    });
                },
            });
            const options = {
                home,
                skipStartupDiscovery: true,
                ...(pool ? { processWorker: true, processWorkerCount: 1 } : {}),
                config: {
                    schema_version: 1 as const,
                    provider: "stub",
                    model: "stub-model",
                    approval_mode: "auto" as const,
                    curated_models_url: "",
                    providers: { stub: { protocol: "openai-chat" as const, base_url: `http://127.0.0.1:${server.port}/v1`, credential: "none" as const } },
                },
            };
            host = await startResidentHost(options);
            const socket = host.server.socketPath;
            const created = await createAgentThroughHost(socket, home);
            client = await attachAgent({ socketPath: socket, agentId: created.id });
            expect((await client.receive(AbortSignal.timeout(5_000))).type).toBe("history");
            await client.send({ type: "prompt", content: "Where is the crow's map?" });
            while ((await client.receive(AbortSignal.timeout(15_000))).type !== "turn_finished") {}
            await client.send({ type: "update_session_name", requestId: "rename", name: title });
            const archive = pool ? setSessionArchivedThroughHost(socket, created.id, true) : undefined;
            let response;
            do {
                response = await client.receive(AbortSignal.timeout(5_000));
            } while (response.type !== "session_name" && response.type !== "session_name_rejected");
            expect(response.type).toBe("session_name");
            if (archive !== undefined) expect(await archive).toBe(true);
            const live = (await listAgentsThroughHost(socket)).find((row) => row.id === created.id);
            expect(live?.title).toBe(title);
            if (!pool) expect(host.registry.find(created.id)).toBeDefined();
            expect(live?.session_path).toBeDefined();
            if (pool) {
                expect(await readSessionName(live!.session_path)).toBe(title);
                expect(await readSessionMetadata(live!.session_path)).toEqual({ archived: true });
            }
            expect((await stat(live!.session_path)).size).toBeGreaterThan(64 * 1024);
            await client.detach();
            client.close();
            client = undefined;

            if (transition === "park") {
                const closed = await host.registry.parkExpiredIdle(Date.now() + 11 * 60_000);
                expect(closed.map((member) => member.id)).toContain(created.id);
                await reportClosedMembers(host.registry, closed);
            } else {
                expect(await closeAgentThroughHost(socket, created.id)).toEqual({ status: "closed", sessionRetained: true });
            }
            if (!pool) expect(host.registry.find(created.id)).toBeUndefined();
            const stored = (await listAgentsThroughHost(socket)).find((row) => row.id === created.id);
            expect(stored?.title).toBe(title);
            expect(stored?.session_path).toBe(live?.session_path);

            await closeHost(host);
            host = undefined;
            host = await startResidentHost(options);
            if (!pool) expect(host.registry.find(created.id)).toBeUndefined();
            const restarted = (await listAgentsThroughHost(host.server.socketPath)).find((row) => row.id === created.id);
            expect(restarted?.title).toBe(title);
            expect(restarted?.session_path).toBe(live?.session_path);
        } finally {
            client?.close();
            try {
                if (host !== undefined) await closeHost(host);
            } finally {
                server?.stop(true);
                await rm(home, { recursive: true, force: true });
            }
        }
    }, 30_000);
}

socketAndLoopbackTest("@core a failed rename index write is rejected and can be retried", async () => {
    const home = await mkdtemp(join(tmpdir(), "vri-fail-"));
    let host: ResidentHost | undefined;
    let client: AttachedAgentClient | undefined;
    try {
        host = await startResidentHost({
            home,
            skipStartupDiscovery: true,
            config: {
                schema_version: 1,
                provider: "stub",
                model: "stub-model",
                approval_mode: "auto",
                curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
            },
        });
        const socket = host.server.socketPath;
        const created = await createAgentThroughHost(socket, home);
        const store = host.registry.agents.get(created.id)!.store;
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "x".repeat(100_000) }] });
        const metadataPath = sessionNamePath(store.path);
        await mkdir(metadataPath);
        client = await attachAgent({ socketPath: socket, agentId: created.id });
        expect((await client.receive(AbortSignal.timeout(5_000))).type).toBe("history");
        await client.send({ type: "update_session_name", requestId: "failed", name: "First attempt" });
        let response;
        do {
            response = await client.receive(AbortSignal.timeout(5_000));
        } while (response.type !== "session_name" && response.type !== "session_name_rejected");
        expect(response).toMatchObject({ type: "session_name_rejected", requestId: "failed", reason: "unavailable" });
        expect(store.name()).toBe("First attempt");

        await rm(metadataPath, { recursive: true });
        await client.send({ type: "update_session_name", requestId: "retry", name: title });
        do {
            response = await client.receive(AbortSignal.timeout(5_000));
        } while (response.type !== "session_name" && response.type !== "session_name_rejected");
        expect(response).toMatchObject({ type: "session_name", requestId: "retry", name: title });
        await client.detach();
        client.close();
        client = undefined;
        expect(await closeAgentThroughHost(socket, created.id)).toEqual({ status: "closed", sessionRetained: true });
        expect((await listAgentsThroughHost(socket)).find((row) => row.id === created.id)?.title).toBe(title);
    } finally {
        client?.close();
        try {
            if (host !== undefined) await closeHost(host);
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    }
}, 30_000);

test("@core a virtual worker rename materializes on the host before indexing", async () => {
    const home = await mkdtemp(join(tmpdir(), "vri-virtual-"));
    try {
        const host = await SessionStore.create(join(home, "session.jsonl"), {
            sessionId: "crow", cwd: home, deferFile: true,
        });
        const worker = WorkerSessionStore.seed(host.path, { ...host.header });
        worker.applyCommittedLines(1);
        worker.setAppender(async (record) => {
            expect(await stat(host.path).then(() => true, () => false)).toBe(false);
            expect(await stat(sessionNamePath(host.path)).then(() => true, () => false)).toBe(false);
            return host.appendForeignRecord(record);
        });
        await worker.appendName(title);
        expect(host.isMaterialized()).toBe(true);
        expect(await readSessionName(host.path)).toBe(title);
        expect(await readSessionMetadata(host.path)).toEqual({ archived: false });
        expect(await worker.readRecord(1)).toMatchObject({ type: "session_name", name: title });
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

test("@core a worker process relays names without rewriting the host sidecar", async () => {
    const root = await mkdtemp(join(tmpdir(), "vera-rename-worker-process-"));
    const path = join(root, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "worker-process", cwd: root });
    await store.appendMessage({ role: "user", content: [{ type: "text", text: "first map" }] });
    const fixture = join(import.meta.dir, "fixtures", "worker-rename-index.ts");
    const child = Bun.spawn([process.execPath, fixture, path], {
        cwd: root,
        env: { ...process.env, HOME: root, VERA_HOME: root },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
    });
    const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const stderr = new Response(child.stderr).text();
    let didExit = false;
    let inputClosed = false;
    const exited = child.exited.then((code) => {
        didExit = true;
        return code;
    });
    const deadline = setTimeout(() => {
        if (!didExit) child.kill();
    }, 5_000);
    try {
        let output = "";
        while (!output.includes("\n")) {
            const part = await reader.read();
            if (part.done) throw new Error(`Worker exited before its name record: ${await stderr}`);
            output += part.value;
        }
        const record = JSON.parse(output.slice(0, output.indexOf("\n"))) as Record<string, unknown>;
        expect(record.type).toBe("session_name");
        const line = await store.appendForeignRecord(record);
        await store.setArchived(true);
        const metadataPath = sessionNamePath(path);
        const hostInode = statSync(metadataPath).ino;
        child.stdin.write(`${line}\n`);
        child.stdin.end();
        inputClosed = true;
        expect({ code: await exited, stderr: await stderr }).toEqual({ code: 0, stderr: "" });
        expect(() => process.kill(child.pid, 0)).toThrow();
        expect(statSync(metadataPath).ino).toBe(hostInode);
        expect(JSON.parse(readFileSync(metadataPath, "utf8"))).toEqual({ name: "Worker map" });
        expect(await readSessionMetadata(path)).toEqual({ archived: true });
        await store.appendName("Host map");
        expect(JSON.parse(readFileSync(metadataPath, "utf8"))).toEqual({ name: "Host map" });
    } finally {
        clearTimeout(deadline);
        if (!inputClosed) child.stdin.end();
        if (!didExit) child.kill();
        await exited;
        reader.releaseLock();
        await rm(root, { recursive: true, force: true });
    }
}, 10_000);

test("@core worker rename does not rewrite the host sidecar after the relay", async () => {
    const home = await mkdtemp(join(tmpdir(), "vri-relay-"));
    try {
        const host = await SessionStore.create(join(home, "session.jsonl"), { sessionId: "crow", cwd: home });
        const seed = await readSessionSeed(host.path);
        const worker = WorkerSessionStore.seed(host.path, seed.header);
        worker.applyCommittedLines(seed.lineCount);
        let hostWriteInode: number | undefined;
        worker.setAppender(async (record) => {
            const line = await host.appendForeignRecord(record);
            expect(await readSessionName(host.path)).toBe(title);
            await host.setArchived(true);
            expect(await readSessionName(host.path)).toBe(title);
            expect(await readSessionMetadata(host.path)).toEqual({ archived: true });
            hostWriteInode = (await stat(sessionNamePath(host.path))).ino;
            return line;
        });
        await worker.appendName(title);
        expect(hostWriteInode).toBeDefined();
        expect((await stat(sessionNamePath(host.path))).ino).toBe(hostWriteInode!);
        expect(await readSessionName(host.path)).toBe(title);
        expect(await readSessionMetadata(host.path)).toEqual({ archived: true });
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

async function closeHost(host: ResidentHost): Promise<void> {
    const pids = [...(host.workerStopPids?.() ?? []), ...(host.pageServerPid === undefined ? [] : [host.pageServerPid])];
    await host.close();
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
}
