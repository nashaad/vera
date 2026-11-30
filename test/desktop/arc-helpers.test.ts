import { describe, expect, test } from "bun:test";
import { defaultArcDisplay, EMPTY_ARC_FILTER, filterArcTasks, groupArcItems, orderArcItems, readArcDisplay, writeArcDisplay } from "../../clients/ui/src/pages/arc/helpers";
import type { ArcFilterState, ArcPageName, ArcTaskRow } from "../../clients/ui/src/pages/arc/types";

const row: ArcTaskRow = {
    id: "crow-123", shortId: "cr-1", title: "Find the treasure", status: "open", place: "Deck",
    project: "Voyage", priority: 2, dueAt: 50, targetAt: 70, createdAt: 10, updatedAt: 30,
    topic: "Maps", assignee: "Crow", sessions: { state: "ready", value: [{ id: "s1", title: "Sail" }] },
    commentKinds: { state: "ready", value: ["note"] }, stale: { state: "ready", value: true },
    hasFiles: { state: "ready", value: true }, createdByMe: { state: "ready", value: true },
};
const filter = (overrides: Partial<ArcFilterState>) => ({ ...EMPTY_ARC_FILTER, ...overrides });
const ids = (rows: readonly ArcTaskRow[]) => rows.map((item) => item.id);

describe("Arc task filtering", () => {
    test.each([
        [{ query: "TREASURE" }, { query: "missing" }],
        [{ place: "Deck" }, { place: "Shore" }],
        [{ project: "Voyage" }, { project: "Other" }],
        [{ status: "open" }, { status: "closed", openOnly: false }],
        [{ priority: "P2" }, { priority: "P1" }],
        [{ assignee: "Crow" }, { assignee: "Other" }],
        [{ commentKind: "note" }, { commentKind: "review" }],
        [{ session: "s1" }, { session: "s2" }],
        [{ topic: "map" }, { topic: "missing" }],
        [{ overdue: true }, { overdue: true, status: "closed", openOnly: false }],
        [{ stale: true }, { stale: true, project: "Other" }],
        [{ hasFiles: true }, { hasFiles: true, place: "Other" }],
        [{ createdByMe: true }, { createdByMe: true, place: "Other" }],
    ] satisfies [Partial<ArcFilterState>, Partial<ArcFilterState>][]) ("matches and rejects filter %#", (yes, no) => {
        expect(filterArcTasks([row], filter(yes), 100)).toEqual([row]);
        expect(filterArcTasks([row], filter(no), 100)).toEqual([]);
    });

    test("toggles check actual row values and terminal statuses", () => {
        for (const key of ["stale", "hasFiles", "createdByMe"] as const) {
            expect(filterArcTasks([{ ...row, [key]: { state: "ready", value: false } }], filter({ [key]: true }), 100)).toEqual([]);
            expect(filterArcTasks([{ ...row, [key]: { state: "unknown" } }], filter({ [key]: true }), 100)).toEqual([]);
            expect(filterArcTasks([{ ...row, [key]: { state: "failed", reason: "offline" } }], filter({ [key]: true }), 100)).toEqual([]);
        }
        for (const status of ["completed", "closed", "cancelled", "done"]) {
            expect(filterArcTasks([{ ...row, status }], EMPTY_ARC_FILTER, 100)).toEqual([]);
            expect(filterArcTasks([{ ...row, status }], filter({ openOnly: false }), 100)).toHaveLength(1);
        }
        expect(filterArcTasks([{ ...row, dueAt: undefined }], filter({ overdue: true }), 100)).toEqual([]);
        expect(filterArcTasks([{ ...row, dueAt: 100 }], filter({ overdue: true }), 100)).toEqual([]);
    });
});

describe("Arc ordering and grouping", () => {
    const rows: ArcTaskRow[] = [
        { ...row, id: "a", priority: 2, dueAt: 20, targetAt: 30, createdAt: 20, updatedAt: 10, status: "Completed", project: undefined },
        { ...row, id: "b", priority: 1, dueAt: 10, targetAt: 10, createdAt: 10, updatedAt: 30, status: "Planned", project: "Voyage" },
        { ...row, id: "c", priority: undefined, dueAt: undefined, targetAt: undefined, createdAt: 10, updatedAt: 30, status: "In progress", project: "Voyage", place: "Shore" },
    ];
    test.each([
        ["priority", ["b", "a", "c"]], ["due", ["b", "a", "c"]],
        ["target", ["b", "a", "c"]], ["newest", ["a", "b", "c"]],
        ["oldest", ["b", "c", "a"]], ["updated", ["b", "c", "a"]],
    ] as const)("orders %s stably", (order, expected) => {
        expect(ids(orderArcItems(rows, order))).toEqual([...expected]);
        expect(ids(rows)).toEqual(["a", "b", "c"]);
    });
    test("places invalid descending values last", () => {
        expect(ids(orderArcItems([{ ...row, id: "missing", updatedAt: NaN }, { ...row, id: "present" }], "updated"))).toEqual(["present", "missing"]);
    });
    test("groups status in lifecycle order and preserves items", () => {
        const grouped = groupArcItems(rows, "status");
        expect(grouped.map((group) => group.name)).toEqual(["Planned", "In progress", "Completed"]);
        expect(ids(grouped[0]!.items)).toEqual(["b"]);
    });
    test("groups projects and places in encounter order", () => {
        expect(groupArcItems(rows, "project").map((group) => [group.name, ids(group.items)])).toEqual([["No project", ["a"]], ["Voyage", ["b", "c"]]]);
        expect(groupArcItems(rows, "place").map((group) => [group.name, ids(group.items)])).toEqual([["Deck", ["a", "b"]], ["Shore", ["c"]]]);
    });
});

describe("Arc display storage", () => {
    test("defaults and independent page round trips", () => {
        const data = new Map<string, string>();
        const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
        for (const page of ["tasks", "projects", "todos"] as ArcPageName[]) {
            expect(readArcDisplay(storage, page)).toEqual(defaultArcDisplay(page));
            const settings = { ...defaultArcDisplay(page), groupBy: "place" as const };
            writeArcDisplay(storage, page, settings);
            expect(readArcDisplay(storage, page)).toEqual(settings);
        }
        expect(data.size).toBe(3);
        expect(defaultArcDisplay("tasks").layout).toBe("list");
        expect(defaultArcDisplay("projects").layout).toBe("board");
        expect(defaultArcDisplay("todos").groupBy).toBe("status");
    });
    test("rejects corrupt values and tolerates storage errors", () => {
        for (const raw of ["{", "null", "[]", "12", " ".repeat(4097)]) {
            expect(readArcDisplay({ getItem: () => raw }, "tasks")).toEqual(defaultArcDisplay("tasks"));
        }
        const tooMany = JSON.stringify({ properties: Array(12).fill("place") });
        expect(readArcDisplay({ getItem: () => tooMany }, "tasks").properties).toEqual(defaultArcDisplay("tasks").properties);
        const partial = readArcDisplay({ getItem: () => JSON.stringify({ layout: "board", groupBy: "bogus", order: 3, properties: ["invalid"] }) }, "tasks");
        expect(partial).toEqual({ ...defaultArcDisplay("tasks"), layout: "board" });
        expect(readArcDisplay({ getItem: () => { throw new Error("denied"); } }, "todos")).toEqual(defaultArcDisplay("todos"));
        expect(readArcDisplay(undefined, "todos")).toEqual(defaultArcDisplay("todos"));
        expect(() => writeArcDisplay({ setItem: () => { throw new Error("denied"); } }, "tasks", defaultArcDisplay("tasks"))).not.toThrow();
        expect(() => writeArcDisplay(undefined, "tasks", defaultArcDisplay("tasks"))).not.toThrow();
    });
});
