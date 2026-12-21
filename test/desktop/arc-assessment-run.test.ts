import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runArcAssessTask } from "../../clients/desktop/src/arc-assessment/run-task.ts";
import type { TaskReport } from "../../clients/desktop/src/tasks/serve.ts";
import { createArcHostClient } from "../../src/host/arc-client.ts";
import { createArcAssessor, type AssessorModel, type AssessmentCall } from "../../src/host/arc-assessor.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { startHostServer } from "../../src/host/server.ts";

const model: AssessorModel = { provider: "acme", model: "fixed-1", reasoningEffort: undefined, contextWindow: null };
const SUMMARY = JSON.stringify({ summary: "Two tasks are open." });

interface Harness {
    readonly socketPath: string;
    readonly calls: AssessmentCall[];
}

async function withHost(
    defaultModel: () => AssessorModel | null,
    answer: (call: AssessmentCall, signal: AbortSignal) => Promise<{ text: string }>,
    body: (harness: Harness) => Promise<void>,
): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-assess-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), (path) =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const calls: AssessmentCall[] = [];
    const arcAssessor = createArcAssessor({
        defaultModel,
        call: (request, signal) => {
            calls.push(request);
            return answer(request, signal);
        },
    });
    const server = await startHostServer({
        socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner, arcAssessor,
    });
    try {
        await body({ socketPath, calls });
    } finally {
        await server.close();
        await rm(directory, { recursive: true, force: true });
    }
}

function fakeReport(): TaskReport & { cancel(): void } {
    let listener: (() => void) | undefined;
    return {
        progress: () => {},
        log: () => {},
        onCancel: (next) => { listener = next; },
        cancel: () => listener?.(),
    };
}

test("@core an assessment saves its report through the resident host", async () => {
    await withHost(() => model, async () => ({ text: SUMMARY }), async ({ socketPath, calls }) => {
        const client = createArcHostClient(socketPath);
        await client.createTask({ title: "Chart a route" });
        expect(await runArcAssessTask({ kind: "assess", socketPath, noteIds: [] }, fakeReport())).toEqual({ ok: true });
        expect(calls).toHaveLength(1);
        expect((await client.getHealth()).report).not.toBeNull();
    });
});

test("a missing note stops the assessment before the model is called", async () => {
    await withHost(() => model, async () => ({ text: SUMMARY }), async ({ socketPath, calls }) => {
        await createArcHostClient(socketPath).createTask({ title: "Chart a route" });
        const result = await runArcAssessTask({ kind: "assess", socketPath, noteIds: ["missing-note"] }, fakeReport());
        expect(result).toMatchObject({ ok: false });
        expect(result.ok === false && result.message.startsWith("Note missing-note: ")).toBe(true);
        expect(calls).toHaveLength(0);
        expect((await createArcHostClient(socketPath).getHealth()).report).toBeNull();
    });
});

test("an assessment without a default model says so and calls nothing", async () => {
    await withHost(() => null, async () => ({ text: SUMMARY }), async ({ socketPath, calls }) => {
        await createArcHostClient(socketPath).createTask({ title: "Chart a route" });
        expect(await runArcAssessTask({ kind: "assess", socketPath, noteIds: [] }, fakeReport())).toEqual({
            ok: false,
            message: "No default model is set. Choose one in Settings, then assess again.",
        });
        expect(calls).toHaveLength(0);
    });
});

test("cancel aborts the host request and answers as cancelled", async () => {
    let reachedModel!: () => void;
    const modelCalled = new Promise<void>((resolve) => { reachedModel = resolve; });
    await withHost(() => model, (_call, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        reachedModel();
    }), async ({ socketPath }) => {
        await createArcHostClient(socketPath).createTask({ title: "Chart a route" });
        const report = fakeReport();
        const pending = runArcAssessTask({ kind: "assess", socketPath, noteIds: [] }, report);
        await modelCalled;
        report.cancel();
        expect(await pending).toEqual({ ok: false, message: "Assessment cancelled." });
        expect((await createArcHostClient(socketPath).getHealth()).report).toBeNull();
    });
});

test("a cancel before the notes are read reads none of them", async () => {
    await withHost(() => model, async () => ({ text: SUMMARY }), async ({ socketPath, calls }) => {
        const report = { ...fakeReport(), onCancel: (cancel: () => void) => cancel() };
        const result = await runArcAssessTask({ kind: "assess", socketPath, noteIds: ["missing-note"] }, report);
        expect(result).toEqual({ ok: false, message: "Assessment cancelled." });
        expect(calls).toHaveLength(0);
    });
});
