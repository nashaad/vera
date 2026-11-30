import { describe, expect, test } from "bun:test";
import { ArcBoardController, type ArcBoardCountPage } from "../../clients/ui/src/pages/arc/board-controller";
import type { ArcPageClock, ArcPageVisibility } from "../../clients/ui/src/pages/arc/page-controller";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget";
class Clock implements ArcPageClock {
    next = 0;
    intervals = new Map<number, () => void>();
    timeouts = new Map<number, () => void>();
    setInterval(callback: () => void): unknown {
        const id = ++this.next;
        this.intervals.set(id, callback);
        return id;
    }
    clearInterval(id: unknown): void {
        this.intervals.delete(id as number);
    }
    setTimeout(callback: () => void): unknown {
        const id = ++this.next;
        this.timeouts.set(id, callback);
        return id;
    }
    clearTimeout(id: unknown): void {
        this.timeouts.delete(id as number);
    }
    tick(): void {
        for (const callback of [...this.intervals.values()])
            callback();
    }
    expire(): void {
        for (const callback of [...this.timeouts.values()])
            callback();
    }
}
class Visibility implements ArcPageVisibility {
    visible = true;
    listeners = new Set<() => void>();
    isVisible(): boolean {
        return this.visible;
    }
    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    set(visible: boolean): void {
        this.visible = visible;
        for (const listener of this.listeners)
            listener();
    }
}
async function flush(): Promise<void> {
    for (let i = 0; i < 80; i++)
        await Promise.resolve();
}
describe("Arc board controller", () => {
    test("@core caps groups at 200 and reconciles keyed columns across boundaries", async () => {
        let keys = Array.from({ length: 260 }, (_, i) => `g${String(i).padStart(3, "0")}`);
        const clock = new Clock();
        const visibility = new Visibility();
        const requests: string[] = [];
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility,
            budget: new ArcRequestBudget(),
            count: async ({ cursor, limit, query }) => {
                requests.push(`${query}:${cursor}`);
                const start = cursor === null ? 0 : keys.findIndex((key) => key > cursor);
                const groups = keys.slice(start, start + limit).map((key) => ({ key, count: 1 }));
                return {
                    groups,
                    nextCursor: start + limit < keys.length ? groups.at(-1)!.key : null
                };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (filter, key) => `${filter}:${key}`,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        for (let i = 0; i < 4; i++) {
            board.nearEnd();
            await flush();
        }
        expect(board.getState().columns).toHaveLength(200);
        board.setVisible(["g049", "g050"], { key: "g049" });
        await flush();
        const kept = board.getState().columns[50]!.controller;
        const removed = board.getState().columns[49]!.controller;
        keys = ["g-01", ...keys];
        clock.tick();
        await flush();
        expect(board.getState().anchor).toEqual({ key: "g049", index: 50 });
        expect(board.getState().columns[50]!.controller).toBe(removed);
        board.setVisible(["g049", "g050"], { key: "g050" });
        keys = keys.filter((key) => key !== "g049");
        board.refresh();
        await flush();
        expect(board.getState().columns).toHaveLength(200);
        expect(board.getState().columns[0]!.key).toBe("g-01");
        expect(board.getState().columns.some((column) => column.key === "g049")).toBe(false);
        expect(board.getState().columns[50]!.controller).toBe(kept);
        expect(removed!.getState().page).toBeNull();
        expect(board.getState().anchor).toEqual({ key: "g050", index: 50 });
        keys = ["g-02", ...keys];
        board.refresh();
        await flush();
        expect(board.getState().anchor).toEqual({ key: "g050", index: 51 });
        expect(board.getState().columns[51]!.controller).toBe(kept);
        keys = keys.filter((key) => key !== "g050");
        board.refresh();
        await flush();
        expect(board.getState().anchor).toBeNull();
        expect(kept!.getState().page).toBeNull();
        board.setVisible([], null);
        board.setFilter("filtered");
        await flush();
        expect(board.getState().columns).toHaveLength(50);
        expect(requests.at(-1)).toBe("filtered:null");
        board.dispose();
        expect(clock.intervals.size).toBe(0);
        expect(clock.timeouts.size).toBe(0);
    });
    test("@core the last group page fits the cap and retains the next cursor", async () => {
        const keys = Array.from({ length: 300 }, (_, index) => `g${String(index).padStart(3, "0")}`);
        const clock = new Clock();
        const limits: number[] = [];
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility: new Visibility(),
            limit: 75,
            budget: new ArcRequestBudget(),
            count: async ({ cursor, limit }) => {
                limits.push(limit);
                const start = cursor === null ? 0 : keys.indexOf(cursor) + 1;
                const groups = keys.slice(start, start + limit).map((key) => ({ key, count: 1 }));
                return {
                    groups,
                    nextCursor: start + groups.length < keys.length ? groups.at(-1)!.key : null
                };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        board.nearEnd();
        await flush();
        board.nearEnd();
        await flush();
        expect(limits).toEqual([75, 75, 50]);
        expect(board.getState().columns).toHaveLength(200);
        expect(board.getState().nextCursor).toBe("g199");
        board.nearEnd();
        await flush();
        expect(limits).toEqual([75, 75, 50]);
        board.refresh();
        await flush();
        expect(limits).toEqual([75, 75, 50, 75, 75, 50]);
        expect(board.getState().columns).toHaveLength(200);
        expect(board.getState().nextCursor).toBe("g199");
        board.dispose();
    });
    test("@core duplicate pages cannot make a full refresh exceed four requests", async () => {
        const keys = Array.from({ length: 250 }, (_, index) => `g${String(index).padStart(3, "0")}`);
        const clock = new Clock();
        let duplicate = false;
        let reads = 0;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility: new Visibility(),
            budget: new ArcRequestBudget(),
            count: async ({ cursor, limit }) => {
                reads++;
                const start = cursor === null ? 0 : keys.indexOf(cursor) + (duplicate ? 0 : 1);
                const page = keys.slice(start, start + limit);
                return {
                    groups: page.map((key) => ({ key, count: 1 })),
                    nextCursor: page.at(-1) ?? null
                };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        for (let page = 0; page < 3; page++) {
            board.nearEnd();
            await flush();
        }
        expect(board.getState().columns).toHaveLength(200);
        duplicate = true;
        const before = reads;
        board.refresh();
        await flush();
        expect(reads - before).toBe(4);
        expect(board.getState().columns).toHaveLength(200);
        expect(board.getState().stale).toBe(true);
        expect(String(board.getState().error)).toContain("exceeded its limit");
        board.dispose();
    });
    test("@core refreshing a short group page does not load unrequested headers", async () => {
        const keys = Array.from({ length: 150 }, (_, index) => `g${String(index).padStart(3, "0")}`);
        const limits: number[] = [];
        const board = new ArcBoardController({
            filter: "all",
            clock: new Clock(),
            visibility: new Visibility(),
            limit: 75,
            budget: new ArcRequestBudget(),
            count: async ({ limit }) => {
                limits.push(limit);
                const size = limits.length === 1 ? 60 : limit;
                return {
                    groups: keys.slice(0, size).map((key) => ({ key, count: 1 })),
                    nextCursor: keys[size - 1]!
                };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        expect(board.getState().columns).toHaveLength(60);
        board.refresh();
        await flush();
        expect(limits).toEqual([75, 60]);
        expect(board.getState().columns).toHaveLength(60);
        expect(board.getState().nextCursor).toBe("g059");
        board.dispose();
    });
    test("@core unchanged polls do not notify and only visible columns poll", async () => {
        const clock = new Clock();
        const visibility = new Visibility();
        const lists: string[] = [];
        const counts: (string | null)[] = [];
        const board = new ArcBoardController<string, never, string, string>({
            filter: "all",
            clock,
            visibility,
            limit: 2,
            budget: new ArcRequestBudget(),
            count: async ({ cursor }) => {
                counts.push(cursor);
                return cursor === null
                    ? {
                        groups: [{ key: "a", count: 1 }, { key: "b", count: 2 }],
                        nextCursor: "b"
                    }
                    : { groups: [{ key: "c", count: 3 }], nextCursor: null };
            },
            list: async ({ query }) => {
                lists.push(query);
                return { items: [], nextCursor: null };
            },
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        board.nearEnd();
        await flush();
        board.setVisible(["b"], { key: "b" });
        await flush();
        let notifications = 0;
        board.subscribe(() => notifications++);
        clock.tick();
        await flush();
        expect(counts.slice(-2)).toEqual([null, "b"]);
        expect(lists).toEqual(["b", "b"]);
        expect(notifications).toBe(0);
        board.setVisible(["c"], { key: "c" });
        await flush();
        clock.tick();
        await flush();
        expect(lists).toEqual(["b", "b", "c", "c"]);
        board.dispose();
    });
    test("@core count and column requests share slots and queued actions precede polls", async () => {
        const clock = new Clock();
        const visibility = new Visibility();
        const budget = new ArcRequestBudget();
        const leases = Array.from({ length: 7 }, () => budget.tryAcquire()!);
        let finishList!: () => void;
        let countCalls = 0;
        let listCalls = 0;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility,
            budget,
            count: async ({ cursor }) => {
                countCalls++;
                return cursor === null
                    ? { groups: [{ key: "a", count: 1 }], nextCursor: "a" }
                    : { groups: [{ key: "b", count: 1 }], nextCursor: null };
            },
            list: async () => {
                listCalls++;
                await new Promise<void>((resolve) => {
                    finishList = resolve;
                });
                return { items: [], nextCursor: null };
            },
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        board.setVisible(["a"], { key: "a" });
        await flush();
        expect(listCalls).toBe(1);
        clock.tick();
        await flush();
        expect(countCalls).toBe(1);
        board.nearEnd();
        await flush();
        expect(countCalls).toBe(1);
        finishList();
        await flush();
        expect(countCalls).toBe(2);
        expect(board.getState().columns.map((column) => column.key)).toEqual(["a", "b"]);
        board.dispose();
        for (const lease of leases)
            lease.release();
    });
    test("@core hide and stop abort counts and ignore late responses", async () => {
        const clock = new Clock();
        const visibility = new Visibility();
        const pending: {
            signal: AbortSignal;
            resolve: (page: ArcBoardCountPage<string>) => void;
        }[] = [];
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility,
            budget: new ArcRequestBudget(),
            count: ({ signal }) => new Promise<ArcBoardCountPage<string>>((resolve) => pending.push({ signal, resolve })),
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        visibility.set(false);
        expect(pending[0]!.signal.aborted).toBe(true);
        pending[0]!.resolve({ groups: [{ key: "hidden", count: 1 }], nextCursor: null });
        await flush();
        expect(board.getState().columns).toEqual([]);
        visibility.set(true);
        await flush();
        board.stop();
        expect(pending[1]!.signal.aborted).toBe(true);
        pending[1]!.resolve({ groups: [{ key: "stopped", count: 1 }], nextCursor: null });
        await flush();
        expect(board.getState().columns).toEqual([]);
        expect(clock.intervals.size).toBe(0);
        expect(clock.timeouts.size).toBe(0);
        board.dispose();
    });
    test("@core skips busy polls and cancels queued actions on hide", async () => {
        const clock = new Clock();
        const visibility = new Visibility();
        const budget = new ArcRequestBudget();
        const leases = Array.from({ length: 8 }, () => budget.tryAcquire()!);
        let calls = 0;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility,
            budget,
            count: async () => {
                calls++;
                return { groups: [{ key: "a", count: 1 }], nextCursor: null };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        expect(calls).toBe(0);
        visibility.set(false);
        await flush();
        leases[0]!.release();
        await flush();
        expect(calls).toBe(0);
        visibility.set(true);
        await flush();
        expect(calls).toBe(1);
        const held = budget.tryAcquire()!;
        clock.tick();
        await flush();
        expect(calls).toBe(1);
        held.release();
        clock.tick();
        await flush();
        expect(calls).toBe(2);
        board.dispose();
        for (const lease of leases)
            lease.release();
    });
    test("@core a failed refresh marks a successfully loaded empty board stale", async () => {
        const clock = new Clock();
        let fail = false;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility: new Visibility(),
            budget: new ArcRequestBudget(),
            count: async () => {
                if (fail)
                    throw new Error("offline");
                return { groups: [], nextCursor: null };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        expect(board.getState()).toMatchObject({ columns: [], loading: false, stale: false, error: null });
        fail = true;
        board.refresh();
        await flush();
        expect(board.getState().stale).toBe(true);
        expect(String(board.getState().error)).toContain("offline");
        board.setFilter("filtered");
        await flush();
        expect(board.getState().stale).toBe(false);
        fail = false;
        board.refresh();
        await flush();
        expect(board.getState()).toMatchObject({ stale: false, error: null });
        board.dispose();
    });
    test("invalid count results fail instead of leaving the board loading", async () => {
        const clock = new Clock();
        let invalid = true;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility: new Visibility(),
            budget: new ArcRequestBudget(),
            count: async () => invalid
                ? null as unknown as ArcBoardCountPage<string>
                : { groups: [], nextCursor: null },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        expect(board.getState().loading).toBe(false);
        expect(String(board.getState().error)).toContain("Invalid count page");
        invalid = false;
        board.refresh();
        await flush();
        expect(board.getState()).toMatchObject({ loading: false, stale: false, error: null });
        board.dispose();
    });
    test("@core a count walk cannot spin on endlessly changing duplicate pages", async () => {
        const clock = new Clock();
        let duplicatePages = false;
        let calls = 0;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility: new Visibility(),
            limit: 2,
            budget: new ArcRequestBudget(),
            count: async () => {
                calls++;
                if (duplicatePages)
                    return { groups: [{ key: "a", count: 1 }], nextCursor: String(calls) };
                return {
                    groups: [{ key: "a", count: 1 }, { key: "b", count: 1 }],
                    nextCursor: "b"
                };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key: string) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        duplicatePages = true;
        const before = calls;
        board.refresh();
        await flush();
        expect(calls - before).toBe(3);
        expect(board.getState().columns.map((column) => column.key)).toEqual(["a", "b"]);
        expect(board.getState().stale).toBe(true);
        expect(String(board.getState().error)).toContain("exceeded its limit");
        board.dispose();
    });
    test("@core deduplicates a moving group and ignores a late timed out response", async () => {
        const clock = new Clock();
        const visibility = new Visibility();
        let mode = 0;
        let resolveLate!: (page: ArcBoardCountPage<string>) => void;
        const board = new ArcBoardController({
            filter: "all",
            clock,
            visibility,
            limit: 2,
            budget: new ArcRequestBudget(),
            count: async ({ cursor }) => {
                if (mode === 2)
                    return new Promise<ArcBoardCountPage<string>>((resolve) => {
                        resolveLate = resolve;
                    });
                if (mode === 0)
                    return cursor === null ? {
                        groups: [{ key: "a", count: 1 }, { key: "b", count: 1 }],
                        nextCursor: "b"
                    } : { groups: [{ key: "c", count: 1 }], nextCursor: null };
                return cursor === null ? {
                    groups: [{ key: "a", count: 1 }, { key: "b", count: 1 }],
                    nextCursor: "b"
                } : {
                    groups: [{ key: "b", count: 2 }, { key: "c", count: 1 }],
                    nextCursor: null
                };
            },
            list: async () => ({ items: [], nextCursor: null }),
            groupQuery: (_, key) => key,
            samePage: () => true,
            sameError: Object.is,
        });
        board.start();
        await flush();
        board.nearEnd();
        await flush();
        mode = 1;
        board.refresh();
        await flush();
        expect(board.getState().columns.map((column) => column.key)).toEqual(["a", "b", "c"]);
        mode = 2;
        board.refresh();
        await flush();
        clock.expire();
        await flush();
        expect(String(board.getState().error)).toContain("timed out");
        resolveLate({ groups: [{ key: "late", count: 1 }], nextCursor: null });
        await flush();
        expect(board.getState().columns.map((column) => column.key)).toEqual(["a", "b", "c"]);
        visibility.set(false);
        expect(clock.intervals.size).toBe(0);
        board.dispose();
    });
});
