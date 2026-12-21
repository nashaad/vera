import { expect, test } from "bun:test";
import { findingText, priorityLabels } from "../../src/health/finding-text.ts";
import { healthInput, task } from "./helpers.ts";

const labels = priorityLabels(healthInput([
    task("mbp-10", { priority: 1 }),
    task("mbp-11", { priority: 5 }),
    task("mbp-12", { priority: 0 }),
]));

test("concentration names the prerequisite, its priority and the P1 tasks it holds up", () => {
    const text = findingText({ kind: "concentration", prerequisite: "mbp-10", waiting: ["mbp-1", "mbp-2"] }, labels);
    expect(text).toEqual({
        title: "mbp-10 holds up 2 P1 tasks",
        explanation: "mbp-10 (P1) holds up 2 P1 tasks: mbp-1, mbp-2",
    });
});

test("inversion says the prerequisite is less urgent than what waits on it", () => {
    const text = findingText({ kind: "inversion", prerequisite: "mbp-11", waiting: ["mbp-1", "mbp-2"] }, labels);
    expect(text).toEqual({
        title: "mbp-11 is less urgent than what waits on it",
        explanation: "mbp-1, mbp-2 wait on mbp-11 (P5), which is less urgent.",
    });
});

test("inversion uses the singular verb for one waiting task", () => {
    const text = findingText({ kind: "inversion", prerequisite: "mbp-11", waiting: ["mbp-1"] }, labels);
    expect(text.explanation).toBe("mbp-1 waits on mbp-11 (P5), which is less urgent.");
});

test("a prerequisite that is not an open task is labelled no priority", () => {
    const text = findingText({ kind: "inversion", prerequisite: "mbp-99", waiting: ["mbp-1"] }, labels);
    expect(text.explanation).toBe("mbp-1 waits on mbp-99 (no priority), which is less urgent.");
});

test("a task with no priority is labelled no priority", () => {
    const text = findingText({ kind: "concentration", prerequisite: "mbp-12", waiting: ["mbp-1", "mbp-2"] }, labels);
    expect(text.explanation).toBe("mbp-12 (no priority) holds up 2 P1 tasks: mbp-1, mbp-2");
});

test("cycle titles count the tangled group and the explanation shows the loop", () => {
    const text = findingText({ kind: "cycle", tasks: ["mbp-1", "mbp-2", "mbp-3"], groupSize: 4 }, labels);
    expect(text).toEqual({
        title: "4 tasks wait on each other",
        explanation: "mbp-1 -> mbp-2 -> mbp-3 -> mbp-1 is a cycle, in a tangled group of 4 tasks.",
    });
});

test("stuck work says whether the prerequisite failed or was archived", () => {
    const failed = findingText({ kind: "stuck", task: "mbp-1", waitsOn: "mbp-2", reason: "failed" }, labels);
    expect(failed).toEqual({ title: "mbp-1 waits on failed work", explanation: "mbp-1 waits on mbp-2, which is failed." });
    const archived = findingText({ kind: "stuck", task: "mbp-1", waitsOn: "mbp-2", reason: "archived" }, labels);
    expect(archived).toEqual({ title: "mbp-1 waits on archived work", explanation: "mbp-1 waits on mbp-2, which is archived." });
});

test("queue order says the task is queued before what it waits on", () => {
    const later = findingText({ kind: "queueOrder", task: "mbp-1", prerequisite: "mbp-2", reason: "queuedLater" }, labels);
    expect(later).toEqual({
        title: "mbp-1 is queued before what it waits on",
        explanation: "mbp-1 is queued before mbp-2, which it waits on.",
    });
    const missing = findingText({ kind: "queueOrder", task: "mbp-1", prerequisite: "mbp-2", reason: "notQueued" }, labels);
    expect(missing.explanation).toBe("mbp-1 is queued, but mbp-2, which it waits on, is not.");
});

test("a list of more than 20 ids names 20 and counts the rest", () => {
    const waiting = Array.from({ length: 25 }, (_, index) => `mbp-${index + 100}`);
    const text = findingText({ kind: "concentration", prerequisite: "mbp-10", waiting }, labels);
    expect(text.explanation.endsWith(", mbp-119 and 5 more")).toBe(true);
    expect(text.explanation).not.toContain("mbp-120");
});
