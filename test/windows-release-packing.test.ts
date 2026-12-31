import { describe, expect, test } from "bun:test";
import {
    cpSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { HELPER_SOURCES, helperVersionAt } from "../src/airlock/helper-version.ts";
import { assembleRunnableRelease } from "../src/release/assemble.ts";
import { ARC_RUNTIME_FILES } from "../src/release/verify.ts";
import { tarCommand } from "../scripts/pack-release.ts";

test("@core copies the Arc runtime into a Unix release without other packages", async () => {
    if (process.platform === "win32") return;
    const root = mkdtempSync(join(tmpdir(), "vera-unix-release-"));
    try {
        const source = join(root, "source");
        const release = join(root, "release");
        for (const name of ["clients", "config", "docs", "extensions", "src", "packages/arc/src", "packages/arc/test", "packages/other", "packages/markdown-editor/src"]) {
            mkdirSync(join(source, name), { recursive: true });
        }
        mkdirSync(join(release, "annex"), { recursive: true });
        for (const name of [
            "index.ts", "package.json", "tsconfig.json", "bunfig.toml",
            ...ARC_RUNTIME_FILES,
            "packages/markdown-editor/LICENSE",
            "packages/arc/test/fixture.ts", "packages/other/fixture.ts",
        ]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
        writeFileSync(join(source, "packages", "markdown-editor", "package.json"), "{}");
        const repo = join(import.meta.dir, "..");
        for (const path of HELPER_SOURCES) cpSync(join(repo, path), join(source, path), { recursive: true });
        await expect(assembleRunnableRelease(release, source, "linux")).rejects.toThrow("Release source has no node_modules");
        expect(readFileSync(join(release, "packages", "arc", "src", "index.ts"), "utf8")).toBe("fixture");
        expect(readFileSync(join(release, "packages", "arc", "package.json"), "utf8")).toBe("{}");
        expect(existsSync(join(release, "packages", "arc", "test"))).toBe(false);
        expect(existsSync(join(release, "packages", "other"))).toBe(false);
        expect(helperVersionAt(release)).toBe(helperVersionAt(repo));
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

describe("Windows release packing", () => {
    test("selects the archive tool without changing Unix", () => {
        expect(tarCommand("win32")).toBe("tar.exe");
        expect(tarCommand("darwin")).toBe("tar");
        expect(tarCommand("linux")).toBe("tar");
    });

    test("@core assembles a Windows runtime without Unix wrappers or foreign native packages", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-pack-"));
        try {
            const source = join(root, "source");
            const release = join(root, "release");
            for (const name of ["clients/cli", "clients/desktop", "config", "docs", "extensions", "src/sdk", "packages/arc/src", "packages/arc/test", "packages/other", "packages/markdown-editor/src", "node_modules/@opentui/core", "node_modules/@opentui/core-win32-x64", "node_modules/@opentui/core-darwin-arm64", "node_modules/@img/sharp-win32-x64", "node_modules/@img/sharp-linux-x64", "release/annex"]) {
                mkdirSync(join(root, name.startsWith("release/") ? name : `source/${name}`), { recursive: true });
            }
            for (const name of [
                "index.ts", "package.json", "tsconfig.json", "bunfig.toml",
                ...ARC_RUNTIME_FILES,
                "packages/markdown-editor/LICENSE",
                "packages/arc/test/fixture.ts", "packages/other/fixture.ts",
            ]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
            writeFileSync(join(source, "packages", "markdown-editor", "package.json"), "{}");
            writeFileSync(join(source, "src", "sdk", "index.ts"), "sdk");
            mkdirSync(join(source, "node_modules", "@vscode", "ripgrep-win32-x64", "bin"), { recursive: true });
            writeFileSync(join(source, "node_modules", "@vscode", "ripgrep-win32-x64", "bin", "rg.exe"), "rg");
            writeOpenTuiWorker(join(source, "node_modules"));
            const bun = join(root, "bun.exe");
            writeFileSync(bun, "runtime");
            await assembleRunnableRelease(release, source, "win32", bun, "x64");
            expect(readFileSync(join(release, "bun.exe"), "utf8")).toBe("runtime");
            expect(readFileSync(join(release, "packages", "arc", "src", "index.ts"), "utf8")).toBe("fixture");
            expect(readFileSync(join(release, "packages", "arc", "package.json"), "utf8")).toBe("{}");
            expect(existsSync(join(release, "packages", "arc", "test"))).toBe(false);
            expect(existsSync(join(release, "packages", "other"))).toBe(false);
            expect(readFileSync(join(release, "node_modules", "@opentui", "core", "workers", "worker-fixture.js"), "utf8"))
                .toContain('"../../../web-tree-sitter/tree-sitter.wasm"');
            expect(existsSync(join(release, "node_modules", "@opentui", "core-win32-x64"))).toBe(true);
            expect(existsSync(join(release, "node_modules", "@opentui", "core-darwin-arm64"))).toBe(false);
            expect(existsSync(join(release, "node_modules", "@img", "sharp-win32-x64"))).toBe(true);
            expect(existsSync(join(release, "node_modules", "@img", "sharp-linux-x64"))).toBe(false);
            expect(readFileSync(join(release, "node_modules", "@vscode", "ripgrep-win32-x64", "bin", "rg.exe"), "utf8")).toBe("rg");
            expect(readFileSync(join(release, "node_modules", "vera", "sdk", "index.ts"), "utf8")).toBe("sdk");
            expect(existsSync(join(release, "clients", "desktop"))).toBe(false);
            expect(existsSync(join(release, "vera"))).toBe(false);
            rmSync(join(source, "node_modules", "@opentui", "core-win32-x64"), { recursive: true });
            await expect(assembleRunnableRelease(release, source, "win32", bun, "x64"))
                .rejects.toThrow("no Windows OpenTUI package");
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("fails a Windows release whose source has no bundled ripgrep", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-rg-"));
        try {
            const { source, release, bun } = windowsFixture(root, "x64");
            rmSync(join(source, "node_modules", "@vscode"), { recursive: true });
            await expect(assembleRunnableRelease(release, source, "win32", bun, "x64"))
                .rejects.toThrow("no Windows ripgrep package for x64");
            mkdirSync(join(source, "node_modules", "@vscode", "ripgrep-win32-x64", "bin"), { recursive: true });
            await expect(assembleRunnableRelease(release, source, "win32", bun, "x64"))
                .rejects.toThrow("no Windows ripgrep package for x64");
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("ships the bundled ripgrep for arm64", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-rg-"));
        try {
            const { source, release, bun } = windowsFixture(root, "arm64");
            await assembleRunnableRelease(release, source, "win32", bun, "arm64");
            expect(readFileSync(join(release, "node_modules", "@vscode", "ripgrep-win32-arm64", "bin", "rg.exe"), "utf8")).toBe("rg");
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core flattens an isolated Windows install into real package directories", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-isolated-"));
        try {
            const { source, release, bun } = isolatedWindowsFixture(root, "arm64");
            await assembleRunnableRelease(release, source, "win32", bun, "arm64");
            const modules = join(release, "node_modules");
            const core = join(modules, "@opentui", "core");
            expect(lstatSync(core).isSymbolicLink()).toBe(false);
            expect(readFileSync(join(core, "workers", "worker-fixture.js"), "utf8"))
                .toContain('"../../../web-tree-sitter/tree-sitter.wasm"');
            expect(existsSync(join(modules, ".bun"))).toBe(false);
            expect(existsSync(join(modules, "@opentui", "core-win32-arm64"))).toBe(true);
            expect(existsSync(join(modules, "@vscode", "ripgrep-win32-arm64", "bin", "rg.exe"))).toBe(true);
            expect(lstatSync(join(release, "packages", "markdown-editor", "node_modules", "web-tree-sitter")).isSymbolicLink()).toBe(false);
            expect(readFileSync(join(release, "packages", "markdown-editor", "node_modules", "web-tree-sitter", "tree-sitter.wasm"), "utf8")).toBe("wasm");
            expectNoLinks(release);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core hoists a transitive editor chain into the editor node_modules", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-editor-chain-"));
        try {
            const { source, release, bun } = isolatedWindowsFixture(root, "arm64");
            const editorModules = join(source, "packages", "markdown-editor", "node_modules");
            const store = join(source, "node_modules", ".bun");
            const a = storePackage(store, "a", "1");
            const b = storePackage(store, "b", "1");
            const c = storePackage(store, "c", "1");
            const d = storePackage(store, "d", "1");
            relativeLink(b, join(dirname(a), "b"));
            relativeLink(c, join(dirname(b), "c"));
            relativeLink(d, join(dirname(c), "d"));
            relativeLink(a, join(editorModules, "a"));
            await assembleRunnableRelease(release, source, "win32", bun, "arm64");
            const to = join(release, "packages", "markdown-editor", "node_modules");
            for (const [name, version] of [["a", "1"], ["b", "1"], ["c", "1"], ["d", "1"]] as const) {
                expect(readFileSync(join(to, name, "version.txt"), "utf8")).toBe(version);
                expect(existsSync(join(to, name, "node_modules"))).toBe(false);
            }
            expectNoLinks(release);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core nests only dependency versions that differ from the flat package", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-conflict-"));
        try {
            const { source, release, bun } = isolatedWindowsFixture(root, "arm64");
            const store = join(source, "node_modules", ".bun");
            const first = join(store, "b@1.0.0", "node_modules", "b");
            const second = join(store, "b@2.0.0", "node_modules", "b");
            const owner = join(store, "a@1.0.0", "node_modules", "a");
            for (const [path, version] of [[first, "1"], [second, "2"], [owner, "1"]] as const) {
                mkdirSync(path, { recursive: true });
                writeFileSync(join(path, "package.json"), JSON.stringify({ name: path === owner ? "a" : "b", version }));
                writeFileSync(join(path, "version.txt"), version);
            }
            relativeLink(first, join(source, "node_modules", "b"));
            relativeLink(second, join(owner, "node_modules", "b"));
            relativeLink(owner, join(source, "node_modules", "a"));
            await assembleRunnableRelease(release, source, "win32", bun, "arm64");
            const modules = join(release, "node_modules");
            expect(readFileSync(join(modules, "b", "version.txt"), "utf8")).toBe("1");
            expect(readFileSync(join(modules, "a", "node_modules", "b", "version.txt"), "utf8")).toBe("2");
            expectNoLinks(release);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core nests a base version under a package shadowed by an ancestor version", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-shadow-"));
        try {
            const { source, release, bun } = isolatedWindowsFixture(root, "arm64");
            const store = join(source, "node_modules", ".bun");
            const baseB = join(store, "b@2.0.0", "node_modules", "b");
            const ancestorB = join(store, "b@1.0.0", "node_modules", "b");
            const baseC = join(store, "c@2.0.0", "node_modules", "c");
            const ancestorC = join(store, "c@1.0.0", "node_modules", "c");
            const ancestor = join(store, "a@1.0.0", "node_modules", "a");
            for (const [path, name, version] of [
                [baseB, "b", "2"], [ancestorB, "b", "1"],
                [baseC, "c", "2"], [ancestorC, "c", "1"],
                [ancestor, "a", "1"],
            ] as const) {
                mkdirSync(path, { recursive: true });
                writeFileSync(join(path, "package.json"), JSON.stringify({ name, version }));
                writeFileSync(join(path, "version.txt"), version);
            }
            relativeLink(baseB, join(source, "node_modules", "b"));
            relativeLink(baseC, join(source, "node_modules", "c"));
            relativeLink(ancestorB, join(dirname(ancestor), "b"));
            relativeLink(ancestorC, join(dirname(ancestor), "c"));
            relativeLink(baseB, join(dirname(ancestorC), "b"));
            relativeLink(ancestor, join(source, "node_modules", "a"));
            await assembleRunnableRelease(release, source, "win32", bun, "arm64");
            const modules = join(release, "node_modules");
            expect(readFileSync(join(modules, "b", "version.txt"), "utf8")).toBe("2");
            expect(readFileSync(join(modules, "a", "node_modules", "b", "version.txt"), "utf8")).toBe("1");
            expect(readFileSync(join(modules, "a", "node_modules", "c", "node_modules", "b", "version.txt"), "utf8")).toBe("2");
            expectNoLinks(release);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core does not repeat a nested version an ancestor already provides", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-inherited-"));
        try {
            const { source, release, bun } = isolatedWindowsFixture(root, "arm64");
            const store = join(source, "node_modules", ".bun");
            const baseB = storePackage(store, "b", "1");
            const baseC = storePackage(store, "c", "1");
            const nestedB = storePackage(store, "b", "2");
            const nestedC = storePackage(store, "c", "2");
            const owner = storePackage(store, "a", "1");
            relativeLink(baseB, join(source, "node_modules", "b"));
            relativeLink(baseC, join(source, "node_modules", "c"));
            relativeLink(nestedB, join(dirname(owner), "b"));
            relativeLink(nestedC, join(dirname(owner), "c"));
            relativeLink(nestedB, join(dirname(nestedC), "b"));
            relativeLink(owner, join(source, "node_modules", "a"));
            await assembleRunnableRelease(release, source, "win32", bun, "arm64");
            const modules = join(release, "node_modules");
            expect(readFileSync(join(modules, "b", "version.txt"), "utf8")).toBe("1");
            expect(readFileSync(join(modules, "c", "version.txt"), "utf8")).toBe("1");
            expect(readFileSync(join(modules, "a", "node_modules", "b", "version.txt"), "utf8")).toBe("2");
            expect(readFileSync(join(modules, "a", "node_modules", "c", "version.txt"), "utf8")).toBe("2");
            expect(existsSync(join(modules, "a", "node_modules", "c", "node_modules", "b"))).toBe(false);
            expectNoLinks(release);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test("@core skips dangling links anywhere in the copied Windows trees", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-dangling-"));
        try {
            const { source, release, bun } = windowsFixture(root, "x64");
            const links = [
                join(source, "node_modules", ".bin", "is-docker"),
                join(source, "clients", "cli", ".bin", "is-docker"),
                join(source, "packages", "markdown-editor", "node_modules", ".bin", "is-docker"),
            ];
            for (const path of links) {
                danglingLink(path);
                expect(lstatSync(path).isSymbolicLink()).toBe(true);
            }
            await assembleRunnableRelease(release, source, "win32", bun, "x64");
            for (const path of links) {
                expect(lstatSync(join(release, relative(source, path)), { throwIfNoEntry: false })).toBeUndefined();
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

function isolatedWindowsFixture(root: string, arch: "x64" | "arm64"): {
    source: string;
    release: string;
    bun: string;
} {
    const source = join(root, "source");
    const release = join(root, "release");
    const modules = join(source, "node_modules");
    const store = join(modules, ".bun");
    for (const name of ["source/clients/cli", "source/config", "source/docs", "source/extensions", "source/packages/arc/src", "source/packages/markdown-editor/src", "source/src/sdk", "release/annex"]) {
        mkdirSync(join(root, name), { recursive: true });
    }
    for (const name of ["index.ts", "package.json", "tsconfig.json", "bunfig.toml", ...ARC_RUNTIME_FILES, "packages/markdown-editor/LICENSE"]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
    writeFileSync(join(source, "packages", "markdown-editor", "package.json"), "{}");

    const coreStore = join(store, "@opentui+core@0.5.10+64015adf11caec84");
    writeOpenTuiWorker(join(coreStore, "node_modules"));
    relativeLink(join(coreStore, "node_modules", "@opentui", "core"), join(modules, "@opentui", "core"));

    const native = join(store, `@opentui+core-win32-${arch}@0.5.10`, "node_modules", "@opentui", `core-win32-${arch}`);
    mkdirSync(native, { recursive: true });
    writeFileSync(join(native, "package.json"), JSON.stringify({ name: `@opentui/core-win32-${arch}`, version: "0.5.10" }));
    relativeLink(native, join(coreStore, "node_modules", "@opentui", `core-win32-${arch}`));
    relativeLink(native, join(store, "node_modules", "@opentui", `core-win32-${arch}`));

    const web = join(store, "web-tree-sitter@0.25.10", "node_modules", "web-tree-sitter");
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, "tree-sitter.wasm"), "wasm");
    relativeLink(web, join(coreStore, "node_modules", "web-tree-sitter"));
    relativeLink(web, join(modules, "web-tree-sitter"));

    const ripgrep = join(store, `@vscode+ripgrep-win32-${arch}@1.18.0`, "node_modules", "@vscode", `ripgrep-win32-${arch}`);
    mkdirSync(join(ripgrep, "bin"), { recursive: true });
    writeFileSync(join(ripgrep, "bin", "rg.exe"), "rg");
    relativeLink(ripgrep, join(modules, "@vscode", `ripgrep-win32-${arch}`));

    relativeLink(web, join(source, "packages", "markdown-editor", "node_modules", "web-tree-sitter"));

    const bun = join(root, "bun.exe");
    writeFileSync(bun, "runtime");
    return { source, release, bun };
}

function relativeLink(target: string, path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    // A standard Windows user can create a junction but not a symlink.
    if (process.platform === "win32") symlinkSync(target, path, "junction");
    else symlinkSync(relative(dirname(path), target), path);
}

function storePackage(store: string, name: string, version: string): string {
    const path = join(store, `${name}@${version}`, "node_modules", name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "package.json"), JSON.stringify({ name, version }));
    writeFileSync(join(path, "version.txt"), version);
    return path;
}

function expectNoLinks(root: string): void {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        const path = join(root, entry.name);
        const stat = lstatSync(path);
        expect(stat.isSymbolicLink()).toBe(false);
        if (stat.isDirectory()) expectNoLinks(path);
    }
}

function danglingLink(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    if (process.platform === "win32") symlinkSync(join(dirname(path), "missing-target"), path, "junction");
    else symlinkSync("missing-target", path);
}

function windowsFixture(root: string, arch: "x64" | "arm64"): { source: string; release: string; bun: string } {
    const source = join(root, "source");
    const release = join(root, "release");
    const modules = join(source, "node_modules");
    for (const name of ["source/clients/cli", "source/config", "source/docs", "source/extensions", "source/packages/arc/src", "source/packages/markdown-editor/src", "source/src/sdk", "release/annex"]) {
        mkdirSync(join(root, name), { recursive: true });
    }
    for (const name of ["index.ts", "package.json", "tsconfig.json", "bunfig.toml", ...ARC_RUNTIME_FILES, "packages/markdown-editor/LICENSE"]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
    writeFileSync(join(source, "packages", "markdown-editor", "package.json"), "{}");
    mkdirSync(join(modules, "@opentui", "core"), { recursive: true });
    writeOpenTuiWorker(modules);
    mkdirSync(join(modules, "@opentui", `core-win32-${arch}`), { recursive: true });
    mkdirSync(join(modules, "@vscode", `ripgrep-win32-${arch}`, "bin"), { recursive: true });
    writeFileSync(join(modules, "@vscode", `ripgrep-win32-${arch}`, "bin", "rg.exe"), "rg");
    const bun = join(root, "bun.exe");
    writeFileSync(bun, "runtime");
    return { source, release, bun };
}

function writeOpenTuiWorker(modules: string): void {
    const tui = join(modules, "@opentui", "core");
    mkdirSync(join(tui, "workers"), { recursive: true });
    writeFileSync(join(tui, "package.json"), JSON.stringify({
        name: "@opentui/core",
        exports: { "./parser.worker": { bun: "./workers/worker-fixture.js" } },
    }));
    writeFileSync(join(tui, "workers", "worker-fixture.js"), '"web-tree-sitter" "web-tree-sitter/tree-sitter.wasm"');
}
