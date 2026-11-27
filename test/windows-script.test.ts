import { describe, expect, test } from "bun:test";
import { windowsScriptArgv, windowsScriptEnvironment } from "../src/windows-script.ts";

const env = { ProgramFiles: "C:\\Program Files", Path: "C:\\Tools", PATHEXT: ".EXE;.CMD", ComSpec: "C:\\Windows\\cmd.exe" };
const bash = "C:\\Program Files\\Git\\bin\\bash.exe";
const python = "C:\\Tools\\python.EXE";
const options = { platform: "win32" as const, env, exists: (path: string) => [bash, python].includes(path), firstLine: () => "" };

describe("Windows script launcher", () => {
    test("launches executables and command files", () => {
        expect(windowsScriptArgv("C:\\x.exe", ["a"], options)).toEqual(["C:\\x.exe", "a"]);
        expect(windowsScriptArgv("C:\\x.bat", ["a b", "x&y"], options)).toEqual([
            env.ComSpec, "/d", "/s", "/c", '""C:\\x.bat" "a b" "x&y""',
        ]);
        expect(() => windowsScriptArgv("x.cmd", ["%PATH%"], options)).toThrow("safely quote");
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
