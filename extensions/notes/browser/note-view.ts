import { syntaxTree } from "@codemirror/language";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import type { VeraAnnexContextItem, VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { blockAt, blocks, mapBlock } from "../blocks.ts";
import type { NoteConflict } from "../types.ts";
import { type NoteContent, NotesApi, NotesRequestError } from "./api.ts";
import { createDraftChips } from "./draft-chips.ts";
import { EditorBuffer } from "./editor-buffer.ts";
import { SaveLoop, type SaveStatus } from "./save-loop.ts";
import { NoteLinks } from "./links.ts";

export class NoteView {
    readonly element: HTMLElement;
    private readonly title: HTMLInputElement;
    private readonly status: HTMLElement;
    private readonly notice: HTMLElement;
    private readonly contextNotice: HTMLElement;
    private readonly stopDraftChips: () => void;
    private readonly buffer: EditorBuffer;
    private readonly saver: SaveLoop;
    private readonly links: NoteLinks;
    private savedTitle: string;
    private renaming: Promise<boolean> | undefined;
    private menu: HTMLElement | undefined;
    private destroyed = false;

    constructor(
        private readonly api: NotesApi,
        readonly id: string,
        note: NoteContent,
        private readonly onRename: () => void,
        desktop: VeraAnnexDesktopContext,
        open: (id: string, paragraph: number | null) => void = () => {},
        restored: (id: string, paragraph: number | null) => void = open,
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
        const editor = document.createElement("div");
        editor.className = "notes-editor-content";
        this.element.append(head, chips.element, this.contextNotice, this.notice, editor);
        this.links = new NoteLinks(api, id, open, message => this.showMessage(message, true), () => this.flush(), restored,
            (target, blockId) => this.restoreParagraph(target, blockId));
        this.element.append(this.links.backlinks);
        this.buffer = new EditorBuffer(editor, note.text, () => this.saver.changed(), target => this.links.embed(target));
        this.buffer.view.contentDOM.addEventListener("click", (event) => {
            if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return;
            const position = this.buffer.view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (position === null) return;
            const line = this.buffer.view.state.doc.lineAt(position);
            for (const match of line.text.matchAll(/(?<!!)\[\[([^\]\r\n]+)\]\]/g)) {
                const start = line.from + match.index!;
                if (position >= start && position <= start + match[0].length && match[1]) {
                    let node = syntaxTree(this.buffer.view.state).resolveInner(start, 1);
                    while (node.parent && !["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) node = node.parent;
                    if (["FencedCode", "CodeBlock", "InlineCode"].includes(node.name)) return;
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
            onStatus: (status, message) => this.showStatus(status, message),
            onConflicts: conflicts => this.showConflicts(conflicts),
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

    text(): string {
        return this.buffer.getText();
    }

    scrollToParagraph(paragraph: number): void {
        this.buffer.scrollToParagraph(paragraph);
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
        this.menu?.remove();
        this.links.destroy();
        this.stopDraftChips();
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
            await navigator.clipboard.writeText(`[[${this.savedTitle}#^${id}]]`);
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
