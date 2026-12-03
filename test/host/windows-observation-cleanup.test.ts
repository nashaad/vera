import { describe, expect, test } from "bun:test";
import { cleanupObservedProcess } from "../../src/host/process-observation-recovery.ts";
import type { ProcessObservation } from "../../src/store/process-observations.ts";
import type { WindowsProcessEntry } from "../../src/windows-process-table.ts";

const observation: ProcessObservation = {
    processId: "p", executorId: "worker", ownerId: "owner", extensionId: "ext", description: "test",
    pid: 10, startedAt: "2026-01-01T00:00:00.000Z", windowsCreatedAt: "100", outcome: "running", delivered: false,
};
const root = { pid: 10, parentPid: 1, createdAt: "100" };
const child = { pid: 11, parentPid: 10, createdAt: "101" };

describe("Windows observation cleanup", () => {
    test("@core stops verified descendants then root after fresh checks", async () => {
        let table: WindowsProcessEntry[] = [root, child, { pid: 12, parentPid: 10 }];
        const events: string[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => { events.push("read"); return table; },
            stop: async (pid) => { events.push(`stop:${pid}`); table = table.filter((entry) => entry.pid !== pid); return undefined; },
        });
        expect(events).toEqual(["read", "read", "stop:11", "read", "stop:10", "read"]);
        expect(warning).toEqual([12]);
    });

    test("@core equal parent and child creation times are unverified", async () => {
        let table: WindowsProcessEntry[] = [root, { ...child, createdAt: root.createdAt }, { pid: 12, parentPid: 11, createdAt: "102" }];
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => table,
            stop: async (pid) => { stopped.push(pid); table = table.filter((entry) => entry.pid !== pid); return undefined; },
        });
        expect(stopped).toEqual([10]);
        expect(warning).toEqual([11, 12]);
    });

    test("@core distinguishes missing root identity from reuse", async () => {
        const stopped: number[] = [];
        const cases: Array<[WindowsProcessEntry, number[] | undefined]> = [[{ ...root, createdAt: undefined }, [10]], [{ ...root, createdAt: "99" }, undefined]];
        for (const [entry, expected] of cases) {
            const warning = await cleanupObservedProcess(observation, {
                platform: "win32", read: async () => [entry], stop: async (pid) => { stopped.push(pid); return undefined; },
            });
            expect(warning).toEqual(expected);
        }
        expect(stopped).toEqual([]);
        expect(await cleanupObservedProcess({ ...observation, windowsCreatedAt: undefined }, { platform: "win32", read: async () => [root] })).toEqual([10]);
    });

    test("@core absent leader stops orphan descendants leaves first", async () => {
        let table: WindowsProcessEntry[] = [child, { pid: 12, parentPid: 11, createdAt: "102" }];
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => table,
            stop: async (pid) => { stopped.push(pid); table = table.filter((entry) => entry.pid !== pid); return undefined; },
        });
        expect(stopped).toEqual([12, 11]);
        expect(warning).toBeUndefined();
    });

    test("@core reused leader only stops orphans older than its holder", async () => {
        let table: WindowsProcessEntry[] = [
            { ...root, createdAt: "200" }, child,
            { pid: 12, parentPid: 11, createdAt: "102" },
            { pid: 13, parentPid: 10, createdAt: "201" },
        ];
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => table,
            stop: async (pid) => { stopped.push(pid); table = table.filter((entry) => entry.pid !== pid); return undefined; },
        });
        expect(stopped).toEqual([12, 11]);
        expect(warning).toBeUndefined();
    });

    test("@core orphan equal to either identity boundary warns without stopping", async () => {
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32",
            read: async () => [
                { ...root, createdAt: "200" },
                { ...child, createdAt: "100" },
                { pid: 12, parentPid: 10, createdAt: "200" },
            ],
            stop: async (pid) => { stopped.push(pid); return undefined; },
        });
        expect(stopped).toEqual([]);
        expect(warning?.slice().sort((a, b) => a - b)).toEqual([11, 12]);
    });

    test("@core absent recorded identity warns for leader and direct orphans", async () => {
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess({ ...observation, windowsCreatedAt: undefined }, {
            platform: "win32",
            read: async () => [child, { pid: 12, parentPid: 10, createdAt: "102" }],
            stop: async (pid) => { stopped.push(pid); return undefined; },
        });
        expect(stopped).toEqual([]);
        expect(warning?.slice().sort((a, b) => a - b)).toEqual([10, 11, 12]);
    });

    test("@core leader exits partway and remaining descendants are stopped", async () => {
        let table: WindowsProcessEntry[] = [root, child, { pid: 12, parentPid: 11, createdAt: "102" }];
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => table,
            stop: async (pid) => {
                stopped.push(pid);
                table = table.filter((entry) => entry.pid !== pid && entry.pid !== root.pid);
                return undefined;
            },
        });
        expect(stopped).toEqual([12, 11]);
        expect(warning).toBeUndefined();
    });

    test("@core missing table warns and never stops", async () => {
        const stopped: number[] = [];
        expect(await cleanupObservedProcess(observation, { platform: "win32", read: async () => undefined, stop: async (pid) => { stopped.push(pid); return undefined; } })).toEqual([10]);
        expect(stopped).toEqual([]);
    });

    test("@core root gone or reused still stops the verified descendant", async () => {
        for (const replacement of [undefined, { ...root, createdAt: "99" }]) {
            let reads = 0;
            let table: WindowsProcessEntry[] = [...(replacement ? [replacement] : []), child];
            const stopped: number[] = [];
            const warning = await cleanupObservedProcess(observation, {
                platform: "win32", read: async () => ++reads === 1 ? [root, child] : table,
                stop: async (pid) => { stopped.push(pid); table = table.filter((entry) => entry.pid !== pid); return undefined; },
            });
            expect(stopped).toEqual([11]);
            expect(table).toEqual(replacement ? [replacement] : []);
            expect(warning).toBeUndefined();
        }
    });

    test("@core changed child identity is not stopped", async () => {
        let reads = 0;
        const stopped: number[] = [];
        let table: WindowsProcessEntry[] = [root, { ...child, createdAt: "102" }];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => ++reads === 1 ? [root, child] : table,
            stop: async (pid) => { stopped.push(pid); table = table.filter((entry) => entry.pid !== pid); return undefined; },
        });
        expect(stopped).toEqual([10]);
        expect(warning).toEqual([11]);
    });

    test("@core late verification cannot trigger a stop", async () => {
        let resolveRead!: (records: WindowsProcessEntry[]) => void;
        let reads = 0;
        const pending = new Promise<WindowsProcessEntry[]>((resolve) => { resolveRead = resolve; });
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => ++reads === 1 ? [root] : pending,
            bounded: async <T>(operation: () => Promise<T>) => {
                if (reads === 0) return operation();
                void operation();
                return undefined;
            },
            stop: async (pid) => { stopped.push(pid); return undefined; },
        });
        resolveRead([root]);
        expect(stopped).toEqual([]);
        expect(warning).toEqual([10]);
    });

    test("@core confirmation has a two second deadline after stopping", async () => {
        let clock = 0;
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => [root], now: () => clock,
            stop: async () => { clock += 5000; return undefined; }, sleep: async (ms) => { clock += ms; },
        });
        expect(clock).toBe(7000);
        expect(warning).toEqual([10]);
    });

    test("@core taskkill failure remains a warning even if process disappears", async () => {
        let table: WindowsProcessEntry[] = [root];
        expect(await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => table,
            stop: async () => { table = []; return "failed"; },
        })).toEqual([10]);
    });

    test("@core warning cap retains the root on overflow", async () => {
        const entries = Array.from({ length: 1024 }, (_, index) => ({ pid: index + 11, parentPid: 10, createdAt: String(101 + index) }));
        const stopped: number[] = [];
        const warning = await cleanupObservedProcess(observation, {
            platform: "win32", read: async () => [root, ...entries], stop: async (pid) => { stopped.push(pid); return undefined; },
        });
        expect(warning?.length).toBe(1024);
        expect(warning).toContain(10);
        expect(stopped).toEqual([]);
    });
});
