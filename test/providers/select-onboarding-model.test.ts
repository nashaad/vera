import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOptionalVeraConfig, VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { readUserPoolFile } from "../../src/model/pool-file-store.ts";
import { listedSelection, selectOnboardingModel } from "../../src/providers/select-onboarding-model.ts";

test("a verified model becomes the kept default in real stores", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-default-"));
    const configPath = join(root, "config.json");
    const poolPath = join(root, "pool.json");
    try {
        await selectOnboardingModel({ provider: "openrouter", model: "crow-0", configPath, poolPath,
            verify: async () => ({ provider: "openrouter", model: "crow-0", status: "passed" }) });
        expect(loadOptionalVeraConfig({ path: configPath })).toMatchObject({ provider: "openrouter", model: "crow-0" });
        expect(readUserPoolFile({ path: poolPath }).models["openrouter/crow-0"]?.added).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("@core verified setup replaces damaged bytes only after verification and keeps a backup", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-setup-"));
    const configPath = join(root, "config.json");
    const poolPath = join(root, "pool.json");
    const original = Buffer.from([0x7b, 0x20, 0xff, 0x0a]);
    const selection = {
        provider: "stub", model: "crow-0", configPath, poolPath,
        declaration: { protocol: "openai-chat" as const, base_url: "http://127.0.0.1:1234/v1", credential: "none" as const },
    };
    try {
        writeFileSync(configPath, original);
        await expect(selectOnboardingModel({ ...selection, verify: async () => ({
            provider: "stub", model: "crow-0", status: "failed", reason: "refused",
        }) })).rejects.toThrow("refused");
        expect(readFileSync(configPath)).toEqual(original);
        expect(readdirSync(root).sort()).toEqual(["config.json"]);
        await selectOnboardingModel({ ...selection, verify: async () => ({
            provider: "stub", model: "crow-0", status: "passed",
        }) });
        const backups = readdirSync(root).filter((name) => name.startsWith("config.json.") && name.endsWith(".bak"));
        expect(backups).toHaveLength(1);
        expect(readFileSync(join(root, backups[0]!))).toEqual(original);
        expect(statSync(join(root, backups[0]!)).mode & 0o777).toBe(0o600);
        expect(loadOptionalVeraConfig({ path: configPath })).toMatchObject({
            schema_version: VERA_CONFIG_SCHEMA_VERSION, provider: "stub", model: "crow-0",
            providers: { stub: selection.declaration },
        });
        expect(readUserPoolFile({ path: poolPath }).models["stub/crow-0"]?.added).toBe(true);
        expect(readdirSync(root).some((name) => name.endsWith(".tmp"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("@core setup does not replace a config repaired while verification runs", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-setup-race-"));
    const configPath = join(root, "config.json");
    const poolPath = join(root, "pool.json");
    const repaired = `${JSON.stringify({ schema_version: VERA_CONFIG_SCHEMA_VERSION, model: "other" })}\n`;
    try {
        writeFileSync(configPath, "{ invalid");
        await expect(selectOnboardingModel({ provider: "openrouter", model: "crow-0", configPath, poolPath,
            verify: async () => {
                writeFileSync(configPath, repaired);
                return { provider: "openrouter", model: "crow-0", status: "passed" };
            },
        })).rejects.toThrow("changed during setup");
        expect(readFileSync(configPath, "utf8")).toBe(repaired);
        expect(readUserPoolFile({ path: poolPath }).models).toEqual({});
        expect(readdirSync(root)).toEqual(["config.json"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("@core setup refuses a symbolic-link config without changing its target", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-setup-link-"));
    const configPath = join(root, "config.json");
    const target = join(root, "original");
    try {
        writeFileSync(target, "{ invalid");
        symlinkSync(target, configPath);
        await expect(selectOnboardingModel({ provider: "openrouter", model: "crow-0", configPath,
            poolPath: join(root, "pool.json"),
            verify: async () => ({ provider: "openrouter", model: "crow-0", status: "passed" }),
        })).rejects.toThrow();
        expect(readFileSync(target, "utf8")).toBe("{ invalid");
        expect(readFileSync(configPath, "utf8")).toBe("{ invalid");
        expect(readUserPoolFile({ path: join(root, "pool.json") }).models).toEqual({});
        expect(readdirSync(root).some((name) => name.endsWith(".bak"))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("@core cancelled setup does not publish verification or membership and can retry", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-setup-cancel-"));
    const configPath = join(root, "config.json");
    const poolPath = join(root, "pool.json");
    const originalPool = '{"models":{"stub/old":{"added":true}}}\n';
    const controller = new AbortController();
    let publishCount = 0;
    const learned = { probe: { ok: true, seen: "2026-01-01T00:00:00Z" } };
    const selection = {
        provider: "stub", model: "crow-0", configPath, poolPath,
        declaration: { protocol: "openai-chat" as const, base_url: "http://127.0.0.1:1234/v1", credential: "none" as const },
        onSetupSaved: () => { publishCount += 1; },
    };
    try {
        writeFileSync(configPath, "{ invalid");
        writeFileSync(poolPath, originalPool);
        await expect(selectOnboardingModel({ ...selection, signal: controller.signal, verify: async () => {
            controller.abort();
            return { provider: "stub", model: "crow-0", status: "passed", learned };
        } })).rejects.toThrow();
        expect(readFileSync(configPath, "utf8")).toBe("{ invalid");
        expect(readFileSync(poolPath, "utf8")).toBe(originalPool);
        expect(publishCount).toBe(0);
        await selectOnboardingModel({ ...selection, verify: async () => ({ provider: "stub", model: "crow-0", status: "passed", learned }) });
        expect(publishCount).toBe(1);
        expect(readUserPoolFile({ path: poolPath }).models["stub/crow-0"]).toMatchObject({ added: true, learned });
        expect(readUserPoolFile({ path: poolPath }).models["stub/old"]?.added).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a refused model leaves the default and membership alone", async () => {
    const root = mkdtempSync(join(tmpdir(), "vera-model-refusal-"));
    const configPath = join(root, "config.json");
    const poolPath = join(root, "pool.json");
    try {
        await expect(selectOnboardingModel({ provider: "openrouter", model: "crow-0", configPath, poolPath,
            verify: async () => ({ provider: "openrouter", model: "crow-0", status: "failed", reason: "refused" }) })).rejects.toThrow("refused");
        expect(loadOptionalVeraConfig({ path: configPath })).toBeUndefined();
        expect(readUserPoolFile({ path: poolPath }).models).toEqual({});
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test("outside setup a listed model is accepted without a request and an unlisted one is refused", () => {
    const discovered = [{ provider: "openrouter", model: "crow-0" }];
    expect(listedSelection(discovered, "openrouter", "crow-0")).toEqual({ provider: "openrouter", model: "crow-0", status: "passed" });
    expect(listedSelection(discovered, "openrouter", "crow-1").status).toBe("failed");
});
