import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeWindowsLauncher } from "../../src/release/activate.ts";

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
