import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { spawn } from "node:child_process";
import { createCommandHook } from "../../src/extensions/command-hook.ts";
import { ManagedProcessRegistry } from "../../src/tools/process-runtime.ts";

test("@core background bash spawn options follow injected platform", async () => {
    for (const platform of ["win32", "darwin"] as const) {
        let call: unknown[] = [];
        const fakeSpawn = ((...args: unknown[]) => {
            call = args;
            const empty = () => new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
            return { pid: 123, stdout: empty(), stderr: empty(), exited: Promise.resolve(0) };
        }) as typeof Bun.spawn;
        const registry = new ManagedProcessRegistry({ spawnPlatform: platform, spawn: fakeSpawn, windowsBash: "C:\\Git\\bash.exe", processGroupAlive: () => false });
        const result = await registry.run("owner", { command: "echo crow", cwd: "/work", env: { PATH: "path" }, interactive: false });
        expect(result.kind).toBe("exited");
        expect(call[0]).toEqual(platform === "win32" ? ["C:\\Git\\bash.exe", "-lc", "echo crow"] : ["bash", "-lc", "echo crow"]);
        expect(call[1]).toEqual({ cwd: "/work", stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: platform !== "win32", env: platform === "win32" ? { PATH: "path", CHERE_INVOKING: "1" } : { PATH: "path" }, ...(platform === "win32" ? { windowsHide: true } : {}) });
    }
});

test("@core Windows hook resolves arguments before script quoting", async () => {
    const directory = mkdtempSync(join(tmpdir(), "crow-hook-"));
    const script = join(directory, "crow.cmd");
    const previous = process.env.ComSpec;
    process.env.ComSpec = "crow-cmd.exe";
    writeFileSync(script, "echo crow\n");
    let call: unknown[] = [];
    const fakeSpawn = ((...args: unknown[]) => {
        call = args;
        const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 123, exitCode: null, signalCode: null });
        queueMicrotask(() => { child.stdout.write('{"power":"observe"}'); child.emit("close", 0); });
        return child;
    }) as unknown as typeof spawn;
    try {
        const hook = createCommandHook({ phase: "session_end", argv: [script, "{env:CROW_ARG}"] }, {
            platform: "win32", spawn: fakeSpawn, resolveArgument: () => "golden-crow",
        });
        await (hook as (payload: never) => Promise<void>)({} as never);
        expect(call[0]).toBe("crow-cmd.exe");
        expect(call[1]).toEqual(["/d", "/s", "/c", `""${script}" "golden-crow""`]);
        expect(call[2]).toMatchObject({ windowsHide: true, windowsVerbatimArguments: true });
    } finally {
        if (previous === undefined) delete process.env.ComSpec;
        else process.env.ComSpec = previous;
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core command hook spawn options follow injected platform", async () => {
    for (const platform of ["win32", "darwin"] as const) {
        let call: unknown[] = [];
        const fakeSpawn = ((...args: unknown[]) => {
            call = args;
            const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: 123, exitCode: null, signalCode: null });
            queueMicrotask(() => { child.stdout.write('{"power":"observe"}'); child.emit("close", 0); });
            return child;
        }) as unknown as typeof spawn;
        const hook = createCommandHook({ phase: "session_end", argv: ["crow.exe", "arg"] }, { platform, spawn: fakeSpawn });
        await (hook as (payload: never) => Promise<void>)({} as never);
        expect(call[0]).toBe("crow.exe");
        expect(call[1]).toEqual(["arg"]);
        expect(call[2]).toEqual({ shell: false, detached: false, stdio: ["pipe", "pipe", "pipe"], ...(platform === "win32" ? { windowsHide: true, env: { ...process.env, CHERE_INVOKING: "1" } } : {}) });
    }
});
