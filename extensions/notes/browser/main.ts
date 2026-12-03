import { divider } from "./discovery-divider.ts";
import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { Discovery } from "./discovery.ts";
import { NotesApi, NotesApiError, type EditorIdentity, type EditorPage } from "./api.ts";
import { EditorPicker, sameEditor } from "./editor-picker.ts";
import { NoteView } from "./note-view.ts";
import { placeConflict, type LoadedConflict } from "./conflict-placement.ts";
import { installStyle } from "./styles.ts";

interface Context {
    readonly api: string;
    readonly desktop: VeraAnnexDesktopContext;
}

export function mount(root: HTMLElement, context: Context): () => void {
    installStyle();
    const page = new NotesPage(root, new NotesApi(context.api), context.desktop);
    page.start();
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    const hidden = () => { if (doc.visibilityState === "hidden") page.hidden(); };
    const leave = () => page.leave();
    const resume = (event: PageTransitionEvent) => { if (event.persisted) page.resume(); };
    doc.addEventListener("visibilitychange", hidden);
    win?.addEventListener("pagehide", leave);
    win?.addEventListener("pageshow", resume);
    return () => {
        doc.removeEventListener("visibilitychange", hidden);
        win?.removeEventListener("pagehide", leave);
        win?.removeEventListener("pageshow", resume);
        page.stop();
    };
}

class NoteUnavailableError extends Error {
    constructor() {
        super("This note is no longer available. Choose another note or create one.");
    }
}

class NotesPage {
    private readonly discovery: Discovery;
    private editor: HTMLElement;
    private readonly error: HTMLElement;
    private readonly editorError: HTMLElement;
    private active: NoteView | undefined;
    private switching = false;
    private stopped = false;
    private suspended = false;
    private picker: EditorPicker | undefined;
    private pages: readonly EditorPage[] = [];
    private selected: EditorIdentity | null = null;

    constructor(
        private readonly root: HTMLElement,
        private readonly api: NotesApi,
        private readonly desktop: VeraAnnexDesktopContext,
    ) {
        const page = document.createElement("main");
        page.className = "notes-page";
        this.error = alert();
        this.editorError = alert();
        const layout = document.createElement("div");
        layout.className = "notes-layout";
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor";
        const empty = document.createElement("p");
        empty.className = "notes-empty";
        empty.textContent = "Select a note or create one.";
        this.editor.append(empty);
        this.discovery = new Discovery(this.api, {
            open: id => this.open(id),
            showFolder: folderPage => this.showFolder(folderPage),
            create: folder => this.create(folder),
            rename: (id, title) => this.rename(id, title),
            error: error => this.showError(error),
        }, layout);
        const column = document.createElement("div");
        column.className = "notes-editor-column";
        const strip = document.createElement("div");
        strip.className = "notes-strip";
        strip.append(this.discovery.parts.toggle);
        column.append(strip, this.editor);
        layout.append(this.discovery.element, divider(layout, "--notes-browse-width", "Resize Discovery", 68, 22, 78), column);
        page.append(this.error, this.editorError, layout);
        this.root.replaceChildren(page);
    }

    start(): void {
        this.discovery.start();
    }

    hidden(): void {
        this.active?.hidden();
    }

    resume(): void {
        this.suspended = false;
        this.active?.resume();
    }

    leave(): void {
        this.suspended = true;
        this.active?.leave();
    }

    stop(): void {
        this.stopped = true;
        this.desktop.setContextProvider(undefined);
        this.picker?.destroy();
        this.discovery.stop();
        const active = this.active;
        this.active = undefined;
        if (active !== undefined) {
            if (this.suspended) active.destroy();
            else void active.flush().then(() => active.destroy(), () => active.destroy());
        }
    }

    private async open(id: string, paragraph: number | null = null, blockId?: string | null, rev?: number, heading?: string | null): Promise<boolean> {
        if (this.switching) return false;
        if (id === this.active?.id) {
            if (heading != null) this.active.scrollToHeading(heading);
            else if (paragraph !== null) await this.active.scrollToParagraph(paragraph, blockId, rev);
            return true;
        }
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            await this.showNote(id, paragraph, blockId, rev, heading);
            return this.active?.id === id;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
        }
    }

    private async showFolder(folderPage: HTMLElement): Promise<boolean> {
        if (this.switching || !await this.flushForNavigation() || this.stopped) return false;
        this.active?.destroy();
        this.active = undefined;
        this.picker?.destroy();
        this.picker = undefined;
        this.desktop.setContextProvider(undefined);
        this.showEditorError();
        this.editor.replaceWith(folderPage);
        this.editor = folderPage;
        return true;
    }

    private async rename(id: string, title: string): Promise<void> {
        if (this.active?.id !== id) {
            await this.api.rename(id, title);
            return;
        }
        if (!await this.active.renameTo(title)) throw new Error("Could not rename the note.");
    }

    private async create(folder: string): Promise<boolean> {
        if (this.switching) return false;
        const previous = this.active;
        this.setSwitching(true);
        let created = false;
        try {
            if (!await this.flushForNavigation()) return false;
            const note = await this.api.create();
            if (folder) await this.api.library("moveNote", { id: note.id, folder });
            if (this.stopped) return false;
            await this.showNote(note.id);
            created = true;
            return true;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
            if (created && !this.stopped) this.active?.focusTitle();
            else if (!this.stopped && this.active === previous) previous?.restoreTitleFocus();
        }
    }

    private async flushForNavigation(): Promise<boolean> {
        const active = this.active;
        if (active === undefined || await active.flush()) return true;
        const message = active.saveFailureMessage();
        if (message !== undefined && !this.stopped) this.showError(new Error(message));
        return false;
    }

    private async showNote(id: string, paragraph: number | null = null, blockId?: string | null, rev?: number, heading?: string | null): Promise<void> {
        const previous = this.active;
        const previousText = previous?.text();
        const note = await this.api.read(id).catch((error: unknown) => {
            if (error instanceof NotesApiError && error.status === 404) throw new NoteUnavailableError();
            throw error;
        });
        const imageHead = note.text.includes("![") ? this.api.head(id).catch(() => undefined) : undefined;
        const page = await this.api.conflicts(id);
        const initialImageVersion = (await imageHead)?.image_version;
        const conflicts: LoadedConflict[] = [];
        const revisions = new Map<number, string | undefined>([[note.rev, note.text]]);
        for (const conflict of page.conflicts) {
            if (!revisions.has(conflict.rev)) {
                try {
                    revisions.set(conflict.rev, (await this.api.revision(id, conflict.rev)).text);
                } catch {
                    revisions.set(conflict.rev, undefined);
                }
            }
            const original = revisions.get(conflict.rev);
            conflicts.push(original === undefined
                ? { conflict: { ...conflict, at: null }, placement: undefined }
                : { conflict, placement: placeConflict(conflict, original, note.text) });
        }
        if (this.stopped) return;
        if (previous !== undefined && previous.text() !== previousText) throw new Error("The open note changed. Try opening the target again.");
        this.picker?.destroy();
        this.active?.destroy();
        this.active = new NoteView(this.api, id, note, () => this.discovery.refresh(), this.desktop, {
            initialConflicts: conflicts,
            initialImageVersion,
            open: (target, line, targetBlock, targetRev, targetHeading) => void this.open(target, line, targetBlock, targetRev, targetHeading),
            restored: (target, line, targetBlock, targetRev) => void this.openRestored(target, line, targetBlock, targetRev),
        });
        const active = this.active;
        active.setSwitching(this.switching);
        this.selected = null;
        this.pages = [];
        this.picker = new EditorPicker(editor => void this.selectEditor(editor), () => void this.makeDefault());
        active.addEditorPicker(this.picker.element);
        this.updatePicker();
        this.desktop.setContextProvider(() => active.contextItem());
        this.editor.replaceWith(this.active.element);
        this.editor = this.active.element;
        this.showError();
        this.discovery.markSelected(id);
        if (heading != null) this.active.scrollToHeading(heading);
        else if (paragraph !== null) await this.active.scrollToParagraph(paragraph, blockId, rev);
        await this.loadEditors(active);
    }

    private async openRestored(id: string, paragraph: number | null, blockId?: string | null, rev?: number): Promise<void> {
        if (this.switching) return;
        this.setSwitching(true);
        try {
            if (this.active !== undefined && !await this.active.flush()) return;
            if (this.active?.id === id) {
                if (paragraph !== null) await this.active.scrollToParagraph(paragraph, blockId, rev);
                return;
            }
            await this.showNote(id, paragraph, blockId, rev);
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.setSwitching(false);
        }
    }

    private async loadEditors(active: NoteView): Promise<void> {
        this.showEditorError();
        const preference = this.api.editorDefault().catch(() => null);
        try {
            const pages = await this.api.editors();
            if (this.stopped || this.active !== active) return;
            this.pages = pages;
            this.updatePicker();
            const saved = await preference;
            if (this.stopped || this.active !== active) return;
            if (saved !== null) {
                if (!pages.some(page => sameEditor(page, saved))) {
                    this.showEditorError(new Error(`Default editor ${saved.extensionId} / ${saved.pageId} is unavailable. Using Vera editor.`));
                } else {
                    await this.openEditor(saved, active);
                }
            }
        } catch (error) {
            if (!this.stopped && this.active === active) this.showEditorError(error);
        }
    }

    private async selectEditor(editor: EditorIdentity | null): Promise<void> {
        if (this.switching || this.stopped || this.active === undefined) return;
        const active = this.active;
        this.setSwitching(true);
        this.updatePicker();
        try {
            this.showEditorError();
            if (editor === null) this.selected = null;
            else await this.openEditor(editor, active);
        } catch (error) {
            if (!this.stopped) this.showEditorError(error);
        } finally {
            this.setSwitching(false);
            if (!this.stopped && this.active === active) active.restoreTitleFocus();
        }
    }

    private async openEditor(editor: EditorIdentity, active: NoteView): Promise<void> {
        if (!await active.flush() || this.stopped || this.active !== active) return;
        const opened = await this.desktop.openPage({ extensionId: editor.extensionId, pageId: editor.pageId, query: { note: active.id } });
        if (this.stopped || this.active !== active) return;
        if (!opened) throw new Error("Could not open the editor. Your note remains in Notes.");
        this.selected = editor;
        this.updatePicker();
    }

    private async makeDefault(): Promise<void> {
        if (this.switching || this.stopped || this.active === undefined) return;
        const active = this.active;
        this.setSwitching(true);
        this.updatePicker();
        try {
            this.showEditorError();
            await this.api.setEditorDefault(this.selected);
        } catch (error) {
            if (!this.stopped) this.showEditorError(error);
        } finally {
            this.setSwitching(false);
            if (!this.stopped && this.active === active) active.restoreTitleFocus();
        }
    }

    private setSwitching(disabled: boolean): void {
        this.switching = disabled;
        this.discovery.newNote.disabled = disabled;
        this.active?.setSwitching(disabled);
        this.updatePicker();
    }

    private updatePicker(): void {
        this.picker?.update(this.pages, this.selected, this.switching);
    }

    private showEditorError(error?: unknown): void {
        this.editorError.hidden = error === undefined;
        if (error !== undefined) this.editorError.textContent = `Notes: ${error instanceof Error && error.message ? error.message : "Please try again."}`;
    }

    private showError(error?: unknown): void {
        if (error instanceof NoteUnavailableError && this.active === undefined) {
            this.error.hidden = true;
            const empty = document.createElement("p");
            empty.className = "notes-empty notes-error";
            empty.setAttribute("role", "alert");
            empty.textContent = error.message;
            this.editor.replaceChildren(empty);
            return;
        }
        this.error.hidden = error === undefined;
        if (error !== undefined) {
            const message = error instanceof Error && error.message ? error.message : "Please try again.";
            this.error.textContent = message === "That file is empty." ? message : `Notes: ${message}`;
        }
    }
}

function alert(): HTMLElement {
    const element = document.createElement("p");
    element.className = "notes-error";
    element.setAttribute("role", "alert");
    element.hidden = true;
    return element;
}
