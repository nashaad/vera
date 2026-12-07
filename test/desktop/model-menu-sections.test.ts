import { describe, expect, test } from "bun:test";
import { buildMenuRows, pickOrder } from "../../clients/ui/src/models/menuRows.ts";
import { createRecentModelLoader, loadRecentModels } from "../../clients/ui/src/models/recent.ts";
import type { ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";

function entry(model: string, overrides: Partial<ModelEntry> = {}): ModelEntry {
    return {
        provider: "one", model, label: model, verified: true,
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

    test("recent models are distinct and offered, in use order", () => {
        const favorite = entry("favorite");
        const recentA = entry("recent-a");
        const recentB = entry("recent-b");
        const recentC = entry("recent-c");
        const recentD = entry("recent-d");
        const rows = buildMenuRows(settings([favorite], [hard, favorite, recentA, recentB, recentC, recentD]), undefined, "", {
            connectedProviders: providers,
            recent: [hard, favorite, recentA, recentA, recentB, { provider: "one", model: "missing" }, recentC, recentD],
        });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["hard", "favorite", "recent-a", "recent-b"]);
    });

    test("an empty history fills Recent with the current model and favorites only", () => {
        const current = entry("current");
        const favorite = entry("favorite");
        const first = entry("first", { recommended: true, recommendedOrder: 0 });
        const second = entry("second", { recommended: true, recommendedOrder: 1 });
        const rows = buildMenuRows(settings([favorite], [current, favorite, first, second]),
            { provider: "one", model: "current" }, "", { connectedProviders: providers, recent: [] });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["current", "favorite"]);
        expect(rows.recent).toHaveLength(2);
        expect(rows.recommended.map((row) => row.entry.model)).toEqual(["first", "second"]);
    });

    test("Recommended leaves out picks that Recent already shows and counts the rest", () => {
        const current = entry("current");
        const rows = buildMenuRows(settings([], [current, hard, everyday, quick]),
            { provider: "one", model: "current" }, "", {
                connectedProviders: providers,
                recent: [{ provider: "one", model: "quick" }],
            });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["quick", "current"]);
        expect(rows.recommended.map((row) => row.entry.model)).toEqual(["hard", "everyday"]);
        expect(rows.groups.flatMap((group) => group.rows).map((row) => row.entry.model)).toContain("quick");
    });

    test("Recommended is empty when every pick is already in Recent", () => {
        const first = entry("first", { recommended: true, recommendedOrder: 0 });
        const second = entry("second", { recommended: true, recommendedOrder: 1 });
        const rows = buildMenuRows(settings([], [first, second]), undefined, "", {
            connectedProviders: providers,
            recent: [{ provider: "one", model: "first" }, { provider: "one", model: "second" }],
        });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["first", "second"]);
        expect(rows.recommended).toEqual([]);
    });

    test("a partial history keeps its chats first and fills the rest without repeats", () => {
        const current = entry("current");
        const favorite = entry("favorite");
        const first = entry("first", { recommended: true, recommendedOrder: 0 });
        const chatA = entry("chat-a");
        const chatB = entry("chat-b");
        const rows = buildMenuRows(settings([favorite], [current, favorite, first, chatA, chatB]),
            { provider: "one", model: "current" }, "", {
                connectedProviders: providers,
                recent: [{ provider: "one", model: "chat-a" }, { provider: "one", model: "chat-b" }],
            });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["chat-a", "chat-b", "current", "favorite"]);
    });

    test("a full history keeps its four chats and adds nothing", () => {
        const current = entry("current");
        const favorite = entry("favorite");
        const chats = ["chat-a", "chat-b", "chat-c", "chat-d"].map((model) => entry(model));
        const rows = buildMenuRows(settings([favorite], [current, favorite, ...chats]),
            { provider: "one", model: "current" }, "", {
                connectedProviders: providers,
                recent: chats.map((chat) => ({ provider: chat.provider, model: chat.model })),
            });
        expect(rows.recent.map((row) => row.entry.model)).toEqual(["chat-a", "chat-b", "chat-c", "chat-d"]);
    });

    test("search reaches hidden and later catalog entries", () => {
        const catalog = Array.from({ length: 61 }, (_, i) => entry(`match-${i}`, { hidden: i === 40 }));
        const rows = buildMenuRows(settings([], catalog), undefined, "match", { connectedProviders: providers });
        expect(rows.catalogTotal).toBe(catalog.length);
        expect(rows.search.map((row) => row.entry.model)).toContain("match-40");
        expect(rows.groups).toEqual([]);
        expect(rows.recommended).toEqual([]);
    });

    test("all models are grouped by provider and arrow order follows the visible rows", () => {
        const favorite = entry("favorite");
        const a = entry("a");
        const b = entry("b", { provider: "two" });
        const rows = buildMenuRows(settings([favorite], [a, b]), { provider: "one", model: "a" }, "", { connectedProviders: providers });
        expect(rows.groups.map((group) => [group.provider, group.total])).toEqual([["one", 2], ["two", 1]]);
        expect(pickOrder(rows).map((row) => row.entry.model)).toEqual(["a", "favorite", "b"]);
        expect(pickOrder(rows, "favorites").map((row) => row.entry.model)).toEqual(["favorite"]);
        expect(pickOrder(rows, "all", new Set(["two"])).map((row) => row.entry.model)).toEqual(["a", "favorite", "b"]);
        expect(rows.groups[0]?.rows.find((row) => row.entry.model === "a")?.current).toBe(true);
    });

    test("a provider group keeps the first five rows and reports its whole count", () => {
        const catalog = Array.from({ length: 11 }, (_, index) => entry(`m-${index}`));
        const rows = buildMenuRows(settings([], catalog), undefined, "", { connectedProviders: providers });
        expect(rows.groups[0]?.total).toBe(11);
        expect(rows.groups[0]?.rows).toHaveLength(11);
        expect(pickOrder(rows, "all", new Set(["one"])).map((row) => row.entry.model)).toEqual(catalog.slice(0, 5).map((item) => item.model));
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
