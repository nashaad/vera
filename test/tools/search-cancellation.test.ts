import { expect, test } from "bun:test";

import { runRipgrep } from "../../src/tools/grep.ts";
import { waitForReadPath } from "../../src/tools/read-path-wait.ts";

test("@core path resolution stops waiting when aborted or timed out", async () => {
    const pending = new Promise<string>(() => {});
    const controller = new AbortController();
    const aborted = waitForReadPath(pending, controller.signal);
    controller.abort();
    expect(await aborted).toEqual({ kind: "aborted" });
    expect(await waitForReadPath(pending, new AbortController().signal, 20))
        .toEqual({ kind: "timeout" });
});

test.skipIf(Bun.which("rg") === null)(
    "@core grep returns when a signalled process and pipe cancellation never finish",
    async () => {
        const originalSpawn = Bun.spawn;
        const signals: string[] = [];
        let unreferenced = false;
        let cancelled = 0;
        const stream = (): ReadableStream<Uint8Array> => new ReadableStream({
            cancel() {
                cancelled += 1;
                return new Promise<void>(() => {});
            },
        });
        const fake = {
            stdout: stream(),
            stderr: stream(),
            exited: new Promise<number>(() => {}),
            kill(signal: string) { signals.push(signal); },
            unref() { unreferenced = true; },
        };
        Object.defineProperty(Bun, "spawn", { value: () => fake });
        try {
            const controller = new AbortController();
            const pending = runRipgrep(["rg", "crow", "."], 10, 0, controller.signal);
            controller.abort();
            const result = await pending;
            expect(result.isError).toBe(true);
            expect(result.output).toContain("Search stopped");
            expect(signals).toEqual(["SIGKILL"]);
            expect(unreferenced).toBe(true);
            expect(cancelled).toBe(2);
            expect(fake.stdout.locked).toBe(false);
            expect(fake.stderr.locked).toBe(false);
        } finally {
            Object.defineProperty(Bun, "spawn", { value: originalSpawn });
        }
    },
);
