import { describe, expect, test } from "bun:test";
import { PollLoop } from "../../../extensions/notes/browser/poll-loop.ts";
import { NotesOfflineError } from "../../../extensions/notes/browser/api.ts";

class Clock {
    time = 0;
    private nextId = 1;
    private timers = new Map<number, { at: number; callback: () => void }>();

    setTimer = (callback: () => void, delay: number): ReturnType<typeof setTimeout> => {
        const id = this.nextId++;
        this.timers.set(id, { at: this.time + delay, callback });
        return id as unknown as ReturnType<typeof setTimeout>;
    };

    clearTimer = (timer: ReturnType<typeof setTimeout>): void => {
        this.timers.delete(timer as unknown as number);
    };

    get count(): number { return this.timers.size; }

    async advance(milliseconds: number): Promise<void> {
        const end = this.time + milliseconds;
        for (let index = 0; index < 20; index++) await Promise.resolve();
        while (true) {
            const next = [...this.timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > end) break;
            this.time = next[1].at;
            this.timers.delete(next[0]);
            next[1].callback();
            for (let index = 0; index < 20; index++) await Promise.resolve();
        }
        this.time = end;
        for (let index = 0; index < 20; index++) await Promise.resolve();
    }
}

function setup(poll?: () => Promise<void>, onError?: (error: unknown) => void) {
    const clock = new Clock();
    const calls: number[] = [];
    let visible = true;
    let saving = false;
    let listener: (() => void) | undefined;
    const loop = new PollLoop({
        poll: request => request(poll ?? (async () => { calls.push(clock.time); })),
        isSaving: () => saving,
        isVisible: () => visible,
        subscribeVisibility: callback => {
            listener = callback;
            return () => { listener = undefined; };
        },
        now: () => clock.time,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        onError,
    });
    return {
        clock, loop, calls,
        visible(value: boolean) { visible = value; listener?.(); },
        saving(value: boolean) { saving = value; },
        subscribed: () => listener !== undefined,
    };
}

describe("PollLoop", () => {
    test("starts after one second and polls at one second intervals", async () => {
        const s = setup();
        s.loop.start();
        await s.clock.advance(999);
        expect(s.calls).toEqual([]);
        await s.clock.advance(3001);
        expect(s.calls).toEqual([1000, 2000, 3000, 4000]);
        s.loop.stop();
        expect(s.clock.count).toBe(0);
    });

    test("hides without a timer and resumes at the earliest permitted time", async () => {
        const s = setup();
        s.loop.start();
        await s.clock.advance(1000);
        s.visible(false);
        expect(s.clock.count).toBe(0);
        await s.clock.advance(300);
        s.visible(true);
        await s.clock.advance(200);
        s.visible(false);
        s.visible(true);
        await s.clock.advance(499);
        expect(s.calls).toEqual([1000]);
        await s.clock.advance(1);
        expect(s.calls).toEqual([1000, 2000]);
        s.visible(false);
        await s.clock.advance(3000);
        s.visible(true);
        await s.clock.advance(0);
        expect(s.calls).toEqual([1000, 2000, 5000]);
        s.loop.stop();
    });

    test("offline visibility, online and focus retry immediately without hidden polls", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        let count = 0;
        const s = setup(async () => { count++; throw new NotesOfflineError(); });
        try {
            s.loop.start();
            await s.clock.advance(2000);
            expect(count).toBe(2);
            s.visible(false);
            win.dispatchEvent(new Event("online"));
            win.dispatchEvent(new Event("focus"));
            await s.clock.advance(100);
            expect(count).toBe(2);
            s.visible(true);
            await s.clock.advance(0);
            expect(count).toBe(3);
            win.dispatchEvent(new Event("online"));
            win.dispatchEvent(new Event("focus"));
            await s.clock.advance(899);
            expect(count).toBe(3);
            await s.clock.advance(1);
            expect(count).toBe(4);
            s.loop.stop();
            win.dispatchEvent(new Event("focus"));
            await s.clock.advance(0);
            expect(count).toBe(4);
        } finally {
            s.loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("@core coalesces consecutive reconnect events after failed immediate retries", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        const calls: number[] = [];
        const s = setup(async () => { calls.push(s.clock.time); throw new NotesOfflineError(); });
        try {
            s.loop.start();
            await s.clock.advance(1000);
            win.dispatchEvent(new Event("online"));
            await s.clock.advance(0);
            expect(calls).toEqual([1000, 1000]);
            win.dispatchEvent(new Event("focus"));
            s.visible(true);
            await s.clock.advance(999);
            expect(calls).toEqual([1000, 1000]);
            await s.clock.advance(1);
            expect(calls).toEqual([1000, 1000, 2000]);
        } finally {
            s.loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("@core a reconnect burst after a long backoff shares its first retry", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        const calls: number[] = [];
        const s = setup(async () => { calls.push(s.clock.time); throw new NotesOfflineError(); });
        try {
            s.loop.start();
            await s.clock.advance(5500);
            expect(calls).toEqual([1000, 2000, 4000]);
            win.dispatchEvent(new Event("online"));
            await s.clock.advance(0);
            win.dispatchEvent(new Event("focus"));
            s.visible(true);
            await s.clock.advance(49);
            expect(calls).toEqual([1000, 2000, 4000, 5500]);
            await s.clock.advance(1);
            expect(calls).toEqual([1000, 2000, 4000, 5500, 5550]);
        } finally {
            s.loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("@core a recovered head waits for changes only when the request budget is full", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        const clock = new Clock();
        const calls: string[] = [];
        let offline = true;
        const loop = new PollLoop({
            poll: async request => {
                await request(async () => {
                    calls.push(`head ${clock.time}`);
                    if (offline) throw new NotesOfflineError();
                });
                await request(async () => { calls.push(`changes ${clock.time}`); });
            },
            isSaving: () => false,
            isVisible: () => true,
            subscribeVisibility: () => () => {},
            now: () => clock.time,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });
        try {
            loop.start();
            await clock.advance(1000);
            offline = false;
            win.dispatchEvent(new Event("online"));
            win.dispatchEvent(new Event("focus"));
            await clock.advance(0);
            expect(calls).toEqual(["head 1000", "head 1000"]);
            await clock.advance(999);
            expect(calls).toEqual(["head 1000", "head 1000"]);
            await clock.advance(1);
            expect(calls).toEqual(["head 1000", "head 1000", "changes 2000"]);
        } finally {
            loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("@core a failed changes request consumes the same budget as head", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        const clock = new Clock();
        const calls: string[] = [];
        const loop = new PollLoop({
            poll: async request => {
                await request(async () => { calls.push(`head ${clock.time}`); });
                await request(async () => { calls.push(`changes ${clock.time}`); throw new NotesOfflineError(); });
            },
            isSaving: () => false,
            isVisible: () => true,
            subscribeVisibility: () => () => {},
            now: () => clock.time,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });
        try {
            loop.start();
            await clock.advance(1000);
            win.dispatchEvent(new Event("online"));
            win.dispatchEvent(new Event("focus"));
            await clock.advance(999);
            expect(calls).toEqual(["head 1000", "changes 1000"]);
            await clock.advance(1);
            expect(calls).toEqual(["head 1000", "changes 1000", "head 2000", "changes 2000"]);
        } finally {
            loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("@core hiding or stopping cancels a request waiting for the budget", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        const clock = new Clock();
        const calls: number[] = [];
        let visible = true;
        let listener: (() => void) | undefined;
        const loop = new PollLoop({
            poll: async request => {
                await request(async () => { calls.push(clock.time); throw new NotesOfflineError(); });
            },
            isSaving: () => false,
            isVisible: () => visible,
            subscribeVisibility: callback => { listener = callback; return () => { listener = undefined; }; },
            now: () => clock.time,
            setTimer: clock.setTimer,
            clearTimer: clock.clearTimer,
        });
        try {
            loop.start();
            await clock.advance(1000);
            win.dispatchEvent(new Event("online"));
            await clock.advance(0);
            win.dispatchEvent(new Event("focus"));
            await clock.advance(0);
            expect(calls).toEqual([1000, 1000]);
            visible = false;
            listener?.();
            await clock.advance(3000);
            expect(calls).toEqual([1000, 1000]);
            expect(clock.count).toBe(0);
            visible = true;
            listener?.();
            await clock.advance(0);
            expect(calls).toEqual([1000, 1000, 4000]);
            win.dispatchEvent(new Event("focus"));
            await clock.advance(50);
            win.dispatchEvent(new Event("online"));
            await clock.advance(50);
            loop.stop();
            await clock.advance(3000);
            expect(calls).toEqual([1000, 1000, 4000, 4050]);
            expect(clock.count).toBe(0);
        } finally {
            loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("reconnect during a pending poll retries once after offline failure", async () => {
        const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        const win = new EventTarget();
        Object.defineProperty(globalThis, "window", { configurable: true, value: win });
        let fail!: (error: Error) => void;
        let count = 0;
        const s = setup(async () => {
            count++;
            if (count === 1) await new Promise<void>((_resolve, reject) => { fail = reject; });
            else throw new NotesOfflineError();
        });
        try {
            s.loop.start();
            await s.clock.advance(1000);
            win.dispatchEvent(new Event("online"));
            win.dispatchEvent(new Event("focus"));
            expect(count).toBe(1);
            fail(new NotesOfflineError());
            await Promise.resolve();
            await Promise.resolve();
            await s.clock.advance(0);
            expect(count).toBe(2);
            await s.clock.advance(999);
            expect(count).toBe(2);
        } finally {
            s.loop.stop();
            if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow); else Reflect.deleteProperty(globalThis, "window");
        }
    });

    test("an old offline poll cannot report an error after restart", async () => {
        let fail!: (error: Error) => void;
        let count = 0;
        const errors: unknown[] = [];
        const s = setup(async () => {
            count++;
            if (count === 1) await new Promise<void>((_resolve, reject) => { fail = reject; });
        }, error => errors.push(error));
        s.loop.start();
        await s.clock.advance(1000);
        s.loop.stop();
        s.loop.start();
        fail(new NotesOfflineError());
        await Promise.resolve();
        await Promise.resolve();
        await s.clock.advance(1000);
        expect(errors).toEqual([]);
        expect(count).toBe(2);
        s.loop.stop();
    });

    test("skips saving ticks", async () => {
        const s = setup();
        s.saving(true);
        s.loop.start();
        await s.clock.advance(2000);
        expect(s.calls).toEqual([]);
        s.saving(false);
        await s.clock.advance(1000);
        expect(s.calls).toEqual([3000]);
        s.loop.stop();
    });

    test("does not overlap slow polls, even across stop and restart", async () => {
        let finish: (() => void) | undefined;
        let count = 0;
        const s = setup(() => { count++; return new Promise<void>(resolve => { finish = resolve; }); });
        s.loop.start();
        await s.clock.advance(1000);
        await s.clock.advance(3000);
        expect(count).toBe(1);
        s.loop.stop();
        s.loop.start();
        await s.clock.advance(2000);
        expect(count).toBe(1);
        finish?.();
        await Promise.resolve();
        await s.clock.advance(999);
        expect(count).toBe(1);
        await s.clock.advance(1);
        expect(count).toBe(2);
        s.loop.stop();
        finish?.();
        await s.clock.advance(10000);
        expect(count).toBe(2);
        expect(s.clock.count).toBe(0);
    });

    test("@core leaves a full request interval after a slow poll", async () => {
        let finish!: () => void;
        const gate = new Promise<void>((resolve) => { finish = resolve; });
        const requests: number[] = [];
        let cycle = 0;
        const s = setup(async () => {
            requests.push(s.clock.time);
            if (cycle++ === 0) await gate;
            requests.push(s.clock.time);
        });
        s.loop.start();
        await s.clock.advance(1000);
        await s.clock.advance(1500);
        finish();
        await Promise.resolve();
        await Promise.resolve();
        expect(requests).toEqual([1000, 2500]);
        await s.clock.advance(999);
        expect(requests).toEqual([1000, 2500]);
        await s.clock.advance(1);
        expect(requests).toEqual([1000, 2500, 3500, 3500]);
        s.loop.stop();
    });

    test("start and stop are idempotent and unsubscribe", async () => {
        const s = setup();
        s.loop.stop();
        s.loop.start();
        s.loop.start();
        expect(s.clock.count).toBe(1);
        expect(s.subscribed()).toBe(true);
        s.loop.stop();
        s.loop.stop();
        expect(s.subscribed()).toBe(false);
        await s.clock.advance(5000);
        expect(s.calls).toEqual([]);
        s.loop.start();
        await s.clock.advance(1000);
        expect(s.calls).toEqual([6000]);
        s.loop.stop();
    });

    test("reports errors and continues even if the error handler throws", async () => {
        const errors: unknown[] = [];
        const error = new Error("poll failed");
        let count = 0;
        const s = setup(async () => { count++; throw error; }, value => { errors.push(value); throw error; });
        s.loop.start();
        await s.clock.advance(3000);
        expect(count).toBe(3);
        expect(errors).toEqual([error, error, error]);
        s.loop.stop();
    });
});
