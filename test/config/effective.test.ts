import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { searchSkipFoldersInvalid, VERA_CONFIG_SCHEMA_VERSION, type VeraConfig } from "../../src/config.ts";
import { defaultSearchSkipFolders } from "../../src/search-config.ts";
import { effectiveVeraConfigValue, loadEffectiveVeraConfig, loadOptionalEffectiveVeraConfig, unavailableVeraConfig } from "../../src/config/effective.ts";
import { createLiveEffectiveVeraConfigReader } from "../../src/config/live-effective.ts";
import { decideToolPermission } from "../../src/engine/permissions.ts";
import type { JsonObject } from "../../src/sdk/hooks.ts";

const GOOD = { schema_version: VERA_CONFIG_SCHEMA_VERSION, provider: "openrouter", model: "example/model" };

test("@core valid configuration remains unchanged", () => {
    const result = effectiveVeraConfigValue("/home/config.json", { ...GOOD, context_limit: 1000 });
    expect(result.setupRequired).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.config.model).toBe(GOOD.model);
    expect(result.config.context_limit).toBe(1000);
});

test("@core an omitted provider uses the documented default", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        schema_version: VERA_CONFIG_SCHEMA_VERSION,
        model: "example/model",
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.provider).toBe("openrouter");
    expect(result.diagnostics).toEqual([]);
});

test("@core invalid ordinary entries are ignored without changing the source", () => {
    const source = { ...GOOD, context_limit: -1, cut_short_max_age_days: -2, log_max_age_days: 12 };
    const before = structuredClone(source);
    const result = effectiveVeraConfigValue("/home/config.json", source);
    expect(source).toEqual(before);
    expect(result.setupRequired).toBe(false);
    expect(result.config.model).toBe(GOOD.model);
    expect(result.config.context_limit).toBeUndefined();
    expect(result.config.log_max_age_days).toBe(12);
    expect(result.diagnostics.map((item) => item.field)).toEqual(["context_limit", "cut_short_max_age_days"]);
});

test("@core an invalid desktop.centerTabs value falls back to its default and is reported, not refused", () => {
    const cases: ReadonlyArray<readonly [unknown, { max?: number; projectMax?: number } | undefined, string]> = [
        [{ max: 99, projectMax: 2 }, { projectMax: 2 }, "desktop.centerTabs.max"],
        [{ max: 3, projectMax: "1" }, { max: 3 }, "desktop.centerTabs.projectMax"],
        [{ max: 0 }, {}, "desktop.centerTabs.max"],
        [{ projectMax: 2.5 }, {}, "desktop.centerTabs.projectMax"],
        [4, undefined, "desktop.centerTabs"],
    ];
    for (const [centerTabs, kept, field] of cases) {
        const result = effectiveVeraConfigValue("/home/config.json", { ...GOOD, desktop: { centerTabs } });
        expect(result.setupRequired).toBe(false);
        expect(result.config.model).toBe(GOOD.model);
        expect(result.config.desktop?.centerTabs).toEqual(kept);
        expect(result.diagnostics).toEqual([{ field, reason: "invalid_setting", detail: expect.stringMatching(/^expected /) }]);
    }
    const whole = effectiveVeraConfigValue("/home/config.json", { ...GOOD, desktop: [] });
    expect(whole.setupRequired).toBe(false);
    expect(whole.config.desktop).toBeUndefined();
    expect(whole.diagnostics.map((item) => item.field)).toEqual(["desktop"]);
    const valid = effectiveVeraConfigValue("/home/config.json", { ...GOOD, desktop: { centerTabs: { max: 16, projectMax: 1 } } });
    expect(valid.diagnostics).toEqual([]);
    expect(valid.config.desktop?.centerTabs).toEqual({ max: 16, projectMax: 1 });
});

function permission(config: VeraConfig, mode: string, name: string, input: JsonObject): string {
    return decideToolPermission(mode, { id: "call", name, input }, "/workspace", [], {
        homeDirectory: "/home/test",
        permissionRules: config.permission_rules,
        permissionModes: config.permission_modes,
    }).behavior;
}

test("@core malformed restrictions block affected tools without blocking chat or siblings", () => {
    const source = {
        ...GOOD,
        context_limit: 1000,
        permission_rules: [
            { then: "deny", when: { tool: "write" } },
            { then: "deny", when: { tool: "bash", path: 123 } },
        ],
    };
    const result = effectiveVeraConfigValue("/home/config.json", source);
    expect(result.setupRequired).toBe(false);
    expect(result.config.model).toBe(GOOD.model);
    expect(result.config.context_limit).toBe(1000);
    expect(result.config.permission_rules).toHaveLength(2);
    expect(result.diagnostics[0]?.field).toBe("permission_rules[1]");
    expect(permission(result.config, "full_access", "bash", { command: "echo ok" })).toBe("deny");
    expect(permission(result.config, "full_access", "write", { path: "/workspace/file", content: "ok" })).toBe("deny");
    expect(permission(result.config, "full_access", "read", { path: "/workspace/file" })).toBe("allow");
});

test("@core unidentifiable malformed rules block tools without disabling chat", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        permission_rules: [{ then: "deny", when: { tool: 123 } }],
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.model).toBe(GOOD.model);
    expect(permission(result.config, "full_access", "read", { path: "/workspace/file" })).toBe("deny");
});

test("@core malformed custom-mode rules retain scoped enforcement and valid siblings", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        approval_mode: "careful",
        permission_modes: {
            careful: {
                default: "allow",
                rules: [
                    { when: { tool: "read" }, then: "allow" },
                    { when: { tool: "bash", path: 123 }, then: "deny" },
                    { when: { tool: "write" }, then: "deny" },
                ],
            },
        },
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.permission_modes?.careful?.rules).toHaveLength(3);
    expect(permission(result.config, "careful", "bash", { command: "echo ok" })).toBe("deny");
    expect(permission(result.config, "careful", "read", { path: "/workspace/file" })).toBe("allow");
    expect(permission(result.config, "careful", "write", { path: "/workspace/file", content: "ok" })).toBe("deny");
    expect(permission(result.config, "full_access", "bash", { command: "echo ok" })).toBe("allow");
});

test("@core malformed sandbox network blocks commands but not ordinary chat or file tools", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        sandbox: { enabled: true, network: "bad", allowed_domains: ["example.com"] },
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.model).toBe(GOOD.model);
    expect(result.config.sandbox?.allowed_domains).toEqual(["example.com"]);
    expect(permission(result.config, "full_access", "bash", { command: "echo ok" })).toBe("deny");
    expect(permission(result.config, "full_access", "skill_script", { skill: "example", script: "test" })).toBe("deny");
    expect(permission(result.config, "full_access", "read", { path: "/workspace/file" })).toBe("allow");
});

test("@core malformed sandbox allowlist entries retain valid hosts", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        sandbox: { enabled: true, network: "allowlist", allowed_domains: ["example.com", 123, "example.org"] },
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.sandbox?.allowed_domains).toEqual(["example.com", "example.org"]);
    expect(result.diagnostics[0]?.field).toBe("sandbox.allowed_domains[1]");
});

test("@core missing required model and unsupported schema require setup", () => {
    for (const value of [
        { schema_version: VERA_CONFIG_SCHEMA_VERSION, provider: "openrouter" },
        { ...GOOD, schema_version: 999 },
        [],
    ]) {
        const result = effectiveVeraConfigValue("/home/config.json", value);
        expect(result.setupRequired).toBe(true);
        expect(result.config.model).toBe("");
    }
    expect(unavailableVeraConfig("invalid_json").config.model).toBe("");
});

test("@core an invalid provider falls back without disabling model turns", () => {
    const result = effectiveVeraConfigValue("/home/config.json", { ...GOOD, provider: "not-a-provider" });
    expect(result.setupRequired).toBe(false);
    expect(result.config.provider).toBe("openrouter");
    expect(result.config.model).toBe(GOOD.model);
    expect(result.diagnostics[0]?.field).toBe("provider");
});

test("@core diagnostics explain the expected setting without exposing rejected values", () => {
    const secret = "secret-value-9aa00";
    const source = { ...GOOD, providers: { custom: { protocol: secret, base_url: secret } } };
    const result = effectiveVeraConfigValue("/home/config.json", source);
    expect(JSON.stringify(result.diagnostics)).not.toContain(secret);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    const sandbox = effectiveVeraConfigValue("/home/config.json", { ...GOOD, sandbox: { enabled: true, network: secret } });
    expect(sandbox.diagnostics[0]?.detail).toBe("expected open or allowlist");
    expect(JSON.stringify(sandbox.diagnostics)).not.toContain(secret);
});

test("@core loading effective configuration leaves the original bytes untouched", () => {
    const directory = mkdtempSync(join(tmpdir(), "config-effective-"));
    const path = join(directory, "config.json");
    const original = ` { "schema_version": ${VERA_CONFIG_SCHEMA_VERSION}, "model": "test/model", "cut_short_max_age_days": -10 }\n`;
    try {
        writeFileSync(path, original);
        const result = loadEffectiveVeraConfig({ path });
        expect(result?.setupRequired).toBe(false);
        expect(result?.diagnostics[0]?.field).toBe("cut_short_max_age_days");
        expect(readFileSync(path, "utf8")).toBe(original);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core live reads apply and then clear scoped restrictions without rewriting the file", () => {
    const directory = mkdtempSync(join(tmpdir(), "config-live-"));
    const path = join(directory, "config.json");
    const original = JSON.stringify({ ...GOOD, permission_rules: [{ then: "deny", when: { tool: "bash", path: 123 } }] });
    try {
        writeFileSync(path, original);
        const initial = effectiveVeraConfigValue(path, GOOD).config;
        const read = createLiveEffectiveVeraConfigReader(initial, { path });
        const recovered = read();
        expect(permission(recovered, "full_access", "bash", { command: "echo ok" })).toBe("deny");
        expect(permission(recovered, "full_access", "read", { path: "/workspace/file" })).toBe("allow");
        expect(read()).toBe(recovered);
        expect(readFileSync(path, "utf8")).toBe(original);
        writeFileSync(path, JSON.stringify(GOOD));
        expect(permission(read(), "full_access", "bash", { command: "echo ok" })).toBe("allow");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("@core invalid hook paths do not discard usable sibling hooks", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        hooks: [
            { phase: "pre_tool_use", argv: ["../outside"] },
            { phase: "pre_tool_use", argv: ["valid"] },
        ],
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.hooks).toHaveLength(1);
    expect(result.diagnostics[0]?.field).toBe("hooks[0]");
});

test("@core malformed optional extension rows keep usable siblings", () => {
    const source = { ...GOOD, extensions: [{ enabled: true }, { enabled: true }, { path: "/valid" }] };
    const result = effectiveVeraConfigValue("/home/config.json", source);
    expect(result.diagnostics.map((item) => item.field)).toEqual(["extensions[0]", "extensions[1]"]);
    expect(result.config.extensions).toHaveLength(1);
    expect(result.setupRequired).toBe(false);
});

test("@core invalid array entries keep valid siblings and original positions", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        disabled_skills: ["good", "bad*middle", "other", 7, "good"],
        context_size_events: [0.5, -1, 0.75, 2],
        inbox: { admit: ["arc", 42, "watch", "arc"] },
        sandbox: { enabled: true, network: "allowlist", allowed_domains: ["one.example", "*", "two.example", 9] },
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.disabled_skills).toEqual(["good", "other"]);
    expect(result.config.context_size_events).toEqual([0.5, 0.75]);
    expect(result.config.inbox?.admit).toEqual(["arc", "watch"]);
    expect(result.config.sandbox?.allowed_domains).toEqual(["one.example", "two.example"]);
    expect(result.diagnostics.map((item) => item.field)).toEqual([
        "disabled_skills[1]", "disabled_skills[3]", "disabled_skills[4]",
        "inbox.admit[1]", "inbox.admit[3]",
        "context_size_events[1]", "context_size_events[3]",
        "sandbox.allowed_domains[1]", "sandbox.allowed_domains[3]",
    ]);
});

test("@core recovered custom-mode restrictions retain their position", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        permission_modes: { careful: { default: "allow", rules: [
            { when: { tool: "read" }, then: "allow" },
            { when: { tool: "read", path: 123 }, then: "deny" },
            { when: { tool: "write", path: 123 }, then: "deny" },
            { when: { tool: "write" }, then: "allow" },
        ] } },
    });
    expect(permission(result.config, "careful", "read", { path: "/workspace/file" })).toBe("allow");
    expect(permission(result.config, "careful", "write", { path: "/workspace/file", content: "x" })).toBe("deny");
    expect(permission(result.config, "careful", "bash", { command: "echo ok" })).toBe("allow");
    expect(result.diagnostics.map((item) => item.field)).toEqual([
        "permission_modes.careful.rules[1]", "permission_modes.careful.rules[2]",
    ]);
});

test("@core invalid user-supplied names are not printed as field paths", () => {
    const rejected = "SECRET-NOT-A-MODE";
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        permission_modes: { [rejected]: { default: "deny", rules: [] } },
        sandbox: { enabled: true, [rejected]: true },
    });
    expect(result.setupRequired).toBe(false);
    expect(JSON.stringify(result.diagnostics)).not.toContain(rejected);
    expect(result.diagnostics.map((item) => item.field)).toEqual(["permission_modes.<invalid>", "sandbox.<invalid>"]);
});

function configWithMalformedModeNames() {
    return {
        ...GOOD,
        permission_modes: {
            "private.default": { default: "deny", rules: [] },
            "private.rules": { default: "deny", rules: "bad" },
            "private.reviewer_profile": { default: "deny", rules: [] },
            careful: { default: "allow", rules: [] },
        },
    };
}

test("malformed mode suffixes are removed while valid modes survive", () => {
    const result = effectiveVeraConfigValue("/home/config.json", configWithMalformedModeNames());
    expect(result.setupRequired).toBe(false);
    expect(Object.keys(result.config.permission_modes ?? {})).toEqual(["careful"]);
    expect(result.diagnostics.map((item) => item.field)).toEqual([
        "permission_modes.<invalid>", "permission_modes.<invalid>", "permission_modes.<invalid>",
    ]);
    expect(JSON.stringify(result.diagnostics)).not.toContain("private");
    const home = mkdtempSync(join(tmpdir(), "vera-mode-read-"));
    const path = join(home, "config.json");
    const before = JSON.stringify(configWithMalformedModeNames(), null, 2);
    writeFileSync(path, before);
    try {
        const preflight = loadOptionalEffectiveVeraConfig({ path });
        expect(preflight?.model).toBe(GOOD.model);
        expect(Object.keys(preflight?.permission_modes ?? {})).toEqual(["careful"]);
        expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core terminal config preflight terminates for malformed mode names", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-mode-preflight-"));
    const path = join(home, "config.json");
    const before = JSON.stringify(configWithMalformedModeNames(), null, 2);
    writeFileSync(path, before);
    try {
        const child = spawnSync(process.execPath, ["-e", `
            import { loadEffectiveVeraConfig, loadOptionalEffectiveVeraConfig } from "./src/config/effective.ts";
            const config = loadOptionalEffectiveVeraConfig();
            const result = loadEffectiveVeraConfig();
            console.log(JSON.stringify({
                model: config?.model,
                modes: Object.keys(config?.permission_modes ?? {}),
                diagnostics: result?.diagnostics,
            }));
        `], {
            cwd: process.cwd(),
            env: { ...process.env, VERA_HOME: home, HOME: home },
            encoding: "utf8",
            timeout: 5_000,
        });
        expect(child.error).toBeUndefined();
        expect(child.status).toBe(0);
        expect(child.stdout).not.toContain("private");
        const result = JSON.parse(child.stdout) as { model: string; modes: string[]; diagnostics: { field: string }[] };
        expect(result.model).toBe(GOOD.model);
        expect(result.modes).toEqual(["careful"]);
        expect(result.diagnostics.map((item) => item.field)).toEqual([
            "permission_modes.<invalid>", "permission_modes.<invalid>", "permission_modes.<invalid>",
        ]);
        expect(readFileSync(path, "utf8")).toBe(before);
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core actual mode child errors remain recoverable under both names", () => {
    for (const root of ["permission_modes", "permission_profiles"]) {
        const result = effectiveVeraConfigValue("/home/config.json", {
            ...GOOD,
            [root]: {
                invalid_default: { default: "bad", rules: [] },
                invalid_rules: { default: "allow", rules: "bad" },
                invalid_reviewer: { default: "review", rules: [{ when: { tool: "read" }, then: "allow" }] },
            },
        });
        expect(result.setupRequired).toBe(false);
        expect(result.diagnostics.map((item) => item.field)).toEqual([
            `${root}.invalid_default.default`, `${root}.invalid_rules.rules`, `${root}.invalid_reviewer.reviewer_profile`,
        ]);
        expect(permission(result.config, "invalid_default", "bash", { command: "echo ok" })).toBe("deny");
        expect(permission(result.config, "invalid_rules", "bash", { command: "echo ok" })).toBe("deny");
        expect(permission(result.config, "invalid_reviewer", "read", { path: "/workspace/file" })).toBe("allow");
        expect(permission(result.config, "invalid_reviewer", "bash", { command: "echo ok" })).toBe("deny");
    }
});

test("@core invalid reviewer metadata keeps unrelated custom-mode rules", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        permission_modes: { careful: { default: "review", reviewer_profile: "missing", rules: [
            { when: { tool: "read" }, then: "allow" },
            { when: { tool: "write" }, then: "review" },
        ] } },
    });
    expect(result.setupRequired).toBe(false);
    expect(result.diagnostics.map((entry) => entry.field)).toEqual(["permission_modes.careful.reviewer_profile"]);
    expect(permission(result.config, "careful", "read", { path: "/workspace/file" })).toBe("allow");
    expect(permission(result.config, "careful", "write", { path: "/workspace/file", content: "x" })).toBe("deny");
});

test("@core invalid search exclusions retain safe siblings and default exclusions", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        search: { skip_folders: ["~/private", "relative-secret", "/workspace/private"] },
    });
    expect(result.setupRequired).toBe(false);
    expect(result.diagnostics.map((entry) => entry.field)).toEqual(["search.skip_folders[1]"]);
    expect(result.config.search?.skip_folders).toContain("~/private");
    expect(result.config.search?.skip_folders).toContain("/workspace/private");
    expect(result.config.search?.skip_folders).toContain(defaultSearchSkipFolders()[0]);
    expect(searchSkipFoldersInvalid(result.config)).toBe(true);
});

test("@core more than a thousand invalid optional entries do not hold startup", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        disabled_skills: [...Array.from({ length: 1_100 }, () => "bad*middle"), "good"],
    });
    expect(result.setupRequired).toBe(false);
    expect(result.config.disabled_skills).toEqual(["good"]);
    expect(result.diagnostics).toHaveLength(1_100);
    expect(result.diagnostics.at(-1)?.field).toBe("disabled_skills[1099]");
});

test("@core leftover tier keys give one removed_setting diagnostic each and the config still loads", () => {
    const result = effectiveVeraConfigValue("/home/config.json", {
        ...GOOD,
        model_assignments: {
            snappy: { models: [{ provider: "openrouter", model: "example/small" }] },
            eco: { models: [{ provider: "openrouter", model: "example/small" }] },
            never_auto: { extra: ["openrouter/example/small"] },
        },
    });
    const detail = "snappy, eco and extra were removed; this setting is ignored";
    expect(result.setupRequired).toBe(false);
    expect(result.diagnostics).toEqual([
        { field: "model_assignments.snappy", reason: "removed_setting", detail },
        { field: "model_assignments.eco", reason: "removed_setting", detail },
        { field: "model_assignments.never_auto.extra", reason: "removed_setting", detail },
    ]);
    expect(result.config.model).toBe(GOOD.model);
});
