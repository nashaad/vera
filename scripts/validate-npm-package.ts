#!/usr/bin/env bun

import {
    lstatSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { sidecarGuardRelativePath } from "../src/sidecar-guard-path.ts";

const PACKAGE_NAME = "@nashaad/vera";
const REPOSITORY_URL = "git+https://github.com/nashaad/vera.git";
const STABLE_VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const ALLOWED_ROOTS = new Set([
    "VERSION",
    "bin",
    "bunfig.toml",
    "clients",
    "config",
    "extensions",
    "go",
    "index.ts",
    "node_modules",
    "npm-shrinkwrap.json",
    "package.json",
    "packages",
    "src",
    "tsconfig.json",
]);

const BUNDLED_PACKAGES = ["@corvines/markdown-editor"];
const BUNDLED_FILES = ["src", "package.json", "LICENSE"];

function bundledEntryAllowed(relative: string): boolean {
    for (const name of BUNDLED_PACKAGES) {
        const prefix = `node_modules/${name}`;
        if (`${prefix}/`.startsWith(relative)) return true;
        if (!relative.startsWith(`${prefix}/`)) continue;
        const rest = relative.slice(prefix.length + 1).split("/").filter(Boolean);
        if (rest[0] === "src") return true;
        return rest.length === 1 && BUNDLED_FILES.includes(rest[0]!);
    }
    return false;
}

const GUARD_PATHS = ["darwin", "linux"].flatMap((platform) =>
    ["arm64", "x64"].map((arch) => sidecarGuardRelativePath(platform, arch)));
const GUARD_ENTRIES = new Set([
    "go", "go/bin", ...GUARD_PATHS,
    ...GUARD_PATHS.map((path) => path.slice(0, path.lastIndexOf("/"))),
]);

function fail(message: string): never {
    console.error(`vera npm package validation: ${message}`);
    process.exit(1);
}

function run(command: string[]): string {
    const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" });
    if (result.exitCode !== 0) {
        if (result.stderr !== undefined) process.stderr.write(result.stderr);
        fail(`command failed: ${command.join(" ")}`);
    }
    return result.stdout?.toString() ?? "";
}

function rejectSymlinks(path: string): void {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) fail(`package contains a symlink: ${path}`);
    if (!stat.isDirectory()) return;
    for (const entry of readdirSync(path)) rejectSymlinks(join(path, entry));
}

const [archiveArgument, expectedVersion] = Bun.argv.slice(2);
if (archiveArgument === undefined || expectedVersion === undefined) {
    fail("usage: scripts/validate-npm-package.ts <package.tgz> <version>");
}
if (!STABLE_VERSION.test(expectedVersion)) fail(`invalid stable version: ${expectedVersion}`);
const archive = resolve(archiveArgument);

const entries = run(["tar", "-tzf", archive]).split("\n").filter(Boolean);
if (entries.length === 0) fail("package archive is empty");
for (const entry of entries) {
    if (!entry.startsWith("package/")) fail(`entry is outside package/: ${entry}`);
    const relative = entry.slice("package/".length);
    if (relative === "") continue;
    const root = relative.split("/", 1)[0]!;
    if (!ALLOWED_ROOTS.has(root)) fail(`unexpected package root: ${root}`);
    if (relative.split("/").includes("..")) fail(`unsafe package path: ${entry}`);
    if (root === "go" && !GUARD_ENTRIES.has(relative.replace(/\/$/, ""))) {
        fail(`unexpected package entry: ${relative}`);
    }
    if (root === "node_modules" && !bundledEntryAllowed(relative)) {
        fail(`unexpected bundled entry: ${relative}`);
    }
    if (root === "packages") {
        const parts = relative.split("/").filter(Boolean);
        if (parts.length > 1 && parts[1] !== "arc" && parts[1] !== "notes") fail(`unexpected package entry: ${relative}`);
        if (parts[1] === "arc") {
            if (parts.length > 2 && parts[2] !== "src" && parts[2] !== "package.json") {
                fail(`unexpected Arc package entry: ${relative}`);
            }
            if (parts[2] === "package.json" && parts.length > 3) fail(`unexpected Arc package entry: ${relative}`);
        }
        if (parts[1] === "notes") {
            if (parts.length > 2 && parts[2] !== "src" && parts[2] !== "package.json" && parts[2] !== "LICENSE") {
                fail(`unexpected Notes package entry: ${relative}`);
            }
            if ((parts[2] === "package.json" || parts[2] === "LICENSE") && parts.length > 3) {
                fail(`unexpected Notes package entry: ${relative}`);
            }
        }
    }
}

const detailLines = run(["tar", "-tvzf", archive]).split("\n").filter(Boolean);
for (const detail of detailLines) {
    if (detail.startsWith("d") || detail.startsWith("-")) continue;
    fail("package archive contains a link or unsupported entry type");
}

const temporary = mkdtempSync(join(tmpdir(), "vera-npm-validate-"));
try {
    run(["tar", "-xzf", archive, "-C", temporary]);
    const root = join(temporary, "package");
    rejectSymlinks(root);
    for (const path of [
        ...GUARD_PATHS,
        "packages/arc/package.json",
        "packages/arc/src/index.ts",
        "packages/arc/src/due.ts",
        "packages/arc/src/operation-names.ts",
        "packages/arc/src/operations.ts",
        "packages/arc/src/value-validation.ts",
        ...BUNDLED_PACKAGES.flatMap((name) => [
            `node_modules/${name}/package.json`,
            `node_modules/${name}/src/index.ts`,
            `node_modules/${name}/LICENSE`,
        ]),
    ]) {
        let stat: ReturnType<typeof statSync>;
        try {
            stat = statSync(join(root, path));
        } catch {
            fail(`missing runtime file: ${path}`);
        }
        if (!stat.isFile()) fail(`runtime entry is not a file: ${path}`);
        if (GUARD_PATHS.includes(path) && (stat.size === 0 || (stat.mode & 0o111) === 0)) {
            fail(`sidecar guard is empty or not executable: ${path}`);
        }
    }

    const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
        bin?: Record<string, string>;
        repository?: { type?: string; url?: string };
        dependencies?: Record<string, string>;
        bundleDependencies?: string[];
        engines?: Record<string, string>;
        os?: string[];
        cpu?: string[];
        private?: boolean;
    };
    if (metadata.name !== PACKAGE_NAME) fail(`wrong package name: ${metadata.name}`);
    if (metadata.version !== expectedVersion) fail(`wrong package version: ${metadata.version}`);
    if (metadata.private !== undefined) fail("published package must not have private metadata");
    if (metadata.bin?.vera !== "./bin/vera") fail("wrong Vera bin target");
    if (metadata.repository?.type !== "git" || metadata.repository.url !== REPOSITORY_URL) {
        fail("repository metadata does not match the release repository");
    }
    if (metadata.engines?.bun !== ">=1.4.4") fail("wrong Bun engine boundary");
    if (JSON.stringify(metadata.os) !== JSON.stringify(["darwin", "linux"])) {
        fail("wrong OS boundary");
    }
    if (JSON.stringify(metadata.cpu) !== JSON.stringify(["arm64", "x64"])) {
        fail("wrong CPU boundary");
    }
    if (metadata.dependencies === undefined || Object.keys(metadata.dependencies).length === 0) {
        fail("runtime dependencies are missing");
    }
    if (JSON.stringify(metadata.bundleDependencies) !== JSON.stringify(BUNDLED_PACKAGES)) {
        fail("bundled dependencies do not match the bundled packages");
    }
    for (const name of BUNDLED_PACKAGES) {
        const bundledManifest = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")) as {
            version?: string;
            dependencies?: unknown;
            peerDependencies?: unknown;
        };
        if (bundledManifest.version !== metadata.dependencies[name]) fail(`bundled package version does not match: ${name}`);
        if (bundledManifest.dependencies !== undefined || bundledManifest.peerDependencies !== undefined) {
            fail(`bundled package declares its own dependencies: ${name}`);
        }
    }
    for (const [name, version] of Object.entries(metadata.dependencies)) {
        if (!STABLE_VERSION.test(version)) fail(`dependency is not exact registry semver: ${name}@${version}`);
    }

    const shrinkwrap = JSON.parse(
        readFileSync(join(root, "npm-shrinkwrap.json"), "utf8"),
    ) as {
        name?: string;
        version?: string;
        lockfileVersion?: number;
        packages?: Record<string, {
            name?: string;
            version?: string;
            resolved?: string;
            integrity?: string;
            inBundle?: boolean;
            dependencies?: Record<string, string>;
        }>;
    };
    if (shrinkwrap.name !== PACKAGE_NAME || shrinkwrap.version !== expectedVersion) {
        fail("shrinkwrap identity does not match the package");
    }
    if (shrinkwrap.lockfileVersion !== 3 || shrinkwrap.packages === undefined) {
        fail("npm shrinkwrap must use lockfile version 3");
    }
    const shrinkwrapRoot = shrinkwrap.packages[""];
    if (shrinkwrapRoot?.name !== PACKAGE_NAME || shrinkwrapRoot.version !== expectedVersion) {
        fail("shrinkwrap root does not match the package");
    }
    if (JSON.stringify(shrinkwrapRoot.dependencies) !== JSON.stringify(metadata.dependencies)) {
        fail("shrinkwrap root dependencies do not match package.json");
    }
    for (const name of Object.keys(metadata.dependencies)) {
        if (shrinkwrap.packages[`node_modules/${name}`] === undefined) {
            fail(`shrinkwrap is missing direct dependency: ${name}`);
        }
    }
    for (const [path, locked] of Object.entries(shrinkwrap.packages)) {
        if (path === "") continue;
        if (!path.startsWith("node_modules/")) fail(`unexpected shrinkwrap package path: ${path}`);
        const bundledPackage = BUNDLED_PACKAGES.includes(path.slice("node_modules/".length));
        if ((locked.inBundle === true) !== bundledPackage) fail(`unexpected bundle state at ${path}`);
        if (bundledPackage) {
            if (locked.version !== metadata.dependencies[path.slice("node_modules/".length)]) {
                fail(`bundled shrinkwrap version does not match at ${path}`);
            }
            continue;
        }
        if (locked.version !== undefined && !STABLE_VERSION.test(locked.version)) {
            fail(`non-registry shrinkwrap version at ${path}: ${locked.version}`);
        }
        if (locked.resolved === undefined || !locked.resolved.startsWith("https://registry.npmjs.org/")) {
            fail(`non-npm shrinkwrap source at ${path}: ${locked.resolved}`);
        }
        if (locked.integrity === undefined || !locked.integrity.startsWith("sha512-")) {
            fail(`missing shrinkwrap integrity at ${path}`);
        }
    }

    if (readFileSync(join(root, "VERSION"), "utf8") !== `${expectedVersion}\n`) {
        fail("VERSION does not match package.json");
    }
    if ((statSync(join(root, "bin", "vera")).mode & 0o111) === 0) {
        fail("Vera launcher is not executable");
    }

    const integrity = `sha512-${createHash("sha512")
        .update(readFileSync(archive))
        .digest("base64")}`;
    console.log(JSON.stringify({
        name: PACKAGE_NAME,
        version: expectedVersion,
        integrity,
        files: entries.length,
        dependencies: Object.keys(metadata.dependencies).length,
        lockedPackages: Object.keys(shrinkwrap.packages).length - 1,
    }));
} finally {
    rmSync(temporary, { recursive: true, force: true });
}
