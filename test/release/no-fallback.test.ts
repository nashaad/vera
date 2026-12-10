import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { smokeCheckRelease } from "../../src/release/smoke.ts";
import { writeSelfContainedWrappers } from "../../src/release/wrappers.ts";

// A release whose vera-bin is missing must not pass its own self-check by running a stand-in build.
test("a release with no vera-bin fails the self-check, and only the fallback hides it", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-no-fallback-"));
    try {
        const share = join(root, "share", "vera");
        const good = join(share, "releases", "vera-b");
        const broken = join(share, "releases", "vera-c");
        mkdirSync(good, { recursive: true });
        mkdirSync(broken, { recursive: true });
        writeFileSync(join(good, "vera-bin"), "#!/bin/sh\necho vera-b\n");
        chmodSync(join(good, "vera-bin"), 0o755);
        writeSelfContainedWrappers(broken);
        symlinkSync("releases/vera-c", join(share, "current"));
        symlinkSync("releases/vera-b", join(share, "known-good"));

        const launcher = join(broken, "vera");
        // Without the switch the release falls back to known-good, which is the behavior a user sees.
        const fallback = Bun.spawnSync([launcher, "--version"]);
        expect(fallback.stdout.toString()).toBe("vera-b\n");
        expect(fallback.stderr.toString()).toContain("Running the known-good build");

        // The self-check judges the build itself, so it reports the missing binary instead of passing.
        expect(await smokeCheckRelease(broken)).toContain("vera-bin");
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
