import { expect, test } from "bun:test";
import { listWindowsPipes } from "./windows-reset-pipes.ts";

test("@core Windows pipe listing reads names and rejects oversized results", async () => {
    const paths: string[] = [];
    const names = [];
    for await (const name of listWindowsPipes(async (path) => {
        paths.push(path);
        return ["first", "second"];
    })) names.push(name);
    expect(paths).toEqual(["\\\\.\\pipe\\"]);
    expect(names).toEqual(["first", "second"]);

    const oversized = listWindowsPipes(async () => Array(100_001).fill("unrelated"));
    await expect(oversized[Symbol.asyncIterator]().next()).rejects.toThrow("pipe listing exceeded its limit");
});

test("@core Windows pipe listing works with the system pipe directory", async () => {
    if (process.platform !== "win32") return;
    const names: string[] = [];
    for await (const name of listWindowsPipes()) names.push(name);
    expect(names.length).toBeGreaterThan(0);
});
