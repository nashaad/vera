import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildArcClient } from "../../src/release/assemble.ts";

test("@core packs vera-arc for the selected POSIX target", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-arc-pack-"));
    try {
        const module = join(root, "go");
        mkdirSync(join(module, "cmd", "vera-arc"), { recursive: true });
        writeFileSync(join(module, "go.mod"), "module example.org/pack-test\n\ngo 1.24\n");
        writeFileSync(join(module, "cmd", "vera-arc", "main.go"), "package main\nfunc main() {}\n");
        buildArcClient(root, root, "linux", "arm64");
        const binary = join(root, "vera-arc");
        expect(existsSync(binary)).toBe(true);
        const header = readFileSync(binary);
        expect(header.subarray(0, 4).toString("hex")).toBe("7f454c46");
        expect(header.readUInt16LE(18)).toBe(183);
        expect(() => buildArcClient(root, root, "linux", "ia32")).toThrow("Unsupported vera-arc target");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}, 120_000);
