import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { HostLogEntry } from "../../src/host/host-log.ts";
import { reconcileSavedState, type SavedStateRule } from "../../src/migration/reconcile.ts";
import { readUserPoolFile } from "../../src/model/pool-file-store.ts";

const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

interface Fixture {
    readonly home: string;
    readonly configPath: string;
    readonly poolPath: string;
    readonly logs: HostLogEntry[];
}

function fixture(config: Record<string, unknown> = {
    schema_version: 1,
    provider: "openrouter",
    model: "faux/test",
    approval_mode: "auto",
}): Fixture {
    const home = mkdtempSync(join(tmpdir(), "vera-reconcile-"));
    directories.push(home);
    const configPath = join(home, "config.json");
    const poolPath = join(home, "pool.json");
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    return {
        home,
        configPath,
        poolPath,
        logs: [],
    };
}

function reconcile(scope: Fixture, rules?: readonly SavedStateRule[]): void {
    reconcileSavedState({
        home: scope.home,
        configPath: scope.configPath,
        poolPath: scope.poolPath,
        log: (entry) => scope.logs.push(entry),
    }, rules);
}

test("the pass moves legacy pooled models and logs the pool move", () => {
    const scope = fixture({
        schema_version: 1,
        provider: "openrouter",
        model: "faux/test",
        approval_mode: "auto",
        pool: [{ provider: "cerebras", model: "kept" }],
    });

    reconcile(scope);

    expect(scope.logs).toContainEqual({
        type: "pool_migrated",
        message: `Moved 1 pooled model from ${scope.configPath}`
            + ` to ${scope.poolPath}. The old entries were left in place.`,
    });
    expect(Object.keys(readUserPoolFile({ path: scope.poolPath }).models))
        .toEqual(["cerebras/kept"]);
});

test("the pass is idempotent and leaves a saved model choice alone", () => {
    const scope = fixture({
        schema_version: 1,
        provider: "deepseek",
        model: "deepseek-chat",
        approval_mode: "auto",
        reasoning_effort: "low",
    });
    const before = readFileSync(scope.configPath, "utf8");

    reconcile(scope);
    reconcile(scope);

    expect(scope.logs).toEqual([]);
    expect(readFileSync(scope.configPath, "utf8")).toBe(before);
});

test("a rule that throws is logged and stops the pass", () => {
    const scope = fixture();
    const order: string[] = [];
    const rules: readonly SavedStateRule[] = [
        {
            id: "broken",
            apply: () => {
                order.push("broken");
                throw new Error("disk unavailable");
            },
        },
        {
            id: "after",
            apply: () => {
                order.push("after");
                return { type: "pool_migrated", message: "done" };
            },
        },
    ];

    expect(() => reconcile(scope, rules)).toThrow("disk unavailable");

    expect(order).toEqual(["broken"]);
    expect(scope.logs).toEqual([
        {
            type: "saved_state_reconcile_failed",
            rule: "broken",
            message: "disk unavailable",
        },
    ]);
});
