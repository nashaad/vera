import { describe, expect, test } from "bun:test";

import { ArcBoardController, type ArcBoardCountPage } from "../../clients/ui/src/pages/arc/board-controller.ts";
import { ArcPageController, type ArcPage, type ArcPageClock } from "../../clients/ui/src/pages/arc/page-controller.ts";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((accept) => { resolve = accept; });
    return { promise, resolve };
}

async function flush(): Promise<void> {
    for (let count = 0; count < 30; count++) {
        await Promise.resolve();
    }
}

class Clock implements ArcPageClock {
    private next = 0;
    readonly timers = new Map<number, () => void>();

    setInterval(callback: () => void): number {
        const handle = ++this.next;
        this.timers.set(handle, callback);
        return handle;
    }

    clearInterval(handle: unknown): void {
        this.timers.delete(handle as number);
    }

    setTimeout(callback: () => void): number {
        const handle = ++this.next;
        this.timers.set(handle, callback);
        return handle;
    }

    clearTimeout(handle: unknown): void {
        this.timers.delete(handle as number);
    }
}

const visibility = {
    isVisible: () => true,
    subscribe: () => () => {},
};

describe("Arc refresh after create", () => {
    test("@core user refresh replaces an active poll and waits for a shared slot", async () => {
        const budget = new ArcRequestBudget();
        const clock = new Clock();
        const pending = deferred<ArcPage<number>>();
        const signals: AbortSignal[] = [];
        let calls = 0;
        const page = new ArcPageController<number, string>({
            query: "all",
            budget,
            clock,
            visibility,
            samePage: (left, right) => left.items.join(",") === right.items.join(","),
            sameError: Object.is,
            fetch: ({ signal }) => {
                calls++;
                signals.push(signal);
                if (calls === 2) {
                    return pending.promise;
                }
                return Promise.resolve({ items: [calls], nextCursor: null });
            },
        });
        page.start();
        await flush();
        page.refresh();
        await flush();
        const occupied = Array.from({ length: 7 }, () => budget.tryAcquire()!);
        page.refreshNow();
        await flush();
        expect(signals[1]!.aborted).toBe(true);
        expect(calls).toBe(2);
        pending.resolve({ items: [99], nextCursor: null });
        await flush();
        expect(calls).toBe(3);
        expect(page.getState().page?.items).toEqual([3]);
        page.dispose();
        for (const lease of occupied) {
            lease.release();
        }
        expect(clock.timers.size).toBe(0);
    });

    test("@core a board refresh replaces an active count and refreshes visible columns", async () => {
        const clock = new Clock();
        const pending = deferred<ArcBoardCountPage<string>>();
        let countCalls = 0;
        let listCalls = 0;
        const board = new ArcBoardController<string, number, string, string>({
            filter: "all",
            budget: new ArcRequestBudget(),
            clock,
            visibility,
            count: () => {
                countCalls++;
                if (countCalls === 2) {
                    return pending.promise;
                }
                return Promise.resolve({ groups: [{ key: "planned", count: countCalls }], nextCursor: null });
            },
            list: async () => {
                listCalls++;
                return { items: [listCalls], nextCursor: null };
            },
            groupQuery: (_, key) => key,
            samePage: (left, right) => left.items.join(",") === right.items.join(","),
            sameError: Object.is,
        });
        board.start();
        await flush();
        board.setVisible(["planned"], { key: "planned" });
        await flush();
        expect(listCalls).toBe(1);
        board.refresh();
        await flush();
        board.refreshNow();
        await flush();
        expect(countCalls).toBe(3);
        expect(listCalls).toBe(2);
        expect(board.getState().columns[0]?.count).toBe(3);
        pending.resolve({ groups: [{ key: "late", count: 1 }], nextCursor: null });
        await flush();
        expect(board.getState().columns.map((column) => column.key)).toEqual(["planned"]);
        board.dispose();
        expect(clock.timers.size).toBe(0);
    });
});
