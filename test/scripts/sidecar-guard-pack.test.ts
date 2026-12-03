import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSidecarGuard, sidecarGuardTarget } from "../../scripts/build-sidecar-guard.ts";
import { releaseSourceIdentity } from "../../src/release/build-id.ts";
import { sidecarGuardRelativePath } from "../../src/sidecar-guard-path.ts";

test("guard paths and Go targets", () => {
    expect(sidecarGuardRelativePath("darwin", "arm64")).toBe("go/bin/darwin-arm64/vera-sidecar-guard");
    expect(sidecarGuardRelativePath("win32", "x64")).toBe("go/bin/win32-x64/vera-sidecar-guard.exe");
    expect(sidecarGuardTarget("win32", "x64")).toEqual({ goos: "windows", goarch: "amd64" });
    expect(sidecarGuardTarget("linux", "arm64")).toEqual({ goos: "linux", goarch: "arm64" });
    expect(() => sidecarGuardTarget("other", "x64")).toThrow("Unsupported sidecar guard target");
});

test("guard builds for target and errors clearly for missing source", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-guard-pack-"));
    try {
        const source = join(import.meta.dir, "../..");
        const output = buildSidecarGuard(source, root, "win32", "x64");
        expect(readFileSync(output).subarray(0, 2).toString()).toBe("MZ");
        mkdirSync(join(root, "missing", "go"), { recursive: true });
        expect(() => buildSidecarGuard(join(root, "missing"), root, "linux", "x64")).toThrow("Could not build sidecar guard");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 120000);

test("identity tracks guard source but excludes generated binaries", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-guard-id-"));
    const git = (...args: string[]) => {
        const result = Bun.spawnSync(["git", ...args], { cwd: root, stdout: "pipe", stderr: "pipe" });
        if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    };
    try {
        git("init", "-q");
        git("config", "user.email", "test@example.invalid");
        git("config", "user.name", "Test");
        writeFileSync(join(root, "base"), "base");
        git("add", "base");
        git("commit", "-qm", "base");
        const initial = releaseSourceIdentity(root).buildId;
        mkdirSync(join(root, "go", "bin", "linux-x64"), { recursive: true });
        writeFileSync(join(root, "go", "bin", "linux-x64", "vera-sidecar-guard"), "generated");
        expect(releaseSourceIdentity(root).buildId).toBe(initial);
        mkdirSync(join(root, "go", "cmd", "vera-sidecar-guard"), { recursive: true });
        writeFileSync(join(root, "go", "go.mod"), "module example\n");
        writeFileSync(join(root, "go", "cmd", "vera-sidecar-guard", "main.go"), "source");
        const changed = releaseSourceIdentity(root).buildId;
        expect(changed).not.toBe(initial);
        writeFileSync(join(root, "go", "bin", "linux-x64", "vera-sidecar-guard"), "other");
        expect(releaseSourceIdentity(root).buildId).toBe(changed);
        writeFileSync(join(root, "go", "cmd", "vera-sidecar-guard", "main.go"), "other source");
        expect(releaseSourceIdentity(root).buildId).not.toBe(changed);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
