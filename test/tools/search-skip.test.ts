import { afterEach, expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { defaultSearchSkipFolders } from "../../src/search-config.ts";
import { grepTool } from "../../src/tools/grep.ts";
import { listTool } from "../../src/tools/list.ts";
import { ToolRuntime } from "../../src/tools/runtime.ts";
import { isBelow, ripgrepExclusion, samePath, waitForSearchSkips } from "../../src/tools/search-folders.ts";

const temporary: string[] = [];

afterEach(async () => {
    for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture(): Promise<{ home: string; skip: string; runtime: ToolRuntime }> {
    const home = await realpath(await mkdtemp(join(tmpdir(), "pirate-crow-search-")));
    temporary.push(home);
    const skip = join(home, "Library");
    for (const path of ["Library", ".ssh", ".gnupg", ".Trash", "crew/Library", "crew/.charts", ".shown", "empty"]) {
        await mkdir(join(home, path), { recursive: true });
    }
    for (const path of ["Library/secret.log", "Library/secret.txt", ".ssh/secret.log", ".gnupg/secret.log", ".Trash/secret.log", "crew/Library/visible.log", "crew/Library/visible.txt", "crew/.charts/visible.log", ".shown/visible.log", ".top.log", "beak.log"]) {
        await writeFile(join(home, path), "pirate crow\n");
    }
    const runtime = new ToolRuntime(home);
    setSearchSkipFolders(runtime, defaultSearchSkipFolders("darwin", home));
    return { home, skip, runtime };
}

function setSearchSkipFolders(runtime: ToolRuntime, folders: readonly string[]): void {
    runtime.readToolOptions = () => ({ searchSkipFolders: folders });
}

async function runGrep(runtime: ToolRuntime, input: Record<string, unknown>): Promise<string> {
    const result = await grepTool.execute(input, runtime, new AbortController().signal);
    if (result.kind !== "output") throw new Error("Expected output");
    expect(result.isError).not.toBe(true);
    return result.output;
}

async function runList(runtime: ToolRuntime, input: Record<string, unknown>): Promise<string> {
    const result = await listTool.execute(input, runtime, new AbortController().signal);
    if (result.kind !== "output") throw new Error("Expected output");
    expect(result.isError).not.toBe(true);
    return result.output;
}

test("@core recursive searches prune platform skips without hiding project names", async () => {
    const { home, skip, runtime } = await fixture();
    try {
        await chmod(skip, 0);
        const grep = await runGrep(runtime, { pattern: "pirate crow", path: home, hidden: true, glob: "*.log" });
        expect(grep).toContain("crew/Library/visible.log");
        expect(grep).toContain("crew/.charts/visible.log");
        expect(grep).not.toContain(`${home}/Library/secret.log`);
        expect(grep).not.toContain(`${home}/.ssh/secret.log`);
        expect(grep).not.toContain(`${home}/.gnupg/secret.log`);
        expect(grep).not.toContain("Permission denied");
        expect(grep).toEndWith("Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.");
        for (const filter of [{ glob: "**/*" }, { type: "txt" }]) {
            const filtered = await runGrep(runtime, { pattern: "pirate crow", path: home, hidden: true, ...filter });
            expect(filtered).toContain("crew/Library/visible.txt");
            expect(filtered).not.toContain("Library/secret.txt");
            expect(filtered).not.toContain("Permission denied");
        }
        const listed = await runList(runtime, { path: home, recursive: true, hidden: true, glob: "*.log" });
        expect(listed).toContain("crew/Library/visible.log");
        expect(listed).toContain("crew/.charts/visible.log");
        expect(listed).not.toContain(`${home}/Library/secret.log`);
        expect(listed).not.toContain(`${home}/.ssh/secret.log`);
        expect(listed).not.toContain(`${home}/.gnupg/secret.log`);
        expect(listed).toEndWith("Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.");
    } finally {
        await chmod(skip, 0o700);
        await runtime.close();
    }
});

test("@core explicit paths and nonrecursive lists retain access", async () => {
    const { home, skip, runtime } = await fixture();
    try {
        const direct = await runGrep(runtime, { pattern: "pirate crow", path: skip });
        expect(direct).toContain("secret.log");
        expect(direct).not.toContain("Some folders were skipped");
        const file = await runGrep(runtime, { pattern: "pirate crow", path: join(skip, "secret.log") });
        expect(file).toContain("secret.log");
        const list = await runList(runtime, { path: skip, recursive: true, hidden: true });
        expect(list).toContain("secret.log");
        expect(list).not.toContain("Some folders were skipped");
        await chmod(skip, 0);
        try {
            const shallow = await runList(runtime, { path: home, hidden: true });
            expect(shallow).toContain("Library");
            expect(shallow).not.toContain("Some folders were skipped");
            expect(shallow).not.toContain("Permission denied");
        } finally {
            await chmod(skip, 0o700);
        }
    } finally {
        await runtime.close();
    }
});

test("@core exclusions are anchored, escaped, and work through a symlink root", async () => {
    const { home, runtime } = await fixture();
    const skipped = join(home, "nest [red]*");
    const other = join(home, "crew", "nest [red]*");
    await mkdir(skipped);
    await mkdir(other);
    await writeFile(join(skipped, "secret.log"), "pirate crow\n");
    await writeFile(join(other, "visible.log"), "pirate crow\n");
    const alias = join(home, "alias");
    await symlink(home, alias, "dir");
    setSearchSkipFolders(runtime, [skipped]);
    try {
        const grep = await runGrep(runtime, { pattern: "pirate crow", path: alias, hidden: true, glob: "*.log" });
        expect(grep).not.toContain("nest [red]*/secret.log");
        expect(grep).toContain("crew/nest [red]*/visible.log");
        const list = await runList(runtime, { path: alias, recursive: true, hidden: true });
        expect(list).not.toContain("nest [red]*/secret.log");
        expect(list).toContain("crew/nest [red]*/visible.log");
    } finally {
        await runtime.close();
    }
});

test("@core descending project globs use the native scan when no skip is below", async () => {
    const { home, runtime } = await fixture();
    const project = join(home, "crew");
    await mkdir(join(project, "docs", "guide"), { recursive: true });
    await writeFile(join(project, "docs", "README.md"), "pirate crow\n");
    await writeFile(join(project, "docs", "guide", "intro.md"), "pirate crow\n");
    try {
        const caseInsensitive = await lstat(join(project, "docs", "readme.md")).then(
            () => true,
            (error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return false;
                throw error;
            },
        );
        for (const glob of ["docs/readme.md", "docs/Readme.MD", "docs/guide/intro.md", "*/guide/intro.md", "docs/README.md/"]) {
            setSearchSkipFolders(runtime, []);
            const native = await runList(runtime, { path: project, glob });
            if (caseInsensitive && glob === "docs/readme.md") expect(native).not.toBe("(no entries)");
            if (glob === "docs/guide/intro.md") expect(native).toContain("intro.md");
            setSearchSkipFolders(runtime, [join(home, "Library")]);
            const listed = await runList(runtime, { path: project, glob });
            expect({ glob, output: listed }).toEqual({ glob, output: native });
        }
    } finally {
        await runtime.close();
    }
});

test("recursive list preserves native glob and dot behavior outside skipped folders", async () => {
    const { home, runtime } = await fixture();
    await mkdir(join(home, "src", "nest"), { recursive: true });
    await mkdir(join(home, ".shown", ".nest"));
    await writeFile(join(home, "src", "nest", "crow.ts"), "pirate crow\n");
    await writeFile(join(home, "src", "crow.md"), "pirate crow\n");
    await symlink(join(home, "src", "nest"), join(home, "src", "crow-link"), "dir");
    await writeFile(join(home, ".shown", ".nest", "crow.log"), "pirate crow\n");
    try {
        const globs = [
            "*", "*.log", ".top.log", ".shown/*", "{.shown,crew}/*", "src/", "*/", "**/",
            "**/*", "**/*.log", "crew/**", "{crew,src}/**", "{.shown,crew}/", ".*/",
            ".shown/**", ".shown/.nest/*", "src/nest/*.ts", "{src,crew}/*/*.ts", "src/*/", "src/**/", "**/src/*/",
        ];
        for (const hidden of [false, true]) {
            for (const glob of globs) {
                setSearchSkipFolders(runtime, []);
                const full = await runList(runtime, { path: home, recursive: true, hidden, glob });
                setSearchSkipFolders(runtime, [join(home, "Library")]);
                const pruned = await runList(runtime, { path: home, recursive: true, hidden, glob });
                const skipped = join(home, "Library");
                const expected = full.split("\n").filter((line) => line !== skipped && !line.startsWith(`${skipped}${sep}`)).join("\n") || "(no entries)";
                expect({ glob, hidden, output: pruned.split("\n").slice(0, -1).join("\n") }).toEqual({ glob, hidden, output: expected });
            }
        }
    } finally {
        await runtime.close();
    }
});

test("@core configured symlink aliases protect their target below the search root", async () => {
    const { home, runtime } = await fixture();
    const alias = join(home, "crow charts");
    await symlink(join(home, "crew", "Library"), alias, "dir");
    setSearchSkipFolders(runtime, [alias]);
    try {
        const target = join(home, "crew");
        const grep = await runGrep(runtime, { path: target, pattern: "pirate crow", hidden: true });
        expect(grep).not.toContain("Library/visible.log");
        expect(grep).toContain(".charts/visible.log");
        expect(grep).toContain("Some folders were skipped");
        const list = await runList(runtime, { path: target, recursive: true, hidden: true });
        expect(list).not.toContain("Library");
        expect(list).toContain(".charts/visible.log");
    } finally {
        await runtime.close();
    }
});

test("@core skipped notice follows result modes and empty pages", async () => {
    const { home, runtime } = await fixture();
    try {
        for (const input of [
            { pattern: "pirate crow", output_mode: "content" },
            { pattern: "pirate crow", output_mode: "count" },
            { pattern: "pirate crow", output_mode: "files_with_matches", offset: 100 },
            { pattern: "no crow treasure" },
        ]) {
            const output = await runGrep(runtime, { ...input, path: home, hidden: true });
            expect(output).toEndWith("Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.");
        }
        const output = await runList(runtime, { path: home, recursive: true, hidden: true, offset: 100 });
        expect(output).toEndWith("Some folders were skipped. Set search.skip_folders in config.json to change this, or name a folder's path to search it.");
    } finally {
        await runtime.close();
    }
});

test.skipIf(process.platform === "win32")("@core stopping grep with skips ends its own search process", async () => {
    const { home, runtime } = await fixture();
    const bin = join(home, "crow-bin");
    await mkdir(bin);
    const fake = join(bin, "rg");
    await writeFile(fake, "#!/bin/sh\nexec sleep 30\n", { mode: 0o700 });
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${oldPath ?? ""}`;
    try {
        const controller = new AbortController();
        const pending = grepTool.execute({ path: home, pattern: "pirate crow", hidden: true }, runtime, controller.signal);
        setTimeout(() => controller.abort(), 75);
        const result = await pending;
        expect(result.kind).toBe("output");
        if (result.kind !== "output") throw new Error("Expected output");
        expect(result.output).toContain("Search stopped");
    } finally {
        if (oldPath === undefined) delete process.env.PATH;
        else process.env.PATH = oldPath;
        await runtime.close();
    }
});

test("@core descending nonrecursive globs match native scans outside skips", async () => {
    const { home, runtime } = await fixture();
    const hold = join(home, "hold");
    for (const directory of ["hold/inner", "deck/nest", "src/nest", ".hold/inner"]) {
        await mkdir(join(home, directory), { recursive: true });
    }
    for (const file of ["hold/one.txt", "hold/inner/two.txt", "deck/one.txt", "src/crow.md", "src/nest/crow.md", ".hold/one.txt"]) {
        await writeFile(join(home, file), "pirate crow\n");
    }
    try {
        const globs = [
            "**", "**/*", "*/*", "hold/*", "hold/**", "{hold,deck}/*", "./hold/*", "h*/*.txt", "src/*.md",
            "./**/*", "hold//*.txt", "hold/**/", "src/*/", "**/src/", "**/**/",
            "{hold/*,deck/*}", "{hold,src/nest}/*", "{hold/,deck/}*", "hold/{inner/two.txt,one.txt}", "**/{hold/*,src/*.md}",
        ];
        for (const hidden of [false, true]) {
            for (const glob of globs) {
                setSearchSkipFolders(runtime, []);
                const full = await runList(runtime, { path: home, recursive: false, hidden, glob });
                setSearchSkipFolders(runtime, [hold]);
                const pruned = await runList(runtime, { path: home, recursive: false, hidden, glob });
                const expected = full.split("\n").filter((line) => line !== hold && !line.startsWith(`${hold}${sep}`)).join("\n") || "(no entries)";
                expect({ glob, hidden, output: pruned.split("\n").slice(0, -1).join("\n") }).toEqual({ glob, hidden, output: expected });
            }
        }
    } finally {
        await runtime.close();
    }
});

test.skipIf(process.platform === "win32")("@core descending nonrecursive globs never open skipped folders", async () => {
    const { home, runtime } = await fixture();
    const hold = join(home, "hold");
    await mkdir(hold);
    await chmod(hold, 0);
    setSearchSkipFolders(runtime, [hold]);
    try {
        for (const glob of ["**", "**/*", "*/*", "hold/*", "hold/**", "{hold,deck}/*", "./hold/*", "h*/*.txt"]) {
            const output = await runList(runtime, { path: home, recursive: false, hidden: true, glob });
            expect(output).not.toContain("Permission denied");
            expect(output).toContain("Some folders were skipped");
            expect(output.split("\n")).not.toContain(hold);
        }
        for (const glob of ["*", "./*", "**/", "*/", "hold/"]) {
            const output = await runList(runtime, { path: home, recursive: false, hidden: true, glob });
            expect(output.split("\n")).toContain(hold);
            expect(output).not.toContain("Some folders were skipped");
        }
    } finally {
        await chmod(hold, 0o700);
        await runtime.close();
    }
});

test.skipIf(process.platform === "win32")("@core bounded list globs do not open unrelated or deeper folders", async () => {
    const { home, runtime } = await fixture();
    const hold = join(home, "hold");
    const deep = join(home, "deck", "nest");
    const unrelated = join(home, "crow lock");
    await mkdir(hold);
    await mkdir(deep, { recursive: true });
    await mkdir(unrelated);
    await mkdir(join(home, "src"));
    await writeFile(join(home, "src", "crow.md"), "pirate crow\n");
    await chmod(hold, 0);
    await chmod(deep, 0);
    setSearchSkipFolders(runtime, [hold]);
    try {
        const shallow = await runList(runtime, { path: home, glob: "*/*", hidden: true });
        expect(shallow.split("\n")).toContain(deep);
        await chmod(unrelated, 0);
        for (const glob of ["src/*.md", "{src,deck}/*.md", "h*/*.txt"]) {
            const output = await runList(runtime, { path: home, glob, hidden: true });
            expect(output).not.toContain("Permission denied");
            if (glob !== "h*/*.txt") expect(output).toContain(join(home, "src", "crow.md"));
        }
    } finally {
        await chmod(hold, 0o700);
        await chmod(deep, 0o700);
        await chmod(unrelated, 0o700);
        await runtime.close();
    }
});

test("recursive list retains native symlink behavior outside skipped folders", async () => {
    const { home, runtime } = await fixture();
    await symlink(join(home, "crew"), join(home, "other-crew"), "dir");
    try {
        setSearchSkipFolders(runtime, []);
        const full = await runList(runtime, { path: home, recursive: true, hidden: true });
        setSearchSkipFolders(runtime, [join(home, "Library")]);
        const pruned = await runList(runtime, { path: home, recursive: true, hidden: true });
        const skipped = join(home, "Library");
        const expected = full.split("\n").filter((line) => line !== skipped && !line.startsWith(`${skipped}${sep}`)).join("\n");
        expect(pruned.split("\n").slice(0, -1).join("\n")).toBe(expected);
    } finally {
        await runtime.close();
    }
});

test("ripgrep retains parent ignore behavior when skips apply", async () => {
    const { home, runtime } = await fixture();
    await mkdir(join(home, ".git"));
    await writeFile(join(home, ".gitignore"), "crew/Library/visible.log\n");
    try {
        setSearchSkipFolders(runtime, []);
        const full = await runGrep(runtime, { pattern: "pirate crow", path: join(home, "crew"), hidden: true });
        setSearchSkipFolders(runtime, [join(home, "crew", ".charts")]);
        const pruned = await runGrep(runtime, { pattern: "pirate crow", path: join(home, "crew"), hidden: true });
        const skipped = join(home, "crew", ".charts");
        const expected = full.split("\n").filter((line) => line !== skipped && !line.startsWith(`${skipped}${sep}`)).join("\n") || "(no matches)";
        expect(pruned.split("\n").slice(0, -1).join("\n")).toBe(expected);
    } finally {
        await runtime.close();
    }
});

test("empty and missing skip lists do not add the skipped line", async () => {
    const { home, runtime } = await fixture();
    try {
        setSearchSkipFolders(runtime, []);
        const all = await runGrep(runtime, { pattern: "pirate crow", path: home, hidden: true });
        expect(all).toContain("Library/secret.log");
        expect(all).not.toContain("Some folders were skipped");
        setSearchSkipFolders(runtime, [join(home, "Library")]);
        const custom = await runGrep(runtime, { pattern: "pirate crow", path: home, hidden: true });
        expect(custom).toContain(".Trash/secret.log");
        expect(custom).not.toContain("Library/secret.log");
        setSearchSkipFolders(runtime, [join(home, "absent")]);
        const missing = await runList(runtime, { path: home, recursive: true });
        expect(missing).not.toContain("Some folders were skipped");
    } finally {
        await runtime.close();
    }
});

test("@core skips resolve home and configured paths through symlinks", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "pirate-crow-links-")));
    temporary.push(root);
    const real = join(root, "real");
    const home = join(real, "home");
    const linkedHome = join(root, "link", "home");
    const hold = join(home, "hold [old]");
    await mkdir(join(hold, "inside"), { recursive: true });
    await mkdir(join(home, "crew", "hold [old]"), { recursive: true });
    await mkdir(join(home, ".ssh"));
    await writeFile(join(hold, "secret.log"), "pirate crow\n");
    await writeFile(join(hold, "inside", "chest.log"), "pirate crow\n");
    await writeFile(join(home, ".ssh", "key.log"), "pirate crow\n");
    await writeFile(join(home, "crew", "hold [old]", "deck.log"), "pirate crow\n");
    await symlink(real, join(root, "link"), "dir");
    const homeKey = process.platform === "win32" ? "USERPROFILE" : "HOME";
    const previousHome = process.env[homeKey];
    const runtime = new ToolRuntime(home);
    try {
        const cases = [
            { envHome: home, path: home, skip: "~/hold [old]" },
            { envHome: linkedHome, path: home, skip: "~/hold [old]" },
            { envHome: linkedHome, path: linkedHome, skip: "~/hold [old]" },
            { envHome: linkedHome, path: real, skip: "~/hold [old]" },
            { envHome: home, path: home, skip: join(linkedHome, "hold [old]") },
        ];
        for (const entry of cases) {
            process.env[homeKey] = entry.envHome;
            setSearchSkipFolders(runtime, [entry.skip]);
            const grep = await runGrep(runtime, { path: entry.path, pattern: "pirate crow", hidden: true, glob: "*.log" });
            const listed = await runList(runtime, { path: entry.path, recursive: true, hidden: true });
            expect(grep).toContain("deck.log");
            expect(grep).not.toContain("secret.log");
            expect(grep).not.toContain("chest.log");
            expect(grep).toContain("Some folders were skipped");
            expect(listed).toContain("deck.log");
            expect(listed).not.toContain(join("home", "hold [old]", "secret.log"));
            expect(listed).not.toContain("chest.log");
            expect(listed).toContain("Some folders were skipped");
        }
        process.env[homeKey] = linkedHome;
        runtime.readToolOptions = () => ({});
        const defaultGrep = await runGrep(runtime, { path: home, pattern: "pirate crow", hidden: true });
        const defaultList = await runList(runtime, { path: home, recursive: true, hidden: true });
        expect(defaultGrep).not.toContain("key.log");
        expect(defaultList).not.toContain("key.log");
        expect(defaultGrep).toContain("Some folders were skipped");
        expect(defaultList).toContain("Some folders were skipped");
        setSearchSkipFolders(runtime, ["~/hold [old]"]);
        for (const path of [join(linkedHome, "hold [old]"), join(linkedHome, "hold [old]", "inside")]) {
            const grep = await runGrep(runtime, { path, pattern: "pirate crow", hidden: true });
            const listed = await runList(runtime, { path, recursive: true, hidden: true });
            expect(grep).toContain("chest.log");
            expect(listed).toContain("chest.log");
            expect(grep).not.toContain("Some folders were skipped");
            expect(listed).not.toContain("Some folders were skipped");
        }
    } finally {
        if (previousHome === undefined) delete process.env[homeKey];
        else process.env[homeKey] = previousHome;
        await runtime.close();
    }
});

test.skipIf(process.platform === "win32")("@core an inaccessible configured path remains excluded", async () => {
    const { home, runtime } = await fixture();
    const lock = join(home, "crow lock");
    const hold = join(lock, "hold");
    const alias = join(home, "crow gangplank");
    const loop = join(home, "crow whirlpool");
    await mkdir(hold, { recursive: true });
    await symlink(lock, alias, "dir");
    await symlink(loop, loop, "dir");
    await chmod(lock, 0);
    try {
        await expect(lstat(hold)).rejects.toMatchObject({ code: "EACCES" });
        for (const path of [hold, join(alias, "hold")]) {
            const result = await waitForSearchSkips(home, [path], new AbortController().signal);
            expect(result.kind).toBe("resolved");
            if (result.kind !== "resolved") throw new Error("Expected skip paths");
            expect(result.skips.paths).toContain(hold);
        }
        const crew = join(home, "crew");
        for (const path of [hold, join(loop, "hold")]) {
            setSearchSkipFolders(runtime, [path]);
            const grep = await runGrep(runtime, { path: crew, pattern: "pirate crow", hidden: true });
            const listed = await runList(runtime, { path: crew, recursive: true, hidden: true });
            expect(grep).toContain("Library/visible.log");
            expect(listed).toContain("Library/visible.log");
            expect(grep).not.toContain("Some folders were skipped");
            expect(listed).not.toContain("Some folders were skipped");
        }
    } finally {
        await chmod(lock, 0o700);
        await runtime.close();
    }
});

test("skip path comparisons use platform case semantics", () => {
    const insensitive = process.platform === "darwin" || process.platform === "win32";
    expect(samePath(join(sep, "crow", "Hold"), join(sep, "crow", "hold"))).toBe(insensitive);
    expect(isBelow(join(sep, "crow", "Hold", "nest"), join(sep, "crow", "hold"))).toBe(insensitive);
});

test("filesystem root builds an anchored exclusion without walking root", async () => {
    const { home, runtime } = await fixture();
    try {
        const result = await waitForSearchSkips(sep, [join(home, "Library")], new AbortController().signal);
        expect(result.kind).toBe("resolved");
        if (result.kind !== "resolved") throw new Error("Expected skip paths");
        expect(result.skips.paths).toContain(join(home, "Library"));
        expect(ripgrepExclusion(sep, join(home, "Library"))).toBe(`!/${join(home, "Library").slice(1)}`);
    } finally {
        await runtime.close();
    }
});
