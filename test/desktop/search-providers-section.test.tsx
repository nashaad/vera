import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SearchProviderKeyForm, SearchProvidersSection } from "../../clients/ui/src/pages/settings/SearchProvidersSection.tsx";
import { availabilityLabel, canMove, keySourceLabel } from "../../clients/ui/src/pages/settings/search-providers.ts";
import { searchSettings } from "../../clients/ui/src/pages/settings/rows.ts";
import { SETTINGS_SECTIONS } from "../../clients/ui/src/pages/settings/sections.ts";

function withDom(render: () => string): string {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
    try {
        return render();
    } finally {
        if (previousWindow === undefined) delete (globalThis as typeof globalThis & { window?: Window }).window;
        else Object.defineProperty(globalThis, "window", previousWindow);
    }
}

function text(html: string): string {
    return html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

describe("search provider labels", () => {
    test("@core names where each key comes from", () => {
        expect(keySourceLabel({ keySource: "saved" })).toBe("Saved key");
        expect(keySourceLabel({ keySource: "environment", keyEnv: "BRAVE_API_KEY" })).toBe("Environment: BRAVE_API_KEY");
        expect(keySourceLabel({ keySource: "missing" })).toBe("Key missing");
        expect(keySourceLabel({ keySource: "none" })).toBe("No key required");
    });

    test("describes a provider that is not connected yet", () => {
        expect(availabilityLabel({ id: "brave", label: "Brave", requiresKey: true, keySource: "missing" })).toBe("Needs an API key");
        expect(availabilityLabel({ id: "brave", label: "Brave", requiresKey: true, keySource: "saved" })).toBe("Saved key");
        expect(availabilityLabel({ id: "brave", label: "Brave", requiresKey: true, keySource: "environment", keyEnv: "BRAVE_API_KEY" })).toBe("Uses BRAVE_API_KEY");
        expect(availabilityLabel({ id: "duck", label: "DuckDuckGo", requiresKey: false, keySource: "none" })).toBe("No key needed");
    });

    test("@core knows which way a provider can move", () => {
        expect(canMove(0, 2, "up")).toBe(false);
        expect(canMove(0, 2, "down")).toBe(true);
        expect(canMove(1, 2, "up")).toBe(true);
        expect(canMove(1, 2, "down")).toBe(false);
        expect(canMove(0, 1, "down")).toBe(false);
    });
});

describe("search providers in the Settings rail", () => {
    test("@core the section sits under Settings and is found by its words", () => {
        const section = SETTINGS_SECTIONS.find((entry) => entry.id === "search");
        expect(section?.name).toBe("Search providers");
        expect(section?.group).toBe("Settings");
        expect(searchSettings("brave").some((hit) => hit.kind === "section" && hit.sectionId === "search")).toBe(true);
        expect(searchSettings("search providers").some((hit) => hit.kind === "section" && hit.sectionId === "search")).toBe(true);
    });

    test("the section says what it needs without a bridge", () => {
        const html = withDom(() => renderToStaticMarkup(createElement(SearchProvidersSection)));
        expect(html).toContain("<h1>Search providers</h1>");
        expect(text(html)).toContain("This window has no host bridge.");
    });
});

describe("search provider key entry", () => {
    test("@core the key field is masked and saving waits for a key", () => {
        const empty = renderToStaticMarkup(createElement(SearchProviderKeyForm, {
            label: "Brave",
            value: "",
            busy: false,
            onChange: () => undefined,
            onSave: () => undefined,
            onCancel: () => undefined,
        }));
        expect(empty).toContain('type="password"');
        expect(empty).toContain('aria-label="Brave API key"');
        expect(empty).toContain('autoComplete="off"');
        expect(empty).toContain("disabled");

        const typed = renderToStaticMarkup(createElement(SearchProviderKeyForm, {
            label: "Brave",
            value: "crow-test-key",
            busy: false,
            onChange: () => undefined,
            onSave: () => undefined,
            onCancel: () => undefined,
        }));
        expect(typed).toContain('value="crow-test-key"');
        expect(typed).not.toContain("disabled");
        expect(typed).not.toContain('type="text"');
    });
});
