import { syntaxTree } from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { refreshImageSources } from "../../../packages/notes/src/index.ts";
import { decodeTablePipes } from "../../../packages/notes/src/table-escaping.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import type { VeraAnnexContextItem, VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { LINK_INDEX_EXPORT_MESSAGE } from "../block-frontmatter.ts";
import { blockAt, blocks, mapBlock } from "../blocks.ts";
import { noteChanges, refineNoteChanges } from "../changes.ts";
import type { ConflictChoice, NoteConflict, NoteConflictUpdate, NoteMark } from "../types.ts";
import { type NoteContent, NotesApi, NotesApiError, NotesOfflineError, NotesRequestError, OFFLINE_MESSAGE } from "./api.ts";
import { saveErrorMessage } from "./save-error.ts";
import { ConflictBuffer, UNTRACKED_CONFLICT_MESSAGE, UntrackedConflictError, type LiveConflict } from "./conflict-buffer.ts";
import { createConflictBoxes, type ConflictBox } from "./conflict-boxes.ts";
import { canResolveConflict, draftText, placeConflict, type LoadedConflict } from "./conflict-placement.ts";
import { prepareConflictSave, type ConflictSaveSnapshot } from "./conflict-save.ts";
import { showContextMenu } from "./context-menu.ts";
import { lines } from "../core/diff.ts";
import { escapeWikiTitle } from "../link-target.ts";
import { createDraftChips } from "./draft-chips.ts";
import { EditorBuffer } from "./editor-buffer.ts";
import { HistoryView } from "./history-view.ts";
import { headingLine } from "./heading.ts";
import { NoteLinks, type OpenLink } from "./links.ts";
import { imageEmbed, imageResolver } from "./image-view.ts";
import type { ImportFiles } from "./import-files.ts";
import { PollLoop, type PollLoopOptions, type PollRequest } from "./poll-loop.ts";
import { addRemoteMarks, remoteMarks, remoteMarksChanged } from "./remote-marks.ts";
import { applyPatch, SaveLoop, type SaveStatus } from "./save-loop.ts";
import { sourceChangeSet } from "./source-change-set.ts";
import { TitleFocus } from "./title-focus.ts";
import { uploadPicker, type UploadPicker } from "./upload-picker.ts";

export interface NoteViewOptions {
    readonly pollTiming?: Pick<PollLoopOptions, "now" | "setTimer" | "clearTimer">;
    readonly initialConflicts?: readonly LoadedConflict[];
    readonly initialImageVersion?: number;
    readonly open?: OpenLink;
    readonly restored?: OpenLink;
}

interface PendingLinkClick {
    position: number;
    doc: EditorState["doc"];
}

interface ConflictRecovery {
    readonly expected: string;
    readonly newIds: readonly number[];
    readonly excludeId?: number;
}

let tabInstance = 0;

export class NoteView {
    readonly element: HTMLElement;
    private readonly title: HTMLInputElement;
    private readonly titleFocus: TitleFocus;
    private readonly status: HTMLElement;
    private readonly contextNotice: HTMLElement;
    private readonly uploadWarnings: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly copyNotice: HTMLElement;
    private readonly stopDraftChips: () => void;
    private readonly uploadControls: UploadPicker;
    private readonly buffer: EditorBuffer;
    private readonly conflicts = new ConflictBuffer();
    private readonly conflictBoxes = createConflictBoxes((id, choice, text) => void this.chooseConflict(id, choice, text), (id, text) => {
        this.conflictEpoch++;
        if (text === undefined) this.editDrafts.delete(id);
        else this.editDrafts.set(id, text);
        this.refreshSettledStatus();
        if (this.recoveryFailed !== undefined) this.pauseLiveUpdates();
    });
    private readonly editability = new Compartment();
    private readonly rows = new Map<number, LoadedConflict>();
    private readonly knownConflictIds = new Set<number>();
    private readonly savedDrafts = new Map<number, string>();
    private readonly editDrafts = new Map<number, string>();
    private readonly refusals = new Map<number, ConflictBox["refusal"]>();
    private renderQueued = false;
    private saveStatus: SaveStatus = "saved";
    private visibleConflictCount = 0;
    private choosing = false;
    private readonly saver: SaveLoop<ConflictSaveSnapshot>;
    private readonly links: NoteLinks;
    private closeContextMenu: ((focus?: boolean) => void) | undefined;
    private readonly poller: PollLoop;
    private stopped = false;
    private suspended = false;
    private paneVisible = typeof IntersectionObserver === "undefined";
    private liveError = false;
    private applyingRemote = false;
    private applyingChoice = false;
    private recovering = false;
    private recoveryFailed: ConflictRecovery | undefined;
    private oversizedDraft = false;
    private savedTitle: string;
    private titleEpoch = 0;
    private titleEditVersion = 0;
    private leavingTitle: string | undefined;
    private renaming: Promise<boolean> | undefined;
    private imageVersion = 0;
    private observedImageVersion = 0;
    private observedConflictVersion: string | undefined;
    private conflictRefreshIncomplete = false;
    private conflictEpoch = 0;
    private conflictRefreshSequence = 0;
    private busy = false;
    private readonly editor: HTMLElement;
    private readonly tabs = document.createElement("div");
    private readonly noteTab: HTMLButtonElement;
    private readonly historyTab: HTMLButtonElement;
    private readonly revision: HTMLElement;
    private readonly noteBody: HTMLElement;
    private readonly historyPanel: HTMLElement;
    private historyGeneration = 0;
    private history: HistoryView | undefined;
    private transition: Promise<void> | undefined;
    private destroyed = false;

    constructor(
        private readonly api: NotesApi,
        readonly id: string,
        note: NoteContent,
        private readonly onRename: () => void,
        private readonly desktop: VeraAnnexDesktopContext,
        options: NoteViewOptions = {},
    ) {
        this.savedTitle = note.title;
        this.imageVersion = options.initialImageVersion ?? 0;
        this.observedImageVersion = this.imageVersion;
        this.element = document.createElement("section");
        this.element.className = "notes-editor";
        this.element.setAttribute("aria-label", "Open note");
        const head = document.createElement("div");
        head.className = "notes-editor-head";
        this.title = document.createElement("input");
        this.title.className = "notes-title";
        this.title.setAttribute("aria-label", "Note title");
        this.title.value = note.title;
        this.titleFocus = new TitleFocus(this.title);
        this.title.addEventListener("input", () => { this.titleEditVersion++; });
        this.title.addEventListener("change", () => void this.saveTitle());
        this.title.addEventListener("keydown", (event) => {
            if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
            event.preventDefault();
            if (event.key === "Escape") this.title.value = this.savedTitle;
            else void this.saveTitle();
            this.focusNoteContent();
        });
        this.status = document.createElement("span");
        this.status.className = "notes-status";
        this.status.setAttribute("aria-live", "polite");
        this.status.textContent = "Saved";
        head.append(this.title, this.status);
        const chips = createDraftChips(this.desktop, () => this.currentTitle());
        this.stopDraftChips = chips.destroy;
        this.contextNotice = document.createElement("p");
        this.contextNotice.className = "notes-context-notice";
        this.contextNotice.setAttribute("role", "status");
        this.contextNotice.hidden = true;
        this.notice = document.createElement("div");
        this.notice.hidden = true;
        this.notice.className = "notes-notice";
        this.notice.setAttribute("role", "status");
        this.copyNotice = document.createElement("div");
        this.copyNotice.hidden = true;
        this.copyNotice.className = "notes-notice notes-copy-notice";
        this.copyNotice.setAttribute("role", "status");
        this.uploadWarnings = document.createElement("div");
        this.uploadWarnings.className = "notes-upload-warnings";
        this.uploadWarnings.setAttribute("role", "status");
        this.uploadWarnings.hidden = true;
        const actions = document.createElement("div");
        actions.className = "notes-editor-actions";
        const exportButton = document.createElement("button");
        exportButton.type = "button";
        exportButton.setAttribute("role", "menuitem");
        exportButton.textContent = "Export";
        exportButton.addEventListener("click", () => this.export());
        const backlinksAction = document.createElement("button");
        backlinksAction.type = "button";
        backlinksAction.setAttribute("role", "menuitem");
        backlinksAction.textContent = "Backlinks";
        backlinksAction.setAttribute("aria-expanded", "false");
        backlinksAction.addEventListener("click", () => {
            const visible = !this.links.backlinks.isConnected;
            if (visible) this.noteBody.append(this.links.backlinks);
            else this.links.backlinks.remove();
            backlinksAction.setAttribute("aria-expanded", String(visible));
        });
        const historyAction = document.createElement("button");
        historyAction.type = "button";
        historyAction.textContent = "History";
        historyAction.setAttribute("role", "menuitem");
        historyAction.addEventListener("click", () => void this.showHistory());
        this.uploadControls = uploadPicker({
            menuLabel: "More",
            icon: "more",
            filesLabel: "Upload files into this note",
            folderLabel: "Upload folder into this note",
            extraItems: [exportButton, backlinksAction, historyAction],
            upload: files => this.upload(files),
            onCancel: () => this.restoreTitleFocus(),
            onError: error => {
                this.showOperationError("Upload failed", error);
                this.restoreTitleFocus();
            },
        });
        actions.append(this.uploadControls.element);
        head.append(actions);
        const tabs = this.tabs;
        tabs.hidden = true;
        tabs.className = "notes-tabs";
        tabs.setAttribute("role", "tablist");
        tabs.setAttribute("aria-label", "Note views");
        const tabId = `notes-view-${++tabInstance}`;
        this.noteTab = document.createElement("button");
        this.noteTab.type = "button";
        this.noteTab.textContent = "Note";
        this.noteTab.setAttribute("aria-current", "true");
        this.historyTab = document.createElement("button");
        this.historyTab.type = "button";
        this.historyTab.textContent = "History";
        this.noteTab.id = `${tabId}-note-tab`;
        this.historyTab.id = `${tabId}-history-tab`;
        for (const [tab, panel] of [[this.noteTab, `${tabId}-note-panel`], [this.historyTab, `${tabId}-history-panel`]] as const) {
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-controls", panel);
        }
        this.noteTab.setAttribute("aria-selected", "true");
        this.historyTab.setAttribute("aria-selected", "false");
        this.historyTab.tabIndex = -1;
        tabs.addEventListener("keydown", event => {
            if (event.target !== this.noteTab && event.target !== this.historyTab) return;
            let target: HTMLButtonElement;
            if (event.key === "Home") target = this.noteTab;
            else if (event.key === "End") target = this.historyTab;
            else if (event.key === "ArrowLeft" || event.key === "ArrowRight") target = event.target === this.noteTab ? this.historyTab : this.noteTab;
            else return;
            event.preventDefault();
            target.focus();
            target.click();
        });
        this.noteTab.addEventListener("click", () => this.showNote());
        this.historyTab.addEventListener("click", () => void this.showHistory());
        this.revision = document.createElement("span");
        this.revision.className = "notes-revision";
        this.revision.textContent = `rev ${note.rev}`;
        tabs.append(this.noteTab, this.historyTab, this.revision);
        this.noteBody = document.createElement("div");
        this.noteBody.className = "notes-note-body";
        this.noteBody.id = `${tabId}-note-panel`;
        this.noteBody.setAttribute("role", "tabpanel");
        this.noteBody.setAttribute("aria-labelledby", this.noteTab.id);
        this.historyPanel = document.createElement("div");
        this.historyPanel.className = "notes-history-panel";
        this.historyPanel.id = `${tabId}-history-panel`;
        this.historyPanel.setAttribute("role", "tabpanel");
        this.historyPanel.setAttribute("aria-labelledby", this.historyTab.id);
        this.historyPanel.hidden = true;
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor-content";
        this.element.append(tabs, head, chips.element, this.contextNotice, this.uploadWarnings, this.notice, this.copyNotice, this.noteBody, this.historyPanel);
        this.noteBody.append(this.editor);
        this.editor.addEventListener("paste", event => {
            const clipboard = event.clipboardData;
            if (!clipboard || clipboard.getData("text/plain")) return;
            const hasImage = Array.from(clipboard.items).some(item => item.kind === "file" && item.type.startsWith("image/"))
                || Array.from(clipboard.files).some(file => file.type.startsWith("image/"));
            if (!hasImage) return;
            const html = clipboard.getData("text/html");
            if (html) {
                const template = document.createElement("template");
                template.innerHTML = html;
                if (template.content.textContent?.trim()) return;
            }
            event.preventDefault();
            event.stopPropagation();
            this.showMessage("Images can't be pasted yet. Use Upload to add an image.");
        }, { capture: true });
        const open = options.open ?? (() => {});
        this.links = new NoteLinks(api, id, open, message => this.showMessage(message, true), () => this.flush(), options.restored ?? open,
            (target, blockId) => this.restoreParagraph(target, blockId));
        this.noteBody.before(this.links.followNotice);

        const resolve = imageResolver(this.api, this.id, () => this.imageVersion);
        const resolveImageEmbed = imageEmbed();
        this.buffer = new EditorBuffer(
            this.editor,
            note.text,
            () => {
                this.links.clearFollowNotice();
                if (!this.recovering) this.saver.changed();
                if (this.rows.size > 0) this.renderConflicts();
            },
            undefined,
            [remoteMarks, this.conflictBoxes.extension, Prec.high(this.editability.of(editable(true))), EditorView.updateListener.of(update => {
                if (remoteMarksChanged(update.startState, update.state)) {
                    queueMicrotask(() => { if (!this.stopped) refreshImageSources(update.view); });
                }
            })],
            {
                onSourceTransaction: (changes, oldText) => {
                    if (this.rows.size > 0) this.mapUntracked(changes, oldText.length);
                    if (this.applyingRemote) return;
                    this.conflictEpoch++;
                    if (this.recoveryFailed !== undefined) {
                        this.pauseLiveUpdates();
                        return;
                    }
                    const wasPaused = this.conflicts.isPaused();
                    this.conflicts.map(changes, oldText);
                    if (!wasPaused && this.conflicts.isPaused()) {
                        const request = { expected: this.saver.snapshot().text, newIds: [] };
                        if (this.recoveryIsDurable(request)) void this.recoverStored(request);
                        else {
                            this.saver.changed();
                            this.renderConflicts();
                        }
                    }
                },
                imageResolver: resolve,
                resolveImageEmbed,
                imageVersion: () => this.imageVersion,
                resolveEmbed: target => this.links.embed(target),
                keepSource: (from, to) => {
                    const view = this.buffer?.view;
                    if (view === undefined) return false;
                    const end = Math.min(to, view.state.doc.length);
                    const start = Math.min(from, end);
                    return this.conflictBoxes.intersects(view, start, end);
                },
            },
        );
        this.buffer.view.contentDOM.setAttribute("aria-label", "Note text");
        let pendingLinkClick: PendingLinkClick | null = null;
        this.buffer.view.contentDOM.addEventListener("mousedown", (event) => {
            pendingLinkClick = null;
            const mac = /^Mac/i.test(navigator.platform);
            if (event.button !== 0 || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey)) return;
            const position = this.eventPosition(event);
            if (position !== null) pendingLinkClick = { position, doc: this.buffer.view.state.doc };
        }, { capture: true });
        this.buffer.view.contentDOM.addEventListener("click", (event) => {
            const pending = pendingLinkClick;
            pendingLinkClick = null;
            const mac = /^Mac/i.test(navigator.platform);
            if (event.button !== 0 || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey)) return;
            if (event.target instanceof Element && event.target.tagName === "INPUT" && event.target.classList.contains("cm-note-table-input")) {
                const input = event.target as HTMLInputElement;
                const position = input.selectionStart ?? 0;
                for (const match of input.value.matchAll(/(?<!!)\[\[((?:\\.|[^\\\]\r\n])+)\]\]/g)) {
                    if (position >= match.index! && position <= match.index! + match[0].length && match[1]) {
                        let slashes = 0;
                        for (let index = match.index! - 1; index >= 0 && input.value[index] === "\\"; index--) slashes++;
                        if (slashes % 2 !== 0) return;
                        event.preventDefault();
                        this.links.follow(match[1]);
                        return;
                    }
                }
                return;
            }
            const position = pending?.doc === this.buffer.view.state.doc
                ? pending.position
                : this.eventPosition(event);
            if (position === null) return;
            const line = this.buffer.view.state.doc.lineAt(position);
            for (const match of line.text.matchAll(/(?<!!)\[\[((?:\\.|[^\\\]\r\n])+)\]\]/g)) {
                const start = line.from + match.index!;
                if (position >= start && position <= start + match[0].length && match[1]) {
                    let node = syntaxTree(this.buffer.view.state).resolveInner(start, 1);
                    let inTableCell = false;
                    while (node.parent && !["FencedCode", "CodeBlock", "InlineCode", "Link", "Image"].includes(node.name)) {
                        if (node.name === "TableCell") inTableCell = true;
                        node = node.parent;
                    }
                    if (["FencedCode", "CodeBlock", "InlineCode", "Link", "Image"].includes(node.name)) return;
                    if (line.text[match.index! + match[0].length] === "(") return;
                    let slashes = 0;
                    for (let index = match.index! - 1; index >= 0 && line.text[index] === "\\"; index--) slashes++;
                    if (slashes % 2 !== 0) return;
                    event.preventDefault();
                    this.links.follow(inTableCell || (event.target instanceof Element && event.target.closest(".cm-note-table-grid"))
                        ? decodeTablePipes(match[1]) : match[1]);
                    break;
                }
            }
        });
        this.saver = new SaveLoop<ConflictSaveSnapshot>({
            rev: note.rev,
            text: note.text,
            buffer: this.buffer,
            save: (rev, text, updates, editor, signal) => this.api.save(this.id, rev, text, updates, editor, signal),
            saveLeaving: (rev, leaving, updates, editor, signal) => this.api.saveLeaving(this.id, rev, leaving, updates, editor, signal),
            prepareText: () => this.conflicts.project(this.buffer.getText()),
            prepareUpdates: () => this.pendingConflictUpdates(),
            onUpdatesSaved: (updates, rejected) => this.acknowledgeUpdates(updates, rejected),
            onUpdatesSettled: async () => { await this.refreshConflictMetadata(); },
            blockedReason: () => this.conflicts.isPaused() ? UNTRACKED_CONFLICT_MESSAGE
                : this.recovering ? "Refreshing the note."
                    : this.recoveryFailed !== undefined ? "Could not refresh the note. Please try again." : undefined,
            unsavedReason: () => this.oversizedDraft ? "Conflict draft exceeds 1 MiB. Shorten it to save." : undefined,
            captureSave: (sent): ConflictSaveSnapshot => {
                const conflicts = this.conflicts.list(this.buffer.sourceText());
                return { text: conflicts.length === 0 ? sent : this.buffer.getText(), conflicts };
            },
            applySaveResult: (sent, saved, patch, rows, rejected, mergeBase, mergeHead, context) =>
                this.applySaveResult(sent, saved, patch, rows, rejected, mergeBase, mergeHead, context),
            recoverSaveResult: (error, sent, rows) => error instanceof UntrackedConflictError
                ? this.recoverStored({ expected: sent, newIds: rows.map(row => row.id) }) : Promise.resolve(false),
            onSaved: (_base, rev) => {
                this.conflictEpoch++;
                this.updateRevision(rev);
                void this.refreshRefusals();
                for (const id of this.knownConflictIds) {
                    if (this.rows.has(id)) continue;
                    void this.refreshConflictMetadata();
                    break;
                }
            },
            onStatus: (status, message) => this.showStatus(status, message),
            onConflicts: rows => { for (const row of rows) this.knownConflictIds.add(row.id); },
        });
        this.buffer.view.contentDOM.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            this.closeContextMenu?.(false);
            const position = this.eventPosition(event) ?? this.buffer.view.state.selection.main.head;
            const line = this.buffer.view.state.doc.lineAt(position);
            const originalDocument = this.buffer.getText();
            this.closeContextMenu = showContextMenu(this.element, event.clientX, event.clientY, [{
                label: "Copy link to paragraph",
                run: () => void this.copyParagraph(line.number - 1, originalDocument),
            }], () => this.buffer.view.focus());
        });
        this.poller = new PollLoop({
            ...options.pollTiming,
            poll: request => this.poll(request),
            isSaving: () => this.busy || this.saver.isSaving() || this.conflicts.isPaused() || this.recovering,
            isVisible: () => this.isVisible(),
            subscribeVisibility: (listener) => {
                document.addEventListener("visibilitychange", listener);
                const page = document.documentElement;
                const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver((entries) => {
                    const entry = entries.find((item) => item.target === page);
                    if (entry === undefined || this.paneVisible === entry.isIntersecting) return;
                    this.paneVisible = entry.isIntersecting;
                    listener();
                });
                observer?.observe(page);
                return () => {
                    observer?.disconnect();
                    document.removeEventListener("visibilitychange", listener);
                };
            },
            onError: (error) => {
                if (this.stopped || this.saver.isOffline()) return;
                if (error instanceof UntrackedConflictError) {
                    void this.recoverStored({ expected: this.saver.snapshot().text, newIds: [] });
                    return;
                }
                this.liveError = true;
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.status.textContent = error instanceof NotesOfflineError ? OFFLINE_MESSAGE : `Live update failed: ${message}`;
                this.status.classList.add("notes-error");
            },
        });
        this.installLoadedConflicts(options.initialConflicts ?? [], note.text);
        if (this.rows.size > 0) this.renderConflicts();
        this.poller.start();
        this.element.addEventListener("keydown", (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                event.stopPropagation();
                void this.flush();
            }
        });
    }

    private eventPosition(event: MouseEvent): number | null {
        const target = event.target;
        if (target instanceof Element) {
            const source = target.closest<HTMLElement>("[data-note-from]");
            const value = source?.dataset.noteFrom;
            if (value !== undefined && /^\d+$/.test(value)) {
                const position = Number(value);
                if (Number.isSafeInteger(position) && position <= this.buffer.view.state.doc.length) return position;
            }
        }
        return this.buffer.view.posAtCoords({ x: event.clientX, y: event.clientY });
    }

    hidden(): void {
        if (!this.destroyed) void this.flush();
    }

    leave(): void {
        if (this.destroyed) return;
        this.suspended = true;
        this.saver.leave();
        const title = this.currentTitle();
        if ((title !== this.savedTitle || this.renaming !== undefined) && title !== this.leavingTitle) {
            this.leavingTitle = title;
            this.titleEpoch++;
            void this.api.rename(this.id, title, true).then(() => {
                if (this.leavingTitle === title) this.leavingTitle = undefined;
                if (!this.destroyed) {
                    this.titleEpoch++;
                    this.savedTitle = title;
                    this.onRename();
                }
            }).catch(() => {
                this.titleEpoch++;
                if (this.leavingTitle === title) this.leavingTitle = undefined;
            });
        }
    }

    resume(): void {
        if (this.stopped) return;
        this.suspended = false;
        this.saver.resume();
        const base = this.saver.snapshot();
        try {
            if (this.conflicts.project(this.buffer.getText()) !== base.text || this.pendingConflictUpdates().length > 0) this.saver.changed();
        } catch (error) {
            if (!(error instanceof UntrackedConflictError)) throw error;
            void this.recoverStored({ expected: base.text, newIds: [] });
            this.poller.visibilityChanged();
            return;
        }
        this.poller.visibilityChanged();
        void (async () => {
            let held = base;
            while (!this.stopped && !this.suspended) {
                const wasSaving = this.saver.isSaving();
                const head = await this.api.read(this.id, true);
                if (this.stopped || this.suspended) return;
                const saving = this.saver.isSaving();
                if (saving) await this.saver.waitForPending();
                if (this.stopped || this.suspended) return;
                if (wasSaving || saving || this.saver.isSaving() || this.saver.snapshot().rev !== held.rev) {
                    held = this.saver.snapshot();
                    continue;
                }
                if (!this.canApply(held.rev) || head.rev <= held.rev) return;
                if (this.conflicts.project(this.buffer.getText()) !== held.text || this.pendingConflictUpdates().length > 0) {
                    await this.saver.saveNow();
                    return;
                }
                if (this.saver.receive(held.rev, head.rev, head.text, () => this.reconcile(held.text, head.text))) {
                    this.links.refreshEmbeds();
                    this.links.refreshBacklinks();
                    refreshImageSources(this.buffer.view);
                }
                return;
            }
        })().catch(error => {
            if (error instanceof UntrackedConflictError) {
                void this.recoverStored({ expected: this.saver.snapshot().text, newIds: [] });
            } else if (!this.stopped && !this.saver.isOffline()) {
                this.liveError = true;
                this.showOperationError("Live update failed", error);
            }
        });
    }

    async flush(): Promise<boolean> {
        if (this.busy) return false;
        return this.flushContent();
    }

    private async flushContent(): Promise<boolean> {
        if (this.transition !== undefined) await this.transition;
        const saved = await this.saver.saveNow();
        const named = await this.saveTitle();
        return saved && named;
    }

    text(): string {
        return this.buffer.getText();
    }

    scrollToHeading(heading: string): void {
        this.buffer.scrollToParagraph(headingLine(this.buffer.getText(), heading), true);
        this.buffer.view.focus();
    }

    async scrollToParagraph(paragraph: number, blockId?: string | null, rev?: number): Promise<void> {
        let text = this.buffer.getText();
        if (blockId) {
            const block = blocks(text).find(item => item.id === blockId);
            if (block) {
                this.buffer.scrollToParagraph(block.start);
                return;
            }
        }
        try {
            const snapshot = this.saver.snapshot();
            const base = rev === undefined || rev === snapshot.rev ? snapshot.text : (await this.api.revision(this.id, rev)).text;
            if (this.destroyed) return;
            text = this.buffer.getText();
            const source = blockAt(blocks(base), paragraph);
            const mapped = source && mapBlock(base, text, source);
            if (mapped) {
                this.buffer.scrollToParagraph(mapped.start);
                return;
            }
            const offset = lines(base).slice(0, paragraph).join("").length;
            const changes = sourceChangeSet(noteChanges(base, text), base.length);
            const position = changes.mapPos(Math.min(offset, base.length), 1);
            const line = (text.slice(0, position).match(/\n/g) ?? []).length;
            this.buffer.scrollToParagraph(line);
        } catch (error) {
            if (!this.destroyed) this.showMessage(error instanceof Error ? error.message : "Could not find the paragraph.", true);
        }
    }

    private async upload(files: ImportFiles): Promise<void> {
        if (this.busy || this.destroyed) throw new Error("A note operation is already in progress.");
        this.busy = true;
        this.buffer.setReadOnly(true);
        this.title.readOnly = true;
        try {
            if (!await this.flushContent()) return;
            let warnings: readonly string[] | undefined;
            const saved = await this.saver.upload(files.text, async (baseRev) => {
                const response = await this.api.upload(files, { doc: this.id, baseRev });
                warnings = response.warnings ?? [];
                if (response.result === undefined) throw new Error("The upload did not return a save result.");
                return response.result;
            });
            if (!this.destroyed && warnings !== undefined) this.showUploadWarnings(warnings);
            if (saved) this.onRename();
        } finally {
            if (!this.destroyed) {
                this.title.readOnly = false;
                this.buffer.setReadOnly(false);
                this.restoreTitleFocus();
            }
            this.busy = false;
        }
    }

    showUploadWarnings(warnings: readonly string[]): void {
        this.uploadWarnings.replaceChildren();
        this.uploadWarnings.hidden = warnings.length === 0;
        for (const warning of warnings) {
            const line = document.createElement("p");
            line.textContent = warning;
            this.uploadWarnings.append(line);
        }
    }

    private export(): void {
        if (this.busy || this.destroyed) return;
        const name = `${this.title.value.trim().replace(/[\\/\\\\\x00-\x1f]/g, "_") || "Untitled note"}.zip`;
        void this.desktop.saveFile(name, async () => {
            if (this.destroyed || this.busy) throw new Error("The note is no longer open.");
            this.busy = true;
            this.buffer.setReadOnly(true);
            this.title.readOnly = true;
            try {
                if (!await this.flushContent()) throw new Error("Save the note before exporting.");
                await this.api.checkExport(this.id);
                return this.api.exportUrl(this.id);
            } finally {
                if (!this.destroyed) {
                    this.title.readOnly = false;
                    this.buffer.setReadOnly(false);
                }
                this.busy = false;
            }
        }).catch((error: unknown) => {
            if (this.destroyed) return;
            if ((error instanceof NotesApiError || error instanceof NotesRequestError) && error.message === LINK_INDEX_EXPORT_MESSAGE) this.showMessage(LINK_INDEX_EXPORT_MESSAGE, true);
            else this.showExportError();
        });
    }

    addEditorPicker(element: HTMLElement): void {
        const actions = this.element.querySelector(".notes-editor-actions");
        actions?.prepend(element);
    }

    setSwitching(disabled: boolean): void {
        if (disabled) this.titleFocus.capture();
        this.title.disabled = disabled;
    }

    restoreTitleFocus(): void {
        this.titleFocus.restore();
    }

    private updateRevision(rev: number): void {
        this.revision.textContent = `rev ${rev}`;
    }

    focusTitle(): void {
        this.title.focus();
        this.title.select();
    }

    private focusNoteContent(): void {
        if (this.history !== undefined || this.noteBody.hidden) {
            const row = this.history?.element.querySelector<HTMLButtonElement>(".notes-history-row[tabindex='0']")
                ?? this.history?.element.querySelector<HTMLButtonElement>(".notes-history-row[aria-current='true']");
            (row ?? this.noteTab).focus();
            return;
        }
        this.buffer.view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
        this.buffer.view.focus();
    }

    contextItem(): VeraAnnexContextItem | undefined {
        const label = this.currentTitle();
        const selection = this.buffer.getSelection();
        const text = selection ?? this.buffer.getText();
        const encoder = new TextEncoder();
        if (label.length + text.length > CONTEXT_ITEM_SIZE_LIMIT
            || encoder.encode(label).length + encoder.encode(text).length > CONTEXT_ITEM_SIZE_LIMIT) {
            this.contextNotice.textContent = selection === undefined
                ? "Note is too large. Select text to add to context."
                : "Selection is too large. Select less text.";
            this.contextNotice.hidden = false;
            return undefined;
        }
        this.contextNotice.hidden = true;
        return { label, text };
    }

    destroy(): void {
        this.stopped = true;
        this.destroyed = true;
        this.titleFocus.destroy();
        this.closeContextMenu?.(false);
        this.uploadControls.destroy();
        this.links.destroy();
        this.poller.stop();
        this.saver.stop();
        this.stopDraftChips();
        this.history?.destroy();
        this.buffer.destroy();
    }

    private async restoreParagraph(id: string, blockId: string): Promise<void> {
        if (id !== this.id) {
            await this.api.restoreBlock(id, blockId);
            return;
        }
        if (!await this.saver.saveNow()) throw new Error("Save the open note before restoring.");
        await this.saver.restore(rev => this.api.restoreBlock(id, blockId, rev));
        this.updateRevision(this.saver.snapshot().rev);
    }

    private async copyParagraph(paragraph: number, originalDocument: string): Promise<void> {
        try {
            const originalBlock = blockAt(blocks(originalDocument), paragraph);
            if (!originalBlock) throw new Error("No paragraph at that position.");
            if (!await this.flush() || !await this.saver.saveNow()) return;
            if (this.destroyed || this.conflicts.list(this.buffer.getText()).length > 0) return;
            const target = mapBlock(originalDocument, this.buffer.getText(), originalBlock);
            if (!target) throw new Error("The paragraph changed. Try copying the link again.");
            const id = await this.saver.blockId(() => target.start, (rev, index) => this.api.blockId(this.id, rev, index));
            this.updateRevision(this.saver.snapshot().rev);
            if (this.destroyed) return;
            const titleEpoch = this.titleEpoch;
            const current = await this.api.read(this.id);
            if (this.destroyed) return;
            this.receiveTitle(current.title, titleEpoch);
            const link = `[[${escapeWikiTitle(current.title)}#^${id}]]`;
            try {
                await navigator.clipboard.writeText(link);
            } catch {
                if (!this.destroyed) {
                    const message = document.createElement("p");
                    message.textContent = "The link could not be copied.";
                    const text = document.createElement("pre");
                    text.textContent = link;
                    this.copyNotice.replaceChildren(message, text);
                    this.copyNotice.hidden = false;
                    this.showMessage("The link could not be copied.", true);
                }
                return;
            }
            if (!this.destroyed) {
                this.copyNotice.hidden = true;
                this.copyNotice.replaceChildren();
                this.showMessage("Link copied.");
            }
        } catch (error) {
            if (!this.destroyed) {
                this.showMessage(error instanceof Error ? error.message : "Could not copy the link.", true);
                if ((error instanceof NotesApiError || error instanceof NotesRequestError) && error.code === "paragraph_changed" && error.currentText !== undefined) {
                    this.notice.replaceChildren();
                    const label = document.createElement("p");
                    label.textContent = "Current stored text:";
                    const text = document.createElement("pre");
                    text.textContent = error.currentText;
                    this.notice.append(label, text);
                    this.notice.hidden = false;
                }
            }
        }
    }

    private showMessage(message: string, error = false): void {
        this.status.textContent = message;
        this.status.classList.toggle("notes-error", error);
    }

    private currentTitle(): string {
        return this.title.value.trim() || "Untitled note";
    }

    private receiveTitle(title: string, epoch: number): void {
        if (this.stopped || this.suspended || epoch !== this.titleEpoch || this.renaming !== undefined
            || this.leavingTitle !== undefined || title === this.savedTitle) return;
        const editing = document.activeElement === this.title && this.title.value !== this.savedTitle;
        if (!editing) this.title.value = title;
        this.savedTitle = title;
        this.titleEpoch++;
        this.onRename();
    }

    private async showHistory(): Promise<void> {
        if (this.busy || this.history !== undefined || this.transition !== undefined) return;
        this.tabs.hidden = false;
        this.historyTab.focus();
        const generation = ++this.historyGeneration;
        this.editor.hidden = true;
        this.noteBody.hidden = true;
        const pending = (async () => {
            if (!await this.saver.saveNow() || !await this.saveTitle() || this.destroyed
                || this.conflicts.isPaused() || this.rows.size > 0 || generation !== this.historyGeneration) {
                if (!this.destroyed) {
                    this.editor.hidden = false;
                    this.noteBody.hidden = false;
                    this.tabs.hidden = true;
                    this.buffer.view.focus();
                }
                return;
            }
            this.historyPanel.hidden = false;
            this.selectTab(true);
            this.history = new HistoryView(this.api, this.id, rev => this.restoreRevision(rev));
            this.historyPanel.append(this.history.element);
            this.history.open();
        })();
        this.transition = pending;
        try { await pending; } finally { if (this.transition === pending) this.transition = undefined; }
    }

    private showNote(): void {
        this.historyGeneration++;
        this.tabs.hidden = true;
        this.buffer.view.focus();
        if (this.transition !== undefined) {
            if (this.history === undefined) {
                this.editor.hidden = false;
                this.noteBody.hidden = false;
            }
            return;
        }
        this.history?.destroy();
        this.history?.element.remove();
        this.history = undefined;
        this.editor.hidden = false;
        this.noteBody.hidden = false;
        this.historyPanel.hidden = true;
        this.selectTab(false);
    }

    private selectTab(history: boolean): void {
        this.noteTab.setAttribute("aria-selected", String(!history));
        this.historyTab.setAttribute("aria-selected", String(history));
        this.noteTab.tabIndex = history ? -1 : 0;
        this.historyTab.tabIndex = history ? 0 : -1;
        if (history) {
            this.noteTab.removeAttribute("aria-current");
            this.historyTab.setAttribute("aria-current", "true");
        } else {
            this.historyTab.removeAttribute("aria-current");
            this.noteTab.setAttribute("aria-current", "true");
        }
    }

    private async restoreRevision(rev: number): Promise<void> {
        if (this.busy || this.transition !== undefined) return;
        const pending = (async () => {
            await this.api.restore(this.id, rev);
            const note = await this.api.read(this.id);
            if (this.destroyed) return;
            this.buffer.applyReplacement(note.text);
            this.saver.reset(note.rev, note.text);
            this.onRename();
        })();
        this.transition = pending;
        try {
            await pending;
        } finally {
            if (this.transition === pending) this.transition = undefined;
        }
        if (!this.destroyed) this.showNote();
    }

    private saveTitle(): Promise<boolean> {
        if (this.renaming !== undefined) return this.renaming.then(saved => saved ? this.saveTitle() : false);
        const pending = this.renameUntilCurrent();
        this.renaming = pending;
        void pending.then(() => {
            if (this.renaming === pending) this.renaming = undefined;
        });
        return pending;
    }

    private async renameUntilCurrent(): Promise<boolean> {
        let renamed = false;
        let editedDuringRename = false;
        while (this.currentTitle() !== this.savedTitle) {
            const title = this.currentTitle();
            const version = this.titleEditVersion;
            try {
                this.titleEpoch++;
                await this.api.rename(this.id, title);
                this.titleEpoch++;
                this.savedTitle = title;
                renamed = true;
                editedDuringRename ||= this.titleEditVersion !== version;
                this.onRename();
            } catch (error) {
                this.titleEpoch++;
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.status.textContent = `Could not rename: ${message}`;
                this.status.classList.add("notes-error");
                return false;
            }
        }
        if (document.activeElement !== this.title || (renamed && !editedDuringRename)) this.title.value = this.savedTitle;
        return true;
    }

    saveFailureMessage(): string | undefined {
        const message = this.status.textContent;
        return this.status.classList.contains("notes-error") && message?.startsWith("Save failed:") ? message : undefined;
    }

    private savedStatus(): string {
        for (const [id, draft] of this.editDrafts) {
            if (draftText(draft) !== this.savedDrafts.get(id)) return "Unsaved";
        }
        if (this.visibleConflictCount === 0) return "Saved";
        const noun = this.visibleConflictCount === 1 ? "conflict" : "conflicts";
        return `Saved. ${this.visibleConflictCount} ${noun} open.`;
    }

    private refreshSettledStatus(): void {
        const current = this.status.textContent ?? "";
        if (this.saveStatus !== "saved" || this.status.classList.contains("notes-error")
            || (current !== "Saved" && current !== "Unsaved" && !/^Saved\. \d+ conflicts? open\.$/.test(current))) return;
        this.status.textContent = this.savedStatus();
    }

    private showStatus(status: SaveStatus, message?: string): void {
        this.saveStatus = status;
        if (status === "saved" && this.saver !== undefined) this.updateRevision(this.saver.snapshot().rev);
        this.status.classList.toggle("notes-error", status === "error");
        if (status === "waiting") this.status.textContent = "Unsaved";
        else if (status === "saving") this.status.textContent = "Saving";
        else if (status === "saved") this.status.textContent = this.savedStatus();
        else if (message === OFFLINE_MESSAGE) this.status.textContent = OFFLINE_MESSAGE;
        else if (this.conflicts.isPaused()) this.status.textContent = message ?? UNTRACKED_CONFLICT_MESSAGE;
        else if (this.busy) this.status.textContent = `Upload failed: ${message ?? "Please try again."}`;
        else this.status.textContent = saveErrorMessage(message, navigator.platform);
    }

    private showExportError(): void {
        this.status.textContent = "This file could not be saved.";
        this.status.classList.add("notes-error");
    }

    private showOperationError(label: string, error: unknown): void {
        const message = error instanceof Error && error.message ? error.message : "Please try again.";
        this.status.textContent = label === "Live update failed" && error instanceof NotesOfflineError ? OFFLINE_MESSAGE : `${label}: ${message}`;
        this.status.classList.add("notes-error");
    }

    private async poll(request: PollRequest): Promise<void> {
        if (this.recoveryFailed !== undefined) {
            await this.recoverStored(this.recoveryFailed);
            return;
        }
        const base = this.saver.snapshot();
        const epoch = this.conflictEpoch;
        const titleEpoch = this.titleEpoch;
        const head = await request(() => this.api.head(this.id));
        this.receiveTitle(head.title, titleEpoch);
        if (!this.canApply(base.rev) || this.conflictEpoch !== epoch) return;
        if (this.rows.size > 0 && head.conflict_version !== this.observedConflictVersion) {
            const refreshed = await this.refreshConflictMetadata(() => this.canApply(base.rev) && this.conflictEpoch === epoch);
            if (!refreshed || !this.canApply(base.rev)) return;
            this.observedConflictVersion = this.conflictRefreshIncomplete ? undefined : head.conflict_version;
        }
        if (head.image_version !== this.observedImageVersion) {
            this.observedImageVersion = head.image_version;
            this.imageVersion = head.image_version;
            refreshImageSources(this.buffer.view);
        }
        if (head.rev <= base.rev) {
            await this.links.pollTarget();
            this.clearLiveError();
            return;
        }
        const changes = await request(() => this.api.changes(this.id, base.rev));
        if (!this.canApply(base.rev)) return;
        const text = "text" in changes ? changes.text : applyPatch(base.text, changes.patch);
        if (this.conflicts.project(this.buffer.getText()) !== base.text || this.pendingConflictUpdates().length > 0) {
            if (await this.saver.saveForPoll()) this.showMarks(text, changes.marks);
            return;
        }
        let applied: boolean;
        try {
            applied = this.saver.receive(base.rev, changes.rev, text, () => {
                this.reconcile(base.text, text);
                this.showMarks(text, changes.marks);
            });
        } catch (error) {
            if (!(error instanceof UntrackedConflictError)) throw error;
            await this.recoverStored({ expected: base.text, newIds: [] });
            return;
        }
        if (applied) {
            this.updateRevision(this.saver.snapshot().rev);
            void this.refreshRefusals();
            this.links.refreshEmbeds();
            this.links.refreshBacklinks();
            refreshImageSources(this.buffer.view);
        }
        this.clearLiveError();
    }

    private isVisible(): boolean {
        if (document.visibilityState !== "visible" || !this.paneVisible) return false;
        if (typeof IntersectionObserver === "undefined") return true;
        const bounds = document.documentElement.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
    }

    private canApply(rev: number): boolean {
        return !this.stopped
            && !this.suspended
            && !this.busy
            && this.transition === undefined
            && !this.choosing
            && this.history === undefined
            && this.isVisible()
            && !this.conflicts.isPaused()
            && !this.saver.isSaving()
            && this.saver.snapshot().rev === rev;
    }

    private reconcile(base: string, head: string): void {
        const mine = this.buffer.getText();
        const result = this.conflicts.prepare(base, mine, head);
        this.applyingRemote = true;
        try {
            this.buffer.applyRemote(noteChanges(mine, result.text));
        } finally {
            this.applyingRemote = false;
        }
        this.conflicts.replace(result.conflicts);
        this.renderConflicts();
    }

    private pauseLiveUpdates(): void {
        this.conflicts.pause();
        this.recoveryFailed = undefined;
        this.saver.changed();
        this.renderConflicts();
    }

    private recoveryIsDurable(request: ConflictRecovery): boolean {
        try {
            const inspected = this.conflicts.inspect(this.buffer.getText());
            if (inspected.projected !== request.expected) return false;
            for (const conflict of inspected.conflicts) {
                if ((conflict.foldIds?.length ?? 0) > 0) return false;
                if (conflict.id === request.excludeId) continue;
                const draft = conflict.mineInDocument === false ? conflict.mine : draftText(conflict.mine);
                if (draft !== this.savedDrafts.get(conflict.id)) return false;
            }
            for (const [id, draft] of this.editDrafts) {
                if (id !== request.excludeId && draft !== this.savedDrafts.get(id)) return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    private async recoverStored(request: ConflictRecovery): Promise<boolean> {
        if (this.stopped || this.recovering) return false;
        if (!this.recoveryIsDurable(request)) {
            this.pauseLiveUpdates();
            return false;
        }
        this.recovering = true;
        this.recoveryFailed = undefined;
        this.renderConflicts();
        try {
            for (let attempt = 0; attempt < 3; attempt++) {
                const epoch = this.conflictEpoch;
                const snapshot = this.saver.snapshot();
                const stable = () => !this.stopped && this.conflictEpoch === epoch
                    && this.saver.snapshot().rev === snapshot.rev && this.saver.snapshot().text === snapshot.text
                    && this.recoveryIsDurable(request);
                const first = await this.api.head(this.id);
                const current = await this.api.read(this.id);
                const wanted = new Set([...this.knownConflictIds, ...request.newIds]);
                if (request.excludeId !== undefined) wanted.delete(request.excludeId);
                const found: NoteConflict[] = [];
                for await (const page of this.openConflictPages()) {
                    for (const row of page) if (wanted.has(row.id)) found.push(row);
                }
                const revisions = new Map<number, string>([[current.rev, current.text]]);
                const loaded: LoadedConflict[] = [];
                for (const conflict of found) {
                    let original = revisions.get(conflict.rev);
                    if (original === undefined) {
                        original = (await this.api.revision(this.id, conflict.rev)).text;
                        revisions.set(conflict.rev, original);
                    }
                    loaded.push({ conflict, placement: placeConflict(conflict, original, current.text) });
                }
                const last = await this.api.head(this.id);
                if (!stable()) {
                    if (!this.recoveryIsDurable(request)) {
                        this.pauseLiveUpdates();
                        return false;
                    }
                    continue;
                }
                if (first.rev !== current.rev || last.rev !== current.rev
                    || first.conflict_version !== last.conflict_version) continue;
                const scrollTop = this.buffer.view.scrollDOM.scrollTop;
                this.applyingRemote = true;
                try { this.buffer.applyRemote(noteChanges(this.buffer.getText(), current.text)); }
                finally { this.applyingRemote = false; }
                this.buffer.view.scrollDOM.scrollTop = scrollTop;
                this.rows.clear();
                this.knownConflictIds.clear();
                this.savedDrafts.clear();
                this.conflicts.recover([]);
                this.installLoadedConflicts(loaded, current.text);
                const open = new Set(found.map(row => row.id));
                for (const id of this.editDrafts.keys()) if (!open.has(id)) this.editDrafts.delete(id);
                for (const id of this.refusals.keys()) if (!open.has(id)) this.refusals.delete(id);
                this.observedConflictVersion = last.conflict_version;
                this.conflictEpoch++;
                this.saver.reset(current.rev, current.text);
                this.updateRevision(current.rev);
                this.links.refreshEmbeds();
                this.links.refreshBacklinks();
                void this.refreshRefusals();
                return true;
            }
            throw new Error("The note changed while refreshing.");
        } catch (error) {
            if (!this.stopped && !this.recoveryIsDurable(request)) this.pauseLiveUpdates();
            else if (!this.stopped) {
                this.recoveryFailed = request;
                this.showOperationError("Could not refresh the note", error);
            }
            return false;
        } finally {
            this.recovering = false;
            if (!this.stopped) this.renderConflicts();
        }
    }

    private showMarks(head: string, marks: readonly NoteMark[]): void {
        const text = this.buffer.getText();
        const map = sourceChangeSet(noteChanges(head, text), head.length);
        const visible = marks
            .filter((mark) => isKnownAuthor(mark.author) && mark.start >= 0 && mark.end >= mark.start && mark.end <= head.length)
            .map((mark) => ({
                ...mark,
                start: map.mapPos(mark.start, -1),
                end: map.mapPos(mark.end, 1),
            }));
        addRemoteMarks(this.buffer.view, visible);
    }

    private clearLiveError(): void {
        if (!this.liveError || this.saver.isOffline()) return;
        this.liveError = false;
        const status = this.buffer.getText() === this.saver.snapshot().text ? "saved" : "waiting";
        this.showStatus(status);
    }

    private installLoadedConflicts(rows: readonly LoadedConflict[], text: string): void {
        const tracked: LiveConflict[] = [];
        for (const row of rows) {
            const conflict = row.conflict;
            this.rows.set(conflict.id, row);
            this.knownConflictIds.add(conflict.id);
            this.savedDrafts.set(conflict.id, conflict.mine);
            const place = row.placement;
            if (place === undefined || place.touched) continue;
            tracked.push({
                id: conflict.id, from: place.from, to: place.to,
                kept: text.slice(place.from, place.to), mine: conflict.mine,
                blockId: conflict.blockId ?? null, mineInDocument: false,
            });
        }
        tracked.sort((left, right) => left.from - right.from);
        this.conflicts.replace(tracked);
    }

    private mapUntracked(changes: readonly import("../types.ts").NoteTextChange[], length: number): void {
        const mapped = sourceChangeSet(changes, length);
        for (const [id, row] of this.rows) {
            const place = row.placement;
            if (place === undefined) continue;
            if (this.applyingChoice && changes.length === 1) {
                const change = changes[0]!;
                if (place.to <= change.from) continue;
                if (place.from >= change.to) {
                    const shift = change.insert.length - (change.to - change.from);
                    this.rows.set(id, { ...row, placement: { ...place, from: place.from + shift, to: place.to + shift } });
                } else {
                    this.rows.set(id, { ...row, placement: undefined });
                }
                continue;
            }
            this.rows.set(id, { ...row, placement: {
                ...place,
                from: mapped.mapPos(place.from, -1),
                to: mapped.mapPos(place.to, 1),
            } });
        }
    }

    private pendingConflictUpdates(): readonly NoteConflictUpdate[] {
        const updates: NoteConflictUpdate[] = [];
        const encoder = new TextEncoder();
        let count = 0;
        let bytes = 0;
        this.oversizedDraft = false;
        for (const conflict of this.conflicts.list(this.buffer.getText())) {
            const mine = conflict.mineInDocument === false ? conflict.mine : draftText(conflict.mine);
            const foldIds = conflict.foldIds ?? [];
            const changed = mine !== this.savedDrafts.get(conflict.id);
            if (!changed && foldIds.length === 0) continue;
            const available = 50 - count;
            if (available === 0 || (available === 1 && foldIds.length > 0)) break;
            const batch = foldIds.slice(0, available - 1);
            const deferMine = batch.length < foldIds.length;
            const size = deferMine ? 0 : encoder.encode(mine).byteLength;
            if (size > 1024 * 1024) {
                this.oversizedDraft = true;
                continue;
            }
            if (bytes + size > 1024 * 1024 && updates.length > 0) break;
            updates.push({ id: conflict.id, mine: deferMine ? "" : mine, foldIds: batch, deferMine: deferMine || undefined });
            count += batch.length + 1;
            bytes += size;
        }
        return updates;
    }

    private async acknowledgeUpdates(updates: readonly NoteConflictUpdate[], rejected: readonly number[]): Promise<boolean> {
        this.conflictEpoch++;
        const rejectedIds = new Set(rejected);
        const open = new Set<number>();
        if (rejected.length > 0) {
            for await (const page of this.openConflictPages()) {
                for (const row of page) if (rejectedIds.has(row.id)) open.add(row.id);
                if (open.size === rejectedIds.size) break;
            }
        }
        if (this.stopped) return false;
        let retry = false;
        for (const update of updates) {
            if (rejectedIds.has(update.id)) {
                if (!open.has(update.id)) {
                    const removed = this.removeResolvedConflict(update.id);
                    if (removed === null) return false;
                    retry = removed || retry;
                    continue;
                }
                const conflict = this.conflicts.list(this.buffer.getText()).find(item => item.id === update.id);
                this.conflicts.acknowledge(update.id, conflict?.foldIds ?? []);
                if (!update.deferMine) this.savedDrafts.set(update.id, update.mine);
                continue;
            }
            if (!update.deferMine) this.savedDrafts.set(update.id, update.mine);
            this.conflicts.acknowledge(update.id, update.foldIds ?? []);
            for (const id of update.foldIds ?? []) {
                this.rows.delete(id);
                this.savedDrafts.delete(id);
                this.refusals.delete(id);
            }
        }
        return retry;
    }

    private removeResolvedConflict(id: number, edited?: string): boolean | null {
        const text = this.buffer.getText();
        const conflict = this.conflicts.list(text).find(item => item.id === id);
        const draft = edited ?? this.editDrafts.get(id);
        const saved = this.savedDrafts.get(id);
        const editedDraft = draft !== undefined && draftText(draft) !== saved;
        if (editedDraft && conflict === undefined) {
            this.conflicts.pause();
            this.saver.changed();
            return null;
        }
        const newer = editedDraft || (conflict !== undefined && conflict.mineInDocument !== false
            && draftText(conflict.mine) !== saved);
        let replacement: string | undefined;
        if (editedDraft && conflict !== undefined && draft !== undefined) {
            const replaced = text.slice(conflict.from, conflict.to);
            const ending = replaced.endsWith("\r\n") ? "\r\n" : replaced.endsWith("\n") ? "\n" : "";
            replacement = draft.endsWith("\n") ? draft : draft + ending;
        } else if (!newer && conflict !== undefined && conflict.mineInDocument !== false
            && text.slice(conflict.from, conflict.to) !== conflict.kept) {
            replacement = conflict.kept;
        }
        const change = replacement === undefined
            ? (this.conflicts.resolve(id, "mine", text), undefined)
            : this.conflicts.resolveWithText(id, replacement, text);
        this.rows.delete(id);
        this.knownConflictIds.delete(id);
        this.savedDrafts.delete(id);
        this.editDrafts.delete(id);
        this.refusals.delete(id);
        if (change !== undefined) {
            this.applyingChoice = true;
            this.applyingRemote = true;
            try { this.buffer.applyRemote([change]); }
            finally { this.applyingRemote = false; this.applyingChoice = false; }
        }
        if (newer) this.saver.changed();
        return newer;
    }

    private async *openConflictPages(): AsyncGenerator<readonly NoteConflict[]> {
        let before: number | undefined;
        for (;;) {
            const page = await this.api.conflicts(this.id, "open", before);
            yield page.conflicts;
            if (page.next_before == null) return;
            if (!Number.isSafeInteger(page.next_before) || (before !== undefined && page.next_before >= before)) {
                throw new Error("Invalid conflict page.");
            }
            before = page.next_before;
        }
    }

    private async refreshRefusals(): Promise<void> {
        const ids = [...this.refusals].filter(([, refusal]) => refusal?.code === "paragraph_changed").map(([id]) => id);
        if (ids.length === 0) return;
        const snapshot = this.saver.snapshot();
        const epoch = this.conflictEpoch;
        const revisions = new Map<number, string>([[snapshot.rev, snapshot.text]]);
        let changed = false;
        for (const id of ids) {
            const conflict = this.rows.get(id)?.conflict;
            if (conflict === undefined) continue;
            let original = revisions.get(conflict.rev);
            if (original === undefined) {
                try { original = (await this.api.revision(this.id, conflict.rev)).text; }
                catch { continue; }
                revisions.set(conflict.rev, original);
            }
            if (this.stopped || this.conflictEpoch !== epoch || this.saver.snapshot().rev !== snapshot.rev) return;
            if (canResolveConflict(conflict, original, snapshot.text)) {
                this.refusals.delete(id);
                changed = true;
            }
        }
        if (changed) this.renderConflicts();
    }

    private async refreshConflictMetadata(valid: () => boolean = () => !this.stopped): Promise<boolean> {
        try {
            const epoch = this.conflictEpoch;
            const sequence = ++this.conflictRefreshSequence;
            const stillValid = () => valid() && !this.stopped && this.conflictEpoch === epoch
                && this.conflictRefreshSequence === sequence;
            const found = new Map<number, NoteConflict>();
            const remaining = new Set(this.rows.keys());
            const remainingKnown = new Set(this.knownConflictIds);
            let newCount = 0;
            let incomplete = false;
            for await (const page of this.openConflictPages()) {
                if (!stillValid()) return false;
                for (const conflict of page) {
                    remainingKnown.delete(conflict.id);
                    if (remaining.delete(conflict.id)) found.set(conflict.id, conflict);
                    else if (this.knownConflictIds.has(conflict.id) && !this.rows.has(conflict.id)) {
                        if (newCount < 50) { found.set(conflict.id, conflict); newCount++; }
                        else incomplete = true;
                    }
                }
            }
            const revisions = new Map<number, string | undefined>([[this.saver.snapshot().rev, this.saver.snapshot().text]]);
            const missing: Array<{ conflict: NoteConflict; original: string | undefined }> = [];
            for (const conflict of found.values()) {
                const previous = this.rows.get(conflict.id);
                if (previous !== undefined) continue;
                if (!revisions.has(conflict.rev)) {
                    try {
                        revisions.set(conflict.rev, (await this.api.revision(this.id, conflict.rev)).text);
                    } catch {
                        revisions.set(conflict.rev, undefined);
                    }
                    if (!stillValid()) return false;
                }
                missing.push({ conflict, original: revisions.get(conflict.rev) });
            }
            if (!stillValid()) return false;
            for (const id of remaining) {
                if (this.removeResolvedConflict(id) === null) return false;
            }
            for (const id of remainingKnown) {
                if (!this.rows.has(id)) this.knownConflictIds.delete(id);
            }
            for (const conflict of found.values()) {
                const previous = this.rows.get(conflict.id);
                if (previous !== undefined) this.rows.set(conflict.id, { conflict, placement: previous.placement });
            }
            const text = this.buffer.getText();
            const tracked = [...this.conflicts.list(text)];
            for (const { conflict, original } of missing) {
                const placement = original === undefined ? undefined : placeConflict(conflict, original, text);
                const row = original === undefined ? { ...conflict, at: null } : conflict;
                this.rows.set(conflict.id, { conflict: row, placement });
                this.savedDrafts.set(conflict.id, conflict.mine);
                if (placement === undefined || placement.touched) continue;
                if (tracked.some(item => item.from < placement.to && item.to > placement.from)) continue;
                tracked.push({
                    id: conflict.id, from: placement.from, to: placement.to,
                    kept: text.slice(placement.from, placement.to), mine: conflict.mine,
                    blockId: conflict.blockId ?? null, mineInDocument: false,
                });
            }
            tracked.sort((left, right) => left.from - right.from);
            this.conflicts.replace(tracked);
            this.conflictRefreshIncomplete = incomplete;
            this.renderConflicts();
            return true;
        } catch (error) {
            if (error instanceof UntrackedConflictError) {
                return this.recoverStored({ expected: this.saver.snapshot().text, newIds: [] });
            }
            if (!this.stopped) {
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.showStatus("error", message);
            }
            return false;
        }
    }

    private applySaveResult(sent: string, saved: string, patch: readonly import("../types.ts").NoteTextChange[] | null, rows: readonly NoteConflict[], rejected: readonly number[], mergeBase?: string, mergeHead?: string, context?: ConflictSaveSnapshot): void {
        const before = this.conflicts.list(this.buffer.getText());
        if (rows.length === 0 && before.length === 0 && rejected.length === 0) {
            if (patch !== null) this.buffer.applyPatch(patch);
            return;
        }
        const current = this.buffer.getText();
        let result: { text: string; conflicts: readonly LiveConflict[] };
        let mapped: readonly LiveConflict[];
        if (context !== undefined && rejected.length === 0) {
            const tracked = new Map(before.map(conflict => [conflict.id, conflict]));
            const conflicts = context.conflicts.flatMap(conflict => {
                const live = tracked.get(conflict.id);
                if (live === undefined) {
                    if (conflict.mineInDocument !== false) throw new UntrackedConflictError();
                    return [];
                }
                return [{ ...conflict, foldIds: live.foldIds }];
            });
            result = prepareConflictSave(sent, saved, current, { ...context, conflicts }, rows, this.buffer.insertionDuringSave());
            mapped = result.conflicts;
        } else {
            const base = rows.length === 0 ? sent : mergeBase ?? this.saver.snapshot().text;
            result = this.conflicts.prepare(base, current, mergeHead ?? saved);
            if (mergeHead !== undefined) {
                const prior = new ConflictBuffer();
                prior.replace(result.conflicts);
                result = prior.prepare(prior.project(result.text), result.text, saved);
            }
            const existing = new Set(before.map(item => item.id));
            const temporary = new ConflictBuffer();
            temporary.replace(result.conflicts);
            const projected = temporary.project(result.text);
            let shift = 0;
            const used = new Set<number>();
            mapped = result.conflicts.map((item) => {
                const start = item.from + shift;
                if (item.mineInDocument !== false) shift += item.kept.length - (item.to - item.from);
                if (existing.has(item.id)) return item;
                const row = rows.find(candidate => {
                    const place = placeConflict(candidate, saved, projected);
                    return !used.has(candidate.id) && place !== undefined && !place.touched && place.from === start;
                });
                if (row === undefined) throw new UntrackedConflictError();
                used.add(row.id);
                return { ...item, id: row.id, mineInDocument: true };
            });
            if (used.size !== rows.length) throw new UntrackedConflictError();
        }
        this.applyingRemote = true;
        try { this.buffer.applyRemote(refineNoteChanges(current, noteChanges(current, result.text))); }
        finally { this.applyingRemote = false; }
        this.conflicts.replace(mapped);
        for (const conflict of rows) {
            this.rows.set(conflict.id, { conflict, placement: undefined });
            this.knownConflictIds.add(conflict.id);
            this.savedDrafts.set(conflict.id, conflict.mine);
        }
        this.renderConflicts();
    }

    private canChooseWithoutLosingDraft(id: number): boolean {
        const tracked = this.conflicts.list(this.buffer.getText());
        const selected = tracked.find(item => item.id === id);
        const selectedRange = selected ?? this.rows.get(id)?.placement;
        for (const [otherId, draft] of this.editDrafts) {
            if (otherId === id || draft === this.savedDrafts.get(otherId)) continue;
            const other = tracked.find(item => item.id === otherId) ?? this.rows.get(otherId)?.placement;
            if (selected?.foldIds?.includes(otherId) || selectedRange === undefined || other === undefined) return false;
            const overlaps = selectedRange.from === selectedRange.to
                ? selectedRange.from >= other.from && selectedRange.from <= other.to
                : other.from === other.to
                    ? other.from >= selectedRange.from && other.from <= selectedRange.to
                    : selectedRange.from < other.to && other.from < selectedRange.to;
            if (overlaps) return false;
        }
        return true;
    }

    private promoteTracked(): void {
        const text = this.buffer.getText();
        const tracked = [...this.conflicts.list(text)];
        const ids = new Set(tracked.map(item => item.id));
        for (const [id, row] of this.rows) {
            const place = row.placement;
            if (ids.has(id) || place === undefined || place.touched) continue;
            const overlaps = tracked.some(item => place.from === place.to
                ? place.from >= item.from && place.from <= item.to
                : item.from === item.to
                    ? item.from >= place.from && item.from <= place.to
                    : place.from < item.to && item.from < place.to);
            if (overlaps || place.from < 0 || place.to < place.from || place.to > text.length) {
                throw new UntrackedConflictError();
            }
            tracked.push({
                id, from: place.from, to: place.to, kept: text.slice(place.from, place.to),
                mine: row.conflict.mine, blockId: row.conflict.blockId ?? null, mineInDocument: false,
            });
        }
        tracked.sort((left, right) => left.from - right.from);
        this.conflicts.replace(tracked);
    }

    private applyResolvedChoice(id: number, current: { rev: number; text: string }): boolean {
        const visible = this.buffer.getText();
        const snapshot = this.saver.snapshot();
        if (this.conflicts.project(visible) !== snapshot.text) return false;
        const tracked = this.conflicts.list(visible);
        let shift = 0;
        let range: { from: number; to: number } | undefined;
        for (const conflict of tracked) {
            const from = conflict.from + shift;
            const length = conflict.mineInDocument === false ? conflict.to - conflict.from : conflict.kept.length;
            if (conflict.id === id) range = { from, to: from + length };
            shift += length - (conflict.to - conflict.from);
        }
        if (range === undefined) {
            if (current.text !== snapshot.text) return false;
            this.saver.reset(current.rev, current.text);
            return true;
        }
        const prefix = snapshot.text.slice(0, range.from);
        const suffix = snapshot.text.slice(range.to);
        if (current.text.length < prefix.length + suffix.length
            || !current.text.startsWith(prefix) || !current.text.endsWith(suffix)) return false;
        const replacement = current.text.slice(prefix.length, current.text.length - suffix.length);
        const change = this.conflicts.resolveWithText(id, replacement, visible);
        if (change === undefined) return false;
        this.rows.delete(id);
        this.applyingChoice = true;
        this.applyingRemote = true;
        try { this.buffer.applyRemote([change]); }
        finally { this.applyingRemote = false; this.applyingChoice = false; }
        this.saver.reset(current.rev, current.text);
        return true;
    }

    private async chooseConflict(id: number, choice: ConflictChoice, text?: string): Promise<void> {
        if (this.choosing || this.recovering || this.recoveryFailed !== undefined || this.stopped) return;
        if (!this.canChooseWithoutLosingDraft(id)) {
            this.showStatus("error", "Finish or copy the other conflict draft before choosing.");
            return;
        }
        this.conflictEpoch++;
        this.choosing = true;
        this.buffer.view.dispatch({ effects: this.editability.reconfigure(editable(false)) });
        this.renderConflicts();
        let resolved = false;
        try {
            const saved = await this.saver.saveNow();
            const unfolded = this.conflicts.list(this.buffer.getText())
                .some(conflict => conflict.id === id && (conflict.foldIds?.length ?? 0) > 0);
            if (!saved && (unfolded || (choice !== "theirs"
                && (this.pendingConflictUpdates().length > 0 || this.oversizedDraft)))) return;
            try {
                this.promoteTracked();
                this.conflicts.validateResolution(id, this.buffer.getText());
            } catch (error) {
                if (!(error instanceof UntrackedConflictError)) throw error;
                if (!await this.recoverStored({ expected: this.saver.snapshot().text, newIds: [] })) return;
                this.promoteTracked();
                this.conflicts.validateResolution(id, this.buffer.getText());
            }
            await this.api.resolve(id, choice, text);
            resolved = true;
            if (this.stopped) return;
            const current = await this.api.read(this.id);
            if (this.stopped) return;
            let applied: boolean;
            try { applied = this.applyResolvedChoice(id, current); }
            catch (error) {
                if (!(error instanceof UntrackedConflictError)) throw error;
                await this.recoverStored({ expected: this.saver.snapshot().text, newIds: [], excludeId: id });
                return;
            }
            if (!applied) {
                await this.recoverStored({ expected: this.saver.snapshot().text, newIds: [], excludeId: id });
                return;
            }
            this.rows.delete(id);
            this.knownConflictIds.delete(id);
            this.savedDrafts.delete(id);
            this.editDrafts.delete(id);
            this.refusals.delete(id);
            if (this.conflicts.project(this.buffer.getText()) !== current.text || this.pendingConflictUpdates().length > 0) this.saver.changed();
        } catch (error) {
            if (error instanceof NotesApiError && (error.code === "conflict_already_resolved" || error.code === "conflict_not_found")) {
                const recovery = { expected: this.saver.snapshot().text, newIds: [] };
                if (this.recoveryIsDurable(recovery)) {
                    if (await this.recoverStored({ ...recovery, excludeId: id })) {
                        this.showMessage("This conflict was already resolved.");
                    } else if (this.recoveryFailed !== undefined) {
                        this.rows.delete(id);
                        this.showMessage(`This conflict was already resolved. ${this.status.textContent}`, true);
                    }
                    this.observedConflictVersion = undefined;
                    return;
                }
                const removed = this.removeResolvedConflict(id, choice === "edited" ? text : undefined);
                if (removed !== null) {
                    try {
                        const current = await this.api.read(this.id);
                        if (this.stopped) return;
                        this.reconcile(this.saver.snapshot().text, current.text);
                        this.saver.reset(current.rev, current.text);
                        if (this.conflicts.project(this.buffer.getText()) !== current.text || this.pendingConflictUpdates().length > 0) this.saver.changed();
                        await this.refreshConflictMetadata();
                        this.showMessage("This conflict was already resolved.");
                    } catch (readError) {
                        if (readError instanceof UntrackedConflictError) {
                            if (await this.recoverStored({ expected: this.saver.snapshot().text, newIds: [], excludeId: id })) {
                                this.showMessage("This conflict was already resolved.");
                            }
                        } else {
                            const message = readError instanceof Error && readError.message ? readError.message : "Please try again.";
                            this.showMessage(`This conflict was already resolved. Could not refresh the note: ${message}`, true);
                        }
                    }
                }
                this.observedConflictVersion = undefined;
            } else if (error instanceof NotesApiError && (error.code === "paragraph_changed" || error.code === "conflict_unanchored")) {
                this.refusals.set(id, { code: error.code, currentText: error.currentText });
            } else if (error instanceof UntrackedConflictError) {
                await this.recoverStored({ expected: this.saver.snapshot().text, newIds: [], ...(resolved ? { excludeId: id } : {}) });
            } else {
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.showStatus("error", message);
            }
        } finally {
            this.choosing = false;
            if (!this.stopped) {
                this.buffer.view.dispatch({ effects: this.editability.reconfigure(editable(true)) });
                this.renderConflicts();
            }
        }
    }

    private renderConflicts(): void {
        if (this.renderQueued || this.stopped || (this.conflicts.isPaused() && this.editDrafts.size > 0)) return;
        this.renderQueued = true;
        queueMicrotask(() => {
            this.renderQueued = false;
            if (this.stopped || (this.conflicts.isPaused() && this.editDrafts.size > 0)) return;
            const text = this.buffer.sourceText();
            const tracked = this.conflicts.list(text);
            const hidden = new Set(tracked.flatMap(item => item.foldIds ?? []));
            const boxes: ConflictBox[] = [];
            for (const [id, row] of this.rows) {
                if (hidden.has(id)) continue;
                const live = tracked.find(item => item.id === id);
                const place = live ?? row.placement;
                const from = place?.from ?? 0;
                const to = place?.to ?? from;
                const mine = live === undefined ? row.conflict.mine
                    : live.mineInDocument === false ? live.mine : draftText(live.mine);
                let end = to;
                if (end > from && text.slice(end - 1, end) === "\n") end--;
                if (end > from && text.slice(end - 1, end) === "\r") end--;
                boxes.push({
                    conflict: { ...row.conflict, mine },
                    anchor: this.buffer.documentOffset(end),
                    from: this.buffer.documentOffset(from),
                    to: this.buffer.documentOffset(to),
                    busy: this.choosing || this.recovering || this.recoveryFailed !== undefined,
                    editDraft: this.editDrafts.get(id),
                    refusal: this.refusals.get(id),
                });
            }
            this.conflictBoxes.update(this.buffer.view, boxes);
            this.visibleConflictCount = boxes.length;
            this.refreshSettledStatus();
            refreshImageSources(this.buffer.view);
        });
    }
}

function isKnownAuthor(author: string): boolean {
    return author === "person" || author === "user" || author.startsWith("agent:") || author.startsWith("editor:");
}

function editable(value: boolean) {
    return [EditorView.editable.of(value), EditorState.readOnly.of(!value)];
}
