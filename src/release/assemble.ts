import { buildNotesPage } from "./notes-page.ts";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { bundleRelease } from "./bundle.ts";
import { pruneWorkspaceDevelopmentDependencies } from "./dependencies.ts";
import { packedAnnexRoot } from "./layout.ts";
import { resolveOpenTuiExport } from "./opentui-path.ts";
import { verifyArcRuntime } from "./verify.ts";
import { writeSelfContainedWrappers } from "./wrappers.ts";

// Desktop and the shared UI install their own dependencies and stay out of the
// release until a released client uses them.
const EXCLUDED_CLIENT_DIRECTORIES = new Set(["desktop", "ui"]);

const RUNTIME_ENTRIES = [
    "clients",
    "config",
    "docs",
    "extensions",
    "packages/notes/src",
    "packages/notes/package.json",
    "packages/notes/LICENSE",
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
    if (!existsSync(packedAnnexRoot(releaseRoot))) {
        throw new Error(
            `Packed annex assets missing at ${packedAnnexRoot(releaseRoot)}`,
        );
    }
    copyRuntimeEntries(releaseRoot, sourceRoot, platform);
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
    if (platform === "win32" && !existsSync(join(modules, "@opentui", `core-win32-${arch}`))) {
        throw new Error(`Release source has no Windows OpenTUI package for ${arch} in ${modules}. Run bun install on Windows.`);
    }
    if (platform === "win32" && !existsSync(join(modules, "@vscode", `ripgrep-win32-${arch}`, "bin", "rg.exe"))) {
        throw new Error(`Release source has no Windows ripgrep package for ${arch} in ${modules}. Run bun install on Windows.`);
    }
    if (platform === "win32") copyWindowsModules(modules, join(releaseRoot, "node_modules"));
    else
    copyInto(modules, join(releaseRoot, "node_modules"));
    // An isolated install links the editor's dependencies only from its own node_modules.
    const editorModules = join(sourceRoot, "packages", "markdown-editor", "node_modules");
    if (existsSync(editorModules)) {
        const to = join(releaseRoot, "packages", "markdown-editor", "node_modules");
        if (platform === "win32") copyWindowsInto(editorModules, to);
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

function copyWindowsModules(from: string, to: string): void {
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, {
        recursive: true,
        dereference: true,
        filter: (path) => {
            const name = path.slice(from.length).replaceAll("\\", "/");
            return !/^\/@opentui\/core-(?:darwin|linux)-[^/]+$/.test(name)
                && !/^\/@img\/sharp(?:-libvips)?-(?:darwin|linux|linuxmusl)-[^/]+$/.test(name);
        },
    });
}

function copyWindowsClients(from: string, to: string): void {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
        if (EXCLUDED_CLIENT_DIRECTORIES.has(name)) continue;
        copyWindowsInto(join(from, name), join(to, name));
    }
}

function copyWindowsInto(from: string, to: string): void {
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true, dereference: true });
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
