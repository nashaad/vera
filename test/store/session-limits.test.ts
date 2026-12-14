import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSessionBranch } from "../../src/store/session-branch.ts";
import { MAX_TURN_DEADLINE_MS } from "../../src/store/session-limits.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const directory = mkdtempSync(join(tmpdir(), "vera-limits-store-"));
const LIMITS = { turnDeadlineMs: 60_000, maxToolCalls: 3, maxSpendUsd: 0.5 };

afterAll(() => rmSync(directory, { recursive: true, force: true }));

test("@core limits and totals survive a reopen, and a branch keeps the limits with fresh totals", async () => {
    const path = join(directory, "session.jsonl");
    const store = await SessionStore.create(path, { sessionId: "limited", cwd: "/work/vera", limits: LIMITS });
    expect(store.header.limits).toEqual(LIMITS);
    expect(store.limitUsage()).toBeUndefined();

    await store.appendMessage({ role: "user", content: [{ type: "text", text: "count the gold" }] });
    await store.appendLimitUsage({ toolCalls: 1, spendUsd: 0.1, unpricedCalls: 0 });
    await store.appendLimitUsage({ toolCalls: 3, spendUsd: 0.2, unpricedCalls: 1, reached: "max_tool_calls" });
    const latest = { toolCalls: 3, spendUsd: 0.2, unpricedCalls: 1, reached: "max_tool_calls" } as const;
    expect(store.limitUsage()).toEqual(latest);

    const reopened = await SessionStore.open(path);
    expect(reopened.header.limits).toEqual(LIMITS);
    expect(reopened.limitUsage()).toEqual(latest);
    expect(reopened.messages()).toEqual(store.messages());

    const branch = await createSessionBranch({
        source: reopened, destinationPath: join(directory, "branch.jsonl"), sessionId: "branch", position: "at",
    });
    expect(branch.store.header.limits).toEqual(LIMITS);
    expect(branch.store.limitUsage()).toBeUndefined();
});

test("@core a session without limits has no field", async () => {
    const path = join(directory, "plain.jsonl");
    const store = await SessionStore.create(path, { sessionId: "plain", cwd: "/work/vera" });
    expect("limits" in store.header).toBe(false);
    expect(readFileSync(path, "utf8")).not.toContain("limits");
});

test("@core the store refuses limits outside the accepted range", async () => {
    const path = join(directory, "malformed.jsonl");
    await SessionStore.create(path, { sessionId: "malformed", cwd: "/work/vera", limits: LIMITS });
    const [first, ...rest] = readFileSync(path, "utf8").split("\n");
    for (const limits of [
        {}, "yes", { maxToolCalls: 0.5 }, { maxToolCalls: -1 }, { maxSpendUsd: -1 }, { maxSpendUsd: "1" },
        { turnDeadlineMs: 0 }, { turnDeadlineMs: MAX_TURN_DEADLINE_MS + 1 }, { maxToolCalls: 1, extra: 1 },
    ]) {
        writeFileSync(path, [JSON.stringify({ ...JSON.parse(first!), limits }), ...rest].join("\n"));
        await expect(SessionStore.open(path)).rejects.toThrow();
    }
    await expect(SessionStore.create(join(directory, "bad.jsonl"), {
        sessionId: "bad", cwd: "/work/vera", limits: { maxToolCalls: -1 },
    })).rejects.toThrow("limits");
});
