import { describe, expect, test } from "bun:test";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";

describe("arc host owner", () => {
    test("waits for startup and shares an open", async () => {
        const gate = Promise.withResolvers<boolean>();
        const opening = Promise.withResolvers<{ account: string; place: string; close(): void }>();
        let calls = 0;
        const owner = createHostArcOwner("/isolated/arc.db", gate.promise, (path) => {
            expect(path).toBe("/isolated/arc.db");
            calls++;
            return opening.promise;
        });
        const first = owner.status();
        const second = owner.status();
        expect(first).toBe(second);
        await Promise.resolve();
        expect(calls).toBe(0);
        gate.resolve(true);
        await Promise.resolve();
        expect(calls).toBe(1);
        opening.resolve({ account: "user", place: "mini", close() {} });
        expect(await first).toEqual({ state: "ready", account: "user", place: "mini" });
        expect(await second).toEqual(await first);
        owner.close();
    });

    test("startup failure does not open", async () => {
        let calls = 0;
        const owner = createHostArcOwner("unused", Promise.resolve(false), () => {
            calls++;
            throw new Error("unexpected");
        });
        expect(await owner.status()).toEqual({ state: "unavailable", reason: "The host did not finish starting." });
        expect(calls).toBe(0);
        owner.close();
    });

    test("retries failed opens", async () => {
        let calls = 0;
        const owner = createHostArcOwner("unused", Promise.resolve(true), () => {
            if (++calls === 1) throw new Error("open failed");
            return { account: "user", place: "mini", close() {} };
        });
        expect(await owner.status()).toEqual({ state: "unavailable", reason: "open failed" });
        expect((await owner.status()).state).toBe("ready");
        expect(calls).toBe(2);
        owner.close();
    });

    test("shutdown releases a waiting request and closes a late store", async () => {
        const opening = Promise.withResolvers<{ account: string; place: string; close(): void }>();
        let closes = 0;
        const owner = createHostArcOwner("unused", Promise.resolve(true), () => opening.promise);
        const status = owner.status();
        await Promise.resolve();
        owner.close();
        expect((await status).state).toBe("unavailable");
        opening.resolve({ account: "user", place: "mini", close() { closes++; } });
        await opening.promise;
        await Promise.resolve();
        await Promise.resolve();
        expect(closes).toBe(1);
    });

    test("shutdown closes an opened store", async () => {
        let closes = 0;
        const owner = createHostArcOwner("unused", Promise.resolve(true), () => ({ account: "user", place: "mini", close() { closes++; } }));
        await owner.status();
        owner.close();
        expect(closes).toBe(1);
    });

    test("shutdown before startup releases status without opening", async () => {
        const gate = Promise.withResolvers<boolean>();
        let calls = 0;
        const owner = createHostArcOwner("unused", gate.promise, () => {
            calls++;
            throw new Error("unexpected open");
        });
        const status = owner.status();
        owner.close();
        expect((await status).state).toBe("unavailable");
        gate.resolve(true);
        await Promise.resolve();
        expect(calls).toBe(0);
    });

    test("bounds failure reasons and reports close failures", async () => {
        const failed = createHostArcOwner("unused", Promise.resolve(true), () => { throw new Error("x".repeat(10_000)); });
        const status = await failed.status();
        expect(status.state).toBe("unavailable");
        if (status.state === "unavailable") expect(status.reason.length).toBe(1_024);
        failed.close();

        const errors: unknown[] = [];
        const failure = new Error("close failed");
        const owner = createHostArcOwner("unused", Promise.resolve(true), () => ({
            account: "user", place: "mini", close() { throw failure; },
        }), (error) => { errors.push(error); });
        await owner.status();
        owner.close();
        expect(errors).toEqual([failure]);
    });

});
