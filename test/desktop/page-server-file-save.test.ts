import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPageServerFileSaveTask } from "../../clients/desktop/src/page-server-file-save/run-task.ts";
import { PAGE_SERVER_FILE_SAVE_MAX_BYTES, parsePageServerFileSaveTask, parsePageServerFileSaveTaskReply } from "../../clients/desktop/src/page-server-file-save/task-protocol.ts";
import type { TaskReport } from "../../clients/desktop/src/tasks/serve.ts";

let server: Server;
let root: string;
let base: string;
let started: (() => void) | undefined;
let release: (() => void) | undefined;

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "page-server-save-"));
    server = createServer((req, res) => {
        if (req.url?.startsWith("/zip-")) {
            const footer = Buffer.alloc(22);
            footer.writeUInt32LE(req.url === "/zip-wrong" ? 0x12345678 : 0x06054b50, 0);
            let body = req.url === "/zip-truncated" ? footer.subarray(0, 17) : footer;
            if (req.url === "/zip-comment") {
                footer.writeUInt16LE(4, 20);
                body = Buffer.concat([footer, Buffer.from("crow")]);
            }
            if (req.url === "/zip-multidisk") footer.writeUInt16LE(1, 4);
            if (req.url === "/zip-bounds") footer.writeUInt32LE(23, 16);
            if (req.url === "/zip64") {
                const record = Buffer.alloc(56);
                record.writeUInt32LE(0x06064b50, 0);
                record.writeBigUInt64LE(44n, 4);
                const locator = Buffer.alloc(20);
                locator.writeUInt32LE(0x07064b50, 0);
                locator.writeUInt32LE(1, 16);
                footer.writeUInt16LE(0xffff, 8);
                footer.writeUInt16LE(0xffff, 10);
                footer.writeUInt32LE(0xffffffff, 12);
                footer.writeUInt32LE(0xffffffff, 16);
                body = Buffer.concat([record, locator, footer]);
            }
            res.writeHead(200, { "content-type": "application/zip; charset=binary", "content-length": body.length });
            res.end(body);
            return;
        }
        if (req.url === "/error") { res.writeHead(500).end(); return; }
        if (req.url === "/redirect") { res.writeHead(302, { location: "/ok" }).end(); return; }
        if (req.url === "/large") { res.writeHead(200, { "content-length": PAGE_SERVER_FILE_SAVE_MAX_BYTES + 1 }).end(); return; }
        if (req.url === "/short") { res.writeHead(200, { "content-length": 10 }); res.write("abc"); res.socket?.destroy(); return; }
        if (req.url === "/wait") {
            res.writeHead(200); res.write("first");
            started?.();
            release = () => res.end("second");
            return;
        }
        if (req.url === "/stream-large") {
            res.writeHead(200);
            const chunk = Buffer.alloc(1024 * 1024);
            let count = 0;
            const send = () => {
                while (count++ <= 128) if (!res.write(chunk)) { res.once("drain", send); return; }
                res.end();
            };
            send(); return;
        }
        res.writeHead(200, { "content-length": 11 }); res.write("hello "); res.end("world");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No address");
    base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); });

function report(): { report: TaskReport; cancel: () => void } {
    let cancel = () => {};
    return { report: { progress() {}, log() {}, onCancel(listener) { cancel = listener; } }, cancel: () => cancel() };
}
async function temp(name: string): Promise<string> { const path = join(root, name); await writeFile(path, ""); return path; }

describe("page server file save", () => {
    test("protocol survives envelopes and refuses malformed data", () => {
        const task = { url: "http://127.0.0.1:123/a", temporaryPath: "/tmp/a" };
        const run = { type: "run", task };
        for (const copy of [structuredClone(run), JSON.parse(JSON.stringify(run))]) {
            expect(parsePageServerFileSaveTask(copy.task)).toEqual(task);
        }
        for (const reply of [{ ok: true, bytes: 3 }, { ok: false, reason: "failed" }] as const) {
            const envelope = { type: "result", reply };
            for (const copy of [structuredClone(envelope), JSON.parse(JSON.stringify(envelope))]) {
                expect(parsePageServerFileSaveTaskReply(copy.reply)).toEqual(reply);
            }
        }
        for (const value of [null, {}, { url: 1, temporaryPath: "/a" }, { url: "x", temporaryPath: "a\0" }, { url: "x", temporaryPath: "a", extra: true }]) expect(parsePageServerFileSaveTask(value)).toBeUndefined();
        for (const value of [null, {}, { ok: true, bytes: -1 }, { ok: true, bytes: Infinity }, { ok: true, bytes: PAGE_SERVER_FILE_SAVE_MAX_BYTES + 1 }, { ok: false, reason: "\n" }, { ok: false, reason: "x".repeat(201) }]) expect(parsePageServerFileSaveTaskReply(value)).toBeUndefined();
    });
    test("streams bytes to the existing file", async () => {
        const path = await temp("ok");
        expect(await runPageServerFileSaveTask({ url: `${base}/ok`, temporaryPath: path }, report().report)).toEqual({ ok: true, bytes: 11 });
        expect(await readFile(path, "utf8")).toBe("hello world");
    });
    test("validates ZIP footers but leaves other content unchanged", async () => {
        for (const [endpoint, ok] of [["zip-complete", true], ["zip-comment", true], ["zip64", true], ["zip-truncated", false], ["zip-wrong", false], ["zip-multidisk", false], ["zip-bounds", false], ["ok", true]] as const) {
            const path = await temp(`check-${endpoint}`);
            expect((await runPageServerFileSaveTask({ url: `${base}/${endpoint}`, temporaryPath: path }, report().report)).ok).toBe(ok);
        }
    });
    for (const endpoint of ["error", "redirect", "large", "short", "stream-large"]) test(`rejects ${endpoint}`, async () => {
        const path = await temp(endpoint);
        expect((await runPageServerFileSaveTask({ url: `${base}/${endpoint}`, temporaryPath: path }, report().report)).ok).toBe(false);
    }, 30000);
    test("rejects invalid URLs and missing or symlink files", async () => {
        const path = await temp("target");
        const link = join(root, "link"); await symlink(path, link);
        for (const task of [{ url: `${base}/ok`, temporaryPath: link }, { url: `${base}/ok`, temporaryPath: join(root, "missing") }, { url: "http://example.com:80/", temporaryPath: path }, { url: "http://user@127.0.0.1:123/", temporaryPath: path }]) expect((await runPageServerFileSaveTask(task, report().report)).ok).toBe(false);
        expect(await readFile(path, "utf8")).toBe("");
    });
    test("cancels an active transfer", async () => {
        const path = await temp("cancel");
        const ready = new Promise<void>((resolve) => { started = resolve; });
        const control = report();
        const pending = runPageServerFileSaveTask({ url: `${base}/wait`, temporaryPath: path }, control.report);
        await ready; control.cancel();
        expect((await pending).ok).toBe(false);
        release?.();
    });
    test("does not recreate an unlinked temporary file", async () => {
        const path = await temp("unlinked");
        const ready = new Promise<void>((resolve) => { started = resolve; });
        const pending = runPageServerFileSaveTask({ url: `${base}/wait`, temporaryPath: path }, report().report);
        await ready; await unlink(path); release?.();
        await pending;
        expect(await Bun.file(path).exists()).toBe(false);
    });
});
