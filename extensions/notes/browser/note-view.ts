import { syntaxTree } from "@codemirror/language";
import { ChangeSet } from "@codemirror/state";
import { refreshImageSources } from "../../../packages/notes/src/index.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import type { VeraAnnexContextItem, VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { LINK_INDEX_EXPORT_MESSAGE } from "../block-frontmatter.ts";
import { blockAt, blocks, mapBlock } from "../blocks.ts";
import { noteChanges } from "../changes.ts";
import { lines } from "../core/diff.ts";
import { escapeWikiTitle } from "../link-target.ts";
import type { NoteConflict, NoteMark } from "../types.ts";
import { type NoteContent, NotesApi, NotesRequestError } from "./api.ts";
import { ConflictBuffer, UNTRACKED_CONFLICT_MESSAGE, UntrackedConflictError } from "./conflict-buffer.ts";
import { createDraftChips } from "./draft-chips.ts";
import { EditorBuffer } from "./editor-buffer.ts";
import { HistoryView } from "./history-view.ts";
import { NoteLinks, type OpenLink } from "./links.ts";
import { imageEmbed, imageResolver } from "./image-view.ts";
import type { ImportFiles } from "./import-files.ts";
import { PollLoop, type PollLoopOptions } from "./poll-loop.ts";
import { addRemoteMarks, remoteMarks } from "./remote-marks.ts";
import { applyPatch, SaveLoop, type SaveStatus } from "./save-loop.ts";
import { uploadPicker } from "./upload-picker.ts";

export interface NoteViewOptions {
    readonly pollTiming?: Pick<PollLoopOptions, "now" | "setTimer" | "clearTimer">;
    readonly open?: OpenLink;
    readonly restored?: OpenLink;
}

export class NoteView {
    readonly element: HTMLElement;
    private readonly title: HTMLInputElement;
    private readonly status: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly contextNotice: HTMLElement;
    private readonly uploadWarnings: HTMLElement;
    private readonly stopDraftChips: () => void;
    private readonly buffer: EditorBuffer;
    private readonly conflicts = new ConflictBuffer();
    private readonly saver: SaveLoop;
    private readonly links: NoteLinks;
    private menu: HTMLElement | undefined;
    private readonly poller: PollLoop;
    private savedConflicts: readonly NoteConflict[] = [];
    private stopped = false;
    private paneVisible = typeof IntersectionObserver === "undefined";
    private liveError = false;
    private applyingRemote = false;
    private savedTitle: string;
    private renaming: Promise<boolean> | undefined;
    private imageVersion = 0;
    private observedImageVersion = 0;
    private busy = false;
    private readonly editor: HTMLElement;
    private readonly noteTab: HTMLButtonElement;
    private readonly historyTab: HTMLButtonElement;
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
        this.element = document.createElement("section");
        this.element.className = "notes-editor";
        this.element.setAttribute("aria-label", "Open note");
        const head = document.createElement("div");
        head.className = "notes-editor-head";
        this.title = document.createElement("input");
        this.title.className = "notes-title";
        this.title.setAttribute("aria-label", "Note title");
        this.title.value = note.title;
        this.title.addEventListener("change", () => void this.saveTitle());
        this.title.addEventListener("keydown", (event) => {
            if (event.key === "Enter") this.title.blur();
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
        this.uploadWarnings = document.createElement("div");
        this.uploadWarnings.className = "notes-upload-warnings";
        this.uploadWarnings.setAttribute("role", "status");
        this.uploadWarnings.hidden = true;
        const actions = document.createElement("div");
        actions.className = "notes-editor-actions";
        actions.append(uploadPicker({
            filesLabel: "Upload into this note",
            folderLabel: "Upload folder into this note",
            upload: files => this.upload(files),
            onError: error => this.showOperationError("Upload failed", error),
        }));
        const exportButton = document.createElement("button");
        exportButton.type = "button";
        exportButton.className = "notes-button";
        exportButton.textContent = "Export";
        exportButton.addEventListener("click", () => this.export());
        actions.append(exportButton);
        const tabs = document.createElement("div");
        tabs.className = "notes-tabs";
        this.noteTab = document.createElement("button");
        this.noteTab.type = "button";
        this.noteTab.textContent = "Note";
        this.noteTab.setAttribute("aria-current", "true");
        this.historyTab = document.createElement("button");
        this.historyTab.type = "button";
        this.historyTab.textContent = "History";
        this.noteTab.addEventListener("click", () => this.showNote());
        this.historyTab.addEventListener("click", () => void this.showHistory());
        tabs.append(this.noteTab, this.historyTab);
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor-content";
        this.element.append(head, chips.element, this.contextNotice, tabs, actions, this.uploadWarnings, this.notice, this.editor);
        const open = options.open ?? (() => {});
        this.links = new NoteLinks(api, id, open, message => this.showMessage(message, true), () => this.flush(), options.restored ?? open,
            (target, blockId) => this.restoreParagraph(target, blockId));
        this.element.append(this.links.backlinks);
        const resolve = imageResolver(this.api, this.id, () => this.imageVersion);
        const resolveImageEmbed = imageEmbed(resolve);
        this.buffer = new EditorBuffer(
            this.editor,
            note.text,
            () => {
                this.saver.changed();
                this.renderConflicts();
            },
            (changes, oldText) => {
                if (this.applyingRemote) return;
                const wasPaused = this.conflicts.isPaused();
                this.conflicts.map(changes, oldText);
                if (!wasPaused && this.conflicts.isPaused()) {
                    this.saver.changed();
                    this.renderConflicts();
                }
            },
            [remoteMarks],
            { imageResolver: resolve, resolveEmbed: target => resolveImageEmbed(target) ?? this.links.embed(target) },
        );
        this.buffer.view.contentDOM.addEventListener("click", (event) => {
            const mac = /^Mac/i.test(navigator.platform);
            if (event.button !== 0 || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey)) return;
            const position = this.buffer.view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (position === null) return;
            const line = this.buffer.view.state.doc.lineAt(position);
            for (const match of line.text.matchAll(/(?<!!)\[\[((?:\\.|[^\\\]\r\n])+)\]\]/g)) {
                const start = line.from + match.index!;
                if (position >= start && position <= start + match[0].length && match[1]) {
                    let node = syntaxTree(this.buffer.view.state).resolveInner(start, 1);
                    while (node.parent && !["FencedCode", "CodeBlock", "InlineCode", "Link", "Image"].includes(node.name)) node = node.parent;
                    if (["FencedCode", "CodeBlock", "InlineCode", "Link", "Image"].includes(node.name)) return;
                    if (line.text[match.index! + match[0].length] === "(") return;
                    let slashes = 0;
                    for (let index = match.index! - 1; index >= 0 && line.text[index] === "\\"; index--) slashes++;
                    if (slashes % 2 !== 0) return;
                    event.preventDefault();
                    this.links.follow(match[1]);
                    break;
                }
            }
        });
        this.saver = new SaveLoop({
            rev: note.rev,
            text: note.text,
            buffer: this.buffer,
            save: (rev, text) => this.api.save(this.id, rev, text),
            prepareText: () => this.conflicts.project(this.buffer.getText()),
            blockedReason: () => this.conflicts.isPaused() ? UNTRACKED_CONFLICT_MESSAGE : undefined,
            applySaveResult: (sent, saved, patch) => {
                if (this.conflicts.list(this.buffer.getText()).length === 0) {
                    if (patch !== null) this.buffer.applyPatch(patch);
                } else {
                    this.reconcile(sent, saved);
                }
            },
            onStatus: (status, message) => this.showStatus(status, message),
            onConflicts: (conflicts) => {
                this.savedConflicts = conflicts;
                this.renderConflicts();
            },
        });
        this.buffer.view.contentDOM.addEventListener("contextmenu", (event) => {
            event.preventDefault();
            this.menu?.remove();
            const position = this.buffer.view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? this.buffer.view.state.selection.main.head;
            const line = this.buffer.view.state.doc.lineAt(position);
            const originalDocument = this.buffer.getText();
            const menu = document.createElement("div");
            menu.className = "notes-context-menu";
            menu.style.left = `${event.clientX}px`;
            menu.style.top = `${event.clientY}px`;
            menu.setAttribute("role", "menu");
            menu.addEventListener("keydown", event => {
                if (event.key === "Escape") { event.preventDefault(); menu.remove(); this.buffer.view.focus(); }
            });
            const copy = document.createElement("button");
            copy.type = "button";
            copy.setAttribute("role", "menuitem");
            copy.textContent = "Copy link to paragraph";
            copy.addEventListener("click", () => {
                menu.remove();
                void this.copyParagraph(line.number - 1, originalDocument);
            });
            menu.append(copy);
            this.element.append(menu);
            this.menu = menu;
            copy.focus();
        });
        this.poller = new PollLoop({
            ...options.pollTiming,
            poll: () => this.poll(),
            isSaving: () => this.busy || this.saver.isSaving() || this.conflicts.isPaused(),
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
                if (this.stopped) return;
                if (error instanceof UntrackedConflictError) {
                    this.pauseLiveUpdates();
                    return;
                }
                this.liveError = true;
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.status.textContent = `Live update failed: ${message}`;
                this.status.classList.add("notes-error");
            },
        });
        this.poller.start();
        this.element.addEventListener("keydown", (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                event.stopPropagation();
                void this.flush();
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
        return saved && named && this.conflicts.list(this.buffer.getText()).length === 0;
    }

    text(): string {
        return this.buffer.getText();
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
            const changes = ChangeSet.of(noteChanges(base, text), base.length);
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
            if (saved) {
                this.imageVersion++;
                refreshImageSources(this.buffer.view);
                this.onRename();
            }
        } finally {
            if (!this.destroyed) {
                this.title.readOnly = false;
                this.buffer.setReadOnly(false);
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
            if (error instanceof NotesRequestError && error.message === LINK_INDEX_EXPORT_MESSAGE) this.showMessage(LINK_INDEX_EXPORT_MESSAGE, true);
            else this.showExportError();
        });
    }

    addEditorPicker(element: HTMLElement): void {
        this.element.querySelector(".notes-editor-head")?.append(element);
    }

    focusTitle(): void {
        this.title.focus();
        this.title.select();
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
        this.menu?.remove();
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
    }

    private async copyParagraph(paragraph: number, originalDocument: string): Promise<void> {
        try {
            const originalBlock = blockAt(blocks(originalDocument), paragraph);
            if (!originalBlock) throw new Error("No paragraph at that position.");
            if (!await this.flush() || !await this.saver.saveNow()) return;
            if (this.destroyed) return;
            const target = mapBlock(originalDocument, this.buffer.getText(), originalBlock);
            if (!target) throw new Error("The paragraph changed. Try copying the link again.");
            const id = await this.saver.blockId(() => target.start, (rev, index) => this.api.blockId(this.id, rev, index));
            if (this.destroyed) return;
            const current = await this.api.read(this.id);
            if (this.destroyed) return;
            if (current.title !== this.savedTitle) {
                if (this.title.value.trim() === this.savedTitle) this.title.value = current.title;
                this.savedTitle = current.title;
                this.onRename();
            }
            await navigator.clipboard.writeText(`[[${escapeWikiTitle(current.title)}#^${id}]]`);
            if (!this.destroyed) this.showMessage("Link copied.");
        } catch (error) {
            if (!this.destroyed) {
                this.showMessage(error instanceof Error ? error.message : "Could not copy the link.", true);
                if (error instanceof NotesRequestError && error.code === "paragraph_changed" && error.currentText !== undefined) {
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

    private async showHistory(): Promise<void> {
        if (this.busy || this.history !== undefined || this.transition !== undefined) return;
        this.editor.hidden = true;
        const pending = (async () => {
            if (!await this.saver.saveNow() || !await this.saveTitle() || this.destroyed
                || this.conflicts.isPaused() || this.conflicts.list(this.buffer.getText()).length > 0) {
                if (!this.destroyed) this.editor.hidden = false;
                return;
            }
            this.noteTab.removeAttribute("aria-current");
            this.historyTab.setAttribute("aria-current", "true");
            this.history = new HistoryView(this.api, this.id, rev => this.restoreRevision(rev));
            this.element.append(this.history.element);
            this.history.open();
        })();
        this.transition = pending;
        try { await pending; } finally { if (this.transition === pending) this.transition = undefined; }
    }

    private showNote(): void {
        if (this.transition !== undefined) return;
        this.history?.destroy();
        this.history?.element.remove();
        this.history = undefined;
        this.editor.hidden = false;
        this.historyTab.removeAttribute("aria-current");
        this.noteTab.setAttribute("aria-current", "true");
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
        if (this.renaming !== undefined) return this.renaming;
        const pending = this.renameUntilCurrent();
        this.renaming = pending;
        void pending.then(() => {
            if (this.renaming === pending) this.renaming = undefined;
        });
        return pending;
    }

    private async renameUntilCurrent(): Promise<boolean> {
        while (this.title.value.trim() !== this.savedTitle) {
            const title = this.title.value.trim() || "Untitled note";
            try {
                await this.api.rename(this.id, title);
                this.savedTitle = title;
                if (!this.title.value.trim()) this.title.value = title;
                this.onRename();
            } catch (error) {
                const message = error instanceof Error && error.message ? error.message : "Please try again.";
                this.status.textContent = `Could not rename: ${message}`;
                this.status.classList.add("notes-error");
                return false;
            }
        }
        return true;
    }

    private showStatus(status: SaveStatus, message?: string): void {
        this.status.classList.toggle("notes-error", status === "error");
        if (status === "waiting") this.status.textContent = "Unsaved";
        else if (status === "saving") this.status.textContent = "Saving";
        else if (status === "saved") this.status.textContent = "Saved";
        else if (this.conflicts.isPaused()) this.status.textContent = message ?? UNTRACKED_CONFLICT_MESSAGE;
        else if (this.busy) this.status.textContent = `Upload failed: ${message ?? "Please try again."}`;
        else this.status.textContent = `Save failed: ${message ?? "Please try again."} Press Cmd+S to retry.`;
    }

    private showExportError(): void {
        this.status.textContent = "This file could not be saved.";
        this.status.classList.add("notes-error");
    }

    private showOperationError(label: string, error: unknown): void {
        const message = error instanceof Error && error.message ? error.message : "Please try again.";
        this.status.textContent = `${label}: ${message}`;
        this.status.classList.add("notes-error");
    }

    private async poll(): Promise<void> {
        const base = this.saver.snapshot();
        const head = await this.api.head(this.id);
        if (!this.canApply(base.rev)) return;
        if (head.image_version !== this.observedImageVersion) {
            this.observedImageVersion = head.image_version;
            this.imageVersion++;
            refreshImageSources(this.buffer.view);
        }
        if (head.rev <= base.rev) {
            await this.links.pollTarget();
            this.clearLiveError();
            return;
        }
        const changes = await this.api.changes(this.id, base.rev);
        if (!this.canApply(base.rev)) return;
        const text = "text" in changes ? changes.text : applyPatch(base.text, changes.patch);
        const applied = this.saver.receive(base.rev, changes.rev, text, () => {
            this.reconcile(base.text, text);
            this.showMarks(text, changes.marks);
        });
        if (applied) {
            this.links.refreshEmbeds();
            this.links.refreshBacklinks();
            this.imageVersion++;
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
            && !this.busy
            && this.transition === undefined
            && this.history === undefined
            && this.isVisible()
            && !this.conflicts.isPaused()
            && !this.saver.isSaving()
            && this.saver.snapshot().rev === rev;
    }

    private reconcile(base: string, head: string): void {
        const mine = this.buffer.getText();
        let result: ReturnType<ConflictBuffer["prepare"]>;
        try {
            result = this.conflicts.prepare(base, mine, head);
        } catch (error) {
            if (error instanceof UntrackedConflictError) this.pauseLiveUpdates();
            throw error;
        }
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
        this.saver.changed();
        this.renderConflicts();
    }

    private showMarks(head: string, marks: readonly NoteMark[]): void {
        const text = this.buffer.getText();
        const map = ChangeSet.of(noteChanges(head, text), head.length);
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
        if (!this.liveError) return;
        this.liveError = false;
        const status = this.buffer.getText() === this.saver.snapshot().text ? "saved" : "waiting";
        this.showStatus(status);
    }

    private renderConflicts(): void {
        const live = this.conflicts.list(this.buffer.getText());
        const count = this.savedConflicts.length + live.length;
        this.notice.replaceChildren();
        this.notice.hidden = count === 0;
        if (count === 0) return;
        const heading = document.createElement("p");
        heading.textContent = `${count} ${count === 1 ? "conflict" : "conflicts"}. The stored text was kept:`;
        this.notice.append(heading);
        for (const conflict of this.savedConflicts) {
            const pair = document.createElement("div");
            pair.className = "notes-conflict";
            pair.append(conflictText("Kept text", conflict.kept), conflictText("Your text", conflict.mine));
            this.notice.append(pair);
        }
        for (const conflict of live) {
            const pair = document.createElement("div");
            pair.className = "notes-conflict";
            const choices = document.createElement("div");
            choices.className = "notes-conflict-actions";
            for (const [label, choice] of [["Keep theirs", "theirs"], ["Use mine", "mine"]] as const) {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "notes-button";
                button.textContent = label;
                button.addEventListener("click", () => {
                    const changes = this.conflicts.resolve(conflict.id, choice, this.buffer.getText());
                    this.buffer.applyRemote(changes);
                    this.saver.changed();
                    this.renderConflicts();
                });
                choices.append(button);
            }
            pair.append(conflictText("Your text", conflict.mine), conflictText("Their text", conflict.kept), choices);
            this.notice.append(pair);
        }
    }
}

function isKnownAuthor(author: string): boolean {
    return author === "person" || author === "user" || author.startsWith("agent:") || author.startsWith("editor:");
}

function conflictText(label: string, text: string): HTMLElement {
    const block = document.createElement("div");
    const caption = document.createElement("span");
    caption.className = "notes-conflict-label";
    caption.textContent = label;
    const content = document.createElement("pre");
    content.textContent = text || "(deleted)";
    block.append(caption, content);
    return block;
}
