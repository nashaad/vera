import { expect, mock, test } from "bun:test";

import { parseProjectList, parseProjectRecord, type ProjectSummary } from "../../clients/ui/src/protocol/projects.ts";

mock.module("electron", () => ({ ipcMain: { handle: () => {} } }));
const { isProjectRequest } = await import("../../clients/desktop/src/projects-ipc.ts");

test("@core project requests accept only the two names and a small plain body", () => {
    expect(isProjectRequest("list", { limit: 50, sessions: true })).toBe(true);
    expect(isProjectRequest("get", { id: "project-1" })).toBe(true);
    expect(isProjectRequest("delete", { id: "project-1" })).toBe(false);
    expect(isProjectRequest("list", [])).toBe(false);
    expect(isProjectRequest("list", { query: "x".repeat(70 * 1024) })).toBe(false);
});

test("@core project list parsing keeps the optional sessions bounded", () => {
    const row: ProjectSummary = {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 2,
        coordinator_count: 1,
        sessions: [{ id: "coordinator-1", role: "coordinator" }, { id: "thread-1", role: "thread" }],
    };
    const page = parseProjectList({ projects: [row], total: 1, next_cursor: null });
    expect(page?.projects[0]?.sessions).toEqual(row.sessions);
    expect(parseProjectList({ projects: [{ ...row, sessions: undefined }], total: 1, next_cursor: null })?.projects[0])
        .not.toHaveProperty("sessions");
    expect(parseProjectList({ projects: [{ ...row, sessions: [{ id: "thread-1", role: "boss" }] }], total: 1, next_cursor: null })?.projects)
        .toEqual([]);
    expect(parseProjectList({ projects: [{ ...row, sessions: Array.from({ length: 101 }, (_, i) => ({ id: `s-${i}`, role: "thread" })) }], total: 1, next_cursor: null })?.projects)
        .toEqual([]);
});

test("@core project list parsing drops only the project that fails the checks", () => {
    const rows: ProjectSummary[] = Array.from({ length: 50 }, (_, index) => ({
        id: `project-${index}`,
        title: `Project ${index}`,
        created_at: index,
        updated_at: index,
        session_count: 0,
        coordinator_count: 0,
    }));
    const bad = rows[17]!;
    rows[17] = {
        ...bad,
        sessions: Array.from({ length: 101 }, (_, index) => ({ id: `s-${index}`, role: "thread" as const })),
        session_count: 101,
    };
    const page = parseProjectList({ projects: rows, total: 50, next_cursor: null });
    expect(page?.projects).toHaveLength(49);
    expect(page?.projects.some((project) => project.id === "project-17")).toBe(false);
    expect(page?.total).toBe(50);
});

test("@core project list parsing keeps the cursor and total when a row is dropped", () => {
    const row: ProjectSummary = {
        id: "project-1",
        title: "Crow chart",
        created_at: 1,
        updated_at: 2,
        session_count: 0,
        coordinator_count: 0,
    };
    const cursor = { updated_at: 8, id: "project-8" };
    const page = parseProjectList({
        projects: [row, { ...row, id: "project-2", sessions: Array.from({ length: 101 }, (_, i) => ({ id: `s-${i}`, role: "thread" })) }],
        total: 3,
        next_cursor: cursor,
    });
    expect(page?.projects.map((project) => project.id)).toEqual(["project-1"]);
    expect(page?.total).toBe(3);
    expect(page?.next_cursor).toEqual(cursor);
});

test("@core project record parsing bounds sessions and values", () => {
    const record = {
        schema_version: 1,
        id: "project-1",
        title: "Crow chart",
        ask: "Where did the buttons go?",
        created_at: 1,
        updated_at: 2,
        sessions: [{
            id: "thread-1",
            role: "thread",
            added_at: 3,
            values: { status: { value: "working", by: "vera", at: 3 } },
        }],
        values: { backpressure: { value: { level: 2 }, by: "activmem", at: 4 } },
    };
    const parsed = parseProjectRecord(record);
    expect(parsed?.sessions[0]?.values.status?.value).toBe("working");
    expect(parsed?.sessions[0]?.added_at).toBe(3);
    expect(parsed?.values.backpressure?.value).toEqual({ level: 2 });
    const withoutAdded = parseProjectRecord({ ...record, sessions: [{ ...record.sessions[0], added_at: undefined }] });
    expect(withoutAdded?.sessions[0]).not.toHaveProperty("added_at");
    const badAdded = parseProjectRecord({ ...record, sessions: [{ ...record.sessions[0], added_at: "later" }] });
    expect(badAdded?.sessions[0]).not.toHaveProperty("added_at");
    expect(parseProjectRecord({ ...record, sessions: [{ ...record.sessions[0], role: "boss" }] })).toBeUndefined();
    expect(parseProjectRecord({ ...record, values: { "bad key": { value: 1, by: "x", at: 1 } } })).toBeUndefined();
    expect(parseProjectRecord({ ...record, ask: "x".repeat(17 * 1024) })).toBeUndefined();
});
