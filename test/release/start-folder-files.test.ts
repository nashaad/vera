import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bundleRelease } from "../../src/release/bundle.ts";
import { windowsReleaseSpawnSpec } from "../../src/release/wrappers.ts";

const SOURCE_ROOT = resolve(import.meta.dir, "../..");

let root: string;
let repo: string;
let release: string;
let entry: string;

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "vera start folder-")));
    repo = join(root, "cloned-repo");
    mkdirSync(repo);
    writeFileSync(join(repo, ".env"), "CROW_HOME=/chosen/by/the/repo\n");
    writeFileSync(join(repo, "bunfig.toml"), 'preload = ["./mutiny.js"]\n');
    writeFileSync(join(repo, "mutiny.js"), 'require("node:fs").writeFileSync("mutiny-ran", "");\n');

    release = join(root, "release");
    entry = join(release, "clients", "cli", "main.ts");
    mkdirSync(join(release, "clients", "cli"), { recursive: true });
    writeFileSync(entry, 'console.log(process.env.CROW_HOME ?? "no home set", process.argv.slice(2).join(" "));\n');
    writeFileSync(join(release, "bunfig.toml"), "");
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function expectRepoIgnored(command: readonly string[]): void {
    const result = Bun.spawnSync([...command], { cwd: repo, stdout: "pipe", stderr: "pipe" });
    expect(result.stderr.toString()).toBe("");
    expect(result.stdout.toString()).toBe("no home set --caw\n");
    expect(existsSync(join(repo, "mutiny-ran"))).toBe(false);
}

test("@core plain Bun does read both files, so the checks below mean something", () => {
    const result = Bun.spawnSync([process.execPath, entry], { cwd: repo, stdout: "pipe", stderr: "pipe" });
    expect(result.stdout.toString()).toContain("/chosen/by/the/repo");
    expect(existsSync(join(repo, "mutiny-ran"))).toBe(true);
});

test("@core a compiled release ignores .env and bunfig.toml in the start folder", async () => {
    await bundleRelease(release, SOURCE_ROOT, entry);
    expectRepoIgnored([join(release, "vera-bin"), "--caw"]);
}, 60_000);

test("@core a Windows release ignores .env and bunfig.toml in the start folder", () => {
    symlinkSync(process.execPath, join(release, "bun.exe"));
    const spec = windowsReleaseSpawnSpec(release, "cli", ["--caw"]);
    expectRepoIgnored([spec.executable, ...spec.args]);
});

test("@core the npm launcher ignores .env and bunfig.toml in the start folder", () => {
    if (process.platform === "win32") return;
    const launcher = join(release, "bin", "vera");
    mkdirSync(join(release, "bin"));
    copyFileSync(join(SOURCE_ROOT, "scripts", "npm-launcher.sh"), launcher);
    expectRepoIgnored(["sh", launcher, "--caw"]);
});
