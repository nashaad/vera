import { expect, test } from "bun:test";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decideToolPermission, extractPermissionActions } from "../../src/engine/permissions.ts";
import { initBashParser } from "../../src/tools/bash-parser.ts";
import { resolveFileToolPermissionContext } from "../../src/tools/files.ts";
import {
    commandNamesNetworkShare,
    misleadsWindows,
} from "../../src/tools/windows-paths.ts";

test("Windows file paths that open something else are recognized", () => {
    for (const path of [
        "//raven/hold/map.txt",
        "\\\\raven\\hold\\map.txt",
        "\\\\?\\UNC\\raven\\hold\\map.txt",
        ".env::$DATA",
        "ship/.env.",
        "ship/.git /config",
        "GIT~1/hooks/pre-commit",
        "ship\\ENV~1",
    ]) {
        expect([path, misleadsWindows(path, "C:/ship", "win32")]).toEqual([path, true]);
        expect(misleadsWindows(path, "C:/ship", "linux")).toBe(false);
    }
});

test("ordinary Windows file paths are left alone", () => {
    for (const path of [
        "C:/ship/src/crow.ts",
        "C:\\Users\\CROWSN~1\\map.txt",
        "../map.txt",
        "./src/.",
        ".env",
        ".gitignore",
    ]) {
        expect([path, misleadsWindows(path, "C:/ship", "win32")]).toEqual([path, false]);
    }
    expect(misleadsWindows("//raven/hold/ship/map.txt", "//raven/hold/ship", "win32")).toBe(false);
});

test("a network share in a Windows command is recognized through quotes", () => {
    for (const command of [
        "cat //raven/hold/map.txt",
        "cat '\\\\raven\\hold\\map.txt'",
        "cat \"//raven\"/hold/map.txt",
        "wc -l <//raven/hold/map.txt",
        "map=//raven/hold/map.txt; cat $map",
        "git -C //raven/hold status",
    ]) {
        expect([command, commandNamesNetworkShare(command, "win32")]).toEqual([command, true]);
        expect(commandNamesNetworkShare(command, "darwin")).toBe(false);
    }
    for (const command of ["curl https://raven.example/hold/map", "cat src//map/hold.txt", "cmd //c dir"]) {
        expect([command, commandNamesNetworkShare(command, "win32")]).toEqual([command, false]);
    }
});

test("Windows calls that name a share have no known action", async () => {
    await initBashParser();
    const request = { workspace: "/ship", homeDirectory: "/home/crow", platform: "win32" } as const;
    expect(extractPermissionActions({
        ...request,
        toolCall: { id: "1", name: "read", input: { path: "//raven/hold/map.txt" } },
    })).toEqual([{ tool: "read", verb: "unknown" }]);
    expect(extractPermissionActions({
        ...request,
        toolCall: { id: "1", name: "bash", input: { command: "cat //raven/hold/map.txt" } },
    })).toEqual([{ tool: "bash", verb: "unknown" }]);
});

test("grep on a link is judged by the secret file it opens", async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), "vera-grep-link-")));
    try {
        await writeFile(join(workspace, "id_rsa"), "treasure\n");
        await symlink(join(workspace, "id_rsa"), join(workspace, "map.txt"));
        const context = await resolveFileToolPermissionContext(workspace, {
            id: "1",
            name: "grep",
            input: { pattern: "t", path: "map.txt" },
        });
        expect(decideToolPermission("ask", context.toolCall, context.workspace).behavior).toBe("deny");
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});
