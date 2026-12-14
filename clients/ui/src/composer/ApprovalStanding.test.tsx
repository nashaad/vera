import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parsePermissions } from "../session/permissions.ts";
import { ApprovalStanding } from "./ApprovalStanding.tsx";

test("the approval list marks broad unknown bash entries as inert", () => {
    const state = parsePermissions({
        mode: "ask",
        pending: false,
        inspection: {
            activeGrants: [
                { id: "old", when: { tool: "bash", verb: "unknown" } },
                { id: "root-false", when: { tool: "bash", verb: "unknown", writeRoot: false } },
                { id: "worktree-false", when: { tool: "bash", verb: "unknown", otherWorktree: false } },
                { id: "verb", when: { verb: "unknown" } },
                { id: "tool", when: { tool: "bash" } },
            ],
            activePreferences: [
                { id: "host", when: { tool: "bash", verb: "unknown", host: "example.org" } },
                { id: "root", when: { tool: "bash", verb: "unknown", writeRoot: true } },
            ],
        },
    });
    expect(state?.grants.every((entry) => entry.note?.includes("no longer allows anything"))).toBe(true);
    expect(state?.preferences.every((entry) => entry.note === undefined)).toBe(true);
    const html = renderToStaticMarkup(<ApprovalStanding heading="This chat" entries={state!.grants} onRemove={() => {}} />);
    expect(html).toContain("no longer allows anything");
    expect(html).toContain("ask each time");
    expect(html).toContain("Remove unknown bash");
});
