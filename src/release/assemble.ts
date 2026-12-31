import { writeHelperStamp } from "../airlock/helper-version.ts";
import { buildNotesPage } from "./notes-page.ts";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { bundleRelease } from "./bundle.ts";
import { pruneWorkspaceDevelopmentDependencies } from "./dependencies.ts";
import { packedPageServerRoot } from "./layout.ts";
import { resolveOpenTuiExport } from "./opentui-path.ts";
import { verifyArcRuntime } from "./verify.ts";
import { writeOldEntryStandIn } from "../page-server/older-releases.ts";
import { writeSelfContainedWrappers } from "./wrappers.ts";

// Desktop and the shared UI install their own dependencies and stay out of the
// release until a released client uses them.
const EXCLUDED_CLIENT_DIRECTORIES = new Set(["desktop", "ui"]);

const RUNTIME_ENTRIES = [
    "clients",
    "config",
    "docs",
    "extensions",
    "packages/markdown-editor/src",
    "packages/markdown-editor/package.json",
    "packages/markdown-editor/LICENSE",
    "src",
    "index.ts",
    "package.json",
    "tsconfig.json",
    "bunfig.toml",
] as const;

const ARC_RUNTIME_ENTRIES = [
    "packages/arc/src",
    "packages/arc/package.json",
] as const;

export async function assembleRunnableRelease(
    releaseRoot: string,
    sourceRoot: string,
    platform: NodeJS.Platform = process.platform,
    bunPath: string = process.execPath,
    arch: string = process.arch,
): Promise<void> {
    if (!existsSync(packedPageServerRoot(releaseRoot))) {
        throw new Error(
            `Packed page server assets missing at ${packedPageServerRoot(releaseRoot)}`,
        );
    }
    copyRuntimeEntries(releaseRoot, sourceRoot, platform);
    writeHelperStamp(releaseRoot, sourceRoot);
    writeOldEntryStandIn(releaseRoot);
    buildNotesPage(sourceRoot, join(releaseRoot, "extensions", "notes", "editor.html"));
    // docs/site is the website build project, not reading material.
    rmSync(join(releaseRoot, "docs", "site"), { recursive: true, force: true });
    for (const entry of ARC_RUNTIME_ENTRIES) {
        const from = join(sourceRoot, entry);
        if (!existsSync(from)) throw new Error(`release runtime is missing ${from}`);
        if (platform === "win32") copyWindowsInto(from, join(releaseRoot, entry));
        else copyInto(from, join(releaseRoot, entry));
    }
    verifyArcRuntime(releaseRoot);
    const modules = join(sourceRoot, "node_modules");
    if (!existsSync(modules)) {
        throw new Error(
            `Release source has no node_modules at ${modules}. Run bun install.`,
        );
    }
    if (platform === "win32") {
        if (windowsPackageDirectory(modules, `@opentui/core-win32-${arch}`) === undefined) {
            throw new Error(`Release source has no Windows OpenTUI package for ${arch} in ${modules}. Run bun install on Windows.`);
        }
        const ripgrep = windowsPackageDirectory(modules, `@vscode/ripgrep-win32-${arch}`);
        if (ripgrep === undefined || !existsSync(join(ripgrep, "bin", "rg.exe"))) {
            throw new Error(`Release source has no Windows ripgrep package for ${arch} in ${modules}. Run bun install on Windows.`);
        }
        copyWindowsModules(modules, join(releaseRoot, "node_modules"));
    } else {
        copyInto(modules, join(releaseRoot, "node_modules"));
    }
    // An isolated install links the editor's dependencies only from its own node_modules.
    const editorModules = join(sourceRoot, "packages", "markdown-editor", "node_modules");
    if (existsSync(editorModules)) {
        const to = join(releaseRoot, "packages", "markdown-editor", "node_modules");
        if (platform === "win32") copyWindowsModules(editorModules, to);
        else copyInto(editorModules, to);
    }
    pruneWorkspaceDevelopmentDependencies(sourceRoot, releaseRoot);
    const parserWorker = resolveOpenTuiExport(releaseRoot, "./parser.worker");
    const parserSource = readFileSync(parserWorker, "utf8");
    if (!parserSource.includes('"web-tree-sitter/tree-sitter.wasm"')) {
        throw new Error(`Unexpected OpenTUI parser worker at ${parserWorker}`);
    }
    const wasmPath = relative(dirname(parserWorker), join(releaseRoot, "node_modules", "web-tree-sitter", "tree-sitter.wasm"))
        .split(sep).join("/");
    const wasmImport = wasmPath.startsWith(".") ? wasmPath : `./${wasmPath}`;
    writeFileSync(parserWorker, parserSource
        .replaceAll('"web-tree-sitter/tree-sitter.wasm"', JSON.stringify(wasmImport)));
    const sdkPackage = join(releaseRoot, "node_modules", "vera");
    mkdirSync(sdkPackage, { recursive: true });
    if (platform === "win32") copyWindowsInto(join(releaseRoot, "src"), sdkPackage);
    writeFileSync(join(sdkPackage, "package.json"), JSON.stringify({ name: "vera", type: "module", main: "index.ts" }));
    writeFileSync(join(sdkPackage, "index.ts"), 'export * from "../../index.ts";\n');
    if (platform === "win32") {
        cpSync(bunPath, join(releaseRoot, "bun.exe"));
        return;
    }
    symlinkSync("../../src/sdk", join(sdkPackage, "sdk"));
    buildArcClient(releaseRoot, sourceRoot, platform, arch);
    await bundleRelease(releaseRoot, sourceRoot);
    writeSelfContainedWrappers(releaseRoot);
}

export function buildArcClient(releaseRoot: string, sourceRoot: string, platform: NodeJS.Platform, arch: string): void {
    const goarch = arch === "x64" ? "amd64" : arch;
    if ((platform !== "darwin" && platform !== "linux") || (goarch !== "amd64" && goarch !== "arm64")) {
        throw new Error(`Unsupported vera-arc target: ${platform}/${arch}`);
    }
    const go = Bun.which("go");
    if (!go) throw new Error("Go 1.24 or newer is required to pack vera-arc; install Go and retry.");
    const result = Bun.spawnSync([go, "build", "-trimpath", "-ldflags=-s -w", "-o", join(releaseRoot, "vera-arc"), "./cmd/vera-arc"], {
        cwd: join(sourceRoot, "go"),
        env: { ...process.env, CGO_ENABLED: "0", GOOS: platform, GOARCH: goarch },
        stdout: "pipe",
        stderr: "pipe",
    });
    if (result.exitCode !== 0) throw new Error(`Failed to build vera-arc: ${result.stderr.toString().trim()}`);
}

export function copyRuntimeEntries(
    releaseRoot: string,
    sourceRoot: string,
    platform: NodeJS.Platform = process.platform,
): void {
    for (const entry of RUNTIME_ENTRIES) {
        const from = join(sourceRoot, entry);
        if (!existsSync(from)) {
            throw new Error(`Release source is missing ${entry} at ${from}`);
        }
        if (platform === "win32") {
            if (entry === "clients") copyWindowsClients(from, join(releaseRoot, entry));
            else copyWindowsInto(from, join(releaseRoot, entry));
            continue;
        }
        if (entry === "clients") copyClients(from, join(releaseRoot, entry));
        else copyInto(from, join(releaseRoot, entry));
    }
}

interface WindowsPackage {
    readonly name: string;
    readonly target: string;
}

// A standard Windows user cannot create symlinks and an isolated install's
// junctions are rejected by RedirectionGuard. Build one real package per name
// at the tree's top level instead, and nest a dependency only when its version
// differs from that flat choice or an ancestor already provides another version.
function copyWindowsModules(from: string, to: string): void {
    const entries: WindowsPackage[] = [];
    forEachWindowsPackage(from, (path) => {
        const pkg = readWindowsPackage(path);
        if (pkg !== undefined) entries.push(pkg);
    });
    const base = windowsPackageBase(entries);
    mkdirSync(to, { recursive: true });
    for (const pkg of base.values()) {
        copyWindowsPackage(pkg, join(to, ...pkg.name.split("/")), base, new Set());
    }
    const bin = join(from, ".bin");
    if (existsSync(bin)) copyWindowsTree(bin, join(to, ".bin"));
}

// Hoist every package reachable from the tree's entries to the top level, one
// version per name. Transitive dependencies then stay as shallow as direct ones.
function windowsPackageBase(entries: readonly WindowsPackage[]): Map<string, WindowsPackage> {
    const base = new Map<string, WindowsPackage>();
    const visited = new Set<string>();
    const pending = [...entries];
    for (let index = 0; index < pending.length; index++) {
        const pkg = pending[index]!;
        if (visited.has(pkg.target)) continue;
        visited.add(pkg.target);
        if (!base.has(pkg.name)) base.set(pkg.name, pkg);
        for (const dependency of windowsDependencies(pkg).values()) {
            if (!visited.has(dependency.target)) pending.push(dependency);
        }
    }
    return base;
}

function forEachWindowsPackage(root: string, visit: (path: string, fallback: string) => void): void {
    let names: string[];
    try {
        names = readdirSync(root);
    } catch {
        return;
    }
    for (const name of names) {
        if (name === ".bun" || name === ".bin" || name.startsWith(".old_modules")) continue;
        const path = join(root, name);
        if (!name.startsWith("@") || !isRealDirectory(path)) {
            visit(path, name);
            continue;
        }
        let children: string[];
        try {
            children = readdirSync(path);
        } catch {
            continue;
        }
        for (const child of children) visit(join(path, child), `${name}/${child}`);
    }
}

function isRealDirectory(path: string): boolean {
    try {
        const entry = lstatSync(path);
        return entry.isDirectory() && !entry.isSymbolicLink();
    } catch {
        return false;
    }
}

function addWindowsPackage(path: string, packages: Map<string, WindowsPackage>): void {
    const pkg = readWindowsPackage(path);
    if (pkg === undefined || packages.has(pkg.name)) return;
    packages.set(pkg.name, pkg);
}

function readWindowsPackage(path: string): WindowsPackage | undefined {
    let entry;
    try {
        entry = lstatSync(path);
    } catch {
        return undefined;
    }
    let target: string;
    if (entry.isSymbolicLink()) {
        try {
            target = realpathSync(path);
            if (!statSync(path).isDirectory()) return undefined;
        } catch {
            return undefined;
        }
    } else if (entry.isDirectory()) {
        target = realpathSync(path);
    } else {
        return undefined;
    }
    const name = windowsPackageName(target) ?? packageNameFromPath(path);
    if (name === undefined || foreignNativePackage(name)) return undefined;
    return { name, target };
}

function windowsPackageName(directory: string): string | undefined {
    try {
        const parsed: unknown = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
        const name = (parsed as Record<string, unknown>).name;
        return typeof name === "string" && name.length > 0 ? name : undefined;
    } catch {
        return undefined;
    }
}

function packageNameFromPath(path: string): string | undefined {
    const parts = path.split(/[\\/]/);
    const name = parts.at(-1);
    const parent = parts.at(-2);
    if (name === undefined || name.length === 0) return undefined;
    return parent?.startsWith("@") ? `${parent}/${name}` : name;
}

function copyWindowsPackage(
    pkg: WindowsPackage,
    to: string,
    base: ReadonlyMap<string, WindowsPackage>,
    active: ReadonlySet<string>,
    inherited: ReadonlyMap<string, string> = new Map(),
): void {
    if (active.has(pkg.target)) return;
    copyWindowsPackageFiles(pkg.target, to, active);
    const next = new Set(active).add(pkg.target);
    const own = new Map<string, WindowsPackage>();
    for (const dependency of windowsDependencies(pkg).values()) {
        if (next.has(dependency.target)) continue;
        const inheritedTarget = inherited.get(dependency.name);
        if (inheritedTarget === dependency.target) continue;
        const matchesBase = base.get(dependency.name)?.target === dependency.target;
        const shadowed = inheritedTarget !== undefined && inheritedTarget !== dependency.target;
        if (matchesBase && !shadowed) continue;
        own.set(dependency.name, dependency);
    }
    const visible = new Map(inherited);
    for (const [name, dependency] of own) visible.set(name, dependency.target);
    for (const [name, dependency] of own) {
        const nested = join(to, "node_modules", ...name.split("/"));
        if (existsSync(nested)) continue;
        copyWindowsPackage(dependency, nested, base, next, visible);
    }
}

function windowsDependencies(pkg: WindowsPackage): Map<string, WindowsPackage> {
    const dependencies = new Map<string, WindowsPackage>();
    const store = windowsStoreEntry(pkg.target);
    if (store !== undefined) {
        forEachWindowsPackage(join(store, "node_modules"), (path) => addWindowsPackage(path, dependencies));
    }
    // Node checks a package's own node_modules before the store entry's.
    const local = join(pkg.target, "node_modules");
    if (existsSync(local)) {
        const localDependencies = new Map<string, WindowsPackage>();
        forEachWindowsPackage(local, (path) => addWindowsPackage(path, localDependencies));
        for (const [name, dependency] of localDependencies) dependencies.set(name, dependency);
    }
    return dependencies;
}

function copyWindowsPackageFiles(from: string, to: string, active: ReadonlySet<string>): void {
    const real = realpathSync(from);
    if (active.has(real)) return;
    const next = new Set(active).add(real);
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
        // An isolated install keeps a package's links in its own node_modules;
        // windowsDependencies rebuilds that tree from the store instead.
        if (name === "node_modules") continue;
        copyWindowsTree(join(from, name), join(to, name), next);
    }
}

function windowsStoreEntry(target: string): string | undefined {
    const parts = target.split(sep);
    const index = parts.indexOf(".bun");
    if (index < 0 || parts[index + 1] === undefined || parts[index + 2] !== "node_modules") return undefined;
    return parts.slice(0, index + 2).join(sep);
}

function copyWindowsClients(from: string, to: string): void {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
        if (EXCLUDED_CLIENT_DIRECTORIES.has(name)) continue;
        copyWindowsInto(join(from, name), join(to, name));
    }
}

function copyWindowsInto(from: string, to: string): void {
    copyWindowsTree(from, to);
}

function copyWindowsTree(from: string, to: string, active: ReadonlySet<string> = new Set()): void {
    const entry = lstatSync(from);
    if (entry.isSymbolicLink()) {
        let target: string;
        try {
            target = realpathSync(from);
        } catch {
            return;
        }
        let info;
        try {
            info = statSync(from);
        } catch {
            return;
        }
        if (info.isDirectory()) {
            if (active.has(target)) return;
            const next = new Set(active).add(target);
            mkdirSync(to, { recursive: true });
            for (const name of readdirSync(target)) {
                copyWindowsTree(join(target, name), join(to, name), next);
            }
            return;
        }
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(target, to);
        return;
    }
    if (!entry.isDirectory()) {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
        return;
    }
    const real = realpathSync(from);
    if (active.has(real)) return;
    const next = new Set(active).add(real);
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
        copyWindowsTree(join(from, name), join(to, name), next);
    }
}

// Matches both a package directory and its mangled entry in the .bun store.
function foreignNativePackage(name: string): boolean {
    return /(?:^|\/)@opentui\/core-(?:darwin|linux)-[^/]+(?:\/|$)/.test(name)
        || /(?:^|\/)@img\/sharp(?:-libvips)?-(?:darwin|linux|linuxmusl)-[^/]+(?:\/|$)/.test(name)
        || /(?:^|\/)@opentui\+core-(?:darwin|linux)-[^/]+@[^/]*(?:\/|$)/.test(name)
        || /(?:^|\/)@img\+sharp(?:-libvips)?-(?:darwin|linux|linuxmusl)-[^/]+@[^/]*(?:\/|$)/.test(name);
}

function windowsPackageDirectory(modules: string, name: string): string | undefined {
    const direct = join(modules, ...name.split("/"));
    if (existsSync(direct)) return direct;
    const store = join(modules, ".bun");
    let entries: string[];
    try {
        entries = readdirSync(store);
    } catch {
        return undefined;
    }
    const mangled = name.split("/").join("+");
    for (const entry of entries) {
        if (!entry.startsWith(`${mangled}@`)) continue;
        const candidate = join(store, entry, "node_modules", ...name.split("/"));
        if (existsSync(candidate)) return candidate;
    }
    return undefined;
}

function copyClients(from: string, to: string): void {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
        if (EXCLUDED_CLIENT_DIRECTORIES.has(name)) continue;
        copyInto(join(from, name), join(to, name));
    }
}

function copyInto(from: string, to: string): void {
    mkdirSync(dirname(to), { recursive: true });
    if (process.platform === "darwin") {
        const cloned = Bun.spawnSync(["cp", "-Rc", from, to], {
            stdout: "pipe",
            stderr: "pipe",
        });
        if (cloned.exitCode === 0) return;
    }
    const copied = Bun.spawnSync(["cp", "-a", from, to], {
        stdout: "pipe",
        stderr: "pipe",
    });
    if (copied.exitCode === 0) return;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}
