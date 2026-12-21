import { expect, test } from "bun:test";
import { assessFacts, type HealthFacts } from "../../src/health/facts.ts";
import { composeReport, warningKey, type ComposeInput } from "../../src/health/compose.ts";
import type { HealthAssessment, HealthEvidence, HealthNote } from "../../src/health/report-types.ts";
import type { PossibleLink } from "../../src/health/types.ts";
import { isHealthReport } from "../../src/value-validation.ts";
import { openArcStore } from "../../src/index.ts";
import { healthInput, now, task, waitsOn } from "./helpers.ts";

const identity = { account: "nash", place: "mbp" };

function evidence(omittedNotes: string[] = []): HealthEvidence {
    return {
        text: "",
        openIds: [],
        finishedIds: [],
        bodiesRead: ["mbp-1"],
        omitted: { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes },
    };
}

function assessment(patch: Partial<HealthAssessment> = {}): HealthAssessment {
    return {
        summary: "Quiet week.",
        warnings: [],
        links: [],
        related: [],
        suggestions: [],
        proposedPriorities: [],
        dropped: 0,
        ...patch,
    };
}

function parts(patch: Partial<ComposeInput> = {}): ComposeInput {
    const input = healthInput([task("mbp-1"), task("mbp-2", { priority: 1 })]);
    return {
        input,
        facts: assessFacts(input),
        evidence: evidence(),
        notes: [],
        assessment: assessment(),
        answeredBy: { provider: "fake", model: "fixed" },
        eventSequence: 7,
        ...patch,
    };
}

function possible(task: string, waitsOnId: string, direction: PossibleLink["direction"] = "waits"): PossibleLink {
    return { task, waitsOn: waitsOnId, direction, quote: `${task} needs ${waitsOnId}`, foundIn: "body" };
}

function withLinks(links: PossibleLink[]): HealthFacts {
    return { ...assessFacts(healthInput([task("mbp-1")])), possibleLinks: links };
}

function withFindings(findings: HealthFacts["findings"]): HealthFacts {
    return { ...assessFacts(healthInput([task("mbp-1")])), findings };
}

test("@core composes a report from the facts, the checked answer and the sources", () => {
    const input = healthInput([
        task("mbp-1", { priority: 1, waitsOn: [waitsOn("mbp-9")] }),
        task("mbp-9", { priority: 1 }),
    ]);
    const report = composeReport(parts({
        input,
        facts: assessFacts(input),
        assessment: assessment({ summary: "One task waits.", dropped: 2 }),
        notes: [{ id: "n1", title: "Goals", text: "Ship" }],
        eventSequence: 42,
    }));
    expect(report).toMatchObject({
        assessedAt: now,
        provider: "fake",
        model: "fixed",
        status: "clear",
        summary: "One task waits.",
        counts: { open: 2, byPriority: [0, 2, 0, 0, 0, 0], inProgress: 0, blocked: 0, queued: 0 },
        sources: { openTasks: 2, finishedTasks: 0, bodiesRead: ["mbp-1"], notes: [{ id: "n1", title: "Goals" }], eventSequence: 42, dropped: 2 },
    });
    expect(isHealthReport(report)).toBe(true);
});

test("@core recorded warnings come before inferred ones, each with a key", () => {
    const report = composeReport(parts({
        facts: withFindings([{ kind: "cycle", tasks: ["mbp-1", "mbp-2"], groupSize: 2 }]),
        assessment: assessment({
            warnings: [{ kind: "objective_gap", title: "Gap", explanation: "No task.", taskIds: ["mbp-2"] }],
        }),
    }));
    expect(report.warnings.map(warning => [warning.basis, warning.kind])).toEqual([
        ["recorded", "cycle"],
        ["inferred", "objective_gap"],
    ]);
    for (const warning of report.warnings) expect(warning.key).toMatch(/^[a-zA-Z_]+:[0-9a-f]{16}$/);
});

test("a recorded warning lists the prerequisite first and keeps 20 ids", () => {
    const waiting = Array.from({ length: 25 }, (_, index) => `mbp-${index + 100}`);
    const report = composeReport(parts({ facts: withFindings([{ kind: "concentration", prerequisite: "mbp-10", waiting }]) }));
    const [warning] = report.warnings;
    expect(warning?.taskIds).toHaveLength(20);
    expect(warning?.taskIds[0]).toBe("mbp-10");
    expect(warning?.moreTasks).toBe(6);
});

test("the key is the same for the same tasks in any order and differs when a task is added", () => {
    expect(warningKey("cycle", ["mbp-1", "mbp-2"])).toBe(warningKey("cycle", ["mbp-2", "mbp-1"]));
    expect(warningKey("cycle", ["mbp-1", "mbp-2"])).not.toBe(warningKey("cycle", ["mbp-1", "mbp-2", "mbp-3"]));
    expect(warningKey("cycle", ["mbp-1"])).not.toBe(warningKey("stuck", ["mbp-1"]));
});

test("the key covers every task a finding names, not only the ones listed", () => {
    const waiting = Array.from({ length: 25 }, (_, index) => `mbp-${index + 100}`);
    const base = composeReport(parts({ facts: withFindings([{ kind: "concentration", prerequisite: "mbp-10", waiting }]) }));
    const changed = composeReport(parts({
        facts: withFindings([{ kind: "concentration", prerequisite: "mbp-10", waiting: [...waiting.slice(0, 24), "mbp-999"] }]),
    }));
    expect(base.warnings[0]?.key).not.toBe(changed.warnings[0]?.key);
});

test("two warnings with the same key keep the first", () => {
    const finding = { kind: "cycle" as const, tasks: ["mbp-1", "mbp-2"], groupSize: 2 };
    const report = composeReport(parts({
        facts: withFindings([finding, { ...finding, tasks: ["mbp-2", "mbp-1"] }]),
    }));
    expect(report.warnings).toHaveLength(1);
});

test("inferred warnings with the same kind and tasks keep the first", () => {
    const warning = { kind: "uneven_progress" as const, taskIds: ["mbp-1"], explanation: "Slow." };
    const report = composeReport(parts({
        assessment: assessment({
            warnings: [
                { ...warning, title: "First" },
                { ...warning, title: "Second" },
            ],
        }),
    }));
    expect(report.warnings.map(item => item.title)).toEqual(["First"]);
});

test("status is needs_attention for a cycle, stuck work or an inversion, watch for other warnings, else clear", () => {
    expect(composeReport(parts({ facts: withFindings([{ kind: "stuck", task: "mbp-1", waitsOn: "mbp-2", reason: "failed" }]) })).status)
        .toBe("needs_attention");
    expect(composeReport(parts({ facts: withFindings([{ kind: "inversion", prerequisite: "mbp-2", waiting: ["mbp-1"] }]) })).status)
        .toBe("needs_attention");
    expect(composeReport(parts({ facts: withFindings([{ kind: "concentration", prerequisite: "mbp-2", waiting: ["mbp-1", "mbp-3"] }]) })).status)
        .toBe("watch");
    expect(composeReport(parts({
        assessment: assessment({ warnings: [{ kind: "neglected_foundation", title: "T", explanation: "E", taskIds: ["mbp-1"] }] }),
    })).status).toBe("watch");
    expect(composeReport(parts()).status).toBe("clear");
});

test("possible links keep a waiting verdict, swap a reversed one and leave out an unrelated one", () => {
    const facts = withLinks([
        possible("mbp-1", "mbp-2"),
        possible("mbp-3", "mbp-4"),
        possible("mbp-5", "mbp-6"),
    ]);
    const report = composeReport(parts({
        facts,
        assessment: assessment({
            links: [
                { task: "mbp-1", waitsOn: "mbp-2", verdict: "waits", reason: "Needs it." },
                { task: "mbp-3", waitsOn: "mbp-4", verdict: "reversed", reason: "Other way." },
                { task: "mbp-5", waitsOn: "mbp-6", verdict: "unrelated", reason: "Not related." },
            ],
        }),
    }));
    expect(report.possibleLinks).toEqual([
        { task: "mbp-1", waitsOn: "mbp-2", quote: "mbp-1 needs mbp-2", verdict: "waits", reason: "Needs it." },
        { task: "mbp-4", waitsOn: "mbp-3", quote: "mbp-3 needs mbp-4", verdict: "waits", reason: "Other way." },
    ]);
});

test("a possible link with no verdict keeps the direction the facts gave", () => {
    const report = composeReport(parts({
        facts: withLinks([possible("mbp-1", "mbp-2", "unclear")]),
    }));
    expect(report.possibleLinks).toEqual([
        { task: "mbp-1", waitsOn: "mbp-2", quote: "mbp-1 needs mbp-2", verdict: "unclear", reason: null },
    ]);
});

test("a swapped pair that is already in the list is kept once", () => {
    const report = composeReport(parts({
        facts: withLinks([possible("mbp-1", "mbp-2"), possible("mbp-2", "mbp-1")]),
        assessment: assessment({
            links: [{ task: "mbp-1", waitsOn: "mbp-2", verdict: "reversed", reason: "Swap." }],
        }),
    }));
    expect(report.possibleLinks.map(link => [link.task, link.waitsOn])).toEqual([["mbp-2", "mbp-1"]]);
});

test("possible links stop at 50", () => {
    const links = Array.from({ length: 60 }, (_, index) => possible(`mbp-${index + 100}`, "mbp-1"));
    expect(composeReport(parts({ facts: withLinks(links) })).possibleLinks).toHaveLength(50);
});

test("notes left out of the evidence are not listed as sent", () => {
    const notes: HealthNote[] = [
        { id: "n1", title: "Sent", text: "a" },
        { id: "n2", title: "Left out", text: "b" },
    ];
    const report = composeReport(parts({ notes, evidence: evidence(["n2"]) }));
    expect(report.sources.notes).toEqual([{ id: "n1", title: "Sent" }]);
});

test("a composed report is saved in a store and reads back equal", () => {
    const store = openArcStore({ path: ":memory:", ...identity });
    const report = composeReport(parts({
        facts: withFindings([{ kind: "cycle", tasks: ["mbp-1", "mbp-2"], groupSize: 2 }]),
        assessment: assessment({ warnings: [{ kind: "objective_gap", title: "Gap", explanation: "No task.", taskIds: ["mbp-2"] }] }),
    }));
    store.saveHealthReport(report);
    expect(store.getHealth().report).toEqual(report);
    store.close();
});

function fanInput(extra: ReturnType<typeof task>[] = []) {
    return healthInput([
        task("mbp-1"),
        task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-1")] }),
        ...extra,
    ]);
}

test("@core the largest chain becomes a recorded warning that holds up its tasks", () => {
    const input = fanInput();
    const report = composeReport(parts({ input, facts: assessFacts(input) }));
    expect(report.warnings).toEqual([{
        key: warningKey("chain", ["mbp-1"]),
        kind: "chain",
        basis: "recorded",
        title: "mbp-1 holds up 2 tasks",
        explanation: "2 tasks wait behind mbp-1, directly or through another task.",
        taskIds: ["mbp-1", "mbp-2", "mbp-3"],
        moreTasks: 0,
    }]);
});

test("a chain start that waits on an outside todo is skipped for the next chain", () => {
    const input = healthInput([
        task("mbp-1", { waitsOn: [waitsOn("todo-9")] }),
        task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-5"),
        task("mbp-6", { waitsOn: [waitsOn("mbp-5")] }),
        task("mbp-7", { waitsOn: [waitsOn("mbp-5")] }),
    ]);
    const report = composeReport(parts({ input, facts: assessFacts(input) }));
    expect(report.warnings.map(warning => warning.title)).toEqual(["mbp-5 holds up 2 tasks"]);
});

test("a chain start whose link is failed or archived is skipped too", () => {
    const input = healthInput([
        task("mbp-1", { waitsOn: [waitsOn("mbp-8", { status: "failed" })] }),
        task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-1")] }),
    ]);
    const report = composeReport(parts({ input, facts: assessFacts(input) }));
    expect(report.warnings.map(warning => warning.kind)).not.toContain("chain");
});

test("a chain that is the only warning leaves the status clear", () => {
    const input = fanInput();
    const report = composeReport(parts({ input, facts: assessFacts(input) }));
    expect(report.warnings).toHaveLength(1);
    expect(report.status).toBe("clear");
});

test("the chain warning sits after the recorded findings and before the inferred warnings", () => {
    const input = healthInput([
        task("mbp-1"),
        task("mbp-2", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-3", { waitsOn: [waitsOn("mbp-1")] }),
        task("mbp-4", { waitsOn: [waitsOn("mbp-9", { status: "failed" })] }),
    ]);
    const inferred = { kind: "recurring_failure" as const, title: "Repeats", explanation: "Failed twice", taskIds: ["mbp-4"] };
    const report = composeReport(parts({
        input,
        facts: assessFacts(input),
        assessment: assessment({ warnings: [inferred] }),
    }));
    expect(report.warnings.map(warning => warning.kind)).toEqual(["stuck", "chain", "recurring_failure"]);
});
