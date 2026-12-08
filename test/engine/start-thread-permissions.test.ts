import { expect, test } from "bun:test";

import {
    decideToolPermission,
    type ApprovalMode,
    type PermissionGrant,
} from "../../src/engine/permissions.ts";
import type { HookToolCall, JsonObject } from "../../src/sdk/hooks.ts";

const workspace = "/Users/nash/Projects/vera";
const homeDirectory = "/Users/nash";

function decide(
    mode: ApprovalMode,
    call: HookToolCall,
    grants: readonly PermissionGrant[] = [],
) {
    return decideToolPermission(
        mode,
        call,
        workspace,
        grants,
        { homeDirectory },
    );
}

function toolCall(name: string, input: JsonObject): HookToolCall {
    return { id: "call_1", name, input };
}

function startThread(folder?: string): HookToolCall {
    return toolCall("start_thread", {
        title: "Chart the route",
        brief: "Find the shiny buttons.",
        ...(folder === undefined ? {} : { folder }),
    });
}

test("@core start_thread without a folder needs no approval, while an unlisted folder does", () => {
    const listed = "/Users/nash/Projects/crow";
    const grants: PermissionGrant[] = [{
        id: "grant-start-thread",
        kind: "action",
        when: { tool: "start_thread", verb: "write", path: listed },
        scope: "session",
        lifetime: "session",
    }];
    for (const [mode, unlisted] of [["ask", "ask"], ["auto", "review"]] as const) {
        expect(decide(mode, startThread()).behavior).toBe("allow");
        expect(decide(mode, startThread(listed), grants).behavior).toBe("allow");
        expect(decide(mode, startThread("/Users/nash/Projects/elsewhere"), grants).behavior)
            .toBe(unlisted);
    }
});
