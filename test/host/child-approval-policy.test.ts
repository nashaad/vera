import { expect, test } from "bun:test";
import type { ToolApprovalUiRequestUpdate } from "../../src/engine/protocol.ts";
import { parentMayAllowChildApproval, type RegisteredAgentEntry } from "../../src/host/agent-registry/support.ts";

test("@core parent child approval allows require a gate and unrestricted choices", () => {
    const parent = {} as RegisteredAgentEntry;
    const request = {} as ToolApprovalUiRequestUpdate["request"];
    expect(parentMayAllowChildApproval(parent, request)).toBe(false);
    parent.allowChildApprovals = true;
    expect(parentMayAllowChildApproval(parent, request)).toBe(true);
    expect(parentMayAllowChildApproval(parent, { ...request, restrictedChoices: true })).toBe(false);
    expect(parentMayAllowChildApproval(parent, { ...request, review: { decision: "deny" } } as typeof request)).toBe(false);
    parent.allowChildApprovals = false;
    expect(parentMayAllowChildApproval(parent, request)).toBe(false);
});
