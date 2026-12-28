import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import {
    packedPageServerRoot,
    RELEASE_PAGE_SERVER_NAME,
    RELEASE_CLI_NAME,
    RELEASE_HOST_NAME,
    RELEASE_SESSION_WORKER_NAME,
    RELEASE_SUPERVISOR_NAME,
    RELEASE_WORKER_NAME,
    releaseDirectory,
    veraShareRoot,
} from "./layout.ts";
import { OLD_PAGE_SERVER_BUNDLE_ENTRY, OLD_PAGE_SERVER_ENTRY, OLD_PAGE_SERVER_WRAPPER } from "../page-server/older-releases.ts";
import { readStampedRelease } from "./stamp.ts";

export const ARC_RUNTIME_FILES = [
    "packages/arc/package.json",
    "packages/arc/src/index.ts",
    "packages/arc/src/due.ts",
    "packages/arc/src/operation-names.ts",
    "packages/arc/src/operations.ts",
    "packages/arc/src/value-validation.ts",
] as const;

export const PAGE_SERVER_ASSET_FILES = [
    "index.html",
    "main.js",
    "styles.css",
    "build-id",
] as const;

const RELEASE_WRAPPERS = [
    RELEASE_CLI_NAME,
    RELEASE_HOST_NAME,
    RELEASE_WORKER_NAME,
    RELEASE_SESSION_WORKER_NAME,
    RELEASE_PAGE_SERVER_NAME,
    RELEASE_SUPERVISOR_NAME,
] as const;

const RUNTIME_ENTRIES = [
    "clients",
    "config",
    "docs",
    "extensions",
    "src",
    "index.ts",
    "package.json",
    "tsconfig.json",
    "bunfig.toml",
    "node_modules",
] as const;

export function digestPackedPageServer(directory: string): string {
    const hash = createHash("sha256");
    for (const name of PAGE_SERVER_ASSET_FILES) {
        hash.update(name);
        hash.update("\0");
        hash.update(readFileSync(join(directory, name)));
        hash.update("\0");
    }
    return `sha256:${hash.digest("hex")}`;
}

function fail(releaseRoot: string, detail: string): never {
    throw new Error(`Release at ${releaseRoot} failed verification: ${detail}`);
}

function requireEntry(releaseRoot: string, relative: string): void {
    const path = join(releaseRoot, relative);
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(path);
    } catch {
        fail(releaseRoot, `missing ${relative}`);
    }
    if (!stat.isFile() && !stat.isDirectory()) {
        fail(releaseRoot, `${relative} is not a file or directory`);
    }
}

function requireDirectory(releaseRoot: string, relative: string): void {
    const path = join(releaseRoot, relative);
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(path);
    } catch {
        fail(releaseRoot, `missing ${relative}`);
    }
    if (!stat.isDirectory()) {
        fail(releaseRoot, `${relative} is not a directory`);
    }
}

function requireRegularFile(releaseRoot: string, relative: string): void {
    const path = join(releaseRoot, relative);
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(path);
    } catch {
        fail(releaseRoot, `missing ${relative}`);
    }
    if (!stat.isFile()) {
        fail(releaseRoot, `${relative} is not a file`);
    }
}

export function verifyArcRuntime(releaseRoot: string): void {
    requireDirectory(releaseRoot, "packages");
    requireDirectory(releaseRoot, "packages/arc");
    requireDirectory(releaseRoot, "packages/arc/src");
    for (const path of ARC_RUNTIME_FILES) {
        requireRegularFile(releaseRoot, path);
    }
    for (const entry of readdirSync(join(releaseRoot, "packages"))) {
        if (entry !== "arc" && entry !== "notes" && entry !== "markdown-editor") fail(releaseRoot, `unexpected package ${entry}`);
    }
    for (const entry of readdirSync(join(releaseRoot, "packages", "arc"))) {
        if (entry !== "src" && entry !== "package.json") {
            fail(releaseRoot, `unexpected Arc package entry ${entry}`);
        }
    }
}

function verifyOptionalArcDirectory(releaseRoot: string): void {
    const path = join(releaseRoot, "packages", "arc");
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(path);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return;
        throw error;
    }
    if (!stat.isDirectory()) fail(releaseRoot, "packages/arc is not a directory");
    const location = relative(realpathSync(releaseRoot), realpathSync(path));
    if (location === "" || location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location)) {
        fail(releaseRoot, "packages/arc is outside the release");
    }
}

function requireExecutable(releaseRoot: string, name: string): void {
    const path = join(releaseRoot, name);
    let stat: ReturnType<typeof lstatSync>;
    try {
        stat = lstatSync(path);
    } catch {
        fail(releaseRoot, `missing executable ${name}`);
    }
    if (!stat.isFile()) {
        fail(releaseRoot, `${name} is not a file`);
    }
    if ((stat.mode & 0o111) === 0) {
        fail(releaseRoot, `${name} is not executable`);
    }
}

export function verifyPackedRelease(
    releaseRoot: string,
    prefix?: string,
    platform: NodeJS.Platform = process.platform,
): void {
    const manifest = readStampedRelease(releaseRoot);
    if (prefix !== undefined) {
        const expected = releaseDirectory(manifest.build_id, prefix);
        if (realpathSync(releaseRoot) !== realpathSync(expected)) {
            fail(
                releaseRoot,
                `must live at ${expected} under ${veraShareRoot(prefix)}`,
            );
        }
    }
    const pageServerRoot = packedPageServerRoot(releaseRoot);
    for (const name of PAGE_SERVER_ASSET_FILES) {
        requireRegularFile(releaseRoot, join("annex", name));
    }
    const stampedId = readFileSync(join(pageServerRoot, "build-id"), "utf8").trim();
    if (stampedId !== manifest.build_id) {
        fail(
            releaseRoot,
            `annex/build-id is ${stampedId}, manifest is ${manifest.build_id}`,
        );
    }
    const digest = digestPackedPageServer(pageServerRoot);
    if (digest !== manifest.asset_digest) {
        fail(
            releaseRoot,
            `annex digest is ${digest}, manifest is ${manifest.asset_digest}`,
        );
    }
    // Releases up to 0.1.0-alpha.4 have only the old page server names. Later ones have both.
    const hasPageServer = existsSync(join(releaseRoot, "src", "page-server"));
    if (platform === "win32") requireRegularFile(releaseRoot, "bun.exe");
    else {
        for (const name of RELEASE_WRAPPERS) {
            if (name === RELEASE_PAGE_SERVER_NAME && !hasPageServer) continue;
            requireExecutable(releaseRoot, name);
        }
        requireExecutable(releaseRoot, OLD_PAGE_SERVER_WRAPPER);
    }
    for (const entry of RUNTIME_ENTRIES) {
        requireEntry(releaseRoot, entry);
    }
    verifyOptionalArcDirectory(releaseRoot);
    requireRegularFile(releaseRoot, join("clients", "cli", "main.ts"));
    requireRegularFile(releaseRoot, join("clients", "host", "main.ts"));
    requireRegularFile(releaseRoot, join("clients", "host", "session-worker.ts"));
    if (hasPageServer) requireRegularFile(releaseRoot, join("src", "page-server", "main.ts"));
    requireRegularFile(releaseRoot, OLD_PAGE_SERVER_ENTRY);
    requireRegularFile(releaseRoot, join("docs", "index.md"));
    if (platform !== "win32") verifyWrapperPayloads(releaseRoot);
    if (existsSync(join(releaseRoot, "bundle"))) {
        for (const entry of [
            "clients/cli/main.js", "clients/host/main.js", "clients/host/session-worker.js",
            hasPageServer ? "src/page-server/main.js" : OLD_PAGE_SERVER_BUNDLE_ENTRY,
            "src/host/session-import-child.js",
            "src/model/model-details-worker.js",
            "extensions/voice/transcribe-worker.js",
            "src/host/worker/adapter.js", "src/host/worker/entry.js", "src/host/worker-supervisor.js",
            "tree-sitter.wasm",
        ]) {
            requireRegularFile(releaseRoot, join("bundle", entry));
        }
    }
}

function verifyWrapperPayloads(releaseRoot: string): void {
    if (readFileSync(join(releaseRoot, RELEASE_CLI_NAME), "utf8").includes("vera-bin")) {
        requireExecutable(releaseRoot, "vera-bin");
        if (readFileSync(join(releaseRoot, RELEASE_CLI_NAME), "utf8").includes("$here/vera-arc")) {
            requireExecutable(releaseRoot, "vera-arc");
        }
    }
}
