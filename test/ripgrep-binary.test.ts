import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { findRipgrep, veraModulesDirectory, type RipgrepLookup } from "../src/tools/ripgrep-binary.ts";

const MODULES = join("release", "node_modules");

interface Probe {
    readonly lookup: RipgrepLookup;
    readonly existsCalls: string[];
}

function probe(
    platform: NodeJS.Platform,
    arch: string,
    options: { readonly path?: string | null; readonly files?: readonly string[] } = {},
): Probe {
    const existsCalls: string[] = [];
    const files = new Set(options.files ?? []);
    return {
        existsCalls,
        lookup: {
            platform,
            arch,
            modulesDirectory: MODULES,
            onPath: () => options.path ?? null,
            exists: (path) => {
                existsCalls.push(path);
                return files.has(path);
            },
        },
    };
}

function bundled(arch: string): string {
    return join(MODULES, "@vscode", `ripgrep-win32-${arch}`, "bin", "rg.exe");
}

describe("ripgrep lookup on Windows", () => {
    test("uses the rg found on PATH before the bundled file", () => {
        const found = "C:\\tools\\rg.exe";
        const { lookup, existsCalls } = probe("win32", "x64", { path: found, files: [bundled("x64")] });
        expect(findRipgrep(lookup)).toBe(found);
        expect(existsCalls).toEqual([]);
    });

    test.each(["x64", "arm64"])("uses the bundled file for %s when PATH has none", (arch) => {
        const { lookup } = probe("win32", arch, { files: [bundled(arch)] });
        expect(findRipgrep(lookup)).toBe(bundled(arch));
    });

    test("does not use the package of another architecture", () => {
        const { lookup } = probe("win32", "arm64", { files: [bundled("x64")] });
        expect(findRipgrep(lookup)).toBeNull();
    });

    test("finds nothing when neither PATH nor the bundled file has it", () => {
        const { lookup, existsCalls } = probe("win32", "x64");
        expect(findRipgrep(lookup)).toBeNull();
        expect(existsCalls).toEqual([bundled("x64")]);
    });

    test("finds nothing for an architecture with no package", () => {
        const { lookup, existsCalls } = probe("win32", "ia32", { files: [bundled("ia32")] });
        expect(findRipgrep(lookup)).toBeNull();
        expect(existsCalls).toEqual([]);
    });
});

describe("ripgrep lookup outside Windows", () => {
    test.each(["darwin", "linux"] as const)("%s runs rg from PATH and never considers the bundled file", (platform) => {
        const { lookup, existsCalls } = probe(platform, "x64", {
            path: "/usr/local/bin/rg",
            files: [bundled("x64")],
        });
        expect(findRipgrep(lookup)).toBe("rg");
        expect(existsCalls).toEqual([]);
    });

    test.each(["darwin", "linux"] as const)("%s finds nothing when PATH has no rg, even with a bundled file", (platform) => {
        const { lookup, existsCalls } = probe(platform, "x64", { files: [bundled("x64")] });
        expect(findRipgrep(lookup)).toBeNull();
        expect(existsCalls).toEqual([]);
    });
});

describe("Vera node_modules directory", () => {
    test("is beside src in a checkout or release", () => {
        expect(veraModulesDirectory(join("root", "src", "tools"))).toBe(join(process.cwd(), "root", "node_modules"));
    });

    test("is the enclosing node_modules for the SDK copy of src", () => {
        expect(veraModulesDirectory(join("root", "node_modules", "vera", "tools")))
            .toBe(join(process.cwd(), "root", "node_modules"));
    });
});
