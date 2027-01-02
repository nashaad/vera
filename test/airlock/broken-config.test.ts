import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { airlockUnreadableMessage } from "../../src/config/airlock.ts";
import { loadEffectiveVeraConfig } from "../../src/config/effective.ts";
import { createLiveEffectiveVeraConfigReader } from "../../src/config/live-effective.ts";
import { createLiveVeraConfigReader, searchToolOptionsOf, startingVeraConfig, type VeraConfig } from "../../src/config.ts";

let home: string;
let path: string;

// Every test gets its own home, so what one home saw does not carry into the next.
beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "vera-broken-config-"));
    path = join(home, "config.json");
});

afterEach(() => {
    rmSync(home, { recursive: true, force: true });
});

const BROKEN: ReadonlyArray<readonly [string, () => void]> = [
    ["invalid JSON", () => writeFileSync(path, "{ not json")],
    ["not an object", () => writeFileSync(path, "[1]")],
    ["an unsupported schema", () => writeFileSync(path, JSON.stringify({ schema_version: 99 }))],
    ["not readable", () => {
        writeFileSync(path, "{}");
        chmodSync(path, 0o000);
    }],
];

function save(airlock?: unknown): void {
    rmSync(path, { force: true });
    writeFileSync(path, JSON.stringify({
        ...startingVeraConfig(),
        experimental: { airlock: true },
        ...(airlock === undefined ? {} : { airlock }),
    }));
}

function installAirlock(): void {
    mkdirSync(join(home, "airlock"), { recursive: true });
    writeFileSync(join(home, "airlock", "install.json"), "{}");
}

function refusal(config: VeraConfig | undefined): unknown {
    return config === undefined ? undefined : searchToolOptionsOf(config).airlockUnreadable;
}

function hostLoad(): VeraConfig | undefined {
    return loadEffectiveVeraConfig({ path })?.config;
}

describe("@core a config.json that cannot be used", () => {
    for (const [label, damage] of BROKEN) {
        test(`runs no tools when it is ${label} and Airlock is installed`, () => {
            installAirlock();
            damage();

            expect(refusal(hostLoad())).toBe("config.json");
        });

        test(`keeps the usual behavior when it is ${label} and Airlock is not installed`, () => {
            damage();

            expect(hostLoad()).toBeDefined();
            expect(refusal(hostLoad())).toBeUndefined();
        });
    }

    test("says config.json must be fixed", () => {
        expect(airlockUnreadableMessage("config.json")).toContain("fix config.json");
    });

    test("is not the same as a missing one", () => {
        installAirlock();

        expect(hostLoad()).toBeUndefined();
    });

    test("runs no tools once Airlock was on in this process, installed or not", () => {
        save({ enabled: true });
        const host = createLiveEffectiveVeraConfigReader(startingVeraConfig(), { path });
        expect(refusal(host())).toBeUndefined();

        writeFileSync(path, "{ not json");

        expect(refusal(host())).toBe("config.json");
        expect(refusal(hostLoad())).toBe("config.json");
    });

    test("runs no tools in a worker that was handed a config with Airlock on", () => {
        writeFileSync(path, "{ not json");
        const initial = { ...startingVeraConfig(), airlock: { ...startingVeraConfig().airlock, enabled: true } };
        const worker = createLiveEffectiveVeraConfigReader(initial as VeraConfig, { path });

        expect(refusal(worker())).toBe("config.json");
    });

    test("applies to a running host session and recovers when the file is fixed", () => {
        installAirlock();
        save();
        const host = createLiveEffectiveVeraConfigReader(startingVeraConfig(), { path });
        expect(refusal(host())).toBeUndefined();

        writeFileSync(path, "{ not json");
        expect(refusal(host())).toBe("config.json");

        save();
        expect(refusal(host())).toBeUndefined();
    });

    for (const [label, damage] of BROKEN) {
        test(`applies to a running SDK agent when it is ${label}`, () => {
            installAirlock();
            save();
            const read = createLiveVeraConfigReader(startingVeraConfig(), { path });
            expect(refusal(read())).toBeUndefined();

            rmSync(path);
            damage();
            expect(refusal(read())).toBe("config.json");

            save();
            expect(refusal(read())).toBeUndefined();
        });
    }

    test("keeps the last SDK config when Airlock was never used", () => {
        save();
        const read = createLiveVeraConfigReader(startingVeraConfig(), { path });
        read();

        writeFileSync(path, "{ not json");

        expect(refusal(read())).toBeUndefined();
    });
});
