import { mkdirSync } from "node:fs";
import { expect } from "bun:test";
import { createConnection } from "node:net";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { attachAgent, type AttachedAgentClient } from "../../src/host/attached-client.ts";
import { requestExtensionThroughHost } from "../../src/host/extension-request-client.ts";
import { requestStartProjectCoordinator } from "../../src/host/protocol.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import type { JsonValue } from "../../src/sdk/json.ts";
import { defaultSessionDirectory } from "../../src/store/session-store.ts";
import { readPoolWorkerPids } from "../support/pool-worker-pids.ts";
import { socketAndLoopbackTest } from "../support/socket-probe.ts";

// A pooled worker must ask the host to mark a carried report, because the host owns the cursor file.
socketAndLoopbackTest("@core a pooled worker routes a carried report mark to the host cursor store", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "h7-carried-"));
    const webRoot = join(home, "web");
    const work = join(home, "work");
    const marked = Promise.withResolvers<void>();
    const reportFiled = Promise.withResolvers<void>();
    const stub = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            if (!new URL(request.url).pathname.endsWith("/chat/completions")) {
                return new Response("not found", { status: 404 });
            }
            const body = await request.text();
            const decoded = JSON.parse(body) as {
                messages?: Array<{
                    role?: string;
                    content?: unknown;
                    tool_calls?: Array<{ function?: { name?: string } }>;
                }>;
                tools?: Array<{ function?: { name?: string } }>;
            };
            const messages = decoded.messages ?? [];
            const toolNames = new Set((decoded.tools ?? []).map((tool) => tool.function?.name));
            const calls = messages.flatMap((message) => message.tool_calls ?? [])
                .map((call) => call.function?.name);
            let delta: Record<string, unknown>;
            if (toolNames.has("start_thread")) {
                if (!calls.includes("start_thread")) {
                    delta = {
                        role: "assistant",
                        tool_calls: [{
                            index: 0, id: "start", type: "function",
                            function: {
                                name: "start_thread",
                                arguments: JSON.stringify({ title: "Crow fix", brief: "Fix the crow." }),
                            },
                        }],
                    };
                } else {
                    // Keep the coordinator busy until the worker's mark reaches the host.
                    await Promise.race([marked.promise, Bun.sleep(8_000)]);
                    delta = { role: "assistant", content: "The thread has the crow." };
                }
            } else {
                // Hold the thread's turn open until the test has filed its report.
                await Promise.race([reportFiled.promise, Bun.sleep(8_000)]);
                delta = { role: "assistant", content: "The crow is fixed." };
            }
            const chunk = {
                id: "stub", object: "chat.completion.chunk", model: "stub-model",
                choices: [{
                    index: 0, delta,
                    finish_reason: delta.tool_calls === undefined ? "stop" : "tool_calls",
                }],
            };
            return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
                headers: { "content-type": "text/event-stream" },
            });
        },
    });
    let host: Awaited<ReturnType<typeof startResidentHost>> | undefined;
    let client: AttachedAgentClient | undefined;
    let workerPids: number[] = [];
    try {
        await Promise.all([mkdir(webRoot), mkdir(work)]);
        await Promise.all([
            writeFile(join(webRoot, "index.html"), "<!doctype html><title>Vera</title>"),
            writeFile(join(webRoot, "main.js"), ""),
            writeFile(join(webRoot, "styles.css"), ""),
        ]);
        host = await startResidentHost({
            home, webRoot, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask",
                curated_models_url: "", experimental: { projects: true },
                providers: {
                    stub: {
                        protocol: "openai-chat",
                        base_url: `http://127.0.0.1:${stub.port}/v1`,
                        credential: "none",
                    },
                },
            },
        });
        workerPids = await readPoolWorkerPids(home);
        const socket = host.server.socketPath;
        const projects = (name: string, payload: JsonValue) =>
            requestExtensionThroughHost(socket, "vera.projects", name, payload, AbortSignal.timeout(10_000));
        const project = await projects("create", { title: "Crow chart", folders: [work] }) as { id: string };
        const ready = await requestStartProjectCoordinator(socket, project.id);
        expect(ready?.type).toBe("agent_ready");
        if (ready?.type !== "agent_ready") throw new Error("The coordinator did not start.");
        const coordinatorId = ready.agent_id;
        const cursorPath = join(home, "runtime", "project-context", `${coordinatorId}.json`);
        const location = await locateAgent(socket, coordinatorId);
        client = await attachAgent({ socketPath: location.socket_path, agentId: coordinatorId });
        expect((await client.receive()).type).toBe("history");
        await client.send({ type: "prompt", content: "Start a thread to fix the crow." });

        const thread = await waitFor(async () => {
            const record = await projects("get", { id: project.id }) as {
                sessions: Array<{ id: string; role: string }>;
            };
            return record.sessions.find((session) => session.role === "thread");
        });
        const threadId = thread.id;
        // File the report inside the thread's turn, as a thread does when it calls report_thread.
        await waitFor(async () => {
            const text = await readFile(join(defaultSessionDirectory(home), `${threadId}.jsonl`), "utf8")
                .catch(() => undefined);
            return text?.includes("Fix the crow.") === true ? true : undefined;
        }, 5_000);
        await projects("report-thread", {
            project_id: project.id,
            session_id: threadId,
            status: "done",
            summary: "Crow fixed.",
        });
        reportFiled.resolve();

        const markReached = waitFor(async () => {
            const text = await readFile(cursorPath, "utf8").catch(() => undefined);
            return text === undefined ? undefined : carriedReportAt(text);
        });
        void markReached.then(() => marked.resolve(), () => undefined);

        const coordinatorPath = join(defaultSessionDirectory(home), `${coordinatorId}.jsonl`);
        await waitFor(async () => {
            const text = await readFile(coordinatorPath, "utf8").catch(() => undefined);
            return text?.includes("Report: done, Crow fixed.") === true;
        });
        expect(await markReached).toBeGreaterThan(1_000_000_000_000);
        const cursor = JSON.parse(await readFile(cursorPath, "utf8")) as {
            projects: Record<string, Record<string, { reportAt?: number }>>;
        };
        expect(cursor.projects[project.id]?.[threadId]?.reportAt).toBeGreaterThan(1_000_000_000_000);

        // A report filed after the thread's turn has ended is not carried by that wake, so the feeder adds it.
        // Waiting for that second injection is the observable that the feeder ran; the first
        // "reported done:" line must be the later report, not a repeat of the carried one.
        await projects("report-thread", {
            project_id: project.id,
            session_id: threadId,
            status: "done",
            summary: "Crow checked.",
        });
        await client.send({ type: "prompt", content: "Any news on the crow?" });
        await waitFor(async () => {
            const text = await readFile(coordinatorPath, "utf8").catch(() => undefined);
            return text?.includes("reported done:") === true && text?.includes("Crow checked.") === true;
        });
        const raw = await readFile(coordinatorPath, "utf8");
        // The wake carried the first report; catch-up repeated it only if an earlier line appears.
        expect(raw).toContain("Report: done, Crow fixed.");
        expect(raw.match(/reported done:/g) ?? []).toHaveLength(1);
        const injected = raw.split("\n").find((line) => line.includes("reported done:")) ?? "";
        expect(injected).toContain("Crow fix");
        expect(injected).toContain("Crow checked.");
        // The host owns the only cursor store; a worker must not write one its own copy would reach.
        expect(await projectContextPaths(home)).toEqual([join(home, "runtime", "project-context")]);
        expect(await readdir(join(home, "runtime", "project-context"))).toEqual([`${coordinatorId}.json`]);
    } finally {
        client?.close();
        await host?.close();
        stub.stop(true);
        try {
            for (const pid of workerPids) expect(() => process.kill(pid, 0)).toThrow();
        } finally {
            await rm(home, { recursive: true, force: true });
        }
    }
}, 45_000);

function carriedReportAt(text: string): number | undefined {
    const parsed = JSON.parse(text) as {
        projects?: Record<string, Record<string, { reportAt?: number }>>;
    };
    let found: number | undefined;
    for (const threads of Object.values(parsed.projects ?? {})) {
        for (const cursor of Object.values(threads)) {
            if (typeof cursor.reportAt === "number" && cursor.reportAt > 1_000_000_000_000
                && (found === undefined || cursor.reportAt > found)) {
                found = cursor.reportAt;
            }
        }
    }
    return found;
}

async function waitFor<T>(check: () => Promise<T | undefined>, timeoutMs = 12_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await check();
        if (value !== undefined && value !== false && value !== null) return value;
        await Bun.sleep(25);
    }
    throw new Error("Timed out waiting for the pooled project flow.");
}

// Every path under the home whose name mentions project context; only the host store may appear.
async function projectContextPaths(root: string): Promise<string[]> {
    const found: string[] = [];
    const visit = async (directory: string): Promise<void> => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
            const path = join(directory, entry.name);
            if (entry.name.startsWith("project-context")) found.push(path);
            if (entry.isDirectory()) await visit(path);
        }
    };
    await visit(root);
    return found;
}

function locateAgent(socketPath: string, agentId: string): Promise<{ socket_path: string }> {
    return new Promise((resolve, reject) => {
        const socket = createConnection(socketPath);
        let buffered = "";
        socket.setEncoding("utf8");
        socket.once("connect", () => socket.write(`${JSON.stringify({ type: "locate_agent", agent_id: agentId })}\n`));
        socket.once("error", reject);
        socket.on("data", (chunk: string) => {
            buffered += chunk;
            const newline = buffered.indexOf("\n");
            if (newline === -1) return;
            const reply = JSON.parse(buffered.slice(0, newline)) as { type: string; socket_path?: string };
            socket.destroy();
            if (reply.type === "agent_location" && reply.socket_path !== undefined) {
                resolve({ socket_path: reply.socket_path });
            } else {
                reject(new Error(`locate_agent failed: ${reply.type}`));
            }
        });
    });
}
