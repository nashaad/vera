import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";

import { modelRows, ModelsEmptyState, ModelsSection } from "../../clients/ui/src/pages/settings/ModelsSection.tsx";
import { ModelsBrowser } from "../../clients/ui/src/models/browser/ModelsBrowser.tsx";
import type { ModelControls } from "../../clients/ui/src/models/controls.ts";
import { resetFavoriteEntries } from "../../clients/ui/src/models/favorites.ts";
import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import type { ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";

const providers: readonly ProviderStatus[] = [
    { id: "openai", name: "OpenAI", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
    { id: "deepseek", name: "DeepSeek", methods: ["key"], connected: false, catalog_connected: false, enabled: true, custom: false },
];

function entry(provider: string, index: number): ModelEntry {
    return {
        provider,
        model: `model-${index}`,
        label: `Model ${index}`,
        verified: false,
        hidden: false,
        recommended: false,
        levels: [],
        available: true,
    };
}

const settings: ModelSettings = {
    provider: "openai",
    model: "model-0",
    efforts: [],
    shortlist: [entry("openai", 2), entry("openai", 1)],
    catalog: [...Array.from({ length: 61 }, (_, index) => entry("openai", index)), entry("deepseek", 0)],
    refreshableProviders: ["openai"],
};

describe("Settings Models section", () => {
    test("orders kept models first, excludes disconnected providers, and searches labels and providers", () => {
        const rows = modelRows(settings, providers, "");
        expect(rows.slice(0, 2).map((row) => row.model)).toEqual(["model-2", "model-1"]);
        expect(rows).toHaveLength(61);
        expect(modelRows(settings, providers, "OPENAI")).toHaveLength(61);
        expect(modelRows(settings, providers, "model-5")).toHaveLength(11);
    });

    test("exposes browser controls and pages the catalog", () => {
        resetFavoriteEntries();
        const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
        Object.defineProperty(globalThis, "window", { configurable: true, value: { veraDesktop: undefined } });
        const html = renderToStaticMarkup(createElement(ModelsSection, { onProviders: () => undefined }));
        if (previousWindow === undefined) delete (globalThis as typeof globalThis & { window?: Window }).window;
        else Object.defineProperty(globalThis, "window", previousWindow);
        expect(html).toContain("The host did not list its models.");
        const controls = { settings, choice: { provider: "openai", model: "model-0" }, enabled: true, actions: {} } as ModelControls;
        const browser = renderToStaticMarkup(createElement(ModelsBrowser, { controls }));
        expect(browser).toContain("Search models");
        expect(browser).toContain("Hide not offered");
        expect(browser).toContain("Model 0");
        expect(browser).toContain("62 models");
        expect(browser).not.toContain("WA score");
        const empty = renderToStaticMarkup(createElement(ModelsEmptyState, { onProviders: () => undefined }));
        expect(empty).toContain(">Connect a provider</button> to choose its models.");
    });

    test.each([["on", true], ["off", false]] as const)("with Discover %s, the link to it is shown: %p", (discover, shown) => {
        setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, discover });
        try {
            const controls = { settings, choice: { provider: "openai", model: "model-0" }, enabled: true, actions: {} } as ModelControls;
            const browser = renderToStaticMarkup(createElement(ModelsBrowser, { controls }));
            expect(browser.includes("Compare in Discover")).toBe(shown);
        } finally {
            resetDesktopFlags();
        }
    });
});
