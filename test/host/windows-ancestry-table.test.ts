import { expect, test } from "bun:test";
import { targetPidIsAncestor } from "../../src/host/process-ancestry.ts";

test("Windows ancestry walks the shared process table and fails closed", () => {
    const readWindowsTable = () => [
        { pid: 30, parentPid: 20, createdAt: "1" },
        { pid: 20, parentPid: 10, createdAt: "2" },
        { pid: 10, parentPid: 0, createdAt: "3" },
    ];
    expect(targetPidIsAncestor(10, { platform: "win32", currentPid: 30, readWindowsTable })).toBe(true);
    expect(targetPidIsAncestor(99, { platform: "win32", currentPid: 30, readWindowsTable })).toBe(false);
    expect(targetPidIsAncestor(10, { platform: "win32", readWindowsTable: () => undefined })).toBeUndefined();
    expect(targetPidIsAncestor(10, { platform: "win32", currentPid: 30, listProcesses: () => "30 10" })).toBe(true);
});
