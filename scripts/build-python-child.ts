#!/usr/bin/env bun

import { cp, mkdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const PACKAGE_ROOT = join(REPO_ROOT, "python", "vera");
const OUTPUT_DIRECTORY = join(PACKAGE_ROOT, "_bun");
const BUNDLED_AGENTS_DIRECTORY = "bundled-agents";

// Read through import.meta.dir, which is the bundle's own directory once the
// sources are rolled into one file.
const BESIDE_BUNDLE = [
    { from: join(REPO_ROOT, "src", "providers", "definitions"), to: "definitions" },
    { from: join(REPO_ROOT, "src", "skills", "bundled"), to: "bundled" },
    { from: join(REPO_ROOT, "src", "agents", "bundled"), to: BUNDLED_AGENTS_DIRECTORY },
] as const;

// Read through ../.. from a module under src/.
const BESIDE_OUTPUT = [
    { from: join(REPO_ROOT, "config"), to: "config" },
] as const;

// The bash parser loads these next to the module that asked for them.
const WASM = [
    "web-tree-sitter/tree-sitter.wasm",
    "tree-sitter-bash/tree-sitter-bash.wasm",
] as const;

export function pythonChildBuildConfig(entrypoint: string, outdir: string): Bun.BuildConfig {
    return {
        entrypoints: [entrypoint],
        target: "bun",
        outdir,
        naming: "child.js",
        define: {
            __VERA_BUNDLED_AGENTS_DIRECTORY__: JSON.stringify(BUNDLED_AGENTS_DIRECTORY),
        },
    };
}

export async function buildPythonChild(outputDirectory = OUTPUT_DIRECTORY): Promise<string> {
    // Two levels keep repo-root-relative reads inside the output directory.
    const bundleDirectory = join(outputDirectory, "src", "child");
    await rm(outputDirectory, { recursive: true, force: true });
    await mkdir(bundleDirectory, { recursive: true });
    const built = await Bun.build(pythonChildBuildConfig(join(PACKAGE_ROOT, "_child.ts"), bundleDirectory));
    if (!built.success) {
        const reasons = built.logs.map((log) => String(log)).join("\n");
        throw new Error(`cannot bundle the Python child:\n${reasons}`);
    }
    for (const directory of BESIDE_BUNDLE) {
        await cp(directory.from, join(bundleDirectory, directory.to), { recursive: true });
    }
    for (const directory of BESIDE_OUTPUT) {
        await cp(directory.from, join(outputDirectory, directory.to), { recursive: true });
    }
    for (const specifier of WASM) {
        const source = fileURLToPath(import.meta.resolve(specifier));
        await cp(source, join(bundleDirectory, basename(source)));
    }
    return join(bundleDirectory, "child.js");
}

if (import.meta.main) {
    const path = await buildPythonChild();
    console.log(path);
}
