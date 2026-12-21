import { expect, test } from "bun:test";
import { runAssessment } from "../../src/health/run.ts";
import type { HealthAnswer, HealthAssessmentSource, HealthAssessor, HealthReport, HostSavedHealth } from "../../src/health/report-types.ts";
import type { ArcTaskDetail, Page, TaskDetailListOptions } from "../../src/types.ts";
import { isHealthReport } from "../../src/value-validation.ts";
import { now } from "./helpers.ts";

const defaultAssessor: HealthAssessor = { provider: "fake", model: "fixed", contextWindow: 100_000 };
const noteList = [{ id: "n1", title: "Goals", text: "Ship the thing." }];

function detail(number: number, body = `body ${number}`): ArcTaskDetail {
    return {
        id: `nash/mbp/${number}`,
        shortId: `mbp-${number}`,
        place: "mbp",
        number,
        kind: "task",
        title: `Task ${number}`,
        bodyVersion: 1,
        status: "ready",
        priority: 3,
        topic: "",
        project: 1,
        projectName: "General",
        epic: null,
        epicName: null,
        parent: null,
        assignee: null,
        dueAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        createdSession: null,
        archivedAt: null,
        body,
        statusChangedAt: "2026-12-01T00:00:00.000Z",
        queuePosition: null,
        waitsOn: [],
    };
}

function pageOf(rows: ArcTaskDetail[], options: TaskDetailListOptions): Page<ArcTaskDetail> {
    const start = options.cursor === null || options.cursor === undefined ? 0 : Number(options.cursor);
    const end = Math.min(rows.length, start + (options.limit ?? rows.length));
    return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
}

function validAnswer(summary = "Quiet week."): string {
    return JSON.stringify({ summary, warnings: [], links: [], related: [], suggestions: [], proposedPriorities: [] });
}

interface FakeOptions {
    rows?: ArcTaskDetail[];
    assessor?: HealthAssessor | null;
    answer?: () => Promise<HealthAnswer>;
    failGetHealth?: boolean;
    failTail?: boolean;
    failRead?: boolean;
    failSave?: boolean;
}

function fakeSource(options: FakeOptions = {}) {
    const asked: string[] = [];
    const saved: HealthReport[] = [];
    const rows = options.rows ?? [detail(1), detail(2)];
    const assessor = options.assessor === undefined ? defaultAssessor : options.assessor;
    const source: HealthAssessmentSource = {
        listTaskDetails(listOptions) {
            if (options.failRead) throw new Error("Arc is busy");
            return pageOf(rows, listOptions);
        },
        async getHealth(): Promise<HostSavedHealth> {
            if (options.failGetHealth) throw new Error("Host is down");
            return { report: null, marks: [], later: [], unrated: [], titles: [], available: [], assessor };
        },
        async getEventTail() {
            if (options.failTail) throw new Error("No tail");
            return { sequence: 9 };
        },
        async askHealth(evidence: string): Promise<HealthAnswer> {
            asked.push(evidence);
            if (options.answer) return options.answer();
            return { answer: validAnswer(), provider: "fake", model: "fixed" };
        },
        async saveHealthReport(report: HealthReport) {
            if (options.failSave) throw new Error("disk full");
            saved.push(report);
        },
    };
    return { source, asked, saved };
}

test("@core a run asks once, saves the composed report and returns it", async () => {
    const { source, asked, saved } = fakeSource();
    const report = await runAssessment(source, noteList, new Date(now));
    expect(asked).toHaveLength(1);
    expect(saved).toEqual([report]);
    expect(isHealthReport(report)).toBe(true);
    expect(report).toMatchObject({
        assessedAt: now,
        provider: "fake",
        model: "fixed",
        summary: "Quiet week.",
        sources: { openTasks: 2, eventSequence: 9, notes: [{ id: "n1", title: "Goals" }] },
    });
});

test("a run without a default model throws before anything is read or asked", async () => {
    const { source, asked, saved } = fakeSource({ assessor: null });
    await expect(runAssessment(source, [], new Date(now))).rejects.toThrow(
        "No default model is set. Choose one in Settings, then assess again.",
    );
    expect(asked).toHaveLength(0);
    expect(saved).toHaveLength(0);
});

test("a run with no open tasks throws and asks nothing", async () => {
    const { source, asked, saved } = fakeSource({ rows: [] });
    await expect(runAssessment(source, [], new Date(now))).rejects.toThrow("There are no open tasks to assess.");
    expect(asked).toHaveLength(0);
    expect(saved).toHaveLength(0);
});

test("a failed read of the host state passes its error through and asks nothing", async () => {
    const { source, asked, saved } = fakeSource({ failGetHealth: true });
    await expect(runAssessment(source, [], new Date(now))).rejects.toThrow("Host is down");
    expect(asked).toHaveLength(0);
    expect(saved).toHaveLength(0);
});

test("a failed event tail passes its error through and asks nothing", async () => {
    const { source, asked, saved } = fakeSource({ failTail: true });
    await expect(runAssessment(source, [], new Date(now))).rejects.toThrow("No tail");
    expect(asked).toHaveLength(0);
    expect(saved).toHaveLength(0);
});

test("a failed task read passes its error through and asks nothing", async () => {
    const { source, asked, saved } = fakeSource({ failRead: true });
    await expect(runAssessment(source, [], new Date(now))).rejects.toThrow("Arc is busy");
    expect(asked).toHaveLength(0);
    expect(saved).toHaveLength(0);
});

test("a failed model call passes its error through unchanged, asks once and saves nothing", async () => {
    const failure = new Error("Provider rate limit");
    const { source, asked, saved } = fakeSource({ answer: () => Promise.reject(failure) });
    const thrown = await runAssessment(source, [], new Date(now)).catch((error: unknown) => error);
    expect(thrown).toBe(failure);
    expect(asked).toHaveLength(1);
    expect(saved).toHaveLength(0);
});

test("an answer that cannot be read keeps the last report, asks once and saves nothing", async () => {
    const { source, asked, saved } = fakeSource({ answer: async () => ({ answer: "not json", provider: "fake", model: "fixed" }) });
    const thrown = await runAssessment(source, [], new Date(now)).catch((error: unknown) => error);
    if (!(thrown instanceof Error)) throw new Error("The assessment should have failed.");
    expect(thrown.message).toBe("The model's answer could not be read. The last report is unchanged.");
    expect(thrown.cause).toBeInstanceOf(Error);
    expect(asked).toHaveLength(1);
    expect(saved).toHaveLength(0);
});

test("a failed save passes its error through after one ask", async () => {
    const { source, asked } = fakeSource({ failSave: true });
    await expect(runAssessment(source, [], new Date(now))).rejects.toThrow("disk full");
    expect(asked).toHaveLength(1);
});

test("the evidence sent to the model stays within the budget for a small, a large and an unknown context window", async () => {
    const rows = Array.from({ length: 400 }, (_, index) => detail(index + 1, "x".repeat(1000)));
    const sizes: Record<string, number> = {};
    for (const [label, contextWindow] of [["small", 1_000], ["medium", 100_000], ["large", 1_000_000], ["unknown", null]] as const) {
        const { source, asked } = fakeSource({ rows, assessor: { ...defaultAssessor, contextWindow } });
        await runAssessment(source, [], new Date(now));
        sizes[label] = Buffer.byteLength(asked[0] ?? "");
    }
    expect(sizes.small).toBeLessThanOrEqual(1_500);
    expect(sizes.medium).toBeLessThanOrEqual(150_000);
    expect(sizes.large).toBeLessThanOrEqual(240_000);
    expect(sizes.unknown).toBeLessThanOrEqual(240_000);
    expect(sizes.large).toBeGreaterThan(sizes.medium ?? 0);
    expect(sizes.medium).toBeGreaterThan(sizes.small ?? 0);
});
