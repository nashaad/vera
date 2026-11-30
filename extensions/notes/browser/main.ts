import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import type { NoteCursor, NoteSummary } from "../types.ts";
import { NotesApi } from "./api.ts";
import type { ImportFiles } from "./import-files.ts";
import { NoteView } from "./note-view.ts";
import { installStyle } from "./styles.ts";
import { uploadPicker } from "./upload-picker.ts";

interface Context {
    readonly api: string;
    readonly desktop: VeraAnnexDesktopContext;
}

export function mount(root: HTMLElement, context: Context): () => void {
    installStyle();
    const page = new NotesPage(root, new NotesApi(context.api), context.desktop);
    page.start();
    return () => page.stop();
}

class NotesPage {
    private readonly search: HTMLInputElement;
    private readonly list: HTMLElement;
    private readonly paging: HTMLElement;
    private editor: HTMLElement;
    private readonly error: HTMLElement;
    private cursor: NoteCursor | null = null;
    private nextCursor: NoteCursor | null = null;
    private notes: readonly NoteSummary[] = [];
    private active: NoteView | undefined;
    private listGeneration = 0;
    private searchTimer: ReturnType<typeof setTimeout> | undefined;
    private switching = false;
    private stopped = false;

    constructor(
        private readonly root: HTMLElement,
        private readonly api: NotesApi,
        private readonly desktop: VeraAnnexDesktopContext,
    ) {
        const page = document.createElement("main");
        page.className = "notes-page";
        const header = document.createElement("div");
        header.className = "notes-header";
        const heading = document.createElement("h1");
        heading.textContent = "Notes";
        const create = button("New note", () => void this.create());
        const actions = document.createElement("div");
        actions.className = "notes-header-actions";
        actions.append(uploadPicker({
            filesLabel: "Upload files",
            folderLabel: "Upload folder",
            upload: files => this.upload(files),
            onError: error => this.showError(error),
        }), create);
        header.append(heading, actions);
        const tools = document.createElement("div");
        tools.className = "notes-tools";
        this.search = document.createElement("input");
        this.search.type = "search";
        this.search.className = "notes-search";
        this.search.placeholder = "Search notes";
        this.search.setAttribute("aria-label", "Search notes");
        this.search.addEventListener("input", () => {
            if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
            this.listGeneration++;
            this.searchTimer = setTimeout(() => {
                this.cursor = null;
                void this.refresh();
            }, 250);
        });
        tools.append(this.search);
        this.error = document.createElement("p");
        this.error.className = "notes-error";
        this.error.setAttribute("role", "alert");
        this.error.hidden = true;
        const layout = document.createElement("div");
        layout.className = "notes-layout";
        const sidebar = document.createElement("aside");
        sidebar.setAttribute("aria-label", "Note list");
        this.list = document.createElement("div");
        this.list.className = "notes-list";
        this.paging = document.createElement("div");
        this.paging.className = "notes-paging";
        sidebar.append(this.list, this.paging);
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor";
        const empty = document.createElement("p");
        empty.className = "notes-empty";
        empty.textContent = "Select a note or create one.";
        this.editor.append(empty);
        layout.append(sidebar, this.editor);
        page.append(header, tools, this.error, layout);
        this.root.replaceChildren(page);
    }

    start(): void {
        void this.refresh();
    }

    stop(): void {
        this.stopped = true;
        this.desktop.setContextProvider(undefined);
        if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
        const active = this.active;
        this.active = undefined;
        if (active !== undefined) void active.flush().finally(() => active.destroy());
    }

    private async refresh(): Promise<void> {
        const generation = ++this.listGeneration;
        try {
            const result = await this.api.list(this.search.value, this.cursor);
            if (this.stopped || generation !== this.listGeneration) return;
            this.notes = result.notes;
            this.nextCursor = result.next_cursor;
            this.showError();
            this.renderList();
        } catch (error) {
            if (!this.stopped && generation === this.listGeneration) this.showError(error);
        }
    }

    private renderList(): void {
        this.list.replaceChildren();
        if (this.notes.length === 0) {
            const empty = document.createElement("p");
            empty.className = "notes-muted";
            empty.textContent = this.search.value ? "No matching notes." : "No notes yet.";
            this.list.append(empty);
        }
        for (const note of this.notes) {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "notes-row";
            if (note.id === this.active?.id) row.setAttribute("aria-current", "true");
            const title = document.createElement("span");
            title.className = "notes-row-title";
            title.textContent = note.title || "Untitled note";
            const date = document.createElement("span");
            date.className = "notes-row-date";
            date.textContent = new Date(note.updatedAt).toLocaleDateString();
            row.append(title, date);
            row.addEventListener("click", () => void this.open(note.id));
            this.list.append(row);
        }
        this.paging.replaceChildren();
        if (this.cursor !== null) {
            this.paging.append(button("First page", () => {
                this.cursor = null;
                void this.refresh();
            }));
        }
        if (this.nextCursor !== null) {
            this.paging.append(button("Next page", () => {
                this.cursor = this.nextCursor;
                void this.refresh();
            }));
        }
    }

    private async open(id: string): Promise<void> {
        if (this.switching || id === this.active?.id) return;
        this.switching = true;
        try {
            if (this.active !== undefined && !await this.active.flush()) return;
            await this.showNote(id);
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.switching = false;
        }
    }

    private async create(): Promise<void> {
        if (this.switching) return;
        this.switching = true;
        try {
            if (this.active !== undefined && !await this.active.flush()) return;
            const created = await this.api.create();
            if (this.stopped) return;
            if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
            this.search.value = "";
            this.cursor = null;
            await this.showNote(created.id, true);
            await this.refresh();
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.switching = false;
        }
    }

    private async upload(files: ImportFiles): Promise<void> {
        if (this.switching) throw new Error("Another note operation is in progress.");
        this.switching = true;
        try {
            if (this.active !== undefined && !await this.active.flush()) return;
            const uploaded = await this.api.upload(files);
            if (this.stopped) return;
            if (this.active !== undefined && !await this.active.flush()) {
                await this.refresh();
                return;
            }
            if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
            this.search.value = "";
            this.cursor = null;
            await this.showNote(uploaded.note.id);
            await this.refresh();
        } finally {
            this.switching = false;
        }
    }

    private async showNote(id: string, focusTitle = false): Promise<void> {
        const note = await this.api.read(id);
        if (this.stopped) return;
        this.active?.destroy();
        this.active = new NoteView(this.api, id, note, () => void this.refresh(), this.desktop);
        const active = this.active;
        this.desktop.setContextProvider(() => active.contextItem());
        this.editor.replaceWith(this.active.element);
        this.editor = this.active.element;
        this.showError();
        this.renderList();
        if (focusTitle) this.active.focusTitle();
    }

    private showError(error?: unknown): void {
        this.error.hidden = error === undefined;
        if (error !== undefined) {
            const message = error instanceof Error && error.message ? error.message : "Please try again.";
            this.error.textContent = `Notes: ${message}`;
        }
    }
}

function button(label: string, onClick: () => void): HTMLButtonElement {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "notes-button";
    element.textContent = label;
    element.addEventListener("click", onClick);
    return element;
}
