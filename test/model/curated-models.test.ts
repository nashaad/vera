import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cacheBuildId } from "../../src/release/cache-build-id.ts";

import {
    CURATED_FRESHNESS_MS,
    curatedKey,
    curatedKeys,
    curatedModels,
    curatedNameKey,
    curatedSeed,
    parseCuratedList,
    curatedSelection,
    readCuratedCache,
    refreshCuratedModels,
    startCuratedRefresh,
    writeCuratedCache,
} from "../../src/model/curated-models.ts";
import { effectiveCatalog } from "../../src/model/catalog.ts";
import { availableModelsWithLevels } from "../../src/model/catalog-view.ts";
import { isModelTurnSettings } from "../../src/engine/model-settings.ts";
import { parseModelSettings } from "../../clients/ui/src/models/settings.ts";

const LIST = {
    schema_version: 3,
    updated_at: "2026-09-18",
    about: "Models I reach for.",
    models: [
        { make: "Alibaba", model: "qwen3.8-max", note: "Good for everyday work." },
        { make: "Z.ai", model: "glm-5.3" },
    ],
};

function tempPath(name = "curated-models.json"): string {
    return join(mkdtempSync(join(tmpdir(), "vera-curated-")), name);
}

function answering(body: unknown, status = 200) {
    const calls: string[] = [];
    const fetch = async (url: string): Promise<Response> => {
        calls.push(url);
        return new Response(JSON.stringify(body), { status });
    };
    return { calls, fetch };
}

test("a curated list parses, and a row missing a make is dropped", () => {
    const parsed = parseCuratedList({
        ...LIST,
        models: [...LIST.models, { model: "no-make" }, { make: "X" }],
    });

    expect(parsed?.updated_at).toBe("2026-09-18");
    expect(parsed?.models.map((entry) => entry.model))
        .toEqual(["qwen3.8-max", "glm-5.3"]);
});

test("a list of another schema version does not parse", () => {
    expect(parseCuratedList({ ...LIST, schema_version: 2 })).toBeUndefined();
    expect(parseCuratedList({ schema_version: 3, models: [] })).toBeUndefined();
});

test("the key drops the namespace, the batch suffix and the dated release", () => {
    expect(curatedKey("qwen/qwen3.8-max-0902")).toBe("qwen3.8-max");
    expect(curatedKey("deepseek/deepseek-v4-pro-0813:batch")).toBe("deepseek-v4-pro");
    expect(curatedKey("deepseek/deepseek-flash")).toBe("deepseek-flash");
    expect(curatedKey("openrouter/deepseek-v4.1-flash-1017")).toBe("deepseek-v4.1-flash");
    expect(curatedKey("~z-ai/glm-latest")).toBe("glm-latest");
    expect(curatedKey("qwen3.8-27b")).toBe("qwen3.8-27b");
});

test("one curated row matches the same model however a provider names it", () => {
    const keys = curatedKeys([{ make: "Alibaba", model: "qwen3.8-max" }]);

    expect(keys.has(curatedKey("qwen/qwen3.8-max-0902"))).toBe(true);
    expect(keys.has(curatedKey("qwen3.8-max"))).toBe(true);
});

test("a fetch writes the cache and the day after reads it back", async () => {
    const path = tempPath();
    const first = answering(LIST);
    const fetched = await refreshCuratedModels({
        url: "https://curated.test/list.json", fetch: first.fetch, path, now: 1_000,
    });

    expect(fetched.source).toBe("fetched");
    expect(fetched.list?.models).toHaveLength(2);
    expect(readCuratedCache(path)?.fetched_at).toBe(new Date(1_000).toISOString());

    const second = answering(LIST);
    const cached = await refreshCuratedModels({
        url: "https://curated.test/list.json", fetch: second.fetch, path, now: 2_000,
    });

    expect(cached.source).toBe("cache");
    expect(second.calls).toEqual([]);
});

test("a cache older than a day is fetched again", async () => {
    const path = tempPath();
    writeCuratedCache(
        { fetched_at: new Date(0).toISOString(), list: parseCuratedList(LIST)! },
        path,
    );
    const again = answering(LIST);
    const result = await refreshCuratedModels({
        url: "https://curated.test/list.json",
        fetch: again.fetch,
        path,
        now: CURATED_FRESHNESS_MS + 1,
    });

    expect(result.source).toBe("fetched");
    expect(again.calls).toHaveLength(1);
});

test("a refused fetch keeps the cached list and says why", async () => {
    const path = tempPath();
    writeCuratedCache(
        { fetched_at: new Date(0).toISOString(), list: parseCuratedList(LIST)! },
        path,
    );
    const refused = answering({}, 404);
    const result = await refreshCuratedModels({
        url: "https://curated.test/list.json",
        fetch: refused.fetch,
        path,
        now: CURATED_FRESHNESS_MS + 1,
    });

    expect(result.source).toBe("cache");
    expect(result.refusal).toBe("curated fetch answered 404");
    expect(result.list?.models).toHaveLength(2);
});

test("an unreachable address with no cache leaves the picks to the shipped seed", async () => {
    const path = tempPath();
    const result = await refreshCuratedModels({
        url: "https://curated.test/list.json",
        fetch: async () => { throw new Error("offline"); },
        path,
        now: 1,
    });

    expect(result.source).toBe("none");
    expect(result.refusal).toBe("offline");
    expect(curatedModels(path)).toEqual(curatedSeed());
});

test("a damaged cache file falls back to the shipped seed", () => {
    const path = tempPath();
    writeFileSync(path, "{ not json");

    expect(readCuratedCache(path)).toBeUndefined();
    expect(curatedModels(path)).toEqual(curatedSeed());
});

test("the shipped seed parses and names a make for every pick", () => {
    const seed = curatedSeed();

    expect(seed.length).toBeGreaterThan(0);
    expect(seed.every((pick) => pick.make.trim() !== "" && pick.model.trim() !== "")).toBe(true);
});

test("a missing seed leaves the picks empty", () => {
    expect(curatedModels(tempPath(), tempPath())).toEqual([]);
});

test("an empty address makes no request", () => {
    let called = 0;
    const refresh = startCuratedRefresh({
        url: "",
        fetch: async () => { called += 1; return new Response("{}"); },
    });
    refresh.close();

    expect(called).toBe(0);
});

function listing(...rows: readonly (readonly [string, string])[]): { id: string; label: string }[] {
    return rows.map(([id, label]) => ({ id, label }));
}

test("one pick takes one row: not the batch variant, not the dated release", () => {
    const keys = curatedKeys([{ make: "DeepSeek", model: "deepseek-v4-pro" }]);
    const chosen = curatedSelection(listing(
        ["deepseek/deepseek-v4-pro", "DeepSeek V4 Pro"],
        ["deepseek/deepseek-v4-pro-0813", "DeepSeek V4 Pro 0813"],
        ["deepseek/deepseek-v4-pro-0813:batch", "DeepSeek V4 Pro batch"],
    ), keys);

    expect([...chosen.keys()]).toEqual(["deepseek/deepseek-v4-pro"]);
});

test("a pick answers to a listed row whose display name carries its key", () => {
    const keys = curatedKeys([{ make: "DeepSeek", model: "deepseek-v4.1-flash" }]);
    expect(curatedNameKey("DeepSeek V4.1 Flash 1214")).toBe("deepseek-v4.1-flash");
    expect([...curatedSelection(listing(
        ["deepseek/deepseek-v4-pro", "DeepSeek V4 Pro"],
        ["deepseek-flash", "DeepSeek V4.1 Flash 1214"],
    ), keys)]).toEqual([["deepseek-flash", "deepseek-v4.1-flash"]]);
});

test("an id answer beats a name answer to the same pick", () => {
    const keys = curatedKeys([{ make: "DeepSeek", model: "deepseek-v4.1-flash" }]);
    const chosen = curatedSelection(listing(
        ["deepseek-flash", "DeepSeek V4.1 Flash 1214"],
        ["deepseek/deepseek-v4.1-flash", "Something else"],
    ), keys);

    expect([...chosen]).toEqual([["deepseek/deepseek-v4.1-flash", "deepseek-v4.1-flash"]]);
});

test("a v4 row does not answer a v4.1 pick", () => {
    const keys = curatedKeys([{ make: "DeepSeek", model: "deepseek-v4.1-flash" }]);
    expect(curatedSelection(listing(
        ["deepseek/deepseek-v4-flash", "DeepSeek V4 Flash"],
        ["deepseek/deepseek-v4-flash-0731", "DeepSeek V4 Flash 0731"],
    ), keys).size).toBe(0);
});

test("a row with a colon in its id is never a pick, whatever its name says", () => {
    const keys = curatedKeys([{ make: "DeepSeek", model: "deepseek-v4.1-flash" }]);
    expect(curatedSelection(listing(
        ["deepseek/deepseek-v4.1-flash:tee", "DeepSeek V4.1 Flash (TEE)"],
        ["deepseek/deepseek-v4.1-flash:free", "DeepSeek V4.1 Flash 1214"],
    ), keys).size).toBe(0);
});

test("with only dated releases listed, the newest one carries the pick", () => {
    const keys = curatedKeys([{ make: "Alibaba", model: "qwen3.8-max" }]);
    const chosen = curatedSelection(listing(
        ["qwen/qwen3.8-max-0701", "Qwen3.8 Max 0701"],
        ["qwen/qwen3.8-max-0902", "Qwen3.8 Max 0902"],
    ), keys);

    expect([...chosen.keys()]).toEqual(["qwen/qwen3.8-max-0902"]);
});

test("a curated pick marks the provider row it matches", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-curated-catalog-"));
    writeFileSync(join(cacheDir, "openrouter.json"), JSON.stringify({
        schema_version: 2,
        build_id: cacheBuildId(),
        provider: "openrouter",
        models: [
            { id: "qwen/qwen3.8-max-0902", label: "Qwen3.8 Max", levels: [] },
            { id: "qwen/qwen3.8-max-0902:batch", label: "Qwen3.8 Max batch", levels: [] },
            { id: "qwen/qwen3.8-27b", label: "Qwen3.8 27B", levels: [] },
        ],
    }));
    const catalog = effectiveCatalog("openrouter", {
        cacheDir,
        curated: [{ make: "Alibaba", model: "qwen3.8-max" }],
    });

    const marked = catalog.models.filter((model) => model.recommended === true);
    expect(marked.map((model) => model.id)).toEqual(["qwen/qwen3.8-max-0902"]);
});

test("curated roles survive the real cache and invalid roles do not drop picks", () => {
    const path = tempPath();
    const list = parseCuratedList({
        ...LIST,
        models: [
            { make: "DeepSeek", model: "deepseek-v4-pro", role: " Best for hard problems " },
            { make: "OpenAI", model: "gpt-6.1-terra", role: "Everyday" },
            { make: "Z.ai", model: "glm-5.3-flash", role: "Quick tasks" },
            { make: "Alibaba", model: "qwen3.8-max", role: 42 },
        ],
    })!;
    writeCuratedCache({ fetched_at: new Date(0).toISOString(), list }, path);

    expect(readCuratedCache(path)?.list.models).toEqual([
        { make: "DeepSeek", model: "deepseek-v4-pro", role: "Best for hard problems" },
        { make: "OpenAI", model: "gpt-6.1-terra", role: "Everyday" },
        { make: "Z.ai", model: "glm-5.3-flash", role: "Quick tasks" },
        { make: "Alibaba", model: "qwen3.8-max" },
    ]);
});

test("the shipped roles include the subscription model", () => {
    const roles = curatedSeed().flatMap((pick) => pick.role === undefined ? [] : [{ model: pick.model, role: pick.role }]);
    expect(roles).toEqual([
        { model: "glm-5.3-flash", role: "Quick tasks" },
        { model: "deepseek-v4-pro", role: "Best for hard problems" },
        { model: "gpt-6.1-terra", role: "Everyday" },
    ]);
    expect(curatedKey("openai/gpt-6.1-terra")).toBe(curatedKey("gpt-6.1-terra"));
});

test("curated roles and list order reach catalog settings across providers", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-curated-roles-"));
    for (const [provider, id, label] of [
        ["openai-codex", "gpt-6.1-terra", "Terra"],
        ["openrouter", "deepseek/deepseek-v4-pro", "DeepSeek"],
    ] as const) {
        writeFileSync(join(cacheDir, `${provider}.json`), JSON.stringify({
            schema_version: 2, build_id: cacheBuildId(), provider,
            models: [{ id, label, levels: [] }],
        }));
    }
    const options = {
        cacheDir,
        userPath: join(cacheDir, "pool.json"),
        projectPath: join(cacheDir, "project-pool.json"),
        curated: [
            { make: "DeepSeek", model: "deepseek-v4-pro", role: "Best for hard problems" },
            { make: "OpenAI", model: "gpt-6.1-terra", role: "Everyday" },
        ],
    };
    const available = availableModelsWithLevels([
        { provider: "openai-codex", model: "gpt-6.1-terra", label: "Terra", description: "" },
        { provider: "openrouter", model: "deepseek/deepseek-v4-pro", label: "DeepSeek", description: "" },
    ], options);
    expect(available.map(({ role, recommendedOrder }) => ({ role, recommendedOrder }))).toEqual([
        { role: "Everyday", recommendedOrder: 1 },
        { role: "Best for hard problems", recommendedOrder: 0 },
    ]);
    const wire = { model: "gpt-6.1-terra", availableModels: available };
    expect(isModelTurnSettings(wire)).toBe(true);
    expect(parseModelSettings(wire)?.catalog.map(({ role, recommendedOrder }) => ({ role, recommendedOrder })))
        .toEqual(available.map(({ role, recommendedOrder }) => ({ role, recommendedOrder })));
    expect(isModelTurnSettings({ ...wire, availableModels: [{ ...available[0], role: 4 }] })).toBe(false);
    expect(isModelTurnSettings({ ...wire, availableModels: [{ ...available[0], recommendedOrder: -1 }] })).toBe(false);
});

test("a curated note fills in a missing provider description", () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "vera-curated-notes-"));
    for (const [provider, id, label] of [
        ["openai-codex", "gpt-6.1-terra", "Terra"],
        ["openrouter", "deepseek/deepseek-v4-pro", "DeepSeek"],
    ] as const) {
        writeFileSync(join(cacheDir, `${provider}.json`), JSON.stringify({
            schema_version: 2, build_id: cacheBuildId(), provider,
            models: [{ id, label, levels: [] }],
        }));
    }
    const options = {
        cacheDir,
        userPath: join(cacheDir, "pool.json"),
        projectPath: join(cacheDir, "project-pool.json"),
        curated: [
            { make: "DeepSeek", model: "deepseek-v4-pro", note: "Best for hard problems" },
            { make: "OpenAI", model: "gpt-6.1-terra", note: "Everyday work" },
        ],
    };
    const available = availableModelsWithLevels([
        { provider: "openai-codex", model: "gpt-6.1-terra", label: "Terra", description: "" },
        { provider: "openrouter", model: "deepseek/deepseek-v4-pro", label: "DeepSeek", description: "Provider copy" },
    ], options);
    expect(available.map(({ description }) => description)).toEqual([
        "Everyday work",
        "Provider copy",
    ]);
});

test("the cache file the writer leaves behind parses as JSON", () => {
    const path = tempPath();
    writeCuratedCache(
        { fetched_at: new Date(0).toISOString(), list: parseCuratedList(LIST)! },
        path,
    );

    expect(JSON.parse(readFileSync(path, "utf8")).list.models).toHaveLength(2);
});
