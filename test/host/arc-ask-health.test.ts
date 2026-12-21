import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ASSESSMENT_SILENCE_MS, ArcHostError, createArcHostClient } from "../../src/host/arc-client.ts";
import { createArcAssessor, type AssessorModel } from "../../src/host/arc-assessor.ts";
import { createHostArcOwner } from "../../src/host/arc-lifecycle.ts";
import { openHostArcStore } from "../../src/host/arc-store.ts";
import { startHostServer } from "../../src/host/server.ts";
import type { HealthAssessmentSource } from "../../packages/arc/src/health/report-types.ts";

const model: AssessorModel = { provider: "acme", model: "fixed-1", reasoningEffort: undefined, contextWindow: null };

async function withHost(
    defaultModel: () => AssessorModel | null,
    call: (request: { evidence: string }, signal: AbortSignal) => Promise<{ text: string }>,
    body: (client: ReturnType<typeof createArcHostClient>) => Promise<void>,
): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "vera-arc-ask-"));
    const socketPath = join(directory, "host.sock");
    const owner = createHostArcOwner(join(directory, "arc.db"), Promise.resolve(true), path =>
        openHostArcStore(path, async () => ({ account: "local", place: "one" })));
    const arcAssessor = createArcAssessor({
        defaultModel,
        call: (request, signal) => call({ evidence: request.evidence }, signal),
    });
    const server = await startHostServer({
        socketPath, lockPath: join(directory, "host.lock"), capabilities: ["arc.v1"], arcOwner: owner, arcAssessor,
    });
    const client = createArcHostClient(socketPath);
    try {
        await body(client);
    } finally {
        await server.close();
        await rm(directory, { recursive: true, force: true });
    }
}

test("@core ask_health answers through the resident host socket", async () => {
    await withHost(() => model, async ({ evidence }) => ({ text: `Read: ${evidence}` }), async (client) => {
        expect(await client.askHealth("the evidence")).toEqual({ answer: "Read: the evidence", provider: "acme", model: "fixed-1" });
        const source: HealthAssessmentSource = client;
        expect(source).toBe(client);
    });
});

test("get_health carries the default model, and null when none is set", async () => {
    let active: AssessorModel | null = model;
    await withHost(() => active, async () => ({ text: "" }), async (client) => {
        expect((await client.getHealth()).assessor).toEqual({ provider: "acme", model: "fixed-1", contextWindow: null });
        active = null;
        expect((await client.getHealth()).assessor).toBeNull();
    });
});

test("ask_health without a default model is unavailable", async () => {
    await withHost(() => null, async () => ({ text: "unused" }), async (client) => {
        await expect(client.askHealth("e")).rejects.toMatchObject({
            code: "unavailable", message: "No default model is set. Choose one in Settings, then assess again.",
        });
    });
});

test("ask_health refuses empty evidence with invalid_request", async () => {
    await withHost(() => model, async () => ({ text: "unused" }), async (client) => {
        const error = await client.askHealth("   ").catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ArcHostError);
        expect(error).toMatchObject({ code: "invalid_request" });
    });
});

test("a client that disconnects aborts the call", async () => {
    let seen!: AbortSignal;
    let started!: () => void;
    const callStarted = new Promise<void>((resolve) => { started = resolve; });
    await withHost(() => model, (_request, signal) => {
        seen = signal;
        started();
        return new Promise(() => {});
    }, async (client) => {
        const caller = new AbortController();
        const pending = client.askHealth("e", { signal: caller.signal });
        await callStarted;
        caller.abort();
        await expect(pending).rejects.toBeInstanceOf(Error);
        await waitUntil(() => seen.aborted);
    });
});

test("a second ask while one waits is a conflict, and other Arc operations still answer", async () => {
    let release!: (value: { text: string }) => void;
    let started!: () => void;
    const callStarted = new Promise<void>((resolve) => { started = resolve; });
    await withHost(() => model, () => {
        started();
        return new Promise((resolve) => { release = resolve; });
    }, async (client) => {
        const first = client.askHealth("one");
        await callStarted;
        await expect(client.askHealth("two")).rejects.toMatchObject({
            code: "conflict", message: "An assessment is already running.",
        });
        expect((await client.listTasks()).items).toEqual([]);
        release({ text: "done" });
        expect(await first).toMatchObject({ answer: "done" });
    });
});

test("the assessment silence limit is eleven minutes", () => {
    expect(ASSESSMENT_SILENCE_MS).toBe(11 * 60 * 1_000);
});

async function waitUntil(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 200 && !condition(); attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(condition()).toBe(true);
}
