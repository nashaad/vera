import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { runCli } from "../clients/cli/main.ts";
import type { ListedAgentsPage } from "../src/host/agent-list-client.ts";
import type { RegisteredAgentSummary } from "../src/host/agent-registry.ts";
import { emptyUsage, type AssistantMessage } from "../src/model/types.ts";
import { defaultSessionPath, SessionStore } from "../src/store/session-store.ts";

interface Fixture {
    readonly id: string;
    readonly path: string;
    readonly root: string;
    readonly store: SessionStore;
}

interface CapturedCli {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
}

async function withSession(run: (fixture: Fixture) => Promise<void>): Promise<void> {
    const root = await mkdtemp(join(tmpdir(), "vera-last-reply-"));
    const id = randomUUID();
    const path = join(root, "session.jsonl");
    try {
        const store = await SessionStore.create(path, { sessionId: id, cwd: root });
        await run({ id, path, root, store });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
}

function agent(id: string, path: string, name: string, workspace: string): RegisteredAgentSummary {
    return { id, name, session_path: path, workspace, kind: "interactive", status: "idle", live: false };
}

function assistant(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "thinking", text: "private" }, { type: "text", text }],
        source: { provider: "test", api: "test", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

async function captureCli(
    args: readonly string[],
    listAgentPage: () => Promise<ListedAgentsPage> = async () => ({ agents: [] }),
): Promise<CapturedCli> {
    let output = "";
    let error = "";
    const code = await runCli(args, {
        dispatchToHostRelease: async () => undefined,
        listAgentPage,
        stdout: { write(text: string) { output += text; return true; } },
        stderr: { write(text: string) { error += text; return true; } },
    });
    return { code, stdout: output, stderr: error };
}

test("@core last reply resolves a displayed name through the ls listing", async () => {
    await withSession(async ({ id, path, root, store }) => {
        const reply = Array.from({ length: 100 }, (_, index) => `CROW-${index + 1}`).join("\n");
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "start" }] });
        await store.appendMessage(assistant(reply));
        const before = await readFile(path);
        let calls = 0;
        const listing = async (): Promise<ListedAgentsPage> => {
            calls += 1;
            return { agents: [agent(id, path, "quiet-reef:7e3d", root)] };
        };
        const ls = await captureCli(["ls", "--all"], listing);
        expect(ls.stdout).toContain("quiet-reef:7e3d");
        const result = await captureCli(["export", "quiet-reef:7e3d", "--last-reply"], listing);
        expect(result).toEqual({ code: 0, stdout: reply, stderr: "" });
        expect(calls).toBe(2);
        expect(await readFile(path)).toEqual(before);
    });
});

test("last reply resolves a session title through the ls listing", async () => {
    await withSession(async ({ id, path, root, store }) => {
        await store.appendMessage(assistant("titled reply"));
        const titled = { ...agent(id, path, "quiet-reef:7e3d", root), title: "Release notes" };
        const result = await captureCli(["export", "Release notes", "--last-reply"], async () => ({
            agents: [titled],
        }));
        expect(result).toEqual({ code: 0, stdout: "titled reply", stderr: "" });
    });
});

test("last reply resolves a registered UUID to its listed path", async () => {
    await withSession(async ({ id, path, root, store }) => {
        await store.appendMessage(assistant("registered UUID"));
        const result = await captureCli(["export", id, "--last-reply"], async () => ({
            agents: [agent(id, path, "another-name", root)],
        }));
        expect(result).toEqual({ code: 0, stdout: "registered UUID", stderr: "" });
    });
});

test("last reply resolves a saved UUID with no running host", async () => {
    const id = randomUUID();
    const path = defaultSessionPath(id);
    await mkdir(dirname(path), { recursive: true });
    try {
        const store = await SessionStore.create(path, { sessionId: id, cwd: tmpdir() });
        await store.appendMessage(assistant("offline UUID"));
        const result = await captureCli(["export", id, "--last-reply"]);
        expect(result).toEqual({ code: 0, stdout: "offline UUID", stderr: "" });
    } finally {
        await rm(path, { force: true });
    }
});

test("last reply resolves a saved host-minted id with no running host", async () => {
    const id = `sable-delta-${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const path = defaultSessionPath(id);
    await mkdir(dirname(path), { recursive: true });
    try {
        const store = await SessionStore.create(path, { sessionId: id, cwd: tmpdir() });
        await store.appendMessage(assistant("offline minted"));
        const result = await captureCli(["export", id, "--last-reply"]);
        expect(result).toEqual({ code: 0, stdout: "offline minted", stderr: "" });
    } finally {
        await rm(path, { force: true });
    }
});

test("@core last reply by path writes exact stdout in a real CLI process", async () => {
    await withSession(async ({ path, root, store }) => {
        const reply = "First line\nLast line without a newline";
        await store.appendMessage(assistant(reply));
        const home = join(root, "home");
        await mkdir(home);
        const child = Bun.spawn([process.execPath, "clients/cli/main.ts", "export", path, "--last-reply"], {
            cwd: process.cwd(),
            env: { ...process.env, HOME: home, VERA_HOME: home, VERA_DEV_INSTANCE: "last-reply-test test-build" },
            stdout: "pipe",
            stderr: "pipe",
        });
        const [output, error, code] = await Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
        ]);
        expect({ code, output, error }).toEqual({ code: 0, output: reply, error: "" });
        const direct = await captureCli(["export", path, "--last-reply"], async () => {
            throw new Error("a path must not need a session listing");
        });
        expect(direct).toEqual({ code: 0, stdout: reply, stderr: "" });
    });
});

test("last reply reports ambiguous names across workspaces", async () => {
    await withSession(async ({ id, path, root, store }) => {
        await store.appendMessage(assistant("not selected"));
        const other = randomUUID();
        const result = await captureCli(["export", "shared", "--last-reply"], async () => ({
            agents: [agent(id, path, "shared", root), agent(other, path, "shared", "/another")],
        }));
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("Ambiguous session name shared");
        expect(result.stderr).toContain(id);
        expect(result.stderr).toContain(other);
    });
});

test("last reply reports sessions without visible assistant text", async () => {
    await withSession(async ({ path, store }) => {
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "hello" }] });
        await store.appendMessage({ ...assistant("hidden"), internal: true });
        await store.appendMessage({ ...assistant(""), content: [{ type: "thinking", text: "private" }] });
        const result = await captureCli(["export", path, "--last-reply"]);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("No saved assistant reply in session:");
    });
});

test("last reply reports no reply for an unused live session without a file", async () => {
    await withSession(async ({ id, root }) => {
        const missingPath = join(root, "not-published.jsonl");
        const listing = async (): Promise<ListedAgentsPage> => ({
            agents: [{
                ...agent(id, missingPath, "new-session", root),
                live: true,
                has_user_content: false,
            }],
        });
        for (const selector of ["new-session", id]) {
            const result = await captureCli(["export", selector, "--last-reply"], listing);
            expect(result.code).toBe(1);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain("No saved assistant reply in session:");
        }
    });
});

test("last reply reports a missing name, UUID, or path", async () => {
    await withSession(async ({ root }) => {
        for (const selector of ["missing-session", randomUUID(), join(root, "missing.jsonl")]) {
            const result = await captureCli(["export", selector, "--last-reply"]);
            expect(result.code).toBe(1);
            expect(result.stdout).toBe("");
            expect(result.stderr).toContain(`Session not found: ${selector}`);
        }
    });
});

test("last reply refuses names when the session listing is incomplete", async () => {
    await withSession(async ({ id, path, root, store }) => {
        await store.appendMessage(assistant("not selected"));
        const result = await captureCli(["export", "quiet-reef", "--last-reply"], async () => ({
            agents: [agent(id, path, "quiet-reef", root)],
            unavailableWorkers: ["unavailable-worker"],
        }));
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toContain("session listing is incomplete");
    });
});

test("last reply reads the active branch and skips non-text entries", async () => {
    await withSession(async ({ path, store }) => {
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "start" }] });
        await store.appendMessage(assistant("old reply"));
        const abandoned = await store.appendMessage({ role: "user", content: [{ type: "text", text: "abandon" }] });
        await store.appendMessage(assistant("abandoned reply"));
        await store.rewindBefore(abandoned.id);
        await store.appendMessage({
            ...assistant("ignored"),
            content: [{ type: "text", text: "earlier entry" }, { type: "text", text: "current reply" }],
        });
        await store.appendMessage({ role: "user", content: [{ type: "text", text: "unfinished" }] });
        await store.appendMessage({ ...assistant(""), content: [{ type: "thinking", text: "private" }] });
        await appendFile(path, '{"type":"partial"');
        const before = await readFile(path);
        const result = await captureCli(["export", path, "--last-reply"]);
        expect(result).toEqual({ code: 0, stdout: "current reply", stderr: "" });
        expect(await readFile(path)).toEqual(before);
    });
});

test("last reply rejects a combined format option", async () => {
    const result = await captureCli(["export", "name", "--last-reply", "--format", "json"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
});
