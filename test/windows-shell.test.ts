import { describe, expect, test } from "bun:test";
import { resolveWindowsBash } from "../src/windows-shell.ts";

describe("Windows Bash resolution", () => {
    const env = {
        ProgramFiles: "C:\\Program Files",
        "ProgramFiles(x86)": "C:\\Program Files (x86)",
        LOCALAPPDATA: "C:\\Users\\Crow\\AppData\\Local",
        SystemRoot: "C:\\Windows",
        Path: "C:\\Windows\\System32;C:\\Tools",
    };
    const candidates = [
        "C:\\Program Files\\Git\\bin\\bash.exe",
        "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
        "C:\\Users\\Crow\\AppData\\Local\\Programs\\Git\\bin\\bash.exe",
        "C:\\Tools\\bash.exe",
    ];

    test("tries Git installations before PATH and skips System32", () => {
        for (let index = 0; index < candidates.length; index++) {
            const present = new Set(candidates.slice(index));
            present.add("C:\\Windows\\System32\\bash.exe");
            expect(resolveWindowsBash("win32", env, (path) => present.has(path))).toBe(candidates[index]);
        }
        expect(resolveWindowsBash("win32", env, (path) => path === "C:\\Windows\\System32\\bash.exe")).toBeUndefined();
    });

    test("leaves Unix shell selection alone", () => {
        for (const platform of ["darwin", "linux"] as const) {
            expect(resolveWindowsBash(platform, env, () => true)).toBeUndefined();
        }
    });
});
