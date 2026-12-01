import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plannedSearchSkipPaths, ripgrepExclusion, waitForSearchSkips } from "../../src/tools/search-folders.ts";

test.skipIf(process.platform === "win32")("@core firmlink exclusion plans ancestor roots without scanning them", () => {
    const home = mkdtempSync(join(tmpdir(), "crow-firmlink-"));
    const folder = join(home, "pirate nest [crow]");
    mkdirSync(folder);
    try {
        const dataFolder = `/System/Volumes/Data${folder}`;
        for (const root of ["/", "/System", "/System/Volumes", "/System/Volumes/Data", `/System/Volumes/Data/${folder.split("/")[1]}`]) {
            const paths = plannedSearchSkipPaths(root, [folder], "darwin");
            expect(paths).toContain(dataFolder);
            expect(ripgrepExclusion(root, dataFolder)).toContain("pirate nest \\[crow\\]");
        }
        expect(plannedSearchSkipPaths("/", [dataFolder], "darwin")).toContain(folder);
        for (const root of [folder, join(folder, "crow"), dataFolder, join(dataFolder, "crow")]) {
            expect(plannedSearchSkipPaths(root, [folder], "darwin")).toEqual([]);
            expect(plannedSearchSkipPaths(root, [dataFolder], "darwin")).toEqual([]);
        }
        expect(plannedSearchSkipPaths("/", [folder], "linux")).toEqual([folder]);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test.skipIf(process.platform !== "darwin")("@core firmlink paths reach actual search planning", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "crow-firmlink-")));
    const folder = join(home, "pirate hold");
    mkdirSync(folder);
    try {
        const dataFolder = `/System/Volumes/Data${folder}`;
        for (const root of ["/", "/System", "/System/Volumes/Data"]) {
            const result = await waitForSearchSkips(root, [folder], new AbortController().signal);
            expect(result.kind).toBe("resolved");
            if (result.kind !== "resolved") throw new Error("Expected skip paths");
            expect(result.skips.paths).toContain(dataFolder);
            if (root === "/") expect(result.skips.paths).toContain(folder);
        }
        for (const root of [folder, dataFolder]) {
            const result = await waitForSearchSkips(root, [folder], new AbortController().signal);
            expect(result).toEqual({ kind: "resolved", skips: { paths: [] } });
        }
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
