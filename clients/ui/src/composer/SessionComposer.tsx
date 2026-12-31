import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { fileReferences } from "../../../../src/attachments/file-limits.ts";
import { appendDiffComments } from "../../../shared/diff-comment.ts";

import { newChatModelCommand } from "../models/commands.ts";
import { ModelPills } from "../models/ModelPills.tsx";
import { useRouter } from "../pages/router.tsx";
import { useSessionModels } from "../models/useSessionModels.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { uiPlatform, windowsPathName } from "../session/windows-paths.ts";
import { subscribeDrafts, takeDraft, takeDraftNotice } from "../session/drafts.ts";
import { stepAgentGate } from "../session/agentGate.ts";
import { hasPendingPrompt, takePendingPrompt, type PendingPrompt } from "../session/pendingPrompt.ts";
import { MessageAllSummary } from "../session/MessageAllSummary.tsx";
import { useSlowOpening } from "../session/useSlowOpening.ts";
import { useViewEnvironment } from "../views/env.tsx";
import { HOST_CAPABILITY_SESSION_FOLDERS, PROMPT_QUEUE_WITHDRAW_CORRELATED } from "../session/model.ts";
import { abortCommand, releaseQueuedCommand, withdrawQueuedCommand } from "../session/wire.ts";
import type { SessionComposerProps } from "./Composer.tsx";
import { ComposerAddMenu, isAttachShortcut, type AddPanel } from "./ComposerAddMenu.tsx";
import { ComposerFooter } from "./ComposerFooter.tsx";
import { FullAccessButton } from "./FullAccessButton.tsx";
import { useFirstTurnFolders } from "./useFirstTurnFolders.ts";
import { useSessionPermission } from "./useSessionPermission.tsx";
import type { DraftCaptureRecipient } from "./draft-capture-recipient.ts";
import { ComposerBox } from "./ComposerBox.tsx";
import { useNoteInsert } from "./useNoteInsert.ts";
import { ContextChips } from "./ContextChips.tsx";
import { FolderRefusalNotice } from "../components/FolderRefusalNotice.tsx";
import { pickAndAddFolders } from "../session/folders.ts";
import { folderName } from "../protocol/sessionGroups.ts";
import { DiffCommentChips } from "./DiffCommentChips.tsx";
import { getDiffComments, removeDiffComments } from "./diff-comments.ts";
import { pathsOfFiles } from "./files.ts";
import { ImageChips } from "./ImageChips.tsx";
import { PageCaptureChip } from "./PageCaptureChip.tsx";
import { PaneContextChips } from "./PaneContextChips.tsx";
import { appendPaneContexts, usePaneOffers, type PaneTextContext } from "./usePaneOffers.ts";
import { attachedId, IMAGE_LIMIT, imageLabel, imageState, readyAttachments } from "./images.ts";
import { appendPageCaptureText, subscribePageCaptures, type PageCapture } from "./page-captures.ts";
import { freshRequestId, sendPrompt, type SentPrompt } from "./requests.ts";
import { NO_ANSWER } from "./slash/run.ts";
import { enterAction, escapeAction, folderMissingNotice, MOVE_TO_FOLDER_LABEL, promptRecallAction, type PromptRecall } from "./rules.ts";
import { useSlashMenu } from "./slash/useSlashMenu.ts";
import { useBranch } from "./useBranch.ts";
import { useDiffComments } from "./useDiffComments.ts";
import { useFolderMissing } from "./useFolderMissing.ts";
import { useMoveToFolder } from "./useMoveToFolder.ts";
import { useMessageAll } from "./useMessageAll.ts";
import { COMPOSER_PICK_EVENT, type ComposerPickRequest } from "./attachRequest.ts";
import { usePromptHistory } from "./usePromptHistory.ts";
import { ComposerDraftState, composerDraft, useComposerDraftValue } from "./draft-state.ts";
import { useSessionImages } from "./useImages.ts";
import { useFiles } from "./useFiles.ts";

const IMAGES_WAITING = "The images are still attaching.";
const WITHDRAWAL_UNAVAILABLE = "Recalling a queued prompt needs the current resident host";
const WITHDRAWAL_FAILED = "Could not recall the queued prompt.";

interface PendingWithdrawal {
    readonly requestId: string;
    readonly content: string;
    readonly attachmentIds: readonly string[];
}
const NO_FILES = "Could not attach this file.";
const MODEL_REFUSED = "Vera could not start this session on the model you chose, so the prompt was not sent.";

// A held first prompt gives up waiting for the agent switch after this long and hands the text back.
const AGENT_WAIT_MS = 10_000;

// The shell keeps the main composer's text so an update relaunch can hand it to the next window.
const DRAFT_REPORT_MS = 250;

interface ModelGate {
    readonly requestId: string;
    readonly prompt: PendingPrompt;
}

interface AgentGate {
    readonly prompt: PendingPrompt;
    readonly timer: ReturnType<typeof setTimeout>;
}

export function SessionComposer({ bridge, agentId, contentId, pane = "main", primary = pane === "main", watch, send, folder, chat, onMoved, onMoveRefused, agentStart, onAttachEnabled }: SessionComposerProps) {
    const draft = useMemo(() => contentId === undefined ? new ComposerDraftState() : composerDraft(contentId, agentId), [contentId, agentId]);
    const [text, setText] = useComposerDraftValue(draft, "text", "");
    const [contextItems, setContextItems] = useComposerDraftValue<readonly PaneTextContext[]>(draft, "contextItems", []);
    const [recall, setRecall] = useComposerDraftValue<PromptRecall | undefined>(draft, "recall", undefined);
    const recallCaret = useRef(false);
    const history = usePromptHistory(watch);
    const [pageCaptures, setPageCaptures] = useComposerDraftValue<readonly { readonly key: string; readonly number: number; readonly capture: PageCapture }[]>(draft, "pageCaptures", []);
    const [notice, setNotice] = useComposerDraftValue<string | undefined>(draft, "notice", undefined);
    const { connection, listAgents, refreshApprovalDefault } = useViewEnvironment();
    // Set when a New Chat prompt waits for its images before it goes out.
    const [autoSend, setAutoSend] = useState(false);
    const [preparing, setPreparing] = useState(false);
    const messageAll = useMessageAll({ bridge, listAgents, rows: connection.sessionRows, active: connection.phase === "attached", origin: { type: "session", session_id: agentId }, text, setText, setNotice, setBusy: setPreparing });
    const lastSent = useRef<(SentPrompt & { readonly hasDiffComments?: boolean; readonly hasPaneContexts?: boolean }) | undefined>(undefined);
    const captureHandoff = useRef<DraftCaptureRecipient | undefined>(undefined);
    const pendingFirst = useRef<PendingPrompt | undefined>(undefined);
    const pendingStaged = useRef(false);
    const [captureReady, setCaptureReady] = useState(() => !hasPendingPrompt(agentId));
    const finishCaptureHandoff = useCallback(() => {
        const recipient = captureHandoff.current;
        captureHandoff.current = undefined;
        recipient?.complete();
        setCaptureReady(true);
    }, []);
    const withdrawing = useRef<PendingWithdrawal | undefined>(undefined);
    const reattached = useRef(false);
    const input = useRef<HTMLTextAreaElement>(null);
    const [landed, setLanded] = useState(0);
    // A New Chat prompt waits here until the session has switched to the model chosen for it.
    const modelGate = useRef<ModelGate | undefined>(undefined);
    // A New Chat prompt waits here until the session has confirmed the agent chosen for it.
    const agentGate = useRef<AgentGate | undefined>(undefined);
    const attached = watch.phase === "attached";
    const attachEnabled = attached && !preparing;
    useLayoutEffect(() => {
        onAttachEnabled?.(attachEnabled);
        return () => onAttachEnabled?.(false);
    }, [attachEnabled, onAttachEnabled]);
    // Typing waits while the session switches to the agent it was opened for, so nothing reaches the first agent.
    const switching = attached && agentStart.name !== undefined && !agentStart.selected && agentStart.refused === undefined;
    const [addPanel, setAddPanel] = useState<AddPanel>("closed");
    const { navigate } = useRouter();
    const slowOpening = useSlowOpening(watch);
    const running = watch.status !== "idle";
    const queued = watch.queue.length > 0;
    const held = watch.queue.some((prompt) => prompt.state === "held");
    const comments = useDiffComments(agentId);
    const promptText = appendDiffComments(appendPageCaptureText(text.trim(), pageCaptures.map(({ capture }) => capture)), comments);

    const branch = useBranch(bridge, chat ? undefined : folder);
    const missing = useFolderMissing(bridge, folder, chat);
    const move = useMoveToFolder(bridge, agentId, onMoved, onMoveRefused);
    const onRefused = useCallback((reason: string) => {
        setNotice(reason);
        setAutoSend(false);
        finishCaptureHandoff();
    }, [finishCaptureHandoff]);
    const { images, add, restore, remove, clear } = useSessionImages(send, watch.images, onRefused, draft, watch.phase === "attached");
    const empty = promptText.trim().length === 0 && images.length === 0 && contextItems.length === 0;
    const previousImages = useRef(images);
    const selected = useFiles(bridge, folder, chat, images.length + contextItems.length, add, setNotice, draft);
    useEffect(() => {
        const receive = (event: Event): void => {
            const detail = (event as CustomEvent<ComposerPickRequest>).detail;
            if (detail?.agentId !== agentId || !attachEnabled) return;
            void bridge.chooseImages().then((paths) => selected.add(paths));
        };
        window.addEventListener(COMPOSER_PICK_EVENT, receive);
        return () => window.removeEventListener(COMPOSER_PICK_EVENT, receive);
    }, [agentId, attachEnabled, bridge, selected.add]);
    usePaneOffers({
        target: pane === "main" ? `session:${agentId}` : undefined,
        active: captureReady && attached && !switching && !autoSend && !preparing,
        items: contextItems,
        setItems: setContextItems,
        otherCount: images.length + selected.files.length,
        fileBusy: selected.busy,
        addFilesAtomic: selected.addAtomic,
        onDraft: (draft) => setText((current) => current.length === 0 ? draft : `${current}\n${draft}`),
        onNotice: setNotice,
    });
    const attachmentCount = useRef(0);
    attachmentCount.current = images.length + selected.files.length + contextItems.length;
    useEffect(() => {
        if (previousImages.current === images) return;
        previousImages.current = images;
        const imageIds = new Set(images.map((image) => image.requestId));
        setPageCaptures((current) => current.filter((capture) => imageIds.has(capture.key)));
    }, [images]);
    useEffect(() => {
        if (!primary || !captureReady) return undefined;
        return subscribePageCaptures(agentId, (capture) => {
            if (selected.isBusy()) { setNotice("Wait for files to finish attaching."); return; }
            if (attachmentCount.current >= IMAGE_LIMIT) { setNotice(`A message can have up to ${IMAGE_LIMIT} attachments.`); return; }
            const [image] = add([capture.path]);
            if (image !== undefined) {
                attachmentCount.current += 1;
                setPageCaptures((current) => [...current, { key: image.requestId, number: image.number, capture }]);
            }
        });
    }, [agentId, add, primary, captureReady, selected.isBusy]);
    const ready = readyAttachments(images, watch.images);
    const models = useSessionModels(bridge, watch, send, folder);
    const slash = useSlashMenu({
        text,
        setText,
        session: { bridge, agentId, pane, send, attached, running, folder, chat },
        primary,
        notify: setNotice,
    });

    useEffect(() => {
        if (!primary) return undefined;
        const timer = setTimeout(() => bridge.reportComposerDraft(agentId, text), DRAFT_REPORT_MS);
        return () => clearTimeout(timer);
    }, [bridge, agentId, primary, text]);

    useLayoutEffect(() => {
        if (!recallCaret.current) return;
        recallCaret.current = false;
        const box = input.current;
        if (box !== null) box.setSelectionRange(box.value.length, box.value.length);
    }, [recall, text]);

    useEffect(() => {
        if (recall !== undefined && text !== recall.prompts[recall.index]) setRecall(undefined);
    }, [recall, text]);

    useEffect(() => {
        if (watch.refused?.requestId !== undefined) history.forget(watch.refused.requestId);
    }, [history.forget, watch.refused]);

    // A refusal of the last prompt sent from here gives the text back and says why.
    useEffect(() => {
        const last = lastSent.current;
        const refused = watch.refused;
        if (last === undefined || refused === undefined || refused.requestId !== last.requestId) return;
        lastSent.current = undefined;
        setNotice(refused.reason);
        setText((current) => (current.length === 0 ? last.text : last.hasDiffComments || last.hasPaneContexts ? `${last.text}\n\n${current}` : current));
    }, [watch.refused]);

    // A prompt a rewind or fork gave back, or a quoted reply, lands in the box to edit.
    useEffect(() => {
        const land = (): void => {
            const draft = takeDraft(agentId);
            if (draft === undefined) return;
            setText((current) => (current.trim().length === 0 ? draft : `${current}\n${draft}`));
            const draftNotice = takeDraftNotice(agentId);
            if (draftNotice !== undefined) setNotice(draftNotice);
            setLanded((count) => count + 1);
        };
        land();
        return subscribeDrafts((target) => {
            if (target === agentId) land();
        });
    }, [agentId]);

    // Runs after a closing menu hands focus back to its button, so the box keeps it.
    useEffect(() => {
        const box = input.current;
        if (landed === 0 || box === null) return;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
    }, [landed]);

    // A prompt taken back out of the queue lands in the box to edit, with its images.
    useEffect(() => {
        const pending = withdrawing.current;
        if (pending === undefined) return;
        const withdrawn = watch.withdrawals.findLast((candidate) => candidate.requestId === pending.requestId);
        if (withdrawn !== undefined) {
            withdrawing.current = undefined;
            history.forgetWithdrawn(withdrawn.content);
            setText((current) => (current.trim().length === 0 ? withdrawn.content : `${current}\n${withdrawn.content}`));
            restore(withdrawn.attachmentIds ?? pending.attachmentIds);
            return;
        }
        const notice = watch.withdrawalNotices.findLast((candidate) => candidate.requestId === pending.requestId);
        if (notice === undefined) return;
        withdrawing.current = undefined;
        setNotice(notice.text ?? WITHDRAWAL_FAILED);
    }, [watch.withdrawals, watch.withdrawalNotices, restore, history.forgetWithdrawn]);

    // A reconnect whose first queue snapshot still holds this prompt means the request never landed.
    // An absent prompt is left pending: only a correlated result may say it was withdrawn.
    useEffect(() => {
        if (watch.phase === "closed" || watch.phase === "failed") {
            if (withdrawing.current !== undefined) reattached.current = true;
            return;
        }
        if (!watch.loaded) {
            if (withdrawing.current !== undefined) reattached.current = true;
            return;
        }
        if (!reattached.current) return;
        reattached.current = false;
        const pending = withdrawing.current;
        if (pending === undefined) return;
        // Identical prompts make the snapshot ambiguous; only a unique match proves the write never landed.
        const stillQueued = watch.queue.filter((prompt) => prompt.state === "held"
            && prompt.content === pending.content
            && sameAttachmentIds(prompt.attachmentIds ?? [], pending.attachmentIds));
        if (stillQueued.length !== 1) return;
        withdrawing.current = undefined;
        setNotice(WITHDRAWAL_FAILED);
    }, [watch.phase, watch.loaded, watch.queue]);

    const startPending = useCallback((pending: PendingPrompt): void => {
        if (pending.slashCommand !== true && pending.images.length === 0 && (pending.files?.length ?? 0) === 0) {
            try {
                lastSent.current = { ...sendPrompt(send, pending.text), hasPaneContexts: pending.hasPaneContexts === true };
                history.remember(lastSent.current);
            } catch {
                setText((current) => current.length === 0 ? pending.text : `${pending.text}\n\n${current}`);
                setNotice("Could not send this message.");
            }
            pendingFirst.current = undefined;
            finishCaptureHandoff();
            return;
        }
        pendingStaged.current = true;
        setText(pending.text);
        if (pending.images.length > 0) add(pending.images);
        selected.replace(pending.files ?? []);
        setAutoSend(true);
    }, [send, add, selected.replace, finishCaptureHandoff, history.remember]);

    // A prompt that was held and not sent goes back into the box with what was attached to it.
    const restorePending = useCallback((pending: PendingPrompt, reason?: string): void => {
        const unadded = pending.addedFolders ?? [];
        const lost = unadded.length === 0 ? undefined : `Add these folders again if the message needs them: ${unadded.map(folderName).join(", ")}.`;
        const said = [reason, lost].filter((line) => line !== undefined);
        if (said.length > 0) setNotice(said.join(" "));
        setText((current) => current.length === 0 ? pending.text : `${pending.text}\n\n${current}`);
        if (pending.images.length > 0) add(pending.images);
        selected.replace(pending.files ?? []);
        attachmentCount.current = pending.images.length + (pending.files?.length ?? 0) + contextItems.length;
        pendingFirst.current = undefined;
        finishCaptureHandoff();
    }, [add, selected.replace, finishCaptureHandoff, contextItems.length]);
    const restoreLatest = useRef(restorePending);
    restoreLatest.current = restorePending;

    const { adding, sendAfterFolders } = useFirstTurnFolders({ watch, send, startPending, restorePending });
    const hold = switching ? "Switching agent" : adding ? "Adding folders" : undefined;

    // Sends a held prompt, first putting the session on the model chosen for it.
    const proceed = useCallback((pending: PendingPrompt): void => {
        const model = pending.model;
        if (model === undefined) {
            sendAfterFolders(pending);
            return;
        }
        const requestId = freshRequestId("model");
        modelGate.current = { requestId, prompt: pending };
        send(newChatModelCommand(requestId, model));
    }, [send, sendAfterFolders]);

    // A prompt typed on New Chat goes out once, when the new session's watch attaches.
    useEffect(() => {
        if (!attached) return;
        const saved = draft.get<PendingPrompt | undefined>("pendingFirst", undefined);
        if (saved !== undefined) {
            draft.set("pendingFirst", undefined, undefined);
            restorePending(saved);
            return;
        }
        const pending = takePendingPrompt(agentId);
        if (pending === undefined) return;
        pendingFirst.current = pending;
        pendingStaged.current = false;
        captureHandoff.current = pending.captureRecipient;
        if (pending.agent === undefined) {
            proceed(pending);
            return;
        }
        const timer = setTimeout(() => {
            if (agentGate.current?.prompt !== pending) return;
            agentGate.current = undefined;
            restoreLatest.current(pending, NO_ANSWER);
        }, AGENT_WAIT_MS);
        agentGate.current = { prompt: pending, timer };
    }, [attached, agentId, draft, proceed, restorePending]);

    useEffect(() => {
        const gate = agentGate.current;
        if (gate?.prompt.agent === undefined) return;
        const step = stepAgentGate(agentStart, gate.prompt.agent);
        if (step.kind === "wait") return;
        clearTimeout(gate.timer);
        agentGate.current = undefined;
        if (step.kind === "send") proceed(gate.prompt);
        else restorePending(gate.prompt, step.reason);
    }, [agentStart, proceed, restorePending]);

    useEffect(() => () => {
        if (agentGate.current !== undefined) clearTimeout(agentGate.current.timer);
        const pending = pendingFirst.current;
        if (pending !== undefined && !pendingStaged.current) {
            const { captureRecipient: _recipient, ...saved } = pending;
            draft.set<PendingPrompt | undefined>("pendingFirst", saved, undefined);
        }
        captureHandoff.current?.complete();
        captureHandoff.current = undefined;
    }, [draft]);

    useEffect(() => {
        const gate = modelGate.current;
        if (gate === undefined) return;
        if (watch.models?.requestId === gate.requestId) {
            modelGate.current = undefined;
            sendAfterFolders(gate.prompt);
        } else if (watch.modelRefused?.requestId === gate.requestId) {
            modelGate.current = undefined;
            restorePending(gate.prompt, MODEL_REFUSED);
        }
    }, [watch.models, watch.modelRefused, sendAfterFolders, restorePending]);

    const submit = async (): Promise<void> => {
        if (!attached || hold !== undefined || preparing || messageAll.isSending()) return;
        if (messageAll.isBroadcast) {
            await messageAll.submit({
                files: selected.files.length,
                images: images.length,
                pageCaptures: pageCaptures.length,
                reviewComments: comments.length,
                paneContexts: contextItems.length,
                preparingFiles: selected.busy,
            });
            return;
        }
        if (selected.busy) return;
        const content = text.trim();
        const captureText = appendPageCaptureText(content, pageCaptures.map(({ capture }) => capture));
        const sentComments = getDiffComments(agentId);
        let sentContent = appendPaneContexts(appendDiffComments(captureText, sentComments), contextItems);
        if (sentContent.trim().length === 0 && images.length === 0) return;
        if (content.length > 0 && slash.runLine(content)) {
            if (pendingFirst.current !== undefined) {
                pendingFirst.current = undefined;
                finishCaptureHandoff();
            }
            return;
        }
        if (ready.kind === "waiting") {
            setNotice(IMAGES_WAITING);
            return;
        }
        let fileText = "";
        if (selected.files.length > 0) {
            if (folder === undefined) { setNotice("The session folder is not available."); return; }
            setPreparing(true);
            let result: Awaited<ReturnType<DesktopBridge["prepareComposerFiles"]>>;
            try {
                result = await bridge.prepareComposerFiles(selected.files, folder, chat);
            } catch {
                setPreparing(false);
                setNotice("Could not attach these files.");
                return;
            }
            setPreparing(false);
            if (result.paths === undefined) { setNotice(result.error ?? "Could not attach these files."); return; }
            fileText = fileReferences(result.paths);
        }
        if (fileText.length > 0) sentContent = `${sentContent}\n\n${fileText}`;
        let sent: SentPrompt;
        try {
            sent = sendPrompt(send, sentContent, ready.attachmentIds);
        } catch {
            setNotice("Could not send this message.");
            return;
        }
        setNotice(undefined);
        messageAll.clearReport();
        setText("");
        setRecall(undefined);
        lastSent.current = {
            ...sent,
            hasDiffComments: sentComments.length > 0,
            hasPaneContexts: contextItems.length > 0 || pendingFirst.current?.hasPaneContexts === true,
        };
        history.remember(lastSent.current);
        const sentContextIds = new Set(contextItems.map((item) => item.id));
        setContextItems((current) => current.filter((item) => !sentContextIds.has(item.id)));
        removeDiffComments(agentId, sentComments.map((comment) => comment.id));
        pendingFirst.current = undefined;
        clear();
        setPageCaptures([]);
        selected.clear();
        attachmentCount.current = Math.max(0, attachmentCount.current - images.length - selected.files.length - contextItems.length);
        finishCaptureHandoff();
    };

    useEffect(() => {
        if (!autoSend || ready.kind !== "ready") return;
        setAutoSend(false);
        void submit();
    });

    const attachFiles = (): void => {
        void bridge.chooseImages().then((paths) => selected.add(paths));
    };

    const permission = useSessionPermission({
        approval: watch.approval,
        refused: watch.approvalRefused,
        send,
        enabled: attached,
        onDefaultSaved: refreshApprovalDefault,
        onOpen: () => setAddPanel("permission"),
        onClose: () => setAddPanel("closed"),
    });

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
        if (slash.onKeyDown(event)) return;
        if (isAttachShortcut(event)) {
            event.preventDefault();
            if (attachEnabled) attachFiles();
            return;
        }
        const composing = event.nativeEvent.isComposing;
        if (event.key === "Enter") {
            if (!event.shiftKey && !composing && empty && selected.files.length > 0) {
                event.preventDefault();
                return;
            }
            const action = enterAction({ shift: event.shiftKey, composing, empty, running, queued });
            if (action === "passthrough") return;
            event.preventDefault();
            if (action === "send") void submit();
            else if (action === "release-all") send(releaseQueuedCommand("all"));
            else if (action === "abort") send(abortCommand());
        } else if (event.key === "Escape") {
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
                || watch.requests.length > 0
                || document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-popover]') !== null) return;
            if (escapeAction({ composing, empty: empty && images.length === 0 && selected.files.length === 0, queued }) !== "release-one") return;
            event.preventDefault();
            send(releaseQueuedCommand("one"));
        } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            if (images.length > 0 || selected.files.length > 0) return;
            const action = promptRecallAction({
                key: event.key,
                text,
                empty,
                held,
                composing,
                modified: event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
                popup: document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-popover]') !== null,
                selectionStart: event.currentTarget.selectionStart,
                selectionEnd: event.currentTarget.selectionEnd,
                prompts: history.prompts,
                identities: history.identities,
                ...(recall === undefined ? {} : { recall }),
            });
            if (action.kind === "passthrough") return;
            event.preventDefault();
            if (action.kind === "withdraw") {
                if (withdrawing.current !== undefined) return;
                if (!watch.capabilities.includes(PROMPT_QUEUE_WITHDRAW_CORRELATED)) {
                    setNotice(WITHDRAWAL_UNAVAILABLE);
                    return;
                }
                const newest = watch.queue.findLast((prompt) => prompt.state === "held");
                if (newest === undefined) return;
                const requestId = freshRequestId("withdraw");
                withdrawing.current = {
                    requestId,
                    content: newest.content,
                    attachmentIds: newest.attachmentIds ?? [],
                };
                send(withdrawQueuedCommand(requestId));
                return;
            }
            recallCaret.current = true;
            setRecall(action.recall);
            setText(action.text);
        }
    };

    const addFiles = (files: readonly File[]): void => {
        void pathsOfFiles(bridge, files).then(({ paths, refused }) => {
            if (refused || paths.length === 0) setNotice(NO_FILES);
            if (paths.length > 0) void selected.add(paths);
        });
    };

    const insertNote = useNoteInsert({ input, text, setText, previewNote: (id) => bridge.previewNote(id), setNotice });

    useEffect(() => {
        const onDrop = (event: Event): void => {
            const detail = (event as CustomEvent<{ agentId: string; files: readonly File[] }>).detail;
            if (attachEnabled && detail?.agentId === agentId) addFiles(detail.files);
        };
        window.addEventListener("vera-composer-drop", onDrop);
        return () => window.removeEventListener("vera-composer-drop", onDrop);
    });

    useEffect(() => {
        const onNote = (event: Event): void => {
            const detail = (event as CustomEvent<{ agentId: string; id: string }>).detail;
            if (attachEnabled && detail?.agentId === agentId) insertNote(detail.id);
        };
        window.addEventListener("vera-composer-note", onNote);
        return () => window.removeEventListener("vera-composer-note", onNote);
    });

    const stopping = running && empty;
    const placeholder = hold !== undefined
        ? hold
        : slowOpening
        ? "Opening the session"
        : !attached && watch.phase !== "attaching"
            ? "Not connected to this session"
            : running
                ? "Queue a message for when this turn ends"
                : "Reply to Vera, or type / for commands";
    const captureIds = new Set(pageCaptures.map((capture) => capture.key));
    const fileChips = uiPlatform() === "win32"
        ? selected.files.map((path) => ({ key: path, label: windowsPathName(path, "win32")!, name: path, attaching: false }))
        : selected.files.map((path) => ({ key: path, label: path.split("/").at(-1) ?? path, name: path, attaching: false }));
    const chips = [...images.filter((image) => !captureIds.has(image.requestId)).map((image) => ({
        key: image.requestId,
        label: imageLabel(image),
        name: image.name,
        attaching: imageState(image, watch.images).kind === "attaching",
        image: { path: image.path, attachmentId: attachedId(image, watch.images) },
    })), ...fileChips];

    return (
        <div className="composer-inner wide">
            <ImageChips chips={chips} onRemove={(key) => { remove(key); selected.remove(key); }} />
            <PaneContextChips items={contextItems} onRemove={(id) => setContextItems((current) => current.filter((item) => item.id !== id))} />
            <DiffCommentChips sessionId={agentId} comments={comments} />
            {pageCaptures.length === 0 ? null : (
                <div className="context-chips attached">
                    {pageCaptures.map((capture) => (
                        <PageCaptureChip
                            key={capture.key}
                            item={{
                                ...capture,
                                attaching: images.some((image) => image.requestId === capture.key)
                                    && imageState(images.find((image) => image.requestId === capture.key)!, watch.images).kind === "attaching",
                            }}
                            onRemove={(key) => {
                                remove(key);
                                setPageCaptures((current) => current.filter((item) => item.key !== key));
                            }}
                        />
                    ))}
                </div>
            )}
            {missing && folder !== undefined ? (
                <div className="composer-notice-row">
                    <p className="composer-notice" data-tone="warning" role="status">{folderMissingNotice(folder)}</p>
                    <button type="button" className="composer-notice-action" disabled={move.moving} onClick={move.run}>
                        {MOVE_TO_FOLDER_LABEL}
                    </button>
                </div>
            ) : null}
            <FolderRefusalNotice place="composer" agentId={agentId} refusals={watch.folderRefusals} className="composer-notice" />
            {permission.problem === undefined ? null : <p className="composer-notice" data-tone="danger" role="alert">{permission.problem}</p>}
            {move.problem === undefined ? null : (
                <p className="composer-notice" data-tone="danger" role="alert">{move.problem}</p>
            )}
            {notice === undefined ? null : <p className="composer-notice" role="status">{notice}</p>}
            {messageAll.hint === undefined ? null : <p className="composer-notice">{messageAll.hint}</p>}
            {messageAll.report === undefined ? null : <MessageAllSummary report={messageAll.report} />}
            <ComposerBox
                text={text}
                onText={(next) => { setRecall(undefined); setText(next); }}
                placeholder={placeholder}
                disabled={!attached || preparing || hold !== undefined}
                onKeyDown={onKeyDown}
                slash={slash.view}
                onBlur={slash.onBlur}
                inputRef={input}
                buttonMode={stopping ? "stop" : "send"}
                buttonEnabled={hold === undefined && !preparing && (stopping ? attached : attached && !empty && (messageAll.isBroadcast || (!selected.busy && ready.kind === "ready")))}
                onPress={() => (stopping ? send(abortCommand()) : void submit())}
                onFiles={addFiles}
                onNote={insertNote}
                onPaths={(paths) => void selected.add(paths)}
                attachEnabled={attachEnabled}
                addMenu={(
                    <ComposerAddMenu
                        panel={addPanel}
                        onPanel={setAddPanel}
                        input={input}
                        onAttach={attachFiles}
                        attachDisabled={!attachEnabled}
                        folder={watch.capabilities.includes(HOST_CAPABILITY_SESSION_FOLDERS)
                            ? { onAdd: () => void pickAndAddFolders(bridge, send, "composer"), disabled: !attached }
                            : undefined}
                        slash={{
                            disabled: !attached || (text.trim().length > 0 && !/^\/\S*$/.test(text)),
                            onStart: () => { slash.start(); input.current?.focus(); },
                        }}
                        plugins={{
                            bridge,
                            folder: chat ? undefined : folder,
                            onSkill: (name) => { setText((current) => `/${name} ${current}`); input.current?.focus(); },
                            onManage: () => navigate({ kind: "customize" }),
                        }}
                        permission={permission}
                    />
                )}
            />
            <ComposerFooter>
                <ContextChips
                    folder={folder}
                    branch={branch}
                    chat={chat}
                    missing={missing}
                    move={{ onMove: move.run, disabled: move.moving }}
                    {...(watch.capabilities.includes(HOST_CAPABILITY_SESSION_FOLDERS) ? {
                        folders: {
                            extra: watch.folders?.length ?? 0,
                            onAdd: () => void pickAndAddFolders(bridge, send, "composer"),
                            disabled: !attached,
                        },
                    } : {})}
                />
                <span className="grow" />
                <FullAccessButton permission={permission} onOpen={() => setAddPanel("permission")} />
                <ModelPills controls={models} originRoute={{ kind: "session", agentId, title: watch.title ?? "Chat", ...(folder === undefined ? {} : { workspace: folder }), ...(chat ? { chat: true } : {}) }} />
            </ComposerFooter>
        </div>
    );
}

function sameAttachmentIds(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((id, index) => id === right[index]);
}
