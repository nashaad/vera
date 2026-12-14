import { expect, test } from "bun:test";
import { EngineEventBus } from "../../src/engine/events.ts";
import { InboundCommandRouter } from "../../src/engine/inbound-command-router.ts";
import { createInProcessChannel } from "../../src/engine/message-channel.ts";
import { createProtocolEncoder } from "../../src/engine/protocol.ts";
import { applyPermissionGrant, permissionGrantProposals, permissionPredicateMatches } from "../../src/engine/permission-grants.ts";
import { addPermissionPreference, applyPermissionPreference, PermissionPreferenceStore } from "../../src/engine/permission-preferences.ts";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { PermissionAction, PermissionActionDecision, ToolPermissionDecision } from "../../src/engine/permissions.ts";
import { permissionRuleMatches } from "../../src/engine/permission-rules.ts";
import { reviewedGrantProposals } from "../../src/engine/permissions.ts";
import { SessionStore } from "../../src/store/session-store.ts";

const unknown: PermissionActionDecision = { action: { tool: "bash", verb: "unknown" }, outcome: "ask", rule: "ask" };
const broad = { tool: "bash", verb: "unknown" as const };
const broadPredicates = [
    broad,
    { ...broad, writeRoot: false },
    { ...broad, otherWorktree: false },
    { verb: "unknown" as const },
    { tool: "bash" },
];

test("broad grants do not lift ask or review, or change deny", () => {
    for (const outcome of ["ask", "review", "deny"] as const) {
        const decision = { ...unknown, outcome };
        for (const when of broadPredicates) {
            expect(applyPermissionGrant(decision, [{ id: "g", kind: "action", when, scope: "session", lifetime: "session" }])).toEqual(decision);
            expect(applyPermissionPreference(decision, [{ id: "p", when, createdAt: "now" }])).toEqual(decision);
        }
    }
});

test("a tool-less unknown in-memory grant allows no unknown action", () => {
    const when = { verb: "unknown" as const };
    for (const tool of ["bash", "web_fetch", "read", "custom_tool"]) {
        for (const outcome of ["ask", "review", "deny"] as const) {
            const decision = { action: { tool, verb: "unknown" as const }, outcome, rule: "test" };
            expect(applyPermissionGrant(decision, [{ id: "g", kind: "action", when, scope: "session", lifetime: "session" }])).toEqual(decision);
            expect(applyPermissionPreference(decision, [{ id: "p", when, createdAt: "now" }])).toEqual(decision);
        }
    }
});

test("identified and non-bash unknown predicates still match", () => {
    for (const action of [
        { tool: "bash", verb: "unknown" as const, executable: "python3" },
        { tool: "shell_redirect", verb: "unknown" as const },
    ]) {
        const decision = { ...unknown, action };
        const when = action.tool === "bash" ? { ...broad, executable: "python3" } : { tool: "shell_redirect", verb: "unknown" as const };
        expect(applyPermissionGrant(decision, [{ id: "g", kind: "action", when, scope: "session", lifetime: "session" }]).outcome).toBe("allow");
    }
});

test("false qualifiers on unidentified bash suppress all proposals for mixed calls", () => {
    const identified = { ...unknown, action: { ...unknown.action, executable: "python3" } };
    for (const extra of [{ writeRoot: false }, { otherWorktree: false }, { writeRoot: false, otherWorktree: false }]) {
        const unidentified = { ...unknown, action: { ...unknown.action, ...extra } as unknown as PermissionAction };
        for (const behavior of ["ask", "review"] as const) {
            const decision: ToolPermissionDecision = behavior === "ask"
                ? { behavior, reason: "test", actions: [identified, unidentified] }
                : { behavior, reason: "test", reviewerProfile: "test", actions: [identified, unidentified] };
            expect(permissionGrantProposals(decision)).toEqual([]);
            expect(reviewedGrantProposals(decision)).toEqual([]);
        }
    }
});

test("configured ask and deny rules still match broad unknown bash actions", () => {
    for (const then of ["ask", "deny"] as const) {
        expect(permissionRuleMatches({ name: then, when: broad, then }, unknown.action)).toBe(true);
    }
});

test("scoped unknown bash predicates continue matching grants and preferences", () => {
    for (const when of [
        { ...broad, executable: "python3" },
        { ...broad, operation: "shell.run" },
        { ...broad, path: "/workspace/script.py" },
        { ...broad, pathGlob: "*.py" },
        { ...broad, host: "example.com" },
        { ...broad, scope: "workspace" as const },
        { ...broad, writeRoot: true },
    ]) {
        const action = { ...unknown.action, executable: "python3", operation: "shell.run", path: "/workspace/script.py", host: "example.com", scope: "workspace" as const, writeRoot: true as const };
        const decision = { ...unknown, action };
        expect(permissionPredicateMatches(when, action)).toBe(true);
        expect(applyPermissionGrant(decision, [{ id: "g", kind: "action", when, scope: "session", lifetime: "session" }]).outcome).toBe("allow");
        expect(applyPermissionPreference(decision, [{ id: "p", when, createdAt: "now" }]).outcome).toBe("allow");
    }
});

test("@core unsafe home preferences are rejected at the real store", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-permission-test-"));
    try {
        const path = join(dir, "preferences.json");
        const store = await PermissionPreferenceStore.open(path);
        for (const when of broadPredicates) {
            await expect(addPermissionPreference(when, path)).rejects.toThrow();
            await expect(store.add(when)).rejects.toThrow();
        }
        expect((await PermissionPreferenceStore.open(path)).list()).toEqual([]);
        await store.add({ ...broad, host: "example.com" });
        expect((await PermissionPreferenceStore.open(path)).list()).toHaveLength(1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("existing broad preferences and session grants remain listed and removable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-existing-grant-"));
    try {
        const preferencesPath = join(dir, "preferences.json");
        await writeFile(preferencesPath, JSON.stringify(broadPredicates.map((when, index) => ({ id: `old-${index}`, when, createdAt: "now" }))));
        const preferences = await PermissionPreferenceStore.open(preferencesPath);
        expect(preferences.list()).toHaveLength(broadPredicates.length - 1);
        for (const index of broadPredicates.keys()) {
            expect(await preferences.remove(`old-${index}`)).toBe(index !== 3);
        }
        expect((await PermissionPreferenceStore.open(preferencesPath)).list()).toEqual([]);

        const path = join(dir, "session.jsonl");
        await SessionStore.create(path, { sessionId: "s", cwd: dir });
        await appendFile(path, `${JSON.stringify({ type: "permission_grants", id: "entry", timestamp: new Date().toISOString(), grants: broadPredicates.map((when, index) => ({ id: `old-${index}`, kind: "action", when, scope: "session", lifetime: "session" })) })}\n`);
        const store = await SessionStore.open(path);
        expect(store.permissionGrants()).toHaveLength(broadPredicates.length - 1);
        for (const index of broadPredicates.keys()) {
            expect(await store.revokePermissionGrant(`old-${index}`)).toBe(index !== 3);
        }
        expect((await SessionStore.open(path)).permissionGrants()).toEqual([]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("@core forged session grants cannot be appended to a real store", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-grant-test-"));
    try {
        const store = await SessionStore.create(join(dir, "session.jsonl"), { sessionId: "s", cwd: dir });
        const proposal = { kind: "action" as const, when: broad, scope: "session" as const, lifetime: "session" as const };
        for (const when of broadPredicates) await expect(store.appendPermissionGrants([{ ...proposal, when }])).rejects.toThrow();
        await store.appendPermissionGrants([{ ...proposal, when: { ...broad, host: "example.com" } }]);
        expect(reviewedGrantProposals({ behavior: "review", reason: "review", reviewerProfile: "test", actions: [unknown] })).toEqual([]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("@core forged client add and approval proposals are rejected", async () => {
    const channel = createInProcessChannel();
    const events = new EngineEventBus();
    events.subscribe(createProtocolEncoder(channel.engine));
    let saves = 0;
    const router = new InboundCommandRouter(channel.engine, events, {
        addPermissionGrants: async () => { saves++; },
        addPermissionPreference: async () => { saves++; return undefined; },
    });
    for (const when of broadPredicates) {
        channel.client.send({ type: "add_permission_preference", requestId: "add", when });
        expect(await channel.client.receive()).toMatchObject({ type: "permissions_rejected", requestId: "add", reason: "invalid" });
    }
    for (const when of broadPredicates) {
        const approval = router.requestToolApproval({ id: "call", name: "bash", input: {} }, "ask", {
            timeoutMs: 1000,
            permissionGrants: [{ kind: "action", when, scope: "session", lifetime: "session" }],
        });
        let request = await channel.client.receive();
        while (request.type !== "ui_request") request = await channel.client.receive();
        if (request.request.type !== "tool_approval") throw new Error("Expected approval request");
        expect(request.request.permissionGrants).toBeUndefined();
        channel.client.send({ type: "ui_response", requestId: request.requestId, response: { type: "tool_approval", decision: "allow_always" } });
        channel.client.send({ type: "ui_response", requestId: request.requestId, response: { type: "tool_approval", decision: "allow_similar" } });
        channel.client.send({ type: "ui_response", requestId: request.requestId, response: { type: "tool_approval", decision: "allow_once" } });
        expect(await approval).toEqual({ behavior: "allow" });
    }
    expect(saves).toBe(0);
    await router.stopReceivingCommands();
});

test("@core host and scope narrow proposals", () => {
    for (const extra of [{ host: "example.com" }, { scope: "workspace" as const }, { writeRoot: true as const }]) {
        const decision = { ...unknown, action: { ...unknown.action, ...extra } };
        expect(permissionGrantProposals({ behavior: "ask", reason: "ask", actions: [decision] })[0]?.when).toEqual({ ...broad, ...extra });
    }
});

for (const response of ["allow_similar", "allow_always"] as const) {
    for (const emptyArray of [false, true]) {
    test(`forged ${response} is ignored with ${emptyArray ? "empty" : "absent"} proposals`, async () => {
        const channel = createInProcessChannel();
        const events = new EngineEventBus();
        events.subscribe(createProtocolEncoder(channel.engine));
        let saves = 0;
        const router = new InboundCommandRouter(channel.engine, events, {
            addPermissionGrants: async () => { saves++; },
            addPermissionPreference: async () => { saves++; return undefined; },
        });
        const proposals = permissionGrantProposals({ behavior: "ask", reason: "ask", actions: [
            { ...unknown, action: { tool: "bash", verb: "unknown", executable: "python3" } }, unknown,
        ] });
        const approval = router.requestToolApproval({ id: "call", name: "bash", input: { command: "python3 script.py" } }, "ask", {
            timeoutMs: 1000,
            ...(emptyArray ? { permissionGrants: proposals } : {}),
        });
        const request = await channel.client.receive();
        if (request.type !== "ui_request" || request.request.type !== "tool_approval") throw new Error("Expected approval request");
        expect(request.request.permissionGrants).toEqual(emptyArray ? [] : undefined);
        channel.client.send({ type: "ui_response", requestId: request.requestId, response: { type: "tool_approval", decision: response } });
        await Bun.sleep(10);
        expect(saves).toBe(0);
        channel.client.send({ type: "ui_response", requestId: request.requestId, response: { type: "tool_approval", decision: "deny" } });
        expect((await approval).behavior).toBe("deny");
    });
    }
}
