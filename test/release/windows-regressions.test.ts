import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inspectLiveHostBuild } from "../../src/release/dispatch.ts";
import { writeWindowsLauncher } from "../../src/release/activate.ts";

test("@core Windows release inspection does not create a pipe key", async () => {
    const home = mkdtempSync(join(tmpdir(), "vera-inspect-home-"));
    try {
        expect(await inspectLiveHostBuild("win32", home)).toBeUndefined();
        expect(existsSync(join(home, "runtime"))).toBe(false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core Windows launcher returns the child exit code", () => {
    if (process.platform !== "win32") return;
    const prefix = mkdtempSync(join(tmpdir(), "vera-launcher-exit-"));
    try {
        const root = join(prefix, "share", "vera", "current");
        mkdirSync(join(root, "clients", "cli"), { recursive: true });
        copyFileSync(process.execPath, join(root, "bun.exe"));
        writeFileSync(join(root, "clients", "cli", "main.ts"), "process.exit(Number(process.argv[2]));\n");
        writeWindowsLauncher(prefix);
        const launcher = join(prefix, "bin", "vera.cmd");
        for (const code of [0, 1, 7]) {
            const child = Bun.spawnSync(["cmd.exe", "/d", "/c", launcher, String(code)]);
            expect(child.exitCode, child.stderr.toString()).toBe(code);
        }
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("@core Windows CLI reset leaves a fresh home untouched", () => {
    if (process.platform !== "win32") return;
    const home = mkdtempSync(join(tmpdir(), "vera-reset-cli-"));
    try {
        const child = Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../../clients/cli/main.ts"), "host", "reset", "-y"], {
            env: { ...process.env, VERA_HOME: home }, stdout: "pipe", stderr: "pipe",
        });
        expect(child.exitCode, child.stderr.toString()).toBe(0);
        expect(existsSync(join(home, "runtime", "pipe-key"))).toBe(false);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
