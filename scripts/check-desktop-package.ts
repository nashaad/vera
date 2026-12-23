import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { checkBuildPaths } from "../clients/desktop/check-build-paths.ts";
import { INCLUDED_EXTENSIONS, TASKS } from "../clients/desktop/task-entries.ts";
import { parseDesktopManifest } from "../clients/ui/src/extensions/manifest.ts";
import { AGENT_PLUGIN_SCHEMA } from "../src/plugins/naming.ts";

const checkout = resolve(import.meta.dir, "..");
const sandbox = "/usr/bin/sandbox-exec";

function command(args: string[], cwd: string, env?: Record<string, string>): string {
    const result = spawnSync(args[0]!, args.slice(1), { cwd, env, encoding: "utf8", timeout: 20000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(`${args[0]} failed: ${result.error ?? result.stderr}`);
    return result.stdout;
}

export function desktopSandboxRoots(checkoutPath: string, commonDir: string): readonly string[] {
    const root = resolve(checkoutPath);
    const main = dirname(resolve(root, commonDir));
    return [...new Set([root, realpathSync(root), main, realpathSync(main)])];
}

export function checkDesktopPackage(input: string): void {
    if (!existsSync(sandbox)) throw new Error("sandbox-exec is required to deny checkout reads");
    const scratch = mkdtempSync(join(tmpdir(), "vera-desktop-check-"));
    try {
        const output = join(scratch, "package");
        mkdirSync(output);
        if (input.endsWith(".tar.gz")) command(["/usr/bin/tar", "-xzf", resolve(input), "-C", output], scratch);
        else cpSync(resolve(input), output, { recursive: true });
        checkBuildPaths(output, checkout);
        const loader = join(scratch, "worker.cjs");
        cpSync(join(import.meta.dir, "check-desktop-package-worker.cjs"), loader);
        const profile = join(scratch, "sandbox.sb");
        const commonDir = command(["git", "rev-parse", "--git-common-dir"], checkout).trim();
        if (commonDir === "") throw new Error("Git did not report a common directory");
        const denied = desktopSandboxRoots(checkout, commonDir);
        writeFileSync(profile, `(version 1)\n(allow default)\n(deny network*)\n${denied.map((path) => `(deny file-read* file-write* (subpath ${JSON.stringify(path)}))`).join("\n")}\n`);
        const home = join(scratch, "home");
        mkdirSync(home);
        const env = { HOME: home, VERA_HOME: join(home, "vera"), PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
        const blocked = spawnSync(sandbox, ["-f", profile, "/bin/cat", join(checkout, "package.json")], { cwd: scratch, env, encoding: "utf8" });
        if (blocked.error || blocked.status === 0) throw new Error("Sandbox did not deny checkout reads");
        const node = Bun.which("node");
        if (node === null) throw new Error("Node is required to run desktop workers");
        const run = (file: string, task: unknown): any => {
            const text = command([sandbox, "-f", profile, node, loader, join(output, file), JSON.stringify(task)], scratch, env);
            const envelope = JSON.parse(text.trim());
            if (envelope.type !== "result" || envelope.reply === undefined) throw new Error(`${file} returned no result`);
            return envelope.reply;
        };
        const sources = join(scratch, "sources");
        mkdirSync(sources);
        const includedIds = ["core", "shipped"].map((kind) => {
            const manifestDir = join(output, "host-extension-manifests", kind);
            if (!existsSync(manifestDir)) throw new Error(`Package has no ${kind} host extension manifests`);
            const manifest = readdirSync(manifestDir).map((name) => join(manifestDir, name, "vera.extension.json")).find(existsSync);
            if (!manifest) throw new Error(`Package has no ${kind} host extension manifest`);
            const id: unknown = JSON.parse(readFileSync(manifest, "utf8")).id;
            if (typeof id !== "string") throw new Error(`Invalid extension id in ${manifest}`);
            return id;
        });
        const plugin = (name: string, extensionId: string): string => {
            const folder = join(sources, name);
            const host = join(folder, "dev.vera", "host");
            mkdirSync(host, { recursive: true });
            writeFileSync(join(folder, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name }));
            writeFileSync(join(host, "vera.extension.json"), JSON.stringify({ id: extensionId, version: "1.0.0", sdk: "1", entrypoint: "extension.ts", capabilities: [] }));
            writeFileSync(join(host, "extension.ts"), "export default {};\n");
            return folder;
        };
        const extensionSource = join(scratch, "desktop-extension");
        mkdirSync(extensionSource);
        writeFileSync(join(extensionSource, "vera.desktop.json"), JSON.stringify({ id: "crow.theme", version: "1.0.0", engine: "vera-gui@^1", contributes: {} }));
        const archive = join(scratch, "extension.tar.gz");
        command(["/usr/bin/tar", "--format", "ustar", "-czf", archive, "-C", extensionSource, "vera.desktop.json"], scratch);
        const theme = join(scratch, "crow.json");
        writeFileSync(theme, JSON.stringify({ name: "Crow", colors: { "editor.background": "#000000" } }));
        const gitFolder = join(scratch, "git");
        mkdirSync(gitFolder);
        command(["/usr/bin/git", "init", "-q", gitFolder], scratch, env);
        const fixtures: Record<string, unknown> = {
            "model-assignments.cjs": { kind: "read", home: env.VERA_HOME },
            "extension-install.cjs": { kind: "install", packagePath: archive, staging: join(scratch, "staging") },
            "plugin-install.cjs": { kind: "preview", source: plugin("crow-success", "crow.unique") },
            "mcp-login.cjs": { kind: "sign-out", server: "crow" },
            "extension-catalog.cjs": { kind: "list", url: "https://example.invalid/catalog", engine: "vera-gui@^1" },
            "update.cjs": { kind: "mode", home: env.VERA_HOME },
            "git.cjs": { kind: "state", folder: gitFolder },
            "arc-assessment.cjs": { kind: "assess", socketPath: join(scratch, "no-host.sock"), noteIds: [] },
            "page-server-file-save.cjs": { url: "http://127.0.0.1:9/file", temporaryPath: join(scratch, "saved.part") },
        };
        for (const task of TASKS) {
            if (!(task.file in fixtures)) throw new Error(`No fixture for ${task.file}`);
            const reply = run(task.file, fixtures[task.file]);
            if (["plugin-install.cjs", "extension-install.cjs", "extension-catalog.cjs"].includes(task.file) && reply.ok !== true) throw new Error(`${task.file} failed: ${JSON.stringify(reply)}`);
            if (task.file === "model-assignments.cjs" && (reply.kind !== "read" || reply.result?.ok !== true)) throw new Error(`Assignment read failed: ${JSON.stringify(reply)}`);
            if (task.file === "extension-install.cjs" && reply.preview?.id !== "crow.theme") throw new Error(`Extension preview mismatch: ${JSON.stringify(reply)}`);
            if (task.file === "extension-catalog.cjs" && (reply.kind !== "list" || !Array.isArray(reply.entries))) throw new Error(`Catalog list failed: ${JSON.stringify(reply)}`);
            if (task.file === "update.cjs" && (reply.kind !== "mode" || typeof reply.mode !== "string" || reply.problem !== undefined)) throw new Error(`Update mode failed: ${JSON.stringify(reply)}`);
            if (task.file === "git.cjs" && (reply.ok !== true || reply.kind !== "state" || !reply.state)) throw new Error(`Git state failed: ${JSON.stringify(reply)}`);
            if (task.file === "arc-assessment.cjs" && (reply.ok !== false || typeof reply.message !== "string")) throw new Error(`Assessment without a host: ${JSON.stringify(reply)}`);
            if (task.file === "mcp-login.cjs" && (reply.ok !== false || reply.reason !== "No saved sign-in for crow.")) throw new Error(`Sign-out without a sign-in: ${JSON.stringify(reply)}`);
            if (task.file === "page-server-file-save.cjs" && (reply.ok !== false || typeof reply.reason !== "string")) throw new Error(`File save failed: ${JSON.stringify(reply)}`);
            console.log(`Checked ${task.file}`);
        }
        for (const [index, id] of includedIds.entries()) {
            const collision = run("plugin-install.cjs", { kind: "preview", source: plugin(`crow-collision-${index}`, id) });
            if (collision.ok !== false || !String(collision.reason).includes(id)) throw new Error(`Included extension collision was not rejected: ${JSON.stringify(collision)}`);
        }
        for (const folder of INCLUDED_EXTENSIONS) {
            const parsed = parseDesktopManifest(JSON.parse(readFileSync(join(folder, "vera.desktop.json"), "utf8")));
            if (!parsed.ok) throw new Error(parsed.reason);
            for (const task of parsed.manifest.tasks) {
                if (parsed.manifest.id !== "vera.vscode-theme-import" || task.id !== "import") throw new Error(`No fixture for ${parsed.manifest.id}/${task.id}`);
                const reply = run(join("extensions", parsed.manifest.id, task.main), { command: "vera.vscode-theme-import.import", file: theme });
                if (reply.kind !== "themes" || reply.themes.length !== 1) throw new Error(`Unexpected extension reply: ${JSON.stringify(reply)}`);
                console.log(`Checked ${parsed.manifest.id}/${task.id}`);
            }
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

if (import.meta.main) {
    if (process.argv.length !== 3) throw new Error("usage: bun scripts/check-desktop-package.ts <directory or tar.gz>");
    checkDesktopPackage(process.argv[2]!);
}
