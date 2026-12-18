import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hostEnvironmentPath, hostLaunchEnvironment, parseHostEnvironment } from "../../src/host/host-environment.ts";
import { seedTrialHostEnvironmentFile, trialHostEnvironmentNames } from "../../src/host/trial-environment.ts";

const roots: string[] = [];

afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratchHome(config: unknown, extensions?: unknown): string {
    const home = mkdtempSync(join(tmpdir(), "vera-trial-env-"));
    roots.push(home);
    writeFileSync(join(home, "config.json"), JSON.stringify(config));
    if (extensions !== undefined) writeFileSync(join(home, "extensions.json"), JSON.stringify(extensions));
    return home;
}

function writtenNames(home: string): string[] {
    return [...parseHostEnvironment(readFileSync(hostEnvironmentPath(home), "utf8"), hostEnvironmentPath(home)).keys()].sort();
}

const FAKE_SOURCE = {
    PATH: "/opt/fake/bin",
    LANG: "en_US.UTF-8",
    OPENROUTER_API_KEY: "fake-openrouter",
    OTHER_API_KEY: "fake-other",
    BRAVE_API_KEY: "fake-brave",
    FAKE_TOKEN: "fake-token",
    AXIOM_TOKEN: "fake-axiom",
};

test("a trial home receives PATH, LANG and the key of the provider its config selects", () => {
    const home = scratchHome({ provider: "openrouter", model: "openai/fake-model" });
    seedTrialHostEnvironmentFile(home, FAKE_SOURCE);
    expect(writtenNames(home)).toEqual(["LANG", "OPENROUTER_API_KEY", "PATH"]);
    expect(hostLaunchEnvironment(home, { source: {} }).OPENROUTER_API_KEY).toBe("fake-openrouter");
});

test("{env:NAME} references in config and extensions are written, and nothing else", () => {
    const home = scratchHome({ provider: "openrouter" }, { extensions: [{ config: { token: "{env:AXIOM_TOKEN}" } }] });
    seedTrialHostEnvironmentFile(home, FAKE_SOURCE);
    expect(writtenNames(home)).toEqual(["AXIOM_TOKEN", "LANG", "OPENROUTER_API_KEY", "PATH"]);
});

test("a provider the config does not select leaves its key out", () => {
    const home = scratchHome({ provider: "openrouter" });
    expect(trialHostEnvironmentNames(home)).not.toContain("OTHER_API_KEY");
    expect(trialHostEnvironmentNames(home)).not.toContain("BRAVE_API_KEY");
});

test("a declared custom provider contributes its api_key_env", () => {
    const home = scratchHome({
        provider: "fakegateway",
        providers: {
            fakegateway: {
                protocol: "openai-chat",
                base_url: "https://gateway.example.test/v1",
                credential: "api_key",
                api_key_env: "FAKE_GATEWAY_KEY",
            },
        },
    });
    seedTrialHostEnvironmentFile(home, { ...FAKE_SOURCE, FAKE_GATEWAY_KEY: "fake-gateway" });
    expect(writtenNames(home)).toContain("FAKE_GATEWAY_KEY");
    expect(writtenNames(home)).not.toContain("OPENROUTER_API_KEY");
});

test("an existing machine/env is left alone", () => {
    const home = scratchHome({ provider: "openrouter" });
    mkdirSync(join(home, "machine"), { recursive: true });
    writeFileSync(hostEnvironmentPath(home), "PATH=/kept\n");
    seedTrialHostEnvironmentFile(home, FAKE_SOURCE);
    expect(readFileSync(hostEnvironmentPath(home), "utf8")).toBe("PATH=/kept\n");
});

test("the shared first-launch seeding still takes every *_API_KEY", () => {
    const home = scratchHome({ provider: "openrouter" });
    const environment = hostLaunchEnvironment(home, { source: FAKE_SOURCE });
    expect(environment.OTHER_API_KEY).toBe("fake-other");
    expect(environment.BRAVE_API_KEY).toBe("fake-brave");
    expect(environment.FAKE_TOKEN).toBeUndefined();
});
