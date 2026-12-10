import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    realpathSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activateRelease, repointKnownGoodLink } from "../../src/release/activate.ts";
import { currentSymlinkPath, launcherPath, releaseDirectory, veraShareRoot } from "../../src/release/layout.ts";
import {
    RELEASE_ARTIFACT_NAMES,
    RELEASE_LAYOUT_VERSION,
    VERA_PRODUCT_VERSION,
    serializeReleaseManifest,
} from "../../src/release/manifest.ts";

// WORKS answers --version and starts its host (boot prints a ready line), which is what reset checks.
const WORKS = 'if [ "${1-}" = boot ]; then echo \'{"type":"ready"}\'; exit 0; fi\necho dummy';
const BROKEN = "exit 3";
// Answers --version but its host cannot start: the realistic failure that a --version check alone misses.
const NO_HOST = 'if [ "${1-}" = boot ]; then echo \'{"type":"failed","message":"the annex did not start"}\'; exit 1; fi\necho dummy';

// A release whose launcher runs the given body. BROKEN makes it fail its check.
function writeDummyRelease(prefix: string, buildId: string, body = WORKS): string {
    const root = releaseDirectory(buildId, prefix);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "manifest.json"), serializeReleaseManifest({
        layout_version: RELEASE_LAYOUT_VERSION,
        product_version: VERA_PRODUCT_VERSION,
        source_revision: "abc",
        build_id: buildId,
        protocol_version: 1,
        platform: "darwin",
        arch: "arm64",
        asset_digest: `sha256:${"ab".repeat(32)}`,
        built_at: "2026-08-31T00:00:00.000Z",
        artifacts: [...RELEASE_ARTIFACT_NAMES],
    }));
    writeFileSync(join(root, "vera"), `#!/bin/sh\n${body}\n`, { encoding: "utf8", mode: 0o755 });
    chmodSync(join(root, "vera"), 0o755);
    return root;
}

// Builds one (first install, becomes factory), two (replaced by three), three (current). Known-good is two.
function setup(bodies: { one?: string; two?: string; three?: string }) {
    const base = mkdtempSync(join(tmpdir(), "vera-reset-"));
    const prefix = join(base, "prefix");
    activateRelease(writeDummyRelease(prefix, "vera-one", bodies.one ?? WORKS), prefix);
    activateRelease(writeDummyRelease(prefix, "vera-two", bodies.two ?? WORKS), prefix);
    activateRelease(writeDummyRelease(prefix, "vera-three", bodies.three ?? WORKS), prefix);
    repointKnownGoodLink("vera-two", prefix);
    const home = join(base, "home-vera");
    mkdirSync(home);
    writeFileSync(join(home, "sessions.txt"), "keep me");
    return { base, prefix, home };
}

function runReset(prefix: string, home: string, args: string[]) {
    return spawnSync("sh", [launcherPath(prefix), "reset", ...args], {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, VERA_HOME: home },
        input: "",
    });
}

function currentIs(prefix: string, buildId: string): boolean {
    return realpathSync(currentSymlinkPath(prefix)) === realpathSync(releaseDirectory(buildId, prefix));
}

test("vera reset keeps the current build when it starts and moves the home aside", () => {
    const { base, prefix, home } = setup({});
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(0);
    expect(existsSync(home)).toBe(false);
    const moved = readdirSync(base).find((name) => name.startsWith("home-vera.reset-"));
    expect(moved).toBeDefined();
    expect(existsSync(join(base, moved!, "sessions.txt"))).toBe(true);
    expect(currentIs(prefix, "vera-three")).toBe(true);
    expect(result.stdout).toContain("Kept the current build");
});

test("vera reset moves current to known-good when the current build cannot start", () => {
    const { prefix, home } = setup({ three: BROKEN });
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(0);
    expect(currentIs(prefix, "vera-two")).toBe(true);
    expect(result.stdout).toContain("known-good build");
});

test("vera reset moves current to known-good when the current build answers --version but cannot start its host", () => {
    const { prefix, home } = setup({ three: NO_HOST });
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(0);
    expect(currentIs(prefix, "vera-two")).toBe(true);
    expect(result.stdout).toContain("known-good build");
});

test("vera reset refuses while an update holds the lock and changes nothing", () => {
    const { prefix, home } = setup({});
    writeFileSync(join(veraShareRoot(prefix), ".update.lock"), `${JSON.stringify({ pid: process.pid, token: "t", created_at: new Date().toISOString() })}\n`);
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("an update is running");
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
    expect(currentIs(prefix, "vera-three")).toBe(true);
});

test("vera reset ignores a lock left by a process that died and clears a stale update journal", () => {
    const { prefix, home } = setup({ three: BROKEN });
    const share = veraShareRoot(prefix);
    writeFileSync(join(share, ".update.lock"), `${JSON.stringify({ pid: 2147483646, token: "t", created_at: new Date().toISOString() })}\n`);
    writeFileSync(join(share, "upgrade.json"), "{}\n");
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(0);
    expect(currentIs(prefix, "vera-two")).toBe(true);
    expect(existsSync(join(share, "upgrade.json"))).toBe(false);
    expect(readdirSync(share).some((name) => name.includes(".reset."))).toBe(false);
});

test("vera reset falls back to the factory build when current and known-good cannot start", () => {
    const { prefix, home } = setup({ two: BROKEN, three: BROKEN });
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(0);
    expect(currentIs(prefix, "vera-one")).toBe(true);
    expect(result.stdout).toContain("factory build");
});

test("vera reset without --yes refuses outside a terminal and changes nothing", () => {
    const { prefix, home } = setup({});
    const result = runReset(prefix, home, []);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--yes");
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
    expect(currentIs(prefix, "vera-three")).toBe(true);
});

test("vera reset refuses before moving anything when no build can start", () => {
    const base = mkdtempSync(join(tmpdir(), "vera-reset-none-"));
    const prefix = join(base, "prefix");
    activateRelease(writeDummyRelease(prefix, "vera-only", BROKEN), prefix);
    const home = join(base, "home-vera");
    mkdirSync(home);
    writeFileSync(join(home, "sessions.txt"), "keep me");
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Nothing was changed");
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
});

test("vera reset rejects unknown options before touching anything", () => {
    const { prefix, home } = setup({});
    const result = runReset(prefix, home, ["--force"]);
    expect(result.status).toBe(2);
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
});

test("the first install is kept as factory and the old rollback link becomes known-good", () => {
    const base = mkdtempSync(join(tmpdir(), "vera-reset-migrate-"));
    const prefix = join(base, "prefix");
    const share = veraShareRoot(prefix);
    activateRelease(writeDummyRelease(prefix, "vera-one"), prefix);
    mkdirSync(share, { recursive: true });
    symlinkSync(join("releases", "vera-one"), join(share, "rollback"));
    activateRelease(writeDummyRelease(prefix, "vera-two"), prefix);
    expect(existsSync(join(share, "factory"))).toBe(true);
    expect(realpathSync(join(share, "factory"))).toBe(realpathSync(releaseDirectory("vera-one", prefix)));
    expect(() => lstatSync(join(share, "rollback"))).toThrow();
    expect(realpathSync(join(share, "known-good"))).toBe(realpathSync(releaseDirectory("vera-one", prefix)));
});
