import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { recoverCurrentJunction, windowsLauncherText } from "./activate.ts";
import { gcReleases } from "./gc.ts";
import { installRelease } from "./install.ts";
import { currentSymlinkPath, releaseDirectory, veraShareRoot } from "./layout.ts";
import { removeRelease, ReleaseInUseError } from "./remove.ts";
import { rollbackLocalInstall } from "./rollback.ts";
import { performUpdate } from "./update.ts";

const prefixes: string[] = [];

function prefixWithBackup(): string {
    const prefix = mkdtempSync(join(tmpdir(), "vera-junction-recovery-"));
    prefixes.push(prefix);
    mkdirSync(releaseDirectory("vera-old", prefix), { recursive: true });
    const target = process.platform === "win32" ? releaseDirectory("vera-old", prefix) : join("releases", "vera-old");
    symlinkSync(target, join(veraShareRoot(prefix), ".current.previous"), "junction");
    return prefix;
}

function expectRestored(prefix: string): void {
    expect(existsSync(currentSymlinkPath(prefix))).toBe(true);
    expect(existsSync(join(veraShareRoot(prefix), ".current.previous"))).toBe(false);
}

afterEach(() => {
    for (const prefix of prefixes.splice(0)) rmSync(prefix, { recursive: true, force: true });
});

describe("Windows current junction recovery", () => {
    test("restores a missing current and leaves a cold first install alone", () => {
        const prefix = prefixWithBackup();
        recoverCurrentJunction(prefix, "win32");
        expectRestored(prefix);
        recoverCurrentJunction(prefix, "win32");
        expectRestored(prefix);
        const cold = mkdtempSync(join(tmpdir(), "vera-junction-cold-"));
        prefixes.push(cold);
        recoverCurrentJunction(cold, "win32");
        expect(existsSync(veraShareRoot(cold))).toBe(false);
    });

    test("does not replace current or modify Unix pointers", () => {
        const prefix = prefixWithBackup();
        const current = currentSymlinkPath(prefix);
        const target = process.platform === "win32" ? releaseDirectory("vera-old", prefix) : join("releases", "vera-old");
        symlinkSync(target, current, "junction");
        recoverCurrentJunction(prefix, "win32");
        expect(readlinkSync(current)).toBeDefined();
        expect(existsSync(join(veraShareRoot(prefix), ".current.previous"))).toBe(true);
        unlinkSync(current);
        recoverCurrentJunction(prefix, "linux");
        expect(existsSync(current)).toBe(false);
        expect(existsSync(join(veraShareRoot(prefix), ".current.previous"))).toBe(true);
        expect(windowsLauncherText()).toContain('.current.previous');
    });

    test("install restores before packing", async () => {
        const prefix = prefixWithBackup();
        await expect(installRelease({
            prefix,
            pack: async () => {
                expectRestored(prefix);
                throw new Error("stop before packing");
            },
        }, "win32")).rejects.toThrow("stop before packing");
    });

    test("update restores even when already up to date", async () => {
        const prefix = prefixWithBackup();
        const result = await performUpdate({
            prefix,
            platform: "win32",
            running: { root: releaseDirectory("vera-old", prefix), prefix, version: "1.0.0", buildId: "vera-old" },
            version: "1.0.0",
        });
        expect(result.kind).toBe("up_to_date");
        expectRestored(prefix);
    });

    test("rollback restores before resolving its pin", async () => {
        const prefix = prefixWithBackup();
        await expect(rollbackLocalInstall(prefix, {}, "win32")).rejects.toThrow("No rollback pin");
        expectRestored(prefix);
    });

    test("GC restores before checking retained releases", () => {
        const prefix = prefixWithBackup();
        gcReleases(prefix, { platform: "win32" });
        expectRestored(prefix);
        expect(existsSync(releaseDirectory("vera-old", prefix))).toBe(true);
    });

    test("remove restores before checking active references", () => {
        const prefix = prefixWithBackup();
        expect(() => removeRelease("vera-old", prefix, "win32")).toThrow(ReleaseInUseError);
        expectRestored(prefix);
        expect(existsSync(releaseDirectory("vera-old", prefix))).toBe(true);
    });
});
