import { expect, test } from "bun:test";
import { standingPermissionNote } from "../../clients/shared/standing-permission-note.ts";
import { isBroadUnknownBashPredicate } from "../../src/engine/permission-grants.ts";
import type { PermissionPredicate } from "../../src/engine/permissions.ts";

test("the client note agrees with the engine for broad and narrowed predicates", () => {
    const predicates: readonly PermissionPredicate[] = [
        { tool: "bash", verb: "unknown" },
        { tool: "bash", verb: "unknown", writeRoot: false },
        { tool: "bash", verb: "unknown", otherWorktree: false },
        { verb: "unknown" },
        { tool: "bash" },
        { tool: "bash", executable: "python3" },
        { tool: "bash", path: "/tmp/script" },
        { tool: "bash", host: "example.org" },
        { tool: "bash", writeRoot: true },
        { tool: "bash", otherWorktree: true },
        { tool: "bash", scope: "workspace" },
        { tool: "read", verb: "unknown" },
    ];
    for (const predicate of predicates) {
        expect(standingPermissionNote({ ...predicate }) !== undefined)
            .toBe(isBroadUnknownBashPredicate(predicate));
    }
});
