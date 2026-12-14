import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const windowsTest = process.platform === "win32" ? test : test.skip;

test("installer creates the new junction before moving the old one", () => {
    const source = readFileSync(resolve(import.meta.dir, "../../scripts/install.ps1"), "utf8");
    const body = source.split("function Set-ReleaseLink(")[1]?.split("\n$work =")[0];
    expect(body).toBeDefined();
    const create = body!.indexOf("New-Item -ItemType Junction -Path $temporary");
    const backup = body!.indexOf("[IO.Directory]::Move($Path, $backup)");
    const activate = body!.indexOf("[IO.Directory]::Move($temporary, $Path)");
    const restore = body!.indexOf("[IO.Directory]::Move($backup, $Path)");
    expect(create).toBeGreaterThanOrEqual(0);
    expect(backup).toBeGreaterThan(create);
    expect(activate).toBeGreaterThan(backup);
    expect(restore).toBeGreaterThan(activate);
});

windowsTest("installer swaps junctions with a recoverable backup", () => {
    const root = realpathSync.native(mkdtempSync(resolve(tmpdir(), "vera-installer-junction-")));
    try {
        const script = [
            "$ErrorActionPreference = 'Stop'",
            "$tokens = $null; $errors = $null",
            "$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:VERA_TEST_INSTALLER, [ref]$tokens, [ref]$errors)",
            "if ($errors.Count -ne 0) { throw 'Invalid installer syntax' }",
            "foreach ($name in @('Fail', 'Get-LinkTarget', 'Invoke-FileRetry', 'Remove-ReleaseLink', 'Set-ReleaseLink')) { $f = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name }, $true); if ($null -eq $f) { throw \"Missing $name\" }; Invoke-Expression $f.Extent.Text }",
            "$old = Join-Path $env:VERA_TEST_ROOT 'old'; $new = Join-Path $env:VERA_TEST_ROOT 'new'; $third = Join-Path $env:VERA_TEST_ROOT 'third'",
            "New-Item -ItemType Directory -Path $old, $new, $third | Out-Null",
            "$current = Join-Path $env:VERA_TEST_ROOT 'current'; $backup = Join-Path $env:VERA_TEST_ROOT '.current.previous'",
            "Set-ReleaseLink $current $old; Set-ReleaseLink $current $new",
            "if ((Get-LinkTarget $current) -ine $new -or (Get-LinkTarget $backup) -ine $old) { throw 'Wrong current or backup' }",
            "function Invoke-FileRetry([scriptblock]$Operation) { if ($Operation.ToString().Contains('::Move($temporary, $Path)')) { throw 'injected move failure' }; & $Operation }",
            "$failed = $false; try { Set-ReleaseLink $current $third } catch { $failed = $true }; if (-not $failed -or (Get-LinkTarget $current) -ine $new) { throw 'Failed replacement was not restored' }",
            "$f = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Invoke-FileRetry' }, $true); Invoke-Expression $f.Extent.Text",
            "[IO.Directory]::Move($current, $backup); Set-ReleaseLink $current $third",
            "if ((Get-LinkTarget $current) -ine $third -or (Get-LinkTarget $backup) -ine $new) { throw 'Missing current did not preserve backup' }",
        ].join('; ');
        const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
            env: { ...process.env, PSModulePath: undefined, VERA_TEST_INSTALLER: resolve(import.meta.dir, "../../scripts/install.ps1"), VERA_TEST_ROOT: root },
            encoding: "utf8",
        });
        expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 30_000);
