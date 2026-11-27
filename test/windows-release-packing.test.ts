import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleRunnableRelease } from "../src/release/assemble.ts";
import { tarCommand } from "../scripts/pack-release.ts";

describe("Windows release packing", () => {
    test("selects the archive tool without changing Unix", () => {
        expect(tarCommand("win32")).toBe("tar.exe");
        expect(tarCommand("darwin")).toBe("tar");
        expect(tarCommand("linux")).toBe("tar");
    });

    test("assembles a Windows runtime without Unix wrappers or foreign native packages", async () => {
        const root = mkdtempSync(join(tmpdir(), "vera-win-pack-"));
        try {
            const source = join(root, "source");
            const release = join(root, "release");
            for (const name of ["clients/cli", "clients/desktop", "config", "docs", "extensions", "src/sdk", "node_modules/@opentui/core", "node_modules/@opentui/core-win32-x64", "node_modules/@opentui/core-darwin-arm64", "node_modules/@img/sharp-win32-x64", "node_modules/@img/sharp-linux-x64", "release/annex"]) {
                mkdirSync(join(root, name.startsWith("release/") ? name : `source/${name}`), { recursive: true });
            }
            for (const name of ["index.ts", "package.json", "tsconfig.json", "bunfig.toml"]) writeFileSync(join(source, name), "fixture");
            writeFileSync(join(source, "src", "sdk", "index.ts"), "sdk");
            writeFileSync(join(source, "node_modules", "@opentui", "core", "parser.worker.js"), '"web-tree-sitter" "web-tree-sitter/tree-sitter.wasm"');
            const bun = join(root, "bun.exe");
            writeFileSync(bun, "runtime");
            await assembleRunnableRelease(release, source, "win32", bun, "x64");
            expect(readFileSync(join(release, "bun.exe"), "utf8")).toBe("runtime");
            expect(existsSync(join(release, "node_modules", "@opentui", "core-win32-x64"))).toBe(true);
            expect(existsSync(join(release, "node_modules", "@opentui", "core-darwin-arm64"))).toBe(false);
            expect(existsSync(join(release, "node_modules", "@img", "sharp-win32-x64"))).toBe(true);
            expect(existsSync(join(release, "node_modules", "@img", "sharp-linux-x64"))).toBe(false);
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
});
