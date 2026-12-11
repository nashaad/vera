import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { resolveSpawnModelChoice } from "../../src/engine/subagent.ts";
import { subagentPoolPolicy } from "../../src/host/subagent-policy.ts";

const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

function poolPath(file: unknown): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-subagent-policy-"));
    directories.push(directory);
    const path = join(directory, "pool.json");
    writeFileSync(path, JSON.stringify(file));
    return path;
}

function configPath(file: unknown): string {
    const directory = mkdtempSync(join(tmpdir(), "vera-subagent-config-"));
    directories.push(directory);
    const path = join(directory, "config.json");
    writeFileSync(path, JSON.stringify(file));
    return path;
}

const PROBED = { probe: { ok: true, seen: "2026-08-06" } };

test("allow, deny, the failsafe list and families come off the pool file", () => {
    const userPath = poolPath({
        defaults: { allow: ["*"], deny: ["openrouter/*:free"] },
        models: {
            "bedrock/claude-sonnet-5": { family: "claude", learned: PROBED },
            "bedrock/nothing-declared": {},
        },
    });

    expect(subagentPoolPolicy({ userPath })).toEqual({
        allowSelf: true,
        allow: ["*"],
        deny: ["openrouter/*:free"],
        failsafe: ["bedrock/claude-sonnet-5"],
        families: { "bedrock/claude-sonnet-5": "claude" },
    });
});

test("an unverified pool entry is not a failsafe candidate", () => {
    const userPath = poolPath({
        models: {
            "ollama/never-probed": { added: true },
            "ollama/probed": { added: true, learned: PROBED },
        },
    });

    expect(subagentPoolPolicy({ userPath }).failsafe).toEqual(["ollama/probed"]);
});

test("an entry holding only learned facts is not a failsafe candidate", () => {
    const userPath = poolPath({
        models: { "ollama/ran-once": { learned: PROBED } },
    });

    expect(subagentPoolPolicy({ userPath }).failsafe).toBeUndefined();
});

test("declared tool support is resolved for failsafe candidates only", () => {
    const userPath = poolPath({
        models: {
            "ollama/talks-only": { tools: false, learned: PROBED },
            "ollama/unverified": { tools: true },
        },
    });

    expect(subagentPoolPolicy({ userPath }).tools).toEqual({
        "ollama/talks-only": false,
    });
});

test("a failsafe candidate nothing knows about is left out of tool support", () => {
    const userPath = poolPath({
        models: { "ollama/mystery": { added: true, learned: PROBED } },
    });

    expect(subagentPoolPolicy({ userPath }).tools).toBeUndefined();
});

test("an empty file permits the parent model", () => {
    expect(subagentPoolPolicy({ userPath: poolPath({}) })).toEqual({ allowSelf: true });
});

test("@core subagent policy defaults to the parent and explicit off requires setup", () => {
    const userPath = poolPath({});
    const base = { schema_version: 1, provider: "openrouter", model: "parent", approval_mode: "auto" };
    const context = { approvalMode: "auto" as const, provider: "openrouter", model: "parent" };
    for (const subagents of [undefined, { models: [] }, { models: [], allow_self: true }]) {
        const path = configPath({ ...base, ...(subagents === undefined ? {} : { model_assignments: { subagents } }) });
        const policy = subagentPoolPolicy({ userPath, configPath: path });
        expect(resolveSpawnModelChoice({}, context, () => [], undefined, policy)).toMatchObject({
            ok: true, provider: "openrouter", model: "parent",
        });
    }
    const path = configPath({ ...base, model_assignments: { subagents: { models: [], allow_self: false } } });
    const policy = subagentPoolPolicy({ userPath, configPath: path });
    expect(policy.allowSelf).not.toBe(true);
    expect(resolveSpawnModelChoice({}, context, () => [], undefined, policy)).toMatchObject({
        ok: false, reason: "configuration_required",
    });
});

test("the default parent fallback follows assigned models and respects deny rules", () => {
    const userPath = poolPath({ models: { "openrouter/worker": { added: true } } });
    const base = {
        schema_version: 1, provider: "openrouter", model: "parent", approval_mode: "auto",
    };
    const models = [{ name: "worker", provider: "openrouter", model: "worker" }];
    const pool = [{ provider: "openrouter", model: "worker", label: "Worker", available: true, verified: true, levels: [] }];
    const context = { approvalMode: "auto" as const, provider: "openrouter", model: "parent" };
    const onPath = configPath({ ...base, model_assignments: { subagents: { models } } });
    const onPolicy = subagentPoolPolicy({ userPath, configPath: onPath });
    expect(resolveSpawnModelChoice({}, context, () => pool, undefined, onPolicy)).toMatchObject({
        ok: true, model: "worker",
    });
    const unavailable = pool.map((entry) => ({ ...entry, available: false }));
    expect(resolveSpawnModelChoice({}, context, () => unavailable, undefined, onPolicy)).toMatchObject({
        ok: true, model: "parent",
    });
    const offPath = configPath({ ...base, model_assignments: { subagents: { models, allow_self: false } } });
    const offPolicy = subagentPoolPolicy({ userPath, configPath: offPath });
    expect(resolveSpawnModelChoice({}, context, () => unavailable, undefined, offPolicy)).toMatchObject({
        ok: false, reason: "unavailable",
    });
    const denied = poolPath({ defaults: { deny: ["openrouter/parent"] } });
    const deniedPolicy = subagentPoolPolicy({ userPath: denied, configPath: configPath(base) });
    expect(resolveSpawnModelChoice({}, context, () => [], undefined, deniedPolicy)).toMatchObject({
        ok: false, reason: "unavailable",
    });
});

test("a relative subagent effort reaches the self rung", () => {
    const userPath = poolPath({ defaults: { subagentEffort: "lowest" } });

    expect(subagentPoolPolicy({ userPath }).selfEffort).toBe("lowest");
});

test("an unrecognised subagent effort is dropped rather than passed on", () => {
    const userPath = poolPath({ defaults: { subagentEffort: "brisk" } });

    expect(subagentPoolPolicy({ userPath }).selfEffort).toBeUndefined();
});

test("defaults.subagent reaches the ladder as the configured default", () => {
    const userPath = poolPath({
        defaults: { subagent: "openrouter/worker" },
    });

    expect(subagentPoolPolicy({ userPath }).subagentDefault).toBe(
        "openrouter/worker",
    );
});

test("a default written as a pool name is handed over as the model it names", () => {
    const userPath = poolPath({
        defaults: { subagent: "frosty" },
        models: { "bedrock/claude-haiku-4-5": { name: "frosty" } },
    });

    expect(subagentPoolPolicy({ userPath }).subagentDefault)
        .toBe("bedrock/claude-haiku-4-5");
});

test("a default naming nothing is passed through as the user wrote it", () => {
    const userPath = poolPath({
        defaults: { subagent: "nobody" },
        models: {},
    });

    expect(subagentPoolPolicy({ userPath }).subagentDefault).toBe("nobody");
});

test("the subagents assignment is narrowed to selectable shortlist entries", () => {
    const userPath = poolPath({
        defaults: { deny: ["openrouter/denied"] },
        models: {
            "openrouter/worker": { added: true },
            "openrouter/denied": { added: true },
        },
    });
    const config = configPath({
        schema_version: 1,
        provider: "openrouter",
        model: "parent",
        approval_mode: "auto",
        models: [
            { name: "worker", provider: "openrouter", model: "worker" },
            { name: "denied", provider: "openrouter", model: "denied" },
            { name: "outside", provider: "openrouter", model: "outside" },
        ],
        model_routes: {},
        reviewer_profiles: {},
        model_assignments: {
            subagents: {
                models: [
                    { name: "worker", provider: "openrouter", model: "worker",
                        reasoning_effort: "low" },
                    { name: "denied", provider: "openrouter", model: "denied" },
                    { name: "outside", provider: "openrouter", model: "outside" },
                ],
                allow_self: true,
            },
        },
    });

    expect(subagentPoolPolicy({ userPath, configPath: config })).toMatchObject({
        assigned: [{
            provider: "openrouter",
            model: "worker",
            reasoningEffort: "low",
        }, { provider: "openrouter", model: "outside" }],
        allowSelf: true,
    });
});

test("an inline subagents assignment works in a fresh config", () => {
    const userPath = poolPath({
        models: { "openrouter/worker": { added: true } },
    });
    const config = configPath({
        schema_version: 1,
        provider: "openrouter",
        model: "parent",
        approval_mode: "auto",
        model_assignments: {
            subagents: {
                models: [{
                    name: "worker",
                    provider: "openrouter",
                    model: "worker",
                }],
            },
        },
    });

    expect(subagentPoolPolicy({ userPath, configPath: config }).assigned)
        .toEqual([{
            provider: "openrouter",
            model: "worker",
        }]);
});

test("named assignments resolve routes and exclude denied or missing library models", () => {
    const userPath = poolPath({
        defaults: { deny: ["ollama/denied"] },
        models: {
            "ollama/small": { added: true },
            "ollama/denied": { added: true },
            "ollama/ordinary": { added: true },
        },
    });
    const models = ["small", "denied", "missing", "ordinary"].map((name) => ({
        name, provider: "ollama", model: name, reasoning_effort: "low",
    }));
    const config = configPath({
        schema_version: 1, provider: "ollama", model: "parent", approval_mode: "ask",
        models,
        model_routes: { research: ["small", "denied", "missing"] },
        reviewer_profiles: {},
        model_assignments: {
            subagents: { model_route: "research" },
            compaction: { models: [models[3]] },
        },
    });
    const policy = subagentPoolPolicy({ userPath, configPath: config });
    expect(policy.assignments?.subagents).toEqual([{
        provider: "ollama", model: "small", reasoningEffort: "low",
    }, { provider: "ollama", model: "missing", reasoningEffort: "low" }]);
    expect(policy.assigned?.map((entry) => entry.model)).toEqual(["small", "missing"]);
});
