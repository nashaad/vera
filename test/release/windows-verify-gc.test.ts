import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gcReleases } from "../../src/release/gc.ts";
import { currentSymlinkPath, releaseDirectory } from "../../src/release/layout.ts";
import { RELEASE_ARTIFACT_NAMES, RELEASE_LAYOUT_VERSION, serializeReleaseManifest, VERA_PRODUCT_VERSION } from "../../src/release/manifest.ts";
import { digestPackedPageServer, verifyPackedRelease } from "../../src/release/verify.ts";
import { retryWindowsFileOperation } from "../../src/release/windows-retry.ts";

function writeRelease(prefix: string): string {
    const root = releaseDirectory("vera-test", prefix);
    for (const directory of ["annex", "clients/cli", "clients/host", "config", "docs", "extensions", "src/page-server", "src/annex", "node_modules"]) {
        mkdirSync(join(root, directory), { recursive: true });
    }
    for (const file of ["annex/index.html", "annex/main.js", "annex/styles.css", "clients/cli/main.ts", "clients/host/main.ts", "clients/host/session-worker.ts", "src/page-server/main.ts", "src/annex/main.ts", "docs/index.md", "index.ts", "package.json", "tsconfig.json", "bunfig.toml", "bun.exe"]) {
        writeFileSync(join(root, file), "", { mode: 0o644 });
    }
    writeFileSync(join(root, "annex/build-id"), "vera-test\n");
    writeFileSync(join(root, "manifest.json"), serializeReleaseManifest({
        layout_version: RELEASE_LAYOUT_VERSION, product_version: VERA_PRODUCT_VERSION,
        source_revision: "abc", build_id: "vera-test", protocol_version: 1,
        platform: "win32", arch: "x64", asset_digest: digestPackedPageServer(join(root, "annex")),
        built_at: "2026-11-27T00:00:00.000Z", artifacts: [...RELEASE_ARTIFACT_NAMES],
    }));
    return root;
}

test("Windows verifies bun and entries without wrappers or executable bits", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-win-verify-"));
    try {
        const root = writeRelease(prefix);
        chmodSync(join(root, "bun.exe"), 0o644);
        expect(() => verifyPackedRelease(root, prefix, "win32")).not.toThrow();
        for (const platform of ["darwin", "linux"] as const) {
            expect(() => verifyPackedRelease(root, prefix, platform)).toThrow("missing executable vera");
        }
        rmSync(join(root, "bun.exe"));
        expect(() => verifyPackedRelease(root, prefix, "win32")).toThrow("missing bun.exe");
        writeFileSync(join(root, "bun.exe"), "");
        rmSync(join(root, "clients/cli/main.ts"));
        expect(() => verifyPackedRelease(root, prefix, "win32")).toThrow("missing clients/cli/main.ts");
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});

test("Windows retries only transient access errors and leaves Unix unchanged", () => {
    for (const code of ["EBUSY", "EPERM", "EACCES"]) {
        let calls = 0;
        const waits: number[] = [];
        const result = retryWindowsFileOperation(() => {
            if (++calls < 4) throw Object.assign(new Error(code), { code });
            return "done";
        }, "win32", (ms) => waits.push(ms));
        expect(result).toBe("done");
        expect(waits).toEqual([50, 50, 50]);
        calls = 0;
        expect(() => retryWindowsFileOperation(() => { calls++; throw Object.assign(new Error(code), { code }); }, "win32", () => {})).toThrow(code);
        expect(calls).toBe(4);
    }
    for (const platform of ["win32", "darwin", "linux"] as const) {
        let calls = 0;
        const code = platform === "win32" ? "ENOENT" : "EBUSY";
        expect(() => retryWindowsFileOperation(() => { calls++; throw Object.assign(new Error(code), { code }); }, platform, () => {})).toThrow(code);
        expect(calls).toBe(1);
    }
});

test("Windows GC skips locked releases, preserves links and never inspects processes", () => {
    const prefix = mkdtempSync(join(tmpdir(), "vera-win-gc-"));
    try {
        for (const [index, name] of ["locked", "drop", "current", "one", "two", "three"].entries()) {
            const path = releaseDirectory(name, prefix);
            mkdirSync(path, { recursive: true });
            utimesSync(path, index + 1, index + 1);
        }
        symlinkSync(releaseDirectory("current", prefix), currentSymlinkPath(prefix));
        let attempts = 0;
        const held: string[] = [];
        expect(gcReleases(prefix, {
            platform: "win32",
            listProcessExecutables: () => { throw new Error("unexpected process scan"); },
            onHeld: (reason) => held.push(reason),
            renameWindowsRelease: (path, trash) => {
                if (path.endsWith("locked")) {
                    attempts++;
                    throw Object.assign(new Error("locked"), { code: "EBUSY" });
                }
                renameSync(path, trash);
            },
        })).toEqual(["drop"]);
        expect(attempts).toBe(4);
        expect(held).toHaveLength(1);
        expect(existsSync(releaseDirectory("locked", prefix))).toBe(true);
        expect(existsSync(releaseDirectory("current", prefix))).toBe(true);
        expect(existsSync(releaseDirectory("drop", prefix))).toBe(false);
    } finally {
        rmSync(prefix, { recursive: true, force: true });
    }
});
