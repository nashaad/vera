import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { KeyStep, keyEcho } from "../../clients/ui/src/pages/settings/provider-wizard/KeyStep.tsx";
import { ModelStep } from "../../clients/ui/src/pages/settings/provider-wizard/ModelStep.tsx";
import { StarterStep } from "../../clients/ui/src/pages/settings/provider-wizard/StarterStep.tsx";
import { DiscoverStep } from "../../clients/ui/src/pages/settings/provider-wizard/DiscoverStep.tsx";
import { ProviderStep } from "../../clients/ui/src/pages/settings/provider-wizard/ProviderStep.tsx";
import { ProviderWizardFooter } from "../../clients/ui/src/pages/settings/provider-wizard/ProviderWizardFooter.tsx";
import { directoryCountLine, directoryProvider } from "../../clients/ui/src/pages/settings/provider-wizard/directory.ts";
import { KeySaveConfirmation, keySaveConfirmation, ProviderWizard, showsDiscoverStep } from "../../clients/ui/src/pages/settings/ProviderWizard.tsx";
import type { ModelEntry } from "../../clients/ui/src/models/settings.ts";
import { preferredStarter, starterSelection } from "../../clients/ui/src/models/recommendations.ts";
import type { DirectoryMatch, ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

const providers: readonly ProviderStatus[] = [
    { id: "deepseek", name: "DeepSeek", methods: ["key"], connected: false, catalog_connected: false, enabled: true, custom: false },
    { id: "local", name: "Local endpoint", methods: [], connected: true, catalog_connected: true, enabled: true, connected_by: "none", endpoint: "http://localhost:11434", custom: false },
    { id: "custom", name: "Custom Endpoint", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: true, endpoint: "http://localhost:8080" },
];

const models: readonly ModelEntry[] = [
    { provider: "deepseek", model: "deepseek-v4-pro", label: "DeepSeek V4 Pro", verified: false, hidden: false, recommended: true, levels: [{ id: "max", label: "Max" }, { id: "high", label: "High" }, { id: "off", label: "Off" }], defaultLevel: "high", available: true },
    { provider: "deepseek", model: "deepseek-flash", label: "DeepSeek V4.1 Flash 1017", pricing: { input: 0.1, output: 0.3 }, verified: false, hidden: false, recommended: false, levels: [{ id: "max", label: "Max" }, { id: "high", label: "High" }, { id: "off", label: "Off" }], defaultLevel: "high", available: true },
];

describe("provider wizard components", () => {
    test("starter cards use available curated models for the connected provider", () => {
        const choices = [
            { ...models[0]!, role: "Best for hard problems", description: "For hard problems" },
            { ...models[1]!, recommended: true, role: "Quick tasks" },
            { ...models[0]!, provider: "other", model: "other-model", label: "Other model" },
            { ...models[0]!, model: "unavailable", label: "Unavailable", available: false },
        ];
        const html = renderToStaticMarkup(createElement(StarterStep, { models: choices, provider: "deepseek", providerName: "DeepSeek", model: "deepseek-v4-pro", query: "", onModelChange: () => undefined, onQueryChange: () => undefined }));
        expect(html).toContain("Connected to DeepSeek");
        expect(html).toContain("These are our current picks from what DeepSeek offers.");
        expect(html).toContain("Choose another model");
        expect(html).toContain("Best for hard problems");
        expect(html).toContain("Quick tasks");
        expect(html).toContain("For hard problems");
        expect(html).not.toContain("Other model");
        expect(html).not.toContain("Unavailable");
        expect(html).not.toContain("$0.1");
        expect(html).toContain("Vera also sets background models");
    });

    test("starters with no curated roles drop the role line and the provider id", () => {
        const choices = [{ ...models[1]!, recommended: true, role: undefined, description: "Plain description" }];
        const html = renderToStaticMarkup(createElement(StarterStep, { models: choices, provider: "deepseek", providerName: "DeepSeek", model: "deepseek-flash", query: "", onModelChange: () => undefined, onQueryChange: () => undefined }));
        expect(html).toContain("Connected to DeepSeek");
        expect(html).toContain("Plain description");
        expect(html).not.toContain("provider-wizard-starter-role");
        expect(html).not.toContain(">deepseek<");
        expect(html).not.toContain("Vera also sets background models");
    });

    test("one curated role keeps the slot for every starter", () => {
        const choices = [
            { ...models[0]!, role: "Best for hard problems" },
            { ...models[1]!, recommended: true, role: undefined },
        ];
        const html = renderToStaticMarkup(createElement(StarterStep, { models: choices, provider: "deepseek", providerName: "DeepSeek", model: "deepseek-v4-pro", query: "", onModelChange: () => undefined, onQueryChange: () => undefined }));
        expect((html.match(/provider-wizard-starter-role/g) ?? []).length).toBe(2);
        expect(html).toContain("Best for hard problems");
    });

    test("@core no starter cards leave only the title and the full list", () => {
        const plain = models.map((entry) => ({ ...entry, recommended: false }));
        const html = renderToStaticMarkup(createElement(StarterStep, { models: plain, provider: "deepseek", providerName: "DeepSeek", model: "", query: "", onModelChange: () => undefined, onQueryChange: () => undefined }));
        expect(html).toContain("Pick a model to start with");
        expect(html).toContain("provider-wizard-model-search");
        expect(html).not.toContain("These are our current picks");
        expect(html).not.toContain("No recommended models");
        expect(html).not.toContain("Connected to DeepSeek");
        expect(html).not.toContain("provider-wizard-starter-cards");
        expect(html).not.toContain("checked");
    });

    test("@core the starter preselection is Everyday, else the first card", () => {
        const cards = [
            { ...models[0]!, role: "Quick tasks" },
            { ...models[1]!, role: "Everyday" },
        ];
        expect(preferredStarter(cards)?.model).toBe("deepseek-flash");
        expect(preferredStarter([cards[0]!])?.model).toBe("deepseek-v4-pro");
        expect(preferredStarter([])).toBeUndefined();
    });

    test("@core a later model step starts empty without cards and keeps a saved model", () => {
        const plain = models.map((entry) => ({ ...entry, recommended: false }));
        expect(starterSelection(plain, "deepseek", "")).toBe("");
        expect(starterSelection(plain, "deepseek", "deepseek-flash")).toBe("deepseek-flash");
        expect(starterSelection(plain, "deepseek", "gone")).toBe("");
        const cards = [{ ...models[0]!, role: "Quick tasks", recommended: true }, { ...models[1]!, role: "Everyday", recommended: true }];
        expect(starterSelection(cards, "deepseek", "")).toBe("deepseek-flash");
        expect(starterSelection(cards, "deepseek", "deepseek-v4-pro")).toBe("deepseek-v4-pro");
    });

    test("Discover step names the chosen model and offers an opt-in card", () => {
        const html = renderToStaticMarkup(createElement(DiscoverStep, { chosenModel: "DeepSeek V4 Pro", showDiscover: false, onShowDiscoverChange: () => undefined }));
        expect(html).toContain("You&#x27;re set with DeepSeek V4 Pro");
        expect(html).toContain("Like comparing models?");
        expect(html).toContain("Discover is an optional side pane with the charts our team posts");
        expect(html).toContain("Show Discover in the sidebar");
        expect(html).toContain("Off by default. Turn it on or off later from the toolbar.");
        expect(html).toContain("type=\"checkbox\"");
        expect(html).not.toContain("checked");
    });

    test("the Discover step follows the first-run model step only while the flag is on", () => {
        expect(showsDiscoverStep(true, true)).toBe(true);
        expect(showsDiscoverStep(true, false)).toBe(false);
        expect(showsDiscoverStep(false, true)).toBe(false);
    });

    test("wizard footer carries the step's line and is absent on the provider list", () => {
        const modelFoot = renderToStaticMarkup(createElement(ProviderWizardFooter, { step: "model", replacing: false, busy: false, id: "", apiKey: "", model: "deepseek-v4-pro", note: "No scores or prices here. Just what each one is good at." }));
        expect(modelFoot).toContain("No scores or prices here. Just what each one is good at.");
        const extrasFoot = renderToStaticMarkup(createElement(ProviderWizardFooter, { step: "extras", replacing: false, busy: false, id: "", apiKey: "", model: "deepseek-v4-pro", note: "Discover lives in its own pane and can only suggest a model." }));
        expect(extrasFoot).toContain("Discover lives in its own pane and can only suggest a model.");
        const providerFoot = renderToStaticMarkup(createElement(ProviderWizardFooter, { step: "provider", replacing: false, busy: false, id: "", apiKey: "", model: "" }));
        expect(providerFoot).toBe("");
    });
    test("successful key save confirmation renders with both bundled models", () => {
        const confirmation = keySaveConfirmation("DeepSeek", "fake-key", true);
        expect(confirmation).toBe("DeepSeek key works");
        const html = renderToStaticMarkup(createElement("section", null,
            createElement(KeySaveConfirmation, { message: confirmation! }),
            createElement(ModelStep, { models, model: "deepseek-v4-pro", query: "", onModelChange: () => undefined, onQueryChange: () => undefined }),
        ));
        expect(html).toContain('<p class="provider-wizard-success" role="status">DeepSeek key works</p>');
        expect(html).toContain("DeepSeek V4 Pro");
        expect(html).toContain("DeepSeek V4.1 Flash 1017");
        expect(html).not.toContain("$0.1 / $0.3");
    });

    test("keyless saves and unsuccessful replacements have no confirmation", () => {
        expect(keySaveConfirmation("DeepSeek", "", true)).toBeUndefined();
        expect(keySaveConfirmation("DeepSeek", "fake-key", false)).toBeUndefined();
        expect(keySaveConfirmation("DeepSeek", "   ", true)).toBeUndefined();
    });

    test("initial render opens a supplied provider directly and waits for an id-only open", () => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
        Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
        try {
            const supplied = renderToStaticMarkup(createElement(ProviderWizard, { onClose: () => undefined, initialProviderStatus: providers[0] }));
            expect(supplied).toContain("Connect DeepSeek");
            expect(supplied).toContain("DeepSeek API key");
            expect(supplied).not.toContain("Connect a provider");
            expect(supplied).not.toContain("Search providers");
            const idOnly = renderToStaticMarkup(createElement(ProviderWizard, { onClose: () => undefined, initialProvider: "deepseek" }));
            expect(idOnly).toBe("");
            const withoutProvider = renderToStaticMarkup(createElement(ProviderWizard, { onClose: () => undefined }));
            expect(withoutProvider).toBe("");
        } finally {
            if (previous === undefined) Reflect.deleteProperty(globalThis, "window");
            else Object.defineProperty(globalThis, "window", previous);
        }
    });

    test("first run fills the window and a later opening keeps the modal", () => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
        Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
        try {
            const page = renderToStaticMarkup(createElement(ProviderWizard, { onClose: () => undefined, initialProviderStatus: providers[0], firstRun: true, mode: "page" }));
            expect(page).toContain('class="provider-wizard-page"');
            expect(page).toContain("provider-wizard-sheet-page");
            expect(page).not.toContain("provider-wizard-scrim");
            const modal = renderToStaticMarkup(createElement(ProviderWizard, { onClose: () => undefined, initialProviderStatus: providers[0] }));
            expect(modal).toContain('class="provider-wizard-scrim"');
            expect(modal).not.toContain("provider-wizard-sheet-page");
        } finally {
            if (previous === undefined) Reflect.deleteProperty(globalThis, "window");
            else Object.defineProperty(globalThis, "window", previous);
        }
    });

    test("provider list shows key and local connection methods and custom row", () => {
        const html = renderToStaticMarkup(createElement(ProviderStep, { providers, runningProvider: "custom", query: "", onChoose: () => undefined, onCustom: () => undefined }));
        expect(html).toContain("Connected");
        expect(html).toContain("Add a provider");
        expect(html).toContain("DeepSeek");
        expect(html).toContain("Key");
        expect(html).toContain("Local endpoint");
        expect(html).toContain("Local");
        expect(html).not.toContain("localhost:11434");
        expect(html).toContain("localhost:8080");
        expect(html).toContain('class="provider-card-label">In use</span>');
        expect(html).not.toContain("provider-wizard-provider-icon");
        expect(html).not.toContain("›");
        expect(html).toContain("Custom provider");
        const filtered = renderToStaticMarkup(createElement(ProviderStep, { providers, query: "deep", onChoose: () => undefined, onCustom: () => undefined }));
        expect(filtered).toContain("DeepSeek");
        expect(filtered).not.toContain("Local endpoint");
    });

    test("provider key screen uses the provider-specific label and environment state", () => {
        const common = { custom: false, id: "deepseek", endpoint: "", apiKey: "", replacing: false, busy: false, onIdChange: () => undefined, onEndpointChange: () => undefined, onKeyChange: () => undefined, onReplace: () => undefined };
        const keyScreen = renderToStaticMarkup(createElement(KeyStep, { ...common, provider: providers[0] }));
        expect(keyScreen).not.toContain("<h3>");
        expect(keyScreen).toContain("Enter your DeepSeek API key.");
        expect(keyScreen).toContain('aria-label="DeepSeek API key"');
        const environment = renderToStaticMarkup(createElement(KeyStep, { ...common, provider: { ...providers[0]!, connected: true, connected_by: "environment" } }));
        expect(environment).toContain("Provided by the environment");
        expect(environment).not.toContain("Stored in Vera");
        expect(environment).toContain(">Replace</button>");
        expect(environment).not.toContain('aria-label="DeepSeek API key"');
        const replacing = renderToStaticMarkup(createElement(KeyStep, { ...common, replacing: true, provider: { ...providers[0]!, connected: true, connected_by: "environment" } }));
        expect(replacing).not.toContain("Provided by the environment");
        expect(replacing).toContain('aria-label="DeepSeek API key"');
    });

    test("key echo never repeats a short key and only previews a long-key prefix", () => {
        const common = { custom: false, id: "deepseek", endpoint: "", replacing: true, busy: false, onIdChange: () => undefined, onEndpointChange: () => undefined, onKeyChange: () => undefined, onReplace: () => undefined };
        expect(keyEcho("abc")).toBe("3 characters");
        expect(keyEcho("abcdef")).toBe("6 characters");
        expect(keyEcho("sk-123456-secret")).toBe("16 characters, starting sk-123…");
        const unfocused = renderToStaticMarkup(createElement(KeyStep, { ...common, apiKey: "sk-123456-secret" }));
        expect(unfocused).not.toContain("provider-wizard-key-echo");
    });

    test("key actions submit the form for connect, sign in, and stored keys", () => {
        const common = { step: "key" as const, replacing: false, busy: false, id: "deepseek", apiKey: "fake-key", model: "" };
        const connect = renderToStaticMarkup(createElement(ProviderWizardFooter, { ...common, provider: providers[0] }));
        expect(connect).toContain('type="submit"');
        expect(connect).toContain(">Continue</button>");
        const browser = renderToStaticMarkup(createElement(ProviderWizardFooter, { ...common, provider: { ...providers[0]!, methods: ["browser"] } }));
        expect(browser).toContain(">Sign in</button>");
        const stored = renderToStaticMarkup(createElement(ProviderWizardFooter, { ...common, provider: { ...providers[0]!, connected: true } }));
        expect(stored).toContain(">Continue</button>");
        const modelAction = renderToStaticMarkup(createElement(ProviderWizardFooter, { ...common, step: "model", model: "deepseek-v4-pro" }));
        expect(modelAction).toContain('type="submit"');
        expect(modelAction).toContain(">Use this model</button>");
        const setupAction = renderToStaticMarkup(createElement(ProviderWizardFooter, { ...common, step: "model", model: "deepseek-v4-pro", firstRun: true }));
        expect(setupAction).toContain(">Check and use</button>");
    });

    test("model search and rows show available model metadata", () => {
        const html = renderToStaticMarkup(createElement(ModelStep, {
            models,
            model: "deepseek-v4-pro",
            query: "flash",
            onModelChange: () => undefined,
            onQueryChange: () => undefined,
        }));
        expect(html).toContain("aria-label=\"Search models\"");
        expect(html).toContain('placeholder="Search models"');
        expect(html).not.toContain("visually-hidden");
        expect(html).toContain("DeepSeek V4.1 Flash 1017");
        expect(html).not.toContain("$0.1 / $0.3");
        expect(html).not.toContain("DeepSeek V4 Pro");
        expect(models.map((entry) => entry.model)).toEqual(["deepseek-v4-pro", "deepseek-flash"]);
        expect(models.map((entry) => entry.levels.map((level) => level.id))).toEqual([["max", "high", "off"], ["max", "high", "off"]]);
        expect(models.map((entry) => entry.defaultLevel)).toEqual(["high", "high"]);
        expect(models.find((entry) => entry.recommended)?.model).toBe("deepseek-v4-pro");
    });
});

describe("provider wizard directory", () => {
    const moonshot: DirectoryMatch = { id: "moonshotai", name: "Moonshot AI", host: "api.moonshot.ai", api: "https://api.moonshot.ai/v1", protocol: "openai-chat", env: "MOONSHOT_API_KEY" };

    test("an empty search shows the muted count line and no directory rows", () => {
        const html = renderToStaticMarkup(createElement(ProviderStep, { providers, query: "", directory: [], directoryTotal: 296, onChoose: () => undefined, onChooseDirectory: () => undefined, onCustom: () => undefined }));
        expect(html).toContain(directoryCountLine(296));
        expect(html).toContain("Type to search 296 more providers");
        expect(html).not.toContain("provider-wizard-directory-row");
    });

    test("a search lists directory matches with their name and host and drops the count line", () => {
        const html = renderToStaticMarkup(createElement(ProviderStep, { providers, query: "moon", directory: [moonshot], directoryTotal: 1, onChoose: () => undefined, onChooseDirectory: () => undefined, onCustom: () => undefined }));
        expect(html).toContain("provider-wizard-directory-row");
        expect(html).toContain("Moonshot AI");
        expect(html).toContain("api.moonshot.ai");
        expect(html).not.toContain("more providers");
    });

    test("a directory choice opens the key step with its address and environment variable", () => {
        const provider = directoryProvider(moonshot);
        expect(provider).toMatchObject({ id: "moonshotai", name: "Moonshot AI", methods: ["key"], custom: false, endpoint: "https://api.moonshot.ai/v1", protocol: "openai-chat" });
        const html = renderToStaticMarkup(createElement(KeyStep, { provider, custom: false, id: "moonshotai", endpoint: "https://api.moonshot.ai/v1", apiKey: "", envName: moonshot.env, replacing: false, busy: false, onIdChange: () => undefined, onEndpointChange: () => undefined, onKeyChange: () => undefined, onReplace: () => undefined }));
        expect(html).toContain("Enter your Moonshot AI API key.");
        expect(html).toContain("Or set MOONSHOT_API_KEY in the environment.");
        expect(html).toContain('value="https://api.moonshot.ai/v1"');
        expect(html).not.toContain("Provider name");
    });
});
