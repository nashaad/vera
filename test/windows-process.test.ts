import { describe, expect, test } from "bun:test";
import { stopWindowsProcess, stopWindowsProcessAsync, stopWindowsProcessTree, windowsProcessAlive } from "../src/windows-process.ts";

describe("Windows process helpers", () => {
    test("@core async per-PID taskkill uses injected argv and reports failures", async () => {
        let command: string[] = [];
        expect(await stopWindowsProcessAsync(123, "win32", async (argv) => { command = argv; return 0; })).toBeUndefined();
        expect(command).toEqual(["taskkill", "/pid", "123", "/f"]);
        expect(await stopWindowsProcessAsync(123, "win32", async () => 1)).toBe("taskkill exited with code 1");
        expect(await stopWindowsProcessAsync(123, "win32", async () => { throw new Error("not found"); })).toBe("Could not run taskkill: not found");
        await expect(stopWindowsProcessAsync(123, "darwin", async () => 0)).rejects.toThrow();
        expect(stopWindowsProcess(123, "win32", (argv) => { expect(argv).toEqual(command); return 0; })).toBeUndefined();
    });

    test("uses taskkill for a child tree", () => {
        let command: string[] = [];
        expect(stopWindowsProcessTree(123, "win32", (argv) => { command = argv; return 0; })).toBeUndefined();
        expect(command).toEqual(["taskkill", "/pid", "123", "/t", "/f"]);
        expect(stopWindowsProcessTree(123, "win32", () => 1)).toBe("taskkill exited with code 1");
        expect(stopWindowsProcessTree(123, "win32", () => { throw new Error("not found"); })).toBe("Could not run taskkill: not found");
    });

    test("does not use Windows helpers on Unix", () => {
        for (const platform of ["darwin", "linux"] as const) {
            expect(() => stopWindowsProcessTree(123, platform, () => 0)).toThrow();
            expect(() => windowsProcessAlive(123, platform, () => true)).toThrow();
        }
    });

    test("checks a positive PID without sending a signal", () => {
        let checked: number | undefined;
        expect(windowsProcessAlive(123, "win32", (pid, signal) => {
            checked = pid;
            expect(signal).toBe(0);
            return true;
        })).toBe(true);
        expect(checked).toBe(123);
        expect(windowsProcessAlive(123, "win32", () => { throw Object.assign(new Error(), { code: "ESRCH" }); })).toBe(false);
        expect(windowsProcessAlive(123, "win32", () => { throw Object.assign(new Error(), { code: "EPERM" }); })).toBe(true);
    });
});
