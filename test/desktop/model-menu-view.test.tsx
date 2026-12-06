import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { ModelMenu } from "../../clients/ui/src/models/ModelMenu.tsx";
import { ModelPill } from "../../clients/ui/src/models/ModelPill.tsx";
import { createRecentModelLoader } from "../../clients/ui/src/models/recent.ts";
import type { ModelControls } from "../../clients/ui/src/models/controls.ts";
import type { ModelChoice, ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";

function entry(model: string, extra: Partial<ModelEntry> = {}): ModelEntry {
    return {
        provider: "one", model, label: model, available: true, verified: true, hidden: false,
        onPareto: false, recommended: false, levels: [], ...extra,
    };
}

function fixtureSettings(plainRecommended = false): ModelSettings {
    const hard = entry("Hard", { recommended: true, recommendedOrder: 2, role: "Best for hard problems" });
    const everyday = entry("Everyday", { recommended: true, recommendedOrder: 1, role: "Everyday" });
    const quick = entry("Quick", { recommended: true, recommendedOrder: 0, ...(plainRecommended ? {} : { role: "Quick tasks" }) });
    const favorite = entry("Favorite");
    const recent = entry("Recent model");
    const extra = Array.from({ length: 45 }, (_, index) => entry(`Item ${String(index).padStart(2, "0")}`));
    return {
        provider: "one", model: "Favorite", efforts: [], shortlist: [favorite],
        catalog: [quick, favorite, everyday, recent, hard, ...extra],
        refreshableProviders: ["one"], providers: [{ id: "one", label: "Provider One" }],
    };
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function setup(deferProviders = false, usePill = false, plainRecommended = false) {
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
    const state = { loads: 0, closes: 0, browses: 0, refreshes: 0, reloads: 0, picks: [] as ModelChoice[] };
    const settings = fixtureSettings(plainRecommended);
    const providerResult = { ok: true, providers: [{ id: "one", name: "Provider One", connected: true, enabled: true }] };
    let connectProviders = (): void => {};
    const deferredProviders = new Promise<typeof providerResult>((resolve) => {
        connectProviders = () => resolve(providerResult);
    });
    const controls = {
        settings, choice: { provider: "one", model: "Favorite" }, enabled: true,
        catalogBridge: {
            listProviders: async () => deferProviders ? deferredProviders : providerResult,
            refreshCatalog: async () => { state.refreshes += 1; return { ok: true }; },
        },
        reloadCatalog: async () => { state.reloads += 1; },
        actions: { pick: (choice: ModelChoice) => state.picks.push(choice) },
    } as unknown as ModelControls;
    const environment = {
        listAgents: async (options: unknown) => {
            state.loads += 1;
            expect(options).toEqual({ limit: 10, order: "recent", include: ["model"] });
            return { agents: [{ facts: { model: { provider: "one", model: "Recent model" } } }] };
        },
    } as unknown as ViewEnvironment;
    const loadRecent = createRecentModelLoader(environment.listAgents);
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    cleanup = async () => {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    await act(async () => {
        root.render(<ViewEnvContext.Provider value={environment}>
            {usePill ? <ModelPill controls={controls} onBrowse={() => { state.browses += 1; }} />
                : <ModelMenu controls={controls} settings={settings} loadRecent={loadRecent} onClose={() => { state.closes += 1; }}
                    onBrowse={() => { state.browses += 1; }} />}
        </ViewEnvContext.Provider>);
    });
    if (usePill) await act(async () => { (container.querySelector(".model-pill") as HTMLButtonElement).click(); });
    const input = container.querySelector("input")!;
    async function key(value: string) {
        await act(async () => { input.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true })); });
    }
    async function fill(value: string) {
        await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
            input.dispatchEvent(new window.Event("input", { bubbles: true }));
        });
    }
    async function click(selector: string) {
        const button = container.querySelector(selector) as HTMLButtonElement | null;
        if (button === null) throw new Error(`Missing button: ${selector}`);
        await act(async () => { button.click(); });
    }
    return { state, window, container, key, fill, click, connectProviders, root };
}

test("the picker renders its sections and loads recents only when opened", async () => {
    const { state, container, key } = await setup();
    const headings = Array.from(container.querySelectorAll(".model-label"));
    expect(headings.map((node) => node.textContent)).toEqual(["Recommended", "Favorites", "Recent", "All models"]);
    const auto = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Auto");
    expect(auto?.getAttribute("aria-disabled")).toBe("true");
    const recommended: Element[] = [];
    for (let row = headings[0]!.nextElementSibling; row !== null && !row.classList.contains("model-label"); row = row.nextElementSibling) {
        recommended.push(row);
    }
    expect(recommended.map((row) => row.querySelector(".model-item-name")?.textContent)).toEqual(["Hard", "Everyday", "Quick"]);
    expect(recommended.map((row) => row.querySelector(".model-item-sub")?.textContent))
        .toEqual(["Best for hard problems", "Everyday", "Quick tasks"]);
    expect(headings[1]?.nextElementSibling?.querySelector(".model-item-sub")?.textContent).toBe("Provider One");
    expect(headings[2]?.nextElementSibling?.textContent).toContain("Recent model");
    expect(container.querySelector(".model-catalog-provider")?.textContent).toBe("Provider One");
    expect(container.querySelector(".model-catalog-window-row .model-item-sub")).toBeNull();
    expect(container.querySelector(".model-menu-footer .model-item-name")?.textContent).toBe("All models 50 · Settings");
    expect(Array.from(container.querySelectorAll(".model-menu-footer .model-item-name")).map((node) => node.textContent))
        .toEqual(["All models 50 · Settings", "Discover models · Open pane"]);
    expect(state.loads).toBe(1);
    await key("ArrowDown");
    await key("ArrowDown");
    expect(state.loads).toBe(1);
    await key("Enter");
    expect(state.picks).toEqual([{ provider: "one", model: "Everyday" }]);
    expect(state.closes).toBe(1);
});

test("the search and the fixed rows stay put while the list scrolls", async () => {
    const { container } = await setup();
    const menu = container.querySelector(".model-menu")!;
    const list = menu.querySelector(".model-menu-list")!;
    const footers = menu.querySelector(".model-menu-footers")!;
    expect(menu.querySelector(".model-search")?.closest(".model-menu-list")).toBeNull();
    expect(list.querySelector(".model-search")).toBeNull();
    expect(list.querySelector(".model-catalog-page")).not.toBeNull();
    expect(footers.textContent).toContain("Fast");
    expect(footers.textContent).toContain("Refresh models");
    expect(footers.textContent).toContain("All models 50 · Settings");
    expect(footers.textContent).toContain("Discover models · Open pane");
    const css = readFileSync(join(import.meta.dir, "../../clients/ui/src/styles/models.css"), "utf8");
    expect(css).toContain("    border: thin solid transparent;\n");
    expect(css).toContain(".model-menu .model-item:not([aria-disabled=\"true\"]):hover {\n    background: color-mix(in srgb, var(--vera-surface-selected) 92%, var(--vera-text));\n    border-color: var(--vera-border-input);\n}");
    expect(css).toContain(".model-menu .model-item[data-focused=\"true\"]:not([aria-disabled=\"true\"]) {\n    background: var(--vera-surface-selected);\n    border-color: var(--vera-focus);\n}");
});

test("a recommended row without a curated role has no role line or raw provider id", async () => {
    const { container } = await setup(false, false, true);
    const headings = Array.from(container.querySelectorAll(".model-label"));
    const recommended: Element[] = [];
    for (let row = headings[0]!.nextElementSibling; row !== null && !row.classList.contains("model-label"); row = row.nextElementSibling) {
        recommended.push(row);
    }
    const plain = recommended.find((row) => row.querySelector(".model-item-name")?.textContent === "Quick");
    expect(plain).toBeDefined();
    expect(plain?.querySelector(".model-item-sub")).toBeNull();
    expect(plain?.textContent).not.toContain("one");
});

test("search, windowed keyboard navigation, refresh and the settings footer operate in the rendered menu", async () => {
    const { state, container, key, fill, click } = await setup();
    await fill("Item");
    expect(Array.from(container.querySelectorAll("button")).some((button) => button.textContent === "Auto")).toBe(false);
    expect(container.textContent).toContain("Item 00");
    expect(container.textContent).not.toContain("Item 20");
    for (let index = 0; index <= 20; index += 1) await key("ArrowDown");
    expect(container.textContent).toContain("Item 20");
    expect(container.querySelectorAll(".model-catalog-window-row").length).toBeLessThan(20);
    await key("Enter");
    expect(state.picks).toEqual([{ provider: "one", model: "Item 20" }]);
    expect(state.loads).toBe(1);
    const refresh = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Refresh models");
    expect(refresh).toBeDefined();
    await act(async () => { refresh!.click(); });
    expect(state.refreshes).toBe(1);
    expect(state.reloads).toBe(1);
    const footer = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.startsWith("All models"));
    expect(footer).toBeDefined();
    await act(async () => { footer!.click(); });
    expect(state.browses).toBe(1);
    expect(state.closes).toBe(2);
});

test("closing the focused menu sends focusout before its input is removed", async () => {
    const { window, container } = await setup(false, true);
    const input = container.querySelector("input")!;
    expect(window.document.activeElement).toBe(input);
    let connectedAtFocusOut = false;
    input.addEventListener("focusout", () => { connectedAtFocusOut = input.isConnected; });
    await act(async () => { window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(connectedAtFocusOut).toBe(true);
    expect(container.querySelector(".model-menu")).toBeNull();
    expect(window.document.activeElement).toBe(window.document.body);
});

test("a late provider list cannot move the keyboard selection to a different model", async () => {
    const { state, key, connectProviders } = await setup(true);
    await key("ArrowDown");
    await act(async () => { connectProviders(); });
    await key("Enter");
    expect(state.picks).toEqual([]);
    await key("ArrowDown");
    await key("Enter");
    expect(state.picks).toEqual([{ provider: "one", model: "Hard" }]);
});

test("number keys choose favorites when the search is empty", async () => {
    const { state, key } = await setup();
    await key("1");
    expect(state.picks).toEqual([{ provider: "one", model: "Favorite" }]);
    expect(state.closes).toBe(1);
});
