import { button } from "./discovery-dom.ts";
import { divider } from "./discovery-divider.ts";
import type { VeraAnnexDesktopContext, VeraAnnexOpenQuery } from "../../../src/sdk/annex-page-context.ts";
import { Discovery } from "./discovery.ts";
import { NotesApi, NotesApiError } from "./api.ts";
import type { TabEditorWindow } from "./tab-document.ts";
import { CONTEXT_ITEM_SIZE_LIMIT } from "../../../src/attachments/file-limits.ts";
import { NotesHome } from "./notes-home.ts";
import { NEW_TAB_TITLE, NoteTabs } from "./note-tabs.ts";
import { NoteTitle } from "./note-title.ts";
import { installStyle } from "./styles.ts";
import { MAX_NOTE_ID_LENGTH, NOTES_PLACEMENT_CHANNEL, NOTES_SELECTION_CHANNEL, validNoteId, type NotesSelectionRequest, type NotesSelectionValue } from "../desktop-placement.ts";

interface Context {
    readonly api: string;
    readonly desktop: VeraAnnexDesktopContext;
}

const ACTIVE_NOTE_KEY = "vera.notes.active-note";

interface NotesFrame {
    readonly id: string;
    readonly center: boolean;
}

interface RememberedNote {
    readonly id: string | undefined;
    readonly frame: string;
}

function notesFrame(name: string): NotesFrame | undefined {
    const match = /^(pane-context-[a-z0-9-]{1,64})-notes-(center|pane)$/i.exec(name);
    return match === null ? undefined : { id: match[1]!, center: match[2] === "center" };
}

function readActiveNote(): RememberedNote | undefined {
    try {
        const stored = window.sessionStorage.getItem(ACTIVE_NOTE_KEY);
        if (!stored || stored.length > 2048) return undefined;
        const value: unknown = JSON.parse(stored);
        if (value === null || typeof value !== "object") return undefined;
        const { id, frame } = value as Record<string, unknown>;
        if (typeof frame !== "string" || frame.length > 128) return undefined;
        if (id === null) return { id: undefined, frame };
        return typeof id === "string" && id.length > 0 && id.length <= MAX_NOTE_ID_LENGTH ? { id, frame } : undefined;
    } catch {
        return undefined;
    }
}

function writeActiveNote(frame: string, id: string | undefined, claim: boolean): boolean {
    try {
        const current = readActiveNote();
        if (!claim && current !== undefined && current.frame !== frame) return false;
        const selected = validNoteId(id) ? id : null;
        window.sessionStorage.setItem(ACTIVE_NOTE_KEY, JSON.stringify({ id: selected, frame }));
    } catch {}
    return true;
}

function clearOwnedNote(frame: string): boolean {
    if (readActiveNote()?.frame !== frame) return false;
    try { window.sessionStorage.removeItem(ACTIVE_NOTE_KEY); } catch {}
    return true;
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
    private readonly home: NotesHome;
    private editor: HTMLElement;
    private readonly error: HTMLElement;
    private active?: { id: string; title: string; frame: HTMLIFrameElement; name: NoteTitle };
    private switching = false;
    // The folder whose page the editor column shows, if any.
    private folder: string | undefined;
    private stopped = false;
    private readonly drafts = new Set<string>();
    private restoreVersion = 0;
    private waitingForStored = false;
    private restoring?: { readonly id: string; readonly version: number };
    private readonly frameName = window.name;
    private readonly frame = notesFrame(this.frameName);
    private center = this.frame?.center === true;
    private readonly rememberOnLeave = () => {
        if (this.frame !== undefined && window.name === this.frameName && this.center && this.active !== undefined) {
            this.remember(this.active.id);
        }
        void this.flushForNavigation().catch(() => {});
    };
    private readonly placementChanged = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.channel !== NOTES_PLACEMENT_CHANNEL
            || event.data.frame !== this.frameName || typeof event.data.center !== "boolean") return;
        const frame = this.frame;
        if (frame === undefined) return;
        this.center = event.data.center;
        if (!this.center) {
            this.waitingForStored = false;
            if (clearOwnedNote(frame.id)) this.sendSelection({ channel: NOTES_SELECTION_CHANNEL, frame: this.frameName, kind: "release" });
            return;
        }
        const pending = this.restoring;
        this.remember(this.active?.id ?? (pending?.version === this.restoreVersion ? pending.id : undefined), true);
    };
    private readonly storedSelection = (event: MessageEvent) => {
        if (event.source !== window.parent || event.data?.channel !== NOTES_SELECTION_CHANNEL || event.data.frame !== this.frameName
            || event.data.kind !== "restored" || (event.data.id !== null && !validNoteId(event.data.id))) return;
        if (!this.waitingForStored || !this.center || this.restoreVersion !== 0 || this.stopped) return;
        this.waitingForStored = false;
        const id = event.data.id ?? undefined;
        this.remember(id, true);
        if (id !== undefined) void this.restore(id);
    };
    private readonly tabs: NoteTabs;
    private focusToggle?: HTMLButtonElement;
    private stopFocusWatch?: () => void;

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
        this.home = new NotesHome(this.api, {
            open: id => void this.open(id),
            openPin: pin => void this.discovery.openPin(pin),
            unpin: pin => void this.discovery.unpin(pin),
            create: () => void this.create(""),
            error: error => this.showError(error),
        });
        this.editor.append(this.home.element);
        this.tabs = new NoteTabs({
            activate: index => void this.activateTab(index),
            close: index => void this.closeTab(index),
            add: () => void this.addTab(),
        });
        this.discovery = new Discovery(this.api, {
            open: (id, newTab) => this.open(id, newTab),
            showFolder: (folder, folderPage) => this.showFolder(folder, folderPage),
            create: folder => this.create(folder),
            rename: (id, title) => this.rename(id, title),
            remove: (kind, id) => this.remove(kind, id),
            error: error => this.showError(error),
            search: (query, options) => this.desktop.openSearch({ tab: "notes", query, options }),
            pinsChanged: () => {
                if (this.home.element.isConnected) void this.home.render();
            },
            home: () => void this.goHome(),
        }, layout, desktop);
        const column = document.createElement("div");
        column.className = "notes-editor-column";
        const strip = document.createElement("div");
        strip.className = "notes-strip";
        const focus = button("Focus", () => {
            const on = focus.getAttribute("aria-pressed") !== "true";
            if (!this.desktop.setFocusMode(on)) return;
            focus.setAttribute("aria-pressed", String(on));
            focus.textContent = on ? "Exit focus" : "Focus";
        }, "focus-toggle");
        focus.title = "Hide the sidebars to write without distraction";
        focus.setAttribute("aria-pressed", "false");
        this.focusToggle = focus;
        this.stopFocusWatch = this.desktop.subscribeFocusEnd(() => {
            focus.setAttribute("aria-pressed", "false");
            focus.textContent = "Focus";
        });
        strip.append(this.tabs.element, this.discovery.parts.toggle, focus);
        column.append(strip, this.editor);
        layout.append(this.discovery.element, divider(layout, "--notes-browse-width", "Resize Discovery", 42, 22, 78), column);
        page.append(this.error, layout);
        this.root.replaceChildren(page);
    }

    start(): void {
        window.addEventListener("pagehide", this.rememberOnLeave);
        window.addEventListener("message", this.placementChanged);
        window.addEventListener("message", this.storedSelection);
        const saved = this.center ? readActiveNote() : undefined;
        if (this.center && this.frame !== undefined && saved === undefined) {
            this.waitingForStored = true;
            this.sendSelection({ channel: NOTES_SELECTION_CHANNEL, frame: this.frameName, kind: "restore" });
        } else {
            this.remember(saved?.id, true);
            if (saved?.id !== undefined) void this.restore(saved.id);
        }
        this.desktop.setOpenHandler((query, request) => this.show(query, request.history));
        this.desktop.setCloseTabHandler(() => this.closeActiveTab());
        this.visit(true);
        this.discovery.start();
        this.discovery.markHome(true);
        void this.home.render();
    }

    private sendSelection(message: NotesSelectionRequest | NotesSelectionValue): void {
        if (window.parent !== window) window.parent.postMessage(message, "file://");
    }

    private remember(id: string | undefined, claim = false): void {
        if (!this.center || this.frame === undefined || !writeActiveNote(this.frame.id, id, claim)) return;
        this.sendSelection({ channel: NOTES_SELECTION_CHANNEL, frame: this.frameName, kind: "selection", id: validNoteId(id) ? id : null });
    }

    private async restore(id: string): Promise<void> {
        const version = this.restoreVersion;
        const pending = { id, version };
        this.restoring = pending;
        const current = () => !this.stopped && this.restoreVersion === version;
        try {
            await this.showNote(id, current);
            if (current() && this.active?.id === id) {
                this.placeTab(id, false);
                this.visit(true);
            }
        } catch (error) {
            if (current()) {
                if (error instanceof NoteUnavailableError && this.center && readActiveNote()?.id === id) this.remember(undefined);
                this.showError(error);
            }
        } finally {
            if (this.restoring === pending) this.restoring = undefined;
        }
    }

    stop(): void {
        this.stopped = true;
        this.stopFocusWatch?.();
        if (this.focusToggle?.getAttribute("aria-pressed") === "true") this.desktop.setFocusMode(false);
        window.removeEventListener("pagehide", this.rememberOnLeave);
        window.removeEventListener("message", this.placementChanged);
        window.removeEventListener("message", this.storedSelection);
        this.desktop.setContextProvider(undefined);
        this.desktop.setOpenHandler(undefined);
        this.desktop.setCloseTabHandler(undefined);
        this.discovery.stop();
        this.home.stop();
        this.releaseActive();
    }

    private async open(id: string, newTab = false): Promise<boolean> {
        if (this.switching) return false;
        if (id === this.active?.id) return true;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            await this.showNote(id);
            if (this.active?.id !== id) return false;
            this.placeTab(id, newTab);
            this.visit();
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
        this.remember(id);
    }

    private async activateTab(index: number): Promise<void> {
        if (this.switching || index === this.tabs.active) return;
        const tab = this.tabs.tabs[index];
        if (tab === undefined) return;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            if (tab.id === null) this.showEmpty();
            else {
                await this.showNote(tab.id);
                if (this.active?.id !== tab.id) return;
            }
            this.tabs.select(index);
            this.remember(tab.id ?? undefined);
            this.visit();
        } catch (error) {
            if (!this.stopped) this.showError(error);
        } finally {
            this.setSwitching(false);
        }
    }

    // A lone empty tab has nothing to close, so Close Tab falls through to the desktop's own tab.
    private async closeActiveTab(): Promise<boolean> {
        const tabs = this.tabs.tabs;
        if (tabs.length === 1 && tabs[0]!.id === null) {
            if (!this.switching) {
                this.restoreVersion++;
                this.remember(undefined);
            }
            return false;
        }
        await this.closeTab(this.tabs.active);
        return true;
    }

    private async closeTab(index: number): Promise<void> {
        if (this.switching || this.tabs.tabs[index] === undefined) return;
        if (this.tabs.tabs.length === 1 && this.tabs.tabs[0]?.id === null) return;
        if (index !== this.tabs.active) {
            this.tabs.remove(index);
            void this.discardDrafts();
            return;
        }
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            this.tabs.remove(index);
            const next = this.tabs.tabs[this.tabs.active]!;
            if (next.id === null) this.showEmpty();
            else await this.showNote(next.id);
            this.remember(next.id ?? undefined);
            this.visit();
        } catch (error) {
            if (!this.stopped) this.showError(error);
            this.tabs.set(this.tabs.active, { id: null, title: NEW_TAB_TITLE });
            this.showEmpty();
            this.remember(undefined);
            this.visit();
        } finally {
            this.setSwitching(false);
        }
    }

    private async addTab(): Promise<void> {
        if (this.switching) return;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return;
            this.tabs.select(this.tabs.insert({ id: null, title: NEW_TAB_TITLE }));
            this.showEmpty();
            this.remember(undefined);
            this.visit();
        } finally {
            this.setSwitching(false);
        }
    }

    private async goHome(): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation() || this.stopped) return false;
            this.tabs.set(this.tabs.active, { id: null, title: NEW_TAB_TITLE });
            this.showEmpty();
            this.remember(undefined);
            this.visit();
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    // Back and Forward return here in the current tab; a page link opens a note in a new one.
    private async show(query: VeraAnnexOpenQuery, history: boolean): Promise<boolean> {
        if (query.note !== undefined) return this.open(query.note, !history);
        if (!history) return false;
        if (query.folder !== undefined) return this.discovery.showFolder(query.folder);
        return Object.keys(query).length === 0 ? this.goHome() : false;
    }

    private visit(replace = false): void {
        const place: VeraAnnexOpenQuery = this.active !== undefined ? { note: this.active.id } : this.folder !== undefined ? { folder: this.folder } : {};
        this.desktop.recordVisit(place, { replace });
    }

    private showEmpty(): void {
        this.releaseActive();
        const empty = document.createElement("div");
        empty.className = "notes-editor";
        empty.append(this.home.element);
        this.editor.replaceWith(empty);
        this.editor = empty;
        void this.home.render();
        this.discovery.markSelected(undefined);
        this.discovery.markHome(true);
    }

    private releaseActive(): void {
        this.folder = undefined;
        const frame = this.active?.frame;
        (frame?.contentWindow as TabEditorWindow | null)?.noteTab?.dispose();
        frame?.remove();
        this.active = undefined;
        this.desktop.setContextProvider(undefined);
        this.showError();
    }

    private async showFolder(folder: string, folderPage: HTMLElement): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation() || this.stopped) return false;
            this.releaseActive();
            const heading = folderPage.querySelector("h1, h2")?.textContent?.trim();
            this.tabs.set(this.tabs.active, { id: null, title: heading || NEW_TAB_TITLE });
            this.remember(undefined);
            this.editor.replaceWith(folderPage);
            this.editor = folderPage;
            this.folder = folder;
            this.discovery.markHome(false);
            this.visit();
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    private async rename(id: string, title: string): Promise<void> {
        await this.api.rename(id, title);
        if (this.active?.id === id) {
            this.active.title = title;
            this.active.name.set(title);
        }
        this.tabs.rename(id, title);
    }

    // The open note saves first, so its latest text reaches the trash copy.
    private async remove(kind: "note" | "folder", id: string): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            const gone = new Set((await this.api.trash(kind, id)).notes);
            const open = this.tabs.tabs[this.tabs.active]?.id;
            for (let index = this.tabs.tabs.length - 1; index >= 0; index--) {
                const note = this.tabs.tabs[index]!.id;
                if (note !== null && gone.has(note)) this.tabs.remove(index);
            }
            for (const note of gone) this.drafts.delete(note);
            if (open != null && gone.has(open)) {
                const next = this.tabs.tabs[this.tabs.active]!;
                if (next.id === null) this.showEmpty();
                else await this.showNote(next.id);
                this.remember(next.id ?? undefined);
                this.visit();
            }
            return true;
        } finally {
            this.setSwitching(false);
        }
    }

    // A new note that is left untouched is not kept.
    private async discardDrafts(): Promise<void> {
        for (const id of this.drafts) {
            if (this.active?.id === id || this.tabs.find(id) >= 0) continue;
            this.drafts.delete(id);
            try {
                const note = await this.api.read(id);
                if (note.title !== "Untitled note" || note.text.trim()) continue;
                await this.api.delete(id);
                this.discovery.refresh();
            } catch (error) {
                if (!this.stopped) this.showError(error);
            }
        }
    }

    private async create(folder: string): Promise<boolean> {
        if (this.switching) return false;
        this.restoreVersion++;
        this.setSwitching(true);
        try {
            if (!await this.flushForNavigation()) return false;
            const note = await this.api.create();
            if (folder) await this.api.library("moveNote", { id: note.id, folder });
            if (this.stopped) return false;
            await this.showNote(note.id);
            this.placeTab(note.id, false);
            this.drafts.add(note.id);
            this.visit();
            this.active?.name.focus();
            return true;
        } catch (error) {
            if (!this.stopped) this.showError(error);
            return false;
        } finally {
            this.setSwitching(false);
        }
    }

    private async flushForNavigation(): Promise<boolean> {
        if (!this.active) return true;
        const { frame, name } = this.active;
        const editor = (frame.contentWindow as TabEditorWindow | null)?.noteTab;
        // Both start now: a page being hidden gets no later turn.
        const saved = await Promise.all([editor ? editor.flush() : true, name.save()]);
        return saved.every(Boolean);
    }

    private async showNote(id: string, current: () => boolean = () => true): Promise<void> {
        const note = await this.api.head(id).catch((error: unknown) => {
            if (error instanceof NotesApiError && error.status === 404) throw new NoteUnavailableError();
            throw error;
        });
        if (this.stopped || !current()) return;
        const frame = document.createElement("iframe");
        frame.title = "Notes editor";
        frame.className = "notes-tab-editor";
        frame.src = this.api.editorUrl(id);
        const panel = document.createElement("div");
        panel.className = "notes-editor";
        const name = new NoteTitle(note.title, async title => {
            await this.rename(id, title);
            this.discovery.refresh();
        }, error => this.showError(error), () => {
            frame.contentDocument?.querySelector<HTMLElement>(".cm-content")?.focus();
        });
        this.releaseActive();
        panel.append(name.element, frame);
        this.editor.replaceWith(panel);
        this.editor = panel;
        this.active = { id, title: note.title, frame, name };
        this.desktop.setContextProvider(() => {
            const text = (frame.contentWindow as TabEditorWindow | null)?.noteTab?.context();
            const label = this.active?.title ?? note.title;
            if (text === undefined || new TextEncoder().encode(label + text).length > CONTEXT_ITEM_SIZE_LIMIT) return undefined;
            return { label, text };
        });
        this.discovery.markSelected(id);
        this.discovery.markHome(false);
    }

    private setSwitching(disabled: boolean): void {
        this.switching = disabled;
        this.discovery.newNote.disabled = disabled;
        if (this.active) this.active.frame.inert = disabled;
        if (!disabled) void this.discardDrafts();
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
