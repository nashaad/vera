import { describe, expect, test } from "bun:test";
import {
    parseWindowsProcessTable,
    readWindowsProcessTable,
    WINDOWS_PROCESS_TABLE_ARGV,
    windowsFiletimeToEpochMs,
} from "../src/windows-process-table.ts";

describe("Windows process table", () => {
    test("@core preserves creation filetimes exactly", () => {
        expect(parseWindowsProcessTable("0 0 133500000000000001\r\n42 0 133500000000000002\r\n"))
            .toEqual([
                { pid: 0, parentPid: 0, createdAt: "133500000000000001" },
                { pid: 42, parentPid: 0, createdAt: "133500000000000002" },
            ]);
    });

    test("@core parses encoded command lines and missing values", () => {
        const commandLine = 'crow "\u2603"\tline\nnext';
        const encoded = Buffer.from(commandLine, "utf8").toString("base64");
        expect(parseWindowsProcessTable(`42 1 123 ${encoded}\r\n43 1 124\r\n`)).toEqual([
            { pid: 42, parentPid: 1, createdAt: "123", commandLine },
            { pid: 43, parentPid: 1, createdAt: "124" },
        ]);
        for (const invalid of ["YQ", "Y===", "/w==", "YQ== extra"]) {
            expect(parseWindowsProcessTable(`42 1 123 ${invalid}`)).toBeUndefined();
        }
    });

    test("@core converts FILETIME without losing precision", () => {
        expect(windowsFiletimeToEpochMs("116444736000000000")).toBe(0);
        expect(windowsFiletimeToEpochMs("116444736000019999")).toBe(1);
        expect(windowsFiletimeToEpochMs("116444735999999999")).toBe(-1);
        expect(windowsFiletimeToEpochMs("0")).toBe(-11644473600000);
        for (const value of ["", "-1", "+1", " 1", "1.0", "9223372036854775808", "12345678901234567890"]) {
            expect(windowsFiletimeToEpochMs(value)).toBeUndefined();
        }
    });

    test("@core rejects malformed, duplicate, and oversized snapshots", () => {
        for (const output of [
            "", "  ", "42 1 missing", "42 1 12\ninvalid", "42 1 12\n42 2 13",
            "4294967296 1 12", "42 4294967296 12", "42 1 12345678901234567890",
            "x".repeat(8 * 1024 * 1024 + 1),
        ]) {
            expect(parseWindowsProcessTable(output)).toBeUndefined();
        }
    });

    test("@core runs one PowerShell query on Windows", () => {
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

    test("@core fails closed without invoking the runner on other platforms", () => {
        expect(readWindowsProcessTable("linux", () => { throw new Error("unexpected"); })).toBeUndefined();
        expect(readWindowsProcessTable("win32", () => { throw new Error("failed"); })).toBeUndefined();
        expect(readWindowsProcessTable("win32", () => "not a process table")).toBeUndefined();
    });
});
