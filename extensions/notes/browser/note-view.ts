import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import type { VeraAnnexContextItem, VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import type { NoteConflict } from "../types.ts";
import { type NoteContent, NotesApi } from "./api.ts";
import { createDraftChips } from "./draft-chips.ts";
import { EditorBuffer } from "./editor-buffer.ts";
import { HistoryView } from "./history-view.ts";
import { SaveLoop, type SaveStatus } from "./save-loop.ts";

export class NoteView {
    readonly element: HTMLElement;
    private readonly title: HTMLInputElement;
    private readonly status: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly contextNotice: HTMLElement;
    private readonly stopDraftChips: () => void;
    private readonly buffer: EditorBuffer;
    private readonly saver: SaveLoop;
    private savedTitle: string;
    private renaming: Promise<boolean> | undefined;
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
        desktop: VeraAnnexDesktopContext,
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
        const chips = createDraftChips(desktop, () => this.currentTitle());
        this.stopDraftChips = chips.destroy;
        this.contextNotice = document.createElement("p");
        this.contextNotice.className = "notes-context-notice";
        this.contextNotice.setAttribute("role", "status");
        this.contextNotice.hidden = true;
        this.notice = document.createElement("div");
        this.notice.hidden = true;
        this.notice.className = "notes-notice";
        this.notice.setAttribute("role", "status");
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
        this.element.append(head, chips.element, this.contextNotice, tabs, this.notice, this.editor);
        this.buffer = new EditorBuffer(this.editor, note.text, () => this.saver.changed());
        this.saver = new SaveLoop({
            rev: note.rev,
            text: note.text,
            buffer: this.buffer,
            save: (rev, text) => this.api.save(this.id, rev, text),
            onStatus: (status, message) => this.showStatus(status, message),
            onConflicts: conflicts => this.showConflicts(conflicts),
        });
        this.element.addEventListener("keydown", (event) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                event.stopPropagation();
                void this.flush();
            }
        });
    }

    async flush(): Promise<boolean> {
        if (this.transition !== undefined) await this.transition;
        const saved = await this.saver.saveNow();
        const named = await this.saveTitle();
        return saved && named;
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
        this.destroyed = true;
        this.stopDraftChips();
        this.history?.destroy();
        this.buffer.destroy();
    }

    private currentTitle(): string {
        return this.title.value.trim() || "Untitled note";
    }

    private async showHistory(): Promise<void> {
        if (this.history !== undefined || this.transition !== undefined) return;
        this.editor.hidden = true;
        const pending = (async () => {
            if (!await this.saver.saveNow() || !await this.saveTitle() || this.destroyed) {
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
        if (this.transition !== undefined) return;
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
        else this.status.textContent = `Save failed: ${message ?? "Please try again."} Press Cmd+S to retry.`;
    }

    private showConflicts(conflicts: readonly NoteConflict[]): void {
        this.notice.replaceChildren();
        const heading = document.createElement("p");
        heading.textContent = `${conflicts.length} ${conflicts.length === 1 ? "conflict" : "conflicts"}. The stored text was kept:`;
        this.notice.append(heading);
        for (const conflict of conflicts) {
            const pair = document.createElement("div");
            pair.className = "notes-conflict";
            pair.append(conflictText("Kept text", conflict.kept), conflictText("Your text", conflict.mine));
            this.notice.append(pair);
        }
        this.notice.hidden = false;
    }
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
