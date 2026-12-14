import { prepareTuiFileText, tuiFileLocation } from "../file-preparation.ts";
import { filePathMentions } from "../file-paths.ts";
import { fileErrorMessage } from "../../../src/attachments/files.ts";
import { FILE_COUNT_LIMIT } from "../../../src/attachments/file-limits.ts";
import type { AgentUpdate, AttachmentRef } from "../../../src/engine/protocol.ts";
import type { IdentifiedTuiAgentClient, TuiAgentClient } from "../agent-client.ts";
import { routeTuiAgentMessage, type TuiHostedAgentAddressing } from "../agent-message-routing.ts";
import type { TuiAgentPane } from "../agent-pane.ts";
import { isPluginBrowserAction, type TuiCommandCatalogEntry } from "../commands.ts";
import { materializeDroppedImage } from "../dropped-image.ts";
import { pastedImagePaths } from "../image-path.ts";
import { isJsonlViewClient } from "../jsonl-view-client.ts";
import { isHomeClient } from "../home-client.ts";
import { focusActiveSurface, renderCommandSuggestions, renderState, renderStatus } from "../main.ts";
import { focusedAgentClient, hostOwnsPromptQueue, setSidebarFocused } from "../main/agents-dials.ts";
import { workerFreeAction } from "../main/chrome.ts";
import { hostedAgentAddressing } from "../main/sidebar-pane.ts";
import { resumePendingImageSubmit, submitPrompt } from "../main/submit-prompt.ts";
import { activeComposerContext, clientForComposerContext, composerContextMatchesClient, type TuiComposerContext } from "./composer-context.ts";
import { adoptFallbackSessionTitle } from "./chrome.ts";
import { appendTuiNotice, beginTuiTurn, queueTuiPrompt, userEntryShows } from "../state.ts";
import type { TuiRuntime } from "./runtime.ts";
import { randomUUID } from "node:crypto";

export function leaveJsonlCommandMode(rt: TuiRuntime): void {
    rt.jsonlCommandMode = false;
    rt.composer.clearComposer();
    renderCommandSuggestions(rt);
    renderState(rt);
    focusActiveSurface(rt);
}

export function refuseJsonlCommand(rt: TuiRuntime): void {
    rt.state = appendTuiNotice(
        rt.state,
        "This conversation is idle. Only /resume, /clear, /help, and /theme work until it wakes; press enter to carry on.",
    );
    leaveJsonlCommandMode(rt);
}

export function availableCommandSuggestions(rt: TuiRuntime, 
    input: string,
): readonly TuiCommandCatalogEntry[] {
    const suggestions = rt.commandRegistry.suggestions(input);
    const viewingFile = isJsonlViewClient(rt.client) && rt.jsonlCommandMode;
    const homeMode = isHomeClient(rt.client);
    return viewingFile || homeMode
        ? suggestions.filter((entry) => {
            const action = rt.commandRegistry.dispatch(`/${entry.name}`);
            return workerFreeAction(rt, action, viewingFile)
                || (homeMode && isPluginBrowserAction(action))
                || (homeMode && action?.type === "update_session_name")
                || (homeMode && action?.type === "run_extension"
                    && action.origin === "host"
                    && rt.hostExtensionCommands.some((command) =>
                        command.name === action.command
                        && command.source === action.source
                    ));
        })
        : suggestions;
}

export function availableCommandCompletion(rt: TuiRuntime, input: string): string | undefined {
    if (!(isJsonlViewClient(rt.client) && rt.jsonlCommandMode)
        && !(isHomeClient(rt.client) && rt.homeCommandMode)) {
        return rt.commandRegistry.completion(input);
    }
    const suggestions = availableCommandSuggestions(rt, input);
    return suggestions.length === 1
        ? `/${suggestions[0]!.name}`
        : undefined;
}

export interface TuiPromptOrigin {
    readonly draft: TuiComposerContext;
    readonly client: TuiAgentClient;
    readonly main: TuiAgentClient;
    readonly side: TuiAgentPane<IdentifiedTuiAgentClient> | undefined;
    readonly mention: string | undefined;
    readonly addressing: TuiHostedAgentAddressing;
    readonly revision: number;
    readonly text: string;
}

export function capturePromptOrigin(
    rt: TuiRuntime,
    draft = activeComposerContext(rt),
    client = clientForComposerContext(rt, draft) ?? focusedAgentClient(rt),
): TuiPromptOrigin {
    const attachment = client === rt.client
        ? undefined
        : rt.hostedSidebar.attachments.find((item) => item.pane.client === client);
    return {
        draft,
        client,
        main: rt.client,
        side: attachment?.pane ?? rt.hostedSidebar.pane,
        mention: attachment === undefined ? rt.hostedSidebar.mention : attachment.mention,
        addressing: hostedAgentAddressing(rt, attachment),
        revision: draft.revision,
        text: draft.composer.expandedText().trim(),
    };
}

export function promptOriginIsCurrent(rt: TuiRuntime, origin: TuiPromptOrigin): boolean {
    return !rt.shuttingDown && rt.client === origin.main && origin.draft.isCurrent()
        && composerContextMatchesClient(rt, origin.draft, origin.client)
        && (origin.client === origin.main
            || rt.hostedSidebar.attachments.some((item) => item.pane.client === origin.client));
}

export function restorePromptOrigin(rt: TuiRuntime, origin: TuiPromptOrigin, clearedRevision: number, text: string): boolean {
    if (!promptOriginIsCurrent(rt, origin)
        || origin.draft.revision !== clearedRevision
        || origin.draft.composer.plainText.length !== 0) return false;
    origin.draft.composer.setComposerText(text);
    return true;
}

export function clearSubmittedOrigin(rt: TuiRuntime, origin: TuiPromptOrigin, prompt: string): void {
    const { draft } = origin;
    if (!promptOriginIsCurrent(rt, origin)
        || draft.revision !== origin.revision
        || draft.composer.expandedText().trim() !== origin.text) return;
    const images = draft.pendingImages;
    draft.composer.rememberSubmittedPrompt({
        text: prompt,
        attachmentIds: images.flatMap((image) => image.id === undefined ? [] : [image.id]),
    });
    draft.composer.clearComposer();
    for (const image of images) releaseDroppedImage(rt, image.requestId);
    draft.pendingImages = [];
    draft.submitAfterImageAttachment = false;
}

function originTuiState(rt: TuiRuntime, origin: TuiPromptOrigin) {
    return origin.client === origin.main ? rt.state : origin.side?.state.state ?? rt.state;
}

function appendOriginNotice(rt: TuiRuntime, origin: TuiPromptOrigin, text: string): void {
    const next = appendTuiNotice(originTuiState(rt, origin), text);
    if (origin.client === origin.main) rt.state = next;
    else if (origin.side !== undefined) origin.side.state.state = next;
    renderState(rt);
}

export function routeVisibleAgentPrompt(rt: TuiRuntime, prompt: string, origin = capturePromptOrigin(rt)): boolean {
    const side = origin.side;
    if (side === undefined || origin.main.agentId === undefined) return false;
    const route = routeTuiAgentMessage(
        prompt,
        origin.client === origin.main ? "main" : "sidebar",
        [
            { agentId: origin.main.agentId, pane: "main" },
            { agentId: side.agentId, pane: "sidebar", mention: origin.mention ?? side.agentId },
        ],
        origin.addressing,
    );
    if (route.kind === "unknown") {
        appendOriginNotice(rt, origin, `No open agent named @${route.mention}`);
        return true;
    }
    if (route.kind === "focus") {
        clearSubmittedOrigin(rt, origin, prompt);
        setSidebarFocused(rt, route.pane === "sidebar");
        rt.composer.focus();
        renderCommandSuggestions(rt);
        renderState(rt);
        return true;
    }
    const sendsToSidebar = route.targets.some((target) => target.pane === "sidebar");
    const sendsToMain = route.targets.some((target) => target.pane === "main");
    if (!sendsToSidebar && sendsToMain && origin.client === origin.main && route.text === prompt) return false;
    if (!sendsToSidebar && !sendsToMain) return true;
    const images = [...origin.draft.pendingImages];
    origin.draft.sidebarPromptSubmitting = true;
    void (async () => {
        const needSideCopy = sendsToSidebar && origin.client !== side.client;
        const needMainCopy = sendsToMain && origin.client !== origin.main;
        const paths = images.flatMap((image) => image.path === undefined ? [] : [image.path]);
        if ((needSideCopy || needMainCopy) && paths.length !== images.length) {
            throw new Error("Images sent to another conversation need a readable source path.");
        }
        const own = images.map((image) => ({ id: image.id!, ...(image.name === undefined ? {} : { name: image.name }) }));
        const sideImages = !sendsToSidebar ? [] : needSideCopy
            ? await attachImagesToSidebar(rt, side, paths, origin.draft.signal)
            : own;
        const mainImages = !sendsToMain ? [] : needMainCopy
            ? await Promise.all(paths.map((path) => attachImageToMain(rt, origin, path)))
            : own;
        const prepare = async (agentId: string | undefined, count: number): Promise<string> => {
            if (filePathMentions(route.text).length === 0) return route.text;
            if (agentId === undefined) throw new Error("The session folder is not available.");
            try {
                return await prepareTuiFileText(route.text, await tuiFileLocation(rt, agentId), count);
            } catch (error) {
                throw new Error(fileErrorMessage(error));
            }
        };
        const sideText = sendsToSidebar ? await prepare(side.agentId, sideImages.length) : "";
        const mainText = sendsToMain ? await prepare(origin.main.agentId, mainImages.length) : "";
        if (!promptOriginIsCurrent(rt, origin)) return;
        if (sendsToSidebar && !rt.hostedSidebar.attachments.some((item) => item.pane === side)) return;
        if (sendsToSidebar) {
            await side.client.send({ type: "prompt", content: sideText, ...(sideImages.length === 0 ? {} : { attachmentIds: sideImages.map((image) => image.id) }) });
            if (!promptOriginIsCurrent(rt, origin)) return;
            const queueing = side.state.state.working || side.state.state.queuedPrompts.length > 0;
            if (!userEntryShows(side.state.state.entries.at(-1), sideText, sideImages)) {
                side.state.state = queueing
                    ? hostOwnsPromptQueue(rt, side.client) ? side.state.state : queueTuiPrompt(side.state.state, sideText)
                    : beginTuiTurn(side.state.state, sideText, sideImages);
            } else if (!queueing) side.state.state = { ...side.state.state, working: true };
            if (!queueing) {
                side.state.workingSince ??= performance.now();
                side.state.phaseSince ??= side.state.workingSince;
                side.state.quietSince = performance.now();
                side.state.activity = "thinking";
            }
        }
        if (sendsToMain) {
            await origin.main.send({ type: "prompt", content: mainText, ...(mainImages.length === 0 ? {} : { attachmentIds: mainImages.map((image) => image.id) }) });
            if (!promptOriginIsCurrent(rt, origin)) return;
            const queueing = rt.state.working || rt.state.queuedPrompts.length > 0;
            if (!userEntryShows(rt.state.entries.at(-1), mainText, mainImages)) {
                rt.state = queueing
                    ? hostOwnsPromptQueue(rt, origin.main) ? rt.state : queueTuiPrompt(rt.state, mainText)
                    : beginTuiTurn(rt.state, mainText, mainImages);
            } else if (!queueing) rt.state = { ...rt.state, working: true };
            if (!queueing) {
                rt.workingSince ??= performance.now();
                rt.phaseSince ??= rt.workingSince;
                rt.quietSince = performance.now();
                rt.activity = "thinking";
            }
            adoptFallbackSessionTitle(rt, mainText);
        }
        clearSubmittedOrigin(rt, origin, prompt);
    })().catch((error: unknown) => {
        if (!promptOriginIsCurrent(rt, origin)) return;
        appendOriginNotice(rt, origin, error instanceof Error ? error.message : String(error));
    }).finally(() => {
        origin.draft.sidebarPromptSubmitting = false;
        if (!rt.shuttingDown) renderState(rt);
    });
    return true;
}

export async function attachImagesToSidebar(rt: TuiRuntime,
    side: TuiAgentPane<IdentifiedTuiAgentClient>,
    imagePaths: readonly string[],
    signal: AbortSignal,
): Promise<readonly AttachmentRef[]> {
    return Promise.all(imagePaths.map((path) => side.attachImage(randomUUID(), path, signal)));
}

interface PendingMainImage {
    readonly client: TuiAgentClient;
    readonly resolve: (attachment: AttachmentRef) => void;
    readonly reject: (error: Error) => void;
}

const pendingMainImages = new WeakMap<TuiRuntime, Map<string, PendingMainImage>>();

async function attachImageToMain(rt: TuiRuntime, origin: TuiPromptOrigin, path: string): Promise<AttachmentRef> {
    origin.draft.signal.throwIfAborted();
    const requestId = randomUUID();
    const completion = Promise.withResolvers<AttachmentRef>();
    let pending = pendingMainImages.get(rt);
    if (pending === undefined) {
        pending = new Map();
        pendingMainImages.set(rt, pending);
    }
    pending.set(requestId, { client: origin.main, resolve: completion.resolve, reject: completion.reject });
    const abort = () => completion.reject(new Error("Image attachment was cancelled"));
    const timer = setTimeout(() => completion.reject(new Error("Image attachment timed out")), 30_000);
    origin.draft.signal.addEventListener("abort", abort, { once: true });
    try {
        const [, attachment] = await Promise.all([
            origin.main.send({ type: "attach_image", requestId, path }),
            completion.promise,
        ]);
        return attachment;
    } finally {
        clearTimeout(timer);
        origin.draft.signal.removeEventListener("abort", abort);
        pending.delete(requestId);
        if (pending.size === 0) pendingMainImages.delete(rt);
    }
}

export function settlePromptAttachment(rt: TuiRuntime, source: TuiAgentClient, update: AgentUpdate): boolean {
    if (update.type !== "image_attached" && update.type !== "image_attachment_rejected") return false;
    const pending = pendingMainImages.get(rt)?.get(update.requestId);
    if (pending === undefined || pending.client !== source) return false;
    if (update.type === "image_attached") pending.resolve(update.attachment);
    else pending.reject(new Error(update.error));
    return true;
}

export function offerMessageToExtensions(rt: TuiRuntime, prompt: string, origin = capturePromptOrigin(rt)): void {
    origin.draft.messageInterceptPending = true;
    renderStatus(rt);
    void rt.clientExtensionRegistry!.interceptMessage({
        text: prompt,
        workspace: origin.client.workspace ?? origin.main.workspace ?? process.cwd(),
        imageCount: origin.draft.pendingImages.length,
    }).then((decision) => {
        origin.draft.messageInterceptPending = false;
        if (!promptOriginIsCurrent(rt, origin)) return;
        if (decision.kind === "handled") {
            clearSubmittedOrigin(rt, origin, prompt);
            renderState(rt);
            return;
        }
        if (origin.draft.revision !== origin.revision) {
            appendOriginNotice(rt, origin, "The draft changed while the message was being checked. Press Enter to send it.");
            return;
        }
        submitPrompt(rt,
            decision.kind === "replace" ? decision.text : prompt,
            decision.kind === "replace" ? decision.injectedPrefix : undefined,
            undefined,
            origin,
        );
    }).catch((error: unknown) => {
        origin.draft.messageInterceptPending = false;
        if (!promptOriginIsCurrent(rt, origin)) return;
        appendOriginNotice(rt, origin, error instanceof Error ? error.message : String(error));
    });
}

export function attachPastedImage(rt: TuiRuntime, path: string): void {
    const origin = capturePromptOrigin(rt);
    if (!promptOriginIsCurrent(rt, origin)) return;
    const { draft } = origin;
    if (draft.pendingImages.length + filePathMentions(draft.composer.expandedText()).length >= FILE_COUNT_LIMIT) {
        appendOriginNotice(rt, origin, "A message can have up to 8 files.");
        return;
    }
    const requestId = randomUUID();
    draft.pendingImages.push({ requestId, path });
    draft.composer.attachImageChip(requestId);
    focusActiveSurface(rt);
    renderState(rt);
    void (async () => {
        const materialized = await materializeDroppedImage(path);
        if (!promptOriginIsCurrent(rt, origin)
            || !draft.pendingImages.some((image) => image.requestId === requestId)) {
            await materialized.release();
            return;
        }
        rt.droppedImageReleases.set(requestId, materialized.release);
        const image = draft.pendingImages.find((item) => item.requestId === requestId);
        if (image !== undefined) image.path = materialized.source;
        if (origin.client === origin.main) {
            await origin.main.send({
                type: "attach_image",
                requestId,
                path: materialized.path,
                ...(materialized.source === materialized.path ? {} : { sourcePath: materialized.source }),
            });
            return;
        }
        const side = origin.side;
        if (side === undefined || side.client !== origin.client) throw new Error("The conversation is no longer attached.");
        const attached = await side.attachImage(requestId, materialized.path, draft.signal);
        releaseDroppedImage(rt, requestId);
        if (!promptOriginIsCurrent(rt, origin)) return;
        const index = draft.pendingImages.findIndex((item) => item.requestId === requestId);
        if (index === -1) return;
        draft.pendingImages[index] = { ...draft.pendingImages[index]!, id: attached.id, name: attached.name };
        if (draft.submitAfterImageAttachment && draft.pendingImages.every((item) => item.id !== undefined)) {
            draft.submitAfterImageAttachment = false;
            queueMicrotask(() => resumePendingImageSubmit(rt, draft));
        }
        renderState(rt);
    })().catch((error: unknown) => {
        releaseDroppedImage(rt, requestId);
        if (!promptOriginIsCurrent(rt, origin)) return;
        const index = draft.pendingImages.findIndex((item) => item.requestId === requestId);
        if (index === -1) return;
        draft.pendingImages.splice(index, 1);
        draft.submitAfterImageAttachment = false;
        draft.composer.removeImageChip(requestId);
        appendOriginNotice(rt, origin, `Could not attach image: ${error instanceof Error ? error.message : String(error)}`);
    });
}

/**
 * A dropped file arrives as a paste. The composer's own paste handler only
 * runs while the composer holds focus, and a drag over the transcript leaves
 * focus on the transcript, so the drop would otherwise be lost.
 */
export function attachPastedImages(rt: TuiRuntime, text: string): boolean {
    if (rt.composer.onImagePathPaste === undefined) return false;
    const paths = pastedImagePaths(text);
    if (paths.length === 0) return false;
    for (const path of paths) rt.composer.onImagePathPaste(path);
    return true;
}

export function releaseDroppedImage(rt: TuiRuntime, requestId: string): void {
    const release = rt.droppedImageReleases.get(requestId);
    if (release === undefined) return;
    rt.droppedImageReleases.delete(requestId);
    void release();
}
