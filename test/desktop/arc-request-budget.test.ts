import { expect, test } from "bun:test";
import { ArcRequestBudget, ArcRequestBusyError } from "../../clients/ui/src/pages/arc/request-budget.ts";

async function flush(): Promise<void> {
    for (let index = 0; index < 6; index++) await Promise.resolve();
}

test("@core user actions wait ahead of polls and the waiting queue is bounded", async () => {
    const budget = new ArcRequestBudget();
    const occupied = Array.from({ length: 8 }, () => budget.tryAcquire()!);
    expect(occupied.every(Boolean)).toBe(true);
    expect(budget.tryAcquire()).toBeNull();

    const order: number[] = [];
    const waiting = Array.from({ length: 8 }, (_, index) => budget.acquire(new AbortController().signal).then((lease) => {
        order.push(index);
        return lease;
    }));
    expect(budget.tryAcquire()).toBeNull();
    await expect(budget.acquire(new AbortController().signal)).rejects.toBeInstanceOf(ArcRequestBusyError);

    occupied[0]!.release();
    occupied[0]!.release();
    await flush();
    expect(order).toEqual([0]);
    expect(budget.tryAcquire()).toBeNull();
    occupied[1]!.release();
    await flush();
    expect(order).toEqual([0, 1]);
    for (const lease of occupied.slice(2)) lease.release();
    const granted = await Promise.all(waiting);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(budget.tryAcquire()).toBeNull();
    for (const lease of granted) lease.release();
    const after = budget.tryAcquire();
    expect(after).not.toBeNull();
    after?.release();
});

test("@core cancelling queued work removes it without consuming a slot", async () => {
    const budget = new ArcRequestBudget();
    const occupied = Array.from({ length: 8 }, () => budget.tryAcquire()!);
    const cancelled = new AbortController();
    const waiting = budget.acquire(cancelled.signal);
    cancelled.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    occupied[0]!.release();
    const next = budget.tryAcquire();
    expect(next).not.toBeNull();
    next?.release();
    for (const lease of occupied.slice(1)) lease.release();
    await expect(budget.acquire(cancelled.signal)).rejects.toMatchObject({ name: "AbortError" });
});

test("distinct actions keep distinct slots rather than coalescing", async () => {
    const budget = new ArcRequestBudget();
    const occupied = Array.from({ length: 8 }, () => budget.tryAcquire()!);
    const first = budget.acquire(new AbortController().signal);
    const second = budget.acquire(new AbortController().signal);
    occupied[0]!.release();
    occupied[1]!.release();
    const firstLease = await first;
    const secondLease = await second;
    expect(firstLease).not.toBe(secondLease);
    expect(budget.tryAcquire()).toBeNull();
    firstLease.release();
    secondLease.release();
    for (const lease of occupied.slice(2)) lease.release();
});
