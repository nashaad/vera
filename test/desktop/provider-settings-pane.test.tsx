import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";

import {
    ConnectedProviderRowView,
    ProviderCards,
    ProviderForgetConfirmation,
    providerEnabledNotice,
} from "../../clients/ui/src/pages/settings/ProviderCards.tsx";
import type { DesktopBridge, HostModelsResult, ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";
import { MODELS_REFRESH_OWNER, beginCatalogRefresh, endCatalogRefresh } from "../../clients/ui/src/models/catalog-refresh.ts";

const providers: readonly ProviderStatus[] = [
    { id: "anthropic", name: "Anthropic", methods: ["key"], connected: true, catalog_connected: true, enabled: true, connected_by: "key", custom: false },
    { id: "deepseek", name: "DeepSeek", methods: ["key"], connected: false, catalog_connected: false, enabled: true, custom: false },
    { id: "browser", name: "BrowserCo", methods: ["browser"], connected: true, catalog_connected: true, enabled: true, connected_by: "browser", custom: false },
    { id: "signin", name: "SignInCo", methods: ["browser"], connected: false, catalog_connected: false, enabled: true, custom: false },
    { id: "env", name: "EnvCo", methods: ["key"], connected: true, catalog_connected: true, enabled: true, connected_by: "environment", custom: false },
    { id: "local", name: "Local", methods: [], connected: false, catalog_connected: false, enabled: true, custom: false },
    { id: "custom", name: "Custom Endpoint", methods: ["key"], connected: true, catalog_connected: true, enabled: true, connected_by: "key", custom: true, endpoint: "https://api.example.test/v1" },
    { id: "unknown", name: "UnknownCo", methods: ["key"], connected: true, catalog_connected: true, enabled: true, custom: false },
    { id: "paused", name: "PausedCo", methods: ["key"], connected: true, catalog_connected: true, enabled: false, connected_by: "key", custom: false },
];

function renderCards(list: readonly ProviderStatus[] = providers): string {
    return renderToStaticMarkup(createElement(ProviderCards, {
        bridge: {} as DesktopBridge,
        providers: list,
        runningProvider: "anthropic",
        modelCounts: new Map([["anthropic", 2]]),
        onConnect: () => undefined,
        onCustom: () => undefined,
        onReload: () => undefined,
    }));
}

function rowView(extra: Record<string, unknown> = {}): string {
    return renderToStaticMarkup(createElement(ConnectedProviderRowView, {
        provider: providers[0]!,
        inUse: false,
        canRefresh: true,
        busy: false,
        confirming: false,
        onOpen: () => undefined,
        onToggle: () => undefined,
        onRefresh: () => undefined,
        onForget: () => undefined,
        onConfirmForget: () => undefined,
        onCancel: () => undefined,
        ...extra,
    }));
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

describe("Settings provider cards", () => {
    test("shows connected rows with a logo, one detail line and the host-reported method labels", () => {
        const html = renderCards();
        const text = html.replace(/<[^>]*>/g, "");
        expect(text).toContain("Anthropic");
        expect(text).toContain("Stored key · 2 models · in use by this chat");
        expect(text).toContain("Signed in · 0 models");
        expect(text).toContain("Environment · 0 models");
        expect(text).toContain("Custom · 0 models · api.example.test");
        expect(text).toContain("Connected · 0 models");
        expect(html).toContain("provider-row-logo");
        expect(html).not.toContain("provider-card-icon");
        expect(html).toContain("role=\"group\" aria-label=\"Anthropic\"");
        expect(html).toContain('role="switch" aria-checked="true"');
        expect(html).toContain('aria-label="More actions for Anthropic"');
        expect(html).toContain(">Show all →</button>");
        // Five connected rows show first; the rest sit behind Show all.
        expect(html).not.toContain("PausedCo");
        expect(html).toContain("Turning a provider off keeps its setup and stops new use.");
        expect(html).toContain("Sessions already on its models finish.");
    });

    test("shows add rows as full-width rows with + Connect and an and-more line", () => {
        const many = [
            ...providers,
            ...Array.from({ length: 6 }, (_, index): ProviderStatus => ({
                id: `extra-${index}`, name: `Extra ${index}`, methods: ["key"], connected: false,
                catalog_connected: false, enabled: true, custom: false,
            })),
        ];
        const html = renderCards(many);
        const text = html.replace(/<[^>]*>/g, "");
        expect(text).toContain("DeepSeek");
        expect(text).toContain("Key · API key");
        expect(text).toContain("Sign in · Sign in with your account");
        expect(text).toContain("Local · Runs on this machine");
        expect(text).toContain("Custom provider");
        expect(text).toContain("Any OpenAI-compatible endpoint by its base URL.");
        expect(html).toContain("<span aria-hidden=\"true\">+</span> Connect");
        // Five of the nine available providers show, so four sit behind the line.
        expect(html).not.toContain("Extra 5");
        expect(html).toContain("and 4 more");
    });

    test("shows the host's refusal beside the provider control", () => {
        const refusal = "Anthropic is assigned to compaction. Reassign that work before turning it off.";
        const html = rowView({ failure: refusal });
        expect(html).toContain("role=\"group\" aria-label=\"Anthropic\"");
        expect(html).toContain(`<p role="alert">${refusal}</p>`);
    });

    test("@core a successful Turn on shows the host's warning and Turn off clears it", () => {
        const warning = "OpenRouter is on, but its model list could not be refreshed. The saved list stands.";
        expect(providerEnabledNotice(true, warning)).toBe(warning);
        expect(providerEnabledNotice(false, warning)).toBeUndefined();
        expect(providerEnabledNotice(true, undefined)).toBeUndefined();

        const shown = rowView({ notice: warning });
        expect(shown).toContain(`<p role="status">${warning}</p>`);
        expect(shown).not.toContain("role=\"alert\"");

        expect(rowView()).not.toContain("role=\"status\"");
    });

    test("renders the existing inline Forget confirmation actions", () => {
        const html = renderToStaticMarkup(createElement(ProviderForgetConfirmation, {
            name: "Anthropic",
            busy: false,
            onForget: () => undefined,
            onCancel: () => undefined,
        }));
        expect(html).toContain("Forget Anthropic?");
        expect(html).toContain("saved connection and what it learned about its models");
        expect(html).toContain(">Forget</button>");
        expect(html).toContain(">Cancel</button>");
    });

    test("@core the provider menu refreshes and Show all reveals the rest", async () => {
        const calls: string[] = [];
        let finishRefresh: ((result: HostModelsResult) => void) | undefined;
        let refreshCount = 0;
        const refreshedModels = {
            model: "one",
            availableModels: Array.from({ length: 9 }, (_, index) => ({
                provider: "anthropic", model: `model-${index}`, label: `Model ${index}`, levels: [],
            })),
        };
        const many = [
            ...providers,
            ...Array.from({ length: 6 }, (_, index): ProviderStatus => ({
                id: `extra-${index}`, name: `Extra ${index}`, methods: ["key"], connected: false,
                catalog_connected: false, enabled: true, custom: false,
            })),
        ];
        const window = new Window({ url: "https://example.test/" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        const globals: Record<string, unknown> = {
            window, document: window.document, navigator: window.navigator, Node: window.Node,
            HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement,
            Event: window.Event, MouseEvent: window.MouseEvent,
            KeyboardEvent: window.KeyboardEvent, getComputedStyle: window.getComputedStyle.bind(window),
            IS_REACT_ACT_ENVIRONMENT: true,
        };
        for (const [key, value] of Object.entries(globals)) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        cleanup = async () => {
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        };
        const catalogBridge = {
            refreshCatalog: async (provider: string) => {
                calls.push(`refresh ${provider}`);
                refreshCount += 1;
                if (refreshCount === 1) {
                    return new Promise<HostModelsResult>((resolve) => { finishRefresh = resolve; });
                }
                return { ok: false, reason: "unavailable" };
            },
            forgetProvider: async (provider: string) => { calls.push(`forget ${provider}`); return { ok: true }; },
            setProviderEnabled: async (provider: string, enabled: boolean) => { calls.push(`toggle ${provider} ${enabled}`); return { ok: true }; },
        } as unknown as DesktopBridge;
        await act(async () => {
            root.render(createElement(ProviderCards, {
                bridge: catalogBridge,
                providers: many,
                refreshableProviders: ["anthropic"],
                runningProvider: "anthropic",
                modelCounts: new Map([["anthropic", 2]]),
                onConnect: (provider) => calls.push(`edit ${provider.id}`),
                onCustom: () => undefined,
                onReload: () => calls.push("reload"),
            }));
        });
        const dots = container.querySelector('button[aria-label="More actions for Anthropic"]') as HTMLButtonElement;
        const refreshItem = () => Array.from(window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((row) => row.textContent === "Refresh models");
        await act(async () => { dots.click(); });
        const item = refreshItem();
        expect(item).toBeDefined();
        await act(async () => {
            expect(beginCatalogRefresh(catalogBridge, MODELS_REFRESH_OWNER, "Refreshing models…")).toBe(true);
        });
        try {
            await act(async () => { item!.click(); });
            expect(calls).toEqual([]);
            expect(container.querySelector('[role="status"]')?.textContent).toBe("A refresh is already running.");
        } finally {
            await act(async () => { endCatalogRefresh(catalogBridge, { tone: "status", text: "Models refreshed. 1 model." }); });
        }
        expect(container.querySelector('[role="status"]')).toBeNull();
        await act(async () => { dots.click(); });
        const readyItem = refreshItem();
        expect(readyItem).toBeDefined();
        await act(async () => { readyItem!.click(); });
        expect(calls).toContain("refresh anthropic");
        expect(calls).not.toContain("reload");
        expect(container.querySelector('[role="status"]')?.textContent).toBe("Refreshing models…");
        await act(async () => {
            finishRefresh!({ ok: true, settings: refreshedModels });
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.querySelector('[role="status"]')?.textContent).toBe("Models refreshed. 9 models.");
        expect(calls).toContain("reload");

        const browserDots = container.querySelector('button[aria-label="More actions for BrowserCo"]') as HTMLButtonElement;
        await act(async () => { browserDots.click(); });
        const browserItems = Array.from(window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((row) => row.textContent);
        expect(browserItems).toEqual(["Edit key", "Forget"]);
        await act(async () => { window.document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true })); });

        await act(async () => { dots.click(); });
        const secondRefresh = Array.from(window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((row) => row.textContent === "Refresh models");
        await act(async () => {
            secondRefresh!.click();
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.querySelector('[role="alert"]')?.textContent).toBe("unavailable");
        expect(container.querySelector('[role="status"]')).toBeNull();

        const switches = container.querySelectorAll<HTMLButtonElement>('button[role="switch"]');
        await act(async () => { switches[0]!.click(); });
        expect(calls).toContain("toggle anthropic false");
        expect(calls).not.toContain("edit anthropic");

        expect(container.textContent).not.toContain("PausedCo");
        expect(container.textContent).not.toContain("Extra 5");
        const showAll = () => Array.from(container.querySelectorAll<HTMLButtonElement>(".provider-show-all"));
        await act(async () => { showAll()[0]!.click(); });
        await act(async () => { showAll()[1]!.click(); });
        expect(container.textContent).toContain("PausedCo");
        expect(container.textContent).toContain("Extra 5");
        expect(container.textContent).not.toContain("and 4 more");
    });

    test("@core a provider card keeps its refresh and result across leaving and returning", async () => {
        const window = new Window({ url: "https://example.test/" });
        const previous = new Map<string, PropertyDescriptor | undefined>();
        const globals: Record<string, unknown> = {
            window, document: window.document, navigator: window.navigator, Node: window.Node,
            HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Event: window.Event,
            MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent,
            getComputedStyle: window.getComputedStyle.bind(window), IS_REACT_ACT_ENVIRONMENT: true,
        };
        for (const [key, value] of Object.entries(globals)) {
            previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        const container = window.document.createElement("div");
        window.document.body.appendChild(container);
        const { createRoot } = await import("react-dom/client");
        const root = createRoot(container as unknown as HTMLElement);
        cleanup = async () => {
            await act(async () => { root.unmount(); });
            await window.happyDOM.close();
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        };
        let settle: ((result: HostModelsResult) => void) | undefined;
        const bridge = {
            refreshCatalog: async () => new Promise<HostModelsResult>((resolve) => { settle = resolve; }),
            forgetProvider: async () => ({ ok: true }),
            setProviderEnabled: async () => ({ ok: true }),
        } as unknown as DesktopBridge;
        const refreshedModels = {
            model: "one",
            availableModels: Array.from({ length: 9 }, (_, index) => ({
                provider: "anthropic", model: `model-${index}`, label: `Model ${index}`, levels: [],
            })),
        };
        const row = [providers[0]!];
        const renderCardsNow = async (reloads: string[], count: number) => {
            await act(async () => {
                root.render(createElement(ProviderCards, {
                    bridge,
                    providers: row,
                    refreshableProviders: ["anthropic"],
                    runningProvider: undefined,
                    modelCounts: new Map([["anthropic", count]]),
                    onConnect: () => undefined,
                    onCustom: () => undefined,
                    onReload: () => { reloads.push("reload"); },
                }));
            });
        };
        const leave = async () => { await act(async () => { root.render(createElement("div")); }); };
        const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); };
        const clickRefresh = async () => {
            const dots = container.querySelector('button[aria-label="More actions for Anthropic"]') as HTMLButtonElement;
            await act(async () => { dots.click(); });
            const item = Array.from(window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((entry) => entry.textContent === "Refresh models");
            await act(async () => { item!.click(); });
        };
        const finish = async (result: HostModelsResult) => {
            await act(async () => {
                settle!(result);
                await flush();
            });
        };
        try {
            const oldReloads: string[] = [];
            await renderCardsNow(oldReloads, 2);

            await clickRefresh();
            expect(container.querySelector('[role="status"]')?.textContent).toBe("Refreshing models…");
            await leave();
            await finish({ ok: true, settings: refreshedModels });
            expect(oldReloads).toEqual([]);
            const firstReloads: string[] = [];
            await renderCardsNow(firstReloads, 9);
            expect(container.querySelector('[role="status"]')?.textContent).toBe("Models refreshed. 9 models.");
            expect(container.textContent).toContain("9 models");
            await leave();
            await renderCardsNow(firstReloads, 9);
            expect(container.querySelector('[role="status"]')).toBeNull();

            await clickRefresh();
            await leave();
            await finish({ ok: false, reason: "unavailable" });
            const secondReloads: string[] = [];
            await renderCardsNow(secondReloads, 9);
            expect(container.querySelector('[role="alert"]')?.textContent).toBe("unavailable");
            await leave();
            await renderCardsNow(secondReloads, 9);
            expect(container.querySelector('[role="alert"]')).toBeNull();
            expect(container.querySelector('[role="status"]')).toBeNull();

            await clickRefresh();
            await leave();
            const thirdReloads: string[] = [];
            await renderCardsNow(thirdReloads, 9);
            expect(container.querySelector('[role="status"]')?.textContent).toBe("Refreshing models…");
            expect(container.querySelector('button[role="switch"]')?.hasAttribute("disabled")).toBe(true);
            await finish({ ok: true, settings: refreshedModels });
            expect(thirdReloads).toEqual(["reload"]);
            expect(container.querySelector('[role="status"]')?.textContent).toBe("Models refreshed. 9 models.");
            expect(container.querySelector('button[role="switch"]')?.hasAttribute("disabled")).toBe(false);
        } finally {
            await cleanup();
            cleanup = undefined;
        }
    });
});
