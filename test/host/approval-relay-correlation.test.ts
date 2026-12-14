import { describe, expect, test } from "bun:test";
import type { AgentRegistry } from "../../src/host/agent-registry.ts";
import { childApprovalRelay, registerChildApprovalRelay, type ChildApprovalRelay } from "../../src/host/agent-registry/approval-relay.ts";

const registry = (): AgentRegistry => ({} as AgentRegistry);
const relay = (parentRequestId: string): ChildApprovalRelay => ({
    parentRequestId,
    router: {} as ChildApprovalRelay["router"],
    request: {} as ChildApprovalRelay["request"],
});

describe("child approval relay correlation", () => {
    test("scopes requests by registry, parent and child and removes them on completion", () => {
        const reg = registry();
        const other = registry();
        const value = relay("parent-ui");
        const remove = registerChildApprovalRelay(reg, "parent", "child", "request", value);
        expect(childApprovalRelay(reg, "parent", "child", "request")).toBe(value);
        expect(childApprovalRelay(other, "parent", "child", "request")).toBeUndefined();
        expect(childApprovalRelay(reg, "other", "child", "request")).toBeUndefined();
        expect(childApprovalRelay(reg, "parent", "other", "request")).toBeUndefined();
        remove();
        expect(childApprovalRelay(reg, "parent", "child", "request")).toBeUndefined();
    });

    test("an older cleanup cannot remove a replacement", () => {
        const reg = registry();
        const old = registerChildApprovalRelay(reg, "parent", "child", "request", relay("old"));
        const replacement = relay("new");
        const remove = registerChildApprovalRelay(reg, "parent", "child", "request", replacement);
        old();
        expect(childApprovalRelay(reg, "parent", "child", "request")).toBe(replacement);
        remove();
        expect(childApprovalRelay(reg, "parent", "child", "request")).toBeUndefined();
    });
});
