import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSessionBranch } from "../../src/store/session-branch.ts";
import { MAX_UNATTENDED_ANSWER_TIMEOUT_MS } from "../../src/store/session-unattended.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const temporaryDirectories: string[] = [];

afterAll(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core the unattended setting persists in the header, survives a resume and copies to a branch", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, {
        sessionId: "unattended",
        cwd: "/work/vera",
        unattended: { answerTimeoutMs: 15_000 },
    });

    expect(store.header.unattended).toEqual({ answerTimeoutMs: 15_000 });
    const stored = JSON.parse(readFileSync(path, "utf8").split("\n")[0]!);
    expect(stored.unattended).toEqual({ answerTimeoutMs: 15_000 });

    const reopened = await SessionStore.open(path);
    expect(reopened.header.unattended).toEqual({ answerTimeoutMs: 15_000 });

    const branch = await createSessionBranch({
        source: reopened,
        destinationPath: join(directory, "branch.jsonl"),
        sessionId: "branch",
        position: "at",
    });
    expect(branch.store.header.unattended).toEqual({ answerTimeoutMs: 15_000 });
    expect((await SessionStore.open(join(directory, "branch.jsonl"))).header.unattended)
        .toEqual({ answerTimeoutMs: 15_000 });
});

test("@core a session with no wait stores an empty unattended object, and an attended session has no field", async () => {
    const directory = temporaryDirectory();
    const unbounded = await SessionStore.create(join(directory, "no-wait.jsonl"), {
        sessionId: "no-wait",
        cwd: "/work/vera",
        unattended: {},
    });
    expect(unbounded.header.unattended).toEqual({});
    expect((await SessionStore.open(join(directory, "no-wait.jsonl"))).header.unattended).toEqual({});

    const attended = await SessionStore.create(join(directory, "attended.jsonl"), {
        sessionId: "attended",
        cwd: "/work/vera",
    });
    expect("unattended" in attended.header).toBe(false);
    expect("unattended" in JSON.parse(readFileSync(join(directory, "attended.jsonl"), "utf8").split("\n")[0]!))
        .toBe(false);
});

test("@core the header parser refuses an unattended value outside the accepted range", async () => {
    const directory = temporaryDirectory();
    const path = join(directory, "malformed.jsonl");
    await SessionStore.create(path, {
        sessionId: "malformed",
        cwd: "/work/vera",
        unattended: { answerTimeoutMs: 1_000 },
    });
    const [first, ...rest] = readFileSync(path, "utf8").split("\n");
    const header = JSON.parse(first!);

    const malformedValues: unknown[] = [
        { answerTimeoutMs: 0 },
        { answerTimeoutMs: MAX_UNATTENDED_ANSWER_TIMEOUT_MS + 1 },
        { answerTimeoutMs: 1.5 },
        { answerTimeoutMs: "1000" },
        { answerTimeoutMs: 1_000, extra: true },
        "yes",
    ];
    for (const value of malformedValues) {
        writeFileSync(path, [JSON.stringify({ ...header, unattended: value }), ...rest].join("\n"));
        await expect(SessionStore.open(path)).rejects.toThrow();
    }
});

test("@core the store refuses to create a session with an invalid unattended setting", async () => {
    const directory = temporaryDirectory();
    await expect(SessionStore.create(join(directory, "bad.jsonl"), {
        sessionId: "bad",
        cwd: "/work/vera",
        unattended: { answerTimeoutMs: 0 },
    })).rejects.toThrow("invalid unattended setting");
});

function temporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-unattended-store-"));
    temporaryDirectories.push(directory);
    return directory;
}
