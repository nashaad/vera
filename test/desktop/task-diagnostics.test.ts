import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { createTaskDiagnosticStore, TASK_LOG_ID } from "../../clients/desktop/src/tasks/diagnostic-store.ts";
import { isFolderName } from "../../clients/desktop/src/extension-files.ts";
import { logTaskDiagnostics, MAX_TASK_STDERR_BYTES } from "../../clients/desktop/src/tasks/diagnostics.ts";
import { TaskRunner, type TaskProcess } from "../../clients/desktop/src/tasks/runner.ts";

test("@core worker diagnostics include service, bounded stderr and exit code", () => {
    const stderr = new PassThrough();
    const lines: string[] = [];
    const diagnostics = logTaskDiagnostics(stderr, "Vera Crow", (line) => lines.push(line));
    stderr.write(Buffer.from("crow "));
    stderr.write(Buffer.alloc(MAX_TASK_STDERR_BYTES, 97));
    stderr.write(Buffer.alloc(MAX_TASK_STDERR_BYTES, 98));
    stderr.end();
    diagnostics.exit(1);
    expect(lines[0]).toBe("[Vera Crow] stderr: crow ");
    expect(lines[1]).toBe(`[Vera Crow] stderr: ${"a".repeat(MAX_TASK_STDERR_BYTES - 5)}`);
    expect(lines.filter((line) => line.includes("truncated"))).toHaveLength(1);
    expect(lines.at(-1)).toBe("[Vera Crow] exited with code 1");
});

test("@core worker diagnostics keep the task failure unchanged", async () => {
    const stderr = new PassThrough();
    const home = mkdtempSync(join(tmpdir(), "vera-task-log-"));
    const store = createTaskDiagnosticStore(home);
    const diagnostics = logTaskDiagnostics(stderr, "Vera Crow", (line) => store.append(TASK_LOG_ID, "error", line));
    let onExit: (() => void) | undefined;
    const child: TaskProcess<null> = {
        post: () => {},
        onMessage: () => {},
        onExit: (listener) => { onExit = listener; },
        kill: () => diagnostics.stopped(),
    };
    const runner = new TaskRunner(() => child, () => undefined);
    const pending = runner.run(null);
    await Promise.resolve();
    stderr.end("missing crow\n");
    diagnostics.exit(1);
    onExit?.();
    try {
        await expect(pending).rejects.toThrow("The task stopped without answering.");
        await store.close();
        const text = readFileSync(join(home, "machine", "desktop", "logs", "tasks", "tasks.log"), "utf8");
        expect(text).toContain("[Vera Crow] stderr: missing crow");
        expect(text).toContain("[Vera Crow] exited with code 1");
    } finally {
        await store.close();
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core task diagnostics use a bounded disposable store and rotate", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-task-log-"));
    const store = createTaskDiagnosticStore(home);
    const append = (line: string) => store.append(TASK_LOG_ID, "error", line);
    const path = join(home, "machine", "desktop", "logs", "tasks", "tasks.log");
    try {
        const stderr = new PassThrough();
        const diagnostics = logTaskDiagnostics(stderr, "Vera Crow", append);
        stderr.end("missing crow\n");
        diagnostics.exit(1);
        await store.flush();
        const text = readFileSync(path, "utf8");
        expect(text).toContain("[Vera Crow] stderr: missing crow");
        expect(text).toContain("[Vera Crow] exited with code 1");
        expect(isFolderName(TASK_LOG_ID)).toBe(true);
        expect(path).not.toBe(join(home, "machine", "desktop", "logs", `${TASK_LOG_ID}.log`));
        writeFileSync(path, Buffer.alloc(1024 * 1024, 97));
        append("[Vera Crow] exited with code 2");
        await store.flush();
        expect(statSync(`${path}.1`).size).toBe(1024 * 1024);
        expect(readFileSync(path, "utf8")).toContain("exited with code 2");
        for (let i = 0; i < 500; i++) append("x".repeat(8192));
        await store.close();
        expect(statSync(path).size).toBeLessThanOrEqual(1024 * 1024);
    } finally {
        await store.close();
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core worker exiting on its own with code zero persists only the exit line", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-task-log-"));
    const store = createTaskDiagnosticStore(home);
    try {
        const diagnostics = logTaskDiagnostics(null, "Vera Crow", (line) => store.append(TASK_LOG_ID, "error", line));
        diagnostics.exit(0);
        await store.close();
        const path = join(home, "machine", "desktop", "logs", "tasks", "tasks.log");
        const lines = readFileSync(path, "utf8").trimEnd().split("\n");
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/^\S+ error \[Vera Crow\] exited with code 0$/);
    } finally {
        await store.close();
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core a stopped worker logs stderr but not its exit", () => {
    const stderr = new PassThrough();
    const lines: string[] = [];
    const diagnostics = logTaskDiagnostics(stderr, "Vera Crow", (line) => lines.push(line));
    stderr.write("before stop");
    diagnostics.stopped();
    stderr.end("after stop");
    diagnostics.exit(0);
    diagnostics.exit(1);
    expect(lines).toEqual([
        "[Vera Crow] stderr: before stop",
        "[Vera Crow] stderr: after stop",
    ]);
});

test("@core an answered task is stopped without an exit diagnostic", async () => {
    const stderr = new PassThrough();
    const lines: string[] = [];
    const diagnostics = logTaskDiagnostics(stderr, "Vera Crow", (line) => lines.push(line));
    let messageListener: ((message: unknown) => void) | undefined;
    let exitListener: (() => void) | undefined;
    const process: TaskProcess<string> = {
        post: () => {},
        onMessage: (listener) => { messageListener = listener; },
        onExit: (listener) => { exitListener = listener; },
        kill: () => diagnostics.stopped(),
    };
    const runner = new TaskRunner(() => process, (reply) => typeof reply === "string" ? reply : undefined);
    const result = runner.run("crow");
    await Promise.resolve();
    stderr.write("crow warning");
    messageListener?.({ type: "result", reply: "treasure" });
    diagnostics.exit(0);
    exitListener?.();
    expect(await result).toBe("treasure");
    expect(lines).toEqual(["[Vera Crow] stderr: crow warning"]);
});

test("@core closing task diagnostics flushes queued lines and drops later lines", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-task-log-"));
    const store = createTaskDiagnosticStore(home);
    const path = join(home, "machine", "desktop", "logs", "tasks", "tasks.log");
    try {
        store.append(TASK_LOG_ID, "error", "before close");
        await store.close();
        store.append(TASK_LOG_ID, "error", "after close");
        await store.flush();
        const text = readFileSync(path, "utf8");
        expect(text).toContain("before close");
        expect(text).not.toContain("after close");
    } finally {
        await store.close();
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core task diagnostics fail open when the log directory is unavailable", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-task-log-"));
    const store = createTaskDiagnosticStore(home);
    try {
        mkdirSync(join(home, "machine"));
        writeFileSync(join(home, "machine", "desktop"), "blocked");
        const diagnostics = logTaskDiagnostics(null, "Vera Crow", (line) => store.append(TASK_LOG_ID, "error", line));
        expect(() => diagnostics.exit(1)).not.toThrow();
        await expect(store.close()).resolves.toBeUndefined();
    } finally {
        await store.close();
        rmSync(home, { recursive: true, force: true });
    }
});
