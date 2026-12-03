import { describe, expect, test } from "bun:test";
import { ArcPageController, type ArcPage, type ArcPageClock, type ArcPageRequest, type ArcPageVisibility } from "../../clients/ui/src/pages/arc/page-controller";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";

interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T): void;
    reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
}

async function flush(): Promise<void> {
    for (let i = 0; i < 12; i++) await Promise.resolve();
}

interface Timer {
    callback: () => void;
    at: number;
    interval: number | null;
}

class Clock implements ArcPageClock {
    now = 0;
    next = 0;
    timers = new Map<number, Timer>();
    setInterval(callback: () => void, milliseconds: number): unknown {
        expect(milliseconds).toBe(3000);
        return this.add(callback, milliseconds, milliseconds);
    }
    clearInterval(handle: unknown): void { this.timers.delete(handle as number); }
    setTimeout(callback: () => void, milliseconds: number): unknown {
        expect(milliseconds).toBe(10000);
        return this.add(callback, milliseconds, null);
    }
    clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
    add(callback: () => void, milliseconds: number, interval: number | null): number {
        const id = ++this.next;
        this.timers.set(id, { callback, at: this.now + milliseconds, interval });
        return id;
    }
    advance(milliseconds: number): void {
        const end = this.now + milliseconds;
        while (true) {
            const entry = [...this.timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!entry) break;
            const [id, timer] = entry;
            this.now = timer.at;
            if (timer.interval === null) this.timers.delete(id);
            else timer.at += timer.interval;
            timer.callback();
        }
        this.now = end;
    }
}

class Visibility implements ArcPageVisibility {
    windowShown = true;
    pageShown = true;
    listeners = new Set<() => void>();

    isVisible(): boolean {
        return this.windowShown && this.pageShown;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    set(windowShown: boolean, pageShown: boolean): void {
        this.windowShown = windowShown;
        this.pageShown = pageShown;
        for (const listener of this.listeners) listener();
    }
}

function samePage(left: ArcPage<number>, right: ArcPage<number>): boolean {
    return left.nextCursor === right.nextCursor
        && left.items.length === right.items.length
        && left.items.every((value, index) => value === right.items[index]);
}

function sameError(left: unknown, right: unknown): boolean {
    if (left instanceof Error && right instanceof Error) {
        return left.name === right.name && left.message === right.message;
    }
    return Object.is(left, right);
}

function setup() {
    const clock = new Clock();
    const visibility = new Visibility();
    const budget = new ArcRequestBudget();
    const requests: ArcPageRequest<string>[] = [];
    const replies: Deferred<ArcPage<number>>[] = [];
    const controller = new ArcPageController({ query: "all", clock, visibility, budget, samePage, sameError, fetch: (request) => {
        requests.push(request);
        const reply = deferred<ArcPage<number>>();
        replies.push(reply);
        return reply.promise;
    } });
    return { clock, visibility, budget, requests, replies, controller };
}

describe("Arc page controller", () => {
    test("@core bounds history while retaining the first page", async () => {
        const clock = new Clock();
        const requests: ArcPageRequest<string>[] = [];
        const controller = new ArcPageController({ query: "all", limit: 500, clock, budget: new ArcRequestBudget(), visibility: new Visibility(), samePage, sameError, fetch: async (request) => {
            requests.push(request);
            const position = request.cursor === null ? 0 : Number(request.cursor);
            return { items: [position], nextCursor: String(position + 1) };
        } });
        controller.start();
        await flush();
        for (let i = 0; i < 25; i++) { controller.next(); await flush(); }
        expect(controller.getState().backCount).toBe(20);
        for (let i = 0; i < 20; i++) { controller.previous(); await flush(); }
        expect(controller.getState().page?.items).toEqual([0]);
        controller.previous();
        expect(requests.length).toBe(46);
        expect(requests.every((request) => request.limit === 200)).toBe(true);
        controller.dispose();
    });

    test("times out a hung fetch, retries, and ignores its late result", async () => {
        const { controller, clock, requests, replies } = setup();
        controller.start(); await flush();
        clock.advance(9999); await flush();
        expect(requests).toHaveLength(1);
        clock.advance(1);
        expect(requests[0]!.signal.aborted).toBe(true);
        expect(controller.getState().loading).toBe(false);
        expect(String(controller.getState().error)).toContain("timed out");
        controller.refresh(); await flush();
        replies[1]!.resolve({ items: [2], nextCursor: null }); await flush();
        replies[0]!.resolve({ items: [1], nextCursor: null }); await flush();
        expect(controller.getState().page?.items).toEqual([2]);
        controller.dispose();
    });

    test("@core deadlines release slots held by abort-ignoring fetches and discard late results", async () => {
        const { controller, clock, requests, replies } = setup();
        controller.start(); await flush();
        for (let i = 0; i < 8; i++) { controller.setQuery(String(i)); await flush(); }
        expect(requests).toHaveLength(8);
        expect(requests.every((request) => request.signal.aborted)).toBe(true);
        expect(controller.getState()).toMatchObject({ loading: true, error: null });
        clock.advance(9_999); await flush();
        expect(requests).toHaveLength(8);
        clock.advance(1); await flush();
        expect(requests).toHaveLength(9);
        expect(requests[8]!.query).toBe("7");
        replies[8]!.resolve({ items: [7], nextCursor: null }); await flush();
        replies[0]!.resolve({ items: [0], nextCursor: null }); await flush();
        expect(controller.getState().page?.items).toEqual([7]);
        controller.dispose();
    });

    test("@core a queued Back replaces queued navigation while polls skip a full budget", async () => {
        const { controller, clock, budget, requests, replies } = setup();
        controller.start(); await flush();
        replies[0]!.resolve({ items: [0], nextCursor: "1" }); await flush();
        controller.next(); await flush();
        replies[1]!.resolve({ items: [1], nextCursor: "2" }); await flush();

        const occupied = Array.from({ length: 8 }, () => budget.tryAcquire()!);
        clock.advance(3_000); await flush();
        expect(requests).toHaveLength(2);
        expect(controller.getState()).toMatchObject({ loading: false, stale: false, error: null });
        controller.next(); await flush();
        expect(controller.getState()).toMatchObject({ loading: true, error: null });
        controller.previous(); await flush();
        expect(requests).toHaveLength(2);
        occupied[0]!.release(); await flush();
        expect(requests).toHaveLength(3);
        expect(requests[2]!.cursor).toBeNull();
        replies[2]!.resolve({ items: [0], nextCursor: "1" }); await flush();
        expect(controller.getState()).toMatchObject({ cursor: null, loading: false });
        for (const lease of occupied.slice(1)) lease.release();
        controller.dispose();
    });

    test("@core controllers share slots and waiting user work goes ahead of polls", async () => {
        const clock = new Clock();
        const budget = new ArcRequestBudget();
        const firstVisibility = new Visibility();
        const secondVisibility = new Visibility();
        const pollVisibility = new Visibility();
        let polls = 0;
        let secondStarts = 0;
        const secondReply = deferred<ArcPage<number>>();
        const polling = new ArcPageController({
            query: "poll", clock, visibility: pollVisibility, budget, samePage, sameError,
            fetch: async () => {
                polls++;
                return { items: [1], nextCursor: null };
            },
        });
        const first = new ArcPageController({
            query: "first", clock, visibility: firstVisibility, budget, samePage, sameError,
            fetch: ({ signal }) => new Promise<ArcPage<number>>((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
            }),
        });
        const second = new ArcPageController({
            query: "second", clock, visibility: secondVisibility, budget, samePage, sameError,
            fetch: () => {
                secondStarts++;
                return secondReply.promise;
            },
        });
        polling.start();
        await flush();
        const occupied = Array.from({ length: 7 }, () => budget.tryAcquire()!);
        first.start();
        second.start();
        await flush();
        expect(secondStarts).toBe(0);
        expect(second.getState()).toMatchObject({ loading: true, error: null });
        clock.advance(3_000);
        await flush();
        expect(polls).toBe(1);
        firstVisibility.set(false, true);
        await flush();
        expect(secondStarts).toBe(1);
        clock.advance(3_000);
        await flush();
        expect(polls).toBe(1);
        secondReply.resolve({ items: [2], nextCursor: null });
        await flush();
        clock.advance(3_000);
        await flush();
        expect(polls).toBe(2);
        first.dispose();
        second.dispose();
        polling.dispose();
        for (const lease of occupied) lease.release();
    });

    test("@core hiding a page releases a cooperatively cancelled slot", async () => {
        const clock = new Clock();
        const visibility = new Visibility();
        const budget = new ArcRequestBudget();
        const occupied = Array.from({ length: 7 }, () => budget.tryAcquire()!);
        const controller = new ArcPageController({
            query: "all", clock, visibility, budget, samePage, sameError,
            fetch: ({ signal }) => new Promise<ArcPage<number>>((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
            }),
        });
        controller.start(); await flush();
        expect(budget.tryAcquire()).toBeNull();
        visibility.set(false, true); await flush();
        const released = budget.tryAcquire();
        expect(released).not.toBeNull();
        expect(clock.timers.size).toBe(0);
        released?.release();
        for (const lease of occupied) lease.release();
        controller.dispose();
    });

    test("@core failed navigation preserves the visible cursor and history for polling", async () => {
        const { controller, clock, requests, replies } = setup();
        controller.start(); await flush();
        replies[0]!.resolve({ items: [0], nextCursor: "1" }); await flush();
        controller.next(); await flush();
        replies[1]!.reject(new Error("next failed")); await flush();
        expect(controller.getState()).toMatchObject({ cursor: null, pageCursor: null, backCount: 0, stale: true });
        clock.advance(3000); await flush();
        expect(requests[2]!.cursor).toBeNull();
        replies[2]!.resolve({ items: [0], nextCursor: "1" }); await flush();
        controller.next(); await flush();
        replies[3]!.resolve({ items: [1], nextCursor: "2" }); await flush();
        controller.previous(); await flush();
        replies[4]!.reject(new Error("previous failed")); await flush();
        expect(controller.getState()).toMatchObject({ cursor: "1", pageCursor: "1", backCount: 1, stale: true });
        clock.advance(3000); await flush();
        expect(requests[5]!.cursor).toBe("1");
        controller.dispose();
    });

    test("does not overlap polls and marks a failed refresh stale", async () => {
        const { controller, clock, replies } = setup();
        controller.start(); await flush();
        clock.advance(9000); await flush();
        expect(replies).toHaveLength(1);
        replies[0]!.resolve({ items: [1], nextCursor: null }); await flush();
        clock.advance(3000); await flush();
        replies[1]!.reject(new Error("offline")); await flush();
        expect(controller.getState()).toMatchObject({ stale: true, loading: false });
        clock.advance(3000); await flush();
        replies[2]!.resolve({ items: [2], nextCursor: null }); await flush();
        expect(controller.getState()).toMatchObject({ stale: false, error: null });
        controller.dispose();
    });

    test("@core unchanged refreshes do not notify listeners when equality is supplied", async () => {
        const clock = new Clock();
        const replies: Deferred<ArcPage<number>>[] = [];
        const controller = new ArcPageController({ query: "all", clock, budget: new ArcRequestBudget(), visibility: new Visibility(), samePage, sameError,
            fetch: () => { const reply = deferred<ArcPage<number>>(); replies.push(reply); return reply.promise; },
        });
        let notices = 0;
        controller.subscribe(() => { notices++; });
        controller.start(); await flush();
        replies[0]!.resolve({ items: [1], nextCursor: "next" }); await flush();
        const initialNotices = notices;
        clock.advance(3000); await flush();
        expect(notices).toBe(initialNotices);
        replies[1]!.resolve({ items: [1], nextCursor: "next" }); await flush();
        expect(notices).toBe(initialNotices);
        clock.advance(3000); await flush();
        replies[2]!.resolve({ items: [2], nextCursor: "next" }); await flush();
        expect(notices).toBe(initialNotices + 1);
        controller.dispose();
    });

    test("@core a changed next cursor is published even when the item comparison says equal", async () => {
        const clock = new Clock();
        const replies: Deferred<ArcPage<number>>[] = [];
        const controller = new ArcPageController({
            query: "all",
            clock,
            visibility: new Visibility(),
            budget: new ArcRequestBudget(),
            sameError,
            samePage: () => true,
            fetch: () => {
                const reply = deferred<ArcPage<number>>();
                replies.push(reply);
                return reply.promise;
            },
        });
        controller.start();
        await flush();
        replies[0]!.resolve({ items: [1], nextCursor: "old" });
        await flush();
        clock.advance(3_000);
        await flush();
        replies[1]!.resolve({ items: [1], nextCursor: "new" });
        await flush();
        expect(controller.getState().page?.nextCursor).toBe("new");
        controller.dispose();
    });

    test("@core pauses for hidden windows and pages, then refreshes the visible cursor", async () => {
        const { controller, clock, visibility, requests, replies } = setup();
        visibility.set(false, true);
        controller.start();
        await flush();
        expect(requests).toHaveLength(0);
        expect(clock.timers.size).toBe(0);

        visibility.set(true, false);
        clock.advance(30_000);
        await flush();
        expect(requests).toHaveLength(0);
        visibility.set(true, true);
        await flush();
        expect(requests).toHaveLength(1);
        replies[0]!.resolve({ items: [1], nextCursor: "next" });
        await flush();

        clock.advance(3_000);
        await flush();
        visibility.set(true, false);
        expect(requests[1]!.signal.aborted).toBe(true);
        expect(clock.timers.size).toBe(1);
        replies[1]!.resolve({ items: [99], nextCursor: null });
        await flush();
        expect(clock.timers.size).toBe(0);
        controller.setQuery("filtered");
        clock.advance(30_000);
        await flush();
        expect(requests).toHaveLength(2);
        expect(controller.getState().page).toBeNull();

        visibility.set(false, true);
        expect(clock.timers.size).toBe(0);
        visibility.set(true, true);
        await flush();
        expect(requests[2]).toMatchObject({ query: "filtered", cursor: null });
        replies[2]!.resolve({ items: [2], nextCursor: "next" });
        await flush();
        controller.next();
        await flush();
        visibility.set(false, true);
        expect(requests[3]!.signal.aborted).toBe(true);
        expect(controller.getState()).toMatchObject({ cursor: null, pageCursor: null, loading: false });
        visibility.set(true, true);
        await flush();
        expect(requests[4]).toMatchObject({ query: "filtered", cursor: null });
        controller.stop();
        expect(requests[4]!.signal.aborted).toBe(true);
        replies[3]!.resolve({ items: [3], nextCursor: null });
        replies[4]!.resolve({ items: [4], nextCursor: null });
        await flush();
        expect(visibility.listeners.size).toBe(0);
        expect(clock.timers.size).toBe(0);
        visibility.set(false, false);
        visibility.set(true, true);
        clock.advance(30_000);
        await flush();
        expect(requests).toHaveLength(5);
        controller.dispose();
    });

    test("@core a throwing page comparison publishes the new page", async () => {
        const clock = new Clock();
        const replies: Deferred<ArcPage<number>>[] = [];
        const controller = new ArcPageController({
            query: "all",
            clock,
            visibility: new Visibility(),
            budget: new ArcRequestBudget(),
            sameError,
            samePage: () => { throw new Error("comparison failed"); },
            fetch: () => {
                const reply = deferred<ArcPage<number>>();
                replies.push(reply);
                return reply.promise;
            },
        });
        let notices = 0;
        controller.subscribe(() => { notices++; });
        controller.start();
        await flush();
        replies[0]!.resolve({ items: [1], nextCursor: null });
        await flush();
        const previous = controller.getState().page;
        const before = notices;
        clock.advance(3_000);
        await flush();
        replies[1]!.resolve({ items: [1], nextCursor: null });
        await flush();
        expect(controller.getState().page).not.toBe(previous);
        expect(notices).toBe(before + 1);
        controller.dispose();
    });

    test("@core identical failed polls do not notify until the error or page changes", async () => {
        const { controller, clock, replies } = setup();
        let notices = 0;
        controller.subscribe(() => { notices++; });
        controller.start();
        await flush();
        replies[0]!.reject(new Error("offline"));
        await flush();
        const failed = controller.getState().error;
        const before = notices;
        clock.advance(3_000);
        await flush();
        expect(notices).toBe(before);
        replies[1]!.reject(new Error("offline"));
        await flush();
        expect(notices).toBe(before);
        expect(controller.getState().error).toBe(failed);
        clock.advance(3_000);
        await flush();
        replies[2]!.reject(new Error("different error"));
        await flush();
        expect(notices).toBe(before + 1);
        clock.advance(3_000);
        await flush();
        replies[3]!.resolve({ items: [1], nextCursor: null });
        await flush();
        expect(notices).toBe(before + 2);
        expect(controller.getState()).toMatchObject({ stale: false, error: null });
        controller.dispose();
    });

    test("repeated stale errors do not notify and a failed error comparison publishes", async () => {
        const clock = new Clock();
        const replies: Deferred<ArcPage<number>>[] = [];
        let throwComparison = false;
        const controller = new ArcPageController({
            query: "all",
            clock,
            visibility: new Visibility(),
            budget: new ArcRequestBudget(),
            samePage,
            sameError: (left, right) => {
                if (throwComparison) throw new Error("comparison failed");
                return sameError(left, right);
            },
            fetch: () => {
                const reply = deferred<ArcPage<number>>();
                replies.push(reply);
                return reply.promise;
            },
        });
        let notices = 0;
        controller.subscribe(() => { notices++; });
        controller.start();
        await flush();
        replies[0]!.resolve({ items: [1], nextCursor: null });
        await flush();
        clock.advance(3_000);
        await flush();
        replies[1]!.reject(new Error("offline"));
        await flush();
        const before = notices;
        clock.advance(3_000);
        await flush();
        replies[2]!.reject(new Error("offline"));
        await flush();
        expect(notices).toBe(before);
        expect(controller.getState().stale).toBe(true);
        throwComparison = true;
        clock.advance(3_000);
        await flush();
        replies[3]!.reject(new Error("offline"));
        await flush();
        expect(notices).toBe(before + 1);
        controller.dispose();
    });

    test("navigation cancels a pending background refresh", async () => {
        const { controller, clock, requests, replies } = setup();
        controller.start(); await flush();
        replies[0]!.resolve({ items: [1], nextCursor: "next" }); await flush();
        clock.advance(3000); await flush();
        controller.next(); await flush();
        expect(requests[1]!.signal.aborted).toBe(true);
        expect(requests[2]!.cursor).toBe("next");
        replies[2]!.resolve({ items: [2], nextCursor: null }); await flush();
        replies[1]!.resolve({ items: [0], nextCursor: "next" }); await flush();
        expect(controller.getState().page?.items).toEqual([2]);
        controller.dispose();
    });

    test("rejects pages over the requested limit without replacing a good page", async () => {
        const clock = new Clock();
        const replies: Deferred<ArcPage<number>>[] = [];
        const controller = new ArcPageController({ query: "all", limit: 2, clock, budget: new ArcRequestBudget(), visibility: new Visibility(), samePage, sameError, fetch: () => {
            const reply = deferred<ArcPage<number>>();
            replies.push(reply);
            return reply.promise;
        } });
        controller.start(); await flush();
        replies[0]!.resolve({ items: [1], nextCursor: null }); await flush();
        controller.refresh(); await flush();
        replies[1]!.resolve({ items: [2, 3, 4], nextCursor: null }); await flush();
        expect(controller.getState().page?.items).toEqual([1]);
        expect(controller.getState().stale).toBe(true);
        expect(String(controller.getState().error)).toContain("exceeds the requested limit");
        controller.dispose();
        expect(controller.getState().page).toBeNull();
    });

    test("stopping before a scheduled fetch starts does not call the fetcher", async () => {
        const { controller, requests } = setup();
        controller.start();
        controller.stop();
        await flush();
        expect(requests).toHaveLength(0);
        controller.dispose();
    });

    test("@core query reset and stop abort requests, and disposal prevents retries", async () => {
        const { controller, clock, requests, replies } = setup();
        controller.start(); await flush();
        controller.setQuery("filtered"); await flush();
        expect(requests[0]!.signal.aborted).toBe(true);
        expect(requests[1]).toMatchObject({ query: "filtered", cursor: null, limit: 50 });
        replies[0]!.resolve({ items: [0], nextCursor: null }); await flush();
        expect(controller.getState().page).toBeNull();
        controller.stop();
        expect(requests[1]!.signal.aborted).toBe(true);
        controller.setQuery("hidden"); controller.refresh(); clock.advance(30000); await flush();
        expect(requests).toHaveLength(2);
        controller.start(); await flush();
        expect(requests[2]!.query).toBe("hidden");
        controller.dispose();
        expect(requests[2]!.signal.aborted).toBe(true);
        replies[2]!.resolve({ items: [2], nextCursor: null }); await flush();
        controller.start(); controller.refresh(); clock.advance(30000); await flush();
        expect(requests).toHaveLength(3);
        expect(controller.getState().page).toBeNull();
        expect(clock.timers.size).toBe(0);
    });
});
