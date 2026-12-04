import { expect, test } from "bun:test";
import {
    chmodSync,
    cpSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type {
    MergeResult, MergeSuccess, MergeFailure, MergeConflict, MergeIdChanges, MergeIdentityFailure,
    IdAlias, IdLineSpan, IdProvenance, LiftedId, LiftedIds, RestoredIds, TextRange, ReparseFailure,
} from "../src/sdk/notes-core.ts";

type NotesCoreTypes = [
    MergeResult, MergeSuccess, MergeFailure, MergeConflict, MergeIdChanges, MergeIdentityFailure,
    IdAlias, IdLineSpan, IdProvenance, LiftedId, LiftedIds, RestoredIds, TextRange, ReparseFailure,
];

const builder = resolve(import.meta.dir, "..", "scripts", "build-npm-package.ts");
const validator = resolve(import.meta.dir, "..", "scripts", "validate-npm-package.ts");

function run(
    command: string[],
    options: Parameters<typeof Bun.spawnSync>[1] = {},
): ReturnType<typeof Bun.spawnSync> {
    return Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", ...options });
}

test("npm package contains only the curated runtime and release metadata", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-npm-package-test-"));
    try {
        const sourcePackage = JSON.parse(
            readFileSync(resolve(import.meta.dir, "..", "package.json"), "utf8"),
        ) as { dependencies: Record<string, string> };
        const bunLock = readFileSync(resolve(import.meta.dir, "..", "bun.lock"), "utf8");
        const packages: Record<string, Record<string, string | boolean>> = {};
        const editorManifest = JSON.parse(
            readFileSync(resolve(import.meta.dir, "..", "packages", "markdown-editor", "package.json"), "utf8"),
        ) as { version: string; dependencies: Record<string, string> };
        packages["node_modules/@corvines/markdown-editor"] = { version: editorManifest.version, inBundle: true };
        const registryNames = [...new Set([
            ...Object.keys(sourcePackage.dependencies).filter((name) => name !== "@corvines/markdown-editor"),
            ...Object.keys(editorManifest.dependencies),
        ])];
        for (const name of registryNames) {
            const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const version = bunLock.match(
                new RegExp(`^\\s*"${escaped}": \\["${escaped}@([^"\\s]+)"`, "m"),
            )?.[1];
            expect(version).toBeDefined();
            packages[`node_modules/${name}`] = {
                version: version!,
                resolved: `https://registry.npmjs.org/${name}/-/${version}.tgz`,
                integrity: "sha512-ZmFrZQ==",
            };
        }
        const shrinkwrap = join(root, "npm-shrinkwrap.json");
        writeFileSync(shrinkwrap, JSON.stringify({
            name: "fixture",
            version: "0.0.0",
            lockfileVersion: 3,
            requires: true,
            packages,
        }));
        const sourceRoot = resolve(import.meta.dir, "..");
        const stagedSource = join(root, "source");
        for (const entry of [
            "dev/notes-preview", "clients", "config", "extensions", "src", "go", "packages/arc", "packages/notes", "packages/markdown-editor", "scripts/npm-launcher.sh",
            "index.ts", "tsconfig.json", "bunfig.toml", "package.json", "bun.lock",
        ]) {
            cpSync(join(sourceRoot, entry), join(stagedSource, entry), {
                recursive: true,
                filter: (path) => basename(path) !== "node_modules" && path !== join(sourceRoot, "go", "bin"),
            });
        }
        mkdirSync(join(stagedSource, "packages", "other"), { recursive: true });
        writeFileSync(join(stagedSource, "packages", "other", "index.ts"), "export {};\n");
        const built = run(["bun", builder, "1.2.3", root], {
            env: {
                ...process.env,
                VERA_NPM_SOURCE_ROOT: stagedSource,
                VERA_NPM_SHRINKWRAP_SOURCE: shrinkwrap,
            },
        });
        if (built.exitCode !== 0) {
            throw new Error(`npm package build failed: ${built.stderr?.toString() ?? ""}`);
        }
        const archive = built.stdout?.toString().trim() ?? "";
        expect(archive).toEndWith("nashaad-vera-1.2.3.tgz");

        const listing = run(["tar", "-tzf", archive]);
        expect(listing.exitCode).toBe(0);
        const entries = (listing.stdout?.toString() ?? "").split("\n").filter(Boolean);
        expect(entries).toContain("package/bin/vera");
        expect(entries).toContain("package/extensions/notes/editor.html");
        for (const platform of ["darwin", "linux"]) {
            for (const arch of ["arm64", "x64"]) {
                expect(entries).toContain(`package/go/bin/${platform}-${arch}/vera-sidecar-guard`);
            }
        }
        expect(entries).toContain("package/clients/cli/main.ts");
        expect(entries).toContain("package/packages/arc/package.json");
        expect(entries).toContain("package/packages/arc/src/index.ts");
        expect(entries).toContain("package/packages/arc/src/due.ts");
        expect(entries.some((entry) => entry.startsWith("package/packages/arc/test/"))).toBe(false);
        expect(entries.filter((entry) => entry.startsWith("package/packages/"))
            .every((entry) => entry === "package/packages/arc/package.json" || entry.startsWith("package/packages/arc/src/")
                || entry === "package/packages/notes/package.json" || entry === "package/packages/notes/LICENSE"
                || entry.startsWith("package/packages/notes/src/")))
            .toBe(true);
        expect(entries).toContain("package/extensions/mcp/extension.ts");
        expect(entries).toContain("package/src/core-extensions/web-search/extension.ts");
        expect(entries).toContain("package/src/core-extensions/web-search/search.ts");
        expect(entries).toContain("package/src/core-extensions/web-search/vera.extension.json");
        expect(entries).toContain("package/config/tui-themes.json");
        expect(entries).toContain("package/packages/notes/src/index.ts");
        expect(entries).toContain("package/packages/notes/package.json");
        expect(entries).toContain("package/packages/notes/LICENSE");
        expect(entries.filter((entry) => entry.startsWith("package/packages/notes/")).every(
            (entry) => entry.startsWith("package/packages/notes/src/")
                || entry === "package/packages/notes/package.json"
                || entry === "package/packages/notes/LICENSE",
        )).toBe(true);
        const editor = "package/node_modules/@corvines/markdown-editor/";
        expect(entries).toContain(`${editor}src/index.ts`);
        expect(entries).toContain(`${editor}package.json`);
        expect(entries).toContain(`${editor}LICENSE`);
        expect(entries.filter((entry) => entry.startsWith("package/node_modules/")).every(
            (entry) => entry.startsWith(`${editor}src/`)
                || entry === `${editor}package.json`
                || entry === `${editor}LICENSE`,
        )).toBe(true);
        expect(entries).toContain("package/npm-shrinkwrap.json");
        expect(entries.some((entry) => entry.startsWith("package/test/"))).toBe(false);
        expect(entries.some((entry) => entry.startsWith("package/scripts/"))).toBe(false);
        expect(entries).not.toContain("package/README.md");
        expect(entries).not.toContain("package/bun.lock");

        const extracted = run(["tar", "-xzf", archive, "-C", root]);
        expect(extracted.exitCode).toBe(0);
        const packageRoot = join(root, "package");
        const metadata = JSON.parse(
            readFileSync(join(packageRoot, "package.json"), "utf8"),
        ) as Record<string, unknown>;
        expect(metadata.name).toBe("@nashaad/vera");
        expect(metadata.version).toBe("1.2.3");
        expect(metadata.private).toBeUndefined();
        expect(metadata.bin).toEqual({ vera: "./bin/vera" });
        expect(metadata.exports).toEqual({
            ".": "./index.ts",
            "./notes-core": "./src/sdk/notes-core.ts",
        });
        expect(metadata.bundleDependencies).toEqual(["@corvines/markdown-editor"]);
        expect((metadata.dependencies as Record<string, string>)["@corvines/markdown-editor"]).toBe("0.1.0");
        for (const name of ["markdown-it", "dompurify", "highlight.js"]) {
            expect((metadata.dependencies as Record<string, string>)[name]).toMatch(/^\d+\.\d+\.\d+$/);
        }
        expect(metadata.engines).toEqual({ bun: ">=1.4.4" });
        expect(metadata.repository).toEqual({
            type: "git",
            url: "git+https://github.com/nashaad/vera.git",
        });
        expect((metadata.dependencies as Record<string, string>)["@opentui/core"])
            .toMatch(/^\d+\.\d+\.\d+$/);
        expect((metadata.dependencies as Record<string, string>).sharp).toBe("0.35.3");
        for (const name of [
            "@codemirror/commands",
            "@codemirror/lang-markdown",
            "@codemirror/language",
            "@lezer/markdown",
        ]) {
            expect((metadata.dependencies as Record<string, string>)[name]).toBe(
                packages[`node_modules/${name}`]?.version as string | undefined,
            );
        }
        expect(readFileSync(join(packageRoot, "VERSION"), "utf8")).toBe("1.2.3\n");
        expect(statSync(join(packageRoot, "bin", "vera")).mode & 0o111).not.toBe(0);

        const consumer = join(root, "consumer");
        mkdirSync(join(consumer, "node_modules", "@nashaad"), { recursive: true });
        symlinkSync(packageRoot, join(consumer, "node_modules", "@nashaad", "vera"));
        for (const name of ["marked", "diff"]) {
            symlinkSync(resolve(import.meta.dir, "..", "node_modules", name), join(packageRoot, "node_modules", name));
        }
        const entry = join(consumer, "entry.ts");
        writeFileSync(entry, 'export * from "@nashaad/vera/notes-core";\n');
        const bundle = await Bun.build({ entrypoints: [entry], target: "browser" });
        expect(bundle.success).toBe(true);
        const bundled = await bundle.outputs[0]!.text();
        const api = await import(`data:text/javascript;base64,${Buffer.from(bundled).toString("base64")}`);
        expect(Object.keys(api).sort()).toEqual([
            "MissingIdProvenanceError", "escapeStrayCarets", "liftIds", "merge3",
            "normalizePastedIds", "restoreIds",
        ].sort());
        expect(api.liftIds("Ahoy ^crow").text).toBe("Ahoy");
        for (const name of ["marked", "diff"]) rmSync(join(packageRoot, "node_modules", name));

        const validated = run(["bun", validator, archive, "1.2.3"]);
        expect(validated.exitCode).toBe(0);
        expect(JSON.parse(validated.stdout?.toString() ?? "{}").name)
            .toBe("@nashaad/vera");

        mkdirSync(join(packageRoot, "packages", "notes", "test"));
        writeFileSync(join(packageRoot, "packages", "notes", "test", "extra.ts"), "");
        const extraArchive = join(root, "extra.tgz");
        expect(run(["tar", "-czf", extraArchive, "-C", root, "package"]).exitCode).toBe(0);
        const rejected = run(["bun", validator, extraArchive, "1.2.3"]);
        expect(rejected.exitCode).not.toBe(0);
        expect(rejected.stderr?.toString()).toContain("unexpected Notes package entry: packages/notes/test");
        rmSync(join(packageRoot, "packages", "notes", "test"), { recursive: true });

        const otherPackage = join(packageRoot, "packages", "other");
        mkdirSync(otherPackage);
        writeFileSync(join(otherPackage, "index.ts"), "export {};\n");
        const altered = join(root, "altered.tgz");
        expect(run(["tar", "-czf", altered, "-C", root, "package"]).exitCode).toBe(0);
        const unexpected = run(["bun", validator, altered, "1.2.3"]);
        expect(unexpected.exitCode).not.toBe(0);
        expect(unexpected.stderr?.toString()).toContain("unexpected package entry");
        rmSync(otherPackage, { recursive: true });

        rmSync(join(packageRoot, "go", "bin", "darwin-arm64", "vera-sidecar-guard"));
        expect(run(["tar", "-czf", altered, "-C", root, "package"]).exitCode).toBe(0);
        const missingGuard = run(["bun", validator, altered, "1.2.3"]);
        expect(missingGuard.exitCode).not.toBe(0);
        expect(missingGuard.stderr?.toString()).toContain("missing runtime file: go/bin/darwin-arm64/vera-sidecar-guard");

        const placeholder = join(packageRoot, "go", "bin", "darwin-arm64", "vera-sidecar-guard");
        writeFileSync(placeholder, "placeholder");
        chmodSync(placeholder, 0o755);
        rmSync(join(packageRoot, "packages", "arc", "src", "index.ts"));
        expect(run(["tar", "-czf", altered, "-C", root, "package"]).exitCode).toBe(0);
        const missing = run(["bun", validator, altered, "1.2.3"]);
        expect(missing.exitCode).not.toBe(0);
        expect(missing.stderr?.toString()).toContain("missing runtime file: packages/arc/src/index.ts");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 60_000);

test("npm package builder rejects non-stable versions", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-npm-version-test-"));
    try {
        const result = run(["bun", builder, "1.2.3-rc.1", root], {
            env: { ...process.env, VERA_NPM_SOURCE_ROOT: resolve(import.meta.dir, "..") },
        });
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr?.toString() ?? "").toContain("invalid stable version");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
