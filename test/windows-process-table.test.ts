import { describe, expect, test } from "bun:test";
import {
    parseWindowsProcessTable,
    readWindowsProcessTable,
    WINDOWS_PROCESS_TABLE_ARGV,
} from "../src/windows-process-table.ts";

describe("Windows process table", () => {
    test("preserves creation filetimes exactly", () => {
        expect(parseWindowsProcessTable("0 0 133500000000000001\r\n42 0 133500000000000002\r\n"))
            .toEqual([
                { pid: 0, parentPid: 0, createdAt: "133500000000000001" },
                { pid: 42, parentPid: 0, createdAt: "133500000000000002" },
            ]);
    });

    test("rejects malformed, duplicate, and oversized snapshots", () => {
        for (const output of [
            "", "  ", "42 1 missing", "42 1 12\ninvalid", "42 1 12\n42 2 13",
            "4294967296 1 12", "42 4294967296 12", "42 1 12345678901234567890",
            "x".repeat(8 * 1024 * 1024 + 1),
        ]) {
            expect(parseWindowsProcessTable(output)).toBeUndefined();
        }
    });

    test("runs one PowerShell query on Windows", () => {
        let calls = 0;
        const result = readWindowsProcessTable("win32", (argv) => {
            calls++;
            expect(argv).toEqual(WINDOWS_PROCESS_TABLE_ARGV);
            expect(argv.slice(0, 4)).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"]);
            expect(argv[4]).toContain("Get-CimInstance Win32_Process | Where-Object { $null -ne $_.CreationDate } | ForEach-Object");
            return "42 1 133500000000000001\n";
        });
        expect(calls).toBe(1);
        expect(result).toEqual([{ pid: 42, parentPid: 1, createdAt: "133500000000000001" }]);
    });

    test("fails closed without invoking the runner on other platforms", () => {
        expect(readWindowsProcessTable("linux", () => { throw new Error("unexpected"); })).toBeUndefined();
        expect(readWindowsProcessTable("win32", () => { throw new Error("failed"); })).toBeUndefined();
        expect(readWindowsProcessTable("win32", () => "not a process table")).toBeUndefined();
    });
});
