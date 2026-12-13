import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { startResidentHost } from "../../src/host/runtime.ts";

const LARGE_FILE_BYTES = 80 * 1_024;

for (const processWorker of [true, false]) {
    socketAndLoopbackTest(
        `stdio pairs tool call ids, final text, output, request ids and truncation (process worker ${processWorker})`,
        async () => {
            mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
            const home = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-facts-"));
            const scratch = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-facts-work-"));
            const workspace = join(scratch, "workspace");
            await mkdir(workspace);
            await writeFile(join(workspace, "big.txt"), "x".repeat(LARGE_FILE_BYTES));
            let requests = 0;
            const stub = Bun.serve({
                hostname: "127.0.0.1", port: 0,
                fetch(request) {
                    if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
                    requests += 1;
                    const chunks = requests > 1
                        ? [chunk({ role: "assistant", content: "{\"gold\":3}" }, "stop")]
                        : [chunk({
                            role: "assistant",
                            tool_calls: [{ index: 0, id: "call_read_1", type: "function", function: { name: "read", arguments: "{\"path\":\"big.txt\"}" } }],
                        }, "tool_calls")];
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
            try {
                const child = Bun.spawn([
                    process.execPath, "clients/cli/main.ts", "stdio",
                    "--workspace", workspace,
                    "--startup-profile", "bare",
                ], { cwd: process.cwd(), env: { ...process.env, VERA_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
                const input = child.stdin as { write(value: string): unknown; end(): unknown };
                const seen: Record<string, unknown>[] = [];
                const frames = collect(child.stdout as ReadableStream<Uint8Array>, () => input.end(), seen);
                input.write(`${JSON.stringify({
                    type: "prompt", content: "Read the file.", requestId: "req-headless-1",
                    outputSchema: { type: "object", properties: { gold: { type: "integer" } }, required: ["gold"] },
                })}\n`);
                const received = await Promise.race([
                    frames,
                    Bun.sleep(30_000).then((): never => { throw new Error(`Stdio did not finish: ${JSON.stringify(seen.map((f) => f.type))}`); }),
                ]);
                const stderr = await new Response(child.stderr as ReadableStream<Uint8Array>).text();
                expect(await child.exited, stderr).toBe(0);

                const started = received.find((frame) => frame.type === "tool_started");
                const finished = received.find((frame) => frame.type === "tool_finished");
                const turn = received.find((frame) => frame.type === "turn_finished");
                expect(started?.toolCallId).toBe("call_read_1");
                expect(finished?.toolCallId).toBe("call_read_1");
                const truncation = finished?.truncation as { originalBytes: number; retainedBytes: number } | undefined;
                expect(truncation?.originalBytes).toBeGreaterThan(LARGE_FILE_BYTES);
                expect(truncation?.retainedBytes).toBeLessThan(truncation?.originalBytes ?? 0);
                expect(turn?.finalText).toBe("{\"gold\":3}");
                expect(turn?.output).toEqual({ gold: 3 });
                expect(turn?.requestId).toBe("req-headless-1");
                expect(turn?.joinedRequestIds).toBeUndefined();
            } finally {
                await host.close();
                stub.stop(true);
                await rm(home, { recursive: true, force: true });
                await rm(scratch, { recursive: true, force: true });
            }
        },
        60_000,
    );
}

function chunk(delta: Record<string, unknown>, finishReason: string): string {
    return `data: ${JSON.stringify({
        id: "x", object: "chat.completion.chunk", model: "stub-model",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}`;
}

async function collect(stream: ReadableStream<Uint8Array>, onFinished: () => void, frames: Record<string, unknown>[] = []): Promise<Record<string, unknown>[]> {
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
            const frame = JSON.parse(line) as Record<string, unknown>;
            frames.push(frame);
            if (frame.type === "turn_finished") onFinished();
        }
    }
    return frames;
}
