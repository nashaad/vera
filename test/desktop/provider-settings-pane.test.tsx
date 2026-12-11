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
import type { DesktopBridge, ProviderStatus } from "../../clients/ui/src/protocol/bridge.ts";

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
        await act(async () => {
            root.render(createElement(ProviderCards, {
                bridge: {
                    refreshCatalog: async (provider: string) => { calls.push(`refresh ${provider}`); return { ok: true }; },
                    forgetProvider: async (provider: string) => { calls.push(`forget ${provider}`); return { ok: true }; },
                    setProviderEnabled: async (provider: string, enabled: boolean) => { calls.push(`toggle ${provider} ${enabled}`); return { ok: true }; },
                } as unknown as DesktopBridge,
                providers: many,
                runningProvider: "anthropic",
                modelCounts: new Map([["anthropic", 2]]),
                onConnect: (provider) => calls.push(`edit ${provider.id}`),
                onCustom: () => undefined,
                onReload: () => calls.push("reload"),
            }));
        });
        const dots = container.querySelector('button[aria-label="More actions for Anthropic"]') as HTMLButtonElement;
        await act(async () => { dots.click(); });
        const item = Array.from(window.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((row) => row.textContent === "Refresh models");
        expect(item).toBeDefined();
        await act(async () => { item!.click(); });
        expect(calls).toContain("refresh anthropic");
        expect(calls).toContain("reload");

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
});
