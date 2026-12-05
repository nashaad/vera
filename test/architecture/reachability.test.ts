import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkReachability } from "./reachability-helper.ts";

const allowlist: Record<string, string> = {
    "packages/arc/src/value-validation.ts": "Imported directly by the host and desktop clients.",
};

test("@core extension and package sources are reachable", () => {
    const root = resolve(import.meta.dir, "../..");
    for (const consumer of ["src/host/arc-client.ts", "clients/desktop/src/arc-ipc.ts"]) {
        expect(readFileSync(join(root, consumer), "utf8"), consumer).toContain("packages/arc/src/value-validation.ts");
    }
    const result = checkReachability(root, allowlist);
    expect(result.errors, "unresolved graph edges").toEqual([]);
    expect(result.staleAllowlist, "stale or unexplained allowlist entries").toEqual([]);
    expect(result.unreachable, "unreachable source files").toEqual([]);
});

test("@core reachability follows roots and dependencies and reports cycles", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-reachability-"));
    try {
        const put = (path: string, content: string) => {
            const target = join(root, path);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, content);
        };
        put("extensions/crow/vera.extension.json", JSON.stringify({ entrypoint: "extension.ts", contributes: { pages: [{ server: "server.ts", browser: "browser.ts" }] } }));
        put("extensions/crow/extension.ts", 'import type { Bird } from "./types"; import type { Legacy } from "./type-only-runtime"; export type { Bird, Legacy }; export type { Other } from "./type-export-runtime"; type Ref = import("./type-expression-runtime").Ref; import { type Mixed, value } from "./mixed"; void value; import("./dynamic"); import "parrot-private/src/private.ts"; import "./build";');
        put("extensions/crow/types.ts", "export interface Bird {};");
        put("extensions/crow/type-only-runtime.ts", "export interface Legacy {}; export const unused = 1;");
        put("extensions/crow/type-export-runtime.ts", "export interface Other {}; export const unused = 2;");
        put("extensions/crow/type-expression-runtime.ts", "export interface Ref {}; export const unused = 3;");
        put("extensions/crow/mixed.ts", "export interface Mixed {}; export const value = 1;");
        put("extensions/crow/dynamic.ts", 'export * from "../../packages/parrot/src/shared";');
        put("extensions/crow/server.ts", "export {};");
        put("extensions/crow/browser.ts", "export {};");
        put("extensions/crow/build.ts", 'createPageBundle("crow", new URL("./bundle.ts", import.meta.url));');
        put("extensions/crow/bundle.ts", "export {};");
        put("extensions/crow/dead-build.ts", 'createPageBundle("crow", new URL("./dead-bundle.ts", import.meta.url));');
        put("extensions/crow/dead-bundle.ts", "export {};");
        put("dev/crow-build.ts", 'const config = { entrypoints: ["../extensions/crow/dev-bundle.ts"], entryPoints: { browser: "../extensions/crow/esbuild-bundle.ts" } };');
        put("extensions/crow/dev-bundle.ts", "export {};");
        put("extensions/crow/esbuild-bundle.ts", "export {};");
        put("extensions/crow/a.ts", 'import "./b";');
        put("extensions/crow/b.ts", 'import "./a";');
        put("packages/parrot/package.json", JSON.stringify({ name: "parrot", exports: { ".": "./src/index", "./theme.css": "./src/theme.css" }, main: "src/main", bin: { parrot: "src/cli" } }));
        mkdirSync(join(root, "node_modules"));
        put("packages/parrot-private/package.json", JSON.stringify({ name: "parrot-private", main: "./src/index.ts" }));
        put("packages/parrot-private/src/index.ts", "export {};");
        put("packages/parrot-private/src/private.ts", "export {};");
        symlinkSync(join(root, "packages/parrot-private"), join(root, "node_modules/parrot-private"));
        for (const name of ["index", "main", "cli", "shared"]) put(`packages/parrot/src/${name}.ts`, "export {};");
        put("packages/parrot/src/theme.css", '@import "./colors.css";');
        put("packages/parrot/src/colors.css", "body { color: black; }");
        put("packages/parrot/src/dead.css", "body { color: red; }");
        const result = checkReachability(root, { "extensions/crow/missing.ts": "Missing file." });
        expect(result.errors).toEqual([]);
        expect(result.unreachable).toEqual([
            "extensions/crow/a.ts", "extensions/crow/b.ts", "extensions/crow/dead-build.ts", "extensions/crow/dead-bundle.ts",
            "extensions/crow/type-export-runtime.ts", "extensions/crow/type-expression-runtime.ts", "extensions/crow/type-only-runtime.ts",
            "packages/parrot/src/dead.css",
        ]);
        expect(result.staleAllowlist).toEqual(["extensions/crow/missing.ts"]);
        expect(result.roots).toContain("extensions/crow/dev-bundle.ts");
        expect(result.roots).toContain("extensions/crow/esbuild-bundle.ts");
        expect(result.roots).toContain("packages/parrot/src/index.ts");
        expect(result.roots).toContain("packages/parrot/src/theme.css");
        expect(result.roots).toContain("packages/parrot/src/main.ts");
        expect(result.roots).toContain("packages/parrot/src/cli.ts");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
