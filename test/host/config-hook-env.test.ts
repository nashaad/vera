import { expect, test } from "bun:test";

import { createCommandHook } from "../../src/extensions/command-hook.ts";
import type { PreTurnHook } from "../../src/sdk/hooks.ts";
import type { VeraConfig } from "../../src/config.ts";
import type { ExtensionRegistry } from "../../src/extensions/registry.ts";
import { createSessionHooks } from "../../src/host/session-host/hooks.ts";
import type { SessionImportNotes } from "../../src/host/session-import-note.ts";
import type { StartupFindings } from "../../src/host/startup-findings.ts";

const payload = {
    type: "pre_turn" as const,
    workspace: "/nest",
    prompt: "Find the treasure",
    model: "test",
    tools: [],
    arrivedDuringTurn: false,
    spawned: false,
};

function hooksFor(hooks: NonNullable<VeraConfig["hooks"]>) {
    const extensions = {
        preToolUseHooks: () => [], postToolUseHooks: () => [],
        sessionStartHooks: () => [], preTurnHooks: () => [],
        turnEndingHooks: () => [],
    } as unknown as ExtensionRegistry;
    const config = { hooks } as VeraConfig;
    return createSessionHooks({
        currentConfig: () => config,
        extensions,
        hostLog: () => {},
        home: "/nest",
        startupFindings: {} as StartupFindings,
        sessionImportNotes: {} as SessionImportNotes,
    }).createToolHooks!();
}

test("home hook env references resolve at invocation with literal arguments intact", async () => {
    const name = "VERA_TEST_HOOK_ENV_REFERENCE";
    const previous = process.env[name];
    const script = 'const a = process.argv.slice(1); console.log(JSON.stringify({power:a[0] === "second" && a[1] === "prefix{env:VERA_TEST_HOOK_ENV_REFERENCE}" && a[2] === "{env:BAD-NAME}" ? "observe" : "block", reason:"arguments differ"}));';
    try {
        process.env[name] = "first";
        const hooks = hooksFor([{ phase: "pre_turn", argv: [process.execPath, "-e", script, `{env:${name}}`, `prefix{env:${name}}`, "{env:BAD-NAME}"] }]);
        process.env[name] = "second";
        expect((await hooks.runPreTurn(payload, { timeoutMs: 5000 })).result).toEqual({ power: "observe" });
    } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
    }
});

test("command hook leaves argv zero and extension arguments untouched", async () => {
    const executable = "{env:VERA_TEST_HOOK_EXECUTABLE}";
    const hook = createCommandHook({ phase: "pre_turn", argv: [executable, "{env:VERA_TEST_HOOK_ARGUMENT}"] }) as PreTurnHook;
    await expect(hook(payload)).rejects.toThrow(executable);
});

test("home hook resolved arguments keep byte and NUL bounds without exposing values", async () => {
    const name = "VERA_TEST_HOOK_BOUNDED_REFERENCE";
    const previous = process.env[name];
    try {
        for (const value of ["secret-".repeat(2048), "secret-\0-value"]) {
            process.env[name] = value;
            const hooks = hooksFor([{ phase: "pre_turn", argv: ["/bin/true", `{env:${name}}`] }]);
            try {
                await hooks.runPreTurn(payload, { timeoutMs: 5000 });
                throw new Error("expected invalid argument to fail");
            } catch (error) {
                expect(String(error)).toContain("Command hook argv");
                expect(String(error)).not.toContain("secret-");
            }
        }
    } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
    }
});

test("home hook stderr masks overlapping secrets and truncated output", async () => {
    const shortName = "VERA_TEST_HOOK_SHORT_CARGO";
    const longName = "VERA_TEST_HOOK_LONG_CARGO";
    const previousShort = process.env[shortName];
    const previousLong = process.env[longName];
    try {
        process.env[shortName] = "crow";
        process.env[longName] = "crow-treasure";
        const scripts = [
            'process.stderr.write(process.argv[2]); process.exitCode = 2;',
            'process.stderr.write("x".repeat(65535) + process.argv[2]); process.exitCode = 2;',
        ];
        for (const [index, script] of scripts.entries()) {
            const hooks = hooksFor([{
                phase: "pre_turn",
                protocol: "claude",
                argv: [process.execPath, "-e", script, `{env:${shortName}}`, `{env:${longName}}`],
            }]);
            const result = (await hooks.runPreTurn(payload, { timeoutMs: 5000 })).result;
            expect(result).toEqual({ power: "block", reason: index === 0 ? "[redacted]" : "[stderr withheld]" });
        }
    } finally {
        if (previousShort === undefined) delete process.env[shortName];
        else process.env[shortName] = previousShort;
        if (previousLong === undefined) delete process.env[longName];
        else process.env[longName] = previousLong;
    }
});

test("home hook missing and empty env values fail at the correct hook and argument", async () => {
    const name = "VERA_TEST_HOOK_MISSING_REFERENCE";
    const previous = process.env[name];
    try {
        for (const value of [undefined, ""]) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
            const hooks = hooksFor([
                { phase: "session_end", argv: ["/bin/true"] },
                { phase: "pre_turn", argv: ["/bin/true", "literal", `{env:${name}}`] },
            ]);
            await expect(hooks.runPreTurn(payload, { timeoutMs: 5000 })).rejects.toThrow(/hooks\[1\]\.argv\[2\].*VERA_TEST_HOOK_MISSING_REFERENCE|VERA_TEST_HOOK_MISSING_REFERENCE.*hooks\[1\]\.argv\[2\]/);
        }
    } finally {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
    }
});
