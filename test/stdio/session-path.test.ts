import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { startResidentHost } from "../../src/host/runtime.ts";

for (const processWorker of [true, false]) {
    socketAndLoopbackTest(
        `stdio reports the session id and path on create, attach and resume (process worker ${processWorker})`,
        async () => {
            mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
            const home = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-session-path-"));
            const scratch = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-session-path-work-"));
            const workspace = join(scratch, "workspace");
            await mkdir(workspace);
            const stub = Bun.serve({
                hostname: "127.0.0.1", port: 0,
                fetch(request) {
                    if (!new URL(request.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
                    return new Response([
                        'data: {"id":"x","object":"chat.completion.chunk","model":"stub-model","choices":[{"index":0,"delta":{"role":"assistant","content":"Done."},"finish_reason":"stop"}]}',
                        "", "data: [DONE]", "",
                    ].join("\n"), { headers: { "content-type": "text/event-stream" } });
                },
            });
            const host = await startResidentHost({
                home, processWorker, ...(processWorker ? { processWorkerCount: 1 } : {}), skipStartupDiscovery: true,
                config: {
                    schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
                    providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
                },
            });
            const env = { ...process.env, VERA_HOME: home };
            try {
                const created = Bun.spawn([
                    process.execPath, "clients/cli/main.ts", "stdio",
                    "--workspace", workspace,
                    "--startup-profile", "bare",
                ], { cwd: process.cwd(), env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
                const input = created.stdin as { write(value: string): unknown; end(): unknown };
                const frames = collect(created.stdout as ReadableStream<Uint8Array>, () => input.end());
                input.write(`${JSON.stringify({ type: "prompt", content: "Say done." })}\n`);
                const received = await Promise.race([
                    frames,
                    Bun.sleep(20_000).then((): never => { throw new Error("Stdio did not finish"); }),
                ]);
                const createStderr = await new Response(created.stderr as ReadableStream<Uint8Array>).text();
                expect(await created.exited, createStderr).toBe(0);
                const attached = received.find((frame) => frame.type === "stdio_attached");
                expect(attached?.capabilities).toContain("agent.session-path.v1");
                const sessionId = attached?.session_id;
                const sessionPath = attached?.session_path;
                expect(typeof sessionId).toBe("string");
                expect((sessionPath as string).startsWith("/")).toBe(true);
                expect((sessionPath as string).endsWith(`${sessionId as string}.jsonl`)).toBe(true);

                const attachedFrame = await stdioFrameAfterClose([
                    process.execPath, "clients/cli/main.ts", "stdio", "--attach", sessionId as string,
                ], env);
                expect(attachedFrame?.session_id).toBe(sessionId);
                expect(attachedFrame?.session_path).toBe(sessionPath);

                const resumedFrame = await stdioFrameAfterClose([
                    process.execPath, "clients/cli/main.ts", "stdio", "--resume", sessionPath as string,
                ], env);
                expect(resumedFrame?.session_id).toBe(sessionId);
                expect(resumedFrame?.session_path).toBe(sessionPath);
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

async function stdioFrameAfterClose(argv: string[], env: Record<string, string | undefined>): Promise<Record<string, unknown> | undefined> {
    const child = Bun.spawn(argv, { cwd: process.cwd(), env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    (child.stdin as { end(): unknown }).end();
    const output = await new Response(child.stdout as ReadableStream<Uint8Array>).text();
    const stderr = await new Response(child.stderr as ReadableStream<Uint8Array>).text();
    expect(await child.exited, stderr).toBe(0);
    return output
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .find((frame) => frame.type === "stdio_attached");
}

async function collect(stream: ReadableStream<Uint8Array>, onFinished: () => void): Promise<Record<string, unknown>[]> {
    const frames: Record<string, unknown>[] = [];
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
