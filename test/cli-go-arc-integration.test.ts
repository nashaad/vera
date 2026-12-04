import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { print } from "../clients/cli/arc.ts";
import { runCli } from "../clients/cli/main.ts";
import { createArcHostClient } from "../src/host/arc-client.ts";
import { requestHostIdentity } from "../src/host/protocol.ts";
import { sourceTestHome } from "./support/source-test-home.mjs";

const handoff = 86;

test.skipIf(process.platform === "win32")("@core Go Arc unit tests", () => {
    const goarch = process.arch === "x64" ? "amd64" : process.arch;
    const result = Bun.spawnSync(["go", "test", "./..."], { cwd: resolve("go"), env: { ...process.env, GOOS: process.platform, GOARCH: goarch }, stdout: "pipe", stderr: "pipe" });
    expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
}, 120_000);

test.skipIf(process.platform === "win32")("@core Go Arc matches the TypeScript client against a disposable host", async () => {
    const root = await mkdtemp(join(tmpdir(), "va-"));
    const home = join(root, "h");
    const proxyHome = join(root, "p");
    const release = join(root, "r");
    const socket = join(home, "runtime", "host.sock");
    const proxySocket = join(proxyHome, "runtime", "host.sock");
    const binary = join(release, "vera-arc");
    const env = { PATH: process.env.PATH, HOME: sourceTestHome(root), VERA_HOME: home, LANG: "C.UTF-8" };
    const sourceEnv = { ...env, VERA_DEV_INSTANCE: "goarc-test vera-test-goarc" };
    await Promise.all([mkdir(home), mkdir(join(proxyHome, "runtime"), { recursive: true }), mkdir(release)]);
    await writeFile(join(home, "config.json"), JSON.stringify({ schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "auto", curated_models_url: "", providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } }, host: { workers: 0 } }));
    let host: ReturnType<typeof Bun.spawn> | undefined;
    const requests: Record<string, unknown>[] = [];
    let injectRecreated = false;
    const proxy = createServer((incoming) => {
        const upstream = createConnection(socket);
        let pending = "";
        incoming.on("data", (chunk) => {
            pending += chunk.toString();
            for (;;) {
                const end = pending.indexOf("\n");
                if (end < 0) break;
                const line = pending.slice(0, end);
                pending = pending.slice(end + 1);
                const request = JSON.parse(line);
                if (typeof request.type === "string" && request.type.startsWith("arc_")) {
                    delete request.request_id;
                    requests.push(request);
                }
            }
        });
        incoming.pipe(upstream);
        if (injectRecreated) {
            let reply = "";
            upstream.on("data", (chunk) => {
                reply += chunk.toString();
                const end = reply.indexOf("\n");
                if (end < 0) return;
                const value = JSON.parse(reply.slice(0, end));
                if (value.type === "arc_result") value.storeRecreated = true;
                incoming.write(`${JSON.stringify(value)}\n`);
                reply = reply.slice(end + 1);
            });
        } else {
            upstream.pipe(incoming);
        }
        incoming.on("error", () => upstream.destroy());
        upstream.on("error", () => incoming.destroy());
    });
    try {
        const build = Bun.spawn(["go", "build", "-o", binary, "./cmd/vera-arc"], { cwd: resolve("go"), env: { ...env, GOOS: process.platform, GOARCH: process.arch === "x64" ? "amd64" : process.arch }, stdout: "pipe", stderr: "pipe" });
        const buildError = new Response(build.stderr as ReadableStream).text();
        expect(await build.exited, await buildError).toBe(0);
        host = Bun.spawn([process.execPath, resolve("clients/host/main.ts"), "--single-process"], { env: sourceEnv, stdout: "ignore", stderr: "pipe" });
        const hostError = new Response(host.stderr as ReadableStream).text();
        const deadline = Date.now() + 30_000;
        let identity: Awaited<ReturnType<typeof requestHostIdentity>>;
        do {
            if (host.exitCode !== null) throw new Error(`Host failed: ${await hostError}`);
            identity = await requestHostIdentity(socket);
            if (!identity) await Bun.sleep(25);
        } while (!identity && Date.now() < deadline);
        if (!identity?.build_id) throw new Error("Host did not publish its identity");
        const lockPath = join(home, "runtime", "host.json");
        while (!existsSync(lockPath) && Date.now() < deadline) await Bun.sleep(25);
        const lock = JSON.parse(await readFile(lockPath, "utf8"));
        expect(lock.build_id).toBe(identity.build_id);
        const manifest = { layout_version: 1, product_version: "test", source_revision: "test", build_id: identity.build_id, protocol_version: 37, platform: process.platform, arch: process.arch, asset_digest: "sha256:test", built_at: "2026-12-02T00:00:00Z", artifacts: ["cli", "tui", "host", "worker", "annex", "annex_assets", "builtins"] };
        await writeFile(join(release, "manifest.json"), JSON.stringify(manifest));
        await new Promise<void>((accept, reject) => proxy.once("error", reject).listen(proxySocket, accept));
        await writeFile(join(proxyHome, "runtime", "host.json"), JSON.stringify({ ...lock, socket_path: proxySocket }));
        const client = createArcHostClient(socket);
        const project = await client.createProject({ name: "123" });
        const epic = await client.createEpic({ project: project.key, name: "123" });
        const task = await client.createTask({ title: `Crow\t<>& 😀 ${"long".repeat(80)}`, body: "Line one\nLine\ttwo\u0001\u2028", status: "ready", project: project.key, epic: epic.key });
        for (let i = 0; i < 55; i++) await client.createTask({ title: `Crow ${i}`, status: "ready" });
        await client.createTodo({ title: "Todo\t<>& 😀", body: "First\nsecond" });
        const page = await client.listTasks({ limit: 2 });
        expect(page.nextCursor).toBeTruthy();
        const cases = [
            ["task", "show", task.shortId], ["task", "show", "--json", "--", task.shortId],
            ["task", "list"], ["task", "list", "--json", "--limit=2"],
            ["task", "list", "--limit", "2", "--cursor", page.nextCursor!],
            ["task", "list", "--clear-epic", "--clear-parent", "--clear-assignee"],
            ["task", "list", `--epic=${epic.key}`, "--project=123"],
            ["task", "ready"], ["task", "ready", "--limit=2", "--json"],
            ["todo", "list"], ["todo", "list", "--json", "--clear-assignee", "--limit=2"],
        ];
        async function go(args: string[], veraHome = home, extraEnv: Record<string, string> = {}) {
            const child = Bun.spawn([binary, "arc", ...args], { env: { ...env, VERA_HOME: veraHome, ...extraEnv }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
            const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
            return { out, err, code };
        }
        async function ts(args: string[]) {
            const child = Bun.spawn([process.execPath, resolve("clients/cli/main.ts"), "arc", ...args], { env: sourceEnv, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
            const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
            return { out, err, code };
        }
        for (const args of cases) {
            const expected = await ts(args);
            const actual = await go(args);
            expect(expected.code, `${JSON.stringify(args)}: ${expected.err}`).toBe(0);
            expect(actual, JSON.stringify(args)).toEqual(expected);
            expect(actual.err).toBe("");
            requests.length = 0;
            const code = await runCli(["arc", ...args], { stdout: { write() {} }, stderr: { write() {} }, dispatchToHostRelease: async () => undefined, arcClient: async () => createArcHostClient(proxySocket) });
            expect(code).toBe(0);
            const tsRequests = requests.splice(0);
            expect((await go(args, proxyHome)).code).toBe(0);
            expect(requests, JSON.stringify(args)).toEqual(tsRequests);
        }
        injectRecreated = true;
        expect(await go(["task", "list"], proxyHome)).toEqual({ out: "", err: "", code: handoff });
        let warning = "";
        const warningStatus = await runCli(["arc", "task", "list"], {
            stdout: { write() {} },
            stderr: { write(value) { warning += value; } },
            dispatchToHostRelease: async () => undefined,
            arcClient: async (onStoreRecreated) => createArcHostClient(proxySocket, { onStoreRecreated }),
        });
        expect(warningStatus).toBe(0);
        expect(warning).toBe("vera arc: The Arc store was missing and a new empty store was created.\n");
        injectRecreated = false;
        for (const args of [["task", "show", "missing-999999"], ["task", "new", "x", "--due-at", "tomorrow"], ["task", "list", "--unknown"], ["task", "list", "--help"], ["task", "list", "--limit", "nope"]]) {
            expect(await go(args)).toEqual({ out: "", err: "", code: handoff });
        }
        expect(await go(["task", "list"], join(root, "absent"))).toEqual({ out: "", err: "", code: handoff });
        const printed = (value: unknown, detail = false) => {
            let text = "";
            print({ write(chunk: string) { text += chunk; } }, value, false, detail);
            return text;
        };
        const created = await go(["task", "new", "Go write", "--body", "First", "--priority", "2", "--project", "123"]);
        const shortId = created.out.split("\t")[0]!;
        expect(created).toEqual({ out: printed(await client.getTask(shortId)), err: "", code: 0 });
        const edited = await go(["task", "edit", shortId, "--body", "Second", "--base-version", "1"]);
        expect(edited).toEqual({ out: printed(await client.getTask(shortId)), err: "", code: 0 });
        expect((await client.getTask(shortId))).toMatchObject({ body: "Second", bodyVersion: 2, priority: 2 });
        for (const args of [["task", "edit", shortId, "--body", "Stale", "--base-version", "1"], ["task", "start", "missing-999999"], ["task", "start", shortId], ["todo", "done", "missing-999999"]]) {
            const expected = await ts(args);
            expect(expected.code, JSON.stringify(args)).toBe(1);
            expect(await go(args), JSON.stringify(args)).toEqual(expected);
        }
        const published = await go(["task", "publish", shortId]);
        expect(published).toEqual({ out: printed(await client.getTask(shortId), true), err: "", code: 0 });
        expect((await client.getTask(shortId))?.status).toBe("ready");
        const commented = await go(["task", "comment", "add", shortId, "Go comment", "--kind", "finding", "--json"]);
        expect(commented.code, commented.err).toBe(0);
        const comments = await client.listComments(shortId, {});
        expect(JSON.parse(commented.out)).toEqual(comments.items.at(-1));
        expect(comments.items.at(-1)).toMatchObject({ body: "Go comment", commentKind: "finding" });
        expect((await go(["task", "archive", shortId])).code).toBe(0);
        expect((await client.getTask(shortId))?.archivedAt).toBeTruthy();
        const todo = (await go(["todo", "new", "Go todo"])).out.split("\t")[0]!;
        expect(await go(["todo", "done", todo])).toEqual({ out: printed(await client.getTodo(todo)), err: "", code: 0 });
        expect((await client.getTodo(todo))?.status).toBe("done");
        for (const key of ["VERA_DEV_INSTANCE", "VERA_TEST_ARC", "BUN_OPTIONS", "NODE_OPTIONS"]) {
            expect(await go(["task", "list"], home, { [key]: "set" })).toEqual({ out: "", err: "", code: handoff });
        }
        await writeFile(join(release, "manifest.json"), JSON.stringify({ ...manifest, build_id: "different" }));
        expect(await go(["task", "list"])).toEqual({ out: "", err: "", code: handoff });
        for (const malformed of [{ ...manifest, layout_version: 2 }, { ...manifest, artifacts: ["cli", "annex"] }, { ...manifest, asset_digest: "invalid" }]) {
            await writeFile(join(release, "manifest.json"), JSON.stringify(malformed));
            expect(await go(["task", "list"])).toEqual({ out: "", err: "", code: handoff });
        }
        await rm(join(release, "manifest.json"));
        expect(await go(["task", "list"])).toEqual({ out: "", err: "", code: handoff });
    } finally {
        if (proxy.listening) await new Promise<void>((accept, reject) => proxy.close((error) => error ? reject(error) : accept()));
        if (host) {
            if (host.exitCode === null && host.signalCode === null) host.kill("SIGTERM");
            await Promise.race([host.exited, Bun.sleep(5000)]);
            if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
            await host.exited;
        }
        await rm(root, { recursive: true, force: true });
    }
}, 180_000);
