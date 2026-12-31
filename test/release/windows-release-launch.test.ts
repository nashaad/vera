import { expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

import { defaultHostLogPath } from "../../src/host/host-log.ts";
import { releaseLaunchWarning } from "../../src/host/release-launch-warning.ts";

import { releaseManifestPath } from "../../src/release/layout.ts";
import { windowsReleaseLaunch, windowsReleaseSpawnSpec } from "../../src/release/wrappers.ts";

const root = join("release fixtures", "vera-crow");
const role = "worker";
const fallbackEntry = join("checkout", "src", "host", "worker", "entry.ts");
const args = ["--flag", "value with spaces", "--other=value"];
const bunPath = join(root, "bun.exe");
const stampPath = releaseManifestPath(root);

function resolve(existing: readonly string[]) {
    const warnings: string[] = [];
    const result = windowsReleaseLaunch(root, role, args, fallbackEntry, {
        exists: (path: string) => existing.includes(path),
        warn: (message: string) => warnings.push(message),
    });
    return { result, warnings };
}

test("@core Windows release launch uses the bundled runtime and preserves flags", () => {
    const { result, warnings } = resolve([bunPath]);
    expect(result).toEqual(windowsReleaseSpawnSpec(root, role, args));
    expect(result.args).toEqual([
        "--no-env-file",
        `--config=${join(root, "bunfig.toml")}`,
        join(root, "src", "host", "worker", "entry.ts"),
        ...args,
    ]);
    expect(warnings).toEqual([]);
});

test("@core Windows release launch falls back silently without a stamp", () => {
    const { result, warnings } = resolve([]);
    expect(result).toEqual({ executable: process.execPath, args: [fallbackEntry, ...args] });
    expect(warnings).toEqual([]);
});

test("@core Windows release launch warns once for a stamped release missing Bun", () => {
    const { result, warnings } = resolve([stampPath]);
    expect(result).toEqual({ executable: process.execPath, args: [fallbackEntry, ...args] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(root);
    expect(warnings[0]).toContain(role);
});

test("@core Windows release launch does not warn when a stamped release has Bun", () => {
    const { result, warnings } = resolve([bunPath, stampPath]);
    expect(result).toEqual(windowsReleaseSpawnSpec(root, role, args));
    expect(warnings).toEqual([]);
});

test("@core an unavailable host log does not block the Windows fallback", () => {
    expect(() => windowsReleaseLaunch(root, role, args, fallbackEntry, {
        exists: (path) => path === stampPath,
        warn: releaseLaunchWarning("\0"),
    })).not.toThrow();
});

test("@core a missing Windows release runtime writes one warn-level host event", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-release-warning-"));
    try {
        windowsReleaseLaunch(root, role, args, fallbackEntry, {
            exists: (path) => path === stampPath,
            warn: releaseLaunchWarning(home),
        });
        const lines = readFileSync(defaultHostLogPath(home), "utf8").trim().split("\n");
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0]!)).toMatchObject({
            type: "release_bun_fallback",
            level: "warn",
            message: `Release ${root} has no bun.exe; using the running Bun for ${role}.`,
        });
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});
