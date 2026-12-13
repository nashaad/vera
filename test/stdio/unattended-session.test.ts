import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { defaultSessionPath, SessionStore } from "../../src/store/session-store.ts";

type Frame = Record<string, unknown>;

for (const processWorker of [true, false]) {
    socketAndLoopbackTest(
        `an unattended stdio session answers its own questions and ends its turn (process worker ${processWorker})`,
        async () => {
            mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
            const home = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-unattended-"));
            const scratch = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-unattended-work-"));
            const workspace = join(scratch, "workspace");
            // Outside the workspace, so ask mode sends the write to a person's approval.
            const outside = join(scratch, "outside.txt");
            await mkdir(workspace);
            await writeFile(join(home, "pool.json"), JSON.stringify({
                models: { "stub/stub-model": { tools: true, name: "stub-model" } },
            }));
            let requests = 0;
            const stub = Bun.serve({
                hostname: "127.0.0.1", port: 0,
                fetch(request) {
                    if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
                    requests += 1;
                    const chunks = requests === 1
                        ? [chunk({
                            role: "assistant",
                            tool_calls: [{ index: 0, id: "call_question_1", type: "function", function: { name: "ask_user", arguments: JSON.stringify({ question: "Which map?", choices: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] }) } }],
                        }, "tool_calls")]
                        : requests === 2
                            ? [chunk({
                                role: "assistant",
                                tool_calls: [{ index: 0, id: "call_write_1", type: "function", function: { name: "write", arguments: JSON.stringify({ path: outside, content: "hello" }) } }],
                            }, "tool_calls")]
                            : [chunk({ role: "assistant", content: "Done." }, "stop")];
                    return new Response([...chunks, "data: [DONE]", ""].join("\n\n"), {
                        headers: { "content-type": "text/event-stream" },
                    });
                },
            });
            const host = await startResidentHost({
                home, processWorker, ...(processWorker ? { processWorkerCount: 1 } : {}), skipStartupDiscovery: true,
                config: {
                    schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
                    providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
                },
            });
            const previousHome = process.env.VERA_HOME;
            try {
                const child = Bun.spawn([
                    process.execPath, "clients/cli/main.ts", "stdio",
                    "--workspace", workspace,
                    "--permission-mode", "ask",
                    "--startup-profile", "bare",
                    "--unattended",
                ], { cwd: process.cwd(), env: { ...process.env, VERA_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
                const input = child.stdin as { write(value: string): unknown; end(): unknown };
                const frames = collect(child.stdout as ReadableStream<Uint8Array>, () => input.end());
                // The test never sends a ui_response: the host must answer every request itself.
                input.write(`${JSON.stringify({ type: "prompt", content: "Pick a map, then write a note." })}\n`);
                const received = await Promise.race([
                    frames,
                    Bun.sleep(30_000).then((): never => { throw new Error("Stdio turn did not end"); }),
                ]);
                expect(await child.exited).toBe(0);

                const questions = received.filter((frame) => frame.type === "ui_request" && requestOf(frame)?.type === "user_question");
                expect(questions).toHaveLength(1);
                expect(questions[0]).toMatchObject({ timeoutMs: 0 });
                const approvals = received.filter((frame) => frame.type === "ui_request" && requestOf(frame)?.type === "tool_approval");
                expect(approvals).toHaveLength(1);
                expect(approvals[0]).toMatchObject({ timeoutMs: 0 });
                const closed = received.filter((frame) => frame.type === "ui_request_closed").map((frame) => frame.requestId);
                expect(closed).toEqual(expect.arrayContaining([questions[0]!.requestId, approvals[0]!.requestId]));
                expect(received.some((frame) => frame.type === "turn_finished")).toBe(true);
                expect(requests).toBe(3);
                await expect(Bun.file(outside).exists()).resolves.toBe(false);

                process.env.VERA_HOME = home;
                const agentId = received.find((frame) => frame.type === "stdio_attached")?.agent_id;
                expect(typeof agentId).toBe("string");
                expect((await SessionStore.open(defaultSessionPath(agentId as string))).header.unattended).toEqual({});
            } finally {
                if (previousHome === undefined) delete process.env.VERA_HOME;
                else process.env.VERA_HOME = previousHome;
                await host.close();
                stub.stop(true);
                await rm(home, { recursive: true, force: true });
                await rm(scratch, { recursive: true, force: true });
            }
        },
        60_000,
    );
}

function requestOf(frame: Frame): { type?: unknown } | undefined {
    return typeof frame.request === "object" && frame.request !== null ? frame.request as { type?: unknown } : undefined;
}

function chunk(delta: Record<string, unknown>, finishReason: string): string {
    return `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", model: "stub-model", choices: [{ index: 0, delta, finish_reason: finishReason }] })}`;
}

async function collect(stream: ReadableStream<Uint8Array>, onFinished: () => void): Promise<Frame[]> {
    const frames: Frame[] = [];
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            const frame = JSON.parse(line) as Frame;
            frames.push(frame);
            if (frame.type === "turn_finished") onFinished();
        }
    }
    return frames;
}
