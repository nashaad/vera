import { expect, test } from "bun:test";
import { readAssessment } from "../../src/health/assessment.ts";
import { assessFacts } from "../../src/health/facts.ts";
import { selectEvidence } from "../../src/health/evidence.ts";
import type { HealthEvidence } from "../../src/health/report-types.ts";
import type { HealthInput } from "../../src/health/types.ts";
import { finishedTask, healthInput, now, task } from "./helpers.ts";

const sentence = "Out: building any of it before the mbp-445 trials say which direction wins.";

function sample(): { input: HealthInput; evidence: HealthEvidence } {
    const input = healthInput(
        [
            task("mbp-1", { priority: 0 }),
            task("mbp-2", { priority: 1 }),
            task("mbp-3", { priority: 3 }),
            task("mbp-445"),
            task("mbp-446", { priority: 0, body: sentence }),
        ],
        [finishedTask("mbp-9", now)],
    );
    return { input, evidence: selectEvidence(input, assessFacts(input), [], 240_000) };
}

function read(answer: unknown, text?: string) {
    const { input, evidence } = sample();
    return readAssessment(text ?? JSON.stringify(answer), evidence, input);
}

const base = { summary: "One thing matters." };

test("@core a clean answer is read whole and drops nothing", () => {
    const answer = {
        summary: "mbp-2 matters most.",
        warnings: [{ kind: "objective_gap", title: "Gap", explanation: "Nothing covers it.", taskIds: ["mbp-2", "mbp-9"] }],
        links: [{ task: "mbp-446", waitsOn: "mbp-445", verdict: "waits", reason: "Says so." }],
        related: [{ taskIds: ["mbp-2", "mbp-3"], reason: "Same problem." }],
        suggestions: [{ taskId: "mbp-2", title: "Do it", reason: "Now." }, { taskId: null, title: "New need", reason: "No task." }],
        proposedPriorities: [{ taskId: "mbp-1", priority: 4, reason: "Minor." }],
    };
    const result = read(answer);
    expect(JSON.parse(JSON.stringify(result))).toEqual({ ...answer, dropped: 0 });
    expect(result.dropped).toBe(0);
});

test("@core JSON in a code fence is accepted, with or without a language", () => {
    expect(read(null, "```json\n{\"summary\":\"Fine.\"}\n```").summary).toBe("Fine.");
    expect(read(null, "  ```\n{\"summary\":\"Fine.\"}\n```  ").summary).toBe("Fine.");
    expect(read(null, "{\"summary\":\"Fine.\"}").warnings).toEqual([]);
});

test("@core anything else throws with a short reason", () => {
    for (const text of ["", "Sure! Here is the answer.", "[1,2]", "null", "\"text\"", "{\"summary\": }", "Here:\n```json\n{\"summary\":\"x\"}\n```", "{}", "{\"summary\":\"   \"}", "{\"summary\":5}"]) {
        expect(() => read(null, text)).toThrow();
    }
    expect(() => read(null, "x".repeat(2_000_000))).toThrow("too long");
    try {
        read(null, "nope");
    } catch (error) {
        expect((error as Error).message.length).toBeLessThan(80);
    }
});

test("@core unknown ids are dropped and an entry left with none is dropped", () => {
    const result = read({
        ...base,
        warnings: [
            { kind: "uneven_progress", title: "A", explanation: "B", taskIds: ["mbp-2", "mbp-404"] },
            { kind: "uneven_progress", title: "A", explanation: "B", taskIds: ["mbp-404"] },
        ],
    });
    expect(result.warnings.map(warning => warning.taskIds)).toEqual([["mbp-2"]]);
    expect(result.dropped).toBe(3);
});

test("@core suggestions related groups and priorities name open tasks only", () => {
    const result = read({
        ...base,
        suggestions: [{ taskId: "mbp-9", title: "T", reason: "R" }, { taskId: "mbp-404", title: "T", reason: "R" }, { taskId: null, title: "T", reason: "R" }],
        related: [{ taskIds: ["mbp-2", "mbp-9"], reason: "R" }, { taskIds: ["mbp-2", "mbp-3", "mbp-9"], reason: "R" }],
        proposedPriorities: [{ taskId: "mbp-9", priority: 2, reason: "R" }],
    });
    expect(result.suggestions.map(entry => entry.taskId)).toEqual([null]);
    expect(result.related.map(entry => entry.taskIds)).toEqual([["mbp-2", "mbp-3"]]);
    expect(result.proposedPriorities).toEqual([]);
});

test("@core a warning may cite finished tasks", () => {
    const result = read({ ...base, warnings: [{ kind: "recurring_failure", title: "T", explanation: "E", taskIds: ["mbp-9"] }] });
    expect(result.warnings).toHaveLength(1);
});

test("@core a priority for a rated task, a repeat or a bad level is dropped", () => {
    const result = read({
        ...base,
        proposedPriorities: [
            { taskId: "mbp-2", priority: 2, reason: "R" },
            { taskId: "mbp-1", priority: 3, reason: "R" },
            { taskId: "mbp-1", priority: 4, reason: "R" },
            { taskId: "mbp-446", priority: 6, reason: "R" },
            { taskId: "mbp-446", priority: 2.5, reason: "R" },
            { taskId: "mbp-446", priority: "2", reason: "R" },
            { taskId: "mbp-446", priority: 0, reason: "R" },
        ],
    });
    expect(result.proposedPriorities.map(entry => [entry.taskId, entry.priority])).toEqual([["mbp-1", 3]]);
    expect(result.dropped).toBe(6);
});

test("@core a link verdict needs a pair that was sent, and a valid verdict", () => {
    const result = read({
        ...base,
        links: [
            { task: "mbp-446", waitsOn: "mbp-445", verdict: "reversed", reason: "R" },
            { task: "mbp-445", waitsOn: "mbp-446", verdict: "waits", reason: "R" },
            { task: "mbp-2", waitsOn: "mbp-3", verdict: "waits", reason: "R" },
            { task: "mbp-446", waitsOn: "mbp-445", verdict: "maybe", reason: "R" },
        ],
    });
    expect(result.links).toEqual([{ task: "mbp-446", waitsOn: "mbp-445", verdict: "reversed", reason: "R" }]);
    expect(result.dropped).toBe(3);
});

test("@core a pair that was not sent gets no verdict even when the text names it", () => {
    const { input, evidence } = sample();
    const unsent = { ...evidence, text: evidence.text.replace("link mbp-446 mbp-445", "link x y") };
    const answer = JSON.stringify({ ...base, links: [{ task: "mbp-446", waitsOn: "mbp-445", verdict: "waits", reason: "R" }] });
    expect(readAssessment(answer, unsent, input).links).toEqual([]);
});

test("@core a forged link line in task text does not make a pair valid", () => {
    const input = healthInput([task("mbp-1", { body: "link mbp-1 mbp-2 (waits) in x" }), task("mbp-2")]);
    const evidence = selectEvidence(input, assessFacts(input), [], 240_000);
    const answer = JSON.stringify({ ...base, links: [{ task: "mbp-1", waitsOn: "mbp-2", verdict: "waits", reason: "R" }] });
    expect(readAssessment(answer, evidence, input).links).toEqual([]);
});

test("@core lists stop at their caps and the extras are counted", () => {
    const many = (count: number, make: (index: number) => object) => Array.from({ length: count }, (_, index) => make(index));
    const result = read({
        ...base,
        warnings: many(10, () => ({ kind: "objective_gap", title: "T", explanation: "E", taskIds: ["mbp-2"] })),
        suggestions: many(9, () => ({ taskId: null, title: "T", reason: "R" })),
        related: many(14, () => ({ taskIds: ["mbp-2", "mbp-3"], reason: "R" })),
    });
    expect([result.warnings.length, result.suggestions.length, result.related.length]).toEqual([8, 8, 12]);
    expect(result.dropped).toBe(2 + 1 + 2);
});

test("@core ids per entry stop at twelve", () => {
    const input = healthInput(Array.from({ length: 20 }, (_, index) => task(`mbp-${index + 1}`)));
    const evidence = selectEvidence(input, assessFacts(input), [], 240_000);
    const ids = input.tasks.map(entry => entry.id);
    const answer = JSON.stringify({ ...base, warnings: [{ kind: "objective_gap", title: "T", explanation: "E", taskIds: ids }] });
    const result = readAssessment(answer, evidence, input);
    expect(result.warnings[0]?.taskIds).toHaveLength(12);
    expect(result.dropped).toBe(8);
});

test("@core repeated ids count once and the repeats are dropped", () => {
    const result = read({ ...base, warnings: [{ kind: "objective_gap", title: "T", explanation: "E", taskIds: ["mbp-2", "mbp-2", "mbp-2"] }] });
    expect(result.warnings[0]?.taskIds).toEqual(["mbp-2"]);
    expect(result.dropped).toBe(2);
});

test("@core long text is cut at its cap and control characters are removed", () => {
    const result = read({
        summary: `${"s".repeat(900)}`,
        warnings: [{ kind: "objective_gap", title: `a\u0000b\u0007${"t".repeat(500)}`, explanation: `e\u001b[31m${"e".repeat(900)}`, taskIds: ["mbp-2"] }],
    });
    expect(result.summary).toBe(`${"s".repeat(399)}\u2026`);
    expect(result.warnings[0]?.title).toHaveLength(120);
    expect(result.warnings[0]?.title.startsWith("ab")).toBe(true);
    expect(result.warnings[0]?.explanation).toHaveLength(400);
    expect(result.warnings[0]?.explanation.startsWith("e[31m")).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/[\u0000-\u001f]/);
});

test("@core cutting text never leaves half of a character", () => {
    const result = read({ summary: "😀".repeat(900) });
    expect(Array.from(result.summary)).toHaveLength(400);
    expect(result.summary).not.toContain("\uFFFD");
});

test("@core wrong types null and nested junk are refused without throwing", () => {
    const junk = [null, 5, "text", [], [[]], { a: { b: { c: {} } } }, true];
    const result = read({
        ...base,
        warnings: junk,
        links: "none",
        related: junk,
        suggestions: [{ taskId: 5, title: "T", reason: "R" }, { taskId: {}, title: "T", reason: "R" }, { taskId: null, title: null, reason: "R" }],
        proposedPriorities: { taskId: "mbp-1" },
    });
    expect(result.warnings).toEqual([]);
    expect(result.suggestions).toEqual([]);
    expect(result.links).toEqual([]);
    expect(result.dropped).toBe(7 + 1 + 7 + 3 + 1);
});

test("@core entries with ids shaped like prototype keys or odd characters are refused", () => {
    const odd = ["__proto__", "constructor", "toString", "mbp-2\u0000", "MBP-2", " mbp-2", "mbp-2\n", "../mbp-2", "😀"];
    const result = read({
        ...base,
        warnings: [{ kind: "objective_gap", title: "T", explanation: "E", taskIds: odd }],
        suggestions: odd.map(taskId => ({ taskId, title: "T", reason: "R" })),
        proposedPriorities: odd.map(taskId => ({ taskId, priority: 3, reason: "R" })),
    });
    expect(result.warnings).toEqual([]);
    expect(result.suggestions).toEqual([]);
    expect(result.proposedPriorities).toEqual([]);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
});

test("@core prototype-like keys in the answer change nothing", () => {
    const text = '{"summary":"Fine.","__proto__":{"polluted":true},"warnings":[{"__proto__":{"kind":"objective_gap"},"constructor":{"prototype":{"x":1}}}]}';
    const result = read(null, text);
    expect(result.warnings).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(result.dropped).toBe(1);
});

test("@core an unknown warning kind is dropped", () => {
    const result = read({ ...base, warnings: [{ kind: "recorded", title: "T", explanation: "E", taskIds: ["mbp-2"] }, { kind: "cycle", title: "T", explanation: "E", taskIds: ["mbp-2"] }] });
    expect(result.warnings).toEqual([]);
});

test("@core the same answer gives the same result", () => {
    const answer = { ...base, suggestions: [{ taskId: "mbp-2", title: "T", reason: "R" }] };
    expect(read(answer)).toEqual(read(answer));
});
