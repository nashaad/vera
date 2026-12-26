import { expect, test } from "bun:test";

import type { HealthWarning, LaterTask, NamedTask } from "../../packages/arc/src/health/report-types.ts";
import { sectionHeads } from "../../clients/ui/src/pages/arc/home/section-counts.ts";
import { snoozedCards, thingsToDo } from "../../clients/ui/src/pages/arc/home/things-to-do.ts";
import { report, snooze, warning } from "./arc-home-fixtures.ts";

const NOW = new Date("2026-12-20T12:00:00Z");

function named(taskId: string, state: NamedTask["state"], title = `Title ${taskId}`): NamedTask {
    return { taskId, title, state };
}

function tasksOf(...list: NamedTask[]): Map<string, NamedTask> {
    return new Map(list.map((task) => [task.taskId, task]));
}

function laterTask(taskId: string, waiting: string[], moreWaiting = 0): LaterTask {
    return { taskId, title: `Set aside ${taskId}`, until: null, waiting, moreWaiting };
}

function run(warnings: HealthWarning[], extra: { marks?: ReturnType<typeof snooze>[]; later?: LaterTask[]; tasks?: Map<string, NamedTask> } = {}) {
    return thingsToDo({
        report: report({ warnings }),
        marks: extra.marks ?? [],
        later: extra.later ?? [],
        tasks: extra.tasks ?? new Map(),
        now: NOW,
    });
}

test("a snoozed warning shows in neither the cards nor the done list, and an expired snooze shows again", () => {
    const warnings = [warning("held", { kind: "concentration", taskIds: ["mbp-1", "mbp-2"] })];
    expect(run(warnings, { marks: [snooze("held", null)] })).toEqual({ cards: [], done: [] });
    expect(run(warnings, { marks: [snooze("held", "2026-12-19T00:00:00Z")] }).cards.map((card) => card.key)).toEqual(["warning:held"]);
});

test("each warning opens the task its kind names, and an inferred one opens its first live task", () => {
    const tasks = tasksOf(named("mbp-5", "done"), named("mbp-2", "started"), named("mbp-3", "open"));
    const things = run(
        [
            warning("concentration", { kind: "concentration", taskIds: ["mbp-1", "mbp-9"] }),
            warning("stuck", { kind: "stuck", taskIds: ["mbp-7", "mbp-8"] }),
            warning("inferred", { kind: "recurring_failure", basis: "inferred", taskIds: ["mbp-5", "mbp-2", "mbp-3"] }),
        ],
        { tasks },
    );
    expect(things.cards.map((card) => card.lead)).toEqual(["mbp-1", "mbp-8", "mbp-2"]);
});

test("a warning goes away when its lead is dropped and turns done when its lead is done", () => {
    const tasks = tasksOf(named("mbp-1", "dropped"), named("mbp-3", "done"));
    const things = run(
        [
            warning("gone", { kind: "chain", taskIds: ["mbp-1", "mbp-2"] }),
            warning("finished", { kind: "concentration", taskIds: ["mbp-3", "mbp-4"] }),
        ],
        { tasks },
    );
    expect(things.cards).toEqual([]);
    expect(things.done.map((item) => item.key)).toEqual(["done:mbp-3"]);
});

test("a set-aside task that blocks open work shows first as a holding card, and its warnings fold in", () => {
    const later = [laterTask("mbp-1", ["mbp-2", "mbp-3"], 1)];
    const things = run(
        [
            warning("on-lead", { kind: "concentration", taskIds: ["mbp-1", "mbp-4"] }),
            warning("elsewhere", { kind: "stuck", taskIds: ["mbp-9", "mbp-7"] }),
        ],
        { later },
    );
    expect(things.cards.map((card) => card.key)).toEqual(["holding:mbp-1", "warning:elsewhere"]);
    expect(things.cards[0]).toEqual({
        key: "holding:mbp-1",
        kind: "holding",
        title: "Set aside mbp-1",
        reasons: ["Set aside, and 3 open tasks wait on it."],
        inferred: false,
        lead: "mbp-1",
        taskIds: ["mbp-1", "mbp-2", "mbp-3"],
        moreTasks: 1,
        strip: null,
        warningKeys: [],
    });
    const single = run([], { later: [laterTask("mbp-1", ["mbp-2"])] });
    expect(single.cards[0]!.reasons).toEqual(["Set aside, and 1 open task waits on it."]);
});

test("warnings with the same lead share one card at the first one's place, and a chain makes it a chain card", () => {
    const warnings = [
        warning("a", { kind: "concentration", taskIds: ["mbp-1", "mbp-2"], explanation: "Explains a." }),
        warning("c", { kind: "concentration", taskIds: ["mbp-5"], explanation: "Explains c." }),
        warning("b", { kind: "chain", taskIds: ["mbp-1", "mbp-9"], moreTasks: 4, explanation: "Explains b." }),
        warning("i", { kind: "recurring_failure", basis: "inferred", taskIds: ["mbp-1"], title: "Noticed i", explanation: "Explains i." }),
    ];
    const things = run(warnings);
    expect(things.cards.map((card) => card.key)).toEqual(["warning:a", "warning:c", "warning:i"]);
    const merged = things.cards[0]!;
    expect(merged.kind).toBe("chain");
    expect(merged.warningKeys).toEqual(["a", "b"]);
    expect(merged.taskIds).toEqual(["mbp-1", "mbp-2", "mbp-9"]);
    expect(merged.moreTasks).toBe(4);
    expect(merged.reasons).toEqual(["Explains a.", "Start this first: 5 tasks wait behind it."]);
});

test("an inferred card with a task's title gives only the finding's explanation as its reason", () => {
    const saves = warning("a", { kind: "recurring_failure", basis: "inferred", taskIds: ["mbp-1"], title: "Saves are lost", explanation: "Two reports describe it." });
    expect(run([saves]).cards[0]).toMatchObject({ title: "mbp-1", reasons: ["Two reports describe it."] });
});

test("a chain card is titled by its lead and says how many tasks wait behind it", () => {
    const chain = warning("chain", { kind: "chain", taskIds: ["mbp-1", "mbp-2", "mbp-3", "mbp-4", "mbp-5"] });
    expect(run([chain]).cards[0]!.title).toBe("mbp-1");
    const tasks = tasksOf(named("mbp-1", "open", "Ship the export"));
    expect(run([chain], { tasks }).cards[0]).toMatchObject({ title: "Ship the export", reasons: ["Start this first: 4 tasks wait behind it."] });
    const started = tasksOf(named("mbp-1", "started", "Ship the export"));
    expect(run([chain], { tasks: started }).cards[0]!.reasons).toEqual(["In progress. 4 tasks wait behind it."]);
});

test("a chain card shows its first three steps and how many more wait beyond them", () => {
    const chain = warning("chain", { kind: "chain", taskIds: ["mbp-1", "mbp-2", "mbp-3", "mbp-4", "mbp-5"], moreTasks: 2 });
    const tasks = tasksOf(named("mbp-1", "open", "Ship the export"), named("mbp-2", "done"));
    const strip = run([chain], { tasks }).cards[0]!.strip;
    expect(strip).toEqual({
        steps: [
            { taskId: "mbp-1", title: "Ship the export", state: "open" },
            { taskId: "mbp-2", title: "Title mbp-2", state: "done" },
            { taskId: "mbp-3", title: "mbp-3", state: "open" },
        ],
        more: 4,
    });
    expect(run([warning("stuck", { kind: "stuck", taskIds: ["mbp-8", "mbp-9"] })]).cards[0]!.strip).toBeNull();
});

test("a finished lead is listed once as done, in report order", () => {
    const tasks = tasksOf(named("mbp-1", "done"), named("mbp-5", "dropped"), named("mbp-6", "done"));
    const things = run(
        [
            warning("d1", { kind: "concentration", taskIds: ["mbp-1", "mbp-2"] }),
            warning("d2", { kind: "stuck", taskIds: ["mbp-8", "mbp-1"] }),
            warning("d3", { kind: "recurring_failure", basis: "inferred", taskIds: ["mbp-5", "mbp-6"] }),
        ],
        { tasks },
    );
    expect(things.cards).toEqual([]);
    expect(things.done).toEqual([
        { key: "done:mbp-1", taskId: "mbp-1", title: "Title mbp-1" },
        { key: "done:mbp-6", taskId: "mbp-6", title: "Title mbp-6" },
    ]);
});

test("snoozed warnings list with their hold time, and a restore-only hold wins over any date", () => {
    const warnings = [
        warning("a", { kind: "concentration", taskIds: ["mbp-1", "mbp-2"] }),
        warning("b", { kind: "concentration", taskIds: ["mbp-1", "mbp-3"] }),
        warning("c", { kind: "stuck", taskIds: ["mbp-9", "mbp-7"] }),
        warning("expired", { kind: "stuck", taskIds: ["mbp-9", "mbp-6"] }),
    ];
    const marks = [
        snooze("a", "2026-12-25T00:00:00Z"),
        snooze("b", null),
        snooze("c", "2026-12-22T00:00:00Z"),
        snooze("expired", "2026-12-19T00:00:00Z"),
    ];
    const rows = snoozedCards({ report: report({ warnings }), marks, tasks: new Map(), now: NOW });
    expect(rows.map((row) => [row.card.key, row.until])).toEqual([
        ["warning:a", null],
        ["warning:c", "2026-12-22T00:00:00Z"],
    ]);
    expect(rows[0]!.card.warningKeys).toEqual(["a", "b"]);
    expect(rows[0]!.card.strip).toBeNull();
});

test("the Things to do title counts the cards, and is plain at zero", () => {
    const tasks = new Map<string, NamedTask>();
    const open = thingsToDo({ report: report({ warnings: [warning("x"), warning("y", { taskIds: ["mbp-2"] })] }), marks: [], later: [], tasks, now: NOW });
    expect(sectionHeads({ dependencies: report(), things: open, priorityCounts: null }).titles.warnings).toBe("2 things to do");
    const one = thingsToDo({ report: report({ warnings: [warning("x")] }), marks: [], later: [], tasks, now: NOW });
    expect(sectionHeads({ dependencies: report(), things: one, priorityCounts: null }).titles.warnings).toBe("1 thing to do");
    const none = thingsToDo({ report: report(), marks: [], later: [], tasks, now: NOW });
    expect(sectionHeads({ dependencies: report(), things: none, priorityCounts: null }).titles.warnings).toBe("Things to do");
    expect(sectionHeads({ dependencies: null, things: null, priorityCounts: null }).titles.warnings).toBe("Things to do");
});

test("the Things to do tail shows done progress and nothing else", () => {
    const tasks = tasksOf(named("mbp-1", "done"));
    const things = thingsToDo({
        report: report({ warnings: [warning("d", { kind: "concentration", taskIds: ["mbp-1"] }), warning("x", { taskIds: ["mbp-2"] }), warning("y", { taskIds: ["mbp-3"] }), warning("z", { taskIds: ["mbp-4"] }), warning("w", { taskIds: ["mbp-5"] })] }),
        marks: [],
        later: [],
        tasks,
        now: NOW,
    });
    expect(sectionHeads({ dependencies: report(), things, priorityCounts: null }).tails.warnings).toEqual({
        text: "1 of 5 done",
        progress: { done: 1, total: 5 },
    });
    const none = thingsToDo({ report: report(), marks: [], later: [], tasks, now: NOW });
    expect(sectionHeads({ dependencies: report(), things: none, priorityCounts: null }).tails.warnings).toBeNull();
    expect(sectionHeads({ dependencies: report(), things: none, priorityCounts: null }).tails.warnings).toBeNull();
});
