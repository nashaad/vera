import { expect, test } from "bun:test";

import { parseModelCatalogConfig } from "../../src/config/model-catalog.ts";
import {
    LEGACY_TIER_IDS,
    MODEL_ASSIGNMENT_IDS,
    MODEL_ASSIGNMENT_INTENTS,
    bindModelAssignment,
    describeModelAssignments,
    isAutoAssignable,
    slotExclusions,
    parseModelAssignmentsConfig,
    resolveModelAssignment,
    assignmentLabel,
} from "../../src/config/model-assignments.ts";

const MODELS = [
    { provider: "openrouter", model: "z-ai/glm-5.2", name: "glm_low",
        reasoning_effort: "low" },
    { provider: "openrouter", model: "z-ai/glm-5.2", name: "glm_high",
        reasoning_effort: "high" },
    { provider: "openrouter", model: "anthropic/claude-opus-5",
        name: "opus_low", reasoning_effort: "low" },
];

const ROUTES = {
    quick: ["glm_low"],
    thinking: ["opus_low", "glm_high"],
};

function catalog() {
    const parsed = parseModelCatalogConfig(MODELS, ROUTES, {});
    if (parsed === undefined) throw new Error("catalog did not parse");
    return parsed;
}

test("a assignment resolves to the route's entries, each with its own effort", () => {
    const assignments = parseModelAssignmentsConfig(
        { compaction: { model_route: "thinking" } },
        ROUTES,
    );
    const resolved = resolveModelAssignment(catalog(), assignments ?? {}, "compaction");
    expect(resolved?.models.map((m) => m.name))
        .toEqual(["opus_low", "glm_high"]);
    // The same model at two efforts is two different answers, which is the
    // thing a assignment can say and a bare model name cannot.
    expect(resolved?.models[0]?.reasoning_effort).toBe("low");
    expect(resolved?.models[1]?.reasoning_effort).toBe("high");
});

test("an unbound assignment resolves to nothing, so its callers do not run", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "quick" } },
        ROUTES,
    );
    expect(resolveModelAssignment(catalog(), assignments ?? {}, "reviewer")).toBeDefined();
    expect(resolveModelAssignment(catalog(), assignments ?? {}, "compaction")).toBeUndefined();
    expect(resolveModelAssignment(catalog(), assignments ?? {}, "subagents")).toBeUndefined();
});

test("renaming a label leaves the id callers bind to untouched", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "quick", label: "turbo" } },
        ROUTES,
    );
    expect(assignmentLabel(assignments ?? {}, "reviewer")).toBe("turbo");
    expect(assignmentLabel(assignments ?? {}, "compaction")).toBe("compaction");
    const resolved = resolveModelAssignment(catalog(), assignments ?? {}, "reviewer");
    expect(resolved?.assignment).toBe("reviewer");
    expect(resolved?.label).toBe("turbo");
    expect(resolved?.models.map((m) => m.name)).toEqual(["glm_low"]);
});

test("an unknown assignment id is rejected rather than ignored", () => {
    expect(parseModelAssignmentsConfig({ zippy: { model_route: "quick" } }, ROUTES))
        .toBeUndefined();
});

test("a assignment naming an unknown route is rejected", () => {
    expect(parseModelAssignmentsConfig({ compaction: { model_route: "nope" } }, ROUTES))
        .toBeUndefined();
});

test("an absent block is an empty set of assignments, not a failure", () => {
    expect(parseModelAssignmentsConfig(undefined, ROUTES)).toEqual({});
});

test("subagents keep ordered models and an explicit self fallback flag", () => {
    const assignments = parseModelAssignmentsConfig({
        subagents: { model_route: "thinking", allow_self: true },
    }, ROUTES);

    expect(assignments?.subagents?.allow_self).toBe(true);
    expect(resolveModelAssignment(
        catalog(),
        assignments ?? {},
        "subagents",
    )?.models.map((entry) => entry.name)).toEqual(["opus_low", "glm_high"]);
    expect(parseModelAssignmentsConfig({
        reviewer: { model_route: "thinking", allow_self: true },
    }, ROUTES)).toBeUndefined();
});

test("@core subagent fallback defaults on and accepts empty model lists", () => {
    const cases = [
        { entry: { models: [] }, expected: true },
        { entry: { models: [], allow_self: true }, expected: true },
        { entry: { models: [], allow_self: false }, expected: false },
        { entry: { model_route: "thinking" }, expected: true },
        { entry: { model_route: "thinking", allow_self: true }, expected: true },
        { entry: { model_route: "thinking", allow_self: false }, expected: false },
    ];
    expect(describeModelAssignments(catalog(), {}).find((row) => row.assignment === "subagents")?.allowSelf).toBe(true);
    for (const { entry, expected } of cases) {
        const assignments = parseModelAssignmentsConfig({ subagents: entry }, ROUTES);
        expect(assignments?.subagents).toEqual(entry);
        expect(describeModelAssignments(catalog(), assignments ?? {}).find((row) => row.assignment === "subagents")?.allowSelf)
            .toBe(expected);
    }
    expect(parseModelAssignmentsConfig({ compaction: { models: [] } }, ROUTES)).toBeUndefined();
    expect(parseModelAssignmentsConfig({ subagents: { models: [], allow_self: "yes" } }, ROUTES)).toBeUndefined();
});

test("an unbound subagents assignment has no assigned models", () => {
    const assignments = parseModelAssignmentsConfig({
        compaction: { model_route: "quick" },
    }, ROUTES);

    const bound = bindModelAssignment(catalog(), assignments ?? {}, {
        assignment: "subagents",
    });
    expect(bound).toEqual({ source: "session", models: [], declared: [] });
});

test("a blank label falls back to the shipped word", () => {
    const assignments = parseModelAssignmentsConfig(
        { compaction: { model_route: "thinking", label: "  " } },
        ROUTES,
    );
    expect(assignments).toBeUndefined();
});

test("a feature with no route of its own falls to the assignment", () => {
    const assignments = parseModelAssignmentsConfig(
        { compaction: { model_route: "thinking" } },
        ROUTES,
    );
    const bound = bindModelAssignment(catalog(), assignments ?? {}, {
        assignment: "compaction",
    });
    expect(bound.source).toBe("assignment");
    expect(bound.models.map((m) => m.name)).toEqual(["opus_low", "glm_high"]);
});

test("a required caller with nothing bound runs on the session's model", () => {
    const bound = bindModelAssignment(catalog(), {}, {
        assignment: "compaction",
    });
    expect(bound.source).toBe("session");
    expect(bound.models).toEqual([]);
});

test("nothing bound anywhere still runs, on the session's own model", () => {
    const bound = bindModelAssignment(catalog(), {}, { assignment: "reviewer" });
    expect(bound.source).toBe("session");
    expect(bound.models).toEqual([]);
});

test("an excluded provider is never auto assigned, at any of its models", () => {
    const assignments = parseModelAssignmentsConfig(
        { never_auto: { reviewer: [{ provider: "cerebras" }] } },
        ROUTES,
    );
    const rules = slotExclusions(assignments ?? {}, "reviewer");
    expect(isAutoAssignable(
        { provider: "cerebras", model: "qwen-3-coder", name: "a" },
        rules,
    )).toBe(false);
    expect(isAutoAssignable(
        { provider: "cerebras", model: "llama-4", name: "b" },
        rules,
    )).toBe(false);
});

test("a provider barred from one assignment stays eligible for another", () => {
    const entry = { provider: "cerebras" as const, model: "qwen", name: "a" };
    const assignments = parseModelAssignmentsConfig(
        { never_auto: { reviewer: [{ provider: "cerebras" }] } },
        ROUTES,
    );
    expect(isAutoAssignable(entry, slotExclusions(assignments ?? {}, "reviewer"))).toBe(false);
    expect(isAutoAssignable(entry, slotExclusions(assignments ?? {}, "compaction"))).toBe(true);
});

test("no assignment ships with default exclusions", () => {
    for (const assignment of MODEL_ASSIGNMENT_IDS) {
        expect(slotExclusions({}, assignment)).toEqual([]);
    }
});

test("a user rule narrows only the slot it names", () => {
    const assignments = parseModelAssignmentsConfig(
        { never_auto: { compaction: [{ provider: "ollama" }] } },
        ROUTES,
    );
    const rules = slotExclusions(assignments ?? {}, "compaction");
    expect(isAutoAssignable({ provider: "ollama", model: "qwen3", name: "a" }, rules)).toBe(false);
    expect(isAutoAssignable({ provider: "openrouter", model: "anthropic/claude-fable-5", name: "b" }, rules)).toBe(true);
});

test("an empty user list leaves a slot with no exclusions", () => {
    const assignments = parseModelAssignmentsConfig({ never_auto: { reviewer: [] } }, ROUTES);
    expect(slotExclusions(assignments ?? {}, "reviewer")).toEqual([]);
    expect(isAutoAssignable(
        { provider: "cerebras", model: "qwen", name: "a" },
        slotExclusions(assignments ?? {}, "reviewer"),
    )).toBe(true);
});

test("a never_auto rule naming neither provider nor model is refused", () => {
    expect(parseModelAssignmentsConfig({ never_auto: { reviewer: [{}] } }, ROUTES))
        .toBeUndefined();
});

test("an exclusion naming a model leaves its neighbours assignable", () => {
    const assignments = parseModelAssignmentsConfig(
        { never_auto: { reviewer: [{ model: "anthropic/claude-fable-5" }] } },
        ROUTES,
    );
    const rules = slotExclusions(assignments ?? {}, "reviewer");
    expect(isAutoAssignable(
        { provider: "openrouter", model: "anthropic/claude-fable-5", name: "a" },
        rules,
    )).toBe(false);
    expect(isAutoAssignable(
        { provider: "openrouter", model: "anthropic/claude-opus-5", name: "b" },
        rules,
    )).toBe(true);
});

test("exclusions bind automatic assignment, not what the user binds", () => {
    const routes = { fast: ["cerebras_qwen"] };
    const parsed = parseModelCatalogConfig(
        [{ provider: "cerebras", model: "qwen-3-coder", name: "cerebras_qwen" }],
        routes,
        {},
    );
    if (parsed === undefined) throw new Error("catalog did not parse");
    const assignments = parseModelAssignmentsConfig({ reviewer: { model_route: "fast" } }, routes);
    const resolved = resolveModelAssignment(parsed, assignments ?? {}, "reviewer");
    expect(resolved?.models.map((m) => m.name)).toEqual(["cerebras_qwen"]);
});

test("an unset job binds the session even when other slots are bound", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "quick" }, subagents: { model_route: "thinking" } },
        ROUTES,
    );
    expect(bindModelAssignment(catalog(), assignments ?? {}, { assignment: "compaction" }))
        .toEqual({ source: "session", models: [], declared: [] });
    const other = parseModelAssignmentsConfig(
        { compaction: { model_route: "quick" }, subagents: { model_route: "thinking" } },
        ROUTES,
    );
    expect(bindModelAssignment(catalog(), other ?? {}, { assignment: "reviewer" }))
        .toEqual({ source: "session", models: [], declared: [] });
    expect(bindModelAssignment(catalog(), other ?? {}, { assignment: "compaction" }).source)
        .toBe("assignment");
});

test("every assignment has an intent line and a label", () => {
    for (const assignment of MODEL_ASSIGNMENT_IDS) {
        expect(MODEL_ASSIGNMENT_INTENTS[assignment].length).toBeGreaterThan(0);
    }
    expect([...MODEL_ASSIGNMENT_IDS]).toEqual(["reviewer", "compaction", "subagents"]);
});

test("leftover tier slots load and are skipped, in both forms", () => {
    const assignments = parseModelAssignmentsConfig({
        snappy: { models: [{ name: "glm_low", provider: "openrouter", model: "z-ai/glm-5.2" }] },
        eco: { model_route: "quick" },
        extra: { model_route: "thinking" },
        never_auto: { snappy: [{ provider: "cerebras" }], reviewer: [{ provider: "ollama" }] },
        reviewer: { model_route: "quick" },
    }, ROUTES);
    expect(assignments).toBeDefined();
    expect(Object.keys(assignments ?? {}).sort()).toEqual(["never_auto", "reviewer"]);
    expect(Object.keys(assignments?.never_auto ?? {})).toEqual(["reviewer"]);
    expect([...LEGACY_TIER_IDS]).toEqual(["snappy", "eco", "extra"]);
});

test("a slot name that was never a tier is still refused", () => {
    expect(parseModelAssignmentsConfig({ foo: { model_route: "quick" } }, ROUTES)).toBeUndefined();
    expect(parseModelAssignmentsConfig({ never_auto: { foo: [] } }, ROUTES)).toBeUndefined();
});

function reachableExcept(...unreachable: string[]) {
    return (entry: { name: string }) => !unreachable.includes(entry.name);
}

test("a route falls to its own next entry before any rung is climbed", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "thinking" } },
        ROUTES,
    );
    const bound = bindModelAssignment(
        catalog(),
        assignments ?? {},
        { assignment: "reviewer" },
        reachableExcept("opus_low"),
    );
    // The user asked for opus then glm. Losing opus must not hand the job to
    // the session while a model they named is still standing.
    expect(bound.source).toBe("assignment");
    expect(bound.models.map((m) => m.name)).toEqual(["glm_high"]);
});

test("a binding reports what was named as well as what will run", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "thinking" } },
        ROUTES,
    );
    const bound = bindModelAssignment(
        catalog(),
        assignments ?? {},
        { assignment: "reviewer" },
        reachableExcept("opus_low"),
    );
    expect(bound.declared.map((m) => m.name)).toEqual(["opus_low", "glm_high"]);
    expect(bound.models.map((m) => m.name)).toEqual(["glm_high"]);
});

test("a required caller with nothing reachable anywhere uses the session", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "thinking" } },
        ROUTES,
    );
    const bound = bindModelAssignment(
        catalog(),
        assignments ?? {},
        { assignment: "reviewer" },
        () => false,
    );
    expect(bound.source).toBe("session");
});

test("an unasked reachability check leaves every declared entry standing", () => {
    const assignments = parseModelAssignmentsConfig(
        { reviewer: { model_route: "thinking" } },
        ROUTES,
    );
    const bound = bindModelAssignment(catalog(), assignments ?? {}, {
        assignment: "reviewer",
    });
    expect(bound.models).toEqual(bound.declared);
    expect(bound.models).toHaveLength(2);
});
