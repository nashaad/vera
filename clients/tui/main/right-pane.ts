import { MarkdownRenderable, TextRenderable } from "@opentui/core";
import { dirname } from "node:path";
import { requireIdentifiedTuiAgentClient } from "../agent-client.ts";
import { installTuiMarkdownLinkHandlers, openTuiLink } from "../markdown-links.ts";
import { tuiKeyChordLabel } from "../keymap.ts";
import { startTuiNamePrompt } from "../name-prompt.ts";
import { loadTuiRightPaneLayout, restoreTuiRightPaneState, saveTuiRightPaneLayout, snapshotTuiRightPane } from "../right-pane-persistence.ts";
import { collectTuiMarkdownReferences, readTuiMarkdownFile, readTuiSourceFile, resolveTuiLocalFilePath, resolveTuiMarkdownPath, TUI_MARKDOWN_REFERENCE_LIMIT, TUI_MARKDOWN_SCAN_LIMIT } from "../right-pane-documents.ts";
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
import type { TuiRuntime } from "./runtime.ts";

const ENTER_PATH = "\0enter-path";
const persistenceBlocked = new WeakMap<TuiRuntime, string>();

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

function destroyDocument(rt: TuiRuntime): void {
    rt.rightPaneDocumentNode?.destroyRecursively();
    rt.rightPaneDocumentNode = undefined;
}

export function renderRightPaneTabs(rt: TuiRuntime): void {
    const attachments = rt.hostedSidebar.attachments;
    rt.sidebar.setTabs(rt.rightPane.tabs.map((tab) => ({
        ...tab,
        attention: tab.kind === "chat" && attachments.some((item) =>
            item.pane.agentId === tab.agentId && item.pane.state.pendingUiRequest !== undefined),
    })), rt.rightPane.selectedId);
}

export function registerRightPaneChat(rt: TuiRuntime, agentId: string, title: string): void {
    saveScroll(rt);
    const attachment = rt.hostedSidebar.attachments.find((item) => item.pane.agentId === agentId);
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

function showUnavailable(rt: TuiRuntime, message: string): void {
    rt.sidebar.setComposer?.(undefined);
    destroyDocument(rt);
    clearSidebarEntryNodes(rt);
    rt.sidebar.clear();
    setSidebarFocused(rt, false);
    rt.sidebar.open();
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
    rt.sidebar.open();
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
                width: "100%",
                renderBefore() {
                    installTuiMarkdownLinkHandlers(this, openTuiLink, (path) => {
                        if (!selectedDocument(rt, tab.id, generation)) return;
                        return openRightPaneLocalFile(rt, resolveTuiLocalFilePath(path, dirname(tab.path)));
                    });
                },
            })
            : new TextRenderable(rt.renderer, {
                content: text,
                fg: rt.theme.text,
                width: "100%",
                wrapMode: "word",
                selectable: true,
            });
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
        showUnavailable(rt, `Inline image preview is not available in this build. Open this file in an image viewer:\n${tab.path}`);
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
    rt.sidebar.open();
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
    if (rt.rightPane.selectedId === id) return;
    saveScroll(rt);
    if (rt.rightPane.select(id)) {
        persistRightPane(rt);
        showSelected(rt);
    }
}

export function cycleRightPaneTab(rt: TuiRuntime, direction: -1 | 1): void {
    saveScroll(rt);
    if (rt.rightPane.cycle(direction) !== undefined) {
        persistRightPane(rt);
        showSelected(rt);
    }
}

export function toggleRightPaneFocus(rt: TuiRuntime): void {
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
            attachmentLifetime: "durable",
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
    } catch (error) {
        if (!currentRestoredChat(rt, tab, client, generation)) return;
        tab.unavailable = (error instanceof Error ? error.message : String(error)).slice(0, 512);
    } finally {
        tab.restoring = false;
        if (currentRestoredChat(rt, tab, client, generation) && rt.rightPane.selectedId === tab.id) {
            showSelected(rt, rt.sidebar.isFocused());
        }
    }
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
    if (id === undefined) return;
    const wasSelected = id === rt.rightPane.selectedId;
    const tab = rt.rightPane.tabs.find((entry) => entry.id === id);
    if (tab === undefined) return;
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
    if (wasSelected) showSelected(rt);
    else renderRightPaneTabs(rt);
}

export function clearRightPane(rt: TuiRuntime): void {
    rt.sidebar.setComposer?.(undefined);
    for (const tab of rt.rightPane.tabs) {
        if (tab.kind === "chat") closeComposerContext(rt, tab);
    }
    rt.rightPane.clear();
    destroyDocument(rt);
    renderRightPaneTabs(rt);
}

export async function openRightPaneDocument(rt: TuiRuntime, path: string): Promise<void> {
    try {
        const absolute = resolveTuiMarkdownPath(path, rt.client.workspace ?? process.cwd());
        await openRightPaneLocalFile(rt, absolute);
    } catch (error) {
        if (rt.shuttingDown) return;
        rt.state = appendTuiError(rt.state, error instanceof Error ? error.message : String(error));
        renderState(rt);
    }
}

export async function openRightPaneLocalFile(rt: TuiRuntime, path: string): Promise<void> {
    if (rt.shuttingDown) return;
    try {
        const absolute = resolveTuiLocalFilePath(path, rt.client.workspace ?? process.cwd());
        saveScroll(rt);
        if (/\.(?:png|jpe?g|gif|webp)$/i.test(absolute)) rt.rightPane.openImage(absolute);
        else rt.rightPane.openDocument(absolute);
        persistRightPane(rt);
        showSelected(rt);
    } catch (error) {
        rt.state = appendTuiError(rt.state, error instanceof Error ? error.message : String(error));
        renderState(rt);
    }
}

function openPathPrompt(rt: TuiRuntime): void {
    rt.namePrompt = startTuiNamePrompt({ kind: "markdown_path" }, "Path");
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export async function openRightPanePicker(rt: TuiRuntime): Promise<void> {
    if (anyOverlayOpen(rt)) return;
    const workspace = rt.client.workspace ?? process.cwd();
    const generation = rt.clientGeneration;
    const found = new Set<string>();
    let scanned = 0;
    for (let index = rt.state.entries.length - 1; index >= 0 && scanned < TUI_MARKDOWN_SCAN_LIMIT && found.size < TUI_MARKDOWN_REFERENCE_LIMIT; index--) {
        const text = rt.state.entries[index]!.text;
        const part = text.slice(0, TUI_MARKDOWN_SCAN_LIMIT - scanned);
        scanned += part.length;
        for (const path of collectTuiMarkdownReferences(part, workspace)) {
            found.add(path);
            if (found.size >= TUI_MARKDOWN_REFERENCE_LIMIT) break;
        }
    }
    if (found.size === 0) {
        openPathPrompt(rt);
        return;
    }
    const result = await requestExtensionPicker(rt, {
        title: "Open Markdown file",
        subtitle: "Files mentioned in this conversation",
        searchable: true,
        rows: [
            { id: ENTER_PATH, label: "Enter a path", description: "Open another local .md file" },
            ...[...found].map((path) => ({ id: path, label: path })),
        ],
        actions: [{ id: "open", label: "Open", keys: ["enter"] }],
    }, new AbortController().signal);
    if (rt.shuttingDown || rt.clientGeneration !== generation || result.outcome !== "selected") return;
    if (result.rowId === ENTER_PATH) openPathPrompt(rt);
    else await openRightPaneDocument(rt, result.rowId);
}
