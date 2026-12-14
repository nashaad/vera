import { describe, expect, test } from "bun:test";

import {
    allModels,
    blendedRate,
    browseRows,
    effortLabel,
    findModel,
    formatContext,
    formatListed,
    modelName,
    onShortlist,
    shortModelName,
} from "../../clients/ui/src/models/catalog.ts";
import { effortCommand, getModelSettingsCommand, newChatModelCommand, switchModelCommand } from "../../clients/ui/src/models/commands.ts";
import { parseModelSettings } from "../../clients/ui/src/models/settings.ts";
import { initialWatch, reduceWatch } from "../../clients/ui/src/session/transcript.ts";
import { parseSessionLine } from "../../clients/ui/src/session/wire.ts";
import { blendedRate as veraBlendedRate } from "../../src/model/listed-rates.ts";

const wireSettings = {
    provider: "deepseek",
    model: "flash",
    reasoningEffort: "high",
    requestedReasoningEffort: "high",
    availableReasoningEfforts: ["low", "high"],
    contextWindow: 128000,
    pooled: [
        { provider: "deepseek", model: "flash", label: "Flash", displayName: "Quick", available: true, levels: [{ id: "low", label: "Low" }, { id: "high", label: "High" }], defaultLevel: "low", pricing: { input: 1, output: 4 } },
        { provider: "gone", model: "old", label: "Old", available: false, levels: [] },
    ],
    availableModels: [
        { provider: "deepseek", model: "flash", label: "Flash", levels: [], pricing: { input: 1, output: 4 } },
        { provider: "glm", model: "big", label: "Big", levels: [], imageSupport: true, verified: true },
        { provider: "glm", model: "tiny", label: "Tiny", levels: [], hiddenByDefault: "deprecated" },
        { provider: "glm", label: "No model id" },
    ],
    subagentDefault: { mode: "fixed", provider: "glm", model: "big" },
    reviewerDefault: { mode: "agent" },
    providerCatalogs: [{ id: "deepseek", label: "DeepSeek", refreshedAt: "2026-11-12T00:00:00Z" }, { id: 3 }],
};

describe("model settings", () => {
    test("@core parses the host's settings and drops malformed rows", () => {
        const settings = parseModelSettings(wireSettings);
        expect(settings).toBeDefined();
        if (settings === undefined) return;
        expect(settings.model).toBe("flash");
        expect(settings.effort).toBe("high");
        expect(settings.requestedEffort).toBeUndefined();
        expect(settings.shortlist.map((entry) => entry.label)).toEqual(["Quick", "Old"]);
        expect(settings.shortlist[1]?.available).toBe(false);
        expect(settings.catalog).toHaveLength(3);
        expect(settings.catalog[2]?.hidden).toBe(true);
        expect(settings.subagentDefault).toEqual({ mode: "fixed", choice: { provider: "glm", model: "big" } });
        expect(settings.providers).toEqual([{ id: "deepseek", label: "DeepSeek", refreshedAt: "2026-11-12T00:00:00Z" }]);
        expect(parseModelSettings({ provider: "x" })).toBeUndefined();
    });

    test("@core an empty current model keeps the provider's rows", () => {
        const settings = parseModelSettings({ model: "", availableModels: [{ provider: "deepseek", model: "flash", label: "Flash" }] });
        expect(settings?.model).toBe("");
        expect(settings?.catalog.map((entry) => entry.label)).toEqual(["Flash"]);
    });

    test("decodes valid refresh attempts and rejects malformed attempts", () => {
        const valid = { at: "2026-11-01T00:00:00Z", outcome: "failure" as const, hasSavedList: true };
        const rows = [{ id: "crow", label: "Crow", lastAttempt: valid },
            { id: "gull", label: "Gull", lastAttempt: { ...valid, hasSavedList: "yes" } }];
        expect(parseModelSettings({ model: "one", providerCatalogs: rows })?.providers).toEqual([
            { id: "crow", label: "Crow", lastAttempt: valid }, { id: "gull", label: "Gull" },
        ]);
    });

    test("uses host refreshability and falls back to per-model flags", () => {
        const availableModels = [
            { provider: "zeta", model: "one", refreshable: true },
            { provider: "deepseek", model: "fixed", refreshable: false },
            { provider: "alpha", model: "two", refreshable: true },
            { provider: "zeta", model: "three", refreshable: true },
        ];
        expect(parseModelSettings({ model: "fixed", availableModels })?.refreshableProviders).toEqual(["alpha", "zeta"]);
        expect(parseModelSettings({ model: "fixed", availableModels, refreshableProviders: ["zeta", "zeta"] })?.refreshableProviders).toEqual(["zeta"]);
        expect(parseModelSettings({ model: "fixed", availableModels, refreshableProviders: [] })?.refreshableProviders).toEqual([]);
    });

    test("the pill name drops a vendor prefix but keeps a name the person gave", () => {
        const settings = parseModelSettings({
            provider: "openrouter",
            model: "openai/gpt-5.6-luna",
            pooled: [
                { provider: "openrouter", model: "openai/gpt-5.6-luna", label: "OpenAI: GPT-5.6 Luna", available: true, levels: [] },
                { provider: "openrouter", model: "z-ai/glm-4.6", label: "Z.AI: GLM 4.6", displayName: "Crow: night shift", available: true, levels: [] },
            ],
            availableModels: [
                { provider: "deepseek", model: "flash", label: "Flash", levels: [] },
                { provider: "openrouter", model: "odd", label: "Odd:", levels: [] },
            ],
        })!;
        expect(shortModelName(settings, { provider: "openrouter", model: "openai/gpt-5.6-luna" })).toBe("GPT-5.6 Luna");
        expect(modelName(settings, { provider: "openrouter", model: "openai/gpt-5.6-luna" })).toBe("OpenAI: GPT-5.6 Luna");
        expect(shortModelName(settings, { provider: "openrouter", model: "z-ai/glm-4.6" })).toBe("Crow: night shift");
        expect(shortModelName(settings, { provider: "deepseek", model: "flash" })).toBe("Flash");
        expect(shortModelName(settings, { provider: "openrouter", model: "odd" })).toBe("Odd:");
        expect(shortModelName(settings, { provider: "openrouter", model: "unlisted" })).toBe("Unlisted");
    });

    test("finds the shortlist copy first and merges both lists", () => {
        const settings = parseModelSettings(wireSettings)!;
        expect(modelName(settings, { provider: "deepseek", model: "flash" })).toBe("Quick");
        expect(findModel(settings, { model: "big" })?.provider).toBe("glm");
        expect(onShortlist(settings, { provider: "glm", model: "big" })).toBe(false);
        expect(allModels(settings).map((entry) => entry.model)).toEqual(["flash", "old", "big", "tiny"]);
        expect(effortLabel(settings, "high")).toBe("High");
        expect(effortLabel(settings, "x_high")).toBe("X high");
        expect(effortLabel(settings, undefined)).toBe("Default");
    });

    test("hides marked rows until a search", () => {
        const settings = parseModelSettings(wireSettings)!;
        expect(browseRows(settings.catalog, "").map((entry) => entry.model)).toEqual(["flash", "big"]);
        expect(browseRows(settings.catalog, "tiny").map((entry) => entry.model)).toEqual(["tiny"]);
        expect(browseRows(settings.catalog, "glm big").map((entry) => entry.model)).toEqual(["big"]);
    });

    test("@core blends prices the way Vera does", () => {
        for (const pricing of [{ input: 1, output: 4 }, { input: 0.27, output: 1.1 }, { input: 15, output: 75 }]) {
            expect(blendedRate(pricing)).toBe(veraBlendedRate(pricing));
        }
        expect(formatListed({ input: 0, output: 0 })).toBe("free");
        expect(formatListed({ input: 1.5, output: 4 })).toBe("$1.5 in, $4 out");
        expect(formatContext(128000)).toBe("128K");
        expect(formatContext(1_000_000)).toBe("1M");
    });

    test("builds the session lines that read and change the model", () => {
        expect(JSON.parse(getModelSettingsCommand("r1"))).toEqual({ type: "get_model_settings", requestId: "r1" });
        expect(JSON.parse(switchModelCommand("r2", "glm", "big"))).toEqual({
            type: "update_model_settings",
            requestId: "r2",
            patch: { provider: "glm", model: "big" },
        });
        expect(JSON.parse(switchModelCommand("r3", undefined, "big", null)).patch).toEqual({ model: "big", reasoningEffort: null });
        expect(JSON.parse(effortCommand("r4", "low")).patch).toEqual({ reasoningEffort: "low" });
    });

    test("@core New Chat model and effort picks update only the session", () => {
        expect(JSON.parse(newChatModelCommand("model", { provider: "glm", model: "big", switched: true }))).toEqual({
            type: "update_session_model_settings", requestId: "model", patch: { provider: "glm", model: "big" },
        });
        expect(JSON.parse(newChatModelCommand("model-effort", { model: "big", effort: "high", switched: true }))).toEqual({
            type: "update_session_model_settings", requestId: "model-effort", patch: { model: "big", reasoningEffort: "high" },
        });
        expect(JSON.parse(newChatModelCommand("effort", { model: "big", effort: null, switched: false }))).toEqual({
            type: "update_session_model_settings", requestId: "effort", patch: { reasoningEffort: null },
        });
        expect(JSON.parse(newChatModelCommand("level", { model: "big", effort: "low", switched: false }))).toEqual({
            type: "update_session_model_settings", requestId: "level", patch: { reasoningEffort: "low" },
        });
    });

    test("@core a model_settings reply and a refusal reach the watch", () => {
        const reply = parseSessionLine(JSON.stringify({ type: "model_settings", requestId: "r1", settings: wireSettings, pending: true, seq: 4 }));
        const refusal = parseSessionLine(JSON.stringify({ type: "model_settings_rejected", requestId: "r2", reason: "unavailable" }));
        expect(reply?.type).toBe("model_settings");
        expect(refusal?.type).toBe("model_settings_rejected");
        if (reply === undefined || refusal === undefined) return;
        const watched = reduceWatch(reduceWatch(initialWatch("a1"), reply), refusal);
        expect(watched.models?.requestId).toBe("r1");
        expect(watched.models?.pending).toBe(true);
        expect(watched.models?.settings.model).toBe("flash");
        expect(watched.modelRefused).toEqual({ requestId: "r2", reason: "unavailable" });
    });

    test("a direct settings reply can clear the saved catalog", () => {
        const full = parseSessionLine(JSON.stringify({ type: "model_settings", requestId: "r1", settings: wireSettings, pending: false }));
        const empty = parseSessionLine(JSON.stringify({ type: "model_settings", requestId: "desktop-models-crow", settings: { ...wireSettings, availableModels: [], pooled: [] }, pending: false }));
        if (full === undefined || empty === undefined) throw new Error("replies did not parse");
        const watched = reduceWatch(reduceWatch(initialWatch("crow"), full), empty);
        expect(watched.models?.settings.catalog).toEqual([]);
        expect(watched.models?.settings.shortlist).toEqual([]);
    });

    test("@core a reply with an empty catalog keeps the lists the watch already has", () => {
        const full = parseSessionLine(JSON.stringify({ type: "model_settings", requestId: "r1", settings: wireSettings, pending: false, seq: 4 }));
        const bare = { ...wireSettings, reasoningEffort: "low", availableModels: [], pooled: [{ provider: "deepseek", model: "flash", label: "flash", available: false, levels: [] }] };
        const effort = parseSessionLine(JSON.stringify({ type: "model_settings", requestId: "r2", settings: bare, pending: false, seq: 5 }));
        if (full === undefined || effort === undefined) throw new Error("replies did not parse");
        const watched = reduceWatch(reduceWatch(initialWatch("a1"), full), effort);
        const settings = watched.models?.settings;
        expect(settings?.effort).toBe("low");
        expect(settings?.shortlist.map((entry) => entry.model)).toEqual(["flash", "old"]);
        expect(settings?.catalog.map((entry) => entry.model)).toEqual(["flash", "big", "tiny"]);
        if (settings !== undefined) expect(findModel(settings, settings)?.levels.length).toBe(2);

        const fresh = parseSessionLine(JSON.stringify({ type: "model_settings", requestId: "r3", settings: { ...wireSettings, availableModels: [{ provider: "glm", model: "big", label: "Big", levels: [] }] }, pending: false, seq: 6 }));
        if (fresh === undefined) throw new Error("reply did not parse");
        expect(reduceWatch(watched, fresh).models?.settings.catalog.map((entry) => entry.model)).toEqual(["big"]);
    });
});
