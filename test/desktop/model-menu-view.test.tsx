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
import { publishFavoriteEntries, resetFavoriteEntries } from "../../clients/ui/src/models/favorites.ts";
import { currentToasts } from "../../clients/ui/src/overlays/toasts.ts";
import { DEFAULT_DESKTOP_FLAGS } from "../../clients/ui/src/state/desktopFlags.ts";
import { resetDesktopFlags, setDesktopFlags } from "../../clients/ui/src/state/useDesktopFlags.ts";
import type { ModelChoice, ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import { ViewEnvContext, type ViewEnvironment } from "../../clients/ui/src/views/env.tsx";

function entry(model: string, extra: Partial<ModelEntry> = {}): ModelEntry {
    return {
        provider: "one", model, label: model, available: true, verified: true, hidden: false,
        recommended: false, levels: [], ...extra,
    };
}

function fixtureSettings(plainRecommended = false, choiceModel = "Favorite", favoriteModels = ["Favorite"]): ModelSettings {
    const hard = entry("Hard", { recommended: true, recommendedOrder: 2, role: "Best for hard problems" });
    const everyday = entry("Everyday", { recommended: true, recommendedOrder: 1, role: "Everyday" });
    const quick = entry("Quick", { recommended: true, recommendedOrder: 0, ...(plainRecommended ? {} : { role: "Quick tasks" }) });
    const favorite = entry("Favorite");
    const recent = entry("Recent model");
    const gone = entry("Gone", { available: false });
    const byName = new Map([hard, everyday, quick, favorite, recent].map((item) => [item.model, item]));
    const extra = Array.from({ length: 45 }, (_, index) => entry(`Item ${String(index).padStart(2, "0")}`));
    const catalog = [quick, favorite, everyday, recent, hard, ...extra];
    if (choiceModel === "Gone") catalog.push(gone);
    return {
        provider: "one", model: choiceModel, efforts: [], shortlist: favoriteModels.map((name) => byName.get(name) ?? entry(name)),
        catalog,
        refreshableProviders: ["one"], providers: [{ id: "one", label: "Provider One" }],
    };
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
});

async function setup(deferProviders = false, usePill = false, plainRecommended = false, choiceModel = "Favorite", favoriteModels = ["Favorite"], discoverOn = true) {
    setDesktopFlags({ ...DEFAULT_DESKTOP_FLAGS, discover: discoverOn ? "on" : "off" });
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
    const state = { loads: 0, closes: 0, browses: 0, refreshes: 0, reloads: 0, picks: [] as ModelChoice[], shortlist: [] as { model: ModelChoice; on: boolean }[] };
    const settings = fixtureSettings(plainRecommended, choiceModel, favoriteModels);
    resetFavoriteEntries();
    publishFavoriteEntries(settings.shortlist);
    const providerResult = { ok: true, providers: [{ id: "one", name: "Provider One", connected: true, enabled: true }] };
    let connectProviders = (): void => {};
    const deferredProviders = new Promise<typeof providerResult>((resolve) => {
        connectProviders = () => resolve(providerResult);
    });
    const controls = {
        settings, choice: { provider: "one", model: choiceModel }, enabled: true,
        catalogBridge: {
            listProviders: async () => deferProviders ? deferredProviders : providerResult,
            refreshCatalog: async () => { state.refreshes += 1; return { ok: true }; },
        },
        reloadCatalog: async () => { state.reloads += 1; },
        actions: {
            pick: (choice: ModelChoice) => state.picks.push(choice),
            shortlist: async (model: ModelChoice, on: boolean) => { state.shortlist.push({ model, on }); return undefined; },
        },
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
        resetDesktopFlags();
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
    async function documentKey(value: string) {
        await act(async () => { window.document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })); });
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
    return { state, window, container, key, documentKey, fill, click, connectProviders, root };
}

test("the picker renders recent, a collapsible Recommended group and provider groups", async () => {
    const { state, container, key } = await setup();
    const labels = Array.from(container.querySelectorAll(".model-label"));
    expect(labels.map((node) => node.textContent)).toEqual(["Recent", "Providers"]);
    expect(Array.from(container.querySelectorAll(".model-group-name")).map((node) => node.textContent)).toEqual(["Recommended", "Provider One"]);
    expect(Array.from(container.querySelectorAll(".model-group-count")).map((node) => node.textContent)).toEqual(["3", "50"]);
    for (const header of container.querySelectorAll(".model-group-toggle")) {
        expect(Array.from(header.children).map((child) => child.getAttribute("class"))).toEqual(["model-group-name", "model-group-count"]);
        expect(header.querySelector(".provider-logo, .model-group-logo, .model-group-sparkle")).toBeNull();
    }
    expect(container.querySelectorAll(".model-group")[1]?.getAttribute("data-open")).toBe("true");
    expect(Array.from(container.querySelectorAll(".model-item-name")).map((node) => node.textContent))
        .toContain("Recent model");
    const quick = Array.from(container.querySelectorAll("button.model-item")).find((row) => row.querySelector(".model-item-name")?.textContent === "Quick");
    expect(quick?.querySelector(".model-item-meta")?.textContent).toBe("Provider One");
    expect(quick?.getAttribute("title")).toContain("Quick tasks");
    const recent = Array.from(container.querySelectorAll("button.model-item")).find((row) => row.querySelector(".model-item-name")?.textContent === "Recent model");
    expect(recent?.querySelector(".model-item-meta")?.textContent).toBe("Provider One");
    const grouped = Array.from(container.querySelectorAll("button.model-item")).filter((row) => row.querySelector(".model-item-name")?.textContent === "Quick").at(-1);
    expect(grouped?.querySelector(".model-item-meta")).toBeNull();
    expect(container.querySelector(".model-group-refresh")).toBeNull();
    expect(container.querySelector(".model-menu-footer .model-item-name")?.textContent).toBe("More models");
    expect(Array.from(container.querySelectorAll(".model-menu-footer .model-item-name")).map((node) => node.textContent))
        .toEqual(["More models", "Discover models"]);
    expect(Array.from(container.querySelectorAll(".model-menu-footer")).map((node) => node.getAttribute("title")))
        .toEqual(["Settings > Models", "Discover pane"]);
    expect(state.loads).toBe(1);
    await key("ArrowDown");
    await key("ArrowDown");
    await key("Enter");
    expect(state.picks).toEqual([{ provider: "one", model: "Favorite" }]);
    expect(state.closes).toBe(1);
});

test("Recommended leaves out a model Recent already shows and counts the rest", async () => {
    const { container } = await setup(false, false, false, "Quick");
    const recommendedCount = Array.from(container.querySelectorAll(".model-group"))
        .find((group) => group.querySelector(".model-group-name")?.textContent === "Recommended")
        ?.querySelector(".model-group-count");
    expect(recommendedCount?.textContent).toBe("2");
    const names = Array.from(container.querySelectorAll("button.model-item .model-item-name")).map((node) => node.textContent);
    // The Recent Quick row and its provider group row; Recommended no longer repeats it.
    expect(names.filter((name) => name === "Quick")).toHaveLength(2);
});

test("the Recommended header is hidden when Recent already shows every pick", async () => {
    const { container } = await setup(false, false, false, "Quick", ["Hard", "Everyday", "Quick"]);
    const names = Array.from(container.querySelectorAll(".model-group .model-group-name")).map((node) => node.textContent);
    expect(names).not.toContain("Recommended");
    expect(names).toContain("Provider One");
});

test("the current model's check shows once, where it first appears", async () => {
    const { container } = await setup();
    const checks = Array.from(container.querySelectorAll(".model-check"));
    expect(checks).toHaveLength(1);
    const checked = checks[0]!.closest("button.model-item");
    expect(checked?.querySelector(".model-item-name")?.textContent).toBe("Favorite");
    expect(checked?.querySelector(".model-hint")?.textContent).toBe("2");
    const duplicates = Array.from(container.querySelectorAll("button.model-item"))
        .filter((row) => row.querySelector(".model-item-name")?.textContent === "Favorite");
    expect(duplicates.length).toBeGreaterThan(1);
    for (const row of duplicates.slice(1)) {
        expect(row.querySelector(".model-check")).toBeNull();
        expect(row.getAttribute("aria-checked")).toBe("false");
    }
});

test("a rule separates Recommended and Providers from the block above", async () => {
    const { container } = await setup();
    const rules = Array.from(container.querySelectorAll(".model-section-rule"));
    expect(rules).toHaveLength(2);
    const after = rules.map((rule) => rule.parentElement?.nextElementSibling);
    expect(after[0]?.querySelector(".model-group-name")?.textContent).toBe("Recommended");
    expect(after[1]?.querySelector(".model-label")?.textContent).toBe("Providers");
    const css = readFileSync(join(import.meta.dir, "../../clients/ui/src/styles/models.css"), "utf8");
    expect(css).toContain(".model-section-rule {\n    height: calc(var(--vera-space) * 3);\n    border-bottom: thin solid var(--vera-border);\n}");
});

test("a group header shows its muted count right after the name, and its caret at the right edge", async () => {
    const { container } = await setup();
    for (const group of container.querySelectorAll(".model-group")) {
        const name = group.querySelector(".model-group-name");
        const count = group.querySelector(".model-group-count");
        expect(name?.nextElementSibling).toBe(count);
        expect(group.lastElementChild?.classList.contains("model-group-chevron")).toBe(true);
    }
    const css = readFileSync(join(import.meta.dir, "../../clients/ui/src/styles/models.css"), "utf8");
    expect(css).toContain(".model-group-count {\n    flex: 0 0 auto;\n    margin-left: calc(var(--vera-space) * 1);\n    color: var(--vera-text-disabled);\n}");
    expect(css).toContain(".model-group-chevron {\n    flex: 0 0 auto;\n    margin-left: auto;");
    // Group and footer rows share one right inset, so their carets end at the same x.
    expect(css).toContain(".model-group {\n    display: flex;\n    align-items: center;\n    height: calc(var(--vera-space) * 8);\n    padding: 0 calc(var(--vera-space) * 2);");
    expect(css).toContain(".model-menu .model-item {\n    display: flex;\n    flex: 1 1 auto;\n    gap: calc(var(--vera-space) * 2);\n    align-items: center;\n    min-width: 0;\n    width: 100%;\n    padding: calc(var(--vera-space) * 1.5) calc(var(--vera-space) * 2);");
    expect(css).toContain(".model-menu .model-menu-footer .model-chevron {\n    margin-left: auto;");
    expect(css).toContain(".model-menu-list {\n    position: relative;\n    flex: 1 1 auto;\n    min-height: 0;\n    overflow-y: auto;\n    scrollbar-gutter: stable;\n}");
    expect(css).toContain("padding-right: var(--model-list-gutter);");
});

test("the search and the fixed rows stay put while the list scrolls", async () => {
    const { container } = await setup();
    const menu = container.querySelector(".model-menu")!;
    const list = menu.querySelector(".model-menu-list")!;
    const tools = menu.querySelector(".model-menu-tools")!;
    const footers = menu.querySelector(".model-menu-footers")!;
    expect(tools.querySelector(".model-search")).not.toBeNull();
    expect(list.querySelector(".model-search")).toBeNull();
    expect(list.querySelector(".model-group")).not.toBeNull();
    expect(footers.textContent).not.toContain("Fast");
    expect(footers.textContent).not.toContain("Refresh models");
    expect(footers.textContent).toContain("More models");
    expect(footers.textContent).toContain("Discover models");
    expect(footers.textContent).not.toContain("·");
    expect(Array.from(menu.children).indexOf(footers)).toBeLessThan(Array.from(menu.children).indexOf(tools));
    const css = readFileSync(join(import.meta.dir, "../../clients/ui/src/styles/models.css"), "utf8");
    expect(css).toContain("    border: thin solid transparent;\n");
    expect(css).toContain(".model-menu .model-item:not([aria-disabled=\"true\"]):hover {\n    background: color-mix(in srgb, var(--vera-surface-selected) 92%, var(--vera-text));\n    border-color: var(--vera-border-input);\n}");
    expect(css).toContain(".model-menu .model-item[data-focused=\"true\"]:not([aria-disabled=\"true\"]) {\n    background: var(--vera-surface-selected);\n    border-color: var(--vera-focus);\n}");
});

test("a recommended row without a curated role still names its provider on one line", async () => {
    const { container } = await setup(false, false, true);
    const plain = Array.from(container.querySelectorAll("button.model-item")).find((row) => row.querySelector(".model-item-name")?.textContent === "Quick");
    expect(plain).toBeDefined();
    expect(plain?.querySelector(".model-item-sub")).toBeNull();
    expect(plain?.querySelector(".model-item-meta")?.textContent).toBe("Provider One");
    expect(plain?.getAttribute("title")).not.toContain("Quick tasks");
});

test("every picker row uses the same single-line span", async () => {
    const { container } = await setup();
    const wrappers = Array.from(container.querySelectorAll(".model-window-row"));
    expect(wrappers.length).toBeGreaterThan(0);
    for (const wrapper of wrappers) {
        expect(wrapper.classList.contains("model-window-row-single")).toBe(false);
        expect(wrapper.querySelector(".model-item-sub")).toBeNull();
    }
    const css = readFileSync(join(import.meta.dir, "../../clients/ui/src/styles/models.css"), "utf8");
    expect(css).toContain(".model-window-row {\n    height: calc(var(--vera-space) * 9);\n    overflow: hidden;\n}");
    expect(css).not.toContain(".model-window-row-single");
});

test("search, windowed keyboard navigation and the settings footer operate in the rendered menu", async () => {
    const { state, container, key, fill } = await setup();
    await fill("Item");
    expect(container.textContent).toContain("Item 00");
    expect(container.textContent).not.toContain("Item 20");
    for (let index = 0; index <= 20; index += 1) await key("ArrowDown");
    expect(container.textContent).toContain("Item 20");
    expect(container.querySelectorAll(".model-window-row").length).toBeLessThan(20);
    await key("Enter");
    expect(state.picks).toEqual([{ provider: "one", model: "Item 20" }]);
    expect(state.loads).toBe(1);
    await fill("");
    expect(container.querySelector(".model-group-refresh")).toBeNull();
    expect(container.querySelector('button[aria-label*="Refresh"]')).toBeNull();
    const footer = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.startsWith("More models"));
    expect(footer).toBeDefined();
    await act(async () => { footer!.click(); });
    expect(state.browses).toBe(1);
    expect(state.closes).toBe(2);
});

test("search results are flat, named by provider, and have no fold control", async () => {
    const { container, fill } = await setup();
    await fill("Item 00");
    expect(Array.from(container.querySelectorAll(".model-label")).map((node) => node.textContent)).toEqual(["Search results"]);
    expect(container.querySelector(".model-group")).toBeNull();
    expect(container.querySelector(".model-group-chevron")).toBeNull();
    const row = Array.from(container.querySelectorAll("button.model-item")).find((item) => item.querySelector(".model-item-name")?.textContent === "Item 00");
    expect(row?.querySelector(".model-item-meta")?.textContent).toBe("Provider One");
    expect(row?.parentElement?.querySelector(".model-star")).not.toBeNull();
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
    expect(state.picks).toEqual([{ provider: "one", model: "Recent model" }]);
});

test("number keys choose recent models when the search is empty", async () => {
    const { state, key } = await setup();
    await key("1");
    expect(state.picks).toEqual([{ provider: "one", model: "Recent model" }]);
    expect(state.closes).toBe(1);
});

test("number keys choose recent models when focus has left the menu", async () => {
    const { state, container, documentKey } = await setup();
    (container.querySelector(".model-label") as HTMLElement).click();
    await documentKey("2");
    expect(state.picks).toEqual([{ provider: "one", model: "Favorite" }]);
    expect(state.closes).toBe(1);
});

test("a number key on an unavailable Recent row says why instead of picking", async () => {
    const { state, container, documentKey } = await setup(false, false, false, "Gone");
    const gone = Array.from(container.querySelectorAll(".model-row")).find((row) => row.textContent?.includes("Gone"));
    expect(gone?.querySelector(".model-hint")?.textContent).toBe("2");
    await documentKey("2");
    expect(state.picks).toEqual([]);
    expect(state.closes).toBe(0);
    expect(currentToasts().at(-1)).toMatchObject({ text: "Gone: Its provider no longer offers this model", tone: "danger" });
});

test("the Discover footer is absent when the flag is off and More models stays", async () => {
    const { container } = await setup(false, false, false, "Favorite", ["Favorite"], false);
    expect(Array.from(container.querySelectorAll(".model-menu-footer .model-item-name")).map((node) => node.textContent))
        .toEqual(["More models"]);
    expect(container.querySelector("[title=\"Discover pane\"]")).toBeNull();
});

test("the favorites tab lists saved models with stars and empty copy without pins", async () => {
    const { container, click } = await setup();
    expect(container.querySelector(".model-star")).not.toBeNull();
    await click('button[role="tab"]:last-of-type');
    expect(container.querySelector(".model-tab[data-active=\"true\"]")?.textContent).toBe("Favorites");
    expect(container.textContent).toContain("Favorite");
    const css = readFileSync(join(import.meta.dir, "../../clients/ui/src/styles/models.css"), "utf8");
    expect(css).not.toContain(".model-pin");
});

test("every row has a star, favorites are filled and a star clears the favorite", async () => {
    const { state, container, click } = await setup();
    const rows = Array.from(container.querySelectorAll(".model-row"));
    expect(rows.every((row) => row.querySelector(".model-star") !== null)).toBe(true);
    const favorite = rows.find((row) => row.querySelector(".model-item-name")?.textContent === "Favorite");
    const star = favorite?.querySelector(".model-star") as HTMLButtonElement;
    expect(star.getAttribute("data-on")).toBe("true");
    expect(star.getAttribute("aria-pressed")).toBe("true");
    const other = rows.find((row) => row.querySelector(".model-item-name")?.textContent === "Recent model");
    expect(other?.querySelector(".model-star")?.getAttribute("data-on")).toBeNull();
    await act(async () => { star.click(); });
    expect(state.shortlist).toEqual([{ model: { provider: "one", model: "Favorite" }, on: false }]);
    expect(container.querySelector(".model-star[data-on=\"true\"]")).toBeNull();
});

test("every picker row keeps a check slot before its number and star", async () => {
    const { container } = await setup();
    const rows = Array.from(container.querySelectorAll(".model-row button.model-item"));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
        expect(Array.from(row.children).map((child) => child.className)).toEqual(["model-item-text", "model-check-slot", "model-hint"]);
    }
    const recent = rows.find((row) => row.querySelector(".model-item-name")?.textContent === "Recent model");
    expect(recent?.querySelector(".model-check-slot .model-check")).toBeNull();
    expect(recent?.querySelector(".model-hint")?.textContent).toBe("1");
    expect(recent?.parentElement?.querySelector(".model-star")).not.toBeNull();
    const current = rows.find((row) => row.querySelector(".model-item-name")?.textContent === "Favorite");
    expect(current?.querySelector(".model-check-slot .model-check")).not.toBeNull();
    expect(current?.querySelector(".model-hint")?.textContent).toBe("2");
});

test("a provider group collapses and its show-all row opens Settings on that provider", async () => {
    const { state, container, window } = await setup();
    const provider = Array.from(container.querySelectorAll(".model-group-toggle")).find((button) => button.textContent?.includes("Provider One"));
    await act(async () => { (provider as HTMLButtonElement).click(); });
    expect(container.textContent).not.toContain("Item 00");
    await act(async () => { (provider as HTMLButtonElement).click(); });
    const list = container.querySelector(".model-menu-list") as HTMLElement;
    await act(async () => {
        list.scrollTop = 100000;
        list.dispatchEvent(new window.Event("scroll"));
    });
    const more = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.startsWith("Show all 50"));
    expect(more).toBeDefined();
    await act(async () => { more!.click(); });
    expect(state.browses).toBe(1);
});
