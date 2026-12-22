import { expect, test } from "bun:test";

import { runArcCli } from "../clients/cli/arc.ts";
import type { NoteRead } from "../src/page-server/read-note.ts";
import type { ArcHostClient } from "../src/host/arc-client.ts";
import type { HealthMark, HealthReport, HealthWarning, HostSavedHealth, LaterTask, UnratedTask } from "../packages/arc/src/index.ts";

interface Fake {
    report?: HealthReport | null;
    marks?: HealthMark[];
    later?: LaterTask[];
    unrated?: UnratedTask[];
    assessor?: HostSavedHealth["assessor"];
    eventSequence?: number;
    notes?: Record<string, NoteRead>;
}

function fakeArc(fake: Fake = {}) {
    const calls: [string, ...unknown[]][] = [];
    const client = {
        getHealth: async () => {
            calls.push(["getHealth"]);
            return {
                report: fake.report ?? null, marks: fake.marks ?? [], later: fake.later ?? [], unrated: fake.unrated ?? [], tasks: [], available: [],
                assessor: fake.assessor ?? null,
            };
        },
        getEventTail: async () => ({ sequence: fake.eventSequence ?? 0 }),
        listTaskDetails: async (options: unknown) => {
            calls.push(["listTaskDetails", options]);
            return { items: [], nextCursor: null };
        },
        askHealth: async (evidence: string) => {
            calls.push(["askHealth", evidence]);
            return { answer: "not json", provider: "p", model: "m" };
        },
        setHealthMark: async (input: unknown) => {
            calls.push(["setHealthMark", input]);
            return {};
        },
        clearHealthMark: async (kind: string, key: string) => {
            calls.push(["clearHealthMark", kind, key]);
        },
    } as unknown as ArcHostClient;
    return { client, calls };
}

async function invoke(args: string[], fake: Fake = {}) {
    const arc = fakeArc(fake);
    let out = "";
    let err = "";
    const readNoteCalls: string[] = [];
    const readNote = async (id: string): Promise<NoteRead> => {
        readNoteCalls.push(id);
        return fake.notes?.[id] ?? { ok: false, reason: "There is no note with that id." };
    };
    const code = await runArcCli(args.slice(1), async () => arc.client, { write: (text) => { out += text; } }, { write: (text) => { err += text; } }, readNote);
    return { code, out, err, calls: arc.calls, readNoteCalls };
}

function warning(key: string, title: string, basis: HealthWarning["basis"] = "recorded"): HealthWarning {
    return { key, kind: "stuck", basis, title, explanation: `${title} is blocked.`, taskIds: ["mbp-1"], moreTasks: 0 };
}

function savedReport(part: Partial<HealthReport> = {}): HealthReport {
    return {
        assessedAt: "2026-12-19T12:00:00.000Z",
        provider: "openai",
        model: "gpt-x",
        status: "needs_attention",
        summary: "Two tasks wait.",
        counts: { open: 2, byPriority: [2, 0, 0, 0, 0, 0], inProgress: 0, blocked: 0, queued: 0 },
        warnings: [],
        chains: [],
        outside: [],
        possibleLinks: [],
        related: [],
        suggestions: [],
        proposedPriorities: [],
        sources: {
            openTasks: 2,
            finishedTasks: 0,
            bodiesRead: ["mbp-1"],
            omitted: { openTasks: 0, finishedTasks: 0, bodies: 0, shortenedBodies: 0, shortenedNotes: [], omittedNotes: [] },
            notes: [],
            eventSequence: 5,
            dropped: 0,
        },
        ...part,
    };
}

function localTime(iso: string): string {
    return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

test("@core arc health report says when nothing is saved and writes JSON with a null report", async () => {
    const text = await invoke(["arc", "health", "report"]);
    expect(text.code).toBe(0);
    expect(text.out).toBe('No assessment yet. Run "vera arc health assess" to make one.\n');
    const json = await invoke(["arc", "health", "report", "--json"]);
    expect(JSON.parse(json.out)).toEqual({ report: null, marks: [], later: [], unrated: [], tasks: [], available: [] });
});

test("@core arc health report prints the header, the status and the summary", async () => {
    const result = await invoke(["arc", "health", "report"], { report: savedReport(), eventSequence: 5 });
    expect(result.out).toBe(
        `Assessed ${localTime("2026-12-19T12:00:00.000Z")} with openai/gpt-x. 1 of 2 task bodies read.\n` +
        "Needs attention. Two tasks wait.\n",
    );
});

test("@core arc health report says Arc has changed when a later event exists", async () => {
    const result = await invoke(["arc", "health", "report"], { report: savedReport(), eventSequence: 6 });
    expect(result.out).toContain("Arc has changed since this assessment.\n");
});

test("@core arc health report --json prints the report with its marks", async () => {
    const mark: HealthMark = { kind: "warning", key: "k1", until: null, createdAt: "2026-12-19T12:00:00.000Z" };
    const result = await invoke(["arc", "health", "report", "--json"], { report: savedReport(), marks: [mark] });
    expect(JSON.parse(result.out)).toEqual({ report: savedReport(), marks: [mark], later: [], unrated: [], tasks: [], available: [] });
});

test("@core arc health report --json prints the set-aside and unrated tasks", async () => {
    const later: LaterTask = { taskId: "mbp-3", title: "Later", until: null, waiting: ["mbp-4"], moreWaiting: 0 };
    const unrated: UnratedTask = { taskId: "mbp-5", title: "Unrated" };
    const result = await invoke(["arc", "health", "report", "--json"], { report: savedReport(), later: [later], unrated: [unrated] });
    expect(JSON.parse(result.out)).toMatchObject({ later: [later], unrated: [unrated] });
});

test("@core arc health report hides snoozed warnings and shows the count", async () => {
    const warnings = [warning("k1", "First"), warning("k2", "Second", "inferred")];
    const mark: HealthMark = { kind: "warning", key: "k1", until: null, createdAt: "2026-12-19T12:00:00.000Z" };
    const result = await invoke(["arc", "health", "report"], { report: savedReport({ warnings }), marks: [mark] });
    expect(result.out).toContain("Warnings\n  Second\n    Second is blocked. (inferred)\n    Key: k2\n1 snoozed.\n");
    expect(result.out).not.toContain("First");
});

test("@core arc health report shows only the snooze line when every warning is snoozed", async () => {
    const mark: HealthMark = { kind: "warning", key: "k1", until: null, createdAt: "2026-12-19T12:00:00.000Z" };
    const result = await invoke(["arc", "health", "report"], { report: savedReport({ warnings: [warning("k1", "First")] }), marks: [mark] });
    expect(result.out).toContain("\n\n1 snoozed.\n");
    expect(result.out).not.toContain("Warnings");
});

test("@core arc health report lists at most twenty warnings", async () => {
    const warnings = Array.from({ length: 25 }, (_, index) => warning(`k${index}`, `Warning ${index}`));
    const result = await invoke(["arc", "health", "report"], { report: savedReport({ warnings }) });
    expect(result.out).toContain("  Warning 19\n");
    expect(result.out).not.toContain("  Warning 20\n");
    expect(result.out).toContain("  and 5 more\n");
});

test("@core arc health report escapes control characters in the summary", async () => {
    const result = await invoke(["arc", "health", "report"], { report: savedReport({ summary: "Two\u001b[31m tasks" }) });
    expect(result.out).toContain("Needs attention. Two\\x1b[31m tasks\n");
    expect(result.out).not.toContain("\u001b");
});

test("@core arc health snooze without a date waits for a restore", async () => {
    const result = await invoke(["arc", "health", "snooze", "k1"]);
    expect(result.out).toBe("Snoozed until you restore it.\n");
    expect(result.calls).toEqual([["setHealthMark", { kind: "warning", key: "k1", until: null }]]);
});

test("@core arc health snooze with a date stores the instant it reads", async () => {
    const result = await invoke(["arc", "health", "snooze", "k1", "--until", "2026-12-25"]);
    const [[, input]] = result.calls as [[string, { until: string }]];
    expect(input.until).toMatch(/^2026-12-2\d/);
    expect(result.out).toMatch(/^Snoozed until Dec 2\d, 2026(,| at) .+\.\n$/);
});

test("@core arc health restore clears the warning mark", async () => {
    const result = await invoke(["arc", "health", "restore", "k1"]);
    expect(result.out).toBe("Restored.\n");
    expect(result.calls).toEqual([["clearHealthMark", "warning", "k1"]]);
});

test("@core arc health snooze and restore refuse --json and a missing key", async () => {
    expect((await invoke(["arc", "health", "restore", "k1", "--json"])).err).toContain("unknown flag: --json");
    expect((await invoke(["arc", "health", "snooze"])).err).toContain("invalid command");
});

test("@core arc health with an unknown word stays invalid", async () => {
    const result = await invoke(["arc", "health", "bogus"]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("unexpected argument: bogus");
});

test("@core arc health assess stops at a note that cannot be read, before any model call", async () => {
    const result = await invoke(["arc", "health", "assess", "--notes", "a, b"], {
        assessor: { provider: "p", model: "m", contextWindow: null },
        notes: { a: { ok: true, title: "A", text: "x" }, b: { ok: false, reason: "Notes is not turned on." } },
    });
    expect(result.code).toBe(1);
    expect(result.err).toContain("Note b: Notes is not turned on.");
    expect(result.calls.some(([name]) => name === "askHealth")).toBe(false);
    expect(result.err).not.toContain("Assessing with");
});

test("@core arc health assess reads the ids in order, without duplicates or blanks", async () => {
    const result = await invoke(["arc", "health", "assess", "--notes", " a ,b,,a"], {
        notes: { a: { ok: true, title: "A", text: "x" }, b: { ok: true, title: "B", text: "y" } },
    });
    expect(result.readNoteCalls).toEqual(["a", "b"]);
});

test("@core arc health assess refuses more than twenty notes before reading any", async () => {
    const ids = Array.from({ length: 21 }, (_, index) => `n${index}`).join(",");
    const result = await invoke(["arc", "health", "assess", "--notes", ids]);
    expect(result.err).toContain("At most 20 notes can be read.");
    expect(result.readNoteCalls).toEqual([]);
});

test("@core arc health assess without a default model says so and writes no Assessing line", async () => {
    const result = await invoke(["arc", "health", "assess"]);
    expect(result.err).toContain("No default model is set. Choose one in Settings, then assess again.");
    expect(result.err).not.toContain("Assessing with");
});

test("@core arc health assess announces the model before the call and reports an empty store", async () => {
    const result = await invoke(["arc", "health", "assess"], { assessor: { provider: "openai", model: "gpt-x", contextWindow: null } });
    expect(result.err).toBe("Assessing with openai/gpt-x. This can take a few minutes.\nvera arc: There are no open tasks to assess.\n");
    expect(result.calls.some(([name]) => name === "askHealth")).toBe(false);
});
