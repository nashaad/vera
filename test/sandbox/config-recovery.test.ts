import { expect, test } from "bun:test";
import { sandboxConfigOf, VERA_CONFIG_SCHEMA_VERSION } from "../../src/config.ts";
import { effectiveVeraConfigValue } from "../../src/config/effective.ts";
import { SandboxManager } from "../../src/sandbox/manager.ts";

test("@core malformed sandbox settings refuse managed commands even in full access", async () => {
    const effective = effectiveVeraConfigValue("/home/config.json", {
        schema_version: VERA_CONFIG_SCHEMA_VERSION,
        model: "example/model",
        sandbox: { enabled: true, network: "invalid" },
    });
    const manager = new SandboxManager({
        config: () => sandboxConfigOf(effective.config),
        permissionRules: () => effective.config.permission_rules ?? [],
        log: () => {},
    });
    const result = await manager.prepare({
        command: "echo test",
        cwd: "/workspace",
        workspace: "/workspace",
        env: {},
        sessionId: "session",
        toolCallId: "extension-command",
        approvalMode: "full_access",
    });
    expect(result.refusal).toContain("sandbox setting");
    expect(result.unwrapped).toBeUndefined();
});
