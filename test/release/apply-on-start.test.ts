import { WAS_CURRENT_FILE } from "../../src/release/activate.ts";
import { FAILED_CHECK_FILE } from "../../src/release/install.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    applyOnStartEnabled,
    applyStagedOnStart,
    newestStagedRelease,
} from "../../src/release/apply-on-start.ts";
import { releaseDirectory } from "../../src/release/layout.ts";
import { prefixWithOldRelease, writeVerifiableRelease } from "./update-fixtures.ts";

let root: string;
let home: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "apply-on-start-"));
    home = join(root, "home");
    mkdirSync(home, { recursive: true });
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

function setConfig(value: unknown): void {
    writeFileSync(join(home, "config.json"), JSON.stringify(value));
}

// A prefix whose current release is vera-old (0.1.0-alpha.1), with vera-new (0.1.0-alpha.3) retained beside it.
function stagedPrefix(): { prefix: string; newRoot: string } {
    const { prefix } = prefixWithOldRelease(root);
    const newRoot = releaseDirectory("vera-new", prefix);
    writeVerifiableRelease(newRoot, "vera-new", "0.1.0-alpha.3");
    return { prefix, newRoot };
}

const platform = "darwin";
const arch = "arm64";

describe("the apply_on_start setting", () => {
    test("is off when the config file is missing, unreadable, or does not set it", () => {
        expect(applyOnStartEnabled(home)).toBe(false);
        writeFileSync(join(home, "config.json"), "{ not json");
        expect(applyOnStartEnabled(home)).toBe(false);
        setConfig({ updates: { mode: "automatic" } });
        expect(applyOnStartEnabled(home)).toBe(false);
    });

    test("is on only when set to true, and leaves updates.mode alone", () => {
        setConfig({ updates: { mode: "automatic", apply_on_start: true } });
        expect(applyOnStartEnabled(home)).toBe(true);
        setConfig({ updates: { mode: "automatic", apply_on_start: "yes" } });
        expect(applyOnStartEnabled(home)).toBe(false);
    });
});

describe("staged release lookup", () => {
    test("finds a retained newer release that passes verification, and ignores older or current ones", () => {
        const { prefix } = stagedPrefix();
        const found = newestStagedRelease(prefix, "0.1.0-alpha.1", platform, arch);
        expect(found?.manifest.build_id).toBe("vera-new");
    });

    test("skips a release whose check failed, so a start does not retry it", () => {
        const { prefix, newRoot } = stagedPrefix();
        writeFileSync(join(newRoot, FAILED_CHECK_FILE), "the host did not start\n");
        expect(newestStagedRelease(prefix, "0.1.0-alpha.1", platform, arch)).toBeUndefined();
    });

    test("skips a release that has been current, so a start never undoes a rollback or a reset", () => {
        const { prefix, newRoot } = stagedPrefix();
        writeFileSync(join(newRoot, WAS_CURRENT_FILE), "");
        expect(newestStagedRelease(prefix, "0.1.0-alpha.1", platform, arch)).toBeUndefined();
    });

    test("returns nothing when nothing newer is retained", () => {
        const { prefix } = prefixWithOldRelease(root);
        expect(newestStagedRelease(prefix, "0.1.0-alpha.1", platform, arch)).toBeUndefined();
    });

    test("skips a staged release that fails verification", () => {
        const { prefix } = stagedPrefix();
        const found = newestStagedRelease(prefix, "0.1.0-alpha.1", platform, arch, () => {
            throw new Error("bad release");
        });
        expect(found).toBeUndefined();
    });
});

describe("applying a staged release at start", () => {
    test("with the setting off, changes nothing and calls no install", async () => {
        const { prefix } = stagedPrefix();
        setConfig({ updates: { mode: "automatic" } });
        let installs = 0;
        const result = await applyStagedOnStart({
            prefix, home, runningVersion: "0.1.0-alpha.1", platform, arch,
            readLiveHost: async () => undefined,
            install: async () => { installs += 1; throw new Error("must not run"); },
            desktopRecorded: () => false,
        });
        expect(result.kind).toBe("off");
        expect(installs).toBe(0);
    });

    test("with the setting on and nothing staged, does nothing", async () => {
        const { prefix } = prefixWithOldRelease(root);
        setConfig({ updates: { apply_on_start: true } });
        const result = await applyStagedOnStart({
            prefix, home, runningVersion: "0.1.0-alpha.1", platform, arch,
            readLiveHost: async () => undefined,
            install: async () => { throw new Error("must not run"); },
            desktopRecorded: () => false,
        });
        expect(result.kind).toBe("none");
    });

    test("with the setting on, no host running and no desktop app, applies the staged release", async () => {
        const { prefix, newRoot } = stagedPrefix();
        setConfig({ updates: { apply_on_start: true } });
        const packed: string[] = [];
        const result = await applyStagedOnStart({
            prefix, home, runningVersion: "0.1.0-alpha.1", platform, arch,
            readLiveHost: async () => undefined,
            desktopRecorded: () => false,
            install: async (options) => {
                const pack = await options.pack();
                packed.push(pack.releaseRoot);
                return { kind: "activated", buildId: "vera-new", releaseRoot: pack.releaseRoot, launcher: "", fromBuildId: "vera-old" };
            },
        });
        expect(result.kind).toBe("applied");
        expect(packed).toEqual([newRoot]);
    });

    test("with the setting on but a host still running, waits and does not install", async () => {
        const { prefix } = stagedPrefix();
        setConfig({ updates: { apply_on_start: true } });
        const result = await applyStagedOnStart({
            prefix, home, runningVersion: "0.1.0-alpha.1", platform, arch,
            readLiveHost: async () => ({ pid: process.pid, build_id: "vera-old" } as never),
            desktopRecorded: () => false,
            install: async () => { throw new Error("must not run"); },
        });
        expect(result.kind).toBe("skipped");
    });

    test("with the setting on and a desktop app installed, leaves the release for vera update", async () => {
        const { prefix } = stagedPrefix();
        setConfig({ updates: { apply_on_start: true } });
        const result = await applyStagedOnStart({
            prefix, home, runningVersion: "0.1.0-alpha.1", platform, arch,
            readLiveHost: async () => undefined,
            desktopRecorded: () => true,
            install: async () => { throw new Error("must not run"); },
        });
        expect(result.kind).toBe("skipped");
        if (result.kind === "skipped") expect(result.message).toContain("vera update");
    });
});
