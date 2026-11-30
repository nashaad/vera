import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listTool } from "../../src/tools/list.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

test("@core list stops while the scanner and its return remain pending", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "crow-list-"));
    const originalScan = Bun.Glob.prototype.scan;
    let scanStarted!: () => void;
    let finishNext!: (result: IteratorResult<string>) => void;
    let returned = false;
    const started = new Promise<void>((resolve) => { scanStarted = resolve; });
    const next = new Promise<IteratorResult<string>>((resolve) => { finishNext = resolve; });
    Object.defineProperty(Bun.Glob.prototype, "scan", {
        configurable: true,
        writable: true,
        value: () => ({
            [Symbol.asyncIterator]() { return this; },
            next() { scanStarted(); return next; },
            return() { returned = true; return new Promise(() => {}); },
        }),
    });
    try {
        const controller = new AbortController();
        const pending = listTool.execute({ path: ".", recursive: true }, new ToolRuntime(workspace), controller.signal);
        await started;
        const startedAt = performance.now();
        controller.abort();
        const result = await pending;
        expect(performance.now() - startedAt).toBeLessThan(1_000);
        expect(result).toEqual({ kind: "output", output: "Listing stopped.", isError: true });
        expect(returned).toBe(true);
    } finally {
        finishNext({ done: true, value: undefined });
        Object.defineProperty(Bun.Glob.prototype, "scan", {
            configurable: true,
            writable: true,
            value: originalScan,
        });
        await rm(workspace, { recursive: true, force: true });
    }
});
