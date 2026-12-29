import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkDesktopPackage } from "../../scripts/check-desktop-package.ts";

const root = resolve(import.meta.dir, "../..");
const available = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec");
if (!available) console.log("Skipping desktop package offline test: sandbox-exec is unavailable");

test.skipIf(!available)("@core relocated desktop workers answer without checkout access", () => {
    const scratch = mkdtempSync(join(tmpdir(), "vera-desktop-offline-"));
    try {
        const build = join(scratch, "build");
        const moved = join(scratch, "moved");
        const result = Bun.spawnSync([process.execPath, "run", join(root, "clients/desktop/build.ts"), "--out", build], { cwd: root, stdout: "pipe", stderr: "pipe" });
        expect(result.exitCode, result.stderr.toString()).toBe(0);
        cpSync(join(build, "dist"), moved, { recursive: true });
        const node = Bun.which("node");
        if (node === null) throw new Error("Node is required to run desktop workers");
        const loader = join(root, "scripts/check-desktop-package-worker.cjs");
        const home = join(scratch, "node-home");
        const worker = Bun.spawnSync([
            node,
            "-e",
            `delete Uint8Array.fromBase64; process.argv.splice(1, 0, "worker"); require(${JSON.stringify(loader)});`,
            join(moved, "model-assignments.cjs"),
            JSON.stringify({ kind: "read", home }),
        ], {
            cwd: scratch,
            env: { ...process.env, HOME: home, VERA_HOME: home },
            stdout: "pipe",
            stderr: "pipe",
        });
        expect(worker.exitCode, worker.stderr.toString()).toBe(0);
        expect(JSON.parse(worker.stdout.toString())).toMatchObject({
            type: "result",
            reply: { kind: "read", result: { ok: true } },
        });
        expect(() => checkDesktopPackage(moved)).not.toThrow();
        const archive = join(scratch, "desktop.tar.gz");
        const packed = Bun.spawnSync(["/usr/bin/tar", "-czf", archive, "-C", moved, "."], { stdout: "pipe", stderr: "pipe" });
        expect(packed.exitCode, packed.stderr.toString()).toBe(0);
        expect(() => checkDesktopPackage(archive)).not.toThrow();
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}, 120_000);
