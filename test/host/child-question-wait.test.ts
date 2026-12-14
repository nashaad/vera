import { afterEach, describe, expect, mock, test } from "bun:test";
import { CHILD_QUESTION_TIMEOUT_MS, ChildQuestionWaits } from "../../src/host/agent-registry/child-question-wait.ts";

afterEach(() => { mock.restore(); });

describe("child question waits", () => {
    test("@core keeps exact questions, unique ids and one active request per child", async () => {
        const waits = new ChildQuestionWaits();
        const first = waits.start("crow", "  Where?\nExactly?  ");
        const other = waits.start("rook", "Where?");
        expect(waits.get("crow")).toEqual(first.request);
        expect(first.request.question).toBe("  Where?\nExactly?  ");
        expect(first.request.requestId).not.toBe(other.request.requestId);
        expect(() => waits.start("crow", "again")).toThrow();
        expect(waits.answer("crow", other.request.requestId, "wrong")).toBe(false);
        expect(waits.answer("crow", first.request.requestId, "port")).toBe(true);
        expect(waits.answer("crow", first.request.requestId, "starboard")).toBe(false);
        expect(await first.outcome).toEqual({ kind: "answer", answer: "port" });
        expect(waits.get("crow")).toBeUndefined();
        const next = waits.start("crow", "again");
        expect(next.request.requestId).not.toBe(first.request.requestId);
        expect(waits.answer("crow", next.request.requestId, "later")).toBe(true);
        expect(await next.outcome).toEqual({ kind: "answer", answer: "later" });
        expect(waits.answer("rook", other.request.requestId, "here")).toBe(true);
        expect(await other.outcome).toEqual({ kind: "answer", answer: "here" });
    });

    test("@core abort settles and removes the abort listener", async () => {
        const waits = new ChildQuestionWaits();
        const controller = new AbortController();
        const remove = mock(controller.signal.removeEventListener.bind(controller.signal));
        controller.signal.removeEventListener = remove;
        const wait = waits.start("crow", "question", controller.signal);
        controller.abort();
        expect(await wait.outcome).toEqual({ kind: "terminated" });
        expect(remove).toHaveBeenCalledTimes(1);
        expect(waits.get("crow")).toBeUndefined();
    });

    test("@core abort including a pre-aborted signal settles and permits another wait", async () => {
        const waits = new ChildQuestionWaits();
        const controller = new AbortController();
        const wait = waits.start("crow", "question", controller.signal);
        controller.abort();
        expect(await wait.outcome).toEqual({ kind: "terminated" });
        expect(waits.answer("crow", wait.request.requestId, "late")).toBe(false);
        const next = waits.start("crow", "again", controller.signal);
        expect(await next.outcome).toEqual({ kind: "terminated" });
        expect(waits.get("crow")).toBeUndefined();
    });

    test("@core timeout is distinct and cleans up its timer and listener", async () => {
        const originalSetTimeout = globalThis.setTimeout;
        const originalClearTimeout = globalThis.clearTimeout;
        let fire: (() => void) | undefined;
        let delay: number | undefined;
        const set = (callback: () => void, ms?: number) => {
            fire = callback;
            delay = ms;
            return originalSetTimeout(() => {}, 60_000);
        };
        const clear = mock(originalClearTimeout);
        globalThis.setTimeout = set as typeof setTimeout;
        globalThis.clearTimeout = clear as typeof clearTimeout;
        try {
            const controller = new AbortController();
            const remove = mock(controller.signal.removeEventListener.bind(controller.signal));
            controller.signal.removeEventListener = remove;
            const waits = new ChildQuestionWaits();
            const wait = waits.start("crow", "question", controller.signal);
            expect(delay).toBe(CHILD_QUESTION_TIMEOUT_MS);
            expect(delay).toBe(300_000);
            fire!();
            expect(await wait.outcome).toEqual({ kind: "timeout" });
            expect(clear).toHaveBeenCalledTimes(1);
            expect(remove).toHaveBeenCalledTimes(1);
            expect(waits.get("crow")).toBeUndefined();
            expect(waits.answer("crow", wait.request.requestId, "late")).toBe(false);
        } finally {
            globalThis.setTimeout = originalSetTimeout;
            globalThis.clearTimeout = originalClearTimeout;
        }
    });
});
