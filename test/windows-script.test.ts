import { describe, expect, test } from "bun:test";
import { windowsScriptArgv, windowsScriptEnvironment, windowsScriptSpawnOptions } from "../src/windows-script.ts";

const env = { ProgramFiles: "C:\\Program Files", Path: "C:\\Tools", PATHEXT: ".EXE;.CMD", ComSpec: "C:\\Windows\\cmd.exe" };
const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
const python = "C:\\Tools\\python.EXE";
const options = { platform: "win32" as const, env, exists: (path: string) => [bash, python, "C:\\x.bat", "x.cmd"].includes(path), firstLine: () => "" };

describe("Windows script launcher", () => {
    test("launches executables and command files", () => {
        expect(windowsScriptArgv("C:\\x.exe", ["a"], options)).toEqual(["C:\\x.exe", "a"]);
        expect(windowsScriptArgv("C:\\x.bat", ["a b", "x&y"], options)).toEqual([
            env.ComSpec, "/d", "/s", "/c", '""C:\\x.bat" "a b" "x&y""',
        ]);
        expect(() => windowsScriptArgv("x.cmd", ["%PATH%"], options)).toThrow("safely quote");
    });

    test("reports missing command files before launching them", () => {
        for (const script of ["missing.cmd", "C:\\missing.bat"]) {
            try {
                windowsScriptArgv(script, [], { ...options, exists: () => false });
                throw new Error("expected missing file");
            } catch (error) {
                expect((error as NodeJS.ErrnoException).code).toBe("ENOENT");
                expect((error as Error).message).toContain(script);
            }
            expect(windowsScriptArgv(script, [], { platform: "darwin" })).toEqual([script]);
            expect(windowsScriptArgv(script, [], { platform: "linux" })).toEqual([script]);
        }
        expect(windowsScriptArgv("server.cmd", [], {
            ...options,
            cwd: "C:\\work",
            env: { ...env, Path: "" },
            exists: (path) => path === "C:\\work\\server.cmd",
        })[0]).toBe(env.ComSpec);
    });

    test("resolves bare PATH programs and marks command files for verbatim spawning", () => {
        const pathOptions = {
            ...options,
            env: { ...env, PATHEXT: ".exe;.cmd" },
            exists: (path: string) => ["C:\\Tools\\node.exe", "C:\\Tools\\npx.cmd"].includes(path),
        };
        const node = windowsScriptArgv("node", ["a"], pathOptions);
        expect(node).toEqual(["C:\\Tools\\node.exe", "a"]);
        expect(windowsScriptSpawnOptions(node, "win32")).toEqual({});
        const npx = windowsScriptArgv("npx", ["a b"], pathOptions);
        expect(npx).toEqual([env.ComSpec, "/d", "/s", "/c", '""C:\\Tools\\npx.cmd" "a b""']);
        expect(windowsScriptSpawnOptions(npx, "win32")).toEqual({ windowsVerbatimArguments: true });
        expect(windowsScriptSpawnOptions(npx, "linux")).toEqual({});
        expect(windowsScriptSpawnOptions([env.ComSpec, "/d", "/s", "/c", "echo x"], "win32")).toEqual({});
    });

    test("resolves shebang interpreters and extensions", () => {
        expect(windowsScriptArgv("a", ["z"], { ...options, firstLine: () => "#!/usr/bin/env python -u" })).toEqual([python, "-u", "a", "z"]);
        expect(windowsScriptArgv("a", [], { ...options, firstLine: () => "#!/bin/sh -e" })).toEqual([bash, "-e", "a"]);
        expect(windowsScriptArgv("a.sh", [], options)).toEqual([bash, "a.sh"]);
        expect(windowsScriptArgv("a.ts", [], { ...options, execPath: "bun" })).toEqual(["bun", "a.ts"]);
        expect(windowsScriptArgv("a.py", [], options)).toEqual([python, "a.py"]);
        expect(() => windowsScriptArgv("a.unknown", [], options)).toThrow("a.unknown");
        expect(() => windowsScriptArgv("a.sh", [], { ...options, exists: () => false })).toThrow("Git for Windows");
    });

    test("preserves Unix argv and filters Windows environment case-insensitively", () => {
        expect(windowsScriptArgv("a.sh", ["b"], { platform: "linux" })).toEqual(["a.sh", "b"]);
        expect(windowsScriptArgv("a.sh", ["b"], { platform: "darwin" })).toEqual(["a.sh", "b"]);
        expect(windowsScriptEnvironment({ Path: "p", UserProfile: "u", SECRET: "x" }, "win32")).toEqual({ Path: "p", UserProfile: "u" });
        expect(windowsScriptEnvironment({ Path: "p" }, "linux")).toEqual({});
    });
});
