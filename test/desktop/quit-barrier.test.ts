import { describe, expect, test } from "bun:test";
import { QuitBarrier, type QuitFrame } from "../../clients/desktop/src/quit-barrier.ts";

class Clock {
    now = 0;
    next = 1;
    tasks = new Map<number, { at: number; run: () => void }>();
    set = ((run: () => void, delay = 0) => {
        const id = this.next++;
        this.tasks.set(id, { at: this.now + delay, run });
        return id;
    }) as unknown as typeof setTimeout;
    clear = ((id: number) => { this.tasks.delete(id); }) as unknown as typeof clearTimeout;
    tick(ms: number): void {
        this.now += ms;
        for (const [id, task] of [...this.tasks]) {
            if (task.at <= this.now) {
                this.tasks.delete(id);
                task.run();
            }
        }
    }
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return { promise, resolve };
}

async function settle(): Promise<void> {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("desktop quit barrier", () => {
    test("@core no extension frames leaves quit unchanged", () => {
        const clock = new Clock();
        const barrier = new QuitBarrier({ frames: () => [], waitForIdle: async () => {}, setTimer: clock.set, clearTimer: clock.clear });
        let finished = 0;
        expect(barrier.begin(async () => true, () => finished++)).toBe(false);
        expect(clock.tasks.size).toBe(0);
        expect(finished).toBe(0);
    });

    test("@core finishes as soon as frame requests finish", async () => {
        const clock = new Clock();
        const notification = deferred<void>();
        const requests = deferred<void>();
        let owners: ReadonlySet<string> | undefined;
        let finished = 0;
        const frames: QuitFrame[] = [{ id: "frame", notify: () => notification.promise }];
        const barrier = new QuitBarrier({
            frames: () => frames, setTimer: clock.set, clearTimer: clock.clear,
            waitForIdle: async ids => { owners = ids; await requests.promise; },
        });
        expect(barrier.begin(async () => true, () => finished++)).toBe(true);
        await settle();
        expect(finished).toBe(0);
        notification.resolve();
        await settle();
        expect([...owners!]).toEqual(["frame"]);
        expect(finished).toBe(0);
        requests.resolve();
        await settle();
        expect(finished).toBe(1);
        expect(clock.now).toBe(0);
        expect(clock.tasks.size).toBe(0);
        expect(barrier.begin(async () => true, () => finished++)).toBe(false);
    });

    test("@core an unresponsive page cannot hold quit beyond 500 ms", async () => {
        const clock = new Clock();
        const notification = deferred<void>();
        let finished = 0;
        const barrier = new QuitBarrier({
            frames: () => [{ id: "frame", notify: () => notification.promise }],
            waitForIdle: async () => {}, setTimer: clock.set, clearTimer: clock.clear,
        });
        expect(barrier.begin(async () => true, () => finished++)).toBe(true);
        await settle();
        clock.tick(499);
        expect(finished).toBe(0);
        clock.tick(1);
        expect(finished).toBe(1);
        notification.resolve();
        await settle();
        expect(finished).toBe(1);
    });

    test("@core a second quit bypasses the wait without a later duplicate quit", async () => {
        const clock = new Clock();
        const notification = deferred<void>();
        let finished = 0;
        const barrier = new QuitBarrier({
            frames: () => [{ id: "frame", notify: () => notification.promise }],
            waitForIdle: async () => {}, setTimer: clock.set, clearTimer: clock.clear,
        });
        expect(barrier.begin(async () => true, () => finished++)).toBe(true);
        await settle();
        expect(barrier.begin(async () => true, () => finished++)).toBe(false);
        clock.tick(500);
        notification.resolve();
        await settle();
        expect(finished).toBe(0);
    });

    test("@core a canceled close leaves frames running and permits another attempt", async () => {
        const clock = new Clock();
        let notified = 0;
        let finished = 0;
        const barrier = new QuitBarrier({
            frames: () => [{ id: "frame", notify: async () => { notified++; } }],
            waitForIdle: async () => {}, setTimer: clock.set, clearTimer: clock.clear,
        });
        expect(barrier.begin(async () => false, () => finished++)).toBe(true);
        await settle();
        expect(notified).toBe(0);
        expect(finished).toBe(0);
        expect(clock.tasks.size).toBe(0);
        expect(barrier.begin(async () => true, () => finished++)).toBe(true);
        await settle();
        expect(notified).toBe(1);
        expect(finished).toBe(1);
    });
});
