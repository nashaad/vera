import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
    SearchProviderAvailableRow,
    SearchProviderConnectedRow,
    SearchProviderKeyForm,
    SearchProvidersSection,
} from "../../clients/ui/src/pages/settings/SearchProvidersSection.tsx";
import { canMove, keySourceLabel, serviceDescription } from "../../clients/ui/src/pages/settings/search-providers.ts";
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
        expect(keySourceLabel({ keySource: "saved" })).toBe("Key saved");
        expect(keySourceLabel({ keySource: "environment", keyEnv: "BRAVE_API_KEY" })).toBe("Key from BRAVE_API_KEY");
        expect(keySourceLabel({ keySource: "missing" })).toBe("No key");
        expect(keySourceLabel({ keySource: "none" })).toBe("");
    });

    test("describes a provider that is not connected yet", () => {
        expect(serviceDescription({ id: "exa", label: "Exa", requiresKey: true, keySource: "missing" }))
            .toBe("$10 free credit a month, no card needed");
        expect(serviceDescription({ id: "brave", label: "Brave", requiresKey: true, keySource: "missing" }))
            .toBe("$5 free credit a month, card required");
        expect(serviceDescription({ id: "example.duckduckgo-search", label: "DuckDuckGo", requiresKey: true, keyEnv: "DDG_KEY", keySource: "missing" }))
            .toBe("Uses DDG_KEY");
        expect(serviceDescription({ id: "example.duckduckgo-search", label: "DuckDuckGo", requiresKey: false, keySource: "none" }))
            .toBeUndefined();
    });

    test("@core knows which way a provider can move", () => {
        expect(canMove(0, 2, "up")).toBe(false);
        expect(canMove(0, 2, "down")).toBe(true);
        expect(canMove(1, 2, "up")).toBe(true);
        expect(canMove(1, 2, "down")).toBe(false);
        expect(canMove(0, 1, "down")).toBe(false);
    });
});

describe("web search in the Settings rail", () => {
    test("@core the section sits under Settings and is found by its words", () => {
        const section = SETTINGS_SECTIONS.find((entry) => entry.id === "search");
        expect(section?.name).toBe("Web search");
        expect(section?.group).toBe("Settings");
        expect(searchSettings("brave").some((hit) => hit.kind === "section" && hit.sectionId === "search")).toBe(true);
        expect(searchSettings("web search").some((hit) => hit.kind === "section" && hit.sectionId === "search")).toBe(true);
        expect(searchSettings("search providers").some((hit) => hit.kind === "section" && hit.sectionId === "search")).toBe(true);
    });

    test("@core a section name match comes before rows that merely mention it", () => {
        const hits = searchSettings("search");
        expect(hits[0]).toEqual({ kind: "section", sectionId: "search", name: "Web search" });
    });

    test("the section says what it needs without a bridge", () => {
        const html = withDom(() => renderToStaticMarkup(createElement(SearchProvidersSection)));
        expect(html).toContain("<h1>Web search</h1>");
        expect(text(html)).toContain("This window has no host bridge.");
    });
});

describe("search provider rows", () => {
    test("@core a connected row shows a switch, a menu and its key source", () => {
        const html = renderToStaticMarkup(createElement(SearchProviderConnectedRow, {
            provider: {
                id: "brave",
                label: "Brave",
                requiresKey: true,
                keyEnv: "BRAVE_API_KEY",
                enabled: true,
                keySource: "environment",
                removable: true,
            },
            position: 1,
            count: 2,
            idle: true,
            moreDisabled: false,
            menuOpen: false,
            result: { status: "ok", count: 8 },
            keyOpen: false,
            busy: false,
            keyValue: "",
            onToggle: () => undefined,
            onMore: () => undefined,
            onKeyChange: () => undefined,
            onKeySave: () => undefined,
            onKeyCancel: () => undefined,
        }));
        expect(html).toContain('role="switch"');
        expect(html).toContain('aria-checked="true"');
        expect(html).toContain('aria-label="Brave enabled, position 1 of 2"');
        expect(html).toContain('aria-label="More actions for Brave"');
        expect(html).toContain('aria-expanded="false"');
        expect(html).not.toContain("search-provider-position");
        expect(text(html)).toBe("Brave Key from BRAVE_API_KEY · 8 results");
        expect(html).not.toContain("Fallback");
        expect(html).not.toContain("provider-card-label");
    });

    test("a failed verify shows the reason in the alert colour", () => {
        const html = renderToStaticMarkup(createElement(SearchProviderConnectedRow, {
            provider: {
                id: "exa",
                label: "Exa",
                requiresKey: true,
                enabled: true,
                keySource: "saved",
                removable: true,
            },
            position: 2,
            count: 2,
            idle: true,
            moreDisabled: false,
            menuOpen: false,
            result: { status: "failed", reason: "Exa returned 401" },
            keyOpen: false,
            busy: false,
            keyValue: "",
            onToggle: () => undefined,
            onMore: () => undefined,
            onKeyChange: () => undefined,
            onKeySave: () => undefined,
            onKeyCancel: () => undefined,
        }));
        expect(html).toContain("search-provider-result-alert");
        expect(text(html)).toContain("Exa returned 401");
    });

    test("@core an add row uses the model provider card with its cost note", () => {
        const html = renderToStaticMarkup(createElement(SearchProviderAvailableRow, {
            provider: { id: "exa", label: "Exa", requiresKey: true, keySource: "missing" },
            idle: true,
            connecting: false,
            busy: false,
            keyValue: "",
            onConnect: () => undefined,
            onKeyChange: () => undefined,
            onKeySave: () => undefined,
            onKeyCancel: () => undefined,
        }));
        expect(html).toContain('class="provider-card-row"');
        expect(html).toContain('class="provider-card-name"');
        expect(html).toContain("$10 free credit a month, no card needed");
        expect(text(html)).toContain("+ Connect");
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
        expect(empty).toContain("Stored in this Vera home");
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
        expect(typed).not.toContain("search-provider-key-hint");
    });
});
