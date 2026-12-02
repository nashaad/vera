import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCli } from "../clients/cli/main.ts";
import { createArcHostClient } from "../src/host/arc-client.ts";
import { sourceTestHome } from "./support/source-test-home.mjs";

const handoff = 86;
const build = "build-writes";

const task = {
    id: "t1", shortId: "crow-7", place: "crow", number: 7, kind: "task", title: "Crow\t<>& 😀 \u2028 C:\\udev \ud800",
    status: "ready", priority: 2, bodyVersion: 3, topic: "", project: 4, projectName: "Proj\u0001", epic: 12, epicName: "Epic",
    parent: null, assignee: null, dueAt: null, createdAt: "2026-12-02T10:00:00.000Z", updatedAt: "2026-12-02T10:00:01.000Z",
    createdSession: null, archivedAt: null, body: "Line one\nLine\ttwo\r\u0001\u2028 \\u00e9",
};
const comment = {
    id: 9, taskId: "t1", kind: "comment", commentKind: "finding", body: "Found\none\t\u0001",
    createdAt: "2026-12-02T10:00:02.000Z", author: { kind: "session", sessionId: "s\u0001" },
};

type Script = (request: Record<string, unknown>) => string | null;

function result(request: Record<string, unknown>, value: unknown, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ type: "arc_result", request_id: request.request_id, operation: request.type, result: value, ...extra });
}

const records: Script = (request) => {
    if (request.type === "arc_add_comment") return result(request, comment);
    const changes = (request.input ?? request.patch ?? {}) as Record<string, unknown>;
    return result(request, { ...task, ...(typeof changes.title === "string" ? { title: changes.title } : {}) });
};

test.skipIf(process.platform === "win32")("@core Go Arc writes match the TypeScript client byte for byte", async () => {
    const root = await mkdtemp(join(tmpdir(), "vaw-"));
    const home = join(root, "h");
    const release = join(root, "r");
    const socket = join(home, "runtime", "host.sock");
    const binary = join(release, "vera-arc");
    const env = { PATH: process.env.PATH, HOME: sourceTestHome(root), VERA_HOME: home, LANG: "C.UTF-8" };
    await Promise.all([mkdir(join(home, "runtime"), { recursive: true }), mkdir(release)]);
    const requests: Record<string, unknown>[] = [];
    let script: Script = records;
    const startedAt = "2026-12-02T12:00:00.000Z";
    const server = createServer((connection: Socket) => {
        let pending = Buffer.alloc(0);
        connection.on("data", (chunk: Buffer) => {
            pending = Buffer.concat([pending, chunk]);
            const end = pending.indexOf(10);
            if (end < 0) return;
            const request = JSON.parse(pending.subarray(0, end).toString()) as Record<string, unknown>;
            if (request.type === "host_identity") {
                connection.end(`${JSON.stringify({ type: "host_identity", pid: process.pid, started_at: startedAt, build_id: build, capabilities: ["arc.v1"] })}\n`);
                return;
            }
            const { request_id: _, ...recorded } = request;
            requests.push(recorded);
            const reply = script(request);
            if (reply === null) connection.destroy();
            else connection.end(`${reply}\n`);
        });
        connection.on("error", () => {});
    });
    try {
        const compile = Bun.spawn(["go", "build", "-o", binary, "./cmd/vera-arc"], { cwd: resolve("go"), env: { ...env, GOOS: process.platform, GOARCH: process.arch === "x64" ? "amd64" : process.arch }, stdout: "pipe", stderr: "pipe" });
        const compileError = new Response(compile.stderr as ReadableStream).text();
        expect(await compile.exited, await compileError).toBe(0);
        await writeFile(join(release, "manifest.json"), JSON.stringify({ layout_version: 1, product_version: "test", source_revision: "test", build_id: build, protocol_version: 37, platform: process.platform, arch: process.arch, asset_digest: "sha256:test", built_at: "2026-12-02T00:00:00Z", artifacts: ["cli", "tui", "host", "worker", "annex", "annex_assets", "builtins"] }));
        await new Promise<void>((accept, reject) => server.once("error", reject).listen(socket, accept));
        await writeFile(join(home, "runtime", "host.json"), JSON.stringify({ schema_version: 1, pid: process.pid, started_at: startedAt, socket_path: socket, build_id: build }));

        async function go(args: string[]) {
            const child = Bun.spawn([binary, "arc", ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
            const [out, err, code] = await Promise.all([new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(), child.exited]);
            return { out: Buffer.from(out).toString("hex"), err, code };
        }
        async function ts(args: string[]) {
            let out = "";
            let err = "";
            const code = await runCli(["arc", ...args], {
                stdout: { write(value) { out += value; } },
                stderr: { write(value) { err += value; } },
                dispatchToHostRelease: async () => undefined,
                arcClient: async (onStoreRecreated) => createArcHostClient(socket, { onStoreRecreated, initialCapabilities: ["arc.v1"] }),
            });
            return { out: Buffer.from(out).toString("hex"), err, code };
        }
        async function compare(args: string[], code: number) {
            requests.length = 0;
            const expected = await ts(args);
            const sent = requests.splice(0);
            const actual = await go(args);
            expect(expected.code, `${JSON.stringify(args)}: ${expected.err}`).toBe(code);
            expect(actual, JSON.stringify(args)).toEqual(expected);
            expect(requests, JSON.stringify(args)).toEqual(sent);
            expect(sent).toHaveLength(1);
        }

        const writes = [
            ["task", "new", "Plain title"],
            ["task", "new", "--title", "Flagged", "--body", "B\nC", "--priority", "007", "--epic", "0012", "--project", "p", "--clear-parent", "--json"],
            ["task", "new", "--status=draft", "--topic", "t", "--assignee", "a", "--created-session", "s", "--parent", "crow-1", "--epic=-3", "--", "-dash"],
            ["task", "new", "Spaces  ", "--clear-due-at", "--clear-assignee", "--clear-project", "--clear-epic", "--clear-created-session"],
            ["todo", "new", "Todo", "--priority", "-0", "--body", "", "--json"],
            ["task", "edit", "crow-7", "--body", "Next", "--base-version", "3"],
            ["task", "edit", "crow-7", "--title", "", "--clear-epic", "--json"],
            ["todo", "edit", "crow-8", "--status", "done", "--clear-assignee"],
            ["todo", "done", "crow-8"], ["todo", "done", "--json", "crow-8"],
            ["task", "archive", "crow-7"], ["todo", "archive", "crow-8", "--json"],
            ["task", "publish", "crow-7"], ["task", "start", "crow-7"], ["task", "review", "crow-7"], ["task", "done", "crow-7"],
            ["task", "release", "crow-7"], ["task", "breakdown", "crow-7", "--json"],
            ["task", "fail", "crow-7", "--reason", "Broke\tit"], ["task", "block", "--reason=", "crow-7"], ["task", "unblock", "crow-7"],
            ["task", "comment", "add", "crow-7", "Body\nnext", "--kind", "finding"],
            ["task", "comment", "add", "crow-7", "Close", "--entry-kind", "close"],
            ["task", "comment", "add", "--json", "crow-7", "-dash", "--kind="],
        ];
        for (const args of writes) await compare(args, 0);

        script = (request) => result(request, request.type === "arc_add_comment" ? comment : task, { storeRecreated: true });
        await compare(["task", "new", "Recreated"], 0);
        await compare(["task", "comment", "add", "crow-7", "x", "--json"], 0);

        const failures: Script[] = [
            (request) => JSON.stringify({ type: "arc_failed", request_id: request.request_id, operation: request.type, code: "conflict", message: "Body changed\nreload" }),
            (request) => JSON.stringify({ type: "arc_failed", request_id: request.request_id, operation: request.type, code: "not_found", message: "Record not found." }),
            (request) => JSON.stringify({ type: "arc_failed", request_id: request.request_id, operation: request.type, code: "conflict", message: "\u00a0\ufeff" }),
            (request) => JSON.stringify({ type: "arc_failed", request_id: request.request_id, operation: request.type, code: "conflict", message: "😀".repeat(513) }),
            (request) => JSON.stringify({ type: "arc_failed", request_id: request.request_id, operation: request.type, code: "conflict", message: "😀".repeat(512) }),
            (request) => JSON.stringify({ type: "arc_failed", request_id: request.request_id, operation: request.type, code: "teapot", message: "No" }),
            (request) => result(request, null),
            (request) => result(request, { ...task, priority: "2" }),
            (request) => result(request, task, { storeRecreated: false }),
            (request) => result(request, comment),
            (request) => JSON.stringify({ type: "arc_result", request_id: "other", operation: request.type, result: task }),
            (request) => JSON.stringify({ type: "arc_result", request_id: request.request_id, operation: "arc_get_task", result: task }),
            () => "[]", () => "null", () => "{\"type\":", () => "\"\\ud800\"",
            () => null,
        ];
        for (const failure of failures) {
            script = failure;
            await compare(["task", "new", "Fails"], 1);
        }
        script = () => "\xff";
        await compare(["task", "edit", "crow-7", "--body", "x"], 1);
        script = (request) => result(request, task);
        await compare(["task", "comment", "add", "crow-7", "x"], 1);

        script = records;
        const handoffs = [
            ["task", "new"], ["task", "new", ""], ["task", "new", "--title", "A", "B"], ["task", "new", "A", "B"],
            ["task", "new", "A", "--due-at", "tomorrow"], ["task", "new", "A", "--clear-title"], ["task", "new", "A", "--priority", "1.5"],
            ["task", "new", "A", "--priority", "9007199254740992"], ["task", "new", "A", "--body"], ["task", "new", "A", "--body", "--x"],
            ["task", "new", "A", "--json", "--json"], ["task", "new", "A", "--help"], ["task", "new", "A", "-h"],
            ["task", "new", "A", "--project", "p", "--clear-project"], ["task", "new", "A", "--base-version", "1"],
            ["todo", "new", "A", "--project", "p"], ["todo", "new", "A", "--clear-epic"],
            ["task", "edit"], ["task", "edit", "a", "b"], ["task", "edit", ""], ["task", "edit", "a", "--due-at", "2026-12-03"],
            ["task", "done", "crow-7", "--reason", "x"], ["task", "start"], ["task", "fail", "crow-7", "--reason", "x".repeat(65537)],
            ["task", "comment", "add", "crow-7"], ["task", "comment", "add", "crow-7", ""], ["task", "comment", "list", "crow-7"],
            ["task", "comment", "add", "crow-7", "x", "--entry-kind", "close", "--kind", "finding"],
            ["task", "comment", "--json", "add", "crow-7", "x"], ["todo", "done"], ["todo", "done", "a", "--status", "x"],
            ["task", "archive", "a", "--", "--json"], ["task", "dependency", "add", "a", "b"], ["project", "new", "P"],
        ];
        requests.length = 0;
        for (const args of handoffs) {
            expect(await go(args), JSON.stringify(args)).toEqual({ out: "", err: "", code: handoff });
        }
        expect(requests).toEqual([]);
        expect(await go(["task", "fail", "crow-7", "--reason", "x".repeat(65536)])).toMatchObject({ err: "", code: 0 });
    } finally {
        if (server.listening) await new Promise<void>((accept) => server.close(() => accept()));
        await rm(root, { recursive: true, force: true });
    }
}, 120_000);
