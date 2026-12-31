import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SessionSearches } from "../../clients/desktop/src/search-requests.ts";
import {
    parseSessionSearchTaskReply,
    searchArgument,
    sessionSearchTask,
    type SessionSearchTask,
} from "../../clients/desktop/src/session-search/task-protocol.ts";
import { TaskRunner, type TaskProcess } from "../../clients/desktop/src/tasks/runner.ts";
import { startStdioTaskProcess } from "../../clients/desktop/src/tasks/stdio-process.ts";
import type { SessionSearchResult } from "../../clients/ui/src/protocol/bridge.ts";
import { veraSessionDirectoryIn } from "../../src/profile-paths.ts";
import { SessionStore } from "../../src/store/session-store.ts";

async function withStoredSession(run: (home: string) => Promise<void>): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), "vera-search-task-"));
    try {
        mkdirSync(veraSessionDirectoryIn(home), { recursive: true });
        const store = await SessionStore.create(join(veraSessionDirectoryIn(home), "s1.jsonl"), { sessionId: "s1", cwd: home });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "find the pirate crow" }] });
        await run(home);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
}

const overTheWire = <T>(value: T): unknown => JSON.parse(JSON.stringify(structuredClone(value)));

const cli = join(import.meta.dir, "../../clients/cli/main.ts");

const startSearch = (home: string): TaskProcess<SessionSearchTask> =>
    startStdioTaskProcess(process.execPath, [cli, "session-search"], { env: { ...process.env, VERA_HOME: home } });

test("@core the desktop runs a search through the CLI over the task wire", async () => {
    await withStoredSession(async (home) => {
        const runner = new TaskRunner(() => startSearch(home), parseSessionSearchTaskReply);
        const task = overTheWire(sessionSearchTask({ query: "crow", agentId: "s1" })) as SessionSearchTask;
        expect(await runner.run(task)).toMatchObject({
            ok: true,
            truncated: false,
            matches: [{ agentId: "s1", workspace: home, hits: [{ kind: "user_message", snippet: "find the pirate crow" }] }],
        });
    });
});

test("@core this conversation finds a session whose file is outside the session directory", async () => {
    await withStoredSession(async (home) => {
        const path = join(home, "elsewhere.jsonl");
        const store = await SessionStore.create(path, { sessionId: "s2", cwd: home });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "the outside crow" }] });
        const runner = new TaskRunner(() => startSearch(home), parseSessionSearchTaskReply);
        const task = sessionSearchTask(searchArgument({ query: "crow", agentId: "s2", sessionPath: path })!);
        expect(await runner.run(task)).toMatchObject({ ok: true, matches: [{ agentId: "s2" }] });
    });
});

test("@core a search process exits when its stdin ends before a query", async () => {
    const child = Bun.spawn([process.execPath, cli, "session-search"], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    child.stdin.end();
    expect(await child.exited).toBe(1);
    expect(await new Response(child.stdout).text()).toBe("");
});

test("@core a cancelled search process exits without an answer", async () => {
    await withStoredSession(async (home) => {
        const runner = new TaskRunner(() => startSearch(home), parseSessionSearchTaskReply);
        const cancel = new AbortController();
        cancel.abort();
        await expect(runner.run({ query: "crow" }, { signal: cancel.signal })).rejects.toThrow("stopped without answering");
    });
});

test("malformed search replies are refused", () => {
    const stored = { session_id: "s1", title: "t", workspace: "/p", updated_at: "2026-01-01T00:00:00.000Z", hits: [] };
    const answer = (results: unknown) => ({ truncated: false, results });
    expect(parseSessionSearchTaskReply(answer(Array.from({ length: 20 }, () => stored)))?.ok).toBe(true);
    expect(parseSessionSearchTaskReply(answer(Array.from({ length: 21 }, () => stored)))).toBeUndefined();
    expect(parseSessionSearchTaskReply(answer([{ ...stored, updated_at: "never" }]))).toBeUndefined();
    expect(parseSessionSearchTaskReply(answer([{ ...stored, hits: [{ kind: "system_prompt", snippet: "x", entry_id: null }] }]))).toBeUndefined();
    expect(parseSessionSearchTaskReply(answer([{ ...stored, hits: [{ kind: "user_message", snippet: "x" }] }]))).toBeUndefined();
    expect(parseSessionSearchTaskReply({ truncated: false })).toBeUndefined();
});

test("@core a newer search cancels the running one and a waiting one never starts", async () => {
    const started: { query: string; signal: AbortSignal; answer: (result: SessionSearchResult) => void }[] = [];
    const searches = new SessionSearches((task, signal) => new Promise((answer) => {
        started.push({ query: task.query, signal, answer });
    }));
    const found: SessionSearchResult = { ok: true, matches: [], truncated: false };
    const stopped: SessionSearchResult = { ok: false, reason: "The search did not finish." };

    const first = searches.search({ query: "c" });
    await Bun.sleep(0);
    const second = searches.search({ query: "cr" });
    const third = searches.search({ query: "crow" });
    expect(started.map((search) => search.query)).toEqual(["c"]);
    expect(started[0]?.signal.aborted).toBe(true);
    started[0]?.answer(found);
    expect(await first).toEqual(found);
    expect(await second).toEqual(stopped);
    await Bun.sleep(0);
    expect(started.map((search) => search.query)).toEqual(["c", "crow"]);
    started[1]?.answer(found);
    expect(await third).toEqual(found);
});

test("@core a failed search task gives the window a reason", async () => {
    const searches = new SessionSearches(() => Promise.reject(new Error("the task stopped")));
    expect(await searches.search({ query: "crow" })).toEqual({ ok: false, reason: "The search did not finish." });
});
