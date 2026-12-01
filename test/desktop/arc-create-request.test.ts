import { describe, expect, test } from "bun:test";

import {
    ArcCreateRequest,
    refreshArcForCreate,
    type ArcCreateClock,
    type ArcCreateResult,
} from "../../clients/ui/src/pages/arc/create-request.ts";
import { ArcRequestBudget, type ArcRequestLease } from "../../clients/ui/src/pages/arc/request-budget.ts";
import { bindArcCreateRequest, type ArcCreateBinding } from "../../clients/ui/src/pages/arc/use-create-request.ts";
import { ARC_PAGE_MAX_OUTSTANDING } from "../../clients/ui/src/state/frameBudget.ts";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((accept, decline) => {
        resolve = accept;
        reject = decline;
    });
    return { promise, resolve, reject };
}

function occupy(budget: ArcRequestBudget, count: number): ArcRequestLease[] {
    return Array.from({ length: count }, () => budget.tryAcquire()!);
}

async function flush(): Promise<void> {
    for (let count = 0; count < 20; count++) {
        await Promise.resolve();
    }
}

class Clock implements ArcCreateClock {
    private next = 0;
    readonly timers = new Map<number, () => void>();

    setTimeout(callback: () => void): number {
        const handle = ++this.next;
        this.timers.set(handle, callback);
        return handle;
    }

    clearTimeout(handle: unknown): void {
        this.timers.delete(handle as number);
    }

    fire(): void {
        const callback = this.timers.values().next().value as (() => void) | undefined;
        this.timers.clear();
        callback?.();
    }
}

describe("Arc create requests", () => {
    test("@core double submission sends once while waiting and sending", async () => {
        const budget = new ArcRequestBudget();
        const held = occupy(budget, ARC_PAGE_MAX_OUTSTANDING);
        const response = deferred<ArcCreateResult<{ id: string }>>();
        const sent: string[] = [];
        const opened: string[] = [];
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "task",
            budget,
            send: (title) => {
                sent.push(title);
                return response.promise;
            },
            validResult: (result) => Boolean(result?.id),
            onCreated: (result) => opened.push(result.id),
        });
        request.submit("First");
        request.submit("Second");
        expect(request.getState().phase).toBe("waiting");
        expect(sent).toEqual([]);
        held.pop()!.release();
        await flush();
        expect(request.getState().phase).toBe("sending");
        request.submit("Third");
        expect(sent).toEqual(["First"]);
        response.resolve({ ok: true, result: { id: "task-1" } });
        await flush();
        expect(opened).toEqual(["task-1"]);
        expect(request.getState().phase).toBe("complete");
        const available = budget.tryAcquire();
        expect(available).not.toBeNull();
        available?.release();
        for (const lease of held) {
            lease.release();
        }
    });

    test("@core transport failures and malformed success stay uncertain without resending", async () => {
        for (const response of [
            { ok: false, code: "transport", message: "Connection lost" },
            { ok: false, code: "result_too_large", message: "Response too large" },
            { ok: true, result: { id: "" } },
        ] as const) {
            let sends = 0;
            const request = new ArcCreateRequest<string, { id: string }>({
                kind: "task",
                send: async () => {
                    sends++;
                    return response;
                },
                validResult: (result) => Boolean(result?.id),
                onCreated: () => { throw new Error("unexpected creation callback"); },
            });
            request.submit("A");
            await flush();
            expect(request.getState()).toEqual({ phase: "uncertain", message: "The task may have been created." });
            request.submit("A");
            await flush();
            expect(sends).toBe(1);
        }
    });

    test("@core queued creation stays bound to its source after a connection change", async () => {
        const budget = new ArcRequestBudget();
        const held = occupy(budget, ARC_PAGE_MAX_OUTSTANDING);
        const sent: string[] = [];
        const opened: string[] = [];
        const first = {};
        const second = {};
        const binding = (source: object, name: string): ArcCreateBinding<string, { id: string }> => ({
            source,
            options: {
                kind: "task",
                budget,
                send: async () => {
                    sent.push(name);
                    return { ok: true, result: { id: name } };
                },
                validResult: () => true,
                onCreated: (result) => opened.push(result.id),
            },
        });
        let current = binding(first, "first");
        const request = new ArcCreateRequest(bindArcCreateRequest(current, () => current));
        request.submit("Draft");
        current = binding(second, "second");
        held.pop()!.release();
        await flush();
        expect(sent).toEqual(["first"]);
        expect(opened).toEqual([]);
        request.stop();
        for (const lease of held) {
            lease.release();
        }
    });

    test("@core a thrown transport failure remains uncertain", async () => {
        let calls = 0;
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "task",
            send: async () => {
                calls++;
                throw new Error("Connection lost");
            },
            validResult: () => true,
            onCreated: () => {},
        });
        request.submit("Draft");
        await flush();
        expect(request.getState()).toEqual({ phase: "uncertain", message: "The task may have been created." });
        request.submit("Draft");
        await flush();
        expect(calls).toBe(1);
    });

    test("@core an expired write retains its lease and ignores its late result", async () => {
        const budget = new ArcRequestBudget();
        const held = occupy(budget, ARC_PAGE_MAX_OUTSTANDING - 1);
        const clock = new Clock();
        const response = deferred<ArcCreateResult<{ name: string }>>();
        const created: string[] = [];
        const request = new ArcCreateRequest<string, { name: string }>({
            kind: "project",
            budget,
            clock,
            send: () => response.promise,
            validResult: (result) => Boolean(result?.name),
            onCreated: (result) => created.push(result.name),
        });
        request.submit("Garden");
        await flush();
        clock.fire();
        expect(request.getState()).toEqual({ phase: "uncertain", message: "The project may have been created." });
        expect(budget.tryAcquire()).toBeNull();
        response.resolve({ ok: true, result: { name: "Garden" } });
        await flush();
        expect(created).toEqual([]);
        expect(request.getState().phase).toBe("uncertain");
        const available = budget.tryAcquire();
        expect(available).not.toBeNull();
        available?.release();
        for (const lease of held) {
            lease.release();
        }
        expect(clock.timers.size).toBe(0);
    });

    test("@core known rejections remain editable and unavailable has its own message", async () => {
        const replies: ArcCreateResult<{ id: string }>[] = [
            { ok: false, code: "invalid_request", message: "Title is invalid." },
            { ok: false, code: "unavailable", message: "Unavailable" },
            { ok: true, result: { id: "task-2" } },
        ];
        const sent: string[] = [];
        const opened: string[] = [];
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "task",
            send: async (title) => {
                sent.push(title);
                return replies.shift()!;
            },
            validResult: (result) => Boolean(result?.id),
            onCreated: (result) => opened.push(result.id),
        });
        request.submit("Original draft");
        await flush();
        expect(request.getState()).toEqual({ phase: "idle", message: "Title is invalid." });
        request.submit("Original draft");
        await flush();
        expect(request.getState()).toEqual({ phase: "idle", message: "Unavailable" });
        request.submit("Edited draft");
        await flush();
        expect(sent).toEqual(["Original draft", "Original draft", "Edited draft"]);
        expect(opened).toEqual(["task-2"]);
    });

    test("an empty unavailable message uses the fallback", async () => {
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "project",
            send: async () => ({ ok: false, code: "unavailable", message: "  " }),
            validResult: () => true,
            onCreated: () => {},
        });
        request.submit("Draft");
        await flush();
        expect(request.getState()).toEqual({ phase: "idle", message: "The Arc store is down." });
    });

    test("uncertain refresh reports progress, result and failure without resending", async () => {
        let sends = 0;
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "task",
            send: async () => { sends++; return { ok: false, code: "transport", message: "Disconnected" }; },
            validResult: () => true,
            onCreated: () => {},
        });
        request.submit("Draft");
        await flush();
        const pending = deferred<string>();
        const refresh = request.refresh(() => pending.promise);
        expect(request.getState()).toEqual({ phase: "uncertain", message: "The task may have been created. Refreshing...", refreshing: true });
        await request.refresh(() => { throw new Error("must not run twice"); });
        request.submit("Draft");
        pending.resolve("Found 2 tasks on this page. Check the list.");
        await refresh;
        expect(request.getState().message).toContain("Found 2 tasks on this page.");
        expect(sends).toBe(1);
        await request.refresh(async () => { throw new Error("offline"); });
        expect(request.getState().message).toContain("Refresh failed. Try again.");
        expect(request.getState().phase).toBe("uncertain");
    });

    test("refresh observes the bounded page and removes its listener", async () => {
        let state = { loading: false, error: null as Error | null, count: 0 };
        const listeners = new Set<() => void>();
        const controller = {
            getState: () => state,
            subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            refreshNow: () => {
                state = { ...state, loading: true };
                for (const listener of listeners) listener();
            },
        };
        const abort = new AbortController();
        const result = refreshArcForCreate(controller, (value) => `Found ${value.count}.`, abort.signal);
        expect(listeners.size).toBe(1);
        state = { ...state, loading: false, count: 3 };
        for (const listener of listeners) listener();
        expect(await result).toBe("Found 3.");
        expect(listeners.size).toBe(0);
        const cancelled = refreshArcForCreate(controller, () => "unused", abort.signal);
        abort.abort();
        await expect(cancelled).rejects.toThrow("Refresh cancelled.");
        expect(listeners.size).toBe(0);
    });

    test("@core stopping a queued request sends nothing and frees its waiter", async () => {
        const budget = new ArcRequestBudget();
        const held = occupy(budget, ARC_PAGE_MAX_OUTSTANDING);
        let sends = 0;
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "task",
            budget,
            send: async () => {
                sends++;
                return { ok: true, result: { id: "unused" } };
            },
            validResult: () => true,
            onCreated: () => {},
        });
        request.submit("Queued");
        request.stop();
        held.pop()!.release();
        await flush();
        expect(sends).toBe(0);
        expect(request.getState().phase).toBe("idle");
        const available = budget.tryAcquire();
        expect(available).not.toBeNull();
        available?.release();
        for (const lease of held) {
            lease.release();
        }
    });

    test("@core stopping a sent request preserves its lease and suppresses a late callback", async () => {
        const budget = new ArcRequestBudget();
        const held = occupy(budget, ARC_PAGE_MAX_OUTSTANDING - 1);
        const clock = new Clock();
        const response = deferred<ArcCreateResult<{ id: string }>>();
        let opened = 0;
        const request = new ArcCreateRequest<string, { id: string }>({
            kind: "task",
            budget,
            clock,
            send: () => response.promise,
            validResult: () => true,
            onCreated: () => { opened++; },
        });
        request.submit("Sent");
        await flush();
        request.stop();
        expect(clock.timers.size).toBe(0);
        expect(request.getState().phase).toBe("uncertain");
        expect(budget.tryAcquire()).toBeNull();
        response.resolve({ ok: true, result: { id: "late" } });
        await flush();
        expect(opened).toBe(0);
        const available = budget.tryAcquire();
        expect(available).not.toBeNull();
        available?.release();
        for (const lease of held) {
            lease.release();
        }
    });
});
