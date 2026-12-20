import { MarkdownRenderable } from "@opentui/core";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { requireIdentifiedTuiAgentClient } from "../agent-client.ts";
import { AgentAttachError } from "../../../src/host/attached-client.ts";
import { installTuiMarkdownLinkHandlers, openTuiLink } from "../markdown-links.ts";
import { tuiKeyChordLabel } from "../keymap.ts";
import { startTuiNamePrompt } from "../name-prompt.ts";
import { loadTuiRightPaneLayout, restoreTuiRightPaneState, saveTuiRightPaneLayout, snapshotTuiRightPane } from "../right-pane-persistence.ts";
import { collectTuiLocalFileReferences, readTuiMarkdownFile, readTuiSourceFile, resolveTuiLocalFilePath, TUI_MARKDOWN_REFERENCE_LIMIT, TUI_MARKDOWN_SCAN_LIMIT } from "../right-pane-documents.ts";
import { buildRightPanePicker } from "../right-pane-picker-model.ts";
import { createRightPanePickerView, type RightPanePickerView } from "../right-pane-picker-view.ts";
import type { VeraClientPickerRow } from "../../../src/sdk/extensions.ts";
import type { KeyEvent } from "@opentui/core";
import { appendTuiError } from "../state.ts";
import type { TuiRightPaneChat, TuiRightPaneTab } from "../right-pane-state.ts";
import { rejectPendingExtensionSettingsFor, requestExtensionPicker } from "./extension-bridge.ts";
import { setSidebarFocused } from "./agents-dials.ts";
import { clearSidebarEntryNodes } from "./chrome.ts";
import { focusActiveSurface } from "./focus-switch.ts";
import { syncConfigurationRequiredRequest } from "./provider-forms.ts";
import { anyOverlayOpen, renderState } from "./render-state.ts";
import { rememberOpenPaneGroup, renderSidebarAgent } from "./sidebar-pane.ts";
import { requestAgentSettings } from "./diagnostics-ops.ts";
import { blockQueueRecallDeparture } from "./queue-recall.ts";
import { closeComposerContext, openComposerContext } from "./composer-context.ts";
import { showRightPaneImage } from "./right-pane-image.ts";
import { createTuiSourceView } from "../source-view.ts";
import { newRightPaneChat } from "./right-pane-new-chat.ts";
import { INCLUDED_SIDEBAR_CHAT, isIncludedSidebarChat } from "../../../src/extensions/included-sidebar-chat.ts";
import { renderStatus } from "./render-status.ts";
import { showStatusNotice } from "./notices.ts";
import type { TuiRuntime } from "./runtime.ts";
import { sessionLabel } from "../session-label.ts";

const ENTER_PATH = "\0enter-path";
const persistenceBlocked = new WeakMap<TuiRuntime, string>();
interface OpenPanePicker {
    readonly view: RightPanePickerView;
    readonly wasShown: boolean;
    readonly resolve: (id: string | undefined) => void;
}
const openPickers = new WeakMap<TuiRuntime, OpenPanePicker>();
const pickerRequests = new WeakSet<TuiRuntime>();
const pendingBtwClose = new WeakSet<TuiRuntime>();

export function closeRightPanePicker(rt: TuiRuntime, id?: string): void {
    const picker = openPickers.get(rt);
    if (picker === undefined) return;
    openPickers.delete(rt);
    rt.sidebar.setPicker(undefined);
    picker.view.destroy();
    if (!picker.wasShown && rt.rightPane.selected === undefined) rt.sidebar.close();
    rt.composer.focus();
    rt.renderer.requestRender();
    if (!rt.shuttingDown) renderStatus(rt);
    picker.resolve(id);
}

export function resizeRightPanePicker(rt: TuiRuntime): void {
    const picker = openPickers.get(rt);
    if (picker === undefined) return;
    const bounds = rt.sidebar.pickerBounds();
    if (bounds.width > 0 && bounds.height > 0) picker.view.resize(bounds.width, bounds.height);
}

export function handleRightPanePickerKey(rt: TuiRuntime, key: KeyEvent): boolean {
    const picker = openPickers.get(rt);
    if (picker === undefined) return false;
    if (anyOverlayOpen(rt)) {
        closeRightPanePicker(rt);
        return false;
    }
    if (key.ctrl || key.meta || key.super || key.hyper) return false;
    key.preventDefault();
    key.stopPropagation();
    if (key.name === "escape") closeRightPanePicker(rt);
    else if (key.name === "up" || key.name === "down") picker.view.move(key.name);
    else if (key.name === "return" || key.name === "enter") closeRightPanePicker(rt, picker.view.select());
    else if (key.name === "p") closeRightPanePicker(rt, ENTER_PATH);
    rt.renderer.requestRender();
    return true;
}

function requestRightPanePicker(rt: TuiRuntime, rows: readonly VeraClientPickerRow[], notice?: string): Promise<string | undefined> {
    const wasShown = rt.sidebar.isShown();
    if (!wasShown) rt.sidebar.open();
    if (!rt.sidebar.isShown()) {
        if (!wasShown) rt.sidebar.close();
        return requestExtensionPicker(rt, {
            title: "Open in sidebar", rows, ...(notice === undefined ? {} : { subtitle: notice }),
            actions: [{ id: "open", label: "Open", keys: ["enter"] }],
        }, new AbortController().signal).then((result) => result.outcome === "selected" ? result.rowId : undefined);
    }
    const bounds = rt.sidebar.pickerBounds();
    const view = createRightPanePickerView(rt.renderer, bounds.width || rt.sidebar.width(), bounds.height || Math.max(1, rt.renderer.terminalHeight - 4), notice);
    view.update(rows);
    return new Promise((resolve) => {
        openPickers.set(rt, { view, wasShown, resolve });
        view.surface.onMouseUp = (event) => {
            const id = view.click(event.x - view.surface.x, event.y - view.surface.y);
            event.preventDefault();
            event.stopPropagation();
            if (id !== undefined) closeRightPanePicker(rt, id);
        };
        rt.composer.blur();
        rt.sidebar.setPicker(view.surface);
        renderStatus(rt);
        rt.renderer.requestRender();
    });
}

export function persistRightPane(rt: TuiRuntime): void {
    const agentId = rt.client.agentId;
    if (agentId === undefined || persistenceBlocked.get(rt) === agentId) return;
    try {
        saveTuiRightPaneLayout(agentId, snapshotTuiRightPane(rt.rightPane), rt.rightPaneDirectory);
    } catch (error) {
        rt.state = appendTuiError(rt.state, `Could not save the right pane: ${error instanceof Error ? error.message : String(error)}`);
        renderState(rt);
    }
}

function saveScroll(rt: TuiRuntime): void {
    const tab = rt.rightPane.selected;
    if (tab !== undefined && rt.sidebar.isShown()) tab.scrollTop = rt.sidebar.content.scrollTop;
}

export function hideRightPane(rt: TuiRuntime): void {
    saveScroll(rt);
    closeRightPanePicker(rt);
    rt.rightPane.generation += 1;
    rt.rightPane.documentFocused = false;
    rt.sidebar.setDocumentFocused(false);
    setSidebarFocused(rt, false);
    rt.sidebar.close();
    rt.composer.focus();
    renderState(rt);
}

function destroyDocument(rt: TuiRuntime): void {
    rt.rightPaneDocumentNode?.destroyRecursively();
    rt.rightPaneDocumentNode = undefined;
}

export function renderRightPaneTabs(rt: TuiRuntime): void {
    const attachments = rt.hostedSidebar.attachments;
    rt.sidebar.content.stickyScroll = rt.rightPane.selected?.kind === "chat" || rt.rightPane.selected === undefined;
    rt.sidebar.setTabs(rt.rightPane.tabs.map((tab) => ({
        ...tab,
        attention: tab.kind === "chat" && attachments.some((item) =>
            item.pane.agentId === tab.agentId && item.pane.state.pendingUiRequest !== undefined),
    })), rt.rightPane.selectedId);
}

export function registerRightPaneChat(rt: TuiRuntime, agentId: string, title: string): void {
    saveScroll(rt);
    const attachment = rt.hostedSidebar.attachments.find((item) => item.pane.agentId === agentId);
    const previous = rt.rightPane.tabs.find((item) => item.kind === "chat" && item.agentId === agentId);
    if (attachment !== undefined && isIncludedSidebarChat({ ...attachment, statusLabel: attachment.modeLabel })) {
        title = attachment.pane.client.sessionTitle ?? previous?.title ?? INCLUDED_SIDEBAR_CHAT.emptyTitle;
    }
    const tab = rt.rightPane.openChat(agentId, title, attachment === undefined ? undefined : {
        owner: attachment.owner,
        attachmentLifetime: attachment.attachmentLifetime,
        mention: attachment.mention,
        statusLabel: attachment.modeLabel,
    });
    rt.sidebar.setComposer?.(openComposerContext(rt, tab).composer);
    destroyDocument(rt);
    renderRightPaneTabs(rt);
    persistRightPane(rt);
}

export function updateRightPaneChatTitle(rt: TuiRuntime, client: TuiRuntime["client"], title: string | undefined): void {
    const tab = rt.rightPane.tabs.find((entry) => entry.kind === "chat" && entry.agentId === client.agentId);
    const attachment = rt.hostedSidebar.attachments.find((entry) => entry.pane.client === client);
    if (tab?.kind !== "chat" || attachment === undefined || !isIncludedSidebarChat(tab)) return;
    const next = title?.trim() || INCLUDED_SIDEBAR_CHAT.emptyTitle;
    if (tab.title === next) return;
    tab.title = next;
    renderRightPaneTabs(rt);
    rt.renderer.requestRender();
}

function showUnavailable(rt: TuiRuntime, message: string): void {
    rt.sidebar.setComposer?.(undefined);
    destroyDocument(rt);
    clearSidebarEntryNodes(rt);
    rt.sidebar.clear();
    setSidebarFocused(rt, false);
    if (!rt.sidebar.isShown()) rt.sidebar.open();
    const shortcut = `${tuiKeyChordLabel("open_model_prefix")} then ${tuiKeyChordLabel("model_prefix_tab_retry")}`;
    rt.sidebar.append("Unavailable", `${message}\n\nPress ${shortcut} to retry.`, "notice");
    rt.renderer.requestRender();
}

function selectedDocument(rt: TuiRuntime, id: string, generation: number): boolean {
    return !rt.shuttingDown && rt.rightPane.generation === generation && rt.rightPane.selectedId === id;
}

async function showDocument(rt: TuiRuntime, tab: Extract<TuiRightPaneTab, { kind: "document" }>): Promise<void> {
    const generation = rt.rightPane.generation;
    rt.sidebar.setComposer?.(undefined);
    clearSidebarEntryNodes(rt);
    destroyDocument(rt);
    rt.sidebar.clear();
    setSidebarFocused(rt, false);
    if (!rt.sidebar.isShown()) rt.sidebar.open();
    rt.sidebar.setDocumentFocused(rt.rightPane.documentFocused);
    renderRightPaneTabs(rt);
    try {
        const workspace = rt.client.workspace ?? process.cwd();
        const markdown = /\.md$/i.test(tab.path);
        const text = markdown
            ? await readTuiMarkdownFile(tab.path, workspace)
            : await readTuiSourceFile(tab.path, workspace);
        if (!selectedDocument(rt, tab.id, generation)) return;
        const node = markdown
            ? new MarkdownRenderable(rt.renderer, {
                content: text,
                syntaxStyle: rt.markdownStyle,
                fg: rt.theme.text,
                alignSelf: "stretch",
                marginRight: 1,
                renderBefore() {
                    installTuiMarkdownLinkHandlers(this, openTuiLink, (path) => {
                        if (!selectedDocument(rt, tab.id, generation)) return;
                        return openRightPaneLocalFile(rt, resolveTuiLocalFilePath(path, dirname(tab.path)));
                    });
                },
            })
            : createTuiSourceView(rt.renderer, tab.path, text, rt.markdownStyle, rt.theme);
        tab.unavailable = undefined;
        rt.rightPaneDocumentNode = node;
        rt.sidebar.replaceRendered([{ node, speaker: "document" }]);
        rt.sidebar.content.scrollTo(tab.scrollTop ?? 0);
        rt.renderer.requestRender();
    } catch (error) {
        if (!selectedDocument(rt, tab.id, generation)) return;
        tab.unavailable = (error instanceof Error ? error.message : String(error)).slice(0, 512);
        showUnavailable(rt, tab.unavailable);
    }
}

function showSelected(rt: TuiRuntime, focusChat = true): void {
    const tab = rt.rightPane.selected;
    renderRightPaneTabs(rt);
    if (tab === undefined) {
        rt.sidebar.setComposer?.(undefined);
        destroyDocument(rt);
        clearSidebarEntryNodes(rt);
        rt.sidebar.clear();
        rt.sidebar.close();
        setSidebarFocused(rt, false);
        rt.composer.focus();
        renderState(rt);
        return;
    }
    if (tab.kind === "document") {
        void showDocument(rt, tab);
        return;
    }
    if (tab.kind === "image") {
        void showRightPaneImage(rt, tab);
        return;
    }
    if (!rt.hostedSidebar.attachments.some((item) => item.pane.agentId === tab.agentId)) {
        showUnavailable(rt, tab.restoring ? "Connecting to the conversation..." : tab.unavailable ?? "The conversation is not connected.");
        return;
    }
    destroyDocument(rt);
    clearSidebarEntryNodes(rt);
    rt.sidebar.setDocumentFocused(false);
    const pane = rt.hostedSidebar.select(tab.agentId);
    rt.sidebar.setComposer?.(openComposerContext(rt, tab).composer);
    if (!rt.sidebar.isShown()) rt.sidebar.open();
    rememberOpenPaneGroup(rt);
    setSidebarFocused(rt, focusChat);
    renderSidebarAgent(rt, pane);
    const pendingContent = rt.hostedSidebar.readContent(tab.agentId);
    if (pendingContent !== undefined) {
        if (pendingContent.cleared) rt.sidebar.clear();
        for (const block of pendingContent.blocks) rt.sidebar.append(block.label, block.text, block.speaker);
    }
    if (tab.scrollTop !== undefined) rt.sidebar.content.scrollTo(tab.scrollTop);
    if (focusChat) syncConfigurationRequiredRequest(rt, pane.state.pendingUiRequest, pane.client);
    if (focusChat && pane.state.pendingUiRequest !== undefined) focusActiveSurface(rt);
    else rt.composer.focus();
}

export function selectRightPaneTab(rt: TuiRuntime, id: string): void {
    closeRightPanePicker(rt);
    if (rt.rightPane.selectedId === id) {
        if (!rt.sidebar.isShown()) showSelected(rt);
        return;
    }
    saveScroll(rt);
    if (rt.rightPane.select(id)) {
        persistRightPane(rt);
        showSelected(rt);
    }
}

export function cycleRightPaneTab(rt: TuiRuntime, direction: -1 | 1): void {
    closeRightPanePicker(rt);
    saveScroll(rt);
    const tab = rt.rightPane.cycle(direction);
    if (tab !== undefined) {
        rt.rightPane.documentFocused = tab.kind !== "chat";
        persistRightPane(rt);
        showSelected(rt);
    }
}

export function toggleRightPaneFocus(rt: TuiRuntime): void {
    closeRightPanePicker(rt);
    const tab = rt.rightPane.selected;
    if (tab === undefined || !rt.sidebar.isShown()) return;
    if (tab.kind !== "chat") {
        rt.rightPane.documentFocused = !rt.rightPane.documentFocused;
        setSidebarFocused(rt, false);
        rt.sidebar.setDocumentFocused(rt.rightPane.documentFocused);
    } else if (rt.hostedSidebar.attachments.some((item) => item.pane.agentId === tab.agentId)) {
        setSidebarFocused(rt, !rt.sidebar.isFocused());
    }
    rt.composer.focus();
    renderState(rt);
}

function currentRestoredChat(rt: TuiRuntime, tab: TuiRightPaneChat, client: TuiRuntime["client"], generation: number): boolean {
    return !rt.shuttingDown && rt.client === client && rt.clientGeneration === generation && rt.rightPane.tabs.includes(tab);
}

async function restoreRightPaneChat(rt: TuiRuntime, tab: TuiRightPaneChat): Promise<void> {
    if (tab.restoring || rt.hostedSidebar.attachments.some((item) => item.pane.agentId === tab.agentId)) return;
    const client = rt.client;
    const generation = rt.clientGeneration;
    tab.restoring = true;
    tab.unavailable = undefined;
    if (rt.rightPane.selectedId === tab.id) showSelected(rt, false);
    try {
        if (rt.dependencies.attachAgent === undefined) throw new Error("Attaching conversations is unavailable");
        const next = requireIdentifiedTuiAgentClient(await rt.dependencies.attachAgent(tab.agentId));
        if (!currentRestoredChat(rt, tab, client, generation)) {
            await next.detach().catch(() => next.close());
            return;
        }
        if (next.agentId !== tab.agentId) {
            await next.detach().catch(() => next.close());
            throw new Error("The attached conversation did not match the saved tab");
        }
        await rt.hostedSidebar.adopt({
            extensionId: tab.owner,
            client: next,
            replaceOwner: true,
            mention: tab.mention,
            statusLabel: tab.statusLabel,
            attachmentLifetime: tab.attachmentLifetime,
            select: false,
            activate(pane) {
                if (!currentRestoredChat(rt, tab, client, generation)) throw new Error("The right pane changed");
                pane.start();
                requestAgentSettings(rt, pane.client);
            },
        });
        if (!currentRestoredChat(rt, tab, client, generation)) {
            const held = rt.hostedSidebar.attachments.find((item) => item.pane.agentId === tab.agentId);
            if (held?.pane.client === next) {
                const attached = rt.hostedSidebar.releaseById(tab.agentId, tab.owner);
                if (attached !== undefined) await attached.detach().catch(() => attached.close());
            }
            return;
        }
        tab.unavailable = undefined;
        updateRightPaneChatTitle(rt, next, next.sessionTitle);
    } catch (error) {
        if (!currentRestoredChat(rt, tab, client, generation)) return;
        if (isDeletedSideChat(tab, error)) {
            removeRightPaneTab(rt, tab);
            return;
        }
        tab.unavailable = (error instanceof Error ? error.message : String(error)).slice(0, 512);
    } finally {
        tab.restoring = false;
        if (currentRestoredChat(rt, tab, client, generation) && rt.rightPane.selectedId === tab.id && rt.sidebar.isShown()) {
            showSelected(rt, rt.sidebar.isFocused());
        }
    }
}

function isDeletedSideChat(tab: TuiRightPaneChat, error: unknown): boolean {
    return isIncludedSidebarChat(tab) && error instanceof AgentAttachError && error.reason === "not_found";
}

export async function restoreRightPane(rt: TuiRuntime): Promise<void> {
    const agentId = rt.client.agentId;
    if (agentId === undefined || rt.rightPane.tabs.length !== 0) return;
    let layout;
    try {
        layout = loadTuiRightPaneLayout(agentId, rt.rightPaneDirectory);
        if (layout === undefined) {
            const legacy = rt.hostedPanePersistence.loadLegacy(agentId);
            if (legacy !== undefined) {
                layout = { tabs: [{
                    kind: "chat" as const,
                    agentId: legacy.sidebarAgentId,
                    owner: legacy.owner,
                    ...(legacy.mention === undefined ? {} : { mention: legacy.mention }),
                    ...(legacy.statusLabel === undefined ? {} : { statusLabel: legacy.statusLabel }),
                }], selectedId: `chat:${legacy.sidebarAgentId}` };
            }
        }
        if (layout === undefined) return;
        persistenceBlocked.delete(rt);
        restoreTuiRightPaneState(rt.rightPane, layout);
        persistRightPane(rt);
    } catch (error) {
        persistenceBlocked.set(rt, agentId);
        rt.state = appendTuiError(rt.state, `Could not restore the right pane: ${error instanceof Error ? error.message : String(error)}`);
        renderState(rt);
        return;
    }
    showSelected(rt, false);
    const chats = rt.rightPane.tabs.filter((tab): tab is TuiRightPaneChat => tab.kind === "chat");
    await Promise.all(chats.map((tab) => restoreRightPaneChat(rt, tab)));
}

export function retryRightPaneTab(rt: TuiRuntime): void {
    const tab = rt.rightPane.selected;
    if (tab?.kind === "chat") void restoreRightPaneChat(rt, tab);
    else if (tab?.kind === "document") void showDocument(rt, tab);
    else if (tab?.kind === "image") showSelected(rt, false);
}

export function closeRightPaneTab(rt: TuiRuntime, id = rt.rightPane.selectedId): void {
    closeRightPanePicker(rt);
    if (id === undefined) return;
    const tab = rt.rightPane.tabs.find((entry) => entry.id === id);
    if (tab === undefined) return;
    if (tab.kind === "chat" && isIncludedSidebarChat(tab)) {
        if (pendingBtwClose.has(rt)) return;
        const target = rt.hostedSidebar.attachments.find((item) => item.pane.agentId === tab.agentId);
        if (target !== undefined && blockQueueRecallDeparture(rt, [target.pane.client])) return;
        pendingBtwClose.add(rt);
        void confirmAndCloseBtw(rt, tab).finally(() => pendingBtwClose.delete(rt));
        return;
    }
    removeRightPaneTab(rt, tab);
}

export async function confirmAndCloseBtw(
    rt: TuiRuntime,
    tab: TuiRightPaneChat,
    requestPicker = requestExtensionPicker,
): Promise<void> {
    const source = rt.client;
    const generation = rt.clientGeneration;
    const current = (): boolean => !rt.shuttingDown && rt.client === source && rt.clientGeneration === generation
        && rt.rightPane.tabs.includes(tab);
    try {
        if (tab.agentId === source.agentId) throw new Error("The primary conversation cannot be ended here");
        const result = await requestPicker(rt, {
            title: "End this BTW chat?",
            subtitle: `${tab.title} · The transcript will be moved to the Trash.`,
            selectedId: "cancel",
            rows: [{ id: "cancel", label: "Cancel" }, { id: "end", label: "End BTW chat" }],
            actions: [{ id: "select", label: "Select", keys: ["enter"] }],
        }, new AbortController().signal);
        if (result.outcome !== "selected" || result.rowId !== "end" || !current()) return;
        const target = rt.hostedSidebar.attachments.find((item) => item.pane.agentId === tab.agentId);
        if (target !== undefined && blockQueueRecallDeparture(rt, [target.pane.client])) return;
        if (rt.dependencies.trashSession === undefined) throw new Error("Reconnect to the host and try again");
        const trashed = await rt.dependencies.trashSession(tab.agentId, true);
        if (!current()) return;
        if (trashed.status === "rejected" && trashed.reason !== "not_found") throw new Error(`The host refused the request (${trashed.reason}). Reconnect and try again`);
        removeRightPaneTab(rt, tab);
    } catch (error) {
        if (!current()) return;
        const message = `${tab.title}: ${error instanceof Error ? error.message : String(error)}. Try again.`;
        rt.state = appendTuiError(rt.state, `Could not end BTW chat: ${message}`);
        renderState(rt);
        await requestPicker(rt, {
            title: "Could not end BTW chat",
            subtitle: message,
            selectedId: "ok",
            rows: [{ id: "ok", label: "OK" }],
            actions: [{ id: "select", label: "Select", keys: ["enter"] }],
        }, new AbortController().signal).catch(() => undefined);
    }
}

function removeRightPaneTab(rt: TuiRuntime, tab: TuiRightPaneTab): void {
    const id = tab.id;
    const wasSelected = id === rt.rightPane.selectedId;
    if (tab.kind === "chat") {
        const target = rt.hostedSidebar.attachments.find((item) => item.pane.agentId === tab.agentId);
        if (target !== undefined && blockQueueRecallDeparture(rt, [target.pane.client])) return;
        if (wasSelected) rt.sidebar.setComposer?.(undefined);
        closeComposerContext(rt, tab);
        rt.hostedPanePersistence.forgetPair(rt.client.agentId, tab.agentId);
        const attached = rt.hostedSidebar.releaseById(tab.agentId);
        if (attached !== undefined) {
            rejectPendingExtensionSettingsFor(rt, attached.client, new Error("The sidebar agent closed"));
            void attached.detach().catch(() => attached.close());
        }
    }
    rt.rightPane.remove(id);
    persistRightPane(rt);
    if (wasSelected && rt.sidebar.isShown()) showSelected(rt);
    else renderRightPaneTabs(rt);
}

export function clearRightPane(rt: TuiRuntime): void {
    closeRightPanePicker(rt);
    rt.sidebar.setComposer?.(undefined);
    for (const tab of rt.rightPane.tabs) {
        if (tab.kind === "chat") closeComposerContext(rt, tab);
    }
    rt.rightPane.clear();
    destroyDocument(rt);
    renderRightPaneTabs(rt);
}

export async function openRightPaneLocalFile(rt: TuiRuntime, path: string): Promise<void> {
    if (rt.shuttingDown) return;
    closeRightPanePicker(rt);
    try {
        await displayRightPaneFile(rt, path, true);
    } catch (error) {
        rt.state = appendTuiError(rt.state, error instanceof Error ? error.message : String(error));
        renderState(rt);
    }
}

export async function displayRightPaneFile(rt: TuiRuntime, path: string, focus = false): Promise<boolean> {
    const absolute = resolveTuiLocalFilePath(path, rt.client.workspace ?? process.cwd());
    saveScroll(rt);
    const tab = /\.(?:png|jpe?g|gif|webp)$/i.test(absolute)
        ? rt.rightPane.openImage(absolute)
        : rt.rightPane.openDocument(absolute);
    rt.rightPane.documentFocused = focus;
    persistRightPane(rt);
    renderRightPaneTabs(rt);
    if (tab.kind === "image") await showRightPaneImage(rt, tab);
    else await showDocument(rt, tab);
    return !rt.shuttingDown && rt.rightPane.selected === tab && rt.sidebar.isShown()
        && !tab.unavailable && rt.rightPaneDocumentNode !== undefined;
}

function openPathPrompt(rt: TuiRuntime): void {
    rt.namePrompt = startTuiNamePrompt({ kind: "local_file_path" }, "Path");
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export async function openRightPanePicker(rt: TuiRuntime): Promise<void> {
    if (anyOverlayOpen(rt) || pickerRequests.has(rt)) return;
    pickerRequests.add(rt);
    try {
        await runRightPanePicker(rt);
    } finally {
        pickerRequests.delete(rt);
    }
}

async function runRightPanePicker(rt: TuiRuntime): Promise<void> {
    const workspace = rt.client.workspace ?? process.cwd();
    const generation = rt.clientGeneration;
    const found = new Set<string>();
    let scanned = 0;
    for (let index = rt.state.entries.length - 1; index >= 0 && scanned < TUI_MARKDOWN_SCAN_LIMIT && found.size < TUI_MARKDOWN_REFERENCE_LIMIT; index--) {
        const text = rt.state.entries[index]!.text;
        const part = text.slice(0, TUI_MARKDOWN_SCAN_LIMIT - scanned);
        scanned += part.length;
        for (const path of collectTuiLocalFileReferences(part, workspace)) {
            found.add(path);
            if (found.size >= TUI_MARKDOWN_REFERENCE_LIMIT) break;
        }
    }
    const files = await Promise.all([...found].map(async (path) => {
        try { return (await stat(path)).isFile() ? path : undefined; }
        catch { return undefined; }
    }));
    let sessions: Awaited<ReturnType<NonNullable<TuiRuntime["dependencies"]["listSessionPage"]>>>["agents"] = [];
    let moreSessions = false;
    try {
        const page = await rt.dependencies.listSessionPage?.({ limit: 100, order: "recent" });
        sessions = page?.agents ?? [];
        moreSessions = page?.nextCursor !== undefined;
    } catch (error) {
        if (!rt.shuttingDown && rt.clientGeneration === generation) {
            rt.state = appendTuiError(rt.state, `Could not list conversations: ${error instanceof Error ? error.message : String(error)}`);
            renderState(rt);
        }
    }
    if (rt.shuttingDown || rt.clientGeneration !== generation) return;
    const primary = rt.client.agentId;
    const hasBtw = rt.clientExtensionRegistry?.commands().some((command) => command.name === INCLUDED_SIDEBAR_CHAT.command && command.source === INCLUDED_SIDEBAR_CHAT.owner) === true;
    const canStartBtw = primary !== undefined && primary.length > 0 && !rt.client.home;
    const project = (agent: typeof sessions[number]) => ({ id: agent.id, title: agent.title, handle: agent.name, description: agent.status });
    const model = buildRightPanePicker({
        sideChats: sessions.filter((agent) => primary !== undefined && agent.forked_from === primary && agent.parent_id === undefined).map(project),
        subagents: sessions.filter((agent) => primary !== undefined && agent.parent_id === primary).map(project),
        workspace,
        files: files.filter((path) => path !== undefined),
        newChatAvailable: hasBtw && canStartBtw,
    });
    const rows = [...model.request.rows, { id: ENTER_PATH, label: "Enter a path", description: "Open another local file" }];
    if (moreSessions) showStatusNotice(rt, "Sidebar lists related conversations from the 100 most recent");
    const selected = await requestRightPanePicker(rt, rows, hasBtw && !canStartBtw
        ? "You can start a BTW after your first message in the main chat." : undefined);
    if (rt.shuttingDown || rt.clientGeneration !== generation || selected === undefined) return;
    if (selected === ENTER_PATH) { openPathPrompt(rt); return; }
    const target = model.targets.get(selected);
    if (target === undefined) return;
    if (target.kind === "file") { await openRightPaneLocalFile(rt, target.path); return; }
    if (target.kind === "new-chat") {
        const registry = rt.clientExtensionRegistry;
        if (!registry?.commands().some((command) => command.name === INCLUDED_SIDEBAR_CHAT.command && command.source === INCLUDED_SIDEBAR_CHAT.owner)) {
            showStatusNotice(rt, "Enable the BTW extension to create a BTW chat");
            return;
        }
        const paneGeneration = rt.rightPane.generation;
        const created = await newRightPaneChat(rt, {
            activate(pane) { pane.start(); requestAgentSettings(rt, pane.client); },
            present(id) {
                const changed = rt.rightPane.generation !== paneGeneration;
                const selectedId = rt.rightPane.selectedId;
                registerRightPaneChat(rt, id, INCLUDED_SIDEBAR_CHAT.emptyTitle);
                if (changed) {
                    if (selectedId === undefined) rt.rightPane.selectedId = undefined;
                    else rt.rightPane.select(selectedId);
                    const selected = rt.rightPane.selected;
                    rt.sidebar.setComposer?.(selected?.kind === "chat" ? openComposerContext(rt, selected).composer : undefined);
                    renderRightPaneTabs(rt);
                    persistRightPane(rt);
                } else {
                    showSelected(rt);
                }
            },
        });
        if (created.outcome === "failed" && !rt.shuttingDown && rt.clientGeneration === generation) {
            rt.state = appendTuiError(rt.state, created.message);
            renderState(rt);
        } else if (created.outcome === "opened" && !rt.shuttingDown && rt.clientGeneration === generation
            && rt.rightPane.selected?.kind === "chat" && rt.rightPane.selected.agentId === created.agentId && rt.sidebar.isShown()) {
            try {
                await registry.invokeCommand(INCLUDED_SIDEBAR_CHAT.command, "", workspace);
            } catch (error) {
                rt.state = appendTuiError(rt.state, `BTW chat ${created.agentId} opened, but its extension could not activate: ${error instanceof Error ? error.message : String(error)}`);
                renderState(rt);
            }
        }
        return;
    }
    try {
        saveScroll(rt);
        const item = sessions.find((agent) => agent.id === target.id);
        const tab = rt.rightPane.openChat(target.id, sessionLabel({ title: item?.title, handle: item?.name, id: target.id }));
        persistRightPane(rt);
        showSelected(rt);
        if (!rt.hostedSidebar.attachments.some((attachment) => attachment.pane.agentId === target.id)) {
            await restoreRightPaneChat(rt, tab);
            if (!rt.shuttingDown && rt.clientGeneration === generation && rt.rightPane.selectedId === tab.id && rt.sidebar.isShown()
                && rt.hostedSidebar.attachments.some((attachment) => attachment.pane.agentId === target.id)) {
                showSelected(rt);
            }
        }
    } catch (error) {
        rt.state = appendTuiError(rt.state, error instanceof Error ? error.message : String(error));
        renderState(rt);
    }
}
