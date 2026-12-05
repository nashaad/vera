import { divider } from "./discovery-divider.ts";
import type { VeraAnnexDesktopContext } from "../../../src/sdk/annex-page-context.ts";
import { Discovery } from "./discovery.ts";
import { NotesApi, NotesApiError } from "./api.ts";
import type { TabEditorWindow } from "./tab-document.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import { NEW_TAB_TITLE, NoteTabs } from "./note-tabs.ts";
import { installStyle } from "./styles.ts";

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

class NoteUnavailableError extends Error {
    constructor() {
        super("This note is no longer available. Choose another note or create one.");
    }
}

class NotesPage {
    private readonly discovery: Discovery;
    private editor: HTMLElement;
    private readonly error: HTMLElement;
    private active?: { id: string; title: string; frame: HTMLIFrameElement };
    private switching = false;
    private stopped = false;
    private readonly tabs: NoteTabs;

    constructor(
        private readonly root: HTMLElement,
        private readonly api: NotesApi,
        private readonly desktop: VeraAnnexDesktopContext,
    ) {
        const page = document.createElement("main");
        page.className = "notes-page";
        this.error = alert();
        const layout = document.createElement("div");
        layout.className = "notes-layout";
        this.editor = document.createElement("div");
        this.editor.className = "notes-editor";
        this.editor.append(emptyMessage());
        this.tabs = new NoteTabs({
            activate: index => void this.activateTab(index),
            close: index => void this.closeTab(index),
            add: () => void this.addTab(),
        });
        this.discovery = new Discovery(this.api, {
            open: (id, newTab) => this.open(id, newTab),
            showFolder: folderPage => this.showFolder(folderPage),
            create: folder => this.create(folder),
            rename: (id, title) => this.rename(id, title),
            error: error => this.showError(error),
            search: (query, options) => this.desktop.openSearch({ tab: "notes", query, options }),
        }, layout, desktop);
        const column = document.createElement("div");
        column.className = "notes-editor-column";
        const strip = document.createElement("div");
        strip.className = "notes-strip";
        strip.append(this.tabs.element, this.discovery.parts.toggle);
        column.append(strip, this.editor);
        layout.append(this.discovery.element, divider(layout, "--notes-browse-width", "Resize Discovery", 42, 22, 78), column);
        page.append(this.error, layout);
        this.root.replaceChildren(page);
    }

    start(): void {
        this.desktop.setOpenHandler(query => query.note === undefined ? false : this.open(query.note, true));
        this.desktop.setCloseTabHandler(() => this.closeActiveTab());
        this.discovery.start();
    }

    stop(): void {
        this.stopped = true;
        this.desktop.setContextProvider(undefined);
        this.desktop.setOpenHandler(undefined);
        this.desktop.setCloseTabHandler(undefined);
        this.discovery.stop();
        this.releaseActive();
    }

    private async open(id: string, newTab = false): Promise<boolean> {
        if (this.switching) return false;
        if (id === this.active?.id) return true;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            await this.showNote(id);
            if (this.active?.id !== id) return false;
            this.placeTab(id, newTab);
            return true;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
        }
    }

    // A note already in a tab moves to that tab; otherwise it fills the current tab or a new one.
    private placeTab(id: string, newTab: boolean): void {
        const tab = { id, title: this.active!.title };
        const existing = this.tabs.find(id);
        if (existing >= 0) {
            this.tabs.set(existing, tab);
            this.tabs.select(existing);
        } else if (newTab && this.tabs.tabs[this.tabs.active]!.id !== null) {
            this.tabs.select(this.tabs.insert(tab));
        } else {
            this.tabs.set(this.tabs.active, tab);
        }
    }

    private async activateTab(index: number): Promise<void> {
        if (this.switching || index === this.tabs.active) return;
        const tab = this.tabs.tabs[index];
        if (tab === undefined) return;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            if (tab.id === null) this.showEmpty();
            else {
                await this.showNote(tab.id);
                if (this.active?.id !== tab.id) return;
            }
            this.tabs.select(index);
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.setSwitching(false);
        }
    }

    // A lone empty tab has nothing to close, so Close Tab falls through to the desktop's own tab.
    private async closeActiveTab(): Promise<boolean> {
        const tabs = this.tabs.tabs;
        if (tabs.length === 1 && tabs[0]!.id === null) return false;
        await this.closeTab(this.tabs.active);
        return true;
    }

    private async closeTab(index: number): Promise<void> {
        if (this.switching) return;
        if (index !== this.tabs.active) {
            this.tabs.remove(index);
            return;
        }
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            this.tabs.remove(index);
            const next = this.tabs.tabs[this.tabs.active]!;
            if (next.id === null) this.showEmpty();
            else await this.showNote(next.id);
        } catch (error) {
            if (!this.stopped) this.showError(error);
            this.tabs.set(this.tabs.active, { id: null, title: NEW_TAB_TITLE });
            this.showEmpty();
        } finally {
            this.setSwitching(false);
        }
    }

    private async addTab(): Promise<void> {
        if (this.switching) return;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            this.tabs.select(this.tabs.insert({ id: null, title: NEW_TAB_TITLE }));
            this.showEmpty();
        } finally {
            this.setSwitching(false);
        }
    }

    private showEmpty(): void {
        this.releaseActive();
        const empty = document.createElement("div");
        empty.className = "notes-editor";
        empty.append(emptyMessage());
        this.editor.replaceWith(empty);
        this.editor = empty;
        this.discovery.markSelected(undefined);
    }

    private releaseActive(): void {
        const frame = this.active?.frame;
        (frame?.contentWindow as TabEditorWindow | null)?.noteTab?.dispose();
        frame?.remove();
        this.active = undefined;
        this.desktop.setContextProvider(undefined);
        this.showError();
    }

    private async showFolder(folderPage: HTMLElement): Promise<boolean> {
        if (this.switching) return false;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation() || this.stopped) return false;
            this.releaseActive();
            const heading = folderPage.querySelector("h1, h2")?.textContent?.trim();
            this.tabs.set(this.tabs.active, { id: null, title: heading || NEW_TAB_TITLE });
            this.editor.replaceWith(folderPage);
            this.editor = folderPage;
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    private async rename(id: string, title: string): Promise<void> {
        await this.api.rename(id, title);
        if (this.active?.id === id) this.active.title = title;
        this.tabs.rename(id, title);
    }

    private async create(folder: string): Promise<boolean> {
        if (this.switching) return false;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            const note = await this.api.create();
            if (folder) await this.api.library("moveNote", { id: note.id, folder });
            if (this.stopped) return false;
            await this.showNote(note.id);
            this.placeTab(note.id, false);
            return true;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
        }
    }

    private async flushForNavigation(): Promise<boolean> {
        const frame = this.active?.frame;
        if (!frame) return true;
        const editor = (frame.contentWindow as TabEditorWindow | null)?.noteTab;
        return editor ? editor.flush() : true;
    }

    private async showNote(id: string): Promise<void> {
        const note = await this.api.head(id).catch((error: unknown) => {
            if (error instanceof NotesApiError && error.status === 404) throw new NoteUnavailableError();
            throw error;
        });
        if (this.stopped) return;
        const frame = document.createElement("iframe");
        frame.title = "Notes editor";
        frame.className = "notes-tab-editor";
        frame.src = this.api.editorUrl(id);
        const panel = document.createElement("div");
        panel.className = "notes-editor";
        this.releaseActive();
        panel.append(frame);
        this.editor.replaceWith(panel);
        this.editor = panel;
        this.active = { id, title: note.title, frame };
        this.desktop.setContextProvider(() => {
            const text = (frame.contentWindow as TabEditorWindow | null)?.noteTab?.context();
            const label = this.active?.title ?? note.title;
            if (text === undefined || new TextEncoder().encode(label + text).length > CONTEXT_ITEM_SIZE_LIMIT) return undefined;
            return { label, text };
        });
        this.discovery.markSelected(id);
    }

    private setSwitching(disabled: boolean): void {
        this.switching = disabled;
        this.discovery.newNote.disabled = disabled;
        if (this.active) this.active.frame.inert = disabled;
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

function emptyMessage(): HTMLElement {
    const empty = document.createElement("p");
    empty.className = "notes-empty";
    empty.textContent = "Select a note or create one.";
    return empty;
}

function alert(): HTMLElement {
    const element = document.createElement("p");
    element.className = "notes-error";
    element.setAttribute("role", "alert");
    element.hidden = true;
    return element;
}
