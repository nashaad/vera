import { expect, spyOn, test } from "bun:test";
import { QuitRequestTracker } from "../../clients/desktop/src/quit-request-tracker.ts";

async function isResolved(promise: Promise<void>): Promise<boolean> {
    let resolved = false;
    void promise.then(() => { resolved = true; });
    await Promise.resolve();
    return resolved;
}

test("@core waits only for requests owned by the selected frames", async () => {
    const tracker = new QuitRequestTracker();
    const signal = new AbortController().signal;
    tracker.start(1, "crow");
    tracker.start(2, "raven");
    const waiting = tracker.waitForIdle(new Set(["crow"]), signal);
    expect(await isResolved(waiting)).toBe(false);
    tracker.finish(2);
    expect(await isResolved(waiting)).toBe(false);
    tracker.finish(1);
    await waiting;
    tracker.start(3, "raven");
    expect(await isResolved(tracker.waitForIdle(new Set(["crow"]), signal))).toBe(true);
});

test("@core unknown ownership is relevant even to an empty owner set", async () => {
    const tracker = new QuitRequestTracker();
    tracker.start(1, undefined);
    const waiting = tracker.waitForIdle(new Set(), new AbortController().signal);
    expect(await isResolved(waiting)).toBe(false);
    tracker.finish(1);
    await waiting;
});

test("@core duplicate starts preserve the original owner and unknown finishes do nothing", async () => {
    const tracker = new QuitRequestTracker();
    tracker.start(1, "crow");
    tracker.start(1, "raven");
    const waiting = tracker.waitForIdle(new Set(["crow"]), new AbortController().signal);
    tracker.finish(2);
    expect(await isResolved(waiting)).toBe(false);
    tracker.finish(1);
    await waiting;
});

test("@core abort and completion remove abort listeners", async () => {
    const tracker = new QuitRequestTracker();
    tracker.start(1, "crow");
    const completed = new AbortController();
    const removedOnCompletion = spyOn(completed.signal, "removeEventListener");
    const waiting = tracker.waitForIdle(new Set(["crow"]), completed.signal);
    tracker.finish(1);
    await waiting;
    expect(removedOnCompletion).toHaveBeenCalledTimes(1);
    completed.abort();
    expect(removedOnCompletion).toHaveBeenCalledTimes(1);

    tracker.start(2, "crow");
    const aborted = new AbortController();
    const removedOnAbort = spyOn(aborted.signal, "removeEventListener");
    const cancelled = tracker.waitForIdle(new Set(["crow"]), aborted.signal);
    aborted.abort();
    await cancelled;
    expect(removedOnAbort).toHaveBeenCalledTimes(1);
    tracker.finish(2);
    expect(removedOnAbort).toHaveBeenCalledTimes(1);
    expect(await isResolved(tracker.waitForIdle(new Set(["crow"]), aborted.signal))).toBe(true);
});

test("@core overflow keeps current and future waits pending until abort", async () => {
    const tracker = new QuitRequestTracker();
    for (let id = 0; id < 4096; id++) tracker.start(id, "crow");
    const first = new AbortController();
    const waiting = tracker.waitForIdle(new Set(["crow"]), first.signal);
    tracker.start(4096, "raven");
    for (let id = 0; id <= 4096; id++) tracker.finish(id);
    expect(await isResolved(waiting)).toBe(false);
    const second = new AbortController();
    const future = tracker.waitForIdle(new Set(), second.signal);
    expect(await isResolved(future)).toBe(false);
    first.abort();
    second.abort();
    await Promise.all([waiting, future]);
});
