import { expect, test } from "bun:test";
import { waitForSpawnedWorkerExit } from "../../src/host/pool/supervisor.ts";

test("@core Windows worker shutdown waits for a spawned child to exit", async () => {
    const exit = Promise.withResolvers<number | null>();
    const waiting = waitForSpawnedWorkerExit(exit.promise, 1000);
    exit.resolve(0);
    expect(await waiting).toBe(true);
});

test("@core Windows worker shutdown has a bounded wait", async () => {
    const exit = Promise.withResolvers<number | null>();
    expect(await waitForSpawnedWorkerExit(exit.promise, 10)).toBe(false);
});
