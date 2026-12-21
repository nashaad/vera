import { describe, expect, test } from "bun:test";
import { TaskPageList } from "../../clients/ui/src/pages/arc/task/paged-list.ts";
import { eventRowKey, identifiedRowKey, projectRowKey, versionRowKey } from "../../clients/ui/src/pages/arc/task/row-keys.ts";
import type { Page } from "../../packages/arc/src/types.ts";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}

describe("TaskPageList", () => {
    test("uses the stable identity of each task section", () => {
        expect(identifiedRowKey({ id: "task-1" })).toBe("task-1");
        expect(identifiedRowKey({ id: 42 })).toBe(42);
        expect(projectRowKey({ key: 3 })).toBe(3);
        expect(eventRowKey({ seq: 4 })).toBe(4);
        expect(versionRowKey({ version: 5 })).toBe(5);
    });

    test("reload keeps the rows on screen until the new ones arrive, and reads as many as were shown", async () => {
        const limits: number[] = [];
        let store = [1, 2, 3];
        let answer: Promise<void> = Promise.resolve();
        const list = new TaskPageList<number>(async (cursor, limit) => {
            limits.push(limit);
            await answer;
            const start = cursor === null ? 0 : Number(cursor);
            const items = store.slice(start, start + limit);
            return { items, nextCursor: start + limit < store.length ? String(start + limit) : null };
        }, 2, 4);
        await list.load();
        await list.loadMore();
        expect(list.snapshot().items).toEqual([1, 2, 3]);
        store = [9, 1, 3];
        const gate = deferred<void>();
        answer = gate.promise;
        const reading = list.reload();
        expect(list.snapshot()).toMatchObject({ items: [1, 2, 3], status: "ready" });
        gate.resolve();
        await reading;
        expect(list.snapshot()).toMatchObject({ items: [9, 1, 3], status: "ready", nextCursor: null });
        expect(limits).toEqual([2, 2, 3]);
    });

    test("a row added or removed during a reload is not undone by its answer", async () => {
        let answer: Promise<Page<number>> = Promise.resolve({ items: [1, 2], nextCursor: null });
        const list = new TaskPageList<number>(() => answer, 4, 8);
        await list.load();
        const pending = deferred<Page<number>>();
        answer = pending.promise;
        const reading = list.reload();
        list.upsert(7);
        list.remove(2);
        pending.resolve({ items: [1, 2], nextCursor: null });
        await reading;
        expect(list.snapshot().items).toEqual([7, 1]);
    });

    test("a failed reload keeps the rows and says why", async () => {
        let fail = false;
        const list = new TaskPageList<number>(async () => {
            if (fail) throw new Error("unavailable");
            return { items: [1], nextCursor: null };
        }, 4, 8);
        await list.load();
        fail = true;
        await list.reload();
        expect(list.snapshot()).toMatchObject({ items: [1], status: "ready", error: "unavailable" });
    });

    test("distinguishes unknown, loading, empty and failed, and notifies subscribers", async () => {
        const pending = deferred<Page<number>>();
        const list = new TaskPageList(() => pending.promise, 2, 4);
        let notifications = 0;
        const unsubscribe = list.subscribe(() => { notifications++; });
        expect(list.snapshot().status).toBe("unknown");
        const loading = list.load();
        expect(list.snapshot().status).toBe("loading");
        pending.resolve({ items: [], nextCursor: null });
        await loading;
        expect(list.snapshot()).toEqual({ items: [], nextCursor: null, status: "ready", error: null, loadingMore: false, capped: false });
        expect(notifications).toBe(2);
        unsubscribe();
        await list.refresh();
        expect(notifications).toBe(2);
        const failed = new TaskPageList<number>(async () => { throw new Error("unavailable"); }, 2, 4);
        await failed.load();
        expect(failed.snapshot().status).toBe("failed");
        expect(failed.snapshot().error).toBe("unavailable");
        expect(failed.snapshot().items).toEqual([]);
    });

    test("caps oversized pages and requests only remaining capacity", async () => {
        const calls: Array<[string | null, number]> = [];
        const list = new TaskPageList<number>(async (cursor, limit) => {
            calls.push([cursor, limit]);
            return cursor === null ? { items: [1, 2], nextCursor: "next" } : { items: [3, 4, 5], nextCursor: "more" };
        }, 2, 3);
        await list.load();
        await list.loadMore();
        await list.loadMore();
        expect(calls).toEqual([[null, 2], ["next", 1]]);
        expect(list.snapshot()).toEqual({ items: [1, 2, 3], nextCursor: null, status: "ready", error: null, loadingMore: false, capped: true });
        const oversized = new TaskPageList(async () => ({ items: [1, 2, 3], nextCursor: null }), 2, 2);
        await oversized.load();
        expect(oversized.snapshot().items).toEqual([1, 2]);
        expect(oversized.snapshot().capped).toBe(true);
    });

    test("deduplicates overlapping pages by identity and retains the first row", async () => {
        interface Row {
            id: string;
            title: string;
        }
        const first = { id: "one", title: "First" };
        const duplicate = { id: "one", title: "Changed" };
        const second = { id: "two", title: "Second" };
        const third = { id: "three", title: "Third" };
        const pages: Record<string, Page<Row>> = {
            first: { items: [first, duplicate, second], nextCursor: "next" },
            next: { items: [duplicate, third, third], nextCursor: null },
        };
        const calls: Array<[string | null, number]> = [];
        const list = new TaskPageList<Row>(async (cursor, limit) => {
            calls.push([cursor, limit]);
            return pages[cursor ?? "first"]!;
        }, 3, 3, (row) => row.id);
        await list.load();
        expect(list.snapshot().items).toEqual([first, second]);
        expect(list.snapshot().nextCursor).toBe("next");
        await list.loadMore();
        expect(calls).toEqual([[null, 3], ["next", 1]]);
        expect(list.snapshot().items).toEqual([first, second, third]);
        expect(list.snapshot().capped).toBe(false);
        expect(list.snapshot().nextCursor).toBeNull();
    });

    test("deduplication retains the cap when additional unique rows remain", async () => {
        const list = new TaskPageList(async () => ({
            items: [{ id: 1 }, { id: 1 }, { id: 2 }, { id: 3 }],
            nextCursor: null,
        }), 3, 2, (row) => row.id);
        await list.load();
        expect(list.snapshot().items).toEqual([{ id: 1 }, { id: 2 }]);
        expect(list.snapshot().capped).toBe(true);
        expect(list.snapshot().nextCursor).toBeNull();
    });

    test("coalesces concurrent more requests and retries the same cursor after failure", async () => {
        const pending = deferred<Page<number>>();
        const calls: Array<string | null> = [];
        const list = new TaskPageList<number>(async (cursor) => {
            calls.push(cursor);
            if (cursor === null) return { items: [1], nextCursor: "next" };
            if (calls.length === 2) return pending.promise;
            return { items: [2], nextCursor: null };
        }, 2, 4);
        await list.load();
        const first = list.loadMore();
        await list.loadMore();
        expect(list.snapshot().loadingMore).toBe(true);
        pending.reject(new Error("retry"));
        await first;
        expect(list.snapshot()).toEqual({ items: [1], nextCursor: "next", status: "ready", error: "retry", loadingMore: false, capped: false });
        await list.loadMore();
        expect(calls).toEqual([null, "next", "next"]);
        expect(list.snapshot().items).toEqual([1, 2]);
    });

    test("reset invalidates stale first pages and load-more failures", async () => {
        const first = deferred<Page<number>>();
        const more = deferred<Page<number>>();
        let calls = 0;
        const list = new TaskPageList<number>(async () => {
            calls++;
            if (calls === 1) return first.promise;
            if (calls === 2) return { items: [2], nextCursor: "next" };
            if (calls === 3) return more.promise;
            return { items: [4], nextCursor: null };
        }, 2, 4);
        const old = list.load();
        await list.refresh();
        first.resolve({ items: [1], nextCursor: null });
        await old;
        expect(list.snapshot().items).toEqual([2]);
        const oldMore = list.loadMore();
        await list.load();
        more.reject(new Error("stale"));
        await oldMore;
        expect(list.snapshot().items).toEqual([4]);
        expect(list.snapshot().error).toBeNull();
    });

    test("bounds in-flight changes and permits retry after overflow", async () => {
        const pending = deferred<Page<number>>();
        let calls = 0;
        const list = new TaskPageList<number>(async () => {
            calls++;
            return calls === 1 ? pending.promise : { items: [10], nextCursor: null };
        }, 2, 2);
        const loading = list.load();
        for (let value = 1; value <= 5; value++) list.remove(value);
        expect(list.snapshot().status).toBe("failed");
        expect(list.snapshot().error).toContain("Try again");
        pending.resolve({ items: [1], nextCursor: null });
        await loading;
        expect(list.snapshot().items).toEqual([]);
        await list.load();
        expect(list.snapshot().status).toBe("ready");
        expect(list.snapshot().items).toEqual([10]);
    });

    test("dispose invalidates work and clears listeners", async () => {
        const pending = deferred<Page<number>>();
        const list = new TaskPageList(() => pending.promise, 1, 1);
        let notifications = 0;
        list.subscribe(() => { notifications++; });
        const loading = list.load();
        list.dispose();
        pending.resolve({ items: [1], nextCursor: null });
        await loading;
        await list.load();
        expect(notifications).toBe(1);
        expect(list.snapshot().items).toEqual([]);
    });
});
