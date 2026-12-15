import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { availableModelsWithLevels } from "../../src/model/catalog-view.ts";
import { curatedSeed } from "../../src/model/curated-models.ts";
import { normalizeOpenAIModels } from "../../src/model/openai-discovery.ts";
import { modelNameFromId } from "../../src/model/model-names.ts";
import { writeProviderCatalogSnapshot } from "../../src/model/catalog-cache.ts";
import { isRefreshableProvider } from "../../src/model/refreshable-providers.ts";
import { adoptedModelSettingsPatch } from "../../clients/tui/onboarding-model-default.ts";
import { renderTuiStatusDetailsLine } from "../../clients/tui/status.ts";
import type { ModelTurnSettings } from "../../src/engine/model-settings.ts";
import type { OnboardingInput } from "../../src/providers/onboarding.ts";
import { configuredProviders } from "../../src/providers/registry.ts";
import { onboardingCardLines } from "../../clients/tui/onboarding-screen.ts";
import { newWizardSession, wizardScreen } from "../../clients/tui/onboarding-wizard.ts";

const input: OnboardingInput = {
    providers: configuredProviders(undefined),
    pool: { defaults: {}, models: {} },
    authStorage: { getCredential: () => undefined },
    env: {},
};

test("DeepSeek onboarding is refreshable without a bundled model list", () => {
    expect(isRefreshableProvider("deepseek")).toBe(true);
});

test("the DeepSeek first-run wizard opens on the catalog Flash recommendation", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-deepseek-onboarding-"));
    try {
        const cacheDir = join(root, "cache");
        writeProviderCatalogSnapshot(normalizeOpenAIModels("deepseek", {
            data: [{ id: "deepseek-v4-pro" }, { id: "deepseek-flash" }],
        }), { cacheDir });
        const available = availableModelsWithLevels([
            { provider: "deepseek", model: "deepseek-v4-pro", label: "DeepSeek V4 Pro", description: "" },
            { provider: "deepseek", model: "deepseek-flash", label: "DeepSeek V4.1 Flash 1214", description: "" },
        ], { cacheDir, curated: curatedSeed(), userPath: join(root, "pool.json"), repoPath: join(root, "repo-pool.json") });
        const screen = wizardScreen(input, {
            ...newWizardSession("model"),
            chosen: "deepseek",
            models: available.map((model) => ({ id: model.model, label: model.label })),
        });
        expect(screen.body.kind).toBe("choice");
        if (screen.body.kind !== "choice") throw new Error("Expected model choices");
        expect(screen.body.groups.flatMap((group) => group.rows.map((row) => row.id)))
            .toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("DeepSeek Flash takes the stored 1214 name and offers Low without a typed label", () => {
    const root = mkdtempSync(join(tmpdir(), "vera-deepseek-stored-"));
    try {
        const cacheDir = join(root, "cache");
        writeProviderCatalogSnapshot(normalizeOpenAIModels("deepseek", {
            data: [{ id: "deepseek-flash" }],
        }), { cacheDir });
        const available = availableModelsWithLevels([
            { provider: "deepseek", model: "deepseek-flash", label: modelNameFromId("deepseek-flash"), description: "" },
        ], { cacheDir, curated: curatedSeed(), userPath: join(root, "pool.json"), repoPath: join(root, "repo-pool.json") });
        const flash = available.find((model) => model.model === "deepseek-flash");
        expect(flash?.label).toBe("DeepSeek V4.1 Flash 1214");
        expect(flash?.levels.map((level) => level.id)).toEqual(["off", "low", "high", "max"]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("adopting a selected model sends its default effort to the footer", () => {
    const patch = adoptedModelSettingsPatch(
        "deepseek",
        "deepseek-flash",
        "high",
    );
    expect(patch).toEqual({
        provider: "deepseek",
        model: "deepseek-flash",
        reasoningEffort: "high",
    });
    const settings: ModelTurnSettings = {
        provider: patch.provider ?? "deepseek",
        model: patch.model ?? "",
        reasoningEffort: patch.reasoningEffort ?? undefined,
    };
    expect(renderTuiStatusDetailsLine(settings, "auto", undefined, "/work"))
        .toContain("deepseek-flash · high");
});

test("refreshable providers retain the onboarding catalog request path", () => {
    expect(isRefreshableProvider("openrouter")).toBe(true);
});
