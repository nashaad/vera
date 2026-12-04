import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleRunnableRelease } from "../src/release/assemble.ts";
import { ARC_RUNTIME_FILES } from "../src/release/verify.ts";
import { tarCommand } from "../scripts/pack-release.ts";

test("@core copies the Arc runtime into a Unix release without other packages", async () => {
    if (process.platform === "win32") return;
    const root = mkdtempSync(join(tmpdir(), "vera-unix-release-"));
    try {
        const source = join(root, "source");
        const release = join(root, "release");
        for (const name of ["clients", "config", "docs", "extensions", "src", "packages/arc/src", "packages/arc/test", "packages/other", "packages/notes/src", "packages/markdown-editor/src"]) {
            mkdirSync(join(source, name), { recursive: true });
        }
        mkdirSync(join(release, "annex"), { recursive: true });
        for (const name of [
            "index.ts", "package.json", "tsconfig.json", "bunfig.toml",
            ...ARC_RUNTIME_FILES,
                "packages/notes/src/index.ts", "packages/notes/LICENSE", "packages/markdown-editor/LICENSE",
            "packages/arc/test/fixture.ts", "packages/other/fixture.ts",
        ]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
        writeFileSync(join(source, "packages", "notes", "package.json"), "{}");
        writeFileSync(join(source, "packages", "markdown-editor", "package.json"), "{}");
        await expect(assembleRunnableRelease(release, source, "linux")).rejects.toThrow("Release source has no node_modules");
        expect(readFileSync(join(release, "packages", "arc", "src", "index.ts"), "utf8")).toBe("fixture");
        expect(readFileSync(join(release, "packages", "arc", "package.json"), "utf8")).toBe("{}");
        expect(existsSync(join(release, "packages", "arc", "test"))).toBe(false);
        expect(existsSync(join(release, "packages", "other"))).toBe(false);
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
            for (const name of ["clients/cli", "clients/desktop", "config", "docs", "extensions", "src/sdk", "packages/arc/src", "packages/arc/test", "packages/other", "packages/notes/src", "packages/markdown-editor/src", "node_modules/@opentui/core", "node_modules/@opentui/core-win32-x64", "node_modules/@opentui/core-darwin-arm64", "node_modules/@img/sharp-win32-x64", "node_modules/@img/sharp-linux-x64", "release/annex"]) {
                mkdirSync(join(root, name.startsWith("release/") ? name : `source/${name}`), { recursive: true });
            }
            for (const name of [
                "index.ts", "package.json", "tsconfig.json", "bunfig.toml",
                ...ARC_RUNTIME_FILES,
                "packages/notes/src/index.ts", "packages/notes/LICENSE", "packages/markdown-editor/LICENSE",
                "packages/arc/test/fixture.ts", "packages/other/fixture.ts",
            ]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
            writeFileSync(join(source, "packages", "notes", "package.json"), "{}");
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
});

function windowsFixture(root: string, arch: "x64" | "arm64"): { source: string; release: string; bun: string } {
    const source = join(root, "source");
    const release = join(root, "release");
    const modules = join(source, "node_modules");
    for (const name of ["source/clients/cli", "source/config", "source/docs", "source/extensions", "source/packages/arc/src", "source/packages/notes/src", "source/packages/markdown-editor/src", "source/src/sdk", "release/annex"]) {
        mkdirSync(join(root, name), { recursive: true });
    }
    for (const name of ["index.ts", "package.json", "tsconfig.json", "bunfig.toml", ...ARC_RUNTIME_FILES, "packages/notes/src/index.ts", "packages/notes/LICENSE", "packages/markdown-editor/LICENSE"]) writeFileSync(join(source, name), name.endsWith("package.json") ? "{}" : "fixture");
    writeFileSync(join(source, "packages", "notes", "package.json"), "{}");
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
