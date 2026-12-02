import { divider } from "./discovery-divider.ts";
import { relativeTime } from "../../../clients/ui/src/protocol/sessions.ts";
import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { Discovery } from "./discovery.ts";
import { sortLabels } from "../discovery-sort.ts";
import type { NoteSummary } from "../types.ts";
import { SEARCH_LIMIT_MESSAGE, searchWords } from "../search-query.ts";
import { NotesApi, NotesApiError, type EditorIdentity, type EditorPage } from "./api.ts";
import { EditorPicker, sameEditor } from "./editor-picker.ts";
import type { ImportFiles } from "./import-files.ts";
import { NoteView } from "./note-view.ts";
import { placeConflict, type LoadedConflict } from "./conflict-placement.ts";
import { installStyle } from "./styles.ts";
import { NO_MARKDOWN_MESSAGE, uploadPicker, type UploadPicker } from "./upload-picker.ts";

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
    private readonly createButton: HTMLButtonElement;
    private readonly sort = document.createElement("select");
    private readonly method = document.createElement("select");
    private readonly field = document.createElement("select");
    private readonly discovery: Discovery;
    private sortOverride: string | undefined;
    private pendingSort: string | undefined;
    private readonly search: HTMLInputElement;
    private readonly list: HTMLElement;
    private readonly paging: HTMLElement;
    private editor: HTMLElement;
    private readonly error: HTMLElement;
    private cursor: number | null = null;
    private nextCursor: number | null = null;
    private notes: readonly (NoteSummary & {snippet?:string})[] = [];
    private active: NoteView | undefined;
    private listGeneration = 0;
    private searchTimer: ReturnType<typeof setTimeout> | undefined;
    private refusedQuery: string | undefined;
    private switching = false;
    private focusedNote: string | undefined;
    private stopped = false;
    private suspended = false;
    private picker: EditorPicker | undefined;
    private pages: readonly EditorPage[] = [];
    private selected: EditorIdentity | null = null;
    private readonly editorError: HTMLElement;
    private readonly uploadWarnings: HTMLElement;
    private readonly uploadControls: UploadPicker;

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
        this.createButton = button("New note", () => void this.create());
        this.createButton.classList.add("notes-button-primary");
        const actions = document.createElement("div");
        actions.className = "notes-header-actions";
        this.uploadControls = uploadPicker({
            menuLabel: "Upload",
            icon: "upload",
            filesLabel: "Files",
            folderLabel: "Folder",
            upload: files => this.upload(files),
            onCancel: () => this.active?.restoreTitleFocus(),
            onError: error => {
                this.showError(error);
                this.active?.restoreTitleFocus();
            },
            onPickStart: () => { if (this.error.textContent === `Notes: ${NO_MARKDOWN_MESSAGE}`) this.showError(); },
        });
        actions.append(this.uploadControls.element, this.createButton);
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
            this.refusedQuery = undefined;
            if (searchWords(this.search.value) === undefined) {
                this.refuseSearch();
                return;
            }
            this.searchTimer = setTimeout(() => {
                this.cursor = null;
                void this.refresh();
            }, 250);
        });
        const searchField = document.createElement("label");
        searchField.className = "notes-search-field";
        searchField.append(searchIcon(), this.search);
        this.sort.setAttribute("aria-label", "Sort notes");
        for (const [key,label] of Object.entries(sortLabels)) this.sort.add(Object.assign(document.createElement("option"),{textContent:label,value:key}));
        this.sort.onchange = () => {
            this.sortOverride=undefined;
            this.pendingSort = this.sort.value;
            this.cursor = null;
            void this.refresh();
        };
        this.field.setAttribute("aria-label","Search field");
        for (const [key,label] of [["any","Any field"],["title","Title"],["text","Text"]] as const) this.field.add(Object.assign(document.createElement("option"),{textContent:label,value:key}));
        this.field.onchange = () => { this.cursor=null; void this.refresh(); };
        this.search.onkeydown = event => {
            if (event.key === "ArrowDown") { event.preventDefault(); this.list.querySelector<HTMLButtonElement>(".notes-row")?.focus(); }
        };
        this.method.setAttribute("aria-label","Search method");
        for(const [key,label] of [["keyword","Keyword"],["semantic","Semantic"]] as const)this.method.add(Object.assign(document.createElement("option"),{textContent:label,value:key}));
        this.method.onchange=()=>{this.field.hidden=this.method.value==="semantic";this.cursor=null;void this.refresh()};
        this.discovery=new Discovery(this.api,{
            refresh:()=>{this.cursor=null;void this.refresh()},
            open:id=>this.open(id),
            showFolder:async (page,title)=>{
                if(this.switching || !await this.flushForNavigation() || this.stopped) return false;
                this.active?.destroy();
                this.active=undefined;
                this.picker?.destroy();
                this.picker=undefined;
                this.desktop.setContextProvider(undefined);
                this.editor.replaceWith(page);
                this.editor=page;
                heading.textContent=title;
                return true;
            },
            error:e=>this.showError(e),
            capture:()=>({query:this.search.value,field:this.field.value,method:this.method.value,sort:this.sort.value}),
            restore:s=>{this.search.value=s.query;this.field.value=s.field;this.method.value=s.method||"keyword";this.field.hidden=this.method.value==="semantic";this.sortOverride=s.sort||undefined}
        });
        tools.append(this.discovery.scope,this.field,this.method,searchField,this.discovery.bar);
        const options=document.createElement("details");
        options.className="notes-discovery-options";
        const summary=document.createElement("summary");summary.textContent="View options";
        const sortLabel=document.createElement("label");sortLabel.append("Sort ",this.sort);
        this.discovery.secondary.prepend(sortLabel);
        options.append(summary,this.discovery.secondary);
        this.error = document.createElement("p");
        this.error.className = "notes-error";
        this.error.setAttribute("role", "alert");
        this.error.hidden = true;
        this.editorError = document.createElement("p");
        this.editorError.className = "notes-error";
        this.editorError.setAttribute("role", "alert");
        this.editorError.hidden = true;
        this.uploadWarnings = document.createElement("div");
        this.uploadWarnings.className = "notes-notice";
        this.uploadWarnings.setAttribute("role", "status");
        this.uploadWarnings.hidden = true;
        const layout = document.createElement("div");
        layout.className = "notes-layout";
        const sidebar = document.createElement("aside");
        sidebar.setAttribute("aria-label", "Note list");
        this.list = document.createElement("div");
        this.list.className = "notes-list";
        const loading = document.createElement("p");
        loading.className = "notes-empty notes-loading";
        loading.textContent = "Loading notes...";
        this.list.append(loading);
        this.paging = document.createElement("div");
        this.paging.className = "notes-paging";
        sidebar.append(this.list, this.paging);
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor";
        const empty = document.createElement("p");
        empty.className = "notes-empty";
        empty.textContent = "Select a note or create one.";
        this.editor.append(empty);
        const browser=document.createElement("section");browser.className="notes-discovery";
        const columns=document.createElement("div");columns.className="notes-discovery-columns";
        columns.append(this.discovery.nav,divider(columns,"--notes-nav-width","Resize folder navigation",32,22,60),sidebar);
        browser.append(header,tools,this.discovery.chips,options,this.error,this.uploadWarnings,columns);
        layout.append(browser,divider(layout,"--notes-browse-width","Resize Discovery",55,32,75),this.editor);
        page.append(this.editorError,layout);
        this.root.replaceChildren(page);
    }

    start(): void {
        void this.discovery.render();
        void this.refresh();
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
        this.uploadControls.destroy();
        this.picker?.destroy();
        if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
        const active = this.active;
        this.active = undefined;
        if (active !== undefined) {
            if (this.suspended) active.destroy();
            else void active.flush().then(() => active.destroy(), () => active.destroy());
        }
    }

    private async refresh(pressed?: HTMLButtonElement, previousCursor?: number | null): Promise<void> {
        const generation = ++this.listGeneration;
        if (this.refusedQuery === this.search.value || searchWords(this.search.value) === undefined) {
            this.refuseSearch();
            return;
        }
        try {
            const result = await this.api.discover(this.search.value, this.cursor ?? 0, { ...this.discovery.options(this.search.value), field: this.field.value, method:this.method.value, sort:this.sortOverride, saveSort: this.pendingSort }).catch((error: unknown) => {
                if (error instanceof TypeError) throw new Error("Could not load notes. Check your connection and try again.");
                throw error;
            });
            if (this.stopped || generation !== this.listGeneration) return;
            this.notes = result.notes;
            this.pendingSort = undefined;
            this.sort.value = result.sort;
            this.nextCursor = result.nextOffset;
            this.showError();
            this.renderList(pressed);
        } catch (error) {
            if (!this.stopped && generation === this.listGeneration) {
                if (pressed !== undefined) this.cursor = previousCursor ?? null;
                if (error instanceof Error && error.message === SEARCH_LIMIT_MESSAGE) this.refuseSearch();
                else {
                    this.list.querySelector(".notes-loading")?.remove();
                    this.showError(error);
                }
            }
        }
    }

    private refuseSearch(): void {
        this.refusedQuery = this.search.value;
        this.cursor = null;
        this.nextCursor = null;
        this.notes = [];
        this.renderList();
    }

    private renderList(pressed?: HTMLButtonElement): void {
        const pagerFocused = pressed !== undefined && document.activeElement === pressed;
        const scrollTop = this.list.scrollTop;
        const hadFocus = this.list.contains(document.activeElement);
        const focusedId = this.notes.some(note => note.id === this.focusedNote)
            ? this.focusedNote
            : this.notes.find(note => note.id === this.active?.id)?.id ?? this.notes[0]?.id;
        this.focusedNote = focusedId;
        this.list.replaceChildren();
        if (this.refusedQuery === this.search.value) {
            const message = document.createElement("p");
            message.className = "notes-empty notes-error";
            message.setAttribute("role", "alert");
            message.textContent = SEARCH_LIMIT_MESSAGE;
            this.list.append(message);
            this.paging.replaceChildren();
            return;
        }
        const hasFolders = !this.cursor && this.discovery.appendFolderResults(this.list, this.search.value);
        if (!hasFolders && this.notes.length === 0) {
            const empty = document.createElement("p");
            empty.className = "notes-empty";
            empty.textContent = this.search.value ? "No matching notes." : "No notes yet.";
            this.list.append(empty);
        }
        for (const note of this.notes) {
            const row = document.createElement("button");
            row.type = "button";
            row.className = "notes-row";
            row.tabIndex = note.id === focusedId ? 0 : -1;
            row.addEventListener("focus", () => {
                this.focusedNote = note.id;
                for (const item of this.list.querySelectorAll<HTMLButtonElement>(".notes-row")) item.tabIndex = item === row ? 0 : -1;
            });
            row.addEventListener("keydown", event => {
                const rows = Array.from(this.list.querySelectorAll<HTMLButtonElement>(".notes-row"));
                const index = rows.indexOf(row);
                let next = index;
                if (event.key === "ArrowDown") next = Math.min(index + 1, rows.length - 1);
                else if (event.key === "ArrowUp") next = Math.max(index - 1, 0);
                else if (event.key === "PageDown") next = Math.min(index+8,rows.length-1);
                else if (event.key === "PageUp") next = Math.max(index-8,0);
                else if (event.key === "Home") next = 0;
                else if (event.key === "End") next = rows.length - 1;
                else return;
                event.preventDefault();
                rows[next]?.focus();
            });
            if (note.id === this.active?.id) row.setAttribute("aria-current", "true");
            const title = document.createElement("span");
            title.className = "notes-row-title";
            title.textContent = note.title || "Untitled note";
            const date = document.createElement("span");
            date.className = "notes-row-date";
            date.textContent = relativeTime(note.updatedAt, Date.now());
            date.title = new Date(note.updatedAt).toLocaleString();
            row.append(title);
            if(note.snippet){
                const excerpt=document.createElement("span");
                excerpt.className="notes-discovery-snippet";
                for(const part of note.snippet.split(/(⟦[^⟧]*⟧)/g)){
                    if(part.startsWith("⟦")){const mark=document.createElement("mark");mark.textContent=part.slice(1,-1);excerpt.append(mark)}
                    else excerpt.append(part);
                }
                row.append(excerpt);
            }else row.append(date);
            row.addEventListener("click", () => void this.open(note.id));
            this.list.append(row);
        }
        if (hadFocus) this.list.querySelector<HTMLButtonElement>('.notes-row[tabindex="0"]')?.focus();
        this.list.scrollTop = scrollTop;
        const focused = this.paging.contains(document.activeElement) ? document.activeElement as HTMLButtonElement : undefined;
        const first = this.paging.querySelector<HTMLButtonElement>('[data-page="first"]') ?? button("First page", () => {
            const previousCursor = this.cursor;
            this.cursor = null;
            void this.refresh(first, previousCursor);
        });
        const next = this.paging.querySelector<HTMLButtonElement>('[data-page="next"]') ?? button("Next page", () => {
            const previousCursor = this.cursor;
            this.cursor = this.nextCursor;
            void this.refresh(next, previousCursor);
        });
        first.dataset.page = "first";
        next.dataset.page = "next";
        if (this.cursor !== null && !first.isConnected) this.paging.prepend(first);
        if (this.nextCursor !== null && !next.isConnected) this.paging.append(next);
        if (pagerFocused) (pressed === first ? next : this.nextCursor !== null ? next : first).focus();
        if (this.cursor === null) first.remove();
        if (this.nextCursor === null) next.remove();
        if (!pagerFocused && focused && !focused.isConnected) (this.nextCursor !== null ? next : this.cursor !== null ? first : undefined)?.focus();
    }

    private async open(id: string, paragraph: number | null = null, blockId?: string | null, rev?: number, heading?: string | null): Promise<void> {
        if (this.switching) return;
        if (id === this.active?.id) {
            if (heading != null) this.active.scrollToHeading(heading);
            else if (paragraph !== null) await this.active.scrollToParagraph(paragraph, blockId, rev);
            return;
        }
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            await this.showNote(id, paragraph, blockId, rev, heading);
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.setSwitching(false);
        }
    }

    private async create(): Promise<void> {
        if (this.switching) return;
        const previous = this.active;
        this.setSwitching(true);
        let focusTitle = false;
        try {
            if (!await this.flushForNavigation()) return;
            const created = await this.api.create();
            if(this.discovery.folder)await this.api.library("moveNote",{id:created.id,folder:this.discovery.folder});
            if (this.stopped) return;
            if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
            this.search.value = "";
            this.cursor = null;
            await this.showNote(created.id);
            focusTitle = true;
            await this.refresh();
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.setSwitching(false);
            if (focusTitle && !this.stopped) this.active?.focusTitle();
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

    private async upload(files: ImportFiles): Promise<void> {
        if (this.switching) throw new Error("Another note operation is in progress.");
        const previous = this.active;
        this.setSwitching(true);
        try {
            if (this.active !== undefined && !await this.active.flush()) return;
            const uploaded = await this.api.upload(files);
            if (this.stopped) return;
            this.showUploadWarnings(uploaded.warnings ?? []);
            if (this.active !== undefined && !await this.active.flush()) {
                await this.refresh();
                return;
            }
            if (this.searchTimer !== undefined) clearTimeout(this.searchTimer);
            this.search.value = "";
            this.cursor = null;
            try {
                await this.showNote(uploaded.note.id);
                this.active?.showUploadWarnings(uploaded.warnings ?? []);
            } catch (error) {
                await this.refresh();
                if (!this.stopped) this.showError(new Error(`Upload completed, but the note could not be opened: ${error instanceof Error ? error.message : "Please try again."}`));
                return;
            }
            await this.refresh();
        } finally {
            this.setSwitching(false);
            if (!this.stopped && this.active === previous) previous?.restoreTitleFocus();
        }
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
        this.showUploadWarnings([]);
        this.picker?.destroy();
        this.active?.destroy();
        this.active = new NoteView(this.api, id, note, () => void this.refresh(), this.desktop, {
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
        const actions=document.createElement("details");actions.className="notes-document-actions";
        const summary=document.createElement("summary");summary.textContent="Note actions";
        actions.append(summary,...this.discovery.noteActions(id,note.title));this.editor.append(actions);
        this.showError();
        this.renderList();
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
        this.createButton.disabled = disabled;
        this.active?.setSwitching(disabled);
        this.updatePicker();
    }

    private updatePicker(): void {
        this.picker?.update(this.pages, this.selected, this.switching);
    }

    private showUploadWarnings(warnings: readonly string[]): void {
        this.uploadWarnings.replaceChildren();
        this.uploadWarnings.hidden = warnings.length === 0;
        for (const warning of warnings) {
            const line = document.createElement("p");
            line.textContent = warning;
            this.uploadWarnings.append(line);
        }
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

function searchIcon(): SVGElement {
    const namespace = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(namespace, "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "1.5");
    icon.setAttribute("aria-hidden", "true");
    const lens = document.createElementNS(namespace, "circle");
    lens.setAttribute("cx", "10.5");
    lens.setAttribute("cy", "10.5");
    lens.setAttribute("r", "6.5");
    const handle = document.createElementNS(namespace, "path");
    handle.setAttribute("d", "m16 16 4 4");
    icon.append(lens, handle);
    return icon;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "notes-button";
    element.textContent = label;
    element.addEventListener("click", onClick);
    return element;
}
