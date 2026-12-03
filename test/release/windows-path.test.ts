import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const windowsTest = process.platform === "win32" ? test : test.skip;

windowsTest("installer PATH comparison is case insensitive and expands variables", () => {
    const script = [
        "$tokens = $null; $errors = $null",
        "$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:VERA_INSTALL_SCRIPT, [ref]$tokens, [ref]$errors)",
        "if ($errors.Count -ne 0) { throw 'Invalid installer syntax' }",
        "$function = $ast.Find({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Test-PathEntry' }, $true)",
        "if ($null -eq $function) { throw 'Missing Test-PathEntry' }",
        "Invoke-Expression $function.Extent.Text",
        "$env:VERA_PATH_TEST = 'C:\\Users\\Crow'",
        "if (-not (Test-PathEntry '%VERA_PATH_TEST%\\bin;C:\\other' 'c:\\users\\crow\\BIN\\')) { throw 'Entry not found' }",
        "if (Test-PathEntry 'C:\\users\\crow\\bin-other' 'C:\\Users\\Crow\\bin') { throw 'Partial entry matched' }",
    ].join('; ');
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        env: { ...process.env, VERA_INSTALL_SCRIPT: resolve(import.meta.dir, "../../scripts/install.ps1") },
        encoding: "utf8",
    });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
});
