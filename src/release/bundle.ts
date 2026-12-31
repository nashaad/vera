import { accessSync, constants, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildWithDiagnostics } from "./build-diagnostics.ts";
import { resolveOpenTuiExport, type OpenTuiExport } from "./opentui-path.ts";

export const RELEASE_EXECUTABLE_NAME = "vera-bin";

export function rewriteSharpSource(source: string, path: string): string | undefined {
    const name = basename(path);
    const marker = "createRequire(import.meta.url)";
    if (!source.includes(marker)) {
        if (name === "sharp.mjs" || name === "utility.mjs") throw new Error(`Sharp createRequire rewrite did not match ${path}`);
        return undefined;
    }
    const location = `__veraPathToFileURL(__veraJoin(__veraDirname(process.execPath), "node_modules", "sharp", "dist", ${JSON.stringify(name)})).href`;
    const imports = 'import { pathToFileURL as __veraPathToFileURL } from "node:url"; import { join as __veraJoin, dirname as __veraDirname } from "node:path"; import { readFileSync as __veraReadFile, realpathSync as __veraRealpath } from "node:fs";\n';
    // An isolated install keeps sharp's native package beside the real sharp directory, not at the top level.
    const helper = 'function __veraSharpNative(name) { const root = __veraJoin(__veraDirname(__veraRealpath(__veraJoin(__veraDirname(process.execPath), "node_modules", "sharp"))), name); const pkg = JSON.parse(__veraReadFile(__veraJoin(root, "package.json"), "utf8")); return __veraJoin(root, pkg.exports["./sharp.node"]); }\n';
    let nativeMatches = 0;
    const transformed = source.replaceAll(marker, `createRequire(${location})`)
        .replace(/require\(["'](@img\/sharp-[^/"']+)\/sharp\.node["']\)/g, (_match, nativeName: string) => {
            nativeMatches++;
            return `require(__veraSharpNative(${JSON.stringify(nativeName)}))`;
        });
    if (name === "sharp.mjs" && nativeMatches === 0) throw new Error(`Sharp native rewrite did not match ${path}`);
    return imports + helper + transformed;
}

export function rewriteTrashSource(source: string, path: string): string {
    const pattern = /new URL\('(macos-trash|windows-trash\.exe)', import\.meta\.url\)/;
    if (!pattern.test(source)) throw new Error(`Trash helper rewrite did not match ${path}`);
    return source.replace(pattern, "require('node:url').pathToFileURL(require('node:path').join(require('node:path').dirname(process.execPath), 'node_modules', 'trash', 'lib', '$1'))");
}

export function requireReleaseLoads(loaded: ReadonlySet<string>): void {
    for (const name of ["opentui:@opentui/core", "sharp:sharp.mjs", "sharp:utility.mjs", "trash:macos.js", "trash:windows.js"]) {
        if (!loaded.has(name)) throw new Error(`Release bundle did not load ${name}`);
    }
}

export function requireSeccompHelper(releaseRoot: string, platform: string, arch: string): void {
    if (platform !== "linux" || (arch !== "x64" && arch !== "arm64")) return;
    const path = join(releaseRoot, "node_modules", "@anthropic-ai", "sandbox-runtime", "vendor", "seccomp", arch, "apply-seccomp");
    try {
        accessSync(path, constants.X_OK);
    } catch {
        throw new Error(`Release seccomp helper is missing or not executable: ${path}`);
    }
}

export function requireOpenTuiExports(exports: readonly string[], path: string): void {
    if (exports.length === 0) throw new Error(`OpenTUI export scan found no exports in ${path}`);
}

export async function bundleRelease(releaseRoot: string, sourceRoot: string, entrypoint = join(sourceRoot, "scripts", "release-role-entry.ts")): Promise<void> {
    const fullRelease = entrypoint === join(sourceRoot, "scripts", "release-role-entry.ts");
    if (fullRelease) requireSeccompHelper(releaseRoot, process.platform, process.arch);
    const loaded = new Set<string>();
    const transpiler = new Bun.Transpiler({ loader: "js" });
    const tuiSubpaths = new Map<string, OpenTuiExport>([
        ["@opentui/core", "."],
        ["@opentui/core/testing", "./testing"],
    ]);
    const tuiExports = new Map<string, readonly string[]>();
    for (const [specifier, subpath] of tuiSubpaths) {
        const path = resolveOpenTuiExport(sourceRoot, subpath);
        const exports = transpiler.scan(readFileSync(path, "utf8")).exports;
        requireOpenTuiExports(exports, path);
        tuiExports.set(specifier, exports);
    }
    const tuiResolverPath = fileURLToPath(import.meta.resolve("./opentui-path.ts"));
    await buildWithDiagnostics({
        entrypoints: [entrypoint],
        root: sourceRoot,
        target: "bun",
        splitting: true,
        minify: { identifiers: true, syntax: false, whitespace: false },
        compile: {
            outfile: join(releaseRoot, RELEASE_EXECUTABLE_NAME),
            // Bun would read these from the folder Vera is started in, and a bunfig.toml can run code.
            autoloadDotenv: false,
            autoloadBunfig: false,
        },
        external: ["@img/sharp-*/sharp.node"],
        plugins: [{
            name: "opentui-release-path",
            setup(builder) {
                builder.onResolve({ filter: /^@opentui\/core(?:\/testing)?$/ }, (args) => ({
                    path: args.path,
                    namespace: "release-opentui",
                }));
                builder.onLoad({ filter: /.*/, namespace: "release-opentui" }, (args) => {
                    const exports = tuiExports.get(args.path);
                    const subpath = tuiSubpaths.get(args.path);
                    if (exports === undefined || subpath === undefined) throw new Error(`Unexpected OpenTUI import: ${args.path}`);
                    loaded.add(`opentui:${args.path}`);
                    return {
                        contents: `import { resolveOpenTuiExport } from ${JSON.stringify(tuiResolverPath)};\n`
                            + `const core = await import(require("node:url").pathToFileURL(resolveOpenTuiExport(require("node:path").dirname(process.execPath), ${JSON.stringify(subpath)})).href);\n`
                            + exports.map((name) => `export const ${name} = core.${name};`).join("\n"),
                        loader: "js",
                    };
                });
            },
        }, {
            name: "sharp-native-paths",
            setup(builder) {
                builder.onLoad({ filter: /node_modules\/sharp\/dist\/.*\.mjs$/ }, (args) => {
                    const transformed = rewriteSharpSource(readFileSync(args.path, "utf8"), args.path);
                    if (transformed === undefined) return;
                    loaded.add(`sharp:${basename(args.path)}`);
                    return { contents: transformed, loader: "js" };
                });
            },
        }, {
            name: "trash-helper-paths",
            setup(builder) {
                builder.onLoad({ filter: /node_modules\/trash\/lib\/(macos|windows)\.js$/ }, (args) => {
                    const source = readFileSync(args.path, "utf8");
                    const transformed = rewriteTrashSource(source, args.path);
                    loaded.add(`trash:${basename(args.path)}`);
                    return {
                        contents: transformed,
                        loader: "js",
                    };
                });
            },
        }],
    }, "Release compilation failed");
    if (fullRelease) requireReleaseLoads(loaded);
}
