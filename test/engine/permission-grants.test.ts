import { beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PermissionPreferenceStore } from "../../src/engine/permission-preferences.ts";
import {
    decideToolPermission,
    permissionGrantProposals,
    type PermissionGrant,
    type PermissionMode,
} from "../../src/engine/permissions.ts";
import type { HookToolCall, JsonObject } from "../../src/sdk/hooks.ts";
import { initBashParser } from "../../src/tools/bash-parser.ts";
import type { RegisteredTool } from "../../src/tools/types.ts";

const workspace = "/Users/nash/Projects/vera";
const homeDirectory = "/Users/nash";

// The fetch that asks here is one the routine rules would allow, so the mode
// allows reads and asks for every other action.
const fetchy: Readonly<Record<string, PermissionMode>> = {
    fetchy: {
        name: "fetchy",
        defaultOutcome: "ask" as const,
        rules: [{ name: "read", when: { verb: "read" }, then: "allow" as const }],
    },
};

beforeAll(async () => {
    await initBashParser();
});

test("a web fetch grant names the host", () => {
    const decisions = decide("fetchy", fetch("https://example.com/docs"), fetchy);
    expect(decisions.behavior).toBe("ask");
    expect(permissionGrantProposals(decisions).map((proposal) => proposal.when))
        .toEqual([{ operation: "web.fetch", host: "example.com" }]);
});

test("a web fetch grant allows its host and still asks another", () => {
    const grants = sessionGrants(decide(
        "fetchy",
        fetch("https://example.com/docs"),
        fetchy,
    ));
    expect(decide("fetchy", fetch("https://example.com/other"), fetchy, grants)
        .behavior).toBe("allow");
    expect(decide("fetchy", fetch("https://elsewhere.test/other"), fetchy, grants)
        .behavior).toBe("ask");
});

test("a saved preference that names a host allows only that host", () => {
    const preferences = [{
        id: "pref-host",
        when: { operation: "web.fetch", host: "example.com" },
        createdAt: "2026-11-16T12:00:00.000Z",
    }];
    const result = (url: string) => decideToolPermission(
        "fetchy",
        fetch(url),
        workspace,
        [],
        { homeDirectory, permissionModes: fetchy, permissionPreferences: preferences },
    ).behavior;
    expect(result("https://example.com/docs")).toBe("allow");
    expect(result("https://elsewhere.test/docs")).toBe("ask");
});

test("an older operation-only preference still matches every host", () => {
    const preferences = [{
        id: "pref-operation",
        when: { operation: "web.fetch" },
        createdAt: "2026-11-16T12:00:00.000Z",
    }];
    for (const url of ["https://example.com/docs", "https://elsewhere.test/docs"]) {
        expect(decideToolPermission(
            "fetchy",
            fetch(url),
            workspace,
            [],
            { homeDirectory, permissionModes: fetchy, permissionPreferences: preferences },
        ).behavior).toBe("allow");
    }
});

test("a web download grant names the host, and only when the action has one", () => {
    const named = decide(
        "ask",
        toolCall("web_download", { url: "https://example.com/map.png" }),
    );
    expect(permissionGrantProposals(named).map((proposal) => proposal.when))
        .toEqual([{ operation: "web.download", host: "example.com" }]);
    const unknown = decide(
        "ask",
        toolCall("web_download", { url: "not a url" }),
    );
    expect(permissionGrantProposals(unknown).map((proposal) => proposal.when))
        .toEqual([{ operation: "web.download" }]);
});

test("@core data writes are routine only in auto, behind user rules", () => {
    const registered = operationTool("ledger_create", "data.write");
    const call = toolCall(registered.definition.name, {});
    const options = { homeDirectory, extensionTools: [registered] };
    expect(decideToolPermission("auto", call, workspace, [], options)).toMatchObject({
        behavior: "allow",
        actions: [{ outcome: "allow", rule: "routine.data_write" }],
    });
    const unclassified = operationTool("ledger_create");
    const beforeAsk = decideToolPermission("ask", call, workspace, [], {
        homeDirectory,
        extensionTools: [unclassified],
    });
    const afterAsk = decideToolPermission("ask", call, workspace, [], options);
    expect(afterAsk).toMatchObject({
        behavior: "ask",
        actions: [{ outcome: "ask", rule: "ask.default" }],
    });
    expect(afterAsk.reason).toBe(beforeAsk.reason);
    const before = decideToolPermission("readonly", call, workspace, [], {
        homeDirectory,
        extensionTools: [unclassified],
    });
    const after = decideToolPermission("readonly", call, workspace, [], options);
    expect(after.behavior).toBe(before.behavior);
    expect(after.reason).toBe(before.reason);
    expect(after).toMatchObject({
        behavior: "deny",
        source: "mode",
        actions: [{ outcome: "deny", rule: "readonly.default" }],
    });
    for (const then of ["deny", "ask"] as const) {
        const userRule = { name: `user-${then}`, when: { operation: "data.write" }, then };
        expect(decideToolPermission("auto", call, workspace, [], {
            ...options,
            permissionRules: [userRule],
        })).toMatchObject({ behavior: then, actions: [{ rule: userRule.name }] });
    }
    const custom = { name: "custom", rules: [], defaultOutcome: "ask" as const };
    expect(decideToolPermission("custom", call, workspace, [], {
        ...options,
        permissionModes: { custom },
    }).behavior).toBe("ask");
});

test("@core data write grants and saved preferences remain tool-scoped", async () => {
    const tools = [operationTool("ledger_create", "data.write"), operationTool("ledger_publish", "data.write")];
    const options = { homeDirectory, extensionTools: tools };
    const first = toolCall("ledger_create", {});
    const second = toolCall("ledger_publish", {});
    const decision = decideToolPermission("ask", first, workspace, [], options);
    const proposals = permissionGrantProposals(decision);
    expect(proposals.map((proposal) => proposal.when))
        .toEqual([{ operation: "data.write", tool: "ledger_create" }]);
    const grants = proposals.map((proposal) => ({ ...proposal, id: "grant" }));
    expect(decideToolPermission("ask", first, workspace, grants, options).behavior).toBe("allow");
    expect(decideToolPermission("ask", second, workspace, grants, options).behavior).toBe("ask");
    expect(decideToolPermission("readonly", first, workspace, grants, options).behavior).toBe("deny");

    const directory = await mkdtemp(join(tmpdir(), "vera-data-write-preferences-"));
    try {
        const path = join(directory, "preferences.json");
        const store = await PermissionPreferenceStore.open(path);
        await store.add(proposals[0]!.when);
        const reloaded = await PermissionPreferenceStore.open(path);
        expect(reloaded.list().map((entry) => entry.when)).toEqual([proposals[0]!.when]);
        const saved = { ...options, permissionPreferences: reloaded.list() };
        expect(decideToolPermission("ask", first, workspace, [], saved).behavior).toBe("allow");
        expect(decideToolPermission("ask", second, workspace, [], saved).behavior).toBe("ask");
        expect(decideToolPermission("readonly", first, workspace, [], saved).behavior).toBe("deny");
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("@core other operations retain operation-scoped grant proposals", () => {
    const registered = operationTool("crow_shout", "crow.shout");
    const decision = decideToolPermission("ask", toolCall("crow_shout", {}), workspace, [], {
        homeDirectory,
        extensionTools: [registered],
    });
    expect(permissionGrantProposals(decision).map((proposal) => proposal.when))
        .toEqual([{ operation: "crow.shout" }]);
});

function operationTool(name: string, operation?: string): RegisteredTool {
    return {
        definition: { name, description: "", inputSchema: { type: "object" } },
        ...(operation === undefined ? {} : { permissionOperation: operation }),
        async execute() { return { kind: "output", output: "", isError: false }; },
    };
}

function decide(
    mode: string,
    call: HookToolCall,
    permissionModes: Readonly<Record<string, PermissionMode>> = {},
    grants: readonly PermissionGrant[] = [],
) {
    return decideToolPermission(
        mode,
        call,
        workspace,
        grants,
        {
            homeDirectory,
            ...(Object.keys(permissionModes).length === 0
                ? {}
                : { permissionModes }),
        },
    );
}

function sessionGrants(
    decisions: ReturnType<typeof decide>,
): readonly PermissionGrant[] {
    return permissionGrantProposals(decisions).map((proposal, index) => ({
        ...proposal,
        id: `grant-1:${index}`,
    }));
}

function fetch(url: string): HookToolCall {
    return toolCall("web_fetch", { url });
}

function toolCall(name: string, input: JsonObject): HookToolCall {
    return { id: "call_1", name, input };
}
