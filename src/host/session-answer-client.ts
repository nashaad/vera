import { attachSettled, receiveWithin, release } from "./session-attach.ts";
import type { AttachedAgentClient } from "./attached-client.ts";
import type { UiRequestUpdate } from "../engine/protocol.ts";
import type { UiResponse } from "../engine/events.ts";

export type SessionAnswer =
    | { readonly kind: "approve" }
    | { readonly kind: "deny"; readonly notes?: string }
    | { readonly kind: "choice"; readonly choice: string; readonly notes?: string }
    | { readonly kind: "text"; readonly text: string };

export class AnswerRefusedError extends Error {}

const CONFIRM_WAIT_MS = 2_000;

export async function answerThroughHost(
    socketPath: string,
    agentId: string,
    answer: SessionAnswer,
    requestPrefix?: string,
): Promise<void> {
    const session = await attachSettled(socketPath, agentId);
    try {
        const open = session.request;
        if (open === undefined) throw new AnswerRefusedError("nothing is waiting for an answer");
        if (requestPrefix !== undefined && !open.requestId.startsWith(requestPrefix)) {
            throw new AnswerRefusedError("that request is no longer open");
        }
        const response = responseFor(open, answer);
        await session.client.send({ type: "ui_response", requestId: open.requestId, response });
        await waitForClose(session.client, open.requestId);
    } finally {
        await release(session.client);
    }
}

function responseFor(open: UiRequestUpdate, answer: SessionAnswer): UiResponse {
    const request = open.request;
    if (request.type === "tool_approval") {
        if (answer.kind === "approve") return { type: "tool_approval", decision: "allow_once" };
        if (answer.kind === "deny") {
            if (answer.notes !== undefined && request.allowNotes === false) {
                throw new AnswerRefusedError("this approval does not take notes");
            }
            return {
                type: "tool_approval",
                decision: "deny",
                ...(answer.notes === undefined ? {} : { notes: answer.notes }),
            };
        }
        throw new AnswerRefusedError("this is an approval: answer approve or deny");
    }
    if (request.type === "user_question") {
        if (answer.kind === "approve" || answer.kind === "deny") {
            // The command line reads these words first; on a question they name a choice.
            return responseFor(open, {
                kind: "choice",
                choice: answer.kind,
                ...(answer.kind === "deny" && answer.notes !== undefined ? { notes: answer.notes } : {}),
            });
        }
        if (answer.kind === "choice") {
            if (answer.notes !== undefined && request.allowNotes !== true) {
                throw new AnswerRefusedError("this question does not take notes");
            }
            const choiceId = matchChoice(request.choices, answer.choice);
            return {
                type: "user_question",
                outcome: "selected",
                choiceId,
                ...(answer.notes === undefined ? {} : { notes: answer.notes }),
            };
        }
        if (answer.kind === "text") {
            if (request.allowCustom !== true) {
                throw new AnswerRefusedError("this question does not take a custom answer");
            }
            return { type: "user_question", outcome: "custom", text: answer.text };
        }
        throw new AnswerRefusedError("this is a question: answer with a choice or text");
    }
    throw new AnswerRefusedError("this request cannot be answered from the command line");
}

// An exact id wins; otherwise a label must match exactly one choice, ignoring case.
function matchChoice(
    choices: readonly { readonly id: string; readonly label: string }[],
    wanted: string,
): string {
    const byId = choices.find((choice) => choice.id === wanted);
    if (byId !== undefined) return byId.id;
    const folded = wanted.toLowerCase();
    const byLabel = choices.filter((choice) => choice.label.toLowerCase() === folded);
    if (byLabel.length === 1) return byLabel[0]!.id;
    const listing = choices.map((choice) => `${choice.id} (${choice.label})`).join(", ");
    if (byLabel.length > 1) {
        throw new AnswerRefusedError(`more than one choice is labelled "${wanted}"; use its id: ${listing}`);
    }
    throw new AnswerRefusedError(`no choice matches "${wanted}"; choices are: ${listing}`);
}

async function waitForClose(
    client: AttachedAgentClient,
    requestId: string,
): Promise<void> {
    const deadline = Date.now() + CONFIRM_WAIT_MS;
    for (;;) {
        const update = await receiveWithin(client, deadline - Date.now());
        if (update === undefined) throw new Error("the session did not take the answer");
        if (update.type === "ui_request_closed" && update.requestId === requestId) return;
    }
}
