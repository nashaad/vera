import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { DESKTOP_MANIFEST_FILENAME, parseDesktopManifest } from "../ui/src/extensions/manifest.ts";
import { releaseBuildId } from "../../src/release/build-id.ts";
import { DESKTOP_BUILD_ID_SYMBOL } from "./src/client-build.ts";
import { extensionFramePage } from "./extension-frame-page.ts";
import { EXTENSION_FRAME_FILE } from "./src/extension-frame-file.ts";
import { INCLUDED_EXTENSIONS, TASKS } from "./task-entries.ts";
import { PLUGIN_CATALOG } from "./src/plugin-catalog.ts";
import { checkBuildPaths } from "./check-build-paths.ts";
import { copyHostManifests } from "./host-manifests.ts";

const root = import.meta.dir;

function argument(name: string): string | undefined {
    const at = process.argv.indexOf(name);
    return at === -1 ? undefined : process.argv[at + 1];
}

// `--out <folder>` builds an app folder of its own; `--catalog-url <url>` fixes the extension catalog this build reads;
// `--build-id <id>` stamps the build the desktop compares with the installed release (default: this checkout's build id).
const appFolder = argument("--out") ?? root;
const catalogUrl = argument("--catalog-url");
const buildId = argument("--build-id") ?? sourceBuildId();
const out = join(appFolder, "dist");
if (appFolder !== root) {
    mkdirSync(appFolder, { recursive: true });
    writeFileSync(join(appFolder, "package.json"), JSON.stringify({ name: "vera-desktop-build", version: "0.0.0", type: "module", main: "dist/main.js" }));
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const define: Record<string, string> = {};
if (catalogUrl !== undefined) define.__VERA_CATALOG_URL__ = JSON.stringify(catalogUrl);
if (buildId !== undefined) define[DESKTOP_BUILD_ID_SYMBOL] = JSON.stringify(buildId);
const main = await Bun.build({
    entrypoints: [join(root, "src", "main.ts")],
    outdir: out,
    target: "node",
    format: "esm",
    external: ["electron"],
    naming: "[name].[ext]",
    define,
});
if (!main.success) fail(main.logs);

const cjsDefine = {
    "import.meta.dirname": "__veraBundleDir",
    "import.meta.dir": "__veraBundleDir",
    "import.meta.filename": "__veraBundleFile",
    "import.meta.path": "__veraBundleFile",
    "import.meta.url": "__veraBundleUrl",
    __VERA_DESKTOP_MANIFESTS_ONLY__: "true",
};
const cjsBanner = 'const __veraBundleDir = __dirname; const __veraBundleFile = __filename; const __veraBundleUrl = require("node:url").pathToFileURL(__filename).href;';

const preload = await Bun.build({
    entrypoints: [join(root, "src", "preload.ts")],
    outdir: out,
    target: "node",
    format: "cjs",
    external: ["electron"],
    naming: "[name].cjs",
});
if (!preload.success) fail(preload.logs);

const panelPreload = await Bun.build({
    entrypoints: [join(root, "src", "project-panel-preload.ts")],
    outdir: out,
    target: "node",
    format: "cjs",
    external: ["electron"],
    naming: "[name].cjs",
});
if (!panelPreload.success) fail(panelPreload.logs);

// Each task runs in a process of its own, from a bundle that main.js never loads.
async function bundleTask(entry: string, outdir: string, file: string): Promise<void> {
    const bundle = await Bun.build({ entrypoints: [entry], outdir, target: "node", format: "cjs", external: ["electron"], naming: file, define: cjsDefine, banner: cjsBanner });
    if (!bundle.success) fail(bundle.logs);
}
for (const task of TASKS) await bundleTask(task.entry, out, task.file);

// Desktop extensions that ship with the app, each a folder of the repository holding a vera.desktop.json. The
// manifest is copied to dist/extensions/<id>/, and each task's `main` (`<name>.cjs`) is bundled from `<name>.ts`
// in the same folder.
const TASK_MAIN = /^([A-Za-z0-9][A-Za-z0-9_-]*)\.cjs$/;
for (const folder of INCLUDED_EXTENSIONS) {
    const manifestFile = join(folder, DESKTOP_MANIFEST_FILENAME);
    const parsed = parseDesktopManifest(JSON.parse(readFileSync(manifestFile, "utf8")));
    if (!parsed.ok) fail([`${manifestFile}: ${parsed.reason}`]);
    const outdir = join(out, "extensions", parsed.manifest.id);
    mkdirSync(outdir, { recursive: true });
    copyFileSync(manifestFile, join(outdir, DESKTOP_MANIFEST_FILENAME));
    for (const task of parsed.manifest.tasks) {
        const name = TASK_MAIN.exec(task.main)?.[1];
        if (name === undefined) fail([`${manifestFile}: task "${task.id}" main "${task.main}" must be a <name>.cjs file in the extension folder.`]);
        await bundleTask(join(folder, `${name}.ts`), outdir, task.main);
    }
    for (const command of parsed.manifest.commands) {
        if (command.page === undefined) continue;
        const name = /^([A-Za-z0-9][A-Za-z0-9_-]*)\.js$/.exec(command.page)?.[1];
        if (name === undefined) fail([`${manifestFile}: page must be a <name>.js file in the extension folder.`]);
        const bundle = await Bun.build({ entrypoints: [join(folder, `${name}.ts`)], outdir, target: "browser", format: "iife", naming: command.page });
        if (!bundle.success) fail(bundle.logs);
    }
}

const rendererOut = join(out, "renderer");
const renderer = await Bun.build({
    entrypoints: [join(root, "..", "ui", "src", "main.tsx")],
    outdir: rendererOut,
    target: "browser",
    format: "esm",
    define: {
        "process.env.NODE_ENV": JSON.stringify("production"),
    },
    // Code grammars load on demand, each from its own chunk next to main.js.
    splitting: true,
    naming: { entry: "[name].[ext]", chunk: "chunks/[name]-[hash].[ext]", asset: "[name].[ext]" },
});
if (!renderer.success) fail(renderer.logs);

// The project panel is a second renderer entry with its own document and bundle. It loads no host
// code, and the main process admits only files under this folder in its session.
const panelOut = join(out, "panel");
const panel = await Bun.build({
    entrypoints: [join(root, "..", "ui", "src", "panel.tsx")],
    outdir: panelOut,
    target: "browser",
    format: "esm",
    define: {
        "process.env.NODE_ENV": JSON.stringify("production"),
    },
    splitting: true,
    naming: { entry: "[name].[ext]", chunk: "chunks/[name]-[hash].[ext]", asset: "[name].[ext]" },
});
if (!panel.success) fail(panel.logs);
const panelPage = join(root, "panel.html");
if (!existsSync(panelPage)) throw new Error(`Missing ${panelPage}`);
cpSync(panelPage, join(panelOut, "panel.html"));

// The highlighting worker is a separate local file because worker-src cannot load a blob or a data URL.
const workerEntry = Bun.resolveSync("@pierre/diffs/worker/worker-portable.js", import.meta.dir);
const diffWorker = await Bun.build({
    entrypoints: [workerEntry],
    outdir: rendererOut,
    target: "browser",
    format: "esm",
    minify: true,
    naming: "worker.js",
});
if (!diffWorker.success) fail(diffWorker.logs);

const themeBoot = await Bun.build({
    entrypoints: [join(root, "..", "ui", "src", "theme", "boot.ts")],
    outdir: rendererOut,
    target: "browser",
    format: "iife",
    naming: "theme-boot.js",
});
if (!themeBoot.success) fail(themeBoot.logs);

// The frame page carries the worker bootstrap as text, so extensions start with no file read in the frame.
const sandbox = join(root, "..", "ui", "src", "extensions", "sandbox");
const workerBoot = await Bun.build({
    entrypoints: [join(sandbox, "worker-main.ts")],
    target: "browser",
    format: "iife",
});
if (!workerBoot.success) fail(workerBoot.logs);
const frameBoot = await Bun.build({
    entrypoints: [join(sandbox, "frame-main.ts")],
    target: "browser",
    format: "iife",
    define: { __WORKER_SOURCE__: JSON.stringify(await workerBoot.outputs[0]!.text()) },
});
if (!frameBoot.success) fail(frameBoot.logs);
await Bun.write(join(rendererOut, EXTENSION_FRAME_FILE), extensionFramePage(await frameBoot.outputs[0]!.text()));

const index = join(root, "index.html");
if (!existsSync(index)) throw new Error(`Missing ${index}`);
cpSync(index, join(rendererOut, "index.html"));

// Bundled config code reads provider definitions from this folder.
cpSync(join(root, "..", "..", "src", "providers", "definitions"), join(out, "definitions"), { recursive: true });

// Catalog plugins ship beside the build, so Install works in an installed app
// with no checkout around it.
for (const folder of Object.values(PLUGIN_CATALOG)) {
    cpSync(
        join(root, "..", "..", "examples", "plugins", folder),
        join(out, "plugins", folder),
        { recursive: true },
    );
}

// Desktop extensions that ship with the app: one folder each, with its vera.desktop.json at the root.
const included = join(root, "extensions");
if (existsSync(included)) cpSync(included, join(out, "extensions"), { recursive: true });

for (const [source, destination] of [
    [join(root, "..", "..", "src", "core-extensions"), "core"],
    [join(root, "..", "..", "extensions"), "shipped"],
] as const) {
    copyHostManifests(source, join(out, "host-extension-manifests", destination));
}

checkBuildPaths(out, resolve(root, "..", ".."));

// The id a release packed from this checkout carries, so the installed-build check compares like with like.
function sourceBuildId(): string | undefined {
    try {
        return releaseBuildId(join(root, "..", ".."));
    } catch (error) {
        console.warn(`No desktop build id: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
    }
}

function fail(logs: readonly unknown[]): never {
    for (const log of logs) console.error(log);
    process.exit(1);
}
