import type { AttachmentCoordinator } from "../attachment-coordinator.ts";
import type { HostRouter } from "./router.ts";
import type { ControlChannel } from "./control.ts";
import { isAnswerSubagentEffect, isAnswerSubagentApprovalEffect, isChildToolApprovalSettlement } from "../agent-registry/subagent-services.ts";

type WorkerRouter = Pick<HostRouter,
    "setSessionTitle" | "showInSession" | "sendToSession" | "stopSession" | "askSession" | "investigate"
    | "peerRoster" | "peerSend" | "peerLabel" | "messageSubagent" | "answerSubagent" | "readSubagent" | "listSubagents" | "interruptSubagent" | "answerSubagentApproval" | "closeSubagent"
    | "notifyParent" | "deliverCompletion" | "completionFailure" | "childApproval" | "chargeParent" | "settleChildToolApproval"
    | "parentClosing" | "reserveSubagentStart" | "releaseSubagentStart"
    | "beginBranch" | "endBranch" | "socketFor" | "pumpInbox" | "importedSourceHash"
    | "beginWorkerCreate" | "endWorkerOpen"
>;

const ROUTER_METHODS = {
    setSessionTitle: true, showInSession: true, sendToSession: true, stopSession: true, askSession: true, investigate: true,
    peerRoster: true, peerSend: true, peerLabel: true, messageSubagent: true, answerSubagent: true, readSubagent: true, listSubagents: true, interruptSubagent: true, answerSubagentApproval: true,
    closeSubagent: true, notifyParent: true, deliverCompletion: true, completionFailure: true,
    childApproval: true, chargeParent: true, settleChildToolApproval: true, parentClosing: true, reserveSubagentStart: true, releaseSubagentStart: true,
    beginBranch: true, endBranch: true, socketFor: true, pumpInbox: true, importedSourceHash: true,
    beginWorkerCreate: true, endWorkerOpen: true,
} satisfies Record<keyof WorkerRouter, true>;

// Counts are read and watched where the registry lives, so they are not routed.
type RoutedAttachmentMethods = Omit<AttachmentCoordinator, "counts" | "onCountsChanged">;

const ATTACHMENT_METHODS = {
    open: true, detach: true, abandon: true, ready: true, release: true, closeIfReady: true,
} satisfies Record<keyof RoutedAttachmentMethods, true>;

export function remoteRouter(peer: ControlChannel): WorkerRouter {
    return remoteMethods(peer, "router", ROUTER_METHODS) as unknown as WorkerRouter;
}

export function remoteAttachments(peer: ControlChannel): AttachmentCoordinator {
    return remoteMethods(peer, "attachment", ATTACHMENT_METHODS) as unknown as AttachmentCoordinator;
}

function remoteMethods(peer: ControlChannel, prefix: string, names: Record<string, true>) {
    const result: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const method of Object.keys(names)) {
        result[method] = (...args) => {
            const signal = method === "askSession" || method === "investigate" || method === "childApproval"
                ? args.pop() as AbortSignal : undefined;
            return peer.request(`${prefix}.${method}`, args, signal);
        };
    }
    return result;
}

export async function serveRoutedMethod(
    target: HostRouter | AttachmentCoordinator, kind: "router" | "attachment",
    method: string, args: readonly unknown[], signal: AbortSignal,
): Promise<unknown> {
    const allowed = kind === "router" ? ROUTER_METHODS : ATTACHMENT_METHODS;
    if (!Object.hasOwn(allowed, method)) throw new Error("Unknown routed control request");
    if (kind === "router" && method === "settleChildToolApproval"
        && (typeof args[0] !== "string" || typeof args[1] !== "string" || !isChildToolApprovalSettlement(args[2]))) {
        throw new Error("Invalid approval settlement request");
    }
    if (kind === "router" && method === "answerSubagent"
        && (typeof args[0] !== "string" || !isAnswerSubagentEffect(args[1]))) {
        throw new Error("Invalid child question answer request");
    }
    if (kind === "router" && method === "answerSubagentApproval"
        && (typeof args[0] !== "string" || !isAnswerSubagentApprovalEffect(args[1]))) {
        throw new Error("Invalid child approval answer request");
    }
    const invoke = (target as unknown as Record<string, (...values: unknown[]) => unknown>)[method]!;
    const values = method === "beginWorkerCreate"
        ? [args[0], args[1], args[2], args[3], signal]
        : method === "askSession" || method === "investigate" || method === "childApproval" ? [...args, signal] : [...args];
    return await invoke.apply(target, values);
}
