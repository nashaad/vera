import type { NoteConflict } from "../types.ts";
import { type NoteContent, NotesApi } from "./api.ts";
import { EditorBuffer } from "./editor-buffer.ts";
import { SaveLoop, type SaveStatus } from "./save-loop.ts";

export class NoteView {
    readonly element: HTMLElement;
    private readonly title: HTMLInputElement;
    private readonly status: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly buffer: EditorBuffer;
    private readonly saver: SaveLoop;
    private savedTitle: string;
    private renaming: Promise<boolean> | undefined;

    constructor(
        private readonly api: NotesApi,
        readonly id: string,
        note: NoteContent,
        private readonly onRename: () => void,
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
        this.notice = document.createElement("div");
        this.notice.hidden = true;
        this.notice.className = "notes-notice";
        this.notice.setAttribute("role", "status");
        const editor = document.createElement("div");
        editor.className = "notes-editor-content";
        this.element.append(head, this.notice, editor);
        this.buffer = new EditorBuffer(editor, note.text, () => this.saver.changed());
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
        const saved = await this.saver.saveNow();
        const named = await this.saveTitle();
        return saved && named;
    }

    focusTitle(): void {
        this.title.focus();
        this.title.select();
    }

    destroy(): void {
        this.buffer.destroy();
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
