import { useEffect, useMemo, useRef, useState } from "react";

import { freshRequestId, sendPrompt } from "../composer/requests.ts";
import { useRouter } from "../pages/router.tsx";
import { showToast } from "../overlays/toasts.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { offerDraft } from "./drafts.ts";
import { readEditConfirmation, storeEditConfirmation } from "./edit-confirm.ts";
import { messageActionsBusy, messageBoundaryId } from "./message-action-rules.ts";
import type { SessionWatch, TimelinePlan, UserBlock } from "./model.ts";
import { applyTimelineCommand, previewRewindCommand } from "./wireTools.ts";

export type MessageActionKind = "rewind" | "fork" | "edit";
type Stage = "previewing" | "editing" | "confirming" | "applying" | "sending" | "forking";

export interface MessageActionState {
    readonly kind: MessageActionKind;
    readonly stage: Stage;
    readonly block: UserBlock;
    readonly boundaryId: string;
    readonly text: string;
    readonly requestId?: string;
    readonly plan?: TimelinePlan;
    readonly error?: string;
}

const RECOVERED = "Your edited message was not confirmed as sent. It is in the composer.";
const WAIT_MS = 15_000;

export function useMessageActions(bridge: DesktopBridge, agentId: string, title: string, chat: boolean, watch: SessionWatch, send: (line: string) => void) {
    const router = useRouter();
    const [state, setState] = useState<MessageActionState>();
    const current = useRef<MessageActionState | undefined>(undefined);
    const alive = useRef(true);
    const latest = useRef({ bridge, agentId, title, chat, watch, send, router });
    latest.current = { bridge, agentId, title, chat, watch, send, router };
    const set = (next: MessageActionState | undefined): void => {
        current.current = next;
        setState(next);
    };

    useEffect(() => {
        alive.current = true;
        setState(undefined);
        return () => {
            alive.current = false;
            const pending = current.current;
            current.current = undefined;
            if (pending?.stage === "applying" || pending?.stage === "sending") {
                queueMicrotask(() => offerDraft(agentId, pending.text, pending.kind === "edit" ? RECOVERED : undefined));
            }
        };
    }, [agentId]);

    useEffect(() => {
        const pending = current.current;
        const reply = watch.timeline;
        if (pending === undefined || reply === undefined || reply.requestId !== pending.requestId) return;
        if (reply.kind === "rejected") {
            const error = `The conversation could not be changed: ${reply.reason.replaceAll("_", " ")}.`;
            if (pending.kind === "edit" && pending.stage === "applying" && (reply.reason === "plan_expired" || reply.reason === "session_changed")) {
                const requestId = freshRequestId("message-preview");
                set({ ...pending, stage: "previewing", requestId, plan: undefined, error });
                send(previewRewindCommand(requestId, pending.boundaryId));
            } else {
                set({ ...pending, stage: pending.kind === "edit" ? "editing" : "confirming", requestId: undefined, plan: undefined, error });
            }
            return;
        }
        if (pending.stage === "previewing" && reply.kind === "preview") {
            if (reply.plan.boundary.hasImages) {
                set({ ...pending, stage: pending.kind === "edit" ? "editing" : "confirming", requestId: undefined,
                    error: "Prompts with images cannot be rewound." });
                return;
            }
            set({ ...pending, stage: pending.kind === "edit" ? "editing" : "confirming", requestId: undefined, plan: reply.plan });
            return;
        }
        if (pending.stage !== "applying" || reply.kind !== "applied") return;
        if (pending.kind === "rewind") {
            offerDraft(agentId, pending.text);
            set(undefined);
            return;
        }
        try {
            const sent = sendPrompt(send, pending.text);
            set({ ...pending, stage: "sending", requestId: sent.requestId });
        } catch {
            offerDraft(agentId, pending.text, RECOVERED);
            set(undefined);
        }
    }, [watch.timeline, agentId, send]);

    useEffect(() => {
        const pending = current.current;
        if (pending?.stage !== "sending") return;
        const refused = watch.refused;
        if (watch.admittedPrompt === pending.requestId) {
            set(undefined);
        } else if (refused !== undefined && refused.requestId === pending.requestId) {
            offerDraft(agentId, pending.text, `${RECOVERED} ${refused.reason}`);
            set(undefined);
        }
    }, [watch.admittedPrompt, watch.refused, agentId]);

    useEffect(() => {
        if (state?.stage !== "previewing" && state?.stage !== "applying" && state?.stage !== "sending") return undefined;
        const recover = (): void => {
            const pending = current.current;
            if (pending?.stage === "previewing") {
                const error = "The preview did not answer. Check the connection and try again.";
                if (pending.kind === "edit") set({ ...pending, stage: "editing", requestId: undefined, plan: undefined, error });
                else {
                    set(undefined);
                    showToast(error, "danger");
                }
            } else if (pending?.stage === "applying" || pending?.stage === "sending") {
                offerDraft(agentId, pending.text, pending.kind === "edit" ? RECOVERED : "The rewind was not confirmed. The prompt is in the composer.");
                set(undefined);
            }
        };
        if (watch.phase === "closed" || watch.phase === "failed") {
            recover();
            return undefined;
        }
        const timer = setTimeout(recover, WAIT_MS);
        return () => clearTimeout(timer);
    }, [state?.stage, watch.phase, agentId]);

    const controls = useMemo(() => {
        const start = (kind: MessageActionKind, block: UserBlock): void => {
            const { bridge, agentId, title, chat, watch, send, router } = latest.current;
            const boundaryId = messageBoundaryId(block.entryId);
            if (current.current !== undefined || boundaryId === undefined || messageActionsBusy(watch)) return;
            if (kind !== "fork" && (block.attachments?.length ?? 0) > 0) return;
            if (kind === "fork") {
                const pending: MessageActionState = { kind, stage: "forking", block, boundaryId, text: block.text };
                set(pending);
                void bridge.branchSession(agentId, boundaryId).then((result) => {
                    if (!alive.current || current.current !== pending) return;
                    set(undefined);
                    if (!result.ok) {
                        showToast(result.reason, "danger");
                        return;
                    }
                    offerDraft(result.agentId, result.prompt);
                    router.navigate({ kind: "session", agentId: result.agentId, title: result.prompt.split("\n").find((line) => line.trim() !== "")?.trim() || `Fork of ${title}`,
                        ...(chat ? { chat: true } : { workspace: result.workspace }) });
                }).catch(() => {
                    if (!alive.current || current.current !== pending) return;
                    set(undefined);
                    showToast("The conversation could not be forked.", "danger");
                });
                return;
            }
            const requestId = freshRequestId("message-preview");
            set({ kind, stage: "previewing", block, boundaryId, text: block.text, requestId });
            send(previewRewindCommand(requestId, boundaryId));
        };

        const cancel = (): void => {
            if (current.current?.stage === "applying" || current.current?.stage === "sending" || current.current?.stage === "forking") return;
            set(undefined);
        };
        const changeText = (text: string): void => {
            const pending = current.current;
            if (pending?.kind === "edit" && (pending.stage === "editing" || pending.stage === "previewing")) set({ ...pending, text });
        };
        const apply = (pending: MessageActionState): void => {
            const { watch, send } = latest.current;
            if (pending.plan === undefined || messageActionsBusy(watch)) return;
            const requestId = freshRequestId("message-apply");
            set({ ...pending, stage: "applying", requestId });
            send(applyTimelineCommand(requestId, pending.plan.planId));
        };
        const confirmEdit = (dontShowAgain = false): void => {
            const pending = current.current;
            if (pending?.kind !== "edit" || (pending.stage !== "editing" && pending.stage !== "confirming") || pending.plan === undefined || pending.text.trim() === "") return;
            if (pending.stage === "confirming" && dontShowAgain) storeEditConfirmation(false);
            apply(pending);
        };
        const requestEdit = (): void => {
            const pending = current.current;
            if (pending?.kind !== "edit" || pending.stage !== "editing" || pending.plan === undefined || pending.text.trim() === "" || messageActionsBusy(latest.current.watch)) return;
            if (!readEditConfirmation()) {
                apply(pending);
                return;
            }
            set({ ...pending, stage: "confirming" });
        };
        const dismissEditConfirm = (): void => {
            const pending = current.current;
            if (pending?.kind !== "edit" || pending.stage !== "confirming") return;
            set({ ...pending, stage: "editing" });
        };
        const confirm = (): void => {
            const pending = current.current;
            if (pending?.stage !== "confirming" || messageActionsBusy(latest.current.watch)) return;
            if (pending.kind === "rewind") apply(pending);
        };
        const retryPreview = (): void => {
            const pending = current.current;
            if (pending?.kind !== "edit" || pending.stage !== "editing" || pending.plan !== undefined) return;
            const requestId = freshRequestId("message-preview");
            set({ ...pending, stage: "previewing", requestId, error: undefined });
            latest.current.send(previewRewindCommand(requestId, pending.boundaryId));
        };
        return { start, cancel, changeText, requestEdit, confirmEdit, dismissEditConfirm, confirm, retryPreview };
    }, []);
    return useMemo(() => ({ state, controls }), [state, controls]);
}

export type MessageActions = ReturnType<typeof useMessageActions>;
export type MessageActionControls = MessageActions["controls"];
