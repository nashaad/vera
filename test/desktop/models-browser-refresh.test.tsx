import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { resetFavoriteEntries } from "../../clients/ui/src/models/favorites.ts";
import { beginCatalogRefresh, endCatalogRefresh, providerRefreshOwner } from "../../clients/ui/src/models/catalog-refresh.ts";
import { ModelsBrowser } from "../../clients/ui/src/models/browser/ModelsBrowser.tsx";
import type { ModelControls } from "../../clients/ui/src/models/controls.ts";
import type { HostModelsResult, ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";
import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";

test("Models page refresh button follows the provider and reports progress and results", async () => {
    resetFavoriteEntries();
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, Node: window.Node, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Event: window.Event, MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const make = (provider: string, model: string): ModelEntry => ({ provider, model, label: model, available: true, verified: true, hidden: false, recommended: false, levels: [] });
    const settings: ModelSettings = {
        provider: "openrouter",
        model: "or-a",
        efforts: [],
        shortlist: [],
        catalog: [make("openrouter", "or-a"), make("deepseek", "ds-a")],
        refreshableProviders: ["openrouter", "local", "off"],
        providers: [
            { id: "openrouter", label: "OpenRouter" },
            { id: "deepseek", label: "DeepSeek" },
            { id: "local", label: "Local" },
        ],
    };
    const providers: readonly ProviderStatus[] = [
        { id: "openrouter", name: "OpenRouter", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
        { id: "deepseek", name: "DeepSeek", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
        { id: "local", name: "Local", methods: [], connected: true, catalog_connected: true, enabled: true, custom: false },
        { id: "off", name: "Off", methods: ["key"], connected: true, catalog_connected: true, enabled: false, custom: false },
    ];
    const refreshes: string[] = [];
    const reloads: number[] = [];
    let settle: ((result: HostModelsResult) => void) | undefined;
    const raw = (counts: Record<string, number>): HostModelsResult => ({
        ok: true,
        settings: {
            model: "openrouter/or-a",
            availableModels: Object.entries(counts).flatMap(([provider, count]) => Array.from({ length: count }, (_, index) => ({
                provider, model: `${provider}-${index}`, label: `${provider} ${index}`, levels: [],
            }))),
        },
    });
    const controls = {
        settings,
        choice: { provider: "openrouter", model: "or-a" },
        enabled: true,
        catalogBridge: {
            listProviders: async () => ({ ok: true, providers, needsSetup: false }),
            refreshCatalog: async (provider: string) => {
                refreshes.push(provider);
                return new Promise<HostModelsResult>((resolve) => { settle = resolve; });
            },
        },
        reloadCatalog: async () => { reloads.push(reloads.length + 1); },
        actions: { pick: () => undefined, shortlist: async () => undefined, probe: async () => ({ ok: true }) },
    } as unknown as ModelControls;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = () => container.querySelector<HTMLButtonElement>(".models-refresh");
    const select = () => container.querySelector<HTMLSelectElement>('select[aria-label="Provider"]')!;
    const status = () => container.querySelector<HTMLElement>(".models-refresh-status");
    const statusText = () => status()?.textContent;
    const statusFollowsToolbar = () => {
        const toolbar = container.querySelector(".models-toolbar");
        const note = status();
        return toolbar !== null && note !== null && toolbar.nextElementSibling === note;
    };
    const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
    try {
        await act(async () => {
            root.render(<ModelsBrowser controls={controls} />);
            await flush();
        });
        expect(button()?.textContent).toBe("Refresh all");

        await act(async () => {
            expect(beginCatalogRefresh(controls.catalogBridge, providerRefreshOwner("local"), "Refreshing Local models…")).toBe(true);
        });
        try {
            await act(async () => { button()!.click(); });
            expect(refreshes).toEqual([]);
            expect(statusText()).toBe("A refresh is already running.");
            expect(status()?.getAttribute("role")).toBe("status");
            expect(statusFollowsToolbar()).toBe(true);
        } finally {
            await act(async () => { endCatalogRefresh(controls.catalogBridge, { tone: "status", text: "Models refreshed. 1 model." }); });
        }
        expect(status()).toBeNull();

        await act(async () => { button()!.click(); });
        expect(refreshes).toEqual(["openrouter"]);
        expect(statusText()).toBe("Refreshing OpenRouter models…");
        expect(status()?.getAttribute("role")).toBe("status");
        expect(statusFollowsToolbar()).toBe(true);
        expect(container.querySelector(".sheet-note")).toBeNull();
        expect(button()?.disabled).toBe(true);
        await act(async () => {
            settle!(raw({ openrouter: 3 }));
            await flush();
        });
        expect(refreshes).toEqual(["openrouter", "local"]);
        expect(statusText()).toBe("Refreshing Local models…");
        expect(reloads).toHaveLength(1);
        await act(async () => {
            settle!(raw({ local: 2 }));
            await flush();
        });
        expect(refreshes).toEqual(["openrouter", "local"]);
        expect(reloads).toHaveLength(2);
        expect(statusText()).toBe("Models refreshed. 5 models.");
        expect(status()?.getAttribute("role")).toBe("status");
        expect(button()?.disabled).toBe(false);

        await act(async () => {
            select().value = "openrouter";
            select().dispatchEvent(new window.Event("change", { bubbles: true }));
        });
        expect(button()?.textContent).toBe("Refresh all");
        await act(async () => { button()!.click(); });
        expect(refreshes).toEqual(["openrouter", "local", "openrouter"]);
        expect(statusText()).toBe("Refreshing OpenRouter models…");
        await act(async () => {
            settle!(raw({ openrouter: 3 }));
            await flush();
        });
        expect(statusText()).toBe("Refreshing Local models…");
        expect(reloads).toHaveLength(3);
        await act(async () => {
            settle!(raw({ local: 2 }));
            await flush();
        });
        expect(statusText()).toBe("Models refreshed. 5 models.");
        expect(reloads).toHaveLength(4);

        await act(async () => {
            select().value = "any";
            select().dispatchEvent(new window.Event("change", { bubbles: true }));
        });
        await act(async () => { button()!.click(); });
        await act(async () => {
            settle!(raw({ openrouter: 3 }));
            await flush();
        });
        expect(statusText()).toBe("Refreshing Local models…");
        expect(reloads).toHaveLength(5);
        await act(async () => {
            settle!({ ok: false, reason: "provider down" });
            await flush();
        });
        expect(statusText()).toBe("Refreshed 1 provider. Local: provider down");
        expect(status()?.getAttribute("role")).toBe("alert");
        expect(statusFollowsToolbar()).toBe(true);
        expect(reloads).toHaveLength(6);

        await act(async () => {
            select().value = "deepseek";
            select().dispatchEvent(new window.Event("change", { bubbles: true }));
        });
        expect(button()?.textContent).toBe("Refresh all");

        await act(async () => {
            select().value = "any";
            select().dispatchEvent(new window.Event("change", { bubbles: true }));
        });
        expect(button()?.textContent).toBe("Refresh all");
        await act(async () => {
            root.render(<ModelsBrowser controls={{ ...controls, settings: { ...settings, refreshableProviders: [] } }} />);
            await flush();
        });
        expect(button()).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});


function modelsTestDom() {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, Node: window.Node, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Event: window.Event, MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    return {
        window,
        restore: () => {
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
    };
}

test("Models page keeps its refresh and result across leaving and returning", async () => {
    resetFavoriteEntries();
    const dom = modelsTestDom();
    const { window } = dom;
    const make = (provider: string, model: string): ModelEntry => ({ provider, model, label: model, available: true, verified: true, hidden: false, recommended: false, levels: [] });
    const settingsWith = (count: number): ModelSettings => ({
        provider: "openrouter",
        model: "openrouter-0",
        efforts: [],
        shortlist: [],
        catalog: Array.from({ length: count }, (_, index) => make("openrouter", `openrouter-${index}`)),
        refreshableProviders: ["openrouter"],
        providers: [{ id: "openrouter", label: "OpenRouter" }],
    });
    const providers: readonly ProviderStatus[] = [
        { id: "openrouter", name: "OpenRouter", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
    ];
    let settle: ((result: HostModelsResult) => void) | undefined;
    const bridge = {
        listProviders: async () => ({ ok: true, providers, needsSetup: false }),
        refreshCatalog: async () => new Promise<HostModelsResult>((resolve) => { settle = resolve; }),
    };
    const controlsFor = (count: number, reloads: string[]): ModelControls => ({
        settings: settingsWith(count),
        choice: { provider: "openrouter", model: "openrouter-0" },
        enabled: true,
        catalogBridge: bridge,
        reloadCatalog: async () => { reloads.push("reload"); },
        actions: { pick: () => undefined, shortlist: async () => undefined, probe: async () => ({ ok: true }) },
    } as unknown as ModelControls);
    const raw = (count: number): HostModelsResult => ({
        ok: true,
        settings: {
            model: "openrouter/openrouter-0",
            availableModels: Array.from({ length: count }, (_, index) => ({
                provider: "openrouter", model: `openrouter-${index}`, label: `OpenRouter ${index}`, levels: [],
            })),
        },
    });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = () => container.querySelector<HTMLButtonElement>(".models-refresh");
    const status = () => container.querySelector<HTMLElement>(".models-refresh-status");
    const statusText = () => status()?.textContent;
    const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
    try {
        const oldReloads: string[] = [];
        await act(async () => {
            root.render(<ModelsBrowser controls={controlsFor(1, oldReloads)} initialProvider="openrouter" />);
            await flush();
        });
        await act(async () => { button()!.click(); });
        expect(statusText()).toBe("Refreshing OpenRouter models…");
        expect(button()?.disabled).toBe(true);

        await act(async () => { root.render(<></>); });
        const newReloads: string[] = [];
        await act(async () => {
            root.render(<ModelsBrowser controls={controlsFor(1, newReloads)} initialProvider="openrouter" />);
            await flush();
        });
        expect(statusText()).toBe("Refreshing OpenRouter models…");
        expect(button()?.disabled).toBe(true);

        await act(async () => {
            settle!(raw(3));
            await flush();
        });
        expect(oldReloads).toEqual([]);
        expect(newReloads).toEqual(["reload"]);
        expect(statusText()).toBe("Models refreshed. 3 models.");
        expect(button()?.disabled).toBe(false);
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        dom.restore();
    }
});

test("a Models result that ended away shows once and is gone on the next visit", async () => {
    resetFavoriteEntries();
    const dom = modelsTestDom();
    const { window } = dom;
    const make = (provider: string, model: string): ModelEntry => ({ provider, model, label: model, available: true, verified: true, hidden: false, recommended: false, levels: [] });
    const settingsWith = (count: number): ModelSettings => ({
        provider: "openrouter",
        model: "openrouter-0",
        efforts: [],
        shortlist: [],
        catalog: Array.from({ length: count }, (_, index) => make("openrouter", `openrouter-${index}`)),
        refreshableProviders: ["openrouter"],
        providers: [{ id: "openrouter", label: "OpenRouter" }],
    });
    const providers: readonly ProviderStatus[] = [
        { id: "openrouter", name: "OpenRouter", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
    ];
    let settle: ((result: HostModelsResult) => void) | undefined;
    const bridge = {
        listProviders: async () => ({ ok: true, providers, needsSetup: false }),
        refreshCatalog: async () => new Promise<HostModelsResult>((resolve) => { settle = resolve; }),
    };
    const controlsFor = (count: number): ModelControls => ({
        settings: settingsWith(count),
        choice: { provider: "openrouter", model: "openrouter-0" },
        enabled: true,
        catalogBridge: bridge,
        reloadCatalog: async () => {},
        actions: { pick: () => undefined, shortlist: async () => undefined, probe: async () => ({ ok: true }) },
    } as unknown as ModelControls);
    const raw = (count: number): HostModelsResult => ({
        ok: true,
        settings: {
            model: "openrouter/openrouter-0",
            availableModels: Array.from({ length: count }, (_, index) => ({
                provider: "openrouter", model: `openrouter-${index}`, label: `OpenRouter ${index}`, levels: [],
            })),
        },
    });
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const button = () => container.querySelector<HTMLButtonElement>(".models-refresh");
    const status = () => container.querySelector<HTMLElement>(".models-refresh-status");
    const statusText = () => status()?.textContent;
    const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
    const visit = async (count: number) => {
        await act(async () => {
            root.render(<ModelsBrowser controls={controlsFor(count)} initialProvider="openrouter" />);
            await flush();
        });
    };
    const leave = async () => { await act(async () => { root.render(<></>); }); };
    try {
        await visit(1);
        await act(async () => { button()!.click(); });
        await leave();
        await act(async () => {
            settle!(raw(3));
            await flush();
        });

        await visit(3);
        expect(statusText()).toBe("Models refreshed. 3 models.");
        expect(status()?.getAttribute("role")).toBe("status");
        expect(Array.from(container.querySelectorAll(".models-tab-count")).some((node) => node.textContent === "3")).toBe(true);
        await leave();
        await visit(3);
        expect(status()).toBeNull();

        await act(async () => { button()!.click(); });
        expect(statusText()).toBe("Refreshing OpenRouter models…");
        await leave();
        await act(async () => {
            settle!({ ok: false, reason: "provider down" });
            await flush();
        });
        await visit(3);
        expect(statusText()).toBe("Refresh failed. OpenRouter: provider down");
        expect(status()?.getAttribute("role")).toBe("alert");
        await leave();
        await visit(3);
        expect(status()).toBeNull();
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        dom.restore();
    }
});


test("model details refresh button refreshes only its provider and keeps the selection", async () => {
    resetFavoriteEntries();
    const dom = modelsTestDom();
    const { window } = dom;
    const make = (provider: string, model: string, available = true): ModelEntry => ({
        provider, model, label: model, available, verified: true, hidden: false, recommended: false, levels: [],
    });
    let settings: ModelSettings = {
        provider: "openrouter",
        model: "or-a",
        efforts: [],
        shortlist: [],
        catalog: [
            make("openrouter", "or-a"),
            make("openrouter", "or-old", false),
            make("deepseek", "ds-a"),
            make("local", "local-a"),
            make("off", "off-a"),
        ],
        refreshableProviders: ["openrouter", "local", "off"],
        providers: [
            { id: "openrouter", label: "OpenRouter" },
            { id: "deepseek", label: "DeepSeek" },
            { id: "local", label: "Local" },
            { id: "off", label: "Off" },
        ],
    };
    const providers: readonly ProviderStatus[] = [
        { id: "openrouter", name: "OpenRouter", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
        { id: "deepseek", name: "DeepSeek", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
        { id: "local", name: "Local", methods: [], connected: true, catalog_connected: true, enabled: true, custom: false },
        { id: "off", name: "Off", methods: ["key"], connected: true, catalog_connected: true, enabled: false, custom: false },
    ];
    const refreshes: string[] = [];
    let reloads = 0;
    let settle: ((result: HostModelsResult) => void) | undefined;
    const raw = (provider: string, count: number): HostModelsResult => ({
        ok: true,
        settings: {
            model: "openrouter/or-a",
            availableModels: Array.from({ length: count }, (_, index) => ({
                provider, model: `${provider}-${index}`, label: `${provider} ${index}`, levels: [],
            })),
        },
    });
    const controls = () => ({
        settings,
        choice: { provider: "openrouter", model: "or-a" },
        enabled: true,
        catalogBridge: {
            listProviders: async () => ({ ok: true, providers, needsSetup: false }),
            refreshCatalog: async (provider: string) => {
                refreshes.push(provider);
                return new Promise<HostModelsResult>((resolve) => { settle = resolve; });
            },
        },
        reloadCatalog: async () => { reloads += 1; },
        actions: { pick: () => undefined, shortlist: async () => undefined, probe: async () => ({ ok: true }) },
    } as unknown as ModelControls);
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    const panel = () => container.querySelector<HTMLElement>(".models-detail");
    const panelButton = () => Array.from(panel()!.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent === "Refresh provider");
    const panelStatus = () => container.querySelector<HTMLElement>(".models-detail-refresh");
    const stripStatus = () => container.querySelector<HTMLElement>(".models-refresh-status:not(.models-detail-refresh)");
    const toolbarButton = () => container.querySelector<HTMLButtonElement>(".models-refresh");
    const row = (model: string) => Array.from(container.querySelectorAll<HTMLElement>(".models-row:not(.models-row-head)")).find((node) => node.textContent?.includes(model));
    const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
    try {
        await act(async () => {
            root.render(<ModelsBrowser controls={controls()} />);
            await flush();
        });
        expect(panel()?.querySelector(".models-detail-name")?.textContent).toBe("or-a");
        expect(panelButton()?.getAttribute("title")).toBe("Refresh OpenRouter models");
        const footChildren = Array.from(panel()!.querySelector(".models-detail-foot")!.children);
        const noteIndex = footChildren.findIndex((node) => node.classList.contains("models-note"));
        const refreshIndex = footChildren.findIndex((node) => node === panelButton());
        expect(noteIndex).toBeGreaterThanOrEqual(0);
        expect(refreshIndex).toBeGreaterThan(noteIndex);
        await act(async () => { panelButton()!.click(); });
        expect(refreshes).toEqual(["openrouter"]);
        expect(stripStatus()?.textContent).toBe("Refreshing OpenRouter models…");
        expect(panelStatus()?.textContent).toBe("Refreshing OpenRouter models…");
        expect(panelStatus()?.getAttribute("role")).toBe("status");
        expect(panelButton()?.disabled).toBe(true);
        expect(toolbarButton()?.disabled).toBe(true);
        await act(async () => {
            settle!(raw("openrouter", 2));
            await flush();
        });
        expect(reloads).toBe(1);
        expect(stripStatus()?.textContent).toBe("Models refreshed. 2 models.");
        expect(panelStatus()?.textContent).toBe("Models refreshed. 2 models.");
        expect(panelButton()?.disabled).toBe(false);
        expect(toolbarButton()?.disabled).toBe(false);

        settings = { ...settings, catalog: [make("openrouter", "or-a"), make("openrouter", "or-old", false), make("openrouter", "or-new"), ...settings.catalog.slice(2)] };
        await act(async () => {
            root.render(<ModelsBrowser controls={controls()} />);
            await flush();
        });
        expect(panel()?.querySelector(".models-detail-name")?.textContent).toBe("or-a");
        expect(row("or-a")?.getAttribute("data-on")).toBe("true");

        await act(async () => { row("ds-a")!.click(); });
        expect(panel()?.querySelector(".models-detail-name")?.textContent).toBe("ds-a");
        expect(panelButton()).toBeUndefined();

        await act(async () => { row("off-a")!.click(); });
        expect(panel()?.querySelector(".models-detail-name")?.textContent).toBe("off-a");
        expect(panelButton()).toBeUndefined();

        await act(async () => { row("or-old")!.click(); });
        expect(panel()?.querySelector(".models-detail-provider")?.textContent).toContain("not offered now");
        expect(panelButton()?.disabled).toBe(false);
        await act(async () => { panelButton()!.click(); });
        expect(refreshes).toEqual(["openrouter", "openrouter"]);
        expect(panel()?.querySelector(".models-detail-name")?.textContent).toBe("or-old");
        await act(async () => {
            settle!({ ok: false, reason: "provider down" });
            await flush();
        });
        expect(stripStatus()?.textContent).toBe("Refresh failed. OpenRouter: provider down");
        expect(panelStatus()?.textContent).toBe("Refresh failed. OpenRouter: provider down");
        expect(panelStatus()?.getAttribute("role")).toBe("alert");
        expect(panel()?.querySelector(".models-detail-name")?.textContent).toBe("or-old");
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        dom.restore();
    }
});
