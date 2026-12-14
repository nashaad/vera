import { mkdirSync, realpathSync, existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { socketAndLoopbackTest } from "../support/socket-probe.ts";
import { SessionStore, defaultSessionPath } from "../../src/store/session-store.ts";

interface Fixture {
    readonly root: string;
    readonly home: string;
    readonly veraHome: string;
    readonly target: string;
    readonly bunCache: string;
    readonly stop: () => void;
}

socketAndLoopbackTest("stdio --home keeps the host, session, and config in that home and writes nothing to HOME or VERA_HOME", async () => {
    const fixture = await fixtureWithStub();
    const env = childEnv(fixture);
    const beforeHome = await listTree(fixture.home);
    const beforeVeraHome = await listTree(fixture.veraHome);
    let agentId: string | undefined;
    try {
        const child = Bun.spawn([process.execPath, "clients/cli/main.ts", "stdio", "--home", fixture.target], {
            cwd: process.cwd(), env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
        });
        const input = child.stdin as { write(value: string): unknown; end(): unknown };
        const frames = collect(child.stdout as ReadableStream<Uint8Array>, () => input.end());
        input.write(`${JSON.stringify({ type: "prompt", content: "Say done." })}\n`);
        const received = await Promise.race([
            frames,
            Bun.sleep(30_000).then((): never => { throw new Error("Stdio did not finish"); }),
        ]);
        expect(await child.exited).toBe(0);
        agentId = received.find((frame) => frame.type === "stdio_attached")?.agent_id as string | undefined;
        expect(typeof agentId).toBe("string");

        const targetTree = await listTree(fixture.target);
        expect(targetTree.some((path) => path.endsWith(`${agentId}.jsonl`))).toBe(true);
        expect(await listTree(fixture.home)).toEqual(beforeHome);
        expect(await listTree(fixture.veraHome)).toEqual(beforeVeraHome);

        const previous = process.env.VERA_HOME;
        process.env.VERA_HOME = fixture.target;
        try {
            const stored = await SessionStore.open(defaultSessionPath(agentId as string));
            expect(stored.header.cwd.length).toBeGreaterThan(0);
        } finally {
            if (previous === undefined) delete process.env.VERA_HOME;
            else process.env.VERA_HOME = previous;
        }
    } finally {
        await stopProcessesUnder(fixture.target);
        fixture.stop();
        await rm(fixture.root, { recursive: true, force: true });
    }
}, 60_000);

socketAndLoopbackTest("stdio --home with an empty value exits 1 and creates nothing", async () => {
    const fixture = await fixtureWithStub();
    const env = childEnv(fixture);
    const beforeHome = await listTree(fixture.home);
    const beforeVeraHome = await listTree(fixture.veraHome);
    try {
        const child = Bun.spawn([process.execPath, "clients/cli/main.ts", "stdio", "--home", ""], {
            cwd: process.cwd(), env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
        });
        (child.stdin as { end(): unknown }).end();
        const errors = await new Response(child.stderr as ReadableStream<Uint8Array>).text();
        expect(await child.exited).toBe(1);
        expect(errors).toContain("--home needs a value");
        expect(await listTree(fixture.home)).toEqual(beforeHome);
        expect(await listTree(fixture.veraHome)).toEqual(beforeVeraHome);
        expect(await listTree(fixture.target)).toEqual(["config.json"]);
    } finally {
        fixture.stop();
        await rm(fixture.root, { recursive: true, force: true });
    }
}, 60_000);

socketAndLoopbackTest("a relative stdio --home resolves against the working directory", async () => {
    const fixture = await fixtureWithStub();
    const work = join(fixture.root, "work");
    await mkdir(work, { recursive: true });
    const env = childEnv(fixture);
    const resolved = join(realpathSync(work), "rel-home");
    try {
        const child = Bun.spawn([process.execPath, join(process.cwd(), "clients/cli/main.ts"), "stdio", "--home", "rel-home"], {
            cwd: work, env, stdin: "pipe", stdout: "pipe", stderr: "pipe",
        });
        const input = child.stdin as { write(value: string): unknown; end(): unknown };
        const frames = collect(child.stdout as ReadableStream<Uint8Array>, () => input.end());
        input.write(`${JSON.stringify({ type: "prompt", content: "Say done." })}\n`);
        const received = await Promise.race([
            frames,
            Bun.sleep(30_000).then((): never => { throw new Error("Stdio did not finish"); }),
        ]);
        expect(await child.exited).toBe(0);
        const agentId = received.find((frame) => frame.type === "stdio_attached")?.agent_id as string | undefined;
        expect((await listTree(resolved)).some((path) => path.endsWith(`${agentId}.jsonl`))).toBe(true);
        expect(existsSync(join(work, "rel-home"))).toBe(true);
    } finally {
        await stopProcessesUnder(resolved);
        fixture.stop();
        await rm(fixture.root, { recursive: true, force: true });
    }
}, 60_000);

async function fixtureWithStub(): Promise<Fixture> {
    mkdirSync(join(tmpdir(), "vera-dev"), { recursive: true });
    const root = await mkdtemp(join(tmpdir(), "vera-dev", "home-flag-"));
    const home = join(root, "a");
    const veraHome = join(root, "b");
    const target = join(root, "c");
    await mkdir(home, { recursive: true });
    await mkdir(veraHome, { recursive: true });
    await mkdir(target, { recursive: true });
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
    const config = {
        schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "",
        providers: { stub: { protocol: "openai-chat", base_url: `http://127.0.0.1:${stub.port}/v1`, credential: "none" } },
    };
    await writeFile(join(target, "config.json"), JSON.stringify(config));
    return { root, home, veraHome, target, bunCache: join(root, "bun-cache"), stop: () => stub.stop(true) };
}

// VERA_DEV_INSTANCE keeps the child from resolving an installed release under HOME, so HOME stays empty.
function childEnv(fixture: Fixture): Record<string, string | undefined> {
    return {
        ...process.env,
        HOME: fixture.home,
        VERA_HOME: fixture.veraHome,
        VERA_DEV_INSTANCE: "home-flag-test dev",
        // Bun's own transpiler cache, kept out of the three homes under test.
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: fixture.bunCache,
    };
}

// Lists every entry under a directory, relative to it. A missing directory lists as empty.
// The dev-instance pointer lives at HOME/.vera-dev by design (src/dev-instances.ts) and is excluded,
// as is HOME/Library, where Bun's transpiler cache lands.
async function listTree(dir: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (current: string): Promise<void> => {
        for (const entry of await readdir(current, { withFileTypes: true })) {
            const full = join(current, entry.name);
            if (current === dir && entry.name === ".vera-dev") continue;
            // macOS cache folder: Bun's runtime transpiler cache is written by a Bun child that does not carry the override.
            if (current === dir && entry.name === "Library") continue;
            found.push(relative(dir, full));
            if (entry.isDirectory()) await walk(full);
        }
    };
    if (existsSync(dir)) await walk(dir);
    return found.sort();
}

// Stops the resident host recorded under the home, then every process whose command line names the home.
async function stopProcessesUnder(home: string): Promise<void> {
    const lockPath = join(home, "runtime", "host.json");
    if (existsSync(lockPath)) {
        const record = JSON.parse(await Bun.file(lockPath).text()) as { pid?: number };
        if (typeof record.pid === "number" && record.pid > 0) {
            try { process.kill(record.pid, "SIGTERM"); } catch { /* already gone */ }
        }
    }
    const pids = async (): Promise<number[]> => {
        const proc = Bun.spawn(["pgrep", "-f", home], { stdout: "pipe", stderr: "ignore" });
        const text = await new Response(proc.stdout as ReadableStream<Uint8Array>).text();
        await proc.exited;
        return text.split("\n").map((line) => Number(line.trim())).filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
    };
    for (const pid of await pids()) {
        try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
    }
    for (let attempt = 0; attempt < 50 && (await pids()).length > 0; attempt += 1) {
        await Bun.sleep(100);
    }
    for (const pid of await pids()) {
        try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
    }
    expect(await pids()).toEqual([]);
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
