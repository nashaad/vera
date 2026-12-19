import { expect, test } from "bun:test";
import { assessFacts } from "../../src/health/facts.ts";
import { finishedTask, healthInput, task, waitsOn } from "./helpers.ts";

test("empty backlog gives zero facts", () => {
    const facts = assessFacts(healthInput([]));
    expect(facts.counts).toEqual({ open: 0, byPriority: [0, 0, 0, 0, 0, 0], inProgress: 0, blocked: 0, queued: 0 });
    expect(facts.findings).toEqual([]);
    expect(facts.chains).toEqual([]);
    expect(facts.impact).toEqual([]);
    expect(facts.possibleLinks).toEqual([]);
    expect(facts.projects).toEqual([]);
    expect(facts.titleOnly).toEqual([]);
    expect(facts.outside).toEqual([]);
});

test("one task with a blank body is title only and has no findings", () => {
    const facts = assessFacts(healthInput([task("mbp-1", { body: "  \n ", priority: 0 })]));
    expect(facts.counts.open).toBe(1);
    expect(facts.counts.byPriority).toEqual([1, 0, 0, 0, 0, 0]);
    expect(facts.titleOnly).toEqual(["mbp-1"]);
    expect(facts.findings).toEqual([]);
});

test("counts priorities, in progress, blocked and queued tasks", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1", { priority: 1, status: "in_progress", queuePosition: 1 }),
            task("mbp-2", { priority: 0, status: "blocked" }),
            task("mbp-3", { priority: 5, queuePosition: 2 }),
        ]),
    );
    expect(facts.counts).toEqual({ open: 3, byPriority: [1, 1, 0, 0, 0, 1], inProgress: 1, blocked: 1, queued: 2 });
});

test("outside lists open prerequisites that are not in the input, with the tasks that wait on them", () => {
    const facts = assessFacts(
        healthInput([
            task("mbp-1", { waitsOn: [waitsOn("mbp-9"), waitsOn("mbp-8", { status: "done" })] }),
            task("mbp-2", { waitsOn: [waitsOn("mbp-9"), waitsOn("mbp-1")] }),
            task("mbp-3", { waitsOn: [waitsOn("mbp-7")] }),
        ]),
    );
    expect(facts.outside).toEqual([
        { id: "mbp-7", waiting: ["mbp-3"] },
        { id: "mbp-9", waiting: ["mbp-1", "mbp-2"] },
    ]);
});

test("a link to a done task is satisfied everywhere, even when archived", () => {
    const facts = assessFacts(
        healthInput([task("mbp-1", { priority: 1, waitsOn: [waitsOn("mbp-2", { status: "done", archived: true })] })]),
    );
    expect(facts.findings).toEqual([]);
    expect(facts.outside).toEqual([]);
    expect(facts.impact).toEqual([]);
});

test("projects count only finishes, and only those in the last 30 days", () => {
    const facts = assessFacts(
        healthInput(
            [
                task("mbp-1", { project: "Arc", priority: 2, status: "in_progress" }),
                task("mbp-2", { project: "Arc", priority: 4, updatedAt: "2026-12-18T00:00:00.000Z" }),
                task("mbp-3", { project: null }),
            ],
            [
                finishedTask("mbp-8", "2026-12-01T00:00:00.000Z"),
                finishedTask("mbp-9", "2026-10-01T00:00:00.000Z"),
                finishedTask("mbp-10", "2026-11-01T00:00:00.000Z", "Vera"),
            ],
        ),
    );
    expect(facts.projects).toEqual([
        {
            project: "Arc",
            open: 2,
            urgent: 1,
            inProgress: 1,
            finishedLast30Days: 1,
            closedInBulkLast30Days: 0,
            lastFinishedAt: "2026-12-01T00:00:00.000Z",
        },
        {
            project: "Vera",
            open: 0,
            urgent: 0,
            inProgress: 0,
            finishedLast30Days: 0,
            closedInBulkLast30Days: 0,
            lastFinishedAt: "2026-11-01T00:00:00.000Z",
        },
    ]);
});

test("ten tasks closed in the same minute are counted as a bulk close, not as progress", () => {
    const bulk = Array.from({ length: 10 }, (_, index) => finishedTask(`mbp-${index + 10}`, `2026-12-18T00:48:0${index}.000Z`));
    const delivered = finishedTask("mbp-1", "2026-12-10T09:00:00.000Z");
    const [project] = assessFacts(healthInput([], [...bulk, delivered])).projects;
    expect(project?.finishedLast30Days).toBe(1);
    expect(project?.closedInBulkLast30Days).toBe(10);
    expect(project?.lastFinishedAt).toBe("2026-12-10T09:00:00.000Z");
});

function closesEvery(stepMs: number, count: number, startAt: string) {
    const startMs = Date.parse(startAt);
    return Array.from({ length: count }, (_, index) => finishedTask(`mbp-${index + 10}`, new Date(startMs + index * stepMs).toISOString()));
}

test("a bulk close that crosses into the next clock minute is still a bulk close", () => {
    const [project] = assessFacts(healthInput([], closesEvery(200, 10, "2026-12-18T10:00:59.000Z"))).projects;
    expect(project?.closedInBulkLast30Days).toBe(10);
    expect(project?.finishedLast30Days).toBe(0);
    expect(project?.lastFinishedAt).toBeNull();
});

test("ten finishes are a bulk close at one minute apart and not past it", () => {
    const inOneMinute = assessFacts(healthInput([], closesEvery(60_000 / 9, 10, "2026-12-18T10:00:30.000Z"))).projects[0];
    expect(inOneMinute?.closedInBulkLast30Days).toBe(10);
    const overOneMinute = assessFacts(healthInput([], closesEvery(7_000, 10, "2026-12-18T10:00:30.000Z"))).projects[0];
    expect(overOneMinute?.closedInBulkLast30Days).toBe(0);
    expect(overOneMinute?.finishedLast30Days).toBe(10);
});

test("a bulk close more than 30 days ago is not counted", () => {
    const [project] = assessFacts(healthInput([], closesEvery(1_000, 10, "2026-11-01T10:00:00.000Z"))).projects;
    expect(project?.closedInBulkLast30Days).toBe(0);
    expect(project?.finishedLast30Days).toBe(0);
    expect(project?.lastFinishedAt).toBeNull();
});
