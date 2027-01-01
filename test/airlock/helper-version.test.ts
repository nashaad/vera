import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expectedHelperVersion, HELPER_SOURCES, helperVersionAt, writeHelperStamp } from "../../src/airlock/helper-version.ts";
import { installAirlock } from "../../src/airlock/install.ts";
import { airlockInstallPath, airlockInstance, airlockStateDirectory, airlockToolContext, readAirlockInstall, vmProblem } from "../../src/airlock/manager.ts";
import { parseAirlockConfig } from "../../src/config/airlock.ts";

// Exactly what a person reads.
const STALE = "The installed Airlock helper does not match this version of Vera, so Airlock runs no tools. Run `vera install airlock`.";
const STALE_VM = "this Airlock VM was started by a different Airlock helper. Run `vera host stop`, close other Vera windows, then try again.";

const REPO = join(import.meta.dir, "..", "..");
const CONFIG = parseAirlockConfig({ enabled: true })!;

let folder = "";
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "airlock-helper-")); });
afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
    rmSync(airlockInstallPath(), { force: true });
});

function installed(helperVersion: string | undefined): void {
    const binary = join(folder, "vera-airlock");
    writeFileSync(binary, "#!/bin/sh\n", { mode: 0o700 });
    mkdirSync(airlockStateDirectory(), { recursive: true });
    writeFileSync(airlockInstallPath(), JSON.stringify({ binary, guest_bin: folder, limactl: "limactl", version: "0", helper_version: helperVersion }));
}

function sourceCopy(): string {
    const root = join(folder, "root");
    for (const path of HELPER_SOURCES) cpSync(join(REPO, path), join(root, path), { recursive: true });
    return root;
}

describe("@core an installed helper that does not match Vera runs nothing", () => {
    for (const [name, version] of [["an install with no version", undefined], ["an install of another version", "0123"]] as const) {
        test(`refuses ${name}`, async () => {
            installed(version);

            expect(airlockInstance(folder)).toBe(STALE);
            await expect(airlockToolContext(folder, CONFIG).ready()).rejects.toThrow(STALE);
        });
    }

    test("accepts the matching version, and replaces what an older install left in this process", () => {
        installed(expectedHelperVersion());
        const first = airlockInstance(folder);
        expect(typeof first).toBe("object");
        expect(airlockInstance(folder)).toBe(first);

        installed("0123");
        expect(airlockInstance(folder)).toBe(STALE);
    });

    test("does not use a VM that another helper serves", () => {
        const serving = join(folder, "serving.json");
        const served = (version?: string): string | undefined => {
            writeFileSync(serving, JSON.stringify({ ready: true, allowed_hosts: CONFIG.allowed_hosts, helper_version: version }));
            return vmProblem(serving, CONFIG, "abc");
        };

        expect(served(undefined)).toBe(STALE_VM);
        expect(served("0123")).toBe(STALE_VM);
        expect(served("abc")).toBeUndefined();
    });
});

describe("Airlock install and the end-to-end script", () => {
    test.skipIf(process.platform === "win32")("@core installing records the version of what it installed", async () => {
        const root = join(folder, "release");
        const packed = join(root, "go", "bin", "airlock");
        mkdirSync(join(packed, `${process.platform}-${process.arch}`), { recursive: true });
        writeFileSync(join(packed, `${process.platform}-${process.arch}`, "vera-airlock"), "");
        for (const arch of ["amd64", "arm64"]) writeFileSync(join(packed, `vera-airlock-guest-linux-${arch}`), "");
        writeHelperStamp(root, REPO);

        await installAirlock({ limactl: "limactl", root, report: () => {} });

        expect(readAirlockInstall()?.helper_version).toBe(expectedHelperVersion());
        expect(typeof airlockInstance(folder)).toBe("object");
    });

    test("the end-to-end script stops at once on an old helper", () => {
        installed(undefined);

        const run = Bun.spawnSync([process.execPath, join(REPO, "scripts", "airlock-e2e.ts")], {
            env: { ...process.env, E2E_ROOT: folder },
        });

        expect(run.exitCode).toBe(1);
        expect(run.stderr.toString().trim()).toBe(STALE);
        expect(readdirSync(folder).filter((name) => name.startsWith("airlock-e2e-"))).toEqual([]);
    });
});

describe("the Airlock helper version", () => {
    test("@core follows the helper's sources and ignores its tests", () => {
        const root = sourceCopy();
        const before = helperVersionAt(root);
        expect(before).toBe(helperVersionAt(REPO));

        writeFileSync(join(root, "go/internal/airlock/new_test.go"), "package airlock\n");
        expect(helperVersionAt(root)).toBe(before);

        writeFileSync(join(root, "go/internal/airlock/airlock.yaml"), "changed\n");
        expect(helperVersionAt(root)).not.toBe(before);
    });

    test("@core covers every package of this module that the helper builds from", () => {
        const files = readdirSync(join(REPO, "go"), { recursive: true, encoding: "utf8" })
            .map((file) => `go/${file.replaceAll("\\", "/")}`);
        const hashed = files.filter((file) => file.endsWith(".go") && HELPER_SOURCES.some((source) => file.startsWith(`${source}/`)));
        for (const file of hashed) {
            for (const [, imported] of readFileSync(join(REPO, file), "utf8").matchAll(/"github\.com\/nashaad\/vera\/(go\/[^"]+)"/g)) {
                expect(HELPER_SOURCES.some((source) => `${imported}/`.startsWith(`${source}/`))).toBe(true);
            }
        }
    });

    test("is read from the stamp where a release has no sources", () => {
        const release = join(folder, "release");
        mkdirSync(release);
        expect(helperVersionAt(release)).toBeUndefined();

        writeHelperStamp(release, REPO);
        expect(helperVersionAt(release)).toBe(helperVersionAt(REPO));
    });
});
