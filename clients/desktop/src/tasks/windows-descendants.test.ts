import { expect, test } from "bun:test";
import { WINDOWS_PROCESS_TABLE_ARGV } from "../../../../src/windows-process-table.ts";
import { listWindowsProcesses, snapshotWindowsDescendants } from "./windows-descendants.ts";

test("Windows descendants require a root and follow creation order without signals", async () => {
    const root = { pid: 1, parentPid: 0, createdAt: "100" };
    const child = { pid: 2, parentPid: 1, createdAt: "101" };
    const grandchild = { pid: 3, parentPid: 2, createdAt: "101" };
    const older = { pid: 4, parentPid: 1, createdAt: "99" };
    expect(await snapshotWindowsDescendants(1, async () => [grandchild, older, child, root])).toEqual({ root, descendants: [child, grandchild] });
    expect(await snapshotWindowsDescendants(1, async () => [child])).toBeUndefined();
    expect(await snapshotWindowsDescendants(1, async () => undefined)).toBeUndefined();
    expect(await snapshotWindowsDescendants(1, async () => [{ pid: 1, parentPid: 0 }, child])).toBeUndefined();
    expect(await snapshotWindowsDescendants(1, async () => [root, { pid: 2, parentPid: 1 }, grandchild])).toEqual({ root, descendants: [] });
});

test("Windows process listing uses shared argv and parser without signals", async () => {
    let argv: readonly string[] = [];
    const result = await listWindowsProcesses(async (args) => { argv = args; return "1 0 100\n2 1 101\n"; });
    expect(argv).toEqual(WINDOWS_PROCESS_TABLE_ARGV);
    expect(result).toEqual([{ pid: 1, parentPid: 0, createdAt: "100" }, { pid: 2, parentPid: 1, createdAt: "101" }]);
    expect(await listWindowsProcesses(async () => "invalid")).toBeUndefined();
    await expect(listWindowsProcesses(async () => { throw new Error("spawn failed"); })).rejects.toThrow("spawn failed");
});
