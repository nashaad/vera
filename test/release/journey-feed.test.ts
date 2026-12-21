import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SHELL_API } from "../../clients/desktop/shell/bootstrap.ts";
import { usableDesktopVersions } from "../../scripts/journey-feed.ts";
import { serializeDesktopPackageManifest } from "../../src/release/desktop-package-manifest.ts";

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function feedWith(shellApis: Readonly<Record<string, number>>): string {
    const feed = mkdtempSync(join(tmpdir(), "vera-journey-feed-"));
    roots.push(feed);
    for (const [version, shellApi] of Object.entries(shellApis)) {
        const release = join(feed, `v${version}`);
        mkdirSync(release);
        writeFileSync(join(release, "desktop-package.json"), serializeDesktopPackageManifest({
            layout_version: 1,
            desktop_version: version,
            host_build_id: `build-${version}`,
            entry: "main.js",
            shell_api: shellApi,
        }));
        execFileSync("/usr/bin/tar", ["-czf", join(release, `vera-desktop-darwin-${process.arch}.tar.gz`), "-C", release, "desktop-package.json"]);
    }
    return feed;
}

test("an update is paired only with an older version that needs the same shell API", () => {
    const feed = feedWith({ "0.3.0": SHELL_API, "0.2.0": SHELL_API, "0.1.0": SHELL_API - 1 });
    expect(usableDesktopVersions(feed, ["0.3.0", "0.2.0", "0.1.0"])).toEqual({
        versions: ["0.3.0", "0.2.0"],
        builds: { "0.3.0": "build-0.3.0", "0.2.0": "build-0.2.0" },
    });
});

test("the first version that needs a newer shell has nothing to pair with", () => {
    const feed = feedWith({ "0.2.0": SHELL_API, "0.1.0": SHELL_API - 1 });
    expect(usableDesktopVersions(feed, ["0.2.0", "0.1.0"]).versions).toEqual(["0.2.0"]);
});

test("a version without a package or beyond this shell is left out", () => {
    const feed = feedWith({ "0.3.0": SHELL_API + 1, "0.1.0": SHELL_API });
    expect(usableDesktopVersions(feed, ["0.3.0", "0.2.0", "0.1.0"]).versions).toEqual(["0.1.0"]);
});
