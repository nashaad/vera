import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { windowsLauncherText } from "../../src/release/activate.ts";

test("PowerShell installer writes the same launcher bytes as activation", () => {
    const installer = readFileSync(resolve(import.meta.dir, "../../scripts/install.ps1"), "utf8");
    const expression = /^    \$script = (.+)$/m.exec(installer)?.[1];
    expect(expression).toBeDefined();
    const parts = expression!.split(" + ");
    const bytes = parts.map((part) => {
        if (part === '"`r`n"') return "\r\n";
        expect(part).toMatch(/^'(?:[^']|'')*'$/);
        return part.slice(1, -1).replaceAll("''", "'");
    }).join("");
    expect(Buffer.from(bytes, "ascii")).toEqual(Buffer.from(windowsLauncherText(), "utf8"));
});
