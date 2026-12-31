import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";

import { mapColors } from "../../extensions/vscode-theme-import/color-map.ts";
import { endPreviewOnEscape } from "../../clients/ui/src/customize/CatalogPreviewBar.tsx";
import { CATALOG_UNREACHABLE } from "../../clients/ui/src/customize/discover-themes.ts";
import type { DiscoverThemesState } from "../../clients/ui/src/customize/useDiscoverThemes.ts";
import { MoreThemes, MoreThemesView } from "../../clients/ui/src/pages/settings/MoreThemes.tsx";
import type { DesktopBridge } from "../../clients/ui/src/protocol/bridge.ts";
import type { CatalogPreview, CatalogTheme } from "../../clients/ui/src/protocol/extension-catalog.ts";
import { setImportedThemes } from "../../clients/ui/src/theme/imported-registry.ts";
import type { ImportedThemeSummary } from "../../clients/ui/src/theme/imported.ts";
import { storeTheme } from "../../clients/ui/src/theme/storage.ts";
import { importedThemeId } from "../../clients/ui/src/theme/tokens.ts";
import { PIRATE_CROW } from "./theme-fixtures.ts";

const CROW: ImportedThemeSummary = {
    slug: "crow.pack.crow-night",
    name: "Crow Night",
    type: "dark",
    source: "File crow-night.json",
    colors: mapColors(PIRATE_CROW.colors, "dark").colors,
    values: {},
};
const PALETTE = ["#07080a", "#deddd7", "#e8582a", "#6fe3d4", "#ff5f56"];

function theme(id: string, overrides: Partial<CatalogTheme> = {}): CatalogTheme {
    return { id, name: "Crow Night", version: "1.0.0", palette: PALETTE, installed: false, ...overrides };
}

function state(overrides: Partial<DiscoverThemesState>): DiscoverThemesState {
    const none = (): void => undefined;
    return {
        list: { phase: "ready", themes: [] },
        fetching: undefined,
        preview: undefined,
        keeping: false,
        failure: undefined,
        start: none,
        keep: none,
        cancel: none,
        retry: none,
        ...overrides,
    };
}

function markup(overrides: Partial<DiscoverThemesState>): string {
    return renderToStaticMarkup(createElement(MoreThemesView, { state: state(overrides) }));
}

test("@core the group renders nothing while loading, when the catalog is unavailable, and when no theme is left to add", () => {
    expect(markup({ list: { phase: "loading" } })).toBe("");
    expect(markup({ list: { phase: "unavailable" } })).toBe("");
    expect(markup({ list: { phase: "ready", themes: [] } })).toBe("");
    expect(markup({ list: { phase: "ready", themes: [theme("crow.pack", { installed: true })] } })).toBe("");
});

test("@core the group heads the uninstalled themes with one line and lists none that are installed", () => {
    const html = markup({
        list: { phase: "ready", themes: [theme("crow.pack"), theme("crow.two", { name: "A very long theme name that keeps going", installed: true })] },
    });
    expect(html).toContain("More themes");
    expect(html).toContain("Click one to try it.");
    expect(html).toContain('data-more-theme="crow.pack"');
    expect(html).not.toContain("crow.two");
    expect(html).not.toContain("A very long theme name");
});

test("@core a real load failure says why and offers Retry, under the same heading", () => {
    const html = markup({ list: { phase: "failed", reason: CATALOG_UNREACHABLE } });
    expect(html).toContain("More themes");
    expect(html).toContain(CATALOG_UNREACHABLE);
    expect(html).toContain("data-more-retry");
});

// A small DOM and a fake bridge, so the real hook, preview and Escape run.
interface Harness {
    readonly window: Window;
    readonly calls: string[];
    readonly catalog: { next: () => unknown };
    mount(): Promise<void>;
    unmount(): Promise<void>;
    // The page stays mounted behind another tab.
    hide(): Promise<void>;
    settle(): Promise<void>;
    theme(): string | null;
}

let harness: Harness | undefined;
const previousGlobals = new Map<string, PropertyDescriptor | undefined>();

function setGlobal(name: string, value: unknown): void {
    previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

beforeEach(() => {
    setImportedThemes([]);
});

afterEach(async () => {
    if (harness !== undefined) await harness.unmount();
    harness = undefined;
    for (const [name, descriptor] of previousGlobals) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, descriptor);
    }
    previousGlobals.clear();
    setImportedThemes([]);
});

function createHarness(readCatalog: () => unknown, previewTheme: () => unknown): Harness {
    const window = new Window({ url: "https://example.test/" });
    const calls: string[] = [];
    const bridge = {
        openExtensionCatalog: async () => {
            calls.push("open");
            return readCatalog();
        },
        closeExtensionCatalog: () => calls.push("close"),
        previewCatalogTheme: async (id: string) => {
            calls.push(`preview:${id}`);
            return previewTheme();
        },
        cancelDesktopExtension: (token: string) => calls.push(`cancel:${token}`),
        setTheme: () => undefined,
        setWindowBackground: () => undefined,
        windowTranslucencySupported: false,
    } as unknown as DesktopBridge;
    Object.defineProperty(window, "veraDesktop", { value: bridge });
    setGlobal("window", window);
    setGlobal("document", window.document);
    setGlobal("navigator", window.navigator);
    setGlobal("HTMLElement", window.HTMLElement);
    setGlobal("KeyboardEvent", window.KeyboardEvent);
    setGlobal("Node", window.Node);
    setGlobal("Event", window.Event);
    setGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    setGlobal("MutationObserver", window.MutationObserver);
    setGlobal("getComputedStyle", window.getComputedStyle.bind(window));
    storeTheme("light");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    let root: { render(element: ReactElement): void; unmount(): void } | undefined;
    const settle = async (): Promise<void> => {
        for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    return {
        window,
        calls,
        catalog: { next: readCatalog },
        async mount() {
            const { createRoot } = await import("react-dom/client");
            root = createRoot(container as unknown as HTMLElement);
            await act(async () => root?.render(createElement(MoreThemes)));
            await settle();
        },
        async unmount() {
            await act(async () => root?.unmount());
            root = undefined;
            await settle();
        },
        async hide() {
            await act(async () => root?.render(createElement(MoreThemes, { visible: false })));
            await settle();
        },
        settle,
        theme: () => window.document.documentElement.getAttribute("data-theme"),
    };
}

function catalogReady(themes: CatalogTheme[]): unknown {
    return { ok: true, available: true, themes };
}

function previewResult(): unknown {
    const preview: CatalogPreview = { token: "t1", id: "crow.pack", name: "Crow Night", version: "1.0.0", themes: [CROW] };
    return { ok: true, preview };
}

test("@core a failed load shows Retry, and Retry reads the catalog again", async () => {
    let attempt = 0;
    harness = createHarness(
        () => (attempt++ === 0 ? { ok: false, reason: CATALOG_UNREACHABLE } : catalogReady([theme("crow.pack")])),
        previewResult,
    );
    await harness.mount();
    const retry = harness.window.document.querySelector("[data-more-retry]") as unknown as HTMLButtonElement;
    expect(retry).not.toBeNull();
    await act(async () => retry.click());
    await harness.settle();
    expect(harness.calls.filter((call) => call === "open")).toHaveLength(2);
    expect(harness.window.document.querySelector('[data-more-theme="crow.pack"]')).not.toBeNull();
});

test("@core Escape ends a preview, restores the theme, and leaves the event open for Settings to see as handled", async () => {
    harness = createHarness(() => catalogReady([theme("crow.pack")]), previewResult);
    await harness.mount();
    await act(async () => (harness!.window.document.querySelector('[data-more-theme="crow.pack"]') as unknown as HTMLButtonElement).click());
    await harness.settle();
    expect(harness.window.document.querySelector("[data-catalog-bar]")).not.toBeNull();
    expect(harness.theme()).toBe(importedThemeId(CROW.slug));

    let seenByWindow: boolean | undefined;
    const onWindowKey = (event: KeyboardEvent): void => {
        seenByWindow = event.defaultPrevented;
    };
    harness.window.addEventListener("keydown", onWindowKey);
    await act(async () => void harness?.window.document.dispatchEvent(new harness.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
    await harness.settle();
    harness.window.removeEventListener("keydown", onWindowKey);

    expect(seenByWindow).toBe(true);
    expect(harness.window.document.querySelector("[data-catalog-bar]")).toBeNull();
    expect(harness.theme()).toBe("light");
    expect(harness.calls.some((call) => call.startsWith("cancel:"))).toBe(true);
});

test("@core leaving the section with a preview running restores the previous theme", async () => {
    harness = createHarness(() => catalogReady([theme("crow.pack")]), previewResult);
    await harness.mount();
    await act(async () => (harness!.window.document.querySelector('[data-more-theme="crow.pack"]') as unknown as HTMLButtonElement).click());
    await harness.settle();
    expect(harness.theme()).toBe(importedThemeId(CROW.slug));
    await harness.unmount();
    expect(harness.theme()).toBe("light");
    expect(harness.calls).toContain("close");
});

test("@core hiding the page with a preview running restores the previous theme and discards the download", async () => {
    harness = createHarness(() => catalogReady([theme("crow.pack")]), previewResult);
    await harness.mount();
    await act(async () => (harness!.window.document.querySelector('[data-more-theme="crow.pack"]') as unknown as HTMLButtonElement).click());
    await harness.settle();
    expect(harness.theme()).toBe(importedThemeId(CROW.slug));
    await harness.hide();
    expect(harness.theme()).toBe("light");
    expect(harness.calls).toContain("cancel:t1");
    expect(harness.calls).toContain("close");
});

test("@core Escape while Install is writing the preview leaves the preview on screen", () => {
    const calls: string[] = [];
    const event = { key: "Escape", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } } as unknown as KeyboardEvent;
    endPreviewOnEscape(event, { keeping: true, cancel: () => calls.push("cancel") });
    expect(event.defaultPrevented).toBe(true);
    expect(calls).toEqual([]);
});

test("@core keys other than Escape pass through the preview", () => {
    const calls: string[] = [];
    const event = { key: "Enter", defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } } as unknown as KeyboardEvent;
    endPreviewOnEscape(event, { keeping: false, cancel: () => calls.push("cancel") });
    expect(event.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
});
