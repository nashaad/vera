import { describe, expect, test } from "bun:test";

import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";
import {
    allFavoritesUnavailable,
    buildMenuRows,
    effortIndex,
    effortText,
    moveFocus,
    numberKeySlot,
    pickOrder,
    providerLabel,
    rowTitle,
    sharedNameProvider,
    sliderLevels,
} from "../../clients/ui/src/models/menuRows.ts";

const LEVELS = [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium" },
    { id: "high", label: "High" },
];

function entry(model: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
    return {
        provider: "acme",
        model,
        label: model,
        verified: true,
        hidden: false,
        recommended: false,
        levels: LEVELS,
        defaultLevel: "medium",
        available: true,
        ...overrides,
    };
}

function settings(shortlist: readonly ModelEntry[], catalog: readonly ModelEntry[]): ModelSettings {
    return { model: "alpha", efforts: [], shortlist, catalog };
}

const alpha = entry("alpha");
const beta = entry("beta");
const gamma = entry("gamma", { available: false });
const delta = entry("delta", { hidden: true });
const outside = entry("outside-one");

describe("buildMenuRows", () => {
    test("lists favorites with the current model marked", () => {
        const rows = buildMenuRows(settings([alpha, beta], []), { provider: "acme", model: "beta" }, "");
        expect(rows.shortlist.map((row) => [row.entry.model, row.current])).toEqual([
            ["alpha", false],
            ["beta", true],
        ]);
    });

    test("search finds favorites, the running model and hidden catalog models", () => {
        const rows = buildMenuRows(settings([alpha], [alpha, entry("alpha-two"), entry("alpha-hidden", { hidden: true })]),
            { provider: "acme", model: "alpha-two" }, "alpha");
        expect(rows.searching).toBe(true);
        expect(rows.shortlist).toEqual([]);
        expect(rows.search.map((row) => [row.entry.model, row.current])).toEqual([
            ["alpha", false], ["alpha-two", true], ["alpha-hidden", false],
        ]);
        expect(buildMenuRows(settings([], [delta]), undefined, "delta").catalogTotal).toBe(1);
    });

    test("a group's Show all count is the number Settings shows for that provider", () => {
        const group = buildMenuRows(settings([], [alpha, beta, gamma]), undefined, "")
            .groups.find((item) => item.provider === "acme");
        expect(group?.total).toBe(2);
        expect(group?.listed).toBe(3);
    });

    test("leaves out a favorite its provider dropped", () => {
        const rows = buildMenuRows(settings([alpha, gamma, beta], []), undefined, "");
        expect(rows.shortlist.map((row) => row.entry.model)).toEqual(["alpha", "beta"]);
        expect(numberKeySlot("2", false)).toBe(1);
        expect(rows.shortlist[1]?.entry.model).toBe("beta");
    });

    test("keeps the running model when its provider dropped it, but does not allow it as a pick", () => {
        const rows = buildMenuRows(settings([alpha, gamma], []), { provider: "acme", model: "gamma" }, "");
        expect(rows.shortlist.map((row) => [row.entry.model, row.current])).toEqual([
            ["alpha", false],
            ["gamma", true],
        ]);
        expect(pickOrder(rows).some((row) => row.entry.model === "gamma")).toBe(false);
    });

    test("Recent keeps the dropped running model so its number can say why", () => {
        const rows = buildMenuRows(settings([alpha, gamma], []), { provider: "acme", model: "gamma" }, "");
        expect(rows.recent.map((row) => [row.entry.model, row.current])).toEqual([["gamma", true], ["alpha", false]]);
        expect(rows.recent[numberKeySlot("1", false)!]?.entry.available).toBe(false);
        expect(pickOrder(rows).some((row) => row.entry.model === "gamma")).toBe(false);
    });

    test("a dropped favorite returns when its provider offers it again", () => {
        expect(buildMenuRows(settings([alpha, gamma], []), undefined, "").shortlist.map((row) => row.entry.model)).toEqual(["alpha"]);
        const back = entry("gamma");
        expect(buildMenuRows(settings([alpha, back], []), undefined, "").shortlist.map((row) => row.entry.model)).toEqual(["alpha", "gamma"]);
    });
});

describe("allFavoritesUnavailable", () => {
    test("is true only when favorites exist and none of them can run", () => {
        expect(allFavoritesUnavailable(settings([gamma], []))).toBe(true);
        expect(allFavoritesUnavailable(settings([gamma, entry("zeta", { available: false })], []))).toBe(true);
        expect(allFavoritesUnavailable(settings([alpha, gamma], []))).toBe(false);
        expect(allFavoritesUnavailable(settings([], []))).toBe(false);
    });
});

describe("pickOrder", () => {
    test("runs recent, recommended and the visible provider rows", () => {
        const rows = buildMenuRows(settings([alpha, gamma], [outside]), { provider: "acme", model: "outside-one" }, "");
        expect(pickOrder(rows).map((row) => row.entry.model)).toEqual(["outside-one", "alpha"]);
        expect(pickOrder(rows, "favorites").map((row) => row.entry.model)).toEqual(["alpha"]);
    });
});

describe("numberKeySlot", () => {
    test("maps 1 to 4 to recent slots while the search is empty", () => {
        expect(numberKeySlot("1", false)).toBe(0);
        expect(numberKeySlot("4", false)).toBe(3);
    });

    test("ignores 5, 0, letters and any digit while searching", () => {
        expect(numberKeySlot("5", false)).toBeUndefined();
        expect(numberKeySlot("0", false)).toBeUndefined();
        expect(numberKeySlot("a", false)).toBeUndefined();
        expect(numberKeySlot("2", true)).toBeUndefined();
    });
});

describe("moveFocus", () => {
    test("starts at the top going down and the bottom going up", () => {
        expect(moveFocus(3, undefined, 1)).toBe(0);
        expect(moveFocus(3, undefined, -1)).toBe(2);
    });

    test("clamps at both ends and handles an empty list", () => {
        expect(moveFocus(3, 2, 1)).toBe(2);
        expect(moveFocus(3, 0, -1)).toBe(0);
        expect(moveFocus(0, undefined, 1)).toBeUndefined();
    });
});

describe("effort helpers", () => {
    test("the slider starts at the chosen level, else the default level", () => {
        expect(effortIndex(alpha, "high")).toBe(2);
        expect(effortIndex(alpha, undefined)).toBe(1);
        expect(effortIndex(alpha, "unknown")).toBe(1);
    });

    test("the slider runs from least to most effort whatever order the host sends", () => {
        const host = [{ id: "high", label: "High" }, { id: "low", label: "Low" }];
        expect(sliderLevels(host).map((level) => level.id)).toEqual(["low", "high"]);
        expect(sliderLevels([{ id: "b", label: "B" }, { id: "a", label: "A" }]).map((level) => level.id)).toEqual(["a", "b"]);
        expect(effortIndex(entry("raven", { levels: host, defaultLevel: "high" }), undefined)).toBe(1);
    });

    test("names the effort from the model's own levels", () => {
        expect(effortText(alpha, undefined)).toBe("Default");
        expect(effortText(alpha, "high")).toBe("High");
        expect(effortText(alpha, "extra_hot")).toBe("Extra hot");
    });

    test("a row title names the model and its provider", () => {
        const named = { ...settings([], []), providers: [{ id: "acme", label: "Acme AI" }] };
        expect(rowTitle(named, alpha)).toBe(`${alpha.label} · Acme AI`);
    });
});

describe("providerLabel", () => {
    test("a custom endpoint labelled with its id still gets the brand casing", () => {
        const named = { ...settings([], []), providers: [{ id: "xiaomi", label: "xiaomi" }, { id: "mimo", label: "mimo" }] };
        expect(providerLabel(named, "xiaomi")).toBe("Xiaomi");
        expect(providerLabel(named, "mimo")).toBe("MiMo");
    });

    test("a declared name wins over the brand map, and an unknown id stays as it is", () => {
        const named = { ...settings([], []), providers: [{ id: "acme", label: "Acme AI" }, { id: "my-endpoint", label: "my-endpoint" }] };
        expect(providerLabel(named, "acme")).toBe("Acme AI");
        expect(providerLabel(named, "my-endpoint")).toBe("my-endpoint");
        expect(providerLabel(settings([], []), "openrouter")).toBe("OpenRouter");
    });
});

test("the pill names the provider only when another offers the same model name", () => {
    const key = entry("terra", { provider: "key", label: "Terra" });
    const subscription = entry("terra", { provider: "plan", label: "Terra" });
    const routed = entry("maker/terra", { provider: "router", label: "Maker: Terra", shortLabel: "Terra" });
    const both = { ...settings([], [key, subscription]), provider: "plan", providers: [{ id: "plan", label: "Plan" }] };
    expect(sharedNameProvider(both, { provider: "plan", model: "terra" })).toBe("Plan");
    expect(sharedNameProvider(both, { model: "terra" })).toBe("Plan");
    expect(sharedNameProvider(settings([], [key, routed]), { provider: "key", model: "terra" })).toBe("key");
    expect(sharedNameProvider(settings([], [key, alpha]), { provider: "key", model: "terra" })).toBeUndefined();
    const gone = { ...subscription, available: false };
    expect(sharedNameProvider(settings([], [key, gone]), { provider: "key", model: "terra" })).toBeUndefined();
});
