import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    realpathSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { activateRelease, repointKnownGoodLink } from "../../src/release/activate.ts";
import { currentSymlinkPath, launcherPath, releaseDirectory } from "../../src/release/layout.ts";
import {
    RELEASE_ARTIFACT_NAMES,
    RELEASE_LAYOUT_VERSION,
    VERA_PRODUCT_VERSION,
    serializeReleaseManifest,
} from "../../src/release/manifest.ts";

function writeDummyRelease(prefix: string, buildId: string, launcherBody = "echo dummy"): string {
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
    writeFileSync(join(root, "vera"), `#!/bin/sh\n${launcherBody}\n`, { encoding: "utf8", mode: 0o755 });
    chmodSync(join(root, "vera"), 0o755);
    return root;
}

function setup() {
    const base = mkdtempSync(join(tmpdir(), "vera-reset-"));
    const prefix = join(base, "prefix");
    activateRelease(writeDummyRelease(prefix, "vera-one"), prefix);
    activateRelease(writeDummyRelease(prefix, "vera-two"), prefix);
    repointKnownGoodLink("vera-one", prefix);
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

test("vera reset moves the home aside and points current at known-good", () => {
    const { base, prefix, home } = setup();
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(0);
    expect(existsSync(home)).toBe(false);
    const moved = readdirSync(base).find((name) => name.startsWith("home-vera.reset-"));
    expect(moved).toBeDefined();
    expect(existsSync(join(base, moved!, "sessions.txt"))).toBe(true);
    expect(realpathSync(currentSymlinkPath(prefix))).toBe(realpathSync(releaseDirectory("vera-one", prefix)));
    expect(result.stdout).toContain("known-good build");
});

test("vera reset without --yes refuses outside a terminal and changes nothing", () => {
    const { prefix, home } = setup();
    const result = runReset(prefix, home, []);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--yes");
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
    expect(realpathSync(currentSymlinkPath(prefix))).toBe(realpathSync(releaseDirectory("vera-two", prefix)));
});

test("vera reset with no known-good build leaves current and the home alone when nothing can start", () => {
    const base = mkdtempSync(join(tmpdir(), "vera-reset-none-"));
    const prefix = join(base, "prefix");
    activateRelease(writeDummyRelease(prefix, "vera-only", "exit 3"), prefix);
    const home = join(base, "home-vera");
    mkdirSync(home);
    writeFileSync(join(home, "sessions.txt"), "keep me");
    const result = runReset(prefix, home, ["--yes"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Nothing was changed");
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
});

test("vera reset rejects unknown options before touching anything", () => {
    const { prefix, home } = setup();
    const result = runReset(prefix, home, ["--force"]);
    expect(result.status).toBe(2);
    expect(existsSync(join(home, "sessions.txt"))).toBe(true);
});
