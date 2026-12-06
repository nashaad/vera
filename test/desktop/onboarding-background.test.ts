import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AssignmentStore } from "../../clients/desktop/src/model-assignments/assignment-store.ts";
import type { AssignmentChange } from "../../clients/ui/src/protocol/assignments.ts";
import { assignOnboardingBackground, backgroundModelFor, hasBackgroundRoles } from "../../clients/ui/src/models/onboarding-background.ts";
import type { ModelEntry } from "../../clients/ui/src/models/settings.ts";

const homes: string[] = [];

function trialHome(config: Record<string, unknown> = {}): string {
    const home = mkdtempSync(join(tmpdir(), "vera-onboarding-background-"));
    homes.push(home);
    writeFileSync(join(home, "config.json"), JSON.stringify({ schema_version: 1, model: "seed", ...config }));
    writeFileSync(join(home, "pool.json"), JSON.stringify({
        models: {
            "openrouter/quick-first": { added: true },
            "openrouter/quick-late": { added: true },
            "openrouter/hard": { added: true },
        },
    }));
    return home;
}

function written(home: string): Record<string, unknown> {
    return (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { model_assignments?: Record<string, unknown> })
        .model_assignments ?? {};
}

function model(name: string, role?: string, recommendedOrder?: number, available = true): ModelEntry {
    return {
        provider: "openrouter",
        model: name,
        label: name,
        available,
        verified: true,
        hidden: false,
        onPareto: false,
        recommended: role !== undefined,
        levels: [],
        ...(role === undefined ? {} : { role }),
        ...(recommendedOrder === undefined ? {} : { recommendedOrder }),
    };
}

function bridgeFor(store: AssignmentStore) {
    return {
        readAssignments: () => Promise.resolve(store.read()),
        editAssignment: (change: AssignmentChange) => Promise.resolve(store.edit(change)),
    };
}

afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

test("the first run fills each unset background tier from the provider's roles", async () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    const models = [
        model("quick-late", "Quick tasks", 2),
        model("quick-first", "Quick tasks", 0),
        model("hard", "Best for hard problems", 1),
        model("plain"),
    ];

    const assigned = await assignOnboardingBackground(bridgeFor(store), models, "openrouter");

    expect(assigned).toEqual(["snappy", "eco", "extra"]);
    expect(written(home)).toMatchObject({
        snappy: { models: [{ provider: "openrouter", model: "quick-first" }] },
        eco: { models: [{ provider: "openrouter", model: "quick-first" }] },
        extra: { models: [{ provider: "openrouter", model: "hard" }] },
    });
    const reread = new AssignmentStore(home).read();
    expect(reread.ok).toBe(true);
});

test("an existing assignment is never replaced", async () => {
    const home = trialHome({
        model_assignments: { snappy: { models: [{ provider: "openrouter", model: "quick-late" }] } },
    });
    const store = new AssignmentStore(home);

    const assigned = await assignOnboardingBackground(bridgeFor(store), [
        model("quick-first", "Quick tasks", 0),
        model("hard", "Best for hard problems", 1),
    ], "openrouter");

    expect(assigned).toEqual(["eco", "extra"]);
    expect(written(home)).toMatchObject({
        snappy: { models: [{ provider: "openrouter", model: "quick-late" }] },
        eco: { models: [{ provider: "openrouter", model: "quick-first" }] },
        extra: { models: [{ provider: "openrouter", model: "hard" }] },
    });
});

test("no role for the provider writes nothing and hides the footnote", async () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    const models = [model("plain"), { ...model("other", "Quick tasks"), provider: "elsewhere" }];

    expect(hasBackgroundRoles(models, "openrouter")).toBe(false);
    expect(await assignOnboardingBackground(bridgeFor(store), models, "openrouter")).toEqual([]);
    expect(written(home)).toEqual({});
});

test("a provider with only a quick pick leaves the hard tier alone", async () => {
    const home = trialHome();
    const store = new AssignmentStore(home);
    const models = [model("quick", "Quick tasks", 0)];

    expect(hasBackgroundRoles(models, "openrouter")).toBe(true);
    expect(await assignOnboardingBackground(bridgeFor(store), models, "openrouter")).toEqual(["snappy", "eco"]);
    expect(written(home).extra).toBeUndefined();
});

test("unavailable models do not fill a tier", async () => {
    const models = [model("quick", "Quick tasks", 0, false), model("hard", "Best for hard problems", 0)];
    expect(backgroundModelFor(models, "openrouter", "Quick tasks")).toBeUndefined();
    expect(backgroundModelFor(models, "openrouter", "Best for hard problems")).toEqual({ provider: "openrouter", model: "hard" });
});
