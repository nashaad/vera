import { expect, test } from "bun:test";

import { ArcAssessments } from "../../clients/desktop/src/arc-assessment-requests.ts";
import type { ArcAssessTask } from "../../clients/desktop/src/arc-assessment/task-protocol.ts";
import type { TaskRunner } from "../../clients/desktop/src/tasks/runner.ts";

interface Pending {
    readonly task: ArcAssessTask;
    readonly signal: AbortSignal | undefined;
    finish(result: { ok: true } | { ok: false; message: string }): void;
}

function fakeRunner(): { runner: TaskRunner<ArcAssessTask, { ok: true } | { ok: false; message: string }>; pending: Pending[] } {
    const pending: Pending[] = [];
    const runner = {
        run: (task: ArcAssessTask, listeners?: { signal?: AbortSignal }) => new Promise((resolve) => {
            pending.push({ task, signal: listeners?.signal, finish: resolve });
        }),
    };
    return { runner: runner as unknown as TaskRunner<ArcAssessTask, { ok: true } | { ok: false; message: string }>, pending };
}

test("@core an assessment without a host connection is refused without a task", async () => {
    const { runner, pending } = fakeRunner();
    expect(await new ArcAssessments(runner).assess(undefined, [])).toEqual({ ok: false, message: "The host is not running." });
    expect(pending).toHaveLength(0);
});

test("@core a second assessment while one runs is refused, not queued", async () => {
    const { runner, pending } = fakeRunner();
    const assessments = new ArcAssessments(runner);
    const first = assessments.assess("/tmp/host.sock", ["a"]);
    expect(await assessments.assess("/tmp/host.sock", ["b"])).toEqual({ ok: false, message: "An assessment is already running." });
    expect(pending).toHaveLength(1);
    expect(pending[0]?.task).toEqual({ kind: "assess", socketPath: "/tmp/host.sock", noteIds: ["a"] });
    pending[0]?.finish({ ok: true });
    expect(await first).toEqual({ ok: true });
});

test("@core cancel aborts the running task's signal and a new assessment may start after it answers", async () => {
    const { runner, pending } = fakeRunner();
    const assessments = new ArcAssessments(runner);
    const first = assessments.assess("/tmp/host.sock", []);
    assessments.cancel();
    expect(pending[0]?.signal?.aborted).toBe(true);
    pending[0]?.finish({ ok: false, message: "Assessment cancelled." });
    expect(await first).toEqual({ ok: false, message: "Assessment cancelled." });
    const second = assessments.assess("/tmp/host.sock", []);
    expect(pending).toHaveLength(2);
    pending[1]?.finish({ ok: true });
    expect(await second).toEqual({ ok: true });
});
