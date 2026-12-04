import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requireOpenTuiExports, requireReleaseLoads, requireSeccompHelper, rewriteSharpSource, rewriteTrashSource } from "../../src/release/bundle.ts";

const modules = join(import.meta.dir, "../../node_modules");

test("@core release requires every expected loader", () => {
    const names = ["opentui:@opentui/core", "sharp:sharp.mjs", "sharp:utility.mjs", "trash:macos.js", "trash:windows.js"];
    expect(() => requireReleaseLoads(new Set(names))).not.toThrow();
    for (const name of names) {
        expect(() => requireReleaseLoads(new Set(names.filter((item) => item !== name)))).toThrow(`Release bundle did not load ${name}`);
    }
});

test("@core OpenTUI export scans reject empty or unmatched source", () => {
    const transpiler = new Bun.Transpiler({ loader: "js" });
    for (const specifier of ["@opentui/core", "@opentui/core/testing"]) {
        const path = Bun.resolveSync(specifier, join(import.meta.dir, "../.."));
        expect(() => requireOpenTuiExports(transpiler.scan(readFileSync(path, "utf8")).exports, path)).not.toThrow();
        expect(() => requireOpenTuiExports(transpiler.scan("const crow = 1;").exports, path)).toThrow("OpenTUI export scan found no exports");
    }
});

test("@core Linux releases require an executable seccomp helper", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-seccomp-pack-"));
    try {
        expect(() => requireSeccompHelper(root, "linux", "x64")).toThrow("Release seccomp helper is missing or not executable");
        expect(() => requireSeccompHelper(root, "darwin", "arm64")).not.toThrow();
        const directory = join(root, "node_modules/@anthropic-ai/sandbox-runtime/vendor/seccomp/x64");
        mkdirSync(directory, { recursive: true });
        const helper = join(directory, "apply-seccomp");
        writeFileSync(helper, "crow", { mode: 0o644 });
        expect(() => requireSeccompHelper(root, "linux", "x64")).toThrow("Release seccomp helper is missing or not executable");
        chmodSync(helper, 0o755);
        expect(() => requireSeccompHelper(root, "linux", "x64")).not.toThrow();
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("@core sharp release rewrites match installed sources and reject drift", () => {
    for (const name of ["sharp.mjs", "utility.mjs"]) {
        const path = join(modules, "sharp/dist", name);
        const source = readFileSync(path, "utf8");
        const rewritten = rewriteSharpSource(source, path);
        expect(rewritten).toBeDefined();
        expect(rewritten).not.toContain("createRequire(import.meta.url)");
        expect(() => rewriteSharpSource(source.replaceAll("createRequire(import.meta.url)", "changed()"), path)).toThrow("Sharp createRequire rewrite did not match");
        if (name === "sharp.mjs") {
            expect(rewritten).toContain("require(__veraSharpNative(");
            expect(() => rewriteSharpSource(source.replace(/require\(["']@img\/sharp-[^/"']+\/sharp\.node["']\)/g, "changed()"), path)).toThrow("Sharp native rewrite did not match");
        }
    }
    expect(rewriteSharpSource("export const crow = 1;", "channel.mjs")).toBeUndefined();
});

test("@core trash release rewrites match installed helpers and reject drift", () => {
    for (const name of ["macos.js", "windows.js"]) {
        const path = join(modules, "trash/lib", name);
        const source = readFileSync(path, "utf8");
        expect(rewriteTrashSource(source, path)).toContain("dirname(process.execPath)");
        expect(() => rewriteTrashSource("export const crow = 1;", path)).toThrow("Trash helper rewrite did not match");
    }
});
