import { describe, expect, test } from "bun:test";

import {
    approvalAnswers,
    type ApprovalAnswersInput,
} from "../../clients/shared/approval-answers.ts";

function ask(overrides: Partial<ApprovalAnswersInput> = {}): ApprovalAnswersInput {
    return {
        grants: [{ tool: "bash", executable: "curl" }],
        subagent: false,
        restricted: false,
        mode: "ask",
        modes: ["readonly", "ask", "auto"],
        ...overrides,
    };
}

function labels(overrides: Partial<ApprovalAnswersInput> = {}): readonly string[] {
    return approvalAnswers(ask(overrides)).map((answer) => answer.label);
}

describe("the answers", () => {
    test("ask, with a grant and a subagent-free call, offers five answers in order", () => {
        expect(approvalAnswers(ask())).toEqual([
            { decision: "allow_once", label: "Allow once" },
            { decision: "allow_similar", label: "Allow for this chat" },
            { decision: "allow_always", label: "Always allow" },
            { decision: "allow_once", label: "Allow, and switch to Approve for me", switchToAuto: true },
            { decision: "deny", label: "Don't allow" },
        ]);
    });

    test("a subagent's call offers this time and no, and no typed answer", () => {
        expect(labels({ subagent: true })).toEqual(["Allow once", "Don't allow"]);
    });

    test("an ask from permission_rules offers this time, no, and never the switch", () => {
        expect(labels({ restricted: true })).toEqual(["Allow once", "Don't allow"]);
        const answers = approvalAnswers(ask({ restricted: true }));
        expect(answers.some((answer) => answer.switchToAuto === true)).toBe(false);
    });

    test("a call with no grant to propose offers this time, the switch, and no", () => {
        expect(labels({ grants: [] })).toEqual([
            "Allow once",
            "Allow, and switch to Approve for me",
            "Don't allow",
        ]);
    });

    test("the switch is left out outside ask, and when auto is not offered", () => {
        for (const input of [
            ask({ mode: "auto" }),
            ask({ mode: "readonly" }),
            ask({ mode: "" }),
            ask({ modes: ["readonly", "ask"] }),
            ask({ modes: [] }),
        ]) {
            expect(labels(input)).not.toContain("Allow, and switch to Approve for me");
        }
    });

    test("the switch sends the allow first and then the mode change", () => {
        const answer = approvalAnswers(ask()).find((candidate) => candidate.switchToAuto === true);
        expect(answer).toEqual({
            decision: "allow_once",
            label: "Allow, and switch to Approve for me",
            switchToAuto: true,
        });
    });

    test("an answer that is left out leaves no gap", () => {
        expect(labels()).toHaveLength(5);
        expect(labels({ restricted: true })).toHaveLength(2);
        expect(labels({ mode: "auto" })).toEqual([
            "Allow once",
            "Allow for this chat",
            "Always allow",
            "Don't allow",
        ]);
    });
});

describe("the always-allow answer", () => {
    test("@core an eval approval offers Always allow", () => {
        const answers = approvalAnswers(ask({
            grants: [{ operation: "desktop.browser.eval" }],
        }));
        expect(answers[2]?.label).toBe("Always allow");
    });

    test("@core tool-scoped operations retain the same answers", () => {
        for (const grant of [
            { tool: "builtin_browser_eval", verb: "unknown" },
            { tool: "write", verb: "write", path: "/hold/plunder.md" },
            { tool: "bash", verb: "unknown", executable: "curl" },
        ]) {
            for (const operation of ["desktop.browser.eval", "crow.shout"]) {
                expect(approvalAnswers(ask({ grants: [{ ...grant, operation }] })))
                    .toEqual(approvalAnswers(ask({ grants: [grant] })));
            }
        }
    });

    test("web grants offer the concise label", () => {
        expect(approvalAnswers(ask({
            grants: [{ operation: "web.fetch", host: "example.com" }],
        }))[2]?.label).toBe("Always allow");
        expect(approvalAnswers(ask({
            grants: [{ operation: "web.download", host: "example.com" }],
        }))[2]?.label).toBe("Always allow");
    });
});
