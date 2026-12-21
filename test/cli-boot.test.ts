import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";

import { runBoot } from "../clients/cli/main.ts";
import { bootResidentHost, type BootDependencies, type BootInspection, type BootQuestion } from "../src/host/boot.ts";
import type { HostLockRecord } from "../src/host/lockfile.ts";
import { restoreRuntimeStash, stashRuntime } from "../src/host/runtime-stash.ts";

type Answer = "eof" | "yes" | "no" | "blank" | "unexpected";
type QuestionId = BootQuestion["id"];

const host: HostLockRecord = {
    schema_version: 3,
    pid: 52,
    started_at: "2026-11-17T00:00:00.000Z",
    socket_path: "/unused/host.sock",
    build_id: "test-build",
};

async function exerciseBoot(target: QuestionId, answer: Answer, diskHome?: string) {
    const input = new PassThrough();
    const calls: string[] = [];
    const answers: Array<{ id: QuestionId; answer: boolean }> = [];
    const messages: Array<Record<string, unknown>> = [];
    const state = { oldHostRunning: target === "restart_running_host" || target === "stop_answering_host", freshHostRunning: false, runtime: "old", stashed: false };
    const oldIdentity = { pid: 51, started_at: "2026-11-17T00:00:00.000Z" };
    const inspection: BootInspection = {
        home: "/unused/home",
        hostAnswers: state.oldHostRunning,
        lock: target === "restart_running_host" ? "live" : target === "stop_answering_host" ? "stale" : "absent",
        orphans: 0,
        unproven: 0,
        bootLoop: false,
    };
    const stashScenario = target === "stash_runtime" || target === "keep_fresh_runtime";
    let attempts = 0;
    let errors = "";
    let stashPath: string | undefined;
    const output = {
        write(text: string) {
            const message = JSON.parse(text) as Record<string, unknown>;
            messages.push(message);
            if (message.type !== "question") return;
            const id = message.id as QuestionId;
            const selected = id === target ? answer : "yes";
            if (selected === "eof") input.end();
            else if (selected === "blank") input.write("\n");
            else if (selected === "unexpected") input.write("unexpected\n");
            else input.write(`${JSON.stringify({ answer: selected === "yes" })}\n`);
        },
    };
    const exitCode = await runBoot(true, output, { write: (text) => { errors += text; } }, {}, {
        input,
        readPageServerUrl: async () => ({ unavailable: "not started" }),
        findOrStartHost: async (options) => {
            const boot = options?.boot;
            const confirm = boot?.confirm;
            if (confirm === undefined) throw new Error("Boot did not supply a question handler");
            const deps: BootDependencies = {
                full: true,
                onCheck: boot?.onCheck,
                render: boot?.render ?? (() => {}),
                inspect: async () => { calls.push("inspect"); return inspection; },
                hostAnswer: async () => state.oldHostRunning ? oldIdentity : undefined,
                recover: async () => {
                    calls.push("recover");
                    state.oldHostRunning = false;
                    return { ok: true, lines: [] };
                },
                start: async (mode) => {
                    calls.push(`start:${mode}`);
                    attempts += 1;
                    if ((target === "restart_running_host" && attempts === 1) || (stashScenario && attempts <= 2)) {
                        throw new Error("host did not start");
                    }
                    state.freshHostRunning = true;
                    if (diskHome !== undefined) {
                        const db = new Database(join(diskHome, "runtime", "inbox.db"));
                        try { db.run("INSERT INTO messages VALUES ('fresh')"); } finally { db.close(); }
                    }
                    return host;
                },
                rollback: async () => { calls.push("rollback"); return undefined; },
                clearBootFailures: () => {},
                confirm: async (question) => {
                    calls.push(`ask:${question.id}`);
                    const result = await confirm(question);
                    answers.push({ id: question.id, answer: result });
                    return result;
                },
                stash: async () => {
                    calls.push("stash");
                    state.runtime = "fresh";
                    state.stashed = true;
                    const result = diskHome === undefined
                        ? { path: "/unused/stash", notCarried: [] }
                        : stashRuntime(diskHome, { reason: "failed startup", unknown_processes: [] });
                    stashPath = result.path;
                    return result;
                },
                stopHost: async () => { calls.push("stop"); state.freshHostRunning = false; },
                restoreStash: async (path) => {
                    calls.push("restore");
                    if (diskHome !== undefined) restoreRuntimeStash(diskHome, path);
                    state.runtime = "old";
                    state.stashed = false;
                },
            };
            return bootResidentHost(deps);
        },
    });
    input.end();
    return { exitCode, errors, calls, answers, messages, state, stashPath };
}

for (const question of ["restart_running_host", "stop_answering_host", "stash_runtime", "keep_fresh_runtime"] as const) {
    for (const answer of ["eof", "yes", "no"] as const) {
        test(`@core JSON boot ${question} handles ${answer} and finishes`, async () => {
            const result = await exerciseBoot(question, answer);
            const accepted = answer === "yes" || (question === "keep_fresh_runtime" && answer === "eof");
            expect(result.answers.find((item) => item.id === question)).toEqual({ id: question, answer: accepted });
            expect(result.messages.some((message) => message.type === "question" && message.id === question)).toBe(true);
            expect(result.errors).toBe("");
            expect(result.exitCode).toBe(accepted ? 0 : 1);
            expect(result.messages.at(-1)?.type).toBe(accepted ? "ready" : "failed");

            if (question === "restart_running_host" || question === "stop_answering_host") {
                expect(result.state.oldHostRunning).toBe(!accepted);
                expect(result.state.freshHostRunning).toBe(accepted);
                expect(result.calls.includes("recover")).toBe(accepted);
                expect(result.calls).not.toContain("stash");
            } else if (question === "stash_runtime") {
                expect(result.calls.includes("stash")).toBe(accepted);
                expect(result.state.stashed).toBe(accepted);
                expect(result.state.runtime).toBe(accepted ? "fresh" : "old");
                expect(result.state.freshHostRunning).toBe(accepted);
                expect(result.calls).not.toContain("stop");
                expect(result.calls).not.toContain("restore");
            } else {
                expect(result.calls).toContain("stash");
                expect(result.calls.includes("stop")).toBe(!accepted);
                expect(result.calls.includes("restore")).toBe(!accepted);
                expect(result.state.stashed).toBe(accepted);
                expect(result.state.runtime).toBe(accepted ? "fresh" : "old");
                expect(result.state.freshHostRunning).toBe(accepted);
            }
        });
    }
}

for (const answer of ["eof", "no"] as const) {
    test(`@core ${answer} at the fresh runtime preserves the correct on-disk databases`, async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-boot-store-"));
        const runtime = join(home, "runtime");
        mkdirSync(runtime);
        const original = new Database(join(runtime, "inbox.db"));
        original.run("CREATE TABLE messages (value TEXT NOT NULL)");
        original.run("INSERT INTO messages VALUES ('original')");
        original.close();
        try {
            const result = await exerciseBoot("keep_fresh_runtime", answer, home);
            expect(result.stashPath).toBeDefined();
            const active = new Database(join(runtime, "inbox.db"), { readonly: true });
            try {
                expect(active.query("SELECT value FROM messages ORDER BY rowid").all()).toEqual(
                    answer === "eof" ? [{ value: "original" }, { value: "fresh" }] : [{ value: "original" }],
                );
            } finally {
                active.close();
            }
            if (answer === "eof") {
                expect(JSON.parse(readFileSync(join(result.stashPath!, "STASH.json"), "utf8")).reason).toBe("failed startup");
                const stashed = new Database(join(result.stashPath!, "inbox.db"), { readonly: true });
                try {
                    expect(stashed.query("SELECT value FROM messages").all()).toEqual([{ value: "original" }]);
                } finally {
                    stashed.close();
                }
            } else {
                const discarded = readdirSync(join(home, "runtime-stashes")).find((name) => name.startsWith("discarded-"));
                expect(discarded).toBeDefined();
                const fresh = new Database(join(home, "runtime-stashes", discarded!, "inbox.db"), { readonly: true });
                try {
                    expect(fresh.query("SELECT value FROM messages ORDER BY rowid").all()).toEqual([{ value: "original" }, { value: "fresh" }]);
                } finally {
                    fresh.close();
                }
            }
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
}

for (const question of ["restart_running_host", "stop_answering_host", "stash_runtime"] as const) {
    test(`@core JSON boot EOF follows the explicit no path for ${question}`, async () => {
        const ended = await exerciseBoot(question, "eof");
        const declined = await exerciseBoot(question, "no");
        expect(ended).toEqual(declined);
    });
}

for (const answer of ["blank", "unexpected"] as const) {
    test(`@core JSON boot refuses ${answer} when asked to stop an answering host`, async () => {
        const result = await exerciseBoot("stop_answering_host", answer);
        expect(result.answers).toEqual([{ id: "stop_answering_host", answer: false }]);
        expect(result.state.oldHostRunning).toBe(true);
        expect(result.calls).not.toContain("recover");
        expect(result.messages.at(-1)?.type).toBe("failed");
    });
}

for (const question of ["restart_running_host", "stop_answering_host", "stash_runtime", "keep_fresh_runtime"] as const) {
    test(`@core JSON boot child exits after EOF on ${question}`, async () => {
        const home = mkdtempSync(join(tmpdir(), "vera-cli-boot-"));
        const child = spawn(process.execPath, [join(import.meta.dir, "fixtures/boot-cli-child.ts"), question], {
            env: { ...process.env, HOME: home, VERA_HOME: home },
            stdio: ["pipe", "pipe", "pipe"],
        });
        const messages: Array<Record<string, unknown>> = [];
        let errors = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (text: string) => { errors += text; });
        const lines = createInterface({ input: child.stdout });
        lines.on("line", (text) => {
            const message = JSON.parse(text) as Record<string, unknown>;
            messages.push(message);
            if (message.type === "question") child.stdin.end();
        });
        const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", (code, signal) => resolve({ code, signal }));
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const result = await Promise.race([
                closed,
                new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("boot child did not exit")), 3000); }),
            ]);
            expect(result).toEqual({ code: question === "keep_fresh_runtime" ? 0 : 1, signal: null });
            expect(messages.map((message) => message.type)).toEqual(["question", question === "keep_fresh_runtime" ? "ready" : "failed"]);
            expect(errors).toBe("");
        } finally {
            if (timer !== undefined) clearTimeout(timer);
            if (child.exitCode === null && child.signalCode === null) {
                child.kill();
                await closed;
            }
            lines.close();
            rmSync(home, { recursive: true, force: true });
        }
    });
}
