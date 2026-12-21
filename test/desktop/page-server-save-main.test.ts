import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PageServerSave, PageServerSaveWorker, saveUrlValid } from "../../clients/desktop/src/page-server-save.ts";
import type { TaskProcess } from "../../clients/desktop/src/tasks/runner.ts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const frame = { identity: "1:2", generation: 1, documentGeneration: 1 };
const bounds = { x: 10, y: 20, width: 100, height: 50 };
const page = "/x/notes/main";
const url = `http://localhost:1234${page}/api/file`;
async function setup() {
    const dir = await mkdtemp(join(tmpdir(), "page-server-save-test-"));
    dirs.push(dir);
    const target = join(dir, "target");
    await writeFile(target, "original");
    let current: typeof frame | undefined = frame;
    let running = false;
    let choices = 0;
    let run = async (task: { url: string; temporaryPath: string }, _options: { signal: AbortSignal; onExit(): void }): Promise<{ ok: true; bytes: number } | { ok: false; reason: string }> => {
        await writeFile(task.temporaryPath, "saved");
        return { ok: true, bytes: 5 };
    };
    const save = new PageServerSave({ verify: (_owner, name) => name === "pane-context-1" ? current : undefined, origin: () => "http://localhost:1234", choose: async () => { choices++; return target; }, workerRunning: () => running, run: (task, options) => run(task, options) });
    const owner = {};
    const begin = () => save.begin(owner, "pane-context-1", page, "file.txt", bounds, false, 2);
    return { dir, target, save, owner, begin, choices: () => choices, setRunning: (value: boolean) => { running = value; }, setFrame: (value: typeof frame | undefined) => { current = value; }, setRun: (value: typeof run) => { run = value; } };
}
describe("page server main save", () => {
    test("the save worker refuses another process until exit is confirmed", () => {
        const exits: Array<() => void> = [];
        let starts = 0;
        const child: TaskProcess<{ url: string; temporaryPath: string }> = {
            post() {}, onMessage() {}, onExit(listener) { exits.push(listener); }, kill() {},
        };
        const worker = new PageServerSaveWorker(() => { starts++; return child; });
        expect(worker.start()).toBe(child);
        expect(worker.running).toBe(true);
        expect(() => worker.start()).toThrow("This file could not be saved.");
        expect(starts).toBe(1);
        for (const exit of exits.splice(0)) exit();
        expect(worker.running).toBe(false);
        expect(worker.start()).toBe(child);
        expect(starts).toBe(2);
        for (const exit of exits.splice(0)) exit();
        expect(worker.running).toBe(false);
    });
    test("refuses a new export before its dialog while the save worker is running", async () => {
        const s = await setup();
        s.setRunning(true);
        s.save.mouse(s.owner, 30, 50);
        await expect(s.begin()).rejects.toThrow("This file could not be saved.");
        expect(s.choices()).toBe(0);
        s.setRunning(false);
        s.save.mouse(s.owner, 30, 50);
        expect(await s.begin()).toBeString();
        expect(s.choices()).toBe(1);
        s.save.clear();
    });
    test("refuses overlapping completions while the first transfer starts", async () => {
        const s = await setup();
        s.save.mouse(s.owner, 30, 50);
        const first = await s.begin();
        s.save.mouse(s.owner, 30, 50);
        const second = await s.begin();
        let release!: () => void;
        let entered!: () => void;
        const ready = new Promise<void>((resolve) => { entered = resolve; });
        s.setRun(async (task) => {
            entered();
            await new Promise<void>((resolve) => { release = resolve; });
            await writeFile(task.temporaryPath, "saved");
            return { ok: true, bytes: 5 };
        });
        const pending = s.save.complete(s.owner, first, url);
        await ready;
        await expect(s.save.complete(s.owner, second, url)).rejects.toThrow("This file could not be saved.");
        s.save.mouse(s.owner, 30, 50);
        await expect(s.begin()).rejects.toThrow("This file could not be saved.");
        release();
        await pending;
        expect(await readFile(s.target, "utf8")).toBe("saved");
        s.save.clear();
    });
    test("requires fresh matching one-shot native input and a verified frame", async () => {
        const s = await setup();
        await expect(s.begin()).rejects.toThrow();
        s.save.mouse(s.owner, 19, 40);
        await expect(s.begin()).rejects.toThrow();
        s.save.mouse(s.owner, 30, 50);
        await expect(s.save.begin(s.owner, "wrong", page, "file", bounds, false, 2)).rejects.toThrow();
        s.save.keyboard(s.owner);
        await expect(s.begin()).rejects.toThrow();
        s.save.keyboard(s.owner);
        expect(await s.save.begin(s.owner, "pane-context-1", page, "file", bounds, true, 2)).toBeString();
        await expect(s.begin()).rejects.toThrow();
        s.save.clear();
    });
    test("rejects non-page-server URLs and traversal", () => {
        for (const bad of ["http://evil/x/notes/main/api/file", "http://user@localhost:1234/x/notes/main/api/file", `${url}/../file`, `${url}%2f..`, "http://localhost:1234/x/notes/main/other"]) expect(saveUrlValid(bad, "http://localhost:1234", page)).toBe(false);
        expect(saveUrlValid(url, "http://localhost:1234", page)).toBe(true);
    });
    test("saves only once and rejects changed frames", async () => {
        const s = await setup();
        s.save.mouse(s.owner, 30, 50);
        const id = await s.begin();
        await s.save.complete(s.owner, id, url);
        expect(await readFile(s.target, "utf8")).toBe("saved");
        await expect(s.save.complete(s.owner, id, url)).rejects.toThrow();
        s.save.mouse(s.owner, 30, 50);
        const next = await s.begin();
        s.setFrame({ ...frame, generation: 2 });
        await expect(s.save.complete(s.owner, next, url)).rejects.toThrow();
        s.save.clear();
    });
    test("bounds outstanding tickets and invalidates them on navigation", async () => {
        const s = await setup();
        const ids: (string | undefined)[] = [];
        for (let i = 0; i < 16; i++) {
            s.save.mouse(s.owner, 30, 50);
            ids.push(await s.begin());
        }
        s.save.mouse(s.owner, 30, 50);
        await expect(s.begin()).rejects.toThrow();
        s.save.clear(s.owner);
        await expect(s.save.complete(s.owner, ids[0], url)).rejects.toThrow();
        expect(await readFile(s.target, "utf8")).toBe("original");
    });
    test("preserves the mode on an existing destination", async () => {
        const s = await setup();
        await chmod(s.target, 0o4751);
        s.save.mouse(s.owner, 30, 50);
        await s.save.complete(s.owner, await s.begin(), url);
        expect((await stat(s.target)).mode & 0o7777).toBe(0o4751);
        expect(await readFile(s.target, "utf8")).toBe("saved");
    });
    test("new destinations use the process umask", async () => {
        const s = await setup();
        await unlink(s.target);
        s.save.mouse(s.owner, 30, 50);
        await s.save.complete(s.owner, await s.begin(), url);
        expect((await stat(s.target)).mode & 0o7777).toBe(0o666 & ~process.umask());
    });
    test("refuses a symlink destination without changing its target", async () => {
        const s = await setup();
        const other = join(s.dir, "other");
        await writeFile(other, "other");
        await unlink(s.target);
        await symlink(other, s.target);
        s.save.mouse(s.owner, 30, 50);
        await expect(s.save.complete(s.owner, await s.begin(), url)).rejects.toThrow();
        expect(await readFile(other, "utf8")).toBe("other");
        expect((await readdir(s.dir)).sort()).toEqual(["other", "target"]);
    });
    test("failure preserves the target and removes the temporary", async () => {
        const s = await setup();
        s.setRun(async (task) => { await writeFile(task.temporaryPath, "partial"); return { ok: false, reason: "failed" }; });
        s.save.mouse(s.owner, 30, 50);
        const id = await s.begin();
        await expect(s.save.complete(s.owner, id, url)).rejects.toThrow("This file could not be saved.");
        await Bun.sleep(20);
        expect(await readFile(s.target, "utf8")).toBe("original");
        expect(await readdir(s.dir)).toEqual(["target"]);
    });
    test("cancel stops a late reply and retries cleanup on exit", async () => {
        const s = await setup();
        let release!: () => void;
        let entered!: () => void;
        const ready = new Promise<void>((resolve) => { entered = resolve; });
        s.setRun(async (task, options) => {
            await writeFile(task.temporaryPath, "partial");
            entered();
            await new Promise<void>((resolve) => { release = resolve; });
            options.onExit();
            return { ok: true, bytes: 7 };
        });
        s.save.mouse(s.owner, 30, 50);
        const id = await s.begin();
        const completion = s.save.complete(s.owner, id, url);
        await ready;
        s.save.cancel(s.owner, id);
        release();
        await expect(completion).rejects.toThrow();
        await Bun.sleep(20);
        expect(await readFile(s.target, "utf8")).toBe("original");
        expect(await readdir(s.dir)).toEqual(["target"]);
    });
});
