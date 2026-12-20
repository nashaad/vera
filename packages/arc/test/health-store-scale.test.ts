import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openArcStore } from "../src/index.ts";
import type { HealthReport } from "../src/health/report-types.ts";

const dirs: string[] = [];
const identity = { account: "nash", place: "mbp" };
const LIMIT_MS = 50;
const TASKS = 10_000;
const MARKS = 2000;
const SCALE_TIMEOUT_MS = 600_000;

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function timed<T>(run: () => T): { value: T; ms: number } {
    const started = performance.now();
    const value = run();
    return { value, ms: performance.now() - started };
}

function report(summary: string): HealthReport {
    return {
        assessedAt: "2026-12-19T10:00:00.000Z", provider: "test", model: "fixed", status: "watch", summary,
        counts: { open: 2, byPriority: [0, 1, 0, 0, 1], inProgress: 0, blocked: 0, queued: 1 },
        warnings: [], chains: [], outside: [], possibleLinks: [], related: [], suggestions: [], proposedPriorities: [],
        sources: {
            openTasks: 2, finishedTasks: 0, bodiesRead: [],
            omitted: { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] },
            notes: [], eventSequence: 3, dropped: 0,
        },
    };
}

function warningKey(index: number): string {
    return `warn_key:${index.toString(16).padStart(16, "0")}`;
}

test("health store operations stay under the host limit at 10x scale", () => {
    const dir = mkdtempSync(join(tmpdir(), "arc-health-scale-"));
    dirs.push(dir);
    const store = openArcStore({ path: join(dir, "store.sqlite"), ...identity });
    for (let index = 0; index < TASKS; index++) store.createTask({ title: `Task ${index}`, body: "body" });
    const bigSummary = "x".repeat(1024 * 1024 - 4096);
    const saved = timed(() => store.saveHealthReport(report(bigSummary)));
    expect(saved.ms).toBeLessThan(LIMIT_MS);
    const read = timed(() => store.getHealth());
    expect(read.value.report?.summary.length).toBe(bigSummary.length);
    expect(read.ms).toBeLessThan(LIMIT_MS);
    for (let index = 0; index < MARKS - 1; index++) {
        store.setHealthMark({ kind: "warning", key: warningKey(index), until: null });
    }
    const added = timed(() => store.setHealthMark({ kind: "warning", key: warningKey(MARKS - 1), until: null }));
    expect(added.ms).toBeLessThan(LIMIT_MS);
    const full = timed(() => store.getHealth());
    expect(full.value.marks).toHaveLength(MARKS);
    expect(full.ms).toBeLessThan(LIMIT_MS);
    const cleared = timed(() => store.clearHealthMark("warning", warningKey(0)));
    expect(cleared.ms).toBeLessThan(LIMIT_MS);
    expect(store.getHealth().marks).toHaveLength(MARKS - 1);
    store.close();
}, SCALE_TIMEOUT_MS);
