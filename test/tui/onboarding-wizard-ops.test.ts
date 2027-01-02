import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";
import { runOnboardingWizardAction, settleWizardVerification, wizardAdopts } from "../../clients/tui/main/onboarding-wizard-ops.ts";
import { newWizardSession } from "../../clients/tui/onboarding-wizard.ts";
import { startingVeraConfig } from "../../src/config.ts";
import { VERA_HOME_ENV } from "../../src/profile-paths.ts";

test("@core onboarding adopts a configured provider from its focused unused starter session", () => {
    const previousHome = process.env[VERA_HOME_ENV];
    const home = mkdtempSync(join(tmpdir(), "vera-onboarding-adoption-"));
    const config = startingVeraConfig();
    const activeState = {
        entries: [],
        modelSettings: {
            provider: config.provider,
            model: config.model,
        },
        modelSettingsOrigin: "agent-default",
    };
    const rt = {
        sidebar: { isFocused: () => true },
        hostedSidebar: {
            pane: { state: { state: activeState } },
        },
        state: {
            entries: [{ kind: "assistant", text: "A previous answer" }],
        },
    } as unknown as TuiRuntime;

    try {
        process.env[VERA_HOME_ENV] = home;
        writeFileSync(join(home, "config.json"), JSON.stringify(config));

        expect(wizardAdopts(rt, "deepseek")).toBe(true);
    } finally {
        if (previousHome === undefined) process.env[VERA_HOME_ENV] = process.env.VERA_TEST_HOME!;
        else process.env[VERA_HOME_ENV] = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
});

// Picks a model in the wizard against the given config.json and returns what the transcript then says.
async function noticesAfterSetup(config: object): Promise<string> {
    const previousHome = process.env[VERA_HOME_ENV];
    const home = mkdtempSync(join(tmpdir(), "vera-onboarding-airlock-"));
    const rt = {
        onboardingWizard: { ...newWizardSession("model"), chosen: "openrouter", models: [] },
        onboardingWizardView: { update: () => {} },
        renderer: { requestRender: () => {} },
        // The host replaces the file before it answers.
        dependencies: {
            selectProviderModel: async () => {
                writeFileSync(join(home, "config.json"), JSON.stringify({
                    ...startingVeraConfig(),
                    experimental: { airlock: true },
                    airlock: { enabled: true },
                }));
            },
        },
        state: { entries: [] },
        client: {},
    } as unknown as TuiRuntime;
    try {
        process.env[VERA_HOME_ENV] = home;
        writeFileSync(join(home, "config.json"), JSON.stringify(config));
        runOnboardingWizardAction(rt, { kind: "choose", id: "crow-0" });
        await Bun.sleep(0);
        return JSON.stringify(rt.state.entries);
    } finally {
        if (previousHome === undefined) process.env[VERA_HOME_ENV] = process.env.VERA_TEST_HOME!;
        else process.env[VERA_HOME_ENV] = previousHome;
        rmSync(home, { recursive: true, force: true });
    }
}

test("@core setup says Airlock stayed on when it replaced a broken config", async () => {
    const broken = { schema_version: 1, airlock: { enabled: true } };
    expect(await noticesAfterSetup(broken)).toContain("Airlock is on in the new config.json");
});

test("@core a verified model says nothing about Airlock when config.json was not replaced", () => {
    const rt = {
        onboardingWizard: { ...newWizardSession("model"), chosen: "openrouter", models: [] },
        onboardingWizardView: { update: () => {} },
        onboardingVerification: { requestId: "r1", provider: "openrouter", model: "crow-0" },
        renderer: { requestRender: () => {} },
        dependencies: {},
        state: { entries: [] },
    } as unknown as TuiRuntime;

    settleWizardVerification(rt, {
        type: "pool_admission_result", requestId: "r1", provider: "openrouter", model: "crow-0", verdict: "added",
    });

    expect(JSON.stringify(rt.state.entries)).not.toContain("Airlock");
});
