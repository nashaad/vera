import { mkdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { SessionStore, defaultSessionPath } from "../../src/store/session-store.ts";
import { startResidentHost } from "../../src/host/runtime.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";

socketAndLoopbackTest("stdio create flags are applied to the session the host creates", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-flags-"));
    const scratch = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-flags-work-"));
    const workspace = join(scratch, "workspace");
    const readRoot = join(scratch, "read");
    const writeRoot = join(scratch, "write");
    await mkdir(workspace);
    await mkdir(readRoot);
    await mkdir(writeRoot);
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
        home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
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
            "--permission-mode", "readonly",
            "--startup-profile", "bare",
            "--read-root", readRoot,
            "--write-root", writeRoot,
        ], {
            cwd: process.cwd(), env: { ...process.env, VERA_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
        });
        const input = child.stdin as { write(value: string): unknown; end(): unknown };
        const frames = collect(child.stdout as ReadableStream<Uint8Array>, () => input.end());
        input.write(`${JSON.stringify({ type: "prompt", content: "Say done." })}\n`);
        const received = await Promise.race([
            frames,
            Bun.sleep(20_000).then((): never => { throw new Error("Stdio did not finish"); }),
        ]);
        expect(await child.exited).toBe(0);
        const agentId = received.find((frame) => frame.type === "stdio_attached")?.agent_id;
        expect(typeof agentId).toBe("string");

        process.env.VERA_HOME = home;
        const stored = await SessionStore.open(defaultSessionPath(agentId as string));
        expect(stored.approvalMode()).toBe("readonly");
        expect(stored.header.contextAssemblyMode).toBe("bare");
        expect(stored.header.writeRoots).toEqual([realpathSync(writeRoot)]);
        expect(stored.header.readRoots).toEqual([realpathSync(readRoot)]);
        expect(realpathSync(stored.header.cwd)).toBe(realpathSync(workspace));

        const refused = Bun.spawn([
            process.execPath, "clients/cli/main.ts", "stdio", "--model", "not-in-library",
        ], {
            cwd: process.cwd(), env: { ...process.env, VERA_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
        });
        (refused.stdin as { end(): unknown }).end();
        const refusedErrors = await new Response(refused.stderr as ReadableStream<Uint8Array>).text();
        expect(await refused.exited).toBe(1);
        expect(refusedErrors).toContain("not-in-library is not in your model library");
    } finally {
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        await host.close();
        stub.stop(true);
        await rm(home, { recursive: true, force: true });
        await rm(scratch, { recursive: true, force: true });
    }
}, 60_000);

socketAndLoopbackTest("stdio --agent, --model and --effort are stored on the session the host creates", async () => {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-model-"));
    const scratch = await mkdtemp(join(tmpdir(), "vera-dev", "stdio-model-work-"));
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
    // Publishes a reasoning level for the stub model, so --effort has something to match.
    writeProviderCatalogSnapshot({
        schema_version: 2,
        provider: "stub",
        fetched_at: new Date().toISOString(),
        models: [{ id: "stub-model", label: "Stub model", levels: [{ id: "low", label: "Low" }] }],
    } as Parameters<typeof writeProviderCatalogSnapshot>[0], { cacheDir: join(home, "runtime", "cache") });
    await writeFile(join(home, "pool.json"), JSON.stringify({
        models: { "stub/stub-model": { tools: true, name: "stub-model" } },
    }));
    const host = await startResidentHost({
        home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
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
            "--agent", "explorer",
            "--model", "stub-model",
            "--effort", "low",
        ], {
            cwd: process.cwd(), env: { ...process.env, VERA_HOME: home }, stdin: "pipe", stdout: "pipe", stderr: "pipe",
        });
        const input = child.stdin as { write(value: string): unknown; end(): unknown };
        const frames = collect(child.stdout as ReadableStream<Uint8Array>, () => input.end());
        input.write(`${JSON.stringify({ type: "prompt", content: "Say done." })}\n`);
        const received = await Promise.race([
            frames,
            Bun.sleep(20_000).then((): never => { throw new Error("Stdio did not finish"); }),
        ]);
        const stderr = await new Response(child.stderr as ReadableStream<Uint8Array>).text();
        expect(await child.exited, stderr).toBe(0);
        const agentId = received.find((frame) => frame.type === "stdio_attached")?.agent_id;
        expect(typeof agentId).toBe("string");

        process.env.VERA_HOME = home;
        const stored = await SessionStore.open(defaultSessionPath(agentId as string));
        expect(stored.selectedAgent()?.name).toBe("explorer");
        expect(stored.modelSettings()?.model).toBe("stub-model");
        expect(stored.modelSettings()?.reasoningEffort).toBe("low");
    } finally {
        if (previousHome === undefined) delete process.env.VERA_HOME;
        else process.env.VERA_HOME = previousHome;
        await host.close();
        stub.stop(true);
        await rm(home, { recursive: true, force: true });
        await rm(scratch, { recursive: true, force: true });
    }
}, 60_000);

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
