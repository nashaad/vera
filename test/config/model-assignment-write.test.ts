import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadVeraConfig, updateVeraConfigDefaults } from "../../src/config.ts";

function withConfigFile(run: (path: string) => void): void {
    const directory = mkdtempSync(join(tmpdir(), "vera-assignment-write-"));
    try {
        const path = join(directory, "config.json");
        writeFileSync(
            path,
            JSON.stringify({ schema_version: 1, model: "seed" }),
        );
        writeFileSync(join(directory, "pool.json"), JSON.stringify({ models: { "openrouter/big-1": { added: true, learned: { probe: { ok: true, seen: "2026-09-06" } } } } }));
        run(path);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test("binding a assignment writes it and reads back", () => {
    withConfigFile((path) => {
        updateVeraConfigDefaults({
            model_assignment: {
                assignment: "reviewer",
                binding: {
                    models: [
                        { name: "big", provider: "openrouter", model: "big-1" },
                    ],
                },
            },
        }, { path });
        const config = loadVeraConfig({ path });
        expect(config.model_assignments?.reviewer?.models?.[0]?.model).toBe("big-1");
    });
});

test("binding one assignment leaves the others alone", () => {
    withConfigFile((path) => {
        const model = { name: "big", provider: "openrouter" as const, model: "big-1" };
        updateVeraConfigDefaults(
            { model_assignment: { assignment: "reviewer", binding: { models: [model] } } },
            { path },
        );
        updateVeraConfigDefaults(
            { model_assignment: { assignment: "compaction", binding: { models: [model] } } },
            { path },
        );
        const config = loadVeraConfig({ path });
        expect(config.model_assignments?.reviewer).toBeDefined();
        expect(config.model_assignments?.compaction).toBeDefined();
    });
});

test("null unbinds only the named assignment", () => {
    withConfigFile((path) => {
        const model = { name: "big", provider: "openrouter" as const, model: "big-1" };
        updateVeraConfigDefaults(
            { model_assignment: { assignment: "reviewer", binding: { models: [model] } } },
            { path },
        );
        updateVeraConfigDefaults(
            { model_assignment: { assignment: "compaction", binding: { models: [model] } } },
            { path },
        );
        updateVeraConfigDefaults(
            { model_assignment: { assignment: "reviewer", binding: null } },
            { path },
        );
        const config = loadVeraConfig({ path });
        expect(config.model_assignments?.reviewer).toBeUndefined();
        expect(config.model_assignments?.compaction).toBeDefined();
    });
});

test("with verification on, new assignments require it but not favorite membership", () => {
    withConfigFile((path) => {
        writeFileSync(path, JSON.stringify({ schema_version: 1, model: "seed", verify_model_assignments: true }));
        writeFileSync(join(path, "..", "pool.json"), JSON.stringify({ models: {
            "openrouter/not-kept": { added: false, learned: { probe: { ok: true, seen: "2026-09-06" } } },
            "openrouter/not-verified": { added: true },
        } }));
        updateVeraConfigDefaults({ model_assignment: { assignment: "compaction", binding: {
            models: [{ name: "not-kept", provider: "openrouter", model: "not-kept" }],
        } } }, { path });
        const before = loadVeraConfig({ path });
        for (const model of ["not-verified"]) {
            expect(() => updateVeraConfigDefaults({ model_assignment: { assignment: "compaction", binding: {
                models: [{ name: model, provider: "openrouter", model }],
            } } }, { path })).toThrow("verified and permitted");
        }
        expect(loadVeraConfig({ path })).toEqual(before);
    });
});

test("by default, new assignments need only be permitted", () => {
    withConfigFile((path) => {
        writeFileSync(join(path, "..", "pool.json"), JSON.stringify({
            defaults: { deny: ["openrouter/denied"] },
            models: { "openrouter/not-verified": { added: false } },
        }));
        for (const model of ["not-verified", "never-probed"]) {
            updateVeraConfigDefaults({ model_assignment: { assignment: "compaction", binding: {
                models: [{ name: model, provider: "openrouter", model }],
            } } }, { path });
            expect(loadVeraConfig({ path }).model_assignments?.compaction?.models?.[0]?.model).toBe(model);
        }
        expect(() => updateVeraConfigDefaults({ model_assignment: { assignment: "compaction", binding: {
            models: [{ name: "denied", provider: "openrouter", model: "denied" }],
        } } }, { path })).toThrow("must be permitted");
    });
});

test("the verification setting must be a flag", () => {
    for (const value of ["true", 1, null]) {
        withConfigFile((path) => {
            writeFileSync(path, JSON.stringify({ schema_version: 1, model: "seed", verify_model_assignments: value }));
            expect(() => loadVeraConfig({ path })).toThrow();
        });
    }
});

test("a Defaults write drops leftover tier keys from the file", () => {
    withConfigFile((path) => {
        writeFileSync(path, JSON.stringify({
            schema_version: 1,
            model: "seed",
            model_assignments: {
                snappy: { models: [{ name: "s", provider: "openrouter", model: "small-1" }] },
                eco: { models: [{ name: "e", provider: "openrouter", model: "mid-1" }] },
                never_auto: { snappy: [{ provider: "cerebras" }], reviewer: [{ provider: "ollama" }] },
                compaction: { models: [{ name: "keep", provider: "openrouter", model: "keep-1" }] },
            },
        }));
        const before = loadVeraConfig({ path });
        expect(before.model_assignments?.compaction?.models?.[0]?.model).toBe("keep-1");
        updateVeraConfigDefaults({ model_assignment: { assignment: "reviewer", binding: {
            models: [{ name: "big", provider: "openrouter", model: "big-1" }],
        } } }, { path });
        const written = JSON.parse(readFileSync(path, "utf8")) as { model_assignments: Record<string, unknown> };
        expect(Object.keys(written.model_assignments).sort()).toEqual(["compaction", "never_auto", "reviewer"]);
        expect(Object.keys(written.model_assignments.never_auto as object)).toEqual(["reviewer"]);
    });
});
