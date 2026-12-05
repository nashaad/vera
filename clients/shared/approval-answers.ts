// Approval decisions and answer order shared by desktop and the TUI.

export type ApprovalDecision = "allow_once" | "allow_similar" | "allow_always" | "deny";

// The grant predicate fields; the full shape is PermissionPredicate in src/engine/permissions.ts.
export interface ApprovalAnswerGrant {
    readonly tool?: string;
    readonly verb?: string;
    readonly path?: string;
    readonly operation?: string;
    readonly host?: string;
    readonly executable?: string;
}

export interface ApprovalAnswersInput {
    readonly grants: readonly ApprovalAnswerGrant[];
    // A subagent's call: it takes a one-call answer and no typed answer.
    readonly subagent: boolean;
    // An ask from permission_rules, which no grant or saved preference can lift.
    readonly restricted: boolean;
    // The session's mode, empty when the client does not know it yet.
    readonly mode: string;
    // The modes the session offers.
    readonly modes: readonly string[];
}

export interface ApprovalAnswer {
    readonly decision: ApprovalDecision;
    readonly label: string;
    // Runs the call once, then switches the session to auto.
    readonly switchToAuto?: true;
}

export const APPROVE_FOR_ME_MODE = "auto";

const THIS_CHAT = "Allow for this chat";
const THIS_TIME = "Allow once";
const DENY_LABEL = "Don't allow";
const SWITCH_LABEL = "Allow, and switch to Approve for me";

export function approvalAnswers(input: ApprovalAnswersInput): readonly ApprovalAnswer[] {
    const answers: ApprovalAnswer[] = [{ decision: "allow_once", label: THIS_TIME }];
    const remembers = !input.subagent
        && !input.restricted
        && input.grants.length > 0;
    if (remembers) {
        answers.push({ decision: "allow_similar", label: THIS_CHAT });
        answers.push({
            decision: "allow_always",
            label: "Always allow",
        });
    }
    if (offersAuto(input)) {
        answers.push({
            decision: "allow_once",
            label: SWITCH_LABEL,
            switchToAuto: true,
        });
    }
    answers.push({ decision: "deny", label: DENY_LABEL });
    return answers;
}

// Offered on a prompt while the session is in ask, auto is available, and the call is the
// conversation's own; not for an ask from permission_rules.
function offersAuto(input: ApprovalAnswersInput): boolean {
    return !input.subagent
        && !input.restricted
        && input.mode === "ask"
        && input.modes.includes(APPROVE_FOR_ME_MODE);
}
