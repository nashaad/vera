import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retainedClientPath } from "../../src/release/dispatch.ts";

test("Windows retained client requires the runtime and CLI entry", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-dispatch-"));
    const root = join(prefix, "share", "vera", "releases", "vera-crow");
    try {
        mkdirSync(join(root, "clients", "cli"), { recursive: true });
        writeFileSync(join(root, "bun.exe"), "");
        expect(retainedClientPath("vera-crow", prefix, "win32")).toBeUndefined();
        writeFileSync(join(root, "clients", "cli", "main.ts"), "");
        expect(retainedClientPath("vera-crow", prefix, "win32")).toBe(join(root, "bun.exe"));
        expect(retainedClientPath("vera-crow", prefix, "linux")).toBeUndefined();
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});
