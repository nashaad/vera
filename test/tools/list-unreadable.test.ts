import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { listTool } from "../../src/tools/list.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";

const NOTICE = "Some folders could not be read and were skipped.";
const SKIP_NOTICE = "Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.";
const noUnixPermissions = process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0);

interface Fixture {
    root: string;
    locked: string[];
    skip: string;
    runtime: ToolRuntime;
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
    const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "crow-unreadable-")));
    const locked = [join(root, "locked-a"), join(root, "locked-b")];
    const skip = join(root, "excluded");
    const runtime = new ToolRuntime(root);
    runtime.readToolOptions = () => ({ searchSkipFolders: [] });
    try {
        for (const directory of ["locked-a", "locked-b", "crew/inner", "excluded"]) {
            await fs.mkdir(join(root, directory), { recursive: true });
        }
        for (const file of ["locked-a/crow.md", "locked-b/crow.md", "crew/crow.md", "crew/inner/crow.md", "excluded/crow.md", "treasure.md"]) {
            await fs.writeFile(join(root, file), "pirate crow\n");
        }
        await run({ root, locked, skip, runtime });
    } finally {
        for (const directory of locked) await fs.chmod(directory, 0o700);
        await fs.chmod(skip, 0o700);
        await runtime.close();
        await fs.rm(root, { recursive: true, force: true });
    }
}

async function lockDirectories(directories: readonly string[]): Promise<void> {
    for (const directory of directories) {
        await fs.chmod(directory, 0);
        await expect(fs.readdir(directory)).rejects.toMatchObject({ code: "EACCES" });
    }
}

async function list(runtime: ToolRuntime, input: Record<string, unknown>): Promise<string> {
    const result = await listTool.execute(input, runtime, new AbortController().signal);
    expect(result.kind).toBe("output");
    if (result.kind !== "output") throw new Error("Expected output");
    expect(result.isError).toBe(false);
    return result.output;
}

test.skipIf(noUnixPermissions)("@core list carries on past unreadable descendants with recursive and descending globs", async () => {
    await withFixture(async ({ root, locked, runtime }) => {
        await lockDirectories(locked);
        const recursive = await list(runtime, { path: root, recursive: true, glob: "*.md" });
        expect(recursive).toBe([
            join(root, "crew/crow.md"), join(root, "crew/inner/crow.md"),
            join(root, "excluded/crow.md"), join(root, "treasure.md"), NOTICE,
        ].join("\n"));
        const glob = await list(runtime, { path: root, glob: "*/crow.md" });
        expect(glob).toBe([join(root, "crew/crow.md"), join(root, "excluded/crow.md"), NOTICE].join("\n"));
        expect(await list(runtime, { path: root, glob: "**/*.log" })).toBe(`(no entries)\n${NOTICE}`);
        expect(await list(runtime, { path: root, recursive: true, glob: "*.md", max_results: 2, offset: 1 })).toBe([
            join(root, "crew/inner/crow.md"), join(root, "excluded/crow.md"),
            "(showing 2-3 of 4; pass offset=3 for more)", NOTICE,
        ].join("\n"));
    });
});

test.skipIf(noUnixPermissions)("@core unreadable folders retain paging and both skip notices", async () => {
    await withFixture(async ({ root, locked, skip, runtime }) => {
        await lockDirectories([...locked, skip]);
        runtime.readToolOptions = () => ({ searchSkipFolders: [skip] });
        expect(await list(runtime, { path: root, recursive: true, glob: "*.md", max_results: 1, offset: 1 })).toBe([
            join(root, "crew/inner/crow.md"), "(showing 2-2 of 3; pass offset=2 for more)", SKIP_NOTICE, NOTICE,
        ].join("\n"));
        expect(await list(runtime, { path: root, recursive: true, glob: "*.md", offset: 8 })).toBe([
            "(no entries at offset 8; 3 total)", SKIP_NOTICE, NOTICE,
        ].join("\n"));
        expect(await list(runtime, { path: root, glob: "excluded/*.md" })).toBe(`(no entries)\n${SKIP_NOTICE}`);
        expect(await list(runtime, { path: root, glob: "**/*.log" })).toBe(`(no entries)\n${SKIP_NOTICE}\n${NOTICE}`);
    });
});

test.skipIf(noUnixPermissions)("@core list does not report unreadable folders it need not open", async () => {
    await withFixture(async ({ root, locked, skip, runtime }) => {
        await lockDirectories(locked);
        for (const folders of [[], [skip]]) {
            runtime.readToolOptions = () => ({ searchSkipFolders: folders });
            const result = await list(runtime, { path: root, glob: "crew/*.md" });
            expect(result.split("\n")[0]).toBe(join(root, "crew/crow.md"));
            expect(result).not.toContain(NOTICE);
        }
        runtime.readToolOptions = () => ({ searchSkipFolders: [] });
        expect(await list(runtime, { path: root, glob: "*/" })).not.toContain(NOTICE);
    });
});

test.skipIf(noUnixPermissions)("hidden unreadable folders are reported only when traversed", async () => {
    await withFixture(async ({ root, skip, runtime }) => {
        const hidden = join(root, ".locked");
        await fs.mkdir(hidden);
        try {
            await lockDirectories([hidden]);
            for (const folders of [[], [skip]]) {
                runtime.readToolOptions = () => ({ searchSkipFolders: folders });
                expect(await list(runtime, { path: root, recursive: true })).not.toContain(NOTICE);
                expect(await list(runtime, { path: root, recursive: true, hidden: true })).toEndWith(NOTICE);
            }
        } finally {
            await fs.chmod(hidden, 0o700);
        }
    });
});

test.skipIf(noUnixPermissions)("@core a list rooted at an unreadable directory still fails", async () => {
    await withFixture(async ({ locked, runtime }) => {
        await lockDirectories(locked);
        for (const input of [
            { path: locked[0], recursive: true },
            { path: locked[0], glob: "*/crow.md" },
            { path: locked[0] },
        ]) {
            await expect(listTool.execute(input, runtime, new AbortController().signal)).rejects.toMatchObject({ code: "EACCES" });
        }
    });
});

test.skipIf(noUnixPermissions)("recovery preserves explicit symlink traversal in descending nonrecursive globs", async () => {
    await withFixture(async ({ root, runtime }) => {
        const nested = join(root, "crew/locked");
        await fs.mkdir(nested);
        await fs.writeFile(join(nested, "crow.md"), "pirate crow\n");
        await fs.symlink("crew", join(root, "gangplank"), "dir");
        try {
            await lockDirectories([nested]);
            expect(await list(runtime, { path: root, glob: "gangplank/*/crow.md" })).toBe([
                join(root, "gangplank/inner/crow.md"), NOTICE,
            ].join("\n"));
        } finally {
            await fs.chmod(nested, 0o700);
        }
    });
});

test.skipIf(noUnixPermissions)("@core recursive permission recovery follows named folder links", async () => {
    await withFixture(async ({ root, locked, runtime }) => {
        await fs.mkdir(join(root, "src"));
        await fs.mkdir(join(root, "docs"));
        await fs.writeFile(join(root, "docs/crow.md"), "pirate crow\n");
        await fs.symlink("../docs", join(root, "src/link2"), "dir");
        const expected = join(root, "src/link2/crow.md");
        for (const glob of ["src/link2/*", "*/link2/*"]) {
            expect(await list(runtime, { path: root, recursive: true, glob })).toBe(expected);
        }
        await lockDirectories(locked);
        for (const glob of ["src/link2/*", "*/link2/*"]) {
            expect(await list(runtime, { path: root, recursive: true, glob })).toBe(`${expected}\n${NOTICE}`);
        }
    });
});

test.skipIf(noUnixPermissions)("recovery matches native glob results outside unreadable folders", async () => {
    await withFixture(async ({ root, locked, runtime }) => {
        const cases = [
            { recursive: true, glob: "*" },
            { recursive: true, glob: "*.md" },
            { recursive: false, glob: "*/crow.md" },
            { recursive: false, glob: "**/*.md" },
        ];
        const expected: string[][] = [];
        for (const entry of cases) {
            const pattern = `${entry.recursive ? "**/" : ""}${entry.glob}`;
            const paths: string[] = [];
            for await (const path of new Bun.Glob(pattern).scan({ cwd: root, dot: false, onlyFiles: false, absolute: true })) {
                if (!locked.some((directory) => path.startsWith(`${directory}${sep}`))) paths.push(path);
            }
            expected.push(paths.sort());
        }
        await lockDirectories(locked);
        for (let index = 0; index < cases.length; index += 1) {
            const result = await list(runtime, { path: root, ...cases[index] });
            expect(result).toBe([...expected[index]!, NOTICE].join("\n"));
        }
    });
});

test("readable listings with no applicable skip use the native scanner", async () => {
    await withFixture(async ({ root, runtime }) => {
        runtime.readToolOptions = () => ({ searchSkipFolders: [join(root, "missing")] });
        const scan = spyOn(Bun.Glob.prototype, "scan");
        try {
            expect(await list(runtime, { path: root, glob: "crew/*.md" })).toBe(join(root, "crew/crow.md"));
            expect(scan).toHaveBeenCalledTimes(1);
        } finally {
            scan.mockRestore();
        }
    });
});

test("@core EPERM is skipped in both native recovery and configured-skip traversal", async () => {
    await withFixture(async ({ root, locked, skip, runtime }) => {
        const original = fs.readdir;
        const read = spyOn(fs, "readdir").mockImplementation((async (path: Parameters<typeof fs.readdir>[0], ...args: unknown[]) => {
            if (String(path) === locked[0]) throw Object.assign(new Error("denied"), { code: "EPERM" });
            return await Reflect.apply(original, fs, [path, ...args]);
        }) as typeof fs.readdir);
        const scan = spyOn(Bun.Glob.prototype, "scan").mockImplementation(async function* () {
            throw Object.assign(new Error("denied"), { code: "EPERM" });
        });
        try {
            const recovered = await list(runtime, { path: root, glob: "*/crow.md" });
            expect(recovered).toContain(join(root, "crew/crow.md"));
            expect(recovered).toEndWith(NOTICE);
            expect(recovered).not.toContain(join(root, "locked-a/crow.md"));
            runtime.readToolOptions = () => ({ searchSkipFolders: [skip] });
            const pruned = await list(runtime, { path: root, glob: "*/crow.md" });
            expect(pruned).toEndWith(`${SKIP_NOTICE}\n${NOTICE}`);
            expect(scan).toHaveBeenCalledTimes(1);
        } finally {
            scan.mockRestore();
            read.mockRestore();
        }
    });
});

test("other errors and permission errors outside descendant reads still propagate", async () => {
    await withFixture(async ({ root, locked, skip, runtime }) => {
        const original = fs.readdir;
        let denied = locked[0];
        let code = "EIO";
        const read = spyOn(fs, "readdir").mockImplementation((async (path: Parameters<typeof fs.readdir>[0], ...args: unknown[]) => {
            if (String(path) === denied) throw Object.assign(new Error("read failed"), { code });
            return await Reflect.apply(original, fs, [path, ...args]);
        }) as typeof fs.readdir);
        try {
            runtime.readToolOptions = () => ({ searchSkipFolders: [skip] });
            await expect(listTool.execute({ path: root, recursive: true }, runtime, new AbortController().signal)).rejects.toMatchObject({ code: "EIO" });
            denied = root;
            code = "EPERM";
            await expect(listTool.execute({ path: root, recursive: true }, runtime, new AbortController().signal)).rejects.toMatchObject({ code: "EPERM" });
            runtime.readToolOptions = () => ({ searchSkipFolders: [] });
            denied = "";
            let scanCode = "EPERM";
            const scan = spyOn(Bun.Glob.prototype, "scan").mockImplementation(async function* () {
                throw Object.assign(new Error("scan failed"), { code: scanCode });
            });
            try {
                await expect(listTool.execute({ path: root, recursive: true }, runtime, new AbortController().signal)).rejects.toMatchObject({ code: "EPERM" });
                scanCode = "EIO";
                const previousReads = read.mock.calls.length;
                await expect(listTool.execute({ path: root, recursive: true }, runtime, new AbortController().signal)).rejects.toMatchObject({ code: "EIO" });
                expect(read.mock.calls.length).toBe(previousReads);
            } finally {
                scan.mockRestore();
            }
        } finally {
            read.mockRestore();
        }
    });
});

test.skipIf(noUnixPermissions)("@core stopping during permission recovery returns promptly", async () => {
    await withFixture(async ({ root, locked, runtime }) => {
        await lockDirectories(locked);
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const drained = Promise.withResolvers<void>();
        const original = fs.readdir;
        const read = spyOn(fs, "readdir").mockImplementation((async (path: Parameters<typeof fs.readdir>[0], ...args: unknown[]) => {
            if (String(path) !== locked[0] && String(path) !== locked[1]) return await Reflect.apply(original, fs, [path, ...args]);
            started.resolve();
            await release.promise;
            try {
                return await Reflect.apply(original, fs, [path, ...args]);
            } finally {
                drained.resolve();
            }
        }) as typeof fs.readdir);
        try {
            const controller = new AbortController();
            const pending = listTool.execute({ path: root, recursive: true }, runtime, controller.signal);
            await started.promise;
            const startedAt = performance.now();
            controller.abort();
            expect(await pending).toEqual({ kind: "output", output: "Listing stopped.", isError: true });
            expect(performance.now() - startedAt).toBeLessThan(1_000);
        } finally {
            release.resolve();
            await drained.promise;
            read.mockRestore();
        }
    });
});
