import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";

import { waitForPageServerUrl } from "../../src/host/page-server-process.ts";

function childWithStreams() {
    const child = new EventEmitter() as ChildProcess;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdout, stderr, kill: () => true });
    return { child, stdout, stderr };
}

describe("page server startup output", () => {
    test("@core drains repeated output after readiness without startup listeners", async () => {
        const { child, stdout, stderr } = childWithStreams();
        const result = waitForPageServerUrl(child);
        stderr.emit("data", "startup detail");
        stdout.emit("data", "http://127.0.");
        stdout.emit("data", "0.1:4321\n");
        expect(await result).toBe("http://127.0.0.1:4321/");
        expect(stdout.listenerCount("data")).toBe(0);
        expect(stderr.listenerCount("data")).toBe(0);
        const chunk = "x".repeat(1024 * 1024);
        for (let i = 0; i < 32; i++) {
            stdout.write(chunk);
            stderr.write(chunk);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(stdout.readableLength).toBe(0);
        expect(stderr.readableLength).toBe(0);
        child.emit("exit", 0, null);
    });

    test("keeps the first URL after large leading whitespace", async () => {
        const { child, stdout } = childWithStreams();
        const result = waitForPageServerUrl(child);
        stdout.emit("data", " ".repeat(100_000));
        stdout.emit("data", "http://127.0.0.1:1234/\nignored");
        expect(await result).toBe("http://127.0.0.1:1234/");
    });

    test("@core bounds stderr and reports recent details on exit", async () => {
        const { child, stdout, stderr } = childWithStreams();
        const result = waitForPageServerUrl(child);
        stdout.emit("data", "not a URL\n" + "x".repeat(100_000));
        stderr.emit("data", "old detail " + "x".repeat(100_000));
        stderr.emit("data", " recent failure");
        child.emit("exit", 7, null);
        const error = await result.then(
            () => { throw new Error("Expected startup to fail"); },
            (value: Error) => value,
        );
        expect(error.message).toStartWith("Page server exited before listening (exit 7): ");
        expect(error.message).toEndWith("recent failure");
        expect(error.message.length).toBeLessThan(8_300);
        expect(stdout.listenerCount("data")).toBe(0);
        expect(stderr.listenerCount("data")).toBe(0);
    });

    test("reports timeout details and drains both streams", async () => {
        const { child, stdout, stderr } = childWithStreams();
        const signals: string[] = [];
        child.kill = ((signal: string) => { signals.push(signal); return true; }) as ChildProcess["kill"];
        const result = waitForPageServerUrl(child);
        stderr.emit("data", "not ready");
        await expect(result).rejects.toThrow("Page server did not listen in time: not ready");
        expect(signals).toEqual(["SIGKILL"]);
        expect(stdout.listenerCount("data")).toBe(0);
        expect(stderr.listenerCount("data")).toBe(0);
    }, 12_000);

    test("reports spawn errors and drains both streams", async () => {
        const { child, stdout, stderr } = childWithStreams();
        const result = waitForPageServerUrl(child);
        child.emit("error", new Error("missing executable"));
        await expect(result).rejects.toThrow("Page server failed to start: missing executable");
        expect(stdout.listenerCount("data")).toBe(0);
        expect(stderr.listenerCount("data")).toBe(0);
    });
});
