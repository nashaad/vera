import { expect, test } from "bun:test";
import { gatherHealthInput, type HealthTaskSource } from "../../src/health/gather.ts";
import type { ArcTaskDetail, Page, TaskDetailListOptions } from "../../src/types.ts";

function detail(number: number, overrides: Partial<ArcTaskDetail> = {}): ArcTaskDetail {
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
        body: `body ${number}`,
        statusChangedAt: "2026-12-01T00:00:00.000Z",
        queuePosition: null,
        waitsOn: [],
        ...overrides,
    };
}

// Serves rows in pages of the requested size; cursors are row offsets.
function pagedSource(rows: ArcTaskDetail[], calls: TaskDetailListOptions[]): HealthTaskSource {
    return {
        listTaskDetails(options): Page<ArcTaskDetail> {
            calls.push(options);
            const start = options.cursor === null || options.cursor === undefined ? 0 : Number(options.cursor);
            const end = Math.min(rows.length, start + options.limit!);
            return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
        },
    };
}

test("@core gather reads every page of open and finished tasks", async () => {
    const open = Array.from({ length: 450 }, (_, index) => detail(index + 1));
    const finished = Array.from({ length: 3 }, (_, index) => detail(1000 + index, { status: "done" }));
    const calls: TaskDetailListOptions[] = [];
    const openSource = pagedSource(open, calls);
    const finishedSource = pagedSource(finished, calls);
    const source: HealthTaskSource = {
        listTaskDetails: (options) => options.state === "open" ? openSource.listTaskDetails(options) : finishedSource.listTaskDetails(options),
    };
    const input = await gatherHealthInput(source, new Date("2026-12-19T12:00:00.000Z"));
    expect(input.now).toBe("2026-12-19T12:00:00.000Z");
    expect(input.tasks.map(task => task.id)).toEqual(open.map(task => task.shortId));
    expect(input.finished.map(task => task.id)).toEqual(finished.map(task => task.shortId));
    expect(calls.filter(call => call.state === "open").map(call => call.limit)).toEqual([200, 200, 200]);
});

test("@core gather asks for finished tasks from 90 days before now", async () => {
    const calls: TaskDetailListOptions[] = [];
    await gatherHealthInput(pagedSource([], calls), new Date("2026-12-19T12:00:00.000Z"));
    const finishedCalls = calls.filter(call => call.state === "finished");
    expect(finishedCalls).toEqual([{ state: "finished", since: "2026-09-20T12:00:00.000Z", limit: 200, cursor: null }]);
    expect(calls.filter(call => call.state === "open")).toEqual([{ state: "open", limit: 200, cursor: null }]);
});

test("@core gather keeps a task that finished between the two reads in the open list only", async () => {
    const input = await gatherHealthInput({
        listTaskDetails: (options) => ({
            items: options.state === "open" ? [detail(1)] : [detail(1, { status: "done" }), detail(2, { status: "done" })],
            nextCursor: null,
        }),
    }, new Date("2026-12-19T12:00:00.000Z"));
    expect(input.tasks.map(task => task.id)).toEqual(["mbp-1"]);
    expect(input.finished.map(task => task.id)).toEqual(["mbp-2"]);
});

test("@core gather throws when a page repeats its cursor", async () => {
    let reads = 0;
    const stuck: HealthTaskSource = {
        listTaskDetails: () => {
            reads += 1;
            if (reads > 5) throw new Error("read on past the same cursor");
            return { items: [detail(1)], nextCursor: "same" };
        },
    };
    await expect(gatherHealthInput(stuck, new Date("2026-12-19T12:00:00.000Z"))).rejects.toThrow("repeated");
});

test("@core gather maps names, links and the queue position into the health input", async () => {
    const waiting = detail(2, {
        projectName: "Voyage",
        epicName: "Sea",
        queuePosition: 4,
        waitsOn: [{ id: "mbp-1", status: "failed", archived: true }],
    });
    const done = detail(3, { status: "done", projectName: null, statusChangedAt: "2026-12-10T00:00:00.000Z" });
    const input = await gatherHealthInput({
        listTaskDetails: (options) => ({ items: options.state === "open" ? [waiting] : [done], nextCursor: null }),
    }, new Date("2026-12-19T12:00:00.000Z"));
    expect(input.tasks[0]).toEqual({
        id: "mbp-2",
        title: "Task 2",
        body: "body 2",
        status: "ready",
        priority: 3,
        project: "Voyage",
        epic: "Sea",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        statusChangedAt: "2026-12-01T00:00:00.000Z",
        queuePosition: 4,
        waitsOn: [{ id: "mbp-1", status: "failed", archived: true }],
    });
    expect(input.finished).toEqual([{ id: "mbp-3", title: "Task 3", project: null, epic: null, finishedAt: "2026-12-10T00:00:00.000Z" }]);
});
