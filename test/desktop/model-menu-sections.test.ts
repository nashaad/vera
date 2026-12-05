import { describe, expect, test } from "bun:test";
import { buildMenuRows, MENU_PAGE_SIZE, pickOrder } from "../../clients/ui/src/models/menuRows.ts";
import { createRecentModelLoader, loadRecentModels } from "../../clients/ui/src/models/recent.ts";
import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";

function entry(model: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
    return {
        provider: "one", model, label: model, onPareto: false, verified: true,
        hidden: false, recommended: false, levels: [], available: true, ...overrides,
    };
}

function settings(shortlist: readonly ModelEntry[], catalog: readonly ModelEntry[]): ModelSettings {
    return { model: "current", efforts: [], shortlist, catalog };
}

const providers = new Set(["one", "two"]);
const hard = entry("hard", { provider: "two", recommended: true, recommendedOrder: 4, role: "Best for hard problems" });
const everyday = entry("everyday", { recommended: true, recommendedOrder: 8, role: "Everyday" });
const quick = entry("quick", { recommended: true, recommendedOrder: 1, role: "Quick tasks" });
const fallback = entry("fallback", { recommended: true, recommendedOrder: 0 });

describe("model menu sections", () => {
    test("roles come first in role order across connected providers", () => {
        const disconnected = entry("unconnected", { provider: "three", recommended: true, recommendedOrder: 2, role: "Everyday" });
        const rows = buildMenuRows(settings([], [fallback, quick, everyday, disconnected, hard]), undefined, "", { connectedProviders: providers });
        expect(rows.recommended.map((row) => row.entry.model)).toEqual(["hard", "everyday", "quick"]);
    });

    test("fills missing roles in curated list order and chooses a model once across providers", () => {
        const second = entry("second", { recommended: true, recommendedOrder: 3 });
        const alternate = entry("hard", { provider: "one", recommended: true, recommendedOrder: 4, role: "Best for hard problems" });
        const rows = buildMenuRows(settings([], [second, alternate, fallback, hard]), undefined, "", { connectedProviders: providers });
        expect(rows.recommended.map((row) => row.entry.model)).toEqual(["hard", "fallback", "second"]);
    });

    test("recent models are distinct, offered and not already in favorites or recommendations", () => {
        const favorite = entry("favorite");
        const recentA = entry("recent-a");
        const recentB = entry("recent-b");
        const recentC = entry("recent-c");
        const recentD = entry("recent-d");
        const rows = buildMenuRows(settings([favorite], [hard, favorite, recentA, recentB, recentC, recentD]), undefined, "", {
            connectedProviders: providers,
            recent: [hard, favorite, recentA, recentA, recentB, { provider: "one", model: "missing" }, recentC, recentD],
        });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["recent-a", "recent-b", "recent-c"]);
    });

    test("search reaches hidden and later catalog entries, with only one bounded page retained", () => {
        const catalog = Array.from({ length: MENU_PAGE_SIZE * 3 + 1 }, (_, i) => entry(`match-${i}`, { hidden: i === 40 }));
        const first = buildMenuRows(settings([], catalog), undefined, "match", { connectedProviders: providers });
        const third = buildMenuRows(settings([], catalog), undefined, "match", { connectedProviders: providers, page: 2 });
        expect(first.catalogTotal).toBe(catalog.length);
        expect(first.groups.flatMap((group) => group.rows)).toHaveLength(MENU_PAGE_SIZE);
        expect(third.groups.flatMap((group) => group.rows).map((row) => row.entry.model)).toContain("match-40");
        expect(third.groups.flatMap((group) => group.rows)).toHaveLength(MENU_PAGE_SIZE);
        expect(first.recommended).toEqual([]);
    });

    test("all models are grouped by provider and arrow order follows the visible rows", () => {
        const favorite = entry("favorite");
        const a = entry("a");
        const b = entry("b", { provider: "two" });
        const rows = buildMenuRows(settings([favorite], [a, b]), { provider: "one", model: "a" }, "", { connectedProviders: providers });
        expect(rows.groups.map((group) => group.provider)).toEqual(["one", "two"]);
        expect(pickOrder(rows).map((row) => row.entry.model)).toEqual(["favorite", "favorite", "a", "b"]);
        expect(rows.groups[0]?.rows.find((row) => row.entry.model === "a")?.current).toBe(true);
    });
});

test("rapid reopening shares one pending request and releases closed listeners", async () => {
    let calls = 0;
    let finish: (page: { agents: readonly unknown[] }) => void = () => {};
    const loader = createRecentModelLoader(() => {
        calls += 1;
        return new Promise((resolve) => { finish = resolve; });
    });
    const closed: unknown[] = [];
    for (let index = 0; index < 40; index += 1) {
        const unsubscribe = loader((models) => closed.push(models));
        unsubscribe();
    }
    const oldUnsubscribe = loader((models) => closed.push(models));
    const current: unknown[] = [];
    loader((models) => current.push(models));
    oldUnsubscribe();
    expect(calls).toBe(1);
    finish({ agents: [{ facts: { model: { provider: "one", model: "a" } } }] });
    await Bun.sleep(0);
    expect(closed).toEqual([]);
    expect(current).toEqual([[{ provider: "one", model: "a" }]]);
    loader(() => {});
    expect(calls).toBe(2);
    finish({ agents: [] });
    await Bun.sleep(0);
});

test("a failed recent lookup releases the request and can be retried", async () => {
    let calls = 0;
    const loader = createRecentModelLoader(async () => {
        calls += 1;
        if (calls === 1) throw new Error("offline");
        return { agents: [] };
    });
    const results: unknown[] = [];
    loader((models) => results.push(models));
    await Bun.sleep(0);
    loader((models) => results.push(models));
    await Bun.sleep(0);
    expect(calls).toBe(2);
    expect(results).toEqual([[], []]);
});

test("recent models request exactly one bounded page and ignore malformed model facts", async () => {
    const calls: unknown[] = [];
    const result = await loadRecentModels(async (options) => {
        calls.push(options);
        return {
            agents: [
                { facts: { model: { provider: "one", model: "a" } } },
                { facts: { model: { provider: "one", model: "a" } } },
                { facts: { model: { provider: "two", model: "b", effort: "high" } } },
                { facts: { model: { provider: "", model: "bad" } } },
                { facts: { model: { model: "bad" } } },
                ...Array.from({ length: 8 }, (_, i) => ({ facts: { model: { provider: "one", model: `tail-${i}` } } })),
            ],
            next_cursor: "ignored",
        };
    });
    expect(calls).toEqual([{ limit: 10, order: "recent", include: ["model"] }]);
    expect(result).toEqual([
        { provider: "one", model: "a" },
        { provider: "two", model: "b" },
        ...Array.from({ length: 5 }, (_, i) => ({ provider: "one", model: `tail-${i}` })),
    ]);
});
