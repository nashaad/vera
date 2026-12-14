import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const windowsTest = process.platform === "win32" ? test : test.skip;

windowsTest("installer failures return to an iex caller but fail a file invocation", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-installer-failure-"));
    try {
        const installer = resolve(import.meta.dir, "../../scripts/install.ps1");
        const archive = join(root, "vera-bad.tar.gz");
        writeFileSync(archive, "invalid archive");
        writeFileSync(`${archive}.sha256`, `${"0".repeat(64)}  vera-bad.tar.gz\n`);
        const env = { ...process.env, PSModulePath: undefined, VERA_TEST_INSTALLER: installer, VERA_TEST_ARCHIVE: archive };
        const file = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", installer, archive], { env, encoding: "utf8" });
        expect(file.status).toBe(1);
        expect(file.stderr).toContain("checksum mismatch");
        const command = "$script = Get-Content -Raw $env:VERA_TEST_INSTALLER; $script = $script.Replace('[string]$Tarball', '[string]$Tarball = $env:VERA_TEST_ARCHIVE'); Invoke-Expression $script; Write-Output 'terminal remains open'";
        const piped = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { env, encoding: "utf8" });
        expect(piped.status).toBe(0);
        expect(piped.stderr).toContain("checksum mismatch");
        expect(piped.stdout).toContain("terminal remains open");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 30_000);
