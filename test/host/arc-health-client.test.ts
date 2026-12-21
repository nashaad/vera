import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArcHostError, createArcHostClient } from "../../src/host/arc-client.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { startHostServer } from "../../src/host/server.ts";
import type { HealthReport } from "../../packages/arc/src/health/report-types.ts";

const WARNING_KEY = "recurring_failure:0123456789abcdef";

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

test("health operations round trip through the resident host socket", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-health-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), path =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    const client = createArcHostClient(socketPath);
    try {
        expect(await client.getHealth()).toEqual({ report: null, marks: [], later: [], unrated: [], titles: [], available: [], assessor: null });
        expect(await client.saveHealthReport(report("Quiet week"))).toBeUndefined();
        expect((await client.getHealth()).report).toMatchObject({ summary: "Quiet week", status: "watch" });

        const warning = await client.setHealthMark({ kind: "warning", key: WARNING_KEY, until: null });
        expect(warning).toMatchObject({ kind: "warning", key: WARNING_KEY, until: null });
        expect((await client.getHealth()).marks).toEqual([warning]);

        const task = await client.createTask({ title: "Chart a route" });
        const taskMark = await client.setHealthMark({ kind: "task", key: task.shortId, until: "2099-01-01T00:00:00.000Z" });
        expect(taskMark).toMatchObject({ kind: "task", key: task.shortId, until: "2099-01-01T00:00:00.000Z" });
        expect((await client.getHealth()).marks).toHaveLength(2);

        await client.clearHealthMark("warning", WARNING_KEY);
        expect((await client.getHealth()).marks).toEqual([taskMark]);
        expect((await client.getTask(task.shortId))).toEqual(task);
    } finally {
        await server.close();
        await rm(directory, { recursive: true, force: true });
    }
});

test("health operations refuse bad input with invalid_request", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-health-bad-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), path =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const server = await startHostServer({ socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner });
    const client = createArcHostClient(socketPath);
    try {
        const badMark = client.setHealthMark({ kind: "nope", key: WARNING_KEY, until: null } as never);
        await expect(badMark).rejects.toBeInstanceOf(ArcHostError);
        await expect(badMark).rejects.toMatchObject({ code: "invalid_request" });
        const badReport = client.saveHealthReport({ summary: "not a report" } as never);
        await expect(badReport).rejects.toMatchObject({ code: "invalid_request" });
        const badClear = client.clearHealthMark("nope" as never, WARNING_KEY);
        await expect(badClear).rejects.toMatchObject({ code: "invalid_request" });
        expect(await client.getHealth()).toEqual({ report: null, marks: [], later: [], unrated: [], titles: [], available: [], assessor: null });
    } finally {
        await server.close();
        await rm(directory, { recursive: true, force: true });
    }
});
