import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listTool } from "../../src/tools/list.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

async function list(runtime: ToolRuntime, path: string, glob: string, hidden = true, recursive = false): Promise<string> {
    const result = await listTool.execute({ path, glob, hidden, recursive }, runtime, new AbortController().signal);
    if (result.kind !== "output" || result.isError) throw new Error("Expected list output");
    return result.output;
}

test.skipIf(process.platform === "win32")("@core nonrecursive glob symlinks protect physical skip targets", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "crow-link-skips-")));
    const home = join(root, "ship");
    const hold = join(home, "hold");
    const outside = join(root, "island", "hold");
    await mkdir(join(hold, "inside"), { recursive: true });
    await mkdir(join(outside, "inside"), { recursive: true });
    await mkdir(join(home, "deck", "nest"), { recursive: true });
    await writeFile(join(hold, "inside", "secret.md"), "pirate crow\n");
    await writeFile(join(outside, "inside", "secret.md"), "pirate crow\n");
    await writeFile(join(home, "deck", "nest", "charts.md"), "pirate crow\n");
    for (const [name, target] of [
        ["hold-link", hold],
        ["inside-link", join(hold, "inside")],
        ["chain-link", join(home, "hold-link")],
        ["parent-link", home],
        ["deck-link", join(home, "deck")],
        [".deck-link", join(home, "deck")],
        ["outside-link", outside],
        ["island-link", join(root, "island")],
        ["loop-a", join(home, "loop-b")],
        ["loop-b", join(home, "loop-a")],
    ]) await symlink(target!, join(home, name!), "dir");
    await symlink(hold, join(home, "deck", "hold-link"), "dir");
    const runtime = new ToolRuntime(home);
    let folders: readonly string[] = [];
    runtime.readToolOptions = () => ({ searchSkipFolders: folders });
    try {
        const globs = [
            "deck-link/*", "deck-link/nest/*", ".deck-link/*", "*/nest/*", "deck-*/nest/*",
            "{deck-link,deck}/*", "**/deck-link/*", "parent-link/deck-link/*",
            "parent-link/deck-link/", "parent-link/.deck-link/", "parent-link/parent-link/",
            "parent-link/parent-link/deck-link/nest/*", "loop-a/*",
        ];
        const native = new Map<string, string>();
        for (const hidden of [false, true]) {
            for (const glob of globs) native.set(`${hidden}:${glob}`, await list(runtime, home, glob, hidden));
        }
        const outsideGlobs = ["outside-link/*", "island-link/hold/*", "outside-link/inside/*"];
        for (const glob of outsideGlobs) native.set(`true:${glob}`, await list(runtime, home, glob));
        folders = [hold];
        await chmod(hold, 0);
        for (const hidden of [false, true]) {
            for (const glob of globs) {
                const actual = await list(runtime, home, glob, hidden);
                const expected = native.get(`${hidden}:${glob}`);
                if (expected === undefined) throw new Error("Expected native scan result");
                expect({ glob, hidden, output: actual.split("\n").slice(0, -1).join("\n") }).toEqual({
                    glob, hidden, output: expected,
                });
            }
        }
        for (const glob of ["hold-link/*", "inside-link/*", "chain-link/*", "parent-link/hold/*", "deck/hold-link/", "*/hold-link/"]) {
            const result = await list(runtime, home, glob);
            expect(result).toContain("(no entries)");
            expect(result).toContain("Some folders were skipped");
            expect(result).not.toContain("secret.md");
        }
        folders = [hold, outside];
        await chmod(outside, 0);
        for (const glob of outsideGlobs) {
            const result = await list(runtime, home, glob);
            expect(result).toContain("(no entries)");
            expect(result).toContain("Some folders were skipped");
            expect(result).not.toContain("secret.md");
        }
        await chmod(outside, 0o700);
        folders = [outside];
        for (const glob of outsideGlobs) {
            const result = await list(runtime, home, glob);
            const expected = native.get(`true:${glob}`);
            if (expected === undefined) throw new Error("Expected native scan result");
            expect(result).toBe(expected);
            expect(result).not.toContain("Some folders were skipped");
        }
        expect(await list(runtime, home, "outside-link/inside/*")).toContain("secret.md");
        const safe = await list(runtime, home, "deck-link/nest/*");
        expect(safe).toContain("charts.md");
        expect(safe).not.toContain("Some folders were skipped");
        folders = [hold];
        const recursive = await list(runtime, home, "deck-link/nest/*", true, true);
        expect(recursive).not.toContain("charts.md");
    } finally {
        await chmod(hold, 0o700);
        await chmod(outside, 0o700);
        await runtime.close();
        await rm(root, { recursive: true, force: true });
    }
});

test.skipIf(process.platform === "win32")("@core nonrecursive linked parent keeps explicitly named root accessible", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "crow-link-root-")));
    const hold = join(root, "hold");
    await mkdir(join(hold, "nest"), { recursive: true });
    await writeFile(join(hold, "nest", "charts.md"), "pirate crow\n");
    await symlink(hold, join(hold, "parent-link"), "dir");
    const runtime = new ToolRuntime(hold);
    runtime.readToolOptions = () => ({ searchSkipFolders: [hold] });
    try {
        const result = await list(runtime, hold, "parent-link/nest/*");
        expect(result).toContain("charts.md");
        expect(result).not.toContain("Some folders were skipped");
        runtime.readToolOptions = () => ({ searchSkipFolders: [hold, join(hold, "nest")] });
        await chmod(join(hold, "nest"), 0);
        try {
            const nested = await list(runtime, hold, "parent-link/nest/*");
            expect(nested).not.toContain("charts.md");
            expect(nested).toContain("Some folders were skipped");
        } finally {
            await chmod(join(hold, "nest"), 0o700);
        }
    } finally {
        await runtime.close();
        await rm(root, { recursive: true, force: true });
    }
});

const SKIP_NOTICE = "Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.";

async function withFixture(run: (root: string, runtime: ToolRuntime) => Promise<void>): Promise<void> {
    const root = await realpath(await mkdtemp(join(tmpdir(), "crow-skip-links-")));
    const runtime = new ToolRuntime(root);
    runtime.readToolOptions = () => ({ searchSkipFolders: [join(root, "excluded")] });
    try {
        await mkdir(join(root, "src"));
        await mkdir(join(root, "docs"));
        await mkdir(join(root, "excluded/nested"), { recursive: true });
        await writeFile(join(root, "docs/crow.md"), "pirate crow\n");
        await writeFile(join(root, "excluded/nested/secret.md"), "pirate crow\n");
        await symlink("../docs", join(root, "src/link2"), "dir");
        await symlink("../excluded", join(root, "src/blocked"), "dir");
        await symlink("../excluded/nested", join(root, "src/blocked-nested"), "dir");
        await run(root, runtime);
    } finally {
        await runtime.close();
        await rm(root, { recursive: true, force: true });
    }
}

async function listRecursive(root: string, runtime: ToolRuntime, glob: string): Promise<string> {
    const result = await listTool.execute({ path: root, recursive: true, glob }, runtime, new AbortController().signal);
    expect(result.kind).toBe("output");
    if (result.kind !== "output") throw new Error("Expected output");
    expect(result.isError).toBe(false);
    return result.output;
}

test.skipIf(process.platform === "win32")("@core recursive list follows named folder links outside configured skips", async () => {
    await withFixture(async (root, runtime) => {
        for (const glob of ["src/link2/*", "*/link2/*"]) {
            expect(await listRecursive(root, runtime, glob)).toBe(`${join(root, "src/link2/crow.md")}\n${SKIP_NOTICE}`);
        }
    });
});

test.skipIf(process.platform === "win32")("@core recursive list does not follow links into configured skips", async () => {
    await withFixture(async (root, runtime) => {
        for (const glob of ["src/blocked/nested/*", "src/blocked-nested/*", "*/blocked-nested/*"]) {
            expect(await listRecursive(root, runtime, glob)).toBe(`(no entries)\n${SKIP_NOTICE}`);
        }
    });
});
